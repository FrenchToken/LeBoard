import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { RequestActions } from '../server/request-actions';
import { OBSERVER_GET_ROUTES, OBSERVER_WRITES, TOKEN_PREFIXES, observerFilter, observerReadGuard, opaqueId, PRIVATE_TEXT } from '../server/observer-filter';
import { asObserver } from '../server/observer-scope';
import { startArtifactContent } from '../server/artifact-content';
import { observerHiddenKeys } from '../server/observer-filter';
import './private-patterns';

/*
 * #441: observer mode on every route. Synthetic fixture only: a private project, a project whose title has a private word,
 * and a plain one. The walk calls every registered GET route as an observer, in both forms, and every write route.
 */
const PRIVATE_FLAGGED = 'Atlas renewal plan';
const PRIVATE_WORDED = "zephyr move notes";
const PLAIN = 'Garden shed build';
// A word of his own private list (the private-words file), in the title of a project that is not flagged private.
const OWN_WORD = 'Larkspur';
// A Library page in the private space (a document of the private project), with a title that has no private word.
const PRIVATE_PAGE = 'Quillon harbour letter';
const OBSERVER_FORMS: [string, Record<string, string>][] = [['?observer=1', {}], ['', { cookie: 'mb_observer=1' }]];
const ORIGIN = 'http://127.0.0.1:47899';

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'observer-routes-'));
  const store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, port: 47899, demo: false, config: { sessionRoots: [], personal: { agentsEnabled: false } } } as never, store);
  service.inputDelivery.stop(); service.workDelivery.stop();
  service.native.reference = async () => null;
  const flagged = store.workProjects.create(PRIVATE_FLAGGED, 'A synthetic private goal.');
  const hidden = store.workProjects.edit(flagged.id, { private: true }, flagged.revision);
  const worded = store.workProjects.create(PRIVATE_WORDED, 'Synthetic words.');
  const plain = store.workProjects.create(PLAIN, 'A synthetic public goal.');
  service.privateWords.write({ words: [OWN_WORD], phrases: [], allow: [] });
  store.workProjects.create(`${OWN_WORD} trellis`, 'Synthetic words.');
  service.nativeDocuments.handle({ action: 'publish', id: 'synthetic-private-page', title: PRIVATE_PAGE, project: 'career',
    document: { schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'text', id: 'body', markdown: 'A synthetic letter.' }] } },
    { provider: 'claude', sessionId: 'bbbbbbbb-2222-4222-8222-222222222222' });
  const api = createApi(service);
  const stop = () => { service.github?.stop?.(); service.channel?.stop?.(); rmSync(home, { recursive: true, force: true }); };
  return { home, store, service, api, hidden, worded, plain, stop };
}

/** Every distinct route the app registered, as `METHOD path`. */
const registered = (app: Hono) => [...new Set(app.routes.filter(route => route.method !== 'ALL').map(route => `${route.method} ${route.path}`))];
const undeclaredGets = (app: Hono) => registered(app).filter(key => key.startsWith('GET /api/') && !(key.slice(4) in OBSERVER_GET_ROUTES));
const tokenRoute = (path: string) => TOKEN_PREFIXES.some(prefix => path.startsWith(prefix));

const within = <T>(promise: Promise<T>, ms: number): Promise<T | 'timeout'> =>
  Promise.race([promise, new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), ms).unref())]);

test('every registered GET route declares what an observer receives, and the list names no route that is gone', () => {
  const f = fixture();
  try {
    assert.deepEqual(undeclaredGets(f.api), []);
    const gets = new Set(registered(f.api).filter(key => key.startsWith('GET ')).map(key => key.slice(4)));
    assert.deepEqual(Object.keys(OBSERVER_GET_ROUTES).filter(path => !gets.has(path)), []);
    // Outside /api, only a local tool's credential opens a route: a browser in observer mode never reaches it.
    assert.deepEqual(registered(f.api).map(key => key.split(' ')[1]).filter(path => !path.startsWith('/api/') && !tokenRoute(path)), []);
  } finally { f.stop(); }
});

test('a new GET route without a declaration fails the list check, and the guard refuses it to an observer', async () => {
  const f = fixture();
  try {
    f.api.get('/api/synthetic-undeclared', c => c.json({ title: PRIVATE_FLAGGED }));
    assert.deepEqual(undeclaredGets(f.api), ['GET /api/synthetic-undeclared']);
  } finally { f.stop(); }
  // The same guard on a small app: the undeclared route answers the owner and refuses the observer before it runs.
  let ran = 0;
  const app = new Hono();
  app.use('/api/*', observerReadGuard(() => []));
  app.get('/api/synthetic-undeclared', c => { ran++; return c.json({ title: PRIVATE_FLAGGED }); });
  app.get('/api/work/projects', c => c.json({ projects: [{ id: 'board:synthetic-1', title: PRIVATE_FLAGGED, private: true }, { id: 'board:synthetic-2', title: PLAIN, private: false }] }));
  const refused = await app.request('/api/synthetic-undeclared?observer=1');
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).code, 'OBSERVER_UNDECLARED');
  assert.equal(ran, 0);
  assert.equal((await app.request('/api/synthetic-undeclared')).status, 200);
  // A declared route: the owner reads it as it is, the observer through the filter.
  const owner = await (await app.request('/api/work/projects')).text();
  assert.ok(owner.includes(PRIVATE_FLAGGED) && owner.includes('board:synthetic-1'));
  const observed = await (await app.request('/api/work/projects', { headers: { cookie: 'mb_observer=1' } })).text();
  assert.ok(!observed.includes(PRIVATE_FLAGGED) && !observed.includes('board:synthetic-1') && observed.includes(PLAIN));
});

test('no GET route sends a private title, slug or id to an observer, in either form', async () => {
  const f = fixture();
  try {
    // A project's id is `board:<uuid>`: random, it names nothing and stays (the page opens the project by it). Its slug is
    // made of its title: it never reaches an observer.
    const secrets = [PRIVATE_FLAGGED, PRIVATE_WORDED, OWN_WORD, PRIVATE_PAGE, f.hidden.slug, f.worded.slug];
    // The fixture is real: the owner's own lists carry every private project and the private page.
    const owner = await (await f.api.request('/api/work/projects', { headers: { host: '127.0.0.1' } })).text()
      + await (await f.api.request('/api/catalogue', { headers: { host: '127.0.0.1' } })).text();
    for (const secret of secrets) assert.ok(owner.includes(secret), `the owner reads ${secret}`);
    assert.ok(/"space":"private"/.test(owner), 'the page is in the private space');
    const params = (path: string, ref: string) => path.replace(/:ref|:id/g, encodeURIComponent(ref)).replace(/:[a-zA-Z]+/g, 'synthetic');
    const leaks: string[] = [];
    let answered = 0;
    for (const path of Object.keys(OBSERVER_GET_ROUTES)) {
      for (const ref of path.includes(':') ? [f.hidden.id, f.hidden.slug, f.worded.id] : ['']) {
        for (const [query, headers] of OBSERVER_FORMS) {
          const controller = new AbortController();
          const response = await within(Promise.resolve(f.api.request(params(path, ref) + query, { headers: { host: '127.0.0.1', ...headers }, signal: controller.signal })), 4000);
          if (response === 'timeout') { controller.abort(); continue; }
          answered++;
          if (OBSERVER_GET_ROUTES[path] === 'refused') { assert.equal(response.status, 403, path); await response.body?.cancel(); continue; }
          if (OBSERVER_GET_ROUTES[path] === 'stream') { await response.body?.cancel(); continue; }
          if (OBSERVER_GET_ROUTES[path] === 'silent') {
            // An open feed whose first bytes are a keep-alive comment and nothing else.
            const reader = response.body!.getReader(), first = new TextDecoder().decode((await reader.read()).value);
            assert.equal(first, ':\n\n', path); await reader.cancel(); continue;
          }
          const body = await response.text();
          for (const secret of secrets) if (body.includes(secret)) leaks.push(`${path} (${ref || 'no id'}, ${query || 'cookie'}): ${secret}`);
        }
      }
    }
    assert.deepEqual(leaks, []);
    assert.ok(answered > 200, `the walk reached the routes (${answered} answers)`);
    // The page in observer mode still starts: an empty private list, no file path.
    const words = await (await f.api.request('/api/private-words?observer=1', { headers: { host: '127.0.0.1' } })).json();
    assert.deepEqual(words, { rules: { words: [], phrases: [], allow: [], patterns: [] }, error: false, path: '' });
  } finally { f.stop(); }
});

test('every write route refuses both observer forms with 403 before any effect', async () => {
  const f = fixture();
  try {
    const before = JSON.stringify(f.store.workProjects.snapshot());
    const wrong: string[] = [];
    for (const key of registered(f.api).filter(key => !key.startsWith('GET ') && !OBSERVER_WRITES.has(key))) {
      const [method, pattern] = key.split(' ');
      const path = pattern.replace(/:id|:ref/g, encodeURIComponent(f.hidden.id)).replace(/:[a-zA-Z]+/g, 'synthetic').replace(/\*$/, 'synthetic');
      for (const [query, headers] of OBSERVER_FORMS) {
        const response = await f.api.request(path + query, { method, body: '{}',
          headers: { host: '127.0.0.1', origin: ORIGIN, 'x-master-board-action': 'local', 'content-type': 'application/json', ...headers } });
        const code = response.status === 403 ? (await response.json().catch(() => ({}))).code : null;
        // A local tool's route refuses any browser Origin first; every /api route names observer mode.
        if (response.status !== 403 || (!tokenRoute(pattern) && code !== 'OBSERVER_READ_ONLY')) wrong.push(`${key} ${query || 'cookie'}: ${response.status} ${code}`);
      }
    }
    assert.deepEqual(wrong, []);
    assert.equal(JSON.stringify(f.store.workProjects.snapshot()), before);
  } finally { f.stop(); }
});

test('an observer read never closes a calendar card; the owner read does', async () => {
  const f = fixture();
  try {
    const connected = { state: 'connected' as const, lastSyncedAt: new Date(Date.now() + 60_000).toISOString(), from: null, to: null, error: null };
    (f.service as unknown as { requestActions: RequestActions }).requestActions = new RequestActions(f.service.attention, () => connected, false, async () => {});
    const card = f.service.attention.ask({ sessionId: `codex:${randomUUID()}`, parent: randomUUID(), toolUseId: 'synthetic', attribution: 'confirmed-transcript' },
      { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Calendar access', ask: 'Enable calendar access.', why: 'Read the selected calendars.', accepts: { text: true }, action: 'calendar-access' } });
    for (const path of ['/api/work', '/api/workspace', '/api/requests', '/api/band', `/api/requests/${card.id}`]) {
      for (const [query, headers] of OBSERVER_FORMS) {
        const response = await within(Promise.resolve(f.api.request(path + query, { headers: { host: '127.0.0.1', ...headers } })), 8000);
        if (response !== 'timeout') await response.body?.cancel();
        assert.equal(f.service.attention.get(card.id).closed, null, `${path} ${query || 'cookie'}`);
      }
    }
    await (await f.api.request(`/api/requests/${card.id}`, { headers: { host: '127.0.0.1' } })).text();
    assert.equal(f.service.attention.get(card.id).closed?.by, 'source-resolved');
  } finally { f.stop(); }
});

test('owner responses are unchanged by the observer guard', async () => {
  const f = fixture();
  try {
    const projects = await (await f.api.request('/api/work/projects', { headers: { host: '127.0.0.1' } })).json() as { projects: unknown[] };
    assert.deepEqual(projects.projects, f.service.workProjectsWithCounts().projects);
    const home = await (await f.api.request(`/api/work/projects/${encodeURIComponent(f.hidden.id)}/home`, { headers: { host: '127.0.0.1' } })).json();
    assert.deepEqual(home, JSON.parse(JSON.stringify(f.service.projectHome(f.hidden.id))));
    const work = await f.api.request('/api/work', { headers: { host: '127.0.0.1' } });
    assert.ok(work.headers.get('etag'), 'the owner keeps his validator');
    await work.body?.cancel();
  } finally { f.stop(); }
});

test('the filter masks a private object, a private word, a private name and a private document section', () => {
  const out = observerFilter({
    projects: [{ id: 'board:aaaa-1111', slug: 'atlas-renewal-plan', title: PRIVATE_FLAGGED, private: true, kind: 'project', updatedAt: '2026-11-19T08:00:00.000Z', counts: { open: 2 } },
      { id: 'board:bbbb-2222', slug: 'garden-shed-build', title: PLAIN, private: false, parentId: 'board:aaaa-1111' }],
    note: `Linked from ${PRIVATE_FLAGGED}.`, worded: "A synthetic zephyr step", other: 'Plain words.',
    byId: { 'board:aaaa-1111': 1 },
    document: { blocks: [
      { type: 'heading', id: 'public-part', level: 2, text: 'Public part' }, { type: 'text', id: 'p1', markdown: 'Shown.' },
      { type: 'heading', id: "zephyr-thoughts", level: 2, text: "zephyr thoughts" }, { type: 'text', id: 'p2', markdown: 'Hidden synthetic text.' },
      { type: 'heading', id: 'sub', level: 3, text: 'Sub part' }, { type: 'text', id: 'p3', markdown: 'Hidden too.' },
      { type: 'heading', id: 'after', level: 2, text: 'After' }, { type: 'text', id: 'p4', markdown: 'Shown again.' },
    ] },
  }) as Record<string, any>;
  const [hidden, plain] = out.projects;
  assert.deepEqual(hidden, { id: opaqueId('board:aaaa-1111'), slug: opaqueId('atlas-renewal-plan'), title: PRIVATE_TEXT, private: true, kind: 'project', updatedAt: '2026-11-19T08:00:00.000Z', counts: { open: 2 } });
  assert.equal(plain.title, PLAIN);
  assert.equal(plain.parentId, opaqueId('board:aaaa-1111'));
  // A random id names nothing: it stays, so the page still opens the row by it.
  const uuid = 'board:0b6f2d1e-8c4a-4f1e-9a3b-5d7c9e1f2a4b';
  assert.deepEqual(observerFilter({ id: uuid, title: PRIVATE_FLAGGED, private: true }), { id: uuid, title: PRIVATE_TEXT, private: true });
  assert.equal(out.note, PRIVATE_TEXT);
  assert.equal(out.worded, PRIVATE_TEXT);
  assert.equal(out.other, 'Plain words.');
  assert.deepEqual(Object.keys(out.byId), [opaqueId('board:aaaa-1111')]);
  assert.deepEqual(out.document.blocks.map((block: { markdown?: string; text?: string }) => block.markdown ?? block.text),
    ['Public part', 'Shown.', PRIVATE_TEXT, PRIVATE_TEXT, PRIVATE_TEXT, PRIVATE_TEXT, 'After', 'Shown again.']);
  assert.equal(out.document.blocks[2].id, opaqueId("zephyr-thoughts"));
});

test('the observer scope reaches the code a read runs, and only during that read', async () => {
  const { readingAsObserver } = await import('../server/observer-scope');
  assert.equal(readingAsObserver(), false);
  assert.equal(await asObserver(async () => { await new Promise(resolve => setTimeout(resolve, 1)); return readingAsObserver(); }), true);
  assert.equal(readingAsObserver(), false);
});

test('a native document reaches an observer without its private section, the owner with all of it', async () => {
  const f = fixture();
  try {
    const document = { schema: 'master-board.document/1' as const, lang: 'en' as const, lead: 'A synthetic document.', blocks: [
      { type: 'heading' as const, id: 'tide', level: 2 as const, text: 'Rule of the tide' },
      { type: 'text' as const, id: 'tide-text', markdown: 'Sail with the tide.' },
      { type: 'heading' as const, id: 'next-step', level: 2 as const, text: `The ${OWN_WORD} question` },
      { type: 'text' as const, id: 'next-step-text', markdown: 'A synthetic sentence that names nothing private by itself.' },
      { type: 'heading' as const, id: 'lantern', level: 2 as const, text: 'Rule of the lantern' },
    ] };
    f.service.nativeDocuments.handle({ action: 'publish', id: 'synthetic-observer-doc', title: 'Synthetic rules', project: 'none', document },
      { provider: 'claude', sessionId: 'aaaaaaaa-1111-4111-8111-111111111111' });
    const read = async (headers: Record<string, string>, query = '') => (await f.api.request(`/api/artifacts/synthetic-observer-doc${query}`, { headers: { host: '127.0.0.1', ...headers } })).text();
    const owner = await read({});
    assert.ok(owner.includes('A synthetic sentence that names nothing private by itself.') && owner.includes(OWN_WORD));
    for (const [query, headers] of OBSERVER_FORMS) {
      const observed = await read(headers, query);
      assert.ok(observed.includes('Sail with the tide.') && observed.includes('Rule of the lantern'), 'the public sections stay');
      assert.ok(!observed.includes(OWN_WORD) && !observed.includes('names nothing private'), 'the private section is masked');
    }
  } finally { f.stop(); }
});

test('the content server serves an observer a public page and refuses a private one; the owner reads both', async () => {
  const f = fixture();
  const source = { provider: 'cli' as const, sessionId: null, path: null };
  const open = f.service.pages.publish({ title: 'Synthetic tide table', html: '<h1>Synthetic tide table</h1>', project: 'learning', purpose: 'explain', origin: 'work' }, source);
  const hidden = f.service.pages.publish({ title: 'Synthetic harbour notes', html: `<h1>${PRIVATE_PAGE}</h1>`, project: 'career', purpose: 'explain', origin: 'work' }, source);
  const content = await startArtifactContent(f.service.artifacts, f.service.pages,
    observerHiddenKeys(async () => (await f.service.catalogue.read(undefined, { warm: false })).entries));
  try {
    const read = (page: { id: string; version: number }, headers: Record<string, string> = {}, query = '') =>
      fetch(`${f.service.artifacts.contentOrigin}/pages/${page.id}/${page.version}${query}`, { headers });
    for (const [query, headers] of OBSERVER_FORMS) {
      const shown = await read(open, headers, query);
      assert.equal(shown.status, 200, `public page, ${query || 'cookie'}`);
      assert.match(await shown.text(), /Synthetic tide table/);
      const refused = await read(hidden, headers, query);
      assert.equal(refused.status, 403, `private page, ${query || 'cookie'}`);
      assert.ok(!(await refused.text()).includes(PRIVATE_PAGE));
    }
    const owner = await read(hidden);
    assert.equal(owner.status, 200);
    assert.match(await owner.text(), new RegExp(PRIVATE_PAGE));
  } finally { await content.close(); f.stop(); }
});
