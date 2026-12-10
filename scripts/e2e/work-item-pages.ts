import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { addDays, parisDayOf } from '../../shared/work-board';
import { GithubSource } from '../../server/github';
import { FakeGithub } from '../../tests/fake-github';

/* 15/11: a Work item and a local project are pages (approved mock-up "peek" and "project").
 * Synthetic data only, in the launcher's temporary HOME; GitHub is the fake from tests/fake-github.ts; no real Board,
 * jobs or native agents. Real clicks: open the peek from ?item=, rename inline, edit the body (a table and a list),
 * reload, previous and next, open as a full page, the local project page, the observer, the phone.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-item-pages.ts --no-write -- --out <dir>
 * --before captures the base build (the old sheet and project Home) without the new assertions.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher with its temporary home.');
}
const before = process.argv.includes('--before');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt < 0 ? '.local/e2e/work-item-pages' : process.argv[outAt + 1]);
const prefix = before ? 'before' : 'after';
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');

// GitHub: the stateful fake behind a real GithubSource. Three issues in one project, so previous and next have neighbours.
const gh = new FakeGithub('tester', 'example/sample');
const board = gh.project('Sample board');
const ISSUE_BODY = '## Problem\n\nCards are tall and empty.\n\n## Expected\n\n- Compact cards\n- The agent with its state\n';
const lanes = gh.issue(218, 'open', 'Board lanes: compact cards and the agent on each card', ISSUE_BODY);
const first = gh.issue(217, 'open', 'Short ids in the agent list');
const third = gh.issue(219, 'open', 'Install from Git with one command');
for (const issue of [first, lanes, third]) gh.member(board, issue, 'In progress');
const ghDir = join(home, 'github-fake');
mkdirSync(ghDir, { recursive: true });
const source = new GithubSource({ home: ghDir, dataDir: ghDir, demo: false, port: 1, config: { sessionRoots: [], github: { owner: gh.owner, repository: gh.repository, project: board.number } } } as never, gh.run);
const github = bench.service.github as unknown as Record<string, unknown>;
github.get = (refresh?: boolean) => source.get(refresh);
github.forView = (refresh?: boolean) => source.get(refresh);
// The base build (--before) has no editIssue.
const edit = (source as unknown as { editIssue?: (...args: unknown[]) => unknown }).editIssue;
if (edit) github.editIssue = edit.bind(source);
github.move = source.move.bind(source);
await source.get(true);
const keyOf = (number: number) => `${board.id}::github:I_${number}`;

// A local project whose old description holds a table: it becomes the page body without loss.
const DESCRIPTION = 'Read one technical book a month.\n\n| Week | Chapter |\n| --- | --- |\n| Nov 10 | Bandits |\n| Nov 17 | Markov decision processes |\n';
const store = bench.service.store;
const project = store.workProjects.create('Reading', DESCRIPTION);
const today = parisDayOf(new Date());
const todo = (title: string, due: string | null, projectId: string | null = project.id) =>
  bench.service.workBoard.write({ action: 'create', requestId: randomUUID(), title, due, projectId }, bench.service.notes);
todo('Read chapter 3 of the reinforcement learning book', addDays(today, 1));
todo('Plan the study blocks of the week', today);
const loose = todo('Book a dentist appointment', addDays(today, 4), null);
const task = store.createTask('Sort the photo backup folder', 'Old notes', { localProjectId: project.id, due: addDays(today, 2) });
const files = join(home, 'files');
mkdirSync(files, { recursive: true });
writeFileSync(join(files, 'chapter-2-notes.md'), 'Synthetic notes');
store.workProjects.addLink(project.id, { kind: 'file', ref: join(files, 'chapter-2-notes.md') }, 'synthetic-writer');
store.workProjects.addLink(project.id, { kind: 'url', ref: 'https://example.org/reading-list', title: 'Reading list' }, 'synthetic-writer');

const errors: string[] = [];
let current: Page | null = null;
const checks: string[] = [];
const captures: string[] = [];
async function shot(page: Page, name: string, fullPage = false) {
  const file = join(out, `${prefix}-${name}.png`);
  await page.screenshot({ path: file, fullPage });
  captures.push(file);
}
async function open(browser: Browser, { width = 1440, height = 1000, theme = 'light' as 'light' | 'dark', observer = false } = {}) {
  bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme, deviceScaleFactor: 1 });
  // #291 made project lanes the default of All projects; these checks read the plain columns.
  await ctx.addInitScript(() => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.work.lanes.v1', 'flat'); });
  const page = await ctx.newPage();
  current = page;
  page.on('pageerror', error => errors.push(error.message));
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: bench.base });
  if (observer) await page.goto(`${bench.base}/?observer=1`);
  return page;
}
const peek = (page: Page) => page.locator('aside.doc-peek');
const body = (page: Page) => page.locator('.doc-body').first();
/** #358: the body edits in place as rich text. Markdown arrives as a paste over the whole text, as he would paste it. */
async function pasteOver(page: Page, markdown: string) {
  await page.keyboard.press('Meta+a');
  await page.evaluate(value => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, markdown);
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  if (before) {
    // The base build: the ticket sheet and the old project Home, for the before captures.
    for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 390]] as const) {
      const page = await open(browser, { width, theme, height: width === 390 ? 844 : 1000 });
      await page.goto(`${bench.base}/tickets/${encodeURIComponent(`github:I_218`)}?membership=${board.id}&vue=board`);
      await page.waitForTimeout(1500);
      await shot(page, `sheet-${width}-${theme}`);
      await page.goto(`${bench.base}/projects/${project.slug}`);
      // #312: the page opens on Audit with a slim bar (.ph-bar__title); older builds show .ph-title.
      await page.locator('.ph-bar__title, .ph-title').first().waitFor();
      await page.waitForTimeout(500);
      await shot(page, `project-${width}-${theme}`, true);
      await page.context().close();
    }
  } else {
    // 1. The peek opens from ?item= over the board.
    const page = await open(browser);
    await page.goto(`${bench.base}/tickets?vue=board&item=${encodeURIComponent(keyOf(218))}`);
    await peek(page).waitFor();
    await peek(page).locator('.doc__title').getByText('Board lanes').waitFor();
    await body(page).locator('h1,h2,h3,h4').first().waitFor();
    const rows = await peek(page).locator('.doc-props dt').allInnerTexts();
    assert.deepEqual(rows, ['Project', 'State', 'Agent', 'Source', 'Area'], `properties: ${rows.join(', ')}`);
    assert.match(await peek(page).locator('[data-prop="source"]').innerText(), /GitHub #218\s+open · synced/);
    const box = (await peek(page).boundingBox())!;
    assert.ok(box.x > 600 && box.width < 900, `a right panel on a desktop: ${JSON.stringify(box)}`);
    await shot(page, 'peek-1440-light');
    checks.push('?item=<board key> opens the side peek with its title, properties and the GitHub body');

    // 1b. A click on a card opens the peek on the same view, never the old ticket sheet; a to-do card too.
    await page.goto(`${bench.base}/tickets?vue=board`);
    await page.locator(`[data-entry="${keyOf(218)}"] a[data-work-card]`).click();
    await page.waitForURL(url => url.pathname === '/tickets' && url.searchParams.get('item') === keyOf(218));
    await peek(page).waitFor();
    assert.equal(await page.locator('aside.sheet').count(), 0, 'no ticket sheet');
    await page.keyboard.press('Escape');
    await page.waitForURL(url => !url.searchParams.has('item'));
    await page.locator(`[data-todo="${loose.id}"] a[data-work-card]`).click();
    await page.waitForURL(url => url.searchParams.get('item') === `todo-row:${loose.id}`);
    await peek(page).locator('h1.doc__title').getByText('Book a dentist appointment').waitFor();
    await page.goto(`${bench.base}/tickets?vue=board&item=${encodeURIComponent(keyOf(218))}`);
    await peek(page).locator('h1.doc__title').waitFor();
    checks.push('a ticket card and a to-do card open the peek; the old sheet stays closed');

    // 2. Rename inline: the GitHub title changes through the fake.
    await peek(page).locator('.doc__title').click();
    const title = peek(page).getByRole('textbox', { name: 'Title' });
    await title.fill('Board lanes: compact cards with agents');
    await title.press('Enter');
    await peek(page).locator('h1.doc__title').getByText('Board lanes: compact cards with agents').waitFor();
    assert.equal(lanes.title, 'Board lanes: compact cards with agents', 'the issue title is written to GitHub');
    checks.push('inline rename writes the GitHub title and shows it');

    // 3. Edit the body: a table and a list, saved with ⌘↵, kept after a reload.
    const NEW_BODY = '## Acceptance checks\n\n| Check | State |\n| --- | --- |\n| A local task shows its agent | Open |\n| No sideways scroll at 390 px | Done |\n\n- First list item\n- Second list item\n';
    await body(page).click();
    const editor = peek(page).getByRole('textbox', { name: 'Page body', exact: true });
    await editor.waitFor();
    await pasteOver(page, NEW_BODY);
    await shot(page, 'peek-editing-1440-light');
    await editor.press('Meta+Enter');
    await body(page).locator('table').waitFor();
    assert.equal(lanes.body, NEW_BODY, 'the issue body is written to GitHub');
    await page.reload();
    await peek(page).waitFor();
    await body(page).locator('table').waitFor();
    assert.equal(await body(page).locator('tbody tr').count(), 2);
    assert.deepEqual(await body(page).locator('li').allInnerTexts(), ['First list item', 'Second list item']);
    checks.push('the body edit (a table and a list) is saved on GitHub and stays after a reload');

    // 4. A stale save: GitHub changed behind the open editor. His text stays; the saved text shows with "reload".
    await body(page).click();
    lanes.body = 'Changed on GitHub by someone else.';
    await editor.fill('My late text');
    await editor.press('Meta+Enter');
    await peek(page).getByText('Changed elsewhere').waitFor();
    assert.equal(await editor.innerText(), 'My late text', 'his text stays in the box');
    assert.equal(lanes.body, 'Changed on GitHub by someone else.', 'nothing was written');
    await shot(page, 'peek-stale-1440-light');
    await peek(page).getByRole('button', { name: 'reload', exact: true }).click();
    await body(page).getByText('Changed on GitHub by someone else.').waitFor();
    checks.push('a stale body save is refused, keeps his text and offers reload');

    // 5. Previous and next follow the card order on screen.
    const order = await page.locator('[data-entry]').evaluateAll(cards => cards.map(card => card.getAttribute('data-entry')!));
    const at = order.indexOf(keyOf(218));
    assert.ok(at >= 0, `the issue card is on the board: ${order.join(', ')}`);
    const step = at < order.length - 1 ? 1 : -1;
    const neighbour = order[at + step];
    await peek(page).getByRole('button', { name: step === 1 ? 'Next item' : 'Previous item' }).click();
    await page.waitForURL(url => url.searchParams.get('item') === neighbour);
    await page.waitForFunction(() => !document.querySelector('aside.doc-peek h1')?.textContent?.startsWith('Board lanes'));
    await peek(page).getByRole('button', { name: step === 1 ? 'Previous item' : 'Next item' }).click();
    await page.waitForURL(url => url.searchParams.get('item') === keyOf(218));
    for (let i = 0; i < 12 && !(await peek(page).getByRole('button', { name: 'Previous item' }).isDisabled()); i++) {
      const was = new URL(page.url()).searchParams.get('item');
      await peek(page).getByRole('button', { name: 'Previous item' }).click();
      await page.waitForURL(url => url.searchParams.get('item') !== was);
      await page.waitForTimeout(150);
    }
    const top = new URL(page.url()).searchParams.get('item')!;
    checks.push('previous and next move along the column order; the first item has no previous');

    // 6. Open as full page.
    await peek(page).getByRole('button', { name: 'Open as full page' }).click();
    await page.waitForURL(url => url.pathname === `/work/item/${encodeURIComponent(top)}`);
    await page.locator('.doc-page h1.doc__title').waitFor();
    assert.equal(await page.locator('aside.doc-peek').count(), 0);
    await shot(page, 'full-page-1440-light');
    checks.push('Open as full page opens /work/item/<key>');

    // 7. A local task and a to-do: their bodies live on the Board.
    await page.goto(`${bench.base}/tickets?vue=list&item=${encodeURIComponent(task.id)}`);
    await peek(page).locator('.doc__title').getByText('Sort the photo backup folder').waitFor();
    await body(page).click();
    await editor.waitFor();
    await pasteOver(page, '- [ ] Copy 2024\n- [ ] Copy 2025\n');
    await editor.press('Meta+Enter');
    await body(page).locator('li').first().waitFor();
    // #358: the rich editor keeps the old body's ending ("Old notes" had no final newline).
    assert.equal(store.tasks().find(t => t.id === task.id)!.body, '- [ ] Copy 2024\n- [ ] Copy 2025');
    await page.goto(`${bench.base}/tickets?vue=board&item=${encodeURIComponent(`todo-row:${loose.id}`)}`);
    await peek(page).locator('.doc__title').getByText('Book a dentist appointment').waitFor();
    assert.equal(await peek(page).locator('[data-prop="source"] dd').innerText(), 'To-do');
    await body(page).click();
    await editor.fill('Call before 10.');
    await editor.press('Meta+Enter');
    await body(page).getByText('Call before 10.').waitFor();
    assert.equal(bench.service.workItems.body(loose.id), 'Call before 10.');
    checks.push('a local task body and a to-do body save on the Board');
    await page.keyboard.press('Escape');
    await page.waitForURL(url => !url.searchParams.has('item'));
    checks.push('Esc closes the peek and removes ?item=');

    // 8. The local project page: the migrated body, To-dos, Files, Linked pages, Links, Agent activity; edit one line.
    await page.goto(`${bench.base}/projects/${project.slug}`);
    // #312: on Audit the project title is in the slim bar (.ph-bar__title); .ph-title is the Work tab's.
    await page.locator('.ph-bar__title').getByText('Reading').waitFor();
    // #381: the body (project notes) is on the Notes tab (#286: it was under Audit); the sections are on Work.
    await page.locator('.ph-tab[data-tab="notes"]').click();
    const projectBody = page.locator('.ph .doc-body');
    await projectBody.locator('table').waitFor();
    assert.equal(await projectBody.locator('tbody tr').count(), 2, 'the old description table is the body');
    // #358: a click at the end of the "Bandits" cell puts the caret there; he types and saves.
    const cell = projectBody.locator('td', { hasText: 'Bandits' });
    const cellBox = (await cell.boundingBox())!;
    await cell.click({ position: { x: cellBox.width - 6, y: cellBox.height / 2 } });
    const projectEditor = page.getByRole('textbox', { name: 'Page body', exact: true });
    await projectEditor.waitFor();
    await page.keyboard.type(' (done)');
    await projectEditor.press('Meta+Enter');
    await page.waitForFunction(() => document.querySelector('.ph .doc-body')?.textContent?.includes('Bandits (done)'));
    assert.match(store.workProjects.find(project.id)!.body, /Bandits \(done\)/);
    await page.locator('.ph-tab[data-tab="work"]').click();
    for (const name of ['To-dos', 'Files', 'Linked pages', 'Links', 'Agent activity'])
      assert.equal(await page.getByRole('region', { name, exact: true }).count(), 1, `section ${name}`);
    assert.equal(await page.getByRole('region', { name: 'To-dos', exact: true }).locator('.ph-task').count(), 3);
    await shot(page, 'project-1440-light', true);
    checks.push('the local project page shows its body, To-dos, Files, Links and Agent activity; one edited line is saved');
    await page.context().close();

    // 9. Dark and phone captures; the phone peek is full screen.
    const dark = await open(browser, { theme: 'dark' });
    await dark.goto(`${bench.base}/tickets?vue=board&item=${encodeURIComponent(keyOf(218))}`);
    await body(dark).locator('h1,h2,h3,h4,p').first().waitFor();
    await shot(dark, 'peek-1440-dark');
    await dark.goto(`${bench.base}/projects/${project.slug}`);
    await dark.locator('.ph-tab[data-tab="notes"]').click();
    await dark.locator('.ph .doc-body').waitFor();
    await dark.waitForTimeout(300);
    await shot(dark, 'project-1440-dark', true);
    await dark.context().close();
    const phone = await open(browser, { width: 390, height: 844 });
    await phone.goto(`${bench.base}/tickets?vue=board&item=${encodeURIComponent(keyOf(218))}`);
    await peek(phone).waitFor();
    await body(phone).locator('h1,h2,h3,h4,p').first().waitFor();
    const phoneBox = (await peek(phone).boundingBox())!;
    assert.deepEqual([phoneBox.x, phoneBox.width], [0, 390], 'the phone peek is full screen');
    assert.ok(await phone.evaluate(() => document.querySelector('aside.doc-peek')!.scrollWidth <= 390), 'no sideways scroll in the peek');
    await shot(phone, 'peek-390-light');
    await phone.goto(`${bench.base}/projects/${project.slug}`);
    await phone.locator('.ph-tab[data-tab="notes"]').click();
    await phone.locator('.ph .doc-body').waitFor();
    await phone.waitForTimeout(300);
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= 390), 'no sideways scroll on the project page');
    await shot(phone, 'project-390-light', true);
    checks.push('dark at 1440 and the phone at 390: the peek is full screen, nothing scrolls sideways');
    await phone.context().close();

    // 10. Observer: no edit control on the peek or on the project page, and nothing is written.
    const observer = await open(browser, { observer: true });
    await observer.goto(`${bench.base}/tickets?vue=board&observer=1&item=${encodeURIComponent(keyOf(218))}`);
    await peek(observer).waitFor();
    await body(observer).waitFor();
    assert.equal(await peek(observer).locator('.doc__title.is-editable, .doc-body[data-editable], .doc-sec__h .doc-icon, .doc-add').count(), 0, 'no edit control in the peek');
    await observer.goto(`${bench.base}/projects/${project.slug}?observer=1`);
    await observer.locator('.ph-tab[data-tab="notes"]').click();
    await observer.locator('.ph .doc-body').waitFor();
    assert.equal(await observer.locator('.ph .doc__title.is-editable, .ph .doc-body[data-editable], .ph-actions').count(), 0, 'no edit control on the project page');
    await shot(observer, 'observer-project-1440-light', true);
    checks.push('observer: the peek and the project page show no edit control');
    await observer.context().close();
  }
  assert.deepEqual(errors, [], 'no page error');
  writeFileSync(join(out, `${prefix}-findings.json`), JSON.stringify({ result: 'pass', checks, captures }, null, 2));
  console.log(JSON.stringify({ result: 'pass', checks, captures }, null, 2));
} catch (error) {
  // The screen at the failure, kept outside the repository with the other captures.
  await current?.screenshot({ path: join(out, `${prefix}-failure.png`), fullPage: true }).catch(() => undefined);
  console.error(JSON.stringify({ result: 'fail', checks, errors }, null, 2));
  throw error;
} finally {
  await browser.close();
}
process.exit(0);
