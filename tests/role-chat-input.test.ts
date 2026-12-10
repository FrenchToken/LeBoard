import test from 'node:test';
import { bodyRevision } from '../server/work-items';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi, INPUT_ACTIONS } from '../server/app';
import { AttentionStore, type Caller } from '../server/attention';
import { demoSnapshot } from '../server/demo';
import { ManagedInput } from '../server/managed-input';
import { PersonalAgentError, type PersonalAgentDriver, type PersonalTurnInput } from '../server/personal-agent-runtime';
import { VERIFICATION_MS } from '../server/input-delivery';
import type { ToolExpectation } from '../server/native-inputs';
import { treeInput } from './library-fixture';

// These tests send many calls whose row never appears; a short bounded wait keeps them fast (production: 8 s).
process.env.MASTER_BOARD_PROOF_WAIT_MS = '800';

// No triage and no compaction model. Nothing in this file reaches a provider: the model turn below is synthetic.
process.env.MASTER_BOARD_NO_JOBS = '1';

const deferred = <T = void>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
const CODE = 'MANAGED_RUN_CAPABILITY_REQUIRED';

test('prior card ownership keeps the turn check on the proven current thread', () => {
  const store = new BoardStore(':memory:'), old = randomUUID(), current = randomUUID(), seen: string[] = [];
  let held = false;
  const attention = new AttentionStore(store.db, undefined, undefined, caller => {
    seen.push(caller.sessionId);
    if (held && caller.sessionId === `claude:${current}`) throw Error(CODE);
  });
  const caller: Caller = { sessionId: `claude:${current}`, parent: current, toolUseId: 'toolu_current', attribution: 'confirmed-transcript', priorSessionIds: [`claude:${old}`] };
  try {
    const card = attention.ask({ ...caller, sessionId: `claude:${old}`, parent: old, priorSessionIds: [] }, { requestId: randomUUID(), question: 'Synthetic prior card.' });
    seen.length = 0;
    attention.assertOwner(card.id, caller);assert.deepEqual(seen, [`claude:${current}`]);
    held = true;
    assert.throws(() => attention.revise(card.id, caller, 1, { schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Synthetic revision', ask: 'Choose a synthetic plan.', accepts: { text: true } }), new RegExp(CODE));
    assert.throws(() => attention.mailbox(caller), new RegExp(CODE));
    assert.equal(attention.get(card.id).revision, 1);
    assert.ok(seen.every(id => id === `claude:${current}`), 'a prior asker id never substitutes for the current caller');
  } finally { store.close(); }
});

/** The real Board wiring (demo off, so one thread), the real helper process and the real transcript proof. Only the model turn is synthetic. */
async function board() {
  const root = mkdtempSync(join(tmpdir(), 'role-chat-')), learning = join(root, 'learning');
  mkdirSync(join(learning, 'tutor/library'), { recursive: true });
  const store = new BoardStore(':memory:');
  const service = new BoardService({ home: root, dataDir: root, port: 0, demo: false, config: { sessionRoots: [], personal: { learningRoot: learning, agentsEnabled: true } } }, store);
  const api = createApi(service), server = serve({ fetch: api.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`, token = randomBytes(32).toString('hex');
  service.runtime.port = address.port;
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: base, token }));
  service.native.reference = async () => null;

  const agents = service.personalAgents as unknown as { options: Record<string, unknown>; driver: PersonalAgentDriver };
  // The Board starts a turn only when a test says so, and no real machine state decides who holds the thread.
  Object.assign(agents.options, { autoPump: false, assertUnowned: async () => {}, desktopBusy: undefined, releaseDesktop: async () => true, usageHold: () => null, wakeFilter: undefined, compaction: undefined });
  let turn = { input: null as PersonalTurnInput | null, entered: deferred(), release: deferred() };
  agents.driver = async input => {
    // The test process stands for the native child, so a helper it spawns really descends from that child.
    input.onProcess(process.pid); input.onSession(input.nativeId);
    turn.input = input; turn.entered.resolve();
    await turn.release.promise;
    return { nativeId: input.nativeId, text: 'Synthetic turn' };
  };

  const project = join(root, '.claude/projects/synthetic'); mkdirSync(project, { recursive: true });
  // A native tool row carries the call's own arguments, as Claude Code records them. A proof given before its call waits for that call.
  const asked = new Map<string, unknown>(), armed = new Map<string, { nativeId: string; tool: string }>();
  const write = (nativeId: string, toolUseId: string, tool: string, input: unknown) => appendFileSync(join(project, `${nativeId}.jsonl`),
    JSON.stringify({ type: 'assistant', uuid: `a-${toolUseId}`, sessionId: nativeId, timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: toolUseId, name: `mcp__master_board__${tool}`, input }] } }) + '\n');
  const prove = (nativeId: string, toolUseId: string, tool: string, input?: unknown) => {
    if (input !== undefined || asked.has(toolUseId)) write(nativeId, toolUseId, tool, input ?? asked.get(toolUseId));
    else armed.set(toolUseId, { nativeId, tool });
  };
  const called = (toolUseId: string, input: unknown) => {
    asked.set(toolUseId, input);
    const proof = armed.get(toolUseId);
    if (proof) { armed.delete(toolUseId); write(proof.nativeId, toolUseId, proof.tool, input); }
  };
  const writeHuman = (nativeId: string, uuid: string, timestamp: string, text: string) => appendFileSync(join(project, `${nativeId}.jsonl`),
    JSON.stringify({ type: 'user', uuid, sessionId: nativeId, timestamp, message: { role: 'user', content: text } }) + '\n');
  const helpers: (() => void)[] = [];
  /** One real MCP helper process, with the shared credential unless a run's private configuration is given. */
  const helper = (nativeId: string, config = service.inputCredential.file, writesProof = true) => {
    writeFileSync(join(project, `${nativeId}.jsonl`), '', { flag: 'a' });
    const child = spawn(process.execPath, [resolve('scripts/human-input.mjs'), '--config', config], { env: { ...process.env, CLAUDE_CODE_SESSION_ID: nativeId }, stdio: ['pipe', 'pipe', 'inherit'] });
    const lines = createInterface({ input: child.stdout }), pending = new Map<number, (result: any) => void>(); let sequence = 0;
    lines.on('line', line => { const response = JSON.parse(line); pending.get(response.id)?.(response.result); pending.delete(response.id); });
    helpers.push(() => { child.stdin.end(); child.kill(); lines.close(); });
    const rpc = (method: string, params: unknown) => new Promise<any>((done, reject) => {
      const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error('MCP helper did not return')); }, 15_000);
      pending.set(id, result => { clearTimeout(timer); done(result); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    return { call: async (tool: string, args: unknown, toolUseId: string) => {
      if (writesProof) prove(nativeId, toolUseId, tool, args);
      const result = await rpc('tools/call', { name: tool, arguments: args, _meta: { 'claudecode/toolUseId': toolUseId } });
      if (result.isError) throw Error(result.content[0].text);
      return JSON.parse(result.content[0].text);
    } };
  };
  /** A direct call on the shared credential, for a process that declares any identity it likes. */
  const shared = (action: string, input: unknown, nativeId: string, toolUseId: string, version: Record<string, string> = { 'X-Master-Board-Input-Version': '2' }) => (called(toolUseId, input), fetch(`${base}/input-api/${action}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...version },
    body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: nativeId, toolUseId }, input }) }));
  const answer = async (id: string, text: string) => {
    const card = service.attention.get(id);
    const response = await fetch(`${base}/api/requests/${encodeURIComponent(id)}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-Master-Board-Action': 'local' },
      body: JSON.stringify({ requestId: randomUUID(), revision: card.revision, contentHash: card.contentHash, route: 'tool-response', text }) });
    assert.equal(response.status, 200); return response.json();
  };
  const signal = () => service.personalAgents.enqueue('coach', { type: 'agent-message', source: 'synthetic', key: randomUUID(), payload: { text: 'Synthetic signal' } });
  /** Runs one Board turn up to the model call: its credential is issued and its child is bound. */
  const startTurn = async () => {
    turn = { input: null, entered: deferred(), release: deferred() };
    const current = turn, work = service.personalAgents.pump('coach');
    await current.entered.promise;
    const input = current.input!, configPath: string = JSON.parse(readFileSync(input.mcpConfig!, 'utf8')).mcpServers.master_board.args.at(-1);
    return { input, runToken: JSON.parse(readFileSync(configPath, 'utf8')).token as string, helper: helper(input.nativeId, configPath, false), finish: async () => { current.release.resolve(); await work; } };
  };
  /** Everything a refused call must leave unchanged. */
  const state = () => JSON.stringify([service.attention.list(), service.work.list(), service.knowledge.changes().events.map(event => event.eventId), service.library.tree().revision]);
  /** Pauses the next proof read of any path on the input route, so a test can start a Board turn inside it. */
  const pauseProofs = () => {
    const entered = deferred(), proceed = deferred();
    for (const seam of [service.inputDelivery, service.workDelivery, service.knowledgeDelivery, service.libraryDelivery] as unknown as { confirm: (home: string, identity: never, expect?: ToolExpectation) => Promise<never> }[]) {
      const real = seam.confirm;
      seam.confirm = async (home, identity, expect) => { entered.resolve(); await proceed.promise; return real.call(seam, home, identity, expect); };
    }
    return { entered, proceed };
  };
  /** Pauses the message read of board_link_answer, after its caller is proven. */
  const pauseMessageRead = () => {
    const entered = deferred(), proceed = deferred();
    service.native.reference = async () => { entered.resolve(); await proceed.promise; return null; };
    return { entered, proceed };
  };
  return { api, learning, service, store, agents, base, token, prove, writeHuman, helper, shared, answer, signal, startTurn, state, pauseProofs, pauseMessageRead,
    coach: () => service.personalAgents.snapshot('coach').nativeId, tutor: () => service.personalAgents.snapshot('tutor').nativeId,
    close: async () => {
      helpers.forEach(stop => stop()); turn.release.resolve();
      service.workDelivery.stop(); service.inputDelivery.stop(); service.channel.stop();
      await Promise.all([service.personalAgents.shutdown(), service.personalReaderJobs.shutdown(), service.companion.shutdown(), service.coordination.shutdown(), service.continuations.shutdown(), service.nativeChat.shutdown()]);
      if ('closeAllConnections' in server) server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
      store.close(); rmSync(root, { recursive: true, force: true });
    } };
}

// #395: understand and build are practice (the Tutor's); these chat tests post a design blocker.
const ticket = { stakes: 'blocker', comesFrom: 'A synthetic test.', standsNow: 'Nothing runs.', mode: 'design', subject: 'synthetic plan', title: 'which item comes first?',
  goal: 'Order the synthetic plan.', answerUse: 'It orders the plan.', ask: 'Which item comes first?', competence: 'core:agent-loop',
  example: { title: 'Normal case', steps: [{ text: 'two items wait' }] } };

test('the reported defect: a chat the Coach holds with no Board run posts a card on the shared credential', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach();
    assert.equal(f.service.personalAgents.snapshot('coach').mode, 'managed', 'one thread: the role always says managed, also during his chat');
    assert.equal(f.service.personalAgents.snapshot('coach').activeRunId, null, 'no Board run exists');
    const asked = await f.helper(coach).call('board_ask_human', { requestId: randomUUID(), question: 'Synthetic: which plan today?', waitSeconds: 0 }, 'toolu_chat_ask');
    assert.equal(asked.status, 'pending');
    const card = f.service.attention.get(asked.questionId);
    assert.equal(card.asker.sessionId, `claude:${coach}`);
    assert.equal(card.asker.attribution, 'confirmed-transcript', 'proven by the transcript, as for any session');
    assert.equal(card.asker.runId, undefined, 'it does not claim a run');
  } finally { await f.close(); }
});

test('the other Board tools work in that chat too, each proven the normal way', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach(), chat = f.helper(coach);
    const ticketCard = await chat.call('board_ask_ticket', { requestId: randomUUID(), ...ticket, waitSeconds: 0 }, 'toolu_chat_ticket');
    assert.equal(ticketCard.status, 'pending');
    assert.equal(f.service.attention.get(ticketCard.questionId).asker.sessionId, `claude:${coach}`);
    assert.equal(f.service.attention.get(ticketCard.questionId).document?.ticket?.subject, ticket.subject);

    const task = f.service.store.createTask('Synthetic Coach work');
    f.service.snapshot = async () => ({ ...demoSnapshot(), tickets: [task], sessions: [{ id: `claude:${coach}` } as any], inputRequests: [], threads: [] });
    const work = await chat.call('board_work', { action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: task.id }, 'toolu_chat_work');
    assert.equal(work.status, 'applied'); assert.equal(work.receipt.assignment.sessionId, `claude:${coach}`);

    assert.deepEqual((await chat.call('board_mailbox', {}, 'toolu_chat_mail')).unread, []);

    const page = await chat.call('board_publish_artifact', { title: 'Synthetic Coach page', project: 'learning', purpose: 'explain', origin: 'work', reason: 'asked', html: '<html><body>Synthetic</body></html>' }, 'toolu_chat_page');
    assert.equal(f.service.pages.get(page.id).title, 'Synthetic Coach page');

    const knowledge = await chat.call('board_knowledge_write', { action: 'apply', requestId: randomUUID(), entity: { kind: 'addition', id: 'coach-note' }, op: 'create', expectedRevision: null, reason: 'A synthetic note.', value: { title: 'Note' } }, 'toolu_chat_note');
    assert.equal(knowledge.status, 'applied');
    assert.deepEqual(knowledge.result.event.actor, { role: 'coach', agentName: 'Coach', provider: 'claude', nativeSessionId: coach });

    // Same site, the other domain: the refusal seen in a real Tutor chat on 2/11.
    const [group, topic] = treeInput().topics;
    const tree = JSON.stringify({ ...treeInput(), topics: [group, { ...topic, homeArtifactId: page.id }] }, null, 1) + '\n';
    writeFileSync(join(f.learning, 'tutor/library/tree.json'), tree);
    const library = await f.helper(f.tutor()).call('board_library', { action: 'apply', command: 'import-tree', requestId: randomUUID(), expectedRevision: null, reason: 'Import a synthetic tree.', sha256: createHash('sha256').update(tree).digest('hex') }, 'toolu_tutor_tree');
    assert.equal(library.status, 'applied'); assert.equal(library.result.actor.nativeSessionId, f.tutor());
  } finally { await f.close(); }
});

test('he can answer that card in the chat itself: the Coach links his message to it', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach(), chat = f.helper(coach);
    const asked = await chat.call('board_ask_human', { requestId: randomUUID(), answerIn: 'chat', question: 'Synthetic: which plan?', waitSeconds: 0 }, 'toolu_chat_ask');
    f.writeHuman(coach, 'h-1', new Date(Date.now() + 1000).toISOString(), 'Plan C.');
    await chat.call('board_link_answer', { questionId: asked.questionId, token: asked.token, revision: 1, quote: 'Plan C.' }, 'toolu_chat_link');
    const card = f.service.attention.get(asked.questionId);
    assert.equal(card.chatAnswer?.text, 'Plan C.'); assert.equal(card.closed?.by, 'source-resolved');
  } finally { await f.close(); }
});

test('a role still cannot propose calendar events from a chat: that tool needs a run', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const response = await f.shared('calendar-propose', {}, f.coach(), 'toolu_chat_calendar');
    assert.equal(response.status, 403); assert.equal((await response.json()).code, 'CALENDAR_MANAGED_ROLE_REQUIRED');
  } finally { await f.close(); }
});

test('while a Board run holds the thread, the shared credential is refused at every call site, and the run\'s own proof still passes', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach(); f.signal();
    const run = await f.startTurn();
    assert.equal(run.input.nativeId, coach);
    // A real transcript line does not help: a stale or copied tool-use id is what this refusal stops.
    f.prove(coach, 'toolu_copied', 'board_ask_human');
    const calls: [string, unknown][] = [['ask', { requestId: randomUUID(), question: 'Forged' }], ['ask', { requestId: randomUUID(), ticket }], ['mailbox', {}], ['mailbox-count', {}],
      ['poll', { questionId: 'input:x' }], ['collect', { questionId: 'input:x' }], ['disconnect', { questionId: 'input:x' }], ['cancel', { questionId: 'input:x' }], ['revise', { questionId: 'input:x' }], ['link-answer', { questionId: 'input:x' }],
      ['calendar-propose', {}], ['work', { action: 'start' }], ['knowledge/write', { action: 'apply' }], ['library/write', { action: 'apply' }]];
    for (const [action, input] of calls) {
      const response = await f.shared(action, input, coach, 'toolu_copied');
      assert.equal(response.status, 403, action); assert.equal((await response.json()).code, CODE, action);
    }
    assert.equal(f.service.attention.list().length, 0);

    const asked = await run.helper.call('board_ask_human', { requestId: randomUUID(), question: 'Synthetic: from the run', waitSeconds: 0 }, 'toolu_run_ask');
    const card = f.service.attention.get(asked.questionId);
    assert.equal(card.asker.attribution, 'connection'); assert.equal(card.asker.runId, f.service.personalAgents.snapshot('coach').lastRun!.id);

    await run.finish();
    // A stale run credential never falls back to the shared path.
    const stale = await fetch(`${f.base}/input-api/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${run.runToken}`, 'X-Master-Board-Input-Version': '2', 'X-Master-Board-Helper-Pid': '43' },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: coach, toolUseId: 'toolu_run_ask' }, input: { requestId: randomUUID(), question: 'Late' } }) });
    assert.equal(stale.status, 403); assert.equal((await stale.json()).code, 'MANAGED_RUN_EXPIRED');

    // After the run, his chat reads the card the run asked: same owner, proven by the transcript, with no run token.
    const read = await f.helper(coach).call('board_await_answer', { questionId: asked.questionId, waitSeconds: 0 }, 'toolu_chat_read');
    assert.equal(read.status, 'pending');
  } finally { await f.close(); }
});

test('a process that only claims the Coach\'s id changes nothing before exact confirmation', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach(), chat = f.helper(coach);
    const real = await chat.call('board_ask_human', { requestId: randomUUID(), question: 'Synthetic: a real card', waitSeconds: 0 }, 'toolu_real');
    // A real tool call of another session proves that session, not the Coach.
    const other = randomUUID(); f.helper(other); f.prove(other, 'toolu_other_session', 'board_mailbox');
    for (const toolUseId of ['toolu_never_written', 'toolu_other_session']) {
      for (const [action, input] of [['mailbox', {}], ['poll', { questionId: real.questionId }], ['cancel', { questionId: real.questionId }]] as [string, unknown][]) {
        const response = await f.shared(action, input, coach, toolUseId);
        if(action==='cancel'){
          assert.equal(response.status,200);assert.equal((await response.json()).status,'verifying');continue;
        }
        assert.equal(response.status, 409, `${action} ${toolUseId}`); assert.equal((await response.json()).code, 'UNCONFIRMED_CALLER', action);
      }
    }
    assert.equal(f.service.attention.get(real.questionId).closed, null);

    const forgedAsk = { requestId: randomUUID(), question: 'Synthetic: forged' }, ask = () => f.shared('ask', forgedAsk, coach, 'toolu_never_written');
    assert.equal((await (await ask()).json()).status, 'verifying', 'not yet proven');
    assert.equal(f.service.attention.list().length, 1, 'no card exists before proof');
    (f.service.inputDelivery as unknown as { now: () => number }).now = () => Date.now() + VERIFICATION_MS + 1;
    await f.service.inputDelivery.verify();
    const failed = await (await ask()).json();
    assert.equal(failed.status, 'delivery-failed'); assert.equal(failed.code, 'VERIFICATION_EXPIRED');
    assert.equal(f.service.attention.list().length, 1, 'never a card');
    assert.equal(f.service.attention.get(real.questionId).closed,null,'unconfirmed cancellations never close the real card');
    assert.equal(f.service.attention.db.prepare("SELECT count(*) AS n FROM input_operations WHERE status='verifying'").get()!.n,0);
    assert.ok(f.service.inputDelivery.incidents().some(incident => incident.declaredSession === `claude:${coach}` && incident.cause === 'VERIFICATION_EXPIRED'), 'the attempt stays visible');

    const task = f.service.store.createTask('Synthetic forged work');
    assert.equal((await (await f.shared('work', { action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: task.id }, coach, 'toolu_never_written')).json()).status, 'verifying');
    assert.equal(f.service.work.list().length, 0);
    assert.equal((await (await f.shared('knowledge/write', { action: 'apply', requestId: randomUUID(), entity: { kind: 'addition', id: 'forged' }, op: 'create', expectedRevision: null, reason: 'Forged.', value: {} }, coach, 'toolu_never_written')).json()).status, 'verifying');
    assert.equal(f.service.knowledge.changes().events.length, 0);
  } finally { await f.close(); }
});

test('a Coach card from chat comes back to that thread: the answer wakes the Coach there and its run collects it', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach();
    const asked = await f.helper(coach).call('board_ask_human', { requestId: randomUUID(), question: 'Synthetic: which plan?', waitSeconds: 0 }, 'toolu_chat_ask');
    const saved = await f.answer(asked.questionId, 'Plan A.');
    assert.equal(saved.answer.roleDelivery.state, 'queued');
    assert.equal(saved.answer.delivery, undefined, 'the role queue carries it: no second generic dispatch');
    assert.equal(f.store.db.prepare('SELECT 1 FROM question_answer_deliveries WHERE question_id=?').get(asked.questionId), undefined);
    const event = f.service.personalAgents.snapshot('coach').events.find(item => item.type === 'decision-answer')!;
    assert.deepEqual(event.payload, { questionId: asked.questionId, revision: 1 });
    assert.deepEqual(await (await f.shared('mailbox-count', {}, coach, 'toolu_chat_ask')).json(), { unread: 1 }, 'the next Board call in the chat says so');

    const run = await f.startTurn();
    assert.equal(run.input.nativeId, coach, 'the same thread that asked');
    assert.equal(run.input.lane, undefined);
    assert.deepEqual(run.input.events.map(item => item.id), [event.id]);
    const received = await run.helper.call('board_await_answer', { questionId: asked.questionId, waitSeconds: 0 }, 'toolu_run_collect');
    assert.equal(received.status, 'answered'); assert.equal(received.answer, 'Plan A.');
    assert.equal(f.service.attention.get(asked.questionId).answer?.collected?.evidence, 'tool-client');
    await run.finish();
    assert.equal(f.service.personalAgents.snapshot('coach').events.find(item => item.id === event.id)!.state, 'completed');
    assert.equal(f.service.personalAgents.snapshot('coach').lastRun!.nativeId, coach);
  } finally { await f.close(); }
});

test('the chat can read that answer itself: then no wake runs', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach(), chat = f.helper(coach);
    const asked = await chat.call('board_ask_human', { requestId: randomUUID(), question: 'Synthetic: which plan?', waitSeconds: 0 }, 'toolu_chat_ask');
    const saved = await f.answer(asked.questionId, 'Plan B.');
    const mail = await chat.call('board_mailbox', {}, 'toolu_chat_mail');
    assert.deepEqual(mail.unread.map((entry: { questionId: string }) => entry.questionId), [asked.questionId]);
    assert.equal(mail.unread[0].answer, 'Plan B.');
    const settled = await chat.call('board_mailbox', { settle: { questionId: asked.questionId, receiptId: saved.answer.requestId, state: 'applied' } }, 'toolu_chat_settle');
    assert.equal(settled.outcome.state, 'applied');
    assert.equal(f.service.personalAgents.snapshot('coach').events.find(item => item.type === 'decision-answer')!.state, 'completed');
    await f.service.personalAgents.pump('coach');
    assert.equal(f.service.personalAgents.snapshot('coach').runs.length, 0);
  } finally { await f.close(); }
});

test('a lane run is unchanged: its own proof works, the shared credential cannot speak for it, and the answer reaches the role', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    f.agents.options.oneThread = false;
    const main = f.coach(), agents = f.service.personalAgents;
    await agents.setMode('coach', { mode: 'manual', requestId: randomUUID() });
    f.signal();
    const run = await f.startTurn(), lane = run.input.nativeId;
    assert.equal(run.input.lane, true); assert.notEqual(lane, main);
    assert.equal(agents.roleOf(lane), null); assert.equal(agents.historicalRoleOf(lane), 'coach');

    const asked = await run.helper.call('board_ask_human', { requestId: randomUUID(), question: 'Synthetic: from the lane', waitSeconds: 0 }, 'toolu_lane_ask');
    const card = f.service.attention.get(asked.questionId);
    assert.equal(card.asker.sessionId, `claude:${lane}`); assert.equal(card.asker.attribution, 'connection'); assert.equal(card.asker.runId, agents.snapshot('coach').lastRun!.id);

    f.prove(lane, 'toolu_lane_copied', 'board_ask_human');
    const forged = await f.shared('ask', { requestId: randomUUID(), question: 'Forged' }, lane, 'toolu_lane_copied');
    assert.equal(forged.status, 403); assert.equal((await forged.json()).code, CODE);

    // The lane holds only its own thread: the conversation he holds beside it stays free.
    const chat = await f.helper(main).call('board_ask_human', { requestId: randomUUID(), question: 'Synthetic: from the chat', waitSeconds: 0 }, 'toolu_main_ask');
    assert.equal(f.service.attention.get(chat.questionId).asker.sessionId, `claude:${main}`);
    await run.finish();

    const saved = await f.answer(asked.questionId, 'Lane answer.');
    assert.equal(saved.answer.roleDelivery.state, 'queued');
    assert.deepEqual(agents.snapshot('coach').events.find(item => item.type === 'decision-answer')!.payload, { questionId: asked.questionId, revision: 1 });
  } finally { await f.close(); }
});

test('a wake that only claimed its turn does not close the thread: Desktop holds it, nothing runs, and the chat still posts', { timeout: 30_000 }, async () => {
  const f = await board(), inspecting = deferred(), held = deferred();
  try {
    const coach = f.coach();
    // A wake looks once before it claims (the thread is free) and again after the claim, where Desktop now holds it.
    let looks = 0;
    Object.assign(f.agents.options, { releaseDesktop: async () => false, assertUnowned: async () => {
      if (++looks === 1) return;
      inspecting.resolve(); await held.promise;
      const error = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); error.owner = 'desktop'; throw error;
    } });
    f.signal();
    const work = f.service.personalAgents.pump('coach');
    await inspecting.promise;
    assert.equal(f.service.personalAgents.snapshot('coach').status, 'running', 'the run row exists while the Board checks who holds the thread');
    const asked = await f.helper(coach).call('board_ask_human', { requestId: randomUUID(), question: 'Synthetic: during the check', waitSeconds: 0 }, 'toolu_chat_ask');
    assert.equal(f.service.attention.get(asked.questionId).asker.attribution, 'confirmed-transcript');
    held.resolve(); await work;
    const snapshot = f.service.personalAgents.snapshot('coach');
    assert.equal(snapshot.lastRun!.status, 'resolved'); assert.equal(snapshot.lastRun!.resolution, 'withdrawn');
    assert.equal(snapshot.events.at(-1)!.state, 'queued', 'the signal waits for the thread');
  } finally { held.resolve(); await f.close(); }
});

test('a credential another server instance issued does not hold the thread', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach(); f.signal();
    const run = await f.startTurn();
    const identity = { provider: 'claude' as const, parentSessionId: coach, toolUseId: 'toolu_after_restart' };
    await assert.rejects(f.service.managedInput.gate(f.token, identity, undefined), new RegExp(CODE));
    const restarted = new ManagedInput(f.service.runtime, f.store.db);
    assert.equal((await restarted.gate(f.token, identity, undefined)).caller, null, 'it could never prove itself to this server, so it speaks for nothing');
    await assert.rejects(restarted.gate(run.runToken, identity, '43'), /MANAGED_RUN_EXPIRED/, 'and its own credential stays dead');
    await run.finish();
  } finally { await f.close(); }
});

const pastDeadline = (delivery: unknown) => { (delivery as { now: () => number }).now = () => Date.now() + VERIFICATION_MS + 1; };

test('a card whose proof arrives during a Board turn stays absent, and the turn\'s end publishes it', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach(), input = { requestId: randomUUID(), question: 'Synthetic: asked before the turn' }, id = `input:${input.requestId}`;
    const asked = await (await f.shared('ask', input, coach, 'toolu_late')).json();
    assert.equal(asked.status, 'verifying'); assert.equal(f.service.attention.list().length, 0);
    f.signal();
    const run = await f.startTurn();
    f.prove(coach, 'toolu_late', 'board_ask_human');
    await f.service.inputDelivery.verify();
    assert.equal(f.service.attention.list().length, 0, 'the proof exists, but the run holds the thread');
    for (const [action, body] of [['poll', { questionId: id, token: asked.token }], ['ask', input]] as [string, unknown][]) {
      const refused = await f.shared(action, body, coach, 'toolu_late');
      assert.equal(refused.status, 403, action); assert.equal((await refused.json()).code, CODE, action);
    }
    assert.equal(f.service.attention.list().length, 0);

    await run.finish();
    await f.service.inputDelivery.verify();
    const card = f.service.attention.get(id);
    assert.equal(card.asker.sessionId, `claude:${coach}`); assert.equal(card.asker.attribution, 'confirmed-transcript'); assert.equal(card.asker.runId, undefined);
    const polled = await f.shared('poll', { questionId: id, token: asked.token }, coach, 'toolu_late');
    assert.equal(polled.status, 200); assert.equal((await polled.json()).id, id);
  } finally { await f.close(); }
});

test('a turn that outlasts the deadline ends that card: never published, and the failure is visible', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach(), input = { requestId: randomUUID(), question: 'Synthetic: asked before a long turn' };
    assert.equal((await (await f.shared('ask', input, coach, 'toolu_late')).json()).status, 'verifying');
    f.signal();
    const run = await f.startTurn();
    f.prove(coach, 'toolu_late', 'board_ask_human');
    await f.service.inputDelivery.verify();
    assert.equal(f.service.attention.list().length, 0, 'the proof exists, but the run holds the thread');
    pastDeadline(f.service.inputDelivery);
    await f.service.inputDelivery.verify();
    assert.equal(f.service.attention.list().length, 0);
    await run.finish();
    await f.service.inputDelivery.verify();
    assert.equal(f.service.attention.list().length, 0, 'the turn ended, and the proof is there, but the deadline has passed');
    const failed = await (await f.shared('ask', input, coach, 'toolu_late')).json();
    assert.equal(failed.status, 'delivery-failed'); assert.equal(failed.code, 'VERIFICATION_EXPIRED');
    assert.ok(f.service.inputDelivery.incidents().some(incident => incident.declaredSession === `claude:${coach}` && incident.cause === 'VERIFICATION_EXPIRED'));
  } finally { await f.close(); }
});

test('the old helper path checks the turn again before it publishes', { timeout: 30_000 }, async () => {
  const f = await board(), entered = deferred(), proceed = deferred();
  try {
    const coach = f.coach(), delivery = f.service.inputDelivery as unknown as { confirm: (home: string, identity: unknown) => Promise<unknown> }, confirm = delivery.confirm;
    delivery.confirm = async (home, identity) => { entered.resolve(); await proceed.promise; return confirm(home, identity); };
    f.prove(coach, 'toolu_legacy', 'board_ask_human');
    const pending = f.shared('ask', { requestId: randomUUID(), question: 'Synthetic: old helper' }, coach, 'toolu_legacy', {});
    await entered.promise;
    f.signal();
    const run = await f.startTurn();
    proceed.resolve();
    const refused = await pending;
    assert.equal(refused.status, 403); assert.equal((await refused.json()).code, CODE);
    assert.equal(f.service.attention.list().length, 0);
    await run.finish();
  } finally { proceed.resolve(); await f.close(); }
});

/** A role's own ticket, in a snapshot this test can pause. */
const workFixture = (f: Awaited<ReturnType<typeof board>>, pause: () => Promise<void> = async () => {}) => {
  const task = f.service.store.createTask('Synthetic late work');
  f.service.snapshot = async () => { await pause(); return { ...demoSnapshot(), tickets: [task], sessions: [{ id: `claude:${f.coach()}` } as any], inputRequests: [], threads: [] }; };
  return { action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: task.id };
};

test('a work declaration proven during a Board turn waits for the turn, then applies; its deadline ends it otherwise', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach(), input = workFixture(f);
    const waiting = await (await f.shared('work', input, coach, 'toolu_late_work')).json();
    assert.equal(waiting.status, 'verifying');
    f.signal();
    const run = await f.startTurn();
    f.prove(coach, 'toolu_late_work', 'board_work');
    await f.service.workDelivery.verify();
    assert.equal(f.service.work.list().length, 0, 'the proof exists, but the run holds the thread');
    const receipt = { action: 'receipt', requestId: input.requestId, token: waiting.token };
    const refused = await f.shared('work', receipt, coach, 'toolu_late_work');
    assert.equal(refused.status, 403); assert.equal((await refused.json()).code, CODE);

    await run.finish();
    await f.service.workDelivery.verify();
    assert.equal(f.service.work.list().length, 1);
    const applied = await (await f.shared('work', receipt, coach, 'toolu_late_work')).json();
    assert.equal(applied.status, 'applied'); assert.equal(applied.receipt.assignment.sessionId, `claude:${coach}`);
  } finally { await f.close(); }
  const late = await board();
  try {
    const coach = late.coach(), input = workFixture(late);
    const waiting = await (await late.shared('work', input, coach, 'toolu_late_work')).json();
    late.signal();
    const run = await late.startTurn();
    late.prove(coach, 'toolu_late_work', 'board_work');
    (late.service.workDelivery as unknown as { now: () => number }).now = () => Date.now() + 121_000;
    await late.service.workDelivery.verify();
    await run.finish();
    await late.service.workDelivery.verify();
    assert.equal(late.service.work.list().length, 0);
    const failed = await (await late.shared('work', { action: 'receipt', requestId: input.requestId, token: waiting.token }, coach, 'toolu_late_work')).json();
    assert.equal(failed.status, 'failed'); assert.equal(failed.code, 'WORK_VERIFICATION_EXPIRED');
  } finally { await late.close(); }
});

test('a Board turn that starts while a work declaration is prepared stops the write; it applies after the turn', { timeout: 30_000 }, async () => {
  const f = await board(), entered = deferred(), proceed = deferred();
  try {
    const coach = f.coach(), input = workFixture(f, async () => { entered.resolve(); await proceed.promise; });
    f.prove(coach, 'toolu_work', 'board_work');
    const pending = f.shared('work', input, coach, 'toolu_work');
    await entered.promise;
    f.signal();
    const run = await f.startTurn();
    proceed.resolve();
    const refused = await pending;
    assert.equal(refused.status, 403); assert.equal((await refused.json()).code, CODE);
    assert.equal(f.service.work.list().length, 0);
    await run.finish();
    await f.service.workDelivery.verify();
    assert.equal(f.service.work.list().length, 1, 'the declaration waited; a retry of the same requestId reads its result');
  } finally { proceed.resolve(); await f.close(); }
});

const note = (id: string) => ({ action: 'apply', requestId: randomUUID(), entity: { kind: 'addition', id }, op: 'create', expectedRevision: null, reason: 'A synthetic note.', value: { title: 'Note' } });

test('a knowledge write proven during a Board turn is not applied: its receipt is refused until the turn ends', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach(), input = note('late-note');
    const waiting = await (await f.shared('knowledge/write', input, coach, 'toolu_late_note')).json();
    assert.equal(waiting.status, 'verifying');
    f.signal();
    const run = await f.startTurn();
    f.prove(coach, 'toolu_late_note', 'board_knowledge_write');
    const receipt = { action: 'receipt', requestId: input.requestId, token: waiting.token };
    const refused = await f.shared('knowledge/write', receipt, coach, 'toolu_late_note');
    assert.equal(refused.status, 403); assert.equal((await refused.json()).code, CODE);
    assert.equal(f.service.knowledge.changes().events.length, 0);

    await run.finish();
    const applied = await (await f.shared('knowledge/write', receipt, coach, 'toolu_late_note')).json();
    assert.equal(applied.status, 'applied'); assert.equal(applied.result.event.actor.nativeSessionId, coach);
    assert.equal(f.service.knowledge.changes().events.length, 1);
  } finally { await f.close(); }
});

test('a Board turn that starts while a knowledge write reads its actor stops the write; the same request applies after the turn', { timeout: 30_000 }, async () => {
  for (const pendingFirst of [false, true]) {
    const f = await board(), entered = deferred(), proceed = deferred();
    try {
      const coach = f.coach(), input = note('raced-note'), stamp = f.service.knowledgeActor.bind(f.service);
      // The receipt route: the write already waits, with its proof not yet read.
      const waiting = pendingFirst ? await (await f.shared('knowledge/write', input, coach, 'toolu_note')).json() : null;
      f.service.knowledgeActor = async caller => { entered.resolve(); await proceed.promise; return stamp(caller); };
      f.prove(coach, 'toolu_note', 'board_knowledge_write');
      const body = waiting ? { action: 'receipt', requestId: input.requestId, token: waiting.token } : input;
      const pending = f.shared('knowledge/write', body, coach, 'toolu_note');
      await entered.promise;
      f.signal();
      const run = await f.startTurn();
      proceed.resolve();
      const refused = await pending;
      assert.equal(refused.status, 403); assert.equal((await refused.json()).code, CODE);
      assert.equal(f.service.knowledge.changes().events.length, 0);
      await run.finish();
      const applied = await (await f.shared('knowledge/write', input, coach, 'toolu_note')).json();
      assert.equal(applied.status, 'applied'); assert.equal(f.service.knowledge.changes().events.length, 1);
    } finally { proceed.resolve(); await f.close(); }
  }
});

// The turn walk: every action on the input route, in the two ways a Board turn can meet it.
type Board = Awaited<ReturnType<typeof board>>;
interface WalkCall { route: string; input: unknown; toolUseId: string; tool: string; waits?: true; noProofRead?: true; pauseAt?: 'message'; after?: (status: number, body: any) => void }
const SECRET = 'Private answer.';
const newId = () => `toolu_${randomUUID().replaceAll('-', '')}`;
/** A real card of the Coach, asked in its chat. The shared token and request come back for the calls that need them. */
const chatCard = async (f: Board, answered = false) => {
  const requestId = randomUUID(), question = 'Synthetic: a chat card';
  const asked = await f.helper(f.coach()).call('board_ask_human', { requestId, question, waitSeconds: 0 }, newId());
  const saved = answered ? await f.answer(asked.questionId, SECRET) : null;
  return { id: asked.questionId as string, token: asked.token as string, requestId, question, receiptId: saved?.answer.requestId as string };
};
const pendingWrite = async (f: Board, route: string, input: unknown) => {
  const toolUseId = newId(), waiting = await (await f.shared(route, input, f.coach(), toolUseId)).json();
  assert.equal(waiting.status, 'verifying');
  return { toolUseId, token: waiting.token as string };
};
const libraryImport = (f: Board) => {
  const page = f.service.pages.publish({ title: 'Synthetic topic home', html: '<html><body>Synthetic</body></html>', project: 'learning', purpose: 'explain', origin: 'work' }, { provider: 'claude', sessionId: randomUUID(), path: null });
  const [group, topic] = treeInput().topics, tree = JSON.stringify({ ...treeInput(), topics: [group, { ...topic, homeArtifactId: page.id }] }, null, 1) + '\n';
  writeFileSync(join(f.learning, 'tutor/library/tree.json'), tree);
  return { action: 'apply', command: 'import-tree', requestId: randomUUID(), expectedRevision: null, reason: 'Import a synthetic tree.', sha256: createHash('sha256').update(tree).digest('hex') };
};
const decision = { schema: 'board.question/1', format: 'open', purpose: 'decision', subject: 'other', comesFrom: 'A synthetic test.', standsNow: 'Nothing runs.', title: 'Synthetic revision', ask: 'Which synthetic example?', why: 'Choose a fixture.', accepts: { text: true } };
/** A free-mode group with the Coach as a real member and one message from Owner that names nobody (so nothing is woken). */
const walkRoom = (f: Board) => {
  const coach = `claude:${f.coach()}`;
  const room = f.service.rooms.create({ mode: 'free', title: 'Synthetic walk group', members: [{ sessionId: coach, join: 'direct' }], requestId: randomUUID() }, new Map([[coach, 'Coach']]));
  f.service.rooms.post(room.id, { text: 'Synthetic context.', requestId: randomUUID() });
  return room.id;
};
/** Each key starts with the route or action, then its variant. */
const WALK: Record<string, (f: Board) => Promise<WalkCall>> = {
  'ask: a new card': async () => ({ route: 'ask', input: { requestId: randomUUID(), question: 'Synthetic: a new card' }, toolUseId: newId(), tool: 'board_ask_human', waits: true }),
  'ask: a retry of an answered card': async f => {
    const card = await chatCard(f, true);
    return { route: 'ask', input: { requestId: card.requestId, question: card.question }, toolUseId: newId(), tool: 'board_ask_human', waits: true, after: (status, body) => { assert.equal(status, 200); assert.equal(body.answer.rendered, SECRET, 'after the turn the retry reads its answer'); } };
  },
  'mailbox-count': async () => ({ route: 'mailbox-count', input: {}, toolUseId: newId(), tool: 'board_mailbox', noProofRead: true }),
  'mailbox: read': async f => { await chatCard(f, true); return { route: 'mailbox', input: {}, toolUseId: newId(), tool: 'board_mailbox' }; },
  'mailbox: settle': async f => {
    const card = await chatCard(f, true);
    return { route: 'mailbox', input: { settle: { questionId: card.id, receiptId: card.receiptId, state: 'applied' } }, toolUseId: newId(), tool: 'board_mailbox' };
  },
  'link-answer: during its proof': async f => {
    const card = await chatCard(f); f.writeHuman(f.coach(), `h-${randomUUID()}`, new Date(Date.now() + 1000).toISOString(), 'Plan C.');
    return { route: 'link-answer', input: { questionId: card.id, revision: 1, quote: 'Plan C.' }, toolUseId: newId(), tool: 'board_link_answer' };
  },
  'link-answer: during its message read': async f => {
    const card = await chatCard(f); f.writeHuman(f.coach(), `h-${randomUUID()}`, new Date(Date.now() + 1000).toISOString(), 'Plan D.');
    return { route: 'link-answer', input: { questionId: card.id, revision: 1, quote: 'Plan D.' }, toolUseId: newId(), tool: 'board_link_answer', pauseAt: 'message' };
  },
  poll: async f => { const card = await chatCard(f, true); return { route: 'poll', input: { questionId: card.id }, toolUseId: newId(), tool: 'board_await_answer' }; },
  collect: async f => { const card = await chatCard(f, true); return { route: 'collect', input: { questionId: card.id, receiptId: card.receiptId }, toolUseId: newId(), tool: 'board_await_answer' }; },
  disconnect: async f => { const card = await chatCard(f); return { route: 'disconnect', input: { questionId: card.id }, toolUseId: newId(), tool: 'board_await_answer' }; },
  cancel: async f => { const card = await chatCard(f); return { route: 'cancel', input: { questionId: card.id }, toolUseId: newId(), tool: 'board_cancel_question' }; },
  revise: async f => { const card = await chatCard(f); return { route: 'revise', input: { questionId: card.id, revision: 1, document: decision }, toolUseId: newId(), tool: 'board_revise_question' }; },
  'calendar-propose': async () => ({ route: 'calendar-propose', input: {}, toolUseId: newId(), tool: 'board_ask_human', noProofRead: true, after: (status, body) => { assert.equal(status, 403); assert.equal(body.code, 'CALENDAR_MANAGED_ROLE_REQUIRED'); } }),
  'work: a new declaration': async f => ({ route: 'work', input: workFixture(f), toolUseId: newId(), tool: 'board_work' }),
  'work: a receipt': async f => {
    const input = workFixture(f), pending = await pendingWrite(f, 'work', input);
    return { route: 'work', input: { action: 'receipt', requestId: input.requestId, token: pending.token }, toolUseId: pending.toolUseId, tool: 'board_work' };
  },
  'knowledge/write: a new write': async () => ({ route: 'knowledge/write', input: note('walk-note'), toolUseId: newId(), tool: 'board_knowledge_write' }),
  'knowledge/write: a receipt': async f => {
    const input = note('walk-note'), pending = await pendingWrite(f, 'knowledge/write', input);
    return { route: 'knowledge/write', input: { action: 'receipt', requestId: input.requestId, token: pending.token }, toolUseId: pending.toolUseId, tool: 'board_knowledge_write' };
  },
  // #497 phase 2: mock-zephyr evidence is the Tutor's alone: the proven Coach is refused by role, with no record content in the refusal.
  'library/evidence: a Coach write': async () => ({ route: 'library/evidence', input: { action: 'evidence', records: [{ kind: 'mock', at: '2026-11-19T16:24:00+01:00', interview: "synthetic-zephyr", round: 'synthetic round', question: 'Q1', concept: 'retry', result: 'fail', help: 'none', graders: ['tutor'], agreed: true, ref: '/artifacts/synthetic#q1' }] }, toolUseId: newId(), tool: 'board_library',
    after: (status, body) => { assert.equal(status, 403); assert.equal(body.code, 'CONCEPT_EVIDENCE_TUTOR_ONLY'); assert.equal(JSON.stringify(body).includes("synthetic-zephyr"), false); } }),
  // The night block (#158) answers only the Tutor: after the turn, the proven Coach is refused by role, never by a declared id.
  'night-block: a Coach read': async () => ({ route: 'night-block', input: { action: 'read' }, toolUseId: newId(), tool: 'board_night_block',
    after: (status, body) => { assert.equal(status, 403); assert.equal(body.code, 'NIGHT_BLOCK_TUTOR_ONLY'); assert.equal(JSON.stringify(body).includes('"items"'), false); } }),
  // The brief link (#266): only the Tutor writes course links; the proven Coach is refused by role, never by a declared id.
  // Since #276 the Coach reads the brief and writes its triage notes (action note).
  'brief-link: a Coach course-link write': async () => ({ route: 'brief-link', input: { action: 'write', date: '2026-11-11', links: [{ itemId: 'entry-1', link: 'none' }] }, toolUseId: newId(), tool: 'board_brief_link',
    after: (status, body) => { assert.equal(status, 403); assert.equal(body.code, 'BRIEF_LINK_TUTOR_ONLY'); assert.equal(JSON.stringify(body).includes('"entries"'), false); } }),
  // board_practice (#445): a search runs gate.check() after the proof, so a turn refuses it; after the turn it answers.
  'practice: a search': async () => ({ route: 'practice', input: { action: 'search' }, toolUseId: newId(), tool: 'board_practice' }),
  // board_project (#193): a proven caller creates a local project; during a turn the run alone speaks for its thread.
  'project: a create': async () => ({ route: 'project', input: { action: 'create', title: 'Synthetic walk project', requestId: randomUUID() }, toolUseId: newId(), tool: 'board_project' }),
  // board_work_item (15/11): a proven caller replaces a local task body with the revision it read.
  'work-item: a body write': async f => {
    const task = f.service.store.createTask('Synthetic walk task', '');
    return { route: 'work-item', input: { action: 'body', item: task.id, body: 'Synthetic body', expectedRevision: bodyRevision('') }, toolUseId: newId(), tool: 'board_work_item' };
  },
  // Group tools (#279): the Coach as a real member of a group, proven like board_project; a turn holds its thread.
  'rooms/read: a range read': async f => ({ route: 'rooms/read', input: { roomId: walkRoom(f), fromSeq: 0 }, toolUseId: newId(), tool: 'board_room_read' }),
  'rooms/post: a reply': async f => {
    const roomId = walkRoom(f); f.service.rooms.read(roomId, `claude:${f.coach()}`);
    return { route: 'rooms/post', input: { roomId, text: 'Synthetic reply', requestId: randomUUID() }, toolUseId: newId(), tool: 'board_room_post', after: status => assert.equal(status, 201) };
  },
  'rooms/needs-you: a question': async f => ({ route: 'rooms/needs-you', input: { roomId: walkRoom(f), question: 'Synthetic: which plan?', requestId: randomUUID() }, toolUseId: newId(), tool: 'board_room_needs_you', after: status => assert.equal(status, 201) }),
  'library/write: a new import': async f => ({ route: 'library/write', input: libraryImport(f), toolUseId: newId(), tool: 'board_library' }),
  'library/write: a receipt': async f => {
    const input = libraryImport(f), pending = await pendingWrite(f, 'library/write', input);
    return { route: 'library/write', input: { action: 'receipt', requestId: input.requestId, token: pending.token }, toolUseId: pending.toolUseId, tool: 'board_library' };
  },
};
/** Shared reads: on the shared credential they claim no identity and return only shared data. */
const SHARED_READS: Record<string, unknown> = { 'knowledge/changes': {}, 'library/read': { action: 'read', target: 'tree' }, examples: { kind: 'card' } };
// Native hooks use their own envelope. Their managed-role exclusion is tested separately below.
const HOOK_ROUTES = ['answers/fresh', 'answers/ack'];

test('turn walk: answers/fresh never collects a managed role answer, before or during its turn', async () => {
  const f = await board();
  try {
    const card = await chatCard(f, true), sessionId = f.coach();
    const post = () => f.api.request(`${f.base}/input-api/answers/fresh`, { method: 'POST', headers: {
      'Content-Type': 'application/json', Authorization: `Bearer ${f.token}`,
    }, body: JSON.stringify({ provider: 'claude', sessionId, transcriptPath: join(f.service.runtime.home, '.claude/projects/synthetic', `${sessionId}.jsonl`) }) });
    const ack = () => f.api.request(`${f.base}/input-api/answers/ack`,{method:'POST',headers:{
      'Content-Type':'application/json',Authorization:`Bearer ${f.token}`,
    },body:JSON.stringify({sessionId,transcriptPath:join(f.service.runtime.home,'.claude/projects/synthetic',`${sessionId}.jsonl`),offerIds:[]})});
    assert.deepEqual(await (await post()).json(), { answers: [], context: '' });
    assert.deepEqual(await (await ack()).json(),{confirmed:0});
    f.signal();const run = await f.startTurn(), before = f.state();
    const response = await post();assert.equal(response.status, 200);assert.deepEqual(await response.json(), { answers: [], context: '' });
    assert.deepEqual(await (await ack()).json(),{confirmed:0});
    assert.equal(f.state(), before);assert.equal(f.service.attention.get(card.id).answer!.collected, null);
    await run.finish();
  } finally { await f.close(); }
});

test('the turn walk covers every POST route under /input-api/ and every action, so a new one fails here until it has a case', async () => {
  const f = await board();
  try {
    const routes = f.api.routes.filter(route => route.method === 'POST' && route.path.startsWith('/input-api/')).map(route => route.path.slice('/input-api/'.length));
    assert.ok(routes.includes(':action'));
    const expected = [...new Set(routes.flatMap(path => path === ':action' ? [...INPUT_ACTIONS] : [path]))].sort();
    assert.deepEqual([...new Set([...Object.keys(WALK).map(name => name.split(':')[0]), ...Object.keys(SHARED_READS), ...HOOK_ROUTES])].sort(), expected);
    const unknown = await f.shared('not-an-action', {}, f.coach(), newId());
    assert.equal(unknown.status, 404, 'an action outside the list never runs'); assert.equal((await unknown.json()).code, 'UNKNOWN_INPUT_ACTION');
  } finally { await f.close(); }
});

for (const [name, setup] of Object.entries(WALK)) {
  for (const timing of ['the turn already runs', 'the turn starts during the call\'s async read'] as const) {
    test(`turn walk: ${name}, when ${timing}`, { timeout: 30_000 }, async t => {
      const f = await board();
      let release = () => {};
      try {
        const coach = f.coach(), call = await setup(f);
        if (timing !== 'the turn already runs' && call.noProofRead) { t.skip('this action has no async read'); return; }
        // A real transcript line: only the turn can refuse this call.
        f.prove(coach, call.toolUseId, call.tool); f.signal();
        const send = (toolUseId: string) => f.shared(call.route, call.input, coach, toolUseId);
        let run: Awaited<ReturnType<Board['startTurn']>>, before: string, response: Response;
        if (timing === 'the turn already runs') {
          run = await f.startTurn(); before = f.state(); response = await send(call.toolUseId);
        } else {
          const pause = call.pauseAt === 'message' ? f.pauseMessageRead() : f.pauseProofs();
          release = () => pause.proceed.resolve(); before = f.state();
          const pending = send(call.toolUseId);
          await pause.entered.promise;
          run = await f.startTurn(); release(); response = await pending;
        }
        const text = await response.text();
        assert.equal(f.state(), before, 'nothing changed during the turn');
        assert.doesNotMatch(text, new RegExp(SECRET), 'no answer left during the turn');
        const body = JSON.parse(text);
        if (!(call.waits && body.status === 'verifying')) { assert.equal(response.status, 403, text); assert.equal(body.code, CODE, text); }
        await run.finish();

        // The refusal ends with the turn.
        const again = newId(); f.prove(coach, again, call.tool);
        const after = await send(again), afterBody = await after.json();
        if (call.after) call.after(after.status, afterBody);
        else assert.equal(after.status, 200, JSON.stringify(afterBody));
      } finally { release(); await f.close(); }
    });
  }
}

for (const [route, input] of Object.entries(SHARED_READS)) {
  test(`turn walk: ${route} stays a shared read during a turn`, { timeout: 30_000 }, async () => {
    const f = await board();
    try {
      f.signal();
      const run = await f.startTurn(), response = await f.shared(route, input, f.coach(), newId());
      assert.equal(response.status, 200);
      await run.finish();
    } finally { await f.close(); }
  });
}

test('every method of the card store that acts for a caller runs the turn check, so a new route cannot forget it', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach(), card = await chatCard(f, true), attention = f.service.attention;
    const caller: Caller = { sessionId: `claude:${coach}`, parent: coach, toolUseId: 'toolu_store_walk', attribution: 'confirmed-transcript' };
    const calls: Record<string, () => unknown> = {
      ask: () => attention.ask(caller, { requestId: randomUUID(), question: 'Synthetic' }),
      assertOwner: () => attention.assertOwner(card.id, caller),
      revise: () => attention.revise(card.id, caller, 1, decision),
      linkChatAnswer: () => attention.linkChatAnswer(card.id, caller, { revision: 1, message: { at: new Date().toISOString(), text: 'Plan', id: 'h-1' } }),
      touch: () => attention.touch(card.id, caller),
      collect: () => attention.collect(card.id, caller, card.receiptId),
      collectInTransaction: () => attention.collectInTransaction(card.id, caller, card.receiptId),
      mailbox: () => attention.mailbox(caller),
      settleAnswer: () => attention.settleAnswer(card.id, caller, { receiptId: card.receiptId, state: 'applied' }),
      disconnect: () => attention.disconnect(card.id, caller),
    };
    const proto = AttentionStore.prototype as unknown as Record<string, unknown>;
    // Board workers and settings proposals use this one. It is not on the input route.
    // Read-only helpers: `mail` filters for mailbox, which runs the check. `unreadCount` only counts; its route runs gate.check() first.
    // #464: `unread` only lists, like `unreadCount`. `noteRoleMove` is private and runs after `assertOwner` or `mailbox` checked.
    // #463: `feedbackFor` only lists feedback waiting for a reply, like `unread`; its callers (`mailbox`, and the mailbox-count route after gate.check()) run the check first.
    const internal = new Set(['askInTransaction', 'mail', 'unreadCount', 'unread', 'noteRoleMove', 'feedbackFor']);
    const takesCaller = Object.getOwnPropertyNames(proto).filter(name => !internal.has(name) && /\bcaller\b/.test(String(proto[name]).split('{')[0]));
    assert.deepEqual(takesCaller.sort(), Object.keys(calls).sort(), 'a new method that takes a caller must join this walk');
    f.signal();
    const run = await f.startTurn(), before = f.state();
    for (const [name, call] of Object.entries(calls)) assert.throws(call, new RegExp(CODE), name);
    assert.equal(f.state(), before);
    await run.finish();
    assert.doesNotThrow(() => attention.touch(card.id, caller), 'the check ends with the turn');
    // A Board worker's card is not a caller on the input route.
    assert.doesNotThrow(() => { f.store.db.exec('BEGIN IMMEDIATE'); attention.askInTransaction({ ...caller, toolUseId: 'settings-proposal', attribution: 'connection' }, { requestId: randomUUID(), question: 'Synthetic' }); f.store.db.exec('COMMIT'); });
  } finally { await f.close(); }
});

test('a run\'s own proof passes the same check on each path, and a run that ends during its async reads writes nothing', { timeout: 30_000 }, async () => {
  const f = await board();
  try {
    const coach = f.coach(), card = await chatCard(f, true); f.signal();
    const run = await f.startTurn();
    assert.equal((await run.helper.call('board_mailbox', {}, newId())).unread.length, 1);
    const received = await run.helper.call('board_await_answer', { questionId: card.id, waitSeconds: 0 }, newId());
    assert.equal(received.status, 'answered');
    const asked = await run.helper.call('board_ask_human', { requestId: randomUUID(), answerIn: 'chat', question: 'Synthetic: from the run', waitSeconds: 0 }, newId());
    f.writeHuman(coach, 'h-run', new Date(Date.now() + 1000).toISOString(), 'Plan E.');
    const linked = await run.helper.call('board_link_answer', { questionId: asked.questionId, revision: 1, quote: 'Plan E.' }, newId());
    assert.equal(linked.chatAnswer.text, 'Plan E.');
    const note2 = await run.helper.call('board_knowledge_write', note('run-note'), newId());
    assert.equal(note2.status, 'applied');
    const started = await run.helper.call('board_work', workFixture(f), newId());
    assert.equal(started.status, 'applied');

    // This run now ends while board_link_answer reads the message. Its card stays open.
    const open = await run.helper.call('board_ask_human', { requestId: randomUUID(), answerIn: 'chat', question: 'Synthetic: late link', waitSeconds: 0 }, newId());
    f.writeHuman(coach, 'h-late', new Date(Date.now() + 1000).toISOString(), 'Plan F.');
    const pause = f.pauseMessageRead();
    const late = run.helper.call('board_link_answer', { questionId: open.questionId, revision: 1, quote: 'Plan F.' }, newId());
    await pause.entered.promise;
    await run.finish();
    pause.proceed.resolve();
    await assert.rejects(late, /MANAGED_RUN_/);
    assert.equal(f.service.attention.get(open.questionId).chatAnswer, undefined);
    assert.equal(f.service.attention.get(open.questionId).closed, null);
  } finally { await f.close(); }
});

test('a run that ends during its work declaration\'s snapshot read writes nothing', { timeout: 30_000 }, async () => {
  const f = await board(), entered = deferred(), proceed = deferred();
  try {
    const input = workFixture(f, async () => { entered.resolve(); await proceed.promise; }); f.signal();
    const run = await f.startTurn();
    const late = run.helper.call('board_work', input, newId());
    await entered.promise;
    await run.finish();
    proceed.resolve();
    await assert.rejects(late, /MANAGED_RUN_/);
    assert.equal(f.service.work.list().length, 0);
  } finally { proceed.resolve(); await f.close(); }
});


test('#526: the Tutor writes a round summary and replaces it; a Coach, a bad item and an unknown concept write nothing', { timeout: 60_000 }, async () => {
  const f = await board();
  try {
    const tutor = f.helper(f.tutor());
    const round = (over: Record<string, unknown> = {}) => ({ interview: 'mock-2026-01-01-a', round: 'round-1', at: '2026-01-01T10:00:00+01:00', ref: '/artifacts/synthetic-debrief', scores: [{ name: 'correctness', score: 3 }], gaps: ['Missed the bound'], secondGrader: { agreed: false }, ...over });
    const count = () => (f.service.store.db.prepare('SELECT COUNT(*) AS n FROM mock_rounds').get() as { n: number }).n;
    assert.deepEqual(await tutor.call('board_library', { action: 'evidence', rounds: [round()] }, 'toolu_mr_1'), { status: 'recorded', rounds: [{ interview: 'mock-2026-01-01-a', round: 'round-1', outcome: 'inserted' }] });
    const again = await tutor.call('board_library', { action: 'evidence', rounds: [round({ scores: [{ name: 'correctness', score: 4 }] })] }, 'toolu_mr_2');
    assert.deepEqual(again.rounds, [{ interview: 'mock-2026-01-01-a', round: 'round-1', outcome: 'updated', replaced: true, previousScores: [{ name: 'correctness', score: 3 }] }]);
    assert.equal(count(), 1);
    // A Coach is refused by role; a score of 5 or a missing field refuses the call; one bad item beside a good one writes nothing.
    await assert.rejects(f.helper(f.coach()).call('board_library', { action: 'evidence', rounds: [round({ round: 'coach' })] }, 'toolu_mr_coach'), /CONCEPT_EVIDENCE_TUTOR_ONLY/);
    await assert.rejects(tutor.call('board_library', { action: 'evidence', rounds: [round({ round: 'r2' }), round({ round: 'r3', scores: [{ name: 'x', score: 5 }] })] }, 'toolu_mr_5'), /CONCEPT_EVIDENCE_INVALID/);
    await assert.rejects(tutor.call('board_library', { action: 'evidence' }, 'toolu_mr_none'), /CONCEPT_EVIDENCE_INVALID/);
    assert.equal(count(), 1);
    // Records with an unknown concept refuse the call, and the round in the same call is not written.
    await assert.rejects(tutor.call('board_library', { action: 'evidence', rounds: [round({ round: 'r4' })], records: [{ kind: 'mock', at: '2026-01-01T09:00:00+01:00', interview: 'mock-2026-01-01-a', round: 'r4', question: 'Q1', concept: 'not-a-topic', result: 'fail', help: 'none', graders: ['tutor'], agreed: true, ref: '/artifacts/synthetic-debrief' }] }, 'toolu_mr_unknown'), /CONCEPT_UNKNOWN/);
    assert.equal(count(), 1);
  } finally { await f.close(); }
});

test('#497 phase 2: the Tutor records mock evidence and reads it back; another caller is refused; an unknown concept writes nothing', { timeout: 60_000 }, async () => {
  const f = await board();
  try {
    const page = f.service.pages.publish({ title: 'Synthetic topic home', html: '<html><body>Synthetic</body></html>', project: 'learning', purpose: 'explain', origin: 'work' }, { provider: 'claude', sessionId: randomUUID(), path: null });
    const [group, topic] = treeInput().topics, tree = JSON.stringify({ ...treeInput(), topics: [group, { ...topic, homeArtifactId: page.id }] }, null, 1) + '\n';
    writeFileSync(join(f.learning, 'tutor/library/tree.json'), tree);
    const tutor = f.helper(f.tutor());
    assert.equal((await tutor.call('board_library', { action: 'apply', command: 'import-tree', requestId: randomUUID(), expectedRevision: null, reason: 'Import a synthetic tree.', sha256: createHash('sha256').update(tree).digest('hex') }, 'toolu_ev_tree')).status, 'applied');
    const record = (over: Record<string, unknown> = {}) => ({ kind: 'mock', at: '2026-11-19T16:24:00+01:00', interview: "synthetic-zephyr", round: 'synthetic round', question: 'Q1', concept: 'retry', result: 'fail', help: 'none', graders: ['tutor', 'second-blind'], agreed: true, ref: '/artifacts/synthetic-debrief#q1', ...over });
    const count = () => (f.service.store.db.prepare('SELECT COUNT(*) AS n FROM concept_evidence').get() as { n: number }).n;
    // An unknown concept id refuses the whole call and writes nothing, even beside a good record.
    await assert.rejects(tutor.call('board_library', { action: 'evidence', records: [record(), record({ question: 'Q2', concept: 'not-a-topic' })] }, 'toolu_ev_bad'), /CONCEPT_UNKNOWN[^]*not-a-topic/);
    assert.equal(count(), 0);
    // A mock fail puts the concept at 1; the deciding evidence is the mock, linked to its debrief.
    const first = await tutor.call('board_library', { action: 'evidence', records: [record()] }, 'toolu_ev_1');
    assert.deepEqual(first, { status: 'recorded', inserted: 1, updated: 0, unchanged: 0, records: [{ interview: "synthetic-zephyr", question: 'Q1', concept: 'retry', outcome: 'inserted' }] });
    const read = await tutor.call('board_library', { action: 'state', concepts: ['retry'] }, 'toolu_ev_read');
    assert.deepEqual([read.concepts[0].degree, read.concepts[0].degreeName, read.concepts[0].evidence], [1, 'Seen, or tried and not passed', { kind: 'mock', at: '2026-11-19T16:24:00+01:00', link: '/artifacts/synthetic-debrief#q1' }]);
    assert.equal(read.concepts[0].decidedBy, 'mock', 'a mock write: decided by mock');
    assert.equal('label' in read.concepts[0] || 'boardLabel' in read.concepts[0], false, 'no label beside a mock degree');
    // Idempotent on (zephyr, question, concept); a corrected grade replaces the first record.
    assert.deepEqual(await tutor.call('board_library', { action: 'evidence', records: [record()] }, 'toolu_ev_2'), { status: 'recorded', inserted: 0, updated: 0, unchanged: 1, records: [{ interview: "synthetic-zephyr", question: 'Q1', concept: 'retry', outcome: 'unchanged' }] });
    assert.deepEqual(await tutor.call('board_library', { action: 'evidence', records: [record({ result: 'pass' })] }, 'toolu_ev_3'), { status: 'recorded', inserted: 0, updated: 1, unchanged: 0, records: [{ interview: "synthetic-zephyr", question: 'Q1', concept: 'retry', outcome: 'updated', replaced: true, previousResult: 'fail' }] });
    assert.equal(count(), 1);
    assert.equal((await tutor.call('board_library', { action: 'state', concepts: ['retry'] }, 'toolu_ev_read2')).concepts[0].degree, 4);
    // No question or answer text is stored: the row holds ids, a grade, a time and a path.
    const row = f.service.store.db.prepare('SELECT * FROM concept_evidence').get() as Record<string, unknown>;
    assert.deepEqual(Object.keys(row).sort(), ['agreed', 'at', 'at_ms', 'concept', 'graders', 'help', 'inter' + 'view', 'kind', 'question', 'recorded_at', 'ref', 'result', 'round']);
    // Another caller, the Coach, is refused by role.
    await assert.rejects(f.helper(f.coach()).call('board_library', { action: 'evidence', records: [record({ question: 'Q9' })] }, 'toolu_ev_coach'), /CONCEPT_EVIDENCE_TUTOR_ONLY/);
    assert.equal(count(), 1);
    // A record with text-shaped fields is refused: an unknown field, a bad time, no leading slash on the path.
    await assert.rejects(tutor.call('board_library', { action: 'evidence', records: [{ ...record(), answer: 'text' }] }, 'toolu_ev_extra'));
    for (const [n, ref] of ['//host/x', 'https://x.test/a', '/a b', 'artifacts/x'].entries())
      await assert.rejects(tutor.call('board_library', { action: 'evidence', records: [record({ question: `R${n}`, ref })] }, `toolu_ev_ref${n}`), /CONCEPT_EVIDENCE_INVALID/);
    // Same instant, two results: the lowest decides, whatever the write order.
    await tutor.call('board_library', { action: 'evidence', records: [record({ question: 'T1', result: 'fail' }), record({ question: 'T2', result: 'pass' })] }, 'toolu_ev_tie');
    assert.equal((await tutor.call('board_library', { action: 'state', concepts: ['retry'] }, 'toolu_ev_tie_read')).concepts[0].degree, 1);
  } finally { await f.close(); }
});
