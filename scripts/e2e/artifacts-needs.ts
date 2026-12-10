import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { CatalogueSources } from '../../server/catalogue';
import type { ArtifactSummary } from '../../shared/artifacts';
import type { CataloguePath } from '../../shared/catalogue';

/* Synthetic data only. No real Board, jobs, credentials, or native processes.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/artifacts-needs.ts --no-write --shots output/playwright/artifacts-needs
 * --shots [directory] captures light/dark at 1440, 1280 and 390 px.
 * Real before/after captures and publication remain with the Board manager.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run artifacts-needs.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const sources = (bench.service.catalogue as unknown as { sources: CatalogueSources }).sources;
const now = new Date();
const recent = new Date(now.getTime() - 3600_000);
const older = new Date(now.getTime() - 30 * 86_400_000);
const source = { provider: 'cli' as const, sessionId: null, path: null };
const meta = { project: 'master-board' as const, purpose: 'explain' as const, origin: 'work' as const };
const pageId = (i: number) => `sample-${String(i).padStart(3, '0')}`;
const html = '<!doctype html><html><body style="font:16px system-ui;padding:24px"><h1>Sample reading page</h1><p>A synthetic trace.</p><h2 id="choice">Choose the next step</h2><p>Read the two steps, then answer.</p></body></html>';
for (let i = 0; i < 49; i++) {
  bench.service.pages.publish({ ...meta, id: pageId(i), title: i === 0 ? 'Choose the harness order' : i === 1 ? 'Updated reading note' : `Reference page ${i}`, html }, source, i === 0 ? older : recent);
  bench.service.catalogueFacts.merge(`page:${pageId(i)}`, { needs: i === 0 ? 'decide' : i === 1 ? 'read' : 'nothing', source: 'publish' });
}
bench.service.pages.markRead(pageId(2), 1);
bench.service.catalogueFacts.merge(`page:${pageId(2)}`, { needs: null, tier: 'fold', source: 'migration' });
bench.service.catalogueFacts.merge(`page:${pageId(3)}`, { tier: 'quiet', source: 'migration' });
// A synthetic private entry tests the existing mask. It never appears in captures or counts.
bench.service.pages.publish({ ...meta, project: 'career', id: 'private-sample', title: 'Private sample', html }, source, recent);
const documents: ArtifactSummary[] = Array.from({ length: 82 }, (_, i) => ({
  id: `document-${i}`, title: `Reference document ${i}`, kind: 'explanation', summary: 'A synthetic reference.', revision: 'a'.repeat(64),
  creator: null, links: [], courseId: null, conceptIds: [], registeredAt: recent.toISOString(), createdAt: older.toISOString(), externalUrl: null,
  stored: true, questionCount: 0, readAt: null, pinned: false, position: null, warnings: [],
  origin: { kind: 'work', url: null, basis: 'declared' }, project: 'master-board', purpose: 'explain',
}));
for (const document of documents) bench.service.catalogueFacts.merge(`artifact:${document.id}`, { needs: 'nothing', source: 'publish' });
const paths: CataloguePath[] = Array.from({ length: 3 }, (_, i) => ({ id: `course-${i}`, title: `Sample course ${i}`, revision: 'sample', next: null }));
sources.artifacts = () => documents;
sources.paths = () => paths;
bench.service.catalogueNeeds.rank({ key: `page:${pageId(0)}`, rank: 8, reason: 'Choose the order before the next implementation step.' }, { provider: 'claude', sessionId: 'synthetic-coach', role: 'coach' });
bench.service.catalogueNeeds.rank({ key: `page:${pageId(1)}`, rank: 1, reason: 'Read this note before the next work block.' }, { provider: 'claude', sessionId: 'synthetic-coach', role: 'coach' });
const shotsAt = process.argv.indexOf('--shots');
const next = shotsAt >= 0 ? process.argv[shotsAt + 1] : null;
const shots = shotsAt >= 0 ? resolve(next && !next.startsWith('--') ? next : 'output/playwright/artifacts-needs') : null;
if (shots) mkdirSync(shots, { recursive: true });
const errors: string[] = [];
let scenes = 0;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  // #443: the lens tabs and the scope sheet checked here live in the Library's Table view.
  bench.resetDisplay({ 'master-board:library:display': JSON.stringify({ v: 3, mode: 'table' }) });
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 1280, 390]) {
    const request = bench.service.attention.ask({ sessionId: 'claude:synthetic-author', parent: randomUUID(), toolUseId: `synthetic-${theme}-${width}`, attribution: 'confirmed-transcript' } as never,
      { requestId: randomUUID(), question: `Choose the next reading step.\n/artifacts/${pageId(0)}#choice\n/artifacts/${pageId(0)}#choice` } as never);
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(theme => {
      // A sandboxed page frame has no storage; the Board window does.
      try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); } catch { /* sandboxed frame */ }
    }, theme);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const rows = page.locator('.alibrary__rows [data-key]');
    const decision = page.locator(`.alibrary__rows [data-key="page:${pageId(0)}"]`);
    const capture = async (name: string) => {
      scenes++;
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${name}: no page-wide overflow`);
      if (shots) await page.screenshot({ path: join(shots, `${name}-${theme}-${width}.png`), fullPage: true });
    };
    await page.goto(`${bench.base}/bibliotheque`);
    await decision.waitFor();
    // Since #191 the Library groups by importance × learning (no "Needs you" section): the page that needs you carries
    // its open-card link on its own row, and it is the only row that does.
    assert.equal(await decision.locator('.library-table__need:visible').count(), 1, 'the decision row shows its open card');
    assert.equal(await page.locator('.alibrary__rows .library-table__need:visible').count(), 1, 'only the decision row needs you');
    assert.equal(await decision.locator('a.alibrary__title').getAttribute('href'), `/artifacts/${pageId(0)}#choice`);
    const small = await page.locator('.alibrary__rows').evaluateAll(nodes => nodes.flatMap(node => [node, ...node.querySelectorAll('*')]).filter(node => parseFloat(getComputedStyle(node).fontSize) < 14).length);
    assert.equal(small, 0, 'library text stays at least 14 px');
    assert.equal(await rows.count(), 130, 'public dated pages appear once; the hidden row and Learn paths stay separate');
    await capture('needs-first');
    // Since #176 the Library has no "Show older" line: a page the catalogue folds stays listed in the table, once.
    assert.equal(await page.locator(`.alibrary__rows [data-key="page:${pageId(2)}"]`).count(), 1, 'the folded page is listed once');
    assert.equal(await page.locator('[data-key="page:private-sample"]').count(), 0);
    await capture('old-pages');
    await page.getByRole('tab', { name: /^Work / }).click();
    // On a phone the project chips sit behind the scope line (its sheet); on a wide screen they are in view.
    const chip = page.locator('[data-project="master-board"]:visible');
    if (await chip.count()) await chip.first().click();
    else {
      await page.locator('.alibrary__crumb').click();
      await page.locator('.alibrary__sheet .alibrary__option', { hasText: /master/i }).first().click();
      await page.locator('.alibrary__sheet header button').click();
    }
    await page.reload();
    await decision.waitFor();
    // Owner, 15 Nov 2026: every load shows all. Neither the lens nor the project survives a reload.
    assert.equal(await page.locator('[role="tab"][data-lens="all"]').getAttribute('aria-selected'), 'true', 'a reload opens All');
    assert.equal(await page.locator('.alibrary__tokens').count(), 0, 'a reload restores no filter');
    await capture('reload-shows-all');
    await decision.locator('a.alibrary__title').click();
    await page.waitForURL(`**/artifacts/${pageId(0)}#choice`);
    await page.locator('.page-step-questions[data-step="choice"]:visible').waitFor();
    await capture('question-step');
    const form = page.locator('.page-step-questions[data-step="choice"]:visible');
    await form.getByRole('textbox', { name: 'Your answer', exact: true }).fill('Use the first reading step.');
    await form.getByRole('button', { name: /^Send/ }).click();
    await page.waitForFunction(async id => {
      const result = await fetch('/api/catalogue').then(response => response.json());
      return result.entries.find((entry: { id: string }) => entry.id === id).openCards.length === 0;
    }, pageId(0));
    await page.goto(`${bench.base}/bibliotheque`);
    await page.locator('.alibrary__rows').waitFor();
    assert.equal(await decision.locator('.library-table__need:visible').count(), 0, 'an answered card no longer marks its page');
    assert.equal(await decision.count(), 1);
    await capture('after-answer');
    await page.goto(`${bench.base}/`);
    // Today has no Library head since the Today zones (#175). Since #443, new pages reach him through « Nouveau » (the bell).
    await page.locator('[data-zone="now"]').waitFor();
    assert.equal(await page.locator('.today-artifacts').count(), 0, 'no Library shelf on Today');
    await capture('today-head');
    assert.ok(bench.service.attention.get(request.id).answer, 'the answer belongs to the canonical request');
    await context.close();
  }
  assert.deepEqual(errors, [], 'no browser errors');
  console.log(`PASS: ${scenes} synthetic scenes; open-card groups, canonical counts, question step, answer refresh, saved filters and Today head.`);
} finally { await browser?.close(); await content.close(); await bench.stop(); }
