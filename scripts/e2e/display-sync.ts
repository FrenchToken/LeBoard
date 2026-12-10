import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { Bench } from '../chat-bench/server';

// The existing guard owns this temporary HOME, data directory and every child process.
if (!process.env.CHAT_BENCH_HOME || process.env.HOME !== process.env.CHAT_BENCH_HOME || !process.env.MASTER_BOARD_NO_JOBS) throw Error('Use scripts/chat-bench/run.ts.');
const before = process.argv.includes('--before');
const dist = resolve(before ? '.local/display-sync-base-dist' : process.env.CHAT_BENCH_DIST!);
const shots = resolve('output/playwright/display-sync', before ? 'before' : 'after');
mkdirSync(shots, { recursive: true });
const bench = new Bench();
bench.config = { sessionRoots: [], defaultsProfile: 'new-user', language: 'en', projects: [], personal: { agentsEnabled: false, reader: { enabled: false } } };
await bench.start(dist); await bench.listen(dist);
bench.service.notes.create({ requestId: randomUUID(), text: 'Synthetic display check\nThe same Board, from two browsers.' });
bench.store.createTask('Check the synthetic display', 'Compare two browser contexts.');
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
let checks = 0;
const errors: string[] = [];
const check = (ok: unknown, label: string) => { assert.ok(ok, label); checks++; console.log(`pass: ${label}`); };
const same = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; console.log(`pass: ${label}`); };
async function wait(test: () => boolean, label: string) {
  const end = Date.now() + 8000;
  while (!test() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 25));
  check(test(), label);
}
const values = () => bench.service.displayPreferences.read().values;
async function seed(page: Page, initial: Record<string, string>) {
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(data => {
    if (!sessionStorage.getItem('display-test-seeded')) {
      for (const [key, value] of Object.entries(data)) localStorage.setItem(key, value);
      localStorage.setItem('master-board.locale', 'en');
      sessionStorage.setItem('display-test-seeded', '1');
    }
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
  }, initial);
}
async function open(page: Page, path = '/') {
  await page.goto(bench.base + path);
  await page.locator('#main').waitFor();
  await page.locator('.route-loading').waitFor({ state: 'hidden' });
  const selector = path.startsWith('/library') ? '.alibrary' : path.startsWith('/notes') ? '.notes-list__title'
    : path.startsWith('/tickets') ? '.work-page' : path.startsWith('/inbox') ? '.inbox-workspace' : '.today-zones__header';
  await page.locator(selector).first().waitFor();
}
/** #443: the Library opens on its tree; its Display dialog (columns, retention) belongs to the Table view. */
async function libraryDisplay(page: Page) {
  const table = page.getByRole('button', { name: 'Table', exact: true });
  if (await page.locator('[role="tree"]').count()) { await table.click(); await page.locator('[data-library-display]').waitFor(); }
  await page.locator('[data-library-display]').click();
}
async function display(page: Page, theme: 'light' | 'dark', shape: 'square' | 'sharp' | 'soft') {
  await page.locator('.shell-display:visible').click();
  const dialog = page.getByRole('dialog', { name: 'Display', exact: true });
  await dialog.getByRole('radio', { name: theme === 'light' ? 'Light' : 'Dark', exact: true }).click();
  await dialog.getByRole('radio', { name: shape === 'square' ? 'Gentle' : shape === 'sharp' ? 'Sharp' : 'Soft', exact: true }).click();
  await page.keyboard.press('Escape');
}
const sidebar = JSON.stringify({ version: 1, knowledge: true, placements: { today: 'main', inbox: 'main', tickets: 'main', notes: 'main', library: 'main', agents: 'main' }, order: ['today', 'agents', 'inbox', 'tickets', 'notes', 'library'] });
const initial = {
  'master-board.theme': 'dark', 'master-board:shape': 'soft', 'master-board:sidebar:v1': sidebar,
  'master-board:today:view': 'agenda', 'master-board:inbox-view': 'list', 'master-board.work.density': 'compact',
  'master-board:library:display': JSON.stringify({ columns: ['kind'], mode: 'table' }),
  'master-board:notes-display': JSON.stringify({ width: 'narrow', list: 'titles' }),
};
const contextA = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
const contextB = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
const a = await contextA.newPage(), b = await contextB.newPage();
a.setDefaultTimeout(10_000); b.setDefaultTimeout(10_000);
await seed(a, initial);
await seed(b, { 'master-board.theme': 'light', 'master-board:shape': 'sharp', 'master-board:today:view': 'list' });
try {
  if (!before) {
    const observer = await browser.newContext();
    const page = await observer.newPage(); await seed(page, { 'master-board.theme': 'light' });
    let posts = 0;
    page.on('request', request => { if (request.method() === 'POST' && request.url().includes('/api/display-preferences')) posts++; });
    await open(page, '/?observer=1');
    same(values(), null, 'an observer cannot perform the first import');
    same(posts, 0, 'observer bootstrap sends no preference mutation');
    await observer.close();
  }
  await open(a);
  if (before) await open(b);
  else {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await b.route('**/api/display-preferences', async route => { await held; await route.continue(); });
    const loading = b.goto(bench.base);
    await b.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.documentElement.dataset.shape === 'sharp');
    check(await b.locator('#root').evaluate(root => root.childElementCount === 0), 'inline theme and shape cache paint while server preferences are loading');
    release(); await loading; await b.locator('.today-zones__header').waitFor(); await b.unroute('**/api/display-preferences');
  }
  if (before) {
    same(await a.locator('html').getAttribute('data-theme'), 'dark', 'base browser A keeps its dark cache');
    same(await b.locator('html').getAttribute('data-theme'), 'light', 'base browser B disagrees on the theme');
    same(await a.locator('html').getAttribute('data-shape'), 'soft', 'base browser A keeps soft corners');
    same(await b.locator('html').getAttribute('data-shape'), 'sharp', 'base browser B disagrees on the shape');
  } else {
    same(await b.locator('html').getAttribute('data-theme'), 'dark', 'server theme wins over browser B cache');
    same(await b.locator('html').getAttribute('data-shape'), 'soft', 'server shape wins over browser B cache');
    check(await b.locator('.today-layout--agenda').count(), 'Today layout migrates across contexts');
    same(await a.locator('[data-nav-zone="main"] [data-nav-page]').evaluateAll(items => items.map(item => item.getAttribute('data-nav-page'))),
      await b.locator('[data-nav-zone="main"] [data-nav-page]').evaluateAll(items => items.map(item => item.getAttribute('data-nav-page'))), 'sidebar order and placements migrate');
    same(values()?.['master-board:sidebar:v1'], sidebar, 'first legacy sidebar is retained');
    await open(b, '/inbox'); same(await b.locator('.inbox-workspace').getAttribute('data-view'), 'list', 'Inbox layout migrates');
    await open(b, '/tickets'); check(await b.locator('.work-page--compact').count(), 'Work density migrates');
    await open(b, '/library'); await libraryDisplay(b);
    same(await b.getByRole('dialog', { name: 'Library display' }).getByRole('checkbox', { name: 'Project', exact: true }).isChecked(), false, 'Library columns migrate');
    await b.keyboard.press('Escape');
    await open(b, '/notes'); await b.locator('.notes-width--narrow.notes-list--titles').waitFor(); checks++;

    await open(a); await display(a, 'light', 'sharp');
    // #478 part 2: the Today switch is « List / Agenda » (« Two panes » left).
    await a.getByRole('radio', { name: 'List', exact: true }).click();
    await wait(() => values()?.['master-board:today:view'] === 'list' && values()?.['master-board.theme'] === 'light' && values()?.['master-board:shape'] === 'sharp', 'display controls save shared theme, shape and Today view');
    await a.locator('[data-nav-page="agents"]').click({ button: 'right' });
    await a.getByRole('menuitem', { name: 'Move down', exact: true }).click();
    await a.getByRole('button', { name: 'More', exact: true }).click();
    await a.locator('[data-nav-page="threads"]').click({ button: 'right' });
    await a.getByRole('menuitem', { name: 'Keep in sidebar', exact: true }).click();
    await wait(() => JSON.parse(values()?.['master-board:sidebar:v1'] ?? '{}').placements?.threads === 'main', 'pinning a place is saved');
    await a.getByRole('button', { name: 'More', exact: true }).click();
    await b.reload(); await b.locator('.notes-width--narrow').waitFor();
    same(await b.locator('html').getAttribute('data-theme'), 'light', 'browser refresh reads the changed server theme');
    same(await b.locator('html').getAttribute('data-shape'), 'sharp', 'browser refresh reads the changed server shape');
    await open(b);
    same(await b.locator('html').getAttribute('data-theme'), 'light', 'next load reads the changed theme');
    same(await b.locator('html').getAttribute('data-shape'), 'sharp', 'next load reads the changed shape');
    check(await b.locator('.today-layout--list').count(), 'next load reads the changed Today layout');
    same(await b.locator('[data-nav-zone="main"] [data-nav-page]').evaluateAll(items => items.map(item => item.getAttribute('data-nav-page'))),
      await a.locator('[data-nav-zone="main"] [data-nav-page]').evaluateAll(items => items.map(item => item.getAttribute('data-nav-page'))), 'changed sidebar order and pinned places match');

    await open(a, '/inbox'); await a.getByRole('radio', { name: 'One card', exact: true }).click();
    await wait(() => values()?.['master-board:inbox-view'] === 'card', 'Inbox control saves');
    await open(b, '/inbox'); same(await b.locator('.inbox-workspace').getAttribute('data-view'), 'card', 'Inbox follows the next load');
    await open(a, '/tickets'); await a.getByRole('button', { name: 'Work display', exact: true }).click();
    await a.getByRole('menuitemcheckbox', { name: 'Compact cards', exact: true }).click();
    await wait(() => values()?.['master-board.work.density'] === 'comfortable', 'Work control saves');
    await open(b, '/tickets'); check(await b.locator('.work-page--comfortable').count(), 'Work follows the next load');
    await open(a, '/library'); await libraryDisplay(a);
    await a.getByRole('button', { name: 'Project and Origin', exact: true }).click(); await a.keyboard.press('Escape');
    await wait(() => JSON.parse(values()?.['master-board:library:display'] ?? '{}').columns?.includes('project'), 'Library control saves');
    await open(b, '/library'); await libraryDisplay(b);
    check(await b.getByRole('dialog', { name: 'Library display' }).getByRole('checkbox', { name: 'Project', exact: true }).isChecked(), 'Library follows the next load'); await b.keyboard.press('Escape');
    await open(a, '/notes'); await a.getByRole('button', { name: 'Notes display', exact: true }).first().click();
    await a.getByRole('radio', { name: 'Medium', exact: true }).click(); await a.keyboard.press('Escape');
    await wait(() => JSON.parse(values()?.['master-board:notes-display'] ?? '{}').width === 'medium', 'Notes control saves');
    await open(b, '/notes'); await b.locator('.notes-width--medium').waitFor(); checks++;

    const saved = values();
    const observer = await browser.newContext(); const page = await observer.newPage();
    await seed(page, { 'master-board.theme': 'dark' }); let posts = 0;
    page.on('request', request => { if (request.method() === 'POST' && request.url().includes('/api/display-preferences')) posts++; });
    await open(page, '/library?observer=1'); await display(page, 'dark', 'soft');
    await page.waitForTimeout(100); same(values(), saved, 'observer controls cannot change shared settings'); same(posts, 0, 'observer page effects and controls send no preference writes');
    await observer.close();
    const blocked = await browser.newContext(); const noStorage = await blocked.newPage();
    await noStorage.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw Error('Synthetic blocked storage'); } }));
    await open(noStorage); same(await noStorage.locator('html').getAttribute('data-theme'), 'light', 'server wins even with blocked localStorage');
    same(await noStorage.locator('html').getAttribute('data-shape'), 'sharp', 'shape works with blocked localStorage'); await blocked.close();
    // No settings update starts a navigation or a reload.
    await open(b); let documents = 0;
    b.on('request', request => { if (request.isNavigationRequest() && request.frame() === b.mainFrame()) documents++; });
    await display(b, 'light', 'soft'); await b.waitForTimeout(300); same(documents, 0, 'saving settings never reloads');
  }
  // Before/after screenshots of every affected page, with synthetic data only.
  const pages = [['today', '/', '.today-zones'], ['inbox', '/inbox', '.inbox-workspace'], ['work', '/tickets', '.work-page'], ['library', '/library', '.alibrary'], ['notes', '/notes', '.notes-app']] as const;
  for (const width of [1440, 390]) for (const theme of ['dark', 'light'] as const) {
    await a.setViewportSize({ width, height: 1000 });
    await open(a); await display(a, theme, theme === 'dark' ? 'soft' : 'sharp');
    for (const [name, path, selector] of pages) {
      await open(a, path); await a.locator(selector).first().waitFor();
      await a.screenshot({ path: join(shots, `${name}-${width}-${theme}.png`), fullPage: true });
    }
  }
  if (!before) {
    await b.route('**/api/live', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: build\ndata: synthetic-new-display-build\n\n' }));
    let documents = 0;
    b.on('request', request => { if (request.isNavigationRequest() && request.frame() === b.mainFrame()) documents++; });
    await open(b); await b.locator('[data-build-notice]').waitFor();
    await b.waitForTimeout(400); same(documents, 1, 'old build asks for reload without automatically reloading');
    for (const width of [1440, 390]) for (const theme of ['dark', 'light'] as const) {
      await b.setViewportSize({ width, height: 1000 }); await display(b, theme, 'square');
      await b.screenshot({ path: join(shots, `reload-notice-${width}-${theme}.png`), fullPage: true });
    }
    const count = documents;
    await b.locator('[data-build-notice]').getByRole('button', { name: 'Reload', exact: true }).click();
    await b.waitForTimeout(600); same(documents, count + 1, 'explicit Reload loads one document with no loop');
    await b.locator('[data-build-notice]').waitFor();
    check(await b.locator('.today-zones').count(), 'new build prompt keeps the app usable');
  }
  same(errors, [], 'no browser page errors');
  writeFileSync(join(shots, 'result.json'), JSON.stringify({ before, checks, screenshots: before ? 20 : 24, contexts: 2, errors, base: '8aedb89', values: values() }, null, 2));
  console.log(`PASS display sync ${before ? 'before' : 'after'}: ${checks} checks, ${before ? 20 : 24} screenshots.`);
} catch (error) {
  await a.screenshot({ path: join(shots, 'failure-a.png'), fullPage: true }).catch(() => undefined);
  console.error('Browser errors:', errors);
  throw error;
} finally { await browser.close(); await bench.stop(); }
