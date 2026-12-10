import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { ArtifactStatusSource, type StatusReader } from '../../server/artifact-status';
import { deckPageHtml, deckParts } from './question-deck-fixture';

/*
 * The Inbox card on a card like the real one (#209): a page with a status block and Contents,
 * five parts with two or three options, part 1 already drafted.
 * Since #229 (Inbox card redesign, #221) the card shows one part at a time with a stepper, and its page sits in a pane:
 * beside the question from 1100 px, a full-screen sheet opened by « See the page » below that.
 * At 1440 × 900 and at 1100 px the card opens on part 2 and its step is centred in the page pane beside it.
 * At 1099 and 390 px the sheet opens full-screen with part 2's step centred in its free screen; every option, the note and Skip
 * of the active part are reachable and clickable (nothing clips them, nothing covers them), and Send is clear of
 * the assistant button (skills/board-ui-design principle 12).
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-deck-phone.ts --no-write [--shots <dir>] [--before]
 * --before only takes the screenshots.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const shots = arg('--shots');
const before = process.argv.includes('--before');
if (shots) mkdirSync(shots, { recursive: true });

const titles = ['Today', 'Work', 'Inbox', 'Library', 'Notes'];
const parts = deckParts.slice(0, 5).map((part, index) => ({ ...part, title: titles[index], ask: `${titles[index]} page: old or new?` }));
assert.deepEqual(parts.map(part => part.options!.length), [3, 2, 3, 2, 2], 'two- and three-option parts');

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('inbox-deck-phone-worker', 'Synthetic redesign worker', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
// A status block above the page, like the real card: one open ticket.
const reader: StatusReader = {
  links: async targets => targets.map(target => ({ ref: target.ref, kind: 'ticket', title: 'Synthetic redesign from first principles, one system, every page',
    url: target.url, state: 'open', mergeCommit: null, mergedAt: null, checkedAt: null, error: null })),
  code: async check => ({ ...check, head: null, state: 'same', changed: [], checkedAt: null, error: null }),
} as StatusReader;
Object.defineProperty(bench.service, 'artifactStatus', { value: new ArtifactStatusSource(bench.service.artifactStatusStore, reader, () => bench.service.statusTargets(), undefined, async () => true) });

let pages = 0;
function ask() {
  const published = bench.service.pages.publish({ id: `synthetic-inbox-phone-${++pages}`, title: 'Synthetic redesign', project: 'master-board', purpose: 'decide', origin: 'work',
    status: { tickets: ['sample/engine#1'] },
    // Like pictures that load late, the page grows 700 px above every step 1.2 s after it opens.
    html: deckPageHtml().replace(/<p class="region__name">([^<]*)<\/p>/g, '<h3 class="region__name">$1</h3>')
      .replace('<body>', '<body><div id="late" style="height:0"></div>')
      .replace('</body>', '<script>setTimeout(function () { document.getElementById("late").style.height = "700px"; }, 1200);'
        + 'window.grow = function (px) { var late = document.getElementById("late"); late.style.height = (late.offsetHeight + px) + "px"; };</script></body>') } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
  const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: `toolu_${randomUUID()}`, attribution: 'confirmed-transcript' as const };
  const request = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Old or new look, page by page', ask: 'Choose old or new for each page, then send once.',
    comesFrom: 'A synthetic redesign with five pages.', standsNow: 'The page previews each option.', accepts: { text: true }, parts,
    context: [{ type: 'text', md: `[Open the page](http://127.0.0.1:47831/artifacts/${published.id})` }],
  } });
  bench.service.attention.saveDraft(request.id, { revision: request.revision, contentHash: request.contentHash, part: { id: parts[0].id, choice: parts[0].options![0].id } });
  return request;
}

async function open(page: Page, id: string) {
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(id)}`);
  await page.locator('.inbox-document .qpart').waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => !document.querySelector('.inbox-document .qpart[disabled]'));
  await page.locator('.inbox-page-pane .pages-frame').waitFor({ state: 'attached', timeout: 15_000 });
}
/** The stepper's current part (one part at a time, #229). */
const activePart = (page: Page) => page.evaluate(() => {
  const dots = [...document.querySelectorAll('.inbox-stepper > div > button')];
  return { at: dots.findIndex(dot => dot.getAttribute('aria-current') === 'step'), shown: [...document.querySelectorAll('.inbox-document .qpart')].map(part => part.getAttribute('data-part')) };
});
const shot = async (page: Page, name: string) => { if (shots) { await page.waitForTimeout(450); await page.screenshot({ path: join(shots, `${name}.png`) }); } };

/** The step the active part changes sits in the free screen: under the sticky bars, above the sheet if any. */
async function stepInView(page: Page, partId: string) {
  let frame = page.frames().find(frame => frame.url().includes('/pages/synthetic-inbox-phone-'));
  for (let i = 0; !frame && i < 100; i++) { await page.waitForTimeout(60); frame = page.frames().find(frame => frame.url().includes('/pages/synthetic-inbox-phone-')); }
  if (!frame) throw Error('no page frame');
  await frame.waitForFunction(() => !!(window as any).masterBoard?.apply);
  const region = await frame.evaluate(id => { const box = document.querySelector(`[data-mb-step="${id}"]`)!.getBoundingClientRect(); return { top: box.top + scrollY, height: box.height }; }, partId);
  const measure = () => page.evaluate(({ region }) => {
    // The free screen is the pane's scroll box (under its head, above its foot), and above Send when Send is pinned over it.
    const frame = document.querySelector('.inbox-page-pane .pages-frame')!.getBoundingClientRect();
    const pane = document.querySelector('.inbox-page-pane__scroll')!.getBoundingClientRect();
    const foot = document.querySelector<HTMLElement>('.inbox-actions');
    const sheet = !!document.querySelector('.inbox-page-pane.is-sheet.is-open');
    const limit = Math.min(pane.bottom, !sheet && foot && foot.offsetParent && getComputedStyle(foot).position !== 'static' ? foot.getBoundingClientRect().top : innerHeight);
    const top = frame.top + region.top;
    return { top, bottom: top + region.height, ceiling: pane.top, limit };
  }, { region });
  const deadline = Date.now() + 5_000;
  let last = await measure();
  while (Date.now() < deadline) {
    last = await measure();
    if (last.top >= last.ceiling - 0.5 && last.bottom <= last.limit + 0.5 && Math.abs(offCentre(last)) <= 2) break;
    await page.waitForTimeout(100);
  }
  await page.waitForTimeout(400);
  last = await measure();
  assert.ok(last.top >= last.ceiling - 0.5 && last.bottom <= last.limit + 0.5, `${partId} step is in the free screen: ${JSON.stringify(last)}`);
  // Centred, not only visible: the Board centres the region (#153, #221). Measured within 0.5 px; 2 px allowed.
  assert.ok(Math.abs(offCentre(last)) <= 2, `${partId} step is centred in the free screen (${offCentre(last).toFixed(1)} px off): ${JSON.stringify(last)}`);
}
const offCentre = (box: { top: number; bottom: number; ceiling: number; limit: number }) => (box.top + box.bottom) / 2 - (box.ceiling + box.limit) / 2;

/** Each option, the note and Skip of the active part: reachable by scrolling the sheet, fully visible and the top element at its centre. */
async function reachable(page: Page, partId: string) {
  const card = page.locator(`.inbox-document .qpart[data-part="${partId}"]`);
  // The card never scrolls or clips its part inside itself: from the part up to the card (article.inbox-document) and
  // its page, no box that is not overflow: visible holds more than it shows. (The deck's card was one such box.)
  const clipped = await card.evaluate(element => {
    const boxes: { box: string; hidden: number }[] = [];
    for (let parent: HTMLElement | null = element; parent && parent !== document.body && parent !== document.scrollingElement; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflowY !== 'visible' && parent.scrollHeight - parent.clientHeight > 1) boxes.push({ box: parent.className || parent.tagName, hidden: parent.scrollHeight - parent.clientHeight });
    }
    return boxes;
  });
  assert.deepEqual(clipped, [], 'the card does not scroll or clip its part inside itself');
  // Exactly this part's options: none missing, none added.
  const labels = (await card.locator('.qopts__label').allTextContents()).map(text => text.trim()).sort();
  const wanted = parts.find(part => part.id === partId)!.options!;
  assert.deepEqual(labels, wanted.map(option => option.label).sort(), `${partId}: exactly its options (${wanted.map(option => option.id).join(', ')})`);
  const targets = card.locator('.qopts__item, textarea, .qpart__skip');
  const count = await targets.count();
  assert.equal(count, wanted.length + 2, `${partId}: its options, the note and Skip`);
  assert.equal(await card.locator('textarea').count(), 1, `${partId}: exactly one note`);
  assert.deepEqual((await card.locator('button.qpart__skip').allTextContents()).map(text => text.trim()), ['Skip this question'], `${partId}: exactly one « Skip » button`);
  for (let index = 0; index < count; index++) {
    const target = targets.nth(index);
    // Scroll until the control is in the middle of the sheet.
    await target.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(50);
    const state = await target.evaluate(element => {
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      let clip: DOMRect | null = null;
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (/(auto|scroll|hidden)/.test(getComputedStyle(parent).overflowY)) { clip = parent.getBoundingClientRect(); break; }
      }
      return { box: box.toJSON(), hit: !!hit && (hit === element || element.contains(hit)), inside: box.top >= 0 && box.bottom <= innerHeight + 0.5
        && (!clip || (box.top >= clip.top - 0.5 && box.bottom <= clip.bottom + 0.5)), label: element.textContent?.trim().slice(0, 40) };
    });
    assert.ok(state.inside && state.hit, `${partId} control ${index} is visible and clickable: ${JSON.stringify(state)}`);
  }
  // A real click on the last option works.
  const options = card.locator('.qopts__item');
  await options.last().click();
  await page.waitForFunction(id => document.querySelector(`.inbox-document .qpart[data-part="${id}"] .qopts__item:last-child`)?.getAttribute('aria-pressed') === 'true', partId);
}

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  // 1099 and 1100 px: each side of the sheet threshold (InboxPageFigure: a sheet below 1100 px).
  for (const [width, theme] of [[1440, 'light'], [1100, 'light'], [1099, 'light'], [390, 'dark'], [390, 'light']] as const) {
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } as never });
    const context = await browser.newContext({ viewport: { width, height: width < 1200 ? 844 : 900 }, colorScheme: theme });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch { /* Sandboxed frame. */ } });
    // tsx names inner functions with __name; page.evaluate code runs without it.
    await context.addInitScript('globalThis.__name = value => value;');
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(`${error.name}: ${error.message}`));
    await open(page, ask().id);
    // After the page grew (the late block above every step).
    await page.waitForTimeout(1600);
    await shot(page, `${before ? 'before' : 'after'}-phone-${width}-${theme}`);
    if (!before) {
      // The deck opens on part 2, the first part to answer, and the page shows part 2's step.
      assert.deepEqual(await activePart(page), { at: 1, shown: [parts[1].id] }, 'the card opens on part 2, one part at a time');
      if (width >= 1100) {
        // From 1100 px the page is beside the question, open at once, with no « See the page ».
        assert.equal(await page.locator('.inbox-page-pane').isVisible(), true, `${width}: the page pane is beside the question`);
        assert.equal(await page.locator('.inbox-see-page').isVisible(), false, `${width}: no « See the page »`);
      } else {
        // Below 1100 px the page waits for « See the page », then opens full-screen.
        assert.equal(await page.locator('.inbox-page-pane').isVisible(), false, 'the page waits for « See the page »');
        await page.locator('.inbox-see-page').click();
        const sheet = await page.locator('.inbox-page-pane.is-open').evaluate(element => { const box = element.getBoundingClientRect(); return [box.left, box.top, box.right - innerWidth, box.bottom - innerHeight].map(Math.round); });
        assert.deepEqual(sheet, [0, 0, 0, 0], 'the page opens full-screen');
      }
      await stepInView(page, parts[1].id);
      if (width < 1100) { await shot(page, `after-sheet-${width}-${theme}`); await page.locator('.inbox-page-pane__close').click(); }
      if (width >= 1200) {
        // His own scroll inside the page (wheel, then PageDown) ends the re-centring: when the page grows after it,
        // the Board does not move the reader.
        const frame = page.frames().find(frame => frame.url().includes('/pages/synthetic-inbox-phone-'))!;
        const readerTop = () => page.evaluate(() => document.querySelector('.inbox-page-pane__scroll')!.scrollTop);
        for (const how of ['wheel', 'PageDown'] as const) {
          await page.locator('.inbox-stepper > div > button').nth(how === 'wheel' ? 2 : 3).click();
          await page.waitForTimeout(500);
          const box = (await page.locator('.inbox-page-pane__scroll').boundingBox())!;
          const start = await readerTop();
          await page.mouse.move(box.x + box.width / 2, 450);
          if (how === 'wheel') await page.mouse.wheel(0, 350);
          else { await frame.locator('h2').first().evaluate(element => (element as HTMLElement).ownerDocument.body.focus()); await page.mouse.click(box.x + box.width - 20, 450); await page.keyboard.press('PageDown'); }
          await page.waitForTimeout(400);
          const before = await readerTop();
          assert.ok(Math.abs(before - start) > 50, `${how} inside the page scrolls the reader (${start} → ${before})`);
          await frame.evaluate(() => (window as any).grow(400));
          await page.waitForTimeout(900);
          assert.ok(Math.abs(await readerTop() - before) <= 2, `${how} inside the page: the Board does not move the reader after he scrolled (${before} → ${await readerTop()})`);
        }
      }
      if (width < 1200) {
        for (const index of [1, 2]) {
          if (index !== 1) {
            await page.locator('.inbox-stepper > div > button').nth(index).click();
            await page.waitForFunction(id => document.querySelector('.inbox-document .qpart')?.getAttribute('data-part') === id, parts[index].id);
          }
          await reachable(page, parts[index].id);
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal page scroll');
        // Send stays clear of the assistant button (principle 12).
        // Both buttons are shown first (in the window, visible, the top element at their centre), then they must not overlap.
        const send = await page.evaluate(() => {
          const shown = (selector: string) => {
            const element = document.querySelector<HTMLElement>(selector);
            if (!element) return { selector, shown: false, why: 'missing' };
            const box = element.getBoundingClientRect(), style = getComputedStyle(element);
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            const why = box.width < 1 || box.height < 1 ? 'no size' : box.left < 0 || box.top < 0 || box.right > innerWidth + 0.5 || box.bottom > innerHeight + 0.5 ? 'outside the window'
              : style.visibility !== 'visible' || Number(style.opacity) === 0 || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ? 'hidden' : !hit || !(hit === element || element.contains(hit)) ? `covered by ${(hit as HTMLElement | null)?.className ?? 'nothing'}` : null;
            return { selector, shown: !why, why, box: box.toJSON() as DOMRect };
          };
          const a = shown('.inbox-actions .qform__send'), b = shown('.cbubble');
          const over = a.box && b.box ? a.box.left < b.box.right && a.box.right > b.box.left && a.box.top < b.box.bottom && a.box.bottom > b.box.top : null;
          return { send: [a.shown, a.why ?? null], assistant: [b.shown, b.why ?? null], over };
        });
        assert.deepEqual(send.send, [true, null], `${width}: Send is shown`);
        assert.deepEqual(send.assistant, [true, null], `${width}: the assistant button is shown`);
        assert.equal(send.over, false, `${width}: Send is clear of the assistant button`);
      }
      assert.deepEqual(errors, []);
      console.error(`pass: deck on a status card at ${width} (${theme}).`);
    }
    await context.close();
  }
  console.error('pass: inbox deck phone.');
} finally { await browser?.close(); await content.close(); await bench.stop(); }
