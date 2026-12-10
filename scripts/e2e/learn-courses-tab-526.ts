import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { LEARNING_PLAN } from '../../shared/project-plan';
import { addDays, parisDayOf } from '../../shared/work-board';

/*
 * #526: Learn's « Courses » tab. Synthetic courses only (three, route-fed to /api/courses) and a synthetic Learning NOW on
 * the bench. Checks: the tab order; the tab opens by click and by address; « Continue » (his NOW) opens its page in place;
 * the course rows (sections, next section only when proven, no progress); a course opens in the course view in place;
 * /cours/<course> still lands there; no current step: no « Continue »; the frame and the Overview do not move; loading,
 * empty and failed states; 390 px; French; zero client errors.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/learn-courses-tab-526.ts --no-write -- --out <dir> [--before]
 * --before only captures Learn's Overview (for the base commit, which has no Courses tab).
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
const before = process.argv.includes('--before');
const out = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/learn-courses-tab-526', before ? 'before' : 'after');
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('courses-526', 'Tutor (synthetic)', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});
const author = { provider: 'claude' as const, sessionId: worker.nativeId, path: null };
bench.service.pages.publish({ id: 'course-step-page', title: 'Synthetic lecture 3', project: 'none', purpose: 'explain', origin: 'work',
  html: '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><section data-mb-step="s1"><h2>Synthetic lecture heading</h2><p>Synthetic text.</p></section></body></html>' } as never, author);
const today = parisDayOf(new Date());
bench.service.store.plans.apply(LEARNING_PLAN, {
  goal: { text: 'Synthetic goal of the week.', proof: 'Synthetic proof.', due: addDays(today, 3), source: 'Tutor' },
  now: { text: 'Read synthetic lecture 3: Inside a block', who: 'You', minutes: 25, note: 'one page', link: '/artifacts/course-step-page' },
}, 0, 'tutor');

/* Three synthetic courses, shaped like CoursesSnapshot; each lists external documents, so each is a collection in the course view (the fourth has none: no link). */
const external = (id: string) => ({ id, title: `Synthetic document ${id}`, kind: 'explanation', summary: 'Synthetic.', revision: 'r1', creator: null, links: [], courseId: null, conceptIds: [],
  registeredAt: '2026-01-01T00:00:00Z', externalUrl: null, stored: true, questionCount: 0, readAt: null, pinned: false, position: null, warnings: [], origin: { kind: 'external', url: null, basis: 'declared' } });
const section = (id: string, title: string, artifactIds: string[]) => ({ id, title, summary: '', conceptIds: [], artifactIds });
const course = (id: string, title: string, sections: ReturnType<typeof section>[], next: { artifactId: string; questionId: string; reason: string }[] = []) =>
  ({ schema: 'master-board.course/1', id, title, goal: 'Synthetic goal.', summary: 'Synthetic summary.', concepts: [], sections, artifactIds: sections.flatMap(s => s.artifactIds),
    consolidation: null, revision: 'r1', source: 'synthetic', warnings: [], artifacts: sections.flatMap(s => s.artifactIds).map(external), attempts: [], next });
const COURSES = [
  course('course-synthetic-a', 'Follow the synthetic course A (2026)', [section('a1', 'Lecture 1: Synthetic start', ['a-doc-1']), section('a2', 'Lecture 2: Inside a block', ['a-doc-2']), section('a3', 'Lecture 3: Synthetic end', ['a-doc-3'])],
    [{ artifactId: 'a-doc-2', questionId: 'q1', reason: 'unanswered' }]),
  course('course-synthetic-b', 'Synthetic serving course', [section('b1', 'Level 0: One server', ['b-doc-1']), section('b2', 'Level 1: Two servers', ['b-doc-2'])]),
  course('course-synthetic-c', 'Synthetic one-section course', [section('c1', 'Only section', ['c-doc-1']), section('c2', 'Same page twice', ['c-doc-1'])].slice(0, 1),
    [{ artifactId: 'c-doc-1', questionId: 'q1', reason: 'unanswered' }]),
  { ...course('course-synthetic-d', 'Synthetic course without documents', [section('d1', 'Part 1', ['d-doc-1'])]), artifacts: [] },
  { ...course('course-synthetic-e', 'Synthetic course with a next page, no course view', [section('e1', '2 · The cluster', ['e-doc-1']), section('e2', '3 · An app', ['e-doc-2'])], [{ artifactId: 'e-doc-1', questionId: 'q1', reason: 'unanswered' }]), artifacts: [] },
];
const NOTE = 'mer 18/11, 18:15. Vidéo : https://www.youtube.com/watch?v=abc123. Support : (https://cs336.stanford.edu/lectures/?trace=lecture_12) javascript:alert(1)';
const snapshot = (courses: unknown[]) => ({ courses, problems: [], evening: { hour: 23, minute: 0, timezone: 'Europe/Paris', enabled: false, lastRun: null } });
const topic = (id: string, title: string) => ({ id, kind: 'topic' as const, title, axis: 'agents', parent: null, homeArtifactId: null, homeKind: null, aliases: [], learning: null });
const tree = { revision: 'a'.repeat(64), aliases: {}, diagnostics: [], tree: { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-01-01',
  axes: [{ id: 'agents', label: { en: 'Agents', fr: 'Agents' }, competences: [] }], topics: [topic('kv-cache', 'KV cache')] } };

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const errors: string[] = [];
type Mode = { courses: 'ok' | 'slow' | 'empty' | 'fail' | 'private'; now: 'real' | 'in-progress' | 'none' | 'private-link' | 'note' };
async function open(width: number, height: number, theme: 'light' | 'dark', lang: 'en' | 'fr' = 'en', mode: Mode = { courses: 'ok', now: 'real' }) {
  bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, locale: lang === 'fr' ? 'fr-FR' : 'en-GB', timezoneId: 'Europe/Paris' });
  await context.addInitScript(value => { localStorage.setItem('master-board.theme', value.theme); localStorage.setItem('master-board.locale', value.lang); try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* none */ } }, { theme, lang });
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route('**/api/library/tree', route => route.fulfill({ json: tree }));
  await page.route('**/api/private-words', route => route.fulfill({ json: { rules: { words: ['Secretplan'], phrases: [], allow: [] }, error: false, path: 'synthetic' } }));
  await page.route('**/api/courses', async route => {
    if (mode.courses === 'slow') await new Promise(r => setTimeout(r, 1500));
    if (mode.courses === 'fail') return route.fulfill({ status: 500, json: { error: 'Synthetic failure.', code: 'SYNTHETIC' } });
    if (mode.courses === 'private') return route.fulfill({ json: snapshot([course('secretplan-a', 'Secretplan course A', [section('p1', 'Part', ['p-doc-1'])]), course('secretplan-b', 'Secretplan course B', [section('q1', 'Part', ['q-doc-1'])])]) });
    return route.fulfill({ json: snapshot(mode.courses === 'empty' ? [] : COURSES) });
  });
  await page.route(/\/api\/plans\/(%40|@)learning$/, async route => {
    if (mode.now === 'real') return route.continue();
    const response = await route.fetch();
    const body = await response.json() as { now: Record<string, unknown> | null; plan: { now: unknown } };
    if (mode.now === 'none') { body.now = null; body.plan.now = null; } else if (body.now && mode.now === 'note') { body.now.link = null; body.now.taskState = 'in-progress'; body.now.note = NOTE; if (body.plan.now) (body.plan.now as Record<string, unknown>).link = null; } else if (body.now && mode.now === 'private-link') body.now.link = 'Secretplan-link-with-no-path'; else if (body.now) body.now.taskState = 'in-progress';
    return route.fulfill({ response, json: body });
  });
  return { context, page };
}
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const boxes = (page: Page, selector: string) => page.evaluate(sel => [...document.querySelectorAll(sel)].map(el => { const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; }), selector);
const frame = async (page: Page) => ({ tabs: await boxes(page, '.ap__tab'), title: await boxes(page, '.ap__title'), bar: await boxes(page, '.ap__bar'), tree: await boxes(page, '.ap__tree') });
const SIZES = [[1291, 1133], [1440, 900], [390, 844]] as const;

try {
  for (const [width, height] of SIZES) for (const theme of ['light', 'dark'] as const) {
    const { context, page } = await open(width, height, theme);
    await page.goto(`${bench.base}/apprendre/progres`);
    await page.locator('.ap__tab.is-current').waitFor();
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(out, `learn-overview-${width}-${theme}.png`) });
    if (width === 1291 && theme === 'light') console.error('TABROW 1291 ' + JSON.stringify({ tabs: await boxes(page, '.ap__tab'), pill: await boxes(page, '.ap__tabs'), style: await page.evaluate(() => ({ margin: getComputedStyle(document.querySelector('.ap__tabs')!).marginLeft, padding: getComputedStyle(document.querySelector('.ap__tab')!).paddingLeft })) }));
    await context.close();
  }
  // The NOW as the real plan holds it: no link, a note with two addresses. Overview « Now » block and Courses tab, 1291 and 390, light.
  for (const [width, height] of [[1291, 1133], [390, 844]] as const) {
    const { context, page } = await open(width, height, 'light', 'en', { courses: 'ok', now: 'note' });
    await page.goto(`${bench.base}/apprendre/progres`);
    await page.locator('.pl-now').first().waitFor();
    await page.waitForTimeout(600);
    await page.locator('.pl-now').first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `overview-now-${width}-light.png`) });
    await page.goto(`${bench.base}/apprendre/cours`);
    await page.locator('.ac__row').first().waitFor();
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(out, `courses-note-${width}-light.png`) });
    await context.close();
  }
  if (!before) {
    const { context, page } = await open(1291, 1133, 'light');
    await page.goto(`${bench.base}/apprendre/progres`);
    await page.locator('.ap__tab.is-current').waitFor();
    await page.waitForTimeout(600);
    eq(await page.locator('.ap__tab').allInnerTexts(), ['Overview', 'Courses', 'Mock rounds', 'Topics'], 'the tab row: Overview, Courses, Mock rounds, Topics');
    const overviewBefore = await frame(page);

    await page.locator('.ap__tab', { hasText: 'Courses' }).click();
    await page.locator('.ac__row').first().waitFor();
    eq(new URL(page.url()).pathname, '/apprendre/cours', 'the tab has its own address');
    eq(await page.locator('.ap__tab.is-current').innerText(), 'Courses', 'the tab is current');
    eq(await frame(page), overviewBefore, 'the tab row, the title and the left column do not move between Overview and Courses');
    eq(await page.locator('.apage__title').innerText(), 'Courses', 'the serif title, as on Mock rounds');
    eq(await page.locator('.apage__lead').innerText(), '5 courses. Progress per course: not measured.', 'the count line');
    eq(await page.locator('.ac h2').allInnerTexts(), ['Continue'], 'one small heading: Continue; no second heading');
    eq(await page.locator('.ac__now-text').innerText(), 'Read synthetic lecture 3: Inside a block', 'Continue: his current step');
    eq(await page.locator('.ac__now-meta').innerText(), 'You · 25 min · one page', 'its meta line');
    eq(await page.locator('.ac__resume').innerText(), 'Open', 'a step not started opens');
    eq(await page.locator('.ac__resume').getAttribute('href'), '/artifacts/course-step-page', 'to its page');
    const rows = page.locator('.ac__row');
    eq(await rows.count(), 5, 'one row per course');
    eq(await rows.locator('.ac__title').allInnerTexts(), ['Follow the synthetic course A (2026)', 'Synthetic serving course', 'Synthetic one-section course', 'Synthetic course without documents', 'Synthetic course with a next page, no course view'], 'titles in order');
    eq(await rows.locator('.ac__sub').allInnerTexts(), ['3 sections · next: Lecture 2: Inside a block', '2 sections', '1 section · next: Only section', '1 section', '2 sections · next: 2 · The cluster'], 'sections; the next section only when proven');
    eq(await rows.locator('a').count(), 4, 'a row opens when it has a course view or a proven next page; the course with neither is plain');
    eq(await rows.nth(4).locator('a').getAttribute('href'), '/apprendre/sources/e-doc-1', 'no course view: the row opens the page of its next section');
    eq(await page.locator('.ac [role=progressbar], .ac progress, .ac__bar').count(), 0, 'no progress bar');
    ok(!/\d\s?%/.test(await page.locator('.ac').innerText()), 'no percentage');
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, 'courses-1291-light-check.png') });

    // Continue opens in place; a course opens in the course view in place; /cours still lands there.
    await page.locator('.ac__resume').click();
    await page.waitForURL(/\/artifacts\/course-step-page/);
    eq(context.pages().length, 1, 'Continue opens in place: no new tab');
    await page.goBack();
    await page.locator('.ac__row').first().waitFor();
    await rows.first().locator('a').click();
    await page.waitForURL(/\/apprendre\/sources\/course-synthetic-a/);
    await page.locator('.apage__title').waitFor();
    eq(await page.locator('.apage__title').innerText(), 'Follow the synthetic course A (2026)', 'the course opens in the course view');
    eq(context.pages().length, 1, 'in place');
    await page.goto(`${bench.base}/cours/course-synthetic-a`);
    await page.waitForURL(/\/apprendre\/sources\/course-synthetic-a/);
    eq(await page.locator('.apage__title').innerText(), 'Follow the synthetic course A (2026)', '/cours/<course> still lands on the course');

    // A reload on the address opens the tab; the Overview is unchanged by the visit.
    await page.goto(`${bench.base}/apprendre/cours`);
    await page.locator('.ac__row').first().waitFor();
    eq(await page.locator('.ap__tab.is-current').innerText(), 'Courses', 'a reload keeps the tab');
    await page.locator('.ap__tab', { hasText: 'Overview' }).click();
    await page.waitForURL(/\/apprendre\/progres/);
    await page.waitForTimeout(600);
    eq(await frame(page), overviewBefore, 'the Overview is stable after a visit');
    await context.close();

    // Widths, themes: captures, no sideways scroll, text at least 14 px, targets at least 44 px.
    for (const [width, height] of SIZES) for (const theme of ['light', 'dark'] as const) {
      const { context: c, page: p } = await open(width, height, theme);
      await p.goto(`${bench.base}/apprendre/cours`);
      await p.locator('.ac__row').first().waitFor();
      await p.waitForTimeout(500);
      const tag = `${width}-${theme}`;
      await p.screenshot({ path: join(out, `courses-${tag}.png`) });
      ok(!(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.view--scroll, .ap__main')].some(el => el.scrollWidth > el.clientWidth + 1))), `${tag}: no sideways scroll`);
      eq(await p.evaluate(() => [...document.querySelectorAll('.ac *')].filter(el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(el).fontSize) < 14).length), 0, `${tag}: no text under 14 px`);
      if (width === 390) ok(await p.evaluate(() => [...document.querySelectorAll('.ap__tab')].every(el => { const b = el.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; })), '390: all four tabs are inside the window');
      for (const sel of ['.ac__resume', '.ac__link']) ok((await p.locator(sel).first().boundingBox())!.height >= 44, `${tag}: ${sel} is at least 44 px tall`);
      await c.close();
    }
    // The four tabs fit at every width from 390 to 1440, with the sidebar open and folded (it is a bar of icons at 860 px and below).
    {
      const fits = (p: Page) => p.evaluate(() => {
        const bar = document.querySelector('.ap__bar')!.getBoundingClientRect(), tabs = document.querySelector('.ap__tabs') as HTMLElement;
        const rects = [...document.querySelectorAll('.ap__tab')].map(el => el.getBoundingClientRect());
        return { ok: rects.length === 4 && rects.every(b => b.left >= 0 && b.right <= innerWidth && b.right <= bar.right + 0.5) && tabs.scrollWidth <= tabs.clientWidth + 1,
          rights: rects.map(b => Math.round(b.right)), bar: Math.round(bar.right), width: innerWidth };
      });
      for (const width of [390, 480, 600, 700, 800, 860, 866, 900, 940, 1000, 1100, 1200, 1291, 1440]) {
        const { context: c, page: p } = await open(width, 900, 'light');
        await p.goto(`${bench.base}/apprendre/cours`);
        await p.locator('.ac__row').first().waitFor();
        await p.waitForTimeout(300);
        const open_ = await fits(p);
        if ([860, 900, 940, 1000].includes(width)) console.error(`TABFIT ${width} open ${JSON.stringify(open_)}`);
        ok(open_.ok, `${width} px, sidebar open: all four tabs inside the window (${JSON.stringify(open_)})`);
        if (width > 860) {
          await p.locator('.sidebar__fold').first().click();
          await p.waitForTimeout(400);
          const folded = await fits(p);
          ok(folded.ok, `${width} px, sidebar folded: all four tabs inside the window (${JSON.stringify(folded)})`);
        }
        await c.close();
      }
    }

    {
      const { context: c, page: p } = await open(1291, 1133, 'light', 'en', { courses: 'ok', now: 'in-progress' });
      await p.goto(`${bench.base}/apprendre/cours`);
      await p.locator('.ac__row').first().waitFor();
      eq(await p.locator('.ac__resume').innerText(), 'Resume', 'a step in progress says Resume');
      ok((await p.locator('.ac__now-meta').innerText()).startsWith('In progress · '), 'and says In progress');
      await c.close();
    }

    // A NOW with no link and a note that holds two addresses: links with host labels, no raw address, no button.
    {
      const { context: c, page: p } = await open(1291, 1133, 'light', 'en', { courses: 'ok', now: 'note' });
      for (const [url, where] of [['/apprendre/cours', '.ac__now-meta'], ['/apprendre/progres', '.pl-now__meta']] as const) {
        await p.goto(`${bench.base}${url}`);
        await p.locator(where).first().waitFor();
        const meta = p.locator(where).first();
        const anchors = meta.locator('a.note-link');
        eq(await anchors.allInnerTexts(), ['youtube.com', 'cs336.stanford.edu'], `${url}: two links shown as host names`);
        eq(await anchors.evaluateAll(list => list.map(a => a.getAttribute('href'))), ['https://www.youtube.com/watch?v=abc123', 'https://cs336.stanford.edu/lectures/?trace=lecture_12'], `${url}: the address without its trailing dot or bracket`);
        eq(await anchors.evaluateAll(list => list.map(a => [a.getAttribute('target'), a.getAttribute('rel')])), [['_blank', 'noopener noreferrer'], ['_blank', 'noopener noreferrer']], `${url}: a new tab, noopener noreferrer`);
        const text = await meta.innerText();
        ok(!/https?:\/\//.test(text), `${url}: no raw address text`);
        ok(text.includes('Vidéo :') && text.includes('Support :') && text.includes('javascript:alert(1)'), `${url}: the words around stay as written; javascript: stays text`);
        eq(await meta.locator('a').count(), 2, `${url}: javascript: is not a link`);
      }
      await p.goto(`${bench.base}/apprendre/cours`);
      await p.locator('.ac__now').waitFor();
      eq(await p.locator('.ac__resume').count(), 0, 'no link on the NOW: no button');
      await c.close();
    }
    // Private words: a masked link is no button; two masked courses do not collide.
    {
      const { context: c, page: p } = await open(1291, 1133, 'light', 'en', { courses: 'private', now: 'private-link' });
      await p.goto(`${bench.base}/apprendre/cours`);
      await p.locator('.ac__row').first().waitFor();
      eq(await p.locator('.ac__now').count(), 1, 'masked link: the block stays');
      eq(await p.locator('.ac__resume').count(), 0, 'masked link: no button, no href made of a mask');
      eq(await p.locator('.ac__row').count(), 2, 'two masked courses, two rows');
      ok(!/Secretplan/.test(await p.locator('.ac').innerText()), 'no private word reaches the page');
      await c.close();
    }
    {
      // Rows that open show the chevron; keyboard focus shows a ring.
      const { context: c, page: p } = await open(1291, 1133, 'light');
      await p.goto(`${bench.base}/apprendre/cours`);
      await p.locator('.ac__row').first().waitFor();
      eq(await p.locator('.ac__row a .ac__chevron').count(), 4, 'a chevron on each row that opens');
      eq(await p.locator('.ac__link--plain .ac__chevron').count(), 0, 'none on a row with no course view');
      await p.locator('.ac__row a').first().focus();
      await p.keyboard.press('Tab'); await p.keyboard.press('Shift+Tab');
      ok(await p.locator('.ac__row a').first().evaluate(el => getComputedStyle(el).outlineStyle !== 'none' && parseFloat(getComputedStyle(el).outlineWidth) > 0), 'keyboard focus is visible');
      await c.close();
    }

    // No current step: no Continue block; the courses block takes the top.
    {
      const { context: c, page: p } = await open(1291, 1133, 'light', 'en', { courses: 'ok', now: 'none' });
      await p.goto(`${bench.base}/apprendre/cours`);
      await p.locator('.ac__row').first().waitFor();
      eq(await p.locator('.ac h2').count(), 0, 'no current step: no Continue block');
      eq(await frame(p), overviewBefore, 'and the frame is the same');
      await p.screenshot({ path: join(out, 'courses-no-step-1291-light.png') });
      await c.close();
    }

    // States: loading, empty, failed.
    {
      const { context: c, page: p } = await open(1291, 1133, 'light', 'en', { courses: 'slow', now: 'real' });
      await p.goto(`${bench.base}/apprendre/cours`);
      await p.locator('.apage__lead').waitFor();
      eq(await p.locator('.apage__lead').innerText(), 'Loading courses…', 'loading, the frame in place');
      const titleBox = await boxes(p, '.apage__title');
      eq(await frame(p), overviewBefore, 'loading: the frame did not move');
      await p.locator('.ac__row').first().waitFor();
      eq(await boxes(p, '.apage__title'), titleBox, 'the title did not move when the rows arrived');
      await c.close();
    }
    {
      const { context: c, page: p } = await open(1291, 1133, 'light', 'en', { courses: 'empty', now: 'none' });
      await p.goto(`${bench.base}/apprendre/cours`);
      await p.getByText('No course yet.').waitFor();
      eq(await p.locator('.apage__lead').innerText(), 'No course yet.', 'empty: the count line says so');
      eq(await p.locator('.ac h2, .ac__row').count(), 0, 'empty: nothing else');
      eq(await frame(p), overviewBefore, 'empty: the frame did not move');
      await p.screenshot({ path: join(out, 'courses-empty-1291-light.png') });
      await c.close();
    }
    {
      const { context: c, page: p } = await open(1291, 1133, 'light', 'en', { courses: 'fail', now: 'none' });
      await p.goto(`${bench.base}/apprendre/cours`);
      await p.getByText('Courses are unavailable.').waitFor();
      eq(await p.locator('.apage__title').innerText(), 'Courses', 'failed: the title stays');
      eq(await p.locator('.ac button').innerText(), 'Try again', 'failed: Try again');
      eq(await frame(p), overviewBefore, 'failed: the frame did not move');
      await c.close();
    }
    errors.length = 0;

    // French.
    {
      const { context: c, page: p } = await open(1291, 1133, 'light', 'fr');
      await p.goto(`${bench.base}/apprendre/cours`);
      await p.locator('.ac__row').first().waitFor();
      eq(await p.locator('.ap__tab').allInnerTexts(), ['Aperçu', 'Cours', 'Tests blancs', 'Sujets'], 'French tab labels');
      eq(await p.locator('.apage__title').innerText(), 'Cours', 'French title');
      eq(await p.locator('.apage__lead').innerText(), '5 cours. Avancement par cours : non mesuré.', 'French count line');
      eq(await p.locator('.ac h2').allInnerTexts(), ['Continuer'], 'French block');
      eq(await p.locator('.ac__sub').first().innerText(), '3 sections · suite : Lecture 2: Inside a block', 'French row line');
      await c.close();
    }
    eq(errors.filter(e => !/status of 500|SYNTHETIC/.test(e)), [], 'zero client errors (the synthetic 500 of the failed state aside)');
  }
  console.log(`learn-courses-tab-526: ${checks} checks passed${before ? ' (before: captures only)' : ''}. Captures: ${out}`);
} finally {
  await browser.close();
  await bench.stop();
}
