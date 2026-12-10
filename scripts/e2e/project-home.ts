import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { addDays, parisDayOf } from '../../shared/work-board';

/* #193 (local project home). Synthetic data only. No real Board, jobs or native agents.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/project-home.ts --no-write --out <scratchpad>
 * --baseline captures the base build without testing the new controls.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher with its temporary home.');
}
const baseline = process.argv.includes('--baseline');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt < 0 ? '.local/e2e/project-home' : process.argv[outAt + 1], baseline ? 'before' : 'after');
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
const store = bench.service.store;
const today = parisDayOf(new Date());
const created = store.workProjects.create('Launch review', 'Prepare the launch checklist and collect the review notes.');
const empty = store.workProjects.create('Garden plan');
store.createTask('Book the room', '', { localProjectId: created.id, due: addDays(today, -2) });
for (const [title, due] of [
  ['Draft the agenda', today], ['Check the demo', addDays(today, 2)], ['Gather the feedback', null], ['Choose the date', null],
] as const) {
  const row = bench.service.workBoard.write({ action: 'create', requestId: randomUUID(), title, due, projectId: created.id }, bench.service.notes);
  if (title === 'Choose the date') bench.service.workBoard.write({ action: 'update', requestId: randomUUID(), id: row.id, expectedRevision: row.revision, state: 'done' }, bench.service.notes);
}
const source = { provider: 'claude' as const, sessionId: 'synthetic-project-writer', path: null };
for (const [id, title] of [['launch-checklist', 'Launch checklist'], ['review-notes', 'Review notes'], ['unrelated-guide', 'Unrelated guide']] as const) {
  bench.service.pages.publish({ id, title, project: 'none', purpose: 'explain', origin: 'work', html: `<!doctype html><h1>${title}</h1><p>A synthetic page.</p>` }, source);
}
const initialLink = store.workProjects.addLink(created.id, { kind: 'page', ref: 'launch-checklist' }, 'synthetic-writer', 'Launch checklist');
const files = join(home, 'files', 'launch', 'drafts');
mkdirSync(files, { recursive: true });
const present = join(files, 'checklist.txt');
writeFileSync(present, 'Synthetic checklist');
store.workProjects.addLink(created.id, { kind: 'file', ref: present }, 'synthetic-writer');
store.workProjects.addLink(created.id, { kind: 'file', ref: join(files, 'missing.txt') }, 'synthetic-writer');
store.workProjects.addLink(created.id, { kind: 'url', ref: 'https://example.org/launch', title: 'Launch reference' }, 'synthetic-writer');
const errors: string[] = [];
const checks: string[] = [];

async function open(page: Page, slug = created.slug) {
  await page.goto(`${bench.base}/projects/${slug}`);
  await toWork(page);
}
/** #286, #381: a project opens on its Accueil tab (was Audit); these checks are about the Work tab. A baseline build has no tabs. */
async function toWork(page: Page) {
  await page.locator('.ph-tabs .ph-tab[aria-selected="true"], .pl-sec--resources').first().waitFor();
  if (await page.locator('.ph-tab[data-tab="work"]').count()) await page.locator('.ph-tab[data-tab="work"]').click();
  await page.locator('.pl-sec--resources').waitFor();
  // #312: the Accueil tab has a slim bar; the project title (.ph-title) is on the Work tab.
  await page.locator('.ph-title').waitFor();
}
async function chooseNew(page: Page, label: string) {
  await page.locator('.ph-head').getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('menu', { name: 'New', exact: true }).getByRole('menuitem', { name: label, exact: true }).click();
  await page.getByRole('dialog', { name: label, exact: true }).waitFor();
}
async function shot(page: Page, name: string) {
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
}
async function layout(page: Page) {
  const result = await page.locator('.ph').evaluate(root => {
    const sections = [...root.querySelectorAll<HTMLElement>('.ph-grid>.ph-sec')].map(el => el.getBoundingClientRect());
    return {
      columns: sections.every((rect, i) => !i || (Math.abs(rect.left - sections[0].left) < 2 && rect.top >= sections[i - 1].bottom)),
      innerScrolls: [...root.querySelectorAll('*')].filter(el => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1).length,
      smallText: [...root.querySelectorAll<HTMLElement>('*')].filter(el => el.checkVisibility() && el.textContent?.trim() && parseFloat(getComputedStyle(el).fontSize) < 14).length,
      titleSize: parseFloat(getComputedStyle(root.querySelector('.ph-title')!).fontSize),
      titleFont: getComputedStyle(root.querySelector('.ph-title')!).fontFamily,
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
      nestedButtons: root.querySelectorAll('a button').length,
      rawPaths: [...root.querySelectorAll('.ph-item__sub')].some(el => /\/(?:Users|private|var|home)\//.test(el.textContent ?? '')),
    };
  });
  assert.equal(result.columns, true, 'one column, in reading order');
  assert.equal(result.innerScrolls, 0, 'no nested content scroll');
  assert.equal(result.smallText, 0, 'all visible text is at least 14 px');
  assert.equal(result.titleSize, 30, 'the project title leads');
  assert.match(result.titleFont, /(?:^|,\s*)(?:ui-)?serif(?:,|$)/, 'the project title uses the serif family');
  assert.equal(result.overflow, false, 'no sideways page scroll');
  assert.equal(result.nestedButtons, 0, 'row actions are separate from navigation links');
  assert.equal(result.rawPaths, false, 'file rows show a short folder hint');
  assert.equal(await page.locator('.wh-new,.ph-add').count(), 0, 'creation has one entry point');
  assert.equal(await page.getByRole('button', { name: 'New', exact: true }).count(), 1);
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme, 'master-board:shape': 'sharp' } });
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 }, colorScheme: theme, hasTouch: width === 390, isMobile: width === 390 });
    await context.addInitScript(() => localStorage.setItem('master-board.locale', 'en'));
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const tag = `${width}-${theme}`;
    await page.goto(`${bench.base}/tickets?vue=overview`);
    const projectCard = page.locator('.work-project').filter({ has: page.getByRole('heading', { name: 'Launch review', exact: true }) });
    await projectCard.waitFor();
    assert.match(await projectCard.innerText(), /5 tasks/);
    await projectCard.click();
    if (!baseline) {
      // #381: with no living page, Accueil shows the plan and one quiet line, never the body. #450: in his reading order
      // (project goal, goal of the week, the timeline, NOW), and the line says the plan stands in for the Home page.
      // #458: the project brief above the tab carries the project goal and NOW, so the plan keeps the week and the timeline.
      const panel = page.locator('.ph-tabpanel[data-tab="home"]');
      await panel.locator('[data-home-none]').waitFor();
      assert.equal(await page.locator('.ph-tab[aria-selected="true"]').getAttribute('data-tab'), 'home');
      assert.equal((await panel.locator('[data-home-none]').innerText()).trim(), 'No Home page yet · the plan shows here until an agent writes it');
      assert.deepEqual(await panel.locator('[data-plan-section]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.planSection)), ['goal', 'plan']);
      assert.equal(await page.locator('[data-project-brief] [data-brief]').count(), 3, '#458: the brief carries the project goal and NOW');
      assert.equal(await panel.locator('.doc-body, .pl-sec--body').count(), 0, 'no Markdown body on Accueil');
      assert.equal(await panel.getByText('Prepare the launch checklist', { exact: false }).count(), 0, 'the body text is not on Accueil');
      await shot(page, `home-no-page-${tag}`);
      checks.push('#381: Accueil without a page shows goal, NOW, plan and the quiet line, never the body');
    }
    await toWork(page);
    assert.equal(new URL(page.url()).pathname, `/projects/${created.slug}`);
    checks.push('Overview counts both stores and opens the stable Home address');
    if (!baseline) await layout(page);
    await shot(page, `home-${tag}`);
    if (!baseline) {
      // The Work picker also has a menu. The Home menu names this project and exposes Rename at every width.
      const name = 'Project actions for Launch review';
      const button = page.locator('.ph-head').getByRole('button', { name, exact: true });
      await button.click();
      const menu = page.getByRole('menu', { name, exact: true });
      await menu.waitFor();
      assert.equal(await button.getAttribute('aria-expanded'), 'true');
      assert.equal(await menu.getByRole('menuitemcheckbox', { name: 'Private', exact: true }).count(), 1);
      await shot(page, `actions-${tag}`);
      await menu.getByRole('menuitem', { name: 'Rename', exact: true }).click();
      const rename = page.getByRole('dialog', { name: 'Rename project', exact: true });
      await rename.waitFor();
      assert.equal(await rename.getByRole('textbox').inputValue(), 'Launch review');
      await shot(page, `rename-${tag}`);
      await page.keyboard.press('Escape');
      await rename.waitFor({ state: 'hidden' });
      assert.equal(store.workProjects.find(created.id)!.revision, 1, 'cancelling Rename never saves');
      checks.push(`${tag}: project actions and Rename are reachable`);
    }
    // Capture the later sections within the app's own page scroll as well.
    await page.getByRole('region', { name: 'Files', exact: true }).scrollIntoViewIfNeeded();
    await shot(page, `files-${tag}`);
    await open(page, empty.slug);
    if (!baseline) {
      await layout(page);
      // #275: the add bar (asked by the owner, 16 Nov) is the page's one standing input; nothing else opens by itself.
      assert.equal(await page.locator('.ph input:not(.pl-add input)').count(), 0, 'empty projects do not open an unsolicited form');
      // #286: the add input opens from the small "+" in the header (his choice), and starts empty.
      await page.locator('.ph-head .pl-addbtn').click();
      assert.equal(await page.locator('.ph .pl-add__in').inputValue(), '', 'the add input starts empty');
      await page.keyboard.press('Escape');
    }
    await shot(page, `empty-${tag}`);
    if (!baseline) {
      await chooseNew(page, 'Add task');
      await shot(page, `new-task-${tag}`);
      await page.keyboard.press('Escape');
      await chooseNew(page, 'Link a page');
      await page.getByRole('option', { name: /Review notes/ }).waitFor();
      await shot(page, `link-page-${tag}`);
      await page.keyboard.press('Escape');
      await chooseNew(page, 'Add a file path');
      await shot(page, `add-file-${tag}`);
      await page.keyboard.press('Escape');
      checks.push(`${tag}: layout, empty state, creation dialogs`);
    }
    await context.close();
  }
  if (!baseline) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
    await context.addInitScript(() => localStorage.setItem('master-board.locale', 'en'));
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await open(page);
    assert.equal(await page.locator('.ph-task').count(), 4, 'both stores are visible; Done is folded');
    assert.match(await page.locator('.ph-meta').innerText(), /5 tasks/);
    await page.locator('.ph-fold').click();
    await page.reload();
    await toWork(page);
    await page.locator('[data-group=done]').waitFor();
    assert.equal(await page.locator('.ph-fold').getAttribute('aria-expanded'), 'true');
    await open(page, empty.slug);
    await open(page);
    assert.equal(await page.locator('.ph-fold').getAttribute('aria-expanded'), 'true');
    checks.push('reload and navigation retain Home and its Done fold');

    for (const title of ['Book the room', 'Draft the agenda']) {
      const row = page.locator('.ph-task').filter({ has: page.getByText(title, { exact: true }) });
      const saved = page.waitForResponse(response => response.url().includes('/api/work-board/todos') && response.request().method() === 'POST');
      await row.getByRole('checkbox').click();
      assert.equal((await saved).status(), 200);
      await page.reload();
      await toWork(page);
      assert.equal(await row.getByRole('checkbox').getAttribute('aria-checked'), 'true');
    }
    checks.push('human completion persists for a local task and a to-do');

    // #381: the project notes (the body) live in the Notes tab (#286: they were under Audit).
    await page.locator('.ph-tab[data-tab="notes"]').click();
    assert.match(await page.locator('.ph-notes .doc-body').innerText(), /Prepare the launch checklist and collect the review notes\./, 'Notes show the body, nothing lost');
    await page.locator('.ph .doc-body').click();
    // #358: the notes edit in place as rich text.
    await page.locator('.doc-rich').fill('The launch is ready when the checklist is approved.');
    await page.keyboard.press('Control+Enter');
    await page.locator('.doc-rich').waitFor({ state: 'detached' });
    await toWork(page);
    assert.equal(store.workProjects.find(created.id)!.description, 'The launch is ready when the checklist is approved.');
    await chooseNew(page, 'Add task');
    await page.getByRole('textbox', { name: 'Add a task', exact: true }).fill('Prepare the demo tomorrow');
    await page.locator('.ph-create__preview').getByText(/tomorrow/i).waitFor();
    await page.locator('dialog[open]').getByRole('button', { name: 'Add task', exact: true }).click();
    await page.getByText('Prepare the demo', { exact: true }).waitFor();
    const todo = bench.service.workBoard.list().find(row => row.title === 'Prepare the demo');
    assert.equal(todo?.projectId, created.id);
    assert.equal(todo?.due, addDays(today, 1));
    checks.push('description save and dated task creation');

    await chooseNew(page, 'Link a page');
    const pageSearch = page.getByRole('dialog', { name: 'Link a page', exact: true }).getByRole('combobox');
    await pageSearch.fill('Review notes');
    await pageSearch.press('Enter');
    const pageRow = page.locator('[data-page-id="review-notes"]');
    await pageRow.waitFor();
    await pageRow.getByRole('link', { name: 'Review notes', exact: true }).click();
    await page.getByRole('link', { name: 'In project Launch review', exact: true }).click();
    await toWork(page);
    // An action can be reached by Tab from the page link, without a mouse hover.
    await page.locator('[data-page-id="review-notes"] a').focus();
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Actions for Review notes');
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: 'Remove from project', exact: true }).click();
    await page.locator('[data-page-id="review-notes"]').waitFor({ state: 'detached' });
    assert.ok(bench.service.pages.get('review-notes'), 'unlink keeps the original page');
    checks.push('link, reader backlink, keyboard unlink, original page retained');

    await chooseNew(page, 'Add a file path');
    const fileInput = page.getByRole('textbox', { name: 'Add a file path', exact: true });
    await fileInput.fill('relative/checklist.txt');
    await page.locator('dialog[open]').getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('dialog[open] [role=alert]').waitFor();
    await fileInput.fill(join(files, 'second.txt'));
    await page.locator('dialog[open]').getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('.ph-item__title', { hasText: 'second.txt' }).waitFor();
    const fileRow = page.locator('[data-file-path]').filter({ has: page.getByText('checklist.txt', { exact: true }) });
    await fileRow.getByRole('button', { name: 'Copy path', exact: true }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), present);
    checks.push('file validation, missing path state, exact path copy');

    await page.goto(`${bench.base}/bibliotheque`);
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.locator('[data-filter-section="local-project"]').getByRole('button', { name: /^Launch review/ }).click();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.locator('.alibrary__rows [data-key="page:launch-checklist"]').waitFor();
    assert.equal(await page.locator('.alibrary__rows [data-key="page:unrelated-guide"]').count(), 0);
    assert.equal(await page.locator('.alibrary__rows [data-key="page:review-notes"]').count(), 0, 'unlinked page leaves the filtered list');
    await page.reload();
    await page.locator('.alibrary__rows [data-key="page:launch-checklist"]').waitFor();
    checks.push('Library project filter survives reload and excludes unlinked pages');

    const observer = await browser.newContext();
    await observer.addInitScript(() => localStorage.setItem('master-board.locale', 'en'));
    const readOnly = await observer.newPage();
    const writes: string[] = [];
    readOnly.on('request', request => { if (request.method() !== 'GET' && /\/(?:work\/projects|work-board\/todos)/.test(new URL(request.url()).pathname)) writes.push(request.url()); });
    await readOnly.goto(`${bench.base}/projects/${created.slug}?observer=1`);
    await toWork(readOnly);
    assert.equal(await readOnly.locator('.ph-actions,.ph-more,.doc-edit,.ph .doc-body[data-editable],.ph .doc__title.is-editable').count(), 0);
    assert.equal(await readOnly.locator('.ph-check:not(:disabled)').count(), 0);
    assert.deepEqual(writes, []);
    assert.ok(store.workProjects.links(created.id).some(link => link.linkId === initialLink.linkId));
    checks.push('observer home exposes no edit controls or writes');
    await observer.close();
    await context.close();
  }
  assert.deepEqual(errors, [], 'no browser runtime errors');
  writeFileSync(join(out, 'checks.json'), JSON.stringify({ baseline, checks, errors }, null, 2));
  console.error(`project-home: ${baseline ? 'baseline captured' : `${checks.length} check groups passed`}; captures: ${out}`);
} finally {
  await browser.close();
  await bench.stop();
}
process.exit(0);
