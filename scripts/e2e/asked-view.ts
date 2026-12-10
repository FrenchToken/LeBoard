import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Locator, type Page } from 'playwright-core';
import type { Ticket } from '../../shared/contracts';
import { addDays, parisDayOf, type BoardRequest } from '../../shared/work-board';

/* #337 (labels, the Backlog fold, Work › Asked). Synthetic data and the generic default labels only. No real Board,
 * jobs or native agents.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/asked-view.ts --no-write --out <dir>
 * --baseline captures the base build (the project page, To-dos and the List view) at the same sizes, without checks.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher with its temporary home.');
}
const baseline = process.argv.includes('--baseline');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt < 0 ? '.local/e2e/asked-view' : process.argv[outAt + 1], baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const builder = bench.chat('sample-builder', 'Sample builder', 2);
const reviewer = bench.chat('sample-reviewer', 'Sample reviewer', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const now = new Date().toISOString(), today = parisDayOf(now);
const mk = (n: number, title: string): Ticket => ({ id: `github:example/sample#${n}`, title, number: n, body: 'Synthetic.', status: 'In progress', source: 'github',
  repository: 'example/sample', externalId: `I_sample${n}`, url: `https://github.com/example/sample/issues/${n}`, labels: [], assignees: [], updatedAt: now, threadIds: [], issueState: 'open' });
const tickets = [mk(41, 'Sample export keeps its filters'), mk(42, 'Sample reading pane layout')];
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets, statuses: [], fetchedAt: now, stale: false,
});
const board = bench.service.workBoard, notes = bench.service.notes;
const study = bench.service.store.workProjects.create('Field study', 'Collect the field notes and write the summary.');
const errands = bench.service.store.workProjects.create('Home errands', 'Small things to do at home.');
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
/** A to-do an agent recorded with board_project add_task (the same store write and recorder). */
function recorded(title: string, over: Record<string, unknown>, by: { id: string; title: string }, askedAt: string) {
  const row = board.write({ action: 'create', requestId: randomUUID(), title, ...over }, notes, [], { sessionId: by.id, name: by.title });
  board.db.prepare('UPDATE work_board_requests SET payload=? WHERE id=?').run(JSON.stringify({ ...board.all().find(r => r.id === row.id)!, createdAt: askedAt }), row.id);
  return row;
}
const quotes = recorded('Compare the two sample quotes', { label: 'admin', projectId: study.id, due: addDays(today, 1) }, builder, hoursAgo(30));
const paper = recorded('Read the sample paper on retrieval', { label: 'learning', projectId: study.id, backlog: true }, reviewer, hoursAgo(20));
recorded('Send the sample invoice', { label: 'admin', projectId: errands.id, due: today }, builder, hoursAgo(5));
const contact = recorded('Call back the sample contact', { label: 'network', projectId: errands.id }, reviewer, hoursAgo(3));
board.write({ action: 'close', requestId: randomUUID(), id: contact.id, expectedRevision: contact.revision, reason: null }, notes);
const offsite = recorded('Plan the sample offsite', { label: 'project', projectId: study.id }, builder, hoursAgo(2));
board.write({ action: 'update', requestId: randomUUID(), id: offsite.id, expectedRevision: offsite.revision, state: 'done' }, notes);
// His own capture is not "asked": it stays out of the Asked view.
board.write({ action: 'create', requestId: randomUUID(), title: 'Water the sample plants', projectId: study.id }, notes);
// An old title with a bracket word: the migration labels it at the next start.
const legacy = board.write({ action: 'create', requestId: randomUUID(), title: 'Fix the sample chip colour', projectId: study.id }, notes);
board.db.prepare('UPDATE work_board_requests SET payload=? WHERE id=?').run(JSON.stringify({ ...board.all().find(r => r.id === legacy.id)!, title: '[board] Fix the sample chip colour' }), legacy.id);
const migrated = board.migrateLabels();
// Two tickets agents started with board_work: one in progress, one done.
const start = (who: { id: string }, ticket: Ticket) => bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id },
  { kind: 'agent', sessionId: who.id, ref: 'Synthetic start' }, ticket).assignment;
start(builder, tickets[0]);
await new Promise(done => setTimeout(done, 20)); // Two distinct start times: newest first is then one order.
const ended = start(reviewer, tickets[1]);
bench.service.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: ended.id, expectedRevision: ended.revision, endReason: 'completed', result: { summary: 'Synthetic.', prs: [] } },
  { kind: 'agent', sessionId: reviewer.id, ref: 'Synthetic end' }, tickets[1]);

const stored = (id: string) => board.all().find(row => row.id === id)!;
const errors: string[] = [];
const checks: string[] = [];
const captures: string[] = [];
async function shot(target: Locator | Page, name: string) {
  const file = resolve(out, `${name}.png`);
  await target.screenshot({ path: file });
  captures.push(file);
}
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
async function noSideScroll(page: Page, what: string) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${what}: no sideways scroll`);
}
const todos = (page: Page) => page.locator('.ph-sec[aria-label="To-dos"]');
async function openProject(page: Page) {
  await page.goto(`${bench.base}/projects/${study.slug}`);
  await page.locator('.ph-tabs .ph-tab[aria-selected="true"], .pl-sec--resources').first().waitFor();
  if (await page.locator('.ph-tab[data-tab="work"]:not(.is-on)').count()) await page.locator('.ph-tab[data-tab="work"]').click();
  await todos(page).locator('.ph-task').first().waitFor();
}
async function openMenu(page: Page, row: Locator, phone: boolean) {
  if (!phone) await row.hover();
  await row.locator('.todo-more').click();
  await page.locator('.todo-menu').waitFor();
}
async function retag(page: Page, label: string) {
  await page.locator('.todo-menu').getByRole('menuitem', { name: 'Label' }).click();
  await page.getByRole('menuitemradio', { name: label, exact: true }).click();
}
async function undo(page: Page) {
  await page.locator('.toasts').getByRole('button', { name: /Undo/ }).last().click();
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
try {
  if (!baseline) {
    assert.equal(migrated, 1, 'the migration labelled one old title');
    assert.deepEqual([stored(legacy.id).title, stored(legacy.id).label], ['Fix the sample chip colour', 'board']);
    assert.equal(board.migrateLabels(), 0, 'the migration is idempotent');
    checks.push('migration: "[board] …" becomes label board, once');
  }
  const sizes = [['1280', { width: 1280, height: 900 }], ['775', { width: 775, height: 900 }], ['390', { width: 390, height: 844 }]] as const;
  for (const scheme of ['light', 'dark'] as const) for (const [label, viewport] of sizes) {
    const phone = label === '390', tag = `${label}-${scheme}`;
    bench.resetDisplay({ 'master-board.theme': scheme });
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: scheme, ...(phone ? { hasTouch: true, isMobile: true } : {}) });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch { /* sandboxed frame */ } });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });

    // 1. The project page: label chips, and the Backlog fold out of Anytime.
    await openProject(page);
    await shot(todos(page), `project-${tag}`);
    await page.goto(`${bench.base}/tickets?vue=todos&projet=all`);
    await page.locator('[data-todo-group="today"]').waitFor();
    await page.waitForTimeout(300);
    await shot(page, `todos-${tag}`);
    await page.goto(`${bench.base}/tickets?vue=list`);
    await page.locator('.wp-tabs').waitFor();
    await page.waitForTimeout(300);
    await shot(page, `list-${tag}`);
    if (baseline) { await context.close(); continue; }

    await openProject(page);
    const anytime = todos(page).locator('[data-group="anytime"]');
    assert.equal(await anytime.locator('.ph-task', { hasText: 'Read the sample paper' }).count(), 0, 'a backlog to-do is not in Anytime');
    const fold = todos(page).locator('.ph-fold[data-fold="backlog"]');
    assert.match(await fold.innerText(), /Backlog\s*1/);
    assert.equal(await fold.getAttribute('aria-expanded'), 'false', 'the Backlog fold starts folded');
    await fold.click();
    const backlogRow = todos(page).locator('[data-group="backlog"] .ph-task', { hasText: 'Read the sample paper' });
    await backlogRow.waitFor();
    assert.equal(await backlogRow.locator('.todo-label').innerText(), 'learning');
    assert.equal(await todos(page).locator('.ph-task', { hasText: 'Compare the two sample quotes' }).locator('.todo-label').innerText(), 'admin');
    assert.equal(await todos(page).locator('.ph-task', { hasText: 'Fix the sample chip colour' }).locator('.todo-label').innerText(), 'board', 'the migrated title has its chip');
    await textAtLeast14(page, '.ph-sec[aria-label="To-dos"]', `${tag} project to-dos`);
    await noSideScroll(page, `${tag} project`);
    await shot(todos(page), `project-backlog-${tag}`);
    checks.push(`${tag}: project page shows label chips and a folded Backlog (1), out of Anytime`);

    // 2. The row menu: retag (Undo puts it back), then Move to backlog.
    const quotesRow = todos(page).locator('.ph-task', { hasText: 'Compare the two sample quotes' });
    await openMenu(page, quotesRow, phone);
    await shot(page, `menu-${tag}`);
    await retag(page, 'network');
    await page.waitForFunction(() => [...document.querySelectorAll('.ph-task')].some(row => row.textContent?.includes('Compare the two sample quotes') && row.querySelector('.todo-label')?.textContent === 'network'));
    assert.equal(stored(quotes.id).label, 'network');
    await undo(page);
    await page.waitForFunction(() => [...document.querySelectorAll('.ph-task')].some(row => row.textContent?.includes('Compare the two sample quotes') && row.querySelector('.todo-label')?.textContent === 'admin'));
    assert.equal(stored(quotes.id).label, 'admin', 'Undo puts the label back');
    await openMenu(page, todos(page).locator('.ph-task', { hasText: 'Compare the two sample quotes' }), phone);
    await page.locator('.todo-menu').getByRole('menuitem', { name: 'Move to backlog' }).click();
    await todos(page).locator('[data-group="backlog"] .ph-task', { hasText: 'Compare the two sample quotes' }).waitFor();
    assert.equal(stored(quotes.id).backlog, true);
    await openMenu(page, todos(page).locator('[data-group="backlog"] .ph-task', { hasText: 'Compare the two sample quotes' }), phone);
    await page.locator('.todo-menu').getByRole('menuitem', { name: 'Move out of backlog' }).click();
    await todos(page).locator('[data-group="upcoming"] .ph-task', { hasText: 'Compare the two sample quotes' }).waitFor();
    assert.equal(stored(quotes.id).backlog, false);
    checks.push(`${tag}: retag with Undo; Move to backlog and back`);

    // 3. The To-dos view: the same chips and its own Backlog fold.
    await page.goto(`${bench.base}/tickets?vue=todos&projet=all`);
    await page.locator('[data-todo-group="today"]').waitFor();
    const todoFold = page.locator('[data-todo-group="backlog"] .wt-fold');
    assert.match(await todoFold.innerText(), /Backlog\s*1/);
    assert.equal(await page.locator('[data-todo-group="anytime"] [data-request-id]', { hasText: 'Read the sample paper' }).count(), 0);
    await todoFold.click();
    await page.locator('[data-todo-group="backlog"] [data-request-id]', { hasText: 'Read the sample paper' }).waitFor();
    assert.equal(await page.locator(`[data-request-id="${paper.id}"] .todo-label`).first().innerText(), 'learning');
    await textAtLeast14(page, '.work-todos', `${tag} To-dos`);
    await noSideScroll(page, `${tag} To-dos`);
    await shot(page, `todos-backlog-${tag}`);
    checks.push(`${tag}: To-dos view has chips and a Backlog fold`);

    // 4. Work › Asked: to-dos agents recorded and tickets they started, newest first; never his own capture.
    await page.goto(`${bench.base}/tickets?vue=list`);
    await page.locator('.wp-tabs').waitFor();
    const listLeft = await page.locator('.work-page__surface').evaluate(element => element.getBoundingClientRect().left + parseFloat(getComputedStyle(element).paddingLeft));
    await page.locator('.wp-tabs').getByRole('radio', { name: 'Asked' }).or(page.locator('.wp-tabs').getByRole('button', { name: 'Asked' })).or(page.locator('.wp-tabs').getByRole('tab', { name: 'Asked' })).first().click();
    await page.waitForURL(url => url.searchParams.get('vue') === 'asked');
    const list = page.locator('[data-asked-view]');
    await list.locator('[data-asked-id]').first().waitFor();
    // The view switch morphs (a view transition): let it end before reading boxes and capturing.
    await page.waitForFunction(() => !document.getAnimations().length);
    await page.waitForTimeout(300);
    const titles = await list.locator('.wa-text').allInnerTexts();
    assert.deepEqual(titles, ['Sample reading pane layout', 'Sample export keeps its filters', 'Plan the sample offsite', 'Call back the sample contact',
      'Send the sample invoice', 'Read the sample paper on retrieval', 'Compare the two sample quotes'], 'newest first; his own capture is not there');
    const stateOf = async (title: string) => list.locator('[data-asked-id]', { hasText: title }).getAttribute('data-asked-state');
    assert.deepEqual(await Promise.all(['Sample reading pane layout', 'Sample export keeps its filters', 'Plan the sample offsite', 'Call back the sample contact', 'Send the sample invoice'].map(stateOf)),
      ['done', 'in-progress', 'done', 'closed', 'open']);
    const firstRow = list.locator('[data-asked-id]', { hasText: 'Compare the two sample quotes' });
    const text = await firstRow.innerText();
    for (const part of ['admin', 'Field study', 'Sample builder']) assert.ok(text.includes(part), `the row shows ${part}: ${text}`);
    // A ticket row names its agent as the Work page does (the bench's sessions show their generic conversation name).
    const ticketAgent = await list.locator('[data-asked-id]', { hasText: 'Sample export keeps its filters' }).locator(phone ? '.wa-m' : '.wa-agent').innerText();
    assert.ok(/conversation|Sample builder/.test(ticketAgent) && !/claude:|[0-9a-f]{8}-/.test(ticketAgent), `a ticket row names the agent that started it: ${ticketAgent}`);
    const askedLeft = await list.evaluate(element => element.getBoundingClientRect().left);
    assert.ok(Math.abs(askedLeft - listLeft) <= 1, `one left edge with the List view (${askedLeft} vs ${listLeft})`);
    await textAtLeast14(page, '[data-asked-view]', `${tag} Asked`);
    await noSideScroll(page, `${tag} Asked`);
    await shot(page, `asked-${tag}`);
    checks.push(`${tag}: Asked lists 5 recorded to-dos and 2 tickets, newest first, with label, project, agent, state; same left edge as List`);

    // 5. Filters and search: Label admin, then State open; the search narrows to one row.
    const filterButton = page.locator('[data-control="filter"]:visible').first();
    await filterButton.click();
    await page.locator('.wp-filter [data-filter-key="label"]').click();
    await page.locator('.wp-filter [data-filter-value="admin"]').click();
    if (!phone || scheme === 'light') await shot(page, `asked-filter-${tag}`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelectorAll('[data-asked-view] [data-asked-id]').length === 2);
    assert.deepEqual(await list.locator('.wa-text').allInnerTexts(), ['Send the sample invoice', 'Compare the two sample quotes']);
    await filterButton.click();
    await page.locator('.wp-filter [data-filter-key="state"]').click();
    await page.locator('.wp-filter [data-filter-value="open"]').click();
    await page.keyboard.press('Escape');
    assert.equal(await list.locator('[data-asked-id]').count(), 2, 'both admin rows are open');
    await page.locator('.wh-clear').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-asked-view] [data-asked-id]').length === 7);
    // The search box, else the phone's search button, else "/" (at 775 px the header row overflows since before #337:
    // the search box sits past the right edge on every Work view; "/" still reaches it).
    const search = page.locator('.wp-search input');
    if (await search.isVisible()) await search.fill('invoice');
    else if (await page.locator('.wp-ib.wp-m').isVisible()) { await page.locator('.wp-ib.wp-m').click(); await search.fill('invoice'); }
    else { await page.locator('body').click({ position: { x: 5, y: 5 } }); await page.keyboard.press('/'); await page.keyboard.type('invoice'); }
    await page.waitForFunction(() => document.querySelectorAll('[data-asked-view] [data-asked-id]').length === 1);
    await search.evaluate((input: HTMLInputElement) => { input.focus(); input.select(); });
    await page.keyboard.press('Backspace');
    await page.waitForFunction(() => document.querySelectorAll('[data-asked-view] [data-asked-id]').length === 7);
    checks.push(`${tag}: Asked filters by label and state; search narrows`);

    // 6. The same row menu in Asked: retag a recorded to-do; a ticket has no menu.
    const invoice = list.locator('[data-asked-id]', { hasText: 'Send the sample invoice' });
    await openMenu(page, invoice, phone);
    await retag(page, 'project');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-asked-id]')].some(row => row.textContent?.includes('Send the sample invoice') && row.querySelector('.wa-label .todo-label')?.textContent === 'project')
      || [...document.querySelectorAll('[data-asked-id]')].some(row => row.textContent?.includes('Send the sample invoice') && row.querySelector('.wa-m .todo-label')?.textContent === 'project'));
    await undo(page);
    await page.waitForTimeout(400);
    assert.equal(await list.locator('[data-asked-id]', { hasText: 'Sample export keeps its filters' }).locator('.todo-more').count(), 0, 'a ticket row has no to-do menu');
    checks.push(`${tag}: Asked keeps the row menu for recorded to-dos`);
    await context.close();
  }

  if (!baseline) {
    // 7. Observer: the Asked view reads; no menu, no write.
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch { /* sandboxed frame */ } });
    const page = await context.newPage();
    const writes: string[] = [];
    page.on('request', request => { if (request.method() !== 'GET' && /work-board/.test(request.url())) writes.push(request.url()); });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/tickets?vue=asked&observer=1`);
    await page.locator('[data-asked-view] [data-asked-id]').first().waitFor();
    assert.equal(await page.locator('[data-asked-view] .todo-more').count(), 0, 'observer: no row menu');
    assert.deepEqual(writes, []);
    checks.push('observer: Asked reads with no menu and no write');
    await context.close();
  }
  assert.deepEqual(errors, [], 'no browser runtime errors');
} finally {
  await browser.close();
}
writeFileSync(resolve(out, 'checks.json'), JSON.stringify({ baseline, checks, captures, errors }, null, 2));
console.error(`asked-view: ${baseline ? 'baseline captured' : `${checks.length} checks passed`}; captures: ${out}`);
process.exit(0);
