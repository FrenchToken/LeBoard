import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import serviceFiles from '../scripts/service-files.json';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { prepareRuntime, writeToolsStamp } from '../scripts/service-install.mjs';

const repo = resolve(import.meta.dirname, '..');
/** A temp app: only the tool scripts and the one shared JSON file. Never the installed app or a real data folder. */
function app(t: test.TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'tools-reload-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, 'scripts')); mkdirSync(join(base, 'shared'));
  for (const f of readdirSync(join(repo, 'scripts'), { withFileTypes: true })) if (f.isFile()) cpSync(join(repo, 'scripts', f.name), join(base, 'scripts', f.name));
  cpSync(join(repo, 'shared/artifact-topics.json'), join(base, 'shared/artifact-topics.json'));
  writeFileSync(join(base, 'config.json'), JSON.stringify({ url: 'http://127.0.0.1:1', token: 'a'.repeat(64) }));
  return base;
}
function client(t: test.TestContext, base: string, poll = '100', extra: Record<string, string> = {}) {
  const child = spawn(process.execPath, [join(base, 'scripts/human-input.mjs'), '--config', join(base, 'config.json')], {
    env: { ...process.env, MASTER_BOARD_TOOLS_POLL_MS: poll, CLAUDE_CONFIG_DIR: join(base, 'no-claude'), ...extra }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  let stderr = ''; child.stderr.on('data', d => { stderr += d; });
  const notices: string[] = [], pending = new Map<number, (r: any) => void>(); let seq = 0;
  createInterface({ input: child.stdout }).on('line', line => {
    const m = JSON.parse(line);
    if (m.id !== undefined) { pending.get(m.id)?.(m); pending.delete(m.id); } else notices.push(m.method);
  });
  const rpc = (method: string, params: unknown = {}) => new Promise<any>((res, rej) => {
    const id = ++seq, timer = setTimeout(() => rej(Error(`no answer to ${method}`)), 8000);
    pending.set(id, r => { clearTimeout(timer); res(r.result ?? r); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const hello = async () => { const init = await rpc('initialize', { protocolVersion: '2024-11-05' }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'); return init; };
  return { rpc, hello, notices, stderr: () => stderr, child };
}
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 6000) => { for (let i = 0; i < ms / 50 && !f(); i++) await wait(50); };
const describe = async (c: ReturnType<typeof client>, name: string) => (await c.rpc('tools/list')).tools.find((x: any) => x.name === name)?.description;
const PAGE = 'scripts/page-notes.mjs', NAME = 'board_page_notes';

test('a new stamp reloads every definitions module, announces it once, and tools/list shows the new text', { timeout: 30_000 }, async t => {
  const base = app(t), c = client(t, base);
  const init = await c.hello();
  assert.equal(init.capabilities.tools.listChanged, true);
  const before = await describe(c, NAME); assert.ok(before);
  // Edit a leaf (page-notes) AND the module that reads it through two levels (board-tools holds the tool list).
  const file = join(base, PAGE), text = readFileSync(file, 'utf8');
  const tail = 'The Board stamps your session as the author; never pass one.';
  assert.ok(text.includes(tail));
  writeFileSync(file, text.replace(tail, tail + ' RELOADED-LEAF'));
  const rooms = join(base, 'scripts/room-tools.mjs'), rt = readFileSync(rooms, 'utf8');
  assert.ok(rt.includes('Stable UUID.'));
  writeFileSync(rooms, rt.replaceAll('Stable UUID.', 'Stable UUID RELOADED-ROOM.'));
  await wait(300);
  assert.equal(await describe(c, NAME), before, 'no stamp yet: old list');
  writeFileSync(join(base, 'tools-stamp.json'), '{"hash":"one"}\n');
  await until(() => c.notices.length > 0);
  assert.deepEqual(c.notices, ['notifications/tools/list_changed']);
  assert.match(await describe(c, NAME), /RELOADED-LEAF$/);
  const all = (await c.rpc('tools/list')).tools; assert.ok(JSON.stringify(all).includes('RELOADED-ROOM'));
  await wait(500); // several polls with the same stamp: no second notice
  assert.equal(c.notices.length, 1);
});

test('a broken definitions file keeps the old list, writes one line per attempt (one retry), and the server answers; the next stamp recovers', { timeout: 30_000 }, async t => {
  const base = app(t), c = client(t, base, '100', { MASTER_BOARD_TOOLS_RETRY_MS: '300' });
  await c.hello();
  const before = await describe(c, NAME), file = join(base, PAGE), good = readFileSync(file, 'utf8');
  writeFileSync(file, good + '\nexport const = ;');
  writeFileSync(join(base, 'tools-stamp.json'), '{"hash":"broken"}\n');
  await until(() => c.stderr().includes('old ones kept'));
  await wait(1000); // the first failure, one retry for the same stamp, then silence
  assert.equal(c.stderr().trim().split('\n').length, 2);
  assert.deepEqual(c.notices, []);
  assert.equal(await describe(c, NAME), before);
  assert.deepEqual(await c.rpc('ping'), {});
  writeFileSync(file, good.replace('never pass one.', 'never pass one. FIXED'));
  writeFileSync(join(base, 'tools-stamp.json'), '{"hash":"fixed"}\n');
  await until(() => c.notices.length > 0);
  assert.match(await describe(c, NAME), /FIXED$/);
});

test('no stamp file: the server behaves as before and sends no notice', { timeout: 20_000 }, async t => {
  const base = app(t), c = client(t, base, '50');
  const init = await c.hello();
  assert.ok((await c.rpc('tools/list')).tools.length > 10); assert.ok(init.serverInfo.version);
  await wait(400); assert.deepEqual(c.notices, []);
});

test('the install writes the stamp last, after the tool files and the dependencies', t => {
  const base = mkdtempSync(join(tmpdir(), 'tools-stamp-')); t.after(() => rmSync(base, { recursive: true, force: true }));
  const support = join(base, 'support'); mkdirSync(support);
  let stampDuringInstall: boolean | null = null, scriptsDuringInstall = false;
  const source = join(base, 'source'); mkdirSync(join(source, 'scripts'), { recursive: true }); mkdirSync(join(source, 'shared'));
  for (const item of serviceFiles) { const path = join(source, item); if (!existsSync(path)) { mkdirSync(dirname(path), { recursive: true }); if (item.includes('.')) writeFileSync(path, 'synthetic'); else mkdirSync(path); } }
  writeFileSync(join(source, 'scripts/page-notes.mjs'), 'export const a = 1;'); writeFileSync(join(source, 'shared/artifact-topics.json'), '{}');
  const prepared = prepareRuntime(source, support, directory => { stampDuringInstall = existsSync(join(directory, 'tools-stamp.json')); scriptsDuringInstall = existsSync(join(directory, 'scripts/page-notes.mjs')); });
  assert.equal(scriptsDuringInstall, true); assert.equal(stampDuringInstall, false);
  const stamp = JSON.parse(readFileSync(join(prepared, 'tools-stamp.json'), 'utf8'));
  assert.match(stamp.hash, /^[a-f0-9]{64}$/);
  const first = stamp.hash;
  writeFileSync(join(prepared, 'scripts/page-notes.mjs'), readFileSync(join(prepared, 'scripts/page-notes.mjs'), 'utf8') + '\n// changed');
  writeToolsStamp(prepared, 'abc');
  assert.notEqual(JSON.parse(readFileSync(join(prepared, 'tools-stamp.json'), 'utf8')).hash, first);
  rmSync(prepared, { recursive: true, force: true });
});

test('a tool that is new in the install is listed and callable after the reload; an older server answers with a clear error', { timeout: 30_000 }, async t => {
  const base = app(t);
  const seen: string[] = [];
  const stub = createServer((req, res) => { seen.push(`${req.method} ${req.url}`); req.resume(); req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end('{"ok":"stub"}'); }); });
  stub.listen(0, '127.0.0.1'); await once(stub, 'listening'); t.after(() => stub.close());
  const port = (stub.address() as any).port, nativeId = '20000000-0000-4000-8000-000000000002';
  writeFileSync(join(base, 'config.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, token: 'a'.repeat(64), managed: { nativeId } }));
  const c = client(t, base, '100', { CLAUDE_CODE_SESSION_ID: nativeId });
  await c.hello();
  const probe = { name: 'board_probe_new', arguments: {}, _meta: { 'claudecode/toolUseId': 'toolu_probe' } };
  assert.match(JSON.stringify(await c.rpc('tools/call', probe)), /Unknown tool/);
  const bt = join(base, 'scripts/board-tools.mjs'), tr = join(base, 'scripts/tool-routes.mjs');
  writeFileSync(bt, readFileSync(bt, 'utf8').replace('...roomTools,', "...roomTools, {name:'board_probe_new',description:'A new tool.',inputSchema:{type:'object',properties:{},additionalProperties:false}},"));
  writeFileSync(tr, readFileSync(tr, 'utf8').replace("board_work: ['work', true],", "board_probe_new: ['probe-new', true], board_work: ['work', true],"));
  writeFileSync(join(base, 'tools-stamp.json'), '{"hash":"new-tool"}\n');
  await until(() => c.notices.length > 0);
  assert.ok((await c.rpc('tools/list')).tools.some((x: any) => x.name === 'board_probe_new'));
  const result = await c.rpc('tools/call', probe);
  assert.ok(!result.isError, JSON.stringify(result));
  assert.ok(seen.includes('POST /input-api/probe-new'), seen.join());
  // The next install removes the exports the running server needs: a clear error, not a TypeError.
  writeFileSync(tr, "export const renamed = 1;\n");
  const entry = join(base, 'scripts/tools-entry.mjs');
  writeFileSync(entry, readFileSync(entry, 'utf8').replace("export { toolRoute } from './tool-routes.mjs';", "export { renamed as toolRouteRenamed } from './tool-routes.mjs';"));
  writeFileSync(join(base, 'tools-stamp.json'), '{"hash":"older-server"}\n');
  await until(() => c.notices.length > 1);
  const old = await c.rpc('tools/call', probe);
  assert.match(JSON.stringify(old), /older than the installed tools: reconnect the tool server/);
});
