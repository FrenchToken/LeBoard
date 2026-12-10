import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { addDays, parisDayOf } from '../../shared/work-board';

/*
 * #339 (a parent/child relation between local projects). Generic data only: "Parent project", "Child project".
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/sub-projects-339.ts --no-write -- --out <dir>
 * `--baseline` (against the base build) only captures the same two pages, with no relation, for the before images.
 * Real clicks at 1280, 775 and 390 px, light and dark: before the relation the parent has no Sub-projects block; after
 * `relate` (one reload) it lists the child with its open, late and due-today counts and its NOW line, the parent's
 * counts and Since yesterday include the child's rows (marked with its name), and its goal shows the tasks of both; a
 * click opens the child, whose breadcrumb opens the parent; search on the parent's Work list finds a child's task;
 * removing the relation removes all of it and both projects stay intact. No click scrolls the window; text is 14 px or
 * more; the breadcrumb, the title and the sections share one left edge; no sideways scroll.
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/sub-projects-339');
const BASELINE = process.argv.includes('--baseline');
mkdirSync(out, { recursive: true });

/* ───────────── The bench ───────────── */
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});
const service = bench.service as typeof bench.service & { relateProject(ref: string, parent: string | null): unknown };
const store = service.store;
const parent = store.workProjects.create('Parent project');
const child = store.workProjects.create('Child project');
const today = parisDayOf(new Date());
const todo = (projectId: string, title: string, due: string | null) =>
  service.workBoard.write({ action: 'create', requestId: randomUUID(), title, ...(due ? { due } : {}), projectId }, service.notes);
todo(parent.id, 'Parent review of the outline', addDays(today, 3));
todo(child.id, 'Child late check of the sources', addDays(today, -2));
todo(child.id, 'Child draft due today', today);
todo(child.id, 'Child reading list', null);
store.plans.write(parent.id, { expectedRevision: 0, goal: { text: 'Ship the first version of the sample study', proof: 'A short report', due: addDays(today, 4), source: 'Sample' },
  now: { text: 'Read the outline once', who: 'You', minutes: 15 } }, 'owner');
store.plans.write(child.id, { expectedRevision: 0, now: { text: 'Draft the first section', who: 'You', minutes: 30 } }, 'owner');
store.plans.log(parent.id, { who: 'Agent', actor: 'claude:00000000-0000-4000-8000-000000000001', text: 'Parent outline written' });
store.plans.log(child.id, { who: 'Agent', actor: 'claude:00000000-0000-4000-8000-000000000001', text: 'Child sources collected', result: '6 sources' });

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const step = (label: string) => console.error('step', label);
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const prefix = BASELINE ? 'before' : 'after';

async function open(width: number, theme: 'light' | 'dark', slug: string) {
  bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, locale: 'en-US' });
  await context.addInitScript(value => { try { localStorage.setItem('master-board.theme', value); localStorage.setItem('master-board.locale', 'en'); } catch { /* none */ } }, theme);
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}/projects/${slug}`);
  await workTab(page);
  return { context, page, errors };
}
async function workTab(page: Page) {
  await page.locator('.ph-tabs .ph-tab[data-tab="work"]').first().click();
  await page.locator('.pl-page [data-plan-section="since"]').waitFor();
}
const scrolls = (page: Page) => page.evaluate(() => ({ window: Math.round(window.scrollY), pane: Math.round(document.querySelector('.work-page')?.scrollTop ?? 0) }));
/** Text under 14 px, a sideways scroll, and the x of the first character of each block that must share one left edge. */
async function layout(page: Page, label: string, edges: string[]) {
  const result = await page.evaluate((selectors) => ({
    sideways: document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.view--scroll, .work-page')].some(el => el.scrollWidth > el.clientWidth + 1),
    small: [...document.querySelectorAll<HTMLElement>('.ph-head *, .pl-crumb *, .pl-crumb, .pl-page *')]
      .filter(el => el.checkVisibility() && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(el).fontSize) < 14)
      .map(el => `${el.className}:${getComputedStyle(el).fontSize}`).slice(0, 4),
    edges: selectors.map(selector => {
      const el = document.querySelector(selector);
      if (!el) return -1;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent!.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(n); const r = range.getBoundingClientRect();
        if (r.width > 0) return Math.round(r.left);
      }
      return Math.round(el.getBoundingClientRect().left);
    }),
  }), edges);
  ok(!result.sideways, `${label}: no sideways scroll of the page`);
  eq(result.small, [], `${label}: no text under 14 px`);
  ok(result.edges.every(x => x >= 0 && Math.abs(x - result.edges[0]) <= 2), `${label}: one left edge ${JSON.stringify(result.edges)} for ${edges.join(', ')}`);
}
const tabCount = async (page: Page) => Number(await page.locator('.ph-tab[data-tab="work"] .ph-tab__n').first().innerText());
const capture = async (page: Page, name: string) => {
  await page.evaluate(() => { document.querySelector('.work-page')?.scrollTo(0, 0); window.scrollTo(0, 0); });
  await page.screenshot({ path: join(out, `${prefix}-${name}.png`) });
};
async function captureSubBlock(page: Page, name: string) {
  const block = page.locator('[data-plan-section="subprojects"]');
  if (await block.count()) {
    await block.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `${prefix}-${name}.png`) });
  }
}

try {
  if (BASELINE) {
    for (const [width, theme] of [[1280, 'light'], [1280, 'dark'], [775, 'light'], [775, 'dark'], [390, 'light'], [390, 'dark']] as const) {
      step(`baseline ${width} ${theme}`);
      for (const slug of [parent.slug, child.slug]) {
        const { context, page } = await open(width, theme, slug);
        await capture(page, `${slug === parent.slug ? 'parent' : 'child'}-${width}-${theme}`);
        await context.close();
      }
    }
    console.error(`sub-projects (#339) baseline: captures in ${out}`);
  } else {
    step('1280 light: no relation yet');
    {
      const { context, page, errors } = await open(1280, 'light', parent.slug);
      eq(await page.locator('[data-plan-section="subprojects"]').count(), 0, 'no Sub-projects block without a child');
      eq(await tabCount(page), 1, 'the parent counts its own open task');
      eq(await page.locator('.pl-subtag').count(), 0, 'no row from another project');

      step('relate: the child appears on the parent after one refresh');
      service.relateProject(child.id, parent.id);
      await page.reload();
      await workTab(page);
      const row = page.locator('.pl-subs__row[data-sub-project="child-project"]');
      await row.waitFor();
      eq(await row.locator('.pl-subs__counts').getAttribute('data-sub-counts'), '3/1/1', 'the child: 3 open, 1 late, 1 due today');
      ok((await row.innerText()).includes('Draft the first section'), 'the child\'s NOW line');
      eq(await tabCount(page), 4, 'the parent\'s Work count includes the child\'s open tasks');
      ok((await page.locator('.ph-meta').innerText()).includes('4 tasks'), 'the meta line counts both');
      const since = page.locator('[data-plan-section="since"]');
      ok((await since.innerText()).includes('Child sources collected'), 'Since yesterday has the child\'s row');
      eq(await since.locator('.pl-subtag[data-sub-project="child-project"]').innerText(), 'Child project', 'the child\'s row is marked with its name');
      ok((await page.locator('[data-plan-tree]').innerText()).includes('0 of 4 done'), 'the goal counts the tasks of both');
      await capture(page, 'parent-1280-light');
      await captureSubBlock(page, 'parent-1280-light-subprojects');
      await layout(page, '1280 light parent', ['.ph-head .doc__title, .ph-head .ph-title', '[data-plan-section="subprojects"] .pl-sec__h', '.pl-subs__name', '[data-plan-section="since"] .pl-sec__h']);

      step('a click on the sub-project opens it; its breadcrumb opens the parent');
      await row.scrollIntoViewIfNeeded();
      const before = await row.boundingBox();
      await row.hover();
      eq(await row.boundingBox(), before, 'hovering the row moves nothing');
      await row.click();
      await page.waitForURL(/\/projects\/child-project/);
      const crumb = page.locator('nav.pl-crumb[data-parent-project="parent-project"]').first();
      await crumb.waitFor();
      eq(await crumb.locator('a').innerText(), 'Parent project', 'the breadcrumb names the parent');
      await workTab(page);
      eq(await tabCount(page), 3, 'the child counts its own tasks only');
      eq(await page.locator('[data-plan-section="subprojects"]').count(), 0, 'the child has no Sub-projects block');
      await capture(page, 'child-1280-light');
      await layout(page, '1280 light child', ['nav.pl-crumb', '.ph-head .doc__title, .ph-head .ph-title', '[data-plan-section="since"] .pl-sec__h']);
      const s0 = await scrolls(page);
      await page.locator('.ph-tab[data-tab="home"]').first().click();
      await page.locator('nav.pl-crumb').first().waitFor();
      eq(await scrolls(page), s0, 'a tab switch on the child does not scroll');
      await page.screenshot({ path: join(out, 'after-child-1280-light-home.png') });
      await page.locator('nav.pl-crumb a').first().click();
      await page.waitForURL(/\/projects\/parent-project/);
      checks++;

      step('search on the parent\'s Work list finds a child\'s task');
      // At 1280 px a local project's header leaves the search field 20 px wide (before this change too): read it at 1440.
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${bench.base}/tickets?projet=${encodeURIComponent(parent.id)}&vue=list`);
      const list = page.locator('.wp-list');
      await list.waitFor();
      await page.locator('.wp-search input[type=search]').fill('late check');
      const hit = page.locator('.wp-lr', { hasText: 'Child late check of the sources' });
      await hit.waitFor();
      ok((await hit.innerText()).includes('Child project'), 'the child\'s task shows its project name');
      eq(await page.locator('.wp-lr').count(), 1, 'only the matching task');
      await page.screenshot({ path: join(out, 'after-parent-list-search-1280-light.png') });
      await page.locator('.wp-search input[type=search]').fill('');
      eq(await page.locator('.wp-lr').count(), 4, 'the parent\'s list holds its task and the child\'s three');
      eq(errors, [], '1280 light: no JavaScript errors');
      await context.close();
    }

    for (const [width, theme] of [[1280, 'dark'], [775, 'light'], [775, 'dark'], [390, 'light'], [390, 'dark']] as const) {
      step(`${width} ${theme}`);
      const { context, page, errors } = await open(width, theme, parent.slug);
      await page.locator('[data-plan-section="subprojects"]').waitFor();
      await capture(page, `parent-${width}-${theme}`);
      await captureSubBlock(page, `parent-${width}-${theme}-subprojects`);
      await layout(page, `${width} ${theme} parent`, ['.ph-head .doc__title, .ph-head .ph-title', '[data-plan-section="subprojects"] .pl-sec__h', '.pl-subs__name']);
      const row = page.locator('.pl-subs__row').first();
      const box = await row.boundingBox();
      ok(box && box.height >= 44, `${width} ${theme}: the row is at least 44 px tall`);
      await page.locator('.ph-tab[data-tab="work"]').first().scrollIntoViewIfNeeded();
      const s = await scrolls(page);
      await page.locator('.ph-tab[data-tab="work"]').first().click();
      eq(await scrolls(page), s, `${width} ${theme}: a click on the open tab does not scroll`);
      eq(errors, [], `${width} ${theme} parent: no JavaScript errors`);
      await page.goto(`${bench.base}/projects/${child.slug}`);
      await workTab(page);
      await page.locator('nav.pl-crumb').first().waitFor();
      await capture(page, `child-${width}-${theme}`);
      await layout(page, `${width} ${theme} child`, ['nav.pl-crumb', '.ph-head .doc__title, .ph-head .ph-title']);
      eq(errors, [], `${width} ${theme} child: no JavaScript errors`);
      await context.close();
    }

    step('remove: the parent is as before; both projects stay intact');
    {
      service.relateProject(child.id, null);
      const { context, page, errors } = await open(1280, 'light', parent.slug);
      eq(await page.locator('[data-plan-section="subprojects"]').count(), 0, 'the Sub-projects block is gone');
      eq(await tabCount(page), 1, 'the parent counts its own task again');
      eq(await page.locator('.pl-subtag').count(), 0, 'no child row in Since yesterday');
      eq(await page.locator('[data-plan-tree]').count(), 0, 'the goal shows its own progress only');
      await capture(page, 'parent-1280-light-removed');
      await page.goto(`${bench.base}/projects/${child.slug}`);
      await workTab(page);
      eq(await page.locator('nav.pl-crumb').count(), 0, 'the child has no breadcrumb');
      eq(await tabCount(page), 3, 'the child keeps its three tasks');
      eq(store.workProjects.snapshot().projects.map(p => p.title), ['Parent project', 'Child project'], 'both projects stay');
      eq(errors, [], 'removed: no JavaScript errors');
      await context.close();
    }
    console.error(`sub-projects (#339): ${checks} checks passed; captures in ${out}`);
  }
} finally { await browser.close(); await bench.stop(); }
