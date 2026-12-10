import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { InputCredential, type Caller } from '../server/attention';
import { createApi } from '../server/app';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import type { InputRequest } from '../shared/attention';
import { HOOK_TAIL_BYTES, offerMarker } from '../server/in-turn-offers';
import { QuestionAnswers } from '../server/question-answers';

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'fresh-answers-')), store = new BoardStore(':memory:');
  const runtime = { home, dataDir: join(home, 'data'), demo: true, port: 47919, config: { sessionRoots: [] } };
  const service = new BoardService(runtime, store), credential = new InputCredential({ ...runtime, demo: false });
  let time = Date.now();(service.questionAnswers as any).deps.now = () => time;
  credential.initialize();
  service.inputCredential.authenticate = token => credential.authenticate(token);
  service.questionAnswers.notify = () => {};
  service.personalAgentAnswers.notify = () => {};
  const token = JSON.parse(readFileSync(credential.file, 'utf8')).token, api = createApi(service);
  const sessionId = randomUUID(), project = join(home, '.claude/projects/synthetic');
  mkdirSync(project, { recursive: true });
  const transcript = (id = sessionId) => {
    const path = join(project, `${id}.jsonl`);writeFileSync(path, '{}\n');return path;
  };
  const transcriptPath = transcript();
  const caller: Caller = { sessionId: `claude:${sessionId}`, parent: sessionId, toolUseId: 'synthetic', attribution: 'confirmed-transcript' };
  const ask = (who = caller) => service.attention.ask(who, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Synthetic setting', ask: 'Which setting should be used?', accepts: { text: true },
  } });
  const answer = (q: InputRequest, text = 'Use the synthetic setting.') => service.attention.answer(q.id, {
    requestId: randomUUID(), revision: q.revision, contentHash: q.contentHash, route: 'tool-response', text,
  });
  const queue = (q: InputRequest, sendId = q.answer!.requestId) => {
    const delivery = service.questionAnswers.read(q.id)!;
    store.db.prepare('UPDATE question_answer_deliveries SET payload=? WHERE question_id=?').run(JSON.stringify({
      ...delivery, sendId, state: 'queued', transport: 'native-chat', receiptId: sendId,
    }), q.id);
    const row = store.db.prepare('SELECT payload FROM native_chat_bindings WHERE id=?').get(caller.sessionId) as {payload:string} | undefined;
    const prior = row ? JSON.parse(row.payload).queue : [];
    store.db.prepare('INSERT OR REPLACE INTO native_chat_bindings VALUES(?,?)').run(caller.sessionId, JSON.stringify({
      activated: true, settings: null, handoff: null, queueHold: 'NATIVE_TURN_RUNNING', queue: [...prior, { requestId: sendId, text: 'Synthetic queued copy' }],
    }));
  };
  const queued = () => JSON.parse((store.db.prepare('SELECT payload FROM native_chat_bindings WHERE id=?').get(caller.sessionId) as { payload: string }).payload).queue;
  const post = (body: object = {}, headers: Record<string, string> = {}) => api.request('http://127.0.0.1:47919/input-api/answers/fresh', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers },
    body: JSON.stringify({ provider: 'claude', sessionId, transcriptPath, ...body }),
  });
  const ack = (offerIds: string[], body: object = {}, headers: Record<string,string> = {}) => api.request('http://127.0.0.1:47919/input-api/answers/ack', {
    method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...headers},
    body:JSON.stringify({sessionId,transcriptPath,offerIds,...body}),
  });
  const proof = (offerIds: string[]) => appendFileSync(transcriptPath, JSON.stringify({type:'attachment',attachment:{
    type:'hook_additional_context',hookEvent:'PostToolUse',content:offerIds.map(offerMarker).join('\n'),
  }})+'\n');
  const close = async () => {
    service.inputDelivery.stop();service.workDelivery.stop();await service.questionAnswers.shutdown();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(),
      service.companion.shutdown(), service.coordination.shutdown(), service.continuations.shutdown(), service.nativeChat.shutdown()]);
    store.close();rmSync(home, { recursive: true, force: true });
  };
  return { home, store, service, caller, api, post, ack, proof, ask, answer, queue, queued, transcript, transcriptPath, sessionId, project,
    credential:credential.file,token,advance:(ms:number)=>{time+=ms;},close };
}

/** Execute the real hook against the in-process API through stdlib transport pipes. No listening port is needed. */
function runHook(f: ReturnType<typeof fixture>, delayAfterOffer = 0) {
  return new Promise<{code:number|null;stdout:string;stderr:string;calls:string[]}>((done,reject) => {
    const program = [
      'import io, json, os, runpy, sys, urllib.request',
      'requests = os.fdopen(3, "w")',
      'responses = os.fdopen(4, "r")',
      'def send(self, request, timeout=None):',
      '    requests.write(json.dumps({"url":request.full_url,"body":json.loads(request.data),"auth":request.get_header("Authorization")}) + "\\n")',
      '    requests.flush()',
      '    return io.BytesIO(responses.readline().encode())',
      'urllib.request.OpenerDirector.open = send',
      'runpy.run_path(sys.argv[1], run_name="__main__")',
    ].join('\n');
    const child = spawn('python3',['-c',program,resolve('scripts/hooks/board-answers.py')],{
      env:{...process.env,MASTER_BOARD_INPUT_TOOL:f.credential,PYTHONDONTWRITEBYTECODE:'1'},stdio:['pipe','pipe','pipe','pipe','pipe'],
    });
    let stdout='',stderr='',buffer='';const calls:string[]=[],timers=new Set<ReturnType<typeof setTimeout>>();
    const responses=child.stdio[4] as Writable;responses.on('error',()=>{});
    child.stdout!.on('data',data=>{stdout+=data;});child.stderr!.on('data',data=>{stderr+=data;});
    (child.stdio[3] as Readable).on('data',data=>{
      buffer+=data;let end:number;
      while((end=buffer.indexOf('\n'))>=0){
        const request=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);calls.push(new URL(request.url).pathname);
        void Promise.resolve(f.api.request(request.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:request.auth},body:JSON.stringify(request.body)}))
          .then(async response=>{
            assert.equal(response.status,200);const result=await response.text();
            if(delayAfterOffer&&request.url.endsWith('/fresh')){
              const timer=setTimeout(()=>{timers.delete(timer);responses.write(result+'\n');},delayAfterOffer);timers.add(timer);
            }else responses.write(result+'\n');
          }).catch(reject);
      }
    });
    child.once('error',reject);child.once('close',code=>{for(const timer of timers)clearTimeout(timer);done({code,stdout,stderr,calls});});
    child.stdin!.end(JSON.stringify({hook_event_name:'PostToolUse',session_id:f.sessionId,transcript_path:f.transcriptPath}));
  });
}

test('fresh offers once; only a hook transcript attachment collects and withdraws the retry copy', async () => {
  const f = fixture();
  try {
    const q = f.answer(f.ask());f.queue(q, randomUUID());
    const response = await f.post();assert.equal(response.status, 200);assert.equal(response.headers.get('cache-control'), 'no-store');
    const result = await response.json();
    const {offerId,...item}=result.answers[0];assert.match(offerId,/^[a-f0-9-]{36}$/);
    assert.deepEqual([item], [{ kind:'answer', questionId: q.id, revision: 1, title: q.document!.title, ask: q.document!.ask,
      answer: q.answer!.rendered, receiptId: q.answer!.requestId }]);
    assert.match(result.context, /^Owner answered your La Régie card while you worked\./);
    for (const text of [q.document!.ask, q.answer!.rendered, q.id, q.answer!.requestId]) assert.ok(result.context.includes(text));
    assert.match(result.context, /Settle it with board_mailbox settle when you have acted on it\./);
    assert.ok(result.context.includes(offerMarker(offerId)));
    assert.equal(f.service.attention.get(q.id).answer!.collected,null);assert.equal(f.queued().length,1);
    assert.equal(f.service.questionAnswers.read(q.id)!.code,'ANSWER_OFFERED_IN_TURN');
    assert.equal(f.service.questionAnswers.read(q.id)!.offer!.sessionId,f.sessionId);
    f.service.nativeChat.waitingCode=()=> 'NATIVE_HELD_IN_CLAUDE';
    assert.equal(f.service.questionAnswers.decorate(f.service.attention.get(q.id)).answer!.delivery!.state,'queued');
    assert.equal(f.queued().length,1,'viewing an open offer cannot withdraw the waiting copy');
    assert.deepEqual(await (await f.post()).json(), { answers: [], context: '' });
    f.proof([offerId]);
    assert.deepEqual(await (await f.post()).json(), { answers: [], context: '' });
    assert.equal(f.service.attention.get(q.id).answer!.collected!.evidence,'transcript');assert.deepEqual(f.queued(), []);
    const delivery = f.service.questionAnswers.decorate(f.service.attention.get(q.id)).answer!.delivery!;
    assert.deepEqual([delivery.state, delivery.transport, delivery.code, delivery.receiptId],
      ['delivered', 'in-turn', 'ANSWER_DELIVERED_IN_TURN', q.answer!.requestId]);
    assert.equal(delivery.offer,undefined);
    assert.deepEqual(await (await f.post()).json(), { answers: [], context: '' });
    const mail = f.service.attention.mailbox(f.caller);
    assert.equal(mail.unread.length, 0);assert.equal(mail.unsettled[0].questionId, q.id);
    f.service.attention.settleAnswer(q.id, f.caller, { receiptId: q.answer!.requestId, state: 'applied' });
    assert.deepEqual(f.service.attention.mailbox(f.caller).unsettled, []);
  } finally { await f.close(); }
});

test('fresh hook identity rejects wrong sessions, relative paths, subagents and symlink escapes', async () => {
  const f = fixture();
  try {
    const other = randomUUID(), outside = join(f.home, `${f.sessionId}.jsonl`);writeFileSync(outside, '{}\n');
    const subdir = join(f.project, 'subagents');mkdirSync(subdir);
    const child = join(subdir, `${f.sessionId}.jsonl`);writeFileSync(child, '{}\n');
    const link = join(f.project, 'escape.jsonl');symlinkSync(outside, link);
    const directory = join(f.home, '.claude/projects/directory', `${f.sessionId}.jsonl`);mkdirSync(directory, { recursive: true });
    for (const body of [{ sessionId: other }, { transcriptPath: outside }, { transcriptPath: child },
      { transcriptPath: link }, { transcriptPath: relative(process.cwd(), f.transcriptPath) }, { transcriptPath: directory },
      { transcriptPath: join(f.project, 'missing.jsonl') }]) assert.equal((await f.post(body)).status, 403, JSON.stringify(body));
    const q = f.answer(f.ask()), otherPath = f.transcript(other);
    assert.deepEqual(await (await f.post({ sessionId: other, transcriptPath: otherPath })).json(), { answers: [], context: '' });
    assert.equal(f.service.attention.get(q.id).answer!.collected, null);
    assert.equal((await f.post({}, { Origin: 'http://127.0.0.1:47919' })).status, 403);
    assert.equal((await f.post({}, { Host: 'remote.invalid' })).status, 403);
    assert.equal((await f.post({}, { Authorization: `Bearer ${'0'.repeat(64)}` })).status, 403);
    f.service.managedInput.knows = () => true;
    assert.equal((await f.post({}, { Authorization: `Bearer ${'0'.repeat(64)}` })).status, 403, 'a managed credential is not the hook credential');
  } finally { await f.close(); }
});

test('closed, deleted, collected, managed, personal-role and already started answers stay out of hook context', async () => {
  const f = fixture();
  try {
    const closed = f.answer(f.ask());f.service.attention.close(closed.id, closed.revision, closed.contentHash);
    const deleted = f.answer(f.ask());f.service.attention.disposition(deleted.id, { revision: deleted.revision, contentHash: deleted.contentHash, action: 'delete' });
    const collected = f.answer(f.ask());f.service.attention.collect(collected.id, f.caller, collected.answer!.requestId);
    const personal = f.answer(f.ask());
    const payload = { ...personal, answer: { ...personal.answer!, roleDelivery: { role: 'coach', eventId: 'synthetic-role', state: 'queued', runId: null, queuedAt: new Date().toISOString() } } };
    f.store.db.prepare('UPDATE input_requests SET payload=? WHERE id=?').run(JSON.stringify(payload), personal.id);
    for (const status of ['starting', 'running', 'completed', 'failed', 'interrupted']) {
      const started = f.answer(f.ask()), sendId = randomUUID();f.queue(started, sendId);
      f.store.db.prepare('INSERT INTO native_chat_turns(id,request_id,session_id,input_hash,payload) VALUES(?,?,?,?,?)')
        .run(randomUUID(), sendId, f.caller.sessionId, 'synthetic', JSON.stringify({ status }));
    }
    const managed = f.answer(f.ask());
    f.service.personalAgents.historicalRoleOf = id => id === f.sessionId ? 'coach' : null;
    assert.deepEqual(await (await f.post()).json(), { answers: [], context: '' });
    assert.equal(f.service.attention.get(managed.id).answer!.collected, null);
    f.service.personalAgents.historicalRoleOf = () => null;
    assert.deepEqual((await (await f.post()).json()).answers.map((a: { questionId: string }) => a.questionId), [managed.id]);
  } finally { await f.close(); }
});

test('two concurrent hook calls return one copy of an answer', async () => {
  const f = fixture();
  try {
    const q = f.answer(f.ask());f.queue(q);
    const results = await Promise.all([f.post(), f.post()]);
    assert.deepEqual(results.map(r => r.status), [200, 200]);
    const bodies = await Promise.all(results.map(r => r.json()));
    assert.deepEqual(bodies.flatMap(r => r.answers).map(r => r.questionId), [q.id]);assert.equal(f.queued().length,1);
  } finally { await f.close(); }
});

test('a queue withdrawal failure rolls back collection and delivery together', async () => {
  const f = fixture();
  try {
    const q = f.answer(f.ask());f.queue(q);
    const offered=await (await f.post()).json(),offerId=offered.answers[0].offerId;f.proof([offerId]);
    const withdraw = f.service.nativeChat.withdraw.bind(f.service.nativeChat);
    f.service.nativeChat.withdraw = (...args) => { withdraw(...args);throw Error('Synthetic storage failure'); };
    assert.equal((await f.post()).status, 502);
    assert.equal(f.service.attention.get(q.id).answer!.collected, null);
    assert.equal(f.service.questionAnswers.read(q.id)!.state, 'queued');assert.equal(f.queued().length, 1);
    assert.equal(f.service.questionAnswers.read(q.id)!.offer!.offerId,offerId);
    f.service.nativeChat.withdraw = withdraw;
    assert.deepEqual(await (await f.post()).json(),{answers:[],context:''});
    assert.equal(f.service.questionAnswers.read(q.id)!.state,'delivered');assert.deepEqual(f.queued(),[]);
  } finally { await f.close(); }
});

test('a send waiting on registry resolution cannot overwrite the hook receipt or queue another copy', async () => {
  const f = fixture();
  let release!: (target: string | null) => void;
  try {
    f.service.cardOwners.currentSessionId = () => new Promise(resolve => { release = resolve; });
    let sends = 0;(f.service as any).sendQuestionAnswer = async () => { sends++;throw Error('Should not send'); };
    const q = f.answer(f.ask()), sending = f.service.questionAnswers.deliver(q.id);
    await new Promise(resolve => setImmediate(resolve));assert.ok(release);
    const offered=await (await f.post()).json();assert.equal(offered.answers.length,1);
    f.proof([offered.answers[0].offerId]);await f.ack([offered.answers[0].offerId]);
    release(f.caller.sessionId);await sending;
    assert.equal(sends, 0);assert.equal(f.service.questionAnswers.read(q.id)!.code, 'ANSWER_DELIVERED_IN_TURN');
  } finally { release?.(null);await f.close(); }
});

test('a timed-out hook loses its HTTP response but not the answer; after 60 seconds it is offered again', async () => {
  const f=fixture();
  try {
    const q=f.answer(f.ask());f.queue(q);
    const result=await runHook(f,1800);
    assert.deepEqual([result.code,result.stdout,result.stderr],[0,'','']);
    assert.deepEqual(result.calls,['/input-api/answers/fresh']);
    const original=f.service.questionAnswers.read(q.id)!;
    assert.equal(original.state,'queued');assert.equal(original.code,'ANSWER_OFFERED_IN_TURN');assert.equal(f.queued().length,1);
    assert.equal(f.service.attention.get(q.id).answer!.collected,null);
    f.advance(59_999);assert.deepEqual(await (await f.post()).json(),{answers:[],context:''});
    f.advance(1);const next=await (await f.post()).json();
    assert.equal(next.answers[0].questionId,q.id);assert.notEqual(next.answers[0].offerId,original.offer!.offerId);
    assert.equal(f.queued().length,1);assert.equal(f.service.attention.get(q.id).answer!.collected,null);
  } finally {await f.close();}
});

test('an unproved offer survives an in-flight native send and preserves its queued fallback', async () => {
  const f=fixture();let release!:(target:string|null)=>void;
  try {
    f.service.cardOwners.currentSessionId=()=>new Promise(done=>{release=done;});
    const q=f.answer(f.ask());
    (f.service as any).sendQuestionAnswer=async(...args:unknown[])=>{
      assert.equal((args[4] as ()=>boolean)(),true,'an offer alone cannot suppress native delivery');
      f.queue(f.service.attention.get(q.id));return {state:'queued',transport:'native-chat',receiptId:q.answer!.requestId,code:null};
    };
    const sending=f.service.questionAnswers.deliver(q.id);await new Promise(done=>setImmediate(done));assert.ok(release);
    const offerId=(await (await f.post()).json()).answers[0].offerId;
    assert.equal(f.store.db.prepare('SELECT owner_pid FROM question_answer_deliveries WHERE question_id=?').get(q.id)!.owner_pid,process.pid);
    release(f.caller.sessionId);await sending;
    assert.equal(f.service.questionAnswers.read(q.id)!.offer!.offerId,offerId);
    assert.equal(f.service.questionAnswers.read(q.id)!.code,'ANSWER_OFFERED_IN_TURN');assert.equal(f.queued().length,1);
    f.proof([offerId]);assert.deepEqual(await (await f.ack([offerId])).json(),{confirmed:1});assert.deepEqual(f.queued(),[]);
  } finally {release?.(null);await f.close();}
});

test('the real hook flushes context then sends an ack hint; a later transcript line lets the sweep confirm it', async () => {
  const f=fixture();
  try {
    const q=f.answer(f.ask());f.queue(q);
    const result=await runHook(f);assert.equal(result.code,0);assert.equal(result.stderr,'');
    assert.deepEqual(result.calls,['/input-api/answers/fresh','/input-api/answers/ack']);
    const content=JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
    const offer=f.service.questionAnswers.read(q.id)!.offer!;
    assert.ok(content.includes(offerMarker(offer.offerId)));
    assert.equal(f.service.questionAnswers.read(q.id)!.state,'queued');assert.equal(f.queued().length,1);
    assert.deepEqual(await (await f.ack([offer.offerId])).json(),{confirmed:0});
    f.proof([offer.offerId]);await f.service.questionAnswers.sweepOffers();
    assert.equal(f.service.questionAnswers.read(q.id)!.code,'ANSWER_DELIVERED_IN_TURN');assert.deepEqual(f.queued(),[]);
    assert.deepEqual(await (await f.post()).json(),{answers:[],context:''});
  } finally {await f.close();}
});

test('a pending send cannot revive an offer that expired during its asynchronous reads', async () => {
  const f=fixture();let release!:(target:string|null)=>void;
  try {
    const q=f.answer(f.ask()),first=(await (await f.post()).json()).answers[0].offerId;
    f.service.cardOwners.currentSessionId=()=>new Promise(done=>{release=done;});
    (f.service as any).sendQuestionAnswer=async()=>{
      f.queue(f.service.attention.get(q.id));return {state:'queued',transport:'native-chat',receiptId:q.answer!.requestId,code:null};
    };
    const sending=f.service.questionAnswers.deliver(q.id);await new Promise(done=>setImmediate(done));assert.ok(release);
    f.advance(60_000);await f.service.questionAnswers.sweepOffers();assert.equal(f.service.questionAnswers.read(q.id)!.offer,undefined);
    release(f.caller.sessionId);await sending;
    assert.equal(f.service.questionAnswers.read(q.id)!.offer,undefined);
    assert.notEqual((await (await f.post()).json()).answers[0].offerId,first);assert.equal(f.queued().length,1);
  } finally {release?.(null);await f.close();}
});

test('ack needs transcript proof and uses the same identity, host and credential checks', async () => {
  const f=fixture();
  try {
    const q=f.answer(f.ask());f.queue(q);
    const offerId=(await (await f.post()).json()).answers[0].offerId;
    assert.deepEqual(await (await f.ack([offerId])).json(),{confirmed:0});
    assert.equal((await f.ack([offerId],{transcriptPath:join(f.home,'outside.jsonl')})).status,403);
    assert.equal((await f.ack([offerId],{}, {Host:'remote.invalid'})).status,403);
    assert.equal((await f.ack([offerId],{}, {Origin:'http://127.0.0.1:47919'})).status,403);
    f.service.managedInput.knows=()=>true;
    assert.equal((await f.ack([offerId],{}, {Authorization:`Bearer ${'0'.repeat(64)}`})).status,403);
    f.proof([offerId]);
    assert.deepEqual(await (await f.ack([randomUUID()])).json(),{confirmed:0});
    assert.deepEqual(await (await f.ack([offerId])).json(),{confirmed:1});
    assert.deepEqual(await (await f.ack([offerId])).json(),{confirmed:0});
    assert.deepEqual(f.queued(),[]);
  } finally {await f.close();}
});

test('a native copy that starts after an offer wins even if a hook marker appears', async () => {
  for(const withProof of [false,true]){
    const f=fixture();
    try {
      const q=f.answer(f.ask()),sendId=randomUUID();f.queue(q,sendId);
      const offerId=(await (await f.post()).json()).answers[0].offerId;
      f.store.db.prepare('INSERT INTO native_chat_turns(id,request_id,session_id,input_hash,payload) VALUES(?,?,?,?,?)')
        .run(randomUUID(),sendId,f.caller.sessionId,'synthetic',JSON.stringify({status:'running'}));
      if(withProof)f.proof([offerId]);
      assert.deepEqual(await (await f.post()).json(),{answers:[],context:''});
      assert.equal(f.service.questionAnswers.read(q.id)!.offer,undefined);
      assert.equal(f.service.questionAnswers.read(q.id)!.state,'queued');assert.equal(f.service.attention.get(q.id).answer!.collected,null);
    } finally {await f.close();}
  }
});

test('large context stays within 8000 characters with its marker and mailbox pointer; deferred answers stay eligible', async () => {
  const f=fixture();
  try {
    const first=f.answer(f.ask(),'X'.repeat(8192)),second=f.answer(f.ask());f.queue(first);f.queue(second);
    f.store.db.prepare("UPDATE input_requests SET payload=json_set(payload,'$.answer.savedAt',?) WHERE id=?").run('2020-01-01T00:00:00.000Z',first.id);
    const result=await (await f.post()).json();assert.ok(result.context.length<=8000);assert.equal(result.answers.length,1);
    assert.equal(result.answers[0].kind,'answer');assert.ok(result.context.includes(offerMarker(result.answers[0].offerId)));
    assert.ok(result.context.includes(`Full text: board_mailbox (question ${first.id}).`));
    assert.equal(f.service.questionAnswers.read(second.id)!.offer,undefined);
    const next=await (await f.post()).json();assert.equal(next.answers[0].questionId,second.id);assert.ok(next.context.length<=8000);
    f.proof([result.answers[0].offerId,next.answers[0].offerId]);await f.service.questionAnswers.sweepOffers();assert.deepEqual(f.queued(),[]);
  } finally {await f.close();}
});

test('only hook attachment markers in the last two MB prove receipt', async () => {
  const f=fixture();
  try {
    const q=f.answer(f.ask());f.queue(q);
    const offerId=(await (await f.post()).json()).answers[0].offerId;f.proof([offerId]);
    appendFileSync(f.transcriptPath,JSON.stringify({type:'user',message:{content:'x'.repeat(HOOK_TAIL_BYTES)}})+'\n');
    appendFileSync(f.transcriptPath,JSON.stringify({type:'user',message:{content:offerMarker(offerId)}})+'\n');
    appendFileSync(f.transcriptPath,JSON.stringify({attachment:{type:'hook_additional_context',hookEvent:'PreToolUse',content:offerMarker(offerId)}})+'\n');
    appendFileSync(f.transcriptPath,'{partial row\n');
    await f.service.questionAnswers.sweepOffers();assert.equal(f.service.attention.get(q.id).answer!.collected,null);assert.equal(f.queued().length,1);
    f.proof([offerId]);await f.service.questionAnswers.sweepOffers();assert.deepEqual(f.queued(),[]);
  } finally {await f.close();}
});

test('truncated context keeps Unicode characters whole so the native hook can parse it', async () => {
  const f=fixture();
  try {
    const q=f.answer(f.ask(),'😀'.repeat(4000));f.queue(q);
    const result=await (await f.post()).json();assert.ok(result.context.length<=8000);
    assert.ok(result.context.includes(offerMarker(result.answers[0].offerId)));
    assert.ok(result.context.includes(`Full text: board_mailbox (question ${q.id}).`));
    assert.doesNotMatch(result.context,/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  } finally {await f.close();}
});

test('the 15-second sweep confirms durable offers after a restart and stops at shutdown', async t => {
  const f=fixture();
  try {
    const q=f.answer(f.ask());f.queue(q);
    const offerId=(await (await f.post()).json()).answers[0].offerId;
    const old=f.service.questionAnswers,deps=(old as any).deps;await old.shutdown();
    const restored=new QuestionAnswers(f.store.db,f.service.attention,deps);Object.assign(f.service,{questionAnswers:restored});
    f.proof([offerId]);t.mock.timers.enable({apis:['setInterval']});restored.start();
    t.mock.timers.tick(14_999);assert.equal(f.service.attention.get(q.id).answer!.collected,null);
    t.mock.timers.tick(1);await restored.sweepOffers();assert.equal(f.service.questionAnswers.read(q.id)!.state,'delivered');assert.deepEqual(f.queued(),[]);
    await restored.shutdown();t.mock.timers.tick(15_000);
  } finally {await f.close();}
});
