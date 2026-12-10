import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { addDays, parisDayOf } from '../../shared/work-board';

/* #287 (an agent marks a project to-do obsolete). Synthetic data only. No real Board, jobs or native agents.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/project-todo-obsolete.ts --no-write --out <dir>
 * --baseline captures the base build (no obsolete support) without testing the new fold.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher with its temporary home.');
}
const baseline = process.argv.includes('--baseline');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt < 0 ? '.local/e2e/project-todo-obsolete' : process.argv[outAt + 1], baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null },
  projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});
const board = bench.service.workBoard;
const today = parisDayOf(new Date());
const project = bench.service.store.workProjects.create('Field study', 'Collect the field notes and write the summary.');
const ids = new Map<string, string>();
for (const [title, due] of [
  ['Compare the two candidate models', addDays(today, -3)], ['Run the prediction task on the sample set', addDays(today, -5)],
  ['Write the weekly summary', today], ['Book the review slot', addDays(today, 2)], ['Collect the field notes', null], ['Set up the notebook', null],
] as const) {
  const row = board.write({ action: 'create', requestId: randomUUID(), title, due, projectId: project.id }, bench.service.notes);
  ids.set(title, row.id);
  if (title === 'Set up the notebook') board.write({ action: 'update', requestId: randomUUID(), id: row.id, expectedRevision: row.revision, state: 'done' }, bench.service.notes);
}
const agent = `claude:${randomUUID()}`;
if (!baseline) {
  board.markObsolete(ids.get('Compare the two candidate models')!, { reason: 'The model was chosen on 12 Nov; this comparison is no longer needed.', by: agent, name: 'Research agent' });
  board.markObsolete(ids.get('Run the prediction task on the sample set')!, { reason: 'The prediction task moved to the next study.', by: agent, name: 'Research agent' });
}
const errors: string[] = [];
const checks: string[] = [];
const section = (page: Page) => page.locator('.ph-sec[aria-label="To-dos"]');

async function open(page: Page) {
  await page.goto(`${bench.base}/projects/${project.slug}`);
  // #286, #312: the page opens on Audit (a slim bar, no .ph-title) until a NOW is done; the title and the to-dos are on Work.
  // A build before #286 has no tabs.
  await page.locator('.ph-tabs .ph-tab[aria-selected="true"], .pl-sec--resources').first().waitFor();
  if (await page.locator('.ph-tab[data-tab="work"]').count()) await page.locator('.ph-tab[data-tab="work"]').click();
  await page.locator('.ph-title').waitFor();
  await section(page).locator('.ph-task').first().waitFor();
}
async function shot(page: Page, name: string) {
  await section(page).scrollIntoViewIfNeeded();
  await section(page).screenshot({ path: resolve(out, `${name}.png`) });
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
try {
  for (const [label, viewport] of [['1440', { width: 1440, height: 1000 }], ['390', { width: 390, height: 844 }]] as const) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch { /* sandboxed frame */ } });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await open(page);
    if (baseline) {
      assert.equal(await section(page).locator('[data-group="late"] .ph-task').count(), 2, 'before: both to-dos show as late');
      await shot(page, `todos-${label}`);
      await context.close();
      continue;
    }
    // Folded by default: the late group is gone and one quiet line counts the obsolete to-dos.
    assert.equal(await section(page).locator('[data-group="late"]').count(), 0, 'obsolete to-dos leave Late');
    const fold = section(page).getByRole('button', { name: /Obsolete/ });
    assert.equal(await fold.getAttribute('aria-expanded'), 'false');
    assert.match(await fold.innerText(), /Obsolete\s*2/);
    assert.equal(await section(page).locator('[data-group="obsolete"]').count(), 0, 'folded by default');
    assert.doesNotMatch(await page.locator('.ph-meta').innerText(), /late/, 'no late count in the meta line');
    await shot(page, `todos-${label}-folded`);
    // Open: each row shows its reason, the agent and the date, with Restore.
    const top = await fold.boundingBox();
    await fold.click();
    assert.equal(await fold.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(await fold.boundingBox(), top, 'the fold does not move when it opens');
    const rows = section(page).locator('[data-group="obsolete"] .ph-task');
    assert.equal(await rows.count(), 2);
    const first = await rows.first().innerText();
    assert.match(first, /Compare the two candidate models|Run the prediction task/);
    assert.match(await rows.filter({ hasText: 'Compare the two' }).innerText(), /The model was chosen on 12 Nov/);
    assert.match(await rows.filter({ hasText: 'Compare the two' }).innerText(), /Research agent/);
    await shot(page, `todos-${label}-open`);
    if (label === '1440') {
      // Restore puts the to-do back in Late.
      await rows.filter({ hasText: 'Compare the two' }).getByRole('button', { name: /Restore/ }).click();
      await section(page).locator('[data-group="late"] .ph-task').first().waitFor();
      assert.equal(await section(page).locator('[data-group="late"] .ph-task').count(), 1);
      assert.match(await fold.innerText(), /Obsolete\s*1/);
      assert.equal(board.list().some(row => row.id === ids.get('Compare the two candidate models')), true, 'restored in the store');
      checks.push('Restore puts the to-do back in Late');
      // Leave the fixture as it was for the phone capture.
      board.markObsolete(ids.get('Compare the two candidate models')!, { reason: 'The model was chosen on 12 Nov; this comparison is no longer needed.', by: agent, name: 'Research agent' });
    }
    checks.push(`${label}: folded line, reason, agent, date`);
    await context.close();
  }
  if (!baseline) {
    // Dark theme, open, at desktop width: the reason and the meta line keep their contrast.
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2, colorScheme: 'dark' });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch { /* sandboxed frame */ } });
    const page = await context.newPage();
    await open(page);
    if (await section(page).locator('[data-group="obsolete"]').count() === 0) await section(page).getByRole('button', { name: /Obsolete/ }).click();
    await shot(page, 'todos-1440-open-dark');
    await context.close();
  }
  assert.deepEqual(errors, [], 'no client errors');
  console.error(`project-todo-obsolete: ${baseline ? 'baseline captured' : checks.join('; ')} — pass. Captures in ${out}`);
} finally {
  await browser.close();
  await bench.stop();
}
process.exit(0);
