import type {AgentSession,Ticket,WorkspaceSnapshot} from '../shared/contracts';
import type {WorkAgent,WorkAssignment,WorkDeclaration,WorkEvidence,WorkNavigation,WorkRequest,WorkRetiredDeclaration,WorkRuntimeObservation,WorkSignal,WorkSnapshot,WorkStatus,WorkTicket} from '../shared/work';
import {requestTicketReferences} from './ticket-references';
import {holdsDelivery} from './work-ticket-sync';
import {stakesOf} from '../shared/question-stakes';

const DECLARATION_MAX_AGE_MS=6*60*60*1000;
/** An open session stays on its last ticket this long after its last turn, so a wait on a background job does not look dead. The grace skips the turn that ended the work. */
const RETURNED_IDLE_GRACE_MS=5*60*1000,RETURNED_IDLE_WINDOW_MS=60*60*1000;
import {workLineage} from './work-lineage';
import {agentLabel} from '../shared/work-areas';
import {freshWorkObservation,resumedSessionIds,workActivity,WORK_OBSERVATION_MAX_AGE_MS} from './work-activity';

export {WORK_OBSERVATION_MAX_AGE_MS} from './work-activity';
const statusOrder:WorkStatus[]=['needs-owner','blocked','waiting-agent','working','idle','unknown'];
/** His board name as given; otherwise the native name made readable: agora subject, never a file path (#209). */
const name=(s:AgentSession|undefined,fallback:string)=>s?.preferences?.titleOverride??agentLabel(s?.nativeName??s?.title??null,provider(fallback));
const provider=(id:string)=>id.startsWith('claude:')?'claude' as const:id.startsWith('codex:')?'codex' as const:id.startsWith('gemini:')?'gemini' as const:'other' as const;
export function workNavigation(id:string,session?:AgentSession):WorkNavigation{
 const taskOnly=session?.spawnedBy?.address==='task-only'||/^claude:[a-f0-9-]{36}:agent:/.test(id);
 const valid=/^(claude|codex):[a-f0-9-]{36}$/i.test(id);
 return {sessionId:id,kind:taskOnly?'parent-only':valid?'native-conversation':'unavailable',parentSessionId:session?.spawnedBy?.parentSessionId??(taskOnly?id.split(':').slice(0,2).join(':'):null),
  capabilitiesUrl:valid&&!taskOnly?`/api/sessions/${encodeURIComponent(id)}/native`:null,openUrl:valid&&!taskOnly?`/api/sessions/${encodeURIComponent(id)}/native/open`:null,target:'desktop'};
}
/**
 * A wait or blocker is a claim at one moment. It stops counting once its premise is gone: the awaited assignment ended,
 * a turn started after it, an agent's claim went 6 h with no renewal, or someone other than the session declared it
 * and the session has acted since (a fresh working turn or a newer visible native message).
 * Owner's own declaration has no time limit. A missing observation retires nothing.
 */
export function retiredDeclaration(a:WorkAssignment,declared:WorkDeclaration,own:WorkRuntimeObservation|undefined,session:AgentSession|undefined,assignments:WorkAssignment[],at:string,ended:ReadonlyMap<string,WorkEvidence>=new Map()):WorkRetiredDeclaration|null{
 // A later turn ended this claim. The turn has stopped since, and the claim does not come back.
 const past=ended.get(claimKey(a.id,declared.since));if(past)return {declaration:declared,cause:'session-activity',evidence:past};
 const target=declared.state==='waiting-agent'&&declared.waitingOn?.assignmentId?assignments.find(v=>v.id===declared.waitingOn!.assignmentId):undefined;
 if(target?.lifecycle==='ended'&&target.endedAt)return {declaration:declared,cause:'wait-target-ended',evidence:{source:'Awaited assignment ended',ref:target.id,observedAt:target.endedAt}};
 const by=declared.declaredBy,since=Date.parse(declared.since),message=session?.lastInteractionAt,messageAt=Date.parse(message?.at??'');
 if(by?.kind!=='human'&&Date.parse(at)-since>DECLARATION_MAX_AGE_MS)return {declaration:declared,cause:'expired',evidence:{source:'Not renewed for 6 hours',ref:a.id,observedAt:at}};
 if(freshWorkObservation(own,at)&&own.state==='working'&&own.since&&Date.parse(own.since)>since)return {declaration:declared,cause:'session-activity',evidence:own.evidence};
 if(!by||by.kind!=='human'&&by.sessionId===a.sessionId)return null;
 if(freshWorkObservation(own,at)&&own.state==='working'&&Date.parse(own.evidence.observedAt)>since)return {declaration:declared,cause:'session-activity',evidence:own.evidence};
 if(message&&messageAt>since&&messageAt<=Date.parse(at))return {declaration:declared,cause:'session-activity',evidence:{source:message.source,ref:a.sessionId,observedAt:message.at}};
 return null;
}
/**
 * A session can end its work on a ticket and then get more work without a new `start`. It holds no assignment, but its
 * process runs. Show it on the last ticket it declared and say so. Display only: its assignment stays ended, so it moves
 * no ticket status, writes nothing to GitHub and holds no delivery.
 */
export function returnedAgents(agents:WorkAgent[],own:ReadonlyMap<string,WorkRuntimeObservation>,at:string):WorkAgent[]{
 const assigned=new Set(agents.filter(a=>a.assignment.lifecycle==='active').map(a=>a.sessionId)),last=new Map<string,WorkAgent>();
 for(const a of agents){
  if(a.assignment.lifecycle!=='ended'||assigned.has(a.sessionId))continue;
  const held=last.get(a.sessionId);
  if(!held||Date.parse(a.assignment.endedAt??'')>Date.parse(held.assignment.endedAt??''))last.set(a.sessionId,a);
 }
 return [...last.values()].flatMap((a):WorkAgent[]=>{
  // One source reports a turn with no start time: then the time it was seen working is the proof.
  const seen=own.get(a.sessionId),since=Date.parse(seen?.since??(seen?.state==='working'?seen.evidence.observedAt:'')),ended=Date.parse(a.assignment.endedAt??'');
  if(!freshWorkObservation(seen,at)||!(since>ended)||seen.reason==='not-running')return [];
  if(seen.waitingForOwner)return [{...a,status:'needs-owner' as const,since:seen.since,reason:inAppReason(seen.reason),returned:true,runtimeObservation:seen}];
  if(seen.state==='working')return [{...a,status:'working' as const,since:seen.since,reason:null,returned:true,runtimeObservation:seen}];
  const open=seen.state==='idle'&&since>ended+RETURNED_IDLE_GRACE_MS&&Date.parse(at)-since<RETURNED_IDLE_WINDOW_MS;
  return open?[{...a,status:'idle' as const,since:seen.since,reason:null,returned:true,runtimeObservation:seen}]:[];
 });
}
/** The process may already say so: a status never repeats itself. */
const inAppReason=(reason:string|null|undefined)=>/^waits for you/i.test(reason??'')?reason!:`Waits for you in its app: ${reason??'input needed'}`;
export const claimKey=(assignmentId:string,since:string)=>`${assignmentId}:${since}`;
export function projectWork(snapshot:WorkspaceSnapshot,assignments:WorkAssignment[],runtime:WorkRuntimeObservation[]=[],at=new Date().toISOString(),ended:ReadonlyMap<string,WorkEvidence>=new Map()):WorkSnapshot{
 const now=Date.parse(at),sessions=new Map(snapshot.sessions.map(s=>[s.id,s]));
 const lineage=workLineage(snapshot.sessions,snapshot.demo,assignments);
 // An assignment keeps the id it started with. It follows a resumed conversation only when no newer claim holds that
 // conversation, so one running process never marks two old assignments as working.
 const resumed=resumedSessionIds(snapshot.sessions),active=assignments.filter(a=>a.lifecycle==='active');
 const liveId=(a:WorkAssignment)=>{
  const next=resumed.get(a.sessionId);if(!next)return a.sessionId;if(a.lifecycle==='ended')return next;
  const claims=active.filter(v=>(resumed.get(v.sessionId)??v.sessionId)===next);
  const newest=claims.reduce((x,y)=>y.sessionId===next||x.sessionId!==next&&Date.parse(y.createdAt)>Date.parse(x.createdAt)?y:x);
  return newest.id===a.id?next:a.sessionId;
 };
 const activity=workActivity(snapshot,assignments,runtime,at);
 const allTickets=new Map(snapshot.tickets.map(t=>[t.id,t]));
 for(const a of assignments)if(!allTickets.has(a.ticketId))allTickets.set(a.ticketId,{...a.ticket,externalId:null,body:'',status:'Unknown',source:'github',labels:[],assignees:[],updatedAt:null,threadIds:[]});
 const tickets=[...allTickets.values()],requests=snapshot.inputRequests??[];
 const requestLinks=new Map(requests.filter(r=>!r.disposition?.deletedAt).map(r=>[r.id,requestTicketReferences(r,tickets)]));
 const requestRows:WorkRequest[]=requests.filter(r=>!r.disposition?.deletedAt).flatMap(r=>{
  const links=requestLinks.get(r.id)!.links;
  return [...new Set(links.map(l=>l.ticketId))].map(ticketId=>({id:r.id,ticketId,assignmentId:r.assignmentId??null,sessionId:r.asker.sessionId,authorName:name(sessions.get(r.asker.sessionId),r.asker.sessionId),ticketEvidence:links.filter(l=>l.ticketId===ticketId).map(({field,reference})=>({field,reference})),
   title:r.document?.title??r.text.split('\n')[0],text:r.document?.ask??r.text,status:r.answer||r.chatAnswer||r.conversationAnswer?'answered' as const:r.closed?'closed' as const:'open' as const,holdsDelivery:holdsDelivery(r),stakes:stakesOf(r),answerState:r.answer?(r.answer.outcome?'settled' as const:r.answer.collected?'read' as const:'unread' as const):null,askedAt:r.askedAt,answeredAt:r.answer?.savedAt??r.chatAnswer?.at??r.conversationAnswer?.at??null,navigation:workNavigation(r.asker.sessionId,sessions.get(r.asker.sessionId)),...(r.document?.ticket?.private?{private:true as const}:{})}));
 });
 const agents:WorkAgent[]=assignments.map(a=>{
  const sessionId=liveId(a),s=sessions.get(sessionId)??sessions.get(a.sessionId),signals:WorkSignal[]=[];let retired:WorkRetiredDeclaration|null=null;
  const related=requestRows.filter(r=>r.ticketId===a.ticketId&&(r.sessionId===a.sessionId||r.sessionId===sessionId)&&(!r.assignmentId||r.assignmentId===a.id));
  // Blockers first, so "Answer" opens the card the work is waiting for.
  const open=related.filter(r=>r.status==='open').sort((x,y)=>Number(y.stakes==='blocker')-Number(x.stakes==='blocker')),own=activity.own.get(sessionId);
  const observation=(a.role==='coordinator'?activity.effective.get(sessionId):own);
  if(a.lifecycle==='active'){
   // A participation card does not stop the work: the agent stays as it is, and the card stays open beside it.
   for(const r of related.filter(v=>v.status==='open'&&v.stakes==='blocker'||v.holdsDelivery)){const original=requests.find(v=>v.id===r.id)!;signals.push({status:'needs-owner',since:r.askedAt,evidence:original.evidence,expiresAt:null,reason:r.title,waitingOn:null,requestIds:[r.id]});}
   // What the process says now beats what an agent once typed.
   if(own?.waitingForOwner&&freshWorkObservation(own,at))signals.push({status:'needs-owner',since:own.since,evidence:own.evidence,expiresAt:own.expiresAt,reason:inAppReason(own.reason),waitingOn:null,requestIds:[]});
   const declared=a.declaration;
   if(declared&&(declared.state==='blocked'||declared.state==='waiting-agent')&&!(retired=retiredDeclaration(a,declared,own,s,assignments,at,ended)))signals.push({status:declared.state,since:declared.since,evidence:declared.evidence,expiresAt:null,reason:declared.reason,waitingOn:declared.waitingOn,requestIds:[]});
   for(const value of [...new Set([observation,own])])if(freshWorkObservation(value,at))
    signals.push({status:value.state,since:value.since,evidence:value.evidence,expiresAt:value.expiresAt,reason:value.reason,waitingOn:null,requestIds:[]});
   if(!signals.length)signals.push({status:'unknown',since:null,evidence:observation?.evidence??{source:'Work projection',ref:a.id,observedAt:at},expiresAt:null,
    reason:observation?.reason??(observation&&Date.parse(observation.expiresAt)<=now?'Native activity observation expired.':'No reliable current native-turn observation.'),waitingOn:null,requestIds:[]});
  }
  signals.sort((x,y)=>statusOrder.indexOf(x.status)-statusOrder.indexOf(y.status));
  const dominant=signals[0],family=lineage.get(a.sessionId),parent=family.parent;
  const next=a.nextAssignmentId?assignments.find(v=>v.id===a.nextAssignmentId):null;
  return {assignmentId:a.id,sessionId,name:name(s,sessionId),provider:provider(sessionId),role:a.role,model:s?.model??null,status:dominant?.status??'unknown',since:dominant?.since??null,
   reason:dominant?.reason??null,waitingOn:dominant?.waitingOn?{...dominant.waitingOn,name:name(sessions.get(dominant.waitingOn.sessionId),dominant.waitingOn.sessionId),provider:provider(dominant.waitingOn.sessionId),role:assignments.find(v=>v.id===dominant.waitingOn?.assignmentId)?.role??null}:null,
   signals,retiredDeclaration:retired,openRequestIds:open.map(r=>r.id),lastObservationAt:observation?.evidence.observedAt??s?.nativeSignal?.observedAt??null,lastPresenceAt:s?.presence?.observedAt??null,runtimeObservation:observation??null,
   navigation:workNavigation(sessionId,s),assignment:a,...family,coordinator:parent?{sessionId:parent.sessionId,name:parent.name}:null,
   movedTo:next?{assignmentId:next.id,ticketId:next.ticketId,title:allTickets.get(next.ticketId)?.title??next.ticket.title,number:next.ticket.number,repository:next.ticket.repository}:null};
 });
 const returned=returnedAgents(agents,activity.own,at),returnedById=new Map(returned.map(a=>[a.assignmentId,a]));
 const workTickets:WorkTicket[]=tickets.map(t=>{
  const {id,title,number,repository,url,status,projects,aliases,private:isPrivate}=t;
  const threads=snapshot.threads.filter(thread=>thread.ticketIds.some(id=>id===t.id||t.aliases?.includes(id)));
  const related:WorkTicket['related']=threads.map(thread=>({kind:'thread',id:thread.id,label:thread.title,sessionIds:thread.sessionIds,evidence:{source:'Explicit work thread',ref:thread.id,observedAt:thread.updatedAt}}));
  for(const thread of threads)for(const id of thread.sessionIds){const s=sessions.get(id);if(s?.branch&&!related.some(r=>r.kind==='branch'&&r.id===s.branch))related.push({kind:'branch',id:s.branch,label:s.branch,sessionIds:[s.id],evidence:{source:'Session branch in related work thread',ref:thread.id,observedAt:s.observedAt}});}
  return {ticket:{id,title,number,repository,url,status,projects,aliases,...(isPrivate?{private:true}:{})},agents:agents.filter(a=>a.assignment.ticketId===id&&a.assignment.lifecycle==='active'),endedAgents:agents.filter(a=>a.assignment.ticketId===id&&a.assignment.lifecycle==='ended'),returned:returned.filter(a=>a.assignment.ticketId===id),requests:requestRows.filter(r=>r.ticketId===id),related,artifacts:[],courses:[]};
 });
 const workSessions=[...new Set([...sessions.keys(),...assignments.map(a=>a.sessionId)])].map(id=>({sessionId:id,name:name(sessions.get(id),id),provider:provider(id),...lineage.get(id),navigation:workNavigation(id,sessions.get(id)),artifacts:[],runtimeObservation:activity.effective.get(id)??null,
  tickets:agents.filter(a=>a.sessionId===id).map(a=>({assignmentId:a.assignmentId,ticketId:a.assignment.ticketId,title:allTickets.get(a.assignment.ticketId)!.title,number:a.assignment.ticket.number,repository:a.assignment.ticket.repository,role:a.role,lifecycle:a.assignment.lifecycle,status:returnedById.get(a.assignmentId)?.status??a.status,since:returnedById.get(a.assignmentId)?.since??a.since,returned:returnedById.has(a.assignmentId),endedAt:a.assignment.endedAt,endReason:a.assignment.endReason,nextAssignmentId:a.assignment.nextAssignmentId,parent:a.parent,root:a.root}))}));
 const counts={agentsByStatus:Object.fromEntries(statusOrder.map(s=>[s,0])) as Record<WorkStatus,number>,activeAssignments:0,ticketsWithAgents:workTickets.filter(t=>t.agents.length).length,openRequests:new Set(requestRows.filter(r=>r.status==='open').map(r=>r.id)).size,ticketsWithOpenRequests:workTickets.filter(t=>t.requests.some(r=>r.status==='open')).length,coordinatedAgents:0};
 for(const a of agents.filter(a=>a.assignment.lifecycle==='active')){counts.activeAssignments++;counts.agentsByStatus[a.status]++;if(a.coordinator)counts.coordinatedAgents++;}
 for(const a of returned)counts.agentsByStatus[a.status]++;
 const unresolved=[...requestLinks.values()].reduce((n,r)=>n+r.unresolved.length,0);
 return {observedAt:at,observationMaxAgeMs:WORK_OBSERVATION_MAX_AGE_MS,tickets:workTickets,sessions:workSessions,counts,index:{entities:[],relations:[],unresolved:[]},warnings:[...lineage.warnings,...(snapshot.stale?['Ticket source is stale.']:[]),...(unresolved?[`${unresolved} question ticket reference(s) could not be resolved unambiguously.`]:[])]};
}
