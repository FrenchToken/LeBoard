import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { PageNote } from '../../shared/page-notes';

/*
 * #538 step 1: a text label or a number inside a figure is its own target. Synthetic data only.
 * The page holds one figure that mixes HTML blocks (JSON, token counts), an SVG bar with <text> labels, a slider and a step button.
 *  1. Select an SVG label: the bar offers Highlight, Ask and Feedback. Highlight: a rectangle sits behind that label. Reload: it is still there.
 *  2. Select an HTML number, send Feedback: the maker's read (board_page_notes read) returns the figure id, the label and the state.
 *  3. Change the figure's step: the highlight hides and the list says « At step 1 ». Back to that step: it returns.
 *  4. A slider in the figure moves and opens no bar. A click on the figure without a selection opens the whole-figure bar.
 *  5. A label the figure no longer has is listed as « Label not found in the figure. ».
 *  6. 390 px, touch: a selection made as a long press makes (the closest Chromium can emulate) opens the bar.
 *
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/figure-notes-538.ts --no-write [-- --shots <dir>] [-- --before]
 * --before: prints what the base branch does and takes the « before » captures; asserts nothing about the new behaviour.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const shots = resolve(arg('--shots') ?? join(home, 'figure-notes')); mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('figure-notes', 'Sample course agent', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);

const LABEL = 'observation, capped: 2,000 (assumed)';
const html = '<!doctype html><html><head><meta charset="utf-8"><style>body{font:17px/1.6 system-ui;max-width:760px;margin:24px auto;padding:0 16px;color:#222;background:#fff}'
  + '@media(prefers-color-scheme:dark){body{color:#ddd;background:#161616}}figure{margin:20px 0;padding:12px;border:1px solid #8886}pre{background:#8882;padding:8px;margin:6px 0;font-size:14px}'
  + '.row{display:flex;gap:16px;flex-wrap:wrap}.row>div{flex:1 1 240px}svg{display:block;max-width:100%}svg text{font:13px system-ui;fill:currentColor}button{font:inherit;min-height:36px}</style></head><body>'
  + '<h1>Sample course step</h1><p id="intro">A synthetic paragraph opens the step, so the figure sits lower on the page. The agent loop reads one observation per turn.</p>'
  + '<figure id="fig-hturn" data-mb-state="1"><figcaption>One turn, as the budget counts it</figcaption>'
  + '<div class="row"><div><pre>{"action": "run_tests", "args": ["unit"]}</pre><pre>{"observation": "42 passed", "tokens": 412}</pre></div>'
  + '<div><p>Tokens this turn: <b id="total">1,284</b> of 8,000.</p><p>Step <b id="stepname">1</b></p></div></div>'
  + `<svg id="bars" viewBox="0 0 560 150" width="560" height="150" role="img" aria-label="Token budget per part"><rect x="10" y="20" width="120" height="26" fill="#6a8"/><text x="140" y="38">action: 150</text>`
  + `<rect x="10" y="60" width="300" height="26" fill="#68c" id="obs-bar"/><text x="320" y="78" id="obs-label">${LABEL}</text><rect x="10" y="100" width="200" height="26" fill="#c86"/><text x="220" y="118">budget: 8,000</text></svg>`
  + '<p><label>Observation cap <input type="range" id="slider" min="100" max="560" value="300" style="width:240px"></label> <button id="next">Next step</button> <button id="prev">Previous step</button></p></figure>'
  + '<p id="after">The memory it needs grows in a straight line with the number of tokens.</p>'
  + '<p>A synthetic paragraph keeps the page long enough to scroll. </p>'.repeat(10)
  + '<script>(function(){var fig=document.getElementById("fig-hturn");function set(n){fig.setAttribute("data-mb-state",String(n));document.getElementById("stepname").textContent=n;}'
  + 'document.getElementById("next").onclick=function(){set(2)};document.getElementById("prev").onclick=function(){set(1)};'
  + 'document.getElementById("slider").oninput=function(e){document.getElementById("obs-bar").setAttribute("width",e.target.value)};})()</script></body></html>';
// One page per run, so the notes of one theme never reach the next.
const publish = (id: string) => bench.service.pages.publish({ id: `synthetic-figure-notes-${id}`, title: 'Sample course step', project: 'master-board', purpose: 'teach', origin: 'work', reason: 'course', html },
  { provider: 'claude', sessionId: worker.nativeId, path: null });
let page0 = publish('light');
const errors: string[] = [];
const frame = (page: Page) => page.frameLocator('iframe.pages-frame');
async function open(page: Page, width: number) {
  await page.addInitScript(() => { (window as unknown as { __sel: unknown[] }).__sel = []; window.addEventListener('message', event => { if (event.data?.type === 'master-board:selection') (window as unknown as { __sel: unknown[] }).__sel.push(event.data); }); });
  await page.goto(`${bench.base}/artifacts/${page0.id}`);
  await frame(page).locator('#fig-hturn').waitFor({ timeout: 15000 });
  await page.waitForTimeout(700);
  void width;
}
/** The box of an element of the page, in the window's coordinates (through the frame). */
async function box(page: Page, selector: string) {
  const outer = (await page.locator('iframe.pages-frame').boundingBox())!;
  const inner = await frame(page).locator(selector).first().evaluate(node => { const r = node.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; });
  const scale = await page.locator('iframe.pages-frame').evaluate((node: HTMLIFrameElement) => node.getBoundingClientRect().width / node.offsetWidth || 1);
  return { x: outer.x + inner.x * scale, y: outer.y + inner.y * scale, width: inner.width * scale, height: inner.height * scale };
}
/** Real mouse: drag from the start to the end of a text element, inside its box. */
async function dragSelect(page: Page, selector: string) {
  await frame(page).locator(selector).first().scrollIntoViewIfNeeded(); await page.waitForTimeout(250);
  const b = await box(page, selector), y = b.y + b.height / 2;
  await page.mouse.move(b.x + 1, y); await page.mouse.down(); await page.mouse.move(b.x + b.width / 2, y, { steps: 6 }); await page.mouse.move(b.x + b.width - 1, y, { steps: 6 }); await page.mouse.up();
  await page.waitForTimeout(400);
}
async function doubleClickWord(page: Page, selector: string) {
  await frame(page).locator(selector).first().scrollIntoViewIfNeeded(); await page.waitForTimeout(250);
  const b = await box(page, selector);
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForTimeout(400);
}
const selected = (page: Page) => frame(page).locator('body').evaluate(() => getSelection()!.toString());
const bar = (page: Page) => page.locator('.note-bar');
const buttons = async (page: Page) => (await bar(page).count()) ? bar(page).getByRole('button').allInnerTexts() : [];
const reported = (page: Page) => page.evaluate(() => ((window as unknown as { __sel: { selection: unknown; figure: unknown }[] }).__sel.at(-1)) ?? null);
/** The thread panel opens after a save: close it so a capture shows the page. */
const closePanel = async (page: Page) => { const x = page.locator('.thread-panel header button[aria-label="Close thread"], .thread-panel header button[aria-label="Back to the page"]').first(); if (await x.count()) { await x.click(); await page.waitForTimeout(300); } };
const figureNotes = () => bench.service.pageNotes.list(page0.id).filter(note => note.anchor?.figure) as PageNote[];

let browser: Browser | undefined;
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const theme of ['light', 'dark'] as const) {
    const name = `1291-${theme}`; page0 = publish(theme);
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width: 1291, height: 1133 }, colorScheme: theme });
    await context.addInitScript(theme => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:fold:artifacts', 'folded'); } catch { /* frame */ } }, theme);
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await open(page, 1291);

    // 1. What happens when the label is selected (the base branch: the whole figure is the target).
    await dragSelect(page, '#obs-label');
    const labelText = await selected(page);
    const labelReport = await reported(page) as { selection: unknown; figure: { id: string; tag: string; part?: unknown; state?: unknown } | null } | null;
    console.log(`${name}: SVG label selected "${labelText}"; bar: ${JSON.stringify(await buttons(page))}; reported figure: ${JSON.stringify(labelReport?.figure)}; text selector: ${JSON.stringify(labelReport?.selection)}`);
    await page.screenshot({ path: join(shots, `${before ? 'before' : 'after'}-label-selected-${name}.png`) });
    if (before) {
      await page.keyboard.press('Escape');
      await frame(page).locator('body').evaluate(() => getSelection()!.removeAllRanges()); await frame(page).locator('#after').click(); await page.waitForTimeout(300);
      await doubleClickWord(page, '#total');
      const numberReport = await reported(page) as { selection: unknown; figure: unknown } | null;
      console.log(`${name}: HTML number selected "${await selected(page)}"; bar: ${JSON.stringify(await buttons(page))}; reported figure: ${JSON.stringify(numberReport?.figure)}`);
      await page.screenshot({ path: join(shots, `before-number-selected-${name}.png`) });
      await context.close(); continue;
    }
    ok(labelText.includes('capped: 2,000'), 'the drag selected the label');
    assert.deepEqual(await buttons(page), ['Highlight', 'Ask', 'Feedback'], 'a label in a figure has the three actions'); checks++;
    await bar(page).getByRole('button', { name: 'Highlight' }).click();
    await frame(page).locator('rect[data-board-rect]').waitFor();
    let saved = figureNotes();
    if (theme === 'light') {
      assert.equal(saved.length, 1); const part = saved[0].anchor!.figure!.part!;
      assert.equal(saved[0].kind, 'highlight'); assert.equal(saved[0].anchor!.figure!.id, 'fig-hturn'); assert.equal(saved[0].anchor!.figure!.state, '1');
      ok(LABEL.includes(part.text) && part.text.includes('capped: 2,000'), `the part is the label (${part.text})`);
      ok(typeof part.prefix === 'string' && typeof part.suffix === 'string' && typeof part.start === 'number', 'the part keeps its context'); checks += 4;
    }
    // The rectangle sits on the label, behind it, and no attribute of the page's own elements changed.
    const placed = await frame(page).locator('body').evaluate(() => {
      const r = document.querySelector('rect[data-board-rect]')!, t = document.getElementById('obs-label')!;
      const a = r.getBoundingClientRect(), b = t.getBoundingClientRect();
      return { overlap: a.left <= b.left + 2 && a.right >= b.right - 2 && a.top <= b.top + 2 && a.bottom >= b.bottom - 2, before: r.nextElementSibling === t,
        labelAttrs: t.getAttributeNames().sort().join(','), barAttrs: document.getElementById('obs-bar')!.getAttributeNames().sort().join(',') };
    });
    ok(placed.overlap && placed.before, 'a rectangle sits right behind the label'); assert.equal(placed.labelAttrs, 'id,x,y'); assert.equal(placed.barAttrs, 'fill,height,id,width,x,y'); checks += 2;
    await closePanel(page); await frame(page).locator('#bars').scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `after-label-highlight-${name}.png`) });

    // Reload: the highlight comes back on the same label.
    await page.reload(); await frame(page).locator('#fig-hturn').waitFor(); await frame(page).locator('rect[data-board-rect]').waitFor({ timeout: 8000 });
    ok(await frame(page).locator('#obs-label').evaluate(t => t.previousElementSibling?.hasAttribute('data-board-rect')), 'after a reload the highlight is on the same label');

    // 2. An HTML number in the figure: Feedback; the maker reads figure id, label and state.
    await doubleClickWord(page, '#total');
    ok((await selected(page)).includes('1,284'), 'the number is selected');
    assert.deepEqual(await buttons(page), ['Highlight', 'Ask', 'Feedback']); checks++;
    await page.screenshot({ path: join(shots, `after-number-selected-${name}.png`) });
    await bar(page).getByRole('button', { name: 'Feedback' }).click();
    const draft = page.locator('.note-card--feedback'); await draft.waitFor();
    await draft.getByRole('button', { name: 'Wrong' }).first().click();
    await draft.locator('textarea').fill('Is this total with the cap applied?');
    await draft.getByRole('button', { name: 'Save feedback' }).click();
    await page.locator('.thread-card__kind').waitFor();
    if (theme === 'light') {
      const fb = figureNotes().find(note => note.kind === 'feedback')!;
      assert.equal(fb.anchor!.figure!.part!.text, '1,284'); assert.equal(fb.anchor!.figure!.id, 'fig-hturn'); assert.equal(fb.anchor!.figure!.state, '1'); checks += 3;
      const read = await bench.service.agentPageNotes({ provider: 'claude', sessionId: worker.nativeId }, { action: 'read', pageId: page0.id }) as unknown as { notes: PageNote[] } | PageNote[];
      const list = Array.isArray(read) ? read : read.notes;
      const seen = list.find(note => note.kind === 'feedback')!.anchor!.figure!;
      assert.deepEqual([seen.id, seen.part?.text, seen.state], ['fig-hturn', '1,284', '1'], 'the maker reads the figure id, the label and the state'); checks++;
      console.log(`maker read: ${JSON.stringify({ figure: { id: seen.id, label: seen.label, part: seen.part, state: seen.state } })}`);
    }
    ok(await frame(page).locator('mark[data-board-note]').count() >= 1, 'the number is marked in place');

    // 3. Change the step: the highlight hides and the list says at which step.
    await frame(page).locator('#next').scrollIntoViewIfNeeded(); await page.waitForTimeout(200);
    let b = await box(page, '#next'); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await page.waitForTimeout(600);
    assert.equal(await frame(page).locator('rect[data-board-rect]').count(), 0, 'at step 2 the highlight is hidden'); checks++;
    assert.equal(await frame(page).locator('mark[data-board-note]').count(), 0, 'at step 2 the number mark is hidden'); checks++;
    assert.equal(await page.locator('.notes-margin__missing', { hasText: 'At step 1' }).count(), 2, 'the list says « At step 1 » once for each of the two notes (the highlight and the feedback)'); checks++;
    assert.equal(await page.locator('.notes-margin [data-thread-card]').count(), 2, 'each hidden note is listed once, never twice'); checks++;
    assert.equal(await bar(page).count(), 0, 'a step button opens no bar'); checks++;
    await closePanel(page); await page.locator('.notes-margin__missing', { hasText: 'At step 1' }).first().scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `after-other-step-${name}.png`) });
    await frame(page).locator('#prev').scrollIntoViewIfNeeded(); await page.waitForTimeout(250); b = await box(page, '#prev'); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await page.waitForTimeout(600);
    assert.equal(await frame(page).locator('rect[data-board-rect]').count(), 1, 'back at step 1 the highlight returns'); checks++;

    // 4. A slider moves, opens no bar; a click on the figure without a selection opens the whole-figure bar.
    await frame(page).locator('#slider').scrollIntoViewIfNeeded(); await page.waitForTimeout(200);
    b = await box(page, '#slider'); const w0 = await frame(page).locator('#obs-bar').getAttribute('width');
    await page.mouse.click(b.x + b.width * 0.9, b.y + b.height / 2); await page.waitForTimeout(500);
    const w1 = await frame(page).locator('#obs-bar').getAttribute('width');
    ok(w0 !== w1, `the slider moved the bar (${w0} → ${w1})`); assert.equal(await bar(page).count(), 0, 'a slider click opens no bar'); checks++;
    b = await box(page, '#bars'); await page.mouse.click(b.x + b.width - 12, b.y + 8); await page.waitForTimeout(500);
    assert.deepEqual(await buttons(page), ['Ask', 'Feedback'], 'a click on the figure keeps the whole-figure bar'); checks++;
    const whole = await reported(page) as { figure: { part?: unknown } };
    assert.equal(whole.figure.part, undefined, 'the whole-figure anchor has no part'); checks++;
    await page.keyboard.press('Escape');

    // 5. A label the figure no longer has.
    if (theme === 'light') {
      await bench.service.addPageNote(page0.id, { requestId: crypto.randomUUID(), pageVersion: 1, kind: 'highlight', text: '',
        anchor: { figure: { id: 'fig-hturn', index: 0, hash: 'x', tag: 'figure', label: null, part: { text: 'a label that was removed', prefix: '', suffix: '' }, state: null } } });
      await page.reload(); await frame(page).locator('rect[data-board-rect]').waitFor({ timeout: 8000 }); await page.waitForTimeout(500);
      ok(await page.locator('.notes-margin__missing', { hasText: 'Label not found in the figure.' }).count() === 1, 'the missing label is listed, not lost');
      await page.locator('.notes-margin__missing').first().scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
      await page.screenshot({ path: join(shots, `after-label-missing-${name}.png`) });
    }
    await context.close();
  }

  // 6. Phone.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', hasTouch: true, isMobile: true });
  await phone.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); localStorage.setItem('master-board:fold:artifacts', 'folded'); } catch { /* frame */ } });
  bench.resetDisplay({ 'master-board.theme': 'light' });
  page0 = publish('phone');
  const p = await phone.newPage(); p.on('pageerror', error => errors.push(error.message));
  await open(p, 390);
  await frame(p).locator('#obs-label').scrollIntoViewIfNeeded(); await p.waitForTimeout(300);
  const lb = await box(p, '#obs-label');
  // A long press on a label: a touch held in place. Chromium headless selects a word on it when it can; otherwise the same selection is made by script and the page hears it by selectionchange only.
  const cdp = await phone.newCDPSession(p);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: lb.x + lb.width / 2, y: lb.y + lb.height / 2 }] });
  await p.waitForTimeout(900);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await p.waitForTimeout(900);
  let longPress = (await selected(p)).length > 0;
  if (!longPress) {
    await frame(p).locator('#obs-label').evaluate(node => { const r = document.createRange(); r.selectNodeContents(node); const s = getSelection()!; s.removeAllRanges(); s.addRange(r); });
    await p.waitForTimeout(900);
  }
  console.log(`390 px: ${longPress ? 'a long press (CDP touch held 900 ms) selected' : 'the long press selected nothing in headless Chromium; the selection was made by script (selectionchange only, no mouseup)'}: "${await selected(p)}"`);
  await p.locator('.note-bar').waitFor({ timeout: 5000 });
  assert.deepEqual(await buttons(p), before ? ['Ask', 'Feedback'] : ['Highlight', 'Ask', 'Feedback']); checks++;
  const sizes = await bar(p).getByRole('button').evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return { h: r.height, inside: r.left >= 0 && r.right <= innerWidth }; }));
  if (!before) { ok(sizes.every(s => s.h >= 44 && s.inside), `phone targets are 44 px and inside the window ${JSON.stringify(sizes)}`); }
  assert.equal(await p.evaluate(() => document.scrollingElement!.scrollWidth <= innerWidth), true, 'no sideways scroll'); checks++;
  await bar(p).scrollIntoViewIfNeeded(); await p.waitForTimeout(300);
  await p.screenshot({ path: join(shots, `${before ? 'before' : 'after'}-label-selected-390-light.png`) });
  if (!before) {
    await p.locator('.note-bar').getByRole('button', { name: 'Highlight' }).click(); await frame(p).locator('rect[data-board-rect]').first().waitFor();
    await p.waitForTimeout(500); await closePanel(p); await frame(p).locator('#bars').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); await p.screenshot({ path: join(shots, 'after-label-highlight-390-light.png') });
    // The touch path must not reopen the bar on the same selection after Highlight, or after Close (the redraw fires selectionchange again).
    await p.waitForTimeout(1000);
    assert.equal(await bar(p).count(), 0, 'after Highlight the bar does not come back on a phone'); checks++;
    await frame(p).locator('body').evaluate(() => getSelection()!.removeAllRanges()); await p.waitForTimeout(700);
    // An HTML number: its highlight is a <mark>, so the redraw splits and re-joins the text node and moves the live range.
    await frame(p).locator('#total').evaluate(node => { const r = document.createRange(); r.selectNodeContents(node); const g = getSelection()!; g.removeAllRanges(); g.addRange(r); });
    await bar(p).waitFor({ timeout: 5000 });
    await bar(p).getByRole('button', { name: 'Highlight' }).click(); await p.locator('.thread-panel').waitFor(); await closePanel(p); await p.waitForTimeout(1200);
    assert.equal(await bar(p).count(), 0, 'after Highlight on HTML text the bar does not come back on a phone'); checks++;
    await frame(p).locator('body').evaluate(() => getSelection()!.removeAllRanges()); await p.waitForTimeout(700);
    await frame(p).locator('#obs-label').evaluate(node => { const r = document.createRange(); r.selectNodeContents(node); const g = getSelection()!; g.removeAllRanges(); g.addRange(r); });
    await bar(p).waitFor({ timeout: 5000 });
    await bar(p).getByRole('button', { name: 'Ask' }).click(); await p.locator('.note-card--draft, .note-popover').first().waitFor();
    await p.getByRole('button', { name: 'Cancel' }).first().click(); await p.waitForTimeout(1000);
    assert.equal(await bar(p).count(), 0, 'after Close the bar does not come back on a phone'); checks++;
  }
  await phone.close();
  assert.deepEqual(errors, [], 'no page error');
  console.log(`PASS figure-notes-538${before ? ' (before captures)' : ''}: ${checks} checks; shots in ${shots}`);
} finally { await browser?.close(); await content.close?.(); await bench.stop(); }
