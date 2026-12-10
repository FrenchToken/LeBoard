import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { LibraryTreeView } from '../../shared/library';
import type { LearningSnapshot } from '../../shared/personal';
import { LEARNING_PLAN } from '../../shared/project-plan';
import { addDays, parisDayOf } from '../../shared/work-board';
import { demoLearning } from '../../server/personal';

/*
 * #275 (project and Learning pages tell him what to do). Synthetic data only: no real Board, job or native agent.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/project-learning-pages.ts --no-write -- --out <dir>
 * Real clicks: the six sections in order on the project page and on Learning; Start makes one To-dos row in progress
 * that both pages share; a Waiting button opens its card; the add bar adds a note, a file, a photo, a link and a to-do;
 * a train opens its skill on Learn and Learn's "Used in" opens the project; Today's rows open their projects (#449);
 * ⋯ → Make main project sets the morning brief's main project. Captures 1440 light and dark, 900 and 390.
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/project-learning-pages');
mkdirSync(out, { recursive: true });

/* ───────────── Synthetic learning: three areas, an evals skill the project trains ───────────── */
const base = demoLearning();
const source = base.sources[0];
const skill = (id: string, label: string, level: number) => ({ id, label, category: 'core', level, assessment: 'estimated' as const, sourceId: source.id, evidenceIds: [], note: null });
const learning: LearningSnapshot = { ...base, observedAt: new Date().toISOString(),
  skills: [skill('synth:evals', 'Synthetic evaluation: rubric grading and its limits', 1), skill('synth:loop', 'Synthetic agent loop', 2), skill('synth:systems', 'Synthetic systems', 0.5)] };
const tree: LibraryTreeView = { revision: 'a'.repeat(64), aliases: {}, diagnostics: [], tree: {
  schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: parisDayOf(new Date()),
  axes: [['evals', 'Synthetic evaluation', 'synth:evals'], ['loop', 'Synthetic agents', 'synth:loop'], ['systems', 'Synthetic systems', 'synth:systems']]
    .map(([id, en, competence]) => ({ id, label: { en, fr: en }, competences: [competence] })),
  topics: [] } };

/* ───────────── The bench and its records ───────────── */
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
const project = store.workProjects.create('Synthetic health', 'Synthetic notes body: the project page text stays visible.');
store.workProjects.create('Synthetic other project');
const health = store.plans.apply(project.id, {
  goal: { text: 'Synthetic benchmark on 3 local models, compared with the published scores.', proof: 'One table: each model, its score and its gap.', due: addDays(today, 4), source: 'Coach', progress: { done: 0, total: 3, label: 'models run' } },
  now: { text: 'Predict the synthetic score and its weakest theme', who: 'You', minutes: 5, note: 'before any run' },
  milestones: [{ id: 'run', date: addDays(today, 4), text: 'Run on 3 models', state: 'planned', goal: true }, { id: 'gap', date: addDays(today, 11), text: 'One gap closed', state: 'planned' }, { id: 'app', date: null, text: 'The app', state: 'planned' }],
  trains: [{ via: 'Rubric grading', kind: 'skill', ref: 'synth:evals', label: 'Evals' }, { via: 'Rubric grading', kind: 'course', ref: 'https://example.com/course', label: 'Synthetic course lectures' }],
}, 0, 'coach');
store.plans.apply(LEARNING_PLAN, {
  goal: { text: 'First unaided synthetic attempt, then a variant 24 h later.', proof: 'A dated protocol before any run.', due: addDays(today, 3), source: 'Tutor' },
  now: { text: health.now!.text, who: 'You', minutes: 5, sameAs: project.id, then: [{ when: '20 min', text: 'Compute one score by hand' }] },
  milestones: [0, 1, 2, 3].map(day => ({ id: `d${day}`, date: addDays(today, day), text: `Synthetic day ${day + 1}`, state: 'planned' as const, ...(day === 3 ? { goal: true } : {}) })),
  courses: [{ id: 'course', code: 'SYN 1', title: 'Synthetic course', state: 'Planned · this week', ref: 'https://example.com/course' }],
  resources: [{ id: 'plan', kind: 'url', ref: 'https://example.com/plan', title: 'Synthetic plan page', sub: 'Tutor' }],
}, 0, 'tutor');
store.plans.log(project.id, { who: 'Board manager', actor: 'coach', text: 'Synthetic brief installed', result: 'Installed · 5 sections' });
const parent = randomUUID();
const card = bench.service.attention.ask({ sessionId: `claude:${parent}`, parent, toolUseId: 'toolu_synthetic_budget', attribution: 'confirmed-transcript' }, { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic grader budget: about 40 $?', ask: 'Spend about 40 $ on grader calls?',
  options: [{ id: 'yes', label: 'Yes, 40 $' }, { id: 'no', label: 'No' }], accepts: { text: true } } });
store.plans.apply(project.id, { cards: [card.id] }, store.plans.get(project.id).revision, 'coach');

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const step = (label: string) => console.error('step', label);
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; if (process.env.E2E_TRACE) console.error('ok', message); };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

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
const order = (page: Page, scope: string) => page.locator(`${scope} [data-plan-section]`).evaluateAll(nodes => nodes.map(node => node.getAttribute('data-plan-section')));
async function layout(page: Page, label: string) {
  const result = await page.evaluate(() => ({
    sideways: document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.view--scroll, .work-page')].some(el => el.scrollWidth > el.clientWidth + 1),
    small: [...document.querySelectorAll<HTMLElement>('.pl-sec *, .today-left *, .pl-add *')].filter(el => el.checkVisibility() && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(el).fontSize) < 14).map(el => el.className).slice(0, 4),
  }));
  ok(!result.sideways, `${label}: no sideways scroll`);
  eq(result.small, [], `${label}: no text under 14 px`);
}

try {
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 900], ['light', 390]] as const) {
    const { context, page, errors } = await open(width, theme);
    const tag = `${width}-${theme}`;
    const full = width === 1440 && theme === 'light';

    /* The project page: properties, add bar, then the six sections in order, then the body. */
    await page.goto(`${bench.base}/projects/${project.slug}`);
    // #286, #381: before a NOW is done the page opens on Accueil (was Audit); the notes body is on Notes; the six sections are on Work.
    await page.locator('.ph-tab[data-tab="home"][aria-selected="true"]').waitFor();
    await page.locator('.ph-tab[data-tab="notes"]').click();
    ok((await page.locator('.ph .doc-body').textContent())?.includes('the project page text stays visible'), 'the notes body stays visible (Notes tab)');
    await page.locator('.ph-tab[data-tab="work"]').click();
    await page.locator('.pl-page [data-plan-section="goal"] .pl-goal').waitFor();
    eq(await order(page, '.ph'), ['goal', 'now', 'waiting', 'since', 'plan', 'resources'], `${tag}: the six sections, in order`);
    ok(await page.locator('.ph .doc-props').count() === 1, 'the properties block stays');
    ok(await page.locator('.ph-head .pl-addbtn').count() === 1, 'the add input opens from the "+" in the header (#286)');
    ok((await page.locator('[data-plan-section="since"]').textContent())?.includes('Synthetic brief installed'), 'Since yesterday shows the agent row');
    ok((await page.locator('[data-plan-section="waiting"] .pl-chip--need').textContent())?.includes('Needs you · 1'), 'Waiting counts his open card');
    await page.screenshot({ path: join(out, `project-${tag}.png`) });
    await layout(page, `project ${tag}`);

    if (full) {
      step('waiting');
      /* Waiting: a choice button opens the card. */
      await page.locator(`[data-card-id="${card.id}"] [data-option="yes"]`).click();
      await page.waitForURL(url => url.pathname === `/inbox/${encodeURIComponent(card.id)}` || url.pathname === `/inbox/${card.id}`);
      checks++;
      await page.goto(`${bench.base}/projects/${project.slug}`);
      await page.locator('.ph-tab[data-tab="work"]').click();
      await page.locator('.pl-start').waitFor();

      step('start');
      /* Start: one To-dos row in progress, shown on the page; a second Start on Learning reuses it. */
      const now = page.locator('[data-plan-section="now"] .pl-now');
      await now.scrollIntoViewIfNeeded();
      const nowBox = await now.boundingBox();
      await page.locator('.pl-start').click();
      await page.locator('[data-plan-section="now"] .pl-now[data-task-state="in-progress"]').waitFor();
      const after = await now.boundingBox();
      ok(nowBox && after && Math.abs(nowBox.y - after.y) < 2, 'Start does not move the NOW card');
      await page.locator('.ph-task', { hasText: 'Predict the synthetic score' }).waitFor();
      eq(bench.service.workBoard.list().filter(row => row.title === health.now!.text).map(row => [row.state, row.projectId]), [['in-progress', project.id]], 'one To-dos row, in progress, in the project');

      step('add bar');
      /* Add bar: each kind, by hand, with no agent. */
      await page.locator('.ph-head .pl-addbtn').click();
      const bar = page.locator('.pl-add');
      const kind = (name: string) => bar.locator(`[data-kind="${name}"]`).click();
      await kind('note'); await bar.locator('.pl-add__in').fill('Check the synthetic prompt format'); await bar.locator('.pl-add__go').click();
      await page.locator('[data-resource="notes"] .ph-item', { hasText: 'Check the synthetic prompt format' }).waitFor();
      step('link');
      await kind('link'); await bar.locator('.pl-add__in').fill('Synthetic model card https://example.com/model'); await bar.locator('.pl-add__go').click();
      await page.locator('.ph-sec[aria-label="Links"] .ph-item', { hasText: 'Synthetic model card' }).waitFor();
      step('todo');
      await kind('todo'); await bar.locator('.pl-add__in').fill('Download the synthetic weights'); await bar.locator('.pl-add__go').click();
      await page.locator('.ph-task', { hasText: 'Download the synthetic weights' }).waitFor();
      step('file');
      await kind('file'); await bar.locator('.pl-add__in').fill('Synthetic subset');
      let chooser = page.waitForEvent('filechooser'); await bar.locator('.pl-add__go').click();
      await (await chooser).setFiles({ name: 'subset.jsonl', mimeType: 'application/json', buffer: Buffer.from('{"q":1}\n') });
      await page.locator('[data-file-path$="subset.jsonl"]').waitFor();
      step('photo');
      await kind('photo'); await bar.locator('.pl-add__in').fill('Whiteboard: run protocol');
      chooser = page.waitForEvent('filechooser'); await bar.locator('.pl-add__go').click();
      await (await chooser).setFiles({ name: 'board.png', mimeType: 'image/png', buffer: PNG });
      await page.locator('.ph-item--photo img.pl-thumb').waitFor();
      await page.locator('.ph-item--photo img.pl-thumb').scrollIntoViewIfNeeded();
      await page.waitForFunction(() => ((document.querySelector('.ph-item--photo img.pl-thumb') as HTMLImageElement | null)?.naturalWidth ?? 0) > 0);
      checks++;
      ok((await page.locator('[data-plan-section="since"]').textContent())?.includes('Note: Check the synthetic prompt format'), 'his note is in Since yesterday');
      checks += 5;
      await page.screenshot({ path: join(out, `project-added-${tag}.png`), fullPage: true });

      step('main');
      /* Make main project: ⋯ → Make main project sets the morning brief's preference. */
      await page.locator('.ph-actions .ph-btn--icon').click();
      await page.locator('[data-menu="main-project"]').click();
      await page.locator('.pl-mainline').waitFor();
      eq(bench.service.news.preferences().mainProject, project.id, 'the morning brief names this project as main');
      await page.locator('.ph-actions .ph-btn--icon').click();
      eq(await page.locator('[data-menu="main-project"]').getAttribute('aria-checked'), 'true', 'the menu shows it is the main project');
      await page.keyboard.press('Escape');

      step('trains');
      /* Trains, both ways: the project's skill opens on Learn; Learn's "Used in" opens the project. */
      await page.locator('[data-plan-section="goal"] [data-train="synth:evals"]').click();
      await page.waitForURL(url => url.pathname.startsWith('/apprendre/progres/synth'));
      checks++;
      await page.goto(`${bench.base}/apprendre`);
      await page.locator('.pl-band [data-plan-section="goal"] .pl-goal').waitFor();
      eq(await order(page, '.lov'), ['goal', 'now', 'waiting', 'since', 'plan', 'resources'], 'Learning: the six sections, in order');
      ok(await page.locator('.pl-band .pradar__box').count() === 1, 'Learning: the radar stays first, beside the goal');
      ok(await page.locator('.pl-below #lov-improve').count() === 1, 'Learning: Improve next follows the six sections');
      ok(await page.locator('#lov-week').count() === 1, 'Learning: This week stays');
      ok(await page.locator('[data-plan-section="now"] .pl-now[data-task-state="in-progress"]').count() === 1, 'Learning: the shared NOW shows the same row in progress');
      // #292: the trained skills sit in the page's "More" fold.
      await page.locator('.lov-more__summary').click();
      await page.locator('.pl-trained__row[data-skill="synth:evals"] [data-used-in] a').click();
      await page.waitForURL(url => url.pathname === `/projects/${project.slug}`);
      checks++;

      step('today');
      /* Today (#449): no card per project; the project's NOW and Learning's NOW are rows whose tag opens their page. */
      await page.goto(`${bench.base}/`);
      await page.locator(`[data-left-list] [data-left-project="${project.slug}"]`).first().waitFor();
      ok(await page.locator('.plc__card, [data-plan-card]').count() === 0, 'Today: no project card');
      ok(await page.locator('.focus-empty').count() === 0, 'Today: the list stands where "No project for this week" was');
      await page.screenshot({ path: join(out, `today-${tag}.png`) });
      await page.locator(`[data-left-list] [data-left-project="${project.slug}"]`).first().click();
      await page.waitForURL(url => url.pathname === `/projects/${project.slug}`);
      await page.goto(`${bench.base}/`);
      // Learning's NOW is the project's step (`sameAs`): one row, under the project that owns it.
      await page.locator('[data-left-list]').waitFor();
      ok(await page.locator('[data-left-list] .work-request', { hasText: health.now!.text }).count() === 1, 'Today: a step shared by Learning and the project is one row');
      checks += 2;
    }

    /* Learning and Today at this size. */
    await page.goto(`${bench.base}/apprendre`);
    await page.locator('.pl-band [data-plan-section="goal"] .pl-goal').waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, `learn-${tag}.png`) });
    await layout(page, `learn ${tag}`);
    await page.goto(`${bench.base}/`);
    await page.locator('[data-left-list]').first().waitFor();
    await page.waitForTimeout(300);
    if (!full) await page.screenshot({ path: join(out, `today-${tag}.png`) });
    await layout(page, `today ${tag}`);
    eq(errors, [], `${tag}: no JavaScript errors`);
    await context.close();
  }
  console.error(`project and learning pages: ${checks} checks passed; captures in ${out}`);
} finally { await browser.close(); await bench.stop(); }
