import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { LibraryTopic, LibraryTreeView } from '../../shared/library';
import type { LearningSkill, LearningSnapshot } from '../../shared/personal';
import { LEARNING_PLAN } from '../../shared/project-plan';
import { addDays, parisDayOf } from '../../shared/work-board';
import { demoLearning } from '../../server/personal';

/*
 * #292 Learn opens on its main page; the first screen holds Goal, NOW, Waiting and Since yesterday beside the radar;
 * the rest sits in one fold; no Sources tab; one left bar on every Learn tab. Synthetic data only, shaped like the
 * real Learning record (8 axes, 57 topics, a goal with proof and skill lines, NOW with three "then" rows, two Tutor
 * rows since yesterday), with generic text of the same length.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/learn-main.ts --no-write -- --out <dir>
 * Captures 1440 light and dark, 900 and 390.
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/learn-main');
mkdirSync(out, { recursive: true });

/* ───────────── Synthetic learning, shaped like the real record ───────────── */
const axisIds = ['agents', 'design', 'systems', 'hardware', 'models', 'tuning', 'evals', 'code'] as const;
const axisNames: Record<string, string> = {
  agents: 'Synthetic harness and agents', design: 'Synthetic system design', systems: 'Synthetic ML systems: chips, parallelism and serving',
  hardware: 'Synthetic hardware and economics', models: 'Synthetic architectures and pre-training', tuning: 'Synthetic post-training',
  evals: 'Synthetic evals and failure analysis', code: 'Synthetic code and debugging',
};
const levels: Record<string, number[]> = { agents: [2, 1.5], design: [2], systems: [0.3], hardware: [], models: [1.5], tuning: [1], evals: [1], code: [1] };
const topicCounts: Record<string, number> = { agents: 6, design: 3, systems: 11, hardware: 21, models: 10, tuning: 5, evals: 1, code: 0 };
const base = demoLearning();
const source = base.sources[0];
const skills: LearningSkill[] = axisIds.flatMap(axis => levels[axis].map((level, i) => ({
  id: `${axis}:${i}`, label: `${axisNames[axis]} skill ${i + 1}`, category: 'core', level, assessment: 'estimated' as const, sourceId: source.id, evidenceIds: [], note: null,
})));
const learning: LearningSnapshot = { ...base, observedAt: new Date().toISOString(), skills };
const topics: LibraryTopic[] = axisIds.flatMap(axis => Array.from({ length: topicCounts[axis] }, (_, i) => ({
  id: `${axis}-${i}`, kind: 'topic' as const, title: `Synthetic topic ${i + 1} on ${axis}: a title long enough to wrap once`, axis, parent: null,
  homeArtifactId: null, homeKind: null, aliases: [], learning: i % 3 === 0 ? { since: parisDayOf(new Date()), goals: [], prerequisites: [] } : null,
} as LibraryTopic)));
const tree: LibraryTreeView = {
  revision: 'a'.repeat(64), aliases: {}, diagnostics: [],
  tree: {
    schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: parisDayOf(new Date()),
    axes: axisIds.map(id => ({ id, label: { en: axisNames[id], fr: axisNames[id] }, competences: levels[id].map((_, i) => `${id}:${i}`) })),
    topics,
  },
};

/* ───────────── The bench and the Learning record ───────────── */
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});
const store = bench.service.store;
const today = parisDayOf(new Date());
const project = store.workProjects.create('Synthetic health project', 'Synthetic notes body.');
const health = store.plans.apply(project.id, {
  goal: { text: 'Synthetic benchmark on 3 local models.', proof: 'One table.', due: addDays(today, 4), source: 'Coach' },
  now: { text: 'Predict the synthetic 1.5 4B score and its weakest theme', who: 'You', minutes: 5, note: 'before any run, one sentence of reason each' },
  trains: [{ via: 'Rubric grading', kind: 'skill', ref: 'evals:0', label: 'Evals' }, { via: 'Fine-tuning', kind: 'skill', ref: 'tuning:0', label: 'Fine-tuning' }, { via: 'Agent loop', kind: 'skill', ref: 'agents:0', label: 'Agent loop' }],
}, 0, 'coach');
store.plans.apply(LEARNING_PLAN, {
  goal: {
    text: 'First unaided synthetic attempt, then a variant 24 h later.',
    proof: 'Your dated run protocol and score prediction before any run (Mon 16 Nov), then an unseen variant (Thu 19 Nov).',
    due: addDays(today, 3), source: 'Tutor, 16 Nov', skill: 'Evals, level 1 today. The level moves only after the Tutor\'s traced evaluation.',
  },
  now: { text: health.now!.text, who: 'You', minutes: 5, sameAs: project.id, then: [
    { when: '9:00–10:00', text: 'Prediction and run protocol' }, { when: '20 min', text: 'Compute one rubric score by hand' }, { when: 'Today', text: 'No lecture · No reviews due' },
  ] },
  milestones: [0, 1, 2, 3, 4].map(day => ({ id: `d${day}`, date: addDays(today, day), text: `Synthetic day ${day + 1}`, state: 'planned' as const, ...(day === 3 ? { goal: true } : {}) })),
  courses: [{ id: 'course', code: 'SYN 1', title: 'Synthetic course', state: 'Planned · this week', ref: 'https://example.com/course' }],
  resources: [{ id: 'plan', kind: 'url', ref: 'https://example.com/plan', title: 'Synthetic plan page', sub: 'Tutor' }],
}, 0, 'tutor');
store.plans.log(LEARNING_PLAN, { who: 'Tutor', actor: 'tutor', text: 'The three synthetic mornings rebased on the bench (v2)', result: '16–18 Nov planned' });
store.plans.log(LEARNING_PLAN, { who: 'Tutor', actor: 'tutor', text: 'Synthetic courses chosen beside the first one', result: '4 courses, in order' });

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; };

async function open(width: number, theme: 'light' | 'dark') {
  bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, locale: 'en-US' });
  await context.addInitScript(value => { localStorage.setItem('master-board.theme', value); localStorage.setItem('master-board.locale', 'en'); }, theme);
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/learning', route => route.fulfill({ json: learning }));
  await page.route('**/api/library/tree', route => route.fulfill({ json: tree }));
  return { context, page, errors };
}

/** The left bar: its box and its rows, as he sees them. */
const bar = (page: Page) => page.evaluate(() => {
  const tree = document.querySelector('#ap-tree')!.getBoundingClientRect();
  const rows = [...document.querySelectorAll('#ap-tree .ctree__text')].slice(0, 3).map(row => {
    const box = row.getBoundingClientRect(), style = getComputedStyle(row);
    return { text: row.textContent, x: Math.round(box.x), height: Math.round(box.height), size: style.fontSize, weight: style.fontWeight };
  });
  return { x: Math.round(tree.x), width: Math.round(tree.width), rows };
});
const tabs = (page: Page) => page.locator('.ap__tab').allTextContents();
async function settle(page: Page) { await page.waitForTimeout(400); }

try {
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 900], ['light', 390]] as const) {
    const { context, page, errors } = await open(width, theme);
    const tag = `${width}-${theme}`;

    /* 1. Learn lands on the main page, named Overview, with no Sources tab. */
    await page.goto(`${bench.base}/learn`);
    await page.waitForURL(url => url.pathname === '/apprendre/progres');
    await page.locator('.pl-band [data-plan-section="since"]').waitFor();
    await settle(page);
    eq(await tabs(page), ['Overview', 'Topics'], `${tag}: the tabs are Overview and Topics, no Sources`);
    eq(await page.locator('.ap__tab.is-current').textContent(), 'Overview', `${tag}: Learn opens on the main page`);
    await page.screenshot({ path: join(out, `learn-${tag}.png`) });
    const first = await bar(page);

    /* 2. The first screen: the radar, Goal, NOW, Waiting and Since yesterday, whole. Everything else is in one closed fold. */
    if (width === 1440) {
      for (const section of ['goal', 'now', 'waiting', 'since']) {
        const box = (await page.locator(`.pl-band [data-plan-section="${section}"]`).boundingBox())!;
        ok(box.y >= 0 && box.y + box.height <= 900, `${tag}: ${section} is whole on the first screen (${Math.round(box.y)}–${Math.round(box.y + box.height)})`);
      }
      const radar = (await page.locator('.pl-band .pradar__box').boundingBox())!;
      ok(radar.y + radar.height <= 900, `${tag}: the radar is on the first screen`);
    }
    ok(await page.locator('.lov-more').evaluate(fold => !(fold as HTMLDetailsElement).open), `${tag}: the fold starts closed`);
    for (const [selector, label] of [['[data-plan-section="plan"]', 'Plan'], ['[data-plan-section="resources"]', 'Resources'], ['#lov-improve', 'Improve next'],
      ['#lov-week', 'This week'], ['#lov-library', 'the library'], ['.lov-src', 'where the numbers come from'], ['#learn-topics', 'Topics you are learning'],
      ['#learn-activity', 'Recent changes'], ['#learn-skills', 'Skills'], ['#learn-daily', 'Daily attempts'], ['.pl-trained', 'Skills your projects train']] as const) {
      eq(await page.locator(`.lov-more ${selector}`).count(), 1, `${tag}: ${label} is in the fold`);
    }
    eq(await page.locator('.lov [data-plan-section]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-plan-section'))),
      ['goal', 'now', 'waiting', 'since', 'plan', 'resources'], `${tag}: the six sections keep their order`);
    const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.pl-band__side *, .lov__lede, .lov-more__summary *')]
      .filter(el => el.checkVisibility() && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(el).fontSize) < 14).map(el => el.className).slice(0, 4));
    eq(small, [], `${tag}: no text under 14 px on the first screen`);

    /* 3. The fold opens in place: its summary does not move. */
    const summary = page.locator('.lov-more__summary');
    await summary.scrollIntoViewIfNeeded();
    const before = (await summary.boundingBox())!;
    await summary.click();
    await settle(page);
    const after = (await summary.boundingBox())!;
    ok(Math.abs(before.y - after.y) < 2, `${tag}: opening the fold does not move it`);
    ok(await page.locator('.lov-more #learn-skills').isVisible(), `${tag}: the fold shows the rest`);
    await page.screenshot({ path: join(out, `learn-more-${tag}.png`) });
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.view--scroll')].some(el => el.scrollWidth > el.clientWidth + 1));
    ok(!sideways, `${tag}: no sideways scroll`);

    /* 4. An axis or a skill asked for opens the fold by itself. */
    await page.goto(`${bench.base}/apprendre/progres?axe=systems`);
    await page.locator('#learn-axis-systems.is-open').waitFor();
    ok(await page.locator('.lov-more').evaluate(fold => (fold as HTMLDetailsElement).open), `${tag}: an axis link opens the fold`);
    ok(await page.locator('#learn-axis-systems').isVisible(), `${tag}: the axis is shown`);
    await page.goto(`${bench.base}/apprendre/progres/${encodeURIComponent('evals:0')}`);
    await page.locator('.lov-more[open]').waitFor();
    ok(await page.locator('.lov-more [aria-labelledby="learn-skills"]').isVisible(), `${tag}: a skill address opens the fold`);
    if (width === 1440 && theme === 'light') {
      await page.goto(`${bench.base}/apprendre/progres`);
      await page.locator('.pl-band .pradar__badge').first().waitFor();
      await page.locator('.pl-band .pradar__badge').nth(2).click();
      await page.locator('.lov-more[open]').waitFor();
      ok(await page.locator('.paxis.is-open').count() === 1, 'a click on the radar opens its axis in the fold');
    }

    /* 5. The same left bar on every Learn tab: the topic tree, same box, same rows. */
    await page.goto(`${bench.base}/apprendre/savoir`);
    await page.locator('.atopics__link').first().waitFor();
    await settle(page);
    const topicsBar = await bar(page);
    eq(topicsBar, first, `${tag}: the left bar is the same on Overview and Topics (${JSON.stringify(first)})`);
    ok(first.rows[0]?.text?.startsWith('1. Synthetic harness and agents'), `${tag}: the left bar is the topic tree`);
    await page.screenshot({ path: join(out, `topics-${tag}.png`) });
    await page.goto(`${bench.base}/apprendre/savoir/systems-0`);
    await page.locator('.ap__main h1').first().waitFor();
    await settle(page);
    eq((await bar(page)).width, first.width, `${tag}: a topic page keeps the left bar width`);
    eq((await bar(page)).x, first.x, `${tag}: a topic page keeps the left bar place`);
    // The tab bar moves between tabs without moving the left bar.
    if (width > 860) {
      await page.goto(`${bench.base}/apprendre/progres`);
      await page.locator('.pl-band [data-plan-section="since"]').waitFor();
      await page.locator('.ap__tab', { hasText: 'Topics' }).click();
      await page.waitForURL(url => url.pathname === '/apprendre/savoir');
      await settle(page);
      eq(await bar(page), first, `${tag}: switching tabs keeps the left bar`);
    }

    /* 6. The old Sources tab opens the Library. */
    await page.goto(`${bench.base}/apprendre/sources`);
    await page.waitForURL(url => url.pathname === '/bibliotheque');
    ok(true, `${tag}: /apprendre/sources opens the Library`);
    if (width === 1440 && theme === 'light') await page.screenshot({ path: join(out, `sources-redirect-${tag}.png`) });

    eq(errors, [], `${tag}: no JavaScript errors`);
    await context.close();
  }

  /* 7. Waiting with a card: the four sections still start on the first screen. */
  const parent = randomUUID();
  const card = bench.service.attention.ask({ sessionId: `claude:${parent}`, parent, toolUseId: 'toolu_synthetic_learn', attribution: 'confirmed-transcript' }, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic: keep the variant on Thursday?', ask: 'Keep the unseen variant on Thursday?',
    options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'Move it' }], accepts: { text: true } } });
  store.plans.apply(LEARNING_PLAN, { cards: [card.id] }, store.plans.get(LEARNING_PLAN).revision, 'tutor');
  const { context, page, errors } = await open(1440, 'light');
  await page.goto(`${bench.base}/learn`);
  await page.locator(`.pl-band [data-card-id="${card.id}"]`).waitFor();
  await settle(page);
  for (const section of ['goal', 'now', 'waiting', 'since']) {
    const heading = (await page.locator(`.pl-band [data-plan-section="${section}"] .pl-sec__h`).boundingBox())!;
    ok(heading.y + heading.height <= 900, `with a waiting card: ${section} starts on the first screen (${Math.round(heading.y)})`);
  }
  await page.screenshot({ path: join(out, 'learn-waiting-1440-light.png') });
  eq(errors, [], 'with a waiting card: no JavaScript errors');
  await context.close();
  console.error(`learn main page: ${checks} checks passed; captures in ${out}`);
} finally { await browser.close(); await bench.stop(); }
