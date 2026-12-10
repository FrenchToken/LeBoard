import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { ArtifactStatusSource, type StatusReader } from '../../server/artifact-status';
import { startArtifactContent } from '../../server/artifact-content';
import type { QuestionDocument } from '../../shared/attention';

/*
 * #425 item 1 (Sol review of PR 429): the page's « Current status » in the Inbox card's page pane.
 * 1. It opens as a panel over the page: the page region, the card's footer and the window do not move; Escape, a click
 *    outside and the chevron close it; the next step still centres.
 * 2. At pane widths near 1088, 528 and 390 px the line keeps its alert, its states, its badge and its chevron, unclipped.
 * 3. A change is acknowledged only when the panel is opened; an observer never acknowledges.
 * 4. A page with no status shows no line at any moment, even when the status answer is slow.
 * 5. In French: states, alert, badge and the refresh button.
 * Synthetic pages, fake GitHub reader, temporary HOME.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-page-status-425.ts --no-write
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('status-425', 'Synthetic status author', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const sha = 'a'.repeat(40), head = 'b'.repeat(40);
let merged = false, changed = false, worstLong = false, offline = false;
const WORST: Record<number, string> = { 1: 'not-planned', 2: 'completed', 3: 'closed-unmerged', 4: 'draft' };
const reader: StatusReader = {
  links: async targets => { if (offline) throw Error('Synthetic offline'); return targets.map(target => target.ref.startsWith('sample/worst') ? { ref: target.ref, kind: target.number <= 2 ? 'ticket' : 'pr', title: 'Synthetic long title',
    url: target.url, state: worstLong ? WORST[target.number] : 'open', mergeCommit: null, mergedAt: null, checkedAt: null, error: null } : { ref: target.ref, kind: target.number === 1 ? 'ticket' : 'pr', title: target.number === 1 ? 'Save a row' : 'Keep saved rows',
    url: target.url, state: target.number === 1 || !merged ? 'open' : 'merged', mergeCommit: target.number !== 1 && merged ? sha : null,
    mergedAt: target.number !== 1 && merged ? '2026-11-05T22:00:00Z' : null, checkedAt: null, error: null } as never); },
  code: async check => offline ? (() => { throw Error('Synthetic offline'); })() : ({ ...check, head: changed ? head : sha, state: changed ? 'changed' : 'same', changed: changed ? ['server/synthetic.ts'] : [], checkedAt: null, error: null }),
};
const source = new ArtifactStatusSource(bench.service.artifactStatusStore, reader, () => bench.service.statusTargets(), undefined, async () => true);
Object.defineProperty(bench.service, 'artifactStatus', { value: source });
const status = { tickets: ['sample/engine#1'], prs: ['sample/engine#2'], code: [{ repository: 'sample/engine', sha, branch: 'main', paths: ['server/synthetic.ts:12'] }] };

// A decision page with four step regions (the fixture of inbox-pane-arrival-398), now with a status.
const paragraph = (n: number) => `<p>Synthetic context sentence ${n}, long enough to wrap over several lines of the page.</p>`;
const steps = ['tickets', 'inbox', 'register'];
const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:17px/1.6 system-ui;margin:0;padding:24px}h2{margin:6px 0 12px}.mock{height:900px;background:linear-gradient(#ddd,#bbb)}</style></head><body><h1>Synthetic redesign</h1>${paragraph(0)}`
  + steps.map((id, i) => `<h2 id="h-${id}">Part ${i + 1}: the ${id}</h2><div data-mb-step="${id}"><p>Today, then the new one.</p><div class="mock"></div></div>${paragraph(10 + i)}`).join('') + '</body></html>';
const page0 = bench.service.pages.publish({ id: 'status-425-page', title: 'Synthetic redesign', project: 'master-board', purpose: 'decide', origin: 'work', html, status } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const plain = bench.service.pages.publish({ id: 'status-425-plain', title: 'Synthetic plain page', project: 'master-board', purpose: 'explain', origin: 'work', html: '<!doctype html><html><body><h1>Synthetic plain page</h1><p>No status.</p></body></html>' } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-status-425', attribution: 'confirmed-transcript' as const };
const link = (id: string) => `${bench.base}/artifacts/${id}`;
const document: QuestionDocument = { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic redesign: three choices', ask: 'Choose each part.',
  comesFrom: 'Goal: a synthetic redesign.', standsNow: `Mock-up: ${link(page0.id)}`, accepts: { text: true }, context: [{ type: 'text', md: `[Mock-up](${link(page0.id)})` }],
  parts: steps.map((id, i) => ({ id, title: `Part ${i + 1}`, ask: `Which ${id}?`, step: id, options: [{ id: 'today', label: 'Keep today' }, { id: 'new', label: 'The new one' }] })) };
const card = bench.service.attention.ask(caller, { requestId: randomUUID(), document });
const plainCard = bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Synthetic plain', ask: 'Read the plain page.',
  comesFrom: 'Goal: a synthetic check.', standsNow: `Page: ${link(plain.id)}`, accepts: { text: true }, context: [{ type: 'text', md: `[Page](${link(plain.id)})` }] } as QuestionDocument });
// The worst line: four long states and both alerts (code changed, GitHub unread), with something new.
const worst = bench.service.pages.publish({ id: 'status-425-worst', title: 'Synthetic worst status', project: 'master-board', purpose: 'explain', origin: 'work',
  html: '<!doctype html><html><body><h1>Synthetic worst status</h1>' + '<p>Synthetic paragraph.</p>'.repeat(40) + '</body></html>',
  status: { tickets: ['sample/worst#1', 'sample/worst#2'], prs: ['sample/worst#3', 'sample/worst#4'], code: [{ repository: 'sample/worst', sha, branch: 'main', paths: ['server/synthetic.ts:12'] }] } } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const worstCard = bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Synthetic worst', ask: 'Read the worst page.',
  comesFrom: 'Goal: a synthetic check.', standsNow: `Page: ${link(worst.id)}`, accepts: { text: true }, context: [{ type: 'text', md: `[Page](${link(worst.id)})` }] } as QuestionDocument });
const key = `page:${page0.id}`;
await source.refresh([key]);
merged = true; changed = true; await source.refresh([key]);
const statusNow = async () => (await (await fetch(`${bench.base}/api/catalogue/status?key=${encodeURIComponent(key)}`)).json()) as { version: number; seenVersion: number };
assert.ok((await statusNow()).version > (await statusNow()).seenVersion, 'the fixture starts with something new');

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
const errors: string[] = [];
async function context(width: number, locale: 'en' | 'fr' = 'en', height = 950): Promise<BrowserContext> {
  bench.resetDisplay({ 'master-board:inbox-view': 'card' });
  const value = await browser.newContext({ viewport: { width, height }, locale: locale === 'fr' ? 'fr-FR' : 'en-US' });
  // tsx names inner functions with __name; page.evaluate bodies need it defined.
  await value.addInitScript('window.__name = (f) => f');
  await value.addInitScript(l => { if (window !== window.top) return; try { localStorage.setItem('master-board.locale', l); localStorage.setItem('master-board:inbox-view', 'card'); } catch { /* none */ } }, locale);
  return value;
}
async function openCard(ctx: BrowserContext, id: string, query = '') {
  const page = await ctx.newPage(); page.setDefaultTimeout(15_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(id)}${query}`);
  // Below 1100 px the pane is a sheet behind « See the page »: the frame is there, not shown.
  await page.locator('.inbox-page-pane .pages-frame').waitFor({ state: 'attached' });
  return page;
}
const line = (page: Page) => page.locator('.artifact-status--line');
const summary = (page: Page) => line(page).locator(':scope > summary');
const panel = (page: Page) => line(page).locator('.artifact-status__body');
/** Positions that must not move when the panel opens or closes. */
const positions = (page: Page) => page.evaluate(() => {
  const box = (selector: string) => { const r = document.querySelector(selector)!.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.left), Math.round(r.width), Math.round(r.height)].join(','); };
  return { scroll: box('.inbox-page-pane__scroll'), frame: box('.inbox-page-pane .pages-frame'), footer: box('.inbox-actions'),
    scrollTop: document.querySelector('.inbox-page-pane__scroll')!.scrollTop, window: scrollY };
});
/** The panel takes the focus once it is open (the toggle event, then React's effect): wait up to 2 s for it. */
const focusIn = (page: Page) => page.waitForFunction(() => Boolean(document.querySelector('.artifact-status__body')?.contains(document.activeElement)), undefined, { timeout: 2000 }).then(() => true, () => false);
const settle = async (page: Page) => { let last = ''; for (let i = 0; i < 30; i++) { await page.waitForTimeout(150); const now = JSON.stringify(await positions(page)); if (now === last) return; last = now; } };
try {
  // 3a. Observer: opening and refreshing never acknowledge.
  {
    const ctx = await context(1440), page = await openCard(ctx, card.id, '?observer=1');
    let posts = 0; page.on('request', request => { if (request.method() === 'POST' && request.url().includes('/api/catalogue/status/seen')) posts++; });
    await summary(page).waitFor();
    const before = await statusNow();
    await summary(page).click(); await panel(page).waitFor();
    await panel(page).getByRole('button', { name: 'Refresh status' }).click();
    await page.waitForTimeout(2000);
    assert.equal(posts, 0, 'an observer never acknowledges');
    assert.equal((await statusNow()).seenVersion, before.seenVersion);
    await ctx.close();
  }
  // 3b. Folded visit: still new. Open: acknowledged.
  {
    const ctx = await context(1440), page = await openCard(ctx, card.id);
    await summary(page).getByText('New', { exact: true }).waitFor();
    await page.waitForTimeout(2500);
    const folded = await statusNow();
    assert.ok(folded.version > folded.seenVersion, 'a folded line does not acknowledge');
    await page.reload(); await summary(page).getByText('New', { exact: true }).waitFor();
    await summary(page).click(); await panel(page).waitFor();
    await page.waitForFunction(async ({ base, key }) => { const s = await (await fetch(`${base}/api/catalogue/status?key=${encodeURIComponent(key)}`)).json(); return s.seenVersion === s.version; }, { base: bench.base, key });
    await ctx.close();
  }
  // 1. The panel lies over the page: nothing moves; Escape, a click outside and the chevron close it; the next step still centres.
  merged = false; await source.refresh([key]); merged = true; await source.refresh([key]);
  {
    const ctx = await context(1440, 'en', 900), page = await openCard(ctx, card.id);
    await summary(page).waitFor(); await settle(page);
    const rest = await positions(page);
    // A click in the visible part of the page itself: the page is an iframe, below the panel.
    const inPage = async () => {
      const p = (await panel(page).boundingBox())!, pane = (await page.locator('.inbox-page-pane__scroll').boundingBox())!;
      await page.mouse.click(pane.x + 40, Math.round((p.y + p.height + pane.y + pane.height) / 2));
    };
    const closers: [string, () => Promise<unknown>][] = [
      ['Escape', () => page.keyboard.press('Escape')],
      ['a click outside', () => page.locator('.inbox-question').click()],
      ['the chevron', () => summary(page).click()],
      ['a click in the page', inPage],
      ['a second click in the page', inPage],
    ];
    for (const [name, close] of closers) {
      await summary(page).click(); await panel(page).waitFor();
      assert.equal(await focusIn(page), true, `focus goes into the panel (${name})`);
      const box = (await panel(page).boundingBox())!, lineBox = (await summary(page).boundingBox())!;
      assert.ok(box.y >= lineBox.y + lineBox.height - 1, 'the panel opens under the line');
      assert.deepEqual(await positions(page), rest, `opening moves nothing (${name})`);
      await close();
      await panel(page).waitFor({ state: 'hidden' });
      assert.deepEqual(await positions(page), rest, `closing with ${name} moves nothing`);
      assert.equal(await page.locator('.inbox-page-pane .pages-frame').count(), 1, `${name} leaves the page open`);
    }
    // By the keyboard: Enter opens and focus goes into the panel; Escape closes and focus is back on the line.
    await summary(page).focus(); await page.keyboard.press('Enter'); await panel(page).waitFor();
    assert.equal(await focusIn(page), true, 'Enter: focus in the panel');
    await page.keyboard.press('Escape'); await panel(page).waitFor({ state: 'hidden' });
    assert.equal(await summary(page).evaluate(element => element === document.activeElement), true, 'Escape: focus back on the line');
    assert.deepEqual(await positions(page), rest, 'the keyboard round trip moves nothing');
    // The next step still centres: its heading is inside the visible pane.
    await page.locator('.inbox-stepper').getByRole('button', { name: 'Next', exact: true }).click();
    await page.waitForTimeout(1200);
    const frame = page.frames().find(f => f.url().includes(`/pages/${page0.id}/`))!;
    const view = await page.evaluate(() => { const s = document.querySelector('.inbox-page-pane__scroll')!.getBoundingClientRect(), f = document.querySelector('.inbox-page-pane .pages-frame')!.getBoundingClientRect(); return { top: s.top, bottom: s.bottom, frameTop: f.top }; });
    const heading = await frame.evaluate(() => document.getElementById('h-inbox')!.getBoundingClientRect().top);
    const at = view.frameTop + heading;
    assert.ok(at >= view.top - 1 && at <= view.bottom, `the next step's heading is in the pane (${Math.round(at)} in ${Math.round(view.top)}–${Math.round(view.bottom)})`);
    await ctx.close();
  }
  // A new change again (step 1 opened the panel, which acknowledged the last one).
  merged = false; await source.refresh([key]); merged = true; await source.refresh([key]);
  // 2. Pane widths near 1088, 528 and 390: alert, states, badge and chevron, nothing clipped.
  for (const [width, alert] of [[1740, 'Code changed since this page was checked'], [1180, 'Code changed'], [390, 'Code changed']] as const) {
    const ctx = await context(width), page = await openCard(ctx, card.id);
    if (width < 1100) await page.getByRole('button', { name: 'See the page' }).click();
    await summary(page).waitFor();
    const seen = await summary(page).evaluate(element => {
      const box = element.getBoundingClientRect(), style = getComputedStyle(element);
      const right = box.right - parseFloat(style.paddingRight) + 1;
      const shown = [...element.querySelectorAll<HTMLElement>('span')].filter(span => span.getClientRects().length > 0 && getComputedStyle(span).display !== 'contents');
      return { pane: Math.round(element.closest('.artifact-status--line')!.getBoundingClientRect().width),
        clipped: shown.filter(span => span.getBoundingClientRect().right > right || span.scrollWidth > span.clientWidth + 1).map(span => span.className + ':' + span.textContent),
        text: element.innerText.replace(/\s+/g, ' '),
        caret: (() => { const c = element.querySelector('.artifact-status__caret')!.getBoundingClientRect(); return c.width > 0 && c.right <= right; })() };
    });
    assert.deepEqual(seen.clipped, [], `pane ${seen.pane}: nothing clipped (${seen.text})`);
    assert.ok(seen.caret, `pane ${seen.pane}: chevron visible`);
    assert.ok(seen.text.includes(alert), `pane ${seen.pane}: alert « ${alert} » (${seen.text})`);
    assert.ok(seen.text.includes('New'), `pane ${seen.pane}: badge`);
    assert.ok(/PR #2 Merged|1 merged/.test(seen.text) && /#1 Open|1 open/.test(seen.text), `pane ${seen.pane}: states (${seen.text})`);
    console.error(`pane ${seen.pane} px: ${seen.text}`);
    await ctx.close();
  }
  // 4. A page with no status: no line at any moment, even with a slow answer.
  {
    const ctx = await context(1440);
    await ctx.addInitScript(() => { if (window !== window.top) return; new MutationObserver(() => { if (document.querySelector('.artifact-status')) (window as never as { __statusSeen: boolean }).__statusSeen = true; }).observe(document, { subtree: true, childList: true }); });
    await ctx.route('**/api/catalogue/status?*', async route => { await new Promise(done => setTimeout(done, 1500)); await route.continue(); });
    const page = await openCard(ctx, plainCard.id);
    await page.waitForTimeout(2500);
    assert.equal(await page.evaluate(() => Boolean((window as never as { __statusSeen?: boolean }).__statusSeen)), false, 'no status line, not even while it loads');
    await ctx.close();
  }
  // 6. The worst line (four long states, both alerts, something new) at 528 and 390: badge and chevron stay on the line.
  await source.refresh([`page:${worst.id}`]); worstLong = true; await source.refresh([`page:${worst.id}`]); offline = true; await source.refresh([`page:${worst.id}`]); offline = false;
  for (const width of [528, 390]) {
    const ctx = await context(width), page = await openCard(ctx, worstCard.id);
    await page.getByRole('button', { name: 'See the page' }).click();
    await summary(page).waitFor();
    const seen = await summary(page).evaluate(element => {
      const box = element.getBoundingClientRect(), right = box.right - parseFloat(getComputedStyle(element).paddingRight) + 1;
      const inside = (selector: string) => { const r = element.querySelector(selector)!.getBoundingClientRect(); return r.width > 0 && r.left >= box.left && r.right <= right; };
      // An alert is never cut: inside the line, and its text not truncated.
      const whole = (selector: string) => { const e = element.querySelector<HTMLElement>(selector)!; return e.scrollWidth <= e.clientWidth + 1; };
      return { badge: inside('.artifact-status__badge'), caret: inside('.artifact-status__caret'), code: inside('[data-alert="code"]') && whole('[data-alert="code"]'),
        github: inside('[data-alert="github"]') && whole('[data-alert="github"]'), text: element.innerText.replace(/\s+/g, ' ') };
    });
    assert.ok(seen.badge && seen.caret, `${width}: badge and chevron on the line (${seen.text})`);
    assert.ok(seen.code && seen.github && /Code changed/.test(seen.text) && /GitHub unread/.test(seen.text), `${width}: both alerts, whole (${seen.text})`);
    console.error(`worst ${width}: ${seen.text}`);
    // 7. Escape order in the sheet: the first Escape closes the panel only, the next one the sheet.
    if (width === 390) {
      await summary(page).click(); await panel(page).waitFor();
      await page.keyboard.press('Escape'); await panel(page).waitFor({ state: 'hidden' });
      assert.equal(await page.locator('.inbox-page-pane.is-open').count(), 1, 'the first Escape closes the panel, not the sheet');
      await page.keyboard.press('Escape');
      await page.locator('.inbox-page-pane.is-open').waitFor({ state: 'detached' });
    }
    await ctx.close();
  }
  // 8. At 528 × 508 the panel scrolls on its own; the page under it does not move.
  {
    const ctx = await context(528, 'en', 508), page = await openCard(ctx, worstCard.id);
    await page.getByRole('button', { name: 'See the page' }).click();
    await summary(page).click(); await panel(page).waitFor();
    const before = await page.evaluate(() => ({ pane: document.querySelector('.inbox-page-pane__scroll')!.scrollTop, window: scrollY }));
    const size = await panel(page).evaluate(element => ({ scroll: element.scrollHeight, client: element.clientHeight, bottom: element.getBoundingClientRect().bottom }));
    assert.ok(size.scroll > size.client + 10, `the panel has its own scroll (${size.scroll} > ${size.client})`);
    assert.ok(size.bottom <= 508, 'the panel ends inside the window');
    const box = (await panel(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, 400); await page.waitForTimeout(400);
    assert.ok(await panel(page).evaluate(element => element.scrollTop) > 0, 'the panel scrolled');
    assert.deepEqual(await page.evaluate(() => ({ pane: document.querySelector('.inbox-page-pane__scroll')!.scrollTop, window: scrollY })), before, 'the page and the window did not scroll');
    // A refresh still running: Refresh is disabled, so reopening puts the focus on the panel itself.
    await page.route('**/api/catalogue/status?*refresh=1*', async route => { await new Promise(done => setTimeout(done, 4000)); await route.continue(); });
    await panel(page).getByRole('button', { name: 'Refresh status' }).click();
    await page.keyboard.press('Escape'); await panel(page).waitFor({ state: 'hidden' });
    await summary(page).press('Enter'); await panel(page).waitFor();
    assert.equal(await panel(page).getByRole('button', { name: 'Refresh status' }).isDisabled(), true, 'the refresh still runs');
    assert.equal(await focusIn(page), true, 'focus goes into the panel while Refresh is disabled');
    await ctx.close();
  }
  // 5. French.
  {
    const ctx = await context(1740, 'fr'), page = await openCard(ctx, card.id);
    await summary(page).waitFor();
    const text = await summary(page).innerText();
    for (const word of ['État actuel', '#1 Ouvert', 'PR #2 Fusionnée', 'Code modifié depuis la vérification de la page', 'Nouveau']) assert.ok(text.includes(word), `fr line: ${word} (${text})`);
    await summary(page).click();
    await panel(page).getByRole('button', { name: 'Actualiser l’état' }).waitFor();
    assert.match(await panel(page).innerText(), /Fusionnée/);
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.error('pass: panel over the page (Escape, outside, chevron, clicks in the page), focus in and back, next step centres, three pane widths, worst line at 528 and 390, own scroll at 528×508, Escape order, late acknowledgement, observer, no flash, French.');
} finally { await browser.close(); source.stop(); await content.close(); await bench.stop(); }
