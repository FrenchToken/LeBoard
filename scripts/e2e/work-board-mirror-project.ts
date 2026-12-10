import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { Ticket, TicketProject } from '../../shared/contracts';

/*
 * Regression (15 Nov): after PR 234 every issue of the Board repository is in the Board's own GitHub project
 * (config `github.project`). Work then put them in "To sort", under a second project, and masked them as private
 * (the project URL names the owner, a private word). They must show as before: area Work, the configured project, visible.
 * Synthetic data only, in the launcher's temporary HOME and database. No job starts and no GitHub call is made.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-board-mirror-project.ts --no-write -- --out <dir> [--before]
 * --before: screenshots and chip texts only, for the unmodified build.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
if (outAt < 0 || !process.argv[outAt + 1] || process.argv[outAt + 1].startsWith('--')) throw Error('Pass --out <capture-directory>.');
const before = process.argv.includes('--before');
const out = resolve(process.argv[outAt + 1]);
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = {
  sessionRoots: [home], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } },
  github: { owner: 'SampleOwner', repository: 'SampleOwner/sample', project: 2 },
  projects: [{ id: 'sample-tools', label: 'Sample tools', repositories: ['SampleOwner/sample'] }],
} as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831');
// Nothing reaches GitHub: the reader is replaced and the sync jobs do nothing.
(bench.service as any).ticketSync.trigger = () => undefined;
(bench.service as any).githubProjectSync.pass = async () => ({});

const now = new Date().toISOString();
const statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
// The live shape: the configured project, under the owner's user URL.
const projects: TicketProject[] = [{ id: 'PVT_sample_board', title: 'Sample tools', number: 2, url: 'https://github.com/users/SampleOwner/projects/2', statuses, available: true }];
const issue = (n: number, title: string, status = 'Backlog'): Ticket => ({
  id: `github:I_sample${n}`, externalId: `I_sample${n}`, number: n, title, body: 'Synthetic.', status: 'Ouvert', source: 'github',
  repository: 'SampleOwner/sample', url: `https://github.com/SampleOwner/sample/issues/${n}`, labels: [], assignees: [], updatedAt: now,
  threadIds: [], issueState: 'open', aliases: [`github:PVTI_sample${n}`],
  projects: [{ projectId: 'PVT_sample_board', itemId: `PVTI_sample${n}`, status }],
  movable: false, moveReason: 'Choisis un projet pour déplacer ce ticket dans ses statuts.',
});
const tickets = [
  issue(77, 'Rename the sample product'),
  issue(89, 'Show sample calendars together'),
  issue(112, 'Group sample words by topic'),
  issue(164, 'Check the sample installer'),
  issue(217, 'Short sample ids in the agents page', 'In progress'),
  issue(220, 'Hidden sample salary table'),
];
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'SampleOwner/sample', repository: 'SampleOwner/sample', url: 'https://github.com/SampleOwner/sample' },
  projects, tickets, statuses, fetchedAt: now, stale: false,
  repositoryCoverage: { complete: true, projectsComplete: true, total: tickets.length, warning: null },
}) as any;
// The owner's handle is private; the repository path is allowed. "Hidden sample" stays a genuinely private title.
bench.service.privateWords.write({ words: ['SampleOwner'], phrases: ['hidden sample'], allow: ['SampleOwner/sample'] });

const findings: Record<string, unknown> = { before, output: out, checks: [] as string[] };
const checks = findings.checks as string[];
const errors: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function settle(page: Page) {
  await page.locator('.work-card, .wl, .wl-private, .private-group').first().waitFor();
  await page.waitForTimeout(400);
}
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
  await context.addInitScript('window.__name = (f) => f');
  // #291 made project lanes the default of All projects; these checks read the plain columns.
  await context.addInitScript(() => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.work.lanes.v1', 'flat'); });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(bench.base + '/tickets?vue=board&observer=1');
  await settle(page);
  const tag = before ? 'before' : 'after';
  await page.screenshot({ path: join(out, `work-board-${tag}-1440.png`) });
  // Since #291 the areas live in Filter → Area: read its lines (name and count).
  await page.locator('[data-control="filter"]:visible').click();
  await page.locator('[data-filter-key="area"]').click();
  findings.areaChips = (await page.locator('[data-filter-value]').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  // The square Work header (15 Nov) folds the project chips into the Projects menu; read the menu entries.
  if (await page.locator('.wsq-projects').count()) {
    await page.locator('.wsq-projects').click();
    findings.projectChips = (await page.getByRole('menuitemradio').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
    await page.keyboard.press('Escape');
  } else findings.projectChips = (await page.getByRole('group', { name: 'Projects' }).getByRole('button').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
  findings.cards = (await page.locator('.work-card').allInnerTexts()).map(text => text.split('\n')[0]);
  if (!before) {
    const chips = findings.areaChips as string[];
    assert.ok(chips.some(text => /^Work 6$/.test(text)), `Work counts the six open issues (${chips.join(' | ')})`);
    assert.ok(!chips.some(text => /^To sort [1-9]/.test(text)), 'nothing goes to To sort');
    checks.push('area Work 6, To sort 0');
    const projectChips = findings.projectChips as string[];
    assert.ok(projectChips.some(text => /^Sample tools(\s*|\s*·\s*)6$/.test(text)), `one Sample tools chip with 6 (${projectChips.join(' | ')})`);
    assert.equal(projectChips.filter(text => /^Sample tools/.test(text)).length, 1, 'no second project for the GitHub mirror');
    checks.push('one project chip, Sample tools 6');
    for (const title of ['Rename the sample product', 'Show sample calendars together', 'Group sample words by topic', 'Check the sample installer', 'Short sample ids in the agents page'])
      assert.equal(await page.locator('.work-card', { hasText: title }).count(), 1, `${title} visible`);
    assert.equal(await page.locator('.work-card', { hasText: 'Hidden sample salary table' }).count(), 0, 'the private title stays masked');
    assert.equal(await page.getByText('SampleOwner/projects', { exact: false }).count(), 0, 'the project URL never shows');
    checks.push('five cards visible, the private title masked');
    await page.locator('[data-control="filter"]:visible').click();
    await page.locator('[data-filter-key="area"]').click();
    await page.locator('[data-filter-value="work"]').click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.work-card', { hasText: 'Rename the sample product' }).count(), 1, 'Work area shows the issues');
    await page.screenshot({ path: join(out, `work-board-${tag}-area-work-1440.png`) });
    checks.push('area Work shows the issues');
  }
  await context.close();
  assert.deepEqual(errors, []);
  findings.result = 'pass';
  writeFileSync(join(out, `findings-${tag}.json`), JSON.stringify(findings, null, 2));
  console.log(`PASS work-board-mirror-project (${tag}): ${checks.length} checks, captures in ${out}`);
  console.log(JSON.stringify({ areaChips: findings.areaChips, projectChips: findings.projectChips, cards: findings.cards }));
} catch (error) {
  findings.result = String(error);
  writeFileSync(join(out, `findings-${before ? 'before' : 'after'}.json`), JSON.stringify(findings, null, 2));
  throw error;
} finally {
  await browser.close();
  await bench.stop();
}
