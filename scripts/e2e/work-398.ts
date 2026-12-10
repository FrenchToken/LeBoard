import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { Ticket } from '../../shared/contracts';
import { addDays, parisDayOf } from '../../shared/work-board';
import { GithubSource } from '../../server/github';
import { FakeGithub } from '../../tests/fake-github';

/*
 * #398, Work and project pages, on synthetic data in a temporary home. At 1440×900 and 2000×1100:
 * 2. After a deep scroll in Home, a click on Work opens Work at its own top: the heading and the tabs are in view.
 * 12. Work → List: a long title wraps to two lines before it is cut. Work → Board: the surface never scrolls sideways.
 * 13. Ticket page: the Agent row reads « None active · 1 finished » on one line; the State row names both states
 *     (« Board: To validate · GitHub: closed »); a « Thread » jump by the state brings the ticket thread into view.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-398.ts --no-write -- --out <directory> [--before]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const out = resolve(arg('--out') ?? join(home, 'work-398'));
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const builder = bench.chat('sample-builder-398', 'Reader timeouts and long messages, a sample builder with a long name', 2);
const runner = bench.chat('sample-runner-398', 'Fix the findings of the third sample test pass, a long agent name', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');
const { startArtifactContent } = await import('../../server/artifact-content');
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);

// GitHub: one project, five lanes, long titles; #364 is closed on GitHub and To validate on the Board.
const gh = new FakeGithub('tester', 'example/sample');
const board = gh.project('Sample board: patient app with local models and its long name');
const long = (n: number) => `Sample ticket ${n}: a long title that needs more than one line in the list at 1440 px, with its last words kept`;
const lanes = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
for (let i = 0; i < 10; i++) gh.member(board, gh.issue(300 + i, i % 5 === 4 ? 'closed' : 'open', long(300 + i)), lanes[i % 5]);
const closed = gh.issue(364, 'closed', 'Sample item: close or finish it from the peek and the full page', '## Problem\n\n' + 'Synthetic paragraph.\n\n'.repeat(60));
gh.member(board, closed, 'To validate');
const ghDir = join(home, 'github-fake');
mkdirSync(ghDir, { recursive: true });
const source = new GithubSource({ home: ghDir, dataDir: ghDir, demo: false, port: 1, config: { sessionRoots: [], github: { owner: gh.owner, repository: gh.repository, project: board.number } } } as never, gh.run);
const github = bench.service.github as unknown as Record<string, unknown>;
github.get = (refresh?: boolean) => source.get(refresh);
github.forView = (refresh?: boolean) => source.get(refresh);
await source.get(true);
const ticket = { id: 'github:I_364', title: closed.title, number: 364, repository: 'example/sample' } as Ticket;
// Third Sol pass: a card whose agent is at work, with a long name (the board's agent line kept 38 of 158 px).
bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: 'github:I_300', role: 'implementer' },
  { kind: 'agent', sessionId: runner.id, ref: 'Synthetic start' }, { id: 'github:I_300', title: long(300), number: 300, repository: 'example/sample' } as Ticket);
const actor = { kind: 'agent' as const, sessionId: builder.id, ref: 'Synthetic start' };
const started = bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id, role: 'implementer' }, actor, ticket).assignment;
bench.service.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: started.id, expectedRevision: started.revision, endReason: 'completed', result: { summary: 'Synthetic work done.', prs: [] } }, actor, ticket);

// A local project whose Home is a long page (the setup of scripts/e2e/project-audit-286.ts, smaller).
const COACH = randomUUID();
(bench.service.personalAgents as unknown as { roleOf: (id: string) => string | null }).roleOf = id => (id === COACH ? 'coach' : null);
const store = bench.service.store;
const project = store.workProjects.create('Synthetic long home project', 'Synthetic notes.');
store.plans.apply(project.id, { goal: { text: 'Synthetic goal.', proof: 'A table.', due: addDays(parisDayOf(new Date()), 4), source: 'Coach' }, now: { text: 'Predict the score', who: 'You', minutes: 5 } }, 0, 'coach');
const auditHtml = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{font:17px/1.5 system-ui;margin:0;padding:20px 24px}section{min-height:900px}</style></head><body>`
  + `<h1>Why this synthetic project</h1>${['Why', 'Context', 'Research', 'What you asked'].map(name => `<section><h2>${name}</h2><p>Synthetic text.</p></section>`).join('')}</body></html>`;
const audit = bench.service.pages.publish({ title: 'Synthetic home', html: auditHtml, project: 'none', purpose: 'explain', origin: 'work', reason: 'asked' } as never, { provider: 'claude', sessionId: COACH, path: null });
const { runProjectTool } = await import('../../server/project-tool');
const service = bench.service;
runProjectTool({ action: 'home', project: project.slug, page: audit.id }, `claude:${COACH}`, {
  projects: store.workProjects, sources: () => service.projectSources(), link: (id, input, by) => service.linkProject(id, input, by),
  addTodo: todo => service.workBoard.write(todo, service.notes), origin: bench.base, plans: store.plans, planView: ref => service.planView(ref),
  agentName: who => service.planDeps().agentName(who), todos: service.workBoard });

const errors: string[] = [], checks: Record<string, string> = {}, captures: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function open(width: number, height: number, path: string) {
  bench.resetDisplay({ 'master-board.theme': 'light', 'master-board.work.done': 'shown' });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light', locale: 'en-US' });
  await context.addInitScript('window.__name = (f) => f');
  await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}${path}`);
  await page.waitForFunction(() => !document.querySelector('.is-booting, .route-loading'));
  return page;
}
async function capture(page: Page, name: string) {
  const file = join(out, `${before ? 'before' : 'after'}-${name}.png`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: file }); captures.push(file);
}
async function check(name: string, run: () => Promise<void>) { if (before) return; await run(); checks[name] = 'pass'; }
const top = (page: Page, selector: string) => page.locator(selector).first().evaluate(el => Math.round(el.getBoundingClientRect().top));

try {
  for (const [width, height] of [[1440, 900], [2000, 1100]] as const) {
    // Line 2.
    let page = await open(width, height, `/projects/${project.slug}`);
    await page.locator('.ph-tab[data-tab="home"][aria-selected="true"]').waitFor();
    await page.locator('.ph-tabpanel[data-tab="home"] iframe').first().waitFor();
    await page.waitForTimeout(800);
    await page.evaluate(() => { for (const el of [document.scrollingElement, ...document.querySelectorAll('.work-page, main')]) if (el) el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(200);
    const homeTabs = await top(page, '.ph-tabs');
    await page.locator('.ph-tab[data-tab="work"]').click();
    await page.locator('.ph-tabpanel[data-tab="work"]').waitFor();
    await page.waitForTimeout(200);
    await capture(page, `project-work-after-deep-home-${width}`);
    await check(`line 2: Work opens at its own top after a deep scroll in Home (${width})`, async () => {
      const tabs = await top(page, '.ph-tabs'), title = await top(page, '.ph-title');
      assert.ok(tabs >= 0 && tabs < height, `the tabs are in view (${tabs})`);
      assert.ok(title >= 0 && title < 300, `the heading is in the first view, under the tab bar (${title})`);
      // Second Sol pass: the tab bar moved from y 10 (Home) to y 395 (Work). One shell: it keeps its place.
      assert.ok(Math.abs(tabs - homeTabs) <= 1, `the tab bar keeps its place (Home ${homeTabs}, Work ${tabs})`);
    });
    // Second Sol pass: « 0 open items » while agents' tasks were in progress. The count is his own open to-dos.
    await check(`the Work property names what it counts (${width})`, async () => {
      assert.equal((await page.locator('[data-prop="open"] dt').innerText()).trim(), 'Your open to-dos');
    });
    await page.context().close();

    // Line 12: list.
    page = await open(width, height, '/tickets?vue=list');
    await page.locator('.wp-lr__t').first().waitFor();
    await capture(page, `tickets-list-${width}`);
    await check(`line 12: a long list title wraps to two lines before it is cut (${width})`, async () => {
      const title = await page.locator('.wp-lr__t', { hasText: 'Sample ticket 300' }).first().evaluate(el => {
        const style = getComputedStyle(el);
        return { whiteSpace: style.whiteSpace, clamp: style.webkitLineClamp, lines: Math.round(el.getBoundingClientRect().height / parseFloat(style.lineHeight)), cut: el.scrollHeight > el.clientHeight + 1 };
      });
      assert.equal(title.whiteSpace, 'normal', JSON.stringify(title));
      assert.equal(title.clamp, '2', JSON.stringify(title));
      if (width === 1440) assert.equal(title.lines, 2, JSON.stringify(title));
      assert.equal(title.cut, false, `the whole title fits in two lines (${JSON.stringify(title)})`);
    });
    await check(`third pass: a long project name wraps in the Project column (${width})`, async () => {
      const name = await page.locator('.wp-lr__proj > span').first().evaluate(el => ({ cut: el.scrollWidth > el.clientWidth + 1, whiteSpace: getComputedStyle(el).whiteSpace }));
      assert.deepEqual(name, { cut: false, whiteSpace: 'normal' });
    });
    await check(`second pass: an agent's long name wraps in the Agent column (${width})`, async () => {
      const name = await page.locator('.wp-lr__agent .wp-agent__name').first().evaluate(el => ({ cut: el.scrollWidth > el.clientWidth + 1, whiteSpace: getComputedStyle(el).whiteSpace }));
      assert.deepEqual(name, { cut: false, whiteSpace: 'normal' });
    });
    await page.context().close();

    // Line 12: board.
    page = await open(width, height, '/tickets?vue=board');
    await page.locator('.work-page__surface [data-board]').first().waitFor();
    await capture(page, `tickets-board-${width}`);
    await check(`line 12: the board never scrolls sideways (${width})`, async () => {
      const sideways = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.work-page__surface, .wp-swim, .wp-board, html')]
        .map(el => [el.className || el.tagName, el.scrollWidth - el.clientWidth] as const).filter(([, extra]) => extra > 1));
      assert.deepEqual(sideways, []);
      assert.equal(await page.locator('.wp-swim__col').count(), 5, 'five status columns, Done open');
    });
    await check(`third pass: a card's agent name takes a second line instead of being cut (${width})`, async () => {
      const names = await page.locator('[data-board] .wp-stack__name, [data-board] .wp-agent__name').evaluateAll(nodes => nodes.map(el => ({ text: el.textContent, cut: el.scrollWidth > el.clientWidth + 1 })));
      assert.ok(names.length > 0, 'a card shows its agent');
      assert.deepEqual(names.filter(name => name.cut), []);
    });
    await page.context().close();

    // Line 13: the ticket page.
    page = await open(width, height, `/work/item/${encodeURIComponent('github:I_364')}`);
    await page.locator('.doc-props').waitFor();
    await page.locator('[data-finished-fold]').first().waitFor();
    await capture(page, `ticket-item-${width}`);
    await check(`line 13: the Agent row says « None active · 1 finished » on one line (${width})`, async () => {
      const line = page.locator('[data-agents-line]');
      assert.equal((await line.innerText()).replace(/\s+/g, ' ').trim(), 'None active · 1 finished');
      const boxes = await line.locator(':scope > *').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2)));
      assert.ok(Math.abs(boxes[0] - boxes[1]) <= 3, `one line (${boxes})`);
    });
    await check(`line 13: the State row names the Board and the GitHub states (${width})`, async () => {
      const text = (await page.locator('[data-state-line]').innerText()).replace(/\s+/g, ' ').trim();
      assert.match(text, /^Board: To validate · GitHub: closed Thread ↓$/);
    });
    await check(`line 13: « Thread » brings the ticket thread into view (${width})`, async () => {
      await page.locator('[data-thread-jump]').click();
      await page.waitForTimeout(300);
      const at = await top(page, '[data-section="thread"]');
      assert.ok(at >= 0 && at < height - 120, `the thread starts in view (${at})`);
    });
    await capture(page, `ticket-item-thread-${width}`);
    await page.context().close();
  }
  await check('no page error', async () => assert.deepEqual(errors, []));
} finally {
  writeFileSync(join(out, `${before ? 'before' : 'after'}-findings.json`), JSON.stringify({ checks, captures, errors }, null, 2));
  console.log(JSON.stringify({ checks, errors }, null, 2));
  await browser.close(); await content.close(); await bench.stop();
}
