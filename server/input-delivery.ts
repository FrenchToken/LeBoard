import { createHash, randomBytes } from 'node:crypto';
import type { DeliveryIncident } from '../shared/attention';
import { AskSchema, AttentionError, type AttentionStore, type Caller } from './attention';
import { confirmCaller, mainTranscript, sameArgs, transcriptSignature, TRANSCRIPT_TOO_LARGE_HINT, type ToolExpectation, type ToolIdentity } from './native-inputs';
import { setTimeout as delay } from 'node:timers/promises';
import { ticketDocument } from '../scripts/ticket-question.mjs';
import { ownsCard } from './card-owner';
import { ColdReaderRefusalError } from './cold-reader';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const VERIFICATION_MS = 120_000;
type Status = 'verifying' | 'confirmed' | 'expired';
interface Delivery {
  id: string; identity: string; input: string; input_hash: string; created: number; deadline: number;
  status: Status; owner: string | null;
}
interface Capability {
  hash: string; question_id: string; identity: string; deadline: number;
  status: 'verifying' | 'active' | 'rejected'; caller: string | null;
}
export type InputOperation = 'mailbox' | 'cancel' | 'revise' | 'link-answer';
interface Operation {
  id: string; identity: string; action: InputOperation; input: string; deadline: number;
  status: 'verifying' | 'applied' | 'failed'; result: string | null; code: string | null;
}
const operationTool: Record<InputOperation, string> = { mailbox: 'board_mailbox', cancel: 'board_cancel_question', revise: 'board_revise_question', 'link-answer': 'board_link_answer' };
const operationCall = (action: InputOperation, input: Record<string, unknown>): ToolExpectation => ({ tools: [operationTool[action]],
  accept: (tool,args) => {
    if (input.tokenHash === undefined) return sameArgs(input)(tool,args);
    const {tokenHash,...expected}=input,{token,...received}=args;
    return typeof token==='string' && digest(token)===tokenHash && sameArgs(expected)(tool,received);
  } });
/** No Claude Code or Codex transcript of this session exists on this Mac: no wait can prove it. */
export const CALLER_HINT = 'The Board found no Claude Code or Codex transcript for this session. Call Board tools from a native Claude Code or Codex session; a declared session id is never enough.';
/** The session is known, but this exact call did not reach its transcript within the bounded wait. */
export const FLUSH_HINT = 'The Board did not find this exact call in your own transcript in time. Claude Code writes a call row a few seconds after the call starts. Repeat the same call once.';
/** #328: the call's own row is in the transcript, with other arguments. A repeat cannot pass; nothing was applied. */
export const MISMATCH_HINT = 'The Board found this call in your own transcript, but with other arguments than the ones it received. Nothing was applied.';
/**
 * Claude Code writes a tool-call row to the transcript after the call has started, not before. Observed delays on
 * 8 Nov 2026: often under one second, about 3.5 seconds in a long session, 5.6 seconds at the 90th percentile of
 * successful mailbox calls. Eight seconds covers that tail and stays under the helper's 12-second request timeout.
 */
export const PROOF_WAIT_MS = 8000;
export interface VerificationResult {
  id: string; questionId: string; status: 'verifying' | 'delivery-failed';
  code?: 'UNCONFIRMED_CALLER' | 'VERIFICATION_EXPIRED' | 'MANAGED_RUN_CAPABILITY_REQUIRED';
}
interface Options {
  now?: () => number;
  confirm?: (home: string, identity: ToolIdentity, expect?: ToolExpectation) => Promise<Caller>;
  autoStart?: boolean;
  /** True while a Board turn holds this thread. A sweep then waits, while a call gets its refusal from the card store. */
  held?: (identity: ToolIdentity) => boolean;
  qualify?: (caller: Caller) => Promise<Caller>;
  applyOperation?: (action: InputOperation, input: Record<string, unknown>, caller: Caller, ready: () => void) => Promise<unknown>;
  /** Tests can shorten the bounded transcript wait; production waits at most PROOF_WAIT_MS. */
  proofWaitMs?: number;
  /** Runs after caller/conflict checks and before persisting an ask card (used by the cold reader). */
  beforeAsk?: (caller: Caller | null, input: ReturnType<typeof AskSchema.parse>) => Promise<void>;
}

/** The HTTP input that the helper builds from a native ask call, after the server's ticket transform. */
function askFromCall(tool: string, args: Record<string, unknown>) {
  const { waitSeconds: _wait, ...rest } = args;
  if (tool !== 'board_ask_ticket') return rest;
  const { requestId, answerIn, ...fields } = rest;
  return { requestId, ...(answerIn !== undefined ? { answerIn } : {}), document: ticketDocument(fields) };
}
/** The native call that asked this card: board_ask_human or board_ask_ticket with the same request and content. */
const askCall = (requestId: string, inputHash: string): ToolExpectation => ({ tools: ['board_ask_human', 'board_ask_ticket'], fields: { requestId },
  accept: (tool, args) => digest(JSON.stringify(AskSchema.parse(askFromCall(tool, args)))) === inputHash });
/** An old helper without a question token: the call must be this exact operation on this card. */
function oldHelperCall(id: string, call: { action: string; input: Record<string, unknown> }): ToolExpectation {
  if (call.action === 'revise') return { tools: ['board_revise_question'], fields: { questionId: id }, accept: sameArgs(call.input) };
  if (call.action === 'cancel') return { tools: ['board_cancel_question'], fields: { questionId: id }, accept: sameArgs(call.input) };
  if (call.action === 'link-answer') return { tools: ['board_link_answer'], fields: { questionId: id }, accept: sameArgs(call.input) };
  // poll, collect and disconnect run inside the ask or await call that owns them.
  return { tools: ['board_await_answer', 'board_ask_human', 'board_ask_ticket'], maxAgeMs: 10 * 60_000,
    accept: (tool, args) => tool === 'board_await_answer' ? args.questionId === id : `input:${String(args.requestId)}` === id };
}

/** Durable attribution before publication. Capabilities never enter the public question payload. */
export class InputDelivery {
  private now: () => number;
  private confirm: (home: string, identity: ToolIdentity, expect?: ToolExpectation) => Promise<Caller>;
  private automatic: boolean;
  private held: (identity: ToolIdentity) => boolean;
  private qualify: (caller: Caller) => Promise<Caller>;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<void> | null = null;
  constructor(private home: string, private attention: AttentionStore, private options: Options = {}) {
    this.now = options.now ?? Date.now;
    this.qualify = options.qualify ?? (async caller => caller);
    const confirm = options.confirm ?? confirmCaller;
    this.confirm = async (home, identity, expect) => this.qualify(await confirm(home, identity, expect));
    this.automatic = options.autoStart !== false;
    this.held = options.held ?? (() => false);
    attention.db.exec(`
      CREATE TABLE IF NOT EXISTS input_deliveries (
        id TEXT PRIMARY KEY, identity TEXT NOT NULL, input TEXT NOT NULL, input_hash TEXT NOT NULL,
        created INTEGER NOT NULL, deadline INTEGER NOT NULL, status TEXT NOT NULL, owner TEXT
      );
      CREATE TABLE IF NOT EXISTS input_capabilities (
        hash TEXT PRIMARY KEY, question_id TEXT NOT NULL, identity TEXT NOT NULL,
        deadline INTEGER NOT NULL, status TEXT NOT NULL, caller TEXT
      );
      CREATE INDEX IF NOT EXISTS input_capabilities_pending ON input_capabilities(status);
      CREATE TABLE IF NOT EXISTS input_delivery_incidents (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS input_incident_calls (incident_id TEXT, call_id TEXT, PRIMARY KEY(incident_id,call_id));
      CREATE TABLE IF NOT EXISTS input_operations (
        id TEXT PRIMARY KEY, identity TEXT NOT NULL, action TEXT NOT NULL, input TEXT NOT NULL,
        deadline INTEGER NOT NULL, status TEXT NOT NULL, result TEXT, code TEXT
      );
    `);
    this.schedule();
  }
  stop() { this.automatic = false; if (this.timer) clearTimeout(this.timer); this.timer = null; }
  private row(id: string) {
    return this.attention.db.prepare('SELECT * FROM input_deliveries WHERE id=?').get(id) as unknown as Delivery | undefined;
  }
  private schedule() {
    if (!this.automatic || this.timer) return;
    try {
      const pending = this.attention.db.prepare("SELECT 1 FROM input_deliveries WHERE status='verifying' UNION ALL SELECT 1 FROM input_capabilities WHERE status='verifying' UNION ALL SELECT 1 FROM input_operations WHERE status='verifying' LIMIT 1").get();
      if (!pending) return;
    } catch { return; } // The owning service may already have closed its database.
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.verify().catch(() => {}).finally(() => this.schedule());
    }, 1000);
    this.timer.unref();
  }
  incidents(includeResolved=false): DeliveryIncident[] {
    return (this.attention.db.prepare('SELECT payload FROM input_delivery_incidents ORDER BY rowid DESC LIMIT 200').all() as { payload: string }[])
      .map(row => JSON.parse(row.payload) as DeliveryIncident).filter(incident=>includeResolved||!incident.resolution);
  }
  /** What Owner sees: a refused call whose card reached the Board anyway is not a lost question. */
  undelivered(): DeliveryIncident[] {
    const delivered=new Set((this.attention.db.prepare('SELECT id,owner FROM input_requests').all() as {id:string;owner:string}[])
      .map(card=>{const [provider,parent]=card.owner.split(':');return digest(JSON.stringify([provider,parent,card.id]));}));
    return this.incidents().filter(incident=>!delivered.has(incident.id));
  }
  /** Only callers verified by the managed runtime can use this synchronous publication path. */
  private assertAskRow(caller:Caller,input:ReturnType<typeof AskSchema.parse>){
    const id=`input:${input.requestId}`,creationHash=digest(JSON.stringify(input));
    const prior=this.attention.db.prepare('SELECT owner,creation_hash FROM input_requests WHERE id=?').get(id) as { owner:string; creation_hash:string }|undefined;
    if(prior&&(!ownsCard(caller,prior.owner,id)||prior.creation_hash!==creationHash))throw new AttentionError('QUESTION_CONFLICT');
    if(!prior&&input.follows){const p=this.attention.get(input.follows);if(!ownsCard(caller,p.asker.sessionId,p.id,p.asker.role))throw new AttentionError('QUESTION_OWNER',403);}
  }
  assertCanAskVerified(caller:Caller,raw:unknown){
    const input=AskSchema.parse(raw),id=`input:${input.requestId}`,delivery=this.row(id);
    if(delivery&&delivery.input_hash!==digest(JSON.stringify(input)))throw new AttentionError('QUESTION_CONFLICT');
    if(delivery?.owner&&!ownsCard(caller,delivery.owner,id))throw new AttentionError('QUESTION_OWNER',403);
    this.assertAskRow(caller,input);
    return input;
  }
  askVerified(caller:Caller,raw:unknown){
    const input=AskSchema.parse(raw),id=`input:${input.requestId}`,delivery=this.row(id);
    if(delivery&&delivery.input_hash!==digest(JSON.stringify(input)))throw new AttentionError('QUESTION_CONFLICT');
    if(delivery?.owner&&!ownsCard(caller,delivery.owner,id))throw new AttentionError('QUESTION_OWNER',403);
    const request=this.attention.ask(caller,input);this.linkIncident(id,caller);return request;
  }
  /** Link a proven card, without claiming that a formerly failed await/cancel call succeeded. */
  linkIncident(questionId:string,caller:Caller){
    const question=this.attention.assertOwner(questionId,caller),provider=caller.sessionId.split(':')[0];
    if(caller.sessionId!==`${provider}:${caller.parent}`)throw new AttentionError('QUESTION_OWNER',403);
    const id=digest(JSON.stringify([provider,caller.parent,questionId]));
    const row=this.attention.db.prepare('SELECT payload FROM input_delivery_incidents WHERE id=?').get(id) as {payload:string}|undefined;
    if(!row)return null;const incident=JSON.parse(row.payload) as DeliveryIncident;
    incident.resolution??={questionId:question.id,at:new Date(this.now()).toISOString(),kind:'card-linked',evidence:caller.runId?'managed-run':'confirmed-transcript'};
    this.attention.db.prepare('UPDATE input_delivery_incidents SET payload=? WHERE id=?').run(JSON.stringify(incident),id);return incident;
  }
  refused(identity: ToolIdentity, questionId: string, cause: DeliveryIncident['cause'], title: string | null = null) {
    const id = digest(JSON.stringify([identity.provider, identity.parentSessionId, questionId]));
    const old = this.attention.db.prepare('SELECT payload FROM input_delivery_incidents WHERE id=?').get(id) as { payload: string } | undefined;
    const at = new Date(this.now()).toISOString();
    const added = this.attention.db.prepare('INSERT OR IGNORE INTO input_incident_calls VALUES(?,?)').run(id, identity.toolUseId).changes;
    const previous: DeliveryIncident | null = old ? JSON.parse(old.payload) : null;
    const incident: DeliveryIncident = {
      id, firstAt: previous?.firstAt ?? at, lastAt: at, attempts: (previous?.attempts ?? 0) + Number(added),
      provider: identity.provider, declaredSession: `${identity.provider}:${identity.parentSessionId}`,
      title: previous?.title ?? title?.slice(0, 80) ?? null,
      // A final cause (timed out, or stopped because the Board ran the role) is kept; a later expiry does not hide it.
      cause: previous && previous.cause !== 'UNCONFIRMED_CALLER' ? previous.cause : cause,
    };
    this.attention.db.prepare('INSERT OR REPLACE INTO input_delivery_incidents VALUES(?,?)').run(id, JSON.stringify(incident));
  }
  private title(delivery: Delivery) {
    const input = JSON.parse(delivery.input);
    return input.document?.title ?? input.question?.split('\n')[0]?.slice(0, 80) ?? null;
  }
  /** The native proof of one call, bound to what the call must be. Every path on the input route reads it through here. */
  async prove(identity: ToolIdentity, expect?: ToolExpectation): Promise<Caller> {
    const proof = await this.proveWithin(identity, expect);
    if (proof.caller) return proof.caller;
    if (!proof.known) throw new AttentionError('UNCONFIRMED_CALLER', 403, CALLER_HINT);
    throw this.unconfirmed(proof.tooLarge);
  }
  /** The call row was not found in time: a late row (repeat it), or #369 a bound reached in a very large transcript. */
  private unconfirmed(tooLarge: boolean) {
    return tooLarge ? new AttentionError('UNCONFIRMED_CALLER', 409, TRANSCRIPT_TOO_LARGE_HINT, false, 'transcript-too-large')
      : new AttentionError('UNCONFIRMED_CALLER', 409, FLUSH_HINT);
  }
  private get proofWaitMs() {
    const env = Number(process.env.MASTER_BOARD_PROOF_WAIT_MS);
    return this.options.proofWaitMs ?? (Number.isFinite(env) && env >= 0 ? env : PROOF_WAIT_MS);
  }
  /**
   * The exact row of this call, waited for while Claude Code flushes it. Only this call's own row can prove it:
   * an earlier call of the same session lends nothing (a child shares its parent's session id). A row that names
   * this call with other arguments is refused at once. An unknown session is not waited for.
   * #369: each attempt reads only what the one before did not, from the end of the transcripts, within a bound.
   */
  private async proveWithin(identity: ToolIdentity, expect?: ToolExpectation): Promise<{ caller: Caller | null; known: boolean; tooLarge: boolean }> {
    let tooLarge = false;
    const attempt = async () => {
      try { return await this.confirm(this.home, identity, expect); }
      catch (error) {
        if (!(error instanceof AttentionError) || error.code !== 'UNCONFIRMED_CALLER') throw error;
        if (error.evidenceMismatch) throw new AttentionError(error.code, error.status, MISMATCH_HINT, true);
        tooLarge = error.evidence === 'transcript-too-large';
        return null;
      }
    };
    let caller = await attempt();
    if (caller) return { caller, known: true, tooLarge: false };
    const source = await mainTranscript(this.home, `${identity.provider}:${identity.parentSessionId}`).catch(() => null);
    if (!source) return { caller: null, known: false, tooLarge: false };
    let seen = await transcriptSignature(source);
    const until = Date.now() + this.proofWaitMs;
    let tried = Date.now();
    while (Date.now() < until) {
      await delay(Math.min(100, Math.max(0, until - Date.now())));
      const now = await transcriptSignature(source);
      // Re-read the transcripts only when a file grew, or once a second in case a change kept its size and time.
      if (now === seen && Date.now() - tried < 1000 && Date.now() < until) continue;
      seen = now; tried = Date.now();
      caller = await attempt();
      if (caller) return { caller, known: true, tooLarge: false };
    }
    return { caller: null, known: true, tooLarge };
  }
  private operation(id: string) {
    return this.attention.db.prepare('SELECT * FROM input_operations WHERE id=?').get(id) as unknown as Operation | undefined;
  }
  private pendingOperation(id: string) {
    return { status:'verifying',operationId:id,attribution:'pending-transcript',
      instruction:'No change has been applied. Return so the native transcript can flush. The Board applies this exact operation automatically after confirmation, within 120 seconds. Do not repeat it.' };
  }
  /** A queued call already proved its exact native row. Recheck its hashed token without persisting the secret. */
  authorizeOperationToken(id:string,tokenHash:string,caller:Caller):Caller|VerificationResult {
    const cap=this.attention.db.prepare('SELECT * FROM input_capabilities WHERE hash=?').get(tokenHash) as unknown as Capability|undefined;
    if(!cap||cap.question_id!==id)throw new AttentionError('QUESTION_TOKEN',403);
    const delivery=this.row(id);
    if(delivery?.status==='expired')return {id,questionId:id,status:'delivery-failed',code:'VERIFICATION_EXPIRED'};
    if(cap.status==='rejected')throw new AttentionError('QUESTION_OWNER',403);
    if(cap.status!=='active')return {id,questionId:id,status:'verifying'};
    this.attention.assertOwner(id,caller);return caller;
  }
  /** Like card/work publication: return so Claude can flush, then apply only after exact call proof. */
  async submitOperation(identity: ToolIdentity, action: InputOperation, input: Record<string, unknown>, check: () => void) {
    if(input.tokenHash!==undefined)throw new AttentionError('INPUT_OPERATION_FIELDS',400);
    if (input.token !== undefined) {
      if (typeof input.token !== 'string' || !/^[a-f0-9]{64}$/.test(input.token)) throw new AttentionError('QUESTION_TOKEN',403);
      const cap = this.attention.db.prepare('SELECT * FROM input_capabilities WHERE hash=?').get(digest(input.token)) as unknown as Capability | undefined;
      if (!cap || cap.question_id !== input.questionId) throw new AttentionError('QUESTION_TOKEN',403);
      if (cap.status === 'rejected') throw new AttentionError('QUESTION_OWNER',403);
      if (this.row(cap.question_id)?.status === 'expired') throw new AttentionError('VERIFICATION_EXPIRED');
      const issued:ToolIdentity=JSON.parse(cap.identity),stored:Caller|null=cap.caller?JSON.parse(cap.caller):null;
      // Preserve the existing private token path for the exact original owner. A rotated identity still needs its own call proof.
      if(cap.status==='active'&&stored&&issued.provider===identity.provider&&issued.parentSessionId===identity.parentSessionId
        &&stored.sessionId===this.attention.get(cap.question_id).asker.sessionId){
        check();return this.options.applyOperation!(action,input,await this.qualify(stored),check);
      }
    }
    const {token,...fields}=input,storedInput=token===undefined?input:{...fields,tokenHash:digest(String(token))};
    const id = digest(JSON.stringify([identity,action])), serialized = JSON.stringify(storedInput), old = this.operation(id);
    if (old && old.input !== serialized) throw new AttentionError('INPUT_OPERATION_CONFLICT');
    if (old?.status === 'applied') { check(); return JSON.parse(old.result!); }
    if (old?.status === 'failed') throw new AttentionError(old.code ?? 'INPUT_OPERATION_FAILED');
    if (old) {
      await this.verify();check();const updated=this.operation(id)!;
      if(updated.status==='applied')return JSON.parse(updated.result!);
      if(updated.status==='failed')throw new AttentionError(updated.code??'INPUT_OPERATION_FAILED');
      return this.pendingOperation(id);
    }
    const expect = operationCall(action,input);
    // A random declared UUID must not wait (proveWithin) or create durable pending actions.
    const source = await mainTranscript(this.home,`${identity.provider}:${identity.parentSessionId}`);
    const { caller, known, tooLarge } = await this.proveWithin(identity,expect);
    if (!caller && (!known || !source)) throw new AttentionError('UNCONFIRMED_CALLER',403,CALLER_HINT);
    if (caller) { check(); return this.options.applyOperation!(action,input,caller,check); }
    // A read never marks unseen answers collected in the background.
    if (action === 'mailbox' && input.settle === undefined) throw this.unconfirmed(tooLarge);
    // A Codex sub-agent thread stages nothing: it must prove its exact row now. A Claude sub-agent's row is checked by the sweep.
    if (!source || source.child) throw this.unconfirmed(tooLarge);
    check();
    const pending = this.operation(id);
    if (pending && pending.input !== serialized) throw new AttentionError('INPUT_OPERATION_CONFLICT');
    if (pending?.status === 'applied') return JSON.parse(pending.result!);
    if (pending?.status === 'failed') throw new AttentionError(pending.code ?? 'INPUT_OPERATION_FAILED');
    if (!pending) {
      const count = this.attention.db.prepare("SELECT count(*) AS n FROM input_operations WHERE status='verifying'").get() as {n:number};
      if (count.n >= 200) throw new AttentionError('INPUT_VERIFICATION_CAPACITY');
      this.attention.db.prepare("INSERT INTO input_operations VALUES(?,?,?,?,?,'verifying',NULL,NULL)")
        .run(id,JSON.stringify(identity),action,serialized,this.now()+VERIFICATION_MS);
    }
    this.schedule();
    return this.pendingOperation(id);
  }
  private async evidence(identity: ToolIdentity, delivery: Delivery): Promise<Caller | null> {
    try { return await this.confirm(this.home, identity, askCall(String(JSON.parse(delivery.input).requestId), delivery.input_hash)); }
    catch (error) {
      if (error instanceof AttentionError && error.code === 'UNCONFIRMED_CALLER') return null;
      throw error;
    }
  }
  async askLegacy(identity: ToolIdentity, raw: unknown) {
    const input = AskSchema.parse(raw);
    try {
      const caller = await this.confirm(this.home, identity, askCall(input.requestId, digest(JSON.stringify(input)))), id = `input:${input.requestId}`;
      if (this.row(id)) {
        if (this.row(id)!.input_hash !== digest(JSON.stringify(input))) throw new AttentionError('QUESTION_CONFLICT');
        await this.verify();
        const delivery = this.row(id)!;
        if (delivery.status !== 'confirmed') throw new AttentionError(delivery.status === 'expired' ? 'VERIFICATION_EXPIRED' : 'UNCONFIRMED_CALLER');
      }
      this.assertAskRow(caller, input);
      if (!this.attention.delivered(input)) await this.options.beforeAsk?.(caller, input);
      return this.attention.ask(caller, input);
    }
    catch (error) {
      if (error instanceof AttentionError && error.code === 'UNCONFIRMED_CALLER') {
        this.refused(identity, `input:${input.requestId}`, 'UNCONFIRMED_CALLER', input.document?.title ?? input.question?.slice(0, 80) ?? null);
      }
      throw error;
    }
  }
  async ask(identity: ToolIdentity, raw: unknown) {
    const input = AskSchema.parse(raw), serialized = JSON.stringify(input), inputHash = digest(serialized);
    const id = `input:${input.requestId}`, at = this.now();
    let delivery = this.row(id);
    if (delivery && delivery.input_hash !== inputHash) throw new AttentionError('QUESTION_CONFLICT');
    if (!delivery) {
      // Preserve the exact owner and creation hash of questions created before this migration.
      const legacy = this.attention.db.prepare('SELECT owner,creation_hash FROM input_requests WHERE id=?').get(id) as { owner: string; creation_hash: string } | undefined;
      if (legacy && legacy.creation_hash !== inputHash) throw new AttentionError('QUESTION_CONFLICT');
      if (!legacy && !this.attention.delivered(input) && this.options.beforeAsk) {
        const source = await mainTranscript(this.home, `${identity.provider}:${identity.parentSessionId}`);
        if (source) await this.options.beforeAsk(null, input);
      }
      this.attention.db.prepare('INSERT INTO input_deliveries VALUES(?,?,?,?,?,?,?,?)')
        .run(id, JSON.stringify(identity), serialized, inputHash, at, at + VERIFICATION_MS, legacy ? 'confirmed' : 'verifying', legacy?.owner ?? null);
      delivery = this.row(id)!;
    }
    if (delivery.status === 'expired') {
      this.refused(identity, id, 'VERIFICATION_EXPIRED', this.title(delivery));
      return { id, questionId: id, status: 'delivery-failed' as const, code: 'VERIFICATION_EXPIRED' as const };
    }
    // A retry gets its own provisional capability. Its proof must resolve to the original owner.
    // No shared helper cache can turn a sibling's question ID into the owner's capability.
    const token = randomBytes(32).toString('hex');
    this.attention.db.prepare('INSERT INTO input_capabilities VALUES(?,?,?,?,?,NULL)')
      .run(digest(token), id, JSON.stringify(identity), delivery.status === 'verifying' ? delivery.deadline : at + VERIFICATION_MS, 'verifying');
    this.schedule();
    await this.verify();
    const authorized = await this.capability(id, identity, token);
    return 'sessionId' in authorized ? { ...this.attention.get(id), token } : { ...authorized, token };
  }
  private async capability(id: string, identity: ToolIdentity, token: string, call = { action: 'poll', input: {} as Record<string, unknown> }): Promise<Caller | VerificationResult> {
    if (!/^[a-f0-9]{64}$/.test(token)) throw new AttentionError('QUESTION_TOKEN', 403);
    const cap = this.attention.db.prepare('SELECT * FROM input_capabilities WHERE hash=?').get(digest(token)) as unknown as Capability | undefined;
    if (!cap || cap.question_id !== id) throw new AttentionError('QUESTION_TOKEN', 403);
    const issued: ToolIdentity = JSON.parse(cap.identity);
    const delivery = this.row(id)!;
    if (delivery.status === 'expired') return { id, questionId: id, status: 'delivery-failed', code: 'VERIFICATION_EXPIRED' };
    if (cap.status === 'rejected') throw new AttentionError('QUESTION_OWNER', 403);
    if (cap.status !== 'active') return { id, questionId: id, status: 'verifying' };
    // A token issued before a restart identifies the card, but the new caller must prove this exact native call.
    // A sub-agent shares its parent's thread id. The token alone stands for the card's exact asker only; a card reached
    // through a restart alias needs this exact native call, which names a sub-agent as itself.
    const sameThread = issued.provider === identity.provider && issued.parentSessionId === identity.parentSessionId;
    const stored: Caller = JSON.parse(cap.caller!);
    // #464: the stored caller is checked against today's role binding, so a session that lost its role loses its role's cards.
    const caller = sameThread && stored.sessionId === this.attention.get(id).asker.sessionId ? await this.qualify(stored)
      : await this.prove(identity, oldHelperCall(id, call));
    this.attention.assertOwner(id, caller);
    return caller;
  }
  async authorize(id: string, identity: ToolIdentity, token?: string, call: { action: string; input: Record<string, unknown> } = { action: 'poll', input: {} }): Promise<Caller | VerificationResult> {
    if (token !== undefined) {
      let result = await this.capability(id, identity, token, call);
      if (!('sessionId' in result) && result.status === 'verifying') {
        await this.verify();
        result = await this.capability(id, identity, token, call);
      }
      return result;
    }
    // Old helpers retain their existing exact-transcript path. Never fall back from an invalid token.
    try {
      const caller = await this.prove(identity, oldHelperCall(id, call));
      this.attention.assertOwner(id, caller);
      return caller;
    } catch (error) {
      if (error instanceof AttentionError && error.code === 'UNCONFIRMED_CALLER') this.refused(identity, id, 'UNCONFIRMED_CALLER', this.row(id) ? this.title(this.row(id)!) : null);
      throw error;
    }
  }
  verify(): Promise<void> {
    if (this.inflight) return this.inflight;
    this.inflight = this.sweep().finally(() => { this.inflight = null; });
    return this.inflight;
  }
  private async sweep() {
    const db = this.attention.db;
    const pending = db.prepare("SELECT * FROM input_deliveries WHERE status='verifying'").all() as unknown as Delivery[];
    const proofs = new Map<string, Caller | null>();
    const proof = async (identity: string, delivery: Delivery) => {
      const key = `${identity}\n${delivery.input_hash}`;
      if (!proofs.has(key)) proofs.set(key, await this.evidence(JSON.parse(identity), delivery));
      return proofs.get(key)!;
    };
    for (const delivery of pending) {
      const identity: ToolIdentity = JSON.parse(delivery.identity);
      const caller = this.now() < delivery.deadline ? await proof(delivery.identity, delivery) : null;
      if (this.now() >= delivery.deadline) {
        db.prepare("UPDATE input_deliveries SET status='expired' WHERE id=?").run(delivery.id);
        this.refused(identity, delivery.id, 'VERIFICATION_EXPIRED', this.title(delivery));
      } else if (caller) {
        // The gate ran earlier. If a Board turn holds the thread now, the card waits:
        // the next sweep after the turn publishes it, and the deadline ends it like any missing proof.
        if (this.held(identity)) continue;
        try {
          const parsed = JSON.parse(delivery.input);
          this.assertAskRow(caller, parsed);
          if (!this.attention.delivered(parsed)) await this.options.beforeAsk?.(caller, parsed);
          this.attention.ask(caller, parsed, () => {
            db.prepare("UPDATE input_deliveries SET status='confirmed',owner=? WHERE id=?").run(caller.sessionId, delivery.id);
          });
        } catch (error) {
          if (!(error instanceof AttentionError) && !(error instanceof ColdReaderRefusalError)) throw error;
          db.prepare("UPDATE input_deliveries SET status='expired' WHERE id=?").run(delivery.id);
          this.refused(identity, delivery.id, error instanceof AttentionError && error.code === 'MANAGED_RUN_CAPABILITY_REQUIRED' ? error.code : 'UNCONFIRMED_CALLER', this.title(delivery));
        }
      }
    }
    const candidates = db.prepare("SELECT * FROM input_capabilities WHERE status='verifying'").all() as unknown as Capability[];
    for (const cap of candidates) {
      const delivery = this.row(cap.question_id)!;
      const identity: ToolIdentity = JSON.parse(cap.identity);
      if (delivery.status === 'expired' || this.now() >= cap.deadline) {
        db.prepare("UPDATE input_capabilities SET status='rejected' WHERE hash=?").run(cap.hash);
        this.refused(identity, delivery.id, 'VERIFICATION_EXPIRED', this.title(delivery));
        continue;
      }
      if (delivery.status !== 'confirmed') continue;
      const caller = await proof(cap.identity, delivery);
      if (!caller) continue;
      if (this.now() >= cap.deadline) {
        db.prepare("UPDATE input_capabilities SET status='rejected' WHERE hash=?").run(cap.hash);
        this.refused(identity, delivery.id, 'VERIFICATION_EXPIRED', this.title(delivery));
        continue;
      }
      // A retry's token proves nothing while a Board turn holds the thread. It can be activated after the turn.
      if (this.held(identity)) continue;
      if (!delivery.owner || !ownsCard(caller, delivery.owner,delivery.id)) {
        db.prepare("UPDATE input_capabilities SET status='rejected' WHERE hash=?").run(cap.hash);
        this.refused(identity, delivery.id, 'UNCONFIRMED_CALLER', this.title(delivery));
      } else {
        const { priorSessionIds: _prior, cardProofs: _proofs, role: _role, releasedSessionIds: _released, ...proven } = caller;
        db.prepare("UPDATE input_capabilities SET status='active',caller=? WHERE hash=?").run(JSON.stringify(proven), cap.hash);
      }
    }
    const operations = db.prepare("SELECT * FROM input_operations WHERE status='verifying' ORDER BY rowid").all() as unknown as Operation[];
    for (const operation of operations) {
      const identity: ToolIdentity = JSON.parse(operation.identity), input = JSON.parse(operation.input);
      const fail = (code: string) => {
        db.prepare("UPDATE input_operations SET status='failed',code=? WHERE id=?").run(code,operation.id);
        this.refused(identity,`operation:${operation.id}`,code==='VERIFICATION_EXPIRED'?'VERIFICATION_EXPIRED':'UNCONFIRMED_CALLER');
      };
      if (this.now() >= operation.deadline) { fail('VERIFICATION_EXPIRED'); continue; }
      let caller: Caller;
      try { caller = await this.confirm(this.home,identity,operationCall(operation.action,input)); }
      catch (error) {
        if (error instanceof AttentionError && error.code === 'UNCONFIRMED_CALLER' && !error.evidenceMismatch) continue;
        fail(error instanceof AttentionError ? error.code : 'INPUT_OPERATION_FAILED'); continue;
      }
      if (this.held(identity)) continue;
      const ready = () => {
        if (this.held(identity)) throw new AttentionError('INPUT_THREAD_HELD');
        if (this.now() >= operation.deadline) throw new AttentionError('VERIFICATION_EXPIRED');
      };
      try {
        ready();
        const result = await this.options.applyOperation!(operation.action,input,caller,ready);
        if (result && typeof result === 'object' && 'status' in result && result.status === 'verifying') continue;
        db.prepare("UPDATE input_operations SET status='applied',result=? WHERE id=?").run(JSON.stringify(result),operation.id);
      } catch (error) {
        if (error instanceof AttentionError && error.code === 'INPUT_THREAD_HELD') continue;
        fail(error instanceof AttentionError || error instanceof ColdReaderRefusalError ? error.code : 'INPUT_OPERATION_FAILED');
      }
    }
  }
}
