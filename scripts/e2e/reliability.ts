import assert from 'node:assert/strict';
import type { Page, Request } from 'playwright-core';
import type { Bench } from '../chat-bench/server';

const sidebar = '[data-nav-page] a[href]';

/** A failed startup preference read must not hold unrelated recovery or a note that saves successfully. */
export async function preferencesOfflineCheck(bench: Bench, page: Page) {
  let reads = 0;
  await page.route('**/api/display-preferences', route => {
    assert.equal(route.request().method(), 'GET', 'no display write is pending');
    reads++;
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Synthetic preference outage"}' });
  });
  await staleChunkCheck(bench, page);
  assert.equal(reads, 2, 'one startup GET per document; recovery makes no extra preference read');
  await notesFlushCheck(bench, page);
  assert.equal(reads, 4, 'the note saves and navigation completes without retrying display reads');
  console.log('pass: unavailable preferences do not block chunk recovery or a saved note');
}

/** A normal user with all optional links exposed. No observer cookie or private fixture. */
export async function prepareReliabilityPage(page: Page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const pages = ['today', 'tickets', 'inbox', 'notes', 'library', 'apprendre', 'calendar', 'agents', 'workBoard', 'artifacts', 'workflowGraph', 'briefing', 'workBrief', 'threads', 'exchanges', 'usage'];
    localStorage.setItem('master-board:sidebar:v1', JSON.stringify({ version: 1, knowledge: true, placements: Object.fromEntries(pages.map(page => [page, 'main'])), order: pages }));
    // Keep the stale-chunk fault on an explicit navigation, before idle prefetch can request it.
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
  });
}

async function settled(page: Page, pending: Set<Request>) {
  await page.locator('#main').waitFor();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.locator('.route-loading').waitFor({ state: 'hidden', timeout: 15_000 });
  const until = Date.now() + 15_000;
  let quietAt = Date.now();
  while (Date.now() < until) {
    if (pending.size) quietAt = Date.now();
    if (Date.now() - quietAt >= 150) return;
    await page.waitForTimeout(25);
  }
  assert.fail(`Page did not settle: ${[...pending].map(r => r.url()).join(', ')}`);
}

export async function reliabilityChecks(bench: Bench, page: Page) {
  const errors: string[] = [], pending = new Set<Request>();
  page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('response', response => { if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`); });
  page.on('request', request => { if (!/\/events(?:\?|$)|\/api\/live(?:\?|$)/.test(request.url())) pending.add(request); });
  page.on('requestfinished', request => pending.delete(request));
  page.on('requestfailed', request => { pending.delete(request); if (request.failure()?.errorText !== 'net::ERR_ABORTED') errors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText}`); });
  await prepareReliabilityPage(page);
  await page.goto(bench.base);
  await page.locator(sidebar).first().waitFor();
  assert.equal(await page.evaluate(() => document.cookie.includes('mb_observer=1')), false);
  const links = await page.locator('.sidebar nav a[href]').evaluateAll(links => [...new Set(links.map(link => link.getAttribute('href')!))]);
  for (const href of ['/', '/tickets', '/work-board', '/inbox', '/bibliotheque', '/notes']) {
    assert.ok(links.includes(href), `Missing current screen: ${href}`);
  }
  assert.ok(links.length >= 15, `Sidebar coverage unexpectedly shrank to ${links.length} links`);
  const visited: string[] = [];
  for (const href of links.filter(href => href !== '/').concat('/')) {
    await page.locator(`.sidebar nav a[href="${href}"]`).first().click();
    await page.waitForURL(url => url.pathname === new URL(href, bench.base).pathname);
    await settled(page, pending);
    assert.equal(await page.locator('.route-failure__detail').count(), 0, href);
    visited.push(href);
    assert.deepEqual(errors, [], `Errors while visiting ${href}`);
  }
  console.log(`pass: every sidebar link, normal mode, zero console/page/HTTP errors (${visited.join(', ')})`);
}

/** Inject one real module 404, then prove a single reload renders the same destination. Also prove a persistent fault cannot loop. */
export async function staleChunkCheck(bench: Bench, page: Page, persistent = false) {
  await prepareReliabilityPage(page);
  let requests = 0, documents = 0;
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++; });
  await page.route('**/assets/Calendar-*.js', async route => {
    requests++;
    if (requests === 1) {
      // Hover can preload the chunk before the click. Inject the fault's URL only after navigation reaches it.
      await page.waitForFunction(() => location.pathname === '/calendrier');
      await page.evaluate(() => history.replaceState(null, '', '/calendrier?vue=jour&date=2026-11-03#day'));
    }
    return persistent || requests === 1 ? route.fulfill({ status: 404, contentType: 'text/plain', body: 'Synthetic stale chunk' }) : route.fallback();
  });
  await page.goto(bench.base);
  const link = page.locator('[data-nav-page="calendar"] a');
  await link.waitFor();
  await link.click();
  if (persistent) await page.locator('.route-failure__detail').waitFor({ timeout: 15_000 });
  else await page.locator('.cal').waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1200);
  assert.equal(documents, 2, 'initial document plus exactly one recovery reload');
  assert.ok(requests >= 2, 'the real module was requested again after reload');
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash, '/calendrier?vue=jour&date=2026-11-03#day');
  // Reports are posted with keepalive; give a final one time to land before reading the service.
  await page.waitForTimeout(300);
  const reports = bench.service.clientErrors.list().filter(error => error.route === '/calendrier' && error.message === 'A code chunk failed to load');
  if (persistent) assert.equal(reports.length, 1, 'a chunk failure the user is left with reaches the repair incident');
  else assert.equal(reports.length, 0, 'a recovered stale chunk is expected after an install and wakes nobody');
  assert.ok(bench.service.clientErrors.list().every(error => !error.route.includes('?')), 'diagnostics never contain query strings');
  bench.service.store.db.exec('DELETE FROM client_errors');
  console.log(`pass: ${persistent ? 'persistent chunk failure stops after one reload' : 'stale chunk reloads once and renders the same URL'}`);
}

export async function newBuildCheck(bench: Bench, page: Page) {
  await prepareReliabilityPage(page);
  let documents = 0, notified = false;
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++; });
  await page.route('**/api/live', route => {
    // One new build. Reconnecting after the reload reads the actual build, rather than inventing another update.
    if (notified) return route.fallback();
    notified = true;
    return route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: build\ndata: synthetic-new-build\n\n' });
  });
  await page.goto(bench.base);
  await page.locator('[data-build-notice]').waitFor();
  await page.locator('[data-nav-page="notes"] a').click();
  // Wide Notes may select an existing note. That remains a client navigation after the one build reload.
  await page.waitForURL(url => /^\/notes(?:\/[^/]+)?$/.test(url.pathname));
  await page.locator('.notes-app').waitFor();
  await page.locator('.route-loading').waitFor({ state: 'hidden' });
  assert.equal(documents, 2, 'a new build makes the next navigation load a new document');
  console.log('pass: live build notification makes the next navigation a full load');
}

export async function globalErrorsCheck(bench: Bench, page: Page) {
  await page.goto(bench.base);
  await page.locator(sidebar).first().waitFor();
  const emit = () => page.evaluate(() => {
    window.dispatchEvent(new ErrorEvent('error', { message: 'syntheticGlobal is not defined', error: new ReferenceError('syntheticGlobal is not defined') }));
    const rejection = new Event('unhandledrejection');
    Object.defineProperty(rejection, 'reason', { value: new TypeError('syntheticRejection is not a function') });
    window.dispatchEvent(rejection);
    // A dynamic property name (Sol, PR 53): no captured value survives.
    try { const key = "zephyr: /assets/SENTINEL_53.js:1:1"; (undefined as unknown as Record<string, unknown>)[key]; } catch (caught) { window.dispatchEvent(new ErrorEvent('error', { message: (caught as Error).message, error: caught })); }
    // Free text with no private word (Sol, PR 53): only the error name may survive.
    const sentinel = new TypeError('Unable to render: Helios — lundi à 10 h — SENTINEL_53');
    window.dispatchEvent(new ErrorEvent('error', { message: sentinel.message, error: sentinel }));
  });
  await emit();
  await page.waitForFunction(async () => {
    const { errors } = await (await fetch('/api/client-errors')).json();
    return ['<identifier> is not defined', '<identifier> is not a function', 'Unrecognized error (TypeError)', 'Cannot read properties of undefined (reading <prop>)'].every(message => errors.some((e: { message: string }) => e.message === message));
  });
  const stored = JSON.stringify([bench.service.clientErrors.list(), bench.service.workflowRepair.list(), bench.service.store.db.prepare('SELECT * FROM client_errors').all()]);
  assert.ok(bench.service.clientErrors.list().some(e => e.message === 'Cannot read properties of undefined (reading <prop>)'));
  for (const word of ['SENTINEL_53', "zephyr", 'Helios', 'lundi', 'syntheticGlobal', 'syntheticRejection']) assert.ok(!stored.includes(word), `${word} never reaches a table`);
  const count = bench.service.clientErrors.list().reduce((sum, error) => sum + error.count, 0);
  await page.goto(`${bench.base}/?observer=1`);
  await page.locator(sidebar).first().waitFor();
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/client-errors')) posts++; });
  await emit(); await page.waitForTimeout(300);
  assert.equal(posts, 0);
  assert.equal(bench.service.clientErrors.list().reduce((sum, error) => sum + error.count, 0), count);
  console.log('pass: global errors reach the API as templates, free text never does; observer tabs post no errors');
}

/** Sol (PR 53): a note typed less than 600 ms before a navigation after a new build is saved before the full load. */
export async function notesFlushCheck(bench: Bench, page: Page) {
  await prepareReliabilityPage(page);
  const note = bench.service.notes.create({ requestId: crypto.randomUUID(), text: 'Synthetic note' });
  let documents = 0, saves = 0;
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++; });
  await page.route('**/api/live', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: build\ndata: synthetic-new-build\n\n' }));
  // A slow save: the full load must wait for it, not race it.
  await page.route('**/api/notes/*', async route => {
    if (route.request().method() === 'POST') { saves++; await new Promise(resolve => setTimeout(resolve, 400)); }
    return route.fallback();
  });
  const live = page.waitForResponse(response => response.url().endsWith('/api/live'));
  await page.goto(`${bench.base}/notes/${encodeURIComponent(note.id)}`);
  await live;
  const area = page.locator('.notes-editor__title');
  await area.waitFor();
  await page.waitForTimeout(100); // Let the named build event reach the app.
  const typed = ' and words typed just before leaving';
  await area.click(); await area.press('End');
  const started = Date.now();
  await page.keyboard.type(typed);
  await page.locator('[data-nav-page="tickets"] a').click();
  assert.ok(Date.now() - started < 600, 'the navigation starts inside the 600 ms save delay');
  await page.waitForURL('**/tickets');
  await page.locator('.route-loading').waitFor({ state: 'hidden' });
  assert.equal(documents, 2, 'the new build still loads a new document');
  assert.ok(saves >= 1, 'the note was saved by the reload path');
  const stored = bench.service.notes.snapshot().notes.find(n => n.id === note.id)?.text;
  assert.equal(stored, `Synthetic note${typed}`, 'the exact typed text is on the server after the reload');
  console.log('pass: a note typed before a new-build navigation is saved before the full load');
}

/**
 * Sol (PR 53): a note whose save fails is never lost by leaving. A click or the Back button is held: the page and
 * the typed text stay, one line offers Retry, and Retry saves and then continues the navigation. `newBuild`: the
 * same after a new-build signal, where the continued navigation is a full load.
 */
export async function notesHeldCheck(bench: Bench, page: Page, newBuild = false) {
  await prepareReliabilityPage(page);
  const note = bench.service.notes.create({ requestId: crypto.randomUUID(), text: 'Held note' });
  let documents = 0, failing = true;
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++; });
  if (newBuild) await page.route('**/api/live', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: build\ndata: synthetic-new-build\n\n' }));
  await page.route('**/api/notes/*', route => failing && route.request().method() === 'POST'
    ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Synthetic outage","code":"SYNTHETIC_503"}' }) : route.fallback());
  await page.goto(`${bench.base}/tickets`);
  await page.locator(sidebar).first().waitFor();
  await page.waitForTimeout(150); // The build event, when there is one.
  // A client navigation to the note, so that Back stays inside the app.
  await page.evaluate(path => { history.pushState(null, '', path); window.dispatchEvent(new Event('master-board:navigate')); }, `/notes/${encodeURIComponent(note.id)}`);
  const area = page.locator('.notes-editor__title');
  await area.waitFor();
  const typed = 'Held note, then words the server refused';
  await area.fill(typed);
  const notePath = new URL(page.url()).pathname;
  await page.locator('[data-nav-page="tickets"] a').click();
  await page.locator('.held-nav').waitFor();
  assert.equal(new URL(page.url()).pathname, notePath, 'the click is held on the note');
  assert.equal(await area.inputValue(), typed, 'the typed text is still on screen after the click');
  await page.goBack();
  await page.locator('.held-nav').waitFor();
  await page.waitForFunction(path => location.pathname === path, notePath);
  assert.equal(await area.inputValue(), typed, 'the typed text is still on screen after Back');
  const before = documents;
  failing = false;
  await page.locator('.held-nav__retry').click();
  await page.waitForURL('**/tickets');
  await page.locator('.held-nav').waitFor({ state: 'hidden' });
  assert.equal(documents - before, newBuild ? 1 : 0, newBuild ? 'Retry continues as a full load of the new build' : 'Retry continues as a client navigation');
  assert.equal(bench.service.notes.snapshot().notes.find(n => n.id === note.id)?.text, typed, 'Retry saved the exact text');
  await page.goto(`${bench.base}/notes/${encodeURIComponent(note.id)}`);
  await area.waitFor();
  assert.equal(await area.inputValue(), typed, 'the text is in the editor after Retry');
  console.log(`pass: a failed note save holds the click and Back, Retry saves and continues (${newBuild ? 'new build' : 'same build'})`);
}

/**
 * Sol (PR 53): a note changed elsewhere is not saved, so leaving is held with Keep mine / Use theirs; the typed
 * text stays on screen until he chooses, and either choice then continues the navigation.
 */
export async function notesConflictCheck(bench: Bench, page: Page, newBuild: boolean, choice: 'keep' | 'theirs') {
  await prepareReliabilityPage(page);
  const note = bench.service.notes.create({ requestId: crypto.randomUUID(), text: 'Revision one' });
  let documents = 0;
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++; });
  if (newBuild) await page.route('**/api/live', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: build\ndata: synthetic-new-build\n\n' }));
  await page.goto(`${bench.base}/tickets`);
  await page.locator(sidebar).first().waitFor();
  await page.waitForTimeout(150);
  await page.evaluate(path => { history.pushState(null, '', path); window.dispatchEvent(new Event('master-board:navigate')); }, `/notes/${encodeURIComponent(note.id)}`);
  const area = page.locator('.notes-editor__title');
  await area.waitFor();
  const notePath = new URL(page.url()).pathname;
  // Revision 2, saved elsewhere while the editor still holds revision 1.
  bench.service.notes.update(note.id, { expectedRevision: note.revision, text: 'Theirs, saved elsewhere' });
  const mine = 'Mine, typed here';
  await area.fill(mine);
  await page.locator('[data-nav-page="tickets"] a').click();
  await page.locator('.held-nav__keep').waitFor();
  assert.equal(new URL(page.url()).pathname, notePath, 'the click is held on the note');
  assert.equal(await area.inputValue(), mine, 'the typed text stays on screen during the conflict');
  const before = documents;
  await page.locator(choice === 'keep' ? '.held-nav__keep' : '.held-nav__theirs').click();
  await page.waitForURL('**/tickets');
  assert.equal(documents - before, newBuild ? 1 : 0, newBuild ? 'the choice continues as a full load' : 'the choice continues as a client navigation');
  const expected = choice === 'keep' ? mine : 'Theirs, saved elsewhere';
  const stored = bench.service.notes.snapshot().notes.find(n => n.id === note.id)!;
  assert.equal(stored.text, expected); assert.equal(stored.revision, choice === 'keep' ? 3 : 2);
  await page.goto(`${bench.base}/notes/${encodeURIComponent(note.id)}`);
  await area.waitFor();
  assert.equal(await area.inputValue(), expected, 'the editor shows the chosen text');
  console.log(`pass: a note changed elsewhere holds the navigation; ${choice === 'keep' ? 'Keep mine saves over revision 2' : 'Use theirs drops the local text'} (${newBuild ? 'new build' : 'same build'})`);
}
