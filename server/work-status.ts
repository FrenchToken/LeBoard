import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {TicketMove,WorkspaceSnapshot} from '../shared/contracts';
import type {WorkAgent,WorkAssignment,WorkSnapshot,WorkStatusMove,WorkStatusTrigger} from '../shared/work';
import {WORK_OBSERVATION_MAX_AGE_MS} from './work-activity';
import {repositoryState} from '../shared/ticket-repositories';
import {inLanes,laneStatus} from './work-lanes';

type Move=(id:string,input:{to:string;expectedFrom:string;projectId:string;requestId:string})=>Promise<TicketMove>;
const trigger=(agent:WorkAgent):WorkStatusTrigger|null=>{
 const a=agent.assignment;if(a.lifecycle!=='active')return null;
 const observed=agent.signals.find(s=>s.status==='working');
 if(observed)return {assignmentId:a.id,assignmentRevision:a.revision,sessionId:a.sessionId,kind:'observed',evidence:observed.evidence,expiresAt:observed.expiresAt};
 if(a.declaration?.state==='working')return {assignmentId:a.id,assignmentRevision:a.revision,sessionId:a.sessionId,kind:'declared',evidence:a.declaration.evidence,expiresAt:null};
 return null;
};

/** One durable forward move per assignment/project; reads and retries never become repeated GitHub writes. */
export class WorkStatusSync {
 private inflight:Promise<void>|null=null;private timer:ReturnType<typeof setTimeout>|undefined;private started=false;
 constructor(private db:DatabaseSync,private observe:()=>Promise<{snapshot:WorkspaceSnapshot;work:WorkSnapshot}>,private move:Move,private current:(id:string)=>WorkAssignment|null,private now=()=>new Date().toISOString()){
  db.exec(`CREATE TABLE IF NOT EXISTS work_status_moves(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS work_status_triggers(assignment_id TEXT NOT NULL,project_id TEXT NOT NULL,move_id TEXT NOT NULL,PRIMARY KEY(assignment_id,project_id));`);
 }
 list():WorkStatusMove[]{return (this.db.prepare('SELECT payload FROM work_status_moves ORDER BY rowid DESC').all() as {payload:string}[]).map(r=>JSON.parse(r.payload));}
 start(){if(this.started)return;this.started=true;this.trigger();}
 stop(){this.started=false;clearTimeout(this.timer);}
 trigger(){
  if(!this.started)return;clearTimeout(this.timer);
  this.timer=setTimeout(()=>{
   void this.sync().catch(()=>undefined).finally(()=>{
    if(this.started){clearTimeout(this.timer);this.timer=setTimeout(()=>this.trigger(),15_000);this.timer.unref();}
   });
  },0);this.timer.unref();
 }
 sync():Promise<void>{if(this.inflight)return this.inflight;this.inflight=this.reconcile().finally(()=>{this.inflight=null;});return this.inflight;}
 private async reconcile(){
  const {snapshot,work}=await this.observe();
  for(const row of work.tickets){
   const ticket=snapshot.tickets.find(t=>t.id===row.ticket.id);
   if(!ticket||ticket.source!=='github'||ticket.issueState==='closed')continue;
   const coverage=repositoryState(snapshot,ticket);
   if(coverage.stale||!coverage.complete||!coverage.projectsComplete)continue;
   const triggers=row.agents.map(trigger).filter((t):t is WorkStatusTrigger=>t!==null);if(!triggers.length)continue;
   for(const member of ticket.projects??[]){
    const project=snapshot.projects?.find(p=>p.id===member.projectId);
    // The project's own "in progress" Status: 'En cours' or 'In progress'.
    const target=project?.available?laneStatus(project.statuses,'active'):null;if(!target)continue;
    const claim=this.claim(ticket.id,member,triggers,target);if(!claim||claim.state==='skipped')continue;
    let result:WorkStatusMove['result'];
    try{
     const {ticket:_ticket,...receipt}=await this.move(ticket.id,{to:claim.to,expectedFrom:claim.from,projectId:member.projectId,requestId:claim.requestId});result=receipt;
    }catch{
     // The write boundary may already have been crossed. A later tick never resends it.
     result={outcome:'uncertain',observedStatus:null,writtenAt:null,readAt:null,message:'Automatic move has no complete receipt. No automatic resend.'};
    }
    this.db.prepare('UPDATE work_status_moves SET payload=? WHERE id=?').run(JSON.stringify({...claim,state:'finished',finishedAt:this.now(),result}),claim.requestId);
   }
  }
 }
 private claim(ticketId:string,member:{projectId:string;itemId:string;status:string},triggers:WorkStatusTrigger[],target:string):WorkStatusMove|null{
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const now=Date.parse(this.now());
   const pending=triggers.filter(t=>{
    const a=this.current(t.assignmentId),observed=Date.parse(t.evidence.observedAt),expires=Date.parse(t.expiresAt??'');
    if(!a||a.lifecycle!=='active'||a.revision!==t.assignmentRevision)return false;
    if(t.kind==='observed'&&(!Number.isFinite(observed)||observed>now||now-observed>WORK_OBSERVATION_MAX_AGE_MS||!Number.isFinite(expires)||expires<=now))return false;
    return !this.db.prepare('SELECT 1 FROM work_status_triggers WHERE assignment_id=? AND project_id=?').get(t.assignmentId,member.projectId);
   });
   if(!pending.length){this.db.exec('COMMIT');return null;}
   const eligible=inLanes(member.status,['backlog','todo']),at=this.now();
   const record:WorkStatusMove={requestId:randomUUID(),ticketId,projectId:member.projectId,itemId:member.itemId,from:member.status,to:target,
    state:eligible?'claimed':'skipped',reason:eligible?null:'The project item is already beyond Backlog/Todo; preserve its current status.',claimedAt:at,finishedAt:eligible?null:at,triggers:pending,result:null};
   this.db.prepare('INSERT INTO work_status_moves VALUES(?,?)').run(record.requestId,JSON.stringify(record));
   for(const t of pending)this.db.prepare('INSERT INTO work_status_triggers VALUES(?,?,?)').run(t.assignmentId,member.projectId,record.requestId);
   this.db.exec('COMMIT');return record;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
}
