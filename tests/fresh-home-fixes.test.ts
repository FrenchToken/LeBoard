import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { boardOrigin, boardPort } from '../scripts/board-port.mjs';
import { DEFAULT_INSTRUCTIONS } from '../scripts/default-instructions.mjs';
import { ticketDocument } from '../scripts/ticket-question.mjs';

const repo = resolve('.');

test('the configured port is read as the server reads it, and a bad one is refused', () => {
  assert.equal(boardPort({}), 47831);
  assert.equal(boardPort({ PORT: '' }), 47831);
  assert.equal(boardOrigin({ PORT: '51234' }), 'http://127.0.0.1:51234');
  assert.throws(() => boardPort({ PORT: 'abc' }), /PORT must be/);
  assert.throws(() => boardPort({ PORT: '70000' }), /PORT must be/);
});

test('setup with another PORT writes that port into the tool credential and the role helper config', () => {
  const base = mkdtempSync(join(tmpdir(), 'board-port-')), home = join(base, 'home'), data = join(home, 'data'), bin = join(home, 'tools');
  mkdirSync(bin, { recursive: true }); mkdirSync(data, { recursive: true }); mkdirSync(join(home, 'tmp'));
  // A PATH with neither Claude nor Codex: nothing outside the temp HOME changes.
  for (const name of ['node', 'npm', 'git', 'dirname', 'uname', 'sh']) {
    const found = spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
    assert.ok(found); symlinkSync(found, join(bin, name));
  }
  const env = { ...process.env, HOME: home, MASTER_BOARD_DATA_DIR: data, TMPDIR: join(home, 'tmp'), PATH: bin, PORT: '51234', npm_config_update_notifier: 'false' };
  try {
    const run = spawnSync(process.execPath, ['--import', 'tsx', join(repo, 'scripts/setup.mjs')], { cwd: repo, env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(readFileSync(join(data, 'input-tool.json'), 'utf8')).url, 'http://127.0.0.1:51234');
    const runtime = JSON.parse(readFileSync(join(home, 'Regie/learning/bin/board-runtime.json'), 'utf8').toString());
    assert.equal(runtime.port, 51234);
    // A credential written with the default port moves to the port set later, and keeps its token.
    const saved = JSON.parse(readFileSync(join(data, 'input-tool.json'), 'utf8'));
    writeFileSync(join(data, 'input-tool.json'), JSON.stringify({ ...saved, url: 'http://127.0.0.1:47831' }) + '\n');
    const again = spawnSync(process.execPath, ['--import', 'tsx', join(repo, 'scripts/setup.mjs')], { cwd: repo, env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(JSON.parse(readFileSync(join(data, 'input-tool.json'), 'utf8')), saved);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('a ticket card accepts a page address on a Board port that is not the default', () => {
  const page = 'http://127.0.0.1:51234/artifacts/atlas-cache-epoch#step-3';
  const doc: any = ticketDocument({ stakes: 'participation', comesFrom: 'A synthetic test.', standsNow: 'Nothing runs.', mode: 'understand',
    subject: 'sandbox deletion', title: 'did the idle timer fire on time?', goal: 'Find why two sandboxes are never deleted.',
    answerUse: 'It tells us if the first step works.', ask: 'At what time is the deletion requested?', competence: 'core:agent-loop', page });
  assert.equal(doc.ticket.page, page);
  assert.throws(() => ticketDocument({ mode: 'understand', stakes: 'participation', page: 'https://example.com/x' } as never), /Board page URL|must be/);
});

async function initialize(profile: unknown): Promise<{ instructions?: string }> {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (profile === 'down') { response.statusCode = 500; response.end('{}'); } else response.end(JSON.stringify(profile));
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const base = mkdtempSync(join(tmpdir(), 'board-init-')), config = join(base, 'input-tool.json');
  writeFileSync(config, JSON.stringify({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 'a'.repeat(64) }));
  const helper = spawn(process.execPath, [join(repo, 'scripts/human-input.mjs'), '--config', config], { env: { ...process.env, HOME: base, MASTER_BOARD_TOOLS_POLL_MS: '600000' }, stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    const line = new Promise<string>(done => helper.stdout.once('data', data => done(String(data))));
    helper.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }) + '\n');
    return JSON.parse(await line).result;
  } finally { helper.kill(); server.close(); rmSync(base, { recursive: true, force: true }); }
}

test('agents get a short default text while the Board has no profile, and never over a real profile', { timeout: 30_000 }, async () => {
  assert.equal((await initialize({ profile: null, agentText: null })).instructions, DEFAULT_INSTRUCTIONS);
  assert.equal((await initialize({ profile: { id: 'user-profile' }, agentText: 'Principle one.' })).instructions, 'Principle one.');
  assert.equal((await initialize('down')).instructions, undefined);
  assert.match(DEFAULT_INSTRUCTIONS, /board_ask_human/); assert.match(DEFAULT_INSTRUCTIONS, /board\.question\/1/); assert.match(DEFAULT_INSTRUCTIONS, /user-profile/);
});
