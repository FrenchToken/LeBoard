import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
import type { LibraryTopic, LibraryTreeView } from '../../shared/library';
import type { LearningSkill, LearningSnapshot } from '../../shared/personal';
import { LEARNING_PLAN } from '../../shared/project-plan';
import { addDays, parisDayOf } from '../../shared/work-board';
import { demoLearning } from '../../server/personal';

/*
 * #460 « Tes principes »: Learn opens with his standing principles, in large type, read from the native document
 * `user-profile`. Synthetic data only: the Learning record of learn-main.ts and a synthetic profile with two principles
 * of the real lengths (titles of 43 and 13 characters, first sentences of 113 and 131), never his text.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/learn-principles-460.ts --no-write -- --out <dir> [--before]
 * --before only captures (for the base commit, which has no block). Captures 1440 and 900, light and dark.
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/learn-principles-460');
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

async function open(width: number, theme: 'light' | 'dark', lang: 'en' | 'fr' = 'en') {
  bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, locale: lang === 'fr' ? 'fr-FR' : 'en-US' });
  await context.addInitScript(value => { localStorage.setItem('master-board.theme', value.theme); localStorage.setItem('master-board.locale', value.lang); }, { theme, lang });
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/learning', route => route.fulfill({ json: learning }));
  await page.route('**/api/library/tree', route => route.fulfill({ json: tree }));
  return { context, page, errors };
}


const before = process.argv.includes('--before');
const author = { provider: 'claude' as const, sessionId: 'aaaaaaaa-1111-4111-8111-111111111111' };
const sentence = (words: string, length: number) => (words.repeat(Math.ceil(length / words.length))).slice(0, length - 1).replace(/\s+\S*$/, '') + '.';
const profile = {
  schema: 'master-board.document/1', lang: 'fr', lead: 'Synthetic profile used by the bench.',
  blocks: [
    { type: 'heading', id: 'principe-1', level: 2, text: 'Synthetic principle: sail fast and learn too' },
    { type: 'text', id: 'principe-1-regle', markdown: `${sentence('Synthetic first sentence of the first principle, ', 113)} Second synthetic sentence, not shown.\n\n| a | b |\n|---|---|\n| 1 | 2 |` },
    { type: 'heading', id: 'principe-1-agents', level: 3, text: 'What agents do' },
    { type: 'text', id: 'principe-1-agents-regles', markdown: '- A synthetic rule for agents.' },
    { type: 'heading', id: 'rythme', level: 2, text: 'Synthetic tide' },
    { type: 'text', id: 'rythme-regle', markdown: `${sentence('Synthetic sentence of the second principle; ', 131)}\n\n- A synthetic list item.` },
  ],
};
const publishProfile = () => bench.service.nativeDocuments.handle({ action: 'publish', id: 'user-profile', title: 'Synthetic profile', project: 'none', document: profile }, author);

let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const settle = (page: import('playwright-core').Page) => page.waitForTimeout(500);

try {
  // The synthetic author stands for the Coach: his and the Coach's principles show plain; another agent's are proposals.
  bench.service.personalAgents.historicalRoleOf = (id: string) => (id === author.sessionId ? 'coach' : null);
  publishProfile();
  const measures: Record<string, unknown> = {};
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 900], ['dark', 900]] as const) {
    const { context, page, errors } = await open(width, theme);
    const tag = `${width}-${theme}`;
    await page.goto(`${bench.base}/apprendre/progres`);
    await page.locator('.pl-band [data-plan-section="since"]').waitFor();
    if (!before) await page.locator('.prof__title').first().waitFor();
    await settle(page);
    await page.screenshot({ path: join(out, `learn-${before ? 'before' : 'after'}-${tag}.png`) });
    const sections = await page.evaluate(() => Object.fromEntries(['goal', 'now', 'waiting', 'since'].map(section => {
      const box = document.querySelector(`.pl-band [data-plan-section="${section}"]`)!.getBoundingClientRect();
      return [section, [Math.round(box.top), Math.round(box.bottom)]];
    })));
    measures[tag] = sections;
    if (!before) {
      // 1. The block is the first thing in Learn's main column, with the two principles in large type.
      const block = await page.evaluate(() => {
        const main = document.querySelector('.ap__main')!, prof = document.querySelector('.prof')!;
        // Nothing visible in Learn's main column sits above the block (its own ancestors aside).
        const above = [...main.querySelectorAll<HTMLElement>('*')].filter(el => !el.contains(prof) && !prof.contains(el) && el.checkVisibility() && el.getBoundingClientRect().height > 0
          && el.getBoundingClientRect().bottom <= prof.getBoundingClientRect().top + 1).map(el => el.className);
        const titles = [...document.querySelectorAll<HTMLElement>('.prof__title')].map(el => ({ text: el.textContent, size: parseFloat(getComputedStyle(el).fontSize), lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)), href: el.getAttribute('href') }));
        const tips = [...document.querySelectorAll<HTMLElement>('.prof__tip')].map(el => ({ text: el.textContent, visible: getComputedStyle(el).display !== 'none' }));
        const box = prof.getBoundingClientRect();
        const tops = [...document.querySelectorAll<HTMLElement>('.prof__title')].map(el => Math.round(el.getBoundingClientRect().top));
        return { first: above.length === 0, above: above.slice(0, 3), titles, tips, tops, top: Math.round(box.top), bottom: Math.round(box.bottom), height: Math.round(box.height),
          read: document.querySelector('.prof__read')?.getAttribute('href'), label: document.querySelector('.prof__label')?.textContent };
      });
      measures[`${tag}-block`] = { top: block.top, bottom: block.bottom, titles: block.titles.map(t => [t.size, t.lines]) };
      ok(block.first, `${tag}: « Your principles » is the first block of Learn (${block.above})`);
      eq(block.label, 'Your principles', `${tag}: the band is named`);
      eq(block.titles.map(t => t.text), ['Synthetic principle: sail fast and learn too', 'Synthetic tide'], `${tag}: one title per level-2 section, in order`);
      ok(block.titles.every(t => t.size === 24 && t.lines === 1), `${tag}: each title is one 24 px line (${JSON.stringify(block.titles.map(t => [t.size, t.lines]))})`);
      if (width === 1440) {
        ok(block.height <= 130, `${tag}: the band is at most 130 px tall (${block.height})`);
        ok(block.tops[0] === block.tops[1], `${tag}: two titles sit side by side (${block.tops})`);
        for (const section of ['goal', 'now', 'waiting']) {
          const box = (await page.locator(`.pl-band [data-plan-section="${section}"]`).boundingBox())!;
          ok(box.y >= 0 && box.y + box.height <= 900, `${tag}: ${section} stays whole on the first screen (${Math.round(box.y)}–${Math.round(box.y + box.height)})`);
        }
      } else ok(block.tops[1] > block.tops[0], `${tag}: the titles stack in a narrow column (${block.tops})`);
      eq(block.titles.map(t => t.href), ['/bibliotheque/user-profile#principe-1', '/bibliotheque/user-profile#rythme'], `${tag}: each title opens its section`);
      ok(block.tips.length === 2 && block.tips.every(tip => !tip.visible && (tip.text!.endsWith('.') || tip.text!.endsWith(' …')) && tip.text!.length <= 120 && !tip.text!.includes('Second synthetic')), `${tag}: each first sentence waits hidden, first sentence only`);
      eq(block.read, '/bibliotheque/user-profile', `${tag}: « Read the profile » opens the document`);
      // Hover and focus show the first sentence over the page: the band and the sections below do not move.
      const goal = async () => Math.round((await page.locator('.pl-band [data-plan-section="goal"]').boundingBox())!.y);
      const still = [block.height, await goal()];
      await page.locator('.prof__title').first().hover();
      await page.waitForTimeout(300);
      ok(await page.locator('.prof__tip').first().isVisible(), `${tag}: hover shows the first sentence`);
      const tip = (await page.locator('.prof__tip').first().boundingBox())!;
      ok(tip.x + tip.width <= width && tip.x >= 0, `${tag}: the tip stays in the window`);
      if (width === 1440 && theme === 'light') await page.screenshot({ path: join(out, `learn-after-hover-${tag}.png`) });
      eq([Math.round((await page.locator('.prof').boundingBox())!.height), await goal()], still, `${tag}: hover moves nothing`);
      await page.mouse.move(5, 890);
      await page.locator('.prof__title').nth(1).focus();
      await page.waitForTimeout(300);
      ok(await page.locator('.prof__tip').nth(1).isVisible() && !(await page.locator('.prof__tip').first().isVisible()), `${tag}: focus shows its own first sentence`);
      await page.locator('.prof__title').nth(1).blur();
      eq(await page.locator('.prof-notice').count(), 0, `${tag}: no header notice when principles show`);
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.view--scroll')].some(el => el.scrollWidth > el.clientWidth + 1));
      ok(!sideways, `${tag}: no sideways scroll`);
    }
    eq(errors, [], `${tag}: no JavaScript errors`);
    await context.close();
  }
  if (!before) {
    // 2. An edit of the document changes the block at the next read; nothing is copied.
    const read = bench.service.nativeDocuments.get('user-profile');
    bench.service.nativeDocuments.handle({ action: 'section', id: 'user-profile', sectionId: 'rythme', expectedRevision: read.revision,
      blocks: [{ type: 'heading', id: 'rythme', level: 2, text: 'Synthetic compass' }, { type: 'text', id: 'rythme-regle', markdown: 'Check north first.' }] }, author);
    const { context, page } = await open(1440, 'light');
    await page.goto(`${bench.base}/apprendre/progres`);
    await page.locator('.prof__title', { hasText: 'Synthetic compass' }).waitFor();
    eq(await page.locator('.prof__tip').nth(1).textContent(), 'Check north first.', 'an edited section shows at once');
    await context.close();
    // The owner's language: one French capture.
    const french = await open(1440, 'light', 'fr');
    await french.page.goto(`${bench.base}/apprendre/progres`);
    await french.page.locator('.prof__title').first().waitFor();
    eq(await french.page.locator('.prof__label').textContent(), 'Tes principes', 'French: « Tes principes »');
    await settle(french.page);
    await french.page.screenshot({ path: join(out, 'learn-after-fr-1440-light.png') });
    await french.context.close();
    // Round 3: another agent's section shows « proposed by … » and goes to no agent; past 12, « + N more ».
    const other = { provider: 'codex' as const, sessionId: 'bbbbbbbb-2222-4222-8222-222222222222' };
    const now = bench.service.nativeDocuments.get('user-profile');
    const extra = Array.from({ length: 11 }, (_, i) => [{ type: 'heading', id: `extra-${i}`, level: 2, text: `Synthetic extra ${i + 1}` }, { type: 'text', id: `extra-${i}-text`, markdown: 'An extra synthetic sentence.' }]).flat();
    bench.service.nativeDocuments.handle({ action: 'publish', id: 'user-profile', title: 'Synthetic profile', project: 'none', expectedRevision: now.revision,
      document: { ...profile, blocks: [...profile.blocks.slice(0, 4), { type: 'heading', id: 'proposal', level: 2, text: 'Synthetic proposal' }, { type: 'text', id: 'proposal-text', markdown: 'A proposed synthetic sentence.' }, ...profile.blocks.slice(4), ...extra] } }, other);
    const proposed = await open(1440, 'light');
    await proposed.page.goto(`${bench.base}/apprendre/progres`);
    await proposed.page.locator('.prof__proposed').first().waitFor();
    eq(await proposed.page.locator('.prof__more').textContent(), '+ 2 more', 'past 12 principles: « + 2 more »');
    eq(await proposed.page.locator('.prof__title').count(), 12, 'the band shows 12 principles');
    ok((await proposed.page.locator('.prof__proposed').first().textContent())!.startsWith('proposed by '), 'another agent\'s principle says who proposed it');
    const agentText = (await (await fetch(`${bench.base}/api/profile`)).json()).agentText as string | null;
    ok(agentText !== null && !agentText.includes('Synthetic proposal') && agentText.includes('Synthetic principle'), 'the proposals go to no agent; the Coach\'s unchanged section still does');
    await settle(proposed.page);
    await proposed.page.screenshot({ path: join(out, 'learn-after-proposed-1440-light.png') });
    await proposed.context.close();
    // 3. No document: one line says so; no invented principle, no link.
    const missing = await open(1440, 'light');
    await missing.page.route('**/api/profile', route => route.fulfill({ json: { profile: null, agentText: null } }));
    await missing.page.goto(`${bench.base}/apprendre/progres`);
    await missing.page.locator('.prof-notice').waitFor();
    eq(await missing.page.locator('.ap__bar .prof-notice').textContent(), 'Profile missing: ask the Coach for it.', 'missing: one line in the header says so');
    eq(await missing.page.locator('.prof, .prof__title, .prof__read').count(), 0, 'missing: no band, no principle, no link');
    await missing.page.screenshot({ path: join(out, 'learn-after-missing-1440-light.png') });
    await missing.context.close();
  }
  console.error(JSON.stringify(measures));
  console.error(`learn principles (#460): ${checks} checks passed; captures in ${out}`);
} finally { await browser.close(); await bench.stop(); }
