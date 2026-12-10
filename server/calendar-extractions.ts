import type { CalendarEvent, CalendarEventReference, CalendarExtraction, CalendarExtractionReceipt, CalendarItemUpdate, CalendarMatchTarget, CalendarProposalCandidate, CalendarProvenance, CalendarVerifiedMessage } from '../shared/calendar';
import type { NativeMessageIdentity } from '../shared/native-message';
import { CalendarStore } from './calendar-store';
import { CalendarError, CalendarMatchSchema, calendarHash } from './calendar-validation';
import { githubCalendarId } from './calendar-github';

export const extractionKey = (source: NativeMessageIdentity) => `extraction:${calendarHash([source.provider, source.sessionId, source.messageId])}`;
const targetView = ({ id, title, start, end, allDay, due, source, revision, link }: CalendarEvent): CalendarMatchTarget => ({ id, title, start, end, allDay, due, source, revision, link });
const referenceFor = (event: CalendarEvent): CalendarEventReference => event.github ? { kind: 'github', identity: event.github } : { kind: 'board', itemId: event.id };

export class CalendarExtractions {
  constructor(readonly store: CalendarStore, private external: () => CalendarEvent[], private agentEvent: (event: CalendarEvent) => CalendarExtractionReceipt['events'][number]) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS calendar_extractions(id TEXT PRIMARY KEY,provider TEXT NOT NULL,session_id TEXT NOT NULL,message_id TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(provider,session_id,message_id));
      CREATE TABLE IF NOT EXISTS calendar_event_provenance(event_id TEXT NOT NULL,entry_id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(event_id,entry_id));
      CREATE TABLE IF NOT EXISTS calendar_match_decisions(proposal_id TEXT NOT NULL,target_id TEXT NOT NULL,decision TEXT NOT NULL,PRIMARY KEY(proposal_id,target_id));`);
  }
  get(id: string): CalendarExtraction | null { const row = this.store.db.prepare('SELECT payload FROM calendar_extractions WHERE id=?').get(id) as { payload: string } | undefined; return row ? JSON.parse(row.payload) : null; }
  find(source: NativeMessageIdentity) { return this.get(extractionKey(source)); }
  private matched(id: string, seen = new Set<string>()): string {
    if (seen.has(id)) throw new CalendarError('CALENDAR_REFERENCE_CYCLE'); seen.add(id);
    const row = this.store.db.prepare("SELECT target_id FROM calendar_match_decisions WHERE proposal_id=? AND decision='same'").get(id) as { target_id: string } | undefined;
    return row ? this.matched(row.target_id, seen) : id;
  }
  private all() { return [...this.store.items(), ...this.external()]; }
  private target(id: string): CalendarEvent {
    const found = this.all().find(e => e.id === this.matched(id));
    if (!found) throw new CalendarError('CALENDAR_REFERENCE_NOT_FOUND', 404); return found;
  }
  resolve(reference: CalendarEventReference): CalendarEvent {
    if (reference.kind === 'github') return this.target(githubCalendarId(reference.identity));
    if (reference.kind === 'board') {
      const id = this.store.resolveBoardId(reference.itemId);
      if (!id.startsWith('board:')) throw new CalendarError('CALENDAR_REFERENCE_INVALID', 400);
      return this.target(id);
    }
    const entry = this.get(reference.extractionId)?.entries.find(e => e.ordinal === reference.ordinal);
    if (!entry) throw new CalendarError('CALENDAR_REFERENCE_NOT_FOUND', 404); return this.target(entry.eventId);
  }
  agentReferences(visible: Set<string>) {
    // Provider events can be matched by Owner, but this phase has no provider reference command.
    return this.all().filter(e => e.source !== 'google' && e.source !== 'microsoft' && e.sourceState !== 'matched' && visible.has(this.store.opaqueId(e.id)))
      .map(e => ({ id: this.store.opaqueId(e.id), reference: referenceFor(e), revision: e.revision }));
  }
  private provenance(entryId: string, source: CalendarVerifiedMessage, quote: string): CalendarProvenance {
    return { sourceId: entryId, label: 'Message d’Owner', observedAt: source.at, conversationId: source.conversationId, messageId: source.messageId, commandId: null,
      nativeMessage: { provider: source.provider, sessionId: source.sessionId, messageId: source.messageId }, quote };
  }
  private link(eventId: string, entryId: string, provenance: CalendarProvenance) {
    this.store.db.prepare('INSERT OR IGNORE INTO calendar_event_provenance VALUES(?,?,?)').run(eventId, entryId, JSON.stringify(provenance));
  }
  extract(source: CalendarVerifiedMessage, text: string, candidates: CalendarProposalCandidate[], createdBy: CalendarExtraction['createdBy']): CalendarExtractionReceipt {
    if (source.author !== 'user' || source.contentHash !== calendarHash(text)) throw new CalendarError('CALENDAR_HUMAN_SOURCE_REQUIRED', 403);
    const id = extractionKey(source);
    const { extraction, replayed } = this.store.transaction(() => {
      const existing = this.get(id);
      if (existing) {
        // The privacy filter can remove text on the deferred path. Native identity, not a text digest, owns reuse.
        return { extraction: existing, replayed: true };
      }
      let previous = -1;
      for (const candidate of candidates) {
        const offset = text.indexOf(candidate.quote);
        if (offset < 0 || offset < previous) throw new CalendarError('CALENDAR_QUOTE_INVALID', 400);
        previous = offset;
      }
      const extraction: CalendarExtraction = { id, schemaVersion: 1, source, createdBy, createdAt: this.store.clock().toISOString(), entries: [] };
      for (const [index, candidate] of candidates.entries()) {
        const ordinal = index + 1, entryId = `${id}#${ordinal}`, provenance = this.provenance(entryId, source, candidate.quote);
        const target = candidate.kind === 'create' ? null : this.resolve(candidate.reference);
        if (target?.source === 'board' && target.type === 'perso') throw new CalendarError('CALENDAR_PERSONAL_READ_ONLY', 403);
        let eventId: string;
        if (candidate.kind === 'reference') { eventId = target!.id; this.link(eventId, entryId, provenance); }
        else {
          if (candidate.kind === 'change' && target!.revision !== candidate.expectedRevision) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
          const item = this.store.createInTransaction({ requestId: id, item: candidate.item, reminders: candidate.reminders }, 'proposed', provenance, 'agent', createdBy, `board:${entryId}`);
          item.proposal = { extractionId: id, ordinal, kind: candidate.kind, reference: candidate.kind === 'change' ? candidate.reference : null,
            expectedRevision: candidate.kind === 'change' ? candidate.expectedRevision : null };
          this.store.save(item); eventId = item.id;
        }
        extraction.entries.push({ id: entryId, ordinal, kind: candidate.kind, quote: candidate.quote, eventId, reference: candidate.kind === 'create' ? null : candidate.reference });
      }
      this.store.db.prepare('INSERT INTO calendar_extractions VALUES(?,?,?,?,?)').run(id, source.provider, source.sessionId, source.messageId, JSON.stringify(extraction));
      return { extraction, replayed: false };
    });
    const ids = new Set(extraction.entries.map(e => this.matched(e.eventId))), enabled = new Set(this.store.settings().calendars.filter(c => c.enabled).map(c => c.id));
    const events = this.decorate(this.all()).filter(e => ids.has(e.id) && enabled.has(e.calendarId)).map(e => this.agentEvent(e));
    const visible = new Set(events.filter(e => e.access === 'titles').map(e => e.id));
    // Quotes and references in a replay can reveal a title even when its event projection is busy.
    return { extraction: { ...extraction, entries: extraction.entries.filter(e => visible.has(this.store.opaqueId(this.matched(e.eventId)))) }, replayed, events };
  }
  decorate(events: CalendarEvent[]): CalendarEvent[] {
    const enabled = new Set(this.store.settings().calendars.filter(c => c.enabled).map(c => c.id));
    return events.filter(e => e.sourceState !== 'matched').map(event => {
      const rows = this.store.db.prepare('SELECT payload FROM calendar_event_provenance WHERE event_id=? ORDER BY entry_id').all(event.id) as { payload: string }[];
      const createdBy = event.createdBy ?? (event.proposal ? this.get(event.proposal.extractionId)?.createdBy : undefined);
      const result = { ...event, ...(createdBy ? { createdBy } : {}), ...(rows.length ? { additionalProvenance: rows.map(r => JSON.parse(r.payload)) } : {}) };
      if (!event.proposal) return result;
      const declined = new Set((this.store.db.prepare("SELECT target_id FROM calendar_match_decisions WHERE proposal_id=? AND decision='distinct'").all(event.id) as { target_id: string }[]).map(r => r.target_id));
      const matches = event.proposal.kind === 'create' && event.state === 'proposed' ? events.filter(other => other.id !== event.id && other.state !== 'dropped' && other.sourceState !== 'matched' && enabled.has(other.calendarId) && !declined.has(other.id)
        && other.start.slice(0, 10) === event.start.slice(0, 10) && (event.link && other.link === event.link || other.title.trim().toLocaleLowerCase() === event.title.trim().toLocaleLowerCase())).slice(0, 3).map(targetView) : [];
      let target: CalendarMatchTarget | null = null;
      if (event.proposal.reference) try { const resolved = this.resolve(event.proposal.reference); if (enabled.has(resolved.calendarId)) target = targetView(resolved); } catch { /* Missing source stays unresolved. */ }
      return { ...result, proposal: { ...event.proposal, target, matchCandidates: matches } };
    });
  }
  private retire(proposal: CalendarEvent, target: CalendarEvent) {
    this.store.db.prepare("INSERT INTO calendar_match_decisions VALUES(?,?,'same') ON CONFLICT(proposal_id,target_id) DO UPDATE SET decision='same'").run(proposal.id, target.id);
    this.store.updateInTransaction(proposal.id, { requestId: proposal.id, expectedRevision: proposal.revision, changes: { state: 'dropped' } });
    this.store.save({ ...this.store.item(proposal.id), sourceState: 'matched' });
    this.link(target.id, proposal.provenance.sourceId, proposal.provenance);
    for (const row of this.store.db.prepare('SELECT entry_id,payload FROM calendar_event_provenance WHERE event_id=?').all(proposal.id) as { entry_id: string; payload: string }[]) this.link(target.id, row.entry_id, JSON.parse(row.payload));
  }
  match(id: string, raw: unknown) {
    const input = CalendarMatchSchema.parse(raw), hash = calendarHash(['match', id, input]);
    return this.store.transaction(() => {
      const prior = this.store.prior(input.requestId, hash); if (prior) return prior;
      const proposal = this.store.item(id), target = this.target(input.targetId);
      if (!proposal.proposal || proposal.state !== 'proposed' || proposal.sourceState === 'matched' || target.id === id || target.state === 'dropped') throw new CalendarError('CALENDAR_MATCH_INVALID', 400);
      if (proposal.revision !== input.expectedRevision || target.revision !== input.expectedTargetRevision) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
      if (input.decision === 'same') this.retire(proposal, target);
      else {
        this.store.db.prepare("INSERT INTO calendar_match_decisions VALUES(?,?,'distinct') ON CONFLICT(proposal_id,target_id) DO UPDATE SET decision='distinct'").run(id, target.id);
        this.store.save({ ...proposal, revision: String(Number(proposal.revision) + 1) });
      }
      const item = this.decorate(this.all()).find(e => e.id === (input.decision === 'same' ? target.id : id))!;
      return this.store.receipt(input.requestId, hash, { commandId: null, replayed: false, item });
    });
  }
  acceptChange(id: string, input: CalendarItemUpdate) {
    const hash = calendarHash(['accept-change', id, input]);
    return this.store.transaction(() => {
      const prior = this.store.prior(input.requestId, hash); if (prior) return prior;
      const proposal = this.store.item(id), ref = proposal.proposal?.reference;
      if (!ref || proposal.state !== 'proposed' || proposal.revision !== input.expectedRevision) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
      const target = this.resolve(ref);
      if (target.source !== 'board') throw new CalendarError('CALENDAR_SOURCE_READ_ONLY', 403);
      if (Object.keys(input.changes).some(k => k !== 'state')) throw new CalendarError('CALENDAR_CHANGE_ACCEPT_STATE_ONLY', 400);
      const { title, start, end, allDay, due, type, link } = proposal;
      const item = this.store.updateInTransaction(target.id, { ...input, expectedRevision: proposal.proposal!.expectedRevision!, changes: { title, start, end, allDay, due, type, link }, reminders: input.reminders });
      this.retire(proposal, item);
      return this.store.receipt(input.requestId, hash, { commandId: null, replayed: false, item: this.decorate([item])[0] });
    });
  }
}
