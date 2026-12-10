import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Locator, type Page } from 'playwright-core';
import type { Ticket, TicketMove, TicketProject } from '../../shared/contracts';
import type { WorkAgent, WorkRequest } from '../../shared/work';
import type { DisplayValues } from '../../shared/display-preferences';

// Work Board and List, 15 Nov 2026: compact cards, Filter / Group / Display, swimlanes, quick add, folded Done, dense List,
// drag with the real mouse, observer read-only, phone swipe. Synthetic data only.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-pro-board.ts --no-write -- --out <directory>
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
if (outAt < 0 || !process.argv[outAt + 1] || process.argv[outAt + 1].startsWith('--')) throw Error('Pass --out <capture-directory>.');
const out = resolve(process.argv[outAt + 1]);
mkdirSync(out, { recursive: true });
// `--only drag,list` runs those stages (board, filter, group, display, list, drag, observer, todos); default all.
const onlyAt = process.argv.indexOf('--only');
const only = onlyAt >= 0 ? new Set(process.argv[onlyAt + 1].split(',')) : null;
const run = (stage: string) => !only || only.has(stage);
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const manager = bench.chat('sample-manager', 'Board manager', 4);
const helper = bench.chat('sample-helper', 'Codex helper', 3);
const coach = bench.chat('sample-coach', 'Coach', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831');
const now = new Date().toISOString();
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
const projects: TicketProject[] = [{ id: 'sample:board', title: 'Sample board', number: 1, url: '', statuses, available: true }];
const mk = (n: number, title: string, status: string): Ticket => ({
  id: `github:example/sample#${n}`, title, number: n, body: 'Synthetic.', status, source: 'github', repository: 'example/sample',
  externalId: `I_sample${n}`, url: null, labels: [], assignees: [], updatedAt: now, threadIds: [], issueState: 'open',
  projects: [{ projectId: 'sample:board', itemId: `item:${n}`, status }],
});
const tickets = [
  mk(220, 'Sample page redesign: your team of helpers and their notes', 'To validate'),
  mk(126, "A card's owner follows its sample conversation", 'To do'),
  mk(89, 'Calendar: show two sample calendars together', 'To do'),
  mk(164, 'Install from Git: one sample command', 'Backlog'),
  mk(112, "Recall: yesterday's sample words by topic", 'Backlog'),
  ...Array.from({ length: 4 }, (_, i) => mk(300 + i, `Finished sample work ${i + 1}`, 'Done')),
];
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects, tickets, statuses, fetchedAt: now, stale: false,
});
const githubWrites: string[] = [];
bench.service.github.move = async (id, to, expectedFrom, projectId): Promise<TicketMove> => {
  githubWrites.push(`${id} ${expectedFrom} -> ${to}`);
  const ticket = tickets.find(t => t.id === id)!;
  ticket.status = to;
  ticket.projects = ticket.projects!.map(p => p.projectId === projectId ? { ...p, status: to } : p);
  return { outcome: 'confirmed', ticket, observedStatus: to, writtenAt: now, readAt: now, message: 'Confirmed.' };
};
const store = bench.service.store;
const reading = store.workProjects.create('Sample reading');
const house = store.workProjects.create('Sample home');
store.workProjects.setArea(reading.id, 'learning');
store.workProjects.setArea(house.id, 'personal');
const study = store.createTask('Plan the sample study blocks', 'Synthetic.', { localProjectId: reading.id, due: day(0) });
store.updateTask(study.id, { status: 'In progress' });
const late = store.createTask('Book the sample appointment', 'Synthetic.', { localProjectId: house.id, due: day(-3) });
const todo = (title: string, projectId: string | null) =>
  bench.service.workBoard.write({ action: 'create', requestId: randomUUID(), title, due: null, projectId }, bench.service.notes);
const plants = todo('Water the sample plants', house.id);
todo('Renew the sample insurance', house.id);
for (const [chat, ticket] of [[manager, tickets[0]], [helper, tickets[1]], [coach, study]] as const) {
  bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id },
    { kind: 'agent', sessionId: chat.id, ref: 'Synthetic declaration' }, ticket);
}
// Live states and open questions are read-model facts; the scenario sets them on the snapshot.
const originalWork = bench.service.workSnapshot.bind(bench.service);
bench.service.workSnapshot = async () => {
  const work = await originalWork();
  return { ...work, tickets: work.tickets.map(item => {
    const waiting = item.ticket.id === tickets[0].id;
    const agents: WorkAgent[] = item.agents.map(agent => ({ ...agent, status: waiting ? 'needs-owner' as const : item.ticket.id === tickets[1].id ? 'idle' as const : 'working' as const }));
    const requests: WorkRequest[] = waiting && agents[0] ? [{ id: `question:${item.ticket.id}`, ticketId: item.ticket.id,
      assignmentId: agents[0].assignmentId, sessionId: agents[0].sessionId, authorName: agents[0].name, title: 'Validate the sample', text: 'Synthetic.',
      status: 'open', askedAt: now, answeredAt: null, answerState: null, stakes: 'blocker', navigation: agents[0].navigation } as WorkRequest] : item.requests;
    return { ...item, agents, requests };
  }) };
};

const captures: string[] = [];
const findings: Record<string, unknown> = { startedAt: now, output: out, captures, checks: {} as Record<string, unknown>, result: 'running' };
const checks = findings.checks as Record<string, unknown>;
const checkpoint = () => writeFileSync(join(out, 'findings.json'), JSON.stringify(findings, null, 2));
checkpoint();
async function capture(page: Page, name: string, fullPage = false) {
  const file = join(out, `${name}.png`);
  await page.screenshot({ path: file, fullPage });
  captures.push(file); checkpoint();
  console.log(`Capture saved: ${file}`);
}
const errors: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function open(theme: 'dark' | 'light', width = 1440, view = 'board', observer = false) {
  bench.resetDisplay({ 'master-board.theme': theme, 'master-board:shape': 'square' } satisfies DisplayValues);
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height: phone ? 860 : 1000 }, colorScheme: theme, hasTouch: phone, isMobile: phone });
  await context.addInitScript('window.__name = (f) => f');
  // #291 made project lanes the default of All projects; these checks read the plain columns.
  await context.addInitScript(() => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.work.lanes.v1', 'flat'); });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12_000);
  await page.goto(`${bench.base}/tickets?vue=${view}${observer ? '&observer=1' : ''}`);
  await page.locator(view === 'list' ? '.wp-lr' : view === 'todos' ? '.work-todos' : '.work-card').first().waitFor();
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  await page.waitForTimeout(500);
  return page;
}
const card = (page: Page, id: string) => page.locator(`.work-card:has([data-ticket="${id}"])`);
const todoCard = (page: Page, id: string) => page.locator(`.work-card[data-todo="${id}"]`);
const lane = (page: Page, column: string) => page.locator(`.wp-board > [data-work-column="${column}"]`);
const control = (page: Page, name: 'filter' | 'group' | 'display') => page.locator(`[data-control="${name}"]:visible`);
const cardCount = (page: Page) => page.locator('.wp-board .work-card').count();
/** A person's drag: press on the card title, move in small steps, hover over the target, release. */
async function drag(page: Page, from: Locator, to: Locator, release = true) {
  const a = (await from.locator('.work-card__title').boundingBox())!, b = (await to.boundingBox())!;
  await page.mouse.move(a.x + 30, a.y + 8); await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + 80, { steps: 14 });
  await page.mouse.move(b.x + b.width / 2 + 1, b.y + 81);
  await page.waitForTimeout(200);
  if (release) await page.mouse.up();
}

try {
  // 1. The board at 1440 and 390, light and dark.
  if (run('board')) for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    findings.stage = `board-${theme}-${width}`;
    const page = await open(theme, width);
    await card(page, study.id).locator('.agent-character').first().waitFor();
    await capture(page, `board-${width}-${theme}`);
    const layout = await page.evaluate(() => ({
      columns: [...document.querySelectorAll<HTMLElement>('.wp-board > [data-work-column]')].map(el => el.dataset.workColumn),
      fold: document.querySelector('.wp-board > [data-fold="done"]')?.textContent,
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
      small: [...document.querySelectorAll<HTMLElement>('.wp-head *, .wp-board *')].filter(el => el.getClientRects().length && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()))
        .map(el => parseFloat(getComputedStyle(el).fontSize)).filter(size => size < 14).length,
      meta: document.querySelector('.wp-meta')?.textContent,
      headers: [...document.querySelectorAll('.wp-board .wp-col__h')].map(el => el.textContent),
    }));
    checks[`layout-${theme}-${width}`] = layout;
    assert.deepEqual(layout.columns, ['backlog', 'todo', 'active', 'review'], 'vertical columns Backlog, To do, In progress, To validate; Done folded');
    assert.match(layout.fold!, /Done\s*4/);
    assert.equal(layout.overflow, false, 'the page never scrolls sideways');
    assert.equal(layout.small, 0, 'no text under 14 px');
    if (width === 1440) {
      assert.match(layout.meta!, /1 late/); assert.match(layout.meta!, /1 due today/); assert.match(layout.meta!, /agents? working/);
      // Card anatomy: project, GitHub number, late due date in red, the agent row on a local task.
      const gh = card(page, tickets[0].id);
      assert.match(await gh.locator('.wp-src').innerText(), /#220/);
      assert.match(await gh.locator('.wp-prop--proj').innerText(), /Sample board/);
      assert.ok((await gh.getAttribute('class'))!.includes('has-you'), 'waiting for you: orange edge');
      assert.equal(await gh.locator('.wp-st').innerText(), 'Waiting for you');
      const lateCard = card(page, late.id);
      assert.match(await lateCard.locator('.wp-due.is-late').innerText(), /late/);
      assert.match(await lateCard.locator('.wp-prop--proj').innerText(), /Sample home/);
      assert.equal(await lateCard.locator('.wp-agent').count(), 0, 'no agent row without an agent');
      assert.equal(await lateCard.locator('.wp-src').count(), 0, 'a local task has no GitHub mark');
      const local = card(page, study.id);
      assert.equal(await local.locator('.wp-agent__name').innerText(), 'Coach');
      assert.equal(await local.locator('.wp-st').innerText(), 'Working');
      assert.equal(await card(page, tickets[1].id).locator('.wp-st').innerText(), 'Ready');
      assert.ok((await todoCard(page, plants.id).count()) === 1, 'a to-do is a card');
      const color = await lateCard.locator('.wp-due').evaluate(el => getComputedStyle(el).color);
      checks[`late-colour-${theme}`] = color;
      const box = (await gh.boundingBox())!;
      assert.ok(box.height < 150, `compact card: ${box.height}px`);
    } else {
      // Phone: columns swipe with snap; chip rows scroll inside themselves.
      const board = await page.locator('.wp-board').evaluate(el => ({ snap: getComputedStyle(el).scrollSnapType, scroll: el.scrollWidth > el.clientWidth }));
      assert.match(board.snap, /x/); assert.ok(board.scroll);
      const bar = await page.locator('.wp-fbar').evaluate(el => ({ x: getComputedStyle(el).overflowX, wraps: getComputedStyle(el).flexWrap }));
      assert.equal(bar.x, 'auto'); assert.equal(bar.wraps, 'nowrap');
      const b = (await page.locator('.wp-board').boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + 120);
      await page.mouse.wheel(260, 0);
      await page.waitForTimeout(700);
      const swiped = await page.locator('.wp-board').evaluate(el => {
        const lefts = [...el.querySelectorAll<HTMLElement>(':scope > .wp-col')].map(col => col.offsetLeft - 16);
        return { left: el.scrollLeft, snapped: lefts.some(x => Math.abs(x - el.scrollLeft) <= 2) || el.scrollLeft >= el.scrollWidth - el.clientWidth - 2 };
      });
      checks[`swipe-${theme}`] = swiped;
      assert.ok(swiped.left > 100, 'the board moved one column');
      assert.ok(swiped.snapped, 'the board snaps to a column');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await capture(page, `board-390-${theme}-swiped`);
    }
    await page.context().close();
  }

  // 2. Filter: the chip filters for real and goes away; a reload shows no filter.
  if (run('filter')) for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 390]] as const) {
    findings.stage = `filter-${theme}-${width}`;
    const page = await open(theme, width);
    const all = await cardCount(page);
    await control(page, 'filter').click();
    await page.locator('[data-filter-key="agent"]').click();
    await page.locator('[data-filter-value="Board manager"]').click();
    await page.locator('[data-filter-value="Coach"]').click();
    await capture(page, `filter-${width}-${theme}`);
    await page.keyboard.press('Escape');
    await page.locator('[data-filter-chip="agent"]').waitFor();
    assert.match(await page.locator('[data-filter-chip="agent"]').innerText(), /Agent is\s*Board manager, Coach/);
    assert.equal(await cardCount(page), 2, 'only the cards of Board manager and Coach');
    assert.equal(await card(page, tickets[0].id).count(), 1);
    assert.equal(await card(page, study.id).count(), 1);
    if (theme === 'light' && width === 1440) {
      // A second key narrows further: Source is GitHub.
      await control(page, 'filter').click();
      await page.locator('[data-filter-key="source"]').click();
      await page.locator('[data-filter-value="github"]').click();
      await page.keyboard.press('Escape');
      assert.equal(await cardCount(page), 1);
      assert.match(await control(page, 'filter').innerText(), /Filter\s*2/);
      await capture(page, 'filter-1440-light-chips');
      await page.locator('[data-filter-chip="source"] button').click();
      assert.equal(await cardCount(page), 2);
      await page.reload(); await page.locator('.work-card').first().waitFor(); await page.waitForTimeout(300);
      assert.equal(await page.locator('[data-filter-chip]').count(), 0, 'a reload shows no filter');
      assert.equal(await cardCount(page), all);
      checks.reloadClears = true;
      // The area is a filter too (Filter → Area since #291): Personal and family holds for the visit, a reload shows All (owner, 15 Nov 2026).
      // Business, the former example, has no sample item, so Filter offers no Business line: Personal and family keeps one project.
      const areaChip = page.locator('[data-filter-chip="area"]');
      await control(page, 'filter').click();
      await page.locator('[data-filter-key="area"]').click();
      await page.locator('[data-filter-value="personal"]').click();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(700);
      assert.match(await areaChip.innerText(), /Area is\s*Personal and family/);
      assert.ok((await cardCount(page)) > 0 && (await cardCount(page)) < all, 'Personal and family keeps its own items only');
      await page.reload(); await page.locator('.work-card').first().waitFor(); await page.waitForTimeout(300);
      assert.equal(await areaChip.count(), 0, 'a reload shows All');
      assert.equal(await cardCount(page), all);
      // An area saved by an older build is removed on load and never applied.
      await page.evaluate(() => localStorage.setItem('master-board.work.area', 'business'));
      await page.reload(); await page.locator('.work-card').first().waitFor(); await page.waitForTimeout(300);
      assert.equal(await areaChip.count(), 0);
      assert.equal(await cardCount(page), all);
      assert.equal(await page.evaluate(() => localStorage.getItem('master-board.work.area')), null);
      checks.areaResets = true;
    } else {
      await page.locator('[data-filter-chip="agent"] button').click();
      assert.equal(await cardCount(page), all);
    }
    await page.context().close();
  }

  // 3. Group by Project, then Status with Sub-group Project (swimlanes).
  if (run('group')) for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 390]] as const) {
    findings.stage = `group-${theme}-${width}`;
    const page = await open(theme, width);
    await control(page, 'group').click();
    await page.locator('.wp-group').getByRole('radio', { name: 'Project' }).first().click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    const names = await page.locator('.wp-board > [data-work-column] .wp-col__name').allInnerTexts();
    checks[`group-project-${theme}-${width}`] = names;
    assert.deepEqual([...names].sort(), ['Sample board', 'Sample home', 'Sample reading']);
    if (theme === 'light' && width === 1440) await capture(page, 'group-project-1440-light');
    await control(page, 'group').click();
    await page.locator('.wp-group').getByRole('radio', { name: 'Status' }).click();
    await page.locator('.wp-group').getByRole('radiogroup', { name: 'Sub-group' }).getByRole('radio', { name: 'Project' }).click();
    await page.keyboard.press('Escape');
    await page.locator('.wp-swim').waitFor();
    await page.waitForTimeout(700); // the grouping's view transition ends
    assert.equal(await page.locator('.wp-lane').count(), 3);
    await capture(page, `swimlanes-${width}-${theme}`);
    if (width === 1440) {
      const sticky = await page.locator('.wp-swim__head').evaluate(el => getComputedStyle(el).position);
      assert.equal(sticky, 'sticky');
    }
    const home2 = page.locator(`.wp-lane[data-lane="${house.id}"]`);
    await home2.locator('.wp-lane__h').click();
    assert.equal(await home2.locator('.wp-lane__h').getAttribute('aria-expanded'), 'false');
    assert.equal(await home2.locator('.wp-lane__row').count(), 0, 'a lane collapses');
    await home2.locator('.wp-lane__h').click();
    assert.equal(await home2.locator('.wp-lane__row').count(), 1);
    // Back to plain columns for the next runs (the sub-group is a saved display choice).
    await control(page, 'group').click();
    await page.locator('.wp-group').getByRole('radiogroup', { name: 'Sub-group' }).getByRole('radio', { name: 'None' }).click();
    await page.keyboard.press('Escape');
    await page.context().close();
  }

  // 4. Display hides card properties; Done opens; quick add writes a local task in the column's status.
  if (run('display')) {
    findings.stage = 'display';
    const page = await open('light');
    await control(page, 'display').click();
    await page.locator('.wp-display').getByRole('button', { name: 'Agent' }).click();
    await page.locator('.wp-display').getByRole('button', { name: 'Source' }).click();
    // Order keeps all four choices, Agent included; Compact cards and the corner style stay in Display.
    assert.deepEqual(await page.locator('.wp-order [role="radio"]').allInnerTexts(), ['Board order', 'Last updated', 'Agent', 'Needs attention']);
    await page.locator('.wp-order').getByRole('radio', { name: 'Agent' }).click();
    assert.equal(await page.locator('.wp-order').getByRole('radio', { name: 'Agent' }).getAttribute('aria-checked'), 'true');
    await page.locator('.wp-display').getByRole('radio', { name: 'Compact' }).click();
    await page.locator('.work-page--compact').waitFor();
    await page.locator('.wp-display').getByRole('radio', { name: 'Sharp' }).click();
    await page.waitForFunction(() => document.documentElement.dataset.shape === 'sharp');
    await page.waitForTimeout(700); // the style's view transition ends
    await capture(page, 'display-1440-light');
    await page.locator('.wp-display').getByRole('radio', { name: 'Gentle' }).click();
    await page.waitForFunction(() => document.documentElement.dataset.shape === 'square');
    await page.locator('.wp-display').getByRole('radio', { name: 'Comfortable' }).click();
    await page.locator('.work-page--comfortable').waitFor();
    checks.displayKept = true;
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.wp-board .wp-agent').count(), 0, 'Agent hidden on every card');
    assert.equal(await page.locator('.wp-board .wp-src').count(), 0, 'Source hidden on every card');
    assert.ok(await page.locator('.wp-board .wp-prop--proj').count() > 0, 'Project still shown');
    await page.locator('.wp-board > [data-fold="done"]').click();
    await lane(page, 'done').waitFor();
    assert.equal(await lane(page, 'done').locator('.work-card').count(), 4);
    await capture(page, 'done-open-1440-light');
    await lane(page, 'done').getByRole('button', { name: 'Fold Done' }).click();
    await page.locator('.wp-board > [data-fold="done"]').waitFor();
    // Quick add in To do.
    await lane(page, 'todo').getByRole('button', { name: 'Add to To do' }).click();
    const input = lane(page, 'todo').locator('.wp-quick input');
    await input.fill('Sample quick task');
    await capture(page, 'quickadd-1440-light');
    const [created] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/tasks') && r.request().method() === 'POST'), input.press('Enter')]);
    assert.ok(created.ok());
    await lane(page, 'todo').locator('.work-card', { hasText: 'Sample quick task' }).waitFor();
    assert.equal(store.tasks().find(task => task.title === 'Sample quick task')?.status, 'To do');
    await page.keyboard.press('Escape');
    // Quick add in In progress writes that status.
    await lane(page, 'active').getByRole('button', { name: 'Add to In progress' }).click();
    await lane(page, 'active').locator('.wp-quick input').fill('Sample quick task in progress');
    await lane(page, 'active').locator('.wp-quick input').press('Enter');
    await lane(page, 'active').locator('.work-card', { hasText: 'Sample quick task in progress' }).waitFor();
    assert.equal(store.tasks().find(task => task.title === 'Sample quick task in progress')?.status, 'In progress');
    checks.quickAdd = true;
    await page.context().close();
  }

  // 5. List: dense rows grouped by status, Done folded.
  if (run('list')) for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 390]] as const) {
    findings.stage = `list-${theme}-${width}`;
    const page = await open(theme, width, 'list');
    await capture(page, `list-${width}-${theme}`);
    const groups = await page.locator('[data-list-group]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.listGroup));
    assert.deepEqual(groups, ['backlog', 'todo', 'active', 'review', 'done']);
    assert.equal(await page.locator('[data-list-group="done"] .wp-lr').count(), 0, 'Done folded');
    if (width === 1440) {
      const heights = await page.locator('.wp-lr').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().height)));
      assert.ok(heights.every(h => h === 42), `42 px rows: ${heights}`);
      const row = page.locator(`.wp-lr[data-ticket="${study.id}"]`);
      assert.match(await row.innerText(), /Plan the sample study blocks[\s\S]*Sample reading[\s\S]*Coach[\s\S]*Working[\s\S]*Today[\s\S]*Local/);
      assert.match(await page.locator(`.wp-lr[data-ticket="${tickets[0].id}"]`).innerText(), /#220/);
    }
    await page.locator('[data-list-group="done"] .wp-lg__fold').click();
    await page.locator('[data-list-group="done"] .wp-lr').nth(3).waitFor();
    assert.equal(await page.locator('[data-list-group="done"] .wp-lr').count(), 4);
    await page.waitForTimeout(400);
    await page.locator('[data-list-group="done"] .wp-lg__fold').click();
    await page.context().close();
  }

  // 6. Drag: a GitHub issue syncs; a to-do moves; a to-do refuses To validate with the reason.
  if (run('drag')) {
    findings.stage = 'drag';
    const page = await open('light');
    await drag(page, card(page, tickets[3].id), lane(page, 'todo'), false);
    assert.ok((await card(page, tickets[3].id).getAttribute('class'))!.includes('is-dragging'));
    assert.equal(await lane(page, 'todo').locator('.wp-slot').innerText(), 'Move here');
    await capture(page, 'drag-1440-light');
    const [moved] = await Promise.all([page.waitForResponse(r => /\/api\/tickets\/[^/]+\/status$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST'), page.mouse.up()]);
    assert.equal(moved.status(), 200);
    await lane(page, 'todo').locator(`[data-ticket="${tickets[3].id}"]`).waitFor();
    assert.deepEqual(githubWrites, [`${tickets[3].id} Backlog -> To do`]);
    checks.githubDrag = githubWrites;
    await page.waitForTimeout(700); // the move's view transition ends before the next press
    await drag(page, todoCard(page, plants.id), lane(page, 'review'), false);
    assert.match(await lane(page, 'review').locator('.work-lane__reason').innerText(), /Backlog, In progress or Finished/);
    await capture(page, 'drag-refused-1440-light');
    await page.mouse.up(); await page.waitForTimeout(300);
    assert.equal(bench.service.workBoard.list().find(row => row.id === plants.id)!.state, 'todo');
    await drag(page, todoCard(page, plants.id), lane(page, 'active'), false);
    const [saved] = await Promise.all([page.waitForResponse(r => r.url().includes('/api/work-board/todos') && r.request().method() === 'POST'), page.mouse.up()]);
    assert.equal(saved.status(), 200);
    await lane(page, 'active').locator(`[data-todo="${plants.id}"]`).waitFor();
    assert.equal(bench.service.workBoard.list().find(row => row.id === plants.id)!.state, 'in-progress');
    checks.todoDrag = true;
    await page.context().close();
  }

  // 7. Observer: read-only. No drag, no quick add, no Move menu, no New.
  if (run('observer')) {
    findings.stage = 'observer';
    const page = await open('dark', 1440, 'board', true);
    assert.equal(await page.locator('.work-card[draggable="true"]').count(), 0);
    assert.equal(await page.locator('.wp-col__act [aria-label^="Add to"]').count(), 0);
    assert.equal(await page.locator('.work-card [data-move-trigger]').count(), 0);
    assert.equal(await page.locator('.wsq-new').count(), 0);
    await capture(page, 'observer-1440-dark');
    await page.context().close();
    // The other views still open.
    const views = await open('light');
    for (const view of ['List', 'To-dos', 'Agents', 'Overview', 'Board']) {
      await views.locator('.wp-tabs').getByRole('radio', { name: view, exact: true }).click();
      await views.waitForTimeout(250);
    }
    await views.locator('.wp-col').first().waitFor();
    await views.context().close();
  }

  // 8. To-dos: the former Agents, Work threads and Date menus live in Filter and Group; the counts line is gone.
  if (run('todos')) {
    findings.stage = 'todos';
    const page = await open('light', 1440, 'todos');
    assert.equal(await page.locator('.work-todos__summary, .work-todos__filters').count(), 0);
    await control(page, 'filter').click();
    const keys = await page.locator('[data-filter-key]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.filterKey));
    // #291: the area row of the header moved into Filter, so To-dos offers Area too.
    assert.deepEqual(keys.filter(k => k !== 'thread'), ['area', 'agent', 'due']);
    await page.keyboard.press('Escape');
    await control(page, 'group').click();
    await page.locator('.wp-group').getByRole('radio', { name: 'State' }).click();
    await page.keyboard.press('Escape');
    await page.locator('[data-todo-group="in-progress"]').waitFor();
    await capture(page, 'todos-1440-light');
    await page.context().close();
  }
  assert.deepEqual(errors, []);
  findings.result = 'pass';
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
