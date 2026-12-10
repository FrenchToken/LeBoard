import {createHash,randomBytes} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Caller} from './attention';
import {confirmCaller,type ToolExpectation,type ToolIdentity} from './native-inputs';
import {WorkError,WorkMutationSchema,WorkValidateSchema,type WorkValidate} from './work-store';
import {ThreadCommentSchema,type ThreadComment} from './ticket-thread';
import type {WorkMutation} from '../shared/work';
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
/** A board_work call: an assignment mutation, or a ticket thread comment (#374). */
export type WorkCall=WorkMutation|ThreadComment|WorkValidate;
export const parseWorkCall=(raw:unknown):WorkCall=>{
 const action=(raw as {action?:unknown})?.action;
 return action==='comment'?ThreadCommentSchema.parse(raw):action==='validate'?WorkValidateSchema.parse(raw):WorkMutationSchema.parse(raw) as WorkMutation;
};
/** Internal: a Board turn holds the thread, so the declaration waits. Never reaches a caller. */
const THREAD_HELD='WORK_THREAD_HELD';
interface Row {id:string;identity:string;input:string;fingerprint:string;deadline:number;status:string;owner:string|null;result:string|null;code:string|null}

/** Native tools may flush their caller evidence only after returning. No assignment exists before proof. */
/** The native board_work call with this request's exact mutation. */
const workCall=(requestId:string,fingerprint:string):ToolExpectation=>({tools:['board_work'],fields:{requestId},accept:(_tool,args)=>hash(JSON.stringify(parseWorkCall(args)))===fingerprint});
/** The native board_work receipt call for this request. */
const receiptCall=(requestId:string):ToolExpectation=>({tools:['board_work'],fields:{requestId,action:'receipt'}});
export class WorkDelivery {
 private timer:ReturnType<typeof setTimeout>|null=null;private inflight:Promise<void>|null=null;private stopped=false;
 constructor(private db:DatabaseSync,private home:string,private apply:(caller:Caller,input:WorkCall,ready:()=>void)=>Promise<unknown>,
  private confirm:(home:string,identity:ToolIdentity,expect?:ToolExpectation)=>Promise<Caller>=confirmCaller,private now=Date.now,private automatic=true,private held:(identity:ToolIdentity)=>boolean=()=>false){
  db.exec(`CREATE TABLE IF NOT EXISTS work_deliveries(id TEXT PRIMARY KEY,identity TEXT NOT NULL,input TEXT NOT NULL,fingerprint TEXT NOT NULL,deadline INTEGER NOT NULL,status TEXT NOT NULL,owner TEXT,result TEXT,code TEXT);
   CREATE TABLE IF NOT EXISTS work_capabilities(hash TEXT PRIMARY KEY,request_id TEXT NOT NULL);`);this.schedule();
 }
 stop(){this.stopped=true;if(this.timer)clearTimeout(this.timer);this.timer=null;}
 private row(id:string){return this.db.prepare('SELECT * FROM work_deliveries WHERE id=?').get(id) as unknown as Row|undefined;}
 private view(row:Row){return {requestId:row.id,status:row.status,...(row.result?{receipt:JSON.parse(row.result)}:{}),...(row.code?{code:row.code}:{}),...(row.status==='verifying'?{instruction:'No assignment changed yet. Keep the private token; retrieve this receipt after the native call returns.'}:{})};}
 private schedule(){
  if(this.stopped||!this.automatic||this.timer)return;
  try{if(!this.db.prepare("SELECT 1 FROM work_deliveries WHERE status='verifying'").get())return;}catch{return;}
  this.timer=setTimeout(()=>{this.timer=null;void this.verify().catch(()=>{}).finally(()=>this.schedule());},1000);this.timer.unref();
 }
 /** `check` is the call's turn check (ManagedInput.gate): it runs after the last read, before any result leaves. */
 async submit(identity:ToolIdentity,raw:unknown,check:()=>void){
  const input=parseWorkCall(raw),fingerprint=hash(JSON.stringify(input));
  const prior=this.row(input.requestId);
  if(prior){
   if(prior.fingerprint!==fingerprint)throw new WorkError('WORK_REQUEST_CONFLICT');
   const original:ToolIdentity=JSON.parse(prior.identity);
   if(original.provider!==identity.provider||original.parentSessionId!==identity.parentSessionId)throw new WorkError('WORK_OWNER',403);
   if(original.toolUseId!==identity.toolUseId){
    const caller=await this.confirm(this.home,identity,workCall(input.requestId,fingerprint)),owner=prior.owner??(await this.confirm(this.home,original,workCall(input.requestId,fingerprint))).sessionId;
    if(caller.sessionId!==owner)throw new WorkError('WORK_OWNER',403);
   }
  }else{
   if((this.db.prepare("SELECT count(*) AS n FROM work_deliveries WHERE status='verifying'").get() as {n:number}).n>=200)throw new WorkError('WORK_VERIFICATION_CAPACITY');
   this.db.prepare('INSERT INTO work_deliveries VALUES(?,?,?,?,?,\'verifying\',NULL,NULL,NULL)').run(input.requestId,JSON.stringify(identity),JSON.stringify(input),fingerprint,this.now()+120000);
  }
  const token=randomBytes(32).toString('hex');this.db.prepare('INSERT INTO work_capabilities VALUES(?,?)').run(hash(token),input.requestId);
  await this.verify();this.schedule();check();return {...this.view(this.row(input.requestId)!),token};
 }
 async receipt(identity:ToolIdentity,id:string,token:string,check:()=>void){
  const capability=this.db.prepare('SELECT request_id FROM work_capabilities WHERE hash=?').get(hash(token)) as {request_id:string}|undefined;
  const row=this.row(id);if(!row||capability?.request_id!==id)throw new WorkError('WORK_RECEIPT_TOKEN',403);
  const original:ToolIdentity=JSON.parse(row.identity);
  if(original.provider!==identity.provider||original.parentSessionId!==identity.parentSessionId)throw new WorkError('WORK_OWNER',403);
  let caller:Caller|null=null;try{caller=await this.confirm(this.home,identity,receiptCall(id));}catch(error){if((error as {code?:string}).code!=='UNCONFIRMED_CALLER')throw error;}
  if(caller&&row.owner&&caller.sessionId!==row.owner)throw new WorkError('WORK_OWNER',403);
  await this.verify();const verified=this.row(id)!;
  if(caller&&verified.owner&&caller.sessionId!==verified.owner)throw new WorkError('WORK_OWNER',403);
  check();return this.view(verified);
 }
 verify(){if(this.inflight)return this.inflight;this.inflight=this.perform().finally(()=>{this.inflight=null;});return this.inflight;}
 private async perform(){
  const rows=this.db.prepare("SELECT * FROM work_deliveries WHERE status='verifying' ORDER BY rowid").all() as unknown as Row[];
  for(const row of rows){
   if(this.now()>=row.deadline){this.db.prepare("UPDATE work_deliveries SET status='failed',code='WORK_VERIFICATION_EXPIRED' WHERE id=?").run(row.id);continue;}
   const identity:ToolIdentity=JSON.parse(row.identity);
   let caller:Caller;try{caller=await this.confirm(this.home,identity,workCall(row.id,row.fingerprint));}catch(error){if((error as {code?:string}).code==='UNCONFIRMED_CALLER')continue;throw error;}
   // The gate ran earlier. If a Board turn holds the thread now, also while the write is prepared, the declaration waits for the next sweep or its deadline.
   const ready=()=>{if(this.held(identity))throw new WorkError(THREAD_HELD);};
   try{ready();const receipt=await this.apply(caller,JSON.parse(row.input),ready);this.db.prepare("UPDATE work_deliveries SET status='applied',owner=?,result=? WHERE id=?").run(caller.sessionId,JSON.stringify(receipt),row.id);}
   catch(error){
    if(error instanceof WorkError&&error.code===THREAD_HELD)continue;
    this.db.prepare("UPDATE work_deliveries SET status='failed',owner=?,code=? WHERE id=?").run(caller.sessionId,error instanceof WorkError?error.message:'WORK_APPLY_FAILED',row.id);
   }
  }
 }
}
