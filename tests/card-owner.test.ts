import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CardOwners, ownsCard } from '../server/card-owner';
import { inputHistory } from '../server/input-history';
import { cardOwnerFixture } from './card-owner-fixture';

process.env.MASTER_BOARD_NO_JOBS = '1';
const document = { schema: 'board.question/1', format: 'open', purpose: 'decision', subject: 'other', title: 'Synthetic plan', ask: 'Which synthetic plan comes first?', accepts: { text: true } };

function copiedCall(f:ReturnType<typeof cardOwnerFixture>,native:string,card:ReturnType<typeof f.seed>,type='assistant') {
  const row={type,sessionId:card.asker.sessionId.slice(7),timestamp:new Date().toISOString(),message:{content:[{type:'tool_use',id:card.evidence.ref,name:'mcp__master_board__board_ask_human',input:{}}]}};
  appendFileSync(join(f.project,`${native}.jsonl`),JSON.stringify(row)+'\n');
}

test('copied creating tool blocks let an unlisted continuation revise and cancel with an audit trail',async()=>{
  const f=cardOwnerFixture(),old=randomUUID(),current=randomUUID();
  try{
    f.metadata(current);const card=f.seed(old);copiedCall(f,current,card);
    const revised=await f.request('revise',current,{questionId:card.id,revision:1,document});
    assert.equal(revised.status,200);assert.equal(revised.body.asker.sessionId,`claude:${old}`);
    const cancelled=await f.request('cancel',current,{questionId:card.id});
    assert.equal(cancelled.status,200);assert.equal(cancelled.body.closed.closedBy.sessionId,`claude:${current}`);
    assert.equal(cancelled.body.closed.continuedFrom,`claude:${old}`);
  }finally{await f.close();}
});

test('missing calls, quoted calls and registered forks cannot inherit a card from copied text',async()=>{
  const f=cardOwnerFixture(),old=randomUUID(),current=randomUUID();
  try{
    const card=f.seed(old);f.metadata(current);
    assert.equal((await f.request('cancel',current,{questionId:card.id})).body.code,'QUESTION_OWNER');
    copiedCall(f,current,card,'user');
    assert.equal((await f.request('cancel',current,{questionId:card.id})).body.code,'QUESTION_OWNER');
    appendFileSync(join(f.project,`${current}.jsonl`),JSON.stringify({type:'assistant',sessionId:current,message:{content:JSON.stringify({type:'tool_use',id:card.evidence.ref})}})+'\n');
    assert.equal((await f.request('cancel',current,{questionId:card.id})).body.code,'QUESTION_OWNER');
    const parent=f.metadata(old),fork=randomUUID();f.metadata(fork,[],{parentDesktopId:parent,fork:true});copiedCall(f,fork,card);
    assert.equal((await f.request('cancel',fork,{questionId:card.id})).body.code,'QUESTION_OWNER');
    assert.equal(f.service.attention.get(card.id).closed,null);
  }finally{await f.close();}
});

test('a different live Desktop claim overrides copied creating calls',async()=>{
  const f=cardOwnerFixture(),old=randomUUID(),current=randomUUID();
  try{
    const card=f.seed(old);f.metadata(current);copiedCall(f,current,card);f.metadata(randomUUID(),[old]);
    assert.equal((await f.request('cancel',current,{questionId:card.id})).body.code,'QUESTION_OWNER');
    assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(current)),`claude:${old}`),false);
  }finally{await f.close();}
});

test('an archived fork with no parent Desktop record cannot collect the parent answer through its mailbox',async()=>{
  const f=cardOwnerFixture({nativeDiscovery:true}),parent=randomUUID(),fork=randomUUID();
  try{
    const card=f.seed(parent);
    f.metadata(fork,[],{archived:true,parentDesktopId:`local_${randomUUID()}`,fork:true});
    writeFileSync(join(f.project,`${fork}.jsonl`),JSON.stringify({type:'user',sessionId:fork,cwd:f.home,
      timestamp:new Date().toISOString(),message:{role:'user',content:'Synthetic archived fork.'}})+'\n');
    copiedCall(f,fork,card);
    const discovered=(await f.service.native.list(true)).find(session=>session.id===`claude:${fork}`);
    assert.ok(discovered,'the real native discovery indexes the synthetic fork');
    assert.equal(discovered.desktopConversation?.parent,undefined,'the missing parent record cannot supply the relation');
    await f.service.questionAnswers.shutdown();
    f.service.attention.answer(card.id,{requestId:randomUUID(),revision:1,contentHash:card.contentHash,
      route:'tool-response',text:'Synthetic parent-only answer.'});
    const mailbox=await f.request('mailbox',fork,{});
    assert.equal(mailbox.status,200);assert.deepEqual(mailbox.body.unread,[]);assert.deepEqual(mailbox.body.unsettled,[]);
    assert.equal(f.service.attention.get(card.id).answer!.collected,null);
    assert.equal(await f.service.cardOwners.currentSessionId(`claude:${parent}`,`claude:${parent}`,card.id),`claude:${parent}`);
  }finally{await f.close();}
});

test('an indexed transcript continuation receives an old card answer and settles its mailbox',async()=>{
  const f=cardOwnerFixture(),old=randomUUID(),current=randomUUID(),sends:string[]=[];
  try{
    const card=f.seed(old);f.metadata(current);copiedCall(f,current,card);
    f.service.native.conversationReferences=async()=>[{path:join(f.project,`${current}.jsonl`),session:{id:`claude:${current}`,provider:'claude'} as any}];
    (f.service as any).sendQuestionAnswer=async(target:string)=>{sends.push(target);return {state:'queued',transport:'native-chat',receiptId:randomUUID(),code:null};};
    const saved=f.service.attention.answer(card.id,{requestId:randomUUID(),revision:1,contentHash:card.contentHash,route:'tool-response',text:'Keep the synthetic plan.'});
    assert.equal(await f.service.cardOwners.currentSessionId(`claude:${old}`,`claude:${randomUUID()}`,card.id),null);
    await f.service.questionAnswers.deliver(card.id);assert.deepEqual(sends,[`claude:${current}`]);
    assert.equal((await f.request('mailbox',current,{})).body.unread[0].questionId,card.id);
    const settled=await f.request('mailbox',current,{settle:{questionId:card.id,receiptId:saved.answer!.requestId,state:'applied'}});
    assert.equal(settled.status,200);assert.equal(settled.body.outcome.state,'applied');
    // A second unrelated copy makes automatic delivery ambiguous, never newest-by-mtime.
    const copy=randomUUID();copiedCall(f,copy,card);
    f.service.native.conversationReferences=async()=>[current,copy].map(native=>({path:join(f.project,`${native}.jsonl`),session:{id:`claude:${native}`,provider:'claude'} as any}));
    assert.equal(await f.service.cardOwners.currentSessionId(`claude:${old}`,`claude:${old}`,card.id),null);
  }finally{await f.close();}
});

test('transcript ownership includes late creating calls and invalidates its index after an equal-size replacement',async()=>{
  const f=cardOwnerFixture(),old=randomUUID(),current=randomUUID();
  try{
    const card=f.seed(old);f.metadata(current);
    writeFileSync(join(f.project,`${current}.jsonl`),JSON.stringify({type:'user',message:{content:'x'.repeat(2*1024*1024)}})+'\n');
    copiedCall(f,current,card);
    assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(current)),`claude:${old}`,card.id),true);
    const path=join(f.project,`${current}.jsonl`),original=readFileSync(path,'utf8');
    writeFileSync(path,original.replace(card.evidence.ref,'x'.repeat(card.evidence.ref.length)));
    assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(current)),`claude:${old}`,card.id),false);
    writeFileSync(path,original);
    assert.equal((await f.request('cancel',current,{questionId:card.id})).status,200);
  }finally{await f.close();}
});

test('a deleted creating call cannot survive an unchanged 64 KiB tail and an appended row',async()=>{
  const f=cardOwnerFixture(),old=randomUUID(),current=randomUUID();
  try{
    const card=f.seed(old);f.metadata(current);copiedCall(f,current,card);
    const path=join(f.project,`${current}.jsonl`);
    appendFileSync(path,JSON.stringify({type:'user',sessionId:current,message:{content:'x'.repeat(80*1024)}})+'\n');
    assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(current)),`claude:${old}`,card.id),true);
    const original=readFileSync(path,'utf8');
    const replaced=original.replace(card.evidence.ref,'x'.repeat(card.evidence.ref.length));
    assert.equal(Buffer.byteLength(replaced),Buffer.byteLength(original));
    assert.equal(replaced.slice(-64*1024),original.slice(-64*1024));
    writeFileSync(path,replaced);
    appendFileSync(path,JSON.stringify({type:'user',sessionId:current,message:{content:'Synthetic appended row.'}})+'\n');
    const cancelled=await f.request('cancel',current,{questionId:card.id});
    assert.equal(cancelled.status,403,JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.code,'QUESTION_OWNER');
    assert.equal(f.service.attention.get(card.id).closed,null);
  }finally{await f.close();}
});

test('a restarted Desktop conversation revises, follows and cancels its prior cards without changing their recorded asker', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID();
  try {
    const desktop = f.metadata(old), card = f.seed(old);
    f.metadata(current, [old], { desktopId: desktop });
    const revised = await f.request('revise', current, { questionId: card.id, revision: 1, document });
    assert.equal(revised.status, 200);assert.equal(revised.body.revision, 2);
    assert.equal(revised.body.asker.sessionId, `claude:${old}`);
    const next = await f.request('ask', current, { requestId: randomUUID(), follows: card.id, question: 'Choose the next synthetic item.' });
    assert.equal(next.status, 200);assert.equal(next.body.follows, card.id);
    const cancelled = await f.request('cancel', current, { questionId: card.id, reason: 'The plan changed.' });
    assert.equal(cancelled.status, 200);assert.equal(cancelled.body.closed.by, 'source-cancelled');
    assert.equal(cancelled.body.closed.closedBy.sessionId, `claude:${current}`);
    assert.equal(cancelled.body.closed.reason, 'The plan changed.');
    assert.equal(f.service.attention.list().filter(r => !r.closed).length, 1);
  } finally { await f.close(); }
});

test('a retry after a restart preserves its original card and refreshes capability aliases instead of saving them', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID();
  try {
    const desktop = f.metadata(old), args = { requestId: randomUUID(), question: 'Choose a synthetic item.' };
    const asked = await f.request('ask', old, args);assert.equal(asked.status, 200);
    f.metadata(current, [old], { desktopId: desktop });
    const retry = await f.request('ask', current, args);assert.equal(retry.status, 200);
    assert.equal(retry.body.id, asked.body.id);assert.equal(retry.body.asker.sessionId, `claude:${old}`);
    const capabilities = f.store.db.prepare('SELECT caller FROM input_capabilities').all();
    assert.doesNotMatch(JSON.stringify(capabilities), /priorSessionIds|cardProofs/);
    // A later competing claim must revoke inherited access, including access through an already issued token.
    f.metadata(randomUUID(), [old]);
    const refused = await f.request('cancel', current, { questionId: retry.body.id, token: retry.body.token });
    assert.equal(refused.status, 403);assert.equal(refused.body.code, 'QUESTION_OWNER');
    assert.equal(f.service.attention.get(retry.body.id).closed, null);
  } finally { await f.close(); }
});

test('a fork and an unrelated caller cannot revise, follow, cancel, link or read a parent card', async () => {
  const f = cardOwnerFixture(), parent = randomUUID(), fork = randomUUID(), stranger = randomUUID();
  try {
    const desktop = f.metadata(parent), card = f.seed(parent);
    f.metadata(fork, [], { parentDesktopId: desktop, fork: true });f.metadata(stranger);
    for (const native of [fork, stranger]) {
      for (const [action, input] of [
        ['revise', { questionId: card.id, revision: 1, document }],
        ['cancel', { questionId: card.id, reason: 'Synthetic reason.' }],
        ['link-answer', { questionId: card.id, revision: 1, quote: 'Synthetic reply' }],
        ['poll', { questionId: card.id }],
      ] as [string, Record<string, unknown>][]) {
        const result = await f.request(action, native, input);
        assert.equal(result.status, 403, `${native}: ${action}`);assert.equal(result.body.code, 'QUESTION_OWNER');
      }
      const follow = await f.request('ask', native, { requestId: randomUUID(), follows: card.id, question: 'Synthetic follow-up.' });
      assert.equal(follow.body.status, 'delivery-failed');
    }
    f.service.attention.answer(card.id, { requestId: randomUUID(), revision: 1, contentHash: card.contentHash, route: 'tool-response', text: 'Synthetic answer.' });
    for (const native of [fork, stranger]) assert.deepEqual((await f.request('mailbox', native, {})).body.unread, []);
    assert.equal(f.service.attention.get(card.id).closed, null);
  } finally { await f.close(); }
});

test('duplicate live claims, including a current parent id, grant no inherited ownership or delivery target', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID(), fork = randomUUID();
  try {
    f.metadata(current, [old]);f.metadata(fork, [old]);
    assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(current)), `claude:${old}`), false);
    assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(fork)), `claude:${old}`), false);
    assert.equal(await f.service.cardOwners.currentSessionId(`claude:${old}`), null);
    assert.equal(await f.service.cardOwners.isGone(`claude:${old}`), false);
    f.metadata(old);
    assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(current)), `claude:${old}`), false);
  } finally { await f.close(); }
});

test('only current main callers inherit ids, with account copies and ancestor metadata collapsed first', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), middle = randomUUID(), current = randomUUID();
  try {
    const desktop = f.metadata(middle, [old]);
    const metadata = JSON.parse(readFileSync(join(f.registry, `${desktop}.json`), 'utf8'));
    const otherAccount = join(f.home, 'Library/Application Support/Claude/claude-code-sessions', randomUUID(), randomUUID());
    mkdirSync(otherAccount, { recursive: true });
    writeFileSync(join(otherAccount, `${desktop}.json`), JSON.stringify(metadata));
    f.metadata(current, [middle], { desktopId: desktop });
    const qualified = await f.service.cardOwners.qualify(f.caller(current));
    assert.equal(ownsCard(qualified, `claude:${old}`), true);assert.equal(ownsCard(qualified, `claude:${middle}`), true);
    const child = await f.service.cardOwners.qualify({ ...f.caller(current), sessionId: `claude:${current}:agent:child`, priorSessionIds: [`claude:${old}`] });
    assert.equal(ownsCard(child, `claude:${old}`), false);
    assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(middle)), `claude:${old}`), false);
    const codex = await f.service.cardOwners.qualify({ ...f.caller(current), sessionId: `codex:${current}`, priorSessionIds: [`claude:${old}`] });
    assert.equal(ownsCard(codex, `claude:${old}`), false);
  } finally { await f.close(); }
});

test('the Board manager closes an archived card with an agent audit record; live, ambiguous, role and unknown askers are refused', async () => {
  const f = cardOwnerFixture(), manager = randomUUID(), old = randomUUID(), current = randomUUID();
  try {
    f.metadata(manager);await f.registerManager(manager);
    const desktop = f.metadata(old, [], { archived: true }), card = f.seed(old);
    const noReason = await f.request('cancel', manager, { questionId: card.id });
    assert.equal(noReason.status, 400);assert.equal(noReason.body.code, 'CANCEL_REASON_REQUIRED');
    const cancelled = await f.request('cancel', manager, { questionId: card.id, reason: 'The asking conversation was archived.' });
    assert.equal(cancelled.status, 200);assert.equal(cancelled.body.closed.by, 'source-cancelled');
    assert.deepEqual(cancelled.body.closed.closedBy, { sessionId: `claude:${manager}`, label: 'Board manager' });
    const history = inputHistory([f.service.attention.get(card.id)]);
    assert.equal(history.rows[0].outcome, 'cancelled-by-agent');assert.equal(history.counts.dismissed, 0);
    assert.equal(history.rows[0].closedBy?.sessionId, `claude:${manager}`);assert.equal(history.rows[0].closeReason, 'The asking conversation was archived.');
    const live = f.seed(old);f.metadata(current, [old], { desktopId: desktop });
    assert.equal((await f.request('cancel', manager, { questionId: live.id, reason: 'Synthetic cleanup.' })).status, 403);
    const unknown = f.seed(randomUUID());
    assert.equal((await f.request('cancel', manager, { questionId: unknown.id, reason: 'Synthetic cleanup.' })).status, 403);
    const ambiguous = f.seed(randomUUID()), ambiguousId = ambiguous.asker.sessionId.slice(7);
    f.metadata(randomUUID(), [ambiguousId]);f.metadata(randomUUID(), [ambiguousId]);
    assert.equal((await f.request('cancel', manager, { questionId: ambiguous.id, reason: 'Synthetic cleanup.' })).status, 403);
    const coach = f.service.personalAgents.snapshot('coach').nativeId, role = f.seed(coach);
    f.metadata(coach, [], { archived: true });
    assert.equal((await f.request('cancel', manager, { questionId: role.id, reason: 'Synthetic cleanup.' })).status, 403);
    assert.equal(f.service.attention.get(live.id).closed, null);
  } finally { await f.close(); }
});

test('an unrelated main agent cannot clean up a stale card, and a restarted manager retains its registration', async () => {
  const f = cardOwnerFixture(), manager = randomUUID(), current = randomUUID(), stranger = randomUUID(), old = randomUUID();
  try {
    const desktop = f.metadata(manager);await f.registerManager(manager);
    f.metadata(stranger);await f.registerManager(stranger, 'Synthetic worker');f.metadata(old, [], { archived: true });
    const card = f.seed(old);
    assert.equal((await f.request('cancel', stranger, { questionId: card.id, reason: 'Synthetic cleanup.' })).status, 403);
    f.metadata(current, [manager], { desktopId: desktop });
    const result = await f.request('cancel', current, { questionId: card.id, reason: 'The asking conversation was archived.' });
    assert.equal(result.status, 200);assert.equal(result.body.closed.closedBy.sessionId, `claude:${current}`);
  } finally { await f.close(); }
});

test('unreadable or partial registries grant no aliases and never authorize stale closure', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID(), manager = randomUUID();
  try {
    f.metadata(current, [old]);f.metadata(old, [], { archived: true });f.metadata(manager);await f.registerManager(manager);
    writeFileSync(join(f.registry, `local_${randomUUID()}.json`), '{');
    const qualified = await f.service.cardOwners.qualify(f.caller(current));assert.equal(ownsCard(qualified, `claude:${old}`), false);
    const card = f.seed(old);
    assert.equal((await f.request('cancel', manager, { questionId: card.id, reason: 'Synthetic cleanup.' })).status, 403);
    const unavailable = new CardOwners(async () => { throw Error('Synthetic read failure.'); });
    assert.equal(await unavailable.isGone(`claude:${old}`), false);
    assert.equal(ownsCard(await unavailable.qualify(f.caller(current)), `claude:${old}`), false);
  } finally { await f.close(); }
});

test('a prior card answer reaches the current id, its mailbox and its queue withdrawal', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID();
  try {
    const desktop = f.metadata(old), card = f.seed(old), sends: string[] = [], withdrawals: string[] = [];
    f.metadata(current, [old], { desktopId: desktop });
    (f.service as any).sendQuestionAnswer = async (target: string) => { sends.push(target);return { state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }; };
    f.service.nativeChat.withdraw = (target: string) => { withdrawals.push(target); };
    const saved = f.service.attention.answer(card.id, { requestId: randomUUID(), revision: 1, contentHash: card.contentHash, route: 'tool-response', text: 'Keep the synthetic plan.' });
    await f.service.questionAnswers.deliver(card.id);
    assert.deepEqual(sends, [`claude:${current}`]);assert.equal(f.service.questionAnswers.read(card.id)?.target, `claude:${current}`);
    assert.equal(f.service.attention.get(card.id).answer?.collected, null, 'sending never proves retrieval');
    assert.equal((await f.request('mailbox-count', current, {}, { proof: false })).body.unread, 1);
    const mail = await f.request('mailbox', current, {});
    assert.equal(mail.body.unread[0].questionId, card.id);assert.equal(mail.body.unread[0].answer, 'Keep the synthetic plan.');
    assert.deepEqual(withdrawals, [`claude:${current}`]);
    const settled = await f.request('mailbox', current, { settle: { questionId: card.id, receiptId: saved.answer!.requestId, state: 'applied' } });
    assert.equal(settled.status, 200);assert.equal(settled.body.outcome.state, 'applied');
  } finally { await f.close(); }
});

test('a restarted conversation links a human answer from its current transcript once across its card history', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID();
  try {
    const desktop = f.metadata(old), card = f.seed(old), second = f.seed(old);
    f.metadata(current, [old], { desktopId: desktop });
    const message = { type: 'user', uuid: randomUUID(), sessionId: current, timestamp: new Date(Date.now() + 10).toISOString(), message: { role: 'user', content: 'Use the synthetic first plan.' } };
    writeFileSync(join(f.project, `${current}.jsonl`), JSON.stringify(message) + '\n');
    const linked = await f.request('link-answer', current, { questionId: card.id, revision: 1, quote: 'Use the synthetic first plan.' });
    assert.equal(linked.status, 200);assert.equal(linked.body.chatAnswer.nativeMessageId, message.uuid);
    const duplicate = await f.request('link-answer', current, { questionId: second.id, revision: 1, quote: 'Use the synthetic first plan.' });
    assert.equal(duplicate.body.code, 'CHAT_MESSAGE_ALREADY_LINKED');
  } finally { await f.close(); }
});

test('answer delivery refuses competing claims and unrelated stored targets, and follows a second restart', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), middle = randomUUID(), current = randomUUID(), fork = randomUUID();
  try {
    const desktop = f.metadata(old), card = f.seed(old), sends: string[] = [];
    (f.service as any).sendQuestionAnswer = async (target: string) => { sends.push(target);return { state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }; };
    f.service.attention.answer(card.id, { requestId: randomUUID(), revision: 1, contentHash: card.contentHash, route: 'tool-response', text: 'Synthetic answer.' });
    const original = f.service.questionAnswers.read(card.id)!;
    const saveTarget = (target: string) => f.store.db.prepare('UPDATE question_answer_deliveries SET payload=? WHERE question_id=?').run(JSON.stringify({ ...original, target }), card.id);
    f.metadata(middle, [old], { desktopId: desktop });const forkDesktop = f.metadata(fork, [old]);
    await f.service.questionAnswers.deliver(card.id);
    assert.equal(f.service.questionAnswers.read(card.id)?.code, 'ANSWER_IDENTITY_CHANGED');assert.deepEqual(sends, []);
    f.metadata(fork, [], { desktopId: forkDesktop, archived: true });
    saveTarget(`claude:${randomUUID()}`);await f.service.questionAnswers.deliver(card.id);
    assert.equal(f.service.questionAnswers.read(card.id)?.code, 'ANSWER_IDENTITY_CHANGED');assert.deepEqual(sends, []);
    f.metadata(current, [middle, old], { desktopId: desktop });saveTarget(`claude:${middle}`);
    await f.service.questionAnswers.deliver(card.id);
    assert.deepEqual(sends, [`claude:${current}`]);
  } finally { await f.close(); }
});

test('a card closed during target resolution never dispatches an answer to its new id', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID();
  try {
    const desktop = f.metadata(old), card = f.seed(old), sends: string[] = [];
    f.metadata(current, [old], { desktopId: desktop });
    (f.service as any).sendQuestionAnswer = async (target: string) => { sends.push(target);return { state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }; };
    let release!: () => void, entered!: () => void;
    const waiting = new Promise<void>(r => release = r), reading = new Promise<void>(r => entered = r);
    const read = f.service.nativeApps.claudeForOwnership.bind(f.service.nativeApps);
    f.service.nativeApps.claudeForOwnership = async () => { entered();await waiting;return read(); };
    f.service.attention.answer(card.id, { requestId: randomUUID(), revision: 1, contentHash: card.contentHash, route: 'tool-response', text: 'Synthetic answer.' });
    const sending = f.service.questionAnswers.deliver(card.id);await reading;
    f.service.attention.close(card.id, 1, card.contentHash, 'source-cancelled');release();await sending;
    assert.deepEqual(sends, []);assert.equal(f.service.questionAnswers.read(card.id)?.code, 'REQUEST_CLOSED');
  } finally { await f.close(); }
});

test('a copied card proof grants no access to a second card from the same old session',async()=>{
  const f=cardOwnerFixture(),old=randomUUID(),current=randomUUID();
  try{
    f.metadata(current);const first=f.seed(old),second=f.seed(old);copiedCall(f,current,first);
    f.service.native.conversationReferences=async()=>[{path:join(f.project,`${current}.jsonl`),session:{id:`claude:${current}`,provider:'claude'} as any}];
    for(const card of [first,second])f.service.attention.answer(card.id,{requestId:randomUUID(),revision:1,contentHash:card.contentHash,route:'tool-response',text:'Use the synthetic plan.'});
    const qualified=await f.service.cardOwners.qualify({...f.caller(current),cardProofs:[{questionId:second.id,askerId:`claude:${old}`}]});
    assert.equal(ownsCard(qualified,`claude:${old}`,first.id),true);
    assert.equal(ownsCard(qualified,`claude:${old}`,second.id),false);
    assert.equal(qualified.priorSessionIds,undefined);
    assert.deepEqual((await f.request('mailbox',current,{})).body.unread.map((r:any)=>r.questionId),[first.id]);
    assert.equal((await f.request('cancel',current,{questionId:second.id})).body.code,'QUESTION_OWNER');
    assert.equal((await f.request('poll',current,{questionId:second.id})).body.code,'QUESTION_OWNER');
    assert.equal(await f.service.cardOwners.currentSessionId(`claude:${old}`,`claude:${old}`,first.id),`claude:${current}`);
    assert.equal(await f.service.cardOwners.currentSessionId(`claude:${old}`,`claude:${old}`,second.id),`claude:${old}`);
  }finally{await f.close();}
});

test('an old private card token stages a rotated caller until its exact cancellation proof appears',async()=>{
  const f=cardOwnerFixture(),old=randomUUID(),current=randomUUID();
  try{
    const desktop=f.metadata(old),asked=await f.request('ask',old,{requestId:randomUUID(),question:'Choose a synthetic token plan.'});
    f.metadata(current,[old],{desktopId:desktop});
    writeFileSync(join(f.project,`${current}.jsonl`),JSON.stringify({type:'user',sessionId:current,message:{content:'Synthetic continuation.'}})+'\n');
    const input={questionId:asked.body.id,token:asked.body.token},identity={provider:'claude' as const,parentSessionId:current,toolUseId:`toolu_${randomUUID()}`};
    const pending=await f.request('cancel',current,input,{identity});
    assert.equal(pending.status,200);assert.equal(pending.body.status,'verifying');assert.ok(pending.body.operationId);
    assert.ok(!JSON.stringify(f.store.db.prepare('SELECT * FROM input_operations').all()).includes(asked.body.token),'pending operations retain only a token hash');
    assert.equal(f.service.attention.get(asked.body.id).closed,null);
    f.prove(current,'board_cancel_question',input,identity.toolUseId);await f.service.inputDelivery.verify();
    assert.equal(f.service.attention.get(asked.body.id).closed?.closedBy?.sessionId,`claude:${current}`);
    const invalid=await f.request('cancel',current,{questionId:asked.body.id,token:'0'.repeat(64)},{proof:false});
    assert.equal(invalid.status,403);assert.equal(invalid.body.code,'QUESTION_TOKEN');
  }finally{await f.close();}
});

/** Synthetic compaction chain rows: the asker's history, a boundary row, and a continuation that starts at that boundary. */
const row=(native:string,fields:Record<string,unknown>)=>JSON.stringify({uuid:randomUUID(),sessionId:native,timestamp:new Date().toISOString(),...fields})+'\n';
function askedHere(project:string,native:string,ref:string,extra:Record<string,unknown>={}){
  appendFileSync(join(project,`${native}.jsonl`),row(native,{type:'assistant',...extra,message:{content:[{type:'tool_use',id:ref,name:'mcp__master_board__board_ask_human',input:{}}]}}));
}
function boundary(project:string,native:string,uuid:string=randomUUID(),fields:Record<string,unknown>={}){
  appendFileSync(join(project,`${native}.jsonl`),row(native,{type:'system',subtype:'compact_boundary',uuid,compactMetadata:{trigger:'auto'},...fields}));
  return uuid;
}
/** A new transcript as Claude Code writes it after compaction: metadata rows without uuid, then the boundary it continues. */
function continued(project:string,native:string,from:string,fields:Record<string,unknown>={}){
  writeFileSync(join(project,`${native}.jsonl`),JSON.stringify({type:'custom-title',customTitle:'Synthetic conversation',sessionId:native})+'\n');
  boundary(project,native,from,fields);
  appendFileSync(join(project,`${native}.jsonl`),row(native,{type:'user',isCompactSummary:true,message:{content:'Synthetic summary of the earlier conversation.'}}));
}
function chat(project:string,native:string){
  appendFileSync(join(project,`${native}.jsonl`),row(native,{type:'user',message:{content:'Synthetic message.'}}));
}

test('a compacted continuation, two files later, revises and cancels the card asked before compaction',async()=>{
  const f=cardOwnerFixture(),first=randomUUID(),second=randomUUID(),third=randomUUID();
  try{
    const card=f.seed(first);chat(f.project,first);askedHere(f.project,first,card.evidence.ref);chat(f.project,first);
    const one=boundary(f.project,first);chat(f.project,first);
    continued(f.project,second,one);chat(f.project,second);const two=boundary(f.project,second);
    continued(f.project,third,two);chat(f.project,third);
    for(const native of [second,third])f.metadata(native);
    assert.equal((await f.request('revise',second,{questionId:card.id,revision:1,document})).status,200);
    const cancelled=await f.request('cancel',third,{questionId:card.id});
    assert.equal(cancelled.status,200,JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.closed.closedBy.sessionId,`claude:${third}`);assert.equal(cancelled.body.closed.continuedFrom,`claude:${first}`);
    assert.equal(cancelled.body.asker.sessionId,`claude:${first}`,'the recorded asker never changes');
  }finally{await f.close();}
});

test('a compacted continuation receives the old card answer as its current conversation',async()=>{
  const f=cardOwnerFixture(),old=randomUUID(),current=randomUUID(),sends:string[]=[];
  try{
    const card=f.seed(old);askedHere(f.project,old,card.evidence.ref);continued(f.project,current,boundary(f.project,old));f.metadata(current);
    f.service.native.conversationReferences=async()=>[{path:join(f.project,`${current}.jsonl`),session:{id:`claude:${current}`,provider:'claude'} as any}];
    (f.service as any).sendQuestionAnswer=async(target:string)=>{sends.push(target);return {state:'queued',transport:'native-chat',receiptId:randomUUID(),code:null};};
    f.service.attention.answer(card.id,{requestId:randomUUID(),revision:1,contentHash:card.contentHash,route:'tool-response',text:'Keep the synthetic plan.'});
    assert.equal(await f.service.cardOwners.currentSessionId(`claude:${old}`,`claude:${old}`,card.id),`claude:${current}`);
    await f.service.questionAnswers.deliver(card.id);assert.deepEqual(sends,[`claude:${current}`]);
  }finally{await f.close();}
});

test('a different conversation never acts as the owner through a compaction chain',async()=>{
  const f=cardOwnerFixture(),old=randomUUID();
  try{
    const card=f.seed(old);
    const early=boundary(f.project,old);chat(f.project,old);
    askedHere(f.project,old,card.evidence.ref,{isSidechain:true,agentId:'synthetic-child'});
    const afterChildCall=boundary(f.project,old);
    askedHere(f.project,old,card.evidence.ref);const late=boundary(f.project,old);
    const refused=async(native:string,why:string)=>{
      f.metadata(native);
      const response=await f.request('cancel',native,{questionId:card.id});
      assert.equal(response.body.code,'QUESTION_OWNER',why);
      assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(native)),`claude:${old}`,card.id),false,why);
    };
    // Unrelated: its own history, no shared boundary.
    const unrelated=randomUUID();chat(f.project,unrelated);await refused(unrelated,'an unrelated conversation');
    // Its own compaction, with a boundary no other file wrote.
    const stranger=randomUUID();continued(f.project,stranger,randomUUID());await refused(stranger,'a boundary nobody wrote');
    // Continues the history from before the card was asked.
    const before=randomUUID();continued(f.project,before,early);await refused(before,'a continuation of history older than the card');
    // Only a sub-agent's row named the call before this boundary.
    const child=randomUUID();continued(f.project,child,afterChildCall);await refused(child,'a boundary after a sub-agent row only');
    // Quotes the boundary uuid and the call id in text, but starts its own history.
    const quoting=randomUUID();chat(f.project,quoting);
    appendFileSync(join(f.project,`${quoting}.jsonl`),row(quoting,{type:'user',message:{content:`Continue from ${late} and ${card.evidence.ref}.`}}));
    await refused(quoting,'quoted ids');
    // A row with the boundary uuid that is not a compact boundary, a sidechain boundary, and a boundary that is not the first row.
    const wrongType=randomUUID();continued(f.project,wrongType,late,{subtype:'informational'});await refused(wrongType,'a system row that is not a boundary');
    const sidechain=randomUUID();continued(f.project,sidechain,late,{isSidechain:true});await refused(sidechain,'a sidechain boundary');
    const notFirst=randomUUID();chat(f.project,notFirst);boundary(f.project,notFirst,late);await refused(notFirst,'a boundary after its own first row');
    // The same chain in another project folder.
    const elsewhere=join(f.home,'.claude/projects/synthetic-other'),moved=randomUUID();mkdirSync(elsewhere,{recursive:true});
    continued(elsewhere,moved,late);f.metadata(moved);
    assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(moved)),`claude:${old}`,card.id),false,'another project folder');
    // A registered fork of the conversation, and a chain while Desktop names another current conversation for the asker.
    const parent=f.metadata(old),fork=randomUUID();f.metadata(fork,[],{parentDesktopId:parent,fork:true});continued(f.project,fork,late);
    assert.equal((await f.request('cancel',fork,{questionId:card.id})).body.code,'QUESTION_OWNER','a registered fork');
    const valid=randomUUID();continued(f.project,valid,late);
    assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(valid)),`claude:${old}`,card.id),false,'Desktop names the asker as live');
    assert.equal(f.service.attention.get(card.id).closed,null);
  }finally{await f.close();}
});

test('a sub-agent of a compacted continuation does not inherit the card, and the chain stops after its hop limit',async()=>{
  const f=cardOwnerFixture(),old=randomUUID();
  try{
    const card=f.seed(old);askedHere(f.project,old,card.evidence.ref);
    let at=boundary(f.project,old),last=old;const chain:string[]=[];
    for(let i=0;i<9;i++){const next=randomUUID();continued(f.project,next,at);at=boundary(f.project,next);chain.push(next);last=next;}
    for(const native of chain)f.metadata(native);
    const near=await f.service.cardOwners.qualify(f.caller(chain[0]));assert.equal(ownsCard(near,`claude:${old}`,card.id),true);
    const child=await f.service.cardOwners.qualify({...f.caller(chain[0]),sessionId:`claude:${chain[0]}:agent:synthetic-child`});
    assert.equal(ownsCard(child,`claude:${old}`,card.id),false,'a child has its own identity');
    assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(chain[7])),`claude:${old}`,card.id),true,'eight hops');
    assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(last)),`claude:${old}`,card.id),false,'nine hops is past the limit');
  }finally{await f.close();}
});

test('a registered fork anywhere in a compaction chain breaks it: one hop back and two hops back',async()=>{
  for(const hops of [1,2]){
    const f=cardOwnerFixture(),asker=randomUUID(),fork=randomUUID();
    try{
      const card=f.seed(asker);askedHere(f.project,asker,card.evidence.ref);chat(f.project,asker);
      const parent=f.metadata(asker,[],{archived:true});
      // The fork copies the asker's history, with the creating call, and compacts.
      f.metadata(fork,[],{parentDesktopId:parent,fork:true});askedHere(f.project,fork,card.evidence.ref);chat(f.project,fork);
      let at=boundary(f.project,fork),caller=fork;
      for(let i=0;i<hops;i++){caller=randomUUID();continued(f.project,caller,at);chat(f.project,caller);at=boundary(f.project,caller);}
      // The continuation itself has no recorded lineage.
      assert.equal((await f.request('cancel',fork,{questionId:card.id})).body.code,'QUESTION_OWNER',`the fork itself, ${hops}`);
      const response=await f.request('cancel',caller,{questionId:card.id});
      assert.equal(response.status,403,`continuation of a fork ${hops} hop(s) back`);assert.equal(response.body.code,'QUESTION_OWNER');
      assert.equal(ownsCard(await f.service.cardOwners.qualify(f.caller(caller)),`claude:${asker}`,card.id),false);
      assert.equal(f.service.attention.get(card.id).closed,null);
      assert.equal(await f.service.cardOwners.currentSessionId(`claude:${asker}`,`claude:${asker}`,card.id),`claude:${asker}`);
    }finally{await f.close();}
  }
});
