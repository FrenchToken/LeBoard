import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Frame, type Page } from 'playwright-core';

/*
 * #398 (Playwright tester): in a project's Home tab, a click on an in-page section link ("On this page") left the
 * target heading about 150 px under the sticky bar (screen y ≈ 207, bar bottom ≈ 57). 0 of 4 targets were right.
 * Here, with the pane at its top: a click on a link puts its heading just under the stuck bar, with the reader's and
 * the Inbox pane's room above it (ARRIVAL_GAP, 16 px): its top 8 to 32 px under the bar's bottom, plus the target's
 * own scroll-margin-top when it has one (42 px here). For a target near the top, in the middle, with its own margin and
 * near the end of a 12,000+ px page, also when the page grows by 700 px above the target 300 ms after the click (a late
 * picture). The window never scrolls; the bar sticks at the pane's top; the tabs do not move sideways.
 * Astra's read of PR 424: the following of a moved target stops once he scrolls the view himself (a drag of the pane's
 * scrollbar, a wheel over the bar): a later growth leaves his position. It also follows a target that moves while the
 * page keeps its height (+300 px above, −300 px below).
 * Astra's second read: the page's scrollBy(0, 0) and scrollBy(0, 8) move the view by 0 and +8 px (no gap added); a
 * tab change by keyboard during the glide leaves Work where it opened; a 2 px move he makes with no input event after
 * the glide is his (at device pixel ratios 1, 1.25 and 2), so a later growth leaves the view there.
 * At 1440×900 light and dark, and 2000×1100. Synthetic data only.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/project-home-section-link-398.ts --no-write -- --out <dir>
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const out = resolve(arg('--out') ?? join(home, 'project-home-section-link-398'));
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const { startArtifactContent } = await import('../../server/artifact-content');
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});
const COACH = randomUUID();
(bench.service.personalAgents as unknown as { roleOf: (id: string) => string | null }).roleOf = id => (id === COACH ? 'coach' : null);
const store = bench.service.store;
const project = store.workProjects.create('Synthetic long page', '');

// A long page (about 12,500 px): an "On this page" list at the top, four targets: near the top, in the middle, one
// with its own scroll-margin-top, and near the end. The last target keeps more than a window of text after it, so it
// can reach the top of the view. `below-middle` lets a case move the middle target while the page keeps its height.
const TARGETS = [['near', 'Near the top'], ['middle', 'In the middle'], ['margin', 'With its own margin'], ['end', 'Near the end']] as const;
const GAP = { min: 8, max: 32 }, OWN_MARGIN = { margin: 42 } as Record<string, number>;
const filler = (px: number, label: string) => `<div class="fill" style="height:${px}px">${label}</div>`;
const html = '<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>'
  + 'body{font:17px/1.5 system-ui;margin:0;padding:20px 24px}h2{margin:24px 0 8px;font-size:24px}.fill{background:linear-gradient(#8881,#8883)}'
  + '</style></head><body><h1>A synthetic long page</h1>'
  + `<nav id="toc"><strong>On this page</strong>${TARGETS.map(([id, name]) => `<a href="#${id}" style="display:block;padding:4px 0">${name}</a>`).join('')}</nav>`
  + `<div id="grow-near"></div>${filler(500, 'Intro')}<h2 id="near">Near the top</h2>`
  + `<div id="grow-middle"></div>${filler(4500, 'Body')}<h2 id="middle">In the middle</h2><div id="below-middle" style="height:400px"></div>`
  + `<div id="grow-margin"></div>${filler(1500, 'Aside')}<h2 id="margin" style="scroll-margin-top:${OWN_MARGIN.margin}px">With its own margin</h2>`
  + `<div id="grow-end"></div>${filler(4000, 'More')}<h2 id="end">Near the end</h2>`
  + `${filler(1600, 'Tail')}</body></html>`;
const auditPage = bench.service.pages.publish({ title: 'Synthetic long page', html, project: 'none', purpose: 'explain', origin: 'work', reason: 'asked' } as never, { provider: 'claude', sessionId: COACH, path: null });
const { runProjectTool } = await import('../../server/project-tool');
const service = bench.service;
runProjectTool({ action: 'home', project: project.slug, page: auditPage.id }, `claude:${COACH}`, {
  projects: store.workProjects, sources: () => service.projectSources(), link: (id, input, by) => service.linkProject(id, input, by),
  addTodo: todo => service.workBoard.write(todo, service.notes), origin: bench.base, plans: store.plans, planView: ref => service.planView(ref),
  agentName: actor => service.planDeps().agentName(actor), todos: service.workBoard });

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const errors: string[] = [], results: Record<string, unknown>[] = [], failures: string[] = [];
let checks = 0;
/** Every case runs; the failures are listed at the end, so a red run shows all the numbers. */
const ok = (value: unknown, message: string) => { checks++; if (!value) failures.push(message); };

/** The pane, the bar, the tabs and the window, on the Board's screen. */
const board = (page: Page) => page.evaluate(() => {
  const pane = document.querySelector<HTMLElement>('.work-page')!, p = pane.getBoundingClientRect();
  const bar = document.querySelector('.ph-bar')!.getBoundingClientRect(), tabs = document.querySelector('.ph-bar .ph-tabs')!.getBoundingClientRect();
  return { paneTop: p.top + pane.clientTop, paneScroll: pane.scrollTop, barTop: bar.top, barBottom: bar.bottom, tabsX: tabs.left, tabsTop: tabs.top,
    window: window.scrollY, root: document.scrollingElement?.scrollTop ?? 0 };
});
/** The heading's top on the Board's screen: the frame's top plus the heading's y in the page (the page's own scrollY is the view's top). */
async function headingY(page: Page, frame: Frame, id: string) {
  const frameTop = await page.locator('.ph-audit__page iframe').evaluate(el => el.getBoundingClientRect().top);
  return frameTop + await frame.evaluate(id => document.getElementById(id)!.getBoundingClientRect().top + scrollY, id);
}
const paneScroll = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>('.work-page')!.scrollTop);
/** Where the heading must land: 8 to 32 px under the bar's bottom, plus its own scroll-margin-top. */
const lands = (y: number, barBottom: number, id: string) => y >= barBottom + (OWN_MARGIN[id] ?? 0) + GAP.min && y <= barBottom + (OWN_MARGIN[id] ?? 0) + GAP.max;
/** Waits until the pane has not moved for 400 ms (at most 4 s): the smooth scroll and any re-aim are over. */
async function settled(page: Page) {
  let last = -1, still = 0;
  for (let i = 0; i < 40 && still < 4; i++) {
    await page.waitForTimeout(100);
    const now = await page.evaluate(() => document.querySelector<HTMLElement>('.work-page')!.scrollTop);
    still = Math.abs(now - last) < 0.5 ? still + 1 : 0; last = now;
  }
}

try {
  for (const [width, height, theme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [2000, 1100, 'light']] as const) {
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, locale: 'en-US' });
    await context.addInitScript(value => { try { localStorage.setItem('master-board.theme', value); localStorage.setItem('master-board.locale', 'en'); } catch { /* A sandboxed frame. */ } }, theme);
    await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/projects/${project.slug}`);
    await page.locator('.ph-tab[data-tab="home"][aria-selected="true"]').waitFor();
    await page.frameLocator('.ph-audit__page iframe').locator('#end').waitFor();
    let frame = (await (await page.locator('.ph-audit__page iframe').elementHandle())!.contentFrame())!;
    await frame.waitForFunction(() => document.documentElement.hasAttribute('data-board-doc'));
    await page.waitForFunction(() => document.querySelector('.ph-audit__page iframe')!.getBoundingClientRect().height > 10_000);
    for (const grow of [false, true]) {
      for (const [id] of TARGETS) {
        const tag = `${width}×${height} ${theme} ${id}${grow ? ' +700 px' : ''}`;
        // Each click starts with the pane at its top, as the tester did.
        await page.evaluate(() => document.querySelector('.work-page')!.scrollTo(0, 0));
        await settled(page);
        const start = await board(page);
        ok(start.paneScroll === 0 && start.barBottom > start.paneTop + 100, `${tag}: the click starts with the pane at its top, the bar not stuck yet (${JSON.stringify(start)})`);
        if (grow) await frame.evaluate(id => {
          document.addEventListener('click', () => setTimeout(() => { const box = document.getElementById(`grow-${id}`)!; box.style.height = `${box.offsetHeight + 700}px`; }, 300), { once: true });
        }, id);
        await frame.locator(`#toc a[href="#${id}"]`).click();
        await settled(page);
        const end = await board(page), y = await headingY(page, frame, id);
        const seen = { tag, heading: Math.round(y), barBottom: Math.round(end.barBottom), barTop: Math.round(end.barTop), paneTop: Math.round(end.paneTop), scroll: Math.round(end.paneScroll), startBarBottom: Math.round(start.barBottom) };
        results.push(seen);
        console.error(JSON.stringify(seen));
        ok(lands(y, end.barBottom, id), `${tag}: the heading lands 8 to 32 px under the stuck bar, plus its own margin (${JSON.stringify(seen)})`);
        ok(Math.abs(end.barTop - end.paneTop) <= 1, `${tag}: the bar is stuck at the pane's top (${JSON.stringify(seen)})`);
        ok(end.window === 0 && end.root === 0, `${tag}: the window never scrolls (${end.window}, ${end.root})`);
        ok(Math.abs(end.tabsX - start.tabsX) <= 1 && Math.abs((end.tabsTop - end.barTop) - (start.tabsTop - start.barTop)) <= 1, `${tag}: the tabs keep their place in the bar`);
        if (id === 'middle') await page.screenshot({ path: join(out, `${width}-${theme}-${id}${grow ? '-grow' : ''}.png`) });
        // The page follows its target for 1.5 s: undo the growth after that, so the next case starts clean.
        if (grow) { await page.waitForTimeout(1600); await frame.evaluate(id => { document.getElementById(`grow-${id}`)!.style.height = ''; }, id); }
      }
    }
    // Astra's read of PR 424: he scrolls the view himself after the click; a growth above the target then leaves his
    // position. Each case grows the page within the 1.5 s the page follows its target.
    const scrollbar = await page.evaluate(() => { const pane = document.querySelector<HTMLElement>('.work-page')!; return pane.offsetWidth - pane.clientWidth - pane.clientLeft * 2; });
    // Headless Chromium draws overlay scrollbars (0 px wide): there, his drag is a scroll with no input event at all,
    // which is also how a focus scroll looks. The Board must tell it apart by its position alone.
    for (const how of ['scrollbar', 'wheel over the bar'] as const) {
      const tag = `${width}×${height} ${theme} middle, then his ${how}`;
      await page.evaluate(() => document.querySelector('.work-page')!.scrollTo(0, 0));
      await settled(page);
      const clicked = Date.now();
      await frame.locator('#toc a[href="#middle"]').click();
      await page.waitForTimeout(500);
      const aimed = await paneScroll(page);
      if (how === 'scrollbar' && scrollbar <= 0) await page.evaluate(() => { document.querySelector<HTMLElement>('.work-page')!.scrollTop -= 150; });
      else if (how === 'scrollbar') {
        const thumb = await page.evaluate(() => {
          const pane = document.querySelector<HTMLElement>('.work-page')!, r = pane.getBoundingClientRect();
          const length = Math.max(20, pane.clientHeight * pane.clientHeight / pane.scrollHeight);
          return { x: r.right - (pane.offsetWidth - pane.clientWidth) / 2, y: r.top + pane.clientTop + (pane.scrollTop / (pane.scrollHeight - pane.clientHeight)) * (pane.clientHeight - length) + length / 2 };
        });
        await page.mouse.move(thumb.x, thumb.y); await page.mouse.down(); await page.mouse.move(thumb.x, thumb.y - 12, { steps: 4 }); await page.mouse.up();
      } else {
        const bar = (await page.locator('.ph-bar__title').boundingBox())!;
        await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2); await page.mouse.wheel(0, -200);
      }
      await page.waitForTimeout(250);
      const his = await paneScroll(page);
      await frame.evaluate(() => { const box = document.getElementById('grow-middle')!; box.style.height = `${box.offsetHeight + 700}px`; });
      const grewAfter = Date.now() - clicked;
      await page.waitForTimeout(900);
      const after = await paneScroll(page);
      const seen = { tag, aimed: Math.round(aimed), his: Math.round(his), after: Math.round(after), grewAfter };
      results.push(seen); console.error(JSON.stringify(seen));
      ok(Math.abs(his - aimed) > 20 && grewAfter < 1400, `${tag}: he moved the view, and the page grew while it still follows its target (${JSON.stringify(seen)})`);
      ok(Math.abs(after - his) <= 2, `${tag}: the growth leaves his position (${JSON.stringify(seen)})`);
      await page.waitForTimeout(1000);
      await frame.evaluate(() => { document.getElementById('grow-middle')!.style.height = ''; });
    }
    {
      // The target moves, the page keeps its height: +300 px above it, −300 px below it.
      const tag = `${width}×${height} ${theme} middle, moved at constant height`;
      await page.evaluate(() => document.querySelector('.work-page')!.scrollTo(0, 0));
      await settled(page);
      await frame.locator('#toc a[href="#middle"]').click();
      await page.waitForTimeout(500);
      const tall = await page.locator('.ph-audit__page iframe').evaluate(el => el.getBoundingClientRect().height);
      await frame.evaluate(() => { const up = document.getElementById('grow-middle')!, down = document.getElementById('below-middle')!; up.style.height = `${up.offsetHeight + 300}px`; down.style.height = `${down.offsetHeight - 300}px`; });
      await settled(page);
      const end = await board(page), y = await headingY(page, frame, 'middle');
      const same = await page.locator('.ph-audit__page iframe').evaluate(el => el.getBoundingClientRect().height);
      const seen = { tag, heading: Math.round(y), barBottom: Math.round(end.barBottom), frame: [Math.round(tall), Math.round(same)] };
      results.push(seen); console.error(JSON.stringify(seen));
      ok(Math.abs(tall - same) <= 1, `${tag}: the page keeps its height (${JSON.stringify(seen)})`);
      ok(lands(y, end.barBottom, 'middle'), `${tag}: the heading comes back under the bar (${JSON.stringify(seen)})`);
      await page.waitForTimeout(1600);
      await frame.evaluate(() => { document.getElementById('grow-middle')!.style.height = ''; document.getElementById('below-middle')!.style.height = ''; });
    }
    {
      // Sol's read of 498d76b: after his click on a link, a timer asks for ANOTHER section (more than 1 s after his click,
      // no gesture) and that section then grows. Only the section he clicked may be followed: the view stays.
      const tag = `${width}×${height} ${theme} a timer's scrollIntoView on another section, then growth`;
      await page.evaluate(() => document.querySelector('.work-page')!.scrollTo(0, 0));
      await settled(page);
      const clicked = Date.now();
      await frame.locator('#toc a[href="#middle"]').click();
      await settled(page);
      await page.waitForTimeout(Math.max(0, 1100 - (Date.now() - clicked)));
      const at = await paneScroll(page);
      await frame.evaluate(() => { document.getElementById('end')!.scrollIntoView(); const box = document.getElementById('grow-end')!; box.style.height = `${box.offsetHeight + 700}px`; });
      const after1 = Date.now() - clicked;
      await page.waitForTimeout(900);
      const after = await paneScroll(page);
      results.push({ tag, at, after, after1 }); console.error(JSON.stringify({ tag, at, after, after1 }));
      ok(after1 < 1900 && after === at, `${tag}: the view stays (${at} → ${after}, request at ${after1} ms)`);
      await page.waitForTimeout(1600);
      await frame.evaluate(() => { document.getElementById('grow-end')!.style.height = ''; });
    }
    {
      // Sol's second read: a long smooth scroll asked by the page (after his key in it); his press on the bar stops it.
      const tag = `${width}×${height} ${theme} a press on the bar during the page's smooth scroll`;
      await page.evaluate(() => document.querySelector('.work-page')!.scrollTo(0, 600));
      await settled(page);
      await frame.evaluate(() => document.querySelector<HTMLElement>('#toc a')!.focus({ preventScroll: true })); await page.keyboard.press('x');
      const start = await paneScroll(page);
      await frame.evaluate(() => window.scrollBy({ top: 5000, behavior: 'smooth' }));
      await page.waitForTimeout(150);
      const title = (await page.locator('.ph-bar__title').boundingBox())!;
      await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2);
      await page.mouse.down(); await page.mouse.up();
      await page.waitForTimeout(50);
      const pressed = await paneScroll(page);
      await page.waitForTimeout(1200);
      const later = await paneScroll(page);
      const seen = { tag, start, pressed, later };
      results.push(seen); console.error(JSON.stringify(seen));
      ok(pressed > start && pressed < start + 4900 && Math.abs(later - pressed) <= 1, `${tag}: the view stays where his press stopped it (${JSON.stringify(seen)})`);
    }
    // The page's relative scrolls stay relative: no section gap, at the pane's top and with the bar stuck.
    for (const at of [0, 3000]) {
      for (const by of [0, 8]) {
        const tag = `${width}×${height} ${theme} the page's scrollBy(0, ${by}) from ${at}`;
        await page.evaluate(at => document.querySelector('.work-page')!.scrollTo(0, at), at);
        await settled(page);
        // #398 (Astra's fourth read): the page moves the view only right after his gesture in it: a key in the page first.
        await frame.evaluate(() => document.querySelector<HTMLElement>('#toc a')!.focus({ preventScroll: true })); await page.keyboard.press('x');
        const before = await paneScroll(page);
        await frame.evaluate(by => window.scrollBy(0, by), by);
        await settled(page);
        const moved = (await paneScroll(page)) - before;
        results.push({ tag, moved }); console.error(JSON.stringify({ tag, moved }));
        ok(Math.abs(moved - by) <= 1, `${tag}: the view moves by ${by} px (${moved})`);
      }
    }
    for (const how of ['Right Arrow', 'a click with no pointer event'] as const) {
      // A tab change while the glide runs: Work keeps the place it opened at. The second way reaches the Board with no
      // key and no pointer (as an assistive tool's click): only the frame leaving can stop Home's glide.
      const tag = `${width}×${height} ${theme} ${how} to Work during the glide`;
      if (how !== 'Right Arrow') {
        await page.locator('.ph-tab[data-tab="home"]').click();
        await page.frameLocator('.ph-audit__page iframe').locator('#end').waitFor();
        frame = (await (await page.locator('.ph-audit__page iframe').elementHandle())!.contentFrame())!;
        await frame.waitForFunction(() => document.documentElement.hasAttribute('data-board-doc'));
        await page.waitForFunction(() => document.querySelector('.ph-audit__page iframe')!.getBoundingClientRect().height > 10_000);
      }
      await page.evaluate(() => document.querySelector('.work-page')!.scrollTo(0, 0));
      await settled(page);
      // Where the bar sticks: a switch from past it opens the new tab right under the stuck bar (#398).
      const rest = await board(page).then(b => b.barTop - b.paneTop);
      await frame.locator('#toc a[href="#middle"]').click();
      // Mid-glide, past the bar: Work then opens right under the stuck bar (#398), not at 0.
      await page.waitForFunction(() => document.querySelector<HTMLElement>('.work-page')!.scrollTop > 400, null, { polling: 'raf' });
      if (how === 'Right Arrow') { await page.locator('.ph-tab[data-tab="home"]').focus(); await page.keyboard.press('ArrowRight'); }
      else await page.evaluate(() => document.querySelector<HTMLElement>('.ph-tab[data-tab="work"]')!.click());
      await page.locator('.ph-tabpanel[data-tab="work"]').waitFor();
      await page.waitForTimeout(100);
      const opened = await paneScroll(page);
      await page.waitForTimeout(1200);
      const later = await paneScroll(page);
      results.push({ tag, rest, opened, later }); console.error(JSON.stringify({ tag, rest, opened, later }));
      ok(Math.abs(opened - rest) <= 1 && Math.abs(later - rest) <= 1, `${tag}: Work opens under the stuck bar (${rest}) and stays there (${opened} → ${later})`);
    }
    await context.close();
  }
  // A small move of his own after the glide, with no input event (a scrollbar drag, a focus scroll), at three pixel
  // ratios: the growth that follows leaves the view where he put it.
  for (const ratio of [1, 1.25, 2]) {
    bench.service.displayPreferences.write({ values: { 'master-board.theme': 'light' } });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: ratio, colorScheme: 'light', locale: 'en-US' });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.theme', 'light'); localStorage.setItem('master-board.locale', 'en'); } catch { /* A sandboxed frame. */ } });
    await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/projects/${project.slug}`);
    await page.frameLocator('.ph-audit__page iframe').locator('#end').waitFor();
    const frame = (await (await page.locator('.ph-audit__page iframe').elementHandle())!.contentFrame())!;
    await frame.waitForFunction(() => document.documentElement.hasAttribute('data-board-doc'));
    await page.waitForFunction(() => document.querySelector('.ph-audit__page iframe')!.getBoundingClientRect().height > 10_000);
    const tag = `1440×900 at ratio ${ratio}: a 2 px move of his own, then growth`;
    await frame.locator('#toc a[href="#middle"]').click();
    await page.waitForTimeout(600);
    const aimed = await paneScroll(page);
    await page.evaluate(() => { document.querySelector<HTMLElement>('.work-page')!.scrollTop += 2; });
    await page.waitForTimeout(200);
    const his = await paneScroll(page);
    await frame.evaluate(() => { const box = document.getElementById('grow-middle')!; box.style.height = `${box.offsetHeight + 700}px`; });
    await page.waitForTimeout(900);
    const after = await paneScroll(page);
    const seen = { tag, aimed, his, after };
    results.push(seen); console.error(JSON.stringify(seen));
    ok(his > aimed && Math.abs(after - his) <= 0.5, `${tag}: the view stays where he put it (${JSON.stringify(seen)})`);
    await context.close();
  }
  ok(errors.length === 0, `no page error (${JSON.stringify(errors)})`);
} finally {
  writeFileSync(join(out, 'results.json'), JSON.stringify({ checks, failures, results, errors }, null, 2));
  await browser.close(); await content.close(); await bench.stop();
}
console.error(`project home section link (#398): ${checks - failures.length} of ${checks} checks passed; results in ${out}`);
assert.deepEqual(failures, [], `${failures.length} checks failed:\n${failures.join('\n')}`);
