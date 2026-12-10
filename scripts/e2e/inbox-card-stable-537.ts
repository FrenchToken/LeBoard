import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Frame, type Locator, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { InputRequest, QuestionDocument } from '../../shared/attention';

/*
 * #537: on a screen question, a click changes the screen and nothing else moves; and one answer has one state.
 *
 * 1. A click on an option (a real mouse click at a point he can see) moves nothing: the question, every option, the scroll of the
 *    question column, the scroll of the page pane and of the window stay where they were. At 1291x1133, 1440x900 and 1280x720,
 *    in the one-card view and in the list view. At 1280x720 some options are partly under the fold: his click lands on the part he sees.
 *    Do NOT replace the click with `locator.click()` here: Playwright scrolls a partly hidden element into view before it clicks
 *    (scrollIntoViewIfNeeded), which moved the column by 26 to 84 px on 19 Nov and looked like a Board fault. It was the test.
 * 2. One choice, one state: his click on the page's own control (`data-mb-choice="part=option"`) inside the card's page pane selects
 *    that option on the card (the option marked, the draft saved) and nothing else moves; a click on the card's button makes the page
 *    follow. On an answered card the page's control changes the picture only: the recorded answer and the drafts never change.
 *    A page opened alone is unchanged.
 *
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-card-stable-537.ts --no-write [-- --out <directory>]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 && process.argv[outAt + 1] ? process.argv[outAt + 1] : join(home, 'inbox-card-stable-537'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('inbox-card-stable-537', 'Design worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-inbox-card-stable-537', attribution: 'confirmed-transcript' as const };
const ask = (document: QuestionDocument) => bench.service.attention.ask(caller, { requestId: randomUUID(), document });

// A synthetic page: two regions, three screens each, and its own answer controls tagged data-mb-choice. It has no window.masterBoard.apply:
// the Board's choice reaches it by clicking the tagged control, and his click on the control reaches the Board.
const OPTIONS: Record<string, string[]> = { home: ['today', 'courses', 'journal'], mocks: ['today', 'tab', 'section'] };
const region = (part: string) => `<section data-mb-step="${part}" data-shown="today"><h2>${part}</h2>
<div class="bar">${OPTIONS[part].map(o => `<button type="button" data-mb-choice="${part}=${o}">${o}</button>`).join('')}</div>
${OPTIONS[part].map(o => `<div class="scr" data-option="${o}">Screen ${part}: ${o}</div>`).join('')}</section>`;
const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
body{margin:0;font:17px/1.5 system-ui,sans-serif} section{padding:24px 32px;border-bottom:1px solid #999} .bar{display:flex;gap:8px;margin-bottom:12px}
.bar button{font:inherit;padding:6px 12px} .scr{display:none;height:340px;border:1px solid #888;padding:16px;background:#f3f3f3} .filler{height:420px}
${Object.keys(OPTIONS).map(p => Object.entries(OPTIONS[p]).map(([, o]) => `[data-mb-step="${p}"][data-shown="${o}"] .scr[data-option="${o}"]{display:block}`).join('')).join('')}
</style></head><body>${region('home')}<div class="filler"></div>${region('mocks')}
<script>document.querySelectorAll('[data-mb-choice]').forEach(function (b) { b.addEventListener('click', function () {
  var at = b.getAttribute('data-mb-choice').split('='); document.querySelector('[data-mb-step="' + at[0] + '"]').setAttribute('data-shown', at[1]); }); });</script></body></html>`;
const PAGE = 'card-stable-537-page';
bench.service.pages.publish({ id: PAGE, title: 'Synthetic screens', project: 'master-board', purpose: 'decide', origin: 'work', html } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const labels: Record<string, Record<string, string>> = {
  home: { today: 'Keep today', courses: 'Your courses first', journal: 'One journal by date' },
  mocks: { today: 'Keep the list', tab: 'Their own tab', section: 'A section of the first' },
};
const part = (id: string) => ({ id, step: id, title: id === 'home' ? 'Home' : 'Mocks', ask: id === 'home' ? 'What does the screen open on?' : 'Where do mock rounds live?',
  options: OPTIONS[id].map((o, i) => ({ id: o, label: labels[id][o], consequence: `${labels[id][o]}: a sentence that says what changes on this screen and what the owner sees first when it opens.`,
    preview: { choice: `${id}=${o}` }, ...(i === 1 ? { recommended: { reason: 'Synthetic reason that the agent gives for this option, in one or two plain sentences.' } } : {}) })) });
const card = (): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic screen question', ask: 'Which screens?',
  comesFrom: 'Goal: a synthetic screen question.', standsNow: `Today: one screen. Page: ${bench.base}/artifacts/${PAGE}`, accepts: { text: true }, parts: [part('home'), part('mocks')],
  context: [{ type: 'text', md: `[Page](${bench.base}/artifacts/${PAGE})` }] });

async function until<T>(check: () => Promise<T | false>, why: () => string, ms = 8000): Promise<T> {
  for (const end = Date.now() + ms; ;) { const v = await check(); if (v) return v; if (Date.now() > end) throw Error(why()); await new Promise(r => setTimeout(r, 60)); }
}
async function open(page: Page, r: InputRequest, query = ''): Promise<Frame> {
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}${query}`);
  await page.locator(`.inbox-document[data-question="${r.id}"] .inbox-question`).waitFor({ timeout: 15000 }).catch(async e => { await page.screenshot({ path: join(out, 'open-failed.png') }); throw e; });
  const frame = await until(async () => page.frames().find(f => f.url().includes(`/pages/${PAGE}/`)) ?? false, () => 'the page is not shown beside the question', 12000);
  await frame.waitForFunction(() => !!document.querySelector('[data-mb-choice]') && document.body.getBoundingClientRect().height > 0);
  await page.waitForTimeout(1200);
  return frame;
}
const shown = (frame: Frame, partId: string) => frame.evaluate(p => document.querySelector(`[data-mb-step="${p}"]`)!.getAttribute('data-shown'), partId);
const checked = (page: Page, partId: string) => page.evaluate(p => {
  const items = [...document.querySelectorAll(`.inbox-document .qpart[data-part="${p}"] .qopts__item`)];
  return items.filter(e => e.getAttribute('aria-pressed') === 'true').map(e => e.querySelector('.qopts__label')?.textContent ?? '');
}, partId);
const draftOf = (r: InputRequest) => (bench.service.attention.draft(r.id).parts as Record<string, { choice?: string }>);

/** Everything that must not move when he clicks an option. */
const snap = (page: Page) => page.evaluate(() => {
  const col = document.querySelector<HTMLElement>('.inbox-document__question');
  const pane = document.querySelector<HTMLElement>('.inbox-page-pane__scroll');
  const r = (e: Element | null) => e ? Math.round(e.getBoundingClientRect().top * 10) / 10 : null;
  return { question: r(document.querySelector('.inbox-question')), options: [...document.querySelectorAll('.inbox-document .qopts__item')].map(r),
    stepper: r(document.querySelector('.inbox-stepper')), count: document.querySelector('.inbox-stepper__count')?.textContent ?? '', colScroll: col ? Math.round(col.scrollTop * 10) / 10 : null,
    paneScroll: pane ? Math.round(pane.scrollTop * 10) / 10 : null, winScroll: scrollY, send: r(document.querySelector('.inbox-actions .qform__send')) };
});
const same = (a: Awaited<ReturnType<typeof snap>>, b: Awaited<ReturnType<typeof snap>>) => JSON.stringify(a) === JSON.stringify(b);
const diff = (a: Awaited<ReturnType<typeof snap>>, b: Awaited<ReturnType<typeof snap>>) => Object.entries(a).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((b as any)[k])).map(([k, v]) => `${k}: ${JSON.stringify(v)} -> ${JSON.stringify((b as any)[k])}`).join('; ');

/** An option with no part in view is first reached the way he reaches it: he scrolls the question column with the wheel. */
async function reach(page: Page, target: Locator) {
  const hidden = await target.evaluate(el => {
    const r = el.getBoundingClientRect(), col = document.querySelector('.inbox-document__question')!.getBoundingClientRect(), foot = document.querySelector('.inbox-actions')?.getBoundingClientRect();
    return Math.min(r.bottom, col.bottom, foot ? foot.top : innerHeight) - Math.max(r.top, col.top, 0) < 12 ? r.bottom - Math.min(col.bottom, foot ? foot.top : innerHeight) + 24 : 0;
  });
  if (!hidden) return;
  const col = await page.locator('.inbox-document__question').boundingBox();
  await page.mouse.move(col!.x + col!.width / 2, col!.y + 80);
  await page.mouse.wheel(0, hidden); await page.waitForTimeout(500);
}

/** A real mouse click at the middle of the part of the control that he can see (the column's box, above the sticky footer). */
async function press(page: Page, target: Locator): Promise<boolean> {
  const at = await target.evaluate(el => {
    const r = el.getBoundingClientRect(), col = document.querySelector('.inbox-document__question')!.getBoundingClientRect(), foot = document.querySelector('.inbox-actions')?.getBoundingClientRect();
    const top = Math.max(r.top, col.top, 0), bottom = Math.min(r.bottom, col.bottom, foot ? foot.top : innerHeight, innerHeight);
    return bottom - top >= 12 ? { x: r.left + r.width / 2, y: (top + bottom) / 2, whole: r.top >= col.top && r.bottom <= Math.min(col.bottom, foot ? foot.top : innerHeight) + 0.5 } : null;
  });
  assert.ok(at, 'the control has no part he can click in the window');
  await page.mouse.click(at.x, at.y);
  return at.whole;
}

const NAME_SHIM = 'globalThis.__name = value => value;';
let browser: Browser | undefined;
let clipped = 0, clicks = 0;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });

  // 1. A click on an option moves nothing.
  for (const [width, height] of [[1291, 1133], [1440, 900], [1280, 720]] as const) for (const view of ['card', 'list'] as const) {
    bench.resetDisplay({ 'master-board:inbox-view': view });
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light' });
    await context.addInitScript(NAME_SHIM); await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
    const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    const request = ask(card());
    const frame = await open(page, request);
    const tag = `${width}x${height} ${view}`;
    for (const pass of [0, 1]) for (const partId of ['home', 'mocks']) {
      await page.locator('.inbox-stepper').getByRole('button', { name: partId === 'home' ? /^1\./ : /^2\./ }).click();
      await page.waitForTimeout(1200);
      const order = pass ? [...OPTIONS[partId]].reverse() : OPTIONS[partId];
      for (const option of order) {
        const button = page.locator(`.inbox-document .qpart[data-part="${partId}"] .qopts__item`).filter({ hasText: labels[partId][option] }).first();
        await reach(page, button);
        const before = await snap(page);
        const whole = await press(page, button); clicks++; if (!whole) clipped++;
        await page.waitForTimeout(900);
        const after = await snap(page);
        assert.ok(same(before, after), `${tag} ${partId}=${option}${whole ? '' : ' (option partly under the fold)'}: a click moved something: ${diff(before, after)}`);
        assert.deepEqual(await checked(page, partId), [labels[partId][option]], `${tag} ${partId}=${option}: the option is not marked`);
        assert.equal(await shown(frame, partId), option, `${tag} ${partId}=${option}: the page does not show the option`);
      }
    }
    assert.deepEqual(errors, [], `${tag}: page errors`);
    await context.close();
  }
  assert.ok(clipped > 0, 'the run never clicked an option that is partly under the fold: the short window no longer covers that case');
  console.log(`inbox-card-stable-537: ${clicks} clicks, ${clipped} on a partly hidden option, nothing moved`);

  // 2. One choice, one state.
  bench.resetDisplay({ 'master-board:inbox-view': 'card' });
  const context = await browser.newContext({ viewport: { width: 1291, height: 1133 }, colorScheme: 'light' });
  await context.addInitScript(NAME_SHIM); await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
  const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  const draftWrites: string[] = []; page.on('request', r => { if (/draft/i.test(r.url()) && r.method() !== 'GET') draftWrites.push(r.method() + ' ' + r.url()); });
  const request = ask(card());
  const frame = await open(page, request);
  const pageControl = async (partId: string, option: string) => {
    const box = await frame.locator(`[data-mb-step="${partId}"] [data-mb-choice="${partId}=${option}"]`).boundingBox();
    assert.ok(box, `the page's control ${partId}=${option} is not visible`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  await page.screenshot({ path: join(out, 'one-state-0-start.png') });
  // The page's own control selects the option on the card.
  let before = await snap(page);
  await pageControl('home', 'courses');
  await until(async () => (await checked(page, 'home')).join() === labels.home.courses, () => `the card does not mark ${labels.home.courses}`);
  assert.equal(await shown(frame, 'home'), 'courses', 'the page shows the option he clicked');
  await until(async () => draftOf(request).home?.choice === 'courses', () => 'the draft was not saved with courses');
  await page.waitForTimeout(700);
  assert.ok(same(before, await snap(page)), `a click on the page's control moved something: ${diff(before, await snap(page))}`);
  await page.screenshot({ path: join(out, 'one-state-1-page-control.png') });
  // The card's button drives the page.
  before = await snap(page);
  await press(page, page.locator('.inbox-document .qpart[data-part="home"] .qopts__item').filter({ hasText: labels.home.journal }).first());
  await until(async () => (await shown(frame, 'home')) === 'journal', () => 'the page does not follow the card');
  await until(async () => draftOf(request).home?.choice === 'journal', () => 'the draft was not saved with journal');
  assert.deepEqual(await checked(page, 'home'), [labels.home.journal]);
  await page.waitForTimeout(700);
  assert.ok(same(before, await snap(page)), `a click on the card's button moved something: ${diff(before, await snap(page))}`);
  // The page's control of another part: the answer is recorded for that part; the part he is on does not change.
  // The other region is below the visible pane: he scrolls the pane (his own scroll) and clicks its control.
  await frame.locator('[data-mb-step="mocks"] [data-mb-choice="mocks=section"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  before = await snap(page);
  await pageControl('mocks', 'section');
  await until(async () => draftOf(request).mocks?.choice === 'section', () => 'the draft of the other part was not saved');
  assert.equal((await snap(page)).count, before.count, 'the part on screen changed');
  assert.deepEqual(await checked(page, 'home'), [labels.home.journal], 'the part on screen changed its marked option');
  assert.equal(await shown(frame, 'mocks'), 'section');
  await page.waitForTimeout(500);
  assert.ok(same(before, await snap(page)), `a click on the page's control of another part moved something: ${diff(before, await snap(page))}`);
  assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);
  await context.close();

  // A page whose script posts the message with NO click (the reviewer's proof): the draft stays empty, nothing is marked.
  const forgedHtml = html.replace('</body>', `<script>[[1500, 'home', 'journal'], [4000, 'mocks', 'section'], [4200, 'nope', 'x'], [4400, 'home', 'zzz']].forEach(function (m) {
    setTimeout(function () { parent.postMessage({ type: 'master-board:page-choice', partId: m[1], optionId: m[2] }, '*'); }, m[0]); });</script></body>`);
  bench.service.pages.publish({ id: 'card-stable-537-forged', title: 'Forged', project: 'master-board', purpose: 'decide', origin: 'work', html: forgedHtml } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
  const forgedDoc = card(); forgedDoc.standsNow = `Page: ${bench.base}/artifacts/card-stable-537-forged`; forgedDoc.context = [{ type: 'text', md: `[Page](${bench.base}/artifacts/card-stable-537-forged)` }];
  const forged = ask(forgedDoc);
  const third = await browser.newContext({ viewport: { width: 1291, height: 1133 }, colorScheme: 'light' });
  await third.addInitScript(NAME_SHIM); await third.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
  const fpage = await third.newPage();
  await fpage.goto(`${bench.base}/inbox/${encodeURIComponent(forged.id)}`);
  await fpage.locator(`.inbox-document[data-question="${forged.id}"] .inbox-question`).waitFor({ timeout: 15000 });
  await fpage.waitForTimeout(6500);
  assert.deepEqual(draftOf(forged), {}, 'a page that posts page-choice with no click changed the draft');
  assert.deepEqual(await checked(fpage, 'home'), [], 'a forged message marked an option');
  assert.ok(!/answered/.test(await fpage.locator('.inbox-actions').innerText()) || /^[\s\S]*0 of 2 answered/.test(await fpage.locator('.inbox-actions').innerText()), 'the footer counts a forged answer');
  await third.close();

  // An answered card: the page's control changes the picture only. The recorded answer and the drafts never change.
  const answeredCard = ask(card());
  bench.service.attention.answer(answeredCard.id, { requestId: randomUUID(), revision: answeredCard.revision, contentHash: answeredCard.contentHash, route: 'tool-response',
    parts: [{ id: 'home', choice: 'journal' }, { id: 'mocks', choice: 'tab' }] });
  const second = await browser.newContext({ viewport: { width: 1291, height: 1133 }, colorScheme: 'light' });
  await second.addInitScript(NAME_SHIM); await second.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
  const answered = await second.newPage(), seen: string[] = [];
  answered.on('request', r => { if (/draft/i.test(r.url()) && r.method() !== 'GET') seen.push(r.method() + ' ' + r.url()); });
  const answeredFrame = await open(answered, answeredCard, '?tab=answered');
  assert.equal(await shown(answeredFrame, 'home'), 'journal', 'an answered card shows its recorded answer on the page');
  const recorded = JSON.stringify(bench.service.attention.get(answeredCard.id).answer?.parts);
  const box = await answeredFrame.locator('[data-mb-step="home"] [data-mb-choice="home=today"]').boundingBox();
  assert.ok(box, 'the control of the answered card is not visible');
  await answered.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await answered.waitForTimeout(900);
  assert.equal(await shown(answeredFrame, 'home'), 'today', 'on an answered card the page still shows the picture he asks for');
  assert.equal(JSON.stringify(bench.service.attention.get(answeredCard.id).answer?.parts), recorded, 'the recorded answer changed');
  assert.deepEqual(seen, [], 'a draft was written for an answered card');
  await answered.screenshot({ path: join(out, 'one-state-2-answered.png') });
  await second.close();

  // A page opened alone is unchanged: its control changes its picture, and the page sends nothing to a card.
  const alone = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const solo = await alone.newPage(), soloErrors: string[] = []; solo.on('pageerror', e => soloErrors.push(e.message));
  await solo.goto(`${bench.base}/artifacts/${PAGE}`);
  const soloFrame = await until(async () => solo.frames().find(f => f.url().includes(`/pages/${PAGE}/`)) ?? false, () => 'the page opened alone is not shown');
  await soloFrame.waitForFunction(() => !!document.querySelector('[data-mb-choice]'));
  await soloFrame.locator('[data-mb-step="home"] [data-mb-choice="home=courses"]').click();
  assert.equal(await shown(soloFrame, 'home'), 'courses');
  assert.deepEqual(soloErrors, [], 'page opened alone: errors');
  await alone.close();
  console.log(`inbox-card-stable-537: ok · captures in ${out}`);
} finally {
  await browser?.close(); await content.close();
  await bench.stop();
}
