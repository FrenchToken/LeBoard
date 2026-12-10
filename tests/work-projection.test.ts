import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {claimKey,projectWork} from '../server/work-projection';
import {controlRows} from '../src/lib/work';
import {presenceObservations} from '../server/claude-presence';
const at0='2026-11-01T12:00:00.000Z';
import {WorkStore} from '../server/work-store';
import {AttentionStore} from '../server/attention';
import {demoSnapshot} from '../server/demo';
import type {AgentSession,Ticket} from '../shared/contracts';
import type {InputRequest} from '../shared/attention';
const at='2026-10-27T10:00:00.000Z',session='claude:11111111-1111-4111-8111-111111111111',peer='codex:22222222-2222-4222-8222-222222222222';
function fixture(clock=()=>at){
 const db=new DatabaseSync(':memory:'),work=new WorkStore(db,clock),snapshot=demoSnapshot();
 const a:Ticket={...snapshot.tickets[0],id:'github:A',number:1,repository:'org/repo',url:'https://github.com/org/repo/issues/1',threadIds:['shared'],aliases:['github:project-A']};
 const b:Ticket={...a,id:'github:B',number:2,aliases:[]},s:AgentSession={...snapshot.sessions[0],id:session,nativeId:session.slice(7),provider:'claude',title:'Implementation',nativeName:'Native name',state:'unknown',nativeSignal:{value:'busy',source:'claude agents',observedAt:at},presence:{status:'open',pid:42,surface:'desktop',source:'claude agents',observedAt:at,startedAt:'2026-01-01T00:00:00Z'}};
 snapshot.tickets=[a,b];snapshot.sessions=[s,{...s,id:peer,nativeId:peer.slice(6),provider:'codex',title:'Review',nativeName:null}];snapshot.inputRequests=[];
 snapshot.presenceSources=[{provider:'claude',available:true,checkedAt:at,error:null}];snapshot.threads=[{id:'shared',title:'Related context',ticketIds:[a.id,b.id],sessionIds:[session,peer],createdAt:at,updatedAt:at}];
 work.observeTickets(snapshot.tickets);
 const assignment=work.mutate({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:a.id},{kind:'agent',sessionId:session,ref:'call'},a).assignment;
 const question=(ticket:Ticket):InputRequest=>new AttentionStore(db,undefined,(id,ref)=>work.questionLink(id,ref)).ask({sessionId:session,parent:session.slice(7),toolUseId:randomUUID(),attribution:'confirmed-transcript'},
  {requestId:randomUUID(),document:{schema:'board.question/1',format:'open',purpose:'practice',title:'Explain the retry',ask:'Why does a retry keep the same identity?',accepts:{text:true},ticket:{mode:'understand',subject:'retry',ticket:ticket.id,goal:'Trace recovery',answerUse:'Choose a regression',competence:'core:agent-loop'}}});
 return {db,work,snapshot,a,b,s,assignment,question};
}
test('shared threads never assign workers and a question on B does not change A activity',()=>{
 const f=fixture();try{
  f.snapshot.inputRequests=[f.question(f.b)];const view=projectWork(f.snapshot,f.work.list(),[],at);
  assert.equal(view.tickets[0].agents[0].status,'working');assert.equal(view.tickets[0].agents[0].since,null,'Process start is not turn start');
  assert.equal(view.tickets[1].agents.length,0);assert.equal(view.tickets[1].requests.length,1);assert.equal(view.tickets[1].requests[0].assignmentId,null);
  assert.equal(view.tickets[1].related[0].kind,'thread');assert.equal(view.counts.activeAssignments,1);assert.equal(view.counts.openRequests,1);
  assert.equal(view.sessions.find(s=>s.sessionId===peer)!.tickets.length,0);
 }finally{f.db.close();}
});
test('open requests dominate while explicit waits and live activity remain inspectable',()=>{
 const f=fixture();try{
  f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:1,state:'waiting-agent',waitingOn:{sessionId:peer}},{kind:'agent',sessionId:session,ref:'wait'});
  const card=f.question(f.a);f.snapshot.inputRequests=[card];
  // A participation card does not stop the work: the agent keeps its own state, and the card stays open beside it.
  const continuing=projectWork(f.snapshot,f.work.list(),[],at).tickets[0];
  assert.equal(continuing.agents[0].status,'waiting-agent');assert.equal(continuing.agents[0].openRequestIds.length,1);assert.equal(continuing.requests[0].stakes,'participation');
  card.document!.ticket={...card.document!.ticket!,stakes:'blocker'};
  const view=projectWork(f.snapshot,f.work.list(),[],at),agent=view.tickets[0].agents[0];
  assert.equal(agent.status,'needs-owner');assert.deepEqual(agent.signals.map(s=>s.status),['needs-owner','waiting-agent','working']);assert.equal(agent.openRequestIds.length,1);assert.equal(view.tickets[0].requests[0].answerState,null);
  f.snapshot.inputRequests[0].answer={savedAt:at,collected:null} as any;
  const after=projectWork(f.snapshot,f.work.list(),[],at).tickets[0],answered=after.agents[0];assert.equal(answered.status,'waiting-agent');assert.equal(answered.waitingOn?.name,'Review');
  assert.equal(after.requests[0].answerState,'unread','his answer removes the block at once, before the agent reads it');
 }finally{f.db.close();}
});
test('stale, unavailable, future-dated and Codex activity cannot turn a declaration green',()=>{
 const f=fixture();try{
  f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:1,state:'working'},{kind:'agent',sessionId:session,ref:'declare'});
  f.s.nativeSignal!.value='idle';assert.equal(projectWork(f.snapshot,f.work.list(),[],at).tickets[0].agents[0].status,'idle');
  f.s.nativeSignal!.observedAt='2026-10-27T08:00:00.000Z';assert.equal(projectWork(f.snapshot,f.work.list(),[],at).tickets[0].agents[0].status,'unknown');
  assert.equal(projectWork(f.snapshot,f.work.list(),[],at).tickets[0].agents[0].runtimeObservation?.evidence.observedAt,'2026-10-27T08:00:00.000Z');
  f.s.nativeSignal!.observedAt='2026-10-27T10:01:00.000Z';assert.equal(projectWork(f.snapshot,f.work.list(),[],at).tickets[0].agents[0].status,'unknown');
  f.s.nativeSignal!.observedAt=at;f.snapshot.presenceSources![0].available=false;assert.equal(projectWork(f.snapshot,f.work.list(),[],at).tickets[0].agents[0].status,'unknown');
  const codex=f.work.mutate({action:'start',sessionId:peer,requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:f.b.id},{kind:'human',sessionId:null,ref:'UI'},f.b).assignment;
  const observed={sessionId:peer,state:'working' as const,since:at,evidence:{source:'Unqualified Codex signal',ref:'turn',observedAt:at},expiresAt:'2026-10-27T10:00:30Z',reason:null};
  assert.equal(projectWork(f.snapshot,[codex],[observed],at).tickets[1].agents[0].status,'unknown');
 }finally{f.db.close();}
});
test('ended assignments preserve the move target and never appear as active workers',()=>{
 const f=fixture();try{
  const next=f.work.mutate({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:f.b.id,replaces:{assignmentId:f.assignment.id,expectedRevision:1}},{kind:'agent',sessionId:session,ref:'switch'},f.b).assignment;
  const view=projectWork(f.snapshot,f.work.list(),[],at);assert.equal(view.tickets[0].agents.length,0);assert.equal(view.tickets[0].endedAgents[0].assignment.nextAssignmentId,next.id);
  assert.equal(view.tickets[0].endedAgents[0].movedTo?.ticketId,f.b.id);assert.equal(view.counts.ticketsWithAgents,1);
  assert.equal(view.tickets[1].agents.length,1);assert.equal(view.sessions.find(s=>s.sessionId===session)!.tickets.length,2);
 }finally{f.db.close();}
});
test('task-only children expose their parent route and no fabricated native conversation open',()=>{
 const f=fixture();try{
  const child=session+':agent:worker',assignment={...f.assignment,sessionId:child};
  const view=projectWork(f.snapshot,[assignment],[],at).tickets[0].agents[0];assert.equal(view.navigation.kind,'parent-only');assert.equal(view.navigation.openUrl,null);assert.equal(view.navigation.parentSessionId,session);
 }finally{f.db.close();}
});

test('the control room: one row per agent, the most urgent state wins, and a running conversation shows without a ticket',()=>{
 const f=fixture();try{
  const card=f.question(f.a);card.document!.ticket={...card.document!.ticket!,stakes:'blocker'};f.snapshot.inputRequests=[card];
  const view=projectWork(f.snapshot,f.work.list(),[],at),now=Date.parse(at);
  const lone={sessionId:'codex:33333333-3333-4333-8333-333333333333',name:'Lone worker',provider:'codex',parent:null,root:{} as any,navigation:{} as any,tickets:[],artifacts:[],runtimeObservation:{state:'working',since:at,expiresAt:new Date(now+1000).toISOString()} as any};
  const stale={...lone,sessionId:'codex:44444444-4444-4444-8444-444444444444',name:'Stale',runtimeObservation:{state:'working',since:at,expiresAt:new Date(now-1).toISOString()} as any};
  const child={...lone,sessionId:'codex:55555555-5555-4555-8555-555555555555',name:'Child',parent:{sessionId:'x'} as any};
  const rows=controlRows({...view,sessions:[...view.sessions,lone,stale,child] as any},now);
  assert.equal(rows[0].state,'needs-you','who needs him comes first');assert.equal(rows[0].requestId,card.id);assert.ok(rows[0].tickets.length>=1);
  assert.deepEqual(rows.filter(r=>r.sessionId===lone.sessionId).map(r=>[r.state,r.tickets.length]),[['working',0]]);
  assert.equal(rows.some(r=>r.name==='Stale'),false,'an expired observation is not running');
  assert.equal(rows.some(r=>r.name==='Child'),false,'a child alone repeats the agent that started it');
  assert.equal(new Set(rows.map(r=>r.sessionId)).size,rows.length,'one row per agent');
 }finally{f.db.close();}
});

test('status follows the process: a declared block ends, a permission prompt needs Owner, no process is not running',()=>{
 const f=fixture();try{
  f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:1,state:'blocked',reason:'Waits for PR #1004'},{kind:'agent',sessionId:session,ref:'block'});
  const since=f.work.list()[0].declaration!.since,later=new Date(Date.parse(since)+60_000).toISOString(),obs=(o:object,when:string)=>({sessionId:session,since:when,evidence:{source:'Claude Code presence',ref:'pid 1',observedAt:when},expiresAt:new Date(Date.parse(when)+30_000).toISOString(),reason:null,...o}) as any;
  f.s.nativeSignal=null as any;
  assert.equal(projectWork(f.snapshot,f.work.list(),[],later).tickets[0].agents[0].status,'blocked','a fresh claim stands');
  assert.equal(projectWork(f.snapshot,f.work.list(),[obs({state:'working'},later)],later).tickets[0].agents[0].status,'working','it runs again, so it is no longer blocked');
  const old=new Date(Date.parse(since)+7*60*60*1000).toISOString();
  assert.equal(projectWork(f.snapshot,f.work.list(),[obs({state:'idle',since:null},old)],old).tickets[0].agents[0].status,'idle','nobody renewed the claim');
  const prompt=projectWork(f.snapshot,f.work.list(),[obs({state:'idle',since:old,waitingForOwner:true,reason:'permission prompt'},old)],old).tickets[0].agents[0];
  assert.equal(prompt.status,'needs-owner');assert.match(prompt.reason!,/permission prompt/);
 }finally{f.db.close();}
});
test('presence: a live file is the state, a dead pid or no file is not running, a scan failure claims nothing',()=>{
 const at=new Date(at0),id='claude:11111111-1111-4111-8111-111111111111',other='claude:22222222-2222-4222-8222-222222222222';
 const seen=new Map([[id,{sessionId:id.slice(7),pid:1,status:'waiting',waitingFor:'permission prompt',since:at0,surface:'claude-desktop'}]]);
 const [a,b]=presenceObservations(seen,[id,other,'codex:x',`${id}:agent:a1`],at,30_000);
 assert.equal(a.waitingForOwner,true);assert.equal(a.reason,'permission prompt');
 assert.deepEqual([b.state,b.reason],['idle','not-running']);
 assert.equal(presenceObservations(seen,[id,other,'codex:x',`${id}:agent:a1`],at,30_000).length,2,'only plain Claude conversations');
 assert.deepEqual(presenceObservations(null,[id],at,30_000),[]);
});
// Ticket #670 on 2026-10-28: a Local Board wait stayed on the card for 22 hours while the session ran two more turns.
test('a wait declared by someone else gives way to the declared session\'s next turn',()=>{
 const declared='2026-10-28T18:40:00.000Z',now='2026-10-29T17:34:30.000Z';let clock=declared;
 const f=fixture(()=>clock);try{
  f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:1,state:'waiting-agent',waitingOn:{sessionId:peer},reason:'Needs the staging train'},{kind:'human',sessionId:null,ref:'Local Board action'});
  const view=(time:string)=>projectWork(f.snapshot,f.work.list(),[],time).tickets[0].agents[0];
  f.s.lastInteractionAt={at:'2026-10-28T18:39:00.000Z',source:'Claude transcript'};f.s.nativeSignal={value:'idle',source:'claude agents',observedAt:'2026-10-28T18:40:05.000Z'};
  f.snapshot.presenceSources![0].checkedAt=f.s.presence!.observedAt='2026-10-28T18:40:05.000Z';
  const before=view('2026-10-28T18:40:10.000Z');assert.equal(before.status,'waiting-agent');assert.equal(before.retiredDeclaration,null);
  f.s.nativeSignal={value:'idle',source:'claude agents',observedAt:now};f.s.presence!.observedAt=now;
  f.snapshot.presenceSources![0].available=false;assert.equal(view(now).status,'waiting-agent','An unavailable runtime does not erase the wait');
  f.snapshot.presenceSources![0].available=true;
  f.s.nativeSignal={value:'busy',source:'claude agents',observedAt:'2026-10-29T17:34:25.000Z'};
  const running=view(now);assert.equal(running.status,'working');assert.equal(running.waitingOn,null);
  assert.deepEqual(running.signals.map(s=>s.status),['working']);assert.equal(running.retiredDeclaration?.cause,'session-activity');
  assert.equal(running.retiredDeclaration?.evidence.observedAt,'2026-10-29T17:34:25.000Z');
  const kept=running.retiredDeclaration!.declaration;assert.equal(kept.since,declared);assert.equal(kept.evidence.ref,'Local Board action');assert.deepEqual(kept.declaredBy,{kind:'human',sessionId:null});
  assert.equal(running.assignment.declaration?.state,'waiting-agent','The stored declaration is unchanged');
  f.s.nativeSignal={value:'idle',source:'claude agents',observedAt:now};f.s.lastInteractionAt={at:'2026-10-29T17:34:23.000Z',source:'Claude transcript'};
  const after=view(now);assert.equal(after.status,'idle','The wait does not come back when the turn ends');
  assert.deepEqual(after.retiredDeclaration?.evidence,{source:'Claude transcript',ref:session,observedAt:'2026-10-29T17:34:23.000Z'});
  f.s.lastInteractionAt={at:'2026-10-29T18:00:00.000Z',source:'Claude transcript'};assert.equal(view(now).status,'waiting-agent','A future-dated message is not evidence');
  clock=now;f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:2,state:'blocked',reason:'Still blocked'},{kind:'human',sessionId:null,ref:'Local Board action'});
  f.s.lastInteractionAt={at:'2026-10-29T17:34:23.000Z',source:'Claude transcript'};
  assert.equal(view('2026-10-29T17:34:31.000Z').status,'blocked','A new declaration counts until the next turn after it');
 }finally{f.db.close();}
});
test('a coordinator\'s declaration is foreign, while the session\'s own wait stands until a later turn or 6 hours',()=>{
 const declared='2026-10-28T18:40:00.000Z',now='2026-10-28T19:34:30.000Z';let clock=declared;
 const f=fixture(()=>clock);try{
  const busy={value:'busy',source:'claude agents',observedAt:now};
  f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:1,state:'waiting-agent',waitingOn:{sessionId:peer}},{kind:'agent',sessionId:session,ref:'own-wait'});
  f.s.nativeSignal=busy;f.s.lastInteractionAt={at:'2026-10-28T19:34:23.000Z',source:'Claude transcript'};
  const own=projectWork(f.snapshot,f.work.list(),[],now).tickets[0].agents[0];
  assert.equal(own.status,'waiting-agent');assert.deepEqual(own.signals.map(s=>s.status),['waiting-agent','working']);assert.equal(own.retiredDeclaration,null);
  assert.deepEqual(own.assignment.declaration?.declaredBy,{kind:'agent',sessionId:session});
  const late='2026-10-29T01:00:00.000Z';f.s.nativeSignal={value:'idle',source:'claude agents',observedAt:late};f.s.presence!.observedAt=late;f.snapshot.presenceSources![0].checkedAt=late;
  const stale=projectWork(f.snapshot,f.work.list(),[],late).tickets[0].agents[0];assert.equal(stale.status,'idle','nobody renewed it');assert.equal(stale.retiredDeclaration?.cause,'expired');
  f.s.nativeSignal=busy;f.s.presence!.observedAt=now;f.snapshot.presenceSources![0].checkedAt=now;
  f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:2,state:'blocked',reason:'Wait for review'},{kind:'coordinator',sessionId:peer,ref:'coordinator-call',childSessionId:session});
  const coordinated=projectWork(f.snapshot,f.work.list(),[],now).tickets[0].agents[0];
  assert.equal(coordinated.status,'working');assert.deepEqual(coordinated.retiredDeclaration?.declaration.declaredBy,{kind:'coordinator',sessionId:peer});
 }finally{f.db.close();}
});
test('a wait on an ended assignment no longer dominates',()=>{
 let clock=at;const f=fixture(()=>clock);try{
  const target=f.work.mutate({action:'start',sessionId:peer,requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:f.b.id},{kind:'human',sessionId:null,ref:'UI'},f.b).assignment;
  f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:1,state:'waiting-agent',waitingOn:{sessionId:peer,assignmentId:target.id}},{kind:'agent',sessionId:session,ref:'own-wait'});
  f.s.nativeSignal!.value='idle';
  const waiting=projectWork(f.snapshot,f.work.list(),[],at).tickets[0].agents[0];assert.equal(waiting.status,'waiting-agent');assert.equal(waiting.waitingOn?.assignmentId,target.id);
  clock='2026-10-27T10:00:10.000Z';f.work.mutate({action:'end',requestId:randomUUID(),assignmentId:target.id,expectedRevision:1,endReason:'unassigned'},{kind:'human',sessionId:null,ref:'UI'});
  const view=projectWork(f.snapshot,f.work.list(),[],'2026-10-27T10:00:40.000Z').tickets[0].agents[0];
  assert.equal(view.status,'unknown','The idle observation expired, and no wait replaces it');
  assert.equal(view.retiredDeclaration?.cause,'wait-target-ended');
  assert.deepEqual(view.retiredDeclaration?.evidence,{source:'Awaited assignment ended',ref:target.id,observedAt:'2026-10-27T10:00:10.000Z'});
  f.s.nativeSignal!.observedAt='2026-10-27T10:00:40.000Z';f.s.presence!.observedAt='2026-10-27T10:00:40.000Z';
  assert.equal(projectWork(f.snapshot,f.work.list(),[],'2026-10-27T10:00:40.000Z').tickets[0].agents[0].status,'idle');
 }finally{f.db.close();}
});
// Found by Sol's review on 1/11: a blocked claim ended at a new turn, then came back when that turn stopped.
test('a claim that a later turn ended stays ended after that turn stops, until a new claim',()=>{
 let clock=at;const f=fixture(()=>clock);try{
  f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:1,state:'blocked',reason:'Waits for PR #1004'},{kind:'agent',sessionId:session,ref:'block'});
  const since=f.work.list()[0].declaration!.since,turn=new Date(Date.parse(since)+60_000).toISOString(),after=new Date(Date.parse(since)+120_000).toISOString();
  const obs=(state:'working'|'idle',when:string,started:string|null)=>({sessionId:session,since:started,evidence:{source:'test',ref:'x',observedAt:when},expiresAt:new Date(Date.parse(when)+30_000).toISOString(),state,reason:null});
  f.s.nativeSignal=null as any;
  const running=projectWork(f.snapshot,f.work.list(),[obs('working',turn,turn)],turn).tickets[0].agents[0];
  assert.equal(running.retiredDeclaration?.cause,'session-activity');
  assert.equal(projectWork(f.snapshot,f.work.list(),[obs('idle',after,null)],after).tickets[0].agents[0].status,'blocked','without the record it would come back');
  f.work.noteClaimEnd(claimKey(f.assignment.id,since),running.retiredDeclaration!.evidence);
  assert.equal(projectWork(f.snapshot,f.work.list(),[obs('idle',after,null)],after,f.work.claimEnds()).tickets[0].agents[0].status,'idle','it does not come back');
  clock=new Date(Date.parse(after)+60_000).toISOString();
  f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:2,state:'blocked',reason:'Blocked again'},{kind:'agent',sessionId:session,ref:'block2'});
  assert.equal(projectWork(f.snapshot,f.work.list(),[obs('idle',clock,null)],clock,f.work.claimEnds()).tickets[0].agents[0].status,'blocked','a new claim counts');
 }finally{f.db.close();}
});

test('a session that runs after its assignment ended shows on its last ticket, and changes nothing else',()=>{
 const f=fixture();try{
  f.work.mutate({action:'end',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:1,endReason:'completed'},{kind:'agent',sessionId:session,ref:'end'});
  const ended=f.work.list()[0].endedAt!,later=(ms:number)=>new Date(Date.parse(ended)+ms).toISOString(),seen=(state:'working'|'idle',since:string,now:string,reason:string|null=null)=>projectWork(f.snapshot,f.work.list(),[{sessionId:session,state,since,evidence:{source:'Claude Code presence',ref:'pid 1',observedAt:now},expiresAt:new Date(Date.parse(now)+30000).toISOString(),reason}],now);
  const working=seen('working',later(60000),later(61000));
  assert.deepEqual(working.tickets[0].returned!.map(a=>[a.status,a.returned]),[['working',true]]);
  assert.equal(working.tickets[0].agents.length,0,'status moves and GitHub text read agents, so it stays out of them');
  assert.equal(working.counts.activeAssignments,0);assert.equal(working.counts.agentsByStatus.working,1);
  assert.equal(seen('working',later(-1000),later(1000)).tickets[0].returned!.length,0,'the turn that ended the work is not a return');
  assert.equal(seen('idle',later(10*60000),later(11*60000)).tickets[0].returned![0].status,'idle','an open session that waits does not vanish');
  assert.equal(seen('idle',later(60000),later(61000)).tickets[0].returned!.length,0,'the end of the closing turn is not a return');
  assert.equal(seen('idle',later(10*60000),later(2*3600000)).tickets[0].returned!.length,0,'a long silence ends it');
  assert.equal(seen('idle',later(10*60000),later(11*60000),'not-running').tickets[0].returned!.length,0,'no process is not a return');
 }finally{f.db.close();}
});
test('an assignment follows a resumed conversation to its new id',()=>{
 const f=fixture();try{
  const next='claude:99999999-9999-4999-8999-999999999999';
  f.snapshot.sessions.push({...f.s,id:next,nativeId:next.slice(7),title:'Resumed',nativeName:null,desktopConversation:{id:'d',currentSessionId:next,previousSessionIds:[session],source:'test'}} as AgentSession);
  const agent=projectWork(f.snapshot,f.work.list(),[{sessionId:next,state:'working',since:at,evidence:{source:'Claude Code presence',ref:'pid 1',observedAt:at},expiresAt:new Date(Date.parse(at)+30000).toISOString(),reason:null},{sessionId:session,state:'idle',since:null,evidence:{source:'Claude Code presence',ref:'no process',observedAt:at},expiresAt:new Date(Date.parse(at)+30000).toISOString(),reason:'not-running'}],at).tickets[0].agents[0];
  assert.equal(agent.sessionId,next);assert.equal(agent.status,'working');assert.equal(agent.name,'Resumed');
 }finally{f.db.close();}
});

test('one running conversation never marks two assignments as working',()=>{
 const f=fixture();try{
  delete f.s.nativeSignal;
  const next='claude:99999999-9999-4999-8999-999999999999',now=new Date(Date.parse(at)+30000).toISOString();
  const on=(id:string)=>({sessionId:id,state:'working' as const,since:at,evidence:{source:'Claude Code presence',ref:'pid 1',observedAt:at},expiresAt:now,reason:null});
  f.snapshot.sessions.push({...f.s,id:next,nativeId:next.slice(7),title:'Resumed',nativeName:null,desktopConversation:{id:'d',currentSessionId:next,previousSessionIds:[session],source:'test'}} as AgentSession);
  f.work.mutate({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:f.b.id},{kind:'agent',sessionId:next,ref:'new'},f.b);
  const view=projectWork(f.snapshot,f.work.list(),[on(next)],at);
  assert.equal(view.tickets[1].agents[0].status,'working','the claim under the current id holds the process');
  assert.equal(view.tickets[0].agents[0].sessionId,session,'the old claim stays on its old id');
  assert.notEqual(view.tickets[0].agents[0].status,'working');
 }finally{f.db.close();}
});
test('a return that waits for his permission needs him, and the session page names the ticket',()=>{
 const f=fixture();try{
  delete f.s.nativeSignal;
  f.work.mutate({action:'end',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:1,endReason:'completed'},{kind:'agent',sessionId:session,ref:'end'});
  const ended=Date.parse(f.work.list()[0].endedAt!),since=new Date(ended+1000).toISOString(),now=new Date(ended+2000).toISOString();
  const view=projectWork(f.snapshot,f.work.list(),[{sessionId:session,state:'idle',since,evidence:{source:'Claude Code presence',ref:'pid 1',observedAt:now},expiresAt:new Date(ended+30000).toISOString(),reason:'permission',waitingForOwner:true}],now);
  assert.equal(view.tickets[0].returned![0].status,'needs-owner');
  assert.deepEqual(view.sessions.find(s=>s.sessionId===session)!.tickets.map(t=>[t.status,t.returned]),[['needs-owner',true]]);
 }finally{f.db.close();}
});
test('a resumed coordinator keeps the activity of the children that name its old id',()=>{
 const f=fixture();try{
  delete f.s.nativeSignal;
  const next='claude:99999999-9999-4999-8999-999999999999',child='claude:88888888-8888-4888-8888-888888888888',until=new Date(Date.parse(at)+30000).toISOString();
  f.snapshot.sessions.push({...f.s,id:next,nativeId:next.slice(7),title:'Resumed',nativeName:null,desktopConversation:{id:'d',currentSessionId:next,previousSessionIds:[session],source:'test'}} as AgentSession,
   {...f.s,id:child,nativeId:child.slice(7),title:'Child',nativeName:null,spawnedBy:{parentSessionId:session,parentNativeId:session.slice(7),childRef:'c1',address:'task-only',source:'Synthetic spawn',relation:'spawn'}} as unknown as AgentSession);
  f.work.mutate({action:'end',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:1,endReason:'completed'},{kind:'agent',sessionId:session,ref:'end'});
  const coordinator=f.work.mutate({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:f.b.id,role:'coordinator'},{kind:'agent',sessionId:session,ref:'coord'},f.b).assignment;
  const view=projectWork(f.snapshot,f.work.list(),[{sessionId:child,state:'working',since:at,evidence:{source:'Claude Code presence',ref:'pid 2',observedAt:at},expiresAt:until,reason:null}],at);
  const agent=view.tickets[1].agents.find(a=>a.assignmentId===coordinator.id)!;
  assert.equal(agent.sessionId,next);assert.equal(agent.status,'working');
 }finally{f.db.close();}
});
test('a resumed session in the middle of a chain still passes its child activity up',()=>{
 const f=fixture();try{
  delete f.s.nativeSignal;
  const spawn=(parent:string)=>({parentSessionId:parent,parentNativeId:parent.slice(7),childRef:'c1',address:'task-only',source:'Synthetic spawn',relation:'spawn'});
  const middle='claude:77777777-7777-4777-8777-777777777777',next='claude:99999999-9999-4999-8999-999999999999',child='claude:88888888-8888-4888-8888-888888888888',until=new Date(Date.parse(at)+30000).toISOString();
  f.snapshot.sessions.push({...f.s,id:middle,nativeId:middle.slice(7),spawnedBy:spawn(session)} as unknown as AgentSession,
   {...f.s,id:next,nativeId:next.slice(7),spawnedBy:null,desktopConversation:{id:'d',currentSessionId:next,previousSessionIds:[middle],source:'test'}} as AgentSession,
   {...f.s,id:child,nativeId:child.slice(7),spawnedBy:spawn(middle)} as unknown as AgentSession);
  f.work.mutate({action:'end',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:1,endReason:'completed'},{kind:'agent',sessionId:session,ref:'end'});
  const coordinator=f.work.mutate({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:f.b.id,role:'coordinator'},{kind:'agent',sessionId:session,ref:'coord'},f.b).assignment;
  const view=projectWork(f.snapshot,f.work.list(),[{sessionId:child,state:'working',since:at,evidence:{source:'Claude Code presence',ref:'pid 2',observedAt:at},expiresAt:until,reason:null}],at);
  assert.equal(view.tickets[1].agents.find(a=>a.assignmentId===coordinator.id)!.status,'working');
 }finally{f.db.close();}
});
test('a working signal with no start time still counts as a return',()=>{
 const f=fixture();try{
  delete f.s.nativeSignal;
  f.work.mutate({action:'end',requestId:randomUUID(),assignmentId:f.assignment.id,expectedRevision:1,endReason:'completed'},{kind:'agent',sessionId:session,ref:'end'});
  const ended=Date.parse(f.work.list()[0].endedAt!),now=new Date(ended+60000).toISOString(),seen=(observedAt:string)=>projectWork(f.snapshot,f.work.list(),[{sessionId:session,state:'working',since:null,evidence:{source:'claude agents',ref:session,observedAt},expiresAt:new Date(Date.parse(observedAt)+30000).toISOString(),reason:null}],observedAt);
  assert.equal(seen(now).tickets[0].returned![0].status,'working');
  assert.equal(seen(new Date(ended-1000).toISOString()).tickets[0].returned!.length,0);
 }finally{f.db.close();}
});
