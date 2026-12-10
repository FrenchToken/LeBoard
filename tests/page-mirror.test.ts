import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { PageStore } from '../server/page-store';
import { serve } from '@hono/node-server';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AddressInfo } from 'node:net';

// Synthetic pages in a temp data dir. Nothing reaches claude.ai or the real Board.
const ORIGIN = 'http://127.0.0.1:47831';
const browser = { Origin: ORIGIN, 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json' };
const writer = { provider: 'claude' as const, sessionId: '11111111-1111-4111-8111-111111111111', path: null };
const other = { provider: 'claude' as const, sessionId: '22222222-2222-4222-8222-222222222222', path: null };
const html = (body: string) => `<!doctype html><html><head><title>T</title></head><body>${body}</body></html>`;
const meta = { purpose: 'explain' as const, origin: 'work' as const };
const COPY = 'https://claude.ai/code/artifact/sample-copy';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'page-mirror-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: true, config: { sessionRoots: [],
    projects: [{ id: 'career', label: "zephyr" }, { id: 'sample', label: 'Sample' }] as never, personal: { learningRoot: join(root, 'learning') } } }, store);
  let token = ((service.inputCredential as unknown as { token: Buffer | null }).token)?.toString('hex');
  if (!token) { token = randomBytes(32).toString('hex'); writeFileSync(service.inputCredential.file, JSON.stringify({ url: ORIGIN, token })); }
  const app = createApi(service);
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = browser) => {
    const r = await app.request(`${ORIGIN}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, body: JSON.parse(await r.text()) };
  };
  const desktop = (id: string, version = 1) => call('POST', '/artifact-api/desktop', { id, version, url: `${COPY}-${id}` },
    { authorization: `Bearer ${token}`, 'content-type': 'application/json' });
  const publish = (title: string, project = 'sample', extra: Record<string, unknown> = {}, source = writer) =>
    service.pages.publish({ title, html: html(title), project, ...meta, ...extra }, source).id;
  return { root, store, service, app, token, call, desktop, publish, close() { store.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('the mirror list leaves out career, private, private-project and localOnly pages; a public page still mirrors', async () => {
  const f = fixture();
  try {
    const career = f.publish("zephyr sample", 'career');
    const flagged = f.publish('Flagged sample'); f.service.catalogueFacts.merge(`page:${flagged}`, { private: true, source: 'owner' });
    const spaced = f.publish('Spaced sample'); f.service.catalogueFacts.merge(`page:${spaced}`, { space: 'private', source: 'owner' });
    const linked = f.publish('Linked sample');
    const project = f.store.workProjects.create('Sample private project');
    f.store.workProjects.addLink(project.id, { kind: 'page', ref: linked }, 'agent', 'Linked sample');
    const patched = await f.call('PATCH', `/api/work/projects/${encodeURIComponent(project.id)}`, { private: true, expectedRevision: 1 });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    const local = f.publish('Local sample', 'sample', { localOnly: true });
    const open = f.publish('Public sample');

    const mirror = await f.call('GET', '/api/pages/mirror');
    assert.equal(mirror.status, 200);
    assert.deepEqual(mirror.body.pages.map((p: { id: string }) => p.id), [open]);
    const all = (await f.call('GET', '/api/pages')).body.pages as { id: string; localOnly: boolean }[];
    assert.deepEqual(all.filter(p => p.localOnly).map(p => p.id).sort(), [career, flagged, spaced, linked, local].sort());
    assert.equal((await f.call('GET', `/api/pages/${open}`)).body.localOnly, false);

    for (const id of [career, flagged, spaced, linked, local]) {
      const refused = await f.desktop(id);
      assert.equal(refused.status, 409, id); assert.equal(refused.body.code ?? refused.body.error?.split(':')[0], 'PAGE_LOCAL_ONLY', JSON.stringify(refused.body));
      assert.equal((await f.call('GET', `/api/pages/${id}`)).body.desktop, null, `${id} has no copy`);
    }
    const copied = await f.desktop(open);
    assert.equal(copied.status, 200, JSON.stringify(copied.body)); assert.equal(copied.body.desktop.url, `${COPY}-${open}`);
    assert.deepEqual((await f.call('GET', '/api/pages/mirror')).body.pages, []);
  } finally { f.close(); }
});

test('a page that becomes private after its copy keeps the record, shows desktopStale and is never updated', async () => {
  const f = fixture();
  try {
    const id = f.publish('Once public sample');
    assert.equal((await f.desktop(id)).status, 200);
    f.service.pages.publish({ id, title: 'Once public sample', html: html('v2'), project: 'sample', ...meta }, writer);
    assert.deepEqual((await f.call('GET', '/api/pages/mirror')).body.pages.map((p: { id: string }) => p.id), [id]);
    f.service.catalogueFacts.merge(`page:${id}`, { private: true, source: 'owner' });
    assert.deepEqual((await f.call('GET', '/api/pages/mirror')).body.pages, []);
    const detail = (await f.call('GET', `/api/pages/${id}`)).body;
    assert.equal(detail.localOnly, true); assert.equal(detail.desktopStale, 'local-only'); assert.equal(detail.desktop.version, 1);
    assert.equal((await f.desktop(id, 2)).status, 409);
    assert.equal((await f.call('GET', `/api/pages/${id}`)).body.desktop.version, 1, 'the old record is never updated');
  } finally { f.close(); }
});

test('localOnly sticks: another session or a CLI run cannot unset it; the same session can', () => {
  const root = mkdtempSync(join(tmpdir(), 'page-local-'));
  try {
    const pages = new PageStore(root);
    const { id } = pages.publish({ title: 'Kept sample', html: html('1'), project: 'sample', ...meta, localOnly: true }, writer);
    assert.equal(pages.declaredLocalOnly(id), true);
    const refused = pages.publish({ id, title: 'Kept sample', html: html('2'), project: 'sample', ...meta, localOnly: false }, other);
    assert.match((refused.warnings ?? []).join(' '), /localOnly kept/);
    pages.publish({ id, title: 'Kept sample', html: html('3'), project: 'sample', ...meta, localOnly: false }, { provider: 'cli', sessionId: null, path: null });
    pages.publish({ id, title: 'Kept sample', html: html('4'), project: 'sample', ...meta }, other);
    assert.equal(pages.declaredLocalOnly(id), true);
    assert.throws(() => pages.setDesktop({ id, version: 4, url: COPY }), /PAGE_LOCAL_ONLY/);
    pages.publish({ id, title: 'Kept sample', html: html('5'), project: 'sample', ...meta, localOnly: false }, writer);
    assert.equal(pages.declaredLocalOnly(id), false);
    // An unreadable marker file keeps every page local and refuses a publish that sets or unsets the mark.
    writeFileSync(join(root, 'pages', 'local-only.json'), '{not json');
    assert.equal(pages.declaredLocalOnly(id), true);
    assert.throws(() => pages.publish({ id, title: 'Kept sample', html: html('6'), project: 'sample', ...meta, localOnly: true }, writer), /PAGE_LOCAL_ONLY_UNREADABLE/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the CLI: mirror-list reads the server list, and export refuses a local-only page with PAGE_LOCAL_ONLY', async () => {
  const f = fixture();
  const server = serve({ fetch: f.app.fetch, hostname: '127.0.0.1', port: 0 });
  try {
    await new Promise(done => server.once('listening', done));
    const port = (server.address() as AddressInfo).port, config = join(f.root, 'cli.json'), out = join(f.root, 'out');
    writeFileSync(config, JSON.stringify({ url: `http://127.0.0.1:${port}`, token: f.token }));
    const local = f.publish('Local sample', 'sample', { localOnly: true }), career = f.publish("zephyr sample", 'career'), open = f.publish('Public sample');
    const run = (...args: string[]) => promisify(execFile)(process.execPath, ['scripts/artifact.mjs', ...args, '--config', config], { encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_SESSION_ID: '', CODEX_THREAD_ID: '' } });
    const listed = JSON.parse((await run('mirror-list')).stdout) as { id: string }[];
    assert.deepEqual(listed.map(p => p.id), [open]);
    for (const id of [local, career]) await assert.rejects(run('export', '--id', id, '--out', out), (error: { stderr: string }) => /PAGE_LOCAL_ONLY/.test(error.stderr));
  } finally { await new Promise(done => server.close(done)); f.close(); }
});
