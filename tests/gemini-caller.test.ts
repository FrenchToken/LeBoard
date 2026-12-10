import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { confirmCaller, mainTranscript, sameArgs, transcriptSignature, type ToolExpectation } from '../server/native-inputs';
import { geminiBoardCalls } from '../server/transcript-search';
import { geminiCallerSession, geminiRowCalls } from '../scripts/native-caller.mjs';

// Gemini CLI and Antigravity callers. Synthetic HOME folders only: no real transcript, account or person.
const repo = resolve('.');
const home = () => mkdtempSync(join(tmpdir(), 'gemini-caller-'));
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const ask = (requestId: string, question = 'Synthetic question about a filter') => ({ requestId, question, waitSeconds: 30 });
const expectAsk = (args: Record<string, unknown>): ToolExpectation => ({ tools: ['board_ask_human', 'board_ask_ticket'], fields: { requestId: String(args.requestId) }, accept: sameArgs(args) });
const gemini = (parentSessionId: string, toolUseId: string) => ({ provider: 'gemini' as const, parentSessionId, toolUseId });
const nonce = () => `gemini-${randomUUID()}`;

/** An Antigravity conversation's logs folder under one of its roots. */
function antigravityLogs(base: string, conversation: string, root = '.gemini/antigravity') {
  const logs = join(base, root, 'brain', conversation, '.system_generated/logs');
  mkdirSync(logs, { recursive: true });
  return logs;
}
const planner = (step: number, toolCalls: unknown[], at = iso()) => JSON.stringify({ step_index: step, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: at, tool_calls: toolCalls });
const lazy = (tool: string, args: unknown, server: unknown = 'master_board') => ({ name: 'call_mcp_tool', args: { Arguments: args, ServerName: server, ToolName: tool } });
const userRow = (step: number) => JSON.stringify({ step_index: step, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: iso(), content: 'Synthetic request' });

/** A Gemini CLI session file: the header names the session, then one model row with its tool calls. */
function geminiCliSession(base: string, session: string, calls: { id: string; name: string; args: unknown }[], header = session, project = 'synthetic-project') {
  const chats = join(base, '.gemini/tmp', project, 'chats');
  mkdirSync(chats, { recursive: true });
  const path = join(chats, `session-2026-11-24T20-34-${header.slice(0, 8)}.jsonl`);
  writeFileSync(path, [JSON.stringify({ sessionId: header, projectHash: 'synthetic', startTime: iso(), lastUpdated: iso(), kind: 'main' }),
    JSON.stringify({ id: randomUUID(), timestamp: iso(), type: 'user', content: 'Synthetic request' }),
    JSON.stringify({ id: randomUUID(), timestamp: iso(), type: 'gemini', content: '', toolCalls: calls.map(c => ({ ...c, status: 'scheduled', timestamp: iso() })) })].join('\n') + '\n');
  return path;
}

test('row parsing: lazy, compact and eager Antigravity calls, Gemini CLI calls; another server or tool is no Board call', () => {
  const args = ask(randomUUID());
  const full = geminiBoardCalls(JSON.parse(planner(4, [{ name: 'view_file', args: {} }, lazy('board_ask_human', args)])));
  assert.deepEqual(full.map(c => [c.name, c.key]), [['mcp__master_board__board_ask_human', 'step-4-1']]);
  assert.deepEqual(full[0].input, args);
  const compact = geminiBoardCalls(JSON.parse(planner(5, [lazy('"board_mailbox"', JSON.stringify({}), '"master_board"')])));
  assert.deepEqual(compact.map(c => [c.tool, c.input]), [['board_mailbox', {}]]);
  assert.deepEqual(geminiBoardCalls(JSON.parse(planner(6, [lazy('board_ask_human', args, 'other_server')]))), []);
  assert.deepEqual(geminiBoardCalls(JSON.parse(planner(7, [{ name: 'mcp_master_board_board_work', args: { action: 'list' } }]))).map(c => c.name), ['mcp__master_board__board_work']);
  assert.deepEqual(geminiBoardCalls(JSON.parse(planner(8, [{ name: 'board_work', args: {} }]))), [], 'an eager Antigravity tool carries its server prefix');
  assert.deepEqual(geminiBoardCalls({ step_index: 9, source: 'USER_EXPLICIT', type: 'PLANNER_RESPONSE', tool_calls: [lazy('board_ask_human', args)] }), [], 'only the model calls');
  const cli = geminiBoardCalls({ type: 'gemini', timestamp: iso(), toolCalls: [{ id: 'c1', name: 'mcp_master_board_board_ask_human', args }, { id: 'c2', name: 'mcp__master_board__board_mailbox', args: {} }, { id: 'c3', name: 'board_work', args: {} }, { id: 'c4', name: 'read_file', args: {} }] });
  assert.deepEqual(cli.map(c => [c.tool, c.key]), [['board_ask_human', 'c1'], ['board_mailbox', 'c2'], ['board_work', 'c3']]);
  // The helper reads rows by the same rules.
  assert.deepEqual(geminiRowCalls(JSON.parse(planner(4, [{ name: 'view_file', args: {} }, lazy('board_ask_human', args)]))).map(c => c.key), ['step-4-1']);
});

test('Antigravity transcript_full.jsonl: the exact lazy call proves its conversation; forged, other or replayed calls fail closed', async () => {
  const base = home(), conversation = randomUUID(), args = ask(randomUUID());
  writeFileSync(join(antigravityLogs(base, conversation), 'transcript_full.jsonl'), [userRow(1), planner(2, [lazy('board_ask_human', args)])].join('\n') + '\n');
  try {
    const first = nonce();
    const caller = await confirmCaller(base, gemini(conversation, first), expectAsk(args));
    assert.deepEqual(caller, { sessionId: `gemini:${conversation}`, parent: conversation, toolUseId: first, attribution: 'confirmed-transcript' });
    assert.equal((await confirmCaller(base, gemini(conversation, first), expectAsk(args))).sessionId, `gemini:${conversation}`, 'the same call is its own retry');
    await assert.rejects(confirmCaller(base, gemini(conversation, first), expectAsk(ask(randomUUID()))), (e: any) => e.code === 'UNCONFIRMED_CALLER' && e.status === 409, 'a cached proof is checked again');
    await assert.rejects(confirmCaller(base, gemini(conversation, nonce()), expectAsk({ ...args, question: 'Synthetic replaced question' })), /UNCONFIRMED_CALLER/, 'forged arguments');
    await assert.rejects(confirmCaller(base, gemini(conversation, nonce()), expectAsk(ask(randomUUID()))), /UNCONFIRMED_CALLER/, 'another request');
    await assert.rejects(confirmCaller(base, gemini(conversation, nonce()), expectAsk(args)), /UNCONFIRMED_CALLER/, 'a row one toolUseId proved never proves another');
    await assert.rejects(confirmCaller(base, gemini(randomUUID(), nonce()), expectAsk(args)), /UNCONFIRMED_CALLER/, 'another conversation');
    await assert.rejects(confirmCaller(base, gemini('not-a-uuid', nonce()), expectAsk(args)), (e: any) => e.status === 403);
    await assert.rejects(confirmCaller(base, gemini(conversation, 'bad id/../x'), expectAsk(args)), (e: any) => e.status === 403);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('Antigravity compact transcript.jsonl: JSON-encoded server, tool and arguments prove the call; another server never does', async () => {
  const base = home(), conversation = randomUUID(), args = ask(randomUUID()), other = ask(randomUUID());
  writeFileSync(join(antigravityLogs(base, conversation, '.gemini/antigravity-cli'), 'transcript.jsonl'), [
    planner(3, [lazy('"board_ask_human"', JSON.stringify(args), '"master_board"')]),
    planner(4, [lazy('"board_ask_human"', JSON.stringify(other), '"another_server"')]),
  ].join('\n') + '\n');
  try {
    assert.equal((await confirmCaller(base, gemini(conversation, nonce()), expectAsk(args))).sessionId, `gemini:${conversation}`);
    await assert.rejects(confirmCaller(base, gemini(conversation, nonce()), expectAsk(other)), /UNCONFIRMED_CALLER/, 'wrong server name');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('Antigravity eager calls, the T3 Code profile root, a named row, and the 10-minute bound without an expectation', async () => {
  const base = home(), conversation = randomUUID(), args = ask(randomUUID()), mailbox = randomUUID();
  writeFileSync(join(antigravityLogs(base, conversation, '.t3/userdata/providers/antigravity/profile-a/antigravity-acp'), 'transcript_full.jsonl'),
    planner(7, [{ name: 'mcp_master_board_board_ask_human', args }]) + '\n');
  writeFileSync(join(antigravityLogs(base, mailbox), 'transcript_full.jsonl'), planner(2, [lazy('board_mailbox', {})], iso(60 * 60_000)) + '\n');
  try {
    await assert.rejects(confirmCaller(base, gemini(conversation, 'g0011aabb:step-7-0'), expectAsk({ ...args, question: 'Synthetic other text' })),
      (e: any) => e.code === 'UNCONFIRMED_CALLER' && e.status === 409 && e.evidenceMismatch === true, 'a named row with other arguments is a mismatch');
    assert.equal((await confirmCaller(base, gemini(conversation, nonce()), expectAsk(args))).sessionId, `gemini:${conversation}`);
    await assert.rejects(confirmCaller(base, gemini(mailbox, nonce())), /UNCONFIRMED_CALLER/, 'an hour-old call proves nothing without an expectation');
    appendFileSync(join(base, '.gemini/antigravity/brain', mailbox, '.system_generated/logs/transcript_full.jsonl'), planner(3, [lazy('board_mailbox', {})]) + '\n');
    assert.equal((await confirmCaller(base, gemini(mailbox, nonce()))).sessionId, `gemini:${mailbox}`, 'a new proof reads the new row');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('a recent call proves an observation without an expectation, and is never cached for a later bound call', async () => {
  const base = home(), conversation = randomUUID(), args = ask(randomUUID());
  writeFileSync(join(antigravityLogs(base, conversation), 'transcript_full.jsonl'), planner(2, [lazy('board_mailbox', {})]) + '\n');
  try {
    const id = nonce();
    assert.equal((await confirmCaller(base, gemini(conversation, id))).sessionId, `gemini:${conversation}`);
    await assert.rejects(confirmCaller(base, gemini(conversation, id), expectAsk(args)), /UNCONFIRMED_CALLER/, 'the observation lends nothing');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('Gemini CLI session files: the first line must name the session; the call must hold the same tool and arguments', async () => {
  const base = home(), session = randomUUID(), forged = randomUUID(), args = ask(randomUUID());
  geminiCliSession(base, session, [{ id: 'call-synthetic-1', name: 'mcp_master_board_board_ask_human', args }]);
  // A file named for one session whose header names another proves nothing for the first.
  geminiCliSession(base, forged, [{ id: 'call-synthetic-2', name: 'mcp_master_board_board_ask_human', args: ask(randomUUID()) }], randomUUID(), 'other-project');
  try {
    assert.equal((await confirmCaller(base, gemini(session, 'call-synthetic-1'), expectAsk(args))).sessionId, `gemini:${session}`);
    assert.equal((await confirmCaller(base, gemini(session, nonce()), expectAsk(args)).catch(e => e.code)), 'UNCONFIRMED_CALLER', 'the row is claimed by its own call id');
    await assert.rejects(confirmCaller(base, gemini(forged, nonce())), /UNCONFIRMED_CALLER/, 'header mismatch');
    await assert.rejects(confirmCaller(base, gemini(session, nonce()), expectAsk({ ...args, question: 'Synthetic replaced question' })), /UNCONFIRMED_CALLER/);
    const main = await mainTranscript(base, `gemini:${session}`);
    assert.equal(main?.provider, 'gemini'); assert.equal(main?.child, false);
    assert.match(await transcriptSignature(main!), /session-2026-11-24T20-34-/);
    assert.equal(await mainTranscript(base, `gemini:${forged}`), null);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('a transcript reached through a link outside the fixed folders is never read', async () => {
  const base = home(), outside = home(), conversation = randomUUID(), args = ask(randomUUID());
  const elsewhere = join(outside, 'logs');
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(join(elsewhere, 'transcript_full.jsonl'), planner(2, [lazy('board_ask_human', args)]) + '\n');
  mkdirSync(join(base, '.gemini/antigravity/brain', conversation, '.system_generated'), { recursive: true });
  symlinkSync(elsewhere, join(base, '.gemini/antigravity/brain', conversation, '.system_generated/logs'));
  try {
    await assert.rejects(confirmCaller(base, gemini(conversation, nonce()), expectAsk(args)), /UNCONFIRMED_CALLER/);
    assert.equal(await mainTranscript(base, `gemini:${conversation}`), null);
  } finally { rmSync(base, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
});

test('geminiCallerSession: metadata, then environment, then the recent transcript holding this exact call', async () => {
  const base = home(), conversation = randomUUID(), declared = randomUUID(), args = ask(randomUUID());
  const logs = antigravityLogs(base, conversation);
  writeFileSync(join(logs, 'transcript_full.jsonl'), planner(2, [lazy('board_ask_human', args)]) + '\n');
  try {
    assert.equal(geminiCallerSession({}, { home: base }), undefined, 'no Gemini client and no fallback: no identity');
    assert.deepEqual(geminiCallerSession({}, { home: base, meta: { conversationId: declared, progressToken: 'p-1' } }), { parentSessionId: declared, toolUseId: 'gemini-p-1' });
    const fromEnv = geminiCallerSession({ ANTIGRAVITY_CONVERSATION_ID: declared }, { home: base, meta: { toolUseId: 'call/1' } });
    assert.deepEqual(fromEnv, { parentSessionId: declared, toolUseId: 'call_1' });
    // Discovery: the conversation whose transcript holds this exact call, named by its row key.
    const found = geminiCallerSession({ ANTIGRAVITY_AGENT: '1' }, { home: base, tool: 'board_ask_human', args })!;
    assert.equal(found.parentSessionId, conversation);
    assert.match(found.toolUseId, /^g[0-9a-f]{8}:step-2-0$/);
    assert.equal((await confirmCaller(base, gemini(found.parentSessionId, found.toolUseId), expectAsk(args))).sessionId, `gemini:${conversation}`);
    // A repeated identical call names the newer row, never the one this helper already named.
    appendFileSync(join(logs, 'transcript_full.jsonl'), planner(3, [lazy('board_ask_human', args)]) + '\n');
    assert.match(geminiCallerSession({ ANTIGRAVITY_AGENT: '1' }, { home: base, tool: 'board_ask_human', args })!.toolUseId, /:step-3-0$/);
    // The fallback finds a recent conversation even without a client variable; the server still proves the call.
    assert.equal(geminiCallerSession({}, { home: base, tool: 'board_mailbox', args: {}, fallback: true })?.parentSessionId, conversation);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('geminiCallerSession under Gemini CLI: the project of cwd, the header session id and the call id', async () => {
  const base = home(), session = randomUUID(), args = ask(randomUUID()), project = join(base, 'work');
  mkdirSync(project);
  const path = geminiCliSession(base, session, [{ id: 'call-cli-7', name: 'mcp_master_board_board_ask_human', args }]);
  writeFileSync(join(path, '../../.project_root'), project);
  try {
    const found = geminiCallerSession({ GEMINI_CLI: '1' }, { home: base, cwd: project, tool: 'board_ask_human', args, meta: { progressToken: randomUUID() } })!;
    assert.equal(found.parentSessionId, session);
    assert.match(found.toolUseId, /^g[0-9a-f]{8}:call-cli-7$/);
    assert.equal((await confirmCaller(base, gemini(found.parentSessionId, found.toolUseId), expectAsk(args))).sessionId, `gemini:${session}`);
    const unnamed = geminiCallerSession({ GEMINI_CLI: '1' }, { home: base, cwd: project, tool: 'board_mailbox', args: {}, meta: { progressToken: 'tok-9' } })!;
    assert.deepEqual(unnamed, { parentSessionId: session, toolUseId: 'gemini-tok-9' }, 'no matching row: the newest session of this project, the progress token');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('POST /input-api/ask with a Gemini identity publishes the card as gemini:<uuid>', async () => {
  const { BoardStore } = await import('../server/store');
  const { BoardService } = await import('../server/service');
  const { createApi } = await import('../server/app');
  const root = home(), conversation = randomUUID(), args = ask(randomUUID(), 'Keep the synthetic filter?');
  mkdirSync(join(root, 'learning'), { recursive: true });
  writeFileSync(join(antigravityLogs(root, conversation), 'transcript_full.jsonl'), [userRow(1), planner(2, [lazy('board_ask_human', args)])].join('\n') + '\n');
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  const app = createApi(service);
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'X-Master-Board-Input-Version': '2' };
  const post = (identity: unknown, input: unknown) => app.request('http://127.0.0.1:47831/input-api/ask', { method: 'POST', headers, body: JSON.stringify({ identity, input }) });
  try {
    const { waitSeconds: _wait, ...input } = args;
    const response = await post(gemini(conversation, nonce()), input);
    assert.equal(response.status, 200, await response.clone().text());
    const card = service.attention.list().find(r => r.id === `input:${args.requestId}`);
    assert.ok(card, 'the card is in the Inbox');
    assert.equal(card!.asker.sessionId, `gemini:${conversation}`);
    // A forged Gemini identity publishes nothing.
    const forged = ask(randomUUID());
    const { waitSeconds: _w2, ...forgedInput } = forged;
    const refused = await post(gemini(randomUUID(), nonce()), forgedInput);
    const body = await refused.json();
    assert.ok(refused.status !== 200 || body.status === 'verifying', JSON.stringify(body));
    assert.equal(body.asker, undefined, 'no card comes back');
    assert.equal(service.attention.list().some(r => r.id === `input:${forged.requestId}`), false);
  } finally { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /input-api/cancel with a Gemini identity closes its own card (#596)', async () => {
  const { BoardStore } = await import('../server/store');
  const { BoardService } = await import('../server/service');
  const { createApi } = await import('../server/app');
  const root = home(), conversation = randomUUID(), args = ask(randomUUID(), 'Keep the synthetic filter?');
  const cancel: Record<string, unknown> = { questionId: `input:${args.requestId}`, reason: 'Rejected by the owner' };
  mkdirSync(join(root, 'learning'), { recursive: true });
  const logFile = join(antigravityLogs(root, conversation), 'transcript_full.jsonl');
  writeFileSync(logFile, [userRow(1), planner(2, [lazy('board_ask_human', args)])].join('\n') + '\n');
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  const app = createApi(service);
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'X-Master-Board-Input-Version': '2' };
  const post = (action: string, identity: unknown, input: unknown) => app.request(`http://127.0.0.1:47831/input-api/${action}`, { method: 'POST', headers, body: JSON.stringify({ identity, input }) });
  try {
    const { waitSeconds: _wait, ...input } = args;
    const asked = await post('ask', gemini(conversation, nonce()), input);
    assert.equal(asked.status, 200);
    cancel.token = (await asked.json()).token;
    assert.match(String(cancel.token), /^[a-f0-9]{64}$/, 'the ask returns the private token');
    appendFileSync(logFile, planner(3, [lazy('board_cancel_question', cancel)]) + '\n');
    const response = await post('cancel', gemini(conversation, nonce()), cancel);
    assert.equal(response.status, 200, await response.clone().text());
    assert.ok(service.attention.get(String(cancel.questionId)).closed, 'the card is closed');
    // Another Gemini conversation, even holding the token, cannot cancel a card it did not ask.
    const second = ask(randomUUID(), 'Second synthetic question?'), { waitSeconds: _w2, ...secondInput } = second;
    appendFileSync(logFile, planner(4, [lazy('board_ask_human', second)]) + '\n');
    const secondAsked = await post('ask', gemini(conversation, nonce()), secondInput);
    assert.equal(secondAsked.status, 200);
    const stolen = { questionId: `input:${second.requestId}`, token: (await secondAsked.json()).token };
    const other = randomUUID();
    writeFileSync(join(antigravityLogs(root, other), 'transcript_full.jsonl'), [userRow(1), planner(2, [lazy('board_cancel_question', stolen)])].join('\n') + '\n');
    const refused = await post('cancel', gemini(other, nonce()), stolen);
    assert.notEqual(refused.status, 200, 'another conversation is refused');
    assert.equal(service.attention.get(stolen.questionId).closed, null, 'the card stays open');
  } finally { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

/* ───────────── Installer ───────────── */

function installerFixture() {
  const base = mkdtempSync(join(tmpdir(), 'gemini-install-')), h = join(base, 'home'), data = join(h, 'data'), bin = join(base, 'bin');
  mkdirSync(data, { recursive: true }); mkdirSync(bin);
  const run = () => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import(${JSON.stringify(join(repo, 'scripts/install-input-tools.mjs'))}).then(m=>m.installInputTools({dataDir:${JSON.stringify(data)},origin:'http://127.0.0.1:47831'})).catch(e=>{console.error(e.message);process.exit(1);})`],
  { env: { HOME: h, PATH: bin, TMPDIR: join(base, 'tmp') }, encoding: 'utf8', timeout: 60_000 });
  mkdirSync(join(base, 'tmp'));
  return { base, home: h, data, bin, run, clean: () => rmSync(base, { recursive: true, force: true }) };
}
function tree(dir: string): unknown {
  if (!existsSync(dir)) return null;
  return readdirSync(dir).sort().map(name => {
    const file = join(dir, name), stat = lstatSync(file);
    return [name, stat.isSymbolicLink() ? readlinkSync(file) : stat.isDirectory() ? tree(file) : [readFileSync(file, 'base64'), stat.mtimeMs]];
  });
}

test('installer: Gemini CLI, Antigravity (0-byte mcp_config.json), a T3 Code profile and skills, idempotent', { timeout: 120_000 }, () => {
  const f = installerFixture();
  try {
    writeFileSync(join(f.bin, 'gemini'), `#!${process.execPath}\nconsole.log('0.0.0-synthetic');\n`, { mode: 0o700 });
    mkdirSync(join(f.home, '.gemini/config'), { recursive: true });
    writeFileSync(join(f.home, '.gemini/settings.json'), JSON.stringify({ ui: { theme: 'synthetic' }, mcpServers: { other: { command: 'other' } } }));
    writeFileSync(join(f.home, '.gemini/config/mcp_config.json'), '');
    const profile = join(f.home, '.t3/userdata/providers/antigravity/profile-a/config');
    mkdirSync(profile, { recursive: true });
    const kept = join(f.home, '.t3/userdata/providers/antigravity/profile-b/config');
    mkdirSync(kept, { recursive: true }); writeFileSync(join(kept, 'mcp_config.json'), '{"mcpServers":{}}');
    const first = f.run(); assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Gemini CLI, Antigravity/);
    const settings = JSON.parse(readFileSync(join(f.home, '.gemini/settings.json'), 'utf8'));
    assert.equal(settings.ui.theme, 'synthetic'); assert.equal(settings.mcpServers.other.command, 'other');
    assert.equal(settings.mcpServers.master_board.trust, true);
    assert.match(settings.mcpServers.master_board.args.join(' '), /human-input\.mjs --config .*input-tool\.json$/);
    const agy = JSON.parse(readFileSync(join(f.home, '.gemini/config/mcp_config.json'), 'utf8'));
    assert.deepEqual(agy.mcpServers.master_board, { command: settings.mcpServers.master_board.command, args: settings.mcpServers.master_board.args });
    assert.equal(readlinkSync(join(profile, 'mcp_config.json')), join(f.home, '.gemini/config/mcp_config.json'));
    assert.equal(readFileSync(join(kept, 'mcp_config.json'), 'utf8'), '{"mcpServers":{}}', 'an existing profile file is never replaced');
    for (const dir of ['.gemini/skills', '.gemini/config/skills', '.claude/skills']) {
      const skills = readdirSync(join(f.home, dir));
      assert.ok(skills.length > 0, dir);
      for (const name of skills) assert.ok(lstatSync(join(f.home, dir, name)).isSymbolicLink(), `${dir}/${name}`);
    }
    assert.equal(existsSync(join(f.home, '.codex')), false);
    const backups = readdirSync(join(f.data, 'setup-backups'), { recursive: true }).map(String);
    assert.ok(backups.some(name => name.endsWith('_settings.json')) && backups.some(name => name.endsWith('_mcp_config.json')), 'both files were backed up');
    const before = tree(f.home), second = f.run(); assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(tree(f.home), before, 'a second run changes nothing');
  } finally { f.clean(); }
});

test('installer: without Gemini or Antigravity nothing under ~/.gemini or ~/.t3 is created; a different server is refused before any change', { timeout: 120_000 }, () => {
  const f = installerFixture();
  try {
    const result = f.run(); assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(join(f.home, '.gemini')), false);
    assert.equal(existsSync(join(f.home, '.t3')), false);
  } finally { f.clean(); }
  const g = installerFixture();
  try {
    mkdirSync(join(g.home, '.gemini'), { recursive: true });
    const original = JSON.stringify({ mcpServers: { master_board: { command: 'different', args: [] } } });
    writeFileSync(join(g.home, '.gemini/settings.json'), original);
    const result = g.run(); assert.equal(result.status, 1);
    assert.match(result.stderr, /different Gemini CLI master_board server/);
    assert.equal(readFileSync(join(g.home, '.gemini/settings.json'), 'utf8'), original);
    assert.equal(existsSync(join(g.home, '.claude.json')), false, 'Claude was not configured either');
    assert.equal(existsSync(join(g.data, 'input-tool.json')), false);
  } finally { g.clean(); }
});
