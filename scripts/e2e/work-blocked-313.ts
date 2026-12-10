import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Locator, type Page } from 'playwright-core';
import type { Ticket, TicketProject } from '../../shared/contracts';
import type { WorkAgent, WorkDeclaration } from '../../shared/work';
import type { DisplayValues } from '../../shared/display-preferences';

// #313, the owner on 16 Nov 2026: « you're not working on those tickets ». Three cards, In progress, on synthetic data:
// one agent working, one that declared it is blocked on the owner, one that declared it is blocked on another agent.
// A later turn retired both blockers on the server (the incident), so the projection says "working" for all three.
// The cards say "Waiting for you: <reason>" and "Blocked: <reason>", never the green "Working"; every "working" count is 1.
// At 1440 and 390, light and dark. node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-blocked-313.ts --no-write -- --out <directory>
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
if (outAt < 0 || !process.argv[outAt + 1] || process.argv[outAt + 1].startsWith('--')) throw Error('Pass --out <capture-directory>.');
const out = resolve(process.argv[outAt + 1]);
mkdirSync(out, { recursive: true });
// --before: the same scenario on the code before the fix; checks are recorded, never thrown, and captures say "before".
const before = process.argv.includes('--before');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const builder = bench.chat('sample-builder', 'Sample builder', 2);
const waiter = bench.chat('sample-waiter', 'Sample coordinator', 2);
const queued = bench.chat('sample-queued', 'Sample follower', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831');

const now = new Date().toISOString();
const statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
const projects: TicketProject[] = [{ id: 'sample:board', title: 'Sample board', number: 1, url: '', statuses, available: true }];
const mk = (n: number, title: string): Ticket => ({
  id: `github:example/sample#${n}`, title, number: n, body: 'Synthetic.', status: 'In progress', source: 'github', repository: 'example/sample',
  externalId: `I_sample${n}`, url: `https://github.com/example/sample/issues/${n}`, labels: [], assignees: [], updatedAt: now, threadIds: [],
  issueState: 'open', projects: [{ projectId: 'sample:board', itemId: `item:${n}`, status: 'In progress' }],
});
const tickets = [mk(77, 'Sample export runs every night'), mk(89, 'Sample layout for the reading pane'), mk(164, 'Sample search keeps its filters')];
const [tWorking, tOwner, tAgent] = tickets;
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects, tickets, statuses, fetchedAt: now, stale: false,
});
// A second project, so All projects shows lanes and the lane counts.
const store = bench.service.store;
const other = store.workProjects.create('Sample errands');
store.createTask('Sample errand', 'Synthetic.', { localProjectId: other.id, due: null });

const OWNER_REASON = 'Waiting for Owner: pick the sample reading-pane layout before the build starts';
const AGENT_REASON = 'the sample builder must land the export first';
const start = (sessionId: string, ticket: Ticket) => bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id },
  { kind: 'agent', sessionId, ref: 'Synthetic declaration' }, ticket);
start(builder.id, tWorking);
const held = start(waiter.id, tOwner).assignment;
// The real declaration path for the blocker on the owner.
bench.service.work.mutate({ action: 'declare', requestId: randomUUID(), assignmentId: held.id, expectedRevision: held.revision, state: 'blocked', reason: OWNER_REASON },
  { kind: 'agent', sessionId: waiter.id, ref: 'Synthetic declaration' }, tOwner);
start(queued.id, tAgent);
// The incident: a later turn retired both blockers, so the projection says "working". The API refuses `waitingOn` on a
// blocked declaration today; an older row can carry it, and the card must then say "Blocked", not "Waiting for you".
const originalWork = bench.service.workSnapshot.bind(bench.service);
const declared = (since: string): WorkDeclaration => ({ state: 'blocked', reason: AGENT_REASON, waitingOn: { sessionId: builder.id }, since,
  evidence: { source: 'Explicit work declaration', ref: 'Synthetic declaration', observedAt: since }, declaredBy: { kind: 'agent', sessionId: queued.id } });
bench.service.workSnapshot = async () => {
  const work = await originalWork();
  const live = new Date(Date.now() + 5 * 60_000).toISOString(), at = new Date().toISOString();
  return { ...work, tickets: work.tickets.map(item => ({ ...item, agents: item.agents.map((agent): WorkAgent => {
    const declaration = agent.sessionId === queued.id ? declared(agent.assignment.createdAt) : agent.assignment.declaration;
    return { ...agent, status: 'working', reason: null, waitingOn: null, assignment: { ...agent.assignment, declaration },
      signals: [{ status: 'working', since: at, evidence: { source: 'Synthetic turn', ref: agent.sessionId, observedAt: at }, expiresAt: live, reason: null, waitingOn: null, requestIds: [] }],
      retiredDeclaration: declaration && declaration.state === 'blocked' ? { declaration, cause: 'session-activity', evidence: { source: 'Synthetic turn', ref: agent.sessionId, observedAt: at } } : null };
  }) })) };
};

const captures: string[] = [];
const findings: Record<string, unknown> = { startedAt: now, output: out, captures, checks: {} as Record<string, unknown>, result: 'running' };
const checks = findings.checks as Record<string, unknown>;
const checkpoint = () => writeFileSync(join(out, 'findings.json'), JSON.stringify(findings, null, 2));
checkpoint();
async function capture(page: Page, name: string, locator?: Locator) {
  const file = join(out, `${before ? 'before' : 'after'}-${name}.png`);
  await (locator ?? page).screenshot({ path: file });
  captures.push(file); checkpoint();
}
const errors: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function open(theme: 'dark' | 'light', width: number, path: string) {
  bench.resetDisplay({ 'master-board.theme': theme, 'master-board:shape': 'square' } satisfies DisplayValues);
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme: theme, hasTouch: phone, isMobile: phone });
  await context.addInitScript('window.__name = (f) => f');
  await context.addInitScript(() => localStorage.setItem('master-board.locale', 'en'));
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
  page.setDefaultTimeout(12_000);
  await page.goto(bench.base + path);
  await page.locator('.work-card').first().waitFor();
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  await page.locator('.work-card [data-agent-stack]').first().waitFor();
  await page.waitForTimeout(500);
  return page;
}
const card = (page: Page, id: string) => page.locator(`.work-card:has([data-ticket="${id}"])`);
const scrollY = (page: Page) => page.evaluate(() => [scrollX, scrollY]);
/** Text under 14 px among visible text in the given roots. */
const smallText = (page: Page, selector: string) => page.evaluate(selector =>
  [...document.querySelectorAll<HTMLElement>(selector)].flatMap(root => [root, ...root.querySelectorAll<HTMLElement>('*')])
    .filter(el => el.getClientRects().length && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()))
    .filter(el => parseFloat(getComputedStyle(el).fontSize) < 14).map(el => `${el.className}: ${el.textContent!.trim().slice(0, 30)}`), selector);
async function check(name: string, run: () => Promise<void>) {
  findings.stage = name; checkpoint();
  try { await run(); checks[name] = 'pass'; } catch (error) { if (!before) throw error; checks[name] = `fail: ${String(error).split('\n')[0]}`; }
  checkpoint();
}
const OWNER_LINE = 'Waiting for you: pick the sample reading-pane layout before the build starts';
const AGENT_LINE = `Blocked: ${AGENT_REASON}`;

try {
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    const tag = `${width}-${theme}`;
    // One project: its board, then All projects: the lanes and their counts.
    const page = await open(theme, width, '/tickets?vue=board&projet=sample%3Aboard');
    await check(`card lines ${tag}`, async () => {
      const working = card(page, tWorking.id).locator('[data-agent-stack]');
      assert.equal(await working.locator('.wp-st').innerText(), 'Working');
      for (const [ticket, line, mark] of [[tOwner, OWNER_LINE, 'waiting'], [tAgent, AGENT_LINE, 'blocked']] as const) {
        const stack = card(page, ticket.id).locator('[data-agent-stack]');
        const state = stack.locator('.wp-st'), why = stack.locator('.wp-stack__why');
        const label = mark === 'waiting' ? 'Waiting for you' : 'Blocked';
        // The name and the state keep their row as today; the state word is never cut.
        assert.equal(await state.innerText(), label);
        assert.equal(await state.evaluate((el, mark) => el.classList.contains(`wp-st--${mark}`), mark), true);
        assert.equal(await state.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, `${label} is not cut`);
        assert.equal(await stack.locator('.wp-st--working, .wp-dot--live').count(), 0, 'never the green Working');
        // The reason: a quiet row under the name, two lines at most, the whole line in its title.
        assert.equal(await why.getAttribute('title'), line, 'the whole line is the title');
        assert.equal(line, `${label}: ${(await why.innerText()).trim()}`);
        const rows = await why.evaluate(el => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
        assert.ok(rows >= 1 && rows <= 2, `the reason takes one or two lines (${rows})`);
        const geo = await stack.evaluate(el => {
          const r = (s: string) => el.querySelector(s)!.getBoundingClientRect();
          return { name: r('.wp-stack__name').width, nameX: r('.wp-stack__name').left, whyX: r('.wp-stack__why').left + parseFloat(getComputedStyle(el.querySelector('.wp-stack__why')!).paddingLeft),
            whyTop: r('.wp-stack__why').top, stateBottom: r('.wp-st').bottom, right: r('.wp-stack__why').right, box: el.getBoundingClientRect().right };
        });
        assert.ok(geo.name >= 40, 'the name stays readable');
        assert.ok(Math.abs(geo.whyX - geo.nameX) <= 1, 'the reason starts under the name');
        assert.ok(geo.whyTop >= geo.stateBottom - 1, 'the reason sits under the state row');
        assert.ok(geo.right <= geo.box + 1, 'the reason stays inside its card');
        const { name } = geo, shown = { w: (await state.boundingBox())!.width };
        checks[`line-${ticket.number}-${tag}`] = { line, nameWidth: Math.round(name), stateWidth: Math.round(shown.w) };
      }
      assert.match(await page.locator('.wh-working').innerText(), /^\s*1 agent working\s*$/, 'the board summary counts one');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'no page overflow');
      assert.deepEqual(await smallText(page, '.wp-head, .work-card'), [], 'no text under 14 px');
    });
    await card(page, tOwner.id).scrollIntoViewIfNeeded();
    await capture(page, `board-${tag}`);
    await capture(page, `card-owner-${tag}`, card(page, tOwner.id));
    await capture(page, `card-agent-${tag}`, card(page, tAgent.id));
    await check(`popover ${tag}`, async () => {
      for (const [ticket, line] of [[tOwner, OWNER_LINE], [tAgent, AGENT_LINE]] as const) {
        const c = card(page, ticket.id), stack = c.locator('[data-agent-stack]');
        await c.scrollIntoViewIfNeeded();
        const scrolled = await scrollY(page);
        await stack.click();
        const pop = page.locator('.wp-agpop');
        await pop.waitFor();
        assert.deepEqual(await scrollY(page), scrolled, 'opening the popover scrolls nothing');
        const state = pop.locator('.wp-agpop__row .wp-st');
        assert.equal(await state.innerText(), line, 'the popover says the whole line');
        assert.equal(await state.evaluate(el => [el, ...el.querySelectorAll('*')].every(n => n.scrollWidth <= n.clientWidth + 1)), true, 'the popover line is not cut');
        assert.equal(await pop.locator('.wp-st--working').count(), 0);
        assert.deepEqual(await smallText(page, '.wp-agpop'), []);
        const pb = (await pop.boundingBox())!;
        assert.ok(pb.x >= 0 && pb.x + pb.width <= width + 1, 'the popover fits the window');
        await capture(page, `popover-${ticket.number}-${tag}`);
        await page.keyboard.press('Escape');
        await pop.waitFor({ state: 'detached' });
      }
    });
    await page.goto(bench.base + '/tickets?vue=board');
    await page.locator('.wp-swim').waitFor();
    await check(`lane counts ${tag}`, async () => {
      const sub = page.locator('.wp-lane[data-lane="sample:board"] .wp-lane__sub');
      assert.equal((await sub.innerText()).trim(), '1 working · 1 waiting for you');
      assert.match(await page.locator('.wh-working').innerText(), /^\s*1 agent working\s*$/);
    });
    await capture(page, `lanes-${tag}`);
    await page.context().close();
  }
  await check('no page error', async () => { assert.deepEqual(errors, []); });
  findings.result = before ? 'before: checks recorded, not asserted' : 'pass';
} catch (error) {
  findings.result = 'failed'; findings.error = String(error);
  const page = browser.contexts().flatMap(context => context.pages()).at(-1);
  if (page && !page.isClosed()) await capture(page, 'failure').catch(() => undefined);
  throw error;
} finally {
  findings.errors = errors;
  checkpoint();
  console.log(JSON.stringify({ result: findings.result, stage: findings.stage, checks: Object.keys(checks).length, captures: captures.length }, null, 2));
  await browser.close(); await bench.stop();
}
