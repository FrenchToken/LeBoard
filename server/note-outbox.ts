import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { NoteBatchResult, NoteOutboxReceipt, NoteOutboxSnapshot, NoteOutboxItem } from '../shared/note-outbox';
import type { NoteDelivery, PageNote } from '../shared/page-notes';
import { PageNotes, PageNotesError } from './page-notes';
import type { NoteMessageTarget } from './note-message';
import { noteLink, noteMessage } from './note-message';
import type { NoteRoute } from './note-routing';

export interface NotePacket { note: PageNote; thread: PageNote[]; target: NoteMessageTarget; route: NoteRoute; recipientName?: string | null }
interface Destination {
  id: string; to: string | null; packets: NotePacket[]; text: string;
  state: 'pending' | 'sending' | NoteDelivery['state']; code: string | null; at: string | null;
  /** Once dispatched, its exact bytes and destination are immutable, including on retry. */
  attempted: boolean;
  sendId?: string;
}
interface Batch { id: string; createdAt: string; destinations: Destination[] }
interface Deps {
  resolve: (note: PageNote) => Promise<Omit<NotePacket, 'note' | 'thread'> | null>;
  send: (to: string, text: string, id: string, humanAt: string) => Promise<{ state: NoteDelivery['state']; code?: string | null }>;
  retryAnswer?: (id: string) => void;
  status?: (to: string, id: string) => {state: NoteDelivery['state']; code: string | null; at?: string | null} | null;
}

/** SQLite owns batch identities and claims. Native chat remains the only transport and owns its own idempotency. */
export class NoteOutbox {
  private running = new Map<string, Promise<NoteBatchResult>>();
  constructor(private db: DatabaseSync, private notes: PageNotes, private deps: Deps, private base: string | (() => string)) {
    db.exec(`CREATE TABLE IF NOT EXISTS note_batches(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS note_batch_claims(note_id TEXT PRIMARY KEY,batch_id TEXT NOT NULL);`);
  }
  private batch(id: string): Batch | null {
    const row = this.db.prepare('SELECT payload FROM note_batches WHERE id=?').get(id) as { payload: string } | undefined;
    return row ? JSON.parse(row.payload) : null;
  }
  private save(batch: Batch) { this.db.prepare('INSERT INTO note_batches VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(batch.id, JSON.stringify(batch)); }
  private all(): Batch[] { return (this.db.prepare('SELECT payload FROM note_batches ORDER BY rowid').all() as { payload: string }[]).map(row => JSON.parse(row.payload)); }
  private receipt(batch: Batch, d: Destination): NoteOutboxReceipt {
    return { id: d.id, batchId: batch.id, to: d.to, count: d.packets.length, state: d.state === 'sending' ? 'uncertain' : d.state, code: d.code, at: d.at };
  }
  private result(batch: Batch): NoteBatchResult { return { id: batch.id, createdAt: batch.createdAt, receipts: batch.destinations.map(d => this.receipt(batch, d)) }; }
  /**
   * Excludes highlights, kept comments (#606: ask_agent=0 stays private until he sends it), feedback (#483: it is never sent),
   * quick Asks (#606), replies from agents, closed threads, already-queued sends, and any already claimed batch item. A note
   * imported from his annotations on a source is excluded too: the Tutor entered it, so the Tutor already has it.
   */
  private candidates(): PageNote[] {
    const rows = this.db.prepare(`SELECT n.id FROM page_notes n LEFT JOIN note_batch_claims c ON c.note_id=n.id WHERE c.note_id IS NULL
      AND json_extract(n.author,'$.kind')='owner' AND length(trim(n.text))>0 AND n.kind!='highlight' AND n.kind!='feedback' AND n.kind!='ask'
      AND n.id NOT IN (SELECT note_id FROM source_annotation_imports)
      AND n.ask_agent=1 AND json_extract(n.delivery,'$.state')='blocked' ORDER BY n.rowid`).all() as { id: string }[];
    return rows.map(r => this.notes.get(r.id)).filter(n => this.notes.thread(n.id)[0].status === 'open');
  }
  /** Resolve outside the answer transaction. Claims below recheck the exact saved note. */
  async forAnswers(): Promise<NotePacket[]> {
    const packets: NotePacket[] = [];
    for (const note of this.candidates()) {
      const place = await this.deps.resolve(note).catch(() => null);
      if (place) packets.push({ note, thread: this.notes.thread(note.id), ...place });
    }
    return packets;
  }
  /** Claims only this agent's comments, in the same transaction as its answers. */
  attachInTransaction(answer: { id: string; requestId: string; at: string }, to: string, packets: NotePacket[]): string {
    const current = new Set(this.candidates().map(note => JSON.stringify(note)));
    const selected = packets.filter(packet => packet.route.to === to && current.has(JSON.stringify(packet.note)));
    if (!selected.length) return '';
    const batch: Batch = { id: `answer:${answer.id}`, createdAt: answer.at, destinations: [{ id: answer.requestId, to, packets: selected, text: '', state: 'pending', code: null, at: null, attempted: true }] };
    const dest = batch.destinations[0]; dest.text = this.message(batch, dest);
    for (const packet of selected) this.db.prepare('INSERT INTO note_batch_claims VALUES(?,?)').run(packet.note.id, batch.id);
    this.save(batch);
    return dest.text;
  }
  async answerAllowed(id: string): Promise<boolean> {
    const batch = this.batch(`answer:${id}`); if (!batch) return true;
    for (const dest of batch.destinations) for (const packet of dest.packets) {
      const place = await this.deps.resolve(this.notes.get(packet.note.id)).catch(() => null);
      if (!place || place.route.to !== dest.to) return false;
    }
    return true;
  }
  /** Called after the answer dispatch. It updates the same receipts the note outbox already renders. */
  settleAnswer(id: string, delivery: { state: string; code: string | null; updatedAt: string; requestId?: string; sendId?: string }) {
    const batch = this.batch(`answer:${id}`); if (!batch) return;
    const dest = batch.destinations[0];
    dest.sendId = delivery.sendId ?? delivery.requestId ?? dest.id;
    dest.state = delivery.state === 'pending' || delivery.state === 'sending' ? 'pending' : delivery.state as NoteDelivery['state'];
    dest.code = delivery.code; dest.at = delivery.updatedAt;
    this.record(batch, dest);
  }
  async snapshot(): Promise<NoteOutboxSnapshot> {
    const resolved = new Map<string, ReturnType<typeof this.deps.resolve>>();
    const resolveCached = (note: PageNote) => {
      const key = `${note.store}:${note.pageId}:${note.id}`;
      let p = resolved.get(key);
      if (!p) {
        p = this.deps.resolve(note).catch(() => null);
        resolved.set(key, p);
      }
      return p;
    };
    const candidates = this.candidates();
    const candidatePlaces = await Promise.all(candidates.map(note => resolveCached(note)));
    const items: NoteOutboxItem[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const note = candidates[i], place = candidatePlaces[i];
      // Private and unclassified content never enters global counts, previews or destinations.
      if (!place) continue;
      items.push({ note, title: place.target.title, url: noteLink(place.target, note, note.replyTo ?? note.id), destination: place.route.to, destinationName: place.recipientName ?? null,
        reason: note.delivery?.code ?? (place.route.to === null ? place.route.code : null), state: note.delivery?.state ?? 'kept', batchId: null });
    }
    // Flatten destinations and update live status first; only resolve packets for active/unsettled destinations or the latest 30 receipts.
    const allDest: { batch: Batch; dest: Batch['destinations'][number] }[] = [];
    for (const batch of this.all()) for (const dest of batch.destinations) {
      if ((dest.state === 'queued' || dest.state === 'uncertain') && dest.to) {
        const status = this.deps.status?.(dest.to, dest.sendId ?? dest.id);
        if (status && (status.state !== dest.state || status.code !== dest.code)) {
          dest.state = status.state; dest.code = status.code; dest.at = status.at ?? dest.at; this.record(batch, dest);
        }
      }
      allDest.push({ batch, dest });
    }
    const receiptsReversed: NoteOutboxReceipt[] = [];
    const activeItems: NoteOutboxItem[][] = [];
    for (let idx = allDest.length - 1; idx >= 0; idx--) {
      const { batch, dest } = allDest[idx];
      const settled = dest.state === 'queued' || dest.state === 'delivered';
      if (settled && receiptsReversed.length >= 30) continue;
      const checks = await Promise.all(dest.packets.map(p => resolveCached(p.note)));
      const visible = dest.packets.filter((_p, i) => Boolean(checks[i]));
      if (!visible.length) continue;
      if (receiptsReversed.length < 30) receiptsReversed.push({ ...this.receipt(batch, dest), count: visible.length });
      if (settled) continue;
      activeItems.push(visible.map(packet => ({ note: packet.note, title: packet.target.title, url: noteLink(packet.target, packet.note, packet.note.replyTo ?? packet.note.id),
        destination: dest.to, destinationName: packet.recipientName ?? null, reason: dest.code, state: dest.state === 'sending' ? 'pending' : dest.state, batchId: batch.id })));
    }
    for (let i = activeItems.length - 1; i >= 0; i--) items.push(...activeItems[i]);
    const receipts = receiptsReversed.reverse();
    const byPage = new Map<string, { store: PageNote['store']; id: string; count: number }>();
    for (const item of items) { const n = item.note, key = `${n.store}:${n.pageId}`, group = byPage.get(key) ?? { store: n.store, id: n.pageId, count: 0 }; group.count++; byPage.set(key, group); }
    return { items, count: items.length, pages: byPage.size, byPage: [...byPage.values()], receipts };
  }
  /** Save all selected notes, versions, destinations and messages before the first transport call. */
  private async prepare(id: string): Promise<Batch> {
    const saved = this.batch(id); if (saved) return saved;
    const packets: NotePacket[] = [];
    for (const note of this.candidates()) {
      const place = await this.deps.resolve(note).catch(() => null);
      if (place) packets.push({ note, thread: this.notes.thread(note.id), ...place });
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.batch(id); if (existing) { this.db.exec('COMMIT'); return existing; }
      const selected = new Set(this.candidates().map(n => JSON.stringify(n)));
      const batch: Batch = { id, createdAt: new Date().toISOString(), destinations: [] };
      for (const packet of packets) {
        // Another Send or edit can complete while routing waits. Freeze only the exact reviewed record.
        if (!selected.has(JSON.stringify(packet.note))) continue;
        this.db.prepare('INSERT INTO note_batch_claims VALUES(?,?)').run(packet.note.id, id);
        const key = packet.route.to ?? `unresolved:${packet.route.owner ?? `${packet.note.store}:${packet.note.pageId}`}`;
        let dest = batch.destinations.find(d => (d.to ?? `unresolved:${d.packets[0].route.owner ?? `${d.packets[0].note.store}:${d.packets[0].note.pageId}`}`) === key);
        if (!dest) {
          dest = { id: randomUUID(), to: packet.route.to, packets: [], text: '', state: packet.route.to ? 'pending' : 'blocked',
            code: packet.route.to === null ? packet.route.code : null, at: null, attempted: false }; batch.destinations.push(dest);
        }
        dest.packets.push(packet);
      }
      for (const d of batch.destinations) d.text = this.message(batch, d);
      this.save(batch); this.db.exec('COMMIT'); return batch;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private message(batch: Batch, dest: Destination): string {
    const pages = new Set(dest.packets.map(p => `${p.note.store}:${p.note.pageId}`)).size;
    const header = `${dest.packets.length} ${dest.packets.length === 1 ? 'comment' : 'comments'} on ${pages} ${pages === 1 ? 'page' : 'pages'}. Batch ${batch.id}. Sent at ${batch.createdAt}.`;
    const full = dest.packets.map(p => noteMessage(p.target, p.note, p.thread, p.route, batch.createdAt)).join('\n\n');
    const context = `${typeof this.base === 'string' ? this.base : this.base()}/api/note-outbox/${batch.id}/${dest.id}/context`;
    if (header.length + full.length < 30_000) return `${header}\n\n${full}\n\nSaved batch context: ${context}`;
    // The native transport has a 32k limit. The complete, immutable words and media remain in this local packet.
    const compact = `${header}\nRead the full comments and anchors in the saved batch context: ${context}\n` + dest.packets.map(p =>
      `${p.note.id}: ${noteLink(p.target, p.note, p.note.replyTo ?? p.note.id)}, ${p.note.revision ?? p.note.pageVersion}, written at ${p.note.createdAt}. ${p.note.text.slice(0, Math.max(0, Math.floor(20_000 / dest.packets.length) - 500))}`).join('\n');
    return compact.length < 30_000 ? compact : `${header}\nRead all full comments and anchors: ${context}`;
  }
  /** One in-flight delivery per batch. A repeated request never selects newly kept comments. */
  send(id: string): Promise<NoteBatchResult> { return this.run(id, false); }
  retry(id: string, destinationId?: string): Promise<NoteBatchResult> {
    if (id.startsWith('answer:')) { const batch = this.batch(id); if (!batch) return Promise.reject(new PageNotesError('NOTE_BATCH_NOT_FOUND', 404)); this.deps.retryAnswer?.(id.slice(7)); return Promise.resolve(this.result(this.batch(id)!)); }
    if (!this.batch(id)) return Promise.reject(new PageNotesError('NOTE_BATCH_NOT_FOUND', 404));
    return this.run(id, true, false, destinationId);
  }
  private run(id: string, retry: boolean, resuming = false, destinationId?: string): Promise<NoteBatchResult> {
    const active = this.running.get(id); if (active) return active;
    const task = this.deliver(id, retry, resuming, destinationId).finally(() => this.running.delete(id)); this.running.set(id, task); return task;
  }
  private record(batch: Batch, dest: Destination) {
    const savepoint = `note_${randomUUID().replaceAll('-', '')}`;
    this.db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const current=this.batch(batch.id)!;
      current.destinations=current.destinations.map(d=>d.id===dest.id?dest:d);
      this.save(current);
      for (const p of dest.packets) {
        const state = dest.state === 'pending' || dest.state === 'sending' ? 'uncertain' : dest.state;
        this.db.prepare('UPDATE page_notes SET ask_agent=1,asked_at=?,delivery=? WHERE id=?').run(batch.createdAt, JSON.stringify({ to: dest.to ?? '', state,
          code: dest.code, at: dest.at, ...(p.route.to ? { via: p.route.via } : {}), owner: p.route.owner }), p.note.id);
      }
      this.db.exec(`RELEASE ${savepoint}`);
    } catch (error) { this.db.exec(`ROLLBACK TO ${savepoint}`); this.db.exec(`RELEASE ${savepoint}`); throw error; }
  }
  private claim(batch: Batch, dest: Destination, resuming: boolean): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current=this.batch(batch.id)!, saved=current.destinations.find(d=>d.id===dest.id)!;
      if(saved.state!==dest.state || (saved.state==='sending'&&!resuming)) { this.db.exec('COMMIT'); return false; }
      dest.state='sending';dest.attempted=true;
      current.destinations=current.destinations.map(d=>d.id===dest.id?dest:d);this.save(current);
      this.db.exec('COMMIT');return true;
    } catch(error) {this.db.exec('ROLLBACK');throw error;}
  }
  private async deliver(id: string, retry: boolean, resuming: boolean, destinationId?: string): Promise<NoteBatchResult> {
    const batch = await this.prepare(id);
    for (const dest of batch.destinations) {
      if(destinationId&&dest.id!==destinationId)continue;
      if (dest.state === 'queued' || dest.state === 'delivered' || dest.state === 'uncertain') continue;
      if (dest.state === 'blocked' && !retry) continue;
      if (dest.state === 'sending' && resuming && dest.to?.startsWith('codex:')) {
        dest.state = 'uncertain'; dest.code = 'NOTE_SEND_INTERRUPTED'; dest.at = new Date().toISOString(); this.record(batch, dest); continue;
      }
      if (!dest.to) {
        // No transport ran. An explicit retry can resolve an owner assigned since this batch was saved.
        if (!retry) continue;
        const resolved = await this.deps.resolve(dest.packets[0].note).catch(() => null);
        if (!resolved?.route.to) continue;
        dest.to = resolved.route.to; dest.packets = dest.packets.map(p => ({ ...p, route: resolved.route })); dest.text = this.message(batch, dest);
      }
      // Re-check privacy before the first admission. Recovery keeps already attempted transport bytes frozen.
      if ((!dest.attempted || dest.state === 'blocked') && (await Promise.all(dest.packets.map(p => this.deps.resolve(p.note).catch(() => null)))).some(p => p === null)) {
        dest.state = 'blocked'; dest.code = 'NOTE_PRIVATE_HIDDEN'; dest.at = new Date().toISOString(); this.record(batch, dest); continue;
      }
      if(!this.claim(batch,dest,resuming))continue;
      let result: Awaited<ReturnType<Deps['send']>>;
      try { result = await this.deps.send(dest.to!, dest.text, dest.id, batch.createdAt); }
      catch { result = { state: 'uncertain', code: 'NOTE_SEND_UNCONFIRMED' }; }
      dest.state = result.state; dest.code = result.code ?? null; dest.at = new Date().toISOString(); this.record(batch, dest);
    }
    return this.result(this.batch(batch.id)!);
  }
  async resume() { for (const batch of this.all()) if (!batch.id.startsWith('answer:') && batch.destinations.some(d => d.state === 'pending' || d.state === 'sending')) await this.run(batch.id, false, true); }
  async context(batchId: string, destinationId: string) {
    const dest = this.batch(batchId)?.destinations.find(d => d.id === destinationId);
    if (!dest) throw new PageNotesError('NOTE_BATCH_NOT_FOUND', 404);
    // Keep private material out of global GETs, including after reclassification.
    if ((await Promise.all(dest.packets.map(p => this.deps.resolve(p.note).catch(() => null)))).some(p => p === null)) throw new PageNotesError('NOTE_BATCH_NOT_FOUND', 404);
    return { batchId, sentAt: this.batch(batchId)!.createdAt, destination: dest.to, comments: dest.packets };
  }
}
