import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

/*
 * #497 phase 3: « Written for » under the title of a page and of a native document, his two buttons, and his degree on
 * Learn › Progress. Synthetic data only. Same page, version 1 (before: no assumes) and version 2 (after), at 1440 and 900 px,
 * light and dark. Checks: the line and the degree it names; a click shows « Noted » in its reserved space and nothing moves;
 * the other button undoes it; a claim never changes the degree; an observer sees the line without buttons or claim.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/concept-assumes-497.ts --no-write -- --out <dir> [--capture-only]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const shots = outAt > 0 ? resolve(process.argv[outAt + 1]) : resolve(import.meta.dirname, '../../.local/e2e/concept-assumes-497');
const captureOnly = process.argv.includes('--capture-only');
mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('concept-assumes-497', 'Tutor (example)', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const service = bench.service;
// The page's own content server: the frame shows the page, so the header is measured as he sees it.
const { startArtifactContent } = await import('../../server/artifact-content');
const content = await startArtifactContent(service.artifacts, service.pages);
const source = { provider: 'claude' as const, sessionId: worker.nativeId, path: null };

const TOPICS: [id: string, title: string][] = [['fractions', 'Fractions'], ['ratios', 'Ratios'], ['percentages', 'Percentages'], ['proportions', 'Proportions'], ['decimals', 'Decimals']];
for (const [id] of TOPICS) {
  const bundle = join(home, `home-${id}`); mkdirSync(bundle, { recursive: true });
  writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [{ id: 'intro', type: 'text', markdown: 'Synthetic.' }] }));
  service.artifacts.register({ schema: 'master-board.artifact/1', id: `home-${id}`, title: `Home ${id}`, kind: 'explanation', summary: 'Synthetic.', document: 'document.json', creator: null, links: [], conceptIds: [], questions: [] } as never, bundle);
}
const tree = { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-11-18', axes: [{ id: 'maths', label: { en: 'Maths', fr: 'Maths' }, competences: ['core:maths'] }],
  topics: TOPICS.map(([id, title]) => ({ id, kind: 'topic', title, axis: 'maths', parent: null, homeArtifactId: `home-${id}`, homeKind: 'savoir', aliases: [],
    learning: id === 'fractions' ? { since: '2026-11-10', goals: ['Add two fractions.'], prerequisites: [] } : null })) };
const text = JSON.stringify(tree, null, 1) + '\n';
mkdirSync(join(service.artifacts.learningRoot, 'tutor/library'), { recursive: true });
writeFileSync(join(service.artifacts.learningRoot, 'tutor/library/tree.json'), text);
service.library.write({ role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' },
  { command: 'import-tree', requestId: randomUUID(), expectedRevision: null, reason: 'Synthetic tree.', sha256: createHash('sha256').update(text).digest('hex') });

const body = '<h1>Adding fractions</h1><p>Two fractions with the same denominator add by their numerators.</p><p>One half plus one quarter is three quarters.</p>';
const page = (extra: Record<string, unknown> = {}) => service.pages.publish({ id: 'adding-fractions', title: 'Adding fractions', project: 'master-board', purpose: 'explain', origin: 'work',
  html: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>${body}</body></html>`, ...extra } as never, source);
// Version 1: no assumes (the « before »). Version 2: the same page, with assumes (the « after »). Four concepts: three shown, then « +1 ».
page();
page({ assumes: [{ concept: 'fractions', degree: 3 }, { concept: 'ratios', degree: 2 }, { concept: 'percentages', degree: 1 }, { concept: 'decimals', degree: 4 }] });
const doc = service.nativeDocuments.handle({ action: 'publish', id: 'adding-fractions-note', title: 'Adding fractions, a note', project: 'none', assumes: [{ concept: 'fractions', degree: 3 }],
  document: { schema: 'master-board.document/1', lang: 'en', lead: 'A short note on adding fractions.', blocks: [{ type: 'text', id: 't', markdown: 'One half plus one quarter is three quarters.' }] } }, { provider: 'claude', sessionId: worker.nativeId }) as { id: string };

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
async function open(width: number, theme: 'light' | 'dark', observer = false) {
  bench.resetDisplay({ 'master-board.theme': theme });
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
  await ctx.addInitScript('globalThis.__name = value => value;');
  await ctx.addInitScript((value: string) => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', value); } catch {} }, theme);
  if (observer) await ctx.addCookies([{ name: 'mb_observer', value: '1', url: bench.base }]);
  const tab = await ctx.newPage(), errors: string[] = []; tab.on('pageerror', error => errors.push(error.message));
  return { ctx, tab, errors };
}
const shot = (tab: Page, name: string, width: number) => tab.screenshot({ path: join(shots, name), clip: { x: 0, y: 0, width, height: 420 } });
const lineOf = (tab: Page) => tab.locator('.wfor__line').first();
try {
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 900]) {
    service.conceptClaims.write('fractions', null, new Set(['fractions']));
    const { ctx, tab, errors } = await open(width, theme);
    // Before: version 1 of the same page, no assumes. After: version 2.
    await tab.goto(`${bench.base}/artifacts/adding-fractions?v=1`);
    await tab.locator('.pages-viewer').waitFor({ timeout: 15000 }); await tab.waitForTimeout(600);
    await shot(tab, `page-before-${width}-${theme}.png`, width);
    if (!captureOnly) assert.equal(await tab.locator('.wfor').count(), 0, 'version 1 has no « Written for » line');
    await tab.goto(`${bench.base}/artifacts/adding-fractions`);
    await lineOf(tab).waitFor({ timeout: 15000 });
    await tab.waitForFunction(() => !document.querySelector('.wfor--pending'), undefined, { timeout: 15000 });
    await tab.mouse.move(0, 0); await shot(tab, `page-folded-${width}-${theme}.png`, width);
    if (!captureOnly) {
      const line = (await lineOf(tab).textContent())!.replace(/\s+/g, ' ');
      assert.match(line, /^Written for: Fractions · Passed, Ratios · Passed with help, Percentages · Seen \+1 · 4 above where you are Adjust/, `${width} ${theme}: ${line}`);
      assert.doesNotMatch(line, /Decimals/, 'the fourth is not on the folded line');
      assert.equal(await tab.locator('.wfor__seg').count(), 0, 'no choice on the folded line');
      const box = await lineOf(tab).boundingBox(); assert.ok(box!.height <= 24, `${width} ${theme}: the folded line is one line (${box!.height} px)`);
      assert.ok(await tab.locator('.wfor__adjust').evaluate(el => parseFloat(getComputedStyle(el).fontSize)) >= 14);
      const geometry = () => tab.evaluate(() => { const rect = (selector: string) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r ? [Math.round(r.top), Math.round(r.left), Math.round(r.width), Math.round(r.height)] : null; };
        return { strip: rect('.alibrary__places'), line: rect('.wfor__line'), scroll: window.scrollY }; });
      const before = await geometry();
      await tab.getByRole('button', { name: 'Adjust' }).click();
      await tab.locator('.wfor__row').first().waitFor();
      assert.deepEqual(await geometry(), before, `${width} ${theme}: unfolding moves nothing above the list`);
      assert.equal(await tab.locator('.wfor__row').count(), 4, 'one row per concept, all four');
      const rows = await tab.locator('.wfor__row').allTextContents();
      assert.match(rows[0], /^Fractionswritten for: Passedyou are at: Not knownI know thisI do not know this/, rows[0]);
      assert.match(rows[3], /^Decimalswritten for: Passed alone/);
      assert.equal(await tab.locator('.wfor__row').first().locator('.wfor__col.is-diff').count(), 1, 'the differing degree is bold');
      await tab.mouse.move(0, 0); await shot(tab, `page-unfolded-${width}-${theme}.png`, width);
      const first = tab.locator('.wfor__row').first();
      const rowBox = async () => JSON.stringify(await first.boundingBox());
      const rowBefore = await rowBox();
      await first.getByRole('button', { name: 'I know this' }).click();
      await first.locator('.wfor__noted', { hasText: 'Noted' }).waitFor();
      assert.equal(await rowBox(), rowBefore, 'Noted moves nothing');
      assert.deepEqual(await geometry(), before, `${width} ${theme}: nothing above moved after the click`);
      await tab.mouse.move(0, 0); await shot(tab, `page-after-click-${width}-${theme}.png`, width);
      assert.equal(await first.getByRole('button', { name: 'I know this' }).getAttribute('aria-pressed'), 'true');
      await tab.waitForFunction(() => !document.querySelector('.wfor__noted')?.textContent, undefined, { timeout: 4000 });
      // The other choice undoes it; a second click on the chosen one clears it.
      await first.getByRole('button', { name: 'I do not know this' }).click();
      await tab.waitForFunction(() => document.querySelectorAll('.wfor__seg button')[1]?.getAttribute('aria-pressed') === 'true');
      assert.equal(await first.getByRole('button', { name: 'I know this' }).getAttribute('aria-pressed'), 'false');
      const api = async () => (await (await tab.request.get(`${bench.base}/api/concepts/degrees?ids=fractions`, { headers: { 'X-Master-Board-Action': 'local' } })).json()).concepts[0];
      let read = await api(); assert.deepEqual([read.degree, read.ownerClaim?.claim], [0, 'does-not-know'], 'a claim never changes the degree');
      await first.getByRole('button', { name: 'I do not know this' }).click();
      await tab.waitForFunction(() => document.querySelectorAll('.wfor__seg button')[1]?.getAttribute('aria-pressed') === 'false');
      read = await api(); assert.equal(read.ownerClaim, null, 'a second click clears the claim');
      await first.getByRole('button', { name: 'I know this' }).click();
      await tab.waitForFunction(() => document.querySelectorAll('.wfor__seg button')[0]?.getAttribute('aria-pressed') === 'true');
      // Esc folds; a reload keeps the claim.
      await tab.keyboard.press('Escape'); assert.equal(await tab.locator('.wfor__row').count(), 0, 'Esc folds the list');
      await tab.reload(); await tab.getByRole('button', { name: 'Adjust' }).click();
      assert.equal(await tab.locator('.wfor__row').first().getByRole('button', { name: 'I know this' }).getAttribute('aria-pressed'), 'true', 'a reload keeps the claim');
      assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, `${width}: no sideways scroll`);
      assert.deepEqual(errors, [], 'no page errors');
    }
    // The native document.
    await tab.goto(`${bench.base}/bibliotheque/${doc.id}`);
    await lineOf(tab).waitFor({ timeout: 15000 }); await tab.waitForFunction(() => !document.querySelector('.wfor--pending'), undefined, { timeout: 15000 });
    await tab.mouse.move(0, 0); await shot(tab, `document-folded-${width}-${theme}.png`, width);
    if (!captureOnly) assert.match((await lineOf(tab).textContent())!, /Written for:\s*Fractions · Passed/);
    await tab.getByRole('button', { name: 'Adjust' }).click(); await tab.locator('.wfor__row').first().waitFor(); await tab.mouse.move(0, 0);
    await tab.screenshot({ path: join(shots, `document-unfolded-${width}-${theme}.png`), clip: { x: 0, y: 0, width, height: 520 } });
    await ctx.close();
  }
  if (!captureOnly) {
    // An observer: the line, no buttons, no claim text, no « you are at ».
    const { ctx, tab } = await open(1440, 'light', true);
    for (const route of [`/artifacts/adding-fractions`, `/bibliotheque/${doc.id}`]) {
      await tab.goto(`${bench.base}${route}?observer=1`); await lineOf(tab).waitFor({ timeout: 15000 });
      await tab.waitForFunction(() => !document.querySelector('.wfor--pending'), undefined, { timeout: 15000 });
      const line = (await lineOf(tab).textContent())!.replace(/\s+/g, ' ');
      assert.match(line, /^Written for: Fractions · Passed/); assert.doesNotMatch(line, /Noted|know this/);
      await tab.getByRole('button', { name: 'Adjust' }).click(); await tab.locator('.wfor__row').first().waitFor();
      assert.equal(await tab.locator('.wfor__seg').count(), 0, `${route}: observer has no control`);
      assert.doesNotMatch((await tab.locator('.wfor__list').textContent())!, /know this/);
    }
    await ctx.close();
    // Learn › Progress: his degree and the record that decides it.
    const learn = await open(1440, 'light');
    await learn.tab.goto(`${bench.base}/apprendre/progres`);
    await learn.tab.locator('.lov-more__summary').click();
    const row = learn.tab.locator('.atopic-progress__row', { hasText: 'Fractions' });
    await row.waitFor({ timeout: 15000 });
    await learn.tab.waitForFunction(() => /degree:/.test(document.querySelector('.atopic-progress__meta')?.textContent ?? ''), undefined, { timeout: 15000 });
    console.log(`learn: ${(await row.locator('.atopic-progress__meta').textContent())}`);
    assert.match((await row.locator('.atopic-progress__meta').textContent())!, /degree: Not known/);
    await learn.ctx.close();
  }
  console.log(`concept-assumes-497: ${captureOnly ? 'captured' : 'ok'} · ${shots}`);
} finally { await browser.close(); await content.close(); await bench.stop(); }
