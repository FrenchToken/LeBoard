import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { addDays, parisDayOf } from '../../shared/work-board';

/*
 * #458 (projects as pages inside pages). Synthetic data only, in the launcher's temporary HOME; no real Board, jobs,
 * GitHub or native agents.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/subprojects-458.ts --no-write -- --out <dir> [--before]
 * --before runs on the base build: the same data and the same captures, without the #458 assertions (it uses only the
 * store calls the base has).
 * A parent « Build a local assistant » with two sub-projects (one with its own sub-project) and one private sub-project.
 * Real clicks: the brief (Pourquoi / Maintenant / Vue d'ensemble) opens every page; the parent's tree shows each child's
 * goal, state on its timeline and NOW, folds its references; the private child is a masked row; a click opens the child;
 * Back and the browser's Back return to the parent at the same tab and scroll; « Lié depuis » on a project and a page.
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const before = process.argv.includes('--before');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/subprojects-458');
const prefix = before ? 'before' : 'after';
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');
const { startArtifactContent } = await import('../../server/artifact-content');
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);

const store = bench.service.store, service = bench.service, projects = store.workProjects;
const today = parisDayOf(new Date());
const AGENT = randomUUID(), BY = `claude:${AGENT}`;
const SECRET = 'Synthetic secret sub-project';
const pageHtml = (title: string, body: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{font:17px/1.5 system-ui;margin:0;padding:20px 24px}h1{font-size:26px}</style></head>`
  + `<body><h1>${title}</h1>${body}<section><h2>Notes</h2><p>Synthetic text.</p></section></body></html>`;
const publish = (title: string, body = '<p>Synthetic page.</p>') => service.pages.publish({ title, html: pageHtml(title, body), project: 'none', purpose: 'explain', origin: 'work', reason: 'asked' } as never, { provider: 'claude', sessionId: AGENT, path: null });
const plan = (id: string, fields: Record<string, unknown>) => store.plans.apply(id, fields as never, 0, 'coach');
const link = (id: string, kind: 'page' | 'file' | 'url', ref: string, title?: string) => projects.addLink(id, { kind, ref, title }, BY, title);
const todo = (title: string, due: string | null, projectId: string) => service.workBoard.write({ action: 'create', requestId: randomUUID(), title, due, projectId } as never, service.notes);

// The parent and its plan.
const parent = projects.create('Build a local assistant');
const benchmark = projects.create('Benchmark: which local model is good enough?');
const voice = projects.create('Voice input prototype');
const review = projects.create('Review the question set');
const secret = projects.create(SECRET);
const lonely = projects.create('Synthetic project with no plan');
projects.edit(secret.id, { private: true }, secret.revision);
projects.setParent(benchmark.id, parent.id);
projects.setParent(voice.id, parent.id);
projects.setParent(secret.id, parent.id);
projects.setParent(review.id, benchmark.id);

const method = publish('Benchmark method', '<p>Forty real questions, scored by hand.</p>');
const results = publish('Benchmark results so far', `<p>Part of <a href="/projects/${parent.slug}">the assistant</a>; method in <a href="/artifacts/${method.id}">Benchmark method</a>.</p>`);
const overview = publish('Assistant overview', `<p>The benchmark lives at <a href="/projects/${benchmark.slug}">its project</a>.</p>`);
const voiceNotes = publish('Voice input notes');

plan(parent.id, {
  projectGoal: { text: 'A local assistant on the laptop that answers questions about my own notes, with no cloud call.', due: addDays(today, 32), source: 'Coach, 18 Nov' },
  now: { text: 'Read the benchmark table and pick the model', who: 'You', minutes: 20, note: 'the table is in Benchmark results' },
  milestones: [
    { id: 'p1', date: addDays(today, -10), text: 'Notes indexed', state: 'done' },
    { id: 'p2', date: addDays(today, 3), text: 'Model chosen', state: 'planned' },
    { id: 'p3', date: addDays(today, 14), text: 'Voice input works', state: 'planned' },
    { id: 'p4', date: addDays(today, 32), text: 'Assistant used every day', state: 'planned' },
  ],
  resources: [{ id: 'r1', kind: 'page', ref: method.id, title: 'Benchmark method' }],
});
plan(benchmark.id, {
  projectGoal: { text: 'One table that scores three local models on 40 real questions, and a pick.', due: addDays(today, 3), source: 'Coach' },
  now: { text: 'Run the 40 questions on the second model', who: 'Codex', minutes: 30 },
  milestones: [
    { id: 'b1', date: addDays(today, -4), text: 'Question set written', state: 'done' },
    { id: 'b2', date: addDays(today, -1), text: 'First model scored', state: 'planned' },
    { id: 'b3', date: addDays(today, 2), text: 'Second model scored', state: 'planned' },
    { id: 'b4', date: addDays(today, 3), text: 'Table and pick', state: 'planned' },
  ],
});
plan(voice.id, {
  projectGoal: { text: 'Speak a question and hear the answer, offline.', due: addDays(today, 14), source: 'Coach' },
  milestones: [
    { id: 'v1', date: addDays(today, 8), text: 'Push-to-talk works', state: 'planned' },
    { id: 'v2', date: addDays(today, 14), text: 'Answer read aloud', state: 'planned' },
  ],
});
plan(review.id, {
  projectGoal: { text: 'Every one of the 40 questions has one checked answer.', due: addDays(today, 1), source: 'Coach' },
  now: { text: 'Check questions 21 to 40', who: 'You', minutes: 25 },
  milestones: [{ id: 'q1', date: addDays(today, 1), text: 'All 40 checked', state: 'planned' }],
});
plan(secret.id, { projectGoal: { text: 'Synthetic secret goal text', source: 'Coach' }, now: { text: 'Synthetic secret next step', who: 'You', minutes: 10 } });
link(benchmark.id, 'page', method.id, 'Benchmark method');
link(benchmark.id, 'page', results.id, 'Benchmark results so far');
link(benchmark.id, 'file', join(home, 'synthetic-questions.csv'));
link(benchmark.id, 'url', 'https://example.com/local-models', 'Local model list');
link(voice.id, 'page', voiceNotes.id, 'Voice input notes');
link(secret.id, 'page', publish('Synthetic secret page').id, 'Synthetic secret page');
// Round 3: a private parent (a zephyr word in its title) above a public child; a child under the private sub-project;
// a fourth level; a page private by its facts with a neutral title that cites a public project; a parent with a Home page.
const PRIVATE_PARENT = "Synthetic zephyr move plan";
const privateParent = projects.create(PRIVATE_PARENT);
const publicChild = projects.create('Synthetic public child');
projects.setParent(publicChild.id, privateParent.id);
plan(privateParent.id, {
  projectGoal: { text: 'Synthetic hidden parent goal', due: addDays(today, 20), source: 'Coach' },
  now: { text: 'Synthetic hidden parent next step', who: 'You', minutes: 15 },
  milestones: [{ id: 'h1', date: addDays(today, 5), text: 'Synthetic hidden parent milestone', state: 'planned' }],
});
plan(publicChild.id, { projectGoal: { text: 'A public goal for the child', source: 'Coach' } });
const sealedKid = projects.create('Synthetic kid under the sealed one');
projects.setParent(sealedKid.id, secret.id);
const deep = projects.create('Synthetic fourth level');
projects.setParent(deep.id, review.id);
const NEUTRAL = 'Synthetic neutral note';
const neutral = publish(NEUTRAL, `<p>See <a href="/projects/${voice.slug}">the voice project</a>.</p>`);
service.catalogueFacts.merge(`page:${neutral.id}`, { private: true, source: 'owner' });
const elsewhere = publish('Synthetic page on another site', `<p><a href="https://example.com/projects/${voice.slug}">not the Board</a></p>`);
void elsewhere;
const withHome = projects.create('Synthetic project with a home page');
const homeChild = projects.create('Synthetic child of the home project');
projects.setParent(homeChild.id, withHome.id);
projects.setHome(withHome.id, publish('Synthetic home page').id, BY);
todo('Score model B on questions 1 to 20', addDays(today, -1), benchmark.id);
todo('Write the table', addDays(today, 2), benchmark.id);
todo('Try push-to-talk', addDays(today, 6), voice.id);
void overview;

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const step = (label: string) => console.error('step', label);
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const captures: string[] = [];
async function shot(page: Page, name: string) {
  const file = join(out, `${prefix}-${name}.png`);
  await page.screenshot({ path: file });
  captures.push(file);
}
async function open(width: number, theme: 'light' | 'dark', path: string) {
  service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 }, colorScheme: theme, locale: 'fr-FR', deviceScaleFactor: 1 });
  await context.addInitScript(value => { try { localStorage.setItem('master-board.theme', value); localStorage.setItem('master-board.locale', 'fr'); localStorage.setItem('mb.showPrivate', '0'); /* #478: his stored Hide */ } catch { /* A sandboxed frame. */ } }, theme);
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}${path}`);
  return { context, page, errors };
}
const pane = (page: Page) => page.evaluate(() => Math.round(document.querySelector('.work-page')?.scrollTop ?? 0));
const toTop = (page: Page) => page.evaluate(() => { document.querySelector('.work-page')?.scrollTo(0, 0); window.scrollTo(0, 0); });
async function readable(page: Page, scope: string, label: string) {
  const result = await page.evaluate(selector => ({
    sideways: document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.work-page')].some(el => el.scrollWidth > el.clientWidth + 1),
    small: [...document.querySelectorAll<HTMLElement>(`${selector} *`)]
      .filter(el => el.checkVisibility() && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(el).fontSize) < 14)
      .map(el => `${el.className}:${getComputedStyle(el).fontSize}`).slice(0, 4),
  }), scope);
  ok(!result.sideways, `${label}: no sideways scroll`);
  eq(result.small, [], `${label}: no text under 14 px`);
}
/** The x of the first character of each selector: they must share one left edge. */
async function edges(page: Page, selectors: string[], label: string) {
  const xs = await page.evaluate(list => list.map(selector => {
    const el = document.querySelector(selector);
    if (!el) return -1;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent!.trim()) continue;
      const range = document.createRange(); range.selectNodeContents(n); const r = range.getBoundingClientRect();
      if (r.width > 0) return Math.round(r.left);
    }
    return -1;
  }), selectors);
  ok(xs.every(x => x >= 0 && Math.abs(x - xs[0]) <= 2), `${label}: one left edge ${JSON.stringify(xs)} for ${selectors.join(', ')}`);
}
/** Nothing of the private child reaches the page: no title, goal, NOW or page, in text or attributes. */
async function noSecret(page: Page, label: string) {
  const html = await page.evaluate(() => document.documentElement.outerHTML);
  eq(['Synthetic secret', 'synthetic-secret'].filter(word => html.includes(word)), [], `${label}: the private sub-project is masked`);
}
/** The breadcrumb as he reads it: the path, then this project's name (in the slim bar, the bar's title follows it). */
const crumbLine = (page: Page) => page.evaluate(() => {
  const nav = [...document.querySelectorAll<HTMLElement>('nav.pl-crumb')].find(el => el.checkVisibility())!;
  const path = nav.querySelector<HTMLElement>('.pl-crumb__path')!.innerText;
  const here = nav.querySelector('.pl-crumb__here') ? '' : ` ${nav.closest('.ph-bar')?.querySelector<HTMLElement>('.ph-bar__title')?.innerText ?? ''}`;
  return `${path}${here}`.replace(/\s+/g, ' ').trim();
});
const homeReady = async (page: Page) => {
  await page.locator('.ph-tabs .ph-tab[aria-selected="true"]').waitFor();
  await page.waitForTimeout(700);
};

try {
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 900], ['dark', 900]] as const) {
    const tag = `${width}-${theme}`;
    step(`${tag} parent`);
    {
      const { context, page, errors } = await open(width, theme, `/projects/${parent.slug}`);
      await homeReady(page);
      await shot(page, `parent-${tag}`);
      if (!before) {
        ok(await page.locator('[data-project-brief]').isVisible(), `${tag}: the brief opens the page`);
        eq(await page.locator('[data-project-brief] [data-brief]').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.brief)), ['why', 'now', 'overview'], `${tag}: But · Maintenant · Vue d’ensemble`);
        eq(await page.locator('[data-project-brief] .pb__k').allInnerTexts(), ['But', 'Maintenant', 'Vue d’ensemble'], `${tag}: the three labels`);
        ok(await page.locator('[data-brief="now"] .pl-start').isVisible(), `${tag}: Maintenant carries Start`);
        eq(await page.locator('[data-brief] .pl-edit').count(), 2, `${tag}: pencils on But and Maintenant`);
        eq(await page.locator('.ph-tabpanel [data-plan-section="project-goal"], .ph-tabpanel[data-tab="home"] [data-plan-section="now"]').count(), 0, `${tag}: no repeated goal or NOW under the brief`);
        ok((await page.locator('[data-brief="why"]').innerText()).includes('answers questions about my own notes'), `${tag}: But is the project goal`);
        ok((await page.locator('[data-brief="now"]').innerText()).includes('pick the model'), `${tag}: Maintenant is the NOW`);
        ok((await page.locator('[data-brief="now"] [data-now-note]').innerText()).includes('the table is in Benchmark results'), `${tag}: Maintenant keeps the NOW note`);
        ok((await page.locator('[data-brief="why"] [data-goal-source]').innerText()).includes('Fixé par Coach, 18 Nov'), `${tag}: But keeps « Fixé par »`);
        ok((await page.locator('[data-brief="why"] [data-goal-due]').innerText()).includes('reste 32 jours'), `${tag}: But keeps the days left`);
        eq(await page.locator('.ph-tabpanel[data-tab="home"] .pl-subs__item:has(> .pl-subs__row[data-sub-project="' + review.slug + '"]) > [data-sub-deeper]').innerText(), '+ 1 sous-projet plus profond', `${tag}: past 3 levels, « + N plus profonds »`);
        ok((await page.locator('[data-brief="overview"]').innerText()).includes('Contient 3 sous-projets'), `${tag}: Vue d’ensemble names the sub-projects`);
        const tree = page.locator('.ph-tabpanel[data-tab="home"] [data-plan-section="subprojects"]');
        await tree.scrollIntoViewIfNeeded();
        const order = await page.locator('.ph-tabpanel[data-tab="home"] [data-plan-section]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.planSection));
        eq(order, ['goal', 'plan', 'subprojects'], `${tag}: under the brief: the week, the timeline, then the tree`);
        eq(await tree.locator(':scope > .pl-subs > li > .pl-subs__row').count(), 3, `${tag}: three sub-projects at the top level`);
        const row = tree.locator(`.pl-subs__row[data-sub-project="${benchmark.slug}"]`);
        ok((await row.locator('[data-sub-goal]').innerText()).includes('40 real questions'), `${tag}: the child's goal`);
        const state = await row.locator('[data-sub-state]').innerText();
        ok(state.includes('1 jalon sur 4 fait') && state.includes('1 jalon en retard'), `${tag}: the child's state on its timeline: ${state}`);
        ok(await row.locator('[data-rail]').isVisible(), `${tag}: the child's short rail`);
        ok((await row.innerText()).includes('Run the 40 questions on the second model'), `${tag}: the child's NOW`);
        ok((await tree.locator(`.pl-subs--nested .pl-subs__row[data-sub-project="${review.slug}"]`).count()) === 1, `${tag}: the grandchild sits under its parent`);
        eq(await tree.locator('[data-sub-private]').innerText().then(text => text.split('\n')[0]), 'Sous-projet privé', `${tag}: the private child is a masked row`);
        await noSecret(page, tag);
        ok(!(await page.evaluate(() => document.documentElement.outerHTML)).includes('Synthetic kid under the sealed one'), `${tag}: nothing under a masked row`);
        await toTop(page);
        await edges(page, ['.pb__k', '[data-plan-section="goal"] .pl-sec__h', '[data-plan-section="subprojects"] .pl-sec__h', '.pl-subs__name'], `${tag} parent`);
        await readable(page, '.ph__in', `${tag} parent`);
        await tree.scrollIntoViewIfNeeded();
        await page.evaluate(() => { const tree = document.querySelector('[data-tab="home"] [data-plan-section="subprojects"]')!; const scroller = document.querySelector('.work-page')!; scroller.scrollTop += tree.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 70; });
        await page.waitForTimeout(200);
        await shot(page, `parent-tree-${tag}`);
        const fold = page.locator(`[data-sub-refs="${benchmark.slug}"] .pl-subs__fold`);
        await fold.click();
        eq(await page.locator(`[data-sub-refs="${benchmark.slug}"] .pl-refs li`).evaluateAll(items => items.map(li => (li as HTMLElement).dataset.refKind)), ['page', 'page', 'file', 'url'], `${tag}: the child's references, folded under it`);
        ok((await fold.innerText()).includes('2 pages · 1 fichier · 1 lien'), `${tag}: the fold counts them`);
        await page.waitForTimeout(200);
        await shot(page, `parent-tree-open-${tag}`);
        await fold.click();
      } else {
        await page.evaluate(() => { document.querySelector('.work-page')?.scrollTo(0, 99999); });
        await page.waitForTimeout(300);
        await shot(page, `parent-tree-${tag}`);
      }
      ok(!errors.length, `${tag} parent: no JavaScript errors ${JSON.stringify(errors)}`);
      await context.close();
    }
    step(`${tag} child`);
    {
      const { context, page, errors } = await open(width, theme, `/projects/${benchmark.slug}`);
      await homeReady(page);
      await shot(page, `child-${tag}`);
      if (!before) {
        eq(await crumbLine(page), 'Build a local assistant Benchmark: which local model is good enough?', `${tag}: the breadcrumb « Parent › Child »`);
        ok((await page.locator('[data-brief="overview"]').innerText()).includes('Fait partie de Build a local assistant'), `${tag}: Vue d’ensemble: where it sits`);
        ok((await page.locator('[data-brief="overview"]').innerText()).includes('Model chosen'), `${tag}: Vue d’ensemble: the parent's next step`);
        ok(await page.locator('[data-brief="overview"] [data-rail]').isVisible(), `${tag}: the parent's rail`);
        await edges(page, ['.pb__k', '[data-plan-section="goal"] .pl-sec__h'], `${tag} child`);
        await readable(page, '.ph__in', `${tag} child`);
        const linked = page.locator('[data-linked-from]');
        await linked.scrollIntoViewIfNeeded();
        eq(await linked.locator('.lf__row').evaluateAll(rows => rows.map(row => `${(row as HTMLElement).dataset.linkedKind}:${(row as HTMLElement).dataset.linkedWhy}:${row.querySelector('.lf__a')!.textContent}`)),
          ['project:parent:Build a local assistant', 'page:mention:Assistant overview'], `${tag}: « Lié depuis »: the parent, and the page whose text links here`);
        await page.waitForTimeout(200);
        await shot(page, `child-linked-${tag}`);
      }
      ok(!errors.length, `${tag} child: no JavaScript errors ${JSON.stringify(errors)}`);
      await context.close();
    }
  }

  if (!before) {
    step('back to the parent at the same tab and scroll');
    {
      const { context, page, errors } = await open(1440, 'light', `/projects/${parent.slug}`);
      await homeReady(page);
      await page.locator('.ph-tab[data-tab="work"]').click();
      const row = page.locator(`.ph-tabpanel[data-tab="work"] .pl-subs__row[data-sub-project="${voice.slug}"]`);
      await row.waitFor();
      await page.evaluate(() => { const el = document.querySelector('[data-tab="work"] [data-plan-section="subprojects"]')!; const s = document.querySelector('.work-page')!; s.scrollTop += el.getBoundingClientRect().top - s.getBoundingClientRect().top - 100; });
      await page.waitForTimeout(200);
      const top = await pane(page);
      ok(top > 200, `the parent is scrolled (${top} px)`);
      await row.click();
      await page.waitForURL(new RegExp(`/projects/${voice.slug}`));
      await homeReady(page);
      eq(await pane(page), 0, 'the child opens at its top');
      ok((await page.locator('[data-brief="now"]').innerText()).includes('Pas encore de prochaine action : demande-la au Coach.'), 'a missing NOW says so in one line');
      await page.locator('[data-crumb-back]').first().click();
      await page.waitForURL(new RegExp(`/projects/${parent.slug}$`));
      await page.locator('.ph-tabpanel[data-tab="work"] [data-plan-section="subprojects"]').waitFor();
      await page.waitForTimeout(400);
      eq(await page.locator('.ph-tabs .ph-tab[aria-selected="true"]').getAttribute('data-tab'), 'work', 'Back: the same tab');
      ok(Math.abs(await pane(page) - top) <= 4, `Back: the same scroll (${top} → ${await pane(page)})`);
      step('the browser Back does the same');
      await page.locator(`.ph-tabpanel[data-tab="work"] .pl-subs__row[data-sub-project="${benchmark.slug}"]`).click();
      await page.waitForURL(new RegExp(benchmark.slug));
      await homeReady(page);
      await page.goBack();
      await page.locator('.ph-tabpanel[data-tab="work"] [data-plan-section="subprojects"]').waitFor();
      await page.waitForTimeout(400);
      ok(Math.abs(await pane(page) - top) <= 4, `browser Back: the same scroll (${await pane(page)})`);
      step('a breadcrumb link opens the grandchild\'s parent at its place');
      await page.goto(`${bench.base}/projects/${review.slug}`);
      await homeReady(page);
      eq(await crumbLine(page),
        'Build a local assistant Benchmark: which local model is good enough? Review the question set', 'three levels: « Root › Parent › Child »');
      await shot(page, 'grandchild-1440-light');
      step('the private child opens by id, never its slug');
      await page.goto(`${bench.base}/projects/${parent.slug}`);
      await homeReady(page);
      ok((await page.locator('[data-sub-private]').first().getAttribute('href'))?.startsWith('/projects/board'), 'the masked row opens by id');
      ok(!errors.length, `back: no JavaScript errors ${JSON.stringify(errors)}`);
      await context.close();
    }
    step('round 3: Show private reveals the private sub-project for him, then hides it again');
    {
      const { context, page, errors } = await open(1440, 'light', `/projects/${parent.slug}`);
      await homeReady(page);
      const tree = page.locator('.ph-tabpanel[data-tab="home"] [data-plan-section="subprojects"]');
      await noSecret(page, 'before Show private');
      await tree.locator('[data-sub-reveal]').click();
      await tree.locator(`[data-sub-project="${secret.slug}"]`).waitFor();
      ok((await tree.innerText()).includes(SECRET), 'Show private: the private sub-project shows its title');
      await tree.locator('[data-sub-reveal]').click();
      await tree.locator('[data-sub-private]').waitFor();
      await noSecret(page, 'after Hide private');
      ok(!errors.length, `show private: no JavaScript errors ${JSON.stringify(errors)}`);
      await context.close();
    }
    step('round 3: a private project above is « Projet privé » for him, linked by id');
    {
      const { context, page, errors } = await open(1440, 'light', `/projects/${sealedKid.slug}`);
      await homeReady(page);
      eq(await crumbLine(page), 'Build a local assistant Projet privé Synthetic kid under the sealed one', 'the private parent is masked in the breadcrumb');
      ok((await page.locator('nav.pl-crumb .pl-crumb__a').nth(1).getAttribute('href'))?.startsWith('/projects/board'), 'the masked parent opens by id');
      ok((await page.locator('[data-brief="overview"]').innerText()).includes('Fait partie de Projet privé'), 'the band masks the private parent');
      await noSecret(page, 'child of a private project');
      ok(!errors.length, `masked parent: no JavaScript errors ${JSON.stringify(errors)}`);
      await context.close();
    }
    step('round 3 exit test: private parent P, public child C, in observer mode');
    {
      const json = await (await fetch(`${bench.base}/api/work/projects/${publicChild.slug}/home?observer=1`)).text();
      const words = [PRIVATE_PARENT, privateParent.slug, 'Synthetic hidden parent'];
      eq(words.filter(word => json.includes(word)), [], 'observer JSON: nothing of the private parent');
      const { context, page, errors } = await open(1440, 'light', `/projects/${publicChild.slug}?observer=1`);
      await homeReady(page);
      const html = await page.evaluate(() => document.documentElement.outerHTML);
      eq(words.filter(word => html.includes(word)), [], 'observer DOM: no title, slug, goal, NOW or step of the private parent');
      ok((await page.locator('[data-brief="overview"]').innerText()).includes('Fait partie de Projet privé'), 'observer: « Projet privé » in the band');
      ok((await crumbLine(page)).startsWith('Projet privé'), 'observer: « Projet privé » in the breadcrumb');
      await shot(page, 'observer-private-parent-1440-light');
      ok(!errors.length, `observer child: no JavaScript errors ${JSON.stringify(errors)}`);
      await context.close();
    }
    step('round 3 exit test: a page private by its facts, with a neutral title, on « Lié depuis »');
    {
      const own = await (await fetch(`${bench.base}/api/work/projects/${voice.slug}/home`)).json() as { linkedFrom: { id: string; title: string; private: boolean }[] };
      eq(own.linkedFrom.filter(item => item.id === neutral.id).map(item => item.private), [true], 'his JSON: the page is private by the Board rule');
      eq(own.linkedFrom.some(item => item.title === 'Synthetic page on another site'), false, 'an address on another site is not a Board link');
      const seen = await (await fetch(`${bench.base}/api/work/projects/${voice.slug}/home?observer=1`)).text();
      eq([NEUTRAL, neutral.id].filter(word => seen.includes(word)), [], 'observer JSON: no title and no id');
      for (const observer of [false, true]) {
        const { context, page, errors } = await open(1440, 'light', `/projects/${voice.slug}${observer ? '?observer=1' : ''}`);
        await homeReady(page);
        const linked = page.locator('[data-linked-from]');
        await linked.scrollIntoViewIfNeeded();
        ok((await linked.locator('[data-linked-private]').allInnerTexts()).includes('Page privée'), `${observer ? 'observer' : 'him, unrevealed'}: « Page privée »`);
        const html = await page.evaluate(() => document.documentElement.outerHTML);
        eq([NEUTRAL, neutral.id].filter(word => html.includes(word)), [], `${observer ? 'observer' : 'him, unrevealed'} DOM: no title, no id`);
        await page.waitForTimeout(200);
        await shot(page, `private-page-linked-${observer ? 'observer' : 'owner'}-1440-light`);
        ok(!errors.length, `private page: no JavaScript errors ${JSON.stringify(errors)}`);
        await context.close();
      }
      const reader = await (await fetch(`${bench.base}/api/pages/${method.id}?observer=1`)).json() as { linkedFrom: unknown[] };
      ok(Array.isArray(reader.linkedFrom), 'the page detail carries « Lié depuis » for an observer');
    }
    step('round 3: a parent with a Home page shows its sub-projects under it');
    {
      const { context, page, errors } = await open(1440, 'light', `/projects/${withHome.slug}`);
      await homeReady(page);
      const tree = page.locator('.ph-tabpanel[data-tab="home"] [data-plan-section="subprojects"]');
      await tree.waitFor();
      ok((await tree.innerText()).includes('Synthetic child of the home project'), 'the tree sits under the Home page');
      ok(!errors.length, `home page tree: no JavaScript errors ${JSON.stringify(errors)}`);
      await context.close();
    }
    step('a project with no plan says what is missing');
    {
      const { context, page, errors } = await open(1440, 'light', `/projects/${lonely.slug}`);
      await homeReady(page);
      ok((await page.locator('[data-brief="why"]').innerText()).includes('Pas encore de but : demande-le au Coach.'), 'no goal: one line, who to ask');
      ok((await page.locator('[data-brief="overview"]').innerText()).includes('Projet seul'), 'no parent, no child: alone');
      await shot(page, 'no-plan-1440-light');
      step('the pencil on Maintenant opens the NOW editor in the band');
      await page.locator('[data-brief="now"] .pl-edit').click();
      await page.locator('[data-brief="now"] textarea').fill('Ask the Coach for a project goal');
      await page.locator('[data-brief="now"] button[type="submit"]').click();
      await page.locator('[data-brief="now"]', { hasText: 'Ask the Coach for a project goal' }).waitFor();
      ok(store.plans.get(lonely.id).now?.text === 'Ask the Coach for a project goal', 'his NOW is stored');
      ok(await page.locator('[data-brief="now"] .pl-start').isVisible(), 'Start shows on the new NOW');
      ok(!errors.length, `no plan: no JavaScript errors ${JSON.stringify(errors)}`);
      await context.close();
    }
    for (const theme of ['light', 'dark'] as const) {
      step(`${theme} page reader: Lié depuis`);
      const { context, page, errors } = await open(1440, theme, `/artifacts/${method.id}`);
      const linked = page.locator('[data-linked-from]');
      await linked.waitFor();
      eq(await linked.locator('.lf__row').evaluateAll(rows => rows.map(row => `${(row as HTMLElement).dataset.linkedKind}:${(row as HTMLElement).dataset.linkedWhy}`)),
        ['project:link', 'project:plan', 'page:mention'], `${theme}: a page lists the project that holds it, the plan that names it, the page that links it`);
      await linked.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await shot(page, `page-linked-1440-${theme}`);
      await readable(page, '[data-linked-from]', `${theme} page linked`);
      ok(!errors.length, `${theme} page reader: no JavaScript errors ${JSON.stringify(errors)}`);
      await context.close();
    }
    step('390: the tree and the brief in one column');
    {
      const { context, page, errors } = await open(390, 'light', `/projects/${parent.slug}`);
      await homeReady(page);
      await readable(page, '.ph__in', '390 parent');
      await shot(page, 'parent-390-light');
      ok(!errors.length, `390: no JavaScript errors ${JSON.stringify(errors)}`);
      await context.close();
    }
  }
  console.log(JSON.stringify({ ok: true, checks, captures }, null, 1));
} finally { await browser.close(); await content.close(); await bench.stop(); }
