import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { addDays, parisDateTime, parisDayOf } from '../../shared/work-board';

/* 15/11: a local project's own page, its real title in the owner's view, and a to-do due today at a time.
 * Synthetic data only, in the launcher's temporary HOME; no real Board, jobs or native agents.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/local-project-fixes.ts --no-write -- --out <dir>
 * --before captures the base build without the new assertions.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher with its temporary home.');
}
const before = process.argv.includes('--before');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt < 0 ? '.local/e2e/local-project-fixes' : process.argv[outAt + 1]);
const prefix = before ? 'before' : 'after';
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null },
  projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});

// "zephyr" is a built-in private word: the title, one to-do and the link titles carry it.
const TITLE = "zephyr garden plan";
const store = bench.service.store;
const today = parisDayOf(new Date());
const tonight = parisDateTime(`${today}T23:59`)!;
const project = store.workProjects.create(TITLE, 'Plan the spring beds and keep the seed orders in one place.');
const other = store.workProjects.create('Launch review', 'Prepare the launch checklist.');
const todo = (title: string, due: string | null) =>
  bench.service.workBoard.write({ action: 'create', requestId: randomUUID(), title, due, projectId: project.id }, bench.service.notes);
const timed = todo('Send the seed order', tonight);
const timedPrivate = todo("Send the zephyr seed order", tonight);
todo('Water the beds', today);
for (const [title, due] of [['Buy compost', addDays(today, 1)], ['Prune the roses', addDays(today, 3)], ['Fix the gate', addDays(today, 9)],
  ['Sort the seed tins', null], ['Read the soil guide', null]] as const) todo(title, due);
bench.service.workBoard.write({ action: 'create', requestId: randomUUID(), title: 'Check the launch notes', due: today, projectId: other.id }, bench.service.notes);
const files = join(home, 'files', 'garden');
mkdirSync(files, { recursive: true });
for (const name of ['beds.txt', 'seeds.txt', 'orders.txt']) {
  writeFileSync(join(files, name), 'Synthetic garden file');
  store.workProjects.addLink(project.id, { kind: 'file', ref: join(files, name) }, 'synthetic-writer');
}
for (const [i, title] of ['Seed catalogue', 'Soil guide', "zephyr supplier list"].entries()) {
  store.workProjects.addLink(project.id, { kind: 'url', ref: `https://example.org/garden/${i}`, title }, 'synthetic-writer');
}

const errors: string[] = [];
const checks: string[] = [];
const captures: string[] = [];
async function shot(page: Page, name: string) {
  const file = join(out, `${prefix}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  captures.push(file);
}
async function context(browser: Browser, observer: boolean) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
  // #291 made project lanes the default of All projects; these checks read the plain columns.
  await ctx.addInitScript(() => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.work.lanes.v1', 'flat'); try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* none */ } }); // #478: his stored Hide
  const page = await ctx.newPage();
  page.on('pageerror', error => errors.push(error.message));
  if (observer) await page.goto(`${bench.base}/?observer=1`);
  return page;
}
const picker = (page: Page) => page.locator('.wsq-projects');
/** The picker's value: since #291 the project switcher shows a dot, the name in bold, then the open count. */
const pickerValue = async (page: Page) => (await picker(page).locator('.wp-switch__name').innerText()).trim();
async function pickerEntries(page: Page) {
  await picker(page).click();
  const menu = page.getByRole('menu', { name: 'Project', exact: true });
  await menu.waitFor();
  const labels = await menu.getByRole('menuitemradio').allInnerTexts();
  return { menu, labels };
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
/**
 * #286, #312: the project page opens on Audit (a slim bar, no .ph-title) until a NOW is done; the title, the to-dos,
 * files and links are on Work. A build before #286 has no tabs.
 */
async function toWork(page: Page) {
  await page.locator('.ph-tabs .ph-tab[aria-selected="true"], .pl-sec--resources').first().waitFor();
  if (await page.locator('.ph-tab[data-tab="work"]:not(.is-on)').count()) await page.locator('.ph-tab[data-tab="work"]').click();
  await page.locator('.ph-title').waitFor();
}
try {
  // Owner view: the project page, its picker label and the picker list.
  bench.service.displayPreferences.write({ values: { 'master-board.theme': 'light' } });
  const page = await context(browser, false);
  await page.goto(`${bench.base}/projects/${project.slug}`);
  await toWork(page);
  await page.locator('.ph-task').first().waitFor();
  await shot(page, 'owner-home');
  assert.equal(new URL(page.url()).pathname, `/projects/${project.slug}`, 'the address stays the project page');
  assert.equal(await page.locator('.ph-title').innerText(), TITLE);
  // #365: his group shows five open rows; the rest are one click away under « + n more ». The same 8 are on the page.
  const more = page.locator('.ph-sec [data-fold="more"][aria-expanded="false"]');
  if (await more.count()) await more.click();
  assert.equal(await page.locator('.ph-task').count(), 8, 'all 8 to-dos');
  assert.equal(await page.getByRole('region', { name: 'Files', exact: true }).locator('.ph-item').count(), 3);
  assert.equal(await page.getByRole('region', { name: 'Links', exact: true }).locator('.ph-item').count(), 3);
  checks.push('/projects/<slug> opens the Home with 8 to-dos, 3 files and 3 links');
  const label = await pickerValue(page);
  if (!before) assert.equal(label, TITLE, 'the picker names his own project');
  const owner = await pickerEntries(page);
  await shot(page, 'owner-picker');
  if (!before) {
    assert.ok(owner.labels.some(text => text.startsWith(TITLE)), `the picker lists ${TITLE}: ${owner.labels.join(' | ')}`);
    assert.ok(!owner.labels.some(text => /Private/.test(text)), 'no placeholder in his own picker');
    checks.push('owner: the picker names the local project by its real title');
    // From another project's Home, choosing this project opens its Home, not a ticket board.
    await page.keyboard.press('Escape');
    await page.goto(`${bench.base}/projects/${other.slug}`);
    await toWork(page);
    await (await pickerEntries(page)).menu.getByRole('menuitemradio', { name: new RegExp(`^${TITLE}`) }).click();
    await page.waitForURL(url => url.pathname === `/projects/${project.slug}`);
    await toWork(page);
    await page.locator('.ph-title').getByText(TITLE).waitFor();
    checks.push('owner: the picker opens a local project Home from a Home');
  }
  await page.keyboard.press('Escape');

  // Owner view: Overview card and To-dos Today.
  await page.goto(`${bench.base}/tickets?vue=overview`);
  await page.locator('.work-overview').waitFor();
  await page.waitForTimeout(500);
  await shot(page, 'owner-overview');
  if (!before) {
    assert.equal(await page.locator('.work-project h2').filter({ hasText: TITLE }).count(), 1, 'the Overview card shows his project');
    checks.push('owner: the Overview card is not collapsed');
  }
  await page.goto(`${bench.base}/tickets?vue=todos`);
  const todayGroup = page.locator('[data-todo-group="today"]');
  await todayGroup.waitFor();
  await page.waitForTimeout(500);
  await shot(page, 'owner-todos');
  const todayRows = await todayGroup.locator('[data-request-id]').evaluateAll(rows => rows.map(row => row.getAttribute('data-request-id')));
  assert.ok(todayRows.includes(timed.id), 'a to-do due today at 23:59 is in Today');
  if (!before) {
    assert.match(await todayGroup.locator('.wl-private').innerText(), /1 private/, 'his private timed to-do is in Today, masked');
    assert.ok(!(await todayGroup.innerText()).includes("zephyr seed"), 'its title stays masked');
    checks.push('owner: Today lists the timed to-do and counts the private one, masked');
  }
  await page.context().close();

  // Observer: the same project stays masked.
  const watcher = await context(browser, true);
  // #441: an observer never receives a private project's slug (it is made of its title); it opens the project by its id.
  await watcher.goto(`${bench.base}/projects/${encodeURIComponent(project.id)}?observer=1`);
  await toWork(watcher);
  assert.equal(await pickerValue(watcher), 'Private conversation', 'an observer sees the placeholder');
  const observed = await pickerEntries(watcher);
  await shot(watcher, 'observer-picker');
  assert.ok(!observed.labels.some(text => text.includes(TITLE)), 'an observer never sees the title in the picker');
  await watcher.keyboard.press('Escape');
  await watcher.goto(`${bench.base}/tickets?vue=todos&observer=1`);
  await watcher.locator('[data-todo-group="today"]').waitFor();
  await watcher.waitForTimeout(500);
  assert.ok(!(await watcher.locator('.work-todos').innerText()).includes("zephyr seed"));
  const sent = await watcher.evaluate(async () => (await (await fetch('/api/work-board')).json()).rows.map((row: { id: string }) => row.id));
  assert.ok(!sent.includes(timedPrivate.id), 'the server never sends an observer the private to-do');
  await shot(watcher, 'observer-todos');
  checks.push('observer: picker, To-dos and the work-board answer keep the mask');
  await watcher.context().close();
  assert.deepEqual(errors, []);
  writeFileSync(join(out, `${prefix}-findings.json`), JSON.stringify({ result: 'pass', checks, captures }, null, 2));
  console.log(JSON.stringify({ result: 'pass', checks, captures }, null, 2));
} finally {
  await browser.close();
}
process.exit(0);
