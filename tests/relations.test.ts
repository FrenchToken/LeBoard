import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildRelations,loadRelations,type RelationsInput} from '../server/relations';
import {relationText,PRIVATE_RELATION_TEXT} from '../server/relations-privacy';
import {WorkStore} from '../server/work-store';
import {projectWork} from '../server/work-projection';
import {demoSnapshot} from '../server/demo';
import {NativeSessions,transcriptModelRecords} from '../server/native-sessions';
import {createApi} from '../server/app';
import type {BoardService} from '../server/service';
import type {LocalPresence} from '../server/presence';
import type {AgentSession,Ticket} from '../shared/contracts';
import type {InputRequest} from '../shared/attention';
import type {WorkActor,WorkAssignment,WorkRole,WorkRuntimeObservation} from '../shared/work';
import type {PersonalAgentSnapshot} from '../shared/personal-agents';
import type {WorkflowGraph} from '../shared/workflow-graph';
import './fixtures/private-routines';
import './private-patterns';

const NOW='2026-11-02T12:00:00.000Z',START='2026-11-02T10:00:00.000Z';
function fixture(){
 const db=new DatabaseSync(':memory:');let at=START;
 const work=new WorkStore(db,()=>at),workspace=demoSnapshot();
 workspace.sessions=[];workspace.inputRequests=[];workspace.threads=[];
 workspace.tickets=[1,2,3].map((n):Ticket=>({id:'ticket-'+n,number:n,repository:'example/board',externalId:null,title:'Synthetic task '+n,body:'',status:'Open',source:'github',url:'https://github.com/example/board/issues/'+n,labels:[],assignees:[],updatedAt:null,threadIds:[]}));
 const observations:WorkRuntimeObservation[]=[];
 const add=(name:string,provider:'claude'|'codex'='claude')=>{
  const nativeId=randomUUID(),s:AgentSession={...demoSnapshot().sessions[0],id:provider+':'+nativeId,nativeId,provider,title:name,nativeName:null,preferences:undefined,identity:undefined,spawnedBy:null,nativeSignal:null,desktopConversation:undefined,lastInteractionAt:null,lastActivityAt:null};
  workspace.sessions.push(s);return s;
 };
 const actor=(sessionId:string):WorkActor=>({kind:'agent',sessionId,ref:'synthetic-call'});
 const start=(s:AgentSession,role:WorkRole='implementer',ticket=1,reviews?:string)=>work.mutate({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:'example/board#'+ticket,role,...(reviews?{reviews}:{})},actor(s.id),workspace.tickets[ticket-1]).assignment;
 const declare=(a:WorkAssignment,state:'working'|'waiting-agent'|'blocked'|'idle',extra:Record<string,unknown>={},who=actor(a.sessionId))=>work.mutate({action:'declare',requestId:randomUUID(),assignmentId:a.id,expectedRevision:work.get(a.id).revision,state,...extra},who).assignment;
 const end=(a:WorkAssignment)=>work.mutate({action:'end',requestId:randomUUID(),assignmentId:a.id,expectedRevision:work.get(a.id).revision},actor(a.sessionId)).assignment;
 const observe=(s:AgentSession,state:'working'|'idle'='working',since='2026-11-02T11:59:00.000Z')=>observations.push({sessionId:s.id,state,since,evidence:{source:'Board-owned native turn',ref:s.id,observedAt:'2026-11-02T11:59:55.000Z'},expiresAt:'2026-11-02T12:10:00.000Z',reason:null});
 const input=():RelationsInput=>({work:projectWork(workspace,work.list(),observations,NOW),sessions:workspace.sessions,requests:workspace.inputRequests??[],waits:work.waitHistory()});
 const build=()=>buildRelations(input(),NOW);
 return {db,work,workspace,add,start,declare,end,observe,actor,input,build,time:(v:string)=>{at=v;},close:()=>db.close()};
}
function question(s:AgentSession,a?:WorkAssignment,extra:Partial<InputRequest>={}):InputRequest{
 return {id:randomUUID(),assignmentId:a?.id??null,ticketId:a?.ticketId??null,revision:1,contentHash:'synthetic-hash',document:null,follows:null,origin:'board-tool',kind:'question',asker:{sessionId:s.id,attribution:'confirmed-transcript'},text:'Choose the retry limit',context:null,options:[],allowText:true,askedAt:'2026-11-02T10:15:00.000Z',evidence:{source:'Synthetic card',ref:'synthetic-call',observedAt:START},closed:null,answer:null,waitingClient:null,routes:[],...extra};
}
const answer=(at='2026-11-02T11:00:00.000Z'):NonNullable<InputRequest['answer']>=>({requestId:randomUUID(),text:'Use three attempts',route:'native-only',deliveredTo:'synthetic',savedAt:at,receiptId:null,collected:null,uncertain:true,revision:1,contentHash:'synthetic-hash',choice:null,step:null,code:null,rendered:'Use three attempts',delivery:{requestId:randomUUID(),target:'synthetic',state:'uncertain',transport:'native-chat',receiptId:null,code:'SYNTHETIC',updatedAt:at}});
const runOf=(result:ReturnType<typeof buildRelations>,id:string)=>result.agents.flatMap(a=>a.runs).find(r=>r.id===id)!;

test('review edges distinguish explicit targets from overlap and ignore non-overlapping or unrelated runs',()=>{
 const f=fixture();try{
  const implementer=f.start(f.add('Implementer'));
  f.time('2026-11-02T10:10:00.000Z');
  const explicit=f.start(f.add('Recorded reviewer','codex'),'reviewer',1,implementer.id),inferred=f.start(f.add('Unspecified reviewer','codex'),'reviewer');
  const other=f.start(f.add('Other ticket reviewer','codex'),'reviewer',2);
  let result=f.build(),edges=result.edges.filter(e=>e.kind==='reviews');
  assert.equal(edges.length,2);
  assert.equal(edges.find(e=>e.runId===explicit.id)?.evidence,'recorded');
  assert.equal(edges.find(e=>e.runId===explicit.id)?.targetRunId,implementer.id);
  assert.equal(edges.find(e=>e.runId===inferred.id)?.evidence,'inferred');
  assert.ok(!edges.some(e=>e.runId===other.id));
  f.time('2026-11-02T10:20:00.000Z');f.end(implementer);
  f.time('2026-11-02T10:30:00.000Z');const later=f.start(f.add('Later reviewer','codex'),'reviewer');
  result=f.build();assert.ok(!result.edges.some(e=>e.kind==='reviews'&&e.runId===later.id));
  assert.throws(()=>f.start(f.add('Wrong target reviewer','codex'),'reviewer',2,implementer.id),/WORK_REVIEW_TARGET/);
  assert.throws(()=>f.start(f.add('Wrong role'),'implementer',1,implementer.id),/WORK_REVIEW_ROLE/);
 }finally{f.close();}
});

test('wait history appends, closes on renew, clears on work and closes on end without rewriting earlier declarations',()=>{
 const f=fixture();try{
  const s=f.add('Worker'),target=f.add('Target'),a=f.start(s);
  f.time('2026-11-02T10:05:00.000Z');f.declare(a,'waiting-agent',{waitingOn:{sessionId:target.id},reason:'Needs the schema'});
  const first=f.work.waitHistory()[0];assert.equal(first.endedAt,null);
  f.time('2026-11-02T10:15:00.000Z');f.declare(a,'blocked',{reason:'Waits for CI'});
  let history=f.work.waitHistory();assert.equal(history.length,2);assert.deepEqual(history[0],{...first,endedAt:'2026-11-02T10:15:00.000Z'});
  f.time('2026-11-02T10:20:00.000Z');f.declare(a,'working');
  assert.equal(f.work.waitHistory()[1].endedAt,'2026-11-02T10:20:00.000Z');
  f.time('2026-11-02T10:25:00.000Z');f.declare(a,'blocked',{reason:'Waits for review'});
  f.time('2026-11-02T10:30:00.000Z');f.end(a);
  history=f.work.waitHistory();assert.equal(history.length,3);assert.equal(history[2].endedAt,'2026-11-02T10:30:00.000Z');
  const result=f.build(),run=runOf(result,a.id);assert.equal(run.waits.length,3);assert.ok(run.waits.every(w=>!w.open));assert.equal(result.chains.length,0);
  new WorkStore(f.db);assert.deepEqual(f.work.waitHistory(),history,'Opening the store neither backfills nor modifies history');
 }finally{f.close();}
});

test('wait history follows idempotency, rollback and atomic assignment switches',()=>{
 const f=fixture();try{
  const s=f.add('Worker'),a=f.start(s),raw={action:'declare',requestId:randomUUID(),assignmentId:a.id,expectedRevision:1,state:'blocked',reason:'Needs a resource'};
  f.work.mutate(raw,f.actor(s.id));f.work.mutate(raw,f.actor(s.id));assert.equal(f.work.waitHistory().length,1);
  assert.throws(()=>f.work.mutate({...raw,requestId:randomUUID(),expectedRevision:1},f.actor(s.id)),/WORK_STALE_REVISION/);
  assert.equal(f.work.waitHistory()[0].endedAt,null);
  f.time('2026-11-02T10:30:00.000Z');
  const switchInput={action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:'example/board#2',replaces:{assignmentId:a.id,expectedRevision:2}};
  const switched=f.work.mutate(switchInput,f.actor(s.id),f.workspace.tickets[1]);
  assert.equal(switched.endedAssignment?.endReason,'switched');assert.equal(f.work.waitHistory()[0].endedAt,'2026-11-02T10:30:00.000Z');
  const old=f.work.waitHistory()[0];
  f.db.exec("CREATE TRIGGER synthetic_fail_wait BEFORE INSERT ON work_wait_declarations BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
  assert.throws(()=>f.declare(switched.assignment,'blocked',{reason:'New wait'}),/synthetic failure/);
  assert.equal(f.work.get(switched.assignment.id).revision,1);assert.deepEqual(f.work.waitHistory(),[old]);
 }finally{f.close();}
});

test('legacy waits remain a read projection and expire after six hours unless declared by the human',()=>{
 const f=fixture();try{
  f.time('2026-11-01T20:00:00.000Z');
  const s=f.add('Old worker'),a=f.start(s);f.declare(a,'blocked',{reason:'Resource unavailable'});
  const human=f.start(f.add('Human-declared wait'));f.declare(human,'blocked',{reason:'Needs Owner'}, {kind:'human',sessionId:null,ref:'Synthetic human action'});
  f.db.exec('DELETE FROM work_wait_declarations');
  const result=f.build(),wait=runOf(result,a.id).waits[0];
  assert.equal(wait.open,false);assert.equal(wait.endedAt,'2026-11-02T02:00:00.000Z');
  assert.equal(runOf(result,human.id).waits[0].open,true);assert.equal(f.work.waitHistory().length,0);
 }finally{f.close();}
});

test('an out-of-band answer followed by session activity is not a wait and changes no delivery record',()=>{
 const f=fixture();try{
  const s=f.add('Question author'),a=f.start(s),q=question(s,a,{answer:answer()});f.workspace.inputRequests=[q];
  s.lastInteractionAt={at:'2026-11-02T11:30:00.000Z',source:'Synthetic transcript'};f.observe(s);
  const before=JSON.stringify(q),result=f.build(),card=result.questions[0];
  assert.equal(card.resumedAfterAnswer,true);assert.equal(card.waiting,false);assert.equal(card.wait?.open,false);
  assert.equal(result.chains.length,0);assert.equal(result.agents.find(a=>a.id===s.id)?.state,'working');
  assert.equal(JSON.stringify(q),before);assert.equal(q.answer?.collected,null);assert.equal(q.answer?.delivery?.state,'uncertain');
  assert.ok(result.edges.filter(e=>e.kind==='waits-on').every(e=>e.endedAt!==null));
 }finally{f.close();}
});

test('open blockers attach to the asking run; participation, withdrawn and system cards do not block it',()=>{
 const f=fixture();try{
  const s=f.add('Author'),a=f.start(s),other=f.add('System'),blocker=question(s,a);
  const participation=question(s,a,{document:{schema:'board.question/1',format:'open',purpose:'practice',title:'Predict a retry',ask:'What happens next?',accepts:{text:true}}});
  const withdrawn=question(s,a,{closed:{by:'source-cancelled',at:'2026-11-02T11:00:00.000Z'}});
  const system=question(other,a,{system:{kind:'work-inactivity',assignmentId:a.id,sessionId:s.id}});
  f.workspace.inputRequests=[blocker,participation,withdrawn,system];
  const result=f.build();assert.equal(result.questions.find(q=>q.id===blocker.id)?.waiting,true);
  assert.equal(result.questions.find(q=>q.id===participation.id)?.waiting,false);
  assert.equal(result.questions.find(q=>q.id===withdrawn.id)?.wait,null);
  assert.equal(result.questions.find(q=>q.id===system.id)?.runId,null);
  assert.deepEqual(runOf(result,a.id).waits.map(w=>w.questionId),[blocker.id]);
  assert.equal(result.chains[0].action?.id,blocker.id);assert.equal(result.chains[0].weight,1);
 }finally{f.close();}
});

test('chains count direct and transitive waiting runs once and identify a working blocker',()=>{
 const f=fixture();try{
  const a=f.start(f.add('A')),b=f.start(f.add('B'),'implementer',2),cs=f.add('C'),c=f.start(cs,'implementer',3),d=f.start(f.add('D'));
  f.declare(a,'waiting-agent',{waitingOn:{sessionId:b.sessionId,assignmentId:b.id}});
  f.declare(b,'waiting-agent',{waitingOn:{sessionId:c.sessionId,assignmentId:c.id}});
  f.declare(d,'waiting-agent',{waitingOn:{sessionId:c.sessionId,assignmentId:c.id}});f.observe(cs);
  const eSession=f.add('E'),e=f.start(eSession),g=f.start(f.add('G'));
  const q=question(eSession,e);f.workspace.inputRequests=[q];f.declare(g,'waiting-agent',{waitingOn:{sessionId:eSession.id,assignmentId:e.id}});
  const result=f.build(),[first,second]=result.chains;
  assert.equal(first.blocker.id,'s:'+cs.id);assert.equal(first.weight,3);assert.deepEqual(new Set(first.runIds),new Set([a.id,b.id,d.id]));
  assert.equal(first.state,'working');assert.equal(first.label,'Not stuck: it is working');assert.equal(first.action?.id,cs.id);
  assert.equal(second.weight,2);assert.equal(second.blocker.id,'q:'+q.id);assert.equal(second.action?.kind,'answer');
  assert.equal(result.chains.length,2);
  assert.equal(runOf(result,c.id).state,'working');
 }finally{f.close();}
});

test('an ended target closes its wait, and cycles do not recurse or double-count runs',()=>{
 const f=fixture();try{
  const a=f.start(f.add('A')),b=f.start(f.add('B'));f.declare(a,'waiting-agent',{waitingOn:{sessionId:b.sessionId,assignmentId:b.id}});
  f.time('2026-11-02T11:00:00.000Z');f.end(b);
  let result=f.build();assert.equal(runOf(result,a.id).waits[0].endedAt,'2026-11-02T11:00:00.000Z');assert.equal(result.chains.length,0);
  const c=f.start(f.add('C')),d=f.start(f.add('D')),e=f.start(f.add('E'));
  f.declare(c,'waiting-agent',{waitingOn:{sessionId:d.sessionId,assignmentId:d.id}});
  f.declare(d,'waiting-agent',{waitingOn:{sessionId:c.sessionId,assignmentId:c.id}});
  f.declare(e,'waiting-agent',{waitingOn:{sessionId:c.sessionId,assignmentId:c.id}});
  result=f.build();assert.equal(result.chains.length,1);assert.equal(result.chains[0].state,'cycle');assert.equal(result.chains[0].weight,3);
 }finally{f.close();}
});

test('models come from timestamped transcript or launch evidence, never from names or current settings',()=>{
 const f=fixture();try{
  const s=f.add('Opus 5.5 and gpt-6-astra'),a=f.start(s),input=f.input();
  const rows=transcriptModelRecords(s.id,'claude',[{type:'assistant',timestamp:'2026-11-02T11:00:00.000Z',message:{model:'claude-sonnet-5-5'}},{type:'user',timestamp:START,message:{model:'wrong-model'}}]);
  assert.equal(rows.length,1);
  input.models=rows;let result=buildRelations(input,NOW);assert.equal(runOf(result,a.id).model,'claude-sonnet-5-5');assert.equal(runOf(result,a.id).modelSource,'transcript');
  input.models=[{sessionId:s.id,at:'2026-11-02T09:00:00.000Z',model:'wrong-earlier-model',source:'transcript'}];
  assert.equal(runOf(buildRelations(input,NOW),a.id).model,null);
  const personal={role:'tutor',nativeId:s.nativeId!,model:'claude-fable-5-1',runs:[{id:'personal-with-receipt',nativeId:s.nativeId!,startedAt:START,finishedAt:'2026-11-02T11:00:00.000Z',status:'completed',execution:{model:'claude-opus-5-5',reportedModel:null}},{id:'personal-legacy',nativeId:s.nativeId!,startedAt:START,finishedAt:'2026-11-02T11:00:00.000Z',status:'completed'}]} as unknown as PersonalAgentSnapshot;
  input.models=[];input.personal=[personal];result=buildRelations(input,NOW);
  assert.equal(runOf(result,'personal-with-receipt').model,'claude-opus-5-5');assert.equal(runOf(result,'personal-with-receipt').modelSource,'launch-receipt');
  assert.equal(runOf(result,'personal-legacy').model,null);
  const codex=transcriptModelRecords('codex:synthetic','codex',[{type:'turn_context',timestamp:START,payload:{model:'gpt-6.1-sol'}},{type:'event_msg',timestamp:'2026-11-02T10:30:00.000Z',payload:{type:'model_reroute',to_model:'gpt-6-astra'}}]);
  assert.deepEqual(codex.map(r=>r.model),['gpt-6.1-sol','gpt-6-astra']);
 }finally{f.close();}
});

test('private-topic and private catalogue text is masked across all API display fields',()=>{
 const f=fixture();try{
  const s=f.add("zephyr synthetic session"),a=f.start(s);f.workspace.tickets[0].title="zephyr meeting zephyr";
  f.declare(a,'blocked',{reason:"Waiting for the zephyr introduction"});
  f.workspace.inputRequests=[question(s,a,{text:"zephyr privée: choose the next step"})];
  f.time('2026-11-02T11:00:00.000Z');
  f.work.mutate({action:'end',requestId:randomUUID(),assignmentId:a.id,expectedRevision:f.work.get(a.id).revision,result:{summary:"zephyr preparation for a zephyr plan"}},f.actor(s.id));
  const input=f.input();input.privateNames=['Synthetic sealed plan'];
  input.workflows={workflows:[{id:'routine',title:'Synthetic sealed plan',purpose:"zephyr review",status:'waiting',trigger:"zephyr update",lastRunAt:null,reason:"zephyr plan",stepIds:['step'],runs:[],where:['board'],routineId:null}],steps:[{id:'step',title:"Prepare the zephyr",actor:'agent:tutor',model:null,status:'waiting',reason:"zephyr",lastRunAt:null}]} as unknown as WorkflowGraph;
  const result=buildRelations(input,NOW),serialized=JSON.stringify(result);
  assert.equal(result.agents[0].name,PRIVATE_RELATION_TEXT);assert.equal(result.tickets[0].title,PRIVATE_RELATION_TEXT);
  assert.equal(result.questions[0].title,PRIVATE_RELATION_TEXT);assert.equal(result.routines[0].title,PRIVATE_RELATION_TEXT);
  assert.doesNotMatch(serialized,/zephyr|zephyr|zephyr|zephyr|zephyr preparation|Synthetic sealed plan|zephyr plan/i);
  assert.equal(relationText('Plixmo appointment'),PRIVATE_RELATION_TEXT);assert.equal(relationText("Review zephyr"),PRIVATE_RELATION_TEXT);assert.equal(relationText('Normal engineering task'),'Normal engineering task');
 }finally{f.close();}
});

test('buildRelations is deterministic and does not mutate deeply frozen source objects',()=>{
 const f=fixture();try{
  const p=f.add('Coordinator'),c=f.add('Worker');c.spawnedBy={parentSessionId:p.id,parentNativeId:p.nativeId!,childRef:c.nativeId!,address:'conversation',source:'Claude Desktop spawnedFrom'};
  f.start(p,'coordinator');const a=f.start(c);f.declare(a,'blocked',{reason:'Waiting for CI'});
  const input=f.input(),before=JSON.stringify(input),freeze=(v:any)=>{if(v&&typeof v==='object'&&!Object.isFrozen(v)){Object.values(v).forEach(freeze);Object.freeze(v);}};freeze(input);
  const result=buildRelations(input,NOW);assert.deepEqual(buildRelations(input,NOW),result);assert.equal(JSON.stringify(input),before);
  assert.ok(result.edges.some(e=>e.kind==='spawned'&&e.from==='s:'+p.id&&e.to==='s:'+c.id&&e.evidence==='recorded'));
  assert.equal(runOf(result,a.id).groupId,p.id);
 }finally{f.close();}
});

test('the supplied clock expires native activity and declarations even when the source snapshot is older',()=>{
 const f=fixture();try{
  f.time('2026-11-02T07:00:00.000Z');
  const wait=f.start(f.add('Waiting worker'));f.declare(wait,'blocked',{reason:'Resource unavailable'});
  const live=f.add('Working worker'),working=f.start(live);f.observe(live);
  const input=f.input(),result=buildRelations(input,'2026-11-02T14:00:00.000Z');
  assert.equal(runOf(result,wait.id).waits[0].endedAt,'2026-11-02T13:00:00.000Z');
  assert.equal(runOf(result,wait.id).state,'unknown');assert.equal(runOf(result,working.id).state,'unknown');
  assert.equal(result.chains.length,0);
 }finally{f.close();}
});

test('private titles in identifiers become opaque and graph endpoints still join',()=>{
 const f=fixture();try{
  f.workspace.tickets[0].id="local:zephyr-private-title";
  const s=f.add('Worker'),a=f.start(s);f.declare(a,'blocked',{reason:'Resource unavailable'});
  f.workspace.inputRequests=[question(s,a,{id:"zephyr-private-card"})];
  const result=f.build(),ticket=result.tickets[0],run=runOf(result,a.id),edge=result.edges.find(e=>e.kind==='works-on')!;
  assert.match(ticket.id,/^private:[a-f0-9]{24}$/);assert.equal(run.ticketId,ticket.id);assert.equal(edge.to,'t:'+ticket.id);
  assert.equal(run.waits.find(w=>w.source==='question')?.questionId,result.questions[0].id);
  assert.ok(result.chains.every(c=>c.action===null));assert.doesNotMatch(JSON.stringify(result),/zephyr-private-(title|card)/);
 }finally{f.close();}
});

test('bounded native model metadata reads only exact catalogued synthetic transcripts',async()=>{
 const home=await mkdtemp(join(tmpdir(),'relations-model-')),id=randomUUID(),path=join(home,'.claude/projects/synthetic');
 try{
  await mkdir(path,{recursive:true});await writeFile(join(path,id+'.jsonl'),[
   {type:'user',sessionId:id,cwd:home,timestamp:START,message:{role:'user',content:'Synthetic task'}},
   {type:'assistant',sessionId:id,cwd:home,timestamp:'2026-11-02T11:00:00.000Z',message:{role:'assistant',model:'claude-sonnet-5-5',content:[]}},
  ].map(r=>JSON.stringify(r)).join('\n')+'\n');
  const native=new NativeSessions({home,dataDir:home,port:1,demo:false,config:{sessionRoots:[home]}},{read:async()=>({records:[],sources:[]})} as unknown as LocalPresence);
  await native.list();const models=await native.modelRecords(['claude:'+id,'claude:'+randomUUID()]);
  assert.ok(models.length>0);assert.ok(models.every(m=>m.sessionId==='claude:'+id&&m.model==='claude-sonnet-5-5'));
  assert.doesNotMatch(JSON.stringify(models),/Synthetic task|cwd|content/);
 }finally{await rm(home,{recursive:true,force:true});}
});

test('GET /api/relations loads the existing sources and observer mode stays read-only',async()=>{
 const f=fixture();try{
  const s=f.add('API author'),a=f.start(s);f.workspace.inputRequests=[question(s,a)];
  f.db.exec('CREATE TABLE usage_events(session_id TEXT,at TEXT,model TEXT)');
  f.db.prepare('INSERT INTO usage_events VALUES(?,?,?)').run(s.id,'2026-11-02T11:00:00.000Z','claude-sonnet-5-5');
  const calls:string[]=[],service={
   runtime:{port:1,demo:true},store:{db:f.db},work:f.work,workSnapshot:async()=>{calls.push('work');return f.input().work;},
   snapshot:async(refresh:boolean,readOnly:boolean)=>{assert.equal(refresh,false);assert.equal(readOnly,true);calls.push('workspace');return f.workspace;},
   workflowGraph:{get:async()=>{calls.push('workflows');return {workflows:[],steps:[]};}},
   attention:{list:()=>{calls.push('questions');return f.workspace.inputRequests;}},personalAgents:{all:()=>{calls.push('personal');return [];}},
   native:{modelRecords:async(ids:string[])=>{assert.deepEqual(ids,[s.id]);return [];}},pages:{list:()=>[]},artifacts:{list:()=>[]},catalogueFacts:{list:()=>new Map()},
  } as unknown as BoardService;
  const expected=await loadRelations(service,NOW);assert.equal(runOf(expected,a.id).model,'claude-sonnet-5-5');
  assert.deepEqual(new Set(calls),new Set(['work','workspace','workflows','questions','personal']));calls.length=0;
  const app=createApi(service),before=f.db.prepare('SELECT total_changes() n').get();
  for(const cookie of ['', 'mb_observer=1']){
   const response=await app.request('http://127.0.0.1:1/api/relations',{headers:{cookie}});
   assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
   const body=await response.json();assert.deepEqual(Object.keys(body),['now','agents','tickets','questions','edges','chains','routines']);
  }
  assert.deepEqual(f.db.prepare('SELECT total_changes() n').get(),before);
  const denied=await app.request('http://127.0.0.1:1/api/work/assignments',{method:'POST',headers:{cookie:'mb_observer=1','content-type':'application/json'},body:'{}'});
  assert.equal(denied.status,403);assert.equal((await denied.json()).code,'OBSERVER_READ_ONLY');
  assert.equal((await app.request('http://example.com/api/relations')).status,403);
 }finally{f.close();}
});

test('a short private title is masked as a whole word and does not over-mask longer words',async()=>{
  const {relationText,PRIVATE_RELATION_TEXT}=await import('../server/relations-privacy');
  assert.equal(relationText('Helios',['Helios']),PRIVATE_RELATION_TEXT);
  assert.equal(relationText('Draft for helios today',['Helios']),PRIVATE_RELATION_TEXT);
  assert.notEqual(relationText('Heliosphere notes',['Helios']),PRIVATE_RELATION_TEXT);
  assert.equal(relationText('A (b)',['(b)']),PRIVATE_RELATION_TEXT);
});

test('a resumed session keeps its earlier mission and question when the earlier session is no longer loaded',()=>{
 const f=fixture();try{
  const a=f.add('Earlier session'),mission=f.start(a);
  f.workspace.inputRequests=[question(a,mission)];
  const b=f.add('Resumed session');
  b.desktopConversation={id:'conversation',currentSessionId:b.id,previousSessionIds:[a.id],source:'Claude Desktop'};
  f.workspace.sessions=f.workspace.sessions.filter(s=>s.id!==a.id);
  const result=f.build();
  assert.deepEqual(result.agents.map(x=>x.id),[b.id]);
  assert.equal(result.questions[0].runId,mission.id);
  assert.ok(result.chains.length>=1);
 }finally{f.close();}
});

test('a wait answered after ten seconds ends at the answer, for the wait and its waits-on edge',()=>{
 const f=fixture();try{
  const s=f.add('Quick asker'),a=f.start(s);
  f.workspace.inputRequests=[{...question(s,a),askedAt:'2026-11-02T10:15:00.000Z',answer:answer('2026-11-02T10:15:10.000Z')}];
  const result=buildRelations(f.input(),'2026-11-02T10:16:00.000Z'),q=result.questions[0];
  assert.equal(q.wait?.endedAt,'2026-11-02T10:15:10.000Z');
  for(const e of result.edges.filter(e=>e.kind==='waits-on'&&e.to.endsWith(q.id)))assert.equal(e.endedAt,'2026-11-02T10:15:10.000Z');
  assert.ok(!JSON.stringify(result).includes('10:17:00'));
 }finally{f.close();}
});
