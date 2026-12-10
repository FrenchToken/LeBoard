import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Frame, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { deckPageHtml, deckParts } from './question-deck-fixture';
import type { InputRequest, QuestionDocument } from '../../shared/attention';

/*
 * PERMANENT GUARD. The Inbox decision deck as it worked on 7-13 Nov 2026 (#153, #209), before PRs 229, 243 and 251
 * degraded it. See docs/ui-regressions-2026-11-15.md and skills/board-ui-design/SKILL.md.
 *
 * Do not weaken, delete or "update to the new markup" any assertion in this file to make a change pass.
 * A selector may change only if the same behaviour stays asserted. Changing what is asserted needs the owner's yes,
 * written in the PR. Each assertion is a behaviour the owner relied on:
 *
 * 1. Real size: the linked page is drawn at scale 1, laid out at the width it is shown at, and its text is readable.
 * 2. Focus beside the effect: choosing a part or an option brings that part's region to the middle of the page pane,
 *    for a region at the top and at the bottom of the page. The window never scrolls (scrollY stays 0).
 * 3. Spatial stability: an option does not move under the pointer when it is clicked.
 * 4. One shell: the question column and the right pane have the same box on every card that has a pane: two page cards
 *    and a card whose picture sits in the pane (#367). A card with no picture and no page has no pane (owner, 17 Nov,
 *    #367: « When the question on screen has no picture and no page, the right pane is hidden and the question column
 *    takes its width »): its question column starts at the same x and y and takes the pane's width. A click never
 *    changes the shell, and the option clicked never moves.
 * 6. The pane uses the free width (#519): from 1100 px the right pane ends within 32 px of the content edge, in the list
 *    view and in the one-card view, in the soft shape too (a soft-only `max-width:1100px` stopped it at 700 px, owner,
 *    19 Nov). The list and the question column keep their x and width on every kind of card. A linked page lays out at
 *    the pane's inner width at scale 1. A scene or a figure grows with the pane up to 1200 px and is centred beyond.
 * 5. Typing is still: 40 typed characters in the note move nothing (footer, Send, question column) and never change
 *    the part shown.
 *
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-deck-guard.ts --no-write [-- --out <directory>]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 && process.argv[outAt + 1] ? process.argv[outAt + 1] : join(home, 'inbox-deck-guard'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('inbox-deck-guard', 'Design worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async () => ({ state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }) });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-inbox-deck-guard', attribution: 'confirmed-transcript' as const };
const ask = (document: QuestionDocument) => bench.service.attention.ask(caller, { requestId: randomUUID(), document });

// Page 1: five 1100 px screens, eight regions (the #153 fixture). Region "edges" is near the top, "footer" near the bottom.
const deckPage = bench.service.pages.publish({ id: 'guard-deck-page', title: 'Synthetic redesign', project: 'master-board', purpose: 'decide', origin: 'work', html: deckPageHtml() } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
// Page 2: one region at the very top, one at the very end of a long page (the shape of the 15 Nov Learn card).
const longHtml = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
body { margin:0; font:17px/1.5 system-ui, sans-serif; } section { padding:32px 40px; } .filler { height:2600px; }
.region { padding:20px; border:1px solid #999; height:220px; box-sizing:border-box; }
</style></head><body><section><h1>Synthetic landing</h1><div class="region" id="landing" data-mb-step="landing"><b data-v="landing">A</b></div></section>
<section class="filler"><p>Other parts of the page.</p></section>
<section><div class="region" id="ending" data-mb-step="ending"><b data-v="ending">A</b></div></section>
<script>window.masterBoard = { apply: function (c) { document.documentElement.dataset.mbLast = c.part + '=' + c.option;
  var v = document.querySelector('[data-v="' + c.part + '"]'); if (v) v.textContent = c.option; } };</script></body></html>`;
const longPage = bench.service.pages.publish({ id: 'guard-long-page', title: 'Synthetic long page', project: 'master-board', purpose: 'decide', origin: 'work', html: longHtml } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });

const link = (id: string) => `${bench.base}/artifacts/${id}`;
const deckCard = (): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic redesign: eight settings',
  ask: 'Choose each setting on the page, then send once.', comesFrom: 'Goal: a synthetic redesign.', standsNow: `Part: eight settings. Mock-up: ${link(deckPage.id)}`,
  accepts: { text: true }, parts: deckParts, context: [{ type: 'text', md: `[Mock-up](${link(deckPage.id)})` }] });
const option = (part: string, id: string, label: string) => ({ id, label, consequence: `${label}: one line of trade-off.`, preview: { choice: `${part}=${id}` } });
const longCard = (): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic landing and ending',
  ask: 'Which landing and which ending?', comesFrom: 'Goal: a synthetic long page.', standsNow: `Part: two regions far apart. Mock-up: ${link(longPage.id)}`, accepts: { text: true },
  context: [{ type: 'text', md: `[Mock-up](${link(longPage.id)})` }],
  parts: [
    { id: 'landing', title: 'Landing', ask: 'What should the page open on?', step: 'landing', options: [option('landing', 'a', 'Skills first'), option('landing', 'b', 'Course first'), option('landing', 'c', 'Calendar first'), option('landing', 'today', 'Keep today')] },
    { id: 'ending', title: 'Ending', ask: 'How should the page end?', step: 'ending', options: [option('ending', 'a', 'One line'), option('ending', 'b', 'Three lines'), option('ending', 'today', 'Keep today')] },
  ] });
const singleCard = (): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Keep the filter', ask: 'Keep the visible topic filter above the list?',
  comesFrom: 'Goal: no hidden filter.', standsNow: 'Part: Library list.', accepts: { text: true }, options: [{ id: 'keep', label: 'Keep' }, { id: 'drop', label: 'Drop' }] });
// #367: a card without a page whose options each have a picture. The picture is in the right pane, at the same box.
const scene = (caption: string, free: number) => ({ caption, html: `<div class="v-bar"><span>Free</span><i style="--v:${free / 120}"></i><span>${free} GB</span></div>` });
const pictureCard = (): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Free some space', ask: 'What can the sample cleaner remove?',
  comesFrom: 'Goal: room for three sample models.', standsNow: 'Today: 20 GB free.', accepts: { text: true },
  options: [{ id: 'caches', label: 'Old caches' }, { id: 'copies', label: 'Caches and copies' }, { id: 'none', label: 'Nothing' }],
  preview: { today: scene('Today: 20 GB free.', 20), options: { caches: scene('After caches: 51 GB free.', 51), copies: scene('After caches and copies: 103 GB free.', 103), none: scene('Nothing removed: 20 GB free.', 20) } } });
const figureCard = (): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Keep the cleaner', ask: 'Keep the sample cleaner as it is?',
  comesFrom: 'Goal: room.', standsNow: 'Today: 20 GB free.', accepts: { text: true }, options: [{ id: 'keep', label: 'Keep' }, { id: 'drop', label: 'Drop' }],
  context: [{ type: 'figure', ...scene('Today: 20 GB free.', 20) }] as never });
const openCard = (): QuestionDocument => ({ schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Name the view', ask: 'What should we call the new view?',
  comesFrom: 'Goal: one clear name.', standsNow: 'Part: Library naming.', accepts: { text: true } });

async function until<T>(check: () => Promise<T | false>, why: () => string, ms = 6000): Promise<T> {
  for (const end = Date.now() + ms; ;) { const v = await check(); if (v) return v; if (Date.now() > end) throw Error(why()); await new Promise(r => setTimeout(r, 60)); }
}
async function open(page: Page, r: InputRequest) {
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}`);
  await page.locator(`.inbox-document[data-question="${r.id}"] .inbox-question`).waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
}
async function pageFrame(page: Page, pageId: string): Promise<Frame> {
  const frame = await until(async () => page.frames().find(f => f.url().includes(`/pages/${pageId}/`)) ?? false, () => `the page ${pageId} is not shown beside the question`, 12000);
  await frame.waitForFunction(() => !!(window as any).masterBoard?.apply && document.body.getBoundingClientRect().height > 0);
  return frame;
}

/** The window never scrolls in the Inbox card: only the page pane does. */
async function windowStill(page: Page, label: string) {
  const at = await page.evaluate(() => ({ scrollY, top: document.scrollingElement!.scrollTop }));
  assert.ok(at.scrollY === 0 && at.top === 0, `${label}: the window scrolled (${JSON.stringify(at)}). The view must not move; only the page pane scrolls.`);
}

/** 1. Real size: no transform between the page and the Board, the page lays out at its shown width, its body text is readable. */
async function realSize(page: Page, frame: Frame, label: string) {
  const outer = await page.evaluate(() => {
    const f = document.querySelector<HTMLIFrameElement>('.inbox-document .inbox-page-pane .pages-frame');
    if (!f) return null;
    let scale = 1; for (let n: HTMLElement | null = f; n; n = n.parentElement) { const t = getComputedStyle(n).transform; if (t && t !== 'none') scale *= new DOMMatrix(t).a; }
    return { scale, drawn: f.offsetWidth, shown: f.getBoundingClientRect().width };
  });
  assert.ok(outer, `${label}: no page frame inside .inbox-page-pane`);
  const inner = await frame.evaluate(() => ({ width: innerWidth, font: parseFloat(getComputedStyle(document.body).fontSize) }));
  assert.ok(Math.abs(outer.scale - 1) < 0.01, `${label}: the page is scaled by ${outer.scale.toFixed(2)}. Draw it at scale 1 (real size).`);
  assert.ok(Math.abs(outer.shown - outer.drawn) <= 1, `${label}: the page is drawn at ${outer.drawn} px but shown at ${Math.round(outer.shown)} px.`);
  assert.ok(Math.abs(inner.width - outer.shown) <= 20, `${label}: the page lays out at ${inner.width} px but is shown at ${Math.round(outer.shown)} px.`);
  assert.ok(inner.font * outer.scale >= 14, `${label}: body text renders at ${(inner.font * outer.scale).toFixed(1)} px, below 14 px.`);
}

/** Where a region is, against the part of the page pane he can see (window, every clipping ancestor, the sticky footer). */
async function regionView(page: Page, frame: Frame, step: string) {
  const inner = await frame.evaluate(id => { const n = document.querySelector(`[data-mb-step="${id}"]`) ?? document.getElementById(id); if (!n) return null; const r = n.getBoundingClientRect(); return { top: r.top, height: r.height }; }, step);
  assert.ok(inner, `the region ${step} is missing from the page`);
  const view = await page.evaluate(() => {
    const f = document.querySelector<HTMLIFrameElement>('.inbox-document .inbox-page-pane .pages-frame')!;
    const box = f.getBoundingClientRect();
    let top = 0, bottom = innerHeight, scroller: HTMLElement | null = null;
    for (let n = f.parentElement; n && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (/(auto|scroll|hidden|clip)/.test(s.overflowY)) { const r = n.getBoundingClientRect(); top = Math.max(top, r.top + n.clientTop); bottom = Math.min(bottom, r.top + n.clientTop + n.clientHeight); }
      if (!scroller && /(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 1) scroller = n;
    }
    const foot = document.querySelector<HTMLElement>('.inbox-actions');
    if (foot && getComputedStyle(foot).position !== 'static') bottom = Math.min(bottom, foot.getBoundingClientRect().top);
    return { frameTop: box.top, top, bottom, atStart: !scroller || scroller.scrollTop <= 1, atEnd: !scroller || scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1 };
  });
  const r = { top: view.frameTop + inner.top, bottom: view.frameTop + inner.top + inner.height, height: inner.height };
  const visible = view.bottom - view.top;
  const whole = r.top >= view.top - 1 && r.bottom <= view.bottom + 1;
  const offset = Math.abs((r.top + r.bottom) / 2 - (view.top + view.bottom) / 2);
  const centred = whole && (offset <= Math.max(32, visible * 0.1) || (r.top < (view.top + view.bottom) / 2 && view.atStart) || (r.bottom > (view.top + view.bottom) / 2 && view.atEnd));
  return { region: r, view, visible, whole, offset: Math.round(offset), centred };
}

/** 2. The part's region is whole and in the middle of the visible pane (or the pane is at its limit), and stays there. */
async function centred(page: Page, frame: Frame, step: string, label: string) {
  let last: Awaited<ReturnType<typeof regionView>> | undefined;
  await until(async () => (last = await regionView(page, frame, step)).centred, () => `${label}: the region "${step}" is not brought to the middle of the page pane: ${JSON.stringify(last)}`);
  await page.waitForTimeout(450);
  const settled = await regionView(page, frame, step);
  assert.ok(settled.centred, `${label}: the region "${step}" moved away after the scroll settled: ${JSON.stringify(settled)}`);
  await windowStill(page, label);
}

/** 4. The frame of a card: the question column and the page (or context) pane. */
const shell = (page: Page) => page.evaluate(() => {
  const round = (r: DOMRect | undefined) => r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width)] : null;
  const q = document.querySelector<HTMLElement>('.inbox-document__question')?.getBoundingClientRect();
  const pane = document.querySelector<HTMLElement>('.inbox-document > .inbox-page-pane')?.getBoundingClientRect();
  return { question: round(q), pane: pane ? [...round(pane)!, Math.round(pane.height)] : null };
});

/** 5. Everything that must not move while he types. */
const still = (page: Page) => page.evaluate(() => {
  const box = (sel: string) => { const r = document.querySelector<HTMLElement>(sel)?.getBoundingClientRect(); return r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)].join(',') : 'none'; };
  return { footer: box('.inbox-actions'), send: box('.inbox-actions .qform__send'), question: box('.inbox-question'), part: document.querySelector('.inbox-stepper__count')?.textContent ?? '', scrollY };
});
async function typeForty(page: Page, label: string) {
  const note = page.locator('.inbox-document .inbox-note textarea:visible').first();
  await note.click(); await page.waitForTimeout(500);
  const first = await still(page), moved: unknown[] = [];
  for (const ch of 'Keep the rows short and the dots visible'.slice(0, 40)) {
    await page.keyboard.type(ch);
    for (let i = 0; i < 3; i++) { const now = await still(page); if (JSON.stringify(now) !== JSON.stringify(first)) moved.push({ after: ch, now }); await page.waitForTimeout(20); }
  }
  await page.waitForTimeout(900);
  const end = await still(page); if (JSON.stringify(end) !== JSON.stringify(first)) moved.push({ after: 'settled', now: end });
  assert.equal(moved.length, 0, `${label}: something moved while typing 40 characters (first ${JSON.stringify(first)}): ${JSON.stringify(moved.slice(0, 3))}`);
}

const stepTo = (page: Page, index: number) => page.locator('.inbox-stepper').getByRole('button', { name: new RegExp(`^${index + 1}\\.`) }).click();
/** 3. Click an option; it must not move under the pointer, and the page must apply it. */
async function choose(page: Page, frame: Frame, part: string, label: string, name: string) {
  const button = page.locator(`.qpart[data-part="${part}"] .qopts__item`).filter({ hasText: label }).first();
  // #537: the question and the scroll of the question column are measured too, not only the option. (Playwright's click scrolls a
  // partly hidden option into view first: keep these options whole in the window. The real-mouse check is inbox-card-stable-537.ts.)
  const column = () => page.evaluate(() => ({ question: document.querySelector('.inbox-question')?.getBoundingClientRect().top ?? null, scroll: document.querySelector('.inbox-document__question')?.scrollTop ?? null }));
  const before = await button.boundingBox(); assert.ok(before, `${name}: option ${label} is not shown`);
  const columnBefore = await column();
  await button.click();
  await frame.waitForFunction(p => (document.documentElement.dataset.mbLast ?? '').startsWith(`${p}=`), part);
  await page.waitForTimeout(400);
  const after = await button.boundingBox();
  assert.ok(after && Math.abs(after.x - before.x) <= 1 && Math.abs(after.y - before.y) <= 1, `${name}: the option moved under the pointer: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
  assert.deepEqual(await column(), columnBefore, `${name}: the question or the question column's scroll moved after a click on an option`);
}

const NAME_SHIM = 'globalThis.__name = value => value;';
let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  bench.resetDisplay({ 'master-board:inbox-view': 'list' });
  const deck = ask(deckCard()), long = ask(longCard()), single = ask(singleCard()), text = ask(openCard()), picture = ask(pictureCard());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await context.addInitScript(NAME_SHIM);
  await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
  const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));

  // The eight-part deck: real size, top and bottom regions brought to the middle on a part change and on a choice.
  await open(page, deck);
  let frame = await pageFrame(page, deckPage.id);
  await windowStill(page, 'deck opened');
  await realSize(page, frame, 'deck');
  const reference = await shell(page);
  assert.ok(reference.question && reference.pane, `deck: the card must show a question column (.inbox-document__question) beside a page pane: ${JSON.stringify(reference)}`);
  const top = deckParts[0], bottom = deckParts[deckParts.length - 1];
  await centred(page, frame, top.id, 'deck part 1 (top region) on open');
  await choose(page, frame, top.id, top.options![1].label, 'deck part 1');
  await centred(page, frame, top.id, 'deck part 1 after a choice');
  await stepTo(page, deckParts.length - 1);
  await centred(page, frame, bottom.id, `deck part ${deckParts.length} (bottom region)`);
  await choose(page, frame, bottom.id, bottom.options![1].label, `deck part ${deckParts.length}`);
  await centred(page, frame, bottom.id, `deck part ${deckParts.length} after a choice`);
  await stepTo(page, 4);
  await centred(page, frame, deckParts[4].id, 'deck part 5 (middle region)');
  await stepTo(page, 0);
  await centred(page, frame, top.id, 'deck back to part 1');
  await page.screenshot({ path: join(out, 'deck-1440.png') });
  // Typing in the note: the part stays, the footer and Send stay, the window stays.
  await typeForty(page, 'deck note');

  // The long page: a region at the very top and one at the very end.
  await open(page, long);
  frame = await pageFrame(page, longPage.id);
  await realSize(page, frame, 'long page');
  assert.deepEqual(await shell(page), reference, 'long-page card: the question column and the page pane differ from the deck card');
  await centred(page, frame, 'landing', 'long page part 1 (very top)');
  await choose(page, frame, 'landing', 'Course first', 'long page part 1');
  await centred(page, frame, 'landing', 'long page part 1 after a choice');
  await stepTo(page, 1);
  await centred(page, frame, 'ending', 'long page part 2 (very end)');
  await choose(page, frame, 'ending', 'Three lines', 'long page part 2');
  await centred(page, frame, 'ending', 'long page part 2 after a choice');
  await page.screenshot({ path: join(out, 'long-1440.png') });

  // A card without a page whose options have a picture keeps the same shell: the picture is in the right pane (#367).
  // A card with no picture and no page has no pane: the question column keeps its x and y and takes the pane's width.
  const wide = { question: [reference.question![0], reference.question![1], reference.question![2] + reference.pane![2]], pane: null };
  for (const [r, name, expected] of [[picture, 'picture', reference], [single, 'single choice', wide], [text, 'open answer', wide]] as const) {
    await open(page, r);
    assert.deepEqual(await shell(page), expected, `${name} card: the question column and the right pane must have the expected boxes`);
    await windowStill(page, `${name} opened`);
    const choice = page.locator('.inbox-document .qopts__item').last();
    if (await choice.count()) {
      const caption = () => page.locator('.inbox-document > .inbox-page-pane .cscene__caption').textContent().catch(() => null);
      const shown = name === 'picture' ? await caption() : null;
      const before = await choice.boundingBox(); await choice.click(); await page.waitForTimeout(400);
      const after = await choice.boundingBox();
      assert.ok(before && after && Math.abs(after.y - before.y) <= 1, `${name}: the option moved under the pointer`);
      assert.deepEqual(await shell(page), expected, `${name} card after a click: the shell changed`);
      await windowStill(page, `${name} after a click`);
      if (name === 'picture') assert.notEqual(await caption(), shown, 'picture card: the picture in the pane changes with the option, in place');
    }
    await page.screenshot({ path: join(out, `${name.replace(/\W+/g, '-')}-1440.png`) });
    await typeForty(page, `${name} note`);
  }

  // 6. #519: the pane takes the free width. The soft shape is the owner's; the square shape is measured too. Values before the fix
  // (soft, list view): list x 272 w 260, question x 542 w 400; (one-card view) question x 262 w 400. Square: 252 / 512 / 252.
  const [figure] = [ask(figureCard())];
  const kinds = [['page', deck], ['scenes', picture], ['figure', figure], ['none', single]] as const;
  for (const shape of ['soft', 'square']) for (const view of ['list', 'card']) {
    bench.resetDisplay({ 'master-board:inbox-view': view, 'master-board:shape': shape });
    const before = shape === 'soft' ? { listX: 272, qx: view === 'list' ? 542 : 262 } : { listX: 252, qx: view === 'list' ? 512 : 252 };
    for (const width of [1440, 1780, 2000]) {
      const wide = await browser.newContext({ viewport: { width, height: 900 } });
      await wide.addInitScript(NAME_SHIM); await wide.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
      const w = await wide.newPage(); const seen: { name: string; list: number[] | null; q: number[]; pane: number[] | null }[] = [];
      for (const [name, r] of kinds) {
        const label = `${shape} ${view} ${width}px ${name}`;
        await open(w, r); await w.evaluate(s => { document.documentElement.dataset.shape = s; }, shape);
        const frameOf = name === 'page' ? await pageFrame(w, deckPage.id) : null;
        await w.waitForTimeout(500);
        const at = await w.evaluate(() => {
          const box = (sel: string) => { const e = document.querySelector<HTMLElement>(sel); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.width)]; };
          const pane = document.querySelector<HTMLElement>('.inbox-document > .inbox-page-pane'), scroll = pane?.querySelector<HTMLElement>('.inbox-page-pane__scroll');
          const picture = pane?.querySelector<HTMLElement>('.inbox-side__picture .cscene, .inbox-side__picture');
          const frame = pane?.querySelector<HTMLIFrameElement>('.pages-frame');
          return { edge: Math.round(document.querySelector('.inbox-workspace')!.getBoundingClientRect().right), list: box('.inbox-workspace__body > .inbox'), q: box('.inbox-document__question')!, pane: box('.inbox-document > .inbox-page-pane'),
            inner: scroll ? scroll.clientWidth : null, picture: picture ? (() => { const b = picture.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.width)]; })() : null, shown: frame ? Math.round(frame.getBoundingClientRect().width) : null };
        });
        seen.push({ name, list: at.list, q: at.q, pane: at.pane });
        if (view === 'list') assert.deepEqual(at.list, [before.listX, 260], `${label}: the list moved or changed width: ${JSON.stringify(at.list)}`);
        assert.equal(at.q[0], before.qx, `${label}: the question column moved: ${JSON.stringify(at.q)}`);
        if (at.pane) {
          assert.equal(at.q[1], 400, `${label}: the question column changed width: ${JSON.stringify(at.q)}`);
          assert.ok(at.edge - (at.pane[0] + at.pane[1]) <= 32, `${label}: the pane ends ${at.edge - (at.pane[0] + at.pane[1])} px before the content edge (${at.edge}); at most 32 px: ${JSON.stringify(at)}`);
        }
        if (frameOf) {
          const inner = await frameOf.evaluate(() => innerWidth);
          assert.ok(Math.abs(inner - at.inner!) <= 1 && Math.abs(at.shown! - at.inner!) <= 1, `${label}: the page lays out at ${inner} px, shown at ${at.shown} px, in a pane of ${at.inner} px inside`);
        }
        if (at.picture) {
          assert.ok(at.picture[1] <= 1200, `${label}: the picture is ${at.picture[1]} px wide; at most 1200 px`);
          const free = at.inner! - at.picture[1];
          if (free > 8) assert.ok(Math.abs((at.picture[0] - at.pane![0]) - (at.pane![0] + at.inner! - at.picture[0] - at.picture[1])) <= 2, `${label}: the picture is not centred in the pane: ${JSON.stringify(at)}`);
          if (at.inner! <= 1200 + 56) assert.ok(at.picture[1] >= at.inner! - 64, `${label}: the picture does not use the pane (${at.picture[1]} of ${at.inner} px)`);
        }
      }
      for (const k of seen.slice(1, 3)) { assert.deepEqual(k.list, seen[0].list, `${shape} ${view} ${width}px: the list differs between ${k.name} and page`); assert.deepEqual(k.q, seen[0].q, `${shape} ${view} ${width}px: the question column differs between ${k.name} and page`); assert.deepEqual(k.pane, seen[0].pane, `${shape} ${view} ${width}px: the pane differs between ${k.name} and page`); }
      assert.deepEqual(seen[3].list, seen[0].list, `${shape} ${view} ${width}px: the list differs on the card with no picture`);
      assert.equal(seen[3].q[0], seen[0].q[0], `${shape} ${view} ${width}px: the question of the card with no pane starts elsewhere`);
      assert.ok(seen[3].q[1] >= seen[0].q[1] + seen[0].pane![1] - 1, `${shape} ${view} ${width}px: the card with no pane does not take the pane's width`);
      await wide.close();
    }
  }
  assert.deepEqual(errors, [], 'no page errors');
  await context.close();
  console.log(`inbox-deck-guard: ok · captures in ${out}`);
} finally {
  await browser?.close(); await content.close();
  await bench.stop();
}
