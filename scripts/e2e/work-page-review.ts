import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
const home = process.env.CHAT_BENCH_HOME;
if (!home || home !== process.env.HOME || process.env.MASTER_BOARD_NO_JOBS !== '1')
  throw Error('Use the guarded launcher.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const project = bench.store.workProjects.create('Sample garden');
const github = {
  id: 'github:sample-project',
  title: 'Sample tools',
  number: 1,
  url: '',
  statuses: ['Backlog', 'To do', 'In progress', 'To validate', 'Done'],
  available: true,
};
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null },
  projects: [github],
  tickets: [],
  statuses: github.statuses,
  fetchedAt: new Date().toISOString(),
  stale: false,
});
const browser = await chromium.launch({
  executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic'],
});
const errors: string[] = [];
let checks = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.addInitScript(() => { if (window !== window.top) return; localStorage.setItem('master-board.locale', 'en'); });
  page.on('pageerror', (error) => errors.push(error.message));
  for (const [scope, projectId, title] of [
    [project.id, project.id, 'Read the garden sample'],
    [github.id, github.id, 'Read the tools sample'],
    ['aucun', null, 'Read the unsorted sample'],
  ] as const) {
    const url = `${bench.base}/tickets?projet=${encodeURIComponent(scope)}&vue=todos`;
    await page.goto(url);
    const input = page.getByRole('textbox', { name: 'New to-do', exact: true });
    await input.waitFor();
    await input.fill(title);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const row = page
      .locator('tr')
      .filter({ has: page.getByRole('textbox', { name: 'Task title', exact: true }) });
    await page.waitForFunction(
      (expected) =>
        [...document.querySelectorAll<HTMLInputElement>('.work-todo__title')].some((input) => input.value === expected),
      title,
    );
    const saved = bench.service.workBoard.list().find((row) => row.title === title)!;
    assert.ok(saved);
    assert.equal(saved.projectId, projectId);
    checks += 2;
    assert.equal(await row.count(), 1, 'only the selected project has a captured row');
    checks++;
    await page.reload();
    await input.waitFor();
    await page.waitForFunction(
      (expected) =>
        [...document.querySelectorAll<HTMLInputElement>('.work-todo__title')].some((input) => input.value === expected),
      title,
    );
    checks++;
  }
  await page.goto(`${bench.base}/tickets?vue=todos`);
  await page.locator('.work-todo__title').first().waitFor();
  assert.equal(await page.locator('.work-todo__title').count(), 3);
  checks++;
  assert.deepEqual(errors, []);
  console.log(
    `PASS review capture regressions: ${checks} checks, local/GitHub/Unsorted scopes, persisted through reload.`,
  );
} finally {
  await browser.close();
  await bench.stop();
}
