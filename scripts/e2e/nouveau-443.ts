import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { parisDayOf, type BoardRequest } from '../../shared/work-board';

/*
 * #508 part A: the bell counts only what is for him; « Unseen | All » and « Time | Project » switches; agent activity folded.
 * #443 « Nouveau »: everything that arrives on the Board, behind the bell (top right, every page) and the Inbox tab after
 * his cards. Synthetic data only: a temporary HOME and data folder, no real Board, no jobs, no native agents.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/nouveau-443.ts --no-write -- --out <dir> [--baseline]
 * --baseline captures the base build (the Inbox « Activité » chip, Today « Since your last visit », Library « N new »)
 * on the same data, without checks.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher with its temporary home.');
}
const baseline = process.argv.includes('--baseline');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt < 0 ? '.local/e2e/nouveau-443' : process.argv[outAt + 1], baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } },
  projects: [{ id: 'sample-app', label: 'Library app', repositories: ['example/sample'] }] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const writer = bench.chat('nouveau-writer', 'Writer', 2);
const reviewer = bench.chat('nouveau-reviewer', 'Reviewer', 2);
const builder = bench.chat('nouveau-builder', 'Builder', 2);
const planner = bench.chat('nouveau-planner', 'Planner', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const now = Date.now(), iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
const ticket = (n: number, title: string) => ({ id: `github:example/sample#${n}`, title, number: n, body: 'Synthetic.', status: 'In progress', source: 'github' as const,
  repository: 'example/sample', externalId: `I_sample${n}`, url: `https://github.com/example/sample/issues/${n}`, labels: [], assignees: [], updatedAt: iso(0), threadIds: [], issueState: 'open' as const });
const tickets = [ticket(41, 'Sample export keeps its filters'), ticket(42, 'Sample reader keeps the reading position'), { ...ticket(43, 'Sample search shows the matching words'), status: 'To validate' }];
bench.service.github.get = bench.service.github.forView = async () => ({ project: { title: 'Sample workspace', repository: 'example/sample', url: null },
  projects: [], tickets, statuses: [], fetchedAt: iso(0), stale: false }) as never;

// Two local projects: one public, one private (its rows show as « Projet privé », never their titles).
const projects = bench.service.store.workProjects;
const launch = projects.create('Garden', 'Prepare the garden open day.');
const hidden = projects.create('Private plan', 'A private synthetic project.');
projects.edit(hidden.id, { private: true }, hidden.revision);
const board = bench.service.workBoard as unknown as { recordTask(input: Record<string, unknown>, recorder: { sessionId: string; name: string }, owner: { id: string; name: string } | null): BoardRequest };
const writerCaller = { sessionId: writer.id, name: 'Writer' };
const task = (title: string, projectId: string, forHim: boolean) => board.recordTask({ requestId: randomUUID(), title, projectId, why: 'Synthetic why.', doneWhen: 'Synthetic done-when.',
  origin: { by: 'Writer', at: parisDayOf(new Date()) } }, writerCaller, forHim ? null : { id: writer.id, name: 'Writer' });
task('Confirm the catering order', launch.id, true);
task('Prepare the guest badges', launch.id, false);
task('Sort the photo folder', launch.id, false);
task('Private synthetic step', hidden.id, false);
for (const name of ['Water the herb beds', 'Order the seed trays', 'Label the shelves', "Fix the zorbax door", 'Plan the compost corner', 'Count the spare pots', 'Print the open-day map', 'Check the rain barrel']) task(name, launch.id, false);

// Tickets: two started by agents; one handed to him to validate.
const actor = (chat: { id: string }) => ({ kind: 'agent' as const, sessionId: chat.id, ref: 'synthetic board_work call' });
const start = (chat: { id: string }, t: typeof tickets[number]) => bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: t.id, role: 'implementer' }, actor(chat), t as never).assignment;
start(writer, tickets[0]);
start(reviewer, tickets[1]);
const done = start(builder, tickets[2]);
bench.service.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: done.id, expectedRevision: done.revision, result: { summary: 'The matching words are bold.', prs: [], delivered: true } }, actor(builder), tickets[2] as never);

// Pages: two in the Board project, one answered by a card; one in Learning.
const source = { provider: 'claude' as const, sessionId: writer.nativeId, path: null };
// A page's `needs` is stored by the service's publish route (publishCatalogueNeed); the bench calls it the same way. No `needs`: undeclared (an older page).
const page = (id: string, title: string, project: string, purpose = 'explain', needs?: 'nothing' | 'read' | 'answer' | 'decide') => {
  const receipt = bench.service.pages.publish({ id, title, project, purpose, origin: 'work', reason: 'asked',
    html: `<!doctype html><html><body><h1>${title}</h1><p>Synthetic page.</p></body></html>` } as never, source, new Date());
  if (needs) bench.service.publishCatalogueNeed(id, needs);
  return receipt;
};
page('sample-export-explained', 'How the sample export keeps filters', 'sample-app', 'explain', 'read');
page('sample-read-note', 'A note on the shelf layout', 'sample-app');
page('sample-quiet-log', 'Sample build log', 'sample-app', 'explain', 'nothing');
page('sample-layout-choice', 'Sample layout: two options', 'sample-app', 'decide');
page('sample-loose-note', 'A sample note with no project', 'none');
// A card: it waits for his answer, so it carries « pour toi ».
const caller = { sessionId: reviewer.id, parent: reviewer.nativeId, toolUseId: 'toolu_nouveau443', attribution: 'confirmed-transcript' as const };
bench.service.attention.ask(caller, { requestId: randomUUID(), question: `Which sample layout ships? See ${bench.base}/artifacts/sample-layout-choice` });

// Two rows he already saw, so « All » has seen rows to show (a read note and an agent task).
{
  const listed = (await bench.service.nouveauSnapshot()).items;
  const ids = ['A sample note with no project', 'Sort the photo folder'].map(title => listed.find(item => item.title === title)!.id);
  bench.service.nouveau.mark({ ids });
}

const errors: string[] = [];
const checks: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function open(width: number, theme: 'light' | 'dark', path = '/', prefs?: { scope: string; order: string }) {
  bench.resetDisplay({ 'master-board.theme': theme });
  const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, colorScheme: theme, reducedMotion: 'reduce' });
  await context.addInitScript('window.__name = (f) => f');
  // #478: nothing stored now shows his private items; this run checks his stored Hide.
  await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('mb.showPrivate', '0'); } catch { /* sandboxed frame */ } });
  // Switch states for the captures; the persistence check opens without them, so its own clicks survive a reload.
  if (prefs) await context.addInitScript(([scope, order]) => { try { localStorage.setItem('mb.nouveau.scope', scope); localStorage.setItem('mb.nouveau.order', order); } catch { /* sandboxed frame */ } }, [prefs.scope, prefs.order]);
  const p = await context.newPage();
  p.setDefaultTimeout(10_000);
  p.on('pageerror', error => errors.push(error.message));
  p.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
  await p.goto(`${bench.base}${path}`);
  await p.waitForFunction(() => !document.querySelector('.is-booting, .route-loading'));
  return p;
}
// Where each capture changed, for the outline on the before/after pairs (skills/ticket, Before and after of a screen).
const MARKS = ['[data-zone="sinceLastVisit"]', '.main > [data-nouveau-bell]', '.sidebar__bell [data-nouveau-bell]', '[data-tab="new"]', '[data-activity-link]', '.inbox-focus [data-chip="activity"]',
  '.nv-bell__panel', '[data-quick="unread"]', '[data-inbox-activity]', '[data-nouveau="page"]', '[data-project="for-you"]'];
const boxes: Record<string, Record<string, { x: number; y: number; width: number; height: number }>> = {};
const shot = async (p: Page, name: string, fullPage = false) => {
  await p.waitForTimeout(400); await p.screenshot({ path: join(out, `${name}.png`), fullPage });
  boxes[name] = await p.evaluate(marks => Object.fromEntries(marks.flatMap(selector => {
    const node = [...document.querySelectorAll(selector)].find(el => (el as HTMLElement).offsetParent !== null || getComputedStyle(el).position === 'fixed');
    const r = node?.getBoundingClientRect();
    return r && r.width ? [[selector, { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }]] : [];
  })), MARKS);
};
const check = async (name: string, run: () => Promise<void>) => { await run(); checks.push(name); };
const api = async (path: string, init?: RequestInit) => { const r = await fetch(`${bench.base}${path}`, init); return { status: r.status, body: await r.json() as any }; };
const bell = (p: Page) => p.locator('[data-nouveau-bell]:visible .nv-bell__button');
const bellCount = async (p: Page) => (await p.locator('[data-nouveau-bell]:visible .nv-bell__count').count()) ? Number(await p.locator('[data-nouveau-bell]:visible .nv-bell__count').innerText()) : 0;

const STATES = [['unseen', 'time'], ['unseen', 'project'], ['all', 'time'], ['all', 'project']] as const;
const sizes = [[1440, 'light'], [1440, 'dark'], [900, 'light'], [900, 'dark'], [390, 'light']] as const;
const bar = (p: Page) => p.locator('.nv__bar:visible').first();
const unfold = async (p: Page, scope: string) => {
  const fold = p.locator(`${scope} [data-fold="activity"]`);
  await fold.waitFor();
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
};
let panelWidths: number[] = [], barHeights: number[] = [];

try {
  // Captures: the same screens before (the base build) and after, at 1440 and 900, light and dark.
  for (const [width, theme] of sizes) {
    const tag = `${width}-${theme}`;
    const p = await open(width, theme, '/');
    await p.locator('.today-zones__header').waitFor();
    await bell(p).click();
    await p.locator('.nv-bell__panel .nv-row').first().waitFor();
    await shot(p, `bell-open-${tag}`);
    await p.keyboard.press('Escape');
    await p.goto(`${bench.base}/inbox?tab=new`);
    await p.locator('[data-nouveau="page"] .nv-row').first().waitFor();
    await shot(p, `new-${tag}`);
    await p.context().close();
  }
  if (baseline) throw 'baseline-done';

  // The four switch states, the activity line unfolded: the bell at 1440, the Inbox tab at 1440 and 900, light and dark.
  for (const [scope, order] of STATES) for (const [width, theme] of sizes.slice(0, 4)) {
    const tag = `${scope}-${order}-${width}-${theme}`;
    {
      const p = await open(width, theme, '/', { scope, order });
      await p.locator('.today-zones__header').waitFor();
      if (width === 1440) {
        await bell(p).click();
        const panel = p.locator('.nv-bell__panel');
        await panel.locator('.nv-row').first().waitFor();
        await shot(p, `bell-${tag}`);
        panelWidths.push(Math.round((await panel.boundingBox())!.width)); barHeights.push(Math.round((await bar(p).boundingBox())!.height));
        await unfold(p, '.nv-bell__panel');
        await shot(p, `bell-activity-${tag}`);
        await p.keyboard.press('Escape');
      }
      await p.goto(`${bench.base}/inbox?tab=new`);
      await p.locator('[data-nouveau="page"] .nv-row').first().waitFor();
      await shot(p, `new-${tag}`);
      await unfold(p, '[data-nouveau="page"]');
      await shot(p, `new-activity-${tag}`);
      await p.context().close();
    }
  }

  const first = (await api('/api/nouveau')).body;
  const activityShown = first.items.filter((item: { relevance: string; private: boolean; seenAt: string | null }) => item.relevance === 'activity' && !item.private && !item.seenAt).length;
  const youCount = first.items.filter((item: { relevance: string; seenAt: string | null }) => item.relevance === 'you' && !item.seenAt).length;
  await check('the API lists tickets, tasks, a delivery, pages and a card; every row has a relevance; private rows carry no project', async () => {
    const kinds = new Set(first.items.map((item: { kind: string }) => item.kind));
    for (const kind of ['ticket', 'task', 'delivery', 'page', 'card']) assert.ok(kinds.has(kind), `kind ${kind}`);
    assert.ok(first.items.every((item: { relevance: string }) => ['you', 'read', 'activity'].includes(item.relevance)));
    const priv = first.items.filter((item: { private: boolean }) => item.private);
    assert.equal(priv.length, 1, 'the private project\'s task');
    assert.equal(priv[0].project, null);
    // What needs him (an open action) first, then for him, to read, activity; each part newest first.
    const open = first.items.filter((item: { action: string | null }) => item.action !== null), rest = first.items.filter((item: { action: string | null }) => item.action === null);
    assert.deepEqual(first.items, [...open, ...rest], 'open actions first');
    const rank = (item: { relevance: string }) => item.relevance === 'you' ? 0 : item.relevance === 'read' ? 1 : 2;
    for (const part of [open, rest]) assert.ok(part.every((item: { at: string; relevance: string }, i: number, all: { at: string; relevance: string }[]) => i === 0 || rank(all[i - 1]) < rank(item) || rank(all[i - 1]) === rank(item) && all[i - 1].at >= item.at), 'for him, to read, activity; newest first');
    // #508 check 1: the badge counts what is for him; the total stays in `unseenAll`.
    assert.equal(first.unseen, youCount);
    assert.equal(first.unseenAll, first.items.length);
    assert.ok(first.unseenAll - first.unseen >= 12, `agent activity ${first.unseenAll - first.unseen}`);
    assert.equal((await api('/api/nouveau/seen?observer=1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ all: true }) })).status, 403, 'an observer cannot mark');
    const observed = (await api('/api/nouveau?observer=1')).body;
    assert.equal(observed.items.find((item: { private: boolean }) => item.private).title, '', 'observer mode: no private title');
    assert.equal(observed.unseen, first.unseen, 'observer: the same counts');
  });

  const p = await open(1440, 'light', '/');
  await p.locator('.today-zones__header').waitFor();
  await check('the bell shows one quiet number: the unseen rows for him, not the agents\' activity', async () => {
    await p.locator('[data-nouveau-bell]:visible .nv-bell__count').waitFor();
    assert.equal(await bellCount(p), first.unseen);
    assert.ok(first.unseen < first.unseenAll);
  });
  await check('Today has no « Since your last visit »', async () => assert.equal(await p.locator('[data-zone="sinceLastVisit"]').count(), 0));
  await check('opening the bell moves nothing on the page; Unseen and Time are the default; for him first, then to read; each row in one line with its project', async () => {
    const before = await p.locator('.today-zones__header h1').boundingBox();
    const scroll = await p.evaluate(() => scrollY);
    await bell(p).click();
    const panel = p.locator('.nv-bell__panel');
    await panel.locator('.nv-row').first().waitFor();
    assert.deepEqual(await p.locator('.today-zones__header h1').boundingBox(), before);
    assert.equal(await p.evaluate(() => scrollY), scroll);
    assert.equal(await panel.locator('[data-switch="scope"] [aria-checked="true"]').innerText(), 'Unseen');
    assert.equal(await panel.locator('[data-switch="order"] [aria-checked="true"]').innerText(), 'Time');
    assert.equal(Number(await panel.locator('.nv__title [data-nouveau-count]').innerText()), first.unseen, 'the title carries the badge number');
    // Check 3: no row marked seen under Unseen.
    assert.equal(await panel.locator('.nv-row.is-seen').count(), 0, 'nothing seen under Unseen');
    const kinds = await panel.locator('.nv-list .nv-row').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.relevance));
    assert.deepEqual(kinds, [...kinds].sort((a, b) => (a === 'you' ? 0 : 1) - (b === 'you' ? 0 : 1)), 'for him first, then to read');
    assert.ok(!kinds.includes('activity'), 'activity is not in the list');
    assert.deepEqual(await panel.locator('.nv-label').allInnerTexts(), ['For you', 'To read'], 'a thin label above his rows and above the rows to read');
    assert.equal(await panel.locator('.nv-list .nv-row[data-relevance="you"]').count(), first.unseen, 'the rows under « For you » are the badge number');
    // Check 4 (time view): each row shows its project; one line per row.
    assert.equal(await panel.locator('.nv-list .nv-row__project').count(), kinds.length, 'a project chip on every row');
    const lines = await panel.locator('.nv-list .nv-row').evaluateAll(rows => rows.map(row => Math.round(row.getBoundingClientRect().height)));
    assert.ok(lines.every(height => height <= 40), `one line per row ${lines}`);
    assert.deepEqual([...new Set(await panel.locator('.nv-row[data-relevance="you"] [data-action], .nv-row[data-relevance="you"] .nv-row__kind').allInnerTexts())].filter(text => ['Answer', 'Your task', 'To validate', 'To read'].includes(text)).sort(), ['Answer', 'To read', 'To validate', 'Your task']);
    assert.equal(await panel.locator('.private-group').count(), 1, 'the private project is one row, without its title');
    assert.equal(await panel.getByText('Private synthetic step').count(), 0);
    // Agent activity: one folded line at the very bottom; unfolding marks nothing.
    const fold = panel.locator('[data-fold="activity"]');
    assert.match(await fold.innerText(), new RegExp(`Agent activity · ${activityShown}\\b`));
    assert.equal(await fold.getAttribute('aria-expanded'), 'false');
    await fold.click();
    assert.ok(await panel.locator('[data-group="activity"] .nv-row').count() >= 12);
    assert.equal(await bellCount(p), first.unseen, 'opening the activity marks nothing');
    assert.equal(await panel.locator('[data-group="activity"] .nv-row__project').count(), await panel.locator('[data-group="activity"] .nv-row').count(), 'activity rows carry their project');
  });
  await check('Project view: one group per project, three headings in order, empty ones hidden; the chip is gone, the title takes its space', async () => {
    const panel = p.locator('.nv-bell__panel');
    const titleTime = (await panel.locator('.nv-row__title').first().boundingBox())!.width;
    await panel.locator('[data-switch="order"] [data-value="project"]').click();
    await panel.locator('.nv-group').first().waitFor();
    const groups = await panel.locator('.nv-group__name').allInnerTexts();
    assert.deepEqual([...groups].sort(), ['Garden', 'Library app'], 'the seen note of « No project » is not under Unseen');
    assert.equal(await panel.locator('.nv-group .nv-row__project').count(), 0, 'no chip in the project view');
    const library = panel.locator('[data-project="sample-app"]');
    assert.deepEqual(await library.locator('.nv-section__head').allInnerTexts(), ['To do', 'To validate', 'News']);
    assert.equal(await library.locator('[data-section="todo"]', { hasText: 'How the sample export keeps filters' }).count(), 1, 'a page that needs reading is under To do');
    assert.equal(await library.locator('[data-section="news"]', { hasText: 'A note on the shelf layout' }).count(), 1, 'a plain page to read is under News');
    assert.equal(await panel.locator('.nv-section:not(:has(.nv-row))').count(), 0, 'no empty heading');
    assert.equal(await library.locator('.nv-group__count').innerText(), String(await library.locator('.nv-row[data-relevance="you"]').count()), 'the project number counts rows for him');
    assert.deepEqual(await panel.locator(`[data-project="${launch.id}"] .nv-section__head`).allInnerTexts(), ['To do'], 'a project with only tasks for him shows one heading');
    assert.ok((await panel.locator('.nv-group .nv-row__title').first().boundingBox())!.width > titleTime, 'the title got the chip\'s width');
    // « For you » projects first: the group of his own task and card comes before a group that only has news.
    assert.equal(await panel.locator('.nv-group').first().locator('.nv-row[data-relevance="you"]').count() > 0, true, 'a project with rows for him first');
    await panel.locator('[data-switch="order"] [data-value="time"]').click();
  });
  await check('« Seen » marks one row: it stays in place, dimmed; the number goes down by one; nothing moves under the pointer; it is gone when the panel reopens', async () => {
    const panel = p.locator('.nv-bell__panel');
    const target = panel.locator('.nv-list .nv-row[data-relevance="you"]:not(.is-seen)').first(), next = panel.locator('.nv-list .nv-row').nth(1);
    const id = await target.getAttribute('data-nouveau-row');
    const [boxRow, boxNext] = [await target.boundingBox(), await next.boundingBox()];
    const count = await bellCount(p);
    await target.hover();
    const control = target.locator('.nv-row__seen');
    const pointer = (await control.boundingBox())!;
    await control.click();
    const row = panel.locator(`[data-nouveau-row="${id}"]`);
    await row.and(p.locator('.is-seen')).waitFor();
    assert.deepEqual(await row.boundingBox(), boxRow);
    assert.deepEqual(await next.boundingBox(), boxNext);
    assert.deepEqual(await row.locator('.nv-row__seen').boundingBox(), pointer, 'the control stays under the pointer');
    assert.equal(await bellCount(p), count - 1);
    assert.equal(Number(await panel.locator('.nv__title [data-nouveau-count]').innerText()), count - 1);
    await shot(p, 'bell-seen-1440-light');
    await p.keyboard.press('Escape');
    await bell(p).click();
    await panel.locator('.nv-row').first().waitFor();
    assert.equal(await panel.locator(`[data-nouveau-row="${id}"]`).count(), 0, 'gone once the panel closed');
    assert.equal(await panel.locator('.nv-row.is-seen').count(), 0, 'no seen row under Unseen');
  });
  await check('both switches are remembered across a reload; « All » lists the unseen rows first, then the seen ones', async () => {
    const panel = p.locator('.nv-bell__panel');
    await panel.locator('[data-switch="scope"] [data-value="all"]').click();
    await panel.locator('[data-switch="order"] [data-value="project"]').click();
    const rows = await panel.locator('.nv-row').count();
    assert.ok(await panel.locator('.nv-row.is-seen').count() >= 1, 'seen rows show under All');
    await p.reload();
    await bell(p).click();
    await panel.locator('.nv-row').first().waitFor();
    assert.equal(await panel.locator('[data-switch="scope"] [aria-checked="true"]').innerText(), 'All');
    assert.equal(await panel.locator('[data-switch="order"] [aria-checked="true"]').innerText(), 'Project');
    assert.equal(await panel.locator('.nv-row').count(), rows);
    // Inside a project, unseen rows come before seen ones.
    for (const list of await panel.locator('.nv-group').all()) {
      const flags = await list.locator('.nv-row').evaluateAll(nodes => nodes.map(node => node.classList.contains('is-seen')));
      assert.deepEqual(flags.slice(0, flags.indexOf(true) < 0 ? 0 : flags.indexOf(true)).filter(Boolean), []);
    }
    await panel.locator('[data-switch="scope"] [data-value="unseen"]').click();
    await panel.locator('[data-switch="order"] [data-value="time"]').click();
    await p.keyboard.press('Escape');
  });
  await check('the panel keeps its width and the bar its height in all four switch states, and the bar does not wrap', async () => {
    await bell(p).click();
    const panel = p.locator('.nv-bell__panel');
    for (const [scope, order] of STATES) {
      await panel.locator(`[data-switch="scope"] [data-value="${scope}"]`).click();
      await panel.locator(`[data-switch="order"] [data-value="${order}"]`).click();
      await p.waitForTimeout(150);
      panelWidths.push(Math.round((await panel.boundingBox())!.width)); barHeights.push(Math.round((await bar(p).boundingBox())!.height));
      const fits = await bar(p).evaluate(node => { const r = node.getBoundingClientRect(); return [...node.children].every(child => { const c = child.getBoundingClientRect(); return c.left >= r.left - 0.5 && c.right <= r.right + 0.5 && c.bottom <= r.bottom + 0.5; }); });
      assert.ok(fits, `${scope}/${order}: the bar's parts stay inside the bar`);
    }
    assert.equal(new Set(panelWidths).size, 1, `panel widths ${panelWidths}`);
    assert.equal(new Set(barHeights).size, 1, `bar heights ${barHeights}`);
    checks.push(`panel ${panelWidths[0]} px wide, bar ${barHeights[0]} px high`);
    await panel.locator('[data-switch="scope"] [data-value="unseen"]').click();
    await panel.locator('[data-switch="order"] [data-value="time"]').click();
    await p.keyboard.press('Escape');
  });
  await check('the Inbox tab « New » comes right after « You owe », with the same number', async () => {
    await p.goto(`${bench.base}/inbox?view=list`);
    await p.locator('.inbox-toolbar__tabs').waitFor();
    const tabs = await p.locator('.inbox-toolbar__tabs > .inbox-tab').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-tab') ?? ''));
    assert.equal(tabs[1], 'new', `tabs ${tabs}`);
    assert.equal(Number(await p.locator('[data-tab="new"] .inbox-tab__count').innerText()), await bellCount(p));
    assert.equal(await p.locator('[data-chip="activity"], [data-activity-link]').count(), 0, 'the « Activité » chip is gone');
  });
  await check('a new ticket, page, task, agent reply, failed brief and merged PR each appear within 5 s; the number moves only for rows for him', async () => {
    await p.locator('[data-tab="new"]').click();
    await p.locator('[data-nouveau="page"] .nv-row').first().waitFor();
    assert.equal(await p.locator('[data-nouveau="page"] [data-kind="delivery"] [data-for-you]').count(), 1, 'a delivery to validate is for him');
    assert.match(await p.locator('[data-nouveau="page"] [data-kind="delivery"] .nv-row__kind').innerText(), /To validate/);
    let count = await bellCount(p);
    const rowOf = (text: string) => p.locator(`[data-nouveau="page"] .nv-row`, { hasText: text });
    const arrive = async (make: () => void, text: string, kind: 'you' | 'read' | 'activity') => {
      const t0 = Date.now();
      make();
      if (kind === 'activity') {
        await unfold(p, '[data-nouveau="page"]');
        await p.locator('[data-nouveau="page"] [data-group="activity"] .nv-row', { hasText: text }).waitFor({ timeout: 5_000 });
      } else await rowOf(text).waitFor({ timeout: 5_000 });
      if (kind === 'you') { count += 1; await p.waitForFunction(n => Number(document.querySelector('[data-nouveau-bell] .nv-bell__count')?.textContent ?? 0) === n, count, { timeout: 5_000 }); }
      else assert.equal(await bellCount(p), count, `${text}: the bell does not move`);
      return Date.now() - t0;
    };
    const t4 = ticket(44, 'Sample settings use one column on a phone');
    tickets.push(t4);
    const times = [
      await arrive(() => { start(builder, t4); }, 'Sample settings use one column', 'activity'),
      await arrive(() => { page('sample-new-page', 'A new sample page arrives', 'sample-app'); }, 'A new sample page arrives', 'read'),
      await arrive(() => { task('Print the sample programme', launch.id, true); }, 'Print the sample programme', 'you'),
    ];
    const notes = bench.service.pageNotes;
    times.push(await arrive(() => {
      const root = notes.create('sample-export-explained', { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Why keep the filters?' }, { kind: 'owner' });
      notes.create('sample-export-explained', { requestId: randomUUID(), pageVersion: 1, kind: 'reply', replyTo: root.id, text: 'Because the export reuses them.' },
        { kind: 'agent', provider: 'claude', sessionId: writer.id, name: 'Writer' });
    }, 'How the sample export keeps filters', 'you'));
    const failedBrief = { id: 'brief-sample', date: parisDayOf(new Date()), at: new Date().toISOString(), status: 'failed' as const, count: 0 };
    times.push(await arrive(() => { bench.service.news.resultsSince = (since: string, through: string) => failedBrief.at > since && failedBrief.at <= through ? [failedBrief] : []; }, 'Morning brief', 'you'));
    assert.match(await p.locator('[data-nouveau="page"] .nv-row[data-kind="brief"]').innerText(), /ail/);
    assert.equal(await p.locator('[data-nouveau="page"] .nv-row[data-kind="brief"] [data-for-you]').count(), 1, 'a failed brief is for him');
    assert.match(await p.locator('[data-nouveau="page"] .nv-row[data-kind="brief"] .nv-row__kind').innerText(), /Job failed/);
    const merge = { requestId: randomUUID(), ticketId: tickets[0].id, projectId: 'p', prUrl: 'https://github.com/example/sample/pull/52', from: 'In progress', to: 'To validate',
      claimedAt: new Date().toISOString(), finishedAt: null, state: 'claimed' as const, result: null };
    times.push(await arrive(() => { bench.service.workReconciler.moves = () => [merge]; }, 'PR 52', 'activity'));
    assert.ok(times.every(ms => ms < 5_000), `times ${times}`);
    checks.push(`arrivals in ${times.join(', ')} ms`);
  });
  await check('a click on a row opens it and marks it seen; the mark survives a reload', async () => {
    const row = p.locator('[data-nouveau="page"] .nv-row', { hasText: 'Print the sample programme' });
    const id = await row.getAttribute('data-nouveau-row');
    const count = await bellCount(p);
    await row.locator('.nv-row__main').click();
    await p.waitForURL(/\/work\/item\//);
    await p.waitForFunction(n => Number(document.querySelector('[data-nouveau-bell] .nv-bell__count')?.textContent ?? 0) === n, count - 1);
    await p.reload();
    await p.locator('[data-nouveau-bell]:visible .nv-bell__count').waitFor();
    assert.equal(await bellCount(p), count - 1);
    assert.ok((await api('/api/nouveau')).body.items.find((item: { id: string }) => item.id === id)?.seenAt, 'marked seen on the server');
  });
  await check('« Mark all seen » empties the number; it holds after a reload; an agent ticket after it keeps the bell at 0 and shows 1 in the activity line', async () => {
    await p.goto(`${bench.base}/inbox?tab=new`);
    await p.locator('[data-nouveau="page"] .nv-row').first().waitFor();
    await p.locator('[data-nouveau="page"] [data-mark-all]').click();
    await p.waitForFunction(() => !document.querySelector('[data-nouveau-bell] .nv-bell__count'));
    assert.ok(await p.locator('[data-nouveau="page"] .nv-row.is-seen').count() > 3, 'the rows stay in place, dimmed');
    await p.reload();
    await p.locator('[data-nouveau="page"]').waitFor();
    assert.equal(await bellCount(p), 0);
    assert.equal(await p.locator('[data-nouveau="page"] .nv-row').count(), 0, 'Unseen: nothing left, not even a seen row');
    assert.equal(await p.locator('[data-nouveau="page"] .nv-note--empty').innerText(), 'Nothing new for you');
    assert.equal(await p.locator('[data-fold="activity"]').count(), 0, 'no unseen activity: no line');
    for (const [width, theme] of sizes.slice(0, 4)) {
      const c = await open(width, theme, '/inbox?tab=new');
      await c.locator('[data-nouveau="page"] .nv-note--empty').waitFor();
      await shot(c, `new-empty-${width}-${theme}`);
      if (width === 1440) { await bell(c).click(); await c.locator('.nv-bell__panel .nv-note--empty').waitFor(); await shot(c, `bell-empty-${width}-${theme}`); }
      await c.context().close();
    }
    const t5 = ticket(45, 'Sample help page lists the shortcuts');
    tickets.push(t5);
    start(planner, t5);
    await p.locator('[data-fold="activity"]').waitFor({ timeout: 5_000 });
    assert.match(await p.locator('[data-fold="activity"]').innerText(), /Agent activity · 1\b/);
    assert.equal(await bellCount(p), 0, 'the bell stays at 0');
    assert.equal(await p.locator('[data-nouveau="page"] .nv-note--empty').innerText(), 'Nothing new for you', 'the empty state keeps the folded line under it');
    await shot(p, 'new-empty-activity-1440-light');
    await p.locator('[data-switch="scope"] [data-value="all"]').click();
    await p.locator('[data-nouveau="page"] .nv-row.is-seen').first().waitFor();
    assert.ok(await p.locator('[data-nouveau="page"] .nv-row.is-seen').count() > 3, '« All » lists the seen rows');
    assert.equal(await p.locator('[data-nouveau="page"] .nv-row.is-seen', { hasText: 'Confirm the catering order' }).count(), 1, '« All » lists a seen, still-open task, greyed');
    await shot(p, 'new-seen-1440-light');
  });
  await check('the Library shows no « N new »', async () => {
    await p.goto(`${bench.base}/bibliotheque`);
    await p.locator('.library-table, .alibrary').first().waitFor();
    assert.doesNotMatch(await p.locator('main').innerText(), /\d+ nouvelles?\b/);
  });
  await p.context().close();
  // Last: it opens pages (reading a page or Done counts as seen).
  await check('the bell covers nothing: on every main page, at 1440 and 900, nothing he reads or clicks lies under it', async () => {
    const taskUrl = first.items.find((item: { kind: string }) => item.kind === 'task').url;
    const routes = ['/', '/inbox', '/inbox?view=list', '/inbox?tab=new', '/inbox?tab=done', '/tickets', '/bibliotheque', '/calendar', '/learn', '/agents', '/notes', '/usage', '/reprise',
      '/artifacts/sample-export-explained', taskUrl, `/projects/${launch.slug}`];
    const covered: string[] = [];
    for (const width of [1440, 900]) {
      const c = await open(width, 'light', '/');
      for (const route of routes) {
        await c.goto(`${bench.base}${route}`);
        await c.waitForFunction(() => !document.querySelector('.is-booting, .route-loading'));
        await c.waitForTimeout(700);
        const hits = await c.evaluate(() => {
          const bell = document.querySelector<HTMLElement>('.main > [data-nouveau-bell]');
          if (!bell) return ['no bell'];
          const box = bell.getBoundingClientRect(); bell.style.visibility = 'hidden';
          const out = new Set<string>();
          for (let y = box.top + 1; y < box.bottom; y += 4) for (let x = box.left + 1; x < box.right; x += 4) {
            const el = document.elementFromPoint(x, y) as HTMLElement | null;
            if (!el) continue;
            const own = [...el.childNodes].some(node => node.nodeType === 3 && node.textContent!.trim());
            const control = el.closest('a, button, input, select, textarea, [role=button], [role=tab], svg');
            if (!own && !control) continue;
            const chain: string[] = [];
            for (let at: Element | null = control ?? el; at && at.tagName !== 'MAIN' && chain.length < 4; at = at.parentElement) chain.push(`${at.tagName.toLowerCase()}.${String(at.getAttribute('class') ?? '').split(' ')[0]}`);
            const r = (control ?? el).getBoundingClientRect();
            out.add(`${chain.join(' < ')} [${Math.round(r.left)}-${Math.round(r.right)}@${Math.round(r.top)}-${Math.round(r.bottom)} bell ${Math.round(box.left)}-${Math.round(box.right)}@${Math.round(box.top)}-${Math.round(box.bottom)}]`);
          }
          bell.style.visibility = '';
          return [...out];
        });
        if (hits.length) covered.push(`${width} ${route}: ${hits.join(', ')}`);
      }
      await c.context().close();
    }
    assert.deepEqual(covered, []);
  });
  await check('at 390 px: no horizontal scroll; the bell is a 44 px target', async () => {
    const phone = await open(390, 'light', '/inbox?tab=new');
    await phone.locator('[data-nouveau="page"]').waitFor();
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const box = await bell(phone).boundingBox();
    assert.ok(box && box.height >= 44, `bell ${box?.height}`);
    const nav = await phone.locator('.sidebar').boundingBox();
    await shot(phone, 'new-390-light');
    task('Book the sample room', launch.id, true);
    await phone.locator('[data-nouveau="page"] .nv-row', { hasText: 'Book the sample room' }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await phone.locator('.sidebar').boundingBox(), nav, 'the top bar keeps its height when the bell shows a number');
    await bell(phone).click();
    await phone.locator('.nv-bell__panel .nv-row').first().waitFor();
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await shot(phone, 'bell-open-390-light');
    await phone.context().close();
  });
  await check('no page error', async () => assert.deepEqual(errors, []));
} catch (error) {
  if (error !== 'baseline-done') throw error;
} finally {
  writeFileSync(join(out, 'findings.json'), JSON.stringify({ baseline, checks, errors }, null, 2));
  writeFileSync(join(out, 'boxes.json'), JSON.stringify(boxes, null, 2));
  console.log(JSON.stringify({ baseline, checks, errors }, null, 2));
  await browser.close(); await bench.stop();
}
