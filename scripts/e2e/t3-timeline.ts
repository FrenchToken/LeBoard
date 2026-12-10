import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page, type Route } from 'playwright-core';
import type { T3ThreadView, T3WorkGroup } from '../../shared/t3-chat';
import { realView, streamingViews, syntheticView } from '../../tests/fixtures/t3-views';

/*
 * #530, slice 2b: the read-only T3 Code thread view (`/t3/threads/:id`) on a throwaway Board (temporary HOME, no T3 Code,
 * no token). The fixture threads reach the page through a fake route (Playwright answers `/api/t3/threads/...`); the
 * « not connected » case goes to the bench's own route, which holds no token and never calls T3 Code.
 * Checks, at 1440 and 900 px, light and dark: no sideways scroll; no text under 14 px; opening a fold, a group or a
 * command does not move the rows above it nor scroll the page; a streaming message replaces its text in place and the
 * rows above it do not move.
 * Slice 2c: the header shows the thread title (the id only in its tooltip); a fold with one work group is one row that
 * opens straight to its commands; titles in French; opened commands and « + N more » survive closing the fold; a
 * « not connected » page reads the snapshot again every 30 s while visible (a fake clock), and stops once connected.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/t3-timeline.ts --no-write -- --out <dir>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat bench launcher.');
const { Bench } = await import('../chat-bench/server');
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? resolve(process.argv[outAt + 1]) : null;
if (out) mkdirSync(out, { recursive: true });

const bench = new Bench(home);
await bench.start(resolve(process.env.CHAT_BENCH_DIST!));
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const STREAM_ID = 'thread:project:00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-0000000000aa';
const OFFLINE_ID = 'thread:project:00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-0000000000bb';
const real = realView();
const synthetic = syntheticView();
const frames = streamingViews().map(view => ({ ...view, threadId: STREAM_ID, timeline: { ...view.timeline!, threadId: STREAM_ID } }));
const MANY_ID = 'thread:project:00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-0000000000cc';
const POLL_ID = 'thread:project:00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-0000000000dd';
/** The synthetic turn with eight commands in its one group: « + 2 more » shows. */
const many: T3ThreadView = (() => {
  const timeline = structuredClone(synthetic.timeline!);
  const group = timeline.rows.find((row): row is T3WorkGroup => row.kind === 'work-group')!;
  group.tools = Array.from({ length: 8 }, (_, index) => ({ ...group.tools[index % 2]!, id: `${group.tools[index % 2]!.id}-${index}` }));
  group.counts = [{ action: 'command', count: 8 }];
  group.summary = 'Ran 8 commands';
  return { ...synthetic, threadId: MANY_ID, timeline: { ...timeline, threadId: MANY_ID } };
})();
const FIXED = new Map<string, T3ThreadView>([[real.threadId, real], [synthetic.threadId, synthetic], [MANY_ID, many]]);
/** The poll thread answers « not connected » until the test stores a token, then the synthetic turn. */
let tokenStored = false;
const pollSnapshots: number[] = [];
const pollView = (): T3ThreadView => tokenStored
  ? { ...synthetic, threadId: POLL_ID, timeline: { ...synthetic.timeline!, threadId: POLL_ID } }
  : { threadId: POLL_ID, engine: { state: 'not-connected', reason: 'no-token', message: 'The Board holds no T3 Code token yet.' }, timeline: null };

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
const errors: string[] = [];
const results: string[] = [];
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

/** The stream of the streaming thread: each reconnect of its EventSource takes the next frame, once the test releases it. */
let frameAt = 0;
let release: (() => void) | null = null;
let released = 0;
const streamRequests: string[] = [];
async function fakeT3(route: Route) {
  const url = new URL(route.request().url());
  const match = /^\/api\/t3\/threads\/([^/]+)(\/events)?$/.exec(url.pathname);
  const id = match ? decodeURIComponent(match[1]) : '';
  if (match?.[2]) streamRequests.push(id);
  if (id === POLL_ID) {
    if (match![2]) return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: 'retry: 600000\n\n' });
    pollSnapshots.push(Date.now());
    return route.fulfill({ json: pollView() });
  }
  if (id === STREAM_ID) {
    if (!match![2]) return route.fulfill({ json: frames[0] });
    // Hold the request until the test releases the next frame; then send it and end, so EventSource reconnects.
    if (released <= frameAt) await new Promise<void>(done => { release = done; });
    frameAt += 1;
    const view = frames[Math.min(frameAt, frames.length - 1)]!;
    return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }, body: `retry: 50\n\nevent: thread\ndata: ${JSON.stringify(view)}\n\n` });
  }
  const view = FIXED.get(id);
  if (!view) return route.fallback();
  if (match![2]) return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: 'retry: 600000\n\n' });
  return route.fulfill({ json: view });
}
const next = () => { released += 1; const go = release; release = null; go?.(); };

async function open(threadId: string, width: number, height: number, theme: 'light' | 'dark', locale: 'en' | 'fr' = 'en', options: { clock?: boolean; observer?: boolean } = {}) {
  bench.resetDisplay({ 'master-board.theme': theme });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: 'reduce' });
  if (options.clock) await context.clock.install();
  if (options.observer) await context.addCookies([{ name: 'mb_observer', value: '1', url: bench.base }]);
  await context.addInitScript('globalThis.__name = value => value;');
  await context.addInitScript(([theme, locale]) => { localStorage.setItem('master-board.locale', locale); localStorage.setItem('master-board.theme', theme); }, [theme, locale] as const);
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  // Nothing of this page needs usage; its readers stay unasked here.
  await page.route('**/api/usage**', route => route.abort());
  await page.route('**/api/t3/threads/**', fakeT3);
  await page.goto(`${bench.base}/t3/threads/${encodeURIComponent(threadId)}`);
  await page.locator('[data-t3-view="ready"]').waitFor({ timeout: 20000 });
  await page.waitForTimeout(300);
  return { context, page };
}

/** No sideways scroll, and every visible text in the view at 14 px or more. */
async function readable(page: Page, label: string) {
  const r = await page.evaluate(() => {
    const view = document.querySelector('.t3view')!;
    const small: string[] = [];
    for (const el of view.querySelectorAll<HTMLElement>('*')) {
      const own = [...el.childNodes].some(node => node.nodeType === 3 && node.textContent!.trim());
      if (!own) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.height < 2 || getComputedStyle(el).visibility === 'hidden' || el.closest('.sr-only')) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size < 14) small.push(`${el.className || el.tagName} ${size}px «${el.textContent!.trim().slice(0, 30)}»`);
    }
    const scroll = document.querySelector<HTMLElement>('[data-t3-scroll]')!;
    // The page's bell sits over the top-right corner: the title row must keep clear of it.
    const bell = document.querySelector('.nv-bell')?.getBoundingClientRect();
    const row = document.querySelector('.t3view__head-row')!;
    const content = [...row.children].map(el => el.getBoundingClientRect()).filter(box => box.width > 0);
    const underBell = bell ? content.some(box => box.right > bell.left && box.left < bell.right && box.bottom > bell.top && box.top < bell.bottom) : false;
    return { small, docWide: document.documentElement.scrollWidth - innerWidth, paneWide: scroll.scrollWidth - scroll.clientWidth, underBell };
  });
  assert.equal(r.underBell, false, `${label}: the title row keeps clear of the bell`);
  assert.deepEqual(r.small, [], `${label}: no text under 14 px`);
  assert.ok(r.docWide <= 1, `${label}: the page has no sideways scroll (${r.docWide})`);
  assert.ok(r.paneWide <= 1, `${label}: the timeline has no sideways scroll (${r.paneWide})`);
}

/** The top of each row, the page scroll and the timeline scroll. */
const geometry = (page: Page) => page.evaluate(() => ({
  rows: [...document.querySelectorAll<HTMLElement>('[data-t3-row]')].map(el => [el.dataset.rowId!, Math.round(el.getBoundingClientRect().top)] as const),
  page: document.scrollingElement!.scrollTop,
  pane: document.querySelector<HTMLElement>('[data-t3-scroll]')!.scrollTop,
}));

/** Click `target`; every row above `anchorRowId` (and that row) keeps its top; nothing scrolls. */
async function clickKeeps(page: Page, target: string, anchorRowId: string, label: string) {
  const before = await geometry(page);
  await page.locator(target).first().click();
  await page.waitForTimeout(150);
  const after = await geometry(page);
  const upTo = (rows: readonly (readonly [string, number])[]) => rows.slice(0, rows.findIndex(([id]) => id === anchorRowId) + 1);
  assert.deepEqual(upTo(after.rows), upTo(before.rows), `${label}: the rows above and the clicked row did not move`);
  assert.equal(after.page, 0, `${label}: the page did not scroll`);
  assert.equal(after.pane, before.pane, `${label}: the timeline did not scroll`);
}

const shot = async (page: Page, name: string) => { if (out) await page.screenshot({ path: join(out, `${name}.png`) }); };

try {
  // 1. The synthetic settled turn: folded by default, then the fold, the group and the failed command opened.
  for (const [width, height] of [[1440, 900], [900, 900]] as const) for (const theme of ['light', 'dark'] as const) {
    const label = `synthetic ${width} ${theme}`;
    const { context, page } = await open(synthetic.threadId, width, height, theme);
    assert.deepEqual(await page.locator('[data-t3-row]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.t3Row)), ['message', 'turn-fold', 'message'], `${label}: the run is folded`);
    assert.match((await page.locator('[data-t3-fold]').innerText()).replace(/\s+/g, ' '), /Worked for 2m 54s · Ran 2 commands Failed/u);
    await readable(page, `${label} folded`);
    // Header: the thread title; the raw id only in the title's tooltip.
    assert.equal(await page.locator('[data-t3-title]').innerText(), 'scratch thread', `${label}: the header names the thread`);
    assert.ok((await page.locator('[data-t3-title]').getAttribute('title'))!.includes(synthetic.threadId), `${label}: the id is in the tooltip`);
    assert.equal(await page.locator('.t3view__head').evaluate((el, id) => el.textContent!.includes(id), synthetic.threadId), false, `${label}: no raw id on screen`);
    await clickKeeps(page, '[data-t3-fold]', 'turn-fold:run-0001', `${label}: open the fold`);
    // One row: the fold opens straight to the command rows; no group row in between.
    assert.equal(await page.locator('[data-t3-group]').count(), 0, `${label}: one row, no group row`);
    assert.deepEqual(await page.locator('[data-t3-fold-box] .t3tl__tool-label').allInnerTexts(), ['Ran ls', 'Failed python3']);
    await clickKeeps(page, '[data-t3-tool="item-cmd-python"] .t3tl__tool-head', 'turn-fold:run-0001', `${label}: open a command`);
    const output = await page.locator('[data-t3-output="item-cmd-python"]').innerText();
    assert.match(output, /\$ python3 check\.py/u);
    assert.match(output, /FileNotFoundError/u);
    assert.match(output, /Exit code 1/u);
    await readable(page, `${label} opened`);
    await shot(page, `synthetic-open-${width}-${theme}`);
    // The opened command survives closing and reopening the fold.
    await page.locator('[data-t3-fold]').click();
    assert.equal(await page.locator('[data-t3-tool]').count(), 0, `${label}: closed fold hides the commands`);
    await page.locator('[data-t3-fold]').click();
    assert.equal(await page.locator('[data-t3-output="item-cmd-python"]').count(), 1, `${label}: the opened command is still open after the fold reopens`);
    results.push(`${label}: title header, one-row fold opened straight to its commands, a command opened and kept across close/reopen`);
    await context.close();
  }

  // 2. The real 0.1.3 recording, up to its approval request.
  for (const [width, height] of [[1440, 900], [900, 900]] as const) for (const theme of ['light', 'dark'] as const) {
    const label = `real ${width} ${theme}`;
    const { context, page } = await open(real.threadId, width, height, theme);
    assert.deepEqual(await page.locator('[data-t3-row]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.t3Row)), ['message', 'notice', 'work-group', 'message', 'work-group', 'approval']);
    assert.equal(await page.locator('[data-t3-title]').innerText(), 'board record', `${label}: the header names the thread`);
    assert.match(await page.locator('[data-t3-approval]').innerText(), /Waiting for your approval in T3 Code/u);
    assert.match(await page.locator('[data-t3-live]').innerText(), /Waiting for your approval in T3 Code/u);
    await readable(page, `${label} default`);
    const first = await page.locator('[data-t3-group]').first().getAttribute('data-t3-group');
    await clickKeeps(page, '[data-t3-group] .t3tl__group-head', first!, `${label}: open the first group`);
    await clickKeeps(page, `[data-t3-group="${first}"] .t3tl__tool-head`, first!, `${label}: open its command`);
    assert.match(await page.locator('[data-t3-output]').innerText(), /\$ ls -la[\s\S]*T3 Code did not send the output\./u);
    await readable(page, `${label} opened`);
    await shot(page, `real-${width}-${theme}`);
    results.push(`${label}: six rows, approval waiting, the first group and its command opened in place`);
    await context.close();
  }

  // 3. Streaming: the assistant message replaces its text in place; nothing above it moves; then the run settles.
  for (const [width, height] of [[1440, 900], [900, 900]] as const) for (const theme of ['light', 'dark'] as const) {
    const label = `streaming ${width} ${theme}`;
    frameAt = 0; released = 0; release = null;
    const { context, page } = await open(STREAM_ID, width, height, theme);
    const reply = page.locator('[data-streaming="1"]');
    await reply.waitFor();
    assert.match(await reply.innerText(), /Writing…/u);
    const box = async () => page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.t3tl__reply')!;
      const meta = el.querySelector<HTMLElement>('.tmsg__meta')!.getBoundingClientRect();
      return { top: Math.round(el.getBoundingClientRect().top), meta: Math.round(meta.height), text: el.querySelector('.msg__body')!.textContent!.length };
    });
    const start = await geometry(page), startBox = await box();
    const replyId = start.rows.at(-1)![0];
    for (let step = 1; step < frames.length - 1; step += 1) {
      next();
      await page.waitForFunction(length => document.querySelector('.t3tl__reply .msg__body')!.textContent!.length > length, (await box()).text, { timeout: 5000 });
      const now = await geometry(page), nowBox = await box();
      assert.deepEqual(now.rows, start.rows, `${label}, frame ${step}: no row moved`);
      assert.deepEqual([nowBox.top, nowBox.meta], [startBox.top, startBox.meta], `${label}, frame ${step}: the message kept its place and its meta line its height`);
      assert.equal(now.page, 0);
      if (step === 1) { await readable(page, `${label} mid-stream`); await shot(page, `streaming-${width}-${theme}`); }
    }
    assert.equal(await page.locator(`[data-row-id="${replyId}"][data-t3-row="message"]`).count(), 1, `${label}: the same message row throughout`);
    next();
    await page.locator('[data-t3-fold]').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('[data-streaming="1"]').count(), 0, `${label}: settled, no longer streaming`);
    const end = await box();
    assert.equal(end.meta, startBox.meta, `${label}: the meta line kept its height when « Writing… » left`);
    results.push(`${label}: ${frames.length - 2} text updates in place, rows above unmoved, then the run folded`);
    await context.close();
  }

  // 4. Not connected: the bench's own route (no token), in English and in French; no event stream opened.
  for (const [width, height] of [[1440, 900], [900, 900]] as const) for (const theme of ['light', 'dark'] as const) for (const locale of ['en', 'fr'] as const) {
    const label = `not connected ${width} ${theme} ${locale}`;
    const before = streamRequests.length;
    const { context, page } = await open(OFFLINE_ID, width, height, theme, locale);
    const state = page.locator('[data-t3-not-connected="no-token"]');
    await state.waitFor();
    const text = await state.innerText();
    assert.match(text, locale === 'en' ? /Not connected to T3 Code[\s\S]*The Board holds no T3 Code token yet\./u : /Pas connecté à T3 Code[\s\S]*Le Board n’a pas encore de jeton T3 Code\./u);
    assert.equal(streamRequests.length, before, `${label}: no event stream was opened`);
    await readable(page, label);
    if (locale === 'en' || width === 1440 && theme === 'light') await shot(page, `not-connected-${width}-${theme}${locale === 'fr' ? '-fr' : ''}`);
    results.push(`${label}: plain words, no stream`);
    await context.close();
  }

  // 5. French: the same rows in French words, from the server's row data.
  for (const [width, height] of [[1440, 900], [900, 900]] as const) for (const theme of ['light', 'dark'] as const) {
    const label = `french ${width} ${theme}`;
    const { context, page } = await open(synthetic.threadId, width, height, theme, 'fr');
    assert.match((await page.locator('[data-t3-fold]').innerText()).replace(/\s+/gu, ' '), /A travaillé 2 min 54 s · A lancé 2 commandes/u, `${label}: the fold in French`);
    await page.locator('[data-t3-fold]').click();
    assert.deepEqual(await page.locator('.t3tl__tool-label').allInnerTexts(), ['A lancé ls', 'Échec de python3'], `${label}: command titles in French`);
    await page.locator('[data-t3-tool="item-cmd-python"] .t3tl__tool-head').click();
    assert.match(await page.locator('[data-t3-output="item-cmd-python"]').innerText(), /Code de sortie 1/u);
    await readable(page, label);
    await shot(page, `synthetic-open-${width}-${theme}-fr`);
    await context.close();
    const realFr = await open(real.threadId, width, height, theme, 'fr');
    assert.deepEqual(await realFr.page.locator('.t3tl__group-label').allInnerTexts(), ['A lancé ls', 'Lance python3'], `${label}: real 0.1.3 group titles in French`);
    assert.match(await realFr.page.locator('[data-t3-approval]').innerText(), /Attend votre accord dans T3 Code/u);
    await realFr.page.locator('[data-t3-group] .t3tl__group-head').first().click();
    await readable(realFr.page, `${label} real`);
    await shot(realFr.page, `real-${width}-${theme}-fr`);
    await realFr.context.close();
    results.push(`${label}: fold, command and group titles in French (synthetic and real 0.1.3)`);
  }

  // 6. « + N more » and an opened command keep their state when the fold closes and reopens.
  {
    const { context, page } = await open(MANY_ID, 1440, 900, 'light');
    await page.locator('[data-t3-fold]').click();
    assert.equal(await page.locator('[data-t3-tool]').count(), 6, 'many: six commands, then « + 2 more »');
    await page.locator('.t3tl__more').click();
    assert.equal(await page.locator('[data-t3-tool]').count(), 8);
    await page.locator('[data-t3-tool="item-cmd-ls-6"] .t3tl__tool-head').click();
    await page.locator('[data-t3-fold]').click();
    await page.locator('[data-t3-fold]').click();
    assert.equal(await page.locator('[data-t3-tool]').count(), 8, 'many: all eight still shown after the fold reopens');
    assert.equal(await page.locator('.t3tl__more').count(), 0);
    assert.equal(await page.locator('[data-t3-output="item-cmd-ls-6"]').count(), 1, 'many: the opened command is still open');
    await readable(page, 'many');
    await shot(page, 'many-reopened-1440-light');
    results.push('many: « + 2 more » and an opened command kept across close/reopen of the fold');
    await context.close();
  }

  // 7. « Not connected » reads the snapshot again every 30 s while visible; it stops once connected; never in observer mode.
  {
    tokenStored = false; pollSnapshots.length = 0;
    const { context, page } = await open(POLL_ID, 1440, 900, 'light', 'en', { clock: true });
    await page.locator('[data-t3-not-connected="no-token"]').waitFor();
    assert.equal(pollSnapshots.length, 1);
    await page.clock.runFor(30_000);
    await page.waitForTimeout(200);
    assert.equal(pollSnapshots.length, 2, 'poll: one more read after 30 s');
    await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }));
    await page.clock.runFor(90_000);
    await page.waitForTimeout(200);
    assert.equal(pollSnapshots.length, 2, 'poll: a hidden tab reads nothing');
    await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }));
    tokenStored = true;
    const streamsBefore = streamRequests.filter(id => id === POLL_ID).length;
    await page.clock.runFor(30_000);
    await page.locator('[data-t3-timeline]').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('[data-t3-title]').innerText(), 'scratch thread', 'poll: the thread shows without a reload');
    await page.waitForTimeout(200);
    assert.ok(streamRequests.filter(id => id === POLL_ID).length > streamsBefore, 'poll: connected, the live stream opens');
    const reads = pollSnapshots.length;
    await page.clock.runFor(120_000);
    await page.waitForTimeout(200);
    assert.equal(pollSnapshots.length, reads, 'poll: connected, no more snapshot reads');
    await shot(page, 'poll-connected-1440-light');
    await context.close();
    tokenStored = false; pollSnapshots.length = 0;
    const observed = await open(POLL_ID, 1440, 900, 'light', 'en', { clock: true, observer: true });
    await observed.page.locator('[data-t3-not-connected="no-token"]').waitFor();
    await observed.page.clock.runFor(120_000);
    await observed.page.waitForTimeout(200);
    assert.equal(pollSnapshots.length, 1, 'poll: observer mode never reads again');
    await observed.context.close();
    results.push('poll: re-read every 30 s while visible, none while hidden, thread shown without reload, stopped once connected, none in observer mode');
  }

  // The bench route itself answers the typed state with 200, never a 500.
  const answer = await bench.request(`/api/t3/threads/${encodeURIComponent(OFFLINE_ID)}`);
  assert.equal(answer.status, 200);
  assert.deepEqual(((await answer.json()) as T3ThreadView).engine, { state: 'not-connected', reason: 'no-token', message: 'The Board holds no T3 Code token yet.' });

  assert.deepEqual(errors, [], 'no client errors');
  console.log(results.map(line => `ok ${line}`).join('\n'));
  console.log(`T3 timeline view: ${results.length} checks passed`);
} finally {
  await browser.close();
  await bench.stop();
  await sleep(50);
}
process.exit(0);
