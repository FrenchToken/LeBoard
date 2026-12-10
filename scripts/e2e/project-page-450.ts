import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { GithubSource } from '../../server/github';
import { FakeGithub } from '../../tests/fake-github';
import { addDays, parisDayOf } from '../../shared/work-board';

/*
 * #450 (project page: goal first, one dated timeline, the plan when there is no Home page). Synthetic data only, in the
 * launcher's temporary HOME; no real Board, jobs, GitHub or native agents.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/project-page-450.ts --no-write -- --out <dir> [--before]
 * --before runs on the base build: the same data and the same captures, without the #450 assertions.
 * Real clicks: a project with an audit and no Home page opens on Accueil with its plan (project goal, goal of the week,
 * the timeline with today, NOW), never the audit; the audit is the last tab, Audit; a project with a Home page still
 * shows it; the project goal is edited in place; switching tabs never scrolls the window; a ticket page draws its to-dos
 * on the same timeline. Captures at 1440 and 900, light and dark, and the list at 390.
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const before = process.argv.includes('--before');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/project-page-450');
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
// GitHub: the stateful fake behind a real GithubSource (as scripts/e2e/work-item-pages.ts). One issue in one project.
const gh = new FakeGithub('tester', 'example/sample');
const board = gh.project('Sample board');
gh.member(board, gh.issue(45, 'open', 'Synthetic export: one table per model', '## Problem\n\nOne table per model.\n'), 'In progress');
const ghDir = join(home, 'github-fake');
mkdirSync(ghDir, { recursive: true });
const source = new GithubSource({ home: ghDir, dataDir: ghDir, demo: false, port: 1, config: { sessionRoots: [], github: { owner: gh.owner, repository: gh.repository, project: board.number } } } as never, gh.run);
const github = bench.service.github as unknown as Record<string, unknown>;
github.get = (refresh?: boolean) => source.get(refresh);
github.forView = (refresh?: boolean) => source.get(refresh);
await source.get(true);
const ticket = { id: 'github:I_45', key: `${board.id}::github:I_45` };

const store = bench.service.store, service = bench.service;
const today = parisDayOf(new Date());
const AGENT = randomUUID();
const pageHtml = (title: string, line: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{font:17px/1.5 system-ui;margin:0;padding:20px 24px}h1{font-size:26px}section{min-height:420px}</style></head>`
  + `<body><h1>${title}</h1><p>${line}</p>${['Why', 'Options', 'Decision'].map((name, i) => `<section id="s${i}"><h2>${name}</h2><p>Synthetic text for ${name}.</p></section>`).join('')}</body></html>`;
const publish = (title: string, line: string) => service.pages.publish({ title, html: pageHtml(title, line), project: 'none', purpose: 'explain', origin: 'work', reason: 'asked' } as never, { provider: 'claude', sessionId: AGENT, path: null });

// 1. A project with an audit and no Home page: the owner's case of 18 Nov.
const project = store.workProjects.create('Synthetic evaluation harness', '## Synthetic notes\n\nKept under Notes.\n');
store.plans.apply(project.id, {
  projectGoal: { text: 'A synthetic harness that scores three local models every night, with one page that compares them.', due: addDays(today, 32), source: 'Coach, 18 Nov' },
  goal: { text: 'Week 2: the harness runs on two models and writes one table.', proof: 'The table, with two rows.', due: addDays(today, 3), source: 'Coach' },
  now: { text: 'Write the scoring function for the second model', who: 'You', minutes: 25 },
  milestones: [
    { id: 'm1', date: addDays(today, -6), text: 'First model scored', state: 'done' },
    { id: 'm2', date: addDays(today, 3), text: 'Two models, one table', state: 'planned', goal: true },
    { id: 'm3', date: addDays(today, 12), text: 'Third model and the nightly run', state: 'planned' },
    { id: 'm4', date: addDays(today, 32), text: 'Comparison page published', state: 'planned' },
  ],
} as never, 0, 'coach');
const audit = publish('Synthetic audit: which harness to build', 'An audit argues and decides.');
store.workProjects.setAudit(project.id, audit.id, `claude:${AGENT}`);
// 2. A project with a Home page and an audit (after only: the base has one slot).
const living = store.workProjects.create('Synthetic reading plan');
const livingPage = publish('Synthetic Home page', 'Where the reading plan stands.');
// 3. A ticket with dated to-dos: its stages.
const todo = (title: string, due: string | null) => service.workBoard.write({ action: 'create', requestId: randomUUID(), title, due, ticket: ticket.id }, service.notes);
const firstTodo = todo('Export the first model\'s scores', addDays(today, -2));
todo('Check the table with the reviewer', addDays(today, 2));
todo('Publish the export page', addDays(today, 6));
service.workBoard.write({ action: 'update', requestId: randomUUID(), id: firstTodo.id, expectedRevision: firstTodo.revision, state: 'done' } as never, service.notes);

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const step = (label: string) => console.error('step', label);
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const captures: string[] = [];
async function shot(page: Page, name: string, clip?: { selector: string }) {
  const file = join(out, `${prefix}-${name}.png`);
  if (clip) await page.locator(clip.selector).first().screenshot({ path: file });
  else await page.screenshot({ path: file });
  captures.push(file);
}
async function open(width: number, theme: 'light' | 'dark', path: string) {
  service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 }, colorScheme: theme, locale: 'en-US', deviceScaleFactor: 1 });
  await context.addInitScript(value => { try { localStorage.setItem('master-board.theme', value); localStorage.setItem('master-board.locale', 'en'); } catch { /* A sandboxed frame. */ } }, theme);
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}${path}`);
  return { context, page, errors };
}
const selected = (page: Page) => page.locator('.ph-tabs .ph-tab[aria-selected="true"]').getAttribute('data-tab');
const scrolls = (page: Page) => page.evaluate(() => ({ window: window.scrollY, pane: document.querySelector('.work-page')?.scrollTop ?? 0 }));
async function readable(page: Page, scope: string, label: string) {
  const result = await page.evaluate(selector => ({
    sideways: document.documentElement.scrollWidth > innerWidth + 1,
    small: [...document.querySelectorAll<HTMLElement>(`${selector} *`)]
      .filter(el => el.checkVisibility() && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(el).fontSize) < 14)
      .map(el => `${el.className}:${getComputedStyle(el).fontSize}`).slice(0, 4),
  }), scope);
  ok(!result.sideways, `${label}: no sideways scroll`);
  eq(result.small, [], `${label}: no text under 14 px`);
}
/** No two texts of the timeline overlap. */
const overlaps = (page: Page) => page.locator('.pl-tl').first().evaluate(root => {
  const boxes = [...root.querySelectorAll<HTMLElement>('.pl-tl__d, .pl-tl__l')].filter(el => el.textContent!.trim()).map(el => el.getBoundingClientRect());
  let count = 0;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) count++;
  }
  return count;
});

try {
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 900], ['dark', 900], ['light', 390]] as const) {
    const tag = `${width}-${theme}`;
    step(`${tag} project home`);
    const { context, page, errors } = await open(width, theme, `/projects/${project.slug}`);
    await page.locator('.ph-tabs .ph-tab[aria-selected="true"]').waitFor();
    await page.waitForTimeout(900);
    await shot(page, `home-${tag}`);
    if (!before) {
      eq(await selected(page), 'home', `${tag}: Accueil is the first tab`);
      eq(await page.locator('.ph-tabs .ph-tab').evaluateAll(tabs => tabs.map(tab => (tab as HTMLElement).dataset.tab)), ['home', 'work', 'notes', 'audit'], `${tag}: Home · Work · Notes · Audit`);
      eq(await page.locator('.ph-tabpanel[data-tab="home"] iframe.pages-frame').count(), 0, `${tag}: the audit is never under Accueil`);
      const order = await page.locator('.ph-tabpanel[data-tab="home"] [data-plan-section]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.planSection));
      // #458: the brief above the tab is Accueil's header (the project goal and NOW); the plan keeps the week and the timeline.
      eq(order, ['goal', 'plan'], `${tag}: under the brief, the week and the timeline`);
      eq(await page.locator('[data-project-brief] [data-brief]').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.brief)), ['why', 'now', 'overview'], `${tag}: the brief: goal, NOW, big picture`);
      ok((await page.locator('[data-project-goal]').textContent())?.includes('three local models'), `${tag}: the project goal is shown`);
      const goalSize = await page.locator('.ph-tabpanel [data-plan-section="goal"] .pl-goal').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      const projectSize = await page.locator('[data-project-goal]').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      ok(projectSize > goalSize, `${tag}: the project goal is the main sentence (${projectSize} > ${goalSize} px)`);
      if (width === 390) {
        ok(await page.locator('.pl-plist li.is-today').isVisible(), `${tag}: the list marks today`);
        eq(await page.locator('.pl-plist li').evaluateAll(items => items.map(li => li.querySelector('.pl-plist__d')!.textContent!.startsWith('Today'))), [false, true, false, false, false], `${tag}: today sits between the past milestone and the next one`);
      } else {
        const xs = await page.locator('.pl-tl [data-milestone]').evaluateAll(els => els.map(el => [(el as HTMLElement).dataset.milestone, Math.round((el.querySelector('.pl-tl__m, .pl-tl__tick') as HTMLElement).getBoundingClientRect().x)]));
        eq(xs.map(([id]) => id), ['m1', 'today', 'm2', 'm3', 'm4'], `${tag}: today is on the rail between the done milestone and the next one`);
        ok((xs as [string, number][]).every(([, x], i, all) => i === 0 || x > all[i - 1][1]), `${tag}: the points are in date order, left to right`);
        eq(await page.locator('.pl-tl [data-milestone="m1"]').getAttribute('data-state'), 'done', `${tag}: a done milestone reads done`);
        eq(await page.locator('.pl-tl [data-milestone="m3"]').getAttribute('data-state'), 'planned', `${tag}: a later one reads planned`);
        ok((await page.locator('.pl-tl [data-milestone="today"] .pl-tl__d').textContent())?.startsWith('Today ·'), `${tag}: today names its date`);
        eq(await overlaps(page), 0, `${tag}: no text of the timeline covers another`);
      }
      await readable(page, '.ph-tabpanel', `${tag} home`);
      if (width === 1440) {
        step(`${tag} audit tab`);
        const at = await scrolls(page);
        await page.locator('.ph-tab[data-tab="audit"]').click();
        await page.locator('.ph-tabpanel[data-tab="audit"] iframe.pages-frame').waitFor();
        eq(await scrolls(page), at, `${tag}: opening Audit scrolls nothing`);
        await page.waitForTimeout(700);
        await shot(page, `audit-tab-${tag}`);
        await page.locator('.ph-tab[data-tab="home"]').click();
        await page.locator('[data-project-goal]').waitFor();
      }
    }
    if (width === 1440 || width === 390) {
      step(`${tag} work tab timeline`);
      await page.locator('.ph-tab[data-tab="work"]').click();
      const plan = page.locator('.ph-tabpanel[data-tab="work"] [data-plan-section="plan"]');
      await plan.waitFor();
      await plan.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await shot(page, `work-plan-${tag}`, { selector: '.ph-tabpanel[data-tab="work"] [data-plan-section="plan"]' });
    }
    ok(!errors.length, `${tag}: no JavaScript errors ${JSON.stringify(errors)}`);
    await context.close();

    if (width === 390) continue;
    step(`${tag} ticket page`);
    const ticketPage = await open(width, theme, `/work/item/${encodeURIComponent(ticket.key)}`);
    await ticketPage.page.locator('[data-request-id]').first().waitFor();
    await ticketPage.page.waitForTimeout(700);
    await ticketPage.page.locator('#todos, [data-section="todos"]').first().scrollIntoViewIfNeeded().catch(() => {});
    await shot(ticketPage.page, `ticket-${tag}`);
    if (!before) {
      ok(await ticketPage.page.locator('[data-timeline] .pl-tl').isVisible(), `${tag}: the ticket page draws its to-dos on the timeline`);
      eq(await ticketPage.page.locator('[data-timeline] [data-milestone]').evaluateAll(els => els.map(el => [(el as HTMLElement).dataset.state, el.classList.contains('is-today')])), [['done', true], ['planned', false], ['planned', false]], `${tag}: the ticket's stages: done today (today's tick on it), then planned`);
      eq(await overlaps(ticketPage.page), 0, `${tag}: no text of the ticket's timeline covers another`);
    }
    ok(!ticketPage.errors.length, `${tag} ticket: no JavaScript errors ${JSON.stringify(ticketPage.errors)}`);
    await ticketPage.context.close();
  }

  if (!before) {
    step('edit the project goal');
    const { context, page, errors } = await open(1440, 'light', `/projects/${project.slug}`);
    await page.locator('[data-project-goal]').waitFor();
    await page.locator('[data-brief="why"] .pl-edit').click();
    const box = page.locator('[data-brief="why"] textarea');
    await box.fill('A synthetic harness that scores three local models every night, and one comparison page he reads in five minutes.');
    await page.locator('[data-brief="why"] button[type="submit"]').click();
    await page.locator('[data-project-goal]', { hasText: 'five minutes' }).waitFor();
    ok(store.plans.get(project.id).projectGoal?.text.includes('five minutes'), 'his edit is stored');
    eq(store.plans.get(project.id).goal?.text.startsWith('Week 2'), true, 'the goal of the week is unchanged');
    ok(!errors.length, `edit: no JavaScript errors ${JSON.stringify(errors)}`);
    await context.close();
  }

  if (!before) {
    step('the migration: a living page set before #450 stays his Home page');
    const migrated = store.workProjects.create('Synthetic project set before 450');
    const oldPage = publish('Synthetic Home page set before 450', 'The page Accueil showed before the change.');
    store.workProjects.setAudit(migrated.id, oldPage.id, `claude:${AGENT}`);
    // A Board before #450 had no work_project_home table: drop it and start the store again on the same database.
    store.db.exec('DROP TABLE work_project_home');
    const { WorkProjectsStore } = await import('../../server/work-projects');
    new WorkProjectsStore(store.db);
    const home = await (await fetch(`${bench.base}/api/work/projects/${migrated.slug}/home`)).json() as { home: { pageId: string } | null; audit: unknown };
    eq([home.home?.pageId, home.audit], [oldPage.id, null], 'after the migration: home is the old page, no audit');
    const { context, page, errors } = await open(1440, 'light', `/projects/${migrated.slug}`);
    await page.locator('.ph-tabpanel[data-tab="home"] iframe.pages-frame').waitFor();
    ok((await page.locator('.ph-tabpanel[data-tab="home"] iframe.pages-frame').getAttribute('src'))?.includes(`/pages/${oldPage.id}/`), 'Accueil shows the old page');
    eq(await page.locator('.ph-tabs .ph-tab').evaluateAll(tabs => tabs.map(tab => (tab as HTMLElement).dataset.tab)), ['home', 'work', 'notes'], 'no Audit tab until an audit is set');
    ok(!errors.length, `migration: no JavaScript errors ${JSON.stringify(errors)}`);
    await context.close();
  }

  if (!before) {
    step('a project with a Home page');
    store.workProjects.setHome(living.id, livingPage.id, `claude:${AGENT}`);
    store.workProjects.setAudit(living.id, audit.id, `claude:${AGENT}`);
    const { context, page, errors } = await open(1440, 'light', `/projects/${living.slug}`);
    await page.locator('.ph-tabpanel[data-tab="home"] iframe.pages-frame').waitFor();
    eq(await page.locator('.ph-tabpanel[data-tab="home"] [data-plan-section]').count(), 0, 'a Home page shows alone under Accueil');
    const src = await page.locator('.ph-tabpanel[data-tab="home"] iframe.pages-frame').getAttribute('src');
    ok(src?.includes(`/pages/${livingPage.id}/`), 'Accueil shows the Home page, not the audit');
    await page.locator('.ph-tab[data-tab="audit"]').click();
    const auditSrc = await page.locator('.ph-tabpanel[data-tab="audit"] iframe.pages-frame').getAttribute('src');
    ok(auditSrc?.includes(`/pages/${audit.id}/`), 'Audit shows the audit');
    ok(!errors.length, `Home page: no JavaScript errors ${JSON.stringify(errors)}`);
    await context.close();
  }
  console.log(JSON.stringify({ ok: true, checks, captures }, null, 1));
} finally { await browser.close(); await content.close(); await bench.stop(); }
