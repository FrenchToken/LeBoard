import { createHash, randomUUID } from 'node:crypto';
import { stat, access } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { renameSession, getSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import type { Runtime } from './config';
import type { AgentSession } from '../shared/contracts';
import type { LocalReference } from './native-sessions';
import type { NativeLaunchSettings, TerminalHost } from './terminal-host';
import { MacTerminalHost } from './terminal-host';
import { NativeApps } from './native-apps';
import type { Ownership } from './native-ownership';
import { NativeExecutionGate, NativeExecutionError, nativeOwnerAlive } from './native-execution';
import { NativeRpc } from './native-rpc';
import { runNativeChat, type NativeDriver, type NativeTurnControl } from './native-chat-drivers';
import type { NativeChatActivity, NativeChatAnswerInput, NativeChatOpenInput, NativeChatOpenReceipt, NativeChatPrompt, NativeChatSendInput, NativeChatSendReceipt, NativeChatTurn, NativeProvider, NativeSessionIntegration } from '../shared/native-chat';
import { safeError } from './commands';
import { historyRevision } from './native-history-revision';
import { freeDesktopThread, HUMAN_ACTION_MS } from './native-release';
import { desktopTurnRunning } from './claude-presence';
import { DESKTOP_FINISHING, DESKTOP_WAIT_EXPIRED, finishDeadline, takeoverPhase } from './desktop-takeover';
import { DELIVERIES_KEPT, DELIVERY_FOLLOW_MS, deliveryStates, inboxText, type DesktopDelivery } from './desktop-delivery';
import { NativeAttachments, listCommands, listProjectFiles, matchFiles, openInEditor, resolveChatFile, splitFilePath, type AttachmentFile } from './native-composer';
import { modelsFor } from './model-settings';
import { MODEL_EFFORTS } from '../shared/model-settings';
import type {WorkRuntimeObservation} from '../shared/work';
import { ANSWER_LIMITS } from '../shared/answer-limits';
export { historyRevision } from './native-history-revision';

const uuid=z.string().uuid(), revision=z.string().regex(/^[a-f0-9]{64}$/);
export const NativeChatSendSchema=z.object({requestId:uuid,text:z.string().trim().min(1).max(32_000),expectedHistoryRevision:revision,model:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,99}$/).optional(),effort:z.enum(MODEL_EFFORTS).optional(),attachments:z.array(uuid).min(1).max(8).optional()}).strict();
const FromNoteSchema=z.object({pageId:z.string().min(1).max(200),noteId:z.string().uuid(),store:z.enum(['page','artifact','note','source']).optional()}).strict();
export const NativeChatQueueSchema=NativeChatSendSchema.omit({expectedHistoryRevision:true}).extend({delivery:z.enum(['queue','desktop']).optional(),fromNote:FromNoteSchema.optional(),text:z.string().trim().min(1).max(2_000_000)})
  .refine(input=>input.text.length<=32_000||Boolean(input.fromNote),{message:'Message is too long'});
export const NativeChatAttachSchema=z.object({mediaType:z.string().max(40),data:z.string().min(1)}).strict();
export const NativeChatOpenSchema=z.object({requestId:uuid,target:z.enum(['desktop','iterm']),when:z.enum(['now','after-turn','stop'])}).strict();
export const NativeChatAnswerSchema=z.object({requestId:uuid,turnId:uuid,promptId:uuid,decision:z.enum(['allow','deny','cancel']).optional(),answers:z.record(z.string(),z.array(z.string().max(ANSWER_LIMITS.chat)).max(30)).optional(),content:z.record(z.string(),z.unknown()).optional(),scope:z.literal('session').optional()}).strict();
export class NativeChatError extends Error{constructor(readonly code:string,readonly status:400|404|409|503=409){super(code);}}
const active=(turn:NativeChatTurn|null)=>turn!==null&&['starting','running','needs-input','stopping'].includes(turn.status);
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const now=()=>new Date().toISOString();
const EMIT_MS=80,SAVE_MS=300;
type QueueInput=z.infer<typeof NativeChatQueueSchema>;
/**
 * `sending`: you sent it, so it goes by itself as soon as its thread is free.
 * `closeUntil`: an answer from a card or a page may close a Desktop process until this time. Without it: your own message, always.
 */
type QueueItem=QueueInput&{sending?:boolean;closeUntil?:number;turnId?:string;origin?:'room'};
interface Binding{activated:boolean;settings:NativeSessionIntegration['settings'];handoff:NativeChatOpenReceipt|null;queue?:QueueItem[];queueHold?:string|null;
  /** #335: since when the first message waits for Claude Desktop to finish its turn (ms). The wait is bounded. */
  queueHoldSince?:number|null;
  /** #321: what the Desktop inbox took, newest last. Its state is read from the transcript at each snapshot. */
  delivered?:DesktopDelivery[]}
const QUEUE_MAX=20;
/** The deliveries still followed: recent ones only. */
const followed=(binding:Binding)=>(binding.delivered??[]).filter(item=>Date.now()-Date.parse(item.at)<DELIVERY_FOLLOW_MS);
/** A message that waits for its thread looks again: often at first, then rarely. Looking at a turn running in Claude only reads small files. */
const WAIT_RETRY_MS=2000,WAIT_SLOW_MS=15_000,WAIT_FAST_TRIES=30;
/** What only holds a thread for now. An answer waits for these; any other reason is said at once. */
const THREAD_HELD:ReadonlySet<string>=new Set(['NATIVE_OWNED_ELSEWHERE','NATIVE_OWNER_UNVERIFIED','NATIVE_OWNER_UNCERTAIN','NATIVE_PRESENCE_UNAVAILABLE','NATIVE_BUSY','NATIVE_HANDOFF_PENDING','PERSONAL_RUN_BUSY','PERSONAL_RUN_UNCERTAIN']);
interface Pending {prompt:NativeChatPrompt;resolve:(answer:NativeChatAnswerInput)=>void}
interface Running{turn:NativeChatTurn;reference:LocalReference;historyRevision:string;controller:AbortController;pids:Set<number>;prompts:Map<string,Pending>;ended:Promise<void>;finish:()=>void;pendingOpen:NativeChatOpenInput|null;timer:ReturnType<typeof setTimeout>|null;lastSaved:number;lastEmitted:number;choice:{model?:string;effort?:string};attachments:AttachmentFile[];queued?:QueueItem;control?:NativeTurnControl|null}
export interface NativeChatDeps {
  roomTools?:(sessionId:string)=>Promise<string|null>;
  /** A role's automatic turn stops for your message. */
  /** Stops an automatic turn of a role and holds new ones. The returned function ends the hold. */
  yieldRole?:(provider:NativeProvider,nativeId:string)=>Promise<(()=>void)|void>;
  turnEnded?:(provider:NativeProvider,nativeId:string)=>void;
  /** Before an answer's queued copy goes: 'withdrawn' when the hook's offer was proved in the transcript, 'wait' while that offer is open (Sol, PR 109). */
  arbitrateQueued?:(id:string,requestId:string)=>Promise<'send'|'withdrawn'|'wait'>;
  reference:(id:string)=>Promise<LocalReference|null>;
  settings:(provider:NativeProvider,id:string)=>Promise<NativeLaunchSettings>;
  owner:(provider:NativeProvider,id:string,pids:Set<number>)=>Promise<Ownership>;
  openTerminal:(session:AgentSession,requestId:string)=>Promise<{outcome:string;code:string}>;
  retained:()=>void;
  blocked:(provider:NativeProvider,id:string)=>boolean;
  /** Read-only navigation may release an idle managed conversation while its composer stays reserved. */
  openBlockReason?:(provider:NativeProvider,id:string)=>string|null;
  roleSettings?:(provider:NativeProvider,id:string)=>string|null;
  ownedPids?:(provider:NativeProvider,nativeId:string)=>Set<number>;
  /** Explicit app handoff only: quiesce an idle managed role before transferring its exact native session. */
  prepareOpen?:(provider:NativeProvider,nativeId:string,requestId:string)=>Promise<void>;
  /** Opens a checked file of a chat. The default is your code editor. */
  openPath?:(target:string)=>Promise<void>;
  /** How soon a waiting message looks again. Tests shorten it. */
  waitRetryMs?:number;
  /**
   * #279: the open Claude Desktop chat's inbox. `held`: Desktop holds this conversation and has an inbox. `post` writes one
   * message there (a message from the Board, never a human approval). Absent: the old path (wait or free the thread).
   */
  desktopInbox?:{held:(id:string)=>Promise<boolean>;post:(id:string,text:string)=>Promise<{ok:boolean;code?:string}>};
}
/** Native engines execute turns. This class owns only explicit UI operations and their receipts. */
export class NativeChat {
  private renderRevision=0;
  viewRevision(){return this.renderRevision;}
  private running=new Map<string,Running>();
  private opening=new Map<string,Promise<NativeChatOpenReceipt>>();
  private draining=new Set<string>();
  private dispatching=new Map<string,Promise<NativeChatSendReceipt>>();
  private listeners=new Map<string,Set<()=>void>>();
  readonly execution:NativeExecutionGate;
  private attachments:NativeAttachments;
  private waits=new Map<string,{timer:ReturnType<typeof setTimeout>;tries:number}>();
  private stopped=false;
  constructor(readonly db:DatabaseSync,readonly runtime:Runtime,readonly apps:NativeApps,private deps:NativeChatDeps,private driver:NativeDriver=runNativeChat,
    private host:Pick<TerminalHost,'showClaude'|'showCodex'>=new MacTerminalHost(apps)){
    this.execution=new NativeExecutionGate(db);this.execution.oneThread=!runtime.demo&&deps.yieldRole!==undefined;
    this.attachments=new NativeAttachments(join(runtime.dataDir,'native-attachments'));
    for(const row of db.prepare("SELECT id,payload,owner_pid,queued FROM native_chat_turns WHERE json_extract(payload,'$.status') IN ('starting','running','needs-input','stopping')").all() as {id:string;payload:string;owner_pid:number|null;queued:string|null}[]){
      if(row.owner_pid&&nativeOwnerAlive(row.owner_pid))continue;
      const turn=JSON.parse(row.payload) as NativeChatTurn;
      // Stopped before its engine started: `running` is written before that, so nothing ran. Your message is first in line again.
      if(turn.status==='starting'&&row.queued){this.requeue(row.id,turn.sessionId,JSON.parse(row.queued),null);continue;}
      turn.status='uncertain';turn.error='NATIVE_INTERRUPTED_CONNECTION';turn.finishedAt=now();this.saveTurn(turn,null);
      this.leaveToYou(turn.sessionId);
    }
    for(const row of db.prepare("SELECT id,execution FROM native_chat_operations WHERE json_extract(execution,'$.status')='pending'").all() as {id:string;execution:string}[]){
      const operation=JSON.parse(row.execution);if(nativeOwnerAlive(operation.ownerPid))continue;
      operation.status='uncertain';db.prepare('UPDATE native_chat_operations SET execution=? WHERE id=?').run(JSON.stringify(operation),row.id);
    }
  }
  retainedIds():string[]{return (this.db.prepare('SELECT id FROM native_chat_bindings').all() as {id:string}[]).map(r=>r.id);}
  private binding(id:string):Binding{const row=this.db.prepare('SELECT payload FROM native_chat_bindings WHERE id=?').get(id) as {payload:string}|undefined;return row?JSON.parse(row.payload):{activated:false,settings:null,handoff:null};}
  private saveBinding(id:string,value:Binding){this.db.prepare('INSERT INTO native_chat_bindings VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(id,JSON.stringify(value));}
  private lastTurn(id:string):NativeChatTurn|null{const row=this.db.prepare('SELECT payload FROM native_chat_turns WHERE session_id=? ORDER BY rowid DESC LIMIT 1').get(id) as {payload:string}|undefined;return row?JSON.parse(row.payload):null;}
  workObservations(at=new Date().toISOString()):WorkRuntimeObservation[]{
    return [...this.running.values()].map(run=>({sessionId:run.turn.sessionId,state:run.turn.status==='running'&&[...run.pids].some(nativeOwnerAlive)?'working':'unknown',
      since:run.turn.startedAt,evidence:{source:'Board-owned native turn',ref:run.turn.id,observedAt:at},expiresAt:new Date(Date.parse(at)+30000).toISOString(),reason:run.turn.status==='needs-input'?'Native input is pending in the owning conversation.':null}));
  }
  /** A turn that never reached its engine stops being a turn, and its message is first in line again: one step, or neither. */
  private requeue(turnId:string,id:string,item:QueueItem,hold:string|null){
    this.execution.transaction(()=>{
      const binding=this.binding(id);
      this.db.prepare('DELETE FROM native_chat_turns WHERE id=?').run(turnId);
      this.saveBinding(id,{...binding,queue:[item,...(binding.queue??[])],queueHold:hold});
    });
  }
  private saveTurn(turn:NativeChatTurn,pid:number|null){this.db.prepare('UPDATE native_chat_turns SET payload=?,owner_pid=? WHERE id=?').run(JSON.stringify(turn),pid,turn.id);}
  private emit(id:string){this.renderRevision++;for(const listener of this.listeners.get(id)??[])listener();}
  subscribe(id:string,listener:()=>void){const set=this.listeners.get(id)??new Set();set.add(listener);this.listeners.set(id,set);return()=>{set.delete(listener);if(!set.size)this.listeners.delete(id);};}
  private operation(id:string,input:unknown){const row=this.db.prepare('SELECT input_hash,payload FROM native_chat_operations WHERE id=?').get(id) as {input_hash:string;payload:string}|undefined;if(row&&row.input_hash!==hash(input))throw new NativeChatError('NATIVE_REQUEST_CONFLICT');return row?JSON.parse(row.payload):null;}
  private receipt(id:string,input:unknown,value:unknown){this.db.prepare('INSERT INTO native_chat_operations(id,input_hash,payload) VALUES(?,?,?)').run(id,hash(input),JSON.stringify(value));return value;}
  private async reference(id:string){
    if(!/^(claude|codex):[a-f0-9-]{36}$/i.test(id))throw new NativeChatError('NATIVE_ID_MISSING',400);
    const ref=await this.deps.reference(id);if(!ref||ref.session.spawnedBy?.address==='task-only')throw new NativeChatError('NATIVE_HISTORY_UNAVAILABLE',404);
    if(!ref.session.nativeId||!['claude','codex'].includes(ref.session.provider))throw new NativeChatError('NATIVE_ID_MISSING',400);
    return ref;
  }
  private async appAvailable(provider:NativeProvider){
    const names=provider==='claude'?['Claude.app']:['ChatGPT.app','Codex.app'];
    for(const root of ['/Applications',join(this.runtime.home,'Applications')])for(const name of names)try{await access(join(root,name));return true;}catch{}
    return false;
  }
  async snapshot(id:string):Promise<NativeSessionIntegration>{
    const binding=this.binding(id),run=this.running.get(id),turn=run?.turn??this.lastTurn(id);
    let ref:LocalReference|null=null,reason:string|null=null,owner:NativeSessionIntegration['owner']='unknown',version:string|null=null;
    try{if(run){ref=run.reference;version=run.historyRevision;owner='board';}else{ref=await this.reference(id);version=await historyRevision(ref.path);const provider=ref.session.provider as NativeProvider;const state=await this.deps.owner(provider,ref.session.nativeId!,this.deps.ownedPids?.(provider,ref.session.nativeId!)??new Set());owner=state.owner;reason=state.reason;}}catch(error){reason=error instanceof NativeChatError?error.code:'NATIVE_HISTORY_UNAVAILABLE';}
    const provider=ref?.session.provider==='claude'||ref?.session.provider==='codex'?ref.session.provider:null,nativeId=ref?.session.nativeId??null;
    const blocked=provider&&nativeId?this.deps.blocked(provider,nativeId):false;
    if(blocked)reason='NATIVE_MANAGED_ELSEWHERE';
    const personalConflict=provider&&nativeId?this.execution.personalConflict(provider,nativeId):null;
    if(provider&&nativeId)reason=this.execution.chatConflict(provider,nativeId)??this.execution.nativeConflict(id,false,run?.turn.id)??reason;
    if(this.runtime.demo)reason='NATIVE_DEMO';
    const directoryAvailable=!!ref?.session.directory&&isAbsolute(ref.session.directory)&&await stat(ref.session.directory).then(s=>s.isDirectory(),()=>false);
    if(ref&&!directoryAvailable)reason='NATIVE_DIRECTORY_MISSING';
    const desktop=provider?await this.appAvailable(provider):false;
    const claudeDesktop=provider==='claude'&&nativeId?await this.apps.desktop(nativeId):null;
    // A Claude thread that Desktop has open is still this thread: the send frees it (freeThread).
    if(provider==='claude'&&owner==='desktop'&&reason==='NATIVE_OWNED_ELSEWHERE')reason=null;
    const available=!!ref&&!reason&&(owner==='none'||owner==='board'||owner==='desktop'&&provider==='claude');
    const activeRun=Boolean(run&&active(run.turn));
    const openingReason=provider&&nativeId?(this.deps.openBlockReason?this.deps.openBlockReason(provider,nativeId):blocked?'NATIVE_MANAGED_ELSEWHERE':null):null;
    const destination=(target:'desktop'|'iterm')=>{
      const show=target==='desktop'&&owner==='desktop'||target==='iterm'&&owner==='terminal';
      if(target==='desktop'&&owner==='desktop'&&provider==='claude'&&!claudeDesktop)return {enabled:false,kind:'show' as const,reason:'NATIVE_ID_MISSING'};
      const canRelease=Boolean(this.deps.prepareOpen)&&(personalConflict==='NATIVE_MANAGED_ELSEWHERE'||personalConflict==='PERSONAL_RUN_UNCERTAIN'&&owner==='none');
      const canShow=show&&personalConflict!=='PERSONAL_SESSION_RETIRED';
      const enabled=!!ref&&!this.runtime.demo&&!openingReason&&provider!==null&&(target!=='desktop'||desktop)&&(canShow||directoryAvailable&&(!personalConflict||canRelease)&&!this.execution.nativeConflict(id,false,run?.turn.id)&&(owner==='none'||owner==='board'));
      return {enabled,kind:show?'show' as const:activeRun?'handoff' as const:'open' as const,reason:enabled?null:openingReason??(target==='desktop'&&!desktop?'NATIVE_APP_MISSING':reason??'NATIVE_OWNED_ELSEWHERE')};
    };
    return {sessionId:id,provider,nativeId,owner,activated:binding.activated,canActivate:available&&!binding.activated&&!activeRun,canSend:available&&binding.activated&&!activeRun,canStop:activeRun,reason,
      historyRevision:version,settings:await this.shownSettings(id,binding,provider,nativeId,version),title:{mode:provider&&available&&!claudeDesktop?'native':'board-only',enabled:!!provider&&available&&!claudeDesktop&&!activeRun,reason:claudeDesktop?'NATIVE_RENAME_IN_APP':available?null:reason},
      destinations:{desktop:destination('desktop'),iterm:destination('iterm')},turn,prompts:run?[...run.prompts.values()].map(p=>p.prompt):[],handoff:binding.handoff,
      queue:(binding.queue??[]).map(item=>({id:item.requestId,text:item.text,images:item.attachments??[],...(item.fromNote?{fromNote:item.fromNote,turnId:item.turnId}:{}),...(item.sending?{sending:true}:{}),canSendNow:!activeRun||Boolean(!item.fromNote&&provider==='codex'&&run?.control&&run.turn.status==='running'&&(!item.model||item.model===binding.settings?.model)&&(!item.effort||item.effort===binding.settings?.effort))})),queueHold:binding.queueHold??null,
      delivery:provider==='codex'&&run?.control&&run.turn.status==='running'&&!run.controller.signal.aborted&&!reason?'steer':'queue',
      deliveries:ref?await deliveryStates(ref.path,followed(binding)):[],
      holdUntil:(()=>{const at=finishDeadline(binding.queueHold,binding.queueHoldSince);return at===null?null:new Date(at).toISOString();})(),
      canSendToDesktop:Boolean(this.deps.desktopInbox&&provider==='claude'&&owner==='desktop'&&!activeRun)};
  }
  /**
   * #335: what the next turn runs with when you pick nothing: the settings the Board last ran it with, else the model and
   * effort the conversation's own history names (Desktop's). The composer shows these, so what it shows is what runs.
   */
  private launchCache=new Map<string,{version:string;settings:NativeSessionIntegration['settings']}>();
  private async shownSettings(id:string,binding:Binding,provider:NativeProvider|null,nativeId:string|null,version:string|null):Promise<NativeSessionIntegration['settings']>{
    if(binding.settings||!provider||!nativeId||!version)return binding.settings;
    const cached=this.launchCache.get(id);if(cached?.version===version)return cached.settings;
    const launch=await this.deps.settings(provider,nativeId).catch(()=>null);
    const settings=launch&&(launch.model||launch.effort)?{model:launch.model??null,effort:launch.effort??null,permissions:launch.claudePermission??launch.sandbox??null}:null;
    this.launchCache.set(id,{version,settings});
    return settings;
  }
  /**
   * Before a message goes to the thread: an idle Desktop process on it ends, and only that exact process. Your new message
   * answers a question waiting there. True: a process ended here, and it is proven gone. It writes to the thread as it ends.
   * `closeUntil`: until when his act allows it, checked again right before each signal. After that nothing is signalled,
   * and the message waits for the thread to be free.
   */
  private async freeThread(ref:LocalReference,closeUntil:number):Promise<boolean>{
    const provider=ref.session.provider as NativeProvider,nativeId=ref.session.nativeId!;
    if(provider!=='claude')return false;
    const state=await this.deps.owner(provider,nativeId,new Set());
    if(state.owner!=='desktop')return false;
    if(Date.now()>closeUntil)throw new NativeChatError('NATIVE_HELD_IN_CLAUDE');
    const problem=await freeDesktopThread(this.runtime.home,nativeId,state.pids,true,{directory:ref.session.directory,transcript:ref.path},closeUntil);
    if(problem)throw new NativeChatError(problem);
    const after=await this.deps.owner(provider,nativeId,new Set());
    if(after.owner!=='none'&&after.owner!=='board')throw new NativeChatError('NATIVE_RELEASE_FAILED');
    return true;
  }
  /** The folder of this exact conversation, or null when it has none on this machine. */
  private async folder(id:string){const ref=await this.reference(id);const directory=ref.session.directory;return {ref,directory:directory&&isAbsolute(directory)?directory:null};}
  async files(id:string,query:string){const {directory}=await this.folder(id);return {files:directory?matchFiles(await listProjectFiles(directory),query.slice(0,200)):[]};}
  async commands(id:string){const {ref,directory}=await this.folder(id);return {commands:directory&&ref.session.provider==='claude'?await listCommands(this.runtime.home,directory):[]};}
  async attach(id:string,raw:unknown){
    const input=NativeChatAttachSchema.parse(raw);await this.reference(id);
    const saved=await this.attachments.save(input.mediaType,input.data);
    if('refused' in saved)throw new NativeChatError(saved.refused,400);
    return saved;
  }
  /** A file a chat names, at your click: only inside this conversation's own folder. */
  async openFile(id:string,raw:unknown){
    const {path}=z.object({path:z.string().trim().min(1).max(2000)}).strict().parse(raw);
    const {directory}=await this.folder(id);
    if(!directory)throw new NativeChatError('NATIVE_DIRECTORY_MISSING');
    const full=await resolveChatFile(directory,this.runtime.home,path);
    if(!full)throw new NativeChatError('NATIVE_FILE_NOT_FOUND',404);
    const {line,column}=splitFilePath(path),target=`${full}${line?`:${line}${column?`:${column}`:''}`:''}`;
    await (this.deps.openPath??(value=>openInEditor(value,this.runtime.home)))(target);
    return {opened:full};
  }
  async activate(id:string,requestId:string){
    uuid.parse(requestId);const input={id,action:'activate'},old=this.operation(requestId,input);if(old)return this.snapshot(id);
    const state=await this.snapshot(id);if(!state.canActivate&&!state.canSend)throw new NativeChatError(state.reason??'NATIVE_BUSY');
    this.saveBinding(id,{...this.binding(id),activated:true,handoff:null});this.receipt(requestId,input,{activated:true});this.deps.retained();this.emit(id);return this.snapshot(id);
  }
  async send(id:string,raw:unknown):Promise<NativeChatTurn>{
    const parsed=NativeChatSendSchema.parse(raw),{expectedHistoryRevision,...input}=parsed;
    return this.start(id,input,hash({id,...parsed}),expectedHistoryRevision);
  }
  /**
   * Starts one turn, or says why the thread is not free. `expected`: the history this send was written against; null for
   * a message from the queue, which was durable before it and goes whatever was written since. `queued`: leaves the
   * queue in the same step that records the turn, so a restart can neither lose it nor run it twice. `closeUntil`: until
   * when his own act allows an idle Desktop process on the thread to end for this start.
   */
  private async start(id:string,input:QueueInput,fingerprint:string,expected:string|null,queued?:QueueItem,closeUntil=0):Promise<NativeChatTurn>{
    const earlier=()=>{
      const row=this.db.prepare('SELECT input_hash,payload FROM native_chat_turns WHERE request_id=?').get(input.requestId) as {input_hash:string;payload:string}|undefined;
      if(row&&!queued&&row.input_hash!==fingerprint)throw new NativeChatError('NATIVE_REQUEST_CONFLICT');
      return row?JSON.parse(row.payload) as NativeChatTurn:null;
    };
    const leaveQueue=()=>{
      const binding=this.binding(id);
      this.saveBinding(id,{...binding,queue:(binding.queue??[]).filter(item=>item.requestId!==input.requestId),queueHold:null});
    };
    const old=earlier();if(old){if(queued)leaveQueue();return old;}
    if(this.running.has(id))throw new NativeChatError('NATIVE_BUSY');
    const ref=await this.reference(id);
    if(input.model&&!modelsFor(ref.session.provider as NativeProvider).includes(input.model as never))throw new NativeChatError('NATIVE_MODEL_UNKNOWN',400);
    const attachments=await this.attachments.resolve(input.attachments??[]);
    if(!attachments)throw new NativeChatError('NATIVE_ATTACHMENT_MISSING',400);
    // Your message goes first: an automatic turn of a role stops, and its events run again afterwards.
    const release=queued?.origin==='room'?undefined:await this.deps.yieldRole?.(ref.session.provider as NativeProvider,ref.session.nativeId!);
    try{
      // A send that must be refused ends no process.
      if(expected!==null&&await historyRevision(ref.path)!==expected)throw new NativeChatError('NATIVE_HISTORY_CHANGED');
      const closed=await this.freeThread(ref,closeUntil);
      const state=await this.snapshot(id);
      if(!state.canSend||!state.historyRevision)throw new NativeChatError(state.reason??'NATIVE_ACTIVATE_REQUIRED');
      // A process that ends appends to the file. That is no new message, so the file as it is now is what the turn continues.
      if(expected!==null&&!closed&&state.historyRevision!==expected)throw new NativeChatError('NATIVE_HISTORY_CHANGED');
      const repeated=earlier();if(repeated){if(queued)leaveQueue();return repeated;}
      if(this.running.has(id))throw new NativeChatError('NATIVE_BUSY');
      const turn:NativeChatTurn={id:queued?.turnId??randomUUID(),requestId:input.requestId,sessionId:id,nativeId:ref.session.nativeId!,provider:ref.session.provider as NativeProvider,status:'starting',text:input.text,reply:'',activity:[],startedAt:now(),finishedAt:null,error:null,...(input.fromNote?{fromNote:input.fromNote}:{}),...(queued?.origin?{origin:queued.origin}:{}),...(attachments.length?{images:attachments.length}:{}),...(closed?{closedInClaude:true}:{})};
      this.execution.transaction(()=>{
        // Recheck after every asynchronous read, in the same transaction as the durable turn claim.
        if(this.deps.blocked(turn.provider,turn.nativeId))throw new NativeChatError('NATIVE_MANAGED_ELSEWHERE');
        this.execution.assertChatAvailable(turn.provider,turn.nativeId);
        if(queued){
          // You took it back while the thread was being freed.
          if(!this.binding(id).queue?.some(item=>item.requestId===input.requestId))throw new NativeChatError('NATIVE_QUEUE_ITEM_GONE');
          leaveQueue();
        }
        this.db.prepare('INSERT INTO native_chat_turns(id,request_id,session_id,input_hash,payload,owner_pid,queued) VALUES(?,?,?,?,?,?,?)').run(turn.id,turn.requestId,id,fingerprint,JSON.stringify(turn),process.pid,queued?JSON.stringify(queued):null);
      });
      let finish!:()=>void;const ended=new Promise<void>(resolve=>{finish=resolve;});
      const running:Running={turn,reference:ref,historyRevision:state.historyRevision,controller:new AbortController(),pids:new Set(),prompts:new Map(),ended,finish,pendingOpen:null,timer:null,lastSaved:0,lastEmitted:0,choice:{...(input.model?{model:input.model}:{}),...(input.effort?{effort:input.effort}:{})},attachments,...(queued?{queued}:{})};
      this.endWait(id);this.running.set(id,running);this.emit(id);void this.run(ref,running,state.historyRevision);return turn;
    }finally{release?.();}
  }
  /** A page sees a change within 80 ms; the row is written at most each 300 ms, and always when the turn ends. `now`: said at once (a first word, a state, a tool that starts). */
  private update(id:string,run:Running,now=false){
    const at=Date.now();
    if(!now&&at-run.lastEmitted<EMIT_MS){if(!run.timer)run.timer=setTimeout(()=>{run.timer=null;this.update(id,run);},EMIT_MS-(at-run.lastEmitted));return;}
    if(run.timer)clearTimeout(run.timer);
    run.timer=null;run.lastEmitted=at;
    if(now||at-run.lastSaved>=SAVE_MS){run.lastSaved=at;this.saveTurn(run.turn,process.pid);this.db.prepare('UPDATE native_chat_turns SET child_pids=? WHERE id=?').run(JSON.stringify([...run.pids]),run.turn.id);}
    this.emit(id);
  }
  private async run(ref:LocalReference,run:Running,expected:string){
    const id=ref.session.id;let monitor:ReturnType<typeof setInterval>|null=null,checking=false,invoked=false,withdrawn:string|null=null;
    try{
      const ownership=await this.deps.owner(run.turn.provider,run.turn.nativeId,run.pids);
      if(ownership.owner!=='none')throw new NativeChatError(ownership.reason??'NATIVE_OWNED_ELSEWHERE');
      if(await historyRevision(ref.path)!==expected)throw new NativeChatError('NATIVE_HISTORY_CHANGED');
      const settings=await this.deps.settings(run.turn.provider,run.turn.nativeId);
      const roomTools=await this.deps.roomTools?.(id)??null;
      if(run.controller.signal.aborted){run.turn.status='interrupted';return;}
      this.execution.assertChatAvailable(run.turn.provider,run.turn.nativeId,run.turn.id);
      if(this.deps.blocked(run.turn.provider,run.turn.nativeId))throw new NativeChatError('NATIVE_MANAGED_ELSEWHERE');
      run.turn.status='running';this.update(id,run,true);
      // From here the engine may have acted, so the message can never go back. Its copy has no more use.
      this.db.prepare('UPDATE native_chat_turns SET queued=NULL WHERE id=?').run(run.turn.id);
      monitor=setInterval(()=>{if(checking||!run.pids.size)return;checking=true;void this.deps.owner(run.turn.provider,run.turn.nativeId,run.pids).then(state=>{
        if(state.owner!=='board'&&state.owner!=='none'){run.turn.error='NATIVE_EXTERNAL_WRITER';run.controller.abort();}
      }).catch(()=>{run.turn.error='NATIVE_PRESENCE_UNAVAILABLE';run.controller.abort();}).finally(()=>{checking=false;});},2000);
      invoked=true;
      const outcome=await this.driver({provider:run.turn.provider,nativeId:run.turn.nativeId,directory:ref.session.directory!,text:run.turn.text,requestId:run.turn.requestId,settings:{...settings,...run.choice},attachments:run.attachments.map(({path,mediaType})=>({path,mediaType})),roleSettingsPath:this.deps.roleSettings?.(run.turn.provider,run.turn.nativeId)??null,roomTools,signal:run.controller.signal,
        onPid:pid=>{run.pids.add(pid);this.update(id,run,true);},
        onText:text=>{const first=!run.turn.reply&&text!=='';run.turn.reply=text;this.update(id,run,first);},
        onActivity:item=>{const old=run.turn.activity.findIndex(a=>a.id===item.id);if(old>=0)run.turn.activity[old]={...run.turn.activity[old],...item,title:item.title||run.turn.activity[old].title};else if(run.turn.activity.length<200)run.turn.activity.push(item);this.update(id,run,item.status==='running');},
        onSettings:settings=>{this.saveBinding(id,{...this.binding(id),settings});this.emit(id);},
        onControl:control=>{run.control=control;this.emit(id);},
        ask:(prompt,signal)=>this.ask(run,prompt,signal)});
      run.turn.status=run.turn.error?'interrupted':outcome.status;
    }catch(error){
      run.turn.status=run.controller.signal.aborted?'interrupted':'failed';run.turn.error??=error instanceof NativeChatError||error instanceof NativeExecutionError?error.code:/NATIVE_[A-Z_]+/.exec(String(error))?.[0]??safeError(error);
      // A holder came back before the engine started. Nothing ran, so this was no turn: your message waits again, first in line.
      if(!invoked&&run.queued&&!run.controller.signal.aborted)withdrawn=run.turn.error;
    }
    finally{
      if(monitor)clearInterval(monitor);if(run.timer)clearTimeout(run.timer);
      if(withdrawn){
        this.requeue(run.turn.id,id,run.queued!,withdrawn);
        this.running.delete(id);run.finish();this.emit(id);
        this.deps.turnEnded?.(run.turn.provider,run.turn.nativeId);
        this.waitForThread(id);
        return;
      }
      void this.attachments.remove(run.attachments).catch(()=>undefined);
      for(const pending of run.prompts.values())pending.resolve({requestId:randomUUID(),turnId:run.turn.id,promptId:pending.prompt.id,decision:'cancel'});
      run.prompts.clear();run.turn.finishedAt=now();this.saveTurn(run.turn,null);
      if(run.turn.status==='completed')this.execution.acknowledgeOperations(id);
      this.running.delete(id);run.finish();this.emit(id);
      this.deps.turnEnded?.(run.turn.provider,run.turn.nativeId);
      if(run.pendingOpen){const action=run.pendingOpen;this.leaveToYou(id);void this.performOpen(id,action).catch(()=>undefined);}
      // Only after a reply that completed. A stop, a failure or an unconfirmed turn leaves the next messages to you.
      else if(run.turn.status==='completed'){this.sendNext(id);void this.drain(id);}
      // Another process took the thread: not your stop, so what is in line still goes, in order, when the thread is free. It closes nothing:
      // you may have just opened that process.
      else if(run.turn.error==='NATIVE_EXTERNAL_WRITER'||run.turn.error==='NATIVE_PRESENCE_UNAVAILABLE'){this.sendNext(id,0);if(this.binding(id).queue?.some(item=>item.sending))this.waitForThread(id);}
      else this.leaveToYou(id);
    }
  }
  /**
   * After a reply, the first message in line is sent, whatever is marked behind it: what you wrote during the reply goes before
   * an answer that arrived after it. It was yours from the moment you wrote it. `closeUntil`: the limit of its right to close.
   */
  private sendNext(id:string,closeUntil?:number){
    const binding=this.binding(id),[first,...rest]=binding.queue??[];
    if(!first||first.sending)return;
    this.saveBinding(id,{...binding,queue:[{...first,sending:true,...(closeUntil===undefined?{}:{closeUntil})},...rest]});
  }
  private leaveToYou(id:string){
    const binding=this.binding(id);
    if(binding.queue?.some(item=>item.sending))this.saveBinding(id,{...binding,queue:binding.queue.map(({sending:_,...item})=>item)});
  }
  /**
   * The next message you sent goes, as an ordinary start under its own request: a retry or a restart can never run it twice.
   * What holds the thread only makes it wait. `itemId`: "Send now", your click on a message that waited for you.
   */
  private async drain(id:string,itemId?:string){
    if(this.stopped)return;
    const next=(this.binding(id).queue??[]).find(item=>itemId?item.requestId===itemId:item.sending);
    if(!next){this.endWait(id);return;}
    if(this.running.has(id)||this.draining.has(id))return;
    this.draining.add(id);
    let held:string|null=null,withdrawn=false,inboxed=false;
    try{
      const {sending:_sending,closeUntil:_closeUntil,turnId:_turnId,origin:_origin,...input}=next;
      // An answer the hook may already have shown to the agent goes only once: its proof withdraws the copy, an open offer waits.
      const verdict=await this.deps.arbitrateQueued?.(id,next.requestId)??'send';
      if(verdict==='withdrawn'){this.withdraw(id,next.requestId);withdrawn=true;}
      else if(verdict==='wait')held='ANSWER_OFFER_OPEN';
      // "Send to Desktop", his explicit choice: the open Desktop chat takes it through its inbox (#279). Never the default (#335).
      else if(next.delivery==='desktop'){if(await this.toDesktopInbox(id,next))inboxed=true;else held='NATIVE_DESKTOP_INBOX_FAILED';}
      else{
        // #335: the Board takes the conversation and runs the turn here, like T3 Code. An idle Desktop process on it ends
        // (proven gone before the turn starts: one writer); a busy one is waited for. Your message and a group's have no
        // limit; an answer from a card or a page has one minute.
        const closeUntil=Math.max(...(this.binding(id).queue??[]).filter(item=>item.sending||item.requestId===next.requestId).map(item=>item.closeUntil??Infinity));
        const {delivery:_delivery,...plain}=input;
        await this.start(id,plain,hash({id,...input}),null,next,closeUntil);
      }
    }catch(error){
      held=error instanceof NativeChatError||error instanceof NativeExecutionError?error.code:'NATIVE_QUEUE_HELD';
    }finally{this.draining.delete(id);}
    // What waits behind a message his open Desktop chat took goes the same way, in order (#279).
    if(inboxed){if(!this.stopped&&(this.binding(id).queue??[]).length){this.sendNext(id);void this.drain(id);}return;}
    // The next message in line goes as after a reply: the withdrawn answer was never a turn.
    if(withdrawn){if(!this.stopped){this.sendNext(id);void this.drain(id);}return;}
    // A drain that ends after shutdown writes nothing: the store may already be closed.
    if(this.stopped||!held||held==='NATIVE_QUEUE_ITEM_GONE')return;
    const binding=this.binding(id);
    // #335: Desktop is finishing a turn. The wait started at the first such hold, and it is bounded.
    const since=DESKTOP_FINISHING.has(held)?(binding.queueHold&&DESKTOP_FINISHING.has(binding.queueHold)&&typeof binding.queueHoldSince==='number'?binding.queueHoldSince:Date.now()):null;
    if(since!==null&&takeoverPhase({owner:'desktop',hold:held,waitingSince:since,now:Date.now()})==='expired'){this.waitExpired(id);return;}
    this.saveBinding(id,{...binding,queueHold:held,queueHoldSince:since,queue:(binding.queue??[]).map(item=>item.requestId===next.requestId?{...item,sending:true}:item)});this.emit(id);
    this.waitForThread(id);
  }
  /** #335: Desktop stayed busy past the limit. The Board stops waiting; the message stays first in line for "Send now". */
  private waitExpired(id:string){
    this.endWait(id);
    const binding=this.binding(id);
    this.saveBinding(id,{...binding,queueHold:DESKTOP_WAIT_EXPIRED,queueHoldSince:null,queue:(binding.queue??[]).map(({sending:_,...item})=>item)});
    this.emit(id);
  }
  /**
   * #279: a chat that Claude Desktop holds open takes what you send on the Board page at once, in that same conversation,
   * through its inbox: the Board neither closes his Desktop chat nor waits for it. The message leaves the queue only once
   * the inbox took it; otherwise it stays and goes the old way. Pictures and page notes keep the old way (text only).
   */
  private async toDesktopInbox(id:string,item:QueueItem):Promise<boolean>{
    const inbox=this.deps.desktopInbox;
    if(!inbox||!id.startsWith('claude:')||item.attachments?.length||item.fromNote||this.running.has(id))return false;
    if(!await inbox.held(id).catch(()=>false))return false;
    const text=inboxText(item.text);
    const sent=await inbox.post(id,text).catch(()=>({ok:false}));
    if(!sent.ok||this.stopped)return false;
    const binding=this.binding(id);
    const delivered=[...followed(binding),{requestId:item.requestId,text:item.text,at:now()}].slice(-DELIVERIES_KEPT);
    this.saveBinding(id,{...binding,queue:(binding.queue??[]).filter(entry=>entry.requestId!==item.requestId),queueHold:null,delivered});
    this.db.prepare('INSERT OR IGNORE INTO native_chat_operations(id,input_hash,payload) VALUES(?,?,?)').run(`inbox:${item.requestId}`,hash({id,requestId:item.requestId}),JSON.stringify({requestId:item.requestId,delivery:'desktop-inbox',outcome:'accepted'}));
    this.emit(id);
    return true;
  }
  private endWait(id:string){const wait=this.waits.get(id);if(wait)clearTimeout(wait.timer);this.waits.delete(id);}
  /** Looks again later. A process that stays is signalled again only at these looks, each time verified anew. */
  private waitForThread(id:string,count=true){
    if(this.stopped||this.runtime.demo)return;
    const wait=this.waits.get(id),tries=(wait?.tries??0)+(count?1:0);
    if(wait)clearTimeout(wait.timer);
    const delay=tries>WAIT_FAST_TRIES?WAIT_SLOW_MS:this.deps.waitRetryMs??WAIT_RETRY_MS;
    this.waits.set(id,{tries,timer:setTimeout(()=>void this.lookAgain(id).catch(()=>undefined),delay).unref()});
  }
  private async lookAgain(id:string){
    const binding=this.binding(id),hold=binding.queueHold;
    const deadline=finishDeadline(hold,binding.queueHoldSince);
    if(deadline!==null&&Date.now()>=deadline){this.waitExpired(id);return;}
    // A turn runs in Claude: one read of the small presence files says it, and the message goes within seconds of its end.
    if(hold==='NATIVE_TURN_RUNNING'&&id.startsWith('claude:')&&await desktopTurnRunning(this.runtime.home,id.slice('claude:'.length))){this.waitForThread(id,false);return;}
    await this.drain(id);
  }
  /** After a restart: what you sent and the Board had not started goes now. */
  resumeSending(){
    for(const row of this.db.prepare("SELECT id FROM native_chat_bindings WHERE payload LIKE '%\"sending\":true%'").all() as {id:string}[])void this.drain(row.id).catch(()=>undefined);
  }
  /** The UI's default delivery. Only the already-owned Codex connection can steer a running turn. */
  async dispatch(id:string,raw:unknown):Promise<NativeChatSendReceipt>{
    const input=NativeChatQueueSchema.parse(raw);
    return this.dispatchOnce(id,input);
  }
  private async dispatchOnce(id:string,input:QueueInput,fromQueue=false):Promise<NativeChatSendReceipt>{
    if(this.stopped)throw new NativeChatError('NATIVE_BUSY');
    this.operation(input.requestId,{id,action:'steer',...input});
    const key=`${id}:${input.requestId}`;
    const pending=this.dispatching.get(key);if(pending)return pending;
    const operation=this.dispatchMessage(id,input,fromQueue);
    this.dispatching.set(key,operation);
    try{return await operation;}finally{this.dispatching.delete(key);}
  }
  private async dispatchMessage(id:string,input:QueueInput,fromQueue=false):Promise<NativeChatSendReceipt>{
    const op={id,action:'steer',...input};
    const previous=this.operation(input.requestId,op) as NativeChatSendReceipt|null;
    if(previous)return previous;
    if(!fromQueue&&this.knows(id,input.requestId))return {requestId:input.requestId,delivery:'queue',outcome:'accepted'};
    const run=this.running.get(id),control=run?.control;
    const settings=this.binding(id).settings;
    const changesSettings=Boolean(input.model&&input.model!==settings?.model||input.effort&&input.effort!==settings?.effort);
    // Changed model settings belong to the next turn, never to a steer of this one.
    if(input.delivery!==undefined||changesSettings||!id.startsWith('codex:')||!control||run?.turn.status!=='running'||run.controller.signal.aborted){
      if(fromQueue)throw new NativeChatError('NATIVE_BUSY');
      return {...await this.accept(id,input),delivery:'queue',outcome:'accepted'};
    }
    const attachments=await this.attachments.resolve(input.attachments??[]);
    if(!attachments)throw new NativeChatError('NATIVE_ATTACHMENT_MISSING',400);
    // All asynchronous reads precede the durable claim. A turn that ended meanwhile queues exactly once.
    if(this.running.get(id)!==run||run.control!==control||run.turn.status!=='running'||run.controller.signal.aborted){
      if(fromQueue)return {requestId:input.requestId,delivery:'queue',outcome:'accepted'};
      return {...await this.accept(id,input),delivery:'queue',outcome:'accepted'};
    }
    const receipt:NativeChatSendReceipt={requestId:input.requestId,delivery:'steer',outcome:'uncertain',turnId:run.turn.id};
    if((run.turn.steers?.length??0)>=QUEUE_MAX)throw new NativeChatError('NATIVE_QUEUE_FULL');
    const message={id:input.requestId,text:input.text,createdAt:now(),status:'uncertain' as const,...(attachments.length?{images:attachments.length}:{})};
    this.execution.transaction(()=>{
      this.execution.assertChatAvailable(run.turn.provider,run.turn.nativeId,run.turn.id);
      if(this.deps.blocked(run.turn.provider,run.turn.nativeId))throw new NativeChatError('NATIVE_MANAGED_ELSEWHERE');
      if(fromQueue){
        const binding=this.binding(id);
        if(!binding.queue?.some(item=>item.requestId===input.requestId))throw new NativeChatError('NATIVE_QUEUE_ITEM_GONE');
        this.saveBinding(id,{...binding,queue:binding.queue.filter(item=>item.requestId!==input.requestId)});
      }
      // Written before the RPC: a restart cannot turn a lost steer into another send.
      this.receipt(input.requestId,op,receipt);
      run.turn.steers=[...(run.turn.steers??[]),message];this.saveTurn(run.turn,process.pid);
    });
    this.emit(id);
    let outcome:'accepted'|'rejected'|'uncertain';
    try{outcome=await control.steer({requestId:input.requestId,text:input.text,attachments});}catch{outcome='uncertain';}
    // Shutdown already saved the pending message as uncertain. No late acknowledgement can write to a closed store.
    if(this.stopped)return receipt;
    if(outcome==='rejected'){
      run.turn.steers=run.turn.steers?.filter(item=>item.id!==input.requestId);
      await this.accept(id,input);
      receipt.delivery='queue';receipt.outcome='accepted';delete receipt.turnId;
    }else if(outcome==='accepted'){
      const held=run.turn.steers?.find(item=>item.id===input.requestId);if(held)held.status='accepted';
      receipt.outcome='accepted';
      // Retain steer images until the owning turn releases them.
      if(this.running.get(id)===run)run.attachments.push(...attachments);
      else void this.attachments.remove(attachments).catch(()=>undefined);
    }
    this.db.prepare('UPDATE native_chat_operations SET payload=? WHERE id=?').run(JSON.stringify(receipt),input.requestId);
    this.saveTurn(run.turn,this.running.get(id)===run?process.pid:null);this.emit(id);
    return receipt;
  }
  /**
   * The message you send. This one write makes it durable. No process or file is read here, so the answer is immediate.
   * Then it goes by itself; what holds its thread only makes it wait, and the page says so in one line.
   * The first message of a chat is also your consent to continue it here.
   */
  async accept(id:string,raw:unknown,options:{closeUntil?:number;beforeQueue?:()=>boolean;origin?:'room'}={}):Promise<NativeChatSendReceipt>{
    if(!/^(claude|codex):[a-f0-9-]{36}$/i.test(id))throw new NativeChatError('NATIVE_ID_MISSING',400);
    const input=NativeChatQueueSchema.parse(raw);
    // A comment continuation reserves its turn when accepted, even while another reply keeps it queued.
    const receipt:NativeChatSendReceipt={requestId:input.requestId,...(input.fromNote?{turnId:randomUUID()}:{} )};
    const prior=()=>{
      const queued=this.binding(id).queue?.find(item=>item.requestId===input.requestId);
      const row=this.db.prepare('SELECT payload FROM native_chat_turns WHERE request_id=?').get(input.requestId) as {payload:string}|undefined;
      const turn=row?JSON.parse(row.payload) as NativeChatTurn:null;
      return {requestId:input.requestId,...(input.fromNote?{turnId:queued?.turnId??turn?.id}:{} )};
    };
    const seen=()=>Boolean(this.binding(id).queue?.some(item=>item.requestId===input.requestId)||this.db.prepare('SELECT 1 FROM native_chat_turns WHERE request_id=?').get(input.requestId));
    if(seen())return prior();
    if(input.model&&!modelsFor(id.split(':')[0] as NativeProvider).includes(input.model as never))throw new NativeChatError('NATIVE_MODEL_UNKNOWN',400);
    if(!await this.attachments.resolve(input.attachments??[]))throw new NativeChatError('NATIVE_ATTACHMENT_MISSING',400);
    const consented=this.execution.transaction(()=>{
      if(options.beforeQueue&&!options.beforeQueue())return null;
      if(seen())return null;
      const binding=this.binding(id);
      if((binding.queue?.length??0)>=QUEUE_MAX)throw new NativeChatError('NATIVE_QUEUE_FULL');
      const {beforeQueue:_,...queueOptions}=options;
      this.saveBinding(id,{...binding,activated:true,...(binding.activated?{}:{handoff:null}),queue:[...(binding.queue??[]),{...input,sending:true,...(receipt.turnId?{turnId:receipt.turnId}:{}),...queueOptions}],queueHold:null});
      return !binding.activated;
    });
    if(consented===null)return prior();
    if(consented)this.deps.retained();
    this.endWait(id);this.emit(id);
    void this.drain(id).catch(()=>undefined);
    return receipt;
  }
  /**
   * What he said on a card or a page, at `humanAt`, or a worker's own message (null). It goes the same way as a message, in
   * the queue. For one minute after his act it may close an idle Desktop process. After that it never does, and neither does
   * a worker's message: it waits for the thread to be free, and says so. A thread that cannot ever take it is said at once.
   */
  async acceptAnswer(id:string,input:{requestId:string;text:string},humanAt:number|null,beforeQueue?:()=>boolean):Promise<NativeChatSendReceipt>{
    const state=await this.snapshot(id);
    if(state.reason&&!THREAD_HELD.has(state.reason))throw new NativeChatError(state.reason);
    return this.accept(id,input,{closeUntil:humanAt===null?0:humanAt+HUMAN_ACTION_MS,beforeQueue});
  }
  /** Agent mail never grants a human handoff or the right to interrupt a managed role. */
  async acceptRoom(id:string,input:{requestId:string;text:string}) {
    const state=await this.snapshot(id);
    if(!state.provider||state.reason&&!THREAD_HELD.has(state.reason))throw new NativeChatError(state.reason??'NATIVE_HISTORY_UNAVAILABLE');
    // #335: a group message takes a conversation Desktop holds idle, like his own message; a busy one is waited for.
    return this.accept(id,input,{origin:'room'});
  }
  roomWakeStatus(id:string,requestId:string):'queued'|'done'|'unreachable'|'uncertain'|'missing' {
    const binding=this.binding(id);
    // #335: a member whose Desktop chat finishes a turn waits for it (bounded), then the Board takes over.
    if(binding.queue?.some(item=>item.requestId===requestId))return binding.queueHold&&!THREAD_HELD.has(binding.queueHold)&&!DESKTOP_FINISHING.has(binding.queueHold)&&binding.queueHold!=='NATIVE_HELD_IN_CLAUDE'?'unreachable':'queued';
    const row=this.db.prepare('SELECT payload,child_pids FROM native_chat_turns WHERE session_id=? AND request_id=?').get(id,requestId) as {payload:string;child_pids:string|null}|undefined;
    if(!row)return 'missing';
    const turn=JSON.parse(row.payload) as NativeChatTurn;
    // A turn whose process end was not confirmed keeps its wake slot until every child is proven gone,
    // also after a restart (Sol review, PR 132: four such failures used to let a fifth process start).
    if(!active(turn)&&turn.error==='NATIVE_RELEASE_UNCONFIRMED'){
      let pids:number[]=[];try{pids=JSON.parse(row.child_pids??'[]');}catch{pids=[];}
      if(!Array.isArray(pids)||pids.some(pid=>typeof pid!=='number'||nativeOwnerAlive(pid)))return 'queued';
      return 'done';
    }
    return active(turn)?'queued':turn.status==='uncertain'?'uncertain':'done';
  }
  /** A room turn's state and reply text, read from its stored row (no transcript read). Null while it waits in the queue. */
  turnReply(id:string,requestId:string):{status:NativeChatTurn['status'];reply:string;error:string|null}|null{
    const run=[...this.running.values()].find(r=>r.turn.sessionId===id&&r.turn.requestId===requestId);
    if(run)return {status:run.turn.status,reply:run.turn.reply,error:run.turn.error};
    const row=this.db.prepare('SELECT payload FROM native_chat_turns WHERE session_id=? AND request_id=?').get(id,requestId) as {payload:string}|undefined;
    if(!row)return null;
    const turn=JSON.parse(row.payload) as NativeChatTurn;
    return {status:turn.status,reply:turn.reply??'',error:turn.error};
  }
  /** Group Stop (#220): stops the running turn that this room wake started, with the same code as POST /native/stop. */
  async stopRequest(id:string,requestId:string):Promise<boolean>{
    const run=this.running.get(id);if(!run||run.turn.requestId!==requestId)return false;
    await this.stop(id,run.turn.id,randomUUID());return true;
  }
  /** Whether this thread has this request: in its queue, or as a turn. */
  knows(id:string,requestId:string):boolean{
    return Boolean(this.binding(id).queue?.some(item=>item.requestId===requestId)||this.db.prepare('SELECT 1 FROM native_chat_turns WHERE request_id=?').get(requestId));
  }
  /** What holds this message in the queue, or null when it is not waiting there. */
  waitingCode(id:string,requestId:string):string|null{
    const binding=this.binding(id);
    return binding.queue?.some(item=>item.requestId===requestId)?binding.queueHold??null:null;
  }
  /** Its answer was read or its card closed while it waited: it has nothing left to do in the thread. */
  withdraw(id:string,requestId:string){
    const binding=this.binding(id);
    if(!binding.queue?.some(item=>item.requestId===requestId))return;
    const queue=binding.queue.filter(item=>item.requestId!==requestId);
    this.saveBinding(id,{...binding,queue,queueHold:queue.length?binding.queueHold??null:null});
    if(!queue.length)this.endWait(id);
    this.emit(id);
  }
  /** A message for after this reply. Idle already: it starts now. */
  async enqueue(id:string,raw:unknown){
    const input=NativeChatQueueSchema.parse(raw),ref=await this.reference(id);
    // A repeat of what was accepted: its images may be gone already, and it is still accepted.
    const seen=()=>Boolean(this.binding(id).queue?.some(item=>item.requestId===input.requestId)||this.db.prepare('SELECT 1 FROM native_chat_turns WHERE request_id=?').get(input.requestId));
    if(seen())return this.snapshot(id);
    if(input.model&&!modelsFor(ref.session.provider as NativeProvider).includes(input.model as never))throw new NativeChatError('NATIVE_MODEL_UNKNOWN',400);
    if(!await this.attachments.resolve(input.attachments??[]))throw new NativeChatError('NATIVE_ATTACHMENT_MISSING',400);
    // After the await: another message may have arrived. The read and the write are one step.
    const known=this.execution.transaction(()=>{
      if(seen())return true;
      const binding=this.binding(id);
      if(!binding.activated)throw new NativeChatError('NATIVE_ACTIVATE_REQUIRED');
      if((binding.queue?.length??0)>=QUEUE_MAX)throw new NativeChatError('NATIVE_QUEUE_FULL');
      // Idle already: it goes now, like a message sent from an idle chat.
      this.saveBinding(id,{...binding,queue:[...(binding.queue??[]),{...input,...(this.running.has(id)?{}:{sending:true})}],queueHold:null});
      return false;
    });
    if(known)return this.snapshot(id);
    this.emit(id);
    if(!this.running.has(id))void this.drain(id);
    return this.snapshot(id);
  }
  /** Out of the queue, unsent. Already started: it is no longer here, which says the same thing. */
  async dequeue(id:string,itemId:string,editing=false){
    uuid.parse(itemId);await this.reference(id);
    const binding=this.binding(id);
    if(editing&&!binding.queue?.some(item=>item.requestId===itemId))throw new NativeChatError('NATIVE_QUEUE_ITEM_GONE');
    const queue=(binding.queue??[]).filter(item=>item.requestId!==itemId);
    this.saveBinding(id,{...binding,queue,queueHold:queue.length?binding.queueHold??null:null});
    if(!queue.length)this.endWait(id);
    this.emit(id);
    return this.snapshot(id);
  }
  /** "Send now": your decision, for a queue that waits after a stop or a refusal. */
  async sendQueued(id:string,itemId:string){
    uuid.parse(itemId);await this.reference(id);
    if(this.running.has(id)){
      const item=this.binding(id).queue?.find(value=>value.requestId===itemId);
      if(!item)return this.snapshot(id);
      const run=this.running.get(id)!;
      if(!run.control||run.turn.status!=='running'||!id.startsWith('codex:'))throw new NativeChatError('NATIVE_BUSY');
      if(item.fromNote)throw new NativeChatError('NATIVE_BUSY');
      const {sending:_sending,closeUntil:_closeUntil,delivery:_delivery,turnId:_turnId,origin:_origin,...input}=item;
      await this.dispatchOnce(id,input,true);
      return this.snapshot(id);
    }
    this.endWait(id);
    // Your click: whatever this message was, it is your own act now. A wait for Desktop starts again from now (#335).
    const binding=this.binding(id);
    this.saveBinding(id,{...binding,queueHoldSince:null,queue:(binding.queue??[]).map(({closeUntil,...item})=>item.requestId===itemId?item:{...item,...(closeUntil===undefined?{}:{closeUntil})})});
    await this.drain(id,itemId);
    return this.snapshot(id);
  }
  private ask(run:Running,spec:Omit<NativeChatPrompt,'id'|'turnId'|'createdAt'>,signal?:AbortSignal):Promise<NativeChatAnswerInput>{
    const prompt:NativeChatPrompt={...spec,id:randomUUID(),turnId:run.turn.id,createdAt:now()};
    return new Promise(resolve=>{
      let resolved=false;
      const finish=(answer:NativeChatAnswerInput)=>{if(resolved)return;resolved=true;signal?.removeEventListener('abort',cancel);run.controller.signal.removeEventListener('abort',cancel);run.prompts.delete(prompt.id);if(active(run.turn)&&run.turn.status!=='stopping')run.turn.status=run.prompts.size?'needs-input':'running';this.update(run.turn.sessionId,run,true);resolve(answer);};
      const cancel=()=>finish({requestId:randomUUID(),turnId:run.turn.id,promptId:prompt.id,decision:'cancel'});
      run.prompts.set(prompt.id,{prompt,resolve:finish});run.turn.status='needs-input';this.update(run.turn.sessionId,run,true);
      signal?.addEventListener('abort',cancel,{once:true});run.controller.signal.addEventListener('abort',cancel,{once:true});if(signal?.aborted||run.controller.signal.aborted)cancel();
    });
  }
  async answer(id:string,raw:unknown){
    const input=NativeChatAnswerSchema.parse(raw),op={id,action:'answer',...input};if(this.operation(input.requestId,op))return this.snapshot(id);
    const run=this.running.get(id),pending=run?.prompts.get(input.promptId);if(!run||run.turn.id!==input.turnId||!pending)throw new NativeChatError('NATIVE_PROMPT_EXPIRED');
    if(input.scope&&(input.decision!=='allow'||!pending.prompt.allowForSession))throw new NativeChatError('NATIVE_ANSWER_REQUIRED',400);
    if(pending.prompt.kind==='question'&&!input.decision){
      if(!input.answers||pending.prompt.questions.some(q=>!input.answers?.[q.id]?.some(v=>v.trim())))throw new NativeChatError('NATIVE_ANSWER_REQUIRED',400);
    }else if(!input.decision||!pending.prompt.decisions.includes(input.decision)&&!(input.decision==='allow'&&input.scope==='session'&&pending.prompt.allowForSession))throw new NativeChatError('NATIVE_ANSWER_REQUIRED',400);
    this.receipt(input.requestId,op,{answered:true});pending.resolve(input);return this.snapshot(id);
  }
  async stop(id:string,turnId:string,requestId:string){
    uuid.parse(turnId);uuid.parse(requestId);const op={id,turnId,action:'stop'};if(this.operation(requestId,op))return this.snapshot(id);
    const run=this.running.get(id);if(!run||run.turn.id!==turnId)throw new NativeChatError('NATIVE_TURN_FINISHED');
    run.turn.status='stopping';run.controller.abort();this.update(id,run,true);this.receipt(requestId,op,{stopping:true});return this.snapshot(id);
  }
  async open(id:string,raw:unknown):Promise<NativeChatOpenReceipt>{
    const input=NativeChatOpenSchema.parse(raw),op={id,action:'open',...input},old=this.operation(input.requestId,op);if(old)return old;
    const state=await this.snapshot(id);if(!state.destinations[input.target].enabled)throw new NativeChatError(state.destinations[input.target].reason??'NATIVE_UNAVAILABLE');
    const showOnly=state.destinations[input.target].kind==='show';
    if(!showOnly&&state.provider&&state.nativeId)await this.deps.prepareOpen?.(state.provider,state.nativeId,input.requestId);
    const repeated=this.operation(input.requestId,op);if(repeated)return repeated;
    if(this.opening.has(id))throw new NativeChatError('NATIVE_HANDOFF_PENDING');
    const run=this.running.get(id);
    if(run){
      if(input.when==='now')throw new NativeChatError('NATIVE_BUSY');
      if(run.pendingOpen)throw new NativeChatError('NATIVE_HANDOFF_PENDING');
      const result:NativeChatOpenReceipt={requestId:input.requestId,target:input.target,outcome:'queued',code:'NATIVE_HANDOFF_QUEUED',at:now()};
      this.receipt(input.requestId,op,result);run.pendingOpen=input;this.saveBinding(id,{...this.binding(id),handoff:result});
      if(input.when==='stop'){run.turn.status='stopping';run.controller.abort();this.update(id,run,true);}this.emit(id);return result;
    }
    const pending:NativeChatOpenReceipt={requestId:input.requestId,target:input.target,outcome:'uncertain',code:'NATIVE_OPEN_PENDING',at:now()};
    this.receipt(input.requestId,op,pending);
    const operation=this.performOpen(id,input,showOnly).finally(()=>this.opening.delete(id));this.opening.set(id,operation);return operation;
  }
  private reserveOperation(id:string,requestId:string,initial?:{input:unknown;receipt:unknown},opening=false){
    const [provider,nativeId]=id.split(':');
    this.execution.transaction(()=>{
      const blocked=opening&&this.deps.openBlockReason?this.deps.openBlockReason(provider as NativeProvider,nativeId):this.deps.blocked(provider as NativeProvider,nativeId)?'NATIVE_MANAGED_ELSEWHERE':null;
      if(blocked)throw new NativeChatError(blocked);
      if(opening){
        const conflict=this.execution.personalOpenConflict(provider,nativeId)??this.execution.companionConflict(provider,nativeId)??this.execution.nativeConflict(id,false,undefined,requestId);
        if(conflict)throw new NativeExecutionError(conflict);
      }else this.execution.assertChatAvailable(provider,nativeId,undefined,requestId);
      if(initial)this.receipt(requestId,initial.input,initial.receipt);
      this.db.prepare('UPDATE native_chat_operations SET execution=? WHERE id=?').run(JSON.stringify({sessionId:id,status:'pending',ownerPid:process.pid}),requestId);
    });
  }
  private async performOpen(id:string,input:NativeChatOpenInput,showOnly=false):Promise<NativeChatOpenReceipt>{
    let result:NativeChatOpenReceipt;
    try{
      if(!showOnly)this.reserveOperation(id,input.requestId,undefined,true);
      const ref=await this.reference(id),provider=ref.session.provider as NativeProvider,state=await this.deps.owner(provider,ref.session.nativeId!,new Set());
      const show=input.target==='desktop'&&state.owner==='desktop'||input.target==='iterm'&&state.owner==='terminal';
      if(showOnly&&!show)throw new NativeChatError('NATIVE_OWNED_ELSEWHERE');
      if(state.owner!=='none'&&!show)throw new NativeChatError(state.reason??'NATIVE_OWNED_ELSEWHERE');
      if(input.target==='desktop'){
        if(!await this.appAvailable(provider))throw new NativeChatError('NATIVE_APP_MISSING');
        if(provider==='codex')await this.host.showCodex(ref.session.nativeId!,state.pids[0]);
        else if(ref.session.directory)await this.host.showClaude!(ref.session.nativeId!,ref.session.directory,show);else throw new NativeChatError('NATIVE_DIRECTORY_MISSING');
      }else{const receipt=await this.deps.openTerminal(ref.session,input.requestId);if(!['opened','focused','showed-codex'].includes(receipt.outcome))throw new NativeChatError(receipt.code);}
      result={requestId:input.requestId,target:input.target,outcome:show?'shown':'opened',code:show?'NATIVE_SHOWN':'NATIVE_OPENED',at:now()};
      this.saveBinding(id,{...this.binding(id),activated:false,handoff:result});
    }catch(error){result={requestId:input.requestId,target:input.target,outcome:error instanceof NativeChatError||error instanceof NativeExecutionError?'refused':'uncertain',code:error instanceof NativeChatError||error instanceof NativeExecutionError?error.code:'NATIVE_OPEN_UNCONFIRMED',at:now()};this.saveBinding(id,{...this.binding(id),handoff:result});}
    const op={id,action:'open',...input};
    this.db.prepare('INSERT INTO native_chat_operations(id,input_hash,payload,execution) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,execution=excluded.execution').run(input.requestId,hash(op),JSON.stringify(result),result.outcome==='uncertain'?JSON.stringify({sessionId:id,status:'uncertain',ownerPid:process.pid}):null);
    if(result.outcome==='opened'||result.outcome==='shown')this.execution.acknowledgeOperations(id);
    this.emit(id);return result;
  }
  async rename(id:string,title:string,requestId:string){
    uuid.parse(requestId);const clean=z.string().trim().min(1).max(180).refine(s=>!/[\x00-\x1f\x7f]/.test(s)).parse(title),op={id,action:'title',title:clean};const old=this.operation(requestId,op);if(old){if(old.code)throw new NativeChatError(old.code);return old;}
    const state=await this.snapshot(id);if(state.title.mode!=='native'||!state.title.enabled)throw new NativeChatError(state.title.reason??'NATIVE_RENAME_UNAVAILABLE');
    const ref=await this.reference(id);
    this.reserveOperation(id,requestId,{input:op,receipt:{code:'NATIVE_RENAME_UNCONFIRMED'}});
    try{
    if(ref.session.provider==='claude'){await renameSession(ref.session.nativeId!,clean,{dir:ref.session.directory!});const after=await getSessionInfo(ref.session.nativeId!,{dir:ref.session.directory!});if(after?.customTitle!==clean)throw new NativeChatError('NATIVE_RENAME_UNCONFIRMED');}
    else{const rpc=new NativeRpc(ref.session.directory!);try{await rpc.initialize();await rpc.request('thread/name/set',{threadId:ref.session.nativeId,name:clean});const after=await rpc.request('thread/read',{threadId:ref.session.nativeId,includeTurns:false});if(after.thread?.name!==clean)throw new NativeChatError('NATIVE_RENAME_UNCONFIRMED');}finally{await rpc.close();}}
    const result={title:clean,nativeId:ref.session.nativeId};
    this.db.prepare('UPDATE native_chat_operations SET payload=?,execution=NULL WHERE id=?').run(JSON.stringify(result),requestId);this.execution.acknowledgeOperations(id);this.emit(id);return result;
    }catch(error){this.db.prepare("UPDATE native_chat_operations SET execution=json_set(execution,'$.status','uncertain') WHERE id=?").run(requestId);throw error;}

  }
  async shutdown(){this.stopped=true;for(const id of [...this.waits.keys()])this.endWait(id);const runs=[...this.running.values()];for(const run of runs)run.controller.abort();await Promise.allSettled(runs.map(r=>r.ended));}
}
