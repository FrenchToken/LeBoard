import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { PageStore, slugify } from '../server/page-store';
import { startArtifactContent, withPageLinks } from '../server/artifact-content';

const claude = { provider: 'claude' as const, sessionId: '11111111-1111-4111-8111-111111111111', path: null };
const meta = { project: 'atlas' as const, purpose: 'explain' as const, origin: 'work' as const };
const page = (body: string) => `<!doctype html><html><head><title>T</title></head><body>${body}</body></html>`;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pages-'));
  return { root, pages: new PageStore(root), close() { rmSync(root, { recursive: true, force: true }); } };
}

test('a republish of the same id adds a version and keeps the older HTML', () => {
  const f = fixture();
  try {
    const first = f.pages.publish({ title: 'Sandbox Sizes', html: page('one'), ...meta, topics: ['sandbox'] }, claude);
    assert.deepEqual([first.id, first.version, first.changed], ['sandbox-sizes', 1, true]);
    const same = f.pages.publish({ id: first.id, title: 'Sandbox Sizes', html: page('one'), ...meta }, claude);
    assert.deepEqual([same.version, same.changed], [1, false]);
    const second = f.pages.publish({ id: first.id, title: 'Sandbox Sizes v2', html: page('two'), ...meta, topics: ['decision'], note: 'B chosen' }, claude);
    assert.deepEqual([second.version, second.changed], [2, true]);
    const detail = f.pages.get(first.id);
    assert.equal(detail.title, 'Sandbox Sizes v2');
    assert.deepEqual(detail.topics, ['sandbox', 'decision']);
    assert.deepEqual(detail.versions.map(v => v.version), [2, 1]);
    assert.match(f.pages.html(first.id, 1).toString(), /one/);
    assert.match(f.pages.html(first.id, 2).toString(), /two/);
    assert.equal(readdirSync(join(f.root, 'pages', 'blobs')).length, 2);
  } finally { f.close(); }
});

test('opening the latest version marks a page read; a new version makes it unread', () => {
  const f = fixture();
  try {
    const { id } = f.pages.publish({ title: 'R', html: page('1'), ...meta }, claude);
    assert.equal(f.pages.list()[0].read, false);
    assert.equal(f.pages.markRead(id, 1).read, true);
    f.pages.publish({ id, title: 'R', html: page('2'), ...meta }, claude);
    assert.equal(f.pages.get(id).read, false);
    f.pages.markRead(id, 1);
    assert.equal(f.pages.get(id).read, false);
    assert.throws(() => f.pages.markRead(id, 9), /PAGE_NOT_FOUND/);
  } finally { f.close(); }
});

test('project, purpose and origin are required, and the refusal lists the allowed values', () => {
  const f = fixture();
  try {
    assert.throws(() => f.pages.publish({ title: 'X', html: page('x'), project: 'atlas', origin: 'work' } as never, claude), /purpose is required and must be one of: explain, teach, decide, consolidate, status/);
    assert.throws(() => f.pages.publish({ ...meta, project: 'not a slug' as never, title: 'X', html: page('x') }, claude), /project/);
    assert.throws(() => f.pages.publish({ ...meta, title: 'X', html: page('x'), kind: 'explainer', tags: ['a'] } as never, claude), /Unknown field: kind, tags/);
    assert.throws(() => f.pages.publish({ ...meta, title: 'X', html: page('x'), ticket: { ref: '946', title: 'Sandbox v2' } }, claude), /repo#number/);
    const { id } = f.pages.publish({ ...meta, purpose: 'decide', title: 'X', html: page('x'), ticket: { ref: 'atlas_app#946', title: 'Sandbox v2' } }, claude);
    const saved = f.pages.get(id);
    assert.deepEqual([saved.purpose, saved.origin, saved.kind, saved.ticket?.ref], ['decide', 'work', null, 'atlas_app#946']);
    assert.deepEqual(saved.creator, { provider: 'claude', sessionId: claude.sessionId });
    assert.equal(f.pages.list().length, 1);
  } finally { f.close(); }
});

test('a CLI publish without a session names no creator; a later Claude publish becomes the creator', () => {
  const f = fixture();
  try {
    const { id } = f.pages.publish({ ...meta, title: 'C', html: page('1') }, { provider: 'cli', sessionId: null, path: null });
    assert.equal(f.pages.get(id).creator, null);
    f.pages.publish({ ...meta, id, title: 'C', html: page('2') }, claude);
    f.pages.publish({ ...meta, id, title: 'C', html: page('3') }, { provider: 'codex', sessionId: 'thread-2', path: null });
    assert.deepEqual(f.pages.get(id).creator, { provider: 'claude', sessionId: claude.sessionId });
  } finally { f.close(); }
});

test('an old page keeps kind and tags, shows as untagged, and a reviewed retag adds no version', () => {
  const f = fixture();
  try {
    const { id } = f.pages.publish({ ...meta, title: 'Old', html: page('o') }, { provider: 'import', sessionId: claude.sessionId, path: null });
    const path = join(f.root, 'pages', 'index.json');
    const index = JSON.parse(readFileSync(path, 'utf8'));
    Object.assign(index.pages[0], { kind: 'decision', tags: ['sandbox'] }); delete index.pages[0].purpose; delete index.pages[0].origin; delete index.pages[0].topics;
    writeFileSync(path, JSON.stringify(index));
    const old = f.pages.get(id);
    assert.deepEqual([old.purpose, old.origin, old.kind, old.topics, old.creator], [null, null, 'decision', ['sandbox'], null]);
    const tagged = f.pages.retag({ id, project: 'atlas', purpose: 'decide', origin: 'work', creator: { provider: 'claude', sessionId: claude.sessionId } });
    assert.deepEqual([tagged.purpose, tagged.origin, tagged.kind, tagged.topics, tagged.versionCount], ['decide', 'work', 'decision', ['sandbox'], 1]);
    assert.equal(tagged.creator?.sessionId, claude.sessionId);
    assert.throws(() => f.pages.retag({ id, project: 'atlas', purpose: 'learn' as never, origin: 'work' }), /purpose is required/);
  } finally { f.close(); }
});

test('the mirror records one claude.ai copy per page; an older version never replaces a newer one', () => {
  const f = fixture();
  try {
    const { id } = f.pages.publish({ ...meta, title: 'M', html: page('1') }, claude);
    f.pages.publish({ ...meta, id, title: 'M', html: page('2') }, claude);
    const url = 'https://claude.ai/code/artifact/abc-123';
    assert.equal(f.pages.get(id).desktop, null);
    assert.deepEqual(f.pages.setDesktop({ id, version: 2, url }).desktop?.version, 2);
    assert.equal(f.pages.setDesktop({ id, version: 1, url }).desktop?.version, 2);
    assert.throws(() => f.pages.setDesktop({ id, version: 2, url: 'https://claude.ai/code/artifact/other' }), /PAGE_DESKTOP_URL_CHANGED/);
    assert.throws(() => f.pages.setDesktop({ id, version: 2, url: 'https://evil.example/x' }), /claude\.ai/);
    assert.throws(() => f.pages.setDesktop({ id, version: 9, url }), /PAGE_NOT_FOUND/);
  } finally { f.close(); }
});

test('without an id, the same file path versions its page and a new title gets its own id', () => {
  const f = fixture();
  try {
    const file = { ...claude, path: '/abs/status.html' };
    // Distinct times: two publishes in the same millisecond have no defined order in the list.
    const a = f.pages.publish({ title: 'Status', html: page('a'), ...meta }, file, new Date('2026-10-30T10:00:00Z'));
    const b = f.pages.publish({ title: 'Status', html: page('b'), ...meta }, file, new Date('2026-10-30T10:01:00Z'));
    assert.equal(b.id, a.id); assert.equal(b.version, 2);
    const other = f.pages.publish({ title: 'Status', html: page('c'), ...meta }, claude, new Date('2026-10-30T10:02:00Z'));
    assert.equal(other.id, 'status-2'); assert.equal(other.version, 1);
    assert.equal(f.pages.list()[0].id, 'status-2');
  } finally { f.close(); }
});

test('invalid publishes are refused before any write', () => {
  const f = fixture();
  try {
    assert.throws(() => f.pages.publish({ title: 'X', html: page('x'), ...meta, project: 'Not A Slug!' as never }, claude));
    assert.throws(() => f.pages.publish({ id: '../escape', title: 'X', html: page('x'), ...meta }, claude));
    assert.throws(() => f.pages.get('missing'), /PAGE_NOT_FOUND/);
    assert.equal(f.pages.list().length, 0);
    assert.equal(slugify('Où est l’agent ?'), 'ou-est-l-agent');
  } finally { f.close(); }
});

test('an unknown index format is refused and left unchanged', () => {
  const f = fixture();
  try {
    f.pages.publish({ title: 'A', html: page('a'), ...meta }, claude);
    const path = join(f.root, 'pages', 'index.json');
    const changed = readFileSync(path, 'utf8').replace('"schema": 1', '"schema": 2');
    writeFileSync(path, changed);
    assert.throws(() => f.pages.publish({ title: 'B', html: page('b'), ...meta }, claude), /PAGE_INDEX_INVALID/);
    assert.throws(() => f.pages.list(), /PAGE_INDEX_INVALID/);
    assert.equal(readFileSync(path, 'utf8'), changed);
  } finally { f.close(); }
});

test('the content origin serves a version sandboxed, without network, after the doctype', async () => {
  const f = fixture();
  const db = new BoardStore(':memory:');
  const store = new ArtifactStore(db.db, { home: f.root, dataDir: f.root, port: 47831, demo: true, config: { sessionRoots: [] } });
  const server = await startArtifactContent(store, f.pages);
  try {
    const { id } = f.pages.publish({ title: 'Framed', html: page('<a href="https://example.org">x</a>'), ...meta }, claude);
    const url = f.pages.get(id).versions[0].contentUrl!;
    const response = await fetch(url);
    const policy = response.headers.get('Content-Security-Policy')!;
    assert.match(policy, /sandbox allow-scripts allow-popups/);
    assert.doesNotMatch(policy, /allow-same-origin/);
    assert.match(policy, /connect-src 'none'/);
    assert.match(policy, /frame-ancestors http:\/\/127\.0\.0\.1:47831/);
    const html = await response.text();
    assert.ok(html.startsWith('<!doctype html><html><head><script>'));
    assert.equal((await fetch(url.replace(/\/1$/, '/9'))).status, 404);
    assert.ok(withPageLinks('<p>no head</p>').endsWith('<p>no head</p>'));
    const dark = await (await fetch(url + '?theme=dark')).text();
    assert.equal(withPageLinks('<style>@media (prefers-color-scheme: dark){a{}} @media (prefers-color-scheme:light){b{}}</style>', 'dark'),
      `${withPageLinks('', 'dark')}<style>@media (min-width: 0px){a{}} @media (max-width: -1px){b{}}</style>`);
    assert.match(dark, /dataset\.theme='dark'/);
  } finally { await server.close(); db.close(); f.close(); }
});

test('board_publish_artifact reads the file and names the calling Claude session', async () => {
  const { createServer } = await import('node:http');
  const { spawn } = await import('node:child_process');
  const f = fixture();
  const received: any[] = [];
  const server = createServer((req, res) => {
    let body = ''; req.on('data', c => body += c);
    req.on('end', () => { received.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ id: 'stub', version: 1, changed: true, url: 'http://127.0.0.1/artifacts/stub' })); });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port, token = 'a'.repeat(64);
  const config = join(f.root, 'input-tool.json'), file = join(f.root, 'page.html');
  writeFileSync(config, JSON.stringify({ url: `http://127.0.0.1:${port}`, token }));
  writeFileSync(file, page('from file'));
  const child = spawn(process.execPath, ['scripts/human-input.mjs', '--config', config], { env: { ...process.env, CLAUDE_CODE_SESSION_ID: claude.sessionId } });
  try {
    const replies: any[] = []; let buffer = '';
    child.stdout.on('data', chunk => { buffer += chunk; let i; while ((i = buffer.indexOf('\n')) >= 0) { replies.push(JSON.parse(buffer.slice(0, i))); buffer = buffer.slice(i + 1); } });
    const send = (m: object) => child.stdin.write(JSON.stringify(m) + '\n');
    send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'board_publish_artifact', _meta: { 'claudecode/toolUseId': 'toolu_1' },
      arguments: { title: 'From file', ...meta, filePath: file, topics: ['sandbox'] } } });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'board_publish_artifact', _meta: { 'claudecode/toolUseId': 'toolu_2' },
      arguments: { title: 'Relative', ...meta, filePath: 'page.html' } } });
    for (let i = 0; i < 100 && replies.length < 3; i++) await new Promise(r => setTimeout(r, 30));
    assert.ok(replies.find(r => r.id === 1).result.tools.some((t: any) => t.name === 'board_publish_artifact'));
    assert.equal(JSON.parse(replies.find(r => r.id === 2).result.content[0].text).id, 'stub');
    assert.match(replies.find(r => r.id === 3).result.content[0].text, /absolute/);
    assert.equal(received.length, 1);
    assert.equal(received[0].path, '/artifact-api/publish');
    assert.equal(received[0].auth, `Bearer ${token}`);
    assert.deepEqual(received[0].body.source, { provider: 'claude', sessionId: claude.sessionId, path: realpathSync(file) });
    assert.match(received[0].body.input.html, /from file/);
    assert.equal(received[0].body.input.filePath, undefined);
  } finally { child.kill(); server.close(); f.close(); }
});

test('#450 a page read at version 2 then republished with 2 new sections: both are new, and stay new until he catches up', async () => {
  const f = fixture();
  try {
    const { sinceRead, newSectionCount } = await import('../src/lib/readSince');
    const sections = (n: number, changed = '') => Array.from({ length: n }, (_, i) => `<section id="s${i + 1}"><h2>Part ${i + 1}</h2><p>Synthetic text ${i + 1}${i === 0 ? changed : ''}.</p></section>`).join('');
    const { id } = f.pages.publish({ title: 'Audit', html: page(sections(3)), ...meta }, claude);
    f.pages.publish({ id, title: 'Audit', html: page(sections(3, ' (edited)')), ...meta }, claude);
    assert.equal(f.pages.get(id).since, null, 'never read: nothing to compare with');
    f.pages.markRead(id, 2);
    const read = f.pages.get(id).since!;
    assert.equal(read.version, 2);
    assert.ok(read.at && Math.abs(Date.parse(read.at) - Date.now()) < 10_000, 'the read time is kept');
    f.pages.markRead(id, 2);
    assert.deepEqual(f.pages.get(id).since, read, 'opening the same version again keeps the first read time');
    f.pages.publish({ id, title: 'Audit', html: page(sections(5, ' (edited)')), ...meta }, claude);
    const mark = () => { const since = f.pages.get(id).since; return { version: since?.version ?? null, at: since?.at ?? null }; };
    const fresh = () => sinceRead(f.pages.get(id), 3, mark()).map(step => step.id);
    assert.deepEqual(fresh(), ['s4', 's5'], 'the two added sections, and only them');
    assert.equal(newSectionCount(sinceRead(f.pages.get(id), 3, mark())), 2);
    // He opens version 3: it is read, and the marks stay for the next opening (a tab switch, a reload, a return).
    f.pages.markRead(id, 3);
    assert.equal(f.pages.get(id).read, true);
    assert.deepEqual(mark(), { version: 2, at: read.at }, 'the version he had read stays the reader\'s since');
    assert.deepEqual(fresh(), ['s4', 's5'], 'the marks survive the opening');
    // A fourth version before he finished: still compared with what he had read.
    f.pages.publish({ id, title: 'Audit', html: page(sections(6, ' (edited)')), ...meta }, claude);
    f.pages.markRead(id, 4);
    assert.deepEqual(sinceRead(f.pages.get(id), 4, mark()).map(step => step.id), ['s4', 's5', 's6']);
    assert.throws(() => f.pages.caughtUp(id, 9), /PAGE_NOT_FOUND/);
    // #449: opened at version 4, not read to the end: Today's « Reprendre » finds it.
    assert.deepEqual(f.pages.unfinished().map(entry => ({ id: entry.id, version: entry.version, since: entry.since })), [{ id, version: 4, since: 2 }]);
    // He reaches the end (or marks it read): nothing is new any more.
    assert.equal(f.pages.caughtUp(id, 4).since?.version, 4);
    assert.deepEqual(f.pages.unfinished(), [], '#449: read to the end: nothing to resume');
    assert.deepEqual(sinceRead(f.pages.get(id), 4, mark()), [], 'caught up: no mark');
    assert.deepEqual(sinceRead(f.pages.get(id), 4, { version: null, at: null }), [], 'a page never read marks nothing');
    assert.deepEqual(sinceRead(f.pages.get(id), 3, { version: 1, at: null }).map(step => step.id), ['s1', 's4', 's5'], 'a changed section is new too');
  } finally { f.close(); }
});
