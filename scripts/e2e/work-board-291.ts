import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Locator, type Page } from 'playwright-core';
import type { Ticket, TicketMove, TicketProject } from '../../shared/contracts';
import type { WorkAgent } from '../../shared/work';
import type { DisplayValues } from '../../shared/display-preferences';

// #291, the owner's choices of 16 Nov 2026 on synthetic data:
// 1. a project switcher; All projects shows foldable project lanes by default, a private project's lane folded; one project shows its board.
// 2. an avatar stack on each card; its popover lists every agent with model, state, "via <parent>" and Open chat.
// 3. drag to Done closes the ticket with Undo; right-click and "…" open Close, Reopen, Move to…, Open on GitHub, Copy link.
// Layout stability at 1440, 900 and 390, light and dark: no window scroll on click, no card jump, no text under 14 px.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-board-291.ts --no-write -- --out <directory>
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
if (outAt < 0 || !process.argv[outAt + 1] || process.argv[outAt + 1].startsWith('--')) throw Error('Pass --out <capture-directory>.');
const out = resolve(process.argv[outAt + 1]);
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);

// A coordinator and its two in-process sub-agents, with the native transcripts the Board reads (#294).
const coordinator = bench.chat('sample-coordinator', 'Sample coordinator', 4);
// One agent alone on a ticket, with a long name: the card keeps its state readable (seen on real data, 16 Nov).
const solo = bench.chat('sample-solo', 'Sample solo agent with a long name · native open controls', 2);
const at = new Date().toISOString();
const children = [
  { id: 'a1b2c3d4e5f6', title: 'Build the sample obsolete action', model: 'claude-opus-5-5' },
  { id: 'b2c3d4e5f6a7', title: 'Review the sample obsolete action', model: 'claude-sonnet-4-6' },
];
const subFolder = join(home, '.claude/projects/synthetic', coordinator.nativeId, 'subagents');
mkdirSync(subFolder, { recursive: true });
for (const child of children) {
  const rows = [
    { type: 'user', sessionId: coordinator.nativeId, agentId: child.id, isSidechain: true, cwd: bench.directory, timestamp: at, uuid: randomUUID(),
      message: { role: 'user', content: `You are a sample builder. ${child.title}.` } },
    { type: 'assistant', sessionId: coordinator.nativeId, agentId: child.id, isSidechain: true, cwd: bench.directory, timestamp: at, uuid: randomUUID(),
      message: { role: 'assistant', model: child.model, content: [{ type: 'text', text: `SUBAGENT-REPLY-${child.id}: the sample edits are in.` }] } },
  ];
  writeFileSync(join(subFolder, `agent-${child.id}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  writeFileSync(join(subFolder, `agent-${child.id}.meta.json`), JSON.stringify({ description: child.title, toolUseId: `toolu_${child.id}`, spawnDepth: 1 }));
}
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831');

// GitHub, faked: one GitHub project (the work project) plus two local projects, one of them private.
const now = new Date().toISOString();
const statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
const projects: TicketProject[] = [{ id: 'sample:board', title: 'Sample board', number: 1, url: '', statuses, available: true }];
const mk = (n: number, title: string, status: string): Ticket => ({
  id: `github:example/sample#${n}`, title, number: n, body: 'Synthetic.', status, source: 'github', repository: 'example/sample',
  externalId: `I_sample${n}`, url: `https://github.com/example/sample/issues/${n}`, labels: [], assignees: [], updatedAt: now, threadIds: [],
  issueState: status === 'Done' ? 'closed' : 'open', projects: [{ projectId: 'sample:board', itemId: `item:${n}`, status }],
});
const tickets = [
  mk(287, 'Agents can mark a sample to-do obsolete, with a reason', 'In progress'),
  mk(300, 'Scheduled sample jobs run on one engine', 'To validate'),
  mk(301, 'Sample library: every load shows all', 'To validate'),
  mk(302, 'Sample calendar: two calendars together', 'To do'),
  mk(261, 'Sample evening course shows the day', 'Done'),
];
const [t287, t300, t301, t302, t261] = tickets;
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
// The configured work project: a move into Done closes the issue, out of Done reopens it. The `gh` call is recorded, never run.
const issueWrites: string[] = [];
const sync = bench.service.githubProjectSync as any;
sync.workProjectId = () => 'sample:board';
sync.run = () => async (_command: string, args: string[]) => {
  const [, , , path, , state] = args;
  issueWrites.push(`${path} ${state}`);
  const ticket = tickets.find(t => path.endsWith(`/issues/${t.number}`));
  if (ticket) ticket.issueState = state === 'state=closed' ? 'closed' : 'open';
  return {};
};

const store = bench.service.store;
const health = store.workProjects.create('Sample health');
const secret = store.workProjects.create('Sample private');
store.workProjects.edit(secret.id, { private: true }, secret.revision);
store.workProjects.setArea(health.id, 'personal');
store.createTask('Book the sample check-up', 'Synthetic.', { localProjectId: health.id, due: null });
store.createTask('Sort the sample letters', 'Synthetic.', { localProjectId: secret.id, due: null });

// The coordinator declares its ticket, then its two sub-agents through the real delegation path (#294).
const caller = { sessionId: coordinator.id, parent: coordinator.nativeId, toolUseId: 'toolu_sample_parent', attribution: 'confirmed-transcript' as const };
await bench.service.mutateNativeWork(caller, { action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: t287.id });
for (const child of children)
  await bench.service.mutateNativeWork(caller, { action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: t287.id,
    role: child === children[0] ? 'implementer' : 'reviewer', sessionId: `claude:${coordinator.nativeId}:agent:${child.id}` });
bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: t302.id },
  { kind: 'agent', sessionId: solo.id, ref: 'Synthetic declaration' }, t302);
// Live states are read-model facts: the scenario sets them.
const originalWork = bench.service.workSnapshot.bind(bench.service);
bench.service.workSnapshot = async () => {
  const work = await originalWork();
  return { ...work, tickets: work.tickets.map(item => ({ ...item, agents: item.agents.map((agent): WorkAgent => ({ ...agent, status: 'working' })) })) };
};

const captures: string[] = [];
const findings: Record<string, unknown> = { startedAt: now, output: out, captures, checks: {} as Record<string, unknown>, result: 'running' };
const checks = findings.checks as Record<string, unknown>;
const checkpoint = () => writeFileSync(join(out, 'findings.json'), JSON.stringify(findings, null, 2));
checkpoint();
async function capture(page: Page, name: string) {
  const file = join(out, `after-${name}.png`);
  await page.screenshot({ path: file });
  captures.push(file); checkpoint();
}
const errors: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function open(theme: 'dark' | 'light', width: number, path = '/tickets?vue=board') {
  bench.resetDisplay({ 'master-board.theme': theme, 'master-board:shape': 'square' } satisfies DisplayValues);
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme: theme, hasTouch: phone, isMobile: phone });
  await context.addInitScript('window.__name = (f) => f');
  await context.addInitScript(() => localStorage.setItem('master-board.locale', 'en'));
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: bench.base });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
  page.setDefaultTimeout(12_000);
  await page.goto(bench.base + path);
  await page.locator('.work-card').first().waitFor();
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  await page.waitForTimeout(500);
  return page;
}
const card = (page: Page, id: string) => page.locator(`.work-card:has([data-ticket="${id}"])`);
const box = async (locator: Locator) => { const b = (await locator.boundingBox())!; return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
const scrollY = (page: Page) => page.evaluate(() => [scrollX, scrollY, document.scrollingElement!.scrollTop]);
/** Text under 14 px among visible text in the given roots. */
const smallText = (page: Page, selector: string) => page.evaluate(selector =>
  [...document.querySelectorAll<HTMLElement>(selector)].flatMap(root => [root, ...root.querySelectorAll<HTMLElement>('*')])
    .filter(el => el.getClientRects().length && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()))
    .filter(el => parseFloat(getComputedStyle(el).fontSize) < 14).map(el => `${el.className}: ${el.textContent!.trim().slice(0, 30)}`), selector);
async function check(name: string, run: () => Promise<void>) {
  findings.stage = name; checkpoint();
  await run(); checks[name] = 'pass'; checkpoint();
}

try {
  // 1. Switcher and lanes, at every width and theme.
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 900, 390]) {
    const tag = `${width}-${theme}`;
    const page = await open(theme, width);
    await check(`lanes by default ${tag}`, async () => {
      await page.locator('.wp-swim').waitFor();
      const switcher = page.locator('.wp-switch');
      assert.match(await switcher.innerText(), /All projects\s*\d+/);
      // The switcher leads the filter row; no area row is left in the toolbar.
      assert.equal(await page.locator('.wp-fbar > :visible').first().evaluate(el => el.classList.contains('wp-switch')), true, 'the switcher comes first');
      assert.equal(await page.locator('.wp-fbar .wh-seg').count(), 0, 'the areas moved into Filter');
      const lanes = await page.locator('.wp-lane').evaluateAll(nodes => nodes.map(n => ({ id: n.getAttribute('data-lane'), open: n.querySelector('.wp-lane__h')!.getAttribute('aria-expanded') })));
      checks[`lanes-${tag}`] = lanes;
      assert.equal(lanes.find(l => l.id === 'sample:board')?.open, 'true');
      assert.equal(lanes.find(l => l.id === health.id)?.open, 'true');
      assert.equal(lanes.find(l => l.id === secret.id)?.open, 'false', 'a private project stays folded');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'no page overflow');
      assert.deepEqual(await smallText(page, '.wp-head, .wp-swim'), [], 'no text under 14 px');
      // Lanes say the project once: the cards do not repeat it.
      assert.equal(await card(page, t287.id).locator('.wp-prop--proj').count(), 0);
    });
    await capture(page, `lanes-${tag}`);
    await check(`switcher menu ${tag}`, async () => {
      await page.locator('.wp-switch').click();
      const menu = page.getByRole('menu');
      await menu.getByRole('menuitemradio', { name: /^All projects/ }).waitFor();
      assert.ok(await menu.getByRole('menuitemradio', { name: /^Sample board\s*4/ }).isVisible(), 'a project with its open count');
      assert.ok(await menu.getByRole('menuitemradio', { name: /^Sample health/ }).isVisible());
      assert.deepEqual(await smallText(page, '.cmenu'), []);
      await capture(page, `switcher-${tag}`);
      await menu.getByRole('menuitemradio', { name: /^Sample board/ }).click();
      await page.locator('.wp-board').waitFor();
      assert.equal(await page.locator('.wp-swim').count(), 0, 'one project shows its board without lanes');
      assert.match(new URL(page.url()).search, /projet=sample%3Aboard|projet=sample:board/);
      assert.match(await page.locator('.wp-switch').innerText(), /Sample board\s*4/);
      assert.equal(await card(page, t300.id).locator('.wp-prop--proj').count(), 0, 'one project hides its name on the cards');
    });
    await capture(page, `project-${tag}`);
    if (theme === 'light' && width === 1440) await check('a lane fold is remembered in this browser', async () => {
      await page.goto(bench.base + '/tickets?vue=board'); await page.locator('.wp-swim').waitFor();
      await page.locator(`.wp-lane[data-lane="${health.id}"] .wp-lane__h`).click();
      await page.locator(`.wp-lane[data-lane="${health.id}"] .wp-lane__h[aria-expanded="false"]`).waitFor();
      await page.reload(); await page.locator('.wp-swim').waitFor();
      assert.equal(await page.locator(`.wp-lane[data-lane="${health.id}"] .wp-lane__h`).getAttribute('aria-expanded'), 'false');
      await page.locator(`.wp-lane[data-lane="${health.id}"] .wp-lane__h`).click();
      // Sub-group None is remembered too; All projects then shows the plain columns.
      await page.locator('[data-control="group"]:visible').click();
      await page.locator('.wp-group').getByRole('radiogroup', { name: 'Sub-group' }).getByRole('radio', { name: 'None' }).click();
      await page.keyboard.press('Escape');
      await page.locator('.wp-board').waitFor();
      await page.reload(); await page.locator('.wp-board').waitFor();
      assert.equal(await page.locator('.wp-swim').count(), 0);
      await page.locator('[data-control="group"]:visible').click();
      await page.locator('.wp-group').getByRole('radiogroup', { name: 'Sub-group' }).getByRole('radio', { name: 'Project' }).click();
      await page.keyboard.press('Escape');
      await page.locator('.wp-swim').waitFor();
    });
    if (theme === 'light' && width === 1440) await check('areas live in Filter → Area', async () => {
      await page.locator('[data-control="filter"]:visible').click();
      await page.locator('[data-filter-key="area"]').click();
      await page.locator('[data-filter-value="personal"]').click();
      await page.keyboard.press('Escape');
      await page.locator('[data-filter-chip="area"]').waitFor();
      await page.waitForTimeout(400);
      assert.match(await page.locator('[data-filter-chip="area"]').innerText(), /Area is\s*Personal and family/);
      assert.deepEqual(await page.locator('.work-card .work-card__title').allInnerTexts(), ['Book the sample check-up'], 'Personal and family keeps its project only');
      assert.match(await page.locator('.wp-switch').innerText(), /All projects\s*1/, 'the switcher counts the chosen area');
      await page.reload(); await page.locator('.work-card').first().waitFor(); await page.waitForTimeout(300);
      assert.equal(await page.locator('[data-filter-chip]').count(), 0, 'a reload shows no area filter');
    });
    await page.context().close();
  }

  // 2. The agent stack and its popover.
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 900, 390]) {
    const tag = `${width}-${theme}`;
    const page = await open(theme, width);
    await check(`agent stack ${tag}`, async () => {
      const c = card(page, t287.id);
      await c.scrollIntoViewIfNeeded();
      const stack = c.locator('[data-agent-stack]');
      await stack.waitFor();
      assert.match(await stack.innerText(), /^\s*3 working\s*$/, 'all three at work: the count once');
      assert.equal(await stack.locator('.wp-stack__t').evaluate(el => [...el.children].every(c => c.scrollWidth <= c.clientWidth + 1)), true, 'the label is not cut');
      // One agent: its name (cut with an ellipsis if long) and its whole state.
      const solo = card(page, t302.id).locator('[data-agent-stack]');
      assert.equal(await solo.locator('.wp-st').innerText(), 'Working');
      assert.equal(await solo.locator('.wp-st').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, 'the state is never cut');
      assert.equal(await stack.locator('.agent-character').count(), 3);
      const before = { card: await box(c), scroll: await scrollY(page), url: page.url() };
      await stack.click();
      const pop = page.locator('.wp-agpop');
      await pop.waitFor();
      const after = { card: await box(c), scroll: await scrollY(page), url: page.url() };
      assert.deepEqual(after, before, 'opening the popover moves nothing and opens no page');
      const rows = await pop.locator('.wp-agpop__row').evaluateAll(nodes => nodes.map(n => n.textContent ?? ''));
      checks[`popover-${tag}`] = rows;
      assert.equal(rows.length, 3);
      assert.match(rows[0], /Build the sample obsolete action.*Opus.*via Sample coordinator.*Working/s, 'implementer first, model, parent');
      assert.match(rows[1], /Review the sample obsolete action.*Sonnet.*via Sample coordinator/s);
      assert.match(rows[2], /Sample coordinator.*coordinates.*Working/s, 'the coordinator last');
      assert.deepEqual(await smallText(page, '.wp-agpop, .work-card'), [], 'no text under 14 px');
      const pb = (await pop.boundingBox())!;
      assert.ok(pb.x >= 0 && pb.x + pb.width <= width + 1, 'the popover fits the window');
      await capture(page, `popover-${tag}`);
      // Esc closes it and gives focus back to the stack.
      await page.keyboard.press('Escape');
      await pop.waitFor({ state: 'detached' });
      assert.equal(await stack.evaluate(el => el === document.activeElement), true);
      // A click outside closes it too.
      await stack.click(); await pop.waitFor();
      await page.mouse.click(5, (await page.viewportSize())!.height - 5);
      await pop.waitFor({ state: 'detached' });
      assert.deepEqual(await scrollY(page), before.scroll);
    });
    if (width === 1440 && theme === 'light') await check('Open chat opens the sub-agent conversation, read-only', async () => {
      const c = card(page, t287.id);
      await c.locator('[data-agent-stack]').click();
      const childId = `claude:${coordinator.nativeId}:agent:${children[0].id}`;
      await page.locator(`.wp-agpop__row[data-agent="${childId}"] [data-open-chat]`).click();
      await page.waitForURL(url => decodeURIComponent(url.pathname) === `/agents/${childId}`);
      await page.getByText(`SUBAGENT-REPLY-${children[0].id}`).first().waitFor();
      checks.subAgentComposer = await page.locator('textarea:visible').count();
      assert.equal(checks.subAgentComposer, 0, 'a sub-agent conversation has no composer');
      await capture(page, 'subagent-chat-1440-light');
    });
    await page.context().close();
  }

  // 3. Ticket actions: drag to Done with Undo, right-click and "…" menus.
  {
    const page = await open('light', 1440, '/tickets?vue=board&projet=sample%3Aboard');
    await check('drag to Done closes the ticket with Undo', async () => {
      // Open Done, as he does: a click on the folded strip.
      await page.locator('.wp-board > [data-fold="done"]').click();
      const done = page.locator('.wp-board > [data-work-column="done"]');
      await done.waitFor();
      // A person presses once the cards stop moving: during a view transition the page ignores the pointer.
      await page.waitForFunction(() => !document.documentElement.matches(':active-view-transition'));
      await page.waitForTimeout(300);
      const from = card(page, t300.id).locator('.work-card__title');
      const a = (await from.boundingBox())!, b = (await done.boundingBox())!;
      await page.mouse.move(a.x + 30, a.y + 8); await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, b.y + 120, { steps: 14 });
      await page.mouse.move(b.x + b.width / 2 + 1, b.y + 121);
      await page.waitForTimeout(200);
      assert.match(await done.locator('.wp-slot').innerText(), /Drop to close/, 'over Done, the slot says what the drop does');
      await capture(page, 'drag-done-1440-light');
      await page.mouse.up();
      await done.locator(`[data-ticket="${t300.id}"]`).waitFor();
      const toast = page.locator('.toast', { hasText: '#300 closed' });
      await toast.waitFor();
      assert.equal(await page.locator('dialog[open], [role="alertdialog"]').count(), 0, 'no confirm dialog');
      await Promise.all([...bench.service.boardSyncs]);
      assert.ok(issueWrites.includes('repos/example/sample/issues/300 state=closed'), `the GitHub issue closed (${issueWrites.join(', ')})`);
      await page.waitForTimeout(400);
      assert.ok(await toast.isVisible(), 'the toast is still on screen');
      await capture(page, 'closed-toast-1440-light');
      await toast.getByRole('button', { name: 'Undo' }).click();
      await page.locator(`.wp-board > [data-work-column="review"] [data-ticket="${t300.id}"]`).waitFor();
      await Promise.all([...bench.service.boardSyncs]);
      assert.ok(issueWrites.includes('repos/example/sample/issues/300 state=open'), 'Undo reopens the issue');
    });
    await check('right-click opens the card menu at the pointer, nothing moves', async () => {
      const c = card(page, t301.id);
      const before = { card: await box(c), scroll: await scrollY(page) };
      const title = (await c.locator('.work-card__title').boundingBox())!;
      // Undo just moved a card back: a person clicks once the board stops moving.
      await page.waitForFunction(() => !document.documentElement.matches(':active-view-transition'));
      await page.mouse.click(title.x + 40, title.y + 6, { button: 'right' });
      const menu = page.getByRole('menu', { name: /Actions for/ });
      await menu.waitFor();
      assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts().then(t => t.map(x => x.trim())), ['Close ticket', 'Move to…', 'Open on GitHub', 'Copy link']);
      const m = (await menu.boundingBox())!;
      assert.ok(Math.abs(m.x - (title.x + 40)) < 4 && Math.abs(m.y - (title.y + 10)) < 8, 'the menu opens at the pointer');
      assert.deepEqual({ card: await box(c), scroll: await scrollY(page) }, before);
      assert.deepEqual(await smallText(page, '.cmenu'), []);
      await capture(page, 'context-menu-1440-light');
      await menu.getByRole('menuitem', { name: 'Close ticket' }).click();
      await page.locator(`.wp-board > [data-work-column="done"] [data-ticket="${t301.id}"]`).waitFor();
      await page.locator('.toast', { hasText: '#301 closed' }).waitFor();
    });
    await check('Reopen a closed ticket from its menu', async () => {
      const c = card(page, t261.id);
      await c.click({ button: 'right', position: { x: 40, y: 12 } });
      const menu = page.getByRole('menu', { name: /Actions for/ });
      await menu.getByRole('menuitem', { name: 'Reopen' }).click();
      await page.locator(`.wp-board > [data-work-column="todo"] [data-ticket="${t261.id}"]`).waitFor();
      await page.locator('.toast', { hasText: '#261 reopened' }).waitFor();
      await Promise.all([...bench.service.boardSyncs]);
      assert.ok(issueWrites.includes('repos/example/sample/issues/261 state=open'));
    });
    await check('"…" on hover: Move to…, Open on GitHub, Copy link', async () => {
      const c = card(page, t302.id);
      await c.hover();
      const more = c.locator('[data-card-menu]');
      await more.click();
      const menu = page.getByRole('menu', { name: /Actions for/ });
      await menu.getByRole('menuitem', { name: 'Move to…' }).click();
      const sub = page.getByRole('menu', { name: 'Move to…' });
      await sub.getByRole('menuitemradio', { name: 'In progress' }).click();
      await page.locator(`.wp-board > [data-work-column="active"] [data-ticket="${t302.id}"]`).waitFor();
      // Open on GitHub opens the issue in a new tab.
      await card(page, t302.id).hover();
      await card(page, t302.id).locator('[data-card-menu]').click();
      const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('menu', { name: /Actions for/ }).getByRole('menuitem', { name: 'Open on GitHub' }).click()]);
      checks.githubUrl = popup.url();
      assert.match(popup.url(), /github\.com\/example\/sample\/issues\/302|about:blank/);
      await popup.close();
      await card(page, t302.id).hover();
      await card(page, t302.id).locator('[data-card-menu]').click();
      await page.getByRole('menu', { name: /Actions for/ }).getByRole('menuitem', { name: 'Copy link' }).click();
      await page.locator('.toast', { hasText: 'Link copied' }).waitFor();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      assert.match(copied, /\/tickets.*item=/);
      await capture(page, 'menu-done-1440-light');
    });
    await page.context().close();
  }

  // 4. The menu at 900 and 390, light and dark: the "…" button is there without hover on a phone.
  for (const theme of ['light', 'dark'] as const) for (const width of [900, 390]) {
    const tag = `${width}-${theme}`;
    const page = await open(theme, width, '/tickets?vue=board&projet=sample%3Aboard');
    await check(`card menu ${tag}`, async () => {
      const c = card(page, t287.id);
      await c.scrollIntoViewIfNeeded();
      if (width === 390) assert.equal(await c.locator('[data-card-menu]').evaluate(el => getComputedStyle(el.parentElement!).opacity), '1', 'visible without hover on a phone');
      else await c.hover();
      const before = { card: await box(c), scroll: await scrollY(page) };
      await c.locator('[data-card-menu]').click();
      const menu = page.getByRole('menu', { name: /Actions for/ });
      await menu.waitFor();
      const m = (await menu.boundingBox())!;
      assert.ok(m.x >= 0 && m.x + m.width <= width + 1, 'the menu fits the window');
      assert.deepEqual({ card: await box(c), scroll: await scrollY(page) }, before);
      if (width === 390) {
        const target = (await c.locator('[data-agent-stack]').boundingBox())!;
        assert.ok(target.height >= 44, `the stack is a 44 px target on a phone (${target.height})`);
      }
      await capture(page, `card-menu-${tag}`);
      await page.keyboard.press('Escape');
    });
    await page.context().close();
  }

  // 5. Observer: no "…" button and no write line, the read lines stay.
  {
    const page = await open('light', 1440, '/tickets?vue=board&projet=sample%3Aboard&observer=1');
    await check('observer keeps only the read lines', async () => {
      assert.equal(await page.locator('[data-card-menu]').count(), 0);
      await card(page, t287.id).click({ button: 'right', position: { x: 40, y: 12 } });
      const items = await page.getByRole('menu', { name: /Actions for/ }).getByRole('menuitem').allInnerTexts();
      assert.deepEqual(items.map(x => x.trim()), ['Open on GitHub', 'Copy link']);
    });
    await page.context().close();
  }

  await check('no page error', async () => { assert.deepEqual(errors, []); });
  findings.result = 'pass';
} catch (error) {
  findings.result = 'failed'; findings.error = String(error);
  const page = browser.contexts().flatMap(context => context.pages()).at(-1);
  if (page && !page.isClosed()) await capture(page, 'failure').catch(() => undefined);
  throw error;
} finally {
  findings.errors = errors; findings.githubWrites = githubWrites; findings.issueWrites = issueWrites;
  checkpoint();
  console.log(JSON.stringify({ result: findings.result, stage: findings.stage, checks: Object.keys(checks).length, captures: captures.length }, null, 2));
  await browser.close(); await bench.stop();
}
