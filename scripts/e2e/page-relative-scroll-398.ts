import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Frame, type Page } from 'playwright-core';
import type { QuestionDocument } from '../../shared/attention';

/*
 * #398 (Astra's third read of PR 424): a page's relative scroll moves the view by exactly that amount, in the three
 * places a Board page shows: the standalone reader (/artifacts/<id>), the Inbox pane and a project's Home tab.
 * The fixture copies what the live decision page does (learning/board/refonte/stage1/gen3/page6.js):
 *   - « Agrandir » keeps the picture in place with `window.scrollBy(0, d)` (here d = 80);
 *   - « reveal » scrolls by d after a block opens: in a frame as tall as the page (not a Board document) it posts
 *     `master-board:explanation-top` with `vt + d + 16 + scrollY`; elsewhere it calls `scrollBy`.
 * For each place, the view's move after the click is the change of a marker's screen y. And `scrollBy(0, 1.4)` from the
 * page moves the view exactly as the same native `scrollBy` on the view does, at zooms of 100 %, 110 % and 125 %
 * (Chromium rounds once, nothing rounds before).
 * Astra's fourth read: the page moves the view only as the direct result of his gesture in it. A timer alone moves
 * nothing. After « Later » (one move now, three more 400 to 800 ms later), his wheel over the page or a key on the
 * Board keeps his position against the late requests. And a move of ±100,000 px stops at the frame's own edges: its
 * bottom at the view's bottom, its top at the view's top (under the bar on Home).
 * Sol's read of 498d76b: a relative request marked `follow` with no gesture moves nothing; explanation-top follows the
 * same rule (none without his gesture, none after his wheel, clamped to the frame); a smooth scrollBy(0, 0.8) from the
 * page moves the view as the browser's own smooth scrollBy, at 110 % and 125 %.
 * Sol's third read and the coordinator's decision: the Board never moves his focus. Typing in a field inside the page,
 * then a wheel over the page, the Board and (Home) the bar, then typing again: no letter is lost and the focus stays.
 * A real click and Enter still work; after his wheel or key on the Board, late requests move nothing and his next click
 * works again. Known limit, pinned: page code that forges the gesture message scrolls its own frame (clamped), and his
 * key on the Board revokes it. Synthetic data only.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/page-relative-scroll-398.ts --no-write -- --out <dir>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const out = resolve(arg('--out') ?? join(home, 'page-relative-scroll-398'));
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('relative-scroll-398', 'Design worker', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const { startArtifactContent } = await import('../../server/artifact-content');
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});
const COACH = randomUUID();
(bench.service.personalAgents as unknown as { roleOf: (id: string) => string | null }).roleOf = id => (id === COACH ? 'coach' : null);

// The page: the two controls sit 1,000 px down, a marker 400 px under them, 3,000 px of page after it.
const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>'
  + 'body{font:17px/1.5 system-ui;margin:0;padding:20px 24px}.fill{background:linear-gradient(#8881,#8883)}button{font:inherit;padding:8px 14px}'
  + '</style></head><body><main><h1>A synthetic decision page</h1><div class="fill" style="height:1000px">Context</div>'
  + '<p><button id="zoom">Agrandir</button> <button id="reveal">Reveal</button> <button id="later">Later</button> <button id="laterTop">Later top</button> <button id="huge">Huge</button> <input id="field" aria-label="Field"> <a id="tofar" href="#far">To the far section</a></p><div class="fill" style="height:400px"></div>'
  + '<h2 id="mark">Marker</h2><div class="fill" style="height:3000px">Tail</div><h2 id="far">Far section</h2><div class="fill" style="height:1200px">End</div></main><script>'
  + "document.getElementById('zoom').addEventListener('click', function () { window.scrollBy(0, 80); });"
  + "document.getElementById('reveal').addEventListener('click', function () {"
  + "  var io = new IntersectionObserver(function (entries) { io.disconnect(); var vt = entries[0].intersectionRect.top, d = 80;"
  + "    var tall = window.parent !== window && !document.documentElement.hasAttribute('data-board-doc');"
  + "    if (tall) parent.postMessage({ type: 'master-board:explanation-top', top: Math.round(vt + d + 16 + window.scrollY) }, '*');"
  + "    else window.scrollBy({ top: d, behavior: 'instant' }); });"
  + "  io.observe(document.querySelector('main')); });"
  + "document.getElementById('later').addEventListener('click', function () { window.scrollBy(0, 80);"
  + "  [400, 600, 800].forEach(function (ms) { setTimeout(function () { window.scrollBy(0, 80); }, ms); }); });"
  // page6's reveal, by any amount: explanation-top in a frame as tall as the page, scrollBy elsewhere.
  + "function revealBy(d) { var io = new IntersectionObserver(function (entries) { io.disconnect(); var vt = entries[0].intersectionRect.top;"
  + "  var tall = window.parent !== window && !document.documentElement.hasAttribute('data-board-doc');"
  + "  if (tall) parent.postMessage({ type: 'master-board:explanation-top', top: Math.round(vt + d + 16 + window.scrollY) }, '*');"
  + "  else window.scrollBy({ top: d, behavior: 'instant' }); }); io.observe(document.querySelector('main')); }"
  + "document.getElementById('laterTop').addEventListener('click', function () { revealBy(80);"
  + "  [400, 600, 800].forEach(function (ms) { setTimeout(function () { revealBy(80); }, ms); }); });"
  + "document.getElementById('huge').addEventListener('click', function () { revealBy(1000000); });"
  // Sol's fourth read: in a dark frame (the Board's theme is part of the frame's address), a timer asks for +240 px 300 ms
  // after load (the frame has its full height by then, so the request goes to the Board).
  + "if (/[?&]theme=dark/.test(location.search)) addEventListener('load', function () { setTimeout(function () { window.scrollBy(0, 240); }, 300); });"
  + '</script></body></html>';
const pageRecord = bench.service.pages.publish({ id: 'relative-scroll-398', title: 'Synthetic decision page', project: 'none', purpose: 'decide', origin: 'work', reason: 'asked', html } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });

// The Inbox pane: a decision card whose context links the page.
const link = `${bench.base}/artifacts/${pageRecord.id}`;
const document: QuestionDocument = { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic decision', ask: 'Choose one.',
  comesFrom: 'Goal: a synthetic decision.', standsNow: `Page: ${link}`, accepts: { text: true }, context: [{ type: 'text', md: `[Page](${link})` }],
  options: [{ id: 'a', label: 'Option A' }, { id: 'b', label: 'Option B' }] } as never;
const card = bench.service.attention.ask({ sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-relative-scroll', attribution: 'confirmed-transcript' as const }, { requestId: randomUUID(), document });

// The Home tab: a project whose audit page is the same page.
const store = bench.service.store;
const project = store.workProjects.create('Synthetic relative scroll', '');
const { runProjectTool } = await import('../../server/project-tool');
const service = bench.service;
runProjectTool({ action: 'home', project: project.slug, page: pageRecord.id }, `claude:${COACH}`, {
  projects: store.workProjects, sources: () => service.projectSources(), link: (id, input, by) => service.linkProject(id, input, by),
  addTodo: todo => service.workBoard.write(todo, service.notes), origin: bench.base, plans: store.plans, planView: ref => service.planView(ref),
  agentName: actor => service.planDeps().agentName(actor), todos: service.workBoard });

const PLACES = {
  reader: { url: `/artifacts/${pageRecord.id}`, frame: 'iframe.pages-frame' },
  inbox: { url: `/inbox/${encodeURIComponent(card.id)}`, frame: '.inbox-page-pane .pages-frame' },
  home: { url: `/projects/${project.slug}`, frame: '.ph-audit__page iframe' },
} as const;

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
const errors: string[] = [], results: Record<string, unknown>[] = [], failures: string[] = [];
let checks = 0;
const ok = (value: unknown, message: string) => { checks++; if (!value) failures.push(message); };

/** The marker's y on the Board's screen: the frame's top plus its y in the frame (a Board document reports its page y). */
async function markerY(page: Page, frame: Frame, selector: string) {
  const top = await page.locator(selector).evaluate(el => el.getBoundingClientRect().top);
  return top + await frame.evaluate(() => { const r = document.getElementById('mark')!.getBoundingClientRect(); return document.documentElement.hasAttribute('data-board-doc') ? r.top + scrollY : r.top; });
}
/** The view that scrolls the frame: its nearest scrolling ancestor, or the window. Returns its name and position. */
const viewOf = (page: Page, selector: string) => page.locator(selector).evaluate(el => {
  let s = el.parentElement;
  while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement;
  return s ? { name: s.className, top: s.scrollTop } : { name: 'window', top: window.scrollY };
});
const nativeBy = (page: Page, selector: string, by: number) => page.locator(selector).evaluate((el, by) => {
  let s = el.parentElement;
  while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement;
  if (s) s.scrollBy({ top: by, behavior: 'instant' }); else window.scrollBy({ top: by, behavior: 'instant' });
}, by);

async function open(place: keyof typeof PLACES, using = browser, theme: 'light' | 'system' = 'light') {
  bench.resetDisplay({ 'master-board.theme': theme, 'master-board:inbox-view': 'card' });
  const context = await using.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', locale: 'en-US' });
  await context.addInitScript('window.__name = (f) => f');
  await context.addInitScript(theme => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board:inbox-view', 'card'); localStorage.setItem('master-board.theme', theme); } catch { /* A sandboxed frame. */ } }, theme);
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => errors.push(`${place}: ${error.message}`));
  await page.goto(`${bench.base}${PLACES[place].url}`);
  await page.locator(PLACES[place].frame).waitFor();
  await page.frameLocator(PLACES[place].frame).locator('#mark').waitFor();
  const frame = (await (await page.locator(PLACES[place].frame).elementHandle())!.contentFrame())!;
  if (place === 'home') await frame.waitForFunction(() => document.documentElement.hasAttribute('data-board-doc'));
  await page.waitForFunction(selector => document.querySelector(selector)!.getBoundingClientRect().height > 4000, PLACES[place].frame);
  return { context, page, frame };
}
/** Puts a control of the page 300 px under the view's top, by a native scroll of the view (above any sticky bar). */
async function bring(page: Page, frame: Frame, selector: string, id: string) {
  const y = await frame.evaluate(id => { const r = document.getElementById(id)!.getBoundingClientRect(); return document.documentElement.hasAttribute('data-board-doc') ? r.top + scrollY : r.top; }, id);
  await page.locator(selector).evaluate((el, y) => {
    let s = el.parentElement;
    while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement;
    const delta = el.getBoundingClientRect().top + y - (s ? s.getBoundingClientRect().top : 0) - 300;
    if (s) s.scrollTop += delta; else window.scrollBy(0, delta);
  }, y);
}
/** The view at rest: no move for 300 ms (at most 3 s). */
async function rest(page: Page, selector: string) {
  let last = NaN, still = 0;
  for (let i = 0; i < 30 && still < 3; i++) { await page.waitForTimeout(100); const now = (await viewOf(page, selector)).top; still = now === last ? still + 1 : 0; last = now; }
}

try {
  for (const place of ['reader', 'inbox', 'home'] as const) {
    const { context, page, frame } = await open(place);
    const selector = PLACES[place].frame;
    {
      // Typing in a field inside the page, then his wheel over the page, over the Board (the sidebar) and, on Home, over
      // the bar: the focus stays in the field and the next letters land after the first ones.
      const tag = `${place}: typing in the page across his wheels`;
      await bring(page, frame, selector, 'field');
      // In the reader, the first click in a page loses its focus on main too (not this ticket): a first click, a
      // pause, then the click that types.
      await frame.locator('#field').click();
      await page.waitForTimeout(1500);
      const live = (await (await page.locator(selector).elementHandle())!.contentFrame())!;
      if (live !== frame) console.error('frame replaced after the first click', place);
      await frame.locator('#field').click();
      await page.keyboard.type('ab');
      const typed = await frame.evaluate(() => ({ value: (document.getElementById('field') as HTMLInputElement).value, focused: document.activeElement?.id }));
      console.error('typed', place, JSON.stringify(typed));
      const box = (await page.locator(selector).boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, Math.max(box.y, 0) + 300); await page.mouse.wheel(0, 120); await page.waitForTimeout(200);
      await page.mouse.move(120, 600); await page.mouse.wheel(0, 120); await page.waitForTimeout(200);
      if (place === 'home') { const bar = (await page.locator('.ph-bar__title').boundingBox())!; await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2); await page.mouse.wheel(0, -120); await page.waitForTimeout(200); }
      await page.keyboard.type('cd');
      const field = await frame.evaluate(() => ({ value: (document.getElementById('field') as HTMLInputElement).value, focused: document.activeElement?.id, frameFocused: document.hasFocus() }));
      const boardFocus = await page.evaluate(selector => document.activeElement === document.querySelector(selector), selector);
      results.push({ tag, ...field, boardFocus }); console.error(JSON.stringify({ tag, ...field, boardFocus }));
      ok(field.value === 'abcd' && field.focused === 'field' && boardFocus, `${tag}: no letter lost, the focus stays in the field (${JSON.stringify({ ...field, boardFocus })})`);
      await frame.evaluate(() => { (document.getElementById('field') as HTMLInputElement).value = ''; (document.getElementById('field') as HTMLInputElement).blur(); });
    }
    {
      // Enter on « Agrandir » (the focus put on it by the page, then his key): +80 px.
      const tag = `${place}: Enter on « Agrandir »`;
      await frame.evaluate(() => document.getElementById('zoom')!.focus({ preventScroll: true }));
      await rest(page, selector);
      const before = await markerY(page, frame, selector);
      await page.keyboard.press('Enter');
      await rest(page, selector);
      const moved = before - await markerY(page, frame, selector);
      results.push({ tag, moved }); console.error(JSON.stringify({ tag, moved }));
      ok(Math.abs(moved - 80) <= 1, `${tag}: the view moves by 80 px (${moved})`);
    }
    for (const control of ['zoom', 'reveal'] as const) {
      const tag = `${place}: « ${control === 'zoom' ? 'Agrandir' : 'reveal'} » asks for +80 px`;
      // The control in view (a native scroll of the view, as Playwright does), then a real click.
      await bring(page, frame, selector, `${control}`);
      await rest(page, selector);
      const before = await markerY(page, frame, selector), view = await viewOf(page, selector);
      await frame.locator(`#${control}`).click();
      await rest(page, selector);
      const moved = before - await markerY(page, frame, selector);
      const seen = { tag, view: view.name, moved: Math.round(moved * 100) / 100 };
      results.push(seen); console.error(JSON.stringify(seen));
      ok(Math.abs(moved - 80) <= 1, `${tag}: the view moves by 80 px (${JSON.stringify(seen)})`);
    }
    {
      // A timer alone (no gesture of his for more than a second): nothing moves.
      const tag = `${place}: a timer asks for +240 px`;
      await page.waitForTimeout(1200);
      const at = (await viewOf(page, selector)).top;
      await frame.evaluate(() => { setTimeout(() => window.scrollBy(0, 240), 50); });
      await page.waitForTimeout(500);
      const moved = (await viewOf(page, selector)).top - at;
      results.push({ tag, moved }); console.error(JSON.stringify({ tag, moved }));
      ok(moved === 0, `${tag}: the view does not move (${moved})`);
    }
    {
      // A relative request marked follow, with no gesture: nothing moves. And explanation-top with no gesture.
      await page.waitForTimeout(1200);
      for (const [name, post] of [['view-scroll {by: 300, follow: true}', 'follow'], ['explanation-top 240 px down', 'top']] as const) {
        const tag = `${place}: ${name} with no gesture`;
        const at = (await viewOf(page, selector)).top;
        const visible = await page.locator(selector).evaluate(el => {
          let s = el.parentElement;
          while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement;
          return (s ? s.getBoundingClientRect().top : 0) - el.getBoundingClientRect().top;
        });
        await frame.evaluate(({ post, visible }) => {
          if (post === 'follow') parent.postMessage({ type: 'master-board:view-scroll', by: 300, follow: true, aim: 1 }, '*');
          else parent.postMessage({ type: 'master-board:explanation-top', top: Math.round(visible + 16 + 240) }, '*');
        }, { post, visible });
        await page.waitForTimeout(500);
        const moved = (await viewOf(page, selector)).top - at;
        results.push({ tag, moved }); console.error(JSON.stringify({ tag, moved }));
        ok(moved === 0, `${tag}: the view does not move (${moved})`);
      }
    }
    for (const [button, how] of [['later', 'wheel over the page'], ['later', 'key on the Board'], ['later', 'wheel over the Board'], ['laterTop', 'wheel over the page']] as const) {
      // « Later »: one move at once (his click), then three late requests. His own action in between wins.
      // « Later top » does the same through explanation-top (a frame as tall as the page) or scrollBy (Home).
      const tag = `${place}: « ${button === 'later' ? 'Later' : 'Later top'} », then his ${how}`;
      await bring(page, frame, selector, `${button}`);
      await rest(page, selector);
      const start = (await viewOf(page, selector)).top;
      await frame.locator(`#${button}`).click();
      await page.waitForTimeout(150);
      const first = (await viewOf(page, selector)).top - start;
      if (how === 'wheel over the page') {
        const box = (await page.locator(selector).boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, Math.max(box.y, 0) + 200);
        await page.mouse.wheel(0, -320);
      } else if (how === 'wheel over the Board') {
        await page.mouse.move(120, 600); await page.mouse.wheel(0, -320);
      } else {
        await page.evaluate(() => { const own = [...document.querySelectorAll<HTMLElement>('button, textarea, input')].find(el => !el.closest('iframe') && el.offsetParent); own?.focus({ preventScroll: true }); });
        await page.keyboard.press('x');
      }
      await page.waitForTimeout(200);
      const his = (await viewOf(page, selector)).top;
      await page.waitForTimeout(1200);
      const after = (await viewOf(page, selector)).top;
      const seen = { tag, first, his, after };
      results.push(seen); console.error(JSON.stringify(seen));
      ok(Math.abs(first - 80) <= 1, `${tag}: his click moves the view 80 px (${JSON.stringify(seen)})`);
      ok(after === his, `${tag}: the late requests keep his position (${JSON.stringify(seen)})`);
      // His next click in the page works again.
      await bring(page, frame, selector, 'zoom');
      await rest(page, selector);
      const before = await markerY(page, frame, selector);
      await frame.locator('#zoom').click();
      await rest(page, selector);
      const again = before - await markerY(page, frame, selector);
      ok(Math.abs(again - 80) <= 1, `${tag}: then his click on « Agrandir » moves the view 80 px (${again})`);
    }
    {
      // Known limit, pinned: page code forges the gesture message (more than 1 s after his last real click), then asks
      // for +240 px: the view moves, as docs/agent-pages.md says. His key on the Board revokes it: the same request, with
      // no new gesture message, moves nothing.
      const tag = `${place}: known limit, a forged gesture message`;
      await bring(page, frame, selector, 'zoom');
      await rest(page, selector);
      await frame.locator('#zoom').click();
      await rest(page, selector);
      await page.waitForTimeout(1200);
      let at = (await viewOf(page, selector)).top;
      await frame.evaluate(() => { parent.postMessage({ type: 'master-board:gesture' }, '*'); window.scrollBy(0, 240); });
      await rest(page, selector);
      const forged = (await viewOf(page, selector)).top - at;
      await page.evaluate(() => { const own = [...document.querySelectorAll<HTMLElement>('button, textarea, input')].find(el => !el.closest('iframe') && el.offsetParent); own?.focus({ preventScroll: true }); });
      await page.keyboard.press('Shift');
      at = (await viewOf(page, selector)).top;
      await frame.evaluate(() => window.scrollBy(0, 240));
      await page.waitForTimeout(500);
      const after = (await viewOf(page, selector)).top - at;
      results.push({ tag, forged, after }); console.error(JSON.stringify({ tag, forged, after }));
      ok(Math.abs(forged - 240) <= 1, `${tag}: the forged message lets the page move its view (${forged})`);
      ok(after === 0, `${tag}: after his key on the Board, the page moves nothing (${after})`);
    }
    {
      // His click on « Huge » asks for 1,000,000 px (explanation-top in a frame as tall as the page, scrollBy on Home):
      // the move stops at the frame's bottom.
      const tag = `${place}: « Huge » (+1,000,000 px on his click)`;
      await bring(page, frame, selector, 'huge');
      await rest(page, selector);
      await frame.locator('#huge').click();
      await rest(page, selector);
      const edge = await page.locator(selector).evaluate(el => {
        let s = el.parentElement;
        while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement;
        const b = s!.getBoundingClientRect();
        return { frameBottom: Math.round(el.getBoundingClientRect().bottom), viewBottom: Math.round(b.top + s!.clientTop + s!.clientHeight) };
      });
      results.push({ tag, ...edge }); console.error(JSON.stringify({ tag, ...edge }));
      ok(Math.abs(edge.frameBottom - edge.viewBottom) <= 1, `${tag}: the move stops at the frame's bottom (${JSON.stringify(edge)})`);
    }
    for (const by of [100_000, -100_000]) {
      // His key in the page, then a huge move: it stops at the frame's own edge.
      const tag = `${place}: scrollBy(0, ${by})`;
      await frame.evaluate(() => document.getElementById('zoom')!.focus({ preventScroll: true })); await page.keyboard.press('x');
      await frame.evaluate(by => window.scrollBy(0, by), by);
      await rest(page, selector);
      const edge = await page.locator(selector).evaluate((el, home) => {
        let s = el.parentElement;
        while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement;
        const f = el.getBoundingClientRect(), b = s!.getBoundingClientRect();
        const top = home ? document.querySelector('.ph-bar')!.getBoundingClientRect().bottom : b.top + s!.clientTop;
        return { frameTop: f.top, frameBottom: f.bottom, viewTop: top, viewBottom: b.top + s!.clientTop + s!.clientHeight };
      }, place === 'home');
      const seen = { tag, ...Object.fromEntries(Object.entries(edge).map(([k, v]) => [k, Math.round(v)])) };
      results.push(seen); console.error(JSON.stringify(seen));
      ok(by > 0 ? Math.abs(edge.frameBottom - edge.viewBottom) <= 1 : Math.abs(edge.frameTop - edge.viewTop) <= 1, `${tag}: the move stops at the frame's ${by > 0 ? 'bottom' : 'top'} (${JSON.stringify(seen)})`);
    }
    await context.close();
  }
  // Sol's fourth read. (1) A new frame never inherits the old one's gesture: his click in a field, then the system theme
  // turns dark within the second; the new (dark) frame's timer at load asks for +240 px: nothing moves. (2) Pinned: with
  // no click and no key for 6.5 s (no user activation), a forged gesture message and a request move nothing.
  for (const place of ['reader', 'inbox', 'home'] as const) {
    {
      const { context, page, frame } = await open(place, browser, 'system');
      const selector = PLACES[place].frame;
      const tag = `${place}: his click, then the theme turns dark; the new frame's timer asks for +240 px`;
      // The view's own scrollBy and scrollTo count the moves the Board makes (a theme change can re-lay the pane out, so
      // its position alone does not tell).
      await page.locator(selector).evaluate(el => {
        let s = el.parentElement;
        while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement;
        const view = (s ?? window) as HTMLElement & { __moves?: number };
        view.__moves = 0;
        for (const name of ['scrollBy', 'scrollTo'] as const) { const own = view[name].bind(view) as (...args: unknown[]) => void; (view as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => { view.__moves!++; own(...args); }; }
        (window as unknown as { __view: unknown }).__view = view;
      });
      await bring(page, frame, selector, 'field');
      await frame.locator('#field').click();
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForFunction(selector => /theme=dark/.test(document.querySelector<HTMLIFrameElement>(selector)?.src ?? ''), selector);
      await page.waitForTimeout(1500);
      const moves = await page.evaluate(() => (window as unknown as { __view: { __moves: number } }).__view.__moves);
      results.push({ tag, moves }); console.error(JSON.stringify({ tag, moves }));
      ok(moves === 0, `${tag}: the Board makes no move for the new frame (${moves})`);
      await context.close();
    }
    for (const motion of place === 'home' ? ['smooth scrollBy(0, 2600)', 'a section link'] as const : ['smooth scrollBy(0, 2600)'] as const) {
      // Sol's fifth read: a motion the page asked for (after his key or click) is running when the theme changes (the frame
      // is replaced); his Shift on the Board then. The motion stops, and the view stays where it stopped.
      const { context, page, frame } = await open(place, browser, 'system');
      const selector = PLACES[place].frame;
      const tag = `${place}: ${motion}, the theme changes during it, then Shift on the Board`;
      await bring(page, frame, selector, 'zoom');
      await rest(page, selector);
      const start = (await viewOf(page, selector)).top;
      if (motion === 'a section link') await frame.locator('#tofar').click();
      else {
        await frame.evaluate(() => document.getElementById('zoom')!.focus({ preventScroll: true })); await page.keyboard.press('x');
        await frame.evaluate(() => window.scrollBy({ top: 2600, behavior: 'smooth' }));
      }
      await page.waitForTimeout(motion === 'a section link' ? 60 : 120);
      await page.emulateMedia({ colorScheme: 'dark' });
      // The position when the frame is replaced (the fixture keeps its height: nothing is added to the page).
      await page.waitForFunction(selector => /theme=dark/.test(document.querySelector<HTMLIFrameElement>(selector)?.src ?? ''), selector, { polling: 'raf' });
      await page.waitForTimeout(100);
      const replaced = (await viewOf(page, selector)).top;
      await page.evaluate(() => { const own = [...document.querySelectorAll<HTMLElement>('button, textarea, input')].find(el => !el.closest('iframe') && el.offsetParent); own?.focus({ preventScroll: true }); });
      await page.keyboard.press('Shift');
      await page.waitForTimeout(1500);
      const later = (await viewOf(page, selector)).top;
      const seen = { tag, start, replaced, later };
      results.push(seen); console.error(JSON.stringify(seen));
      // No absolute threshold: a theme change re-lays the pane out (the Inbox pane may go back to its top, the reader may
      // keep the content under the frame in place), so only the moves after the replacement are his page's.
      ok(Math.abs(later - replaced) <= 1, `${tag}: no move after the frame is replaced (${JSON.stringify(seen)})`);
      await context.close();
    }
    {
      const { context, page, frame } = await open(place);
      const selector = PLACES[place].frame;
      const tag = `${place}: no activation for 6.5 s, a forged gesture message and +240 px`;
      // Playwright's evaluate runs as a user gesture (it gives activation for about 5 s): the page's own timer forges the
      // message 6.5 s later, and nothing is evaluated in between.
      const at = (await viewOf(page, selector)).top;
      await frame.evaluate(() => { setTimeout(() => { parent.postMessage({ type: 'master-board:gesture' }, '*'); window.scrollBy(0, 240); }, 6500); });
      await page.waitForTimeout(7500);
      const moved = (await viewOf(page, selector)).top - at;
      results.push({ tag, moved }); console.error(JSON.stringify({ tag, moved }));
      ok(moved === 0, `${tag}: the view does not move (${moved})`);
      await context.close();
    }
  }
  // Decimals: the page's scrollBy(0, 1.4) moves the view as the native scrollBy(0, 1.4) on that view does. A zoom of
  // 110 % or 125 % is a browser started at that device scale: only then are scroll offsets fractional (a context's
  // deviceScaleFactor keeps them whole). At 125 %, the native move is 1.6 px.
  for (const ratio of [1, 1.1, 1.25]) {
    const zoomed = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check', `--force-device-scale-factor=${ratio}`] });
    for (const place of ['reader', 'inbox', 'home'] as const) {
      const { context, page, frame } = await open(place, zoomed);
      const selector = PLACES[place].frame;
      const tag = `${place} at ratio ${ratio}: scrollBy(0, 1.4)`;
      await nativeBy(page, selector, 600);
      await rest(page, selector);
      let at = (await viewOf(page, selector)).top;
      await nativeBy(page, selector, 1.4);
      await rest(page, selector);
      const native = (await viewOf(page, selector)).top - at;
      // His key in the page first: the page moves the view only right after his gesture.
      await frame.evaluate(() => document.getElementById('zoom')!.focus({ preventScroll: true })); await page.keyboard.press('x');
      at = (await viewOf(page, selector)).top;
      await frame.evaluate(() => window.scrollBy(0, 1.4));
      await rest(page, selector);
      const through = (await viewOf(page, selector)).top - at;
      const seen = { tag, native, through };
      results.push(seen); console.error(JSON.stringify(seen));
      ok(native > 0 && Math.abs(through - native) < 0.01, `${tag}: the page's move equals the native move (${JSON.stringify(seen)})`);
      {
        // The same, animated, by less than 1 px (Sol's read: 0.91 and 0.80 px natively at 110 % and 125 %, 0 px from the
        // page on Home): the page's smooth scrollBy moves the view as the browser's own smooth scrollBy.
        const tag = `${place} at ratio ${ratio}: smooth scrollBy(0, 0.8)`;
        let at = (await viewOf(page, selector)).top;
        await page.locator(selector).evaluate(el => {
          let s = el.parentElement;
          while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement;
          (s ?? window).scrollBy({ top: 0.8, behavior: 'smooth' });
        });
        await rest(page, selector);
        const native = (await viewOf(page, selector)).top - at;
        await frame.evaluate(() => document.getElementById('zoom')!.focus({ preventScroll: true })); await page.keyboard.press('x');
        at = (await viewOf(page, selector)).top;
        await frame.evaluate(() => window.scrollBy({ top: 0.8, behavior: 'smooth' }));
        await rest(page, selector);
        const through = (await viewOf(page, selector)).top - at;
        const seen = { tag, native, through };
        results.push(seen); console.error(JSON.stringify(seen));
        ok(native > 0 && Math.abs(through - native) < 0.01, `${tag}: the page's animated move equals the browser's (${JSON.stringify(seen)})`);
      }
      await context.close();
    }
    await zoomed.close();
  }
  ok(errors.length === 0, `no page error (${JSON.stringify(errors)})`);
} finally {
  writeFileSync(join(out, 'results.json'), JSON.stringify({ checks, failures, results, errors }, null, 2));
  await browser.close(); await content.close(); await bench.stop();
}
console.error(`page relative scroll (#398): ${checks - failures.length} of ${checks} checks passed; results in ${out}`);
assert.deepEqual(failures, [], `${failures.length} checks failed:\n${failures.join('\n')}`);
