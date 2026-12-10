import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { AttentionStore } from '../server/attention';
import { CLIENT_ERROR_CAP, CLIENT_ERROR_SUPERSEDE_GRACE_MS, ClientErrors } from '../server/client-errors';
import { redactMessage, routePattern, apiPattern, stackFrames, ROUTER_STATIC_PREFIXES } from '../shared/client-errors';
import { parseRoute, paths } from '../src/router';
import { CLIENT_ERRORS_JOB, CLIENT_HANDOFF_MIN_MS, REPAIR_RESEND_MS, WorkflowRepair, type RepairDeps } from '../server/workflow-repair';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import type { WorkflowGraph } from '../shared/workflow-graph';
import './fixtures/private-routines';
import './private-patterns';

const frame = (column: number) => `    at render (http://127.0.0.1:47831/assets/Calendar-BF-w9gjy.js:1:${column})`;
const error = { route: '/calendrier', name: 'TypeError', message: 'x.map is not a function', stack: `TypeError: x.map is not a function\n${frame(10)}`, buildId: 'build-a', time: '2026-11-03T00:00:00.000Z' };
const graph = { workflows: [], steps: [] } as unknown as WorkflowGraph;

function harness(buildId?: string) {
  const board = new BoardStore(':memory:'), attention = new AttentionStore(board.db);
  const sends: { text: string; id: string }[] = [], received = new Set<string>();
  let at = Date.parse(error.time), blocked = false, uncertain = false;
  const deps: RepairDeps = {
    graph: async () => graph, retry: async () => { throw Error('Client errors must never re-run a job'); },
    diagnose: async () => { throw Error('Client errors must never start a model diagnosis'); },
    handOff: async (text, id) => {
      sends.push({ text, id });
      if (blocked) return { state: 'blocked', code: 'NO_BOARD_MANAGER' };
      // The bridge's `uncertain`: no receipt was left in the manager's queue.
      if (uncertain) return { state: 'uncertain', code: null, sessionId: 'claude:manager' };
      received.add(id); return { state: 'queued', code: null, sessionId: 'claude:manager' };
    },
    // PR 52: a received hand-off is a manager turn that ran; one with no receipt is lost.
    delivery: async h => h.requestId && received.has(h.requestId) ? { state: 'delivered', code: null } : { state: 'failed', code: 'HANDOFF_LOST' },
    changed: () => undefined,
  };
  const now = () => new Date(at).toISOString();
  const repair = new WorkflowRepair(board.db, attention, deps, now);
  const errors = new ClientErrors(board.db, errors => repair.reportClientErrors(errors), now, buildId ? { buildId } : {});
  deps.clientErrors = () => errors.list();
  deps.clientBuildId = () => errors.buildId;
  return { board, attention, deps, repair, errors, sends, now, advance: (ms = 1000) => { at += ms; }, block: (value: boolean) => { blocked = value; }, uncertain: (value: boolean) => { uncertain = value; } };
}

const GRACE = CLIENT_ERROR_SUPERSEDE_GRACE_MS;
/** Errors retained from older builds, then the Board restarts on a new installed build at the same database. */
function oldBuilds() {
  const h = harness('build-old');
  h.errors.add({ ...error, buildId: 'build-a' });
  h.advance(); h.errors.add({ ...error, route: '/', message: 'A code chunk failed to load', name: 'Error', buildId: 'build-b' });
  h.advance(60_000);
  const repair = new WorkflowRepair(h.board.db, h.attention, h.deps, h.now);
  const errors = new ClientErrors(h.board.db, errors => repair.reportClientErrors(errors), h.now, { buildId: 'build-new' });
  h.deps.clientErrors = () => errors.list(); h.deps.clientBuildId = () => errors.buildId;
  return { ...h, repair, errors, old: h.repair };
}

test('errors of older builds are superseded after the installed build runs past the grace period, and the incident resolves', async () => {
  const h = oldBuilds();
  try {
    await h.old.shutdown();
    await h.repair.sync();
    const open = h.repair.list(true);
    assert.equal(open.length, 1, 'within the grace period, old errors still count');
    assert.ok(h.errors.list().every(e => e.superseded === false));
    h.advance(GRACE - 1); await h.repair.sync();
    assert.equal(h.repair.list(true).length, 1);
    h.advance(1); await h.repair.sync();
    const listed = h.errors.list();
    assert.equal(listed.length, 2, 'superseded errors are kept for history');
    assert.ok(listed.every(e => e.superseded === true && typeof e.supersededAt === 'string'));
    assert.equal(h.repair.list(true).length, 0);
    const resolved = h.repair.list(false)[0];
    assert.equal(resolved.id, open[0].id);
    assert.equal(resolved.state, 'fixed');
    assert.match(resolved.resolvedNote ?? '', /^Resolved: the errors came from builds before build-new \(build-b, build-a\); none since\.$/);
    // A new error of the installed build opens a fresh episode with only the errors that count.
    h.advance(); h.errors.add({ ...error, message: 'y is undefined', buildId: 'build-new' });
    await new Promise(resolve => setImmediate(resolve));
    const fresh = h.repair.list(true);
    assert.equal(fresh.length, 1);
    assert.notEqual(fresh[0].id, resolved.id);
    assert.match(fresh[0].reason, /^1 distinct client errors retained/);
    await h.repair.sync();
    assert.equal(h.repair.list(true).length, 1, 'a current-build error keeps the incident open');
  } finally { await h.old.shutdown(); await h.repair.shutdown(); h.board.close(); }
});

test('an old-build error stays counted while the installed build reports the same signature', async () => {
  const h = oldBuilds();
  try {
    await h.old.shutdown();
    h.errors.add({ ...error, buildId: 'build-new', stack: `TypeError: x.map is not a function\n${frame(99)}` });
    h.advance(GRACE * 2); await h.repair.sync();
    const listed = h.errors.list();
    assert.equal(listed.find(e => e.buildId === 'build-a')?.superseded, false, 'same route, name and message on the installed build');
    assert.equal(listed.find(e => e.buildId === 'build-b')?.superseded, true);
    assert.equal(h.repair.list(true).length, 1);
  } finally { await h.old.shutdown(); await h.repair.shutdown(); h.board.close(); }
});

test('a new report of a superseded error makes it count again, and a restart on the same build keeps its start time', async () => {
  const h = oldBuilds();
  try {
    await h.old.shutdown();
    h.advance(GRACE); await h.repair.sync();
    assert.equal(h.repair.list(true).length, 0);
    // An old tab still runs build-a: a fresh report counts again until it too is quiet past the grace period.
    h.errors.add({ ...error, buildId: 'build-a' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.errors.list().find(e => e.buildId === 'build-a')?.superseded, false);
    assert.equal(h.repair.list(true).length, 1);
    const restarted = new ClientErrors(h.board.db, () => undefined, h.now, { buildId: 'build-new' });
    assert.equal(restarted.buildSince(), h.errors.buildSince(), 'a restart on the same build keeps when it started');
    h.advance(GRACE); await h.repair.sync();
    assert.equal(h.repair.list(true).length, 0);
    // A store without a known installed build never supersedes anything.
    const unknown = new ClientErrors(h.board.db, () => undefined, h.now);
    h.board.db.exec('UPDATE client_errors SET superseded = NULL');
    h.advance(GRACE * 4);
    assert.ok(unknown.list().every(e => !e.superseded));
  } finally { await h.old.shutdown(); await h.repair.shutdown(); h.board.close(); }
});

test('client incidents recheck their own error store, record resolution, and open a new episode for later errors', async () => {
  const h = harness();
  h.deps.clientErrors = () => h.errors.list();
  try {
    h.errors.add(error);
    await h.repair.sync();
    const first = h.repair.list(true)[0].id;
    await h.repair.sync();
    assert.equal(h.repair.list(true).length, 1, 'unrelated healthy workflows never clear a browser failure');
    h.board.db.exec('DELETE FROM client_errors'); // Only the fixture store. A quiet browser alone is no resolution.
    await h.repair.sync();
    const resolved = h.repair.list(false)[0];
    assert.equal(resolved.id, first);
    assert.equal(resolved.state, 'fixed');
    assert.match(resolved.resolvedNote ?? '', /^Resolved: no browser errors remain/);
    assert.equal(h.repair.list(true).length, 0);
    h.advance(); h.errors.add(error); await h.repair.sync();
    assert.notEqual(h.repair.list(true)[0].id, first);
    assert.equal(h.repair.list(false).length, 1);
  } finally { await h.repair.shutdown(); h.board.close(); }
});

test('a client hand-off in flight cannot reopen an incident resolved while it waited', async () => {
  const h = harness();
  let release!: () => void;
  h.deps.handOff = () => new Promise(resolve => { release = () => resolve({ state: 'queued', code: null }); });
  try {
    h.errors.add(error);
    await new Promise(resolve => setImmediate(resolve));
    h.repair.reportClientErrors([]);
    release();
    await h.repair.shutdown();
    assert.equal(h.repair.list(true).length, 0);
    assert.equal(h.repair.list(false).length, 1);
  } finally { await h.repair.shutdown(); h.board.close(); }
});

for (const change of ['resolved', 'delivered'] as const) {
  test(`a waiting client delivery check preserves an incident that was ${change}`, async () => {
    const h = harness();
    let release: () => void = () => undefined;
    try {
      h.errors.add(error);
      await h.repair.shutdown();
      const entered = new Promise<void>(resolve => {
        h.deps.delivery = () => new Promise(done => {
          release = () => done({ state: 'failed', code: 'HANDOFF_LOST' });
          resolve();
        });
      });
      const checking = h.repair.sync();
      await entered;
      if (change === 'resolved') {
        h.repair.reportClientErrors([]);
        assert.equal(h.repair.list(true).length, 0);
        assert.equal(h.repair.list(false).length, 1);
      } else {
        const current = h.repair.list(true)[0];
        current.handoff!.state = 'delivered';
        h.board.db.prepare('UPDATE workflow_repairs SET payload=? WHERE id=?').run(JSON.stringify(current), current.id);
      }
      const current = h.repair.list();
      release();
      await checking;
      assert.deepEqual(h.repair.list(), current, 'the delayed result cannot overwrite the current incident');
      assert.equal(h.repair.list(true).length, change === 'resolved' ? 0 : 1);
      assert.equal(h.repair.list(false).length, change === 'resolved' ? 1 : 0);
      assert.equal(h.sends.length, 1, 'the delayed result sends no extra hand-off');
    } finally { release(); await h.repair.shutdown(); h.board.close(); }
  });
}

test('client errors deduplicate by message, pathname, build and top frame, retain counts and bound stacks', async () => {
  const h = harness();
  try {
    const first = h.errors.add({ ...error, route: '/calendrier?draft=private#secret' });
    h.advance();
    const again = h.errors.add(error);
    assert.equal(first.id, again.id);
    assert.equal(again.route, '/calendrier');
    assert.equal(again.count, 2);
    assert.equal(first.firstSeen, again.firstSeen);
    assert.notEqual(again.firstSeen, again.lastSeen);
    assert.equal(first.stack, '/assets/Calendar-BF-w9gjy.js:1:10');
    h.errors.add({ ...error, buildId: 'build-b' });
    h.errors.add({ ...error, route: '/notes' });
    assert.equal(h.errors.list().length, 3);
    await h.repair.shutdown();
    assert.equal(h.sends.length, 1, 'one hand-off for the shared incident');
    const incidents = h.repair.list(true);
    assert.equal(incidents.length, 1);
    assert.equal(incidents[0].jobKey, CLIENT_ERRORS_JOB);
    assert.match(incidents[0].reason, /3 distinct/);
    assert.match(h.sends[0].text, /untrusted diagnostic data/);
    assert.match(h.sends[0].text, /GET \/api\/client-errors/);
    assert.equal(h.attention.list().length, 0);
    const deep = h.errors.add({ ...error, stack: Array.from({ length: 50 }, (_, i) => frame(100 + i)).join('\n') });
    assert.equal(deep.stack.split('\n').length, 20, 'at most 20 bundle frames');
  } finally { await h.repair.shutdown(); h.board.close(); }
});

const MARKER = 'SYNTHETIC_CAREER_PRIVATE_53';
/** Every row of every table, as text: a private word must not be stored anywhere. */
function everyRow(db: import('node:sqlite').DatabaseSync) {
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as { name: string }[]).map(t => t.name);
  return JSON.stringify(tables.map(name => db.prepare(`SELECT * FROM "${name}"`).all()));
}

test('free text, private words, page bodies and quoted values never reach a table or the manager; templates keep their useful part', async () => {
  const h = harness();
  try {
    h.errors.add({ ...error, name: 'Error', message: 'Unable to render: Helios — lundi à 10 h — SENTINEL_53', route: '/notes/Helios%20SENTINEL_53',
      stack: `Error: Unable to render: Helios — lundi à 10 h — SENTINEL_53\n    at f (http://127.0.0.1:47831/assets/Notes-Ab12Cd34.js:3:14)` });
    h.errors.add({ ...error, name: 'Error', message: `zephyr confidentielle: ${MARKER}`, stack: `Error: zephyr confidentielle: ${MARKER}\n${frame(11)}` });
    h.errors.add({ ...error, name: 'SyntaxError', message: `Unexpected token '<', "<!doctype html><p>page body</p>"... is not valid JSON`, stack: '' });
    h.errors.add({ ...error, message: "Cannot read properties of undefined (reading 'SENTINEL_53')", stack: `TypeError: Cannot read properties of undefined (reading 'SENTINEL_53')\n${frame(12)}` });
    h.errors.add({ ...error, message: 'Rendez-vous plixmo demain', stack: '' });
    h.errors.add({ ...error, stack: `TypeError: x.map is not a function\n${frame(2345)}\n    at chrome-extension://abc/inject.js:9:9` });
    await h.repair.shutdown();
    assert.ok(h.sends.length >= 1);
    for (const where of [everyRow(h.board.db), JSON.stringify(h.errors.list()), ...h.sends.map(s => s.text)]) {
      for (const secret of ['SENTINEL_53', MARKER, 'Helios', 'lundi', "zephyr", 'doctype', 'page body', 'plixmo', 'chrome-extension']) assert.ok(!where.includes(secret), secret);
    }
    const rows = h.errors.list();
    assert.ok(rows.some(r => r.message === 'Unrecognized error (Error)' && r.route === '/notes/:id' && r.stack === '/assets/Notes-Ab12Cd34.js:3:14'), 'free text falls back; name and file:line stay');
    assert.ok(rows.some(r => r.message === 'Unrecognized error (SyntaxError)'));
    const normal = rows.find(r => r.stack === '/assets/Calendar-BF-w9gjy.js:1:2345')!;
    assert.equal(normal.name, 'TypeError'); assert.equal(normal.message, '<identifier> is not a function');
    assert.ok(rows.some(r => r.message === 'Cannot read properties of undefined (reading <prop>)' && r.stack === '/assets/Calendar-BF-w9gjy.js:1:12'), 'Sol: a dynamic property name never survives');
  } finally { await h.repair.shutdown(); h.board.close(); }
});

test('each message template keeps only its fixed words; no captured value survives except React #N and an HTTP status', () => {
  const kept: [string, string, string][] = [
    ['TypeError', 'Failed to fetch dynamically imported module: http://127.0.0.1:47831/assets/Calendar-BF-w9gjy.js?v=1', 'A code chunk failed to load'],
    ['TypeError', 'error loading dynamically imported module: http://localhost:5176/src/pages/Notes.tsx', 'A code chunk failed to load'],
    ['TypeError', 'Importing a module script failed.', 'A code chunk failed to load'],
    ['Error', 'Unable to preload CSS for /assets/Calendar-CPdHyiiK.css', 'A code chunk failed to load'],
    ['ChunkLoadError', 'Loading chunk 3 failed.', 'A code chunk failed to load'],
    ['TypeError', 'x.map is not a function', '<identifier> is not a function'],
    ['TypeError', 'SENTINEL_53 is not a function', '<identifier> is not a function'],
    ['TypeError', "Cannot read properties of undefined (reading 'SENTINEL_53')", 'Cannot read properties of undefined (reading <prop>)'],
    ['TypeError', "Cannot read properties of null (reading 'Helios lundi')", 'Cannot read properties of null (reading <prop>)'],
    ['TypeError', "Cannot set properties of null (setting 'value')", 'Cannot set properties of null (setting <prop>)'],
    ['ReferenceError', 'useWorkspace is not defined', '<identifier> is not defined'],
    ['TypeError', 'rows is not iterable', '<identifier> is not iterable'],
    ['RangeError', 'Maximum call stack size exceeded', 'Maximum call stack size exceeded'],
    ['TypeError', 'Failed to fetch', 'Failed to fetch'],
    ['TypeError', 'NetworkError when attempting to fetch resource.', 'NetworkError when attempting to fetch resource.'],
    ['Error', 'Minified React error #310; visit https://react.dev/errors/310?args[]=Helios for the full message', 'Minified React error #310'],
    ['TypeError', 'Load failed', 'Load failed'],
    ['ApiFailure', 'HTTP status 409 (SENTINEL_53) from /api/tasks/:id', 'HTTP status 409 from /api/tasks/:id'],
    ['ApiFailure', 'HTTP status 404 from /api/tasks/a1b2-Helios', 'HTTP status 404 from /api/tasks/:id'],
    ['Error', 'Unrecognized error (TypeError)', 'Unrecognized error (TypeError)'],
  ];
  for (const [name, message, expected] of kept) {
    assert.equal(redactMessage(message, name), expected, message);
    assert.equal(redactMessage(expected, name), expected, `a second pass keeps ${expected}`);
  }
  const fallback: [string, string][] = [
    ['TypeError', 'Helios lundi is not a function'], ['ApiFailure', 'HTTP status 409 from /api/tasks?title=Helios'],
    ['Error', 'Failed to fetch Helios'], ['Error', 'Unable to render: Helios — lundi à 10 h — SENTINEL_53'],
    ['Error', 'Minified React error'], ['SyntaxError', `Unexpected token '<', "<!doctype "... is not valid JSON`],
  ];
  for (const [name, message] of fallback) assert.equal(redactMessage(message, name), `Unrecognized error (${name})`, message);
  assert.equal(redactMessage('anything', 'Helios lundi'), 'Unrecognized error (Error)', 'a name that is not an identifier');
  assert.equal(redactMessage('anything', "zephyr"), 'Unrecognized error (Error)', "a name that matches the zephyr rule");
});

test('stack frames skip the header, parse only frame lines and keep only built-asset or real dev-source files', async () => {
  const sol = "TypeError: Cannot read properties of undefined (reading 'zephyr: /assets/SENTINEL_53.js:1:1')";
  const real = '    at f (http://127.0.0.1:47831/assets/Notes-Ab12Cd34.js:3:14)';
  assert.equal(stackFrames(`${sol}\n${real}`), '/assets/Notes-Ab12Cd34.js:3:14', 'Sol: a path inside the header never becomes a frame');
  assert.equal(stackFrames('Error: see /assets/SENTINEL_53-Ab12Cd34.js:1:1 and http://127.0.0.1/assets/x-Ab12Cd34.js:2:2'), '', 'a header-only path is dropped');
  assert.equal(stackFrames(['    at f (http://127.0.0.1:47831/assets/SENTINEL_53.js:1:1)', '    at http://127.0.0.1:47831/assets/index-BF-w9gjy.js:4:5',
    '    at async g (https://other.invalid/assets/index-BF-w9gjy.js:1:1)', 'render@http://localhost:5176/assets/Calendar-BF-w9gjy.js:6:7',
    '    at h (http://127.0.0.1:47831/src/pages/SENTINEL_53.tsx:1:1)', '    at chrome-extension://abc/assets/a-Ab12Cd34.js:1:1'].join('\n')),
    '/assets/index-BF-w9gjy.js:4:5\n/assets/Calendar-BF-w9gjy.js:6:7', 'only built assets on the Board origin; no dev source without the source list');
  assert.equal(stackFrames('    at h (http://localhost:5176/src/App.tsx?t=1:2:3)', { isSourceFile: path => path === '/src/App.tsx' }), '/src/App.tsx:2:3');
  assert.equal(stackFrames('    at h (http://localhost:5176/src/Invented.tsx:2:3)', { isSourceFile: path => path === '/src/App.tsx' }), '');
  assert.equal(stackFrames("    at f (http://127.0.0.1:47831/assets/zephyr-Ab12Cd34.js:3:14)"), '', "a zephyr file name is dropped");
  assert.equal(stackFrames(stackFrames(`${sol}\n${real}`)), '/assets/Notes-Ab12Cd34.js:3:14', 'a second pass changes nothing');
  const h = harness();
  try {
    h.errors.add({ ...error, message: "Cannot read properties of undefined (reading 'zephyr: /assets/SENTINEL_53.js:1:1')", stack: `${sol}\n${real}` });
    await h.repair.shutdown();
    for (const where of [everyRow(h.board.db), JSON.stringify(h.errors.list()), ...h.sends.map(send => send.text)]) assert.ok(!where.includes('SENTINEL_53') && !where.includes("zephyr"));
    assert.equal(h.errors.list()[0].stack, '/assets/Notes-Ab12Cd34.js:3:14');
  } finally { await h.repair.shutdown(); h.board.close(); }
});

test('a report route keeps only the router\'s static parts; every other segment becomes :id', () => {
  assert.equal(routePattern('/artifacts/helios-launch'), '/artifacts/:id');
  assert.equal(routePattern('/main-agents/role%3Acoach'), '/main-agents/:id');
  assert.equal(routePattern('/apprendre/sources/cs336/cs336-l2?question=e09#x'), '/apprendre/sources/:id/:id');
  assert.equal(routePattern('/matin/2026-11-03/sources'), '/matin/:id/sources');
  assert.equal(routePattern('/roles/coach'), '/roles/coach');
  assert.equal(routePattern('/helios-launch/notes'), '/:id/:id');
  // #320: a project page was reported as /:id/:id, which hid where the loop happened.
  assert.equal(routePattern('/projects/synthetic-project'), '/projects/:id');
  assert.equal(routePattern('/'), '/');
  assert.equal(routePattern(routePattern('/matin/2026-11-03/sources')), '/matin/:id/sources', 'a second pass changes nothing');
  assert.equal(apiPattern('/api/tasks/helios-launch/answer?x=1'), '/api/tasks/:id/:id');
  // The table matches the router: each prefix opens a page, and every page link starts with a listed word.
  for (const prefix of ROUTER_STATIC_PREFIXES) {
    const opens = parseRoute(prefix.replaceAll(':id', '2026-11-03')).view !== 'missing';
    assert.ok(opens || [...ROUTER_STATIC_PREFIXES].some(other => other.startsWith(`${prefix}/`)), prefix); // `/roles` only leads to `/roles/coach`.
  }
  for (const [name, link] of Object.entries(paths)) {
    let path: string;
    try { path = new URL((link as (...args: string[]) => string)('x', 'y'), 'http://board.local').pathname; } catch { continue; }
    const first = path.split('/')[1];
    if (first) assert.ok(ROUTER_STATIC_PREFIXES.has(`/${first}`), `paths.${name} starts with /${first}, which the report table does not list`);
  }
});

test('the client error API redacts a hand-written POST before it stores it', async () => {
  const home = await mkdtemp(join(tmpdir(), 'mb-client-private-')), board = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, port: 47909, demo: true, config: { sessionRoots: [] } }, board);
  const app = createApi(service, { buildId: 'synthetic-build' }), base = 'http://127.0.0.1:47909';
  try {
    const response = await app.request(`${base}/api/client-errors`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json', 'x-master-board-action': 'local' },
      body: JSON.stringify({ ...error, message: "zephyr confidentielle: SYNTHETIC_CAREER_PRIVATE_53", stack: "at x (zephyr confidentielle: SYNTHETIC_CAREER_PRIVATE_53)" }) });
    assert.equal(response.status, 202);
    const text = await response.text();
    assert.ok(!text.includes(MARKER));
    assert.ok(!everyRow(board.db).includes(MARKER));
    assert.ok(!(await (await app.request(`${base}/api/client-errors`)).text()).includes(MARKER));
    assert.ok(!JSON.stringify(service.workflowRepair.list()).includes(MARKER));
  } finally { await service.workflowRepair.shutdown(); board.close(); await rm(home, { recursive: true, force: true }); }
});

test('one client incident survives restarts, retries a blocked manager with a stable receipt, and never closes from the job graph', async () => {
  const h = harness();
  try {
    h.block(true); h.errors.add(error); await h.repair.shutdown();
    const id = h.repair.list(true)[0].id;
    h.errors.add({ ...error, route: '/notes', message: "Cannot read properties of undefined (reading 'blockedAnswer')", stack: frame(77) });
    await h.repair.shutdown();
    h.block(false);
    const restarted = new WorkflowRepair(h.board.db, h.attention, h.deps, h.now);
    await restarted.sync(); h.advance(CLIENT_HANDOFF_MIN_MS); await restarted.sync();
    assert.equal(restarted.list(true)[0].id, id);
    assert.equal(restarted.list(true)[0].handoff?.state, 'queued');
    assert.equal(h.sends.length, 4);
    assert.equal(h.sends[0].id, h.sends[1].id);
    assert.equal(h.sends[0].text, h.sends[2].text, 'changed incident content never changes the replayed hand-off');
    assert.notEqual(h.sends[0].id, h.sends[3].id, 'the new error group gets a fresh notification after the pending receipt completes');
    assert.match(h.sends[3].text, /Calendar-BF-w9gjy\.js:1:77/);
    assert.ok(!h.sends.some(send => send.text.includes('blockedAnswer')));
    assert.equal(restarted.list(true)[0].closedAt, null);
    await restarted.shutdown();
  } finally { await h.repair.shutdown(); h.board.close(); }
});

test('an uncertain client hand-off is not delivered: checked after a restart, sent again after an hour on the same incident', async () => {
  const h = harness();
  try {
    h.uncertain(true); h.errors.add(error); await h.repair.shutdown();
    assert.equal(h.sends.length, 1);
    const id = h.repair.list(true)[0].id;
    assert.equal(h.repair.list(true)[0].handoff?.state, 'uncertain');
    h.uncertain(false); h.advance(20 * 60_000); // The recipient is back; 20 minutes later the Board restarts.
    const restarted = new WorkflowRepair(h.board.db, h.attention, h.deps, h.now);
    await restarted.sync();
    let incident = restarted.list(true)[0];
    assert.equal(incident.handoff?.state, 'failed', 'no receipt: never counted as delivered');
    assert.equal(incident.handoff?.code, 'HANDOFF_LOST');
    assert.equal(h.sends.length, 1, 'not yet: a lost hand-off is sent again after REPAIR_RESEND_MS');
    h.advance(REPAIR_RESEND_MS - 20 * 60_000); await restarted.sync();
    assert.equal(h.sends.length, 2, 'sent again');
    assert.notEqual(h.sends[1].id, h.sends[0].id, 'with a new receipt');
    assert.match(h.sends[1].text, new RegExp(`Incident ${id}\\.`), 'on the same incident');
    h.advance(); await restarted.sync();
    incident = restarted.list(true)[0];
    assert.equal(incident.handoff?.state, 'delivered'); assert.equal(restarted.list(true).length, 1);
    h.advance(REPAIR_RESEND_MS); await restarted.sync(); assert.equal(h.sends.length, 2, 'a delivered hand-off is not sent again');
    await restarted.shutdown();
  } finally { await h.repair.shutdown(); h.board.close(); }
});

test('later distinct client errors notify the manager on the same incident; repeated reports only raise counts', async () => {
  const h = harness();
  try {
    h.errors.add(error); await h.repair.shutdown();
    const id = h.repair.list(true)[0].id;
    h.errors.add(error); await h.repair.shutdown();
    assert.equal(h.sends.length, 1);
    h.errors.add({ ...error, message: 'laterThing is not defined', buildId: 'new-build', stack: frame(88) }); await h.repair.shutdown();
    assert.equal(h.sends.length, 1, 'a new group inside the window waits instead of waking the manager again');
    h.advance(CLIENT_HANDOFF_MIN_MS); await h.repair.sync();
    assert.equal(h.sends.length, 2);
    assert.match(h.sends[1].text, /<identifier> is not defined/); assert.match(h.sends[1].text, /Calendar-BF-w9gjy\.js:1:88/);
    assert.equal(h.repair.list(true).length, 1);
    assert.equal(h.repair.list(true)[0].id, id);
  } finally { await h.repair.shutdown(); h.board.close(); }
});

test('an error storm with varying messages wakes the manager once per window, then once with everything', async () => {
  const h = harness();
  try {
    for (let i = 0; i < 50; i++) { h.advance(); h.errors.add({ ...error, message: `Storm ${i} at Helios`, stack: frame(i) }); await new Promise(resolve => setImmediate(resolve)); }
    await h.repair.shutdown();
    assert.equal(h.sends.length, 1);
    h.advance(CLIENT_HANDOFF_MIN_MS); await h.repair.sync(); await h.repair.sync();
    assert.equal(h.sends.length, 2);
    assert.match(h.sends[1].text, /50 distinct/);
  } finally { await h.repair.shutdown(); h.board.close(); }
});

test('client error retention is capped and payloads reject private extra fields', async () => {
  const h = harness();
  try {
    for (let i = 0; i < CLIENT_ERROR_CAP + 10; i++) { h.advance(); h.errors.add({ ...error, stack: frame(1000 + i) }); }
    assert.equal(h.errors.list().length, CLIENT_ERROR_CAP);
    assert.equal(h.errors.list()[0].stack, `/assets/Calendar-BF-w9gjy.js:1:${1000 + CLIENT_ERROR_CAP + 9}`);
    assert.ok(!h.errors.list().some(e => e.stack === '/assets/Calendar-BF-w9gjy.js:1:1000'));
    assert.throws(() => h.errors.add({ ...error, pageText: 'private' }));
  } finally { await h.repair.shutdown(); h.board.close(); }
});

test('client error API enforces the Board origin and observer guards; build identity reaches live and polled readers', async () => {
  const home = await mkdtemp(join(tmpdir(), 'mb-client-errors-')), board = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, port: 47909, demo: true, config: { sessionRoots: [] } }, board);
  const app = createApi(service, { buildId: 'synthetic-build' }), base = 'http://127.0.0.1:47909';
  const post = (headers = {}) => app.request(`${base}/api/client-errors`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json', 'x-master-board-action': 'local', ...headers }, body: JSON.stringify(error) });
  try {
    assert.equal((await post({ cookie: 'mb_observer=1' })).status, 403);
    assert.equal((await post({ origin: 'https://untrusted.invalid' })).status, 403);
    assert.equal(service.clientErrors.list().length, 0);
    assert.equal((await post()).status, 202);
    const response = await app.request(`${base}/api/client-errors`);
    assert.equal(response.headers.get('X-Master-Board-Build'), 'synthetic-build');
    assert.equal((await response.json()).errors[0].count, 1);
    const live = await app.request(`${base}/api/live`), reader = live.body!.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /event: build\ndata: synthetic-build/);
    await reader.cancel();
  } finally { await service.workflowRepair.shutdown(); board.close(); await rm(home, { recursive: true, force: true }); }
});

test('workspace HTTP caching preserves section negotiation and immediately exposes local mutations', async () => {
  const home = await mkdtemp(join(tmpdir(), 'mb-workspace-view-')), board = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, port: 47909, demo: true, config: { sessionRoots: [] } }, board);
  const app = createApi(service), base = 'http://127.0.0.1:47909';
  let reads = 0;
  const original = service.snapshot.bind(service);
  service.snapshot = async (...args) => { reads++; return original(...args); };
  try {
    const first = await (await app.request(`${base}/api/workspace`)).json();
    const known = Object.entries(first.sectionHashes).map(([key, hash]) => `${key}:${hash}`).join(',');
    const unchanged = await (await app.request(`${base}/api/workspace?known=${encodeURIComponent(known)}`)).json();
    assert.equal(reads, 1);
    assert.equal(unchanged.tickets, undefined);
    assert.ok(unchanged.unchanged.includes('tickets'));
    const task = board.createTask('Synthetic new task');
    const changed = await (await app.request(`${base}/api/workspace`)).json();
    assert.ok(changed.tickets.some((ticket: { id: string }) => ticket.id === task.id));
    assert.equal(reads, 2);
    await app.request(`${base}/api/workspace?refresh=1`);
    assert.equal(reads, 3);
  } finally { await service.workflowRepair.shutdown(); board.close(); await rm(home, { recursive: true, force: true }); }
});
