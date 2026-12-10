import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
import { demoSnapshot } from '../../server/demo';
import { projectWork } from '../../server/work-projection';
import type { Ticket, WorkspaceSnapshot } from '../../shared/contracts';

/* Synthetic data only. Project scope replaces the retired repository selector. The existing launcher isolates HOME, disables jobs and stubs native tools.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/tickets-repositories.ts --no-write
 * Optional: --shots <directory>. Captures contain no real tickets or private pages.
 */
const home = process.env.CHAT_BENCH_HOME;
if (
  !home ||
  process.env.HOME !== home ||
  process.env.MASTER_BOARD_DATA_DIR !== home ||
  process.env.MASTER_BOARD_NO_JOBS !== '1'
) {
  throw Error('Run tickets-repositories.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const primary = 'sample/engine',
  extra = 'other/board';
const at = new Date().toISOString();
const issue = (repository: string, number: number, closed = false): Ticket => ({
  id: `github:synthetic-${repository.split('/')[1]}-${number}`,
  externalId: `synthetic-${repository}-${number}`,
  number,
  repository,
  title: `${repository === primary ? 'Engine' : 'Board'} sample ${number}`,
  body: 'Synthetic ticket for repository filtering.',
  source: 'github',
  status: closed ? 'Fermé' : 'Ouvert',
  issueState: closed ? 'closed' : 'open',
  url: `https://github.com/${repository}/issues/${number}`,
  labels: [],
  assignees: [],
  threadIds: [],
  updatedAt: at,
  projects: repository === primary ? [{ projectId: 'PROJECT', itemId: 'ITEM', status: 'Todo' }] : [],
});
const engine = issue(primary, 1),
  board = issue(extra, 1),
  closed = issue(extra, 2, true);
const local: Ticket = {
  ...engine,
  id: 'local:synthetic',
  externalId: null,
  number: null,
  repository: null,
  url: null,
  source: 'local',
  title: 'Local sample',
  projects: [],
  status: 'Todo',
};
const healthy: WorkspaceSnapshot = {
  ...demoSnapshot(),
  project: { title: 'engine', repository: primary, url: `https://github.com/${primary}` },
  tickets: [engine, board, closed, local],
  sessions: [],
  threads: [],
  inputRequests: [],
  inputSources: [],
  statuses: ['Ouvert', 'Fermé'],
  fetchedAt: at,
  stale: false,
  demo: false,
  warnings: [],
  connectors: [],
  projects: [
    {
      id: 'PROJECT',
      title: 'Sample project',
      number: 4,
      url: 'https://github.com/orgs/sample/projects/4',
      statuses: ['Todo', 'Done'],
      available: true,
    },
  ],
  repositoryCoverage: { complete: true, projectsComplete: true, total: 1, warning: null },
  repositories: [primary, extra].map((repository) => ({
    repository,
    url: `https://github.com/${repository}`,
    stale: false,
    complete: true,
    projectsComplete: true,
    total: repository === primary ? 1 : 2,
    warning: null,
    fetchedAt: at,
    syncedAt: at,
  })),
  githubSync: {
    intervalMs: 30_000,
    checkedAt: at,
    syncedAt: at,
    nextCheckAt: new Date(Date.now() + 30_000).toISOString(),
  },
};
let snapshot = healthy;
const shotsAt = process.argv.indexOf('--shots');
const shots = shotsAt >= 0 ? resolve(process.argv[shotsAt + 1]) : null;
if (shots) mkdirSync(shots, { recursive: true });
const errors: string[] = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let checks = 0;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic'],
  });
  for (const theme of ['light', 'dark'] as const)
    for (const width of [1440, 390]) {
      snapshot = healthy;
      const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
      await context.addInitScript((theme) => {
        if (window !== window.top) return;
        localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.work.lanes.v1', 'flat'); // #291: plain columns, not project lanes.
        localStorage.setItem('master-board.theme', theme);
      }, theme);
      await context.route(/\/api\/workspace(?:\?|$)/, (route) => route.fulfill({ json: snapshot }));
      await context.route(/\/api\/work(?:\?|$)/, (route) => route.fulfill({ json: projectWork(snapshot, [], [], at) }));
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      const go = async (path = '/tickets') => {
        const target = new URL(path, bench.base); target.searchParams.set('vue', 'board');
        await page.goto(target.href);
        await page.locator('.work-page').waitFor();
      };
      await go();
      await page.locator(`[data-ticket="${engine.id}"]`).waitFor();
      await page.locator(`[data-ticket="${board.id}"]`).waitFor();
      await page.locator(`[data-ticket="${local.id}"]`).waitFor();
      assert.equal(await page.getByRole('combobox').count(), 0, 'project is the sole scope axis');
      assert.equal(await page.getByRole('button', { name: 'All projects', exact: true }).count(), 1);
      assert.equal(await page.locator('[data-work-column="todo"] [data-ticket="' + engine.id + '"]').count(), 1);
      assert.equal(await page.locator('[data-work-column="backlog"] [data-ticket="' + board.id + '"]').count(), 1);
      checks += 7;
      if (shots) await page.screenshot({ path: join(shots, `all-projects-${theme}-${width}.png`) });
      await page.getByRole('button', { name: 'All projects', exact: true }).click();
      await page.getByRole('menuitemradio', { name: 'Sample project', exact: true }).click();
      await page.getByRole('button', { name: 'Sample project', exact: true }).waitFor();
      assert.equal(await page.locator(`[data-ticket="${board.id}"]`).count(), 0);
      checks++;
      await go('/tickets?projet=aucun');
      await page.locator(`[data-ticket="${board.id}"]`).waitFor();
      assert.equal(await page.locator(`[data-ticket="${engine.id}"]`).count(), 0);
      checks++;
      await page.getByRole('button', { name: 'Work display', exact: true }).click();
      await page.getByRole('menuitemcheckbox', { name: 'Show Done column', exact: true }).click();
      await page.locator(`[data-ticket="${closed.id}"]`).waitFor();
      checks++;
      await go('/tickets?projet=4');
      await page.getByRole('button', { name: 'Sample project', exact: true }).waitFor();
      checks++;
      snapshot = {
        ...healthy,
        repositoryCoverage: { complete: true, projectsComplete: false, total: 1, warning: null },
        repositories: undefined,
        tickets: [{ ...board, projects: [] }],
      };
      await go();
      await page.locator('.work-page__warning').waitFor();
      await page.locator('[data-work-column="other:__unread_project__"]').waitFor();
      assert.equal(await page.locator('.work-card[draggable="true"]').count(), 0);
      checks++;
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      checks++;
      await context.close();
    }
  assert.deepEqual(errors, []);
  console.log(`PASS project-only scopes across repositories: ${checks} checks, four viewports, no browser errors.`);
} finally {
  await browser?.close();
  await bench.stop();
}
