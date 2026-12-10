import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

/* #193, Sol P1: the Home's 30 s refresh must never replace the revision of an edit already open.
 * Synthetic data only, in the launcher's temporary HOME and database; no job, no real Board.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/project-home-stale.ts --no-write
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run project-home-stale.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const now = new Date().toISOString();
bench.service.github.get = bench.service.github.forView = async () => ({ project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [], statuses: [], fetchedAt: now, stale: false } as never);
const store = bench.service.store.workProjects;
const FIRST = 'Get the spring release ready for review by 20 November.';
const NEWER = 'Get the spring release ready for review by 24 November.';
const DRAFT = `${FIRST} Keep the venue under budget.`;
const project = store.create('Launch review', FIRST);

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
/** The PATCH bodies the page sends, in order. */
const sent: { expectedRevision?: number; description?: string; title?: string; private?: boolean }[] = [];
async function open(page: Page) {
  await page.goto(`${bench.base}/projects/${project.slug}`);
  // #312: the page opens on Accueil (was Audit) with a slim bar (.ph-bar__title); the Work tab keeps .ph-title.
  await page.waitForSelector('.ph-bar__title, .ph-title');
  // #381: the notes (the Markdown body) are on the Notes tab.
  await page.locator('.ph-tab[data-tab="notes"]').click();
  await page.waitForSelector('.ph .doc-body');
}
async function projectActions(page: Page, title: string) {
  const name = `Project actions for ${title}`;
  const button = page.locator('.ph-head').getByRole('button', { name, exact: true });
  await button.click();
  const menu = page.getByRole('menu', { name, exact: true });
  await menu.waitFor();
  assert.equal(await button.getAttribute('aria-expanded'), 'true');
  assert.equal(await menu.getByRole('menuitem', { name: 'Rename', exact: true }).count(), 1);
  return menu;
}
/** A save elsewhere (an agent's `describe`), then the page's own 30 s refresh reads it. */
async function newerSaveAndRefresh(page: Page, change: { description?: string; title?: string; private?: boolean }) {
  const before = store.find(project.id)!.revision;
  // An older in-flight GET does not prove that the background refresh saw the newer save.
  const refreshed = page.waitForResponse(async response => response.url().includes('/home') && response.request().method() === 'GET'
    && response.ok() && (await response.json()).project?.revision === before + 1, { timeout: 45_000 });
  store.edit(project.id, change, before);
  await refreshed;
  await page.waitForFunction(revision => document.querySelector('.ph')?.getAttribute('data-project-revision') === String(revision), before + 1);
  return before + 1;
}
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch { /* sandboxed frame */ } });
  const page = await context.newPage();
  page.on('request', request => { if (request.method() === 'PATCH' && request.url().includes('/api/work/projects/')) sent.push(JSON.parse(request.postData() ?? '{}')); });
  await open(page);

  // 1. Open the editor at revision 1.
  const startRevision = store.find(project.id)!.revision;
  // #358: the notes edit in place as rich text; a click right of the last word puts the caret at the end.
  const notes = (await page.locator('.ph .doc-body').boundingBox())!;
  await page.mouse.click(notes.x + notes.width - 12, notes.y + notes.height - 14);
  await page.waitForSelector('.doc-rich');
  await page.keyboard.type(' Keep the venue under budget.');
  // 2–3. A newer text is saved elsewhere, and the page's background refresh reads it.
  const newer = await newerSaveAndRefresh(page, { description: NEWER });
  assert.equal(await page.innerText('.doc-rich'), DRAFT, 'the refresh keeps his open draft');
  // 4. He saves his draft.
  await page.keyboard.press('Meta+Enter');
  await page.waitForSelector('.doc-stale');
  assert.equal(sent.at(-1)?.expectedRevision, startRevision, 'the save sends the revision editing started from');
  assert.equal(store.find(project.id)!.description, NEWER, 'the newer saved text is unchanged');
  assert.equal(store.find(project.id)!.revision, newer);
  assert.equal(await page.innerText('.doc-rich'), DRAFT, 'his draft stays in the box');
  assert.match(await page.textContent('.doc-stale') ?? '', /24 November/, 'the saved text shows beside it');
  // After seeing the conflict, ⌘↵ saves his text on purpose, against the revision he was shown.
  await page.click('.doc-rich');
  await page.keyboard.press('Meta+Enter');
  await page.waitForSelector('.doc-stale', { state: 'detached' });
  assert.equal(store.find(project.id)!.description, DRAFT);
  console.error('description: stale after a background refresh — pass');

  // Rename: same rule. The dialog keeps the revision it opened with.
  const renameStart = store.find(project.id)!.revision;
  const actions = await projectActions(page, 'Launch review');
  await actions.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const renameDialog = page.getByRole('dialog', { name: 'Rename project', exact: true });
  await renameDialog.getByRole('textbox').fill('Launch review v2');
  await newerSaveAndRefresh(page, { title: 'Spring launch' });
  assert.equal(await renameDialog.getByRole('textbox').inputValue(), 'Launch review v2', 'refresh retains the rename draft');
  const renameConflict = page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().includes('/api/work/projects/'));
  await renameDialog.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal((await renameConflict).status(), 409, 'stale rename is explicitly refused');
  await page.waitForFunction(() => document.body.textContent?.includes('Changed elsewhere'));
  assert.equal(sent.at(-1)?.expectedRevision, renameStart, 'rename sends the revision the dialog opened with');
  assert.equal(sent.at(-1)?.title, 'Launch review v2');
  assert.equal(store.find(project.id)!.title, 'Spring launch', 'the newer title is unchanged');
  console.error('rename: stale after a background refresh — pass');

  // The same visible action also saves a current rename and retains the stable address.
  const currentRevision = store.find(project.id)!.revision;
  await (await projectActions(page, 'Spring launch')).getByRole('menuitem', { name: 'Rename', exact: true }).click();
  await renameDialog.getByRole('textbox').fill('Launch ready');
  const renameSaved = page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().includes('/api/work/projects/'));
  await renameDialog.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal((await renameSaved).status(), 200);
  await page.getByRole('heading', { name: 'Launch ready', exact: true }).waitFor();
  assert.equal(sent.at(-1)?.expectedRevision, currentRevision);
  assert.equal(store.find(project.id)!.title, 'Launch ready');
  assert.equal(store.find(project.id)!.slug, project.slug);
  assert.equal(new URL(page.url()).pathname, `/projects/${project.slug}`);
  console.error('rename: current save succeeds and retains the address — pass');

  // Private acts on the switch as shown: after the refresh it sends the refreshed revision and the opposite of what he sees.
  await newerSaveAndRefresh(page, { private: true });
  const privateAction = (await projectActions(page, 'Launch ready')).getByRole('menuitemcheckbox', { name: 'Private', exact: true });
  assert.equal(await privateAction.getAttribute('aria-checked'), 'true');
  const shown = store.find(project.id)!.revision;
  await privateAction.click();
  await page.waitForFunction(() => !document.querySelector('.ph-private'));
  assert.deepEqual([sent.at(-1)?.expectedRevision, store.find(project.id)!.private], [shown, false]);
  console.error('private: acts on the state shown — pass');
  await context.close();
} finally {
  await browser.close();
  await bench.stop();
}
console.error('project-home-stale: all pass');
process.exit(0);
