import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { NewsEdition } from '../../shared/news';

/* Suspended sources (#523): the sources screen of an edition and the source list of the morning-brief workflow, on the
 * same synthetic edition. `--state before` seeds the four Reddit rows as failed (how main shows them); `--state after`
 * seeds them as suspended, with the reason and a Resume line in the workflow list. Synthetic data only.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/news-source-suspend.ts --no-write -- --state after --out <dir>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run news-source-suspend.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const arg = (name: string, fallback: string) => { const at = process.argv.lastIndexOf(name); return at >= 0 ? process.argv[at + 1] : fallback; };
const state = arg('--state', 'after') as 'before' | 'after';
const out = resolve(arg('--out', '.local/e2e/news-source-suspend'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const { newsDate } = await import('../../server/news-pipeline');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const date = newsDate(), at = new Date().toISOString();
const sources = bench.service.news.sources.current().items;
const REDDIT = ['reddit-localllama', 'reddit-machinelearning', 'reddit-claudeai', 'reddit-openai'];
const coverage: NewsEdition['coverage'] = sources.map(s => {
  if (s.access === 'personal') return { sourceId: s.id, state: 'not-qualified', checkedAt: null, items: 0, note: 'Personal feeds await a qualified browser reading.' };
  if (REDDIT.includes(s.id)) return state === 'after'
    ? { sourceId: s.id, state: 'suspended', checkedAt: null, items: 0, note: 'Suspended by the Board since 2026-11-13: Reddit ended RSS on 13/11/2026', reason: 'Reddit ended RSS on 13/11/2026' }
    : { sourceId: s.id, state: 'failed', checkedAt: null, items: 0, note: 'Not fetched: HTTP_404.', reason: 'collect-error', httpStatus: 404 };
  if (s.id === 'npj-digital-medicine') return state === 'after'
    ? { sourceId: s.id, state: 'suspended', checkedAt: null, items: 0, note: 'Suspended by an agent since 2026-11-19: nature.com sends automated readers to a sign-in page (seen 18 and 19/11/2026)', reason: 'nature.com sends automated readers to a sign-in page (seen 18 and 19/11/2026)' }
    : { sourceId: s.id, state: 'failed', checkedAt: null, items: 0, note: 'Not fetched: NOT_A_FEED.', reason: 'collect-error' };
  return { sourceId: s.id, state: 'read', checkedAt: at, items: 1, note: null };
});
const edition: NewsEdition = {
  id: `news:${date}`, date, status: 'partial', scheduledAt: date + 'T07:30:00Z', startedAt: at, finishedAt: at, trigger: 'schedule', attempt: 1,
  runs: [], items: [], error: null, sourcesVersion: bench.service.news.sources.current().version, coverage,
  brief: { lede: { en: 'A synthetic quiet morning.', fr: 'Un matin synthétique calme.' }, stories: [], alsoNoted: [], coverageNote: { en: 'Synthetic coverage.', fr: 'Couverture synthétique.' } },
};
bench.service.news.saveEdition(edition);

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
let checks = 0;
const check = (ok: unknown, name: string) => { assert.ok(ok, name); checks++; console.error(`pass ${name}`); };
try {
  for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [390, 'light'], [390, 'dark']] as const) {
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(t => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', t); } catch { /* sandboxed frame */ } }, theme);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const tag = `${state}-${width}-${theme}`;

    // 1. The sources screen of the edition: the four Reddit rows.
    await page.goto(`${bench.base}/matin/sources`);
    await page.locator('#source-reddit-openai').waitFor();
    await page.locator('#source-reddit-openai').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${out}/sources-${tag}.png` });
    const sourcesText = await page.locator('#source-reddit-openai').innerText();
    if (state === 'after') {
      check(/Suspended/.test(sourcesText), `${tag}: the screen says the source is suspended`);
      check((await page.locator('.srcs--suspended .srcs__list > li').count()) === 5, `${tag}: the five suspended sources sit in their own section`);
    } else check(/Failed/.test(sourcesText), `${tag}: (main) the screen shows the source as failed`);

    // 2. The workflow's source list, where a source can be removed, and, after, resumed.
    await page.goto(`${bench.base}/workflows/morning-brief`);
    await page.locator('details.wp-sources').first().waitFor({ state: 'attached' });
    await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true; }));
    const row = page.locator('.routine-source', { hasText: 'r/OpenAI' });
    await row.waitFor();
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${out}/workflow-${tag}.png` });
    if (state === 'after') {
      check(/Suspended: Reddit ended RSS on 13\/11\/2026/.test(await row.innerText()), `${tag}: the row says Suspended: <reason>`);
      const resume = row.locator('.routine-source__resume');
      check(await resume.count() === 1, `${tag}: the row has a Resume control`);
      const box = await resume.boundingBox();
      check(box !== null && box.height >= 24, `${tag}: Resume is a real target (${box?.height})`);
      const small = await page.locator('.routine-source__suspended, .routine-source__resume').evaluateAll(nodes => nodes.filter(n => parseFloat(getComputedStyle(n).fontSize) < 14).length);
      check(small === 0, `${tag}: text is at least 14 px`);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 0, `${tag}: no sideways scroll (${overflow})`);
    check(errors.length === 0, `${tag}: no page errors (${errors.join('; ')})`);
    await context.close();
  }
  if (state === 'after') {
    // Resume is last: it changes the stored settings of this bench Board.
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    await page.goto(`${bench.base}/workflows/morning-brief`);
    await page.locator('details.wp-sources').first().waitFor({ state: 'attached' });
    await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true; }));
    await page.locator('.routine-source', { hasText: 'r/OpenAI' }).locator('.routine-source__resume').click();
    await page.locator('.routine-page__note', { hasText: 'resumed' }).waitFor();
    await page.reload();
    await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true; }));
    check(!(await page.locator('.routine-source', { hasText: 'r/OpenAI' }).innerText()).includes('Suspended:'), 'after Resume the line is gone');
    check((await page.locator('.routine-source__suspended').count()) === 4, 'the other four stay suspended');
    await context.close();
  }
  console.error(`${checks} checks passed. Captures in ${out}`);
} finally {
  await browser.close();
  await bench.stop();
}
