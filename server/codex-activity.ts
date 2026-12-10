import {open,realpath,stat as pathStat} from 'node:fs/promises';
import {join,sep} from 'node:path';
import type {AgentSession} from '../shared/contracts';
import type {WorkRuntimeObservation} from '../shared/work';
import type {PresenceRecord} from './presence';

export interface CodexPresenceSample {available:boolean;observedAt:string;records:PresenceRecord[]}
const SILENT_TURN_MS=12*60*60*1000;
export interface CodexTurnState {turnId:string|null;startedAt:string|null;since:string|null;state:'working'|'idle'|'unknown';reason:string|null}
const empty=():CodexTurnState=>({turnId:null,startedAt:null,since:null,state:'unknown',reason:'No lifecycle event from the current native writer.'});
const time=(value:unknown):string|null=>{const n=typeof value==='number'?value*1000:typeof value==='string'?Date.parse(value):NaN;return Number.isFinite(n)?new Date(n).toISOString():null;};

/** Lifecycle only. Prompt text, assistant prose and tool output cannot establish a turn boundary. */
export function reduceCodexTurn(state:CodexTurnState,row:any,writerStartedAt:string,observedAt:string):CodexTurnState{
 if(row?.type!=='event_msg')return state;
 const p=row.payload;if(!p||!['task_started','turn_started','task_complete','turn_complete','turn_aborted'].includes(p.type))return state;
 const at=time(row.timestamp),started=time(p.started_at)??at,id=typeof p.turn_id==='string'&&p.turn_id.length<=200?p.turn_id:null;
 if(!at||!started||Date.parse(at)<Date.parse(writerStartedAt))return state;
 if(Date.parse(at)>Date.parse(observedAt)||Date.parse(started)>Date.parse(observedAt))return {...empty(),reason:'Native lifecycle timestamp is in the future.'};
 if(!id)return {...empty(),reason:'Native lifecycle event lacks a turn identity.'};
 if(['task_started','turn_started'].includes(p.type)){
  if(Date.parse(started)<Date.parse(writerStartedAt)||state.startedAt&&Date.parse(started)<Date.parse(state.startedAt))return state;
  if(state.turnId===id&&state.startedAt===started)return state;
  return {turnId:id,startedAt:started,since:started,state:'working',reason:null};
 }
 if(state.turnId!==id||!state.startedAt)return state;
 const ended=time(p.completed_at)??at;
 if(Date.parse(ended)<Date.parse(state.startedAt)||Date.parse(ended)>Date.parse(observedAt))return {...empty(),reason:'Native turn completion timestamp is inconsistent.'};
 return {...state,state:'idle',since:ended,reason:null};
}

interface Cursor {generation:string;identity:string;offset:number;pending:Buffer;skipping:boolean;verified:boolean;createdAt:string|null;turn:CodexTurnState;total:number}
type Reference=(id:string)=>Promise<{path:string}|null>;
const writer=(sample:CodexPresenceSample,id:string)=>{
 const matches=sample.records.filter(r=>r.id===id&&r.provider==='codex'&&r.presence.status==='open');
 const row=matches.length===1?matches[0]:null;
 return row?.presence.pid&&row.presence.startedAt?{pid:row.presence.pid,startedAt:row.presence.startedAt,key:`${row.presence.pid}:${row.presence.startedAt}`} : null;
};

/** Read-only polling connection: the exact native writer descriptor must exist before and after rollout reconciliation. */
export class CodexActivity {
 private cursors=new Map<string,Cursor>();private inflight:Promise<WorkRuntimeObservation[]>|null=null;
 private latest:WorkRuntimeObservation[]=[];private completedKey:string|null=null;private completedAt=0;
 constructor(private home:string,private sample:()=>Promise<CodexPresenceSample>,private reference:Reference,private byteBudget=32*1024*1024,private now=()=>new Date().toISOString()){}
 private key(sessions:AgentSession[]){return sessions.filter(s=>s.provider==='codex'&&s.nativeId).map(s=>`${s.id}:${s.presence?.pid??''}:${s.presence?.startedAt??''}`).sort().join('|');}
 read(sessions:AgentSession[]){
  if(this.inflight)return this.inflight;
  const key=this.key(sessions);
  this.inflight=this.collect(sessions).catch(()=>{
   this.cursors.clear();const at=this.now();
   return sessions.filter(s=>s.provider==='codex'&&s.nativeId).map(s=>this.unknown(s.id,at,'Native writer observation is unavailable.'));
  }).then(value=>{this.latest=value;this.completedKey=key;this.completedAt=Date.parse(this.now());return value;}).finally(()=>{this.inflight=null;});return this.inflight;
 }
 /** Rendering reuses completed observations with their original evidence time and expiry. */
 forView(sessions:AgentSession[]):{observations:WorkRuntimeObservation[];pending:boolean}{
  const pending=this.completedKey!==this.key(sessions),ids=new Set(sessions.map(s=>s.id));
  if(pending||Date.parse(this.now())-this.completedAt>=2000)void this.read(sessions);
  return {observations:this.latest.filter(o=>ids.has(o.sessionId)),pending};
 }
 private async collect(sessions:AgentSession[]):Promise<WorkRuntimeObservation[]>{
  const candidates=sessions.filter(s=>s.provider==='codex'&&s.nativeId),seen=new Set(candidates.map(s=>s.id));
  for(const id of this.cursors.keys())if(!seen.has(id))this.cursors.delete(id);
  if(!candidates.length)return [];
  const before=await this.sample();
  if(!before.available){this.cursors.clear();return candidates.map(s=>this.unknown(s.id,before.observedAt,'Native writer connection is unavailable.'));}
  const root=await realpath(join(this.home,'.codex/sessions')).catch(()=>null);
  const results=new Map<string,WorkRuntimeObservation>();let budget=this.byteBudget,readers=candidates.filter(s=>writer(before,s.nativeId!)).length;
  for(const s of candidates){
   const current=writer(before,s.nativeId!);
   if(!current){this.cursors.delete(s.id);results.set(s.id,this.unknown(s.id,before.observedAt,'No unique live native writer for this session.'));continue;}
   const allowance=Math.max(1,Math.floor(budget/Math.max(1,readers--)));let consumed=0;
   try{
    const ref=await this.reference(s.id),path=ref?await realpath(ref.path):null;
    if(!root||!path?.startsWith(root+sep)||!path.endsWith('.jsonl'))throw Error('Native rollout identity is unavailable.');
    const file=await open(path,'r');
    try{
     const stat=await file.stat(),identity=`${stat.dev}:${stat.ino}`,readAt=this.now();let cursor=this.cursors.get(s.id);
     if(!cursor||cursor.generation!==current.key||cursor.identity!==identity||stat.size<cursor.offset){cursor={generation:current.key,identity,offset:0,pending:Buffer.alloc(0),skipping:false,verified:false,createdAt:null,turn:empty(),total:stat.size};this.cursors.set(s.id,cursor);}
     cursor.total=stat.size;
     while(cursor.offset<stat.size&&budget>0&&consumed<allowance){
      const size=Math.min(256*1024,stat.size-cursor.offset,budget,allowance-consumed),chunk=Buffer.alloc(size),{bytesRead}=await file.read(chunk,0,size,cursor.offset);if(!bytesRead)break;
      cursor.offset+=bytesRead;budget-=bytesRead;consumed+=bytesRead;const data=Buffer.concat([cursor.pending,chunk.subarray(0,bytesRead)]);let start=0;
      for(let end=data.indexOf(10);end>=0;end=data.indexOf(10,start)){
       const line=data.subarray(start,end);start=end+1;
       if(cursor.skipping){cursor.skipping=false;continue;}if(!line.length)continue;
       let row:any;try{row=JSON.parse(line.toString('utf8'));}catch{if(!cursor.verified)throw Error('Native rollout identity is invalid.');cursor.turn={...empty(),reason:'Native rollout contains an invalid record.'};continue;}
       if(!cursor.verified){if(row.type!=='session_meta'||row.payload?.id!==s.nativeId)throw Error('Native rollout session identity does not match.');cursor.verified=true;cursor.createdAt=time(row.payload?.timestamp)??time(row.timestamp);}
       if(!cursor.createdAt||Date.parse(row.timestamp)>=Date.parse(cursor.createdAt))cursor.turn=reduceCodexTurn(cursor.turn,row,current.startedAt,readAt);
      }
      cursor.pending=start===data.length?Buffer.alloc(0):data.subarray(start);
      if(cursor.pending.length>8*1024*1024){if(!cursor.verified)throw Error('Native rollout identity exceeds the reconciliation limit.');cursor.skipping=true;cursor.pending=Buffer.alloc(0);cursor.turn={...empty(),reason:'Native rollout record exceeds the reconciliation limit.'};}
     }
     const latest=await pathStat(path);
     if(`${latest.dev}:${latest.ino}`!==identity||latest.size<cursor.offset)throw Error('Native rollout changed during reconciliation.');
     const reconciled=cursor.verified&&!cursor.skipping&&cursor.offset===latest.size&&cursor.pending.length===0;
     const value:WorkRuntimeObservation={sessionId:s.id,state:reconciled?cursor.turn.state:'unknown',since:reconciled?cursor.turn.since:null,
      evidence:{source:'Codex native writer and reconciled rollout',ref:`${s.id}:${cursor.turn.turnId??'unreconciled'}`,observedAt:readAt},expiresAt:new Date(Date.parse(readAt)+30000).toISOString(),reason:reconciled?cursor.turn.reason:'Reconciling native rollout records.',
      native:{turnId:cursor.turn.turnId,writerPid:current.pid,writerStartedAt:current.startedAt,reconciled,readBytes:cursor.offset,totalBytes:latest.size}};
     // A long quiet tool call stays working. A file untouched for half a day is a turn that ended without saying so.
     if(value.state==='working'&&Date.parse(readAt)-latest.mtimeMs>SILENT_TURN_MS)Object.assign(value,{state:'unknown',since:null,reason:'No write to this conversation for over 12 hours; the turn likely ended without saying so.'});
     results.set(s.id,value);
    }finally{await file.close();}
   }catch(error){this.cursors.delete(s.id);results.set(s.id,this.unknown(s.id,before.observedAt,error instanceof Error&&error.message.startsWith('Native ')?error.message:'Native rollout read failed.'));}
  }
  const after=await this.sample();
  for(const s of candidates){const first=writer(before,s.nativeId!),last=writer(after,s.nativeId!);
   if(!after.available||first&&(!last||first.key!==last.key)){this.cursors.delete(s.id);results.set(s.id,this.unknown(s.id,after.observedAt,'Native writer changed or disconnected during reconciliation.'));}
  }
  return [...results.values()];
 }
 private unknown(sessionId:string,at:string,reason:string):WorkRuntimeObservation{return {sessionId,state:'unknown',since:null,evidence:{source:'Codex native writer observation',ref:sessionId,observedAt:at},expiresAt:new Date(Date.parse(at)+30000).toISOString(),reason};}
}
