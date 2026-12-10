import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { confirmCaller } from '../server/native-inputs';
import { cardOwnerFixture } from './card-owner-fixture';

// Sol's replay (PR 59 review): a caller with the shared credential reuses an older Board call id of the same session.
test('a Claude call id proves only its own tool and request: an older call id cannot be replayed for another action', async () => {
  const home = mkdtempSync(join(tmpdir(), 'caller-binding-')), session = randomUUID(), project = join(home, '.claude/projects/synthetic');
  mkdirSync(project, { recursive: true });
  const now = Date.parse('2026-11-05T15:00:00.000Z'), oldRequest = randomUUID(), newRequest = randomUUID();
  const row = (id: string, name: string, input: unknown, at: string) => JSON.stringify({ type: 'assistant', sessionId: session, timestamp: at, message: { content: [{ type: 'tool_use', id, name: `mcp__master_board__${name}`, input }] } });
  writeFileSync(join(project, `${session}.jsonl`), [
    row('toolu_mailbox_old', 'board_mailbox', {}, '2026-11-05T14:00:00.000Z'),
    row('toolu_mailbox_new', 'board_mailbox', {}, '2026-11-05T14:58:00.000Z'),
    row('toolu_ask', 'board_ask_human', { requestId: oldRequest, question: 'Synthetic question' }, '2026-11-05T14:00:00.000Z'),
  ].join('\n') + '\n');
  const id = (toolUseId: string) => ({ provider: 'claude' as const, parentSessionId: session, toolUseId });
  const ask = (requestId: string) => ({ tools: ['board_ask_human', 'board_ask_ticket'], fields: { requestId } });
  try {
    await assert.rejects(confirmCaller(home, id('toolu_mailbox_new'), ask(newRequest), now), /UNCONFIRMED_CALLER/, 'a mailbox call cannot ask a card');
    await assert.rejects(confirmCaller(home, id('toolu_ask'), ask(newRequest), now), /UNCONFIRMED_CALLER/, 'an old ask cannot carry a new request');
    assert.equal((await confirmCaller(home, id('toolu_ask'), ask(oldRequest), now)).sessionId, `claude:${session}`, 'the same request is its own retry');
    await assert.rejects(confirmCaller(home, id('toolu_ask'), ask(newRequest), now), /UNCONFIRMED_CALLER/, 'a cached proof is checked again');
    await assert.rejects(confirmCaller(home, id('toolu_mailbox_old'), { tools: ['board_mailbox'] }, now), /UNCONFIRMED_CALLER/, 'an hour-old mailbox call cannot read again');
    assert.equal((await confirmCaller(home, id('toolu_mailbox_new'), { tools: ['board_mailbox'] }, now)).sessionId, `claude:${session}`, 'a recent mailbox call reads');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// Sol's second replay (PR 59 review, round 2): the same call id and requestId with replaced text.
test('a card is published only with the exact content of its native ask call', async () => {
  const { BoardStore } = await import('../server/store');
  const { AttentionStore } = await import('../server/attention');
  const { InputDelivery } = await import('../server/input-delivery');
  const home = mkdtempSync(join(tmpdir(), 'caller-content-')), session = randomUUID(), project = join(home, '.claude/projects/synthetic');
  mkdirSync(project, { recursive: true });
  const requestId = randomUUID(), original = { requestId, question: 'Synthetic original question', waitSeconds: 30 };
  writeFileSync(join(project, `${session}.jsonl`), JSON.stringify({ type: 'assistant', sessionId: session, timestamp: new Date().toISOString(),
    message: { content: [{ type: 'tool_use', id: 'toolu_ask', name: 'mcp__master_board__board_ask_human', input: original }] } }) + '\n');
  const store = new BoardStore(':memory:'), attention = new AttentionStore(store.db), delivery = new InputDelivery(home, attention, { autoStart: false });
  const identity = { provider: 'claude' as const, parentSessionId: session, toolUseId: 'toolu_ask' };
  try {
    const forged = await delivery.ask(identity, { requestId, question: 'Synthetic replaced question' });
    assert.equal(forged.status, 'verifying'); assert.equal(attention.list().length, 0, 'replaced text is never published');
    const other = randomUUID(), retry = await delivery.ask(identity, { requestId: other, question: 'Synthetic original question' });
    assert.equal(retry.status, 'verifying'); assert.equal(attention.list().length, 0, 'another requestId is never published');
    const fresh = randomUUID(), session2 = randomUUID(), args = { requestId: fresh, question: 'Synthetic honest question', waitSeconds: 30 };
    writeFileSync(join(project, `${session2}.jsonl`), JSON.stringify({ type: 'assistant', sessionId: session2, timestamp: new Date().toISOString(),
      message: { content: [{ type: 'tool_use', id: 'toolu_honest', name: 'mcp__master_board__board_ask_human', input: args }] } }) + '\n');
    const { waitSeconds: _wait, ...input } = args;
    await delivery.ask({ provider: 'claude', parentSessionId: session2, toolUseId: 'toolu_honest' }, input);
    assert.equal(attention.list().length, 1, 'the exact call publishes');
    assert.match(JSON.stringify(attention.list()[0]), /Synthetic honest question/); assert.doesNotMatch(JSON.stringify(attention.list()), /replaced/);
  } finally { delivery.stop(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

// A Board turn starts while a Desktop card waits for its proof: the card waits for the turn to end, then it is published (PR 40, with PR 59's proof).
test('a deferred card waits while a Board turn holds the thread, then it is published', async () => {
  const { BoardStore } = await import('../server/store');
  const { AttentionStore } = await import('../server/attention');
  const { InputDelivery } = await import('../server/input-delivery');
  const home = mkdtempSync(join(tmpdir(), 'caller-recheck-')), session = randomUUID(), project = join(home, '.claude/projects/synthetic');
  mkdirSync(project, { recursive: true });
  let held = false;
  const store = new BoardStore(':memory:'), attention = new AttentionStore(store.db), delivery = new InputDelivery(home, attention, { autoStart: false, held: () => held });
  const args = { requestId: randomUUID(), question: 'Synthetic Desktop question' }, identity = { provider: 'claude' as const, parentSessionId: session, toolUseId: 'toolu_desktop' };
  try {
    assert.equal((await delivery.ask(identity, args)).status, 'verifying');
    held = true;
    writeFileSync(join(project, `${session}.jsonl`), JSON.stringify({ type: 'assistant', sessionId: session, timestamp: new Date().toISOString(),
      message: { content: [{ type: 'tool_use', id: 'toolu_desktop', name: 'mcp__master_board__board_ask_human', input: args }] } }) + '\n');
    await delivery.verify();
    assert.equal(attention.list().length, 0, 'no card is published while the Board turn holds the thread');
    held = false;
    await delivery.verify();
    assert.equal(attention.list().length, 1, 'after the turn the next sweep publishes it');
  } finally { delivery.stop(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

// Sol's fourth case (PR 59 review, round 4): a run starts while the write still reads; the check must follow the last read.
test('a deferred knowledge write is checked again after its last read', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { KnowledgeWriteDelivery } = await import('../server/knowledge-delivery');
  const { AttentionError } = await import('../server/attention');
  const home = mkdtempSync(join(tmpdir(), 'caller-knowledge-')), session = randomUUID(), project = join(home, '.claude/projects/synthetic');
  mkdirSync(project, { recursive: true });
  const args = { action: 'apply', requestId: randomUUID(), entity: { kind: 'addition', id: 'synthetic-topic' }, op: 'create', expectedRevision: null, reason: 'Create a synthetic topic.', value: { title: 'Synthetic' } };
  writeFileSync(join(project, `${session}.jsonl`), JSON.stringify({ type: 'assistant', sessionId: session, timestamp: new Date().toISOString(),
    message: { content: [{ type: 'tool_use', id: 'toolu_write', name: 'mcp__master_board__board_knowledge_write', input: args }] } }) + '\n');
  const db = new DatabaseSync(':memory:'), writes: unknown[] = [];
  let running = false;
  const actor = { role: 'coach' as const, agentName: 'Coach', provider: 'claude' as const, nativeSessionId: session };
  // The run starts during the actor read, after any check placed before it.
  const delivery = new KnowledgeWriteDelivery({ db, recorded: () => null, write: (_actor, raw) => { writes.push(raw); return {} as never; } }, home, async () => { running = true; return actor; });
  const check = () => { if (running) throw new AttentionError('MANAGED_RUN_CAPABILITY_REQUIRED', 403); };
  const { action: _action, ...command } = args;
  try {
    await assert.rejects(delivery.submit({ provider: 'claude', parentSessionId: session, toolUseId: 'toolu_write' }, command, check), /MANAGED_RUN_CAPABILITY_REQUIRED/);
    assert.equal(writes.length, 0, 'nothing is written while the Board runs the role');
  } finally { db.close(); rmSync(home, { recursive: true, force: true }); }
});

test('canonical Claude arguments bind every part for human and ticket calls', async () => {
  const { BoardStore } = await import('../server/store');
  const { AttentionStore } = await import('../server/attention');
  const { InputDelivery } = await import('../server/input-delivery');
  const { ticketDocument } = await import('../scripts/ticket-question.mjs');
  const home = mkdtempSync(join(tmpdir(), 'caller-parts-')), project = join(home, '.claude/projects/synthetic');
  mkdirSync(project, { recursive: true });
  const db = new BoardStore(':memory:'), attention = new AttentionStore(db.db), delivery = new InputDelivery(home, attention, { autoStart: false });
  try {
    for (const tool of ['board_ask_human', 'board_ask_ticket']) {
      const requestId = randomUUID(), session = randomUUID();
      const parts = [{ id: 'q1', ask: 'Keep the synthetic first limit?', options: [{ id: 'keep', label: 'Keep it' }, { id: 'remove', label: 'Remove it' }] }, { id: 'q2', ask: 'Keep the synthetic second limit?' }];
      const fields = { stakes: 'blocker', mode: 'design', subject: 'synthetic limits', title: 'Two limits', ask: 'Set these two limits.', goal: 'Keep uploads available.', answerUse: 'Apply both limits.', competence: 'core:agent-loop',
        comesFrom: 'Keep uploads available.', standsNow: 'Review two limits.', parts };
      const doc = ticketDocument(fields);
      const { ticket: _ticket, ...humanDoc } = doc;
      const args = tool === 'board_ask_ticket' ? { requestId, ...fields, waitSeconds: 0 } : { requestId, document: humanDoc, waitSeconds: 0 };
      writeFileSync(join(project, `${session}.jsonl`), JSON.stringify({ type: 'assistant', sessionId: session, timestamp: new Date().toISOString(),
        message: { content: [{ type: 'tool_use', id: 'toolu_parts', name: `mcp__master_board__${tool}`, input: args }] } }) + '\n');
      const identity = { provider: 'claude' as const, parentSessionId: session, toolUseId: 'toolu_parts' };
      const exact = { requestId, document: tool === 'board_ask_ticket' ? doc : humanDoc };
      const forged = structuredClone(exact); forged.document.parts![1].ask = 'A replaced question';
      const before = attention.list().length;
      assert.equal((await delivery.ask(identity, forged)).status, 'verifying');
      assert.equal(attention.list().length, before, `${tool}: a changed part cannot be published`);
      // The forged request is immutable too. An independent exact call proves the positive path.
      const honestId = randomUUID(), honestArgs = { ...args, requestId: honestId };
      writeFileSync(join(project, `${session}.jsonl`), JSON.stringify({ type: 'assistant', sessionId: session, timestamp: new Date().toISOString(),
        message: { content: [{ type: 'tool_use', id: 'toolu_honest_parts', name: `mcp__master_board__${tool}`, input: honestArgs }] } }) + '\n');
      await delivery.ask({ ...identity, toolUseId: 'toolu_honest_parts' }, { ...exact, requestId: honestId });
      assert.equal(attention.list().length, before + 1, `${tool}: the exact content publishes`);
    }
  } finally { delivery.stop(); db.close(); rmSync(home, { recursive: true, force: true }); }
});

test('an old card token after a Desktop restart still needs the exact new tool call, including its token and reason', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID();
  try {
    const desktop = f.metadata(old), asked = await f.request('ask', old, { requestId: randomUUID(), question: 'Choose a synthetic plan.' });
    const id = asked.body.id as string, token = asked.body.token as string;
    f.metadata(current, [old], { desktopId: desktop });
    const args = { questionId: id, token, reason: 'The synthetic plan changed.' };
    const identity = f.prove(current, 'board_cancel_question', args);
    const forged = await f.request('cancel', current, { ...args, reason: 'Replaced reason.' }, { identity });
    assert.equal(forged.body.code, 'UNCONFIRMED_CALLER');assert.equal(f.service.attention.get(id).closed, null);
    const missingToken = f.prove(current, 'board_cancel_question', { questionId: id, reason: args.reason });
    assert.equal((await f.request('cancel', current, args, { identity: missingToken })).body.code, 'UNCONFIRMED_CALLER');
    const wrongTool = f.prove(current, 'board_mailbox', args);
    assert.equal((await f.request('cancel', current, args, { identity: wrongTool })).body.code, 'UNCONFIRMED_CALLER');
    const unknown = await f.request('cancel', current, { ...args, token: '0'.repeat(64) });
    assert.equal(unknown.body.code, 'QUESTION_TOKEN', 'an unknown token never falls back to transcript proof');
    const other = await f.request('ask', current, { requestId: randomUUID(), question: 'Choose another synthetic plan.' });
    assert.equal((await f.request('cancel', current, { questionId: other.body.id, token, reason: args.reason })).body.code, 'QUESTION_TOKEN');
    const revised = await f.request('revise', current, { questionId: id, token, revision: 1, document: {
      schema: 'board.question/1', format: 'open', purpose: 'decision', subject: 'other', title: 'Synthetic revision', ask: 'Choose the next synthetic plan.', accepts: { text: true },
    } });
    assert.equal(revised.status, 200);assert.equal(revised.body.revision, 2);
    const cancelled = await f.request('cancel', current, args);
    assert.equal(cancelled.status, 200);assert.equal(cancelled.body.closed.by, 'source-cancelled');
    assert.equal(cancelled.body.closed.closedBy.sessionId, `claude:${current}`);
  } finally { await f.close(); }
});

test('a fork cannot use its parent card token, and an unproven manager cannot cancel a stale card', async () => {
  const f = cardOwnerFixture(), parent = randomUUID(), fork = randomUUID(), manager = randomUUID(), gone = randomUUID();
  try {
    const desktop = f.metadata(parent), asked = await f.request('ask', parent, { requestId: randomUUID(), question: 'Choose a synthetic plan.' });
    f.metadata(fork, [], { parentDesktopId: desktop, fork: true });
    const refused = await f.request('cancel', fork, { questionId: asked.body.id, token: asked.body.token, reason: 'Synthetic cleanup.' });
    assert.equal(refused.status, 403);assert.equal(refused.body.code, 'QUESTION_OWNER');
    f.metadata(manager);await f.registerManager(manager);f.metadata(gone, [], { archived: true });
    const card = f.seed(gone);
    const forged = await f.request('cancel', manager, { questionId: card.id, reason: 'Synthetic cleanup.' }, { proof: false });
    assert.equal(forged.body.code, 'UNCONFIRMED_CALLER');assert.equal(f.service.attention.get(card.id).closed, null);
  } finally { await f.close(); }
});

test('a sub-agent of the restarted conversation cannot use its parent\'s token on a card from before the restart', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID(), child = 'synthetic-child';
  try {
    const desktop = f.metadata(old), request = { requestId: randomUUID(), question: 'Choose a synthetic plan.' };
    const asked = await f.request('ask', old, request);
    f.metadata(current, [old], { desktopId: desktop });
    const again = await f.request('ask', current, request);
    const token = again.body.token as string; assert.match(token, /^[a-f0-9]{64}$/); assert.notEqual(token, asked.body.token);
    const args = { questionId: asked.body.id, token, reason: 'Synthetic cleanup by a sub-agent.' }, toolUseId = `toolu_${randomUUID()}`;
    const dir = join(f.project, current, 'subagents'); mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, `agent-${child}.jsonl`), JSON.stringify({ type: 'assistant', uuid: randomUUID(), sessionId: current, agentId: child, isSidechain: true,
      timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__master_board__board_cancel_question', input: args }] } }) + '\n');
    const refused = await f.request('cancel', current, args, { identity: { provider: 'claude', parentSessionId: current, toolUseId } });
    assert.equal(refused.status, 403); assert.equal(refused.body.code, 'QUESTION_OWNER');
    assert.equal(f.service.attention.get(asked.body.id).closed, null, 'the card stays open');
    const own = await f.request('cancel', current, { questionId: asked.body.id, token, reason: 'Synthetic cleanup by the conversation.' });
    assert.equal(own.status, 200, 'the restarted conversation itself still closes it with its own proven call');
  } finally { await f.close(); }
});

// A user whose projects folder, or one project folder, is a link is proven like the others, by the same session and row checks.
test('a symlinked project folder, or a symlinked projects folder, proves a call; a forged call through it is refused', async () => {
  const { symlinkSync } = await import('node:fs');
  const { mainTranscript } = await import('../server/native-inputs');
  const base = mkdtempSync(join(tmpdir(), 'caller-link-')), session = randomUUID(), now = Date.parse('2026-11-05T15:00:00.000Z');
  const request = randomUUID(), forged = randomUUID();
  const row = JSON.stringify({ type: 'assistant', sessionId: session, timestamp: '2026-11-05T14:59:00.000Z', message: { content: [{ type: 'tool_use', id: 'toolu_ask', name: 'mcp__master_board__board_ask_human', input: { requestId: request, question: 'Synthetic question' } }] } });
  const id = (toolUseId: string) => ({ provider: 'claude' as const, parentSessionId: session, toolUseId });
  const ask = (requestId: string) => ({ tools: ['board_ask_human', 'board_ask_ticket'], fields: { requestId } });
  try {
    const real = join(base, 'elsewhere/synthetic-project'); mkdirSync(real, { recursive: true });
    writeFileSync(join(real, `${session}.jsonl`), row + '\n');
    // One project folder is a link.
    const homeA = join(base, 'a'); mkdirSync(join(homeA, '.claude/projects'), { recursive: true });
    symlinkSync(real, join(homeA, '.claude/projects/synthetic-project'));
    assert.equal((await mainTranscript(homeA, `claude:${session}`))?.provider, 'claude');
    assert.equal((await confirmCaller(homeA, id('toolu_ask'), ask(request), now)).sessionId, `claude:${session}`);
    await assert.rejects(confirmCaller(homeA, id('toolu_ask'), ask(forged), now), /UNCONFIRMED_CALLER/, 'other arguments through the link are refused');
    await assert.rejects(confirmCaller(homeA, id('toolu_other'), ask(request), now), /UNCONFIRMED_CALLER/, 'another call id through the link is refused');
    await assert.rejects(confirmCaller(homeA, { ...id('toolu_ask'), parentSessionId: randomUUID() }, ask(request), now), /UNCONFIRMED_CALLER/, 'another session is refused');
    // The projects folder itself is a link.
    const homeB = join(base, 'b'); mkdirSync(join(homeB, '.claude'), { recursive: true });
    symlinkSync(join(base, 'elsewhere'), join(homeB, '.claude/projects'));
    assert.equal((await confirmCaller(homeB, id('toolu_ask'), ask(request), now)).sessionId, `claude:${session}`);
    // A link to a file, not a folder, proves nothing.
    const homeC = join(base, 'c'); mkdirSync(join(homeC, '.claude/projects'), { recursive: true });
    symlinkSync(join(real, `${session}.jsonl`), join(homeC, '.claude/projects/not-a-folder'));
    assert.equal(await mainTranscript(homeC, `claude:${session}`), null);
    await assert.rejects(confirmCaller(homeC, id('toolu_ask'), ask(request), now), /UNCONFIRMED_CALLER/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('four links to one project folder are scanned once: a call deep in the transcript still proves', async () => {
  const { symlinkSync } = await import('node:fs');
  const base = mkdtempSync(join(tmpdir(), 'caller-links-')), session = randomUUID(), now = Date.parse('2026-11-05T15:00:00.000Z'), request = randomUUID();
  const call = JSON.stringify({ type: 'assistant', sessionId: session, timestamp: '2026-11-05T14:59:00.000Z', message: { content: [{ type: 'tool_use', id: 'toolu_ask', name: 'mcp__master_board__board_ask_human', input: { requestId: request, question: 'Synthetic question' } }] } });
  // About 6 MB after the call: four scans of it would pass the 16 MB read bound, one scan does not.
  const filler = JSON.stringify({ type: 'user', sessionId: session, timestamp: '2026-11-05T14:59:30.000Z', message: { content: 'x'.repeat(2000) } });
  try {
    const real = join(base, 'elsewhere/synthetic-project'); mkdirSync(real, { recursive: true });
    writeFileSync(join(real, `${session}.jsonl`), call + '\n' + (filler + '\n').repeat(3000));
    const home = join(base, 'home'); mkdirSync(join(home, '.claude/projects'), { recursive: true });
    for (const name of ['a', 'b', 'c', 'd']) symlinkSync(real, join(home, '.claude/projects', `link-${name}`));
    const caller = await confirmCaller(home, { provider: 'claude', parentSessionId: session, toolUseId: 'toolu_ask' }, { tools: ['board_ask_human'], fields: { requestId: request } }, now);
    assert.equal(caller.sessionId, `claude:${session}`);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
