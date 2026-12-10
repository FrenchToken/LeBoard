import test from 'node:test';
import assert from 'node:assert/strict';
import {WorkReconciler} from '../server/work-reconciler';
import {TicketSync,STATUS_MARKER} from '../server/work-ticket-sync';
import {projectWork} from '../server/work-projection';
import {reconcileFixture,RECONCILE_PR} from './work-reconcile-fixture';
import type {Ticket,TicketMove} from '../shared/contracts';
import type {WorkRuntimeObservation} from '../shared/work';
import {WORK_IDLE_ALERT_MS} from '../server/work-reconcile-rules';
import {AttentionStore} from '../server/attention';
import {QuestionAnswers} from '../server/question-answers';
import {randomUUID} from 'node:crypto';

function fixture(){
 const f=reconcileFixture();f.snapshot.inputSources=[];
 let beforeFacts=()=>{},beforeMove=()=>{},lost=false,reads=0,runtime:WorkRuntimeObservation[]=[];const writes:string[]=[],comments:string[]=[];
 const observe=async()=>({snapshot:f.snapshot,work:projectWork({...f.snapshot,inputRequests:f.attention.list()},f.work.list(),runtime,f.now())});
 const move=async(id:string,input:any,guard:(ticket:Ticket)=>boolean):Promise<TicketMove>=>{
  beforeMove();if(!guard(f.ticket))return {ticket:f.ticket,outcome:'conflict-before-write',observedStatus:'En cours',writtenAt:null,readAt:f.now(),message:'Work changed.'};
  writes.push(input.to);if(lost)throw Error('Lost reply');f.ticket.projects![0].status=input.to;
  return {ticket:f.ticket,outcome:'confirmed',observedStatus:input.to,writtenAt:f.now(),readAt:f.now(),message:'Confirmed.'};
 };
 const deps={observe,prs:async()=>{reads++;beforeFacts();return f.facts();},move,project:{owner:'example',number:4},changed:()=>{}};
 const reconciler=new WorkReconciler(f.work,f.attention,deps,f.now);
 const sync=new TicketSync(f.db,observe,id=>f.work.deliveries(id),(id,input)=>move(id,input,()=>true),{
  statusComment:async(_r,_n,_m,body)=>{comments.push(body);return 42;},findStatusComment:async()=>42,prComment:async()=>43,
  prState:async()=>({state:'merged',mergedAt:f.now(),base:'main'}),
 },f.now,{owner:'example',number:4},'http://127.0.0.1/inbox',()=>reconciler.moves());
 return {...f,reconciler,sync,deps,writes,comments,setRuntime:(v:WorkRuntimeObservation[])=>{runtime=v;},reads:()=>reads,beforeFacts:(fn:()=>void)=>{beforeFacts=fn;},beforeMove:(fn:()=>void)=>{beforeMove=fn;},lose:()=>{lost=true;}};
}
test('merge catch-up uses the ticket repository coverage while another repository is offline',async()=>{
 for(const stale of [false,true]){
  const f=fixture();try{
   f.snapshot.stale=true;
   f.snapshot.repositories=[
    {repository:'other/offline',url:'https://github.com/other/offline',stale:true,complete:false,projectsComplete:false,total:1,warning:'Unavailable',fetchedAt:f.now(),syncedAt:null},
    {repository:f.ticket.repository!,url:'https://github.com/'+f.ticket.repository,stale,complete:!stale,projectsComplete:!stale,total:1,warning:null,fetchedAt:f.now(),syncedAt:f.now()},
   ];
   await f.reconciler.sync();assert.equal(f.writes.length,stale?0:1);
  }finally{f.db.close();}
 }
});

test('a manual merge catches up only En cours and publishes the existing status comment with explicit inference',async()=>{
 const f=fixture();try{
  f.ticket.issueState='closed';await f.reconciler.sync();await f.sync.sync();
  assert.deepEqual(f.writes,['À valider']);assert.equal(f.work.deliveries().length,0);
  assert.ok(f.comments[0].startsWith(STATUS_MARKER));assert.ok(f.comments[0].includes('inferred from merged PR '+RECONCILE_PR));
  await f.reconciler.sync();await f.sync.sync();assert.equal(f.writes.length,1);assert.equal(f.comments.length,1);
 }finally{f.db.close();}
});
test('merge catch-up never leaves Backlog, Todo, À valider or Terminé and does not write another project',async()=>{
 const f=fixture();try{
  for(const status of ['Backlog','Todo','À valider','Terminé']){f.ticket.projects![0].status=status;await f.reconciler.sync();}
  f.ticket.projects![0].status='En cours';f.snapshot.projects![0].url='https://github.com/orgs/example/projects/99';await f.reconciler.sync();
  assert.equal(f.reads(),0);assert.deepEqual(f.writes,[]);assert.deepEqual(f.reconciler.moves(),[]);
 }finally{f.db.close();}
});
test('partial delivery and blocking cards prevent catch-up before a claim, even when a card arrives during the GitHub read',async()=>{
 const f=fixture();try{
  const a=f.start(),b=f.start();f.end(a,'completed',[RECONCILE_PR]);f.end(b,'cancelled');await f.reconciler.sync();assert.equal(f.reads(),0);
 }finally{f.db.close();}
 const g=fixture();try{
  g.beforeFacts(()=>{g.card();});await g.reconciler.sync();assert.deepEqual(g.writes,[]);assert.deepEqual(g.reconciler.moves(),[]);
 }finally{g.db.close();}
});
test('local assignments and fresh ticket expectations are rechecked at the write boundary',async()=>{
 for(const change of ['assignment','expected-pr']){const f=fixture();try{
  f.beforeMove(()=>{if(change==='assignment')f.start();else f.ticket.body='Expected PR: https://github.com/example/repo/pull/92';});
  await f.reconciler.sync();assert.deepEqual(f.writes,[]);assert.equal(f.reconciler.moves()[0].result!.outcome,'conflict-before-write');
 }finally{f.db.close();}}
});
test('a lost merge-move receipt survives restart and a second reconciler never resends the move',async()=>{
 const f=fixture();try{
  f.lose();await f.reconciler.sync();assert.equal(f.reconciler.moves()[0].result!.outcome,'uncertain');
  const restarted=new WorkReconciler(f.work,f.attention,f.deps,f.now);await restarted.sync();await f.reconciler.sync();
  assert.equal(f.writes.length,1);assert.equal(restarted.moves().length,1);
  await f.sync.sync();assert.match(f.comments[0],/uncertain, not resent/);
 }finally{f.db.close();}
});
test('stale snapshots and failed GitHub reads cannot reserve or perform a move',async()=>{
 const f=fixture();try{
  f.snapshot.stale=true;await f.reconciler.sync();assert.equal(f.reads(),0);
  f.snapshot.stale=false;f.beforeFacts(()=>{throw Error('Offline');});await f.reconciler.sync();
  assert.deepEqual(f.reconciler.moves(),[]);assert.deepEqual(f.writes,[]);
 }finally{f.db.close();}
});

test('the reconciler runs without browser reads and shutdown absorbs a failed pending observation',async()=>{
 const f=fixture();try{
  await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Headless reconciliation timed out')),1000);f.deps.changed=()=>{clearTimeout(timer);resolve();};f.reconciler.start();});
  assert.deepEqual(f.writes,['À valider']);await f.reconciler.shutdown();
  let reject!: (reason:Error)=>void;const pending=new Promise<never>((_resolve,r)=>{reject=r;});
  const broken=new WorkReconciler(f.work,f.attention,{...f.deps,observe:()=>pending},f.now);
  const running=broken.sync();const stopped=broken.shutdown();reject(Error('Source ended during shutdown'));
  await assert.rejects(running);await stopped;
 }finally{f.reconciler.stop();f.db.close();}
});

test('an idle or stopped agent asks Owner nothing, changes nothing, and an old card closes',async()=>{
 const f=fixture();try{
  const a=f.declare(f.start(),'blocked'),before=structuredClone(a);
  f.setRuntime([f.observation(a,'idle',a.createdAt)]);f.advance(WORK_IDLE_ALERT_MS+1);f.setRuntime([f.observation(a,'idle',a.createdAt)]);await f.reconciler.sync();
  f.snapshot.sessions=[f.session(a,'stopped')];await f.reconciler.sync();
  assert.equal(f.attention.list().length,0);assert.deepEqual(f.work.get(a.id),before);assert.equal(f.reconciler.observations().length,1);
  const old=f.attention.askSystemInTransaction({requestId:randomUUID(),owner:'board:work-reconciler',ref:a.id,system:{kind:'work-inactivity',assignmentId:a.id,sessionId:a.sessionId},document:{schema:'board.question/1',format:'choose',purpose:'decision',activityContext:'work',context:[{type:'text',md:'Old card.'}],accepts:{text:true},title:'Close or keep this ticket?',ask:'Close or keep?',why:'Old card.',options:[{id:'close',label:'Close',consequence:'c'},{id:'keep',label:'Keep',consequence:'k'}]} as any,observedAt:f.now()});
  await f.reconciler.sync();assert.ok(f.attention.get(old.id).closed);
 }finally{f.db.close();}
});

test('a manual merge on the La Régie project catches up In progress → To validate',async()=>{
 const f=fixture();try{
  f.snapshot.projects=[{id:'PVT_one',title:'La Régie',number:4,url:'https://github.com/users/example/projects/4',statuses:['Backlog','To do','In progress','To validate','Done'],available:true}];
  f.ticket.projects![0].status='In progress';f.ticket.issueState='closed';
  await f.reconciler.sync();
  assert.deepEqual(f.writes,['To validate']);
  assert.equal(f.reconciler.moves()[0].from,'In progress');assert.equal(f.reconciler.moves()[0].to,'To validate');
 }finally{f.db.close();}
});
