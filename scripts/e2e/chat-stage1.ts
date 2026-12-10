import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, type Page } from 'playwright-core';
import type { RoomTransport } from '../../server/rooms';

/*
 * #471, chat stage 1, on a throwaway Board (temporary HOME, fake engine, no model, no real data):
 * 1. One scroll area per chat: on an agent page and in a group room, the page never scrolls while the chat scrolls,
 *    and the header and the composer do not move, also while a 30-block reply streams with tool calls.
 * 3. « Tool calls »: Show all · Hide successful · Hide all · Zen, each as described, saved on the Board, at 1440, 900
 *    and 390 px, light and dark.
 * (2, only the last block re-renders while streaming, is the unit test tests/markdown-stream.test.ts.)
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/chat-stage1.ts --no-write -- --out <dir>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat bench launcher.');
const { Bench } = await import('../chat-bench/server');
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? resolve(process.argv[outAt + 1]) : null;
if (out) mkdirSync(out, { recursive: true });

const bench = new Bench(home);
await bench.start(resolve(process.env.CHAT_BENCH_DIST!));
const lead = bench.chat('lead', 'Lead agent', 2);
const peer = bench.chat('peer', 'Peer agent', 2);

/*
 * A long generic conversation: 40 turns. Each turn: your question, two agent messages each followed by tool calls
 * (STEP-n.1, STEP-n.2), then the final answer (FINAL-n). Turn 40 also has a background task that failed.
 */
let clock = Date.UTC(2026, 9, 2, 8, 0, 0);
const row = (value: Record<string, unknown>) => appendFileSync(lead.path, `${JSON.stringify({ uuid: randomUUID(), sessionId: lead.nativeId, timestamp: new Date(clock += 20_000).toISOString(), cwd: lead.directory, ...value })}\n`);
const say = (text: string, tools = 0) => row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }, ...Array.from({ length: tools }, (_, i) => ({ type: 'tool_use', id: `use-${randomUUID()}`, name: `Read synthetic-${i}.ts`, input: {} }))] } });
for (let n = 1; n <= 40; n += 1) {
  row({ type: 'user', message: { role: 'user', content: `QUESTION-${n}: how does the synthetic ledger handle case ${n}?` } });
  say(`STEP-${n}.1 I read the ledger files first.`, 4);
  if (n === 40) row({ type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-id>synthetic-task</task-id><status>failed</status><summary>Synthetic check failed</summary><result>exit 1</result>' } });
  say(`STEP-${n}.2 Then I checked the totals.`, 3);
  say(`FINAL-${n} The ledger keeps case ${n} apart. ${'It reads each row once and writes one total. '.repeat(3)}`);
}
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

// A group room with a long history (synthetic transport: no native wake).
const fake: RoomTransport = { wake: async () => 'queued', status: () => 'done', withdraw: () => {}, turn: () => null };
(bench.service.rooms as unknown as { transport: RoomTransport }).transport = fake;
const names = new Map([[lead.id, 'Lead agent'], [peer.id, 'Peer agent']]);
const room = bench.service.rooms.create({ mode: 'free', title: 'Synthetic long discussion', members: [lead.id, peer.id].map(sessionId => ({ sessionId, join: 'direct' })), requestId: randomUUID() }, names);
for (let i = 0; i < 60; i += 1) {
  const actor = i % 3 === 0 ? null : [lead.id, peer.id][i % 2];
  if (actor) bench.service.rooms.read(room.id, actor);
  bench.service.rooms.post(room.id, { text: `ROOM-${i} ${'A synthetic argument about the ledger, long enough to wrap on a phone. '.repeat(1 + i % 3)}`, requestId: randomUUID() }, actor);
}
await bench.service.rooms.drain();

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
const errors: string[] = [];
const results: string[] = [];
const until = async (check: () => Promise<boolean>, label: string, ms = 15000) => { const end = Date.now() + ms; while (!await check()) { if (Date.now() > end) throw Error(`Timed out: ${label}`); await new Promise(done => setTimeout(done, 50)); } };
const KEY = 'master-board.chat.tool-calls';
type Mode = 'showAll' | 'hideSuccessful' | 'hideAll' | 'zen';

async function open(url: string, width: number, height: number, theme: 'light' | 'dark', mode: Mode | null, ready: string) {
  bench.resetDisplay({ 'master-board.theme': theme, ...(mode ? { [KEY]: mode } : {}) });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: 'reduce' });
  await context.addInitScript('globalThis.__name = value => value;');
  await context.addInitScript(value => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', value); }, theme);
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.locator(ready).first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(400);
  return { context, page };
}

/** The page, the chat's own scroller, the header and the composer. */
const boxes = (page: Page, scroller: string, head: string, foot: string) => page.evaluate(([scroller, head, foot]) => {
  const s = document.querySelector<HTMLElement>(scroller)!, h = document.querySelector<HTMLElement>(head)!.getBoundingClientRect(), f = document.querySelector<HTMLElement>(foot)!.getBoundingClientRect();
  return { doc: document.scrollingElement!.scrollTop, docRoom: document.scrollingElement!.scrollHeight - innerHeight, top: s.scrollTop, room: s.scrollHeight - s.clientHeight,
    head: [Math.round(h.top), Math.round(h.height)], foot: [Math.round(f.top), Math.round(f.height)], viewport: innerHeight,
    sideways: document.documentElement.scrollWidth > innerWidth + 1 };
}, [scroller, head, foot] as const);

/** Wheel over the chat: the chat scrolls, the page stays at 0, the header and the composer keep their boxes. */
async function oneScrollArea(page: Page, scroller: string, head: string, foot: string, label: string) {
  const box = (await page.locator(scroller).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const before = await boxes(page, scroller, head, foot);
  assert.ok(before.room > 400, `${label}: the chat has its own scroll room (${before.room})`);
  const seen: number[] = [];
  for (let i = 0; i < 6; i += 1) { await page.mouse.wheel(0, -400); await page.waitForTimeout(60); seen.push(await page.evaluate(() => document.scrollingElement!.scrollTop)); }
  await page.waitForTimeout(250);
  const after = await boxes(page, scroller, head, foot);
  assert.ok(after.top < before.top - 300, `${label}: the wheel scrolled the chat (${before.top} → ${after.top})`);
  assert.deepEqual(seen.filter(value => value !== 0), [], `${label}: document.scrollingElement.scrollTop stayed 0`);
  assert.equal(after.doc, 0, `${label}: the page did not scroll`);
  assert.ok(after.docRoom <= 1, `${label}: the page has no scroll room (${after.docRoom})`);
  assert.deepEqual(after.head, before.head, `${label}: the header did not move`);
  assert.deepEqual(after.foot, before.foot, `${label}: the composer did not move`);
  assert.ok(after.foot[0] >= 0 && after.foot[0] + after.foot[1] <= after.viewport + 1, `${label}: the composer is on screen`);
  assert.equal(after.sideways, false, `${label}: no sideways scroll`);
  return { before, after };
}

const AGENT = ['.agent-workspace .convo__scroll.reader', '.agent-workspace .agent-bar', '.agent-workspace .convo__foot'] as const;
const ROOM = ['.group-scroll', '.group-pane .group-head', '.group-pane .group-foot'] as const;

/**
 * Up to the history above the turn that just ran (the reader keeps only the rows near the view in the page), until the
 * last question and its final answer are in view.
 */
async function toHistory(page: Page, label: string) {
  await until(async () => {
    const s = await shown(page);
    if (s.questions > 0 && s.finals > 0) return true;
    const box = (await page.locator(AGENT[0]).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -500);
    await page.waitForTimeout(150);
    return false;
  }, label);
}

/** What the rows near the view show, in the reader only (the live turn is outside it). */
const shown = (page: Page) => page.evaluate(() => {
  const reader = document.querySelector('.agent-workspace ol.transcript')!;
  // On screen, in the chat's own view, and not inside an opened fold.
  const view = document.querySelector('.agent-workspace .convo__scroll.reader')!.getBoundingClientRect();
  const outside = (el: Element) => { const r = el.getBoundingClientRect(); return !el.closest('.tool-fold__rows') && r.bottom > view.top && r.top < view.bottom; };
  const texts = [...reader.querySelectorAll('.msg__body')].filter(outside).map(el => el.textContent ?? '');
  return {
    steps: texts.filter(text => /STEP-\d/.test(text)).length, finals: texts.filter(text => /FINAL-\d/.test(text)).length, questions: texts.filter(text => /QUESTION-\d/.test(text)).length,
    runs: [...reader.querySelectorAll('.ract-run')].filter(outside).length,
    failedRuns: [...reader.querySelectorAll('.ract-run [data-tool-state="failed"]')].filter(outside).length,
    folds: [...reader.querySelectorAll('.tool-fold')].filter(outside).length, failedFolds: [...reader.querySelectorAll('.tool-fold[data-tool-fold="failed"]')].filter(outside).length,
    foldText: [...reader.querySelectorAll('.tool-fold__summary')].filter(outside).at(-1)?.textContent ?? '',
    foldFont: Math.min(...[...reader.querySelectorAll<HTMLElement>('.tool-fold__summary')].map(el => parseFloat(getComputedStyle(el).fontSize))),
  };
});

function describes(mode: Mode, s: Awaited<ReturnType<typeof shown>>) {
  assert.ok(s.questions > 0 && s.finals > 0, `${mode}: your messages and the final answers show ${JSON.stringify(s)}`);
  if (mode === 'showAll') {
    assert.equal(s.folds, 0, 'Show all: nothing folds'); assert.ok(s.runs > 0 && s.steps > 0, 'Show all: the work and every agent message show');
  } else if (mode === 'hideSuccessful') {
    assert.ok(s.folds > 0, 'Hide successful: successful runs fold'); assert.ok(s.failedRuns > 0, 'Hide successful: the failed run stays in full');
    assert.ok(s.steps > 0, 'Hide successful: agent messages stay'); assert.match(s.foldText, /^\d+ tool calls?$/, 'one quiet line « N tool calls »');
  } else if (mode === 'hideAll') {
    assert.equal(s.runs, 0, 'Hide all: no run of tool calls in full'); assert.ok(s.failedFolds > 0, 'Hide all: the failed run folds with its Failed badge');
    assert.ok(s.steps > 0, 'Hide all: agent messages stay');
  } else {
    assert.equal(s.runs, 0, 'Zen: no work in full'); assert.equal(s.steps, 0, 'Zen: no agent message between your question and the final answer');
    assert.match(s.foldText, /tool calls · 2 messages/, 'Zen: one quiet line per stretch, with its tools and messages');
  }
  if (s.folds) assert.ok(s.foldFont >= 14, `${mode}: the quiet line is at least 14 px (${s.foldFont})`);
}

try {
  // ── 1. The agent page while a 30-block reply streams with tool calls ──
  {
    const { context, page } = await open(bench.url('lead'), 1440, 900, 'light', null, '.agent-workspace .transcript__item');
    if (!await page.locator('.nchat-composer textarea').count()) await page.locator('.nchat-start--ready .btn--primary').click();
    const input = page.locator('.nchat-composer textarea');
    await input.waitFor();
    await input.fill('STREAM-REQUEST write the long reply');
    const next = bench.nextTurn();
    await page.locator('.nchat-composer .composer__send').click();
    const turn = await next;
    const blocks = Array.from({ length: 30 }, (_, i) => i % 3 === 0 ? `## Part ${i}` : i % 3 === 1 ? `Paragraph ${i} of the streamed reply, written word by word.` : `Steps ${i}:\n- one\n- two`);
    const words = blocks.join('\n\n').split(/(?<= )/);
    const head0 = await boxes(page, ...AGENT);
    let docMoves = 0;
    for (let i = 0; i < words.length; i += 1) {
      turn.token(words[i]);
      if (i % 25 === 0) { turn.tool('running', `Read part-${i}.ts`); turn.tool('completed', `Read part-${i}.ts`); }
      if (i % 10 === 0) { await page.waitForTimeout(40); docMoves += await page.evaluate(() => document.scrollingElement!.scrollTop) === 0 ? 0 : 1; }
    }
    await until(async () => (await page.locator('.nchat-reply').innerText()).includes('Steps 29:'), 'the 30th block shows');
    assert.equal(await page.locator('.nchat-reply .md--chat > *').count() >= 30, true, 'the streamed reply shows its 30 blocks');
    assert.equal(docMoves, 0, 'the page never scrolled while the reply streamed');
    const streaming = await oneScrollArea(page, ...AGENT, 'agent page, streaming');
    assert.deepEqual(streaming.after.head, head0.head, 'the agent bar kept its box through the stream');
    results.push(`agent page streaming 30 blocks: page scrollTop 0 throughout; chat ${streaming.before.top} → ${streaming.after.top}; bar ${head0.head}, composer ${streaming.after.foot}`);
    turn.finish(2);
    await until(async () => !await page.locator('.nchat-stop').count(), 'the turn ends');
    if (out) await page.screenshot({ path: join(out, 'agent-streamed-1440-light.png') });

    // The setting from Display: Zen, saved on the Board, kept after a reload.
    await page.getByRole('button', { name: 'Display' }).click();
    const group = page.locator('[data-tool-calls]');
    await group.getByRole('radio', { name: 'Zen' }).click();
    if (out) await page.screenshot({ path: join(out, 'display-dialog-1440-light.png') });
    await page.keyboard.press('Escape');
    await until(async () => bench.service.displayPreferences.read().values?.[KEY] === 'zen', 'Zen saved on the Board');
    await page.reload();
    await page.locator('.agent-workspace .transcript__item').first().waitFor();
    await toHistory(page, 'zen rows after reload');
    describes('zen', await shown(page));
    results.push('Display → Zen: saved on the Board, kept after a reload');
    // A quiet line opens in place to the rows « Show all » shows.
    const fold = page.locator('.agent-workspace ol.transcript .tool-fold').last();
    await fold.locator('.tool-fold__head').click();
    assert.ok(await fold.locator('.tool-fold__rows .ract-run').count() > 0, 'an opened fold shows its runs');
    assert.ok(await fold.locator('.tool-fold__rows .msg__body', { hasText: /STEP-\d/ }).count() > 0, 'an opened fold shows the agent messages it held');
    assert.equal(await page.evaluate(() => document.scrollingElement!.scrollTop), 0, 'opening a fold does not scroll the page');
    results.push('Zen fold: opens in place with its runs and messages');
    await context.close();
  }

  // ── 3. Each mode, at each width and theme; 1. one scroll area on the agent page and the group room ──
  const sizes = [[1440, 900], [900, 900], [390, 844]] as const;
  for (const theme of ['light', 'dark'] as const) for (const [width, height] of sizes) {
    for (const mode of ['showAll', 'hideSuccessful', 'hideAll', 'zen'] as const) {
      const { context, page } = await open(bench.url('lead'), width, height, theme, mode, '.agent-workspace .transcript__item');
      await toHistory(page, `${mode} ${width} ${theme}: rows`);
      describes(mode, await shown(page));
      if (out) await page.screenshot({ path: join(out, `agent-${mode}-${width}-${theme}.png`) });
      await oneScrollArea(page, ...AGENT, `agent ${mode} ${width} ${theme}`);
      await context.close();
    }
    const { context, page } = await open(`${bench.base}/agents/rooms?room=${room.id}`, width, height, theme, null, '.group-pane .group-scroll');
    await until(async () => (await page.locator('.group-scroll').evaluate(el => el.scrollHeight - el.clientHeight)) > 400, 'the room has scroll room');
    await oneScrollArea(page, ...ROOM, `room ${width} ${theme}`);
    if (out) await page.screenshot({ path: join(out, `room-${width}-${theme}.png`) });
    await context.close();
    results.push(`${width} ${theme}: 4 modes as described; agent page and room scroll alone, header and composer still`);
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log(results.map(line => `ok  ${line}`).join('\n'));
} finally {
  await browser.close();
}
process.exit(0);
