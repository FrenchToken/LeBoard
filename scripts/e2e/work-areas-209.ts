import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { Ticket } from '../../shared/contracts';
import type { WorkSession } from '../../shared/work';

/*
 * #209 (Work: areas and project chips on top, live agents strip, compact rows, readable thread titles).
 * Synthetic data only, in the launcher's temporary HOME and database. No job starts.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-areas-209.ts --no-write [--baseline] [--out <dir>]
 * --baseline: screenshots only, for the page before the change.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const baseline = process.argv.includes('--baseline');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/work-areas-209', baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = {
  sessionRoots: [home], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } },
  projects: [
    { id: 'sample-tools', label: 'Sample tools', repositories: ['example/sample'] },
    { id: 'learning', label: 'Study notes', repositories: ['example/notes'] },
  ],
} as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('work-areas-worker', 'Sample builder', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
bench.service.questionAnswers.notify = () => {};
bench.service.personalAgentAnswers.notify = () => {};

const now = Date.now();
const iso = (offsetMinutes: number) => new Date(now + offsetMinutes * 60_000).toISOString();
const statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
const ticket = (n: number, title: string, repository: string, issueState: 'open' | 'closed' = 'open'): Ticket => ({
  id: `github:${repository}#${n}`, title, number: n, body: 'A synthetic work item.', status: issueState === 'closed' ? 'Done' : 'Backlog',
  source: 'github', repository, externalId: null, url: null, labels: [], assignees: [], updatedAt: iso(-n * 37), threadIds: [], issueState,
});
const tickets: Ticket[] = [
  ticket(31, 'Check the sample build on a clean machine', 'example/sample'),
  ticket(32, 'Prepare the sample release notes and the changelog for the spring update, with every new screen named', 'example/sample'),
  ticket(33, 'Review the sample changes', 'example/sample'),
  ticket(34, 'Hidden sample budget line', 'example/sample'),
  ticket(35, 'Hidden sample salary table', 'example/sample'),
  ticket(36, 'Record the sample result', 'example/sample', 'closed'),
  ticket(37, 'Fix the sample date picker', 'example/sample', 'closed'),
  ticket(12, 'Summarise chapter three of the sample course', 'example/notes'),
  ticket(13, 'Write flash cards for the sample course', 'example/notes'),
];
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets, statuses, fetchedAt: iso(0), stale: false,
});
bench.service.privateWords.write({ words: [], phrases: ['Hidden sample'], allow: [] });

const store = bench.service.store;
const homeProject = store.workProjects.create('Home move');
const launch = store.workProjects.create('Launch review');
const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date(now + offset * 86_400_000));
store.createTask('Book the sample van', '', { localProjectId: homeProject.id, due: day(-1) });
store.createTask('Pack the sample kitchen', '', { localProjectId: homeProject.id, due: day(0) });
store.createTask('Draft the sample agenda', '', { localProjectId: launch.id, due: day(3) });
const todo = (title: string, domain: string, due: string | null) => bench.service.workBoard.write({ action: 'create', requestId: crypto.randomUUID(), title, domain, due }, bench.service.notes);
todo('Call the sample plumber', 'Personal', day(0));
todo('Renew the sample library card', 'Personal', null);
todo('Send the sample invoice', 'Business', day(2));

bench.service.work.mutate(
  { action: 'start', requestId: crypto.randomUUID(), assignmentId: crypto.randomUUID(), expectedRevision: 0, ticket: tickets[1].id },
  { kind: 'agent', sessionId: worker.id, ref: 'Synthetic work declaration' }, tickets[1],
);
// #209 follow-up: an ended agent on #31 gives the short "1 agent finished" owner label.
const finisher = bench.chat('work-areas-finisher', 'Sample checker', 4);
const ended = bench.service.work.mutate(
  { action: 'start', requestId: crypto.randomUUID(), assignmentId: crypto.randomUUID(), expectedRevision: 0, ticket: tickets[0].id },
  { kind: 'agent', sessionId: finisher.id, ref: 'Synthetic work declaration' }, tickets[0],
).assignment;
bench.service.work.mutate({ action: 'end', requestId: crypto.randomUUID(), assignmentId: ended.id, expectedRevision: ended.revision, result: { summary: 'Checked the sample build' } } as never,
  { kind: 'agent', sessionId: finisher.id, ref: 'Synthetic work declaration' });
const navigation = (sessionId: string) => ({ sessionId, kind: 'unavailable' as const, parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' as const });
const session = (sessionId: string, name: string, state: 'working' | 'idle', since: number, expires: number): WorkSession => ({
  sessionId, name, provider: sessionId.startsWith('codex') ? 'codex' : 'claude', navigation: navigation(sessionId), tickets: [], artifacts: [],
  parent: null, root: { sessionId, name, provider: sessionId.startsWith('codex') ? 'codex' : 'claude' },
  runtimeObservation: { sessionId, state, since: iso(since), expiresAt: iso(expires), reason: null, evidence: { source: 'synthetic', ref: 'bench', observedAt: iso(0) } },
});
const synthetic = [
  session('claude:00000000-0000-4000-8000-000000000001', 'Tu participes à l’agora : review the sample launch. Read /tmp/regie-home/sample/memory/agora/2026-11-13-sample-launch-review.md first.', 'working', -15, 10),
  session('codex:00000000-0000-4000-8000-000000000002', 'Sample nightly digest', 'working', -50, -5),
  session('claude:00000000-0000-4000-8000-000000000003', 'Sample planning chat', 'idle', -90, 30),
  // A Board job thread: counted once as a background job, never a card.
  session('codex:00000000-0000-4000-8000-000000000004', '[MASTER_BOARD_NEWSROOM]\nWrite the sample news edition from the reading pass.', 'idle', -5, -1),
];
const service = bench.service as unknown as { buildWorkSnapshot: () => Promise<{ sessions: WorkSession[] }> };
const build = service.buildWorkSnapshot.bind(bench.service);
service.buildWorkSnapshot = async () => {
  const snapshot = await build();
  snapshot.sessions.push(...synthetic.filter(item => !snapshot.sessions.some(s => s.sessionId === item.sessionId)));
  return snapshot;
};
bench.service.workView.invalidate();

const errors: string[] = [];
let checks = 0;
async function settle(page: Page) {
  await page.waitForFunction(() => !document.querySelector('.is-booting,.route-loading,.workspace-pending'));
  await page.locator('.work-page').waitFor();
  await page.waitForTimeout(500);
}
async function metrics(page: Page) {
  const result = await page.locator('.work-page').evaluate(root => ({
    selects: root.querySelectorAll('select').length,
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
    paths: [...root.querySelectorAll('.wl-row__title,.ws-agent__name,.ws-row__name,.wt-title')].map(el => el.textContent ?? '').filter(text => /\/Users\/|~\//.test(text)),
    // Never a session or agent id in a title or an owner (List, To-dos, strip).
    ids: [...root.querySelectorAll('.wl-row__title,.wl-own,.ws-agent__name,.ws-row__name,.wt-title,.wt-own')].map(el => (el.textContent ?? '').trim())
      .filter(text => /^(claude|codex):|[0-9a-f]{8}-[0-9a-f]{4}/i.test(text)),
  }));
  assert.equal(result.selects, 0, 'no native selects');
  assert.equal(result.overflow, false, 'no page overflow');
  assert.deepEqual(result.paths, [], 'no file path in a title');
  assert.deepEqual(result.ids, [], 'no session or agent id on screen');
  checks += 4;
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  const combos: [string, 'light' | 'dark', number][] = baseline
    ? [['square', 'light', 1440], ['square', 'dark', 390]]
    : [['square', 'light', 1440], ['square', 'dark', 390], ['sharp', 'light', 1440], ['sharp', 'dark', 390], ['soft', 'light', 1440], ['soft', 'dark', 390], ['square', 'dark', 1440], ['square', 'light', 390]];
  for (const [shape, theme, width] of combos) {
    // The Board keeps display choices on the server: set them for this combination before the page loads.
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme, 'master-board:shape': shape } });
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: theme, deviceScaleFactor: 2 });
    await context.addInitScript(({ theme, shape }) => {
      localStorage.setItem('master-board.theme', theme);
      localStorage.setItem('master-board:shape', shape);
      localStorage.setItem('master-board.locale', 'en');
      // The square Work header (15 Nov) folds the agents strip under its summary; this run reads it open.
      localStorage.setItem('master-board.work.agents-fold', 'open');
    }, { theme, shape });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const tag = `${shape}-${width}-${theme}`;
    const views: [string, string][] = baseline
      ? [['list', '/tickets?vue=list'], ['todos', '/tickets?vue=todos'], ['agents', '/tickets?vue=agents'], ['board', '/tickets?vue=board']]
      : [['list', '/tickets'], ['todos', '/tickets?vue=todos'], ['agents', '/tickets?vue=agents'], ['board', '/tickets?vue=board'], ['overview', '/tickets?vue=overview']];
    for (const [name, path] of views) {
      await page.goto(bench.base + path);
      await settle(page);
      if (!baseline) await metrics(page);
      await page.screenshot({ path: join(out, `work-${name}-${tag}.png`), fullPage: width === 390 });
    }
    if (!baseline) {
      await page.goto(bench.base + '/tickets');
      await settle(page);
      // 1. The area filter and the Projects menu are on the page, with no menu open (the chip row folded into the menu).
      const areas = page.getByRole('radiogroup', { name: 'Area' });
      await areas.waitFor();
      assert.ok(await areas.isVisible(), 'area filter visible');
      assert.equal(await page.locator('[role="menu"]').count(), 0, 'no menu open');
      await page.locator('.wsq-projects').click();
      assert.ok(await page.getByRole('menuitemradio', { name: /^All projects/ }).isVisible(), 'All projects in the Projects menu');
      assert.ok(await page.getByRole('menuitemradio', { name: /^Sample tools/ }).isVisible(), 'project in the Projects menu');
      await page.keyboard.press('Escape');
      await page.locator('[role="menu"]').waitFor({ state: 'detached' });
      checks += 4;
      // 2. Agents strip: the no-ticket agora thread shows by its subject; the expired one never says working.
      const strip = page.locator('.ws-strip');
      await strip.getByText('Agora · Sample launch review', { exact: false }).first().waitFor();
      const digest = strip.locator('[data-agent-state]', { hasText: 'Sample nightly digest' }).first();
      if (await digest.count()) assert.notEqual(await digest.getAttribute('data-agent-state'), 'working', 'expired observation is not working');
      // The agora thread has no ticket and runs now: it counts. The expired digest and the idle chats do not.
      assert.ok(/\b1 agent working/.test(await page.locator('.wsq-summary').innerText()), 'header counts agents without a ticket');
      // Real names on every path and at every width, from the first load: never a fallback for a named thread.
      const cardNames = await strip.locator('.ws-agent__name').allInnerTexts();
      assert.ok(cardNames.includes('Sample builder'), `real name on first load (${cardNames.join(', ')})`);
      assert.equal(cardNames.filter(name => /conversation$|^Working on/.test(name)).length, 0, 'no fallback name for a named thread');
      assert.equal((await page.locator('.wl [data-ticket="github:example/sample#32"] .wl-own').innerText()).trim(), 'Sample builder');
      checks += 3;
      // Job threads: no card, no bracketed tag; one "background job" line in the strip header.
      assert.equal(await strip.locator('.ws-agent', { hasText: /\[|News edition/ }).count(), 0, 'no card for a job thread');
      assert.match(await strip.locator('.ws-head').innerText(), /1 background job/);
      assert.doesNotMatch(await strip.innerText(), /Not observed[^\n]*last seen just now/i, 'not observed never says last seen now');
      // Owner column: a short Done label with the full words in its title.
      const owner = page.locator('.wl [data-ticket="github:example/sample#31"] .wl-own');
      assert.equal((await owner.innerText()).trim(), '1 agent finished');
      assert.match((await owner.getAttribute('title')) ?? '', /finished/);
      checks += 6;
      // 3. Open items only; Done behind the toggle.
      const list = page.locator('.wl');
      assert.equal(await list.getByText('Record the sample result').count(), 0, 'done ticket hidden by default');
      await page.getByRole('checkbox', { name: /Show done/ }).click();
      await list.getByText('Record the sample result').waitFor();
      await page.getByRole('checkbox', { name: /Show done/ }).click();
      checks += 2;
      // 4. Private rows: one bounded row per group, no lone marker.
      assert.equal(await list.locator('.wl-private').count(), 1, 'one private row');
      assert.ok((await list.locator('.wl-private').innerText()).includes('2 private items'));
      assert.equal(await page.locator('.private-group').count(), 0, 'no floating private marker');
      checks += 3;
      // 5. Areas filter projects, tickets and to-dos.
      await areas.getByRole('radio', { name: /^Learning/ }).click();
      await list.getByText('Summarise chapter three of the sample course').waitFor();
      assert.equal(await list.getByText('Check the sample build on a clean machine').count(), 0);
      await areas.getByRole('radio', { name: /^Personal and family/ }).click();
      await list.getByText('Call the sample plumber').waitFor();
      assert.equal(await list.getByText('Summarise chapter three of the sample course').count(), 0);
      await areas.getByRole('radio', { name: /^To sort/ }).click();
      await list.getByText('Draft the sample agenda').waitFor();
      await areas.getByRole('radio', { name: /^All/ }).click();
      checks += 5;
      // 6. Search finds the agora thread.
      await page.getByRole('searchbox', { name: /Search work/ }).fill('agora');
      await strip.getByText('Agora · Sample launch review', { exact: false }).first().waitFor();
      await page.screenshot({ path: join(out, `work-search-agora-${tag}.png`) });
      await page.locator('.wh-clear').click();
      await list.getByText('Check the sample build on a clean machine').waitFor();
      checks++;
      // 6b. A search with only Done matches says so and offers Show done.
      await page.getByRole('searchbox', { name: /Search work/ }).fill('Record the sample result');
      await page.locator('.wl-done-hint', { hasText: 'No open match · 1 done match' }).waitFor();
      await page.locator('.wl-done-hint').getByRole('button', { name: 'Show done' }).click();
      await list.getByText('Record the sample result').waitFor();
      await page.getByRole('checkbox', { name: /Show done/ }).click();
      await page.locator('.wh-clear').click();
      // 390 px: the search field has its own line.
      const box = await page.locator('.wh-search').boundingBox();
      if (width === 390) assert.ok(box && box.width >= width - 40, `search is full width (${box?.width})`);
      checks += 3;
      // 7. To-dos never repeat a ticket the list already shows.
      await page.goto(bench.base + '/tickets?vue=todos');
      await settle(page);
      const ids = await page.locator('[data-request-id]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-request-id')));
      assert.equal(new Set(ids).size, ids.length, 'no row twice in To-dos');
      checks++;
      await page.screenshot({ path: join(out, `work-header-${tag}.png`), clip: { x: 0, y: 0, width, height: width === 390 ? 520 : 360 } });
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log(`PASS work-areas-209: ${checks} checks, ${baseline ? 'baseline' : 'after'} screenshots in ${out}`);
} finally {
  await browser.close();
  await bench.stop();
}
