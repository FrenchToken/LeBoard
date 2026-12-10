import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {WorkStore,resolveWorkTicket} from '../server/work-store';
import {WorkDelivery} from '../server/work-delivery';
import {AttentionStore,AttentionError,type Caller} from '../server/attention';
import type {Ticket} from '../shared/contracts';
import type {WorkActor} from '../shared/work';

const session='codex:11111111-1111-4111-8111-111111111111',other='codex:22222222-2222-4222-8222-222222222222';
const actor:WorkActor={kind:'agent',sessionId:session,ref:'native-call'};
const ticket=(n:number,repository='org/repo'):Ticket=>({id:`github:issue-${repository}-${n}`,externalId:null,number:n,title:`Task ${n}`,body:'',status:'Open',source:'github',url:`https://github.com/${repository}/issues/${n}`,repository,labels:[],assignees:[],updatedAt:null,threadIds:[],aliases:[`github:project-${repository}-${n}`]});
const start=(n:number)=>({action:'start' as const,requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:`org/repo#${n}`});

test('switching A to B is atomic, revision checked, and an old finish never closes B',()=>{
 const db=new DatabaseSync(':memory:'),store=new WorkStore(db),a=start(1),b=start(2);
 try{
  const first=store.mutate(a,actor,ticket(1));assert.equal(first.assignment.declaration,null);
  assert.throws(()=>store.mutate(b,actor,ticket(2)),/WORK_ACTIVE_ASSIGNMENT_CONFLICT/);
  const input={...b,replaces:{assignmentId:a.assignmentId,expectedRevision:1}},second=store.mutate(input,actor,ticket(2));
  assert.equal(store.active(session)?.id,b.assignmentId);assert.equal(second.endedAssignment?.endReason,'switched');
  assert.equal(second.endedAssignment?.nextAssignmentId,b.assignmentId);
  assert.deepEqual(store.mutate(input,{...actor,ref:'retried-call'},ticket(2)),second);
  assert.throws(()=>store.mutate({action:'end',requestId:randomUUID(),assignmentId:a.assignmentId,expectedRevision:1},actor),/WORK_STALE_REVISION/);
  assert.equal(store.active(session)?.id,b.assignmentId);
  assert.throws(()=>store.mutate({...input,ticket:'org/repo#3'},actor,ticket(3)),/WORK_REQUEST_CONFLICT/);
 }finally{db.close();}
});

test('a question on B preserves the A assignment; only a matching active assignment is captured',()=>{
 const db=new DatabaseSync(':memory:'),work=new WorkStore(db),attention=new AttentionStore(db,undefined,(id,ref)=>work.questionLink(id,ref));
 const caller:Caller={sessionId:session,parent:session.slice(6),toolUseId:'ask',attribution:'confirmed-transcript'};
 const doc=(reference:string)=>({schema:'board.question/1',format:'open',purpose:'practice',activityContext:'work',title:'Trace the retry',ask:'Why does the retried operation keep the same identity?',accepts:{text:true},ticket:{mode:'understand',subject:'retry',ticket:reference,goal:'Retry safely',answerUse:'Choose the regression case',competence:'core:agent-loop'}});
 try{
  const a=work.mutate(start(1),actor,ticket(1)).assignment;
  const b=attention.ask(caller,{requestId:randomUUID(),document:doc('org/repo#2')});assert.equal(b.assignmentId,null);assert.equal(work.list().length,1);assert.equal(work.active(session)?.id,a.id);
  const same=attention.ask(caller,{requestId:randomUUID(),document:doc('org/repo#1')});assert.equal(same.assignmentId,a.id);
  const changed=attention.revise(same.id,caller,1,doc('org/repo#2'),true);assert.equal(changed.assignmentId,null);
  work.mutate({action:'end',requestId:randomUUID(),assignmentId:a.id,expectedRevision:1},actor);
  assert.equal(attention.ask(caller,{requestId:randomUUID(),document:doc('org/repo#1')}).assignmentId,null);
 }finally{db.close();}
});

test('ownership, explicit wait targets, and blocker reasons are checked before mutation',()=>{
 const db=new DatabaseSync(':memory:'),work=new WorkStore(db);
 try{
  assert.throws(()=>work.mutate({...start(1),sessionId:other},actor,ticket(1)),/WORK_OWNER/);
  const a=work.mutate({...start(1),sessionId:other},{kind:'human',sessionId:null,ref:'UI'},ticket(1)).assignment;
  assert.throws(()=>work.mutate({action:'end',requestId:randomUUID(),assignmentId:a.id,expectedRevision:1},actor),/WORK_OWNER/);
  const own=work.mutate(start(2),actor,ticket(2)).assignment;
  const declaration={action:'declare',assignmentId:own.id,requestId:randomUUID(),expectedRevision:1,state:'blocked'};
  assert.throws(()=>work.mutate(declaration,actor));
  assert.throws(()=>work.mutate({...declaration,state:'waiting-agent',waitingOn:{sessionId:session}},actor),/WORK_SELF_WAIT/);
  const waiting=work.mutate({...declaration,state:'waiting-agent',waitingOn:{sessionId:other,assignmentId:a.id}},actor).assignment;
  assert.equal(waiting.declaration?.waitingOn?.assignmentId,a.id);
  assert.equal(work.mutate({...declaration,requestId:randomUUID(),expectedRevision:2,state:'working'},actor).assignment.declaration?.waitingOn,null);
 }finally{db.close();}
});

test('ticket normalization resolves project aliases and refuses ambiguous short repository references',()=>{
 const a=ticket(1),b=ticket(1,'another/repo');
 assert.equal(resolveWorkTicket(a.aliases![0],[a,b]).id,a.id);assert.equal(resolveWorkTicket(a.url!,[a,b]).id,a.id);
 assert.throws(()=>resolveWorkTicket('repo#1',[a,b]),/WORK_TICKET_AMBIGUOUS/);
 assert.throws(()=>resolveWorkTicket('#1',[a,b]),/WORK_TICKET_NOT_FOUND/);
 assert.throws(()=>resolveWorkTicket(a.id.toUpperCase(),[a,b]),/WORK_TICKET_NOT_FOUND/);
});

test('a delayed caller proof creates no assignment until verified and survives a delivery restart',async()=>{
 const db=new DatabaseSync(':memory:'),work=new WorkStore(db),identity={provider:'codex' as const,parentSessionId:session.slice(6),toolUseId:'call'},input=start(1);
 let proved=false,clock=0;
 const confirm=async()=>{if(!proved)throw new AttentionError('UNCONFIRMED_CALLER',409);return {sessionId:session,parent:identity.parentSessionId,toolUseId:'call',attribution:'confirmed-transcript' as const};};
 const apply=async(caller:Caller,raw:unknown)=>work.mutate(raw,{kind:'agent',sessionId:caller.sessionId,ref:caller.toolUseId},ticket(1));
 const free=()=>{},delivery=new WorkDelivery(db,'/synthetic',apply,confirm,()=>clock,false);
 try{
  const pending=await delivery.submit(identity,input,free);assert.equal(pending.status,'verifying');assert.equal(work.list().length,0);delivery.stop();
  const resumed=new WorkDelivery(db,'/synthetic',apply,confirm,()=>clock,false);proved=true;await resumed.verify();
  const receipt=await resumed.receipt(identity,input.requestId,pending.token,free);assert.equal(receipt.status,'applied');assert.equal(work.list().length,1);
  await assert.rejects(resumed.receipt(identity,input.requestId,'wrong',free),/WORK_RECEIPT_TOKEN/);
  await assert.rejects(resumed.submit({...identity,parentSessionId:other.slice(6)},input,free),/WORK_OWNER/);
  assert.equal((await resumed.submit(identity,input,free)).status,'applied');assert.equal(work.list().length,1);
  proved=false;const expired=await resumed.submit({...identity,toolUseId:'next'}, {...start(2)},free);clock=120001;await resumed.verify();
  assert.equal((await resumed.receipt({...identity,toolUseId:'next'},expired.requestId,expired.token,free)).status,'failed');assert.equal(work.list().length,1);resumed.stop();
 }finally{delivery.stop();db.close();}
});
test('a declaration stored without its declarer recovers it from the event that made it',()=>{
 let at='2026-10-28T18:00:00.000Z';const db=new DatabaseSync(':memory:'),store=new WorkStore(db,()=>at),a=start(1);
 try{
  store.mutate(a,actor,ticket(1));
  store.mutate({action:'declare',requestId:randomUUID(),assignmentId:a.assignmentId,expectedRevision:1,state:'blocked',reason:'Own blocker'},actor);
  at='2026-10-28T18:40:00.000Z';
  const human:WorkActor={kind:'human',sessionId:null,ref:'Local Board action'};
  store.mutate({action:'declare',requestId:randomUUID(),assignmentId:a.assignmentId,expectedRevision:2,state:'waiting-agent',waitingOn:{sessionId:other}},human);
  assert.deepEqual(store.get(a.assignmentId).declaration?.declaredBy,{kind:'human',sessionId:null});
  const legacy=store.get(a.assignmentId);delete legacy.declaration!.declaredBy;
  db.prepare('UPDATE work_assignments SET payload=? WHERE id=?').run(JSON.stringify(legacy),a.assignmentId);
  assert.equal(store.get(a.assignmentId).declaration?.declaredBy,undefined);
  const reopened=new WorkStore(db,()=>at).get(a.assignmentId);
  assert.deepEqual(reopened.declaration?.declaredBy,{kind:'human',sessionId:null});assert.equal(reopened.revision,3);
  assert.deepEqual({...reopened,declaration:{...reopened.declaration,declaredBy:undefined}},{...legacy,declaration:{...legacy.declaration,declaredBy:undefined}});
 }finally{db.close();}
});
