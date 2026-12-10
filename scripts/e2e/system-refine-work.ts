import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
import type { Ticket, TicketProject } from '../../shared/contracts';
import { PrivateWordsFile } from '../../server/private-words';

const home = process.env.CHAT_BENCH_HOME;
if (!home || home !== process.env.HOME || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
new PrivateWordsFile(home).write({ words: ["Zorbax"], phrases: [], allow: [] });
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const statuses = ['Backlog', 'Todo', 'In progress'];
const project: TicketProject = { id: 'synthetic:project', title: 'Sample tools', number: 1, url: '', statuses, available: true };
// Ordinary titles with private assignees reproduce masking caused by nested metadata.
const tickets: Ticket[] = statuses.flatMap((status, lane) => Array.from({ length: 165 }, (_, index) => ({
  id: `github:example/tools#${lane * 165 + index + 1}`, externalId: null, number: lane * 165 + index + 1,
  title: `Sample build ${index}`, body: index >= 75 && index < 120 ? "Zorbax sample detail" : 'A synthetic build.',
  assignees: index < 75 ? ["Zorbax"] : [], labels: [], repository: 'example/tools', source: 'github' as const,
  status, url: null, updatedAt: new Date().toISOString(), threadIds: [], issueState: 'open' as const,
  projects: [{ projectId: project.id, itemId: `item:${lane}:${index}`, status }],
})));
bench.service.github.get = bench.service.github.forView = async () => ({ project: { title: 'Synthetic board', repository: 'example/tools', url: null },
  tickets, projects: [project], statuses, fetchedAt: new Date().toISOString(), stale: false });
const out = resolve('.local/e2e/system-refine-round2/work-many'); mkdirSync(out, { recursive: true });
const errors: string[] = []; let checks = 0;
function check(ok: boolean, name: string) { assert.ok(ok, name); checks++; }
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
try {
  for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(theme => { localStorage.setItem('master-board.theme', theme); localStorage.setItem('mb.showPrivate', '1'); }, theme);
    const page = await context.newPage(); page.on('pageerror', () => errors.push('Browser error'));
    await page.goto(`${bench.base}/tickets?vue=board&observer=1`); await page.locator('[data-work-card]').first().waitFor();
    for (const column of ['backlog', 'todo', 'active']) {
      const lane = page.locator(`[data-work-column="${column}"]`);
      check(await lane.locator('.private-group').count() === 1, 'one summary per column');
      check((await lane.locator('.private-group').textContent())?.trim() === '120 private', 'count includes masked cards beyond the pagination limit');
      check(await lane.locator('.work-card').count() === 40, 'only the public page occupies card space');
      check(await lane.locator(':scope > :last-child').getAttribute('class') === 'private-group', 'summary is the last item');
      check(await lane.locator('.work-card__move').count() === 0, 'observer cards do not repeat the column status');
      const bounds = await lane.evaluate(node => {
        const lane = node.getBoundingClientRect(), group = node.querySelector('.private-group')!.getBoundingClientRect();
        return group.left >= lane.left && group.right <= lane.right + 1 && group.height <= 32;
      });
      check(bounds, 'private summary stays compact within its column');
    }
    const firstLane = page.locator('[data-work-column="backlog"]');
    await firstLane.locator(':scope > button').click();
    check(await firstLane.locator('.work-card').count() === 45, 'pagination reveals the remaining public cards');
    check((await firstLane.locator(':scope > :last-child').textContent())?.trim() === '120 private', 'pagination keeps the private summary last');
    check(!await page.locator('body').evaluate(node => node.innerHTML.includes("Zorbax")), 'no private strings or attributes enter observer DOM');
    check(await page.locator('.private-group button').count() === 0, 'observer cannot reveal');
    check(!await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), 'columns scroll inside the board');
    await page.locator('.work-kanban').evaluate(node => { node.scrollTop = node.scrollHeight; });
    await page.screenshot({ path: join(out, `${theme}-${width}.png`), animations: 'disabled' });
    await context.close();
  }
  check(errors.length === 0, 'no browser errors');
} finally { writeFileSync(join(out, 'report.json'), JSON.stringify({ checks, errors }, null, 2)); await browser.close(); await bench.stop(); }
console.log(`Work many masked cards: ${checks} checks passed.`);
