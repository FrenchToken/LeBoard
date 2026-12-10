import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { deckPageHtml, deckParts } from './question-deck-fixture';
import type { InputRequest, QuestionDocument } from '../../shared/attention';

/*
 * One Inbox layout for every card (#221 feedback, 15 Nov): the list column keeps its width between a card
 * with a linked page and a text-only card; the page pane draws the page at scale 1 and centres the current
 * part's region; the footer never moves while he types a note.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-deck-layout.ts --no-write -- --out <directory>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 && process.argv[outAt + 1] ? process.argv[outAt + 1] : join(home, 'inbox-deck-layout'));
const probe = process.argv.includes('--probe');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('inbox-deck-layout', 'Library worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async () => ({ state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }) });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-inbox-deck-layout', attribution: 'confirmed-transcript' as const };
const ask = (document: QuestionDocument) => bench.service.attention.ask(caller, { requestId: randomUUID(), document });
// A wide mock-up: one region is 1440 px wide, as a full-screen design would be.
// A wide mock-up: the last screen is 1440 px wide and its region sits on the right, as in a full-screen design.
const wide = deckPageHtml().replace('</style>', '.screen:nth-of-type(5) { min-width:1440px; } .region { right:auto; width:560px; } #footer { left:780px; width:600px; }</style>');
const published = bench.service.pages.publish({ id: 'library-clearer-list', title: 'Library: clearer list', project: 'master-board', purpose: 'decide', origin: 'work', html: wide } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
// The Learn card's shape (15 Nov): two parts, one region at the top of a long page, one at its very bottom.
const learnHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
body { margin:0; font:17px/1.5 system-ui, sans-serif; } section { padding:32px 40px; } .filler { height:2600px; border-top:1px solid #ccc; }
.region { padding:20px; border:1px solid #bbb; height:220px; box-sizing:border-box; } .region b { font-size:22px; }
</style></head><body><section><h1>Learn</h1><div class="region" id="landing" data-mb-step="landing"><b data-v="landing">Skills first</b></div></section>
<section class="filler"><p>Other parts of the page.</p></section>
<section><div class="region" id="todayCard" data-mb-step="todayCard"><b data-v="todayCard">Today card: one line</b></div></section>
<script>window.masterBoard = { apply: function (c) { document.documentElement.setAttribute('data-' + c.part, c.option); document.documentElement.dataset.mbLast = c.part + '=' + c.option;
  var v = document.querySelector('[data-v="' + c.part + '"]'); if (v) v.textContent = c.part + ': ' + c.option; } };</script></body></html>`;
const learnPage = bench.service.pages.publish({ id: 'learn-a-dashboard', title: 'Learn: a dashboard that opens on your skills', project: 'master-board', purpose: 'decide', origin: 'work', html: learnHtml } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const learn = (): QuestionDocument => ({
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Learn: the new dashboard', ask: 'Build the Learn dashboard as in the mock-up?',
  comesFrom: 'Goal: Learn opens on your skills.', standsNow: `Part: Learn landing. Mock-up: ${bench.base}/artifacts/${learnPage.id}`, accepts: { text: true },
  context: [{ type: 'text', md: `[Learn mock-up](${bench.base}/artifacts/${learnPage.id})` }],
  parts: [
    { id: 'landing', title: 'Landing', ask: 'What should Learn open on?', step: 'landing', options: [
      { id: 'a', label: 'Skills first', consequence: 'Your levels and the next drill on top.', preview: { choice: 'landing=a' } },
      { id: 'b', label: 'Course first', consequence: 'Today\'s course on top, skills below.', preview: { choice: 'landing=b' } },
      { id: 'c', label: 'Calendar first', consequence: 'The week plan on top.', preview: { choice: 'landing=c' } },
      { id: 'today', label: 'Keep today\'s page', consequence: 'Nothing changes.', preview: { choice: 'landing=today' } }] },
    { id: 'todayCard', title: 'Today card', ask: 'How should the Today card read?', step: 'todayCard', options: [
      { id: 'a', label: 'One line', consequence: 'The next step only.', preview: { choice: 'todayCard=a' } },
      { id: 'b', label: 'Three lines', consequence: 'Next step, why, and time.', preview: { choice: 'todayCard=b' } }] },
  ],
});
const open_ = (): QuestionDocument => ({ schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Name the view', ask: 'What should we call the new view?',
  comesFrom: 'Goal: one clear name.', standsNow: 'Part: Library naming.', accepts: { text: true } });
const practice = (): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'practice', title: 'Check: cache keys', ask: 'Which key misses the cache after a lockfile change?',
  comesFrom: 'Goal: CI cache.', standsNow: 'Part: practice.', accepts: { text: true }, options: [{ id: 'a', label: 'hash(lockfile)' }, { id: 'b', label: 'branch name' }] });
const paged = (): QuestionDocument => ({
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Library: build the new list?', ask: 'Build the Library as in the mock-up?',
  comesFrom: 'Goal: the Library shows all your pages clearly.', standsNow: `Part: Library presentation. Mock-up: ${bench.base}/artifacts/${published.id}`,
  accepts: { text: true }, parts: deckParts, context: [{ type: 'text', md: `[Library mock-up](${bench.base}/artifacts/${published.id})` }],
});
const plain = (): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Keep the filter', ask: 'Keep the visible topic filter above the list?',
  comesFrom: 'Goal: no hidden filter.', standsNow: 'Part: Library list.', accepts: { text: true }, options: [{ id: 'keep', label: 'Keep' }, { id: 'drop', label: 'Drop' }] });
async function until(check: () => boolean | Promise<boolean>, why: string, ms = 12000) { for (const end = Date.now() + ms; !(await check());) { if (Date.now() > end) throw Error(why); await new Promise(r => setTimeout(r, 50)); } }
async function open(page: Page, r: InputRequest) { await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}`); await page.locator('.inbox-question').waitFor(); }
const pageFrame = (page: Page) => page.frames().find(f => f.url().includes(`/pages/${published.id}/`));
const footer = (page: Page) => page.evaluate(() => {
  const bar = document.querySelector<HTMLElement>('.inbox-actions')!.getBoundingClientRect();
  const send = document.querySelector<HTMLElement>('.inbox-actions .qform__send')!.getBoundingClientRect();
  const status = document.querySelector<HTMLElement>('.inbox-actions .qparts__status, .inbox-actions .qform__saved');
  return { y: bar.y, h: bar.height, sendX: send.x, sendY: send.y, sendW: send.width, status: status?.textContent ?? '' };
});
/** Types 40 characters one by one into the visible note and returns every footer box seen. */
async function typeNote(page: Page) {
  const note = page.locator('.inbox-document .inbox-note textarea:visible').first();
  await note.click(); await page.waitForTimeout(600);
  const seen = [await footer(page)];
  const sample = async () => { for (let i = 0; i < 4; i++) { seen.push(await footer(page)); await page.waitForTimeout(25); } };
  for (const ch of 'Keep the rows short and the dots visible.'.slice(0, 40)) { await page.keyboard.type(ch); await sample(); }
  await page.waitForTimeout(900); seen.push(await footer(page));
  return seen;
}
function still(seen: Awaited<ReturnType<typeof footer>>[], label: string) {
  const first = seen[0];
  const moved = seen.filter(s => s.y !== first.y || s.h !== first.h || s.sendX !== first.sendX || s.sendY !== first.sendY || s.sendW !== first.sendW);
  if (probe) console.log(label, JSON.stringify([...new Set(seen.map(s => JSON.stringify(s)))]));
  assert.equal(moved.length, 0, `${label}: the footer moved while typing: ${JSON.stringify(moved.slice(0, 3))} from ${JSON.stringify(first)}`);
}
/** Where the current part's region sits in the page pane, in Board pixels. */
async function region(page: Page, step: string) {
  const frame = (await (await page.locator('.inbox-page-pane .pages-frame').elementHandle())!.contentFrame())!;
  const inner = await frame.evaluate(id => { const n = document.getElementById(id)!; const r = n.getBoundingClientRect(); return { top: r.top, left: r.left, width: r.width, height: r.height, outlined: n.hasAttribute('data-mb-focus'), focused: document.querySelectorAll('[data-mb-focus]').length }; }, step);
  const outer = await page.evaluate(() => {
    const f = document.querySelector<HTMLIFrameElement>('.inbox-page-pane .pages-frame')!, box = f.getBoundingClientRect();
    const scroll = document.querySelector<HTMLElement>('.inbox-page-pane__scroll')!, view = scroll.getBoundingClientRect();
    let scaled = false; for (let n: HTMLElement | null = f; n; n = n.parentElement) if (getComputedStyle(n).transform !== 'none') scaled = true;
    return { frame: { x: box.x, y: box.y, width: box.width, offset: f.offsetWidth }, view: { x: view.x, y: view.y, width: scroll.clientWidth, height: scroll.clientHeight },
      scroll: { top: scroll.scrollTop, maxTop: scroll.scrollHeight - scroll.clientHeight, left: scroll.scrollLeft, wide: scroll.scrollWidth }, scaled };
  });
  const r = { x: outer.frame.x + inner.left, y: outer.frame.y + inner.top, width: inner.width, height: inner.height };
  return { ...outer, r, outlined: inner.outlined, focused: inner.focused };
}
/** The region is fully inside the pane and in its middle (or the pane is scrolled as far as it goes). */
async function centred(page: Page, step: string, label: string, whole = true) {
  let last: Awaited<ReturnType<typeof region>> | undefined;
  await until(async () => {
    const at = last = await region(page, step);
    const inside = !whole ? at.r.x >= at.view.x - 1 && at.r.y >= at.view.y - 1 && at.r.y < at.view.y + at.view.height : at.r.x >= at.view.x - 1 && at.r.x + at.r.width <= at.view.x + at.view.width + 1 && at.r.y >= at.view.y - 1 && at.r.y + at.r.height <= at.view.y + at.view.height + 1;
    const mid = Math.abs(at.r.y + at.r.height / 2 - (at.view.y + at.view.height / 2)) <= 24 || at.scroll.top <= 1 || at.scroll.top >= at.scroll.maxTop - 1;
    return inside && mid && at.outlined && at.focused === 1;
  }, `${label}: the ${step} region is not fully visible, centred and outlined: ${JSON.stringify(last)}`, 6000).catch(e => { throw Error(`${e.message} ${JSON.stringify(last)}`); });
  assert.equal(last!.scaled, false, 'the page pane is not scaled'); assert.equal(Math.round(last!.frame.width), last!.frame.offset, 'the page is drawn at scale 1');
  return last!;
}
const layout = (page: Page) => page.evaluate(() => {
  const q = document.querySelector<HTMLElement>('.inbox-document__question')!.getBoundingClientRect();
  const pane = document.querySelector<HTMLElement>('.inbox-document > .inbox-page-pane')!.getBoundingClientRect();
  return { q: [Math.round(q.x), Math.round(q.y), Math.round(q.width), Math.round(q.height)], pane: Math.round(pane.x), scrollY };
});
function same(a: Awaited<ReturnType<typeof layout>>, b: Awaited<ReturnType<typeof layout>>, label: string) {
  assert.ok(a.q.every((v, i) => Math.abs(v - b.q[i]) <= 1) && Math.abs(a.pane - b.pane) <= 1, `${label}: the layout changed: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  assert.equal(b.scrollY, 0, `${label}: the window scrolled`);
}
const paneScroll = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>('.inbox-page-pane__scroll')!.scrollTop);
const listWidth = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>('.inbox-workspace__body > .inbox')?.getBoundingClientRect().width ?? 0);
const cardX = (page: Page) => page.evaluate(() => Math.round(document.querySelector<HTMLElement>('.inbox-card-pane')!.getBoundingClientRect().x));
const stepTo = async (page: Page, index: number) => { await page.locator('.inbox-stepper').getByRole('button', { name: new RegExp(`^${index + 1}\\.`) }).click(); };
const NAME_SHIM = 'globalThis.__name = value => value;';
let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [390, 'light']] as const) {
    bench.resetDisplay({ 'master-board:inbox-view': 'list' });
    const card = ask(paged()), small = ask(plain());
    const learnCard = ask(learn()), openCard = ask(open_()), practiceCard = ask(practice());
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(NAME_SHIM);
    await context.addInitScript(({ theme }) => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); } catch {} }, { theme });
    const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    await open(page, card);
    if (width === 1440) {
      // One Inbox shell: every tab keeps the header, the tab bar and the content's left edge; the window never scrolls.
      await page.goto(`${bench.base}/inbox`); await page.locator('.inbox-shell').waitFor();
      const shell = () => page.evaluate(() => {
        const box = (q: string) => { const r = document.querySelector<HTMLElement>(q)!.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); };
        const content = document.querySelector<HTMLElement>('.inbox-workspace__body > *');
        return { header: box('.inbox-shell'), tabs: box('.inbox-shell .inbox-toolbar__tabs'), left: Math.round(content?.getBoundingClientRect().x ?? -1), scrollY,
          current: document.querySelector('.inbox-shell .inbox-tab[aria-current]')?.textContent ?? '' };
      });
      const home = await shell();
      const tabCount = await page.locator('.inbox-shell .inbox-tab').count();
      assert.equal(tabCount, 8, 'eight tabs: You owe, New, Done, Undelivered, Answered, Closed, Deleted, Mail');
      for (let i = 0; i < tabCount; i++) {
        await page.locator('.inbox-shell .inbox-tab').nth(i).click(); await page.waitForTimeout(400);
        const now = await shell();
        assert.ok(now.header.every((v, k) => Math.abs(v - home.header[k]) <= 1) && now.tabs.every((v, k) => Math.abs(v - home.tabs[k]) <= 1) && Math.abs(now.left - home.left) <= 1,
          `tab ${i} (${now.current}) changes the Inbox shell: ${JSON.stringify(now)} vs ${JSON.stringify(home)}`);
        assert.equal(now.scrollY, 0, `tab ${i} scrolled the window`);
        await page.screenshot({ path: join(out, `tab-${i}-${now.current.replace(/\W+/g, '-')}-${theme}-${width}.png`) });
      }
      // The Learn card: the second part's region sits at the very bottom of the page. Choosing the part takes the
      // page there by itself (centre in the pane's middle third); the window and the question pane never move.
      await open(page, learnCard);
      const learnFrame = () => page.frames().find(f => f.url().includes(`/pages/${learnPage.id}/`));
      await until(() => !!learnFrame(), 'the Learn page did not load');
      await learnFrame()!.waitForFunction(() => !!document.getElementById('todayCard')?.getBoundingClientRect().height);
      if (probe) console.log('chain', JSON.stringify(await page.evaluate(() => { const out: any[] = []; for (let n: HTMLElement | null = document.querySelector('.inbox-page-pane__scroll'); n && n !== document.body; n = n.parentElement) { const cs = getComputedStyle(n); out.push([n.className.slice(0, 40), Math.round(n.getBoundingClientRect().height), cs.height, cs.overflowY, cs.display]); } return out; })));
      const start = await layout(page); assert.equal(start.scrollY, 0, 'the window starts at the top');
      await centred(page, 'landing', 'Learn part 1'); await page.waitForTimeout(700); const lands = await region(page, 'landing');
      await page.locator('.qpart[data-part="landing"] .qopts__item').nth(1).click();
      await learnFrame()!.waitForFunction(() => (document.documentElement.dataset.mbLast ?? '').startsWith('landing='));
      await page.waitForTimeout(500);
      same(start, await layout(page), 'Learn option click');
      assert.equal(await paneScroll(page), lands.scroll.top, 'a choice whose region is in view does not move the page');
      await stepTo(page, 1);
      const bottom = await centred(page, 'todayCard', 'Learn part 2 at the bottom');
      const mid = bottom.r.y + bottom.r.height / 2, third = bottom.view.height / 3;
      assert.ok(mid >= bottom.view.y + third && mid <= bottom.view.y + 2 * third, `the bottom region is in the pane's middle third: ${JSON.stringify(bottom)}`);
      same(start, await layout(page), 'Learn part switch');
      await page.waitForTimeout(700); const kept = await paneScroll(page);
      await page.locator('.qpart[data-part="todayCard"] .qopts__item').last().click();
      await learnFrame()!.waitForFunction(() => (document.documentElement.dataset.mbLast ?? '').startsWith('todayCard='));
      await page.waitForTimeout(500);
      same(start, await layout(page), 'Learn second option click'); const after = await paneScroll(page); assert.equal(after, kept, `moved ${kept} -> ${after}`); assert.equal(after, kept, 'the page pane stays put on a choice in view');
      await page.screenshot({ path: join(out, `learn-bottom-${theme}-${width}.png`) });
      // Four kinds of card, opened one after the other: the same question column and page pane edge.
      for (const [r, label] of [[card, 'eight-part page card'], [small, 'single choice'], [openCard, 'open answer'], [practiceCard, 'practice']] as const) {
        // Practice cards live in the Practice list: that one opens from its link.
        const row = page.locator(`.inbox-workspace__body > .inbox .qrow[data-request="${r.id}"] .qrow__title`).first();
        if (r === practiceCard) await open(page, r); else await row.click();
        await page.locator(`.inbox-document[data-question="${r.id}"]`).waitFor();
        await page.waitForTimeout(300);
        same(start, await layout(page), `${label} opened from the list`);
        const choice = page.locator('.inbox-document .qopts__item').first();
        if (r !== card && await choice.count()) { await choice.click(); await page.waitForTimeout(300); same(start, await layout(page), `${label} after a click`); }
        await page.screenshot({ path: join(out, `kind-${label.replace(/\W+/g, '-')}-${theme}-${width}.png`) });
      }
      await open(page, card);
      await until(() => !!pageFrame(page), 'the page frame did not load');
      await pageFrame(page)!.waitForFunction(step => !!document.getElementById(step)?.getBoundingClientRect().height, deckParts[0].step!);
      // One layout: the list column has the same width beside a page card and a text-only card, and the card does not move.
      const pagedList = await listWidth(page), pagedX = await cardX(page);
      assert.ok(Math.abs(pagedList - 260) <= 1, `the list is a 260 px column beside a page card: ${pagedList}`);
      const opened = await centred(page, deckParts[0].step!, 'first part', false);
      assert.ok(opened.view.y + opened.view.height <= (await footer(page)).y + 1, `the page pane ends above the footer: ${JSON.stringify(opened.view)}`);
      await page.screenshot({ path: join(out, `list-open-${theme}-${width}.png`) });
      await open(page, small);
      assert.equal(await listWidth(page), pagedList, 'the list keeps its width on a text-only card');
      assert.equal(await cardX(page), pagedX, 'the card starts at the same place');
      await page.screenshot({ path: join(out, `plain-card-${theme}-${width}.png`) });
      await open(page, card);
      assert.equal(await listWidth(page), pagedList, 'the list keeps its width back on the page card');
      // Fold the list: the page pane takes the width, and the choice is remembered after a reload.
      await page.locator('.inbox-card-nav .inbox-list-toggle').click();
      await until(async () => (await listWidth(page)) === 0, 'the list did not fold');
      await page.reload(); await page.locator('.inbox-question').waitFor();
      assert.equal(await listWidth(page), 0, 'the folded list is remembered');
      await until(() => !!pageFrame(page), 'the page frame did not load again');
      await pageFrame(page)!.waitForFunction(step => !!document.getElementById(step)?.getBoundingClientRect().height, deckParts[0].step!);
      const first = await centred(page, deckParts[0].step!, 'folded list');
      assert.ok(first.view.width >= 760, `the page pane is at least 760 px wide with the list folded: ${first.view.width}`);
      await page.screenshot({ path: join(out, `list-folded-${theme}-${width}.png`) });
      // Each part re-centres its own region; a choice applies live and keeps the region in view.
      await stepTo(page, 2); await centred(page, deckParts[2].step!, 'part 3');
      await page.locator(`.qpart[data-part="${deckParts[2].id}"] .qopts__item`).last().click();
      await pageFrame(page)!.waitForFunction(() => (document.documentElement.dataset.mbLast ?? '').startsWith('sidebar='));
      await centred(page, deckParts[2].step!, 'part 3 after a choice');
      await stepTo(page, 5); await centred(page, deckParts[5].step!, 'part 6');
      // The wide screen: the frame is as wide as the page, the pane scrolls sideways, the region is not clipped.
      await stepTo(page, 7); const far = await centred(page, deckParts[7].step!, 'part 8 on the wide screen');
      assert.ok(far.frame.width >= 1440 && far.scroll.wide > far.view.width, `the wide page scrolls sideways in the pane: ${JSON.stringify(far)}`);
      await page.screenshot({ path: join(out, `wide-region-${theme}-${width}.png`) });
      await stepTo(page, 0); const back = await centred(page, deckParts[0].step!, 'back to part 1');
      assert.ok(back.r.x >= back.view.x - 1, 'part 1 is visible again on the left');
      await page.locator('.inbox-card-nav .inbox-list-toggle').click();
      await until(async () => Math.abs((await listWidth(page)) - 260) <= 1, 'the list did not open again');
    } else {
      await page.getByRole('button', { name: 'See the page', exact: true }).click();
      await page.locator('.inbox-page-pane.is-open .pages-frame').waitFor();
      await until(() => !!pageFrame(page), 'the page sheet did not load');
      await pageFrame(page)!.waitForFunction(step => !!document.getElementById(step)?.getBoundingClientRect().height, deckParts[0].step!);
      const sheet = await page.locator('.inbox-page-pane.is-open').boundingBox(); assert.ok(sheet && sheet.width === 390 && sheet.y === 0, 'the page opens full-screen');
      const phone = await region(page, deckParts[0].step!);
      assert.equal(phone.scaled, false, 'the phone page is not scaled');
      await centred(page, deckParts[0].step!, 'phone sheet', false);
      await page.screenshot({ path: join(out, `page-sheet-${theme}-${width}.png`) });
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await page.locator('.inbox-page-pane.is-open').waitFor({ state: 'detached' });
      await page.screenshot({ path: join(out, `card-${theme}-${width}.png`) });
    }
    // Footer: a draft exists first (a choice), then 40 typed characters never move it.
    await page.locator(`.qpart[data-part="${deckParts[0].id}"] .qopts__item`).first().click();
    await page.locator('.inbox-actions .qparts__status', { hasText: 'Draft saved' }).waitFor();
    // The shown part stays the same while he types: the card no longer jumps to the next part.
    const before = await page.locator('.inbox-stepper__count').innerText();
    still(await typeNote(page), `paged card ${theme} ${width}`);
    assert.equal(await page.locator('.inbox-stepper__count').innerText(), before, 'the part did not change while typing');
    await page.screenshot({ path: join(out, `typed-note-${theme}-${width}.png`) });
    await open(page, small);
    await page.locator('.qopts__item', { hasText: 'Keep' }).click();
    await page.locator('.inbox-actions .qform__saved').waitFor();
    still(await typeNote(page), `plain card ${theme} ${width}`);
    assert.deepEqual(errors, []); await context.close();
  }
  console.log(`inbox-deck-layout: ok · captures in ${out}`);
} finally {
  await browser?.close(); await content.close();
  await bench.stop();
}
