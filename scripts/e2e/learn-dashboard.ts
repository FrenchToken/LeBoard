import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { ArtifactAttempt, ArtifactSummary, CourseView } from '../../shared/artifacts';
import type { LibraryPathView, LibraryTopic, LibraryTreeView } from '../../shared/library';
import type { LearningSkill, LearningSnapshot } from '../../shared/personal';
import { demoLearning } from '../../server/personal';

/*
 * #264 Learn's Overview and Today's skills card, on a throwaway Board with synthetic data only.
 * Start it under the bench guard:
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/learn-dashboard.ts --no-write -- --out <dir>
 * Checks: /apprendre opens on the Overview (radar, 3 steps, the week, all on the first screen at 1440); its links open
 * the right pages; the "where these numbers come from" fold lists its sources; the Topics tab is unchanged; the Sources
 * tile opens the Library (#292: no Sources tab; the rest of the page sits in one "More" fold);
 * Today shows the skills card and its links; no sideways scroll at 390. Captures 1440 light and dark, and 390.
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || !process.env.MASTER_BOARD_NO_JOBS) throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
const shots = outAt > 0 ? resolve(process.argv[outAt + 1]) : resolve(import.meta.dirname, '../../.local/e2e/learn-dashboard');
mkdirSync(shots, { recursive: true });

/* ───────────── Synthetic data, dated around today so the week has content ───────────── */

const parisDay = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date(Date.now() + offset * 86_400_000));
const at = (offset: number, hour = 10) => `${parisDay(offset)}T${String(hour).padStart(2, '0')}:00:00+01:00`;

const axisIds = ['agents', 'design', 'systems', 'economics', 'models', 'tuning', 'evals', 'code'] as const;
const axisNames: Record<string, [string, string]> = {
  agents: ['Synthetic agents', 'Agents synthétiques'], design: ['Synthetic design', 'Conception synthétique'],
  systems: ['Synthetic systems: memory and speed', 'Systèmes synthétiques'], economics: ['Synthetic economics', 'Économie synthétique'],
  models: ['Synthetic models', 'Modèles synthétiques'], tuning: ['Synthetic tuning', 'Réglage synthétique'],
  evals: ['Synthetic evaluation', 'Évaluation synthétique'], code: ['Synthetic code', 'Code synthétique'],
};
const levels: Record<string, number[]> = { agents: [2, 2], design: [2], systems: [0, 1], economics: [], models: [1.5], tuning: [1, 2], evals: [1], code: [1] };
const base = demoLearning();
const source = base.sources[0];
const skills: LearningSkill[] = axisIds.flatMap(axis => levels[axis].map((level, i) => ({
  id: `${axis}:${i}`, label: `${axisNames[axis][0]} skill ${i + 1}`, category: 'core', level, assessment: 'estimated' as const, sourceId: source.id, evidenceIds: [], note: null,
})));
const learning: LearningSnapshot = {
  ...base, observedAt: new Date().toISOString(), skills,
  daily: [{ date: parisDay(-4), attempts: 2, independentAttempts: 1, skillIds: [] }],
};
const topic = (id: string, axis: string, home: string, learningTopic = false): LibraryTopic =>
  ({ id, kind: 'topic', title: `Topic ${id}`, axis, parent: null, homeArtifactId: home, homeKind: 'savoir', aliases: [], learning: learningTopic ? { since: parisDay(-10), goals: [], prerequisites: [] } : null });
const tree: LibraryTreeView = {
  revision: 'a'.repeat(64), aliases: { 'old-cache': 'cache' }, diagnostics: [],
  tree: {
    schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: parisDay(-20),
    axes: axisIds.map(id => ({ id, label: { en: axisNames[id][0], fr: axisNames[id][1] }, competences: levels[id].map((_, i) => `${id}:${i}`) })),
    topics: [
      topic('loop', 'agents', 'page-loop'),
      topic('matmul', 'systems', 'page-matmul', true),
      topic('cache', 'systems', 'page-cache', true),
      topic('pricing', 'economics', 'page-econ'),
      topic('rewards', 'tuning', 'page-tuning'),
      topic('roadmap', 'evals', 'page-tuning'),
    ],
  },
};
const summary = (id: string, title: string, readAt: string | null, questionCount: number, conceptIds: string[] = []): ArtifactSummary => ({
  id, title, kind: 'explanation', summary: `Synthetic page ${id}.`, revision: id.padEnd(64, '0').slice(0, 64), creator: null, links: [], courseId: 'synthetic-course',
  conceptIds, registeredAt: at(-30), externalUrl: null, stored: true, questionCount, readAt, pinned: false, position: null, warnings: [],
  courseIds: ['synthetic-course'], format: 'document', context: 'study',
});
const artifacts: ArtifactSummary[] = [
  summary('page-loop', 'The synthetic agent loop', at(-12), 3),
  summary('page-matmul', 'Counting synthetic multiplies', at(-1, 21), 6, ['matmul']),
  summary('page-cache', 'What a synthetic cache keeps', at(-9), 4, ['old-cache']),
  summary('page-econ', 'Synthetic cost per token', null, 5),
  summary('page-tuning', 'Synthetic tuning lecture', null, 11),
  summary('page-extra', 'A synthetic reading', at(0, 9), 2, ['cache']),
];
const attempt = (id: string, artifactId: string, questionId: string, createdAt: string): ArtifactAttempt =>
  ({ id, artifactId, revision: 'r', questionId, taskId: 't', text: 'synthetic', assistance: 'unknown', createdAt, reviews: [], recorded: null });
const course: CourseView = {
  schema: 'master-board.course/1', id: 'synthetic-course', title: 'A synthetic course', goal: 'Synthetic.', summary: 'Synthetic.',
  concepts: [], sections: [], artifactIds: artifacts.map(item => item.id), consolidation: null,
  revision: 'c'.repeat(64), source: 'synthetic', warnings: [], artifacts, next: [],
  attempts: [attempt('a1', 'page-matmul', 'q1', at(-2, 20)), attempt('a2', 'page-loop', 'q1', at(-12))],
};
const pathView: LibraryPathView = {
  revision: 'p'.repeat(64), diagnostics: [], done: [],
  path: { schema: 'board.path/1', id: 'synthetic-path', title: 'Follow a synthetic course', steps: [], next: null },
};

/* ───────────── The bench ───────────── */

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(join(resolve(import.meta.dirname, '../..'), process.env.CHAT_BENCH_DIST!));
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; };

async function open(width: number, theme: 'light' | 'dark') {
  bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, locale: 'en-US' });
  await context.addInitScript(value => { localStorage.setItem('master-board.theme', value); localStorage.setItem('master-board.locale', 'en'); }, theme);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.hostname === '127.0.0.1' ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/learning', route => route.fulfill({ json: learning }));
  await page.route('**/api/library/tree', route => route.fulfill({ json: tree }));
  await page.route('**/api/artifacts', route => route.fulfill({ json: { artifacts } }));
  await page.route('**/api/courses', route => route.fulfill({ json: { courses: [course], problems: [], evening: { hour: 23, minute: 0, timezone: 'Europe/Paris', enabled: false, lastRun: null } } }));
  await page.route('**/api/library/paths', route => route.fulfill({ json: { paths: [{ id: 'synthetic-path', title: pathView.path.title, revision: pathView.revision, next: null }] } }));
  await page.route('**/api/library/paths/synthetic-path', route => route.fulfill({ json: pathView }));
  return { context, page, errors };
}

async function noSidewaysScroll(page: Page, label: string) {
  const widths = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth,
    ...[...document.querySelectorAll('.view--scroll')].map(element => element.scrollWidth - element.clientWidth)]);
  ok(widths[0] <= widths[1] && widths.slice(2).every(extra => extra <= 1), `${label}: no sideways scroll (${widths.join(', ')})`);
}

try {
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    if (theme === 'dark' && width === 390) continue;
    const { context, page, errors } = await open(width, theme);
    const tag = `${width}-${theme}`;

    /* Learn opens on the Overview. */
    await page.goto(`${bench.base}/apprendre`);
    await page.locator('.lov-imp__row').nth(2).waitFor();
    await page.locator('.lov-step').first().waitFor();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, `learn-${tag}.png`) });
    eq(new URL(page.url()).pathname, '/apprendre/progres', 'Learn still opens on its main page');
    eq(await page.locator('.ap__tab').allTextContents(), ['Overview', 'Topics'], 'the tabs: Overview, then Topics; no Sources tab (#292)');
    eq(await page.locator('.lov-imp__row').count(), 3, 'three areas to improve');
    eq(await page.locator('.lov-imp__row').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.axis)), ['systems', 'evals', 'code'],
      'the lowest areas, equal values in the radar order');
    ok((await page.locator('.lov__lede').textContent())?.includes('all estimated'), 'the main sentence says the levels are estimated');
    ok(await page.locator('.lov .pradar__area.is-estimated').count() === 1, 'an all-estimated radar is dashed');
    ok(await page.locator('.lov .pradar__dot.is-estimated').count() >= 6, 'estimated points are hollow');
    eq(await page.locator('.lov-day').count(), 7, 'the week has seven days');
    const week = await page.locator('.lov-week__totals').textContent();
    ok(week?.includes('2 pages read') && week.includes('1 question answered') && week.includes('2 attempts') && week.includes('2 concepts touched'), `the week totals: ${week}`);
    // The first step: answer the read page of a learning topic with no answer yet.
    const firstStep = page.locator('.lov-imp__row').first().locator('.lov-step');
    ok((await firstStep.textContent())?.includes('Answer 4 questions'), 'step 1 answers the questions of a read page');
    eq(await firstStep.locator('.lov-step__go').getAttribute('href'), '/bibliotheque/page-cache', 'the Answer button opens that page');
    ok((await page.locator('.lov-imp__row').nth(1).textContent())?.includes('Synthetic tuning lecture'), 'step 2 reads an unopened page');
    ok((await page.locator('.lov-imp__row').nth(2).textContent())?.includes('No topic on this area yet'), 'an area with no topic says so');
    if (width === 1440) {
      // Everything the owner came for is on the first screen.
      for (const [selector, label] of [['.lov .pradar__box', 'the radar'], ['.lov-imp__row:nth-child(3)', 'the third step'], ['#lov-week', 'the week']] as const) {
        const box = await page.locator(selector).first().boundingBox();
        ok(box && box.y < 900, `${label} starts on the first screen at 1440 (y=${box?.y})`);
      }
    }
    await noSidewaysScroll(page, `learn ${tag}`);

    // The fold lists each number's source and date. It sits in the page's "More" fold (#292).
    await page.locator('.lov-more__summary').click();
    await page.locator('.lov-src summary').click();
    const rows = await page.locator('.lov-src__table tbody tr').count();
    const fold = await page.locator('.lov-src').textContent();
    eq(rows, 8, 'eight numbers explained');
    for (const api of ['/api/learning', '/api/library/tree', '/api/artifacts', '/api/courses']) ok(fold?.includes(api), `the fold names ${api}`);
    await page.locator('.lov-src').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, `learn-fold-${tag}.png`) });
    // The rest of Progress stays below: topics being learned, recent changes, skills by area.
    ok(await page.locator('#learn-topics').count() === 1, 'Topics you are learning stays');
    ok(await page.locator('#learn-activity').count() === 1, 'Recent changes stays');
    ok(await page.locator('.paxis__name').count() === 8, 'the axis list stays below');
    ok(await page.locator('.pradar__box').count() === 1, 'one radar on the page, not two');

    if (width === 1440 && theme === 'light') {
      // A click on an area name opens its list on the same page.
      await page.locator('.lov-imp__name').first().click();
      await page.waitForURL(/\/apprendre\/progres\?axe=systems/);
      ok(await page.locator('#learn-axis-systems.is-open').count() === 1, 'the area link opens its skills');
      // The library tiles open Topics and the Library (#292), from the "More" fold.
      await page.goto(`${bench.base}/apprendre/progres`);
      await page.locator('.lov-more__summary').click();
      await page.locator('.lov-lib__tile').first().click();
      await page.waitForURL(/\/apprendre\/savoir$/);
      ok(await page.locator('.ap__tree').textContent().then(text => text?.includes('Synthetic agents')), 'Topics keeps its axis tree on the left');
      ok(await page.locator('.atopics__link').count() === 6, 'Topics lists the topics as before');
      await page.screenshot({ path: join(shots, `topics-${tag}.png`) });
      await page.goto(`${bench.base}/apprendre/progres`);
      await page.locator('.lov-more__summary').click();
      await page.locator('.lov-lib__tile').nth(2).click();
      await page.waitForURL(/\/bibliotheque$/);
      ok(await page.locator('.ap__tab').count() === 0, 'the Sources tile opens the Library, where the sources are (#292)');
      await page.screenshot({ path: join(shots, `sources-${tag}.png`) });
      await page.goto(`${bench.base}/apprendre/progres`);
      await page.locator('.lov-more__summary').click();
      await page.locator('.lov-lib__path').first().click();
      await page.waitForURL(/\/apprendre\/savoir\?path=synthetic-path$/);
      // A step's title opens its topic page; its button opens the page to read.
      await page.goto(`${bench.base}/apprendre/progres`);
      await page.locator('.lov-step__title').first().click();
      await page.waitForURL(/\/apprendre\/savoir\/cache$/);
      await page.goto(`${bench.base}/apprendre/progres`);
      await page.locator('.lov-imp__row').nth(1).locator('.lov-step__go').click();
      await page.waitForURL(/\/bibliotheque\/page-tuning/);
      checks += 6;
    }

    /* Today: the skills card under Tonight's review. */
    await page.goto(`${bench.base}/`);
    await page.locator('.lskills').waitFor();
    await page.waitForTimeout(300);
    const card = page.locator('.lskills');
    ok((await card.textContent())?.includes('Skills · all estimated'), 'the card says the levels are estimated');
    ok((await card.locator('.lskills__line').textContent())?.includes('Lowest: Synthetic systems 0.5 · Synthetic evaluation 1.0 · Synthetic code 1.0'), 'the card names the lowest areas');
    eq(await card.locator('.lskills__open').getAttribute('href'), '/apprendre/progres', 'Open Learn opens the Overview');
    eq(await card.locator('.lov-step__go').getAttribute('href'), '/bibliotheque/page-cache', 'the card shows the same next step as Learn');
    ok(await card.locator('.pradar__box--mini svg').count() === 1, 'a mini radar');
    await noSidewaysScroll(page, `today ${tag}`);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, `today-${tag}.png`) });
    if (width === 1440 && theme === 'light') {
      await card.locator('.lskills__open').click();
      await page.waitForURL(/\/apprendre\/progres$/);
      await page.locator('.lov').waitFor();
      checks++;
    }
    eq(errors, [], `${tag}: no JavaScript errors`);
    await context.close();
  }
  console.error(`learn dashboard: ${checks} checks passed; captures in ${shots}`);
} finally { await browser.close(); await bench.stop(); }
