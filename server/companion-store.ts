import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CompanionContext, CompanionConversation, CompanionCreateInput, CompanionDetail, CompanionProvider, CompanionSegment, CompanionSendInput, CompanionTurn, CompanionTurnUpdate } from '../shared/companion';
import type { CompanionPageContext } from '../shared/companion-page';
import type { ModelSettings } from '../shared/model-settings';
import { defaultModelSettings, selectModelSettings } from './model-settings';
import { NativeExecutionGate } from './native-execution';
import { checkedPageCapture } from './page-capture';
import type { PageCapture } from '../shared/page-sight';

export class CompanionError extends Error {
  constructor(readonly code: string, readonly status: 400 | 404 | 409 | 503 = 409) { super(code); }
}
const now = () => new Date().toISOString();
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const alive=(pid:number|null)=>{if(!pid||!Number.isSafeInteger(pid)||pid<1)return false;try{process.kill(pid,0);return true;}catch(error){return (error as NodeJS.ErrnoException).code!=='ESRCH';}};
export const companionBusy = (turn: CompanionTurn) => turn.status === 'preparing' || turn.status === 'running';
export function ownedCompanionIds(db:DatabaseSync):Set<string>{
  try{return new Set((db.prepare('SELECT payload FROM companion_conversations').all() as {payload:string}[]).flatMap(row=>{
    const chat=JSON.parse(row.payload) as CompanionConversation;return chat.segments.flatMap(s=>s.nativeId?[`${s.provider}:${s.nativeId}`]:[]);
  }));}catch{return new Set();}
}
// Preserve hashes for retries recorded by clients before page context existed.
const withPage=(parts:unknown[],input:CompanionCreateInput)=>input.page?[...parts,input.page,input.expectedPageRevision??null]:parts;
const withModel=(parts:unknown[],input:CompanionCreateInput)=>input.model!==undefined||input.effort!==undefined?[...parts,{model:input.model??null,effort:input.effort??null}]:parts;
const withCapture=(parts:unknown[],input:CompanionCreateInput)=>input.capture?[...parts,input.capture]:parts;
const creationHash = (input: CompanionCreateInput) => hash(withCapture(withModel(withPage([input.provider,input.text,input.context,input.expectedContextRevision??null],input),input),input));
const sendHash = (id: string, input: CompanionSendInput) => hash(withCapture(withModel(withPage([id,input.provider,input.text,input.context,input.expectedSegmentId,input.expectedContextRevision??null],input),input),input));

export class CompanionStore {
  private readonly execution:NativeExecutionGate;
  constructor(readonly db: DatabaseSync,readonly defaults:(provider:CompanionProvider)=>ModelSettings=provider=>defaultModelSettings('/unused',provider)) {
    this.execution=new NativeExecutionGate(db);
    db.exec(`CREATE TABLE IF NOT EXISTS companion_conversations(id TEXT PRIMARY KEY,request_id TEXT UNIQUE NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS companion_turns(id TEXT PRIMARY KEY,request_id TEXT UNIQUE NOT NULL,conversation_id TEXT NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL,owner_pid INTEGER);
      CREATE INDEX IF NOT EXISTS companion_turn_chat ON companion_turns(conversation_id);`);
    if(!(db.prepare('PRAGMA table_info(companion_turns)').all() as {name:string}[]).some(c=>c.name==='owner_pid'))db.exec('ALTER TABLE companion_turns ADD COLUMN owner_pid INTEGER');
  }
  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private saveConversation(conversation: CompanionConversation) {
    this.db.prepare('UPDATE companion_conversations SET payload=? WHERE id=?').run(JSON.stringify(conversation), conversation.id);
  }
  private saveTurn(turn: CompanionTurn) {
    this.db.prepare('UPDATE companion_turns SET payload=? WHERE id=?').run(JSON.stringify(turn), turn.id);
  }
  list(): CompanionConversation[] {
    return (this.db.prepare('SELECT payload FROM companion_conversations ORDER BY rowid DESC').all() as {payload:string}[])
      .map(row => JSON.parse(row.payload) as CompanionConversation).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  get(id: string): CompanionConversation {
    const row = this.db.prepare('SELECT payload FROM companion_conversations WHERE id=?').get(id) as {payload:string}|undefined;
    if (!row) throw new CompanionError('COMPANION_NOT_FOUND', 404);
    return JSON.parse(row.payload);
  }
  rename(id:string,title:string){
    const conversation=this.get(id);conversation.title=title;conversation.updatedAt=now();this.saveConversation(conversation);return conversation;
  }
  detail(id: string, before?: string): CompanionDetail {
    const conversation=this.get(id);
    let bound=Number.MAX_SAFE_INTEGER;
    if(before){
      if(this.turn(before).conversationId!==id)throw new CompanionError('COMPANION_INVALID_CURSOR',400);
      bound=Number((this.db.prepare('SELECT rowid AS n FROM companion_turns WHERE id=?').get(before) as {n:number}).n);
    }
    const rows=this.db.prepare('SELECT payload FROM companion_turns WHERE conversation_id=? AND rowid<? ORDER BY rowid DESC LIMIT 51').all(id,bound) as {payload:string}[];
    const turns=rows.slice(0,50).map(row=>JSON.parse(row.payload) as CompanionTurn).reverse();
    return {conversation,turns,hasMore:rows.length>50,before:rows.length>50?turns[0].id:null};
  }
  /** Every earlier turn of a chat, oldest first: unpaged, for checks that must see all of it. */
  allTurns(conversationId:string):CompanionTurn[]{
    return (this.db.prepare('SELECT payload FROM companion_turns WHERE conversation_id=? ORDER BY rowid').all(conversationId) as {payload:string}[]).map(row=>JSON.parse(row.payload) as CompanionTurn);
  }
  turn(id: string): CompanionTurn {
    const row = this.db.prepare('SELECT payload FROM companion_turns WHERE id=?').get(id) as {payload:string}|undefined;
    if (!row) throw new CompanionError('COMPANION_TURN_NOT_FOUND', 404);
    return JSON.parse(row.payload);
  }
  isArtifactReviewTurn(id:string):boolean{
    try{return Boolean(this.db.prepare("SELECT 1 FROM artifact_reviews WHERE json_extract(payload,'$.turnId')=?").get(id));}
    catch{return false;}
  }
  created(input: CompanionCreateInput): {conversation:CompanionConversation;turn:CompanionTurn;created:false}|null {
    const row=this.db.prepare('SELECT input_hash,payload FROM companion_conversations WHERE request_id=?').get(input.requestId) as {input_hash:string;payload:string}|undefined;
    if(!row)return null;
    if(row.input_hash!==creationHash(input))throw new CompanionError('COMPANION_REQUEST_CONFLICT');
    const conversation=JSON.parse(row.payload) as CompanionConversation;
    const turn=this.db.prepare('SELECT payload FROM companion_turns WHERE request_id=?').get(input.requestId) as {payload:string};
    return {conversation,turn:JSON.parse(turn.payload),created:false};
  }
  create(input: CompanionCreateInput) {
    return this.transaction(()=>{
      const prior=this.created(input);if(prior)return prior;
      const at=now();
      const segment:CompanionSegment={id:randomUUID(),provider:input.provider,nativeId:null,startedAt:at,seed:{kind:'empty'}};
      const conversation:CompanionConversation={id:randomUUID(),title:input.text.replace(/\s+/g,' ').trim().slice(0,80),provider:input.provider,
        nativeId:null,source:input.context,segments:[segment],createdAt:at,updatedAt:at,activeTurnId:null};
      this.db.prepare('INSERT INTO companion_conversations VALUES(?,?,?,?)').run(conversation.id,input.requestId,creationHash(input),JSON.stringify(conversation));
      const turn=this.insertTurn(conversation,{...input,expectedSegmentId:segment.id},hash(['first',creationHash(input)]));
      return {conversation,turn,created:true};
    });
  }
  existingTurn(id: string, input: CompanionSendInput): CompanionTurn | null {
    const row=this.db.prepare('SELECT input_hash,payload FROM companion_turns WHERE request_id=?').get(input.requestId) as {input_hash:string;payload:string}|undefined;
    if(!row)return null;
    if(row.input_hash!==sendHash(id,input))throw new CompanionError('COMPANION_REQUEST_CONFLICT');
    return JSON.parse(row.payload);
  }
  begin(id: string, input: CompanionSendInput): {turn:CompanionTurn;created:boolean} {
    return this.transaction(()=>{
      const prior=this.existingTurn(id,input);if(prior)return {turn:prior,created:false};
      const conversation=this.get(id);
      if(conversation.activeTurnId&&companionBusy(this.turn(conversation.activeTurnId)))throw new CompanionError('COMPANION_BUSY');
      const previous=conversation.segments.at(-1)!;
      if(previous.id!==input.expectedSegmentId)throw new CompanionError('COMPANION_SEGMENT_CHANGED');
      if(previous.provider===input.provider&&previous.nativeId&&this.execution.nativeConflict(`${previous.provider}:${previous.nativeId}`,true))throw new CompanionError('COMPANION_NATIVE_BUSY');
      if(previous.provider!==input.provider)conversation.segments.push({id:randomUUID(),provider:input.provider,nativeId:null,startedAt:now(),seed:{kind:'chat-copy',fromSegmentId:previous.id,messages:0,truncated:false}});
      return {turn:this.insertTurn(conversation,input,sendHash(id,input)),created:true};
    });
  }
  private insertTurn(conversation:CompanionConversation,input:CompanionSendInput,inputHash:string):CompanionTurn {
    const segment=conversation.segments.at(-1)!,at=now();
    const settings=selectModelSettings(input.provider,conversation.modelSettings?.[input.provider]??this.defaults(input.provider),input);
    conversation.modelSettings={...conversation.modelSettings,[input.provider]:settings};
    const turn:CompanionTurn={id:randomUUID(),requestId:input.requestId,conversationId:conversation.id,segmentId:segment.id,provider:input.provider,
      nativeId:segment.nativeId,text:input.text,context:null,page:null,...(input.capture?{capture:checkedPageCapture(input.capture)}:{}),reply:'',status:'preparing',error:null,createdAt:at,completedAt:null,execution:{...settings,reportedModel:null}};
    conversation.provider=input.provider;conversation.nativeId=segment.nativeId;conversation.activeTurnId=turn.id;conversation.updatedAt=at;
    this.db.prepare('INSERT INTO companion_turns(id,request_id,conversation_id,input_hash,payload,owner_pid) VALUES(?,?,?,?,?,?)').run(turn.id,input.requestId,conversation.id,inputHash,JSON.stringify(turn),process.pid);
    this.saveConversation(conversation);return turn;
  }
  context(id:string,context:CompanionContext|null) {
    const turn=this.turn(id);if(!companionBusy(turn))return;
    turn.context=context;this.saveTurn(turn);
  }
  page(id:string,page:CompanionPageContext|null) {
    const turn=this.turn(id);if(!companionBusy(turn))return;
    turn.page=page;this.saveTurn(turn);
  }
  capture(id:string,capture:PageCapture) {
    const turn=this.turn(id);if(!companionBusy(turn))return;
    turn.capture=capture;this.saveTurn(turn);
  }
  origin(id:string,origin:NonNullable<CompanionTurn['origin']>){const turn=this.turn(id);turn.origin=origin;this.saveTurn(turn);return turn;}
  running(id:string) {
    const turn=this.turn(id);if(!companionBusy(turn))return;
    turn.status='running';this.saveTurn(turn);
  }
  stopping(id:string){
    const turn=this.turn(id);if(companionBusy(turn)){turn.error='COMPANION_STOPPING';this.saveTurn(turn);}return turn;
  }
  seed(id:string,messages:number,truncated:boolean) {
    const turn=this.turn(id),conversation=this.get(turn.conversationId),segment=conversation.segments.find(s=>s.id===turn.segmentId);
    if(!segment||!companionBusy(turn))return;
    if(segment.seed.kind==='chat-copy')segment.seed={...segment.seed,messages,truncated};
    this.saveConversation(conversation);
  }
  native(id:string,nativeId:string) {
    this.transaction(()=>{
      const turn=this.turn(id);if(!companionBusy(turn))return;
      const conversation=this.get(turn.conversationId),segment=conversation.segments.find(s=>s.id===turn.segmentId)!;
      if(segment.nativeId&&segment.nativeId!==nativeId)throw new CompanionError('COMPANION_NATIVE_ID_CHANGED');
      turn.nativeId=nativeId;segment.nativeId=nativeId;this.saveTurn(turn);
      if(conversation.activeTurnId===id)conversation.nativeId=nativeId;
      this.saveConversation(conversation);
    });
  }
  progress(id:string,text:string) {
    const turn=this.turn(id);if(!companionBusy(turn))return;
    turn.reply=text.slice(0,100_000);this.saveTurn(turn);
  }
  reportedModel(id:string,model:string){
    const turn=this.turn(id);if(!companionBusy(turn)||!turn.execution)return;
    turn.execution.reportedModel=model;this.saveTurn(turn);
  }
  update(id:string,from:number):CompanionTurnUpdate {
    const turn=this.turn(id),reset=!companionBusy(turn)||from>turn.reply.length;
    const {reply,context,page,capture,...meta}=turn;
    const receipt=context?(({text,...rest})=>rest)(context):null;
    const pageReceipt=page?(({text,...rest})=>rest)(page):null;
    const captureReceipt=capture?(({image:_image,...rest})=>rest)(capture):undefined;
    return {turn:{...meta,context:receipt,page:pageReceipt,...(captureReceipt?{capture:captureReceipt}:{})},delta:reply.slice(reset?0:from),from:reset?0:from,length:reply.length,reset};
  }
  finish(id:string,status:'completed'|'failed'|'interrupted',error:string|null=null) {
    return this.transaction(()=>{
      const turn=this.turn(id);if(!companionBusy(turn))return turn;
      turn.status=status;turn.error=error;turn.completedAt=now();this.saveTurn(turn);
      const conversation=this.get(turn.conversationId);
      if(conversation.activeTurnId===id){conversation.activeTurnId=null;conversation.updatedAt=turn.completedAt;this.saveConversation(conversation);}
      return turn;
    });
  }
  /** Restart never resends a prompt or assumes its native process completed. */
  ownerAlive(id:string){return alive((this.db.prepare('SELECT owner_pid FROM companion_turns WHERE id=?').get(id) as {owner_pid:number|null}|undefined)?.owner_pid??null);}
  recover() {for(const conversation of this.list())if(conversation.activeTurnId&&!this.ownerAlive(conversation.activeTurnId))this.finish(conversation.activeTurnId,'interrupted','COMPANION_SERVICE_RESTARTED');}
  nativeSessions():{provider:CompanionProvider;id:string}[] {
    return this.list().flatMap(c=>c.segments.flatMap(s=>s.nativeId?[{provider:s.provider,id:s.nativeId}]:[]));
  }
}
