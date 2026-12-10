import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, appendFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';

/*
 * #328: in a long session Claude Code can write a call row after the Board's bounded wait. The real MCP helper then
 * repeats a board_project call (same toolUseId) instead of returning UNCONFIRMED_CALLER; a row with other arguments is
 * never repeated. Synthetic transcript in a temp folder; nothing reads ~/.claude or the real Board.
 */
const parent = '20000000-0000-4000-8000-000000000328';
test('#328 helper: a late call row is proven on a repeat; a row with other arguments is refused at once', { timeout: 30_000 }, async () => {
  const wait = process.env.MASTER_BOARD_PROOF_WAIT_MS;
  process.env.MASTER_BOARD_PROOF_WAIT_MS = '300';
  const home = await mkdtemp(join(tmpdir(), 'board-328-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, config: { sessionRoots: [] }, demo: false, port: 0 }, store);
  const app = createApi(service), server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  service.runtime.port = address.port;
  await writeFile(service.inputCredential.file, JSON.stringify({ url: `http://127.0.0.1:${address.port}`, token: randomBytes(32).toString('hex') }));
  const transcript = join(home, '.claude/projects/synthetic', `${parent}.jsonl`);
  await mkdir(join(home, '.claude/projects/synthetic'), { recursive: true }); await writeFile(transcript, '');
  const row = (id: string, input: unknown) => appendFile(transcript, JSON.stringify({ type: 'assistant', sessionId: parent, timestamp: new Date().toISOString(),
    message: { content: [{ type: 'tool_use', id, name: 'mcp__master_board__board_project', input }] } }) + '\n');
  const helper = spawn(process.execPath, [resolve('scripts/human-input.mjs'), '--config', service.inputCredential.file], {
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: parent }, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: helper.stdout });
  const pending = new Map<number, (response: any) => void>(); let sequence = 0;
  lines.on('line', line => { const response = JSON.parse(line); pending.get(response.id)?.(response); pending.delete(response.id); });
  const call = (args: unknown, toolUseId: string) => new Promise<any>(done => {
    const id = ++sequence; pending.set(id, response => done(response.result));
    helper.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'board_project', arguments: args, _meta: { 'claudecode/toolUseId': toolUseId } } }) + '\n');
  });
  try {
    const plan = { action: 'plan', project: '@learning', now: { text: 'Open the Learning overview', who: 'You', minutes: 5, link: '/apprendre/progres' }, expectedPlanRevision: 0 };
    // The row lands after the first bounded wait (300 ms) but before the helper's last repeat.
    const late = call(plan, 'toolu_late');
    await delay(600); await row('toolu_late', plan);
    const applied = await late;
    assert.notEqual(applied.isError, true, applied.content?.[0]?.text);
    assert.equal(JSON.parse(applied.content[0].text).plan.plan.now.link, '/apprendre/progres');
    // Other arguments in the row: refused with the mismatch hint, after one request only.
    const other = { ...plan, expectedPlanRevision: 1, now: { ...plan.now, link: '/learn' } };
    await row('toolu_other', { ...other, now: { ...other.now, link: '/artifacts/x' } });
    const started = Date.now(), refused = await call(other, 'toolu_other');
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /^UNCONFIRMED_CALLER: .*other arguments/);
    assert.ok(Date.now() - started < 1000, 'a mismatch is not repeated');
    assert.equal(service.planView('@learning').plan.revision, 1);
  } finally {
    if (wait === undefined) delete process.env.MASTER_BOARD_PROOF_WAIT_MS; else process.env.MASTER_BOARD_PROOF_WAIT_MS = wait;
    helper.stdin.end(); helper.kill(); lines.close(); service.inputDelivery.stop();
    if ('closeAllConnections' in server) server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    store.close(); await rm(home, { recursive: true, force: true });
  }
});
