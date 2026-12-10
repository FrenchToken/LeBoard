import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { addDays, parisDayOf } from '../../shared/work-board';
import { GithubSource } from '../../server/github';
import { FakeGithub } from '../../tests/fake-github';

/* #364: close or finish a Work item from its peek and its full page. Synthetic data in the launcher's temporary HOME;
 * GitHub is the fake from tests/fake-github.ts (never a real issue). Real clicks: Close moves a ticket into Done through
 * the board's move path (the fake project item reads Done), its toast's Undo moves it back; Reopen; the State control;
 * a to-do's Done and Undo; Postpone and Close with a reason from the arrow; the button never moves on click.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-item-364.ts --no-write -- --out <dir>
 * --before: the base build, captures only.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher with its temporary home.');
}
const before = process.argv.includes('--before');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt < 0 ? '.local/e2e/work-item-364' : process.argv[outAt + 1]);
const prefix = before ? 'before' : 'after';
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');

const gh = new FakeGithub('tester', 'example/sample');
const board = gh.project('Sample board');
const issue = gh.issue(218, 'open', 'Board lanes: compact cards and the agent on each card', 'Cards are tall and empty.\n');
const other = gh.issue(219, 'open', 'Install from Git with one command', 'Synthetic.\n');
const spare = gh.issue(220, 'open', 'Sample idea we will not do', 'Synthetic.\n');
for (const item of [issue, other, spare]) gh.member(board, item, 'In progress');
const ghDir = join(home, 'github-fake');
mkdirSync(ghDir, { recursive: true });
const source = new GithubSource({ home: ghDir, dataDir: ghDir, demo: false, port: 1, config: { sessionRoots: [], github: { owner: gh.owner, repository: gh.repository, project: board.number } } } as never, gh.run);
const github = bench.service.github as unknown as Record<string, unknown>;
github.get = (refresh?: boolean) => source.get(refresh);
github.forView = (refresh?: boolean) => source.get(refresh);
const edit = (source as unknown as { editIssue?: (...args: unknown[]) => unknown }).editIssue;
if (edit) github.editIssue = edit.bind(source);
github.move = source.move.bind(source);
await source.get(true);
const keyOf = (number: number) => `${board.id}::github:I_${number}`;
const lane = (number: number) => {
  const item = board.items.find(row => row.content === `I_${number}`)!;
  return board.options.find(option => option.id === item.option)?.name ?? null;
};

const today = parisDayOf(new Date());
const todo = (title: string) => bench.service.workBoard.write({ action: 'create', requestId: randomUUID(), title, due: addDays(today, 1) }, bench.service.notes);
const call = todo('Call the sample venue');
const errand = todo('Buy the sample notebook');
const row = (id: string) => bench.service.workBoard.all().find(r => r.id === id)!;

const errors: string[] = [];
const checks: string[] = [];
const captures: string[] = [];
let current: Page | null = null;
async function open(browser: Browser, { width = 1440, theme = 'light' as 'light' | 'dark' } = {}) {
  bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const ctx = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 }, colorScheme: theme, deviceScaleFactor: 2 });
  await ctx.addInitScript(() => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.work.lanes.v1', 'flat'); });
  const page = await ctx.newPage();
  current = page;
  page.on('pageerror', error => errors.push(error.message));
  return page;
}
async function shot(page: Page, name: string, target?: string) {
  const file = join(out, `${prefix}-${name}.png`);
  if (target) await page.locator(target).first().screenshot({ path: file });
  else await page.screenshot({ path: file });
  captures.push(file);
}
const peek = (page: Page) => page.locator('aside.doc-peek');
const toast = (page: Page, text: RegExp) => page.locator('.toast').filter({ hasText: text }).first();

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  // Captures: the peek and the full page of a ticket, 1440 and 390 px, light and dark.
  for (const width of [1440, 390]) for (const theme of ['light', 'dark'] as const) {
    const page = await open(browser, { width, theme });
    await page.goto(`${bench.base}/tickets?vue=board&item=${encodeURIComponent(keyOf(218))}`);
    await peek(page).locator('h1.doc__title').waitFor();
    await page.waitForTimeout(600);
    await shot(page, `peek-${width}-${theme}`);
    await shot(page, `peek-bar-${width}-${theme}`, 'aside.doc-peek .doc-bar');
    await page.goto(`${bench.base}/work/item/${encodeURIComponent('github:I_218')}`);
    await page.locator('.doc-page h1.doc__title').waitFor();
    await page.waitForTimeout(600);
    await shot(page, `full-${width}-${theme}`);
    await shot(page, `full-bar-${width}-${theme}`, '.doc-page .doc-bar');
    await page.context().close();
  }

  if (!before) {
    const page = await open(browser);
    // 1. The peek: Close moves the ticket into Done through the board's move path; the button reads Reopen and stays put.
    await page.goto(`${bench.base}/tickets?vue=board&item=${encodeURIComponent(keyOf(218))}`);
    await peek(page).locator('h1.doc__title').waitFor();
    const button = peek(page).locator('.doc-bar button[data-item-close]');
    await button.waitFor();
    assert.equal(await button.getAttribute('aria-label'), 'Close ticket');
    const box = (await button.boundingBox())!;
    await button.click();
    await peek(page).locator('.doc-bar button[data-item-close="reopen"]').waitFor();
    const after = (await peek(page).locator('.doc-bar button[data-item-close]').boundingBox())!;
    assert.deepEqual([after.x, after.width], [box.x, box.width], 'Close and Reopen keep one place and one width');
    assert.equal(lane(218), 'Done', 'the fake GitHub project item is in Done');
    await peek(page).locator('[data-prop="state"]').getByText('Done').first().waitFor();
    // The board behind the peek: the card has left In progress at once.
    await page.waitForFunction(key => !document.querySelector(`[data-work-column="active"] [data-entry="${key}"]`), keyOf(218));
    await shot(page, 'peek-closed-1440-light');
    checks.push('peek: Close moves the ticket into Done (the fake project reads Done); the button reads Reopen at the same place and width');

    // 2. Undo in the toast moves it back.
    await toast(page, /#218 closed/).getByRole('button', { name: 'Undo' }).click();
    await peek(page).locator('.doc-bar button[data-item-close="close"]').waitFor();
    assert.equal(lane(218), 'In progress', 'Undo moves it back to In progress');
    checks.push('the toast has Undo; Undo moves the ticket back');

    // 3. The State control moves it between lanes.
    await peek(page).locator('[data-prop="state"] button').first().click();
    await page.getByRole('option', { name: 'To validate' }).or(page.getByRole('menuitemradio', { name: 'To validate' })).first().click();
    await peek(page).locator('[data-prop="state"]').getByText('To validate').first().waitFor();
    assert.equal(lane(218), 'To validate');
    checks.push('State is a control: picking a lane moves the ticket there');

    // 3b. The arrow: Close as not planned. The same move into Done, with the reason sent along; Reopen takes Close's place.
    const sent: Record<string, unknown>[] = [];
    page.on('request', request => { if (request.method() === 'POST' && request.url().includes('/status')) sent.push(JSON.parse(request.postData() ?? '{}')); });
    await page.goto(`${bench.base}/tickets?vue=board&item=${encodeURIComponent(keyOf(220))}`);
    await peek(page).locator('h1.doc__title').getByText('Sample idea').waitFor();
    const spareClose = peek(page).locator('.doc-bar button[data-item-close]');
    await spareClose.waitFor();
    const spareBox = (await spareClose.boundingBox())!;
    await peek(page).getByRole('button', { name: 'More ways to close' }).click();
    await shot(page, 'peek-close-menu-1440-light');
    await page.getByRole('menuitem', { name: 'Close as not planned' }).click();
    await peek(page).locator('.doc-bar button[data-item-close="reopen"]').waitFor();
    await toast(page, /#220 closed as not planned/).waitFor();
    assert.equal(lane(220), 'Done', 'the fake project item is in Done');
    assert.equal(sent.at(-1)?.closeReason, 'not_planned', 'the move carries the reason');
    const reopenBox = (await peek(page).locator('.doc-bar button[data-item-close]').boundingBox())!;
    assert.deepEqual([reopenBox.x, reopenBox.width], [spareBox.x, spareBox.width], 'Reopen sits where Close was');
    await toast(page, /#220 closed as not planned/).getByRole('button', { name: 'Undo' }).click();
    await peek(page).locator('.doc-bar button[data-item-close="close"]').waitFor();
    assert.equal(lane(220), 'In progress', 'Undo moves it back');
    assert.equal(sent.at(-1)?.closeReason, undefined, 'Undo sends no reason');
    checks.push('the Close arrow offers Close as not planned: the move into Done carries the reason; Reopen keeps the place; Undo moves it back');

    // 4. The full page: Close, then Reopen.
    await page.goto(`${bench.base}/work/item/${encodeURIComponent('github:I_219')}`);
    await page.locator('.doc-page .doc-bar button[data-item-close="close"]').click();
    await page.locator('.doc-page .doc-bar button[data-item-close="reopen"]').waitFor();
    assert.equal(lane(219), 'Done');
    await shot(page, 'full-closed-1440-light');
    await page.locator('.doc-page .doc-bar button[data-item-close="reopen"]').click();
    await page.locator('.doc-page .doc-bar button[data-item-close="close"]').waitFor();
    assert.equal(lane(219), 'To do', 'Reopen moves it to To do');
    checks.push('full page: Close moves the ticket into Done; Reopen moves it to To do');

    // 5. A to-do: Done ticks it, Undo unticks it.
    await page.goto(`${bench.base}/tickets?vue=board&item=${encodeURIComponent(`todo-row:${call.id}`)}`);
    await peek(page).locator('h1.doc__title').getByText('Call the sample venue').waitFor();
    await peek(page).locator('.doc-split button.doc-close').first().click();
    await toast(page, /Done/).waitFor();
    await page.waitForFunction(() => document.querySelector('.doc-split')?.getAttribute('data-item-close') === 'reopen');
    assert.equal(row(call.id).state, 'done');
    await shot(page, 'peek-todo-done-1440-light');
    await toast(page, /Done/).getByRole('button', { name: 'Undo' }).click();
    await page.waitForFunction(() => document.querySelector('.doc-split')?.getAttribute('data-item-close') === 'done');
    assert.equal(row(call.id).state, 'todo');
    checks.push('a to-do: Done ticks it; Undo unticks it');

    // 6. The arrow: Postpone with a reason, then Close with a reason, as in the to-do row menu.
    const arrow = peek(page).getByRole('button', { name: 'Postpone or close' });
    await arrow.click();
    await page.getByRole('menuitem', { name: /Next week/ }).click();
    await page.getByRole('textbox', { name: 'Why? (optional)' }).fill('Waiting for the sample quote');
    await shot(page, 'peek-todo-postpone-1440-light');
    await page.locator('.todo-why').getByRole('button', { name: 'Postpone' }).click();
    await toast(page, /Postponed to/).waitFor();
    assert.equal(row(call.id).postponed?.at(-1)?.reason, 'Waiting for the sample quote', 'postponed with its reason');
    await page.goto(`${bench.base}/tickets?vue=board&item=${encodeURIComponent(`todo-row:${errand.id}`)}`);
    await peek(page).locator('h1.doc__title').getByText('Buy the sample notebook').waitFor();
    await peek(page).getByRole('button', { name: 'Postpone or close' }).click();
    await page.getByRole('menuitem', { name: 'Close as not needed' }).click();
    await page.getByRole('textbox', { name: 'Why? (optional)' }).fill('Found one at home');
    await page.locator('.todo-why').getByRole('button', { name: 'Close as not needed' }).click();
    await toast(page, /Closed as not needed/).waitFor();
    assert.equal(row(errand.id).closed?.reason, 'Found one at home', 'closed with its reason');
    checks.push('the arrow opens the to-do row menu: Postpone and Close, each with an optional reason');
    await page.context().close();
  }
  assert.deepEqual(errors, [], 'no page error');
  writeFileSync(join(out, `${prefix}-findings.json`), JSON.stringify({ result: 'pass', checks, captures }, null, 2));
  console.log(JSON.stringify({ result: 'pass', checks, captures: captures.length }, null, 2));
} catch (error) {
  await current?.screenshot({ path: join(out, `${prefix}-failure.png`), fullPage: true }).catch(() => undefined);
  console.error(JSON.stringify({ result: 'fail', checks, errors }, null, 2));
  throw error;
} finally {
  await browser.close();
}
process.exit(0);
