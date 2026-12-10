import {createHash} from 'node:crypto';
import type {AgentSession} from '../shared/contracts';
import type {InputRequest} from '../shared/attention';
import type {PersonalAgentSnapshot} from '../shared/personal-agents';
import type {WorkAgent,WorkAssignment,WorkSnapshot,WorkStatus,WorkWaitDeclaration} from '../shared/work';
import type {WorkflowGraph} from '../shared/workflow-graph';
import type {RelationAgent,RelationChain,RelationEdge,RelationModelRecord,RelationQuestion,RelationRun,RelationsSnapshot,RelationWait} from '../shared/relations';
import {stakesOf} from '../shared/question-stakes';
import {workLineage} from './work-lineage';
import {freshWorkObservation} from './work-activity';
import {relationText,maskRelationIdentifiers} from './relations-privacy';
import type {BoardService} from './service';

const HOUR=3600_000,WINDOW=48*HOUR;
const stamp=(value:string|null|undefined)=>Date.parse(value??'');
const key=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0,24);
const rank:Record<WorkStatus,number>={'needs-owner':0,blocked:1,'waiting-agent':1,working:2,idle:3,unknown:4};
const sNode=(id:string)=>'s:'+id,tNode=(id:string)=>'t:'+id,qNode=(id:string)=>'q:'+id;
const overlaps=(a:RelationRun,b:RelationRun,now:number)=>stamp(a.startedAt)<=stamp(b.endedAt??new Date(now).toISOString())&&stamp(b.startedAt)<=stamp(a.endedAt??new Date(now).toISOString());

export interface RelationsInput {
 work:WorkSnapshot;requests:InputRequest[];sessions?:AgentSession[];personal?:PersonalAgentSnapshot[];workflows?:WorkflowGraph;
 waits?:WorkWaitDeclaration[];models?:RelationModelRecord[];privateNames?:string[];
}

/** A projection only. No file reads, writes, wall clock, native calls or input mutation. */
export function buildRelations(input:RelationsInput,now:string|Date|number):RelationsSnapshot {
 const at=new Date(now).toISOString(),time=stamp(at),from=time-WINDOW;
 const text=(v:string)=>relationText(v,input.privateNames),nullable=(v:string|null|undefined)=>v==null?null:text(v);
 const sessions=new Map((input.sessions??[]).map(s=>[s.id,s]));
 const aliases=new Map<string,string>();
 for(const s of sessions.values())for(const id of s.identity?.aliases??[])aliases.set(id,s.id);
 // A resumed Desktop run is one agent only when the current registry confirms it.
 for(const s of sessions.values()){
  const d=s.desktopConversation,current=d&&sessions.get(d.currentSessionId);
  if(current&&current.id!==s.id&&current.desktopConversation?.previousSessionIds.includes(s.id))aliases.set(s.id,current.id);
 }
 // The current session's own record also names earlier sessions that are no longer loaded.
 for(const s of sessions.values()){
  const d=s.desktopConversation;
  if(d&&d.currentSessionId===s.id)for(const prev of d.previousSessionIds)if(prev!==s.id&&!aliases.has(prev))aliases.set(prev,s.id);
 }
 const canonical=(id:string)=>{const seen=new Set<string>();while(aliases.has(id)&&!seen.has(id)){seen.add(id);id=aliases.get(id)!;}return id;};
 const projections=new Map<string,WorkAgent>();
 const assignments=new Map<string,WorkAssignment>();
 for(const t of input.work.tickets)for(const a of [...t.agents,...t.endedAgents]){projections.set(a.assignmentId,a);assignments.set(a.assignmentId,a.assignment);}
 const family=workLineage(input.sessions??[],false,[...assignments.values()]);
 const agents=new Map<string,RelationAgent>(),runs=new Map<string,RelationRun>(),edges=new Map<string,RelationEdge>();
 const workSessions=new Map(input.work.sessions.map(s=>[canonical(s.sessionId),s]));
 const ensure=(raw:string):RelationAgent=>{
  const id=canonical(raw),held=agents.get(id);if(held)return held;
  const session=sessions.get(id)??sessions.get(raw),w=workSessions.get(id),parent=family.get(id).parent??w?.parent;
  const observation=w?.runtimeObservation,live=freshWorkObservation(observation??undefined,at);
  const agent:RelationAgent={id,name:text(session?.preferences?.titleOverride??session?.nativeName??session?.title??w?.name??(id.startsWith('codex:')?'Codex agent':'Claude agent')),
   provider:session?.provider??w?.provider??(id.startsWith('codex:')?'codex':id.startsWith('claude:')?'claude':'other'),parentId:parent?canonical(parent.sessionId):null,
   role:null,state:live&&observation?(observation.waitingForOwner?'needs-owner':observation.state):'unknown',lastActiveAt:session?.lastInteractionAt?.at??null,runs:[]};
  agents.set(id,agent);return agent;
 };
 const edge=(kind:RelationEdge['kind'],a:string,b:string,evidence:RelationEdge['evidence'],source:string,run:RelationRun|null=null,targetRunId:string|null=null,startedAt:string|null=null,endedAt:string|null=null,ref='')=>{
  if(a===b)return;
  const id=key(kind,a,b,run?.id??null,targetRunId,startedAt,ref);
  edges.set(id,{id,kind,from:a,to:b,evidence,source:text(source),runId:run?.id??null,targetRunId,startedAt,endedAt});
 };
 const modelFor=(sessionId:string,start:string,end:string|null)=>{
  const records=(input.models??[]).filter(m=>canonical(m.sessionId)===sessionId&&stamp(m.at)>=stamp(start)&&stamp(m.at)<=Math.min(stamp(end??at),time))
   .sort((a,b)=>stamp(b.at)-stamp(a.at)||Number(a.source==='launch-receipt')-Number(b.source==='launch-receipt'));
  return records[0];
 };
 for(const a of assignments.values()){
  if(stamp(a.createdAt)>time||a.endedAt&&stamp(a.endedAt)<from)continue;
  const p=projections.get(a.id)!,agent=ensure(p.sessionId),model=modelFor(agent.id,a.createdAt,a.endedAt);
  const run:RelationRun={id:a.id,agentId:agent.id,ticketId:a.ticketId,role:a.role,startedAt:a.createdAt,endedAt:a.endedAt,state:a.endedAt?'done':p.status,
   model:model?text(model.model):null,modelSource:model?.source??null,modelObservedAt:model?.at??null,
   groupId:a.role==='coordinator'?agent.id:agent.parentId,groupEvidence:a.role==='coordinator'||agent.parentId?'recorded':null,groupReason:a.role==='coordinator'?'coordinator':agent.parentId?'spawn':null,
   nextRunId:a.nextAssignmentId,reviews:null,reviewEvidence:null,waits:[],result:a.result?{summary:text(a.result.summary),delivered:a.result.delivered,prs:a.result.prs.map(text)}:null};
  runs.set(run.id,run);agent.runs.push(run);
  edge('works-on',sNode(agent.id),tNode(a.ticketId),'recorded','Work assignment',run,null,a.createdAt,a.endedAt);
 }
 // Personal runs retain their own frozen launch receipt, never today's role setting.
 for(const p of input.personal??[]){
  const agent=ensure('claude:'+p.nativeId);agent.role=p.role;
  for(const r of p.runs){
   if(stamp(r.startedAt)>time||r.finishedAt&&stamp(r.finishedAt)<from||runs.has(r.id))continue;
   const owner=ensure('claude:'+r.nativeId),record=modelFor(owner.id,r.startedAt,r.finishedAt),reported=r.execution?.reportedModel,launched=r.execution?.model;
   const model=record?.model??reported??launched??null;
   const run:RelationRun={id:r.id,agentId:owner.id,ticketId:null,role:'unknown',startedAt:r.startedAt,endedAt:r.finishedAt,
    state:r.finishedAt?'done':r.status==='running'?'working':r.status==='retrying'?'blocked':'unknown',model:model?text(model):null,modelSource:record?.source??(reported?'transcript':launched?'launch-receipt':null),modelObservedAt:record?.at??(model?r.startedAt:null),
    groupId:null,groupEvidence:null,groupReason:null,nextRunId:null,reviews:null,reviewEvidence:null,waits:[],result:null};
   owner.role=p.role;runs.set(run.id,run);owner.runs.push(run);
  }
 }
 const all=[...runs.values()],coordinators=all.filter(r=>r.role==='coordinator');
 for(const r of all){
  if(!r.groupId&&r.ticketId){const c=coordinators.find(c=>c.ticketId===r.ticketId&&c.agentId!==r.agentId);if(c){r.groupId=c.agentId;r.groupEvidence='inferred';r.groupReason='ticket';}}
 }
 for(const r of all){
  if(r.role!=='reviewer')continue;
  const recorded=assignments.get(r.id)?.reviews,target=recorded?runs.get(recorded.assignmentId):undefined;
  const reviewed=target?.role==='implementer'&&target.agentId!==r.agentId&&target.ticketId===r.ticketId?target:recorded?undefined:
   all.filter(i=>i.role==='implementer'&&i.agentId!==r.agentId&&i.ticketId===r.ticketId&&overlaps(i,r,time)).sort((a,b)=>stamp(b.startedAt)-stamp(a.startedAt)||a.id.localeCompare(b.id))[0];
  if(reviewed){r.reviews=reviewed.id;r.reviewEvidence=recorded?'recorded':'inferred';r.groupId=reviewed.groupId;r.groupEvidence=reviewed.groupEvidence;r.groupReason='review';
   edge('reviews',sNode(r.agentId),sNode(reviewed.agentId),r.reviewEvidence,recorded?.evidence.source??'Same ticket and overlapping run times',r,reviewed.id,r.startedAt,r.endedAt);}
 }
 for(const r of all)if(r.groupId&&r.groupId!==r.agentId){ensure(r.groupId);edge('coordinates',sNode(r.groupId),sNode(r.agentId),r.groupEvidence??'inferred',r.groupEvidence==='recorded'?'Native parentage':'Coordinator on the same ticket',r,null,r.startedAt,r.endedAt);}
 const projectedQuestions=new Map(input.work.tickets.flatMap(t=>t.requests.map(q=>[q.id,q] as const)));
 const runsByAgent=new Map<string,{run:RelationRun;start:number;end:number}[]>();
 for(const r of all){const item={run:r,start:stamp(r.startedAt),end:stamp(r.endedAt??at)};const list=runsByAgent.get(r.agentId);if(list)list.push(item);else runsByAgent.set(r.agentId,[item]);}
 for(const list of runsByAgent.values())list.sort((a,b)=>b.start-a.start);
 const runAt=(sid:string,t:number)=>{const list=runsByAgent.get(canonical(sid));if(!list)return undefined;for(const item of list)if(item.start<=t&&item.end>=t)return item.run;return undefined;};
 const questions:RelationQuestion[]=[];
 for(const q of input.requests){
  if(q.disposition?.deletedAt||stamp(q.askedAt)>time)continue;
  const answeredAt=q.answer?.savedAt??q.chatAnswer?.at??q.conversationAnswer?.at??null,closedAt=q.closed?.at??null;
  if((answeredAt||closedAt)&&stamp(answeredAt??closedAt)<from)continue;
  const asker=ensure(q.asker.sessionId),explicit=q.assignmentId?runs.get(q.assignmentId):undefined;
  const own=explicit?.agentId===asker.id?explicit:runAt(asker.id,stamp(q.askedAt));
  // A Board system card can refer to a run without having been asked by it.
  const run=q.system?undefined:own;
  const observation=workSessions.get(asker.id)?.runtimeObservation;
  const activity=[asker.lastActiveAt,observation?.since,observation?.state==='working'?observation.evidence.observedAt:null].some(t=>stamp(t)>stamp(answeredAt)&&stamp(t)<=time);
  const resumedAfterAnswer=!!q.answer&&activity;
  const state=answeredAt?'answered':q.closed?'closed':'open',stakes=stakesOf(q),waiting=state==='open'&&stakes==='blocker'&&!resumedAfterAnswer;
  const row:RelationQuestion={id:q.id,title:text(q.document?.title??q.text.split('\n')[0]),asker:asker.id,runId:run?.id??null,ticketId:q.ticketId??projectedQuestions.get(q.id)?.ticketId??run?.ticketId??null,
   askedAt:q.askedAt,answeredAt,closedAt,state,stakes,waiting,resumedAfterAnswer,wait:null};
  const acted=state==='answered'||q.closed?.by==='user';
  if(stakes==='blocker'&&(state==='open'||acted)&&!q.system){
   const end=waiting?null:answeredAt??closedAt??q.askedAt; // Exact interval: any minimum visible width belongs to the screen, not the data.
   row.wait={id:'question:'+q.id,runId:run?.id??null,questionId:q.id,startedAt:q.askedAt,endedAt:end,open:waiting,on:'you',target:qNode(q.id),targetRunId:null,reason:row.title,source:'question'};
   if(run)run.waits.push(row.wait);
  }
  edge('asks',sNode(asker.id),qNode(q.id),'recorded',q.evidence.source,run??null,null,q.askedAt,answeredAt??closedAt);
  questions.push(row);
 }
 const classify=(state:string,line:string|null):RelationWait['on']=>state==='waiting-agent'?'agent':/\b(Owner|your|you)\b/i.test(line??'')?'you':/\b(CI|gate|checks?)\b/.test(line??'')?'ci':/review/i.test(line??'')?'review':'other';
 for(const r of all){
  const a=assignments.get(r.id),p=projections.get(r.id);if(!a||!p)continue;
  const history=(input.waits??[]).filter(w=>w.assignmentId===a.id);
  // Legacy declarations remain visible, but are never written into history.
  const d=a.declaration;
  if(d&&(d.state==='blocked'||d.state==='waiting-agent')&&!history.some(w=>w.startedAt===d.since))history.push({id:'legacy:'+a.id+':'+d.since,assignmentId:a.id,sessionId:a.sessionId,ticketId:a.ticketId,state:d.state,reason:d.reason,waitsOn:d.waitingOn,startedAt:d.since,endedAt:a.endedAt,declaredBy:d.declaredBy,evidence:d.evidence});
  for(const h of history){
   const start=stamp(h.startedAt);if(start>time)continue;
   const current=d?.since===h.startedAt,retired=current?p.retiredDeclaration:null;
   let end=Math.min(stamp(h.endedAt??at),stamp(r.endedAt??at));
   if(h.declaredBy?.kind!=='human')end=Math.min(end,start+6*HOUR);
   if(current&&retired)end=Math.min(end,retired.cause==='expired'?start+6*HOUR:stamp(retired.evidence.observedAt));
   const targetAssignment=h.waitsOn?.assignmentId?assignments.get(h.waitsOn.assignmentId):undefined;
   if(targetAssignment?.endedAt)end=Math.min(end,stamp(targetAssignment.endedAt));
   end=Math.max(start,end);if(end<from)continue;
   const on=classify(h.state,h.reason),target=on==='agent'&&h.waitsOn?sNode(canonical(h.waitsOn.sessionId)):on==='you'?'human:owner':on==='ci'||on==='review'?'blocker:'+on:'blocker:'+h.id;
   if(h.waitsOn)ensure(h.waitsOn.sessionId);
   const open=end>=time&&!h.endedAt&&!r.endedAt&&!retired&&!targetAssignment?.endedAt;
   const wait:RelationWait={id:h.id,runId:r.id,questionId:null,startedAt:h.startedAt,endedAt:open?null:new Date(end).toISOString(),open,on,target,targetRunId:h.waitsOn?.assignmentId??null,reason:nullable(h.reason),source:'declaration'};
   r.waits.push(wait);
  }
  r.waits.sort((a,b)=>stamp(a.startedAt)-stamp(b.startedAt)||a.id.localeCompare(b.id));
 }
 for(const r of all)for(const w of r.waits)edge('waits-on',sNode(r.agentId),w.target,'recorded',w.source==='question'?'Blocker question':'Explicit work declaration',r,w.targetRunId,w.startedAt,w.endedAt,w.id);
 for(const q of questions)if(q.wait&&!q.runId)edge('waits-on',sNode(q.asker),qNode(q.id),'recorded','Blocker question',null,null,q.askedAt,q.wait.endedAt,q.id);
 // Keep recent unattached children, then their proven ancestors, for the map.
 for(const s of sessions.values())if(s.spawnedBy&&stamp(s.lastInteractionAt?.at??s.lastActivityAt)>=from)ensure(s.id);
 for(const agent of agents.values())if(agent.parentId){ensure(agent.parentId);const raw=sessions.get(agent.id);edge('spawned',sNode(agent.parentId),sNode(agent.id),'recorded',raw?.spawnedBy?.source??'Native parentage');}
 for(const agent of agents.values()){
  agent.runs.sort((a,b)=>stamp(a.startedAt)-stamp(b.startedAt)||a.id.localeCompare(b.id));
  const active=agent.runs.filter(r=>!r.endedAt);
  for(const r of active){
   const p=projections.get(r.id),observation=p?.runtimeObservation;
   // Re-evaluate at the caller's clock. A stale work snapshot or an answered
   // card cannot preserve a live/waiting state. Delivery receipts stay untouched.
   if(p)r.state=observation&&freshWorkObservation(observation,at)?observation.waitingForOwner?'needs-owner':observation.state:'unknown';
   const waits=r.waits.filter(w=>w.open);
   if(waits.some(w=>w.on==='you'))r.state='needs-owner';
   else if(r.state!=='needs-owner'&&waits.some(w=>w.source==='declaration'))r.state=waits.some(w=>w.on==='agent')?'waiting-agent':'blocked';
  }
  const dominant=active.sort((a,b)=>rank[a.state as WorkStatus]-rank[b.state as WorkStatus])[0];if(dominant)agent.state=dominant.state as WorkStatus;
 }
 const chains=waitingChains(all,agents,questions,at);
 const usedTickets=new Set([...all.flatMap(r=>r.ticketId?[r.ticketId]:[]),...questions.flatMap(q=>q.ticketId?[q.ticketId]:[])]);
 const tickets=input.work.tickets.filter(t=>usedTickets.has(t.ticket.id)).map(({ticket:t})=>({id:t.id,number:t.number,repository:nullable(t.repository),title:text(t.title),status:text(t.status),url:nullable(t.url),runIds:all.filter(r=>r.ticketId===t.id).map(r=>r.id),questionIds:questions.filter(q=>q.ticketId===t.id).map(q=>q.id)}));
 const routines=(input.workflows?.workflows??[]).map(w=>{
  const steps=(input.workflows?.steps??[]).filter(s=>w.stepIds.includes(s.id));
  return {id:w.id,title:text(w.title),purpose:text(w.purpose),status:w.status,trigger:nullable(w.trigger),lastRunAt:w.lastRunAt,reason:nullable(w.reason),runs:w.runs.map(r=>({...r})),where:[...w.where],routineId:w.routineId,
   agentIds:[...agents.values()].filter(a=>a.role&&steps.some(s=>s.actor==='agent:'+a.role)).map(a=>a.id),steps:steps.map(s=>({id:s.id,title:text(s.title),actor:text(s.actor),model:nullable(s.model),status:s.status,reason:nullable(s.reason),lastRunAt:s.lastRunAt}))};
 });
 return maskRelationIdentifiers({now:at,agents:[...agents.values()].sort((a,b)=>a.id.localeCompare(b.id)),tickets,questions,edges:[...edges.values()].sort((a,b)=>a.id.localeCompare(b.id)),chains,routines},input.privateNames);
}

/** Follow only current waits. A set counts a run once through branches and cycles. */
function waitingChains(runs:RelationRun[],agents:Map<string,RelationAgent>,questions:RelationQuestion[],at:string):RelationChain[]{
 const byId=new Map(runs.map(r=>[r.id,r])),chains=new Map<string,RelationChain>();
 const active=(r:RelationRun)=>!r.endedAt&&stamp(r.startedAt)<=stamp(at);
 const open=(r:RelationRun)=>active(r)?r.waits.filter(w=>w.open):[];
 const terminal=(wait:RelationWait,path:RelationRun[],cycle:string[]|null=null)=>{
  const agent=wait.on==='agent'?agents.get(wait.target.slice(2)):undefined,q=wait.questionId?questions.find(q=>q.id===wait.questionId):undefined;
  const id=cycle?'cycle:'+cycle.slice().sort().join(':'):wait.target;
  let chain=chains.get(id);
  if(!chain){const working=!cycle&&agent?.state==='working',kind=cycle?'cycle':q?'question':wait.on;
   chain={id,blocker:{id:wait.target,kind,label:cycle?'Circular wait':q?.title??agent?.name??(wait.on==='you'?'Owner':wait.on==='ci'?'CI':wait.on==='review'?'Review':wait.reason??'Blocked')},weight:0,runIds:[],ticketIds:[],paths:[],since:wait.startedAt,
    state:cycle?'cycle':working?'working':'blocked',label:working?'Not stuck: it is working':cycle?'Circular wait':q?'Waits on your answer':wait.on==='agent'?'Waits on an agent':wait.on==='you'?'Waits on you':wait.on==='ci'?'Waits on CI':wait.on==='review'?'Waits on review':'Blocked',
    action:q?{kind:'answer',id:q.id,label:'Answer'}:agent?{kind:'open-agent',id:agent.id,label:'Open agent'}:path[0].ticketId?{kind:'open-ticket',id:path[0].ticketId,label:'Open ticket'}:null};chains.set(id,chain);}
  for(const r of path){if(!chain.runIds.includes(r.id))chain.runIds.push(r.id);if(r.ticketId&&!chain.ticketIds.includes(r.ticketId))chain.ticketIds.push(r.ticketId);}
  const runIds=path.map(r=>r.id);if(!chain.paths.some(p=>p.runIds.join(':')===runIds.join(':')))chain.paths.push({ticketId:path[0].ticketId,runIds});chain.weight=chain.runIds.length;
  if(stamp(wait.startedAt)<stamp(chain.since))chain.since=wait.startedAt;
 };
 const walk=(run:RelationRun,path:RelationRun[])=>{
  for(const wait of open(run)){
   if(wait.on!=='agent'){terminal(wait,path);continue;}
   const target=wait.targetRunId?byId.get(wait.targetRunId):runs.filter(r=>sNode(r.agentId)===wait.target&&active(r)).sort((a,b)=>stamp(b.startedAt)-stamp(a.startedAt))[0];
   if(!target||!open(target).length){terminal(wait,path);continue;}
   const cycleStart=path.findIndex(r=>r.id===target.id);if(cycleStart>=0){terminal(wait,path,path.slice(cycleStart).map(r=>r.id));continue;}
   walk(target,[...path,target]);
  }
 };
 for(const run of runs)if(open(run).length)walk(run,[run]);
 return [...chains.values()].sort((a,b)=>b.weight-a.weight||Number(b.blocker.kind==='question'||b.blocker.kind==='you')-Number(a.blocker.kind==='question'||a.blocker.kind==='you')||stamp(a.since)-stamp(b.since)||a.id.localeCompare(b.id));
}

/** Reads only existing source views and metadata. It never launches or controls an agent. */
export async function loadRelations(service:Pick<BoardService,'workSnapshot'|'snapshot'|'work'|'attention'|'personalAgents'|'workflowGraph'|'native'|'store'|'pages'|'artifacts'|'catalogueFacts'> & Partial<Pick<BoardService,'workspaceView'>>,now:string|Date|number=new Date()):Promise<RelationsSnapshot>{
 const [work,workspace,workflows]=await Promise.all([service.workSnapshot(),service.workspaceView?service.workspaceView.get():service.snapshot(false,true),service.workflowGraph.get()]);
 const at=new Date(now).toISOString(),from=new Date(stamp(at)-WINDOW).toISOString();
 const models:RelationModelRecord[]=(service.store.db.prepare('SELECT session_id,at,model FROM usage_events WHERE model IS NOT NULL AND at>=? AND at<=?').all(from,at) as {session_id:string;at:string;model:string}[]).map(r=>({sessionId:r.session_id,at:r.at,model:r.model,source:'transcript' as const}));
 const personal=service.personalAgents.all();
 const ids=[...new Set([...work.tickets.flatMap(t=>[...t.agents,...t.endedAgents].flatMap(a=>[a.assignment.sessionId,a.sessionId])),...personal.flatMap(p=>['claude:'+p.nativeId,...p.runs.map(r=>'claude:'+r.nativeId)])])];
 models.push(...await service.native.modelRecords(ids));
 const facts=service.catalogueFacts.list(),privateNames=[
  ...service.pages.list().filter(p=>p.project==='career'||facts.get('page:'+p.id)?.space==='private').flatMap(p=>[p.title,p.summary,facts.get('page:'+p.id)?.answers]),
  ...service.artifacts.list().filter(a=>a.project==='career'||facts.get('artifact:'+a.id)?.space==='private').flatMap(a=>[a.title,a.summary,facts.get('artifact:'+a.id)?.answers]),
 ].filter((v):v is string=>typeof v==='string');
 return buildRelations({work,sessions:workspace.sessions,requests:service.attention.list(),personal,workflows,waits:service.work.waitHistory(),models,privateNames},now);
}
