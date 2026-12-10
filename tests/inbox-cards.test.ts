import test from 'node:test';
import assert from 'node:assert/strict';
import { coursePractice, inboxScope, workGroup, readGroupFold, writeGroupFold } from '../src/lib/inboxCards';
import { readInboxFilters, writeInboxFilters } from '../src/lib/attention';
import type { InputRequest } from '../shared/attention';
const card = (doc: object, extra: object = {}) => ({ kind:'question', text:'Synthetic question', document:doc, ...extra }) as InputRequest;
test('course questions stay in Practice; a real ticket keeps learning with work', () => {
  const course = card({ purpose:'practice', activityContext:'study' });
  assert.equal(coursePractice(course), true);
  assert.equal(inboxScope(course, false, 'all'), false);
  assert.equal(inboxScope(course, true, 'all'), true);
  const work = card({ purpose:'practice', ticket:{ ticket:'sample/repo#10', mode:'understand', stakes:'participation' } });
  assert.equal(coursePractice(work), false);
  assert.equal(workGroup(work), 'learning');
  assert.equal(inboxScope(work, false, 'learning'), true);
});
test('Practice has its own Answered view and work filters round-trip', () => {
  const filters = readInboxFilters('?group=practice&tab=answered');
  assert.equal(readInboxFilters(writeInboxFilters(filters)).group, 'practice');
  assert.equal(readInboxFilters(writeInboxFilters(filters)).tab, 'answered');
  assert.equal(readInboxFilters(writeInboxFilters(readInboxFilters('?focus=blocks'))).focus, 'blocks');
});
test('group folds survive without browser storage and stay separate by surface', () => {
  writeGroupFold(false, 'learning', true);
  assert.equal(readGroupFold(false, 'learning'), true);
  assert.equal(readGroupFold(true, 'learning'), false);
});

test('Undo cancels dispatch and restores the card before any network request', async () => {
  const { randomUUID } = await import('node:crypto');
  const { BoardStore } = await import('../server/store');
  const { AttentionStore } = await import('../server/attention');
  const { submitAnswer, undoInboxSend, visibleRequests, attemptOf } = await import('../src/lib/attention');
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  const q=store.ask({sessionId:'claude:synthetic',parent:'synthetic',toolUseId:'synthetic',attribution:'confirmed-transcript'},{requestId:randomUUID(),question:'Save this review?'});
  const real=globalThis.fetch; let calls=0;
  globalThis.fetch=async()=>{calls++;throw Error('No request should leave.');};
  try {
    const pending=submitAnswer(q,{text:'Save the review.'},'tool-response',{away:true,undoMs:4000});
    assert.equal(attemptOf(q.id)?.phase,'undo'); assert.equal(visibleRequests([q]).length,0);
    assert.equal(undoInboxSend(q.id),true); assert.equal(await pending,null);
    assert.equal(calls,0); assert.equal(visibleRequests([q]).length,1);
    assert.equal(store.get(q.id).answer,null);
    assert.equal(undoInboxSend(q.id),false);
  } finally {globalThis.fetch=real;db.close();}
});

test('clarification retries and revisions preserve identity and mark the changed content', async () => {
  const { randomUUID } = await import('node:crypto');
  const { BoardStore } = await import('../server/store');
  const { AttentionStore } = await import('../server/attention');
  const { decisionFixture } = await import('../scripts/e2e/inbox-card-fixture');
  const db=new BoardStore(':memory:'), store=new AttentionStore(db.db);
  const caller={sessionId:'claude:synthetic',parent:'synthetic',toolUseId:'synthetic',attribution:'confirmed-transcript' as const};
  try {
    const q=store.ask(caller,{requestId:randomUUID(),document:decisionFixture});
    const input={requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,text:'Show the retry.'};
    store.requestClarification(q.id,input); store.requestClarification(q.id,input);
    assert.equal(store.get(q.id).clarifications?.length,1);
    assert.throws(()=>store.requestClarification(q.id,{...input,text:'Different bytes.'}),/ANSWER_CONFLICT/);
    store.clarificationDelivery(q.id,input.requestId);
    const changed=structuredClone(decisionFixture); changed.decision!.lenses[0].cells[0].blocks=[{type:'text',text:'Retry the same draft safely.'}];
    assert.throws(()=>store.revise(q.id,{...caller,sessionId:'claude:other'},1,changed),/QUESTION_OWNER/);
    const revised=store.revise(q.id,caller,1,changed);
    assert.equal(revised.id,q.id); assert.equal(revised.asker.sessionId,caller.sessionId);
    assert.equal(revised.clarifications?.[0].state,'clarified');
    assert.deepEqual(revised.clarifications?.[0].changed,['lens:how']);
    assert.equal(store.revisions(q.id).length,2); assert.equal(revised.answer,null);
    assert.throws(()=>store.requestClarification(q.id,{...input,requestId:randomUUID()}),/STALE_QUESTION/);
  } finally {db.close();}
});

test('clarification HTTP writes require the local human and dispatch once to the exact asker', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { randomUUID } = await import('node:crypto');
  const { BoardStore } = await import('../server/store');
  const { BoardService } = await import('../server/service');
  const { createApi } = await import('../server/app');
  const home=mkdtempSync(join(tmpdir(),'inbox-clarify-')),db=new BoardStore(':memory:');
  const service=new BoardService({home,dataDir:home,port:49771,config:{sessionRoots:[]},demo:false},db);
  const app=createApi(service),calls:{id:string;raw:any}[]=[];
  service.nativeChat.dispatch=async(id,raw)=>{calls.push({id,raw});return {requestId:(raw as {requestId:string}).requestId,outcome:'accepted'};};
  try {
    const q=service.attention.ask({sessionId:'claude:synthetic-owner',parent:'synthetic-owner',toolUseId:'synthetic',attribution:'confirmed-transcript'},{requestId:randomUUID(),question:'Where should this review go?'});
    const body=JSON.stringify({requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,text:'Show the queue.'});
    const path=`/api/requests/${encodeURIComponent(q.id)}/clarify`,headers={'content-type':'application/json',Origin:'http://127.0.0.1:49771','x-master-board-action':'local'};
    assert.equal((await app.request(path,{method:'POST',body})).status,403);
    assert.equal((await app.request(path+'?observer=1',{method:'POST',headers:{...headers,cookie:'mb_observer=1'},body})).status,403);
    assert.equal((await app.request(path,{method:'POST',headers,body})).status,200);
    assert.equal((await app.request(path,{method:'POST',headers,body})).status,200);
    assert.equal(calls.length,1);assert.equal(calls[0].id,q.asker.sessionId);assert.match(calls[0].raw.text,/board_revise_question/);
    assert.equal(service.attention.get(q.id).answer,null);
    assert.equal(service.attention.get(q.id).clarifications?.at(-1)?.state,'clarifying');
    service.nativeChat.dispatch=async(_id,raw)=>({requestId:(raw as {requestId:string}).requestId,outcome:'uncertain'});
    const uncertain=JSON.stringify({...JSON.parse(body),requestId:randomUUID(),text:'Show the uncertain path.'});
    assert.equal((await app.request(path,{method:'POST',headers,body:uncertain})).status,409);
    assert.equal(service.attention.get(q.id).clarifications?.at(-1)?.state,'failed');
    assert.equal(service.attention.get(q.id).answer,null);
  } finally {service.inputDelivery.stop();service.workDelivery.stop();await service.questionAnswers.shutdown();db.close();rmSync(home,{recursive:true,force:true});}
});
