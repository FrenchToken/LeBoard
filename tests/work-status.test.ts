import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkStore} from '../server/work-store';
import {WorkStatusSync} from '../server/work-status';
import {projectWork} from '../server/work-projection';
import {demoSnapshot} from '../server/demo';
import {BoardStore} from '../server/store';
import {BoardService} from '../server/service';
import {createApi} from '../server/app';
import type {TicketMove} from '../shared/contracts';
import type {WorkAssignment,WorkRuntimeObservation} from '../shared/work';

const at='2026-10-27T10:00:00.000Z',actor={kind:'human' as const,sessionId:null,ref:'Local Board action'};
function fixture(){
 const db=new DatabaseSync(':memory:'),work=new WorkStore(db,()=>at),snapshot=demoSnapshot();let now=at;
 const ticket={...snapshot.tickets[0],id:'github:synthetic',source:'github' as const,issueState:'open' as const,projects:[{projectId:'PVT_one',itemId:'ITEM_one',status:'Backlog'}]};
 snapshot.tickets=[ticket];snapshot.sessions=[];snapshot.inputRequests=[];snapshot.threads=[];snapshot.stale=false;
 snapshot.projects=[{id:'PVT_one',title:'Synthetic project',number:4,url:'https://github.com/orgs/example/projects/4',statuses:['Backlog','Todo','En cours','À valider','Terminé'],available:true}];
 snapshot.repositoryCoverage={complete:true,projectsComplete:true,total:1,warning:null};
 const runtime:WorkRuntimeObservation[]=[],calls:{id:string;input:any}[]=[];
 const observe=async()=>({snapshot,work:projectWork(snapshot,work.list(),runtime,at)});
 let outcome:TicketMove['outcome']='confirmed',throwWrite=false;
 const move=async(id:string,input:any):Promise<TicketMove>=>{
  calls.push({id,input});if(throwWrite)throw Error('Lost receipt');
  if(outcome==='confirmed')ticket.projects.find(p=>p.projectId===input.projectId)!.status=input.to;
  return {outcome,ticket,observedStatus:ticket.projects.find(p=>p.projectId===input.projectId)!.status,writtenAt:outcome==='confirmed'?now:null,readAt:now,message:'Synthetic receipt'};
 };
 const current=(id:string)=>{try{return work.get(id);}catch{return null;}};
 const create=(read=observe,write=move)=>new WorkStatusSync(db,read,write,current,()=>now);
 const start=(declared=true)=>{
  let a=work.mutate({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,sessionId:'codex:'+randomUUID(),ticket:ticket.id},actor,ticket).assignment;
  if(declared)a=work.mutate({action:'declare',requestId:randomUUID(),assignmentId:a.id,expectedRevision:a.revision,state:'working'},actor).assignment;
  return a;
 };
 return {db,work,snapshot,ticket,runtime,calls,observe,move,create,start,sync:create(),setOutcome:(v:TicketMove['outcome'])=>{outcome=v;},loseReceipt:()=>{throwWrite=true;},setNow:(v:string)=>{now=v;}};
}

test('activation moves use the ticket repository coverage while another repository is offline',async()=>{
 for(const stale of [false,true]){
  const f=fixture();try{
   f.snapshot.stale=true;
   f.snapshot.repositories=[
    {repository:'other/offline',url:'https://github.com/other/offline',stale:true,complete:false,projectsComplete:false,total:1,warning:'Unavailable',fetchedAt:at,syncedAt:null},
    {repository:f.ticket.repository!,url:'https://github.com/'+f.ticket.repository,stale,complete:!stale,projectsComplete:!stale,total:1,warning:null,fetchedAt:at,syncedAt:at},
   ];
   f.start();await f.sync.sync();assert.equal(f.calls.length,stale?0:1);
  }finally{f.db.close();}
 }
});

test('declared work coalesces into one project move with exact assignment provenance',async()=>{
 const f=fixture();try{
  const first=f.start(),second=f.start();await f.sync.sync();await f.sync.sync();
  assert.equal(f.calls.length,1);assert.equal(f.ticket.projects[0].status,'En cours');
  const [receipt]=f.sync.list();assert.equal(receipt.state,'finished');assert.equal(receipt.result?.outcome,'confirmed');
  assert.deepEqual(new Set(receipt.triggers.map(t=>t.assignmentId)),new Set([first.id,second.id]));
  assert.ok(receipt.triggers.every(t=>t.kind==='declared'&&t.evidence.ref===actor.ref));
  assert.equal(f.calls[0].input.expectedFrom,'Backlog');assert.equal(f.calls[0].input.projectId,'PVT_one');
  f.ticket.projects[0].status='Backlog';await f.create().sync();assert.equal(f.calls.length,1,'Restart and a manual reversal do not replay old work');
  f.start();await f.sync.sync();assert.equal(f.calls.length,2,'A new assignment can start new work');
 }finally{f.db.close();}
});

test('only a current working observation or an explicit declaration triggers; presence and active assignment alone do not',async()=>{
 const f=fixture();try{
  const a=f.start(false);await f.sync.sync();assert.equal(f.calls.length,0);
  f.runtime.push({sessionId:a.sessionId,state:'working',since:at,evidence:{source:'Board-owned native turn',ref:'turn-1',observedAt:at},expiresAt:'2026-10-27T10:00:30.000Z',reason:null});
  await f.sync.sync();assert.equal(f.calls.length,1);assert.equal(f.sync.list()[0].triggers[0].kind,'observed');
 }finally{f.db.close();}
});

test('Todo moves forward; review and done columns are preserved, including after a later manual reset',async()=>{
 const f=fixture();try{
  f.ticket.projects[0].status='Todo';f.ticket.projects.push({projectId:'PVT_two',itemId:'ITEM_two',status:'À valider'});
  f.snapshot.projects!.push({...f.snapshot.projects![0],id:'PVT_two'});f.start();await f.sync.sync();
  assert.equal(f.calls.length,1);assert.equal(f.ticket.projects[1].status,'À valider');
  assert.equal(f.sync.list().find(r=>r.projectId==='PVT_two')?.state,'skipped');
  f.ticket.projects[1].status='Backlog';await f.sync.sync();assert.equal(f.calls.length,1);
 }finally{f.db.close();}
});

test('closed issues, stale sources, missing target options and unavailable projects cannot write',async()=>{
 const f=fixture();try{
  f.start();
  f.snapshot.stale=true;await f.sync.sync();f.snapshot.stale=false;
  f.snapshot.repositoryCoverage!.projectsComplete=false;await f.sync.sync();f.snapshot.repositoryCoverage!.projectsComplete=true;
  f.ticket.issueState='closed' as 'open';await f.sync.sync();f.ticket.issueState='open';
  f.snapshot.projects![0].available=false;await f.sync.sync();f.snapshot.projects![0].available=true;
  f.snapshot.projects![0].statuses=['Backlog'];await f.sync.sync();f.snapshot.projects![0].statuses.push('En cours');
  assert.equal(f.calls.length,0);assert.equal(f.sync.list().length,0);
  await f.sync.sync();assert.equal(f.calls.length,1,'Source recovery can establish the first safe write');
 }finally{f.db.close();}
});

test('uncertain, failed and conflicting moves remain inspectable and never resend automatically',async()=>{
 for(const outcome of ['uncertain','failed','conflict-before-write','changed-after-write'] as const){
  const f=fixture();try{f.start();f.setOutcome(outcome);await f.sync.sync();await f.create().sync();assert.equal(f.calls.length,1);assert.equal(f.sync.list()[0].result?.outcome,outcome);}finally{f.db.close();}
 }
 const f=fixture();try{f.start();f.loseReceipt();await f.sync.sync();await f.create().sync();assert.equal(f.calls.length,1);assert.equal(f.sync.list()[0].result?.outcome,'uncertain');}finally{f.db.close();}
});

test('two sync instances cannot send the same activation while its first write is pending',async()=>{
 const f=fixture();let release!:()=>void;const blocked=new Promise<void>(resolve=>{release=resolve;});
 try{
  f.start();let claimed!:()=>void;const entered=new Promise<void>(resolve=>{claimed=resolve;});
  const first=f.create(f.observe,async(id,input)=>{claimed();await blocked;return f.move(id,input);}).sync();
  await entered;assert.equal(f.sync.list()[0].state,'claimed');
  await f.create().sync();assert.equal(f.calls.length,0);release();await first;assert.equal(f.calls.length,1);
 }finally{release();f.db.close();}
});

test('the server scheduler moves active work without a browser read',async()=>{
 const f=fixture();let sync:WorkStatusSync|undefined;
 try{
  f.start();let moved!:()=>void;const ready=new Promise<void>(resolve=>{moved=resolve;});
  sync=f.create(f.observe,async(id,input)=>{const result=await f.move(id,input);moved();return result;});
  const deadline=setTimeout(()=>moved(),1000);
  sync.start();await ready;sync.stop();clearTimeout(deadline);
  assert.equal(f.calls.length,1,'The scheduler must write before any explicit sync call');
  await sync.sync();assert.equal(sync.list()[0].result?.outcome,'confirmed');
 }finally{sync?.stop();f.db.close();}
});

test('ended or changed assignments and observations that expire while queued cannot move a ticket',async()=>{
 for(const changed of ['ended','revision','expired'] as const){
  const f=fixture();try{
   const a=f.start(changed!=='expired');
   f.runtime.push({sessionId:a.sessionId,state:'working',since:at,evidence:{source:'Board-owned native turn',ref:'turn',observedAt:at},expiresAt:'2026-10-27T10:00:30.000Z',reason:null});
   const frozen=await f.observe();
   if(changed==='ended')f.work.mutate({action:'end',assignmentId:a.id,expectedRevision:a.revision,requestId:randomUUID()},actor);
   if(changed==='revision')f.work.mutate({action:'declare',assignmentId:a.id,expectedRevision:a.revision,requestId:randomUUID(),state:'idle'},actor);
   if(changed==='expired')f.setNow('2026-10-27T10:00:31.000Z');
   await f.create(async()=>frozen).sync();assert.equal(f.calls.length,0);assert.equal(f.sync.list().length,0);
  }finally{f.db.close();}
 }
});

test('service uses the existing idempotent ticket move path and exposes its receipt through the read-only API',async()=>{
 const root=mkdtempSync(join(tmpdir(),'work-status-service-')),db=new BoardStore(':memory:');
 const service=new BoardService({home:root,dataDir:root,port:47831,demo:false,config:{sessionRoots:[]}},db),snapshot=demoSnapshot();
 snapshot.sessions=[];snapshot.inputRequests=[];snapshot.tickets=[{...snapshot.tickets[0],id:'github:issue',source:'github',issueState:'open',projects:[{projectId:'PVT_test',itemId:'ITEM_test',status:'Todo'}]}];
 snapshot.projects=[{id:'PVT_test',number:4,title:'Test',url:'https://github.com/orgs/example/projects/4',statuses:['Backlog','Todo','En cours'],available:true}];
 service.snapshot=async()=>snapshot;let writes=0;
 service.github.move=async(id,to,from,projectId)=>{writes++;assert.deepEqual([id,to,from,projectId],['github:issue','En cours','Todo','PVT_test']);return {outcome:'confirmed',ticket:null,observedStatus:to,writtenAt:at,readAt:at,message:'Existing path'};};
 try{
  let a=service.work.mutate({action:'start',ticket:'github:issue',sessionId:'codex:'+randomUUID(),requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0},actor,snapshot.tickets[0]).assignment;
  a=service.work.mutate({action:'declare',state:'working',assignmentId:a.id,expectedRevision:a.revision,requestId:randomUUID()},actor).assignment;
  await service.workStatus.sync();const [receipt]=service.workStatus.list();
  await service.moveTicket('github:issue',{to:'En cours',expectedFrom:'Todo',projectId:'PVT_test',requestId:receipt.requestId});assert.equal(writes,1);
  const response=await createApi(service).request('/api/work/status-moves');assert.equal(response.status,200);
  assert.equal((await response.json() as any).moves[0].triggers[0].assignmentId,a.id);
  assert.equal((await service.workSnapshot()).tickets[0].statusMoves?.[0].requestId,receipt.requestId);assert.equal(writes,1,'GET work projections do not write');
 }finally{service.workStatus.stop();service.workDelivery.stop();service.inputDelivery.stop();db.close();rmSync(root,{recursive:true,force:true});}
});
