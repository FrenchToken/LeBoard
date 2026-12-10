import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {WorkStore} from '../server/work-store';
import {AttentionStore} from '../server/attention';
import {demoSnapshot} from '../server/demo';
import type {Ticket,AgentSession} from '../shared/contracts';
import type {WorkAssignment,WorkRuntimeObservation} from '../shared/work';
import type {TicketPrFacts} from '../shared/work-reconcile';

export const RECONCILE_PR='https://github.com/example/repo/pull/91';
export const reconcileActor={kind:'human' as const,sessionId:null,ref:'Synthetic local action'};
export function reconcileFixture(){
 const db=new DatabaseSync(':memory:');let at='2026-10-29T10:00:00.000Z';
 const work=new WorkStore(db,()=>at),attention=new AttentionStore(db),snapshot=demoSnapshot();
 const ticket:Ticket={...snapshot.tickets[0],id:'github:synthetic',source:'github',issueState:'open',repository:'example/repo',number:7,url:'https://github.com/example/repo/issues/7',body:'',
  projects:[{projectId:'PVT_one',itemId:'ITEM_one',status:'En cours'}]};
 snapshot.tickets=[ticket];snapshot.sessions=[];snapshot.inputRequests=[];snapshot.threads=[];snapshot.stale=false;
 snapshot.projects=[{id:'PVT_one',title:'Synthetic project',number:4,url:'https://github.com/orgs/example/projects/4',statuses:['En cours','À valider','Terminé'],available:true}];
 snapshot.repositoryCoverage={complete:true,projectsComplete:true,total:1,warning:null};
 const start=()=>work.mutate({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,sessionId:'codex:'+randomUUID(),ticket:ticket.id},reconcileActor,ticket).assignment;
 const end=(a:WorkAssignment,endReason:'completed'|'cancelled'='completed',prs:string[]=[])=>work.mutate({action:'end',requestId:randomUUID(),assignmentId:a.id,expectedRevision:a.revision,endReason,result:{summary:'Synthetic part.',prs}},reconcileActor).assignment;
 const declare=(a:WorkAssignment,state:'blocked'|'working'|'idle'|'waiting-agent')=>work.mutate({action:'declare',requestId:randomUUID(),assignmentId:a.id,expectedRevision:a.revision,state,
  ...(state==='blocked'?{reason:'Needs a reviewed migration.'}:{}),...(state==='waiting-agent'?{waitingOn:{sessionId:'codex:'+randomUUID()}}:{})},reconcileActor).assignment;
 const card=(purpose:'decision'|'practice'='decision')=>{const r=attention.ask({sessionId:'codex:'+randomUUID(),parent:randomUUID(),toolUseId:'synthetic',attribution:'connection'},
  {requestId:randomUUID(),document:{schema:'board.question/1',format:'open',purpose,title:'Review this ticket',ask:'Is this work ready?',accepts:{text:true}}});
  r.ticketId=ticket.id;db.prepare('UPDATE input_requests SET payload=? WHERE id=?').run(JSON.stringify(r),r.id);return r;};
 const facts=():TicketPrFacts=>({complete:true,checkedAt:at,prs:[{url:RECONCILE_PR,state:'merged',mergedAt:at,closingEvidence:'closing-keyword'}]});
 const observation=(a:WorkAssignment,state:'idle'|'working'|'unknown',since:string|null=null):WorkRuntimeObservation=>({sessionId:a.sessionId,state,since,
  evidence:{source:'Board-owned native turn',ref:a.sessionId,observedAt:at},expiresAt:new Date(Date.parse(at)+30_000).toISOString(),reason:null});
 const session=(a:WorkAssignment,state:AgentSession['state']):AgentSession=>({...demoSnapshot().sessions[0],id:a.sessionId,nativeId:a.sessionId.slice(6),provider:'codex',state,observation:'live',observedAt:at});
 return {db,work,attention,snapshot,ticket,start,end,declare,card,facts,observation,session,now:()=>at,advance:(ms:number)=>{at=new Date(Date.parse(at)+ms).toISOString();}};
}
