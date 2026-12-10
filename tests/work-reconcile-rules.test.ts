import test from 'node:test';
import assert from 'node:assert/strict';
import {closesTicket,expectedTicketPrs,mergeEligibility,inactivityObservation,WORK_IDLE_ALERT_MS} from '../server/work-reconcile-rules';
import {projectWork} from '../server/work-projection';
import {reconcileFixture,RECONCILE_PR} from './work-reconcile-fixture';

test('closing evidence requires closing syntax or a current GitHub link, never a branch or a generic mention',()=>{
 const f=reconcileFixture();try{
  for(const body of ['Closes #7','FIXES: example/repo#7','Resolved https://github.com/example/repo/issues/7'])assert.equal(closesTicket(body,'example/repo',f.ticket),true,body);
  for(const body of ['Related to #7','feature/fixes-7','Closes #70','`Closes #7`','<!-- Fixes #7 -->','<!-- Fixes #7','```text\nFixes #7\n```','```text\nFixes #7','> Closes #7'])assert.equal(closesTicket(body,'example/repo',f.ticket),false,body);
  assert.equal(closesTicket('Fixes #7','other/repo',f.ticket),false);
  const facts=f.facts();facts.prs[0].closingEvidence=null;assert.equal(mergeEligibility(f.ticket,[],[],facts,f.now()).prUrl,null);
  facts.prs[0].closingEvidence='github-linked';assert.equal(mergeEligibility(f.ticket,[],[],facts,f.now()).prUrl,RECONCILE_PR);
 }finally{f.db.close();}
});
test('partial delivery: merged A and cancelled B remain En cours; even idle or coordinator assignments block catch-up',()=>{
 const f=reconcileFixture();try{
  const a=f.start(),b=f.start();f.end(a,'completed',[RECONCILE_PR]);const idle=f.declare(b,'idle');
  assert.match(mergeEligibility(f.ticket,f.work.list(),[],f.facts(),f.now()).blockers.join(','),/active-assignment/);
  assert.match(mergeEligibility(f.ticket,[{...idle,role:'coordinator'}],[],f.facts(),f.now()).blockers.join(','),/active-assignment/);
  f.end(idle,'cancelled');assert.match(mergeEligibility(f.ticket,f.work.list(),[],f.facts(),f.now()).blockers.join(','),/incomplete-assignment/);
  assert.equal(f.ticket.projects![0].status,'En cours');
 }finally{f.db.close();}
});
test('open, hidden and inferred-closed decisions block, while a nonblocking practice card does not',()=>{
 const f=reconcileFixture();try{
  const decision=f.card();assert.equal(mergeEligibility(f.ticket,[],[decision],f.facts(),f.now()).prUrl,null);
  decision.disposition={deletedAt:f.now(),refusedAt:null,reason:null};assert.equal(mergeEligibility(f.ticket,[],[decision],f.facts(),f.now()).prUrl,null);
  decision.closed={at:f.now(),by:'source-resolved',inferred:true};assert.equal(mergeEligibility(f.ticket,[],[decision],f.facts(),f.now()).prUrl,null);
  assert.equal(mergeEligibility(f.ticket,[],[f.card('practice')],f.facts(),f.now()).prUrl,RECONCILE_PR);
 }finally{f.db.close();}
});
test('manual merges use the same expected-PR and complete-read gates, including closed GitHub issues',()=>{
 const f=reconcileFixture();try{
  const other='https://github.com/example/repo/pull/92';f.ticket.body=`Expected PRs: ${RECONCILE_PR}, ${other}`;f.ticket.issueState='closed';
  assert.deepEqual(expectedTicketPrs(f.ticket,[]),[RECONCILE_PR,other]);
  assert.deepEqual(expectedTicketPrs({...f.ticket,body:'Expected:\n```\n'+other+'\n```'},[]),[other]);
  const facts=f.facts();assert.equal(mergeEligibility(f.ticket,[],[],facts,f.now()).prUrl,null);
  facts.prs.push({url:other,state:'open',mergedAt:null,closingEvidence:null});assert.equal(mergeEligibility(f.ticket,[],[],facts,f.now()).prUrl,null);
  facts.prs[1].state='merged';facts.prs[1].mergedAt=f.now();assert.equal(mergeEligibility(f.ticket,[],[],facts,f.now()).prUrl,RECONCILE_PR);
  facts.complete=false;assert.equal(mergeEligibility(f.ticket,[],[],facts,f.now()).prUrl,null);
 }finally{f.db.close();}
});
test('blocked or waiting-agent, then over two hours idle, then activity preserves the explicit declaration',()=>{
 for(const state of ['blocked','waiting-agent'] as const){const f=reconcileFixture();try{
  const a=f.declare(f.start(),state),saved=structuredClone(a);
  let observed=inactivityObservation(a,undefined,f.observation(a,'idle',f.now()),undefined,f.now());
  f.advance(WORK_IDLE_ALERT_MS);observed=inactivityObservation(a,undefined,f.observation(a,'idle',a.createdAt),observed,f.now());
  f.advance(1);observed=inactivityObservation(a,undefined,f.observation(a,'idle',a.createdAt),observed,f.now());
  observed=inactivityObservation(a,undefined,f.observation(a,'working',f.now()),observed,f.now());assert.equal(observed.state,'working');
  assert.deepEqual(f.work.get(a.id),saved);const view=projectWork(f.snapshot,f.work.list(),[f.observation(a,'working')],f.now()).tickets[0].agents[0];assert.equal(view.status,'working','the card shows what it does now');assert.equal(view.retiredDeclaration?.declaration.state,state);
 }finally{f.db.close();}}
});
test('missing or stale sessions are unknown; fresh stopped sessions alert; unobserved gaps reset an unproven idle window',()=>{
 const f=reconcileFixture();try{
  const a=f.start(),stale=f.observation(a,'idle',f.now());f.advance(WORK_IDLE_ALERT_MS+1);
  assert.notEqual(inactivityObservation(a,undefined,stale,undefined,f.now()).state,'idle');
  const ended=inactivityObservation(a,f.session(a,'stopped'),undefined,undefined,f.now());assert.equal(ended.state,'ended');
  const idle=inactivityObservation(a,undefined,f.observation(a,'idle'),undefined,f.now());f.advance(WORK_IDLE_ALERT_MS+1);
  const resumed=inactivityObservation(a,undefined,f.observation(a,'idle'),idle,f.now());assert.equal(resumed.since,f.now());
 }finally{f.db.close();}
});
