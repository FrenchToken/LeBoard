import test from 'node:test';
import assert from 'node:assert/strict';

import { heldNavigation, leaveAfterSaving, registerPendingWrites, trackPendingWrite } from '../src/lib/pendingWrites';

let generation = 0;
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
async function client(buildId = 'synthetic-a') {
  Object.assign(globalThis, { __MASTER_BOARD_BUILD_ID__: buildId });
  return await import(`../src/lib/clientReliability.ts?test=${++generation}`) as typeof import('../src/lib/clientReliability');
}

function browser(t: import('node:test').TestContext) {
  const keys = ['window', 'document', 'sessionStorage', 'fetch', 'ErrorEvent', '__MASTER_BOARD_BUILD_ID__'];
  const old = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => { for (const [key, descriptor] of old) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } });
  const storage = new Map<string, string>(), sent: { path: string; init: RequestInit }[] = [], loads: string[] = [];
  let reloads = 0;
  const location = { pathname: '/calendrier', search: '?vue=jour', hash: '#day', reload: () => { reloads++; }, assign: (to: string) => loads.push(to), replace: (to: string) => loads.push(`replace:${to}`) };
  const window = Object.assign(new EventTarget(), { location });
  const document = { cookie: '', get body(): never { throw Error('Diagnostics must never read page content'); } };
  class TestErrorEvent extends Event {
    error: unknown; message: string; filename: string; lineno: number; colno: number;
    constructor(type: string, init: { error?: unknown; message?: string; filename?: string; lineno?: number; colno?: number }) {
      super(type); this.error = init.error; this.message = init.message ?? ''; this.filename = init.filename ?? ''; this.lineno = init.lineno ?? 0; this.colno = init.colno ?? 0;
    }
  }
  Object.assign(globalThis, { window, document, ErrorEvent: TestErrorEvent, sessionStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  }, fetch: async (path: string, init: RequestInit) => { sent.push({ path, init }); return new Response('{}', { status: 202 }); } });
  return { window, document, location, storage, sent, loads, reloads: () => reloads, TestErrorEvent };
}

test('chunk recovery reloads the same URL once across changed builds and clears only after route success', async t => {
  const b = browser(t), first = await client(), error = new TypeError('Failed to fetch dynamically imported module: /assets/Calendar-old.js');
  assert.equal(first.recoverChunk(error), true);
  assert.equal(first.recoverChunk(error), true);
  await settle();
  assert.equal(b.reloads(), 1);
  assert.equal(JSON.parse(b.storage.get(first.CHUNK_RELOAD_KEY)!).url, '/calendrier?vue=jour#day');
  const sameBuild = await client();
  sameBuild.routeRecovered();
  assert.equal(sameBuild.recoverChunk(error), false, 'an idle or delayed failure on the same build cannot start another reload');
  const reloaded = await client('synthetic-b');
  assert.equal(reloaded.recoverChunk(error), false);
  assert.equal(b.reloads(), 1);
  reloaded.routeRecovered();
  assert.equal(b.storage.has(first.CHUNK_RELOAD_KEY), false);
  assert.equal(reloaded.recoverChunk(new Error('ordinary render error')), false);
});

test('blocked session storage disables automatic reload, and only actual chunk failures qualify', async t => {
  browser(t); const c = await client();
  Object.assign(globalThis, { sessionStorage: { getItem: () => { throw Error('Storage blocked'); } } });
  assert.equal(c.canReloadChunk(), false);
  assert.equal(c.recoverChunk(new Error('Importing a module script failed.')), false);
  Object.assign(globalThis, { sessionStorage: { getItem: () => null, setItem: () => { throw Error('Storage full'); } } });
  assert.equal(c.canReloadChunk(), true);
  assert.equal(c.recoverChunk(new Error('Importing a module script failed.')), false, 'a guard that cannot be saved never reloads');
  for (const text of ['error loading dynamically imported module: /assets/a.js', 'Loading chunk 3 failed.', 'Unable to preload CSS for /assets/a.css']) assert.equal(c.isChunkLoadError(new Error(text)), true);
  for (const text of ['Failed to fetch', 'Cannot read properties of null', 'HTTP 404']) assert.equal(c.isChunkLoadError(new Error(text)), false);
});

test('a newer server build makes navigation load a document; the current build keeps SPA navigation', async t => {
  const b = browser(t), c = await client();
  let notices = 0;
  const stop = c.subscribeBuild(() => { notices++; });
  assert.equal(c.hasNewBuild(), false);
  c.observeBuild('synthetic-a'); assert.equal(c.navigateToNewBuild('/notes'), false);
  c.observeBuild('synthetic-b'); assert.equal(c.navigateToNewBuild('/notes?day=3#x'), true);
  c.observeBuild('synthetic-b');
  assert.equal(c.hasNewBuild(), true); assert.equal(notices, 1); assert.equal(b.reloads(), 0);
  stop();
  await settle();
  assert.deepEqual(b.loads, ['/notes?day=3#x']);
});

test('leaving waits for pending writes; a failed save holds the page until Retry saves, then continues', async t => {
  const b = browser(t), c = await client();
  let went = 0;
  leaveAfterSaving(() => { went++; });
  assert.equal(went, 1, 'nothing pending: the navigation is synchronous');
  // A slow save lands before the navigation.
  let release!: () => void, dirty = true;
  const slow = registerPendingWrites({ dirty: () => dirty, flush: () => new Promise<boolean>(resolve => { release = () => { dirty = false; resolve(true); }; }) });
  leaveAfterSaving(() => { went++; }); await settle();
  assert.equal(went, 1, 'no navigation while the note is being saved');
  release(); await settle();
  assert.equal(went, 2); assert.equal(heldNavigation(), null);
  slow();
  // A failed save: no navigation, one notice; Retry saves and continues the same navigation.
  let ok = false;
  const failing = registerPendingWrites({ dirty: () => !ok, flush: async () => ok });
  leaveAfterSaving(() => { went++; }); await settle();
  assert.equal(went, 2, 'the navigation is cancelled'); assert.ok(heldNavigation());
  heldNavigation()!.retry(); await settle();
  assert.equal(went, 2); assert.ok(heldNavigation(), 'still failing: still held');
  ok = true; heldNavigation()!.retry(); await settle();
  assert.equal(went, 3); assert.equal(heldNavigation(), null);
  // A newer navigation replaces the held one.
  ok = false; leaveAfterSaving(() => { went += 10; }); await settle();
  ok = true; leaveAfterSaving(() => { went += 100; }); await settle();
  assert.equal(went, 103, 'the newer navigation went; the older held one never runs'); assert.equal(heldNavigation(), null);
  failing();
  // A conflict: the notice offers Keep mine / Use theirs, and either one, once done, continues the navigation.
  let conflicted = true, kept = 0;
  const conflict = registerPendingWrites({ dirty: () => conflicted, flush: async () => !conflicted,
    conflict: () => conflicted ? { keepMine: async () => { kept++; conflicted = false; return true; }, useTheirs: async () => { conflicted = false; return true; } } : null });
  leaveAfterSaving(() => { went += 1000; }); await settle();
  assert.equal(went, 103); assert.ok(heldNavigation()?.conflict, 'the conflict notice, not Retry');
  heldNavigation()!.conflict!.keepMine(); await settle(); await settle();
  assert.equal(kept, 1); assert.equal(went, 1103); assert.equal(heldNavigation(), null);
  conflict();
  // Stale chunk: a failed save never reloads, clears the guard and shows the failure page.
  const refusing = registerPendingWrites({ dirty: () => true, flush: async () => false });
  let refused = 0;
  const error = new TypeError('Failed to fetch dynamically imported module: /assets/Calendar-old.js');
  assert.equal(c.recoverChunk(error, () => { refused++; }), true); await settle();
  assert.equal(b.reloads(), 0); assert.equal(refused, 1); assert.equal(b.storage.has(c.CHUNK_RELOAD_KEY), false);
  refusing();
  // An unmount save still on its way is awaited too; a rejected one refuses.
  void trackPendingWrite(Promise.reject(Error('Synthetic save failure'))).catch(() => undefined);
  assert.equal(c.recoverChunk(error, () => { refused++; }), true); await settle(); await settle();
  assert.equal(b.reloads(), 0); assert.equal(refused, 2);
  // Nothing pending: the reload happens.
  assert.equal(c.recoverChunk(error, () => { refused++; }), true); await settle();
  assert.equal(b.reloads(), 1);
});

test('global errors and promise rejections post bounded diagnostics without page text; preload errors are left to the route; observers post nothing', async t => {
  const b = browser(t), c = await client();
  c.startClientReliability();
  const error = new Error('Synthetic global failure');
  error.stack = 'Error: Synthetic global failure\n    at render (http://127.0.0.1:47831/assets/Calendar-BF-w9gjy.js:1:2345)\n    at https://other.invalid/x.js:1:1';
  b.window.dispatchEvent(new b.TestErrorEvent('error', { error, message: error.message }));
  const rejection = new Event('unhandledrejection'); Object.assign(rejection, { reason: { pageText: 'must stay private' } });
  b.window.dispatchEvent(rejection);
  const preload = new Event('vite:preloadError', { cancelable: true }); Object.assign(preload, { payload: new Error('Failed to fetch dynamically imported module: /assets/a.js') });
  b.window.dispatchEvent(preload);
  assert.equal(preload.defaultPrevented, false, 'an idle prefetch failure never reloads the page being read');
  assert.equal(b.reloads(), 0);
  assert.equal(b.sent.length, 2);
  const body = JSON.parse(String(b.sent[0].init.body));
  assert.deepEqual(Object.keys(body).sort(), ['buildId', 'message', 'name', 'route', 'stack', 'time']);
  assert.equal(body.route, '/calendrier'); assert.equal(body.buildId, 'synthetic-a');
  assert.equal(body.name, 'Error'); assert.equal(body.message, 'Unrecognized error (Error)', 'free text is not a template');
  assert.equal(body.stack, '/assets/Calendar-BF-w9gjy.js:1:2345', 'bundle frames only, without the message or another origin');
  assert.equal(b.sent[0].init.keepalive, true);
  assert.equal(JSON.parse(String(b.sent[1].init.body)).message, 'Unhandled promise rejection');
  b.document.cookie = 'mb_observer=1';
  b.window.dispatchEvent(new b.TestErrorEvent('error', { error })); b.window.dispatchEvent(rejection); b.window.dispatchEvent(preload);
  assert.equal(b.sent.length, 2);
  b.document.cookie = '';
  b.window.dispatchEvent(new b.TestErrorEvent('error', { error, message: error.message }));
  assert.equal(b.sent.length, 2, 'the same error on the same route is not posted again within 30 s');
  for (const text of ["zephyr confidentielle: SYNTHETIC_CAREER_PRIVATE_53", 'Unable to render: Helios — lundi à 10 h — SENTINEL_53']) {
    const secret = new TypeError(text);
    secret.stack = `TypeError: ${text}\n    at f (http://127.0.0.1:47831/assets/Notes-Ab12Cd34.js:3:${b.sent.length})`;
    b.window.dispatchEvent(new b.TestErrorEvent('error', { error: secret, message: secret.message }));
    const posted = String(b.sent.at(-1)!.init.body), privateBody = JSON.parse(posted);
    for (const word of ['SYNTHETIC_CAREER_PRIVATE_53', 'SENTINEL_53', "zephyr", 'Helios', 'lundi']) assert.ok(!posted.includes(word), `${word} is absent from the POST body`);
    assert.equal(privateBody.message, 'Unrecognized error (TypeError)'); assert.equal(privateBody.name, 'TypeError'); assert.match(privateBody.stack, /^\/assets\/Notes-Ab12Cd34\.js:3:\d+$/);
  }
  const api = Object.assign(new Error('Le serveur a refusé : Helios SENTINEL_53'), { name: 'ApiFailure', status: 409, code: 'CONFLICT', path: '/api/tasks/Helios%20SENTINEL_53?x=1' });
  b.window.dispatchEvent(new b.TestErrorEvent('error', { error: api, message: api.message }));
  const apiBody = JSON.parse(String(b.sent.at(-1)!.init.body));
  assert.equal(apiBody.message, 'HTTP status 409 from /api/tasks/:id'); assert.equal(apiBody.name, 'ApiFailure');
  try { const key = "zephyr: /assets/SENTINEL_53.js:1:1"; (undefined as unknown as Record<string, unknown>)[key]; } catch (caught) {
    (caught as Error).stack = `TypeError: ${(caught as Error).message}\n    at f (http://127.0.0.1:47831/assets/Notes-Ab12Cd34.js:9:9)`;
    b.window.dispatchEvent(new b.TestErrorEvent('error', { error: caught, message: (caught as Error).message }));
  }
  const property = String(b.sent.at(-1)!.init.body);
  assert.ok(!property.includes('SENTINEL_53'), 'Sol: a dynamic property name is absent from the POST body');
  assert.equal(JSON.parse(property).message, 'Cannot read properties of undefined (reading <prop>)');
  assert.equal(JSON.parse(property).stack, '/assets/Notes-Ab12Cd34.js:9:9', 'Sol: the path in the header is not a frame; the real frame stays');
  const multiline = new Error('first line\n    at f (http://127.0.0.1:47831/assets/SENTINEL-Ab12Cd34.js:1:1)');
  multiline.stack = `Error: ${multiline.message}\n    at g (http://127.0.0.1:47831/assets/Real-Ab12Cd34.js:2:2)`;
  b.window.dispatchEvent(new b.TestErrorEvent('error', { error: multiline, message: multiline.message }));
  assert.equal(JSON.parse(String(b.sent.at(-1)!.init.body)).stack, '/assets/Real-Ab12Cd34.js:2:2', 'a message spanning lines is cut out before frames are read');
  for (let i = 0; i < 40; i++) {
    const loop = new ReferenceError(`fn${i} is not defined`); loop.stack = `ReferenceError: x\n    at f (http://127.0.0.1:47831/assets/Loop-Ab12Cd34.js:1:${i})`;
    b.window.dispatchEvent(new b.TestErrorEvent('error', { error: loop }));
  }
  assert.equal(b.sent.length, 20, 'one page load posts at most 20 reports');
});

test('#272: an error without an Error object, or from another realm, keeps a safe frame and a named message', async t => {
  const b = browser(t), c = await client();
  c.startClientReliability();
  const posted = () => JSON.parse(String(b.sent.at(-1)!.init.body));
  // A ResizeObserver loop: the browser reports it with a null error object and no file.
  b.window.dispatchEvent(new b.TestErrorEvent('error', { error: null, message: 'ResizeObserver loop completed with undelivered notifications.' }));
  assert.deepEqual([posted().name, posted().message, posted().stack], ['Error', 'ResizeObserver loop completed with undelivered notifications.', '']);
  // A thrown string: its text is redacted, its location is kept as one bundle frame.
  b.window.dispatchEvent(new b.TestErrorEvent('error', { error: 'Helios SENTINEL_53', message: 'Uncaught Helios SENTINEL_53',
    filename: 'http://127.0.0.1:47831/assets/Inbox-Ab12Cd34.js', lineno: 1, colno: 63061 }));
  assert.ok(!String(b.sent.at(-1)!.init.body).includes('SENTINEL_53'));
  assert.deepEqual([posted().message, posted().stack], ['Unrecognized error (Error)', '/assets/Inbox-Ab12Cd34.js:1:63061']);
  // A location outside the bundle is dropped, as any other frame.
  b.window.dispatchEvent(new b.TestErrorEvent('error', { error: null, message: 'Uncaught other', filename: 'https://other.invalid/x.js', lineno: 4, colno: 2 }));
  assert.equal(posted().stack, '');
  // An Error from a frame's realm fails `instanceof Error`; its name and stack still count.
  const foreign = { name: 'TypeError', message: 'Helios SENTINEL_53', stack: 'TypeError: Helios SENTINEL_53\n    at f (http://127.0.0.1:47831/assets/PageFrame-Ab12Cd34.js:2:7)' };
  b.window.dispatchEvent(new b.TestErrorEvent('error', { error: foreign, message: 'Uncaught TypeError: Helios SENTINEL_53' }));
  assert.ok(!String(b.sent.at(-1)!.init.body).includes('SENTINEL_53'));
  assert.deepEqual([posted().name, posted().message, posted().stack], ['TypeError', 'Unrecognized error (TypeError)', '/assets/PageFrame-Ab12Cd34.js:2:7']);
  // An Error whose stack has no frame keeps the event's location.
  const bare = new Error('no frames'); bare.stack = 'Error: no frames';
  b.window.dispatchEvent(new b.TestErrorEvent('error', { error: bare, message: 'Uncaught Error: no frames', filename: 'http://127.0.0.1:47831/assets/Inbox-Ab12Cd34.js', lineno: 3, colno: 9 }));
  assert.equal(posted().stack, '/assets/Inbox-Ab12Cd34.js:3:9');
});

test('failed preference reads without display changes cannot block chunk recovery or a successfully saved note', async t => {
  const b = browser(t), c = await client();
  let reads = 0;
  Object.assign(globalThis, { fetch: async () => { reads++; throw Error('Synthetic preference outage'); } });
  // Use the real registered writer, as startup does, rather than a clean writer stand-in.
  const { displayPreferences } = await import('../src/lib/displayPreferences');
  await assert.rejects(displayPreferences.hydrate(), /Synthetic preference outage/);
  assert.equal(displayPreferences.dirty(), false);
  let refused = 0;
  assert.equal(c.recoverChunk(new TypeError('Failed to fetch dynamically imported module: /assets/Calendar-old.js'), () => { refused++; }), true);
  await settle();
  assert.equal(b.reloads(), 1);
  assert.equal(refused, 0);
  assert.equal(reads, 1, 'a clean display writer never retries the failed startup GET');

  let dirty = true, saves = 0, navigations = 0;
  const unregister = registerPendingWrites({ dirty: () => dirty, flush: async () => { saves++; dirty = false; return true; } });
  t.after(unregister);
  leaveAfterSaving(() => { navigations++; });
  await settle();
  assert.equal(saves, 1);
  assert.equal(navigations, 1);
  assert.equal(heldNavigation(), null);
  assert.equal(reads, 1, 'saving an unrelated note needs no display read');
});
