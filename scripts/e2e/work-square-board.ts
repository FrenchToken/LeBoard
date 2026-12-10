import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { Ticket, TicketProject } from '../../shared/contracts';
import type { WorkAgent, WorkRequest } from '../../shared/work';
import type { DisplayValues } from '../../shared/display-preferences';

// The Work board (Board and List redesign, 15 Nov 2026): vertical columns, compact cards with characters, the New popover,
// drag and phone layout. The detailed checks of the redesign live in work-pro-board.ts.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-square-board.ts --no-write -- --out <directory>
// --before captures an older build (same names, prefix "before-") without checking the new behaviour.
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
await bench.start(process.env.CHAT_BENCH_DIST!);
const manager = bench.chat('sample-manager', 'Board manager', 4);
const helper = bench.chat('sample-helper', 'Sample helper', 2);
const reviewer = bench.chat('sample-reviewer', 'Sample reviewer', 2);
const builder = bench.chat('sample-builder', 'Board manager', 3);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831');
const now = new Date().toISOString();
const statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
const projects: TicketProject[] = [{ id: 'sample:board', title: 'Sample board', number: 1, url: '', statuses, available: true }];
const mk = (n: number, title: string, status: string): Ticket => ({
  id: `github:example/sample#${n}`, title, number: n, body: 'Synthetic.', status, source: 'github', repository: 'example/sample',
  externalId: null, url: null, labels: [], assignees: [], updatedAt: now, threadIds: [], issueState: 'open',
  projects: [{ projectId: 'sample:board', itemId: `item:${n}`, status }],
});
const tickets = [
  mk(220, 'Sample page redesign: your team of helpers, their notes, and activity', 'To validate'),
  mk(217, 'After the sample look: short ids, sideways scroll on phone, comments', 'To validate'),
  mk(126, "A card's owner follows its conversation across resumed sample sessions", 'To do'),
  mk(89, 'Calendar: show two sample calendars together in one week', 'To do'),
  mk(164, 'Install from Git: one repository, one command, one sample setup', 'Backlog'),
  mk(112, "Recall: yesterday's sample words by topic, from the same reading pass", 'Backlog'),
  mk(77, 'Rename the sample product while preserving the private board', 'Backlog'),
  mk(27, 'Mail: connect both sample inboxes and wake the coach for important mail', 'Backlog'),
  ...Array.from({ length: 5 }, (_, i) => mk(300 + i, `Finished sample work ${i + 1}`, 'Done')),
];
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects, tickets, statuses, fetchedAt: now, stale: false,
});
const githubMoves: string[] = [];
bench.service.github.move = async (id, to) => { githubMoves.push(`${id} -> ${to}`); throw Error('No GitHub move in this scenario.'); };
const working = bench.store.createTask('Work board: square tiles, move any ticket, GitHub optional', 'Synthetic.');
bench.store.updateTask(working.id, { status: 'In progress' });
const due = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
const dueTask = bench.store.createTask('Bag of words for word recall, with the same reader model', 'Synthetic.', { due });
bench.store.updateTask(dueTask.id, { status: 'To do' });
for (const [chat, ticket] of [[manager, tickets[0]], [reviewer, tickets[1]], [builder, working]] as const) {
  bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id },
    { kind: 'agent', sessionId: chat.id, ref: 'Synthetic declaration' }, ticket);
}
// Live states and open questions are read-model facts; the scenario sets them on the snapshot.
const originalWork = bench.service.workSnapshot.bind(bench.service);
bench.service.workSnapshot = async () => {
  const work = await originalWork();
  return { ...work, tickets: work.tickets.map(item => {
    const waiting = item.ticket.id === tickets[0].id || item.ticket.id === tickets[1].id;
    const agents: WorkAgent[] = item.agents.map(agent => ({ ...agent, status: waiting ? 'needs-owner' as const : 'working' as const }));
    if (item.ticket.id === working.id && agents[0]) agents.push({ ...agents[0], sessionId: helper.id, name: 'Sample helper', assignmentId: randomUUID(),
      parent: { sessionId: builder.id, name: 'Board manager', provider: agents[0].provider }, status: 'working' });
    const requests: WorkRequest[] = waiting && agents[0] ? [{ ...(item.requests[0] ?? {}), id: `question:${item.ticket.id}`, ticketId: item.ticket.id,
      assignmentId: agents[0].assignmentId, sessionId: agents[0].sessionId, authorName: agents[0].name, title: 'Validate the sample', text: 'Synthetic.',
      status: 'open', askedAt: now, answeredAt: null, answerState: null, stakes: 'blocker', navigation: agents[0].navigation } as WorkRequest] : item.requests;
    return { ...item, agents, requests };
  }) };
};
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
async function open(theme: 'dark' | 'light', width = 1440, observer = false) {
  bench.resetDisplay({ 'master-board.theme': theme, 'master-board:shape': 'square' } satisfies DisplayValues);
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height: phone ? 860 : 1000 }, colorScheme: theme, hasTouch: phone, isMobile: phone });
  await context.addInitScript('window.__name = (f) => f');
  // #291 made project lanes the default of All projects; these checks read the plain columns.
  await context.addInitScript(() => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.work.lanes.v1', 'flat'); });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12_000);
  await page.goto(bench.base + '/tickets?vue=board' + (observer ? '&observer=1' : ''));
  await page.locator('.work-card').first().waitFor();
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  await page.waitForTimeout(500);
  return page;
}
const card = (page: Page, id: string) => page.locator(`.work-card:has([data-ticket="${id}"])`);
const lane = (page: Page, name: string) => page.locator(`[data-work-column="${name}"]`);

try {
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    findings.stage = `board-${theme}-${width}`;
    const page = await open(theme, width);
    if (!before) await card(page, working.id).locator('.agent-character').first().waitFor();
    await capture(page, `board-${width}-${theme}`);
    if (before) { await page.context().close(); continue; }
    const layout = await page.evaluate(() => {
      const bands = [...document.querySelectorAll<HTMLElement>('.wp-board > .wp-col')];
      const boxes = bands.map(b => b.getBoundingClientRect());
      return {
        order: bands.map(b => b.dataset.workColumn),
        lefts: boxes.map(r => Math.round(r.left)), tops: boxes.map(r => Math.round(r.top)), widths: boxes.map(r => Math.round(r.width)),
        overflow: document.documentElement.scrollWidth > innerWidth + 1
          || [...document.querySelectorAll('.work-page, .work-page__surface')].some(el => el.scrollWidth > el.clientWidth + 1),
        labels: bands.map(b => b.querySelector('.wp-col__h')!.textContent),
        strip: !!document.querySelector('.ws-strip'), chips: !!document.querySelector('.wh-chip'),
        summary: document.querySelector('.wp-meta')?.textContent,
        fold: document.querySelector('.wp-board > [data-fold="done"]')?.textContent,
        small: [...document.querySelectorAll<HTMLElement>('.wp-head *, .wp-col *')].filter(el => el.childNodes.length && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && el.getClientRects().length)
          .map(el => parseFloat(getComputedStyle(el).fontSize)).filter(size => size < 14).length,
      };
    });
    findings[`layout-${theme}-${width}`] = layout;
    assert.deepEqual(layout.order, ['backlog', 'todo', 'active', 'review'], 'columns run Backlog, To do, In progress, To validate; Done stays folded');
    assert.equal(layout.overflow, false, 'nothing scrolls sideways');
    assert.equal(layout.strip, false, 'the agents strip is folded by default');
    assert.equal(layout.chips, false, 'no project chip row');
    assert.equal(layout.small, 0, 'no text under 14 px');
    assert.match(layout.labels[3]!, /To validate\s*2/);
    assert.match(layout.labels[2]!, /In progress\s*1/);
    assert.match(layout.fold!, /Done\s*5/);
    if (width === 1440) {
      assert.match(layout.summary!, /\d+ agents? working/);
      // Vertical columns: left to right, one shared top, equal widths.
      for (let i = 1; i < layout.lefts.length; i++) assert.ok(layout.lefts[i] > layout.lefts[i - 1], 'columns run left to right');
      assert.equal(new Set(layout.tops).size, 1, 'all columns share a top');
      assert.ok(Math.max(...layout.widths) - Math.min(...layout.widths) <= 1, 'columns have equal width');
    }
    // A GitHub issue shows its number; a local task shows its due date or nothing.
    assert.match(await card(page, tickets[0].id).locator('.wp-src').innerText(), /#220/);
    assert.equal(await card(page, working.id).locator('.wp-src').count(), 0);
    assert.equal(await card(page, dueTask.id).locator('.wp-src').count(), 0);
    assert.ok((await card(page, dueTask.id).locator('.wp-due').innerText()).length > 0);
    // The working agents are visible: the lead character, its helper, and a plain state. Since #291 (the owner's
    // "Avatar stack + popover") two agents show as a stack with a count; their names are one click away, in the popover.
    assert.equal(await card(page, working.id).locator('.agent-character').count(), 2);
    assert.equal(await card(page, working.id).locator('.wp-st').innerText(), '2 working');
    await card(page, working.id).locator('[data-agent-stack]').click();
    const names = await page.locator('.wp-agpop .wp-agpop__name').allInnerTexts();
    assert.ok(names.includes('Board manager') && names.includes('Sample helper'), `the popover names both agents (${names.join(', ')})`);
    await page.keyboard.press('Escape');
    assert.equal(await card(page, tickets[0].id).locator('.wp-st').innerText(), 'Waiting for you');
    assert.ok((await card(page, tickets[0].id).getAttribute('class'))!.includes('has-you'));
    await page.context().close();
  }

  // Drag: a real mouse drag lifts the tile; the old place keeps an outline; the target column shows "Move here".
  for (const theme of ['light', 'dark'] as const) {
    findings.stage = `drag-${theme}`;
    const page = await open(theme);
    const from = card(page, dueTask.id).locator('.work-card__title'), to = lane(page, 'active');
    const a = (await from.boundingBox())!, b = (await to.boundingBox())!;
    await page.mouse.move(a.x + 40, a.y + 12); await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
    await page.mouse.move(b.x + b.width / 2 + 1, b.y + b.height / 2 + 1);
    await page.waitForTimeout(250);
    await capture(page, `drag-1440-${theme}`, false);
    if (!before) {
      assert.ok((await card(page, dueTask.id).getAttribute('class'))!.includes('is-dragging'));
      assert.equal(await lane(page, 'active').locator('.wp-slot').innerText(), 'Move here');
      assert.ok((await lane(page, 'active').getAttribute('class'))!.includes('is-over'));
    }
    await page.keyboard.press('Escape'); await page.mouse.up(); await page.waitForTimeout(300);
    await page.context().close();
  }
  if (!before) {
    // The drop saves through the real API, and survives a reload.
    findings.stage = 'drop';
    const page = await open('light');
    const from = card(page, dueTask.id).locator('.work-card__title'), to = lane(page, 'active');
    const a = (await from.boundingBox())!, b = (await to.boundingBox())!;
    await page.mouse.move(a.x + 40, a.y + 12); await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
    await page.mouse.move(b.x + b.width / 2 + 1, b.y + b.height / 2 + 1);
    const [response] = await Promise.all([page.waitForResponse(r => r.url().includes('/status') && r.request().method() === 'POST'), page.mouse.up()]);
    assert.equal(response.status(), 200);
    await lane(page, 'active').locator(`[data-ticket="${dueTask.id}"]`).waitFor();
    assert.equal(bench.store.tasks().find(t => t.id === dueTask.id)!.status, 'In progress');
    await page.reload(); await lane(page, 'active').locator(`[data-ticket="${dueTask.id}"]`).waitFor();
    findings.dropSaved = true;
    // The folds: the Done strip opens the Done column; the agents count opens the agents strip.
    await page.waitForTimeout(700);
    await page.locator('[data-fold="done"]').click();
    await lane(page, 'done').waitFor();
    await lane(page, 'done').getByRole('button', { name: 'Fold Done' }).click();
    await page.locator('[data-fold="done"]').waitFor();
    await page.locator('.wp-meta .wh-working').click();
    await page.locator('.ws-strip').waitFor();
    await page.locator('.wp-meta .wh-working').click();
    await page.context().close();
    bench.store.updateTask(dueTask.id, { status: 'To do' });
  }

  // New: Task creates a local task; no GitHub issue switch is shown.
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 390]] as const) {
    findings.stage = `new-${theme}-${width}`;
    const page = await open(theme, width);
    if (before) { await page.getByRole('button', { name: 'New task' }).first().click(); await page.waitForTimeout(300); await capture(page, `new-${width}-${theme}`, false); await page.context().close(); continue; }
    await page.locator('.wsq-new .wh-new').click();
    const pop = page.locator('.wsq-pop');
    await pop.waitFor();
    await pop.locator('.wsq-field').fill('Add a Done fold to the sample board');
    assert.equal(await pop.getByRole('switch').count(), 0, 'no dead GitHub issue switch');
    await capture(page, `new-${width}-${theme}`, false);
    if (theme === 'light' && width === 1440) {
      const count = bench.store.tasks().length;
      await pop.getByRole('button', { name: 'Create task' }).click();
      await page.waitForFunction(() => /\/tickets\/.+/.test(location.pathname));
      const created = bench.store.tasks().find(task => task.title === 'Add a Done fold to the sample board');
      assert.equal(bench.store.tasks().length, count + 1);
      assert.ok(created);
      assert.equal(created.source, 'local');
      assert.deepEqual(githubMoves, []);
      findings.localTaskCreated = true;
      // Project and Note kinds open in the same popover.
      await page.goto(bench.base + '/tickets?vue=board'); await page.locator('.work-card').first().waitFor();
      await page.locator('.wsq-new .wh-new').click();
      await page.getByRole('tab', { name: 'Project' }).click();
      await page.locator('.wsq-pop').getByRole('button', { name: 'Create project' }).waitFor();
      await page.getByRole('tab', { name: 'Note' }).click();
      await page.locator('.wsq-pop textarea.wsq-field').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.wsq-pop').waitFor({ state: 'hidden' });
    }
    await page.context().close();
  }

  if (!before) {
    // Observer: read-only. No drag, no Move menu, no New.
    findings.stage = 'observer';
    const page = await open('dark', 1440, true);
    assert.equal(await page.locator('.work-card[draggable="true"]').count(), 0);
    assert.equal(await page.locator('.work-card [data-move-trigger]').count(), 0);
    assert.equal(await page.locator('.wsq-new').count(), 0);
    await capture(page, 'observer-1440-dark', false);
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
