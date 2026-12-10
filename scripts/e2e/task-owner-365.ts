import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Locator, type Page } from 'playwright-core';
import { addDays, parisDayOf, type BoardRequest } from '../../shared/work-board';

/* #365 (a task has an owner; agents finish their own tasks; why, origin and done-when; his focus cap; « Tes tâches »).
 * Synthetic data only. No real Board, jobs or native agents.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/task-owner-365.ts --no-write -- --out <dir>
 * --baseline captures the base build (titles with « À TOI · » and « AGENT … · » prefixes, one flat list) without checks.
 */
/** The header's count line, without the card standard line (#463) that sits in the same span. */
const headerLine = (page: Page) => page.locator('.inbox-toolbar__title > span').evaluate(el => {
  const copy = el.cloneNode(true) as HTMLElement; copy.querySelector('.inbox-toolbar__standard')?.remove(); return (copy.textContent ?? '').trim();
});
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher with its temporary home.');
}
const baseline = process.argv.includes('--baseline');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt < 0 ? '.local/e2e/task-owner-365' : process.argv[outAt + 1], baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const writer = bench.chat('sample-writer', 'Writer', 2);
const reviewer = bench.chat('sample-reviewer', 'Reviewer', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const sampleTicket = { id: 'github:example/sample#41', title: 'Sample export keeps its filters', number: 41, body: 'Synthetic.', status: 'In progress', source: 'github' as const,
  repository: 'example/sample', externalId: 'I_sample41', url: 'https://github.com/example/sample/issues/41', labels: [], assignees: [], updatedAt: new Date().toISOString(),
  threadIds: [], issueState: 'open' as const };
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null },
  projects: [], tickets: baseline ? [] : [sampleTicket], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});

/*
 * The shapes of a real project page on 17 Nov at 22:10 (read with ?observer=1, titles not copied): his rows with
 * « À TOI · », agent rows with « AGENT <name> · » (some recorded by that agent, some not), one « EN PAUSE · » row, rows
 * with no prefix, labels, one done row. Generic titles only.
 */
const board = bench.service.workBoard, notes = bench.service.notes;
const today = parisDayOf(new Date());
const project = bench.service.store.workProjects.create('Sample launch', 'Prepare the sample launch day.');
const recorder = { sessionId: writer.id, name: 'Writer' };
const legacy: [string, string | null, boolean, typeof recorder | null][] = [
  ['À TOI · Call the sample venue', addDays(today, -2), false, recorder],
  ['À TOI · Send the three sample invites', today, false, null],
  ['À TOI · Review the draft budget', addDays(today, 1), false, null],
  ['À TOI · Sign the sample form', addDays(today, 3), false, recorder],
  ['À TOI · Choose the poster colour', null, false, null],
  ['À TOI · Read the venue contract', null, false, null],
  ['Book the sample photographer', addDays(today, 5), false, null],
  ['Check the sample guest list', null, false, null],
  ['À TOI · Pick the launch date', addDays(today, -4), true, null],
  ['EN PAUSE · Plan the evening event', null, false, null],
  ['AGENT Writer · Draft the press note', today, false, recorder],
  ['AGENT Writer · Sort the photo folder', null, false, recorder],
  ['AGENT Reviewer · Check the budget sums', addDays(today, -1), false, null],
];
const ids = new Map<string, string>();
for (const [title, due, done, by] of legacy) {
  const row = board.write({ action: 'create', requestId: randomUUID(), title, due, projectId: project.id }, notes, [], by);
  ids.set(title.replace(/^.*· /, ''), row.id);
  if (done) board.write({ action: 'update', requestId: randomUUID(), id: row.id, expectedRevision: row.revision, state: 'done' }, notes);
}

// One plain card, so the Inbox shows « Tes tâches » beside a real card (the same in the baseline).
const caller = { sessionId: reviewer.id, parent: reviewer.nativeId, toolUseId: 'toolu_tasks365', attribution: 'confirmed-transcript' as const };
bench.service.attention.ask(caller, { requestId: randomUUID(), question: 'Keep the sample poster size?' });

const writerCaller = { sessionId: writer.id, name: 'Writer' };
if (!baseline) {
  // #365: the startup migration, replayed on these legacy rows (the bench started on an empty store).
  const report = (board as unknown as { applyOwnerMigration(): { changed: number; agents: number; his: number; paused: number } }).applyOwnerMigration();
  assert.deepEqual([report.changed, report.agents, report.his, report.paused], [11, 3, 8, 1], 'the migration report');
  const store = board as unknown as {
    recordTask(input: Record<string, unknown>, recorder: { sessionId: string; name: string }, owner: { id: string; name: string } | null): BoardRequest;
    taskState(id: string, change: Record<string, unknown>, caller: { sessionId: string; name: string }): { row: BoardRequest };
  };
  // His task with its four parts and his words, and the agent's own tasks: one done with a proof, one in progress.
  store.recordTask({ requestId: randomUUID(), title: 'Confirm the catering order', due: addDays(today, 2), projectId: project.id,
    why: 'The caterer needs the final number of guests.', doneWhen: 'The caterer confirms the order by mail.',
    origin: { by: 'Owner', at: today, quote: 'il faut confirmer le traiteur avant jeudi' } }, writerCaller, null);
  store.taskState(ids.get('Draft the press note')!, { state: 'start' }, writerCaller);
  store.taskState(ids.get('Draft the press note')!, { state: 'done', result: 'First draft published for review.', proof: ['/artifacts/sample-press-note'] }, writerCaller);
  const badges = store.recordTask({ requestId: randomUUID(), title: 'Prepare the guest badges', projectId: project.id, why: 'Guests need a name badge at the door.',
    doneWhen: 'A print-ready badge file exists.', origin: { by: 'Writer', at: today } }, writerCaller, { id: writer.id, name: 'Writer' });
  store.taskState(badges.id, { state: 'start' }, writerCaller);
  // #376: a ticket the agent started with board_work.
  bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: sampleTicket.id },
    { kind: 'agent', sessionId: writer.id, ref: 'Synthetic start' }, sampleTicket as never);
}

const errors: string[] = [];
const checks: string[] = [];
const section = (page: Page) => page.locator('.ph-sec[data-tasks], .ph-sec[aria-label="À faire"], .ph-sec[aria-label="To-dos"]').first();
async function open(page: Page) {
  await page.goto(`${bench.base}/projects/${project.slug}`);
  await page.locator('.ph-tabs .ph-tab[aria-selected="true"], .pl-sec--resources').first().waitFor();
  if (await page.locator('.ph-tab[data-tab="work"]').count()) await page.locator('.ph-tab[data-tab="work"]').click();
  await page.locator('.ph-title').waitFor();
  await section(page).locator('.ph-task').first().waitFor();
}
async function shot(target: Locator | Page, name: string) {
  if ('scrollIntoViewIfNeeded' in target) await target.scrollIntoViewIfNeeded();
  await target.screenshot({ path: resolve(out, `${name}.png`) });
}
async function context(width: number, theme: 'light' | 'dark') {
  bench.resetDisplay({ 'master-board.theme': theme });
  const made = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 1000 }, deviceScaleFactor: 2, colorScheme: theme, reducedMotion: 'reduce' });
  await made.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'fr'); } catch { /* sandboxed frame */ } });
  const page = await made.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  return { made, page };
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
try {
  if (baseline) {
    for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [390, 'light'], [390, 'dark']] as const) {
      const { made, page } = await context(width, theme);
      await open(page);
      await shot(section(page), `tasks-${width}-${theme}`);
      await shot(page, `page-${width}-${theme}`);
      await page.goto(`${bench.base}/inbox`);
      await page.locator('.inbox, .inbox__inner, .agent-empty').first().waitFor({ timeout: 8000 }).catch(() => undefined);
      await page.waitForTimeout(400);
      await shot(page, `inbox-${width}-${theme}`);
      await made.close();
    }
    console.error(`task-owner-365: baseline captured in ${out}`);
  } else {
    await after();
  }
  assert.deepEqual(errors, [], 'no client errors');
} finally {
  await browser.close();
  await bench.stop();
}
process.exit(0);

async function after() {
  const his = (page: Page) => section(page).locator('[data-owner="owner"]');
  const agents = (page: Page) => section(page).locator('[data-owner="agents"]');
  const openRows = (page: Page) => his(page).locator('.ph-group:not(.ph-group--done):not(.ph-group--backlog) .ph-task');
  for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [390, 'light'], [390, 'dark']] as const) {
    const { made, page } = await context(width, theme);
    await open(page);
    const tag = `${width}-${theme}`;
    // 1. The prefixes left the titles; the owner is a field.
    const titles = await section(page).locator('.ph-task__title').allInnerTexts();
    assert.ok(titles.length > 0 && titles.every(title => !/À TOI|AGENT |EN PAUSE/.test(title)), `no prefix left: ${titles.join(' | ')}`);
    // 2. His focus: five open rows, late and dated first, then « + n autres », folded.
    assert.equal(await openRows(page).count(), 5, `${tag}: five open rows`);
    assert.match(await his(page).locator('.ph-owner__h').innerText(), /À toi\s*9/);
    const more = his(page).locator('[data-fold="more"]');
    assert.match(await more.innerText(), /\+ 4 autres/);
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(await his(page).locator('.ph-group').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-group'))), ['late', 'today', 'upcoming']);
    assert.equal(await his(page).locator('[data-group="late"] .ph-task').count(), 1, 'his one late task; the agent\'s late task is not his');
    // 3. Agent tasks: one line per agent, folded, with their state; never in his late count.
    assert.deepEqual(await agents(page).locator('.ph-agent__name').allInnerTexts(), ['Writer', 'Reviewer']);
    assert.match(await agents(page).locator('.ph-agent[data-agent] .ph-agent__counts').first().innerText(), /1 en cours.*1 à faire.*1 faite/);
    assert.equal(await agents(page).locator('.ph-task').count(), 0, 'folded by default');
    assert.match(await page.locator('.ph-meta').innerText(), /1 en retard/);
    await shot(section(page), `tasks-${tag}`);
    if (width === 1440 && theme === 'light') await shot(page, `page-${tag}`);
    // 4. The fold opens in place: the button does not move; then the rest shows.
    const before = await more.boundingBox();
    await more.click();
    assert.deepEqual(await more.boundingBox(), before, 'the fold does not move when it opens');
    assert.equal(await his(page).locator('[data-group="more"] .ph-task').count(), 4);
    await more.click();
    // 5. Writer's line opens its tasks: done with its proof link, in progress, to do.
    const writerLine = agents(page).locator('.ph-agent__line', { hasText: 'Writer' });
    const lineBox = await writerLine.boundingBox();
    await writerLine.click();
    assert.deepEqual(await writerLine.boundingBox(), lineBox, 'the agent line does not move');
    const writerRows = agents(page).locator('.ph-agent').first().locator('.ph-task');
    assert.equal(await writerRows.count(), 3);
    const done = writerRows.filter({ hasText: 'Draft the press note' });
    assert.match(await done.innerText(), /fait/);
    assert.equal(await done.locator('a.task-link').getAttribute('href'), '/artifacts/sample-press-note', 'the proof link');
    assert.equal(await writerRows.locator('.ph-check').count(), 0, 'he never ticks an agent task');
    await page.waitForTimeout(250);
    await shot(section(page), `tasks-agents-open-${tag}`);
    await writerLine.click();
    // 6. The peek: why, origin with his words, done-when.
    if (width === 1440) {
      const title = his(page).locator('.task-title__open', { hasText: 'Confirm the catering order' });
      if (!(await title.count())) await more.click();
      await title.hover();
      await page.locator('.task-hint').filter({ hasText: 'caterer needs' }).waitFor({ state: 'visible' });
      if (theme === 'light') await shot(section(page), `hover-${tag}`);
    }
    const target = his(page).locator('.task-title__open', { hasText: 'Confirm the catering order' });
    if (!(await target.isVisible())) await more.click();
    await target.click();
    const peek = page.locator('[data-task-peek]');
    await peek.waitFor();
    assert.match(await peek.locator('[data-part="why"]').innerText(), /final number of guests/);
    assert.match(await peek.locator('[data-part="origin"]').innerText(), /Owner.*\n?.*traiteur avant jeudi[\s\S]*Notée par Writer/);
    assert.match(await peek.locator('[data-part="doneWhen"]').innerText(), /confirms the order/);
    await page.waitForTimeout(150);
    await shot(page, `peek-${tag}`);
    await page.keyboard.press('Escape');
    await peek.waitFor({ state: 'detached' });
    // An old row says « à préciser » for its missing parts.
    const old = his(page).locator('.task-title__open', { hasText: 'Call the sample venue' });
    await old.click();
    assert.match(await peek.locator('[data-part="why"]').innerText(), /à préciser/);
    await page.keyboard.press('Escape');
    // 7. No sideways scroll; text in the section is at least 14 px.
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `${tag}: no sideways scroll`);
    const small = await section(page).evaluate(root => [...root.querySelectorAll<HTMLElement>('*')].filter(node => node.childNodes.length && [...node.childNodes].some(child => child.nodeType === 3 && child.textContent!.trim())
      && node.offsetParent !== null && parseFloat(getComputedStyle(node).fontSize) < 14).map(node => `${node.className}:${getComputedStyle(node).fontSize}`));
    assert.deepEqual(small, [], `${tag}: text at least 14 px`);
    // 8. #376: « You owe » shows cards only; the header counts questions only; All is the first filter chip.
    await page.goto(`${bench.base}/inbox`);
    await page.locator('.inbox-card-pane, .inbox-zero').first().waitFor();
    await page.waitForTimeout(300);
    // #443: the header counts questions only; the Activity link left with the chip (« Nouveau » is the bell and the Inbox tab).
    assert.equal((await headerLine(page)), '1 question', `${tag}: the header counts questions only`);
    assert.equal(await page.locator('[data-activity-link], [data-chip="activity"]').count(), 0, `${tag}: no Activity link or chip`);
    assert.equal(await page.locator('[data-inbox-tasks], .inbox-tasks-link, .itask').count(), 0, `${tag}: no task in You owe`);
    await shot(page, `inbox-card-${tag}`);
    await page.locator('.inbox-list-toggle').click();
    await page.locator('.inbox__group').first().waitFor();
    assert.deepEqual(await page.locator('.inbox-focus button:not([data-chip])').allInnerTexts(), ['Tout', 'Bloquant', 'À décider & Apprendre'], `${tag}: All first, then the two queues (Lot 3)`);
    assert.equal(await page.locator('.inbox__group[data-queue]').count(), 1, `${tag}: the list holds the card's queue only`);
    for (const title of ['Call the sample venue', 'Confirm the catering order', 'Prepare the guest badges'])
      assert.equal(await page.getByText(title).count(), 0, `${tag}: « ${title} » is not in the Inbox`);
    await page.waitForTimeout(200);
    await shot(page, `inbox-${tag}`);
    // 9. #443 « Nouveau » (was the #376 Activity chip): the tab after « Pour toi »; the bell's count; full width (no card pane);
    // his tasks recorded by an agent say « pour toi »; opening it marks nothing.
    const tab = page.locator('[data-tab="new"]');
    assert.equal(await page.locator('.inbox-toolbar__tabs > .inbox-tab').nth(1).getAttribute('data-tab'), 'new', `${tag}: Nouveau is right after Pour toi`);
    assert.equal(await tab.locator('.inbox-tab__count').innerText(), '8', `${tag}: eight unseen (seven rows and the card)`);
    assert.equal(await page.locator('[data-nouveau-bell]:visible [data-nouveau-count]').innerText(), '8', `${tag}: the bell shows the same number`);
    await tab.click();
    const panel = page.locator('[data-nouveau="page"]');
    await panel.locator('.nv-row').first().waitFor();
    assert.equal(await page.locator('.inbox-card-pane').count(), 0, `${tag}: no card pane`);
    const rows = await panel.locator('.nv-row').evaluateAll(nodes => nodes.map(node => `${node.getAttribute('data-kind')}:${node.querySelector('.nv-row__title')?.textContent}`));
    assert.deepEqual([...rows].sort(), ['card:Keep the sample poster size?', 'task-done:Draft the press note', 'task:Call the sample venue', 'task:Confirm the catering order', 'task:Prepare the guest badges',
      'task:Sign the sample form', 'task:Sort the photo folder', 'ticket:#41 Sample export keeps its filters'], `${tag}: rows ${rows}`);
    assert.equal(await panel.locator('.nv-row[data-kind="task"] [data-for-you]').count(), 3, `${tag}: his tasks recorded by an agent say « pour toi »`);
    assert.equal(await panel.locator('.nv-row[data-kind="card"] [data-for-you]').count(), 1, `${tag}: the card waits for him`);
    assert.equal(await panel.locator('.nv-row', { hasText: 'Confirm the catering order' }).locator('[data-for-you]').innerText(), 'Ta tâche', 'his task says what to do');
    assert.doesNotMatch(await panel.innerText(), /à préciser|to be stated/, `${tag}: no « à préciser » on a row`);
    if (width === 1440) {
      const box = await panel.locator('.nv-row').first().boundingBox();
      assert.ok(box && box.height < 50, `${tag}: one line per row (${box?.height})`);
    }
    await page.waitForTimeout(200);
    await shot(page, `nouveau-${tag}`);
    await page.reload();
    await panel.locator('.nv-row').first().waitFor();
    assert.equal(await tab.locator('.inbox-tab__count').innerText(), '8', `${tag}: opening Nouveau marked nothing`);
    await made.close();
    checks.push(`${tag}: no prefix, five + 4 autres, Aux agents folded per agent, proof link, peek parts; Inbox: cards only, All first; Nouveau: tab after Pour toi, 8 rows, « pour toi » x4, full width, opening marks nothing`);
  }
  // 10. #443 « Nouveau » (was Activity): an opened row is seen; a ticked task leaves; « Tout marquer vu »; the seen list; a new task is new again; no badge moves.
  {
    const { made, page } = await context(1440, 'light');
    await page.goto(`${bench.base}/inbox?tab=new`);
    const panel = page.locator('[data-nouveau="page"]'), count = page.locator('[data-tab="new"] .inbox-tab__count'), badge = page.locator('.nav__badge').first();
    await panel.locator('.nv-row').first().waitFor();
    assert.equal(await badge.innerText(), '1', 'the sidebar Inbox badge counts the one card');
    await panel.locator('.nv-row__main', { hasText: 'Confirm the catering order' }).click();
    await page.waitForURL(/\/work\/item\//);
    await page.goto(`${bench.base}/inbox?tab=new`);
    await panel.locator('.nv-row').first().waitFor();
    // His task is opened and seen; its action is still open, so it stays in « À toi d'agir », greyed (#443).
    await panel.locator('.nv-row.is-seen', { hasText: 'Confirm the catering order' }).waitFor();
    assert.equal(await count.innerText(), '7');
    await open(page);
    await his(page).locator('.ph-task', { hasText: 'Sign the sample form' }).locator('.ph-check').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.ph-task')].every(row => !row.textContent?.includes('Sign the sample form') || row.classList.contains('is-done')));
    await page.goto(`${bench.base}/inbox?tab=new`);
    await panel.locator('.nv-row').first().waitFor();
    assert.equal(await panel.getByText('Sign the sample form').count(), 0, 'a ticked task never shows in Nouveau');
    assert.equal(await count.innerText(), '6');
    await panel.getByRole('button', { name: 'Tout marquer vu' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-tab="new"] .inbox-tab__count'));
    assert.equal(await count.count(), 0, 'no count once all is seen');
    await page.reload();
    await panel.locator('.nv-row').first().waitFor();
    assert.equal(await panel.locator('.nv-group .nv-row').count(), await panel.locator('[data-project="for-you"] .nv-row.is-seen').count(), 'only open actions stay, greyed');
    const seenFold = panel.locator('[data-fold="seen"]');
    assert.match(await seenFold.innerText(), /Voir les éléments déjà vus/);
    await seenFold.click();
    assert.equal(await panel.locator('[data-group="seen"] .nv-row').count(), 4, 'the seen list: the four marked rows that only inform');
    await shot(page, 'nouveau-seen-1440-light');
    await page.waitForTimeout(5);
    (board as unknown as { recordTask(input: Record<string, unknown>, recorder: { sessionId: string; name: string }, owner: null): BoardRequest }).recordTask({ requestId: randomUUID(),
      title: 'Print the sample programme', projectId: project.id, why: 'Guests need a programme.', doneWhen: 'The programme is printed.', origin: { by: 'Owner', at: today } }, writerCaller, null);
    await page.reload();
    await panel.locator('.nv-row', { hasText: 'Print the sample programme' }).waitFor();
    assert.equal(await count.innerText(), '1');
    assert.equal(await badge.innerText(), '1', 'Nouveau never moved the sidebar Inbox badge');
    // No card, open tasks: « You owe » shows its empty state alone; the header says 0 questions.
    const card = bench.service.attention.list().find(request => request.text === 'Keep the sample poster size?')!;
    bench.service.attention.close(card.id, card.revision, card.contentHash, 'user');
    await page.goto(`${bench.base}/inbox`);
    await page.locator('.inbox-zero').waitFor();
    assert.equal((await headerLine(page)), '0 questions');
    assert.equal(await page.locator('.inbox-zero .nv-row, [data-inbox-tasks]').count(), 0, 'nothing else in You owe');
    await shot(page, 'inbox-empty-1440-light');
    checks.push('Nouveau: opened row seen and kept greyed (open action), ticked task gone, mark all keeps only open actions, seen list of 4, a new task is new again, badge unchanged; You owe empty alone');
    await made.close();
  }
  console.error(`task-owner-365: ${checks.length} check groups pass:\n- ${checks.join('\n- ')}\nCaptures in ${out}`);
}
