import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { ticketDocument, ticketTool, isTicketCard } from '../scripts/ticket-question.mjs';
import { AttentionStore, QuestionSchema } from '../server/attention';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../src/i18n';
import { QuestionContent } from '../src/components/Question';

// These tests send many calls whose row never appears; a short bounded wait keeps them fast (production: 8 s).
process.env.MASTER_BOARD_PROOF_WAIT_MS = '800';

// Synthetic values shaped like the 26/10 sandbox and compaction cases.
const understand = { stakes: 'blocker', comesFrom: 'A synthetic test.', standsNow: 'Nothing runs.',
  mode: 'understand', subject: 'sandbox deletion', ticket: 'atlas_app#946', step: 1, of: 3,
  title: 'did the idle timer fire on time?',
  goal: 'Find why two sandboxes are never deleted.', answerUse: 'It tells us if the first step of deletion works.',
  example: { title: 'Normal case', steps: [{ at: '14:42:11', text: 'sandbox created' }, { text: 'idle limit 15 min; the cleanup loop runs every 60 s' }] },
  ask: 'At what time is the deletion requested?', competence: 'core:agent-loop',
};
const design = { stakes: 'blocker', comesFrom: 'A synthetic test.', standsNow: 'Nothing runs.',
  mode: 'design', subject: 'compaction', title: 'what must the summary keep?',
  goal: 'Resume a run correctly after compaction.', answerUse: 'Your approach becomes the ticket decision.',
  example: { title: 'Normal case', table: { columns: ['Turn', 'Tokens'], rows: [['1-40', '180 000'], ['41', '25 000']] } },
  ask: 'What must the summary keep so that a resumed run continues correctly, and why?', competence: 'core:agent-loop',
};
const natural = {
  ...design, example: undefined, title: 'What should survive a restart?',
  context: [
    { type: 'text', md: 'The worker writes a summary after the history reaches 200,000 tokens.' },
    { type: 'text', md: 'The worker can stop before the next turn starts.' },
  ],
};
const build = { stakes: 'blocker', comesFrom: 'A synthetic test.', standsNow: 'Nothing runs.',
  mode: 'build', subject: 'sandbox release', ticket: 'atlas_app#946', title: 'write the failing release test',
  goal: 'Release a finished mission pod safely.', answerUse: 'I write the fix after your test fails for the right reason.',
  ask: 'Write the regression test.', competence: 'core:system-design',
  file: 'tests/test_sandbox_release.py', reservedSymbol: 'test_old_delete_request_spares_new_mission',
  codeRevision: 'abc1234', contract: 'An old delete request never touches the pod of mission 2.',
  context: [{ type: 'text', md: 'Add the regression test in tests/test_sandbox_release.py. An old request must leave the new mission alone.' }],
  example: { title: 'The race', steps: [{ at: '15:00:05', text: 'mission 2 starts in a new pod' }, { at: '15:00:07', text: 'the delete request from mission 1 arrives' }] },
};

test('understand card preserves its title and stores bookkeeping outside the body', () => {
  const doc: any = ticketDocument(understand);
  assert.equal(doc.title, understand.title);
  assert.deepEqual([doc.format, doc.purpose, doc.activityContext], ['predict', 'practice', 'work']);
  assert.equal(doc.why, undefined);
  assert.deepEqual(doc.ticket, { stakes: 'blocker', mode: 'understand', subject: understand.subject, ticket: understand.ticket,
    step: 1, of: 3, goal: understand.goal, answerUse: understand.answerUse, competence: understand.competence });
  assert.equal(doc.context[0].type, 'steps');
  assert.equal(doc.context[0].steps[0].text, '14:42:11 · sandbox created');
  assert.equal(doc.options, undefined);
  assert.equal(ticketDocument({ ...understand, understand: 'explain' }).format, 'open');
});

test('design card works before a ticket exists and accepts a table as normal case', () => {
  const doc: any = ticketDocument(design);
  assert.equal(doc.title, design.title);
  assert.equal(doc.format, 'open');
  assert.match(doc.context[0].md, /^\*\*Normal case\*\*\n\n\| Turn \| Tokens \|\n\| --- \| --- \|\n\| 1-40 \| 180 000 \|/);
});

test('build card accepts an instruction with no question mark and asks for code', () => {
  const doc: any = ticketDocument(build);
  assert.equal(doc.accepts.code, true);
  assert.equal(doc.ticket.reservedSymbol, build.reservedSymbol);
  assert.equal(doc.ticket.contract, build.contract);
  assert.deepEqual(doc.context[0], build.context[0]);
  assert.throws(() => ticketDocument({ ...build, contract: undefined }), /`contract` is required/);
  assert.equal(doc.context[1].type, 'steps');
  assert.deepEqual(ticketDocument({ ...build, example: undefined }).context, build.context);
  assert.throws(() => ticketDocument({ ...understand, file: 'x.py' }), /build requests only/);
});

test('the shape rules reject a bad card with an exact reason', () => {
  const listed = '1. Which timer fired?\n2. Where does the chain break?\n3. Which value supports it?';
  assert.throws(() => ticketDocument({ ...understand, ask: listed }), /One request per card/);
  assert.deepEqual(ticketDocument({ ...understand, example: undefined }).context, []);
  assert.throws(() => ticketDocument({ ...design, example: { input: 'a', table: { columns: ['x'], rows: [['1']] } } }), /exactly one of/);
  assert.throws(() => ticketDocument({ ...understand, competence: 'agent loop' }), /competences\.md/);
  assert.equal(ticketDocument({ ...understand, title: 'x'.repeat(80) }).title.length, 80);
  assert.throws(() => ticketDocument({ ...understand, title: 'x'.repeat(81) }), /`title` has 81 characters/);
  assert.throws(() => ticketDocument({ ...understand, code: { lang: 'python', source: 'x = 1\n'.repeat(41) } }), /under 40 lines/);
  assert.throws(() => ticketDocument({ ...understand, mode: 'decide' }), /design, understand or build/);
  assert.throws(() => ticketDocument({ ...understand, mode: '__proto__' }), /design, understand or build/);
  assert.throws(() => ticketDocument({ ...understand, stakes: 'participation', page: 'http://127.0.0.1:47831/artifacts/a-page#s', example: undefined, options: [{ id: 'a' }] }), /has no `options`: he answers in his own words/);
  assert.throws(() => ticketDocument({ ...understand, preview: { today: {}, options: {} } }), /give `options` too/);
  assert.throws(() => ticketDocument({ ...understand, subject: undefined }), /`subject` is required/);
  assert.throws(() => ticketDocument({ ...understand, step: 1.5 }), /whole number/);
  assert.throws(() => ticketDocument({ ...understand, code: { lang: 'python', source: 'x = 1', highlight: Array(81).fill(1) } }), /line numbers inside the excerpt/);
  const rows = Array.from({ length: 12 }, (_, i) => [`row ${i} ${'x'.repeat(160)}`, 'value '.repeat(20)]);
  assert.throws(() => ticketDocument({ ...design, example: { table: { columns: ['Case', 'Value'], rows } } }), /renders \d+ characters; keep it under 3000/);
  assert.throws(() => ticketDocument({ ...natural, context: [{ type: 'html', md: '<script>bad()</script>' }] }), /text blocks only/);
  assert.throws(() => ticketDocument({ ...natural, context: [{ type: 'text', md: 'x'.repeat(3001) }] }), /keep it under 3000/);
  assert.throws(() => ticketDocument({ ...natural, context: [] }), /1 to 8 text blocks/);
  assert.throws(() => ticketDocument({ ...understand, context: Array(8).fill({ type: 'text', md: 'A fact.' }) }), /more than 8 blocks/);
});

test('prose survives validation and real rendering without visible bookkeeping or a glossary', () => {
  const document = ticketDocument(natural);
  assert.deepEqual(QuestionSchema.parse(document), document);
  assert.deepEqual(document.context, natural.context);
  assert.equal(document.terms, undefined);
  assert.equal(document.why, undefined);
  assert.equal(isTicketCard(document), true);
  assert.equal(isTicketCard({ ...document, title: 'A completely different title' }), true);
  const { ticket, ...ordinary } = document;
  assert.equal(isTicketCard({ ...ordinary, title: 'Design · compaction: ordinary prose' }), false);
  assert.equal(QuestionSchema.safeParse({ ...document, ticket: { ...ticket, mode: 'other' } }).success, false);
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  try {
    const caller = { sessionId: 'claude:synthetic', parent: 'synthetic', toolUseId: 'test-prose', attribution: 'confirmed-transcript' as const };
    const request = store.ask(caller, { requestId: randomUUID(), document });
    const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(QuestionContent, { request, asker: null })));
    for (const block of natural.context) assert.ok(html.includes(block.md));
    assert.ok(html.includes(natural.title));
    assert.ok(html.includes(natural.ask));
    assert.ok(html.indexOf(natural.context[0].md) < html.indexOf(natural.context[1].md));
    assert.doesNotMatch(html, /Goal:|Your answer:|Trains:|qterms|core:agent-loop/);
    assert.ok(!html.includes(natural.answerUse));
    const plain = store.ask(caller, { requestId: randomUUID(), document: { ...ordinary, title: 'Design · an ordinary question' } });
    assert.equal(store.revise(plain.id, caller, 1, { ...ordinary, title: 'Revised ordinary question' }).revision, 2);
  } finally { db.close(); }
});

test('stored legacy cards remain readable and answerable without changing hashes or owner', () => {
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  const caller = { sessionId: 'claude:synthetic', parent: 'synthetic', toolUseId: 'legacy', attribution: 'confirmed-transcript' as const };
  try {
    for (const [index, fields] of [understand, design].entries()) {
      const { ticket, ...body } = ticketDocument(fields);
      const document = { ...body, title: `${index ? 'Design' : 'Understand'} · sample: legacy question`,
        why: 'Goal: Retain the saved example. Your answer: Check the next step. Trains: core:agent-loop.',
        terms: [{ term: 'worker', meaning: 'The process that executes the request.' }] };
      const saved = store.ask(caller, { requestId: randomUUID(), document });
      const reloaded = new AttentionStore(db.db).get(saved.id);
      assert.deepEqual(reloaded.document, document);
      assert.equal(reloaded.contentHash, saved.contentHash);
      assert.equal(reloaded.revision, 1);
      const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(QuestionContent, { request: reloaded, asker: null })));
      assert.ok(html.includes(document.ask));
      assert.ok(html.includes('The process that executes the request.'));
      assert.throws(() => store.revise(saved.id, caller, 1, { ...document, title: 'A raw replacement' }), /TICKET_CARD_REVISION/);
      if (index === 0) {
        const revised = store.revise(saved.id, caller, 1, ticketDocument(natural), true);
        assert.equal(revised.id, saved.id);
        assert.deepEqual(revised.asker, saved.asker);
        assert.equal(isTicketCard(revised.document), true);
      }
      const current = store.get(saved.id);
      const answered = store.answer(current.id, { requestId: randomUUID(), revision: current.revision, contentHash: current.contentHash,
        route: 'tool-response', text: 'A synthetic saved answer.' });
      assert.equal(store.collect(current.id, caller, answered.answer!.requestId).answer?.rendered, 'A synthetic saved answer.');
    }
  } finally { db.close(); }
});

test('options exist for a blocker only: a participation card cannot carry them', () => {
  const props = Object.keys(ticketTool.inputSchema.properties);
  assert.ok(props.includes('options') && props.includes('preview') && !props.includes('recommended'));
  assert.equal(ticketTool.inputSchema.additionalProperties, false);
  assert.ok(!ticketTool.inputSchema.required.includes('example'));
  assert.ok(props.includes('context'));
  assert.match(ticketTool.description, /Ticket participation/);
});

const parent = '20000000-0000-4000-8000-000000000003';
test('real MCP helper: prose, revision and answer retain the exact owner and request identity', { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-ticket-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, config: { sessionRoots: [] }, demo: false, port: 0 }, store);
  const app = createApi(service), server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  service.runtime.port = address.port;
  await writeFile(service.inputCredential.file, JSON.stringify({ url: base, token: randomBytes(32).toString('hex') }));
  const project = join(home, '.claude/projects/synthetic'), children = join(project, parent, 'subagents');
  await mkdir(children, { recursive: true }); await writeFile(join(project, `${parent}.jsonl`), '');
  const helper = spawn(process.execPath, [resolve('scripts/human-input.mjs'), '--config', service.inputCredential.file], {
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: parent }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: helper.stdout });
  const pending = new Map<number, (response: any) => void>(); let sequence = 0;
  lines.on('line', line => { const response = JSON.parse(line); pending.get(response.id)?.(response); pending.delete(response.id); });
  const rpc = (method: string, params: unknown) => new Promise<any>((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error('MCP did not return')); }, 5000);
    pending.set(id, response => { clearTimeout(timer); resolve(response.result); });
    helper.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name: string, args: unknown, toolUseId: string) => {
    const result = await rpc('tools/call', { name, arguments: args, _meta: { 'claudecode/toolUseId': toolUseId } });
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const proof = async (id: string, name: string, input: unknown = {}) => {
    await writeFile(join(children, `agent-t.jsonl`), JSON.stringify({ type: 'assistant', sessionId: parent, agentId: 't', isSidechain: true, timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id, name: `mcp__master_board__${name}`, input }] } }) + '\n', { flag: 'a' });
  };
  try {
    const tools = (await rpc('tools/list', {})).tools;
    const liveParts = [{ id: 'chip', ask: 'Which chip?', options: [
      { id: 'filled', label: 'Filled', preview: { choice: 'chip=filled' } },
      { id: 'outline', label: 'Outline', preview: { choice: 'chip=outline' } },
    ] }, { id: 'paper', ask: 'Which paper?' }];
    const schemaFor = (name: string) => tools.find((tool: any) => tool.name === name).inputSchema.properties;
    for (const schema of [schemaFor('board_ask_human').document, { properties: schemaFor('board_ask_ticket') },
      schemaFor('board_revise_question').document, schemaFor('board_revise_question').ticket]) {
      assert.equal(schema.properties.parts.items.properties.options.items.properties.preview.properties.choice.type, 'string');
    }
    const liveDocument = { schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Synthetic live page choices',
      ask: 'Choose both settings.', comesFrom: 'Compare a synthetic screen.', standsNow: 'The screen is a preview.', accepts: { text: true }, parts: liveParts };
    const liveRequest = { requestId: randomUUID(), document: liveDocument, waitSeconds: 0 };
    const live = await call('board_ask_human', liveRequest, 'live-human');
    await proof('live-human', 'board_ask_human', liveRequest); await service.inputDelivery.verify();
    assert.deepEqual(service.attention.get(live.questionId).document?.parts, liveParts);
    const liveRevision = { questionId: live.questionId, token: live.token, revision: 1, document: { ...liveDocument, title: 'Revised live page choices' } };
    await call('board_revise_question', liveRevision, 'live-human-revise');
    assert.deepEqual(service.attention.get(live.questionId).document?.parts, liveParts);
    // #384: a card with parts keeps its context per part; the card-level prose of `design` is left out.
    const perPart = { ...design, example: undefined, context: undefined, parts: liveParts };
    const liveTicket = { ...perPart, decisionSubject: 'other', requestId: randomUUID(), waitSeconds: 0 };
    const liveWork = await call('board_ask_ticket', liveTicket, 'live-ticket');
    await proof('live-ticket', 'board_ask_ticket', liveTicket); await service.inputDelivery.verify();
    assert.deepEqual(service.attention.get(liveWork.questionId).document?.parts, liveParts);
    await call('board_revise_question', { questionId: liveWork.questionId, token: liveWork.token, revision: 1,
      ticket: { ...perPart, decisionSubject: 'other', title: 'Revised live ticket choices' } }, 'live-ticket-revise');
    assert.deepEqual(service.attention.get(liveWork.questionId).document?.parts, liveParts);
    assert.ok(tools.find((tool: any) => tool.name === 'board_ask_ticket'));
    assert.deepEqual(tools.find((tool:any)=>tool.name==='board_ask_ticket').inputSchema.properties.answerIn.enum,['chat']);
    await assert.rejects(call('board_ask_ticket', { requestId: randomUUID(), ...natural, context: [{ type: 'html' }] }, 'bad'), /TICKET_CARD/);
    const requestId = randomUUID();
    const first = await call('board_ask_ticket', { requestId, ...natural, answerIn:'chat', waitSeconds: 0 }, 'ask-1');
    await proof('ask-1', 'board_ask_ticket', { requestId, ...natural, answerIn:'chat', waitSeconds: 0 }); await service.inputDelivery.verify();
    // A lost response: the retry with the same requestId and content finds the same card.
    const retry = await call('board_ask_ticket', { requestId, ...natural, answerIn:'chat', waitSeconds: 0 }, 'ask-1-retry');
    assert.equal(retry.questionId, first.questionId);
    const cards = service.attention.list().filter((r: any) => r.document?.title === natural.title);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].answerIn,'chat');assert.equal(Object.hasOwn(cards[0].document!,'answerIn'),false);
    assert.equal(cards[0].document?.purpose, 'practice'); assert.equal(cards[0].document?.activityContext, 'work');
    assert.deepEqual(cards[0].document?.context, natural.context);
    assert.equal(cards[0].document?.why, undefined);
    assert.equal(cards[0].asker.sessionId, `claude:${parent}:agent:t`);
    // Revision with ticket fields keeps the identity and applies the same checks.
    await assert.rejects(call('board_revise_question', { questionId: first.questionId, token: first.token, revision: 1, ticket: { ...design, ask: '1. a\n2. b' } }, 'rev-bad'), /One request per card/);
    const revised = await call('board_revise_question', { questionId: first.questionId, token: first.token, revision: 1, ticket: { ...natural, title: 'What must a summary keep?' } }, 'rev-1');
    assert.equal(revised.revision, 2);
    assert.equal(revised.answerIn,'chat');
    assert.equal(service.attention.get(first.questionId).document?.title, 'What must a summary keep?');
    assert.deepEqual(service.attention.get(first.questionId).asker, cards[0].asker);
    await assert.rejects(call('board_revise_question', { questionId: first.questionId, token: first.token, revision: 1, ticket: design }, 'rev-stale'), /STALE_QUESTION/);
    await assert.rejects(call('board_revise_question', { questionId: first.questionId, token: first.token, revision: 2 }, 'rev-none'), /exactly one of document or ticket/);
    const decision = { comesFrom: 'A synthetic test.', standsNow: 'Nothing runs.', preview: { today: { html: '<b>x</b>' }, options: { a: { html: '<b>x</b>' }, b: { html: '<b>x</b>' } } }, schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Pick', ask: 'Which?', why: 'Bypass.', accepts: { text: true },
      onlyYou: 'It spends his money.', options: [{ id: 'a', label: 'A', consequence: 'a', recommended: { reason: 'r' } }, { id: 'b', label: 'B', consequence: 'b' }] };
    await assert.rejects(call('board_revise_question', { questionId: first.questionId, token: first.token, revision: 2, document: decision }, 'rev-doc'), /this is a ticket card/);
    assert.equal(service.attention.get(first.questionId).revision, 2);
    // The server enforces it too, for any helper version: a direct revision is refused.
    const owner = { sessionId: service.attention.get(first.questionId).asker.sessionId } as any;
    assert.throws(() => service.attention.revise(first.questionId, owner, 2, decision), /TICKET_CARD_REVISION/);
    // Metadata cannot be bypassed with a raw document or by deleting it during revision.
    const stored = service.attention.get(first.questionId).document!;
    const stripped = { ...stored, ask: '1. First?\n2. Second?', context: undefined, why: 'No goal.' };
    assert.throws(() => service.attention.revise(first.questionId, owner, 2, stripped), /TICKET_CARD_REVISION/);
    assert.throws(() => service.attention.revise(first.questionId, owner, 2, { ...stripped, ticket: undefined }), /TICKET_CARD_REVISION/);
    // A document carrying ticket metadata cannot be created through board_ask_human either.
    await assert.rejects(call('board_ask_human', { requestId: randomUUID(), document: stripped, waitSeconds: 0 }, 'ask-raw'), /post ticket cards with board_ask_ticket/);
    await assert.rejects(call('board_ask_human', { requestId: randomUUID(), document: { ...stripped, title: 'Ordinary title' }, waitSeconds: 0 }, 'ask-raw-title'), /post ticket cards with board_ask_ticket/);
    // While the caller is being verified, a revision changes nothing; once verified, the server refuses it.
    const unprovenId = randomUUID();
    // #395: understand and build are practice (the Tutor's); a design blocker serves any agent.
    const unverified = await call('board_ask_ticket', { requestId: unprovenId, ...design, waitSeconds: 0 }, 'ask-unproven');
    assert.equal(unverified.status, 'verifying');
    const early = await call('board_revise_question', { questionId: unverified.questionId, token: unverified.token, revision: 1, document: decision }, 'rev-unproven');
    assert.equal(early.status, 'verifying');
    await proof('ask-unproven', 'board_ask_ticket', { requestId: unprovenId, ...design, waitSeconds: 0 }); await service.inputDelivery.verify();
    assert.equal(service.attention.get(unverified.questionId).document?.format, 'open');
    await assert.rejects(call('board_revise_question', { questionId: unverified.questionId, token: unverified.token, revision: 1, document: decision }, 'rev-proven'), /this is a ticket card/);
    assert.equal(service.attention.get(unverified.questionId).revision, 1);
    const current = service.attention.get(first.questionId);
    const other = { ...owner, sessionId: `claude:${parent}:agent:another` };
    assert.throws(() => service.attention.revise(first.questionId, other, 2, ticketDocument(natural), true), /QUESTION_OWNER/);
    const answer = { requestId: randomUUID(), revision: current.revision, contentHash: current.contentHash,
      route: 'tool-response', text: 'Keep the current task and its next unfinished step.' };
    const headers = { 'Content-Type': 'application/json', Origin: base, 'X-Master-Board-Action': 'local' };
    const answerUrl = `${base}/api/requests/${encodeURIComponent(current.id)}/answer`;
    const stale = await fetch(answerUrl, { method: 'POST', headers, body: JSON.stringify({ ...answer, revision: 1, contentHash: cards[0].contentHash }) });
    assert.equal(stale.status, 409);
    const saved = await fetch(answerUrl, { method: 'POST', headers, body: JSON.stringify(answer) });
    assert.equal(saved.status, 200);
    const history=await(await fetch(`${base}/api/inputs/history`)).json();
    assert.equal(history.rows.find((r:any)=>r.id===current.id).outcome,'answered');
    assert.equal(history.rows.find((r:any)=>r.id===current.id).answerIn,'chat');
    assert.throws(() => service.attention.collect(current.id, other, answer.requestId), /QUESTION_OWNER/);
    const collected = await call('board_await_answer', { questionId: current.id, token: first.token, waitSeconds: 0 }, 'answer-1');
    assert.equal(collected.status, 'answered');
    assert.equal(collected.questionId, current.id);
    assert.equal(collected.revision, 2);
    assert.equal(collected.answer, answer.text);
    const final = service.attention.get(current.id);
    assert.deepEqual(final.asker, cards[0].asker);
    assert.equal(final.answer?.deliveredTo, cards[0].asker.sessionId);
    assert.equal(final.answer?.collected?.evidence, 'tool-client');
  } finally {
    helper.stdin.end(); helper.kill(); lines.close(); service.inputDelivery.stop();
    if ('closeAllConnections' in server) server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close(); await rm(home, { recursive: true, force: true });
  }
});

test('every ticket card names its stakes; a participation card with a page only points to it', () => {
  const { stakes, ...unnamed } = understand;
  assert.throws(() => ticketDocument(unnamed), /`stakes` must be blocker/);
  const page = 'http://127.0.0.1:47831/artifacts/atlas-cache-epoch#step-3';
  assert.throws(() => ticketDocument({ ...understand, stakes: 'participation', page }), /move `example` into the page/);
  const long = { ...understand, stakes: 'participation', page, example: undefined, context: [{ type: 'text', md: 'x'.repeat(401) }] };
  assert.throws(() => ticketDocument(long), /keep it under 400/);
  assert.throws(() => ticketDocument({ ...understand, page: 'https://example.com/x' }), /Board page URL/);
  const doc: any = ticketDocument({ ...understand, stakes: 'participation', page, example: undefined });
  assert.deepEqual([doc.ticket.stakes, doc.ticket.page], ['participation', page]);
});

test('a participation card without a page carries its context inline (Owner, 02/11)', () => {
  const doc: any = ticketDocument({ ...understand, stakes: 'participation' });
  assert.equal(doc.ticket.stakes, 'participation');
  assert.equal(doc.ticket.page, undefined);
  assert.ok(doc.context.length > 0, 'the example stays in the card');
  const long: any = ticketDocument({ ...understand, stakes: 'participation', example: undefined, context: [{ type: 'text', md: 'x'.repeat(900) }] });
  assert.equal(long.context[0].md.length, 900);
  assert.throws(() => ticketDocument({ ...understand, stakes: 'participation', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }), /has no `options`/);
});

test('#111 check 10: learning none needs no competence and stores none; high learning still needs one', () => {
  const { competence: _drop, ...noCompetence } = design;
  const none: any = ticketDocument({ ...noCompetence, learning: 'none' });
  assert.equal(none.learning, 'none');
  assert.equal(none.ticket.competence, undefined);
  // A competence given with learning none is not stored.
  assert.equal((ticketDocument({ ...design, learning: 'none' }) as any).ticket.competence, undefined);
  assert.ok(QuestionSchema.safeParse(none).success, 'the stored schema accepts a card with no competence');
  assert.throws(() => ticketDocument({ ...noCompetence, learning: 'high' }), /`competence` is required when learning is high/);
  // Participation defaults to high learning, so it still needs a competence.
  assert.throws(() => ticketDocument({ ...noCompetence, stakes: 'participation', example: undefined, context: [{ type: 'text', md: 'A synthetic fact.' }] }), /`competence` is required/);
  // Low learning keeps a competence optional.
  assert.equal((ticketDocument({ ...noCompetence, learning: 'low' }) as any).ticket.competence, undefined);
  assert.throws(() => ticketDocument({ ...design, learning: 'some' }), /high, low or none/);
  assert.ok(!ticketTool.inputSchema.required.includes('competence'));
});
