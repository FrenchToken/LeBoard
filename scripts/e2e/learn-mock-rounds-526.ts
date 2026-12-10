import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

/*
 * #526: Learn's « Mock rounds » tab. Synthetic rounds only: one with a summary (four scores, two gaps, a second grader, a
 * debrief page that exists), one with records only. Checks: the tab opens by click and by address; two rows, newest first;
 * the bars; « Open the debrief » opens the page in place; the Overview and the tab row do not move; 390 px has no sideways
 * scroll; empty, loading and error states keep the frame; zero client errors; French labels; the masked row (observer).
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/learn-mock-rounds-526.ts --no-write -- --out <dir> [--before]
 * --before only captures Learn's Overview (for the base commit, which has no such tab).
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
const before = process.argv.includes('--before');
const out = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/learn-mock-rounds-526', before ? 'before' : 'after');
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('mock-rounds-526', 'Tutor (synthetic)', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});

/* The debrief page, the tree (two topics) and the rounds. */
const author = { provider: 'claude' as const, sessionId: worker.nativeId, path: null };
bench.service.pages.publish({ id: 'mock-debrief-page', title: 'Synthetic debrief', project: 'none', purpose: 'explain', origin: 'work',
  html: '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><section data-mb-step="q1"><h2>Synthetic debrief heading</h2><p>Where the round went wrong.</p></section></body></html>' } as never, author);
const topic = (id: string, title: string) => ({ id, kind: 'topic' as const, title, axis: 'agents', parent: null, homeArtifactId: null, homeKind: null, aliases: [], learning: null });
const tree = { revision: 'a'.repeat(64), aliases: {}, diagnostics: [], tree: { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-01-01',
  axes: [{ id: 'agents', label: { en: 'Agents', fr: 'Agents' }, competences: [] }], topics: [topic('kv-cache', 'KV cache'), topic('agent-loop', 'Agent loop'), ...Array.from({ length: 9 }, (_, i) => topic(`long-${i + 1}`, `Synthetic concept ${i + 1}: a topic title of fifty chars`))] } };
const rec = (interview: string, round: string, at: string, question: string, concept: string, result: 'pass' | 'partial' | 'fail', ref: string) =>
  ({ kind: 'mock' as const, at, interview, round, question, concept, result, help: 'none' as const, graders: ['tutor'], agreed: true, ref });
const A = 'mock-2026-01-01-a', B = 'mock-2026-01-01-b';
bench.service.conceptEvidence.write([
  rec(A, 'Design screen', '2026-01-02T16:30:00+01:00', 'q1', 'agent-loop', 'pass', '/artifacts/mock-debrief-page#q1'),
  rec(A, 'Design screen', '2026-01-02T16:31:00+01:00', 'q2', 'kv-cache', 'partial', '/artifacts/mock-debrief-page#q1'),
  rec(A, 'Design screen', '2026-01-02T16:32:00+01:00', 'q3', 'kv-cache', 'fail', '/artifacts/mock-debrief-page#q1'),
  rec(A, 'Design screen', '2026-01-02T16:33:00+01:00', 'q4', 'kv-cache', 'fail', '/artifacts/mock-debrief-page#q1'),
  rec(B, 'Agent loop', '2026-01-01T09:10:00+01:00', 'q1', 'agent-loop', 'pass', '/artifacts/mock-debrief-page'),
  rec(B, 'Agent loop', '2026-01-01T09:12:00+01:00', 'q2', 'agent-loop', 'pass', '/artifacts/mock-debrief-page'),
], new Set(['kv-cache', 'agent-loop']));
bench.service.mockRounds.write([{ interview: A, round: 'Design screen', at: '2026-01-02T16:19:00+01:00', ref: '/artifacts/mock-debrief-page#q1',
  scores: [{ name: 'Correctness', score: 1 }, { name: 'Autonomy', score: 2 }, { name: 'Robustness', score: 3 }, { name: 'Explanation', score: 4 }],
  gaps: ['Does not quantify the memory of the cache.', 'Reads a trace slowly.'], secondGrader: { agreed: true } }]);

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const errors: string[] = [];
let treeDelay = 0;
async function open(width: number, height: number, theme: 'light' | 'dark', lang: 'en' | 'fr' = 'en', observer = false) {
  bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, locale: lang === 'fr' ? 'fr-FR' : 'en-GB', timezoneId: 'Europe/Paris' });
  await context.addInitScript(value => { localStorage.setItem('master-board.theme', value.theme); localStorage.setItem('master-board.locale', value.lang); try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* none */ } }, { theme, lang });
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('response', response => { if (response.status() === 409) errors.push(`409 ${response.url()}`); });
  await page.route('**/api/library/tree', route => (treeDelay ? new Promise(r => setTimeout(r, treeDelay)).then(() => route.fulfill({ json: tree })) : route.fulfill({ json: tree })));
  await page.route('**/api/private-words', route => route.fulfill({ json: { rules: { words: ['Secretplan'], phrases: [], allow: [] }, error: false, path: 'synthetic' } }));
  void observer;
  return { context, page };
}
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const boxes = (page: Page, selector: string) => page.evaluate(sel => [...document.querySelectorAll(sel)].map(el => { const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; }), selector);
const SIZES = [[1291, 1133], [1440, 900], [390, 844]] as const;

try {
  // Before and after: Learn's first screen, the same crop.
  for (const [width, height] of SIZES) for (const theme of ['light', 'dark'] as const) {
    const { context, page } = await open(width, height, theme);
    await page.goto(`${bench.base}/apprendre/progres`);
    await page.locator('.ap__tab.is-current').waitFor();
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(out, `learn-overview-${width}-${theme}.png`) });
    await context.close();
  }
  if (!before) {
    const { context, page } = await open(1291, 1133, 'light');
    await page.goto(`${bench.base}/apprendre/progres`);
    await page.locator('.ap__tab.is-current').waitFor();
    await page.waitForTimeout(600);
    const tabs = await page.locator('.ap__tab').allInnerTexts();
    eq(tabs, ['Overview', 'Courses', 'Mock rounds', 'Topics'], 'the tab row: Overview, Courses, Mock rounds, Topics');
    const overviewBefore = { tabs: await boxes(page, '.ap__tab'), title: await boxes(page, '.ap__title'), bar: await boxes(page, '.ap__bar'), tree: await boxes(page, '.ap__tree') };
    eq(page.url().endsWith('/apprendre/progres'), true, 'Learn opens on the Overview');

    // 1. The tab opens by click.
    await page.locator('.ap__tab', { hasText: 'Mock rounds' }).click();
    await page.locator('.mr__row').first().waitFor();
    eq(new URL(page.url()).pathname, '/apprendre/tests-blancs', 'the tab has its own address');
    eq(await page.locator('.ap__tab.is-current').innerText(), 'Mock rounds', 'the tab is current');
    const onTab = { tabs: await boxes(page, '.ap__tab'), title: await boxes(page, '.ap__title'), bar: await boxes(page, '.ap__bar'), tree: await boxes(page, '.ap__tree') };
    eq(onTab, overviewBefore, 'the tab row, the title and the left column do not move between Overview and Mock rounds');
    eq(await page.locator('.apage__title').innerText(), 'Mock rounds', 'the page title');
    eq(await page.locator('.apage__lead').innerText(), '2 rounds so far.', 'the count line');

    // 2. Two rows, newest first; the first one in full.
    const rows = page.locator('.mr__row');
    eq(await rows.count(), 2, 'two rows');
    const first = rows.nth(0), second = rows.nth(1);
    eq(await first.locator('.mr__round').innerText(), 'Design screen', 'newest first: the round with the later start');
    eq(await second.locator('.mr__round').innerText(), 'Agent loop', 'then the older round');
    eq(await first.locator('.mr__date strong').innerText(), '2 Jan', 'the day, in bold');
    ok(/16:19|4:19/.test(await first.locator('.mr__date span').innerText()), 'the start time under the day, no end time');
    ok(!/16:19\s*(to|–|-)|min\b/.test(await first.locator('.mr__date').innerText()), 'no duration is invented');
    const scores = first.locator('.mr__score');
    eq(await scores.count(), 4, 'four scores, in the order given');
    eq(await scores.locator('.mr__score-name').allInnerTexts(), ['Correctness', 'Autonomy', 'Robustness', 'Explanation'], 'score names in order');
    eq(await scores.locator('.mr__score-n').allInnerTexts(), ['1/4', '2/4', '3/4', '4/4'], 'each score as n/4');
    eq(await scores.evaluateAll(list => list.map(el => [el.querySelectorAll('.mr__seg').length, el.querySelectorAll('.mr__seg.is-on').length])), [[4, 1], [4, 2], [4, 3], [4, 4]], 'the bars: four segments, n filled');
    eq(await first.locator('.mr__gap').allInnerTexts(), ['Does not quantify the memory of the cache.', 'Reads a trace slowly.', 'Not passed: KV cache'], 'weak points, then the concepts not passed by title');
    eq(await first.locator('.mr__not-passed a').getAttribute('href'), '/apprendre/savoir/kv-cache', 'a concept not passed links to its topic page');
    eq(await first.locator('.mr__counts').innerText(), '4 questions: 1 passed, 1 partial, 2 failed', 'the counts line (zero parts left out)');
    ok((await first.locator('.mr__weak').innerText()).includes('Second grader agreed'), 'the second grader line');
    eq(await second.locator('.mr__quiet').first().innerText(), 'No summary yet', 'records only: no summary yet');
    eq(await second.locator('.mr__score').count(), 0, 'records only: no scores');
    eq(await second.locator('.mr__counts').innerText(), '2 questions: 2 passed', 'zero parts are not shown');
    eq(await second.locator('.mr__not-passed').count(), 0, 'nothing not passed, nothing shown');

    // 3. « Open the debrief » opens the page in place (same tab, no new window).
    await first.locator('.mr__debrief a').click();
    await page.waitForURL(/\/artifacts\/mock-debrief-page/);
    eq(new URL(page.url()).hash, '#q1', 'it opens the step');
    eq(context.pages().length, 1, 'in place: no new tab');
    await page.goBack();
    await page.locator('.mr__row').first().waitFor();

    // 4. A reload on the address opens the tab.
    await page.reload();
    await page.locator('.mr__row').first().waitFor();
    eq(await page.locator('.ap__tab.is-current').innerText(), 'Mock rounds', 'a reload keeps the tab');
    eq(await page.locator('.mr__row').count(), 2, 'a reload keeps the rows');

    // 5. The Overview did not change by the visit.
    await page.locator('.ap__tab', { hasText: 'Overview' }).click();
    await page.waitForURL(/\/apprendre\/progres/);
    await page.waitForTimeout(600);
    const overviewAfter = { tabs: await boxes(page, '.ap__tab'), title: await boxes(page, '.ap__title'), bar: await boxes(page, '.ap__bar'), tree: await boxes(page, '.ap__tree') };
    eq(overviewAfter, overviewBefore, 'the Overview is stable: same boxes for the tab row, the title and the tree');
    await page.locator('.ap__tab', { hasText: 'Topics' }).click();
    await page.waitForURL(/\/apprendre\/savoir/);
    eq(await boxes(page, '.ap__bar'), overviewBefore.bar, 'the Topics tab keeps the same frame');
    await context.close();

    // Two more rounds: one with nine concepts not passed (titles of about fifty characters), one naming a private word.
    const NINE = Array.from({ length: 9 }, (_, i) => `long-${i + 1}`);
    bench.service.conceptEvidence.write(NINE.map((concept, i) => rec('mock-2026-01-01-e', 'Nine gaps', '2026-01-04T11:00:00+01:00', `q${i + 1}`, concept, 'fail', '/artifacts/mock-debrief-page#q1')), new Set(NINE));
    bench.service.mockRounds.write([
      { interview: 'mock-2026-01-01-e', round: 'Nine gaps', at: '2026-01-04T10:50:00+01:00', ref: '/artifacts/mock-debrief-page#q1', scores: [{ name: 'Correctness', score: 2 }], gaps: ['A synthetic gap with averyveryveryveryveryveryveryverylongwordwithoutanyspaceinsideit.'] },
      { interview: 'mock-2026-01-01-d', round: 'Secretplan round', at: '2026-01-03T12:00:00+01:00', ref: '/artifacts/mock-debrief-page', scores: [{ name: 'Correctness', score: 1 }], gaps: ['Secretplan gap line.'] },
    ]);
    {
      // Private words: hidden until Show private (the board-wide rule), on a round name and a gap.
      const { context: c, page: p } = await open(1291, 1133, 'light');
      await p.goto(`${bench.base}/apprendre/tests-blancs`);
      await p.locator('.mr__row').first().waitFor();
      const text = await p.locator('.mr').innerText();
      ok(!/Secretplan/.test(text), 'private words: no private word reaches the page for the owner');
      eq(await p.locator('.mr__row').count(), 4, 'four rows now');
      // The tree arrives late: the row of nine concepts keeps its height (the count is known at once).
      await c.close();
      treeDelay = 1500;
      const slow = await open(1291, 1133, 'light');
      await slow.page.goto(`${bench.base}/apprendre/tests-blancs`);
      await slow.page.locator('.mr__row').first().waitFor();
      const nine = slow.page.locator('.mr__row', { hasText: 'Nine gaps' });
      const h0 = Math.round((await nine.boundingBox())!.height);
      const toggle = nine.locator('.mr__fold-toggle');
      eq(await toggle.innerText(), 'Not passed: 9 concepts', 'nine concepts: one line with the count, known at once');
      eq(await toggle.getAttribute('aria-expanded'), 'false', 'a real control, collapsed');
      await slow.page.waitForResponse(r => r.url().includes('/api/library/tree'));
      await slow.page.waitForTimeout(500);
      eq(Math.round((await nine.boundingBox())!.height), h0, 'the row height is equal before and after the tree loads');
      eq(await slow.page.locator('.mr__sub').count(), 0, 'closed: no sub-row');
      const cells = () => nine.locator('td').evaluateAll(list => list.map(el => { const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; }));
      const cellsClosed = await cells();
      // Keyboard: focus, Enter opens, Space closes; then a click opens.
      await toggle.focus();
      await slow.page.keyboard.press('Enter');
      await slow.page.locator('.mr__sub').waitFor();
      eq(await toggle.getAttribute('aria-expanded'), 'true', 'Enter opens');
      eq(await toggle.getAttribute('aria-controls'), await slow.page.locator('.mr__sub').getAttribute('id'), 'the toggle controls the sub-row');
      await slow.page.keyboard.press('Space');
      await slow.page.waitForFunction(() => !document.querySelector('.mr__sub'));
      eq(await slow.page.locator('.mr__sub').count(), 0, 'Space closes: the sub-row is removed');
      await toggle.click();
      const sub = slow.page.locator('.mr__sub');
      await sub.waitFor();
      eq(await sub.locator('li a').evaluateAll(list => list.map(a => a.getAttribute('href'))), NINE.map(id => `/apprendre/savoir/${id}`), 'opened: nine links to their topics');
      eq(await sub.locator('li a').first().innerText(), 'Synthetic concept 1: a topic title of fifty chars', 'titles, not ids');
      eq(await cells(), cellsClosed, 'opening moves nothing in the cells of the round above');
      const geometry = await slow.page.evaluate(() => {
        const row = document.querySelector('.mr__sub')!, td = row.querySelector('td')!, table = document.querySelector('.mr__table')!, li = row.querySelector('li')!;
        const cs = getComputedStyle(li), tcs = getComputedStyle(td);
        return { height: row.getBoundingClientRect().height, line: parseFloat(cs.lineHeight), liPad: parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom), pad: parseFloat(tcs.paddingTop) + parseFloat(tcs.paddingBottom),
          left: Math.round(td.getBoundingClientRect().left), tableLeft: Math.round(table.getBoundingClientRect().left), cols: new Set([...row.querySelectorAll('li')].map(el => Math.round(el.getBoundingClientRect().left))).size };
      });
      ok(geometry.height <= 6 * geometry.line + 5 * geometry.liPad + geometry.pad + 1, `the sub-row is at most six lines plus its padding (${Math.round(geometry.height)} px; line ${geometry.line}, padding ${geometry.pad})`);
      eq(geometry.left, geometry.tableLeft, 'the sub-row has the left edge of the table');
      eq(geometry.cols, 2, 'two columns from a 600 px table');
      await slow.page.waitForTimeout(300);
      await slow.page.screenshot({ path: join(out, 'mock-rounds-open-1291-light.png') });
      ok(!(await slow.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), 'no sideways scroll with the long word');
      await toggle.click();
      eq(await slow.page.locator('.mr__sub').count(), 0, 'a click closes it');
      await slow.context.close();
      treeDelay = 0;
      const phone = await open(390, 844, 'light');
      await phone.page.goto(`${bench.base}/apprendre/tests-blancs`);
      await phone.page.locator('.mr__row').first().waitFor();
      await phone.page.locator('.mr__row', { hasText: 'Nine gaps' }).locator('.mr__fold-toggle').click();
      await phone.page.locator('.mr__sub').waitFor();
      eq(await phone.page.locator('.mr__sub li').evaluateAll(list => new Set(list.map(el => Math.round(el.getBoundingClientRect().left))).size), 1, '390: one column');
      ok(!(await phone.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.view--scroll, .ap__main')].some(el => el.scrollWidth > el.clientWidth + 1))), '390: no sideways scroll when opened');
      await phone.page.locator('.mr__sub').scrollIntoViewIfNeeded();
      await phone.page.waitForTimeout(300);
      await phone.page.screenshot({ path: join(out, 'mock-rounds-open-390-light.png') });
      await phone.context.close();
    }

    // 6. States: loading, empty, failed; the frame holds.
    {
      const { context: c, page: p } = await open(1291, 1133, 'light');
      let mode: 'slow' | 'empty' | 'fail' = 'slow';
      await p.route('**/api/mock-rounds', async route => {
        if (mode === 'slow') { await new Promise(r => setTimeout(r, 1500)); return route.fulfill({ json: { rounds: [] } }); }
        if (mode === 'empty') return route.fulfill({ json: { rounds: [] } });
        return route.fulfill({ status: 500, json: { error: 'Synthetic failure.', code: 'SYNTHETIC' } });
      });
      await p.goto(`${bench.base}/apprendre/tests-blancs`);
      await p.locator('.apage__lead').waitFor();
      eq(await p.locator('.apage__lead').innerText(), 'Loading mock rounds…', 'loading, the frame already in place');
      const frame = { bar: await boxes(p, '.ap__bar'), title: await boxes(p, '.apage__title') };
      await p.waitForFunction(() => document.querySelector('.mr__state')?.textContent?.startsWith('No mock round yet'));
      eq(await p.locator('.mr__state').innerText(), 'No mock round yet. A round appears here when the Tutor records it.', 'empty state');
      eq(await p.locator('.apage__lead').innerText(), 'No round yet', 'empty count line');
      eq({ bar: await boxes(p, '.ap__bar'), title: await boxes(p, '.apage__title') }, frame, 'empty: the frame did not move');
      await p.screenshot({ path: join(out, 'mock-rounds-empty-1291-light.png') });
      mode = 'fail';
      await p.reload();
      await p.locator('.mr__state button').waitFor();
      eq(await p.locator('.apage__lead').innerText(), 'Mock rounds are unavailable.', 'failed state');
      eq(await p.locator('.mr__state button').innerText(), 'Try again', 'with Try again');
      eq({ bar: await boxes(p, '.ap__bar'), title: await boxes(p, '.apage__title') }, frame, 'failed: the frame did not move');
      mode = 'empty';
      await p.locator('.mr__state button').click();
      await p.waitForFunction(() => document.querySelector('.mr__state')?.textContent?.startsWith('No mock round yet'));
      await c.close();
    }
    errors.length = 0;

    // 7. Widths, light and dark: captures, no sideways scroll, text at least 14 px, targets at least 44 px on a phone.
    for (const [width, height] of SIZES) for (const theme of ['light', 'dark'] as const) {
      const { context: c, page: p } = await open(width, height, theme);
      await p.goto(`${bench.base}/apprendre/tests-blancs`);
      await p.locator('.mr__row').first().waitFor();
      await p.waitForTimeout(400);
      const tag = `${width}-${theme}`;
      await p.screenshot({ path: join(out, `mock-rounds-${tag}.png`) });
      const wide = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.view--scroll, .ap__main')].some(el => el.scrollWidth > el.clientWidth + 1));
      ok(!wide, `${tag}: no sideways scroll`);
      const small = await p.evaluate(() => [...document.querySelectorAll('.mr *')].filter(el => el.childNodes.length && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(el).fontSize) < 14).length);
      eq(small, 0, `${tag}: no text under 14 px`);
      if (width === 390) {
        const table = await p.evaluate(() => getComputedStyle(document.querySelector('.mr__row')!).display);
        eq(table, 'block', '390: one block per round');
        for (const [row, sel] of [['Design screen', '.mr__debrief a'], ['Design screen', '.mr__not-passed a'], ['Nine gaps', '.mr__fold-toggle']]) {
          const box = (await p.locator(`.mr__row:has-text("${row}") ${sel}`).first().boundingBox())!;
          ok(box.height >= 44, `390: ${sel} is at least 44 px tall (${Math.round(box.height)})`);
        }
        const order = await p.evaluate(() => [...document.querySelector('.mr__row')!.children].map(el => el.className));
        eq(order, ['mr__date', 'mr__round', 'mr__scores', 'mr__weak'], '390: date and round, then scores, then weak points');
      } else eq(await p.evaluate(() => getComputedStyle(document.querySelector('.mr__table')!).display), 'table', `${tag}: a table`);
      await c.close();
    }

    // 8. French labels.
    {
      const { context: c, page: p } = await open(1291, 1133, 'light', 'fr');
      await p.goto(`${bench.base}/apprendre/tests-blancs`);
      await p.locator('.mr__row').first().waitFor();
      eq(await p.locator('.ap__tab').allInnerTexts(), ['Aperçu', 'Cours', 'Tests blancs', 'Sujets'], 'French tab labels');
      eq(await p.locator('.mr__row', { hasText: 'Design screen' }).locator('.mr__counts').innerText(), '4 questions : 1 réussie, 1 partielle, 2 échouées', 'French counts line');
      eq(await p.locator('.mr__fold-toggle').innerText(), 'Non réussis : 9 sujets', 'French not-passed line');
      eq(await p.locator('.mr__debrief a').first().innerText(), 'Ouvrir le compte rendu', 'French debrief link');
      await c.close();
    }

    eq(errors, [], 'zero client errors in the owner runs');
    errors.length = 0;
    // 9. A round whose page cannot be shown: the observer sees its date, « Private round » and its counts, nothing else.
    bench.service.mockRounds.write([{ interview: 'mock-2026-01-01-c', round: 'Secret round name', at: '2026-01-03T10:00:00+01:00', ref: '/artifacts/not-a-page',
      scores: [{ name: 'Secret score name', score: 2 }], gaps: ['Secret gap text.'] }]);
    bench.service.conceptEvidence.write([rec('mock-2026-01-01-c', 'Secret round name', '2026-01-03T10:05:00+01:00', 'q1', 'agent-loop', 'fail', '/artifacts/not-a-page')], new Set(['agent-loop']));
    for (const [width, height, theme] of [[1291, 1133, 'light'], [1291, 1133, 'dark'], [390, 844, 'light']] as const) {
      const { context: c, page: p } = await open(width, height, theme, 'en', true);
      await p.goto(`${bench.base}/apprendre/tests-blancs?observer=1`);
      await p.locator('.mr__row').first().waitFor();
      const masked = p.locator('.mr__row.is-masked');
      eq(await masked.count(), 1, `${width}-${theme}: the round whose page cannot be shown is masked; the others stay`);
      eq(await p.locator('.mr__row').count(), 5, 'five rows for the observer');
      eq(await masked.locator('.mr__round').innerText(), 'Private round', 'the masked row says Private round');
      eq(await masked.locator('.mr__counts').innerText(), '1 question: 1 failed', 'and its counts');
      const names = await p.locator('.mr__row:not(.is-masked) .mr__round').allInnerTexts();
      eq([names[0], names[2], names[3]], ['Nine gaps', 'Design screen', 'Agent loop'], 'the visible rounds keep their names (the private-word round shows the mask)');
      eq(await masked.locator('.mr__score, .mr__gap, a').count(), 0, 'nothing else');
      const text = await p.locator('.mr').innerText();
      ok(!/Secret (round|gap|score)|Secretplan/.test(text), 'no private word reaches the page');
      await p.screenshot({ path: join(out, `mock-rounds-masked-${width}-${theme}.png`) });
      await c.close();
    }
    // The bench's observer reads of /api/nouveau and /api/pages answer 409 (no configured project): other screens' reads, not this tab's.
    eq(errors.filter(e => !/409|status of 409/.test(e)), [], 'zero client errors in the observer runs (the 409 of two other reads aside)');
    ok(!errors.some(e => /mock-rounds/.test(e)), 'the mock-rounds read never failed');
  }
  console.log(`learn-mock-rounds-526: ${checks} checks passed${before ? ' (before: captures only)' : ''}. Captures: ${out}`);
} finally {
  await browser.close();
  await bench.stop();
}
