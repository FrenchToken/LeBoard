import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { DisplayValues } from '../../shared/display-preferences';

// Work Board, area Business: every to-do an area chip counts has a tile. To-dos without a status wait in Backlog,
// a private task collapses into "1 private", a drag moves a to-do through the real to-do API.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-board-todos.ts --no-write -- --out <directory>
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
if (outAt < 0 || !process.argv[outAt + 1] || process.argv[outAt + 1].startsWith('--')) throw Error('Pass --out <capture-directory>.');
const out = resolve(process.argv[outAt + 1]);
const before = process.argv.includes('--before');
const prefix = before ? 'before' : 'after';
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831');
const now = new Date().toISOString();
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [], statuses: [], fetchedAt: now, stale: false,
});
const store = bench.service.store;
// The live shape: own to-dos in local projects (no status), the area comes from the project.
const client = store.workProjects.create('Sample client launch');
const garden = store.workProjects.create('Sample garden follow-up');
const home2 = store.workProjects.create('Sample home');
store.workProjects.setArea(client.id, 'business');
store.workProjects.setArea(garden.id, 'business');
store.workProjects.setArea(home2.id, 'personal');
const todo = (title: string, projectId: string | null) =>
  bench.service.workBoard.write({ action: 'create', requestId: randomUUID(), title, due: null, projectId }, bench.service.notes);
const business = [
  ...['Send the sample offer', 'Check the sample invoice', 'Book the sample call', 'Draft the sample summary', 'Prepare the sample deck'].map(t => todo(t, client.id)),
  ...['Read the sample contract', 'Sign the sample letter'].map(t => todo(t, garden.id)),
];
for (const t of ['Water the sample plants', 'Fix the sample shelf']) todo(t, home2.id);
const doneTask = store.createTask('Choose the sample gardener', '', { localProjectId: garden.id });
store.updateTask(doneTask.id, { status: 'Done' });
// The server never sends a private to-do; a private local task reaches the page and must stay masked.
const privateTask = store.createTask("Sample zephyr notes", '', { localProjectId: client.id });
store.updateTask(privateTask.id, { status: 'To do' });

const captures: string[] = [];
const findings: Record<string, unknown> = { startedAt: now, output: out, captures, result: 'running' };
const checkpoint = () => writeFileSync(join(out, `${prefix}-findings.json`), JSON.stringify(findings, null, 2));
checkpoint();
async function capture(page: Page, name: string, fullPage = true) {
  const file = join(out, `${prefix}-${name}.png`);
  await page.screenshot({ path: file, fullPage });
  captures.push(file); checkpoint();
  console.log(`Capture saved: ${file}`);
}
const errors: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
/** Since #291 the areas live in Filter → Area. Picks one area; returns its Filter line (name and count). */
async function pickArea(page: Page, value: string) {
  await page.locator('[data-control="filter"]:visible').click();
  await page.locator('[data-filter-key="area"]').click();
  const line = (await page.locator(`[data-filter-value="${value}"]`).innerText()).replace(/\s+/g, ' ').trim();
  await page.locator(`[data-filter-value="${value}"]`).click();
  await page.keyboard.press('Escape');
  await page.locator('[data-filter-chip="area"]').waitFor();
  return line;
}
let areaLine = '';
async function open(theme: 'dark' | 'light', observer = false, reveal = false) {
  bench.resetDisplay({ 'master-board.theme': theme, 'master-board:shape': 'square' } satisfies DisplayValues);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: theme });
  await context.addInitScript('window.__name = (f) => f');
  // #291 made project lanes the default of All projects; these checks read the plain columns.
  await context.addInitScript(() => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.work.lanes.v1', 'flat'); });
  // #478: nothing stored now shows his private items; not revealed = his stored Hide.
  await context.addInitScript(show => localStorage.setItem('mb.showPrivate', show ? '1' : '0'), !!reveal);
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12_000);
  await page.goto(bench.base + '/tickets?vue=board' + (observer ? '&observer=1' : ''));
  await page.locator('.wp-col').first().waitFor();
  areaLine = await pickArea(page, 'business');
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  await page.waitForTimeout(500);
  return page;
}
const lane = (page: Page, name: string) => page.locator(`[data-work-column="${name}"]`);
const tile = (page: Page, id: string) => page.locator(`[data-todo="${id}"]`);
const state = (id: string) => bench.service.workBoard.list().find(row => row.id === id)!.state;

try {
  for (const theme of ['light', 'dark'] as const) {
    findings.stage = `board-${theme}`;
    const page = await open(theme);
    await capture(page, `business-1440-${theme}`);
    if (before) { await page.context().close(); continue; }
    const seen = await page.evaluate(() => ({
      tiles: [...document.querySelectorAll<HTMLElement>('.wp-board [data-todo]')].map(el => el.closest<HTMLElement>('[data-work-column]')!.dataset.workColumn),
      privateRows: [...document.querySelectorAll('.wp-board .private-group')].map(el => el.textContent),
      fold: document.querySelector('.wp-board > [data-fold="done"]')?.textContent,
      empty: document.querySelector('.work-empty')?.textContent ?? null,
    }));
    findings[`board-${theme}`] = seen;
    // 7 to-do tiles + 1 private row = the 8 the chip counts. To-dos without a status wait in Backlog.
    assert.match(areaLine, /Business\s*8/);
    assert.equal(seen.tiles.length, 7, 'seven to-do tiles');
    assert.ok(seen.tiles.every(column => column === 'backlog'), 'to-dos without a status wait in Backlog');
    assert.equal(seen.privateRows.length, 1);
    assert.match(seen.privateRows[0]!, /1/);
    assert.equal(await lane(page, 'todo').locator('.private-group').count(), 1, 'the private task is one masked row in To do');
    assert.equal(await page.locator(`[data-ticket="${privateTask.id}"]`).count(), 0, 'the private task never enters the DOM');
    assert.match(seen.fold!, /Done\s*1/);
    assert.equal(seen.empty, null, 'no "No work" note under a full board');
    assert.match(await lane(page, 'backlog').locator('.wp-col__h').innerText(), /7/);
    await page.context().close();
  }
  if (!before) {
    // The owner reveals private rows: the private task shows as a tile in To do.
    findings.stage = 'reveal';
    const shown = await open('light', false, true);
    await lane(shown, 'todo').locator(`[data-ticket="${privateTask.id}"]`).waitFor();
    assert.equal(await lane(shown, 'backlog').locator('[data-todo]').count(), 7);
    await capture(shown, 'business-1440-revealed', false);
    await shown.context().close();

    // Drag a to-do to In progress: it saves through the to-do API and stays after a reload.
    findings.stage = 'drag';
    const page = await open('light');
    const moving = business[0];
    const drag = async (to: string, wait: boolean) => {
      // A person presses once the cards stop moving: during a view transition the page ignores the pointer.
      await page.waitForFunction(() => !document.documentElement.matches(':active-view-transition'));
      const a = (await tile(page, moving.id).locator('.work-card__title').boundingBox())!, b = (await lane(page, to).boundingBox())!;
      await page.mouse.move(a.x + 30, a.y + 10); await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
      // Rest over the target as a person does: the column shows its drop slot, then a last move confirms the drop.
      await page.mouse.move(b.x + b.width / 2 + 1, b.y + b.height / 2 + 1);
      await page.waitForTimeout(200);
      await page.mouse.move(b.x + b.width / 2 + 2, b.y + b.height / 2 + 2);
      await page.waitForTimeout(150);
      if (!wait) return;
      const [response] = await Promise.all([page.waitForResponse(r => r.url().includes('/api/work-board/todos') && r.request().method() === 'POST'), page.mouse.up()]);
      assert.equal(response.status(), 200);
    };
    // To validate refuses a to-do with a reason, and nothing is written.
    await drag('review', false);
    assert.match(await lane(page, 'review').locator('.work-lane__reason').innerText(), /Backlog, In progress or Finished/);
    await capture(page, 'drag-refused-1440', false);
    await page.mouse.up(); await page.waitForTimeout(300);
    assert.equal(state(moving.id), 'todo');
    await drag('active', true);
    await lane(page, 'active').locator(`[data-todo="${moving.id}"]`).waitFor();
    assert.equal(state(moving.id), 'in-progress');
    await page.reload(); await page.locator('.wp-col').first().waitFor(); await pickArea(page, 'business');
    await lane(page, 'active').locator(`[data-todo="${moving.id}"]`).waitFor();
    await capture(page, 'moved-1440', false);
    // Back to Backlog, then Finished: the fold counts it.
    await drag('backlog', true);
    await lane(page, 'backlog').locator(`[data-todo="${moving.id}"]`).waitFor();
    assert.equal(state(moving.id), 'todo');
    await page.waitForTimeout(700);
    await page.waitForTimeout(700);
    await page.locator('[data-fold="done"]').click();
    await lane(page, 'done').waitFor();
    await page.waitForTimeout(600); // let the fold's view transition end before the next press
    await drag('done', true);
    await lane(page, 'done').locator(`[data-todo="${moving.id}"]`).waitFor();
    assert.equal(state(moving.id), 'done');
    assert.match(await lane(page, 'done').locator('.wp-col__h').innerText(), /Done\s*2/);
    findings.dragSaved = true;
    await page.context().close();

    // Observer: the tiles show, read-only; the private to-do stays one masked row.
    findings.stage = 'observer';
    const watch = await open('dark', true);
    assert.equal(await watch.locator('.work-card[draggable="true"]').count(), 0);
    assert.equal(await watch.locator('.wp-board [data-todo]').count(), 6);
    assert.equal(await watch.locator('.wp-board .private-group').count(), 1);
    assert.equal(await watch.locator('.wp-board .private-group button').count(), 0, 'an observer cannot reveal');
    await capture(watch, 'observer-1440-dark', false);
    await watch.context().close();
  }
  assert.deepEqual(errors, []);
  findings.result = before ? 'before captures saved' : 'pass';
} catch (error) {
  findings.result = 'failed'; findings.error = String(error);
  const page = browser.contexts().flatMap(context => context.pages()).at(-1);
  if (page && !page.isClosed()) await capture(page, 'failure').catch(() => undefined);
  throw error;
} finally {
  checkpoint();
  console.log(JSON.stringify(findings, null, 2));
  await browser.close(); await bench.stop();
}
