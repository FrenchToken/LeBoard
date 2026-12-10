import {randomUUID} from 'node:crypto';
import type {Ticket,TicketMove,WorkspaceSnapshot} from '../shared/contracts';
import {repositoryState} from '../shared/ticket-repositories';
import type {WorkAgent,WorkSnapshot} from '../shared/work';
import type {MergeCatchUp,TicketPrFacts,WorkInactivity} from '../shared/work-reconcile';
import type {WorkStore} from './work-store';
import type {AttentionStore} from './attention';
import {inLanes,laneStatus} from './work-lanes';
import {outsideTicketCandidates,type OutsideTicketStore} from './work-outside-ticket';
import {expectedTicketPrs,mergeEligibility,ticketBlockers,inactivityObservation,staleFinishedActiveAt,WORK_RECONCILE_MS} from './work-reconcile-rules';

type Guard=(ticket:Ticket)=>boolean;
interface ReconcileDeps {
 observe:()=>Promise<{snapshot:WorkspaceSnapshot;work:WorkSnapshot}>;
 prs:(ticket:Ticket,expected:string[])=>Promise<TicketPrFacts>;
 move:(id:string,input:{to:string;expectedFrom:string;projectId:string;requestId:string},guard:Guard)=>Promise<TicketMove>;
 project:{owner:string;number:number}|null;
 changed:()=>void;
 /** Sessions observed working without a ticket get one reminder (work-outside-ticket.ts). */
 outside?:{store:OutsideTicketStore;exempt:(sessionId:string)=>boolean};
}

/** Deterministic backup. Explicit board_work delivery remains the primary path. */
export class WorkReconciler {
 private inflight:Promise<void>|null=null;private timer:ReturnType<typeof setTimeout>|undefined;private started=false;private stopped=false;
 constructor(private work:WorkStore,private attention:AttentionStore,private deps:ReconcileDeps,private now=()=>new Date().toISOString()){
  if(work.db!==attention.db)throw Error('WORK_RECONCILE_SHARED_TRANSACTION_REQUIRED');
  work.db.exec('CREATE TABLE IF NOT EXISTS work_merge_catchups(ticket_id TEXT NOT NULL,project_id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(ticket_id,project_id))');
  work.db.exec('CREATE TABLE IF NOT EXISTS work_inactivity_observations(assignment_id TEXT PRIMARY KEY,payload TEXT NOT NULL)');
  work.db.exec('CREATE TABLE IF NOT EXISTS work_stale_demotions(ticket_id TEXT NOT NULL,project_id TEXT NOT NULL,last_ended_at TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(ticket_id,project_id,last_ended_at))');
 }
 moves():MergeCatchUp[]{return this.work.db.prepare('SELECT payload FROM work_merge_catchups ORDER BY rowid').all().map(r=>JSON.parse(r.payload as string));}
 observations():WorkInactivity[]{return this.work.db.prepare('SELECT payload FROM work_inactivity_observations ORDER BY rowid').all().map(r=>JSON.parse(r.payload as string));}
 staleDemotions():{requestId:string;ticketId:string;projectId:string;from:string;to:string;lastEndedAt:string;state:string;result:MergeCatchUp['result']|null}[]{
  return this.work.db.prepare('SELECT payload FROM work_stale_demotions ORDER BY rowid').all().map(r=>JSON.parse(r.payload as string));
 }
 start(){if(this.started)return;this.started=true;this.stopped=false;this.schedule(0);}
 stop(){this.started=false;this.stopped=true;clearTimeout(this.timer);}
 async shutdown(){this.stop();await this.inflight?.catch(()=>undefined);}
 private schedule(ms:number){this.timer=setTimeout(()=>{void this.sync().catch(()=>undefined).finally(()=>{if(this.started)this.schedule(WORK_RECONCILE_MS);});},ms);this.timer.unref();}
 sync():Promise<void>{if(this.inflight)return this.inflight;this.inflight=this.reconcile().finally(()=>{this.inflight=null;});return this.inflight;}
 private projectMatches(url:string){const p=this.deps.project;if(!p)return false;return [`https://github.com/orgs/${p.owner}/projects/${p.number}`,`https://github.com/users/${p.owner}/projects/${p.number}`].some(expected=>expected.toLowerCase()===url.toLowerCase());}
 private eligible(ticket:Ticket,facts:TicketPrFacts){return !this.stopped&&!this.work.deliveries(ticket.id).length&&Boolean(mergeEligibility(ticket,this.work.list(),this.attention.list(),facts,this.now()).prUrl);}
 private async reconcile(){
  const {snapshot,work}=await this.deps.observe();
  if(this.stopped)return;
  this.closeInactivityCards();
  this.retireClosedTicketAssignments(snapshot);
  this.observeInactivity(snapshot,work);
  this.deps.outside?.store.observe(outsideTicketCandidates(work,this.now(),this.deps.outside.exempt));
  if(this.stopped||snapshot.discoveryPending||snapshot.inputSources?.some(s=>!s.available))return;
  for(const ticket of snapshot.tickets){
   const coverage=repositoryState(snapshot,ticket);
   if(coverage.stale||!coverage.complete||!coverage.projectsComplete)continue;
   const members=ticket.projects?.filter(member=>{
    const project=snapshot.projects?.find(p=>p.id===member.projectId);
    // By lane meaning: 'En cours' → 'À valider', 'In progress' → 'To validate'.
    return project?.available&&inLanes(member.status,['active'])&&laneStatus(project.statuses,'active')===member.status&&laneStatus(project.statuses,'review')!==null&&this.projectMatches(project.url);
   })??[];
   if(!members.length||ticket.source!=='github'||!ticket.repository||!ticket.number||this.work.deliveries(ticket.id).length)continue;
   const assignments=this.work.list(),requests=this.attention.list();
   const hasBlockers=ticketBlockers(ticket,assignments,requests).length>0;
   const needsMergeCatchUp=!hasBlockers&&members.some(m=>!this.work.db.prepare('SELECT 1 FROM work_merge_catchups WHERE ticket_id=? AND project_id=?').get(ticket.id,m.projectId));
   const workTicket=work.tickets.find(t=>t.ticket.id===ticket.id);
   const hasReturned=Boolean(workTicket?.returned?.length);
   const staleAt=staleFinishedActiveAt(ticket,assignments,requests,0,hasReturned,null,this.now());
   const demotableMembers=staleAt?members.filter(m=>{
    const project=snapshot.projects!.find(p=>p.id===m.projectId)!;
    const demoteTo=laneStatus(project.statuses,'todo')??laneStatus(project.statuses,'backlog');
    return demoteTo!==null&&!this.work.db.prepare('SELECT 1 FROM work_stale_demotions WHERE ticket_id=? AND project_id=? AND last_ended_at=?').get(ticket.id,m.projectId,staleAt);
   }):[];
   if(!needsMergeCatchUp&&!demotableMembers.length)continue;
   let facts:TicketPrFacts;try{facts=await this.deps.prs(ticket,expectedTicketPrs(ticket,assignments));}catch{continue;}
   if(this.stopped)return;
   let mergedMoved=false;
   if(needsMergeCatchUp){
    for(const member of members){
     const project=snapshot.projects!.find(p=>p.id===member.projectId)!;
     const claim=this.claim(ticket,member.projectId,facts,member.status,laneStatus(project.statuses,'review')!);if(!claim)continue;
     mergedMoved=true;
     let result:MergeCatchUp['result'];
     try{const {ticket:unused,...receipt}=await this.deps.move(ticket.id,{to:claim.to,expectedFrom:claim.from,projectId:member.projectId,requestId:claim.requestId},current=>this.eligible(current,facts));result=receipt;}
     catch{result={outcome:'uncertain',observedStatus:null,writtenAt:null,readAt:null,message:'Merge catch-up has no complete receipt. No automatic resend.'};}
     this.work.db.prepare('UPDATE work_merge_catchups SET payload=? WHERE ticket_id=? AND project_id=?').run(JSON.stringify({...claim,state:'finished',finishedAt:this.now(),result}),ticket.id,member.projectId);
     this.deps.changed();
    }
   }
   if(!mergedMoved&&demotableMembers.length&&staleAt){
    for(const member of demotableMembers){
     const project=snapshot.projects!.find(p=>p.id===member.projectId)!;
     const target=laneStatus(project.statuses,'todo')??laneStatus(project.statuses,'backlog');
     if(!target)continue;
     const claim=this.claimStaleDemotion(ticket,member.projectId,facts,member.status,target,staleAt,hasReturned);if(!claim)continue;
     let result:MergeCatchUp['result'];
     try{
      const {ticket:unused,...receipt}=await this.deps.move(ticket.id,{to:claim.to,expectedFrom:claim.from,projectId:member.projectId,requestId:claim.requestId},current=>!this.stopped&&staleFinishedActiveAt(current,this.work.list(),this.attention.list(),this.work.deliveries(current.id).length,hasReturned,facts,this.now())===staleAt);
      result=receipt;
     }catch{result={outcome:'uncertain',observedStatus:null,writtenAt:null,readAt:null,message:'Stale demotion has no complete receipt. No automatic resend.'};}
     this.work.db.prepare('UPDATE work_stale_demotions SET payload=? WHERE ticket_id=? AND project_id=? AND last_ended_at=?').run(JSON.stringify({...claim,state:'finished',finishedAt:this.now(),result}),ticket.id,member.projectId,staleAt);
     this.deps.changed();
    }
   }
  }
 }
 /** A closed GitHub issue cannot still have an active agent assignment; retire stale active rows cleanly. */
 private retireClosedTicketAssignments(snapshot:WorkspaceSnapshot){
  const closedIds=new Set<string>();
  for(const ticket of snapshot.tickets){
   if(ticket.source!=='github'||ticket.issueState!=='closed')continue;
   const coverage=repositoryState(snapshot,ticket);
   if(coverage.stale||!coverage.complete)continue;
   closedIds.add(ticket.id);
   for(const alias of ticket.aliases??[])closedIds.add(alias);
  }
  if(!closedIds.size)return;
  let retired=false;
  for(const a of this.work.list()){
   if(a.lifecycle!=='active'||!closedIds.has(a.ticketId))continue;
   try{
    this.work.mutate({action:'end',requestId:randomUUID(),assignmentId:a.id,expectedRevision:a.revision,endReason:'completed'},{kind:'human',sessionId:null,ref:'GitHub issue closed reconciliation'});
    retired=true;
   }catch{/* Assignment raced or already ended; next pass observes the new state. */}
  }
  if(retired)this.deps.changed();
 }
 private claimStaleDemotion(ticket:Ticket,projectId:string,facts:TicketPrFacts,from:string,to:string,lastEndedAt:string,hasReturned:boolean){
  this.work.db.exec('BEGIN IMMEDIATE');
  try{
   if(this.stopped||staleFinishedActiveAt(ticket,this.work.list(),this.attention.list(),this.work.deliveries(ticket.id).length,hasReturned,facts,this.now())!==lastEndedAt){this.work.db.exec('COMMIT');return null;}
   const claim={requestId:randomUUID(),ticketId:ticket.id,projectId,from,to,lastEndedAt,claimedAt:this.now(),finishedAt:null as string|null,state:'claimed',result:null as MergeCatchUp['result']|null};
   const inserted=this.work.db.prepare('INSERT OR IGNORE INTO work_stale_demotions VALUES(?,?,?,?)').run(ticket.id,projectId,lastEndedAt,JSON.stringify(claim)).changes;
   this.work.db.exec('COMMIT');return inserted?claim:null;
  }catch(error){this.work.db.exec('ROLLBACK');throw error;}
 }
 /** An idle agent is no question for Owner: the ticket stays open and the board says "Not running". Old cards close. */
 private closeInactivityCards(){
  for(const r of this.attention.list())if(r.system?.kind==='work-inactivity'&&!r.closed&&!r.answer)this.attention.close(r.id,r.revision,r.contentHash,'source-resolved');
 }
 private observeInactivity(snapshot:WorkspaceSnapshot,view:WorkSnapshot){
  for(const agent of view.tickets.flatMap(t=>t.agents)){
   this.work.db.exec('BEGIN IMMEDIATE');
   try{
    const current=this.work.get(agent.assignmentId);
    if(current.lifecycle!=='active'||current.revision!==agent.assignment.revision){this.work.db.exec('COMMIT');continue;}
    const row=this.work.db.prepare('SELECT payload FROM work_inactivity_observations WHERE assignment_id=?').get(current.id);
    const previous=row?JSON.parse(row.payload as string) as WorkInactivity:undefined;
    const observed=inactivityObservation(current,snapshot.sessions.find(s=>s.id===current.sessionId),agent.runtimeObservation??undefined,previous,this.now());
    this.work.db.prepare('INSERT INTO work_inactivity_observations VALUES(?,?) ON CONFLICT(assignment_id) DO UPDATE SET payload=excluded.payload').run(current.id,JSON.stringify(observed));
    this.work.db.exec('COMMIT');
   }catch(error){this.work.db.exec('ROLLBACK');throw error;}
  }
 }
 private claim(ticket:Ticket,projectId:string,facts:TicketPrFacts,from:string,to:string):MergeCatchUp|null{
  this.work.db.exec('BEGIN IMMEDIATE');
  try{
   const decision=mergeEligibility(ticket,this.work.list(),this.attention.list(),facts,this.now());
   if(this.stopped||this.work.deliveries(ticket.id).length||!decision.prUrl){this.work.db.exec('COMMIT');return null;}
   const claim:MergeCatchUp={requestId:randomUUID(),ticketId:ticket.id,projectId,prUrl:decision.prUrl,from,to,claimedAt:this.now(),finishedAt:null,state:'claimed',result:null};
   const inserted=this.work.db.prepare('INSERT OR IGNORE INTO work_merge_catchups VALUES(?,?,?)').run(ticket.id,projectId,JSON.stringify(claim)).changes;
   this.work.db.exec('COMMIT');return inserted?claim:null;
  }catch(error){this.work.db.exec('ROLLBACK');throw error;}
 }
}
