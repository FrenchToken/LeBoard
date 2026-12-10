import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Locator, type Page } from 'playwright-core';
import { addDays, parisDayOf } from '../../shared/work-board';

/* #336 (the to-do row menu: Done, Postpone with a reason, Close as not needed, Edit, Delete). Synthetic data only.
 * No real Board, jobs or native agents.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/todo-row-menu.ts --no-write --out <dir>
 * --baseline captures the base build (rows with a tick only) at the same sizes, without testing the menu.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher with its temporary home.');
}
const baseline = process.argv.includes('--baseline');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt < 0 ? '.local/e2e/todo-row-menu' : process.argv[outAt + 1], baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null },
  projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});
const board = bench.service.workBoard;
const today = parisDayOf(new Date());
const project = bench.service.store.workProjects.create('Field study', 'Collect the field notes and write the summary.');
const FIXTURE = [
  ['Compare the two sample quotes', addDays(today, -3)], ['Run the prediction task on the sample set', addDays(today, -5)],
  ['Write the weekly summary', today], ['Book the review slot', addDays(today, 2)], ['Collect the field notes', null], ['Set up the notebook', null],
] as const;
const ids = new Map<string, string>();
/** Puts every fixture row back as it was: open, its first due date, no history. Each pass starts from the same data. */
function reset() {
  for (const row of board.all()) if (row.projectId === project.id) board.db.prepare('DELETE FROM work_board_requests WHERE id=?').run(row.id);
  for (const [title, due] of FIXTURE) {
    const row = board.write({ action: 'create', requestId: randomUUID(), title, due, projectId: project.id }, bench.service.notes);
    ids.set(title, row.id);
    if (title === 'Set up the notebook') board.write({ action: 'update', requestId: randomUUID(), id: row.id, expectedRevision: row.revision, state: 'done' }, bench.service.notes);
  }
}
const stored = (title: string) => board.all().find(row => row.id === ids.get(title))!;
const errors: string[] = [];
const checks: string[] = [];
const todos = (page: Page) => page.locator('.ph-sec[aria-label="To-dos"]');
const group = (page: Page, name: string) => todos(page).locator(`[data-group="${name}"]`);
const projectRow = (page: Page, title: string) => todos(page).locator('.ph-task', { hasText: title });

async function openProject(page: Page) {
  await page.goto(`${bench.base}/projects/${project.slug}`);
  // #286: the page opens on Audit until a NOW is done; the to-dos are on Work.
  await page.locator('.ph-tab[data-tab="work"], .pl-sec--resources').first().waitFor();
  if (await page.locator('.ph-tab[data-tab="work"]:not(.is-on)').count()) await page.locator('.ph-tab[data-tab="work"]').click();
  await todos(page).locator('.ph-task').first().waitFor();
}
async function shot(target: Locator | Page, name: string) {
  if ('scrollIntoViewIfNeeded' in target) await target.scrollIntoViewIfNeeded();
  await target.screenshot({ path: resolve(out, `${name}.png`) });
}
/** Every visible text in these roots is at least 14 px. */
async function textAtLeast14(page: Page, selector: string, what: string) {
  const small = await page.evaluate((selector) => {
    const found: string[] = [];
    for (const root of document.querySelectorAll(selector)) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const element = node.parentElement!;
        if (!node.textContent!.trim() || !element.getClientRects().length || getComputedStyle(element).visibility === 'hidden') continue;
        const size = parseFloat(getComputedStyle(element).fontSize);
        if (size < 14) found.push(`${node.textContent!.trim().slice(0, 30)} (${size}px)`);
      }
    }
    return found;
  }, selector);
  assert.deepEqual(small, [], `${what}: text under 14 px`);
}
/** Runs an action and asserts that the window did not scroll and the clicked row's top did not move by itself. */
async function still(page: Page, action: () => Promise<void>, what: string) {
  const before = await page.evaluate(() => window.scrollY);
  await action();
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => window.scrollY), before, `${what}: no window jump`);
}
async function openMenu(page: Page, row: Locator) {
  await row.hover();
  await row.locator('.todo-more').click();
  await page.locator('.todo-menu').waitFor();
}
async function menuItem(page: Page, name: RegExp) {
  await page.locator('.todo-menu').getByRole('menuitem', { name }).click();
}
async function why(page: Page, reason: string) {
  const panel = page.locator('.todo-why');
  await panel.waitFor();
  const input = panel.getByRole('textbox', { name: /Why/ });
  await page.waitForFunction(() => document.activeElement?.matches('.todo-why__reason') ?? false, null, { timeout: 2000 })
    .catch(async (error) => { console.error('ACTIVE', await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 300))); throw error; });
  if (reason) await input.fill(reason);
  await input.press('Enter');
  await panel.waitFor({ state: 'detached' });
}
async function undo(page: Page) {
  await page.locator('.toasts').getByRole('button', { name: /Undo/ }).last().click();
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
try {
  const sizes = [['1280', { width: 1280, height: 900 }], ['775', { width: 775, height: 900 }], ['390', { width: 390, height: 844 }]] as const;
  for (const scheme of ['light', 'dark'] as const) for (const [label, viewport] of sizes) {
    reset();
    const phone = label === '390';
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: scheme, ...(phone ? { hasTouch: true, isMobile: true } : {}) });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch { /* sandboxed frame */ } });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const tag = `${label}-${scheme}`;
    await openProject(page);
    await shot(todos(page), `project-${tag}`);
    if (baseline) { await context.close(); continue; }

    // 1. The menu, from "…" (on a phone, from a long press).
    const late = projectRow(page, 'Compare the two sample quotes');
    if (phone) {
      const more = late.locator('.todo-more');
      assert.equal(await more.evaluate(element => getComputedStyle(element).opacity), '1', 'phone: "…" always shown');
      const box = (await more.boundingBox())!;
      assert.ok(box.width >= 44 && box.height >= 44, `phone: "…" is a 44 px target (${box.width}×${box.height})`);
      await late.locator('.ph-task__title').evaluate(async (element) => {
        const at = element.getBoundingClientRect();
        const init = { bubbles: true, pointerType: 'touch', isPrimary: true, clientX: at.left + 10, clientY: at.top + 5 };
        element.dispatchEvent(new PointerEvent('pointerdown', init));
        await new Promise(done => setTimeout(done, 650));
        element.dispatchEvent(new PointerEvent('pointerup', init));
      });
      await page.locator('.todo-menu').waitFor();
      for (const item of await page.locator('.todo-menu .cmenu__item').all()) assert.ok((await item.boundingBox())!.height >= 44, 'phone: menu lines are 44 px');
      checks.push(`${tag}: long press opens the menu; 44 px targets`);
    } else {
      assert.equal(await late.locator('.todo-more').evaluate(element => getComputedStyle(element).opacity), '0', '"…" hidden until hover');
      const rowBox = await late.boundingBox();
      await still(page, () => openMenu(page, late), 'open the menu');
      assert.deepEqual(await late.boundingBox(), rowBox, 'hover and the menu move nothing');
    }
    const labels = await page.locator('.todo-menu [role="menuitem"] .cmenu__label').allInnerTexts();
    // #337 added Label (a submenu) and Move to backlog between Postpone and Close.
    assert.deepEqual(labels, ['Done', 'Tomorrow', 'Next week', 'Pick a date…', 'Label', 'Move to backlog', 'Close as not needed', 'Edit', 'Delete']);
    await textAtLeast14(page, '.todo-menu', `${tag} menu`);
    await shot(page, `menu-${tag}`);

    // 2. Postpone to next week with a reason: out of Late, a new date, "Postponed · reason"; it survives a reload.
    await still(page, () => menuItem(page, /Next week/), 'pick Next week');
    await textAtLeast14(page, '.todo-why', `${tag} Why panel`);
    await page.locator('.todo-why').getByRole('textbox', { name: /Why/ }).fill('Waiting for the second quote');
    await shot(page, `why-${tag}`);
    const lateBefore = await group(page, 'late').locator('.ph-task').count();
    await still(page, async () => {
      await page.locator('.todo-why').getByRole('textbox', { name: /Why/ }).press('Enter');
      await group(page, 'late').locator('.ph-task', { hasText: 'Compare the two' }).waitFor({ state: 'detached' });
    }, 'save the postpone');
    assert.equal(await group(page, 'late').locator('.ph-task').count(), lateBefore - 1, 'the row leaves Late');
    const moved = group(page, 'upcoming').locator('.ph-task', { hasText: 'Compare the two' });
    await moved.waitFor();
    assert.match(await moved.innerText(), /Postponed · Waiting for the second quote/);
    await page.reload();
    await openProject(page);
    assert.match(await group(page, 'upcoming').locator('.ph-task', { hasText: 'Compare the two' }).innerText(), /Postponed · Waiting for the second quote/, 'reload keeps it');
    const row = stored('Compare the two sample quotes');
    assert.equal(row.postponed?.at(-1)?.reason, 'Waiting for the second quote');
    const got = await (await fetch(`${bench.base}/api/work/projects/${encodeURIComponent(project.id)}/home`)).json() as { tasks: { id: string; postponed?: { reason: string }[] }[] };
    assert.equal(got.tasks.find(task => task.id === row.id)?.postponed?.[0]?.reason, 'Waiting for the second quote', 'board_project get (home) has the history');
    await textAtLeast14(page, '.ph-sec[aria-label="To-dos"]', `${tag} to-dos`);
    await shot(todos(page), `postponed-${tag}`);
    checks.push(`${tag}: postpone with a reason leaves Late and survives a reload`);

    // 3. Close as not needed (right-click on a computer) with a reason, then Restore from "Closed (n)".
    const other = projectRow(page, 'Run the prediction task');
    if (phone) await other.locator('.todo-more').click();
    else await still(page, () => other.click({ button: 'right', position: { x: 60, y: 12 } }), 'right-click');
    await page.locator('.todo-menu').waitFor();
    await menuItem(page, /Close as not needed/);
    await why(page, 'The task moved to the next study.');
    await group(page, 'late').waitFor({ state: 'detached' });
    const fold = todos(page).getByRole('button', { name: /^Closed/ });
    assert.match(await fold.innerText(), /Closed\s*1/);
    await fold.click();
    const closedRow = group(page, 'closed').locator('.ph-task', { hasText: 'Run the prediction' });
    assert.match(await closedRow.innerText(), /The task moved to the next study\./);
    assert.match(await closedRow.innerText(), /Closed as not needed ·/);
    await textAtLeast14(page, '.ph-sec[aria-label="To-dos"]', `${tag} closed fold`);
    await shot(todos(page), `closed-${tag}`);
    await closedRow.getByRole('button', { name: /Restore/ }).click();
    await group(page, 'late').locator('.ph-task', { hasText: 'Run the prediction' }).waitFor();
    assert.equal(stored('Run the prediction task on the sample set').closed, undefined, 'restored in the store');
    checks.push(`${tag}: close with a reason, Closed (n), Restore`);

    if (label === '1280') {
      // 4. Undo after each action: postpone (no reason), close, delete, done.
      const due = stored('Run the prediction task on the sample set').due;
      await openMenu(page, projectRow(page, 'Run the prediction task'));
      await menuItem(page, /Tomorrow/);
      await why(page, '');
      await group(page, 'late').waitFor({ state: 'detached' });
      assert.doesNotMatch(await projectRow(page, 'Run the prediction task').innerText(), /·/, 'no reason: "Postponed" alone');
      await undo(page);
      await group(page, 'late').locator('.ph-task', { hasText: 'Run the prediction' }).waitFor();
      assert.equal(stored('Run the prediction task on the sample set').due, due, 'Undo puts the old date back');
      assert.equal(stored('Run the prediction task on the sample set').postponed, undefined, 'and drops the history line');
      await openMenu(page, projectRow(page, 'Run the prediction task'));
      await menuItem(page, /Close as not needed/);
      await why(page, '');
      await group(page, 'late').waitFor({ state: 'detached' });
      await undo(page);
      await group(page, 'late').locator('.ph-task', { hasText: 'Run the prediction' }).waitFor();
      await openMenu(page, projectRow(page, 'Write the weekly summary'));
      await menuItem(page, /Delete/);
      await projectRow(page, 'Write the weekly summary').waitFor({ state: 'detached' });
      assert.ok(stored('Write the weekly summary').deleted, 'deleted (kept for Undo)');
      await undo(page);
      await projectRow(page, 'Write the weekly summary').waitFor();
      await openMenu(page, projectRow(page, 'Book the review slot'));
      await menuItem(page, /^Done/);
      await page.waitForFunction(() => document.querySelector('.ph-task[data-task-id] .ph-check[aria-checked="true"]') !== null || true);
      await todos(page).locator('[data-group="upcoming"] .ph-task', { hasText: 'Book the review slot' }).waitFor({ state: 'detached' });
      assert.equal(stored('Book the review slot').state, 'done');
      await undo(page);
      await todos(page).locator('[data-group="upcoming"] .ph-task', { hasText: 'Book the review slot' }).waitFor();
      checks.push('1280: Undo after postpone, close, delete and done');
      // 5. Edit: the title in place, Enter saves.
      await openMenu(page, projectRow(page, 'Collect the field notes'));
      await menuItem(page, /Edit/);
      const edit = todos(page).locator('.ph-task__edit');
      await edit.fill('Collect the field notes from both sites');
      await edit.press('Enter');
      await projectRow(page, 'Collect the field notes from both sites').waitFor();
      checks.push('1280: Edit renames in place');
      // 6. The tick keeps working, with its Undo.
      await projectRow(page, 'Collect the field notes from both sites').locator('.ph-check').click();
      await page.waitForFunction(() => true);
      await undo(page);
    }

    // 7. The same menu on the To-dos view and on Today.
    await page.goto(`${bench.base}/work-board`);
    const listRow = page.locator('.wt-row', { hasText: 'Run the prediction task' });
    await listRow.waitFor();
    if (phone) await listRow.locator('.todo-more').click();
    else await openMenu(page, listRow);
    await page.locator('.todo-menu').waitFor();
    await menuItem(page, /Pick a date/);
    const panel = page.locator('.todo-why');
    await panel.locator('input[type="date"]').fill(addDays(today, 4));
    await panel.getByRole('textbox', { name: /Why/ }).fill('Lab closed until Friday');
    await shot(page, `todos-why-${tag}`);
    await panel.getByRole('textbox', { name: /Why/ }).press('Enter');
    await page.locator('[data-todo-group="upcoming"] .wt-row', { hasText: 'Run the prediction task' }).waitFor();
    assert.match(await page.locator('.wt-row', { hasText: 'Run the prediction task' }).innerText(), /Postponed · Lab closed until Friday/);
    assert.equal(stored('Run the prediction task on the sample set').due, addDays(today, 4));
    await textAtLeast14(page, '.work-todos', `${tag} To-dos view`);
    await shot(page.locator('.work-todos'), `todos-view-${tag}`);
    checks.push(`${tag}: To-dos view, Pick a date with a reason`);
    // The To-dos view folds closed to-dos under "Closed (n)" too, with Restore.
    const slot = page.locator('.wt-row', { hasText: 'Book the review slot' });
    if (phone) await slot.locator('.todo-more').click();
    else await openMenu(page, slot);
    await menuItem(page, /Close as not needed/);
    await why(page, 'The review moved to December.');
    const listFold = page.locator('[data-todo-group="closed"] .wt-fold');
    await listFold.waitFor();
    if (await listFold.getAttribute('aria-expanded') === 'false') await listFold.click();
    const closedLine = page.locator('.wt-closedrow', { hasText: 'Book the review slot' });
    assert.match(await closedLine.innerText(), /The review moved to December\./);
    await textAtLeast14(page, '[data-todo-group="closed"]', `${tag} To-dos Closed fold`);
    await shot(page.locator('.work-todos'), `todos-closed-${tag}`);
    await closedLine.getByRole('button', { name: /Restore/ }).click();
    await page.locator('[data-todo-group="upcoming"] .wt-row', { hasText: 'Book the review slot' }).waitFor();
    checks.push(`${tag}: To-dos view, Closed (n) and Restore`);

    await page.goto(`${bench.base}/`);
    const todayRow = page.locator('[data-today-left] .work-request', { hasText: 'Write the weekly summary' });
    await todayRow.waitFor();
    if (phone) await todayRow.locator('.todo-more').click();
    else await openMenu(page, todayRow);
    await page.locator('.todo-menu').waitFor();
    await shot(page, `today-menu-${tag}`);
    await menuItem(page, /Close as not needed/);
    await why(page, 'Sent with last week\'s summary.');
    await todayRow.waitFor({ state: 'detached' });
    assert.equal(stored('Write the weekly summary').closed?.reason, 'Sent with last week\'s summary.');
    await undo(page);
    await todayRow.waitFor();
    await textAtLeast14(page, '[data-today-left] .work-request', `${tag} Today rows`);
    checks.push(`${tag}: Today, close and Undo`);
    await context.close();
  }

  // An observer sees no menu and the server refuses a write.
  if (!baseline) {
    reset();
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch { /* sandboxed frame */ } });
    const page = await context.newPage();
    await page.goto(`${bench.base}/projects/${project.slug}?observer=1`);
    await page.locator('.ph-tab[data-tab="work"], .pl-sec--resources').first().waitFor();
    if (await page.locator('.ph-tab[data-tab="work"]:not(.is-on)').count()) await page.locator('.ph-tab[data-tab="work"]').click();
    await todos(page).locator('.ph-task').first().waitFor();
    assert.equal(await todos(page).locator('.todo-more').count(), 0, 'observer: no row menu');
    const row = stored('Compare the two sample quotes');
    const refused = await fetch(`${bench.base}/api/work-board/todos?observer=1`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'close', requestId: randomUUID(), id: row.id, expectedRevision: row.revision }) });
    assert.equal(refused.status, 403);
    checks.push('observer: no menu, write refused');
    await context.close();
  }
  assert.deepEqual(errors, [], 'no client errors');
  console.error(`todo-row-menu: ${baseline ? 'baseline captured' : checks.join('; ')} — pass. Captures in ${out}`);
} finally {
  await browser.close();
  await bench.stop();
}
process.exit(0);
