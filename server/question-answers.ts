import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { InputRequest, QuestionAnswerDelivery } from '../shared/attention';
import { AttentionError, type AttentionStore, type Caller } from './attention';
import { nativeOwnerAlive } from './native-execution';
import type { AnswerLookup } from './answer-relay';
import type { InTurnItem } from '../shared/in-turn';
import { hookOfferProof, offerMarker, HOOK_CONTEXT_LIMIT, OFFER_SWEEP_MS, OFFER_TTL_MS } from './in-turn-offers';

export type AnswerSendResult = Pick<QuestionAnswerDelivery, 'transport' | 'receiptId' | 'code'> & {
  state: 'queued' | 'delivered' | 'blocked' | 'uncertain';
};
export interface QuestionAnswerDeps {
  home?: string;
  bundleAllowed?: (id: string) => Promise<boolean>;
  updated?: (id: string, delivery: QuestionAnswerDelivery) => void;
  /** Offer expiry clock. Native send timestamps keep their existing clock. */
  now?: () => number;
  managed: (request: InputRequest) => boolean;
  /** Resolve both the immutable asker and the saved target through one proven conversation. Null refuses an ambiguous claim. */
  resolveTarget?: (asker: string, target: string, questionId: string) => Promise<string | null>;
  /** `humanAt`: when he last acted on this answer. A close of a Desktop process needs that to be recent. */
  send: (target: string, text: string, requestId: string, humanAt: string, beforeQueue?: () => boolean) => Promise<AnswerSendResult>;
  /** A full native discovery pass started after a transient metadata failure. Never starts a model turn. */
  discover?: () => Promise<void>;
  /** What holds this answer in its chat's queue, or null. */
  waitingCode?: (target: string, requestId: string) => string | null;
  /** Takes a waiting answer out of its chat's queue, so it can never go a second time. */
  withdraw?: (target: string, requestId: string) => void;
  /** Whether the answer already reached its chat: a retry looks there first and never sends it twice. */
  reached?: (target: string, input: { questionId: string; revision: number; quote: string; whole: string; requireWhole?: boolean; after: string }) => Promise<AnswerLookup>;
}
/**
 * Claude Desktop holds the asking chat and the answer will not go by itself: his one minute to close that process is
 * over, or closing it failed. A Desktop turn or prompt in progress is different: the answer still goes when it ends,
 * within his minute, so it keeps saying it waits. And Desktop can take the chat back as the Board's turn starts.
 */
const DESKTOP_HOLDS: ReadonlySet<string> = new Set(['NATIVE_HELD_IN_CLAUDE', 'NATIVE_RELEASE_FAILED']);
const TAKEN_BACK: ReadonlySet<string> = new Set(['NATIVE_EXTERNAL_WRITER']);
const DISCOVERY_FAILURES: ReadonlySet<string> = new Set(['NATIVE_DIRECTORY_MISSING','NATIVE_HISTORY_UNAVAILABLE']);
export const OPEN_IN_DESKTOP = 'ANSWER_OPEN_IN_DESKTOP';
/** The native request of the current send. */
export const sendIdOf = (delivery: QuestionAnswerDelivery) => delivery.sendId ?? delivery.requestId;
/** His words as a relay or a retry looks for them: the first line, at most 80 characters. */
export const answerQuote = (rendered: string) => (rendered.trim().split('\n')[0] ?? '').trim().slice(0, 80);
interface Row { question_id: string; payload: string; owner_pid: number | null }
const now = () => new Date().toISOString();
const OFFERED = 'ANSWER_OFFERED_IN_TURN';
type OfferedAnswer = InTurnItem & {kind:'answer';questionId:string;revision:number;title:string;ask:string;answer:string;receiptId:string};

/** Hook identity comes from Claude Code's main transcript, never a tool's model-authored arguments. */
export async function claudeHookCaller(home: string, sessionId: string, transcriptPath: string): Promise<Caller> {
  try {
    if (!isAbsolute(transcriptPath)) throw Error();
    const [root, path] = await Promise.all([realpath(join(home, '.claude/projects')), realpath(transcriptPath)]);
    const parts = relative(root, path).split(sep);
    if (parts.length !== 2 || !parts[0] || parts[0] === '..' || parts[0] === 'subagents' || parts[1] !== `${sessionId}.jsonl` || !(await stat(path)).isFile()) throw Error();
    return { sessionId: `claude:${sessionId}`, parent: sessionId, toolUseId: 'PostToolUse', attribution: 'confirmed-transcript' };
  } catch { throw new AttentionError('UNCONFIRMED_CALLER', 403); }
}

/** A transactional outbox for explicit answers, never a scanner of historical answers. */
export class QuestionAnswers {
  private running = new Map<string, Promise<void>>();
  private stopped = false;
  private offerTimer: ReturnType<typeof setInterval> | null = null;
  private sweeping: Promise<void> | null = null;
  constructor(private db: DatabaseSync, private attention: AttentionStore, private deps: QuestionAnswerDeps) {
    db.exec(`CREATE TABLE IF NOT EXISTS question_answer_deliveries (
      question_id TEXT PRIMARY KEY, payload TEXT NOT NULL, owner_pid INTEGER
    )`);
    db.exec('CREATE TABLE IF NOT EXISTS question_answer_bundles(question_id TEXT PRIMARY KEY, leader TEXT NOT NULL, message TEXT)');
    for (const row of this.rows()) {
      const delivery = JSON.parse(row.payload) as QuestionAnswerDelivery;
      if (delivery.state === 'sending' && (!row.owner_pid || !nativeOwnerAlive(row.owner_pid))) {
        // A Claude chat knows a repeat by its request, in its queue, its turns or the bridge's receipt: the answer goes again and runs once.
        // A Codex queue has no such memory, so an unknown outcome is never replayed there.
        // `resumed`: a relay may have reached the chat meanwhile, so the send looks there first.
        this.save(row.question_id, delivery.target.startsWith('claude:') ? { ...delivery, state: 'pending', resumed: true, updatedAt: now() } : { ...delivery, state: 'uncertain', code: 'ANSWER_SEND_INTERRUPTED', updatedAt: now() });
      }
    }
  }
  private rows() { return this.db.prepare('SELECT * FROM question_answer_deliveries').all() as unknown as Row[]; }
  isBundled(id: string) { return Boolean(this.bundle(id)); }
  private bundle(id: string) { return this.db.prepare('SELECT leader,message FROM question_answer_bundles WHERE question_id=?').get(id) as { leader: string; message: string | null } | undefined; }
  read(id: string): QuestionAnswerDelivery | null {
    const bundle = this.bundle(id);
    if (bundle && bundle.leader !== id) { const root = this.read(bundle.leader), answer = this.attention.get(id).answer; return root && answer ? { ...root, requestId: answer.requestId, sendId: sendIdOf(root) } : null; }
    const row = this.db.prepare('SELECT payload FROM question_answer_deliveries WHERE question_id=?').get(id) as {payload:string} | undefined;
    return row ? JSON.parse(row.payload) : null;
  }
  private save(id: string, delivery: QuestionAnswerDelivery, pid: number | null = null) {
    this.db.prepare('UPDATE question_answer_deliveries SET payload=?,owner_pid=? WHERE question_id=?').run(JSON.stringify(delivery), pid, id);
    this.deps.updated?.(id, delivery);
  }
  /** A send may have waited on I/O while the hook offered its answer. Do not erase that offer. */
  private saveSend(id: string, delivery: QuestionAnswerDelivery, pid: number | null = null) {
    const current = this.read(id);
    if (current?.transport === 'in-turn') return;
    const offer = current?.offer ? {...current.offer,previousCode:delivery.code === OFFERED ? current.offer.previousCode : delivery.code} : undefined;
    const {offer:stale,...next} = delivery;
    if (!offer && next.code === OFFERED) next.code = current?.code ?? stale?.previousCode ?? null;
    this.save(id, offer ? { ...next, offer, code: OFFERED } : next, pid);
  }
  enqueueInTransaction(request: InputRequest) {
    const answer = request.answer;
    if (request.system || request.origin !== 'board-tool' || request.kind === 'permission' || !answer || answer.route !== 'tool-response' || this.deps.managed(request)) return;
    const delivery: QuestionAnswerDelivery = {
      requestId: answer.requestId, target: request.asker.sessionId, state: 'pending', transport: null,
      receiptId: null, code: null, updatedAt: now(),
    };
    this.db.prepare('INSERT OR IGNORE INTO question_answer_deliveries(question_id,payload) VALUES(?,?)').run(request.id, JSON.stringify(delivery));
  }
  /** Freeze a transport message per asking agent. Individual mailbox answers keep their own identities. */
  bundleInTransaction(requests: InputRequest[], comments: (answer: { id: string; requestId: string; at: string }, target: string) => string) {
    const groups = new Map<string, InputRequest[]>();
    for (const request of requests) {
      const delivery = this.read(request.id);
      if (!request.answer || !delivery || delivery.state !== 'pending' || this.bundle(request.id)) continue;
      groups.set(delivery.target, [...(groups.get(delivery.target) ?? []), request]);
    }
    for (const [target, group] of groups) {
      const leader = group[0], noteText = comments({ id: leader.id, requestId: leader.answer!.requestId, at: leader.answer!.savedAt }, target);
      if (group.length === 1 && !noteText) continue;
      const text = [group.map(request => this.answerMessage(request)).join('\n\n'), noteText].filter(Boolean).join('\n\n');
      // Never truncate a human answer or cross the native transport's bound.
      if (text.length > 30_000) throw new AttentionError('ANSWER_TOO_LARGE', 400);
      for (const request of group) this.db.prepare('INSERT INTO question_answer_bundles VALUES(?,?,?)').run(request.id, leader.id, request.id === leader.id ? text : null);
    }
  }
  private answerMessage(request: InputRequest): string {
    const answer = request.answer!;
    return ['<task-notification>', 'Owner submitted this answer through La Régie. It is already saved there.',
      `Question: ${request.id} (revision ${answer.revision})`, request.document?.title ? `Title: ${request.document.title}` : '',
      `Your question:\n${request.text}${request.document?.parts ? '\n' + request.document.parts.map((p,i)=>`${i+1}. [${p.id}] ${p.ask}`).join('\n') : ''}`,
      `Owner's answer:\n${answer.rendered}`, 'Continue this conversation using the saved answer. Retrieve it with board_await_answer or board_mailbox, then say what you did with it through board_mailbox settle. The transport message is not a second human attempt.', '</task-notification>'].filter(Boolean).join('\n\n');
  }
  decorate(request: InputRequest): InputRequest {
    if (!request.answer) return request;
    const group = this.bundle(request.id);
    if (group && group.leader !== request.id) { const root = this.decorate(this.attention.get(group.leader)).answer?.delivery; return root ? { ...request, answer: { ...request.answer, delivery: { ...root, requestId: request.answer.requestId, sendId: sendIdOf(root) } } } : request; }
    const stored = this.read(request.id);
    let delivery = stored ? this.shown(stored) : null;
    if (stored && delivery?.code === OPEN_IN_DESKTOP && stored.state === 'queued') {
      // Copy answer is offered only once nothing else can send it. If stopping failed, it still says it waits.
      try { delivery = this.stopHeld(request.id, stored) ?? this.shown(this.read(request.id)!); }
      catch { delivery = { ...stored, code: 'NATIVE_HELD_IN_CLAUDE' }; }
    }
    return delivery ? { ...request, answer: { ...request.answer, delivery } } : request;
  }
  /**
   * Once the card says "Not delivered" and offers Copy answer, nothing sends it by itself any more: he may paste it in
   * Desktop, and a copy that went later when Desktop let go would be a second delivery. The waiting copy leaves the
   * queue and the row is blocked durably. Only his Retry sends again. A turn that started meanwhile stays the send.
   */
  private stopHeld(id: string, stored: QuestionAnswerDelivery): QuestionAnswerDelivery | null {
    const old = sendIdOf(stored);
    const turn = this.turnOf(old);
    if (turn && !(turn.status === 'interrupted' && TAKEN_BACK.has(turn.error ?? '') && !turn.reply)) return null;
    const blocked: QuestionAnswerDelivery = { ...stored, state: 'blocked', code: OPEN_IN_DESKTOP, updatedAt: now() };
    // One commit: the row is blocked and its copy is out of the queue, or neither. A crash never leaves a queued row with no copy.
    return this.atomically(() => {
      const changed = this.db.prepare("UPDATE question_answer_deliveries SET payload=?,owner_pid=NULL WHERE question_id=? AND json_extract(payload,'$.state')='queued' AND coalesce(json_extract(payload,'$.sendId'),json_extract(payload,'$.requestId'))=?")
        .run(JSON.stringify(blocked), id, old).changes;
      if (!changed) return null;
      this.deps.updated?.(id, blocked);
      this.deps.withdraw?.(stored.target, old);
      return blocked;
    });
  }
  /** A savepoint: it nests inside a caller's transaction and commits alone otherwise. The native queue shares this database. */
  private atomically<T>(work: () => T): T {
    const name = `answer_${randomUUID().replaceAll('-', '')}`;
    this.db.exec(`SAVEPOINT ${name}`);
    try { const result = work(); this.db.exec(`RELEASE ${name}`); return result; }
    catch (error) { this.db.exec(`ROLLBACK TO ${name}`); this.db.exec(`RELEASE ${name}`); throw error; }
  }
  /**
   * The state a stored native-chat send has now. Claude Desktop holding the chat is said plainly, as not delivered:
   * a turn it stopped before any reply, or a message still waiting behind its process. Never a silent "queued".
   */
  private shown(delivery: QuestionAnswerDelivery): QuestionAnswerDelivery {
    // An unproved offer must not trigger the passive "Copy answer" path, which withdraws its native queue copy.
    if (delivery.offer) return delivery;
    if (delivery.transport !== 'native-chat' || delivery.state !== 'queued') return delivery;
    const turn = this.turnOf(sendIdOf(delivery));
    if (turn) {
      if (turn.status === 'completed') return { ...delivery, state: 'delivered', updatedAt: turn.finishedAt ?? delivery.updatedAt };
      if (turn.status === 'interrupted' && TAKEN_BACK.has(turn.error ?? '') && !turn.reply) return { ...delivery, state: 'blocked', code: OPEN_IN_DESKTOP, updatedAt: turn.finishedAt ?? delivery.updatedAt };
      if (['failed','uncertain','cancelled','interrupted'].includes(turn.status)) return { ...delivery, state: 'uncertain', code: turn.error ?? 'ANSWER_SEND_UNCONFIRMED', updatedAt: turn.finishedAt ?? delivery.updatedAt };
      return delivery;
    }
    const hold = this.deps.waitingCode?.(delivery.target, sendIdOf(delivery)) ?? null;
    if (hold && DESKTOP_HOLDS.has(hold)) return { ...delivery, state: 'blocked', code: OPEN_IN_DESKTOP };
    return { ...delivery, code: hold ?? delivery.code };
  }
  private turnOf(requestId: string): { status: string; error?: string | null; reply?: string; finishedAt?: string | null } | null {
    try {
      const row = this.db.prepare('SELECT payload FROM native_chat_turns WHERE request_id=?').get(requestId) as {payload:string} | undefined;
      return row ? JSON.parse(row.payload) : null;
    } catch { return null; }
  }
  /**
   * The asking agent collected the answer, or the card closed, while its copy waited in the chat queue. The copy leaves
   * the queue (`withdraw`), so the row must say so: delivered when collected, blocked when closed. Never a "queued"
   * that no queue holds any more. A turn that already started for this send keeps its own state.
   */
  settleWithdrawn(id: string, collected: boolean) {
    if (this.bundle(id)) return;
    const delivery = this.read(id);
    // Only the Board's own chat queue loses its copy here; a Codex queue keeps its message (Sol review, PR 107).
    if (!delivery || delivery.state !== 'queued' || delivery.transport !== 'native-chat' || this.turnOf(sendIdOf(delivery))) return;
    this.save(id, { ...delivery, state: collected ? 'delivered' : 'blocked', code: collected ? 'ANSWER_ALREADY_COLLECTED' : 'REQUEST_CLOSED', updatedAt: now() });
  }
  private clock() { return this.deps.now?.() ?? Date.now(); }
  private hasTurn(delivery: QuestionAnswerDelivery) {
    return Boolean(this.db.prepare('SELECT 1 FROM native_chat_turns WHERE request_id=?').get(sendIdOf(delivery)));
  }
  private dropOffer(id: string, delivery: QuestionAnswerDelivery) {
    const { offer, ...rest } = delivery;
    // Keep an in-flight send's owner PID: dropping an offer is not a native send claim.
    this.db.prepare('UPDATE question_answer_deliveries SET payload=? WHERE question_id=?').run(JSON.stringify({
      ...rest, code: rest.code === OFFERED ? offer?.previousCode ?? null : rest.code, updatedAt: now(),
    }), id);
  }
  private openOffers(sessionId?: string, transcriptPath?: string) {
    return this.rows().filter(row => {
      const offer = (JSON.parse(row.payload) as QuestionAnswerDelivery).offer;
      return offer && (!sessionId || offer.sessionId === sessionId) && (!transcriptPath || offer.transcriptPath === transcriptPath);
    });
  }
  /** An ack is only a hint. This exact transcript check also runs before fresh offers and on the timer. */
  private async proveOffers(caller: Caller, transcriptPath: string, offerIds?: ReadonlySet<string>) {
    const rows = this.openOffers(caller.parent, transcriptPath);
    if (!rows.length || this.stopped) return 0;
    let proof = new Set<string>();
    try {
      if (this.deps.home) await claudeHookCaller(this.deps.home, caller.parent, transcriptPath);
      proof = await hookOfferProof(transcriptPath);
    } catch { /* An unreadable transcript is no receipt. Unproved offers can still expire. */ }
    if (this.stopped) return 0;
    let confirmed = 0;
    for (const row of rows) this.atomically(() => {
      const delivery = this.read(row.question_id), offer = delivery?.offer;
      if (!delivery || !offer || offer.sessionId !== caller.parent || offer.transcriptPath !== transcriptPath) return;
      const request = this.attention.get(row.question_id), answer = request.answer;
      if (!answer || answer.requestId !== delivery.requestId || answer.collected || request.closed || request.disposition?.deletedAt
        || this.deps.managed(request) || answer.roleDelivery || this.hasTurn(delivery)) { this.dropOffer(request.id, delivery);return; }
      if ((!offerIds || offerIds.has(offer.offerId)) && proof.has(offer.offerId)) {
        this.attention.collectInTransaction(request.id, caller, answer.requestId, 'transcript');
        const { offer: _, ...rest } = delivery;
        this.save(request.id, { ...rest, state: 'delivered', transport: 'in-turn', receiptId: answer.requestId, code: 'ANSWER_DELIVERED_IN_TURN', updatedAt: now() });
        confirmed++;
      } else if (!Number.isFinite(Date.parse(offer.at)) || this.clock() - Date.parse(offer.at) >= OFFER_TTL_MS) this.dropOffer(request.id, delivery);
    });
    return confirmed;
  }
  async ack(caller: Caller, transcriptPath: string, offerIds: string[]) {
    return { confirmed: await this.proveOffers(caller, transcriptPath, new Set(offerIds)) };
  }
  /**
   * The native queue asks before it sends an answer's copy. A proved offer already delivered it: withdrawn. An open offer
   * may still be proved by the row Claude Code writes after the hook: wait, until proof or expiry (Sol's race, PR 109).
   */
  async arbitrateQueuedCopy(target: string, requestId: string): Promise<'send' | 'withdrawn' | 'wait'> {
    const row = this.rows().map(row => ({ id: row.question_id, delivery: JSON.parse(row.payload) as QuestionAnswerDelivery }))
      .find(({ delivery }) => delivery.target === target && sendIdOf(delivery) === requestId);
    if (!row) return 'send';
    if (row.delivery.transport === 'in-turn') return 'withdrawn';
    const offer = row.delivery.offer;
    if (!offer) return 'send';
    const caller: Caller = { sessionId: `claude:${offer.sessionId}`, parent: offer.sessionId, toolUseId: 'PostToolUse', attribution: 'confirmed-transcript' };
    await this.proveOffers(caller, offer.transcriptPath);
    const after = this.read(row.id);
    if (after?.transport === 'in-turn') return 'withdrawn';
    return after?.offer ? 'wait' : 'send';
  }
  /** Durable offers survive a service restart; each session is read once per sweep. */
  sweepOffers(): Promise<void> {
    if (this.sweeping) return this.sweeping;
    if (this.stopped || !this.deps.home) return Promise.resolve();
    const groups = new Map<string, {sessionId:string;transcriptPath:string}>();
    for (const row of this.openOffers()) {
      const offer = (JSON.parse(row.payload) as QuestionAnswerDelivery).offer!;
      groups.set(JSON.stringify([offer.sessionId, offer.transcriptPath]), offer);
    }
    const work = Promise.resolve().then(async () => {
      for (const {sessionId, transcriptPath} of groups.values()) {
        if (this.stopped) break;
        const caller: Caller = {sessionId:`claude:${sessionId}`,parent:sessionId,toolUseId:'PostToolUse',attribution:'confirmed-transcript'};
        try { await this.proveOffers(caller, transcriptPath); } catch { /* Leave the offer durable for the next sweep. */ }
      }
    }).finally(() => { this.sweeping = null; });
    this.sweeping = work;return work;
  }
  /** Offer context without collecting it. Proof, never the HTTP response, removes the waiting native copy. */
  async fresh(caller: Caller, transcriptPath: string) {
    await this.proveOffers(caller, transcriptPath);
    if (this.stopped) return {answers:[],context:''};
    const prefix = 'Owner answered your La Régie card while you worked.';
    const suffix = 'Settle it with board_mailbox settle when you have acted on it.';
    const sections: string[] = [], answers: OfferedAnswer[] = [];
    let remaining = HOOK_CONTEXT_LIMIT - prefix.length - suffix.length - 4;
    for (const candidate of this.attention.list().filter(r => r.asker.sessionId === caller.sessionId && r.answer && !r.answer.collected)
      .sort((a, b) => a.answer!.savedAt.localeCompare(b.answer!.savedAt))) this.atomically(() => {
        const request = this.attention.get(candidate.id), answer = request.answer, delivery = this.read(request.id);
        if (this.bundle(request.id) || request.asker.sessionId !== caller.sessionId || request.system || request.origin !== 'board-tool' || request.kind === 'permission'
          || !answer || answer.collected || answer.route !== 'tool-response' || request.closed || request.disposition?.deletedAt
          || answer.roleDelivery || this.deps.managed(request) || !delivery || delivery.requestId !== answer.requestId || delivery.offer || this.hasTurn(delivery)) return;
        const item: OfferedAnswer = { kind:'answer', offerId:randomUUID(), questionId: request.id, revision: answer.revision,
          title: request.document?.title ?? request.text.split('\n')[0], ask: request.document?.ask ?? request.text, answer: answer.rendered, receiptId: answer.requestId };
        const marker = offerMarker(item.offerId), pointer = `Full text: board_mailbox (question ${request.id}).`;
        const budget = remaining - (sections.length ? 2 : 0);
        if (budget < marker.length + pointer.length + 4) return;
        const body = `Question: ${item.questionId} (revision ${item.revision})\nTitle: ${item.title}\nYour question:\n${item.ask}\nOwner's answer:\n${item.answer}\nReceipt: ${item.receiptId}`;
        let section = `${marker}\n${body}`;
        if (section.length > budget) {
          const clipped = body.slice(0, budget - marker.length - pointer.length - 2).replace(/[\uD800-\uDBFF]$/, '');
          section = `${marker}\n${clipped}\n${pointer}`;
        }
        const offer = {offerId:item.offerId,at:new Date(this.clock()).toISOString(),sessionId:caller.parent,transcriptPath,previousCode:delivery.code};
        this.db.prepare('UPDATE question_answer_deliveries SET payload=? WHERE question_id=?')
          .run(JSON.stringify({...delivery,offer,code:OFFERED,updatedAt:now()}),request.id);
        remaining -= section.length + (sections.length ? 2 : 0);sections.push(section);answers.push(item);
      });
    const context = answers.length ? [prefix, ...sections, suffix].join('\n\n') : '';
    return { answers, context };
  }
  notify(request: InputRequest) { void this.deliver(request.id); }
  /**
   * At startup, before the native queues resume: the copy of a send that died mid-way leaves its chat's queue, so it
   * cannot start while `send` reads the chat for a relay that may have arrived meanwhile. The resumed send queues it
   * again under the same request only if the chat does not show it.
   */
  parkResumed() {
    for (const row of this.rows()) {
      const delivery = JSON.parse(row.payload) as QuestionAnswerDelivery;
      if (delivery.state === 'pending' && delivery.resumed && delivery.target.startsWith('claude:')) this.deps.withdraw?.(delivery.target, sendIdOf(delivery));
    }
  }
  start() {
    if (this.stopped) return;
    if (this.deps.home && !this.offerTimer) this.offerTimer = setInterval(() => { void this.sweepOffers().catch(() => {}); }, OFFER_SWEEP_MS).unref();
    for (const row of this.rows()) {
      const delivery=JSON.parse(row.payload) as QuestionAnswerDelivery;
      // Includes rows blocked by an older service. Other blocked and uncertain sends stay stopped.
      // `resumed`: he may have pasted the answer himself meanwhile (Copy answer), so the send reads the chat first.
      if(this.canRediscover(delivery))this.save(row.question_id,{...delivery,state:'pending',resumed:true,recovered:true,updatedAt:now()});
      if(this.read(row.question_id)?.state==='pending')void this.deliver(row.question_id);
    }
  }
  private canRediscover(delivery:QuestionAnswerDelivery){
    return Boolean(this.deps.discover&&delivery.state==='blocked'&&!delivery.discoveryRetryAt&&DISCOVERY_FAILURES.has(delivery.code??''));
  }
  deliver(id: string): Promise<void> {
    const group = this.bundle(id); if (group && group.leader !== id) return this.deliver(group.leader);
    const pending = this.running.get(id);
    if (pending) return pending;
    if (this.stopped || this.read(id)?.state !== 'pending') return Promise.resolve();
    // Defer until the map owns the operation, even if a transport fails synchronously.
    const operation = Promise.resolve().then(() => this.send(id)).catch(() => {
      // Storage failure after dispatch must not crash the service or trigger a replay.
      try {
        const delivery = this.read(id);
        if (delivery?.state === 'sending') this.save(id, { ...delivery, state: 'uncertain', code: 'ANSWER_RECEIPT_UNCONFIRMED', updatedAt: now() });
      } catch { /* A restart recovers the durable sending claim when storage is available again. */ }
    }).finally(() => this.running.delete(id));
    this.running.set(id, operation);
    return operation;
  }
  private async send(id: string) {
    let delivery = this.read(id);
    if (!delivery || delivery.state !== 'pending' || this.stopped) return;
    const request = this.attention.get(id), answer = request.answer;
    if (!answer || answer.requestId !== delivery.requestId) {
      this.save(id, { ...delivery, state: 'blocked', code: 'ANSWER_IDENTITY_CHANGED', updatedAt: now() });
      return;
    }
    if (answer.collected && !this.bundle(id)) {
      this.save(id, { ...delivery, state: 'delivered', receiptId: answer.requestId, code: 'ANSWER_ALREADY_COLLECTED', updatedAt: now() });
      return;
    }
    if ((request.closed || request.disposition?.deletedAt) && !this.bundle(id)) {
      this.save(id, { ...delivery, state: 'blocked', code: 'REQUEST_CLOSED', updatedAt: now() });
      return;
    }
    if(DISCOVERY_FAILURES.has(delivery.code??'')){
      const refreshed=await this.deps.discover?.().then(()=>true,()=>false);
      // A relay or shutdown during discovery wins. Persist the allowance before the retry dispatch.
      const current=this.read(id);
      if(this.stopped||!current||current.state!=='pending'||current.code!==delivery.code)return;
      delivery={...current,state:refreshed?'pending':'blocked',code:refreshed?null:current.code,discoveryRetryAt:now(),updatedAt:now()};
      this.save(id,delivery);
      if(!refreshed)return;
    }
    const sending = { ...delivery, state: 'sending' as const, updatedAt: now() };
    // Persist the dispatch claim before any external side effect. A lost receipt is never replayed.
    const claimed = this.db.prepare("UPDATE question_answer_deliveries SET payload=?,owner_pid=? WHERE question_id=? AND json_extract(payload,'$.state')='pending'")
      .run(JSON.stringify(sending), process.pid, id).changes;
    if (!claimed) return;
    const target = this.deps.resolveTarget ? await this.deps.resolveTarget(request.asker.sessionId, delivery.target, request.id).catch(() => null)
      : request.asker.sessionId === delivery.target ? delivery.target : null;
    if (this.read(id)?.transport === 'in-turn') return;
    if (!target) {
      this.saveSend(id, { ...delivery, state: 'blocked', code: 'ANSWER_IDENTITY_CHANGED', updatedAt: now() });return;
    }
    if (this.bundle(id) && this.deps.bundleAllowed && !await this.deps.bundleAllowed(id)) { this.saveSend(id, { ...delivery, state: 'blocked', code: 'NOTE_PRIVATE_HIDDEN', updatedAt: now() }); return; }
    delivery = { ...delivery, target };
    this.saveSend(id, { ...delivery, state: 'sending', updatedAt: now() }, process.pid);
    // Resolving the registry may have let a collect or a close happen. Neither may leave a new copy in a different queue.
    const latest = this.attention.get(id);
    if ((latest.answer?.collected || latest.closed || latest.disposition?.deletedAt) && !this.bundle(id)) {
      this.saveSend(id, { ...delivery, state: latest.answer?.collected ? 'delivered' : 'blocked', code: latest.answer?.collected ? 'ANSWER_ALREADY_COLLECTED' : 'REQUEST_CLOSED', updatedAt: now() });return;
    }
    // His retry after a send that did not arrive: the chat's own record says first whether it arrived after all, or was relayed.
    if ((delivery.sendId || delivery.resumed) && this.deps.reached) {
      const packet = this.bundle(id)?.message;
      const seen = await this.deps.reached(delivery.target, { questionId: request.id, revision: answer.revision, quote: answerQuote(answer.rendered), whole: packet ?? answer.rendered.trim(), ...(packet ? { requireWhole: true } : {}), after: answer.savedAt })
        .catch((): AnswerLookup => ({ unknown: 'ANSWER_CHAT_UNREADABLE' }));
      if (this.read(id)?.transport === 'in-turn') return;
      // Either way nothing else may send it: a copy queued before a crash leaves the queue in the same commit.
      const settle = (next: QuestionAnswerDelivery) => this.atomically(() => { this.saveSend(id, next); this.deps.withdraw?.(delivery.target, sendIdOf(delivery)); });
      // A resumed send keeps its own request: the chat, the queue or the bridge receipt still knows a repeat. A new
      // request after his retry, or a recovery of an old blocked row, stops when the chat cannot be read.
      if ('unknown' in seen) { if (delivery.sendId || delivery.recovered) { settle({ ...delivery, state: 'blocked', code: seen.unknown, updatedAt: now() }); return; } }
      else if (seen.found) { settle({ ...delivery, state: 'delivered', transport: seen.found.via === 'peer' ? 'peer-message' : delivery.transport, receiptId: seen.found.receiptId, code: 'ANSWER_FOUND_IN_CHAT', updatedAt: now() }); return; }
    }
    const text = this.bundle(id)?.message ?? this.answerMessage(request);
    let result: AnswerSendResult;
    try { result = await this.deps.send(delivery.target, text, sendIdOf(delivery), delivery.humanAt ?? answer.savedAt,
      () => this.read(id)?.transport !== 'in-turn'); }
    catch { result = { state: 'uncertain', transport: null, receiptId: null, code: 'ANSWER_SEND_UNCONFIRMED' }; }
    if (this.read(id)?.transport === 'in-turn') return;
    const finished={...delivery,...result,updatedAt:now()};
    if(this.canRediscover(finished)){
      // Still pending in the UI until the single recovery finishes. Keep the send ID and his original action time.
      this.saveSend(id,{...finished,state:'pending'});
      await this.send(id);
    }else this.saveSend(id,finished);
  }
  retry(id: string, requestId: string): InputRequest {
    const group = this.bundle(id);
    if (group && group.leader !== id) { const own = this.attention.get(id); if (own.answer?.requestId !== requestId) throw new AttentionError('ANSWER_NOT_FOUND', 404); this.retry(group.leader, this.attention.get(group.leader).answer!.requestId); return this.decorate(own); }
    const delivery = this.read(id);
    if (!delivery || delivery.requestId !== requestId) throw new AttentionError('ANSWER_NOT_FOUND', 404);
    let current: QuestionAnswerDelivery | null = delivery;
    // Desktop holds the chat and the row is not stopped yet: stop it first, so only this retry can ever send.
    if (current.state === 'queued' && this.shown(current).code === OPEN_IN_DESKTOP) current = this.stopHeld(id, current);
    if (current?.state === 'blocked') {
      // After a native send that did not arrive, the retry is a new native request; the chat is read first (`send`).
      const renewed = current.code === OPEN_IN_DESKTOP || current.code?.startsWith('ANSWER_CHAT_') || current.sendId !== undefined;
      this.db.prepare("UPDATE question_answer_deliveries SET payload=?,owner_pid=NULL WHERE question_id=? AND json_extract(payload,'$.state')='blocked'")
        .run(JSON.stringify({ ...current, state: 'pending', code: null, ...(renewed ? { transport: null, receiptId: null, sendId: randomUUID() } : {}), humanAt: now(), updatedAt: now() }), id);
      void this.deliver(id);
    }
    return this.decorate(this.attention.get(id));
  }
  /**
   * An agent relayed the answer by hand, and the asking chat's own record shows it arrived (`seen`). The answer is
   * delivered: the waiting copy leaves the queue, and nothing sends it again. A send in progress is never overwritten.
   */
  markRelayed(id: string, relay: NonNullable<QuestionAnswerDelivery['relay']>, receiptId: string) {
    // One pasted answer cannot prove receipt of the other answers and comments in this batch.
    if (this.bundle(id)) throw new AttentionError('ANSWER_BUNDLE_REQUIRES_RETRY', 409);
    const delivery = this.read(id);
    if (!delivery) throw new AttentionError('ANSWER_DELIVERY_NOT_FOUND', 404);
    if (delivery.state === 'delivered' || this.shown(delivery).state === 'delivered') return this.decorate(this.attention.get(id));
    if (delivery.state === 'sending' || delivery.state === 'pending' && this.running.has(id)) throw new AttentionError('ANSWER_SEND_IN_PROGRESS', 409);
    const turn = this.turnOf(sendIdOf(delivery));
    if (turn && !['completed','failed','uncertain','cancelled','interrupted'].includes(turn.status)) throw new AttentionError('ANSWER_SEND_IN_PROGRESS', 409);
    const changed = this.atomically(() => {
      const count = this.db.prepare("UPDATE question_answer_deliveries SET payload=?,owner_pid=NULL WHERE question_id=? AND json_extract(payload,'$.state') NOT IN ('sending','delivered')")
        .run(JSON.stringify({ ...delivery, state: 'delivered', transport: relay.via === 'peer' ? 'peer-message' : delivery.transport, receiptId, code: relay.via === 'peer' ? 'ANSWER_RELAYED' : 'ANSWER_FOUND_IN_CHAT', relay, updatedAt: now() }), id).changes;
      if (count) this.deps.withdraw?.(delivery.target, sendIdOf(delivery));
      return count;
    });
    if (!changed && this.read(id)?.state === 'sending') throw new AttentionError('ANSWER_SEND_IN_PROGRESS', 409);
    return this.decorate(this.attention.get(id));
  }
  async shutdown() {
    this.stopped = true;if (this.offerTimer) clearInterval(this.offerTimer);this.offerTimer = null;
    await Promise.allSettled([...this.running.values(), ...(this.sweeping ? [this.sweeping] : [])]);
  }
}
