import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { QuestionDocument } from '../../shared/attention';

/*
 * #384, step 3, the acceptance test of the ticket: the rejected wiki card, drawn. Each part has its own figure, from the
 * card scene kit, in its context. Part 2 draws ONE wiki entry top to bottom; choosing « Yes, a part in your words » shows
 * that block on the same entry, choosing « No » hides it. Nothing else moves: not the option, not the question column,
 * not the figure's place, not the window. Each part shows only its own figure. Below 1100 px the figure sits under the
 * options. The figure uses the width it gets (a 520 px pane at 1440 px, about 1650 px at 2000 px) and its text never
 * goes under 14 px. Synthetic data, neutral text. 2000×1100, then 1440, 900 and 390 px, light and dark.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-card-figure-384.ts --no-write [-- --out <directory>]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 && process.argv[outAt + 1] ? process.argv[outAt + 1] : join(home, 'inbox-card-figure-384'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('card-figure-384', 'Sample tutor', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async () => ({ state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }) });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-card-figure-384', attribution: 'confirmed-transcript' as const };

// One sample wiki entry, top to bottom, drawn with the scene kit (v-screen). The "In your words" block is lit when present.
const entry = (words: boolean) => `<div class="v-screen"><header>Sample entry · Sample score</header><div>
<div class="v-box"><b>The idea</b><br><small>Text and figure by the agents</small></div>
<div class="v-box" style="margin-top:8px"><b>Seen in</b><br><small>Two sample sources, dated</small></div>
${words ? '<div class="v-box on" style="margin-top:8px;border-color:var(--accent)"><b>In your words</b><br><small>Your answer the day you succeeded alone · 17/11</small></div>' : ''}
<div class="v-box" style="margin-top:8px"><b>Lineage</b><br><small>Three sample sources, oldest first</small></div></div></div>`;
const entries = `<div class="v-cols">${[1, 2, 3].map(n => `<div class="v-box"><b>Sample entry ${n}</b><br><small>by the tutor</small></div>`).join('')}</div>`;
const doc: QuestionDocument = { schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Three sample wiki rules', ask: 'Three sample wiki rules.',
  comesFrom: 'Goal: a sample wiki, one entry per concept.', standsNow: 'Part: section 7 of the sample spec.', accepts: { text: true },
  parts: [
    { id: 'writers', title: 'Writers', ask: 'Does another agent write a sample entry, or propose it?', options: [{ id: 'direct', label: 'It writes directly' }, { id: 'propose', label: 'It proposes; the tutor places it' }],
      context: [{ type: 'figure', caption: 'The sample entries today.', html: entries }] },
    { id: 'entry', title: 'Entry', ask: 'After a success without help, does the entry keep your words?', options: [{ id: 'yes', label: 'Yes, a part in your words' }, { id: 'no', label: 'No' }],
      context: [{ type: 'figure', caption: 'One sample entry, top to bottom.', html: entry(false) },
        { type: 'figure', when: 'entry=yes', caption: 'With a part in your words.', html: entry(true) },
        { type: 'figure', when: 'entry=no', caption: 'Without your words.', html: entry(false) }] },
    { id: 'state', title: 'State', ask: 'Does a decision card show your state on its concepts?', options: [{ id: 'show', label: 'Show it' }, { id: 'hide', label: 'Do not show it' }],
      context: [{ type: 'figure', caption: 'The sample concepts of one card.', rows: [{ name: 'Sample score', value: 'seen 17/11, not tried' }, { name: 'Sample agreement', value: 'never seen' }] }] },
  ] } as QuestionDocument;
const card = bench.service.attention.ask(caller, { requestId: randomUUID(), document: doc });

const sceneText = async (page: Page) => {
  const frame = page.locator('.inbox-document .context-figure:visible iframe.is-current').first();
  if (!await frame.count()) return '';
  return (await frame.contentFrame().locator('body').innerText()).replace(/\s+/g, ' ');
};
const boxes = (page: Page) => page.evaluate(() => {
  const box = (el: Element | null | undefined) => { const r = el?.getBoundingClientRect(); return r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width)] : null; };
  const figure = [...document.querySelectorAll<HTMLElement>('.inbox-document .context-figure')].find(el => el.offsetParent);
  return { question: box(document.querySelector('.inbox-document__question')), figureTop: box(figure), scrollY,
    inPane: !!figure?.closest('.inbox-page-pane'), figures: [...document.querySelectorAll<HTMLElement>('.inbox-document .context-figure')].filter(el => el.offsetParent).map(el => el.closest('[data-part]')?.getAttribute('data-part') ?? '') };
});

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const [width, theme, height = 900, view = 'list'] of [[2000, 'light', 1100], [2000, 'dark', 1100, 'card'], [1440, 'light'], [1440, 'dark'], [900, 'light'], [900, 'dark'], [390, 'light'], [390, 'dark']] as const) {
    // 2000 px with the list folded: the pane is about 1650 px wide, as on his own window.
    bench.resetDisplay({ 'master-board:inbox-view': view });
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(({ theme }) => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); } catch {} }, { theme });
    const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    const at = `${width}-${theme}${view === 'card' ? '-card' : ''}`, wide = width >= 1100;
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(card.id)}`);
    await page.locator('.inbox-question').waitFor({ timeout: 15000 }); await page.waitForTimeout(700);
    const goTo = async (n: number) => { await page.locator('.inbox-stepper').getByRole('button', { name: new RegExp(`^${n}\\.`) }).click(); await page.waitForTimeout(600); };

    // Each part shows only its own figure.
    await goTo(1);
    let b = await boxes(page);
    assert.deepEqual(b.figures, ['writers'], `${at}: part 1 shows its own figure only`);
    assert.equal(b.inPane, wide, `${at}: the figure is in the pane from 1100 px, else under the options`);
    assert.match(await sceneText(page), /Sample entry 1/);
    // The figure fills the width it gets, at scale 1, and its smallest text is readable.
    const fit = await page.evaluate(() => {
      const holder = [...document.querySelectorAll<HTMLElement>('.inbox-document .context-figure')].find(el => el.offsetParent)!;
      const frame = holder.querySelector<HTMLIFrameElement>('iframe.is-current')!, doc = frame.contentDocument!;
      let scale = 1; for (let n: HTMLElement | null = frame; n; n = n.parentElement) { const t = getComputedStyle(n).transform; if (t && t !== 'none') scale *= new DOMMatrix(t).a; }
      const sizes = [...doc.querySelectorAll<HTMLElement>('body *')].filter(el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim())).map(el => parseFloat(doc.defaultView!.getComputedStyle(el).fontSize));
      const scroll = holder.closest<HTMLElement>('.inbox-page-pane__scroll'), pad = scroll ? parseFloat(getComputedStyle(scroll).paddingLeft) + parseFloat(getComputedStyle(scroll).paddingRight) : 0;
      return { frame: Math.round(frame.getBoundingClientRect().width), holder: Math.round(holder.getBoundingClientRect().width), inner: doc.documentElement.clientWidth, scale, smallest: Math.min(...sizes),
        pane: scroll ? Math.round(scroll.clientWidth - pad) : null };
    });
    assert.ok(Math.abs(fit.frame - fit.holder) <= 2 && Math.abs(fit.inner - fit.frame) <= 4, `${at}: the figure lays out at the width it gets: ${JSON.stringify(fit)}`);
    assert.ok(fit.scale === 1 && fit.smallest * fit.scale >= 14, `${at}: the figure is at scale 1 and no text is under 14 px: ${JSON.stringify(fit)}`);
    if (wide) assert.ok(fit.pane !== null && Math.abs(fit.frame - fit.pane) <= 2, `${at}: the figure uses the pane's whole width: ${JSON.stringify(fit)}`);
    if (width === 2000) assert.ok(fit.frame > (view === 'card' ? 1250 : 1000), `${at}: on a 2000 px window the figure uses the wide pane: ${fit.frame}`);
    await page.screenshot({ path: join(out, `part1-${at}.png`) });

    // Part 2: one entry; Yes shows "In your words" on the same entry, No hides it. Nothing else moves.
    await goTo(2);
    b = await boxes(page);
    assert.deepEqual(b.figures, ['entry'], `${at}: part 2 shows its own figure only`);
    // The draft is the Board's: from the second size on, the choice made in the first run is already drawn.
    if (at === '2000-light') assert.doesNotMatch(await sceneText(page), /In your words/, `${at}: nothing chosen: the entry as today`);
    else assert.match(await sceneText(page), /In your words/, `${at}: the drafted choice draws its state on open`);
    await page.screenshot({ path: join(out, `part2-today-${at}.png`) });
    for (const [label, words] of [['Yes, a part in your words', true], ['No', false], ['Yes, a part in your words', true]] as const) {
      const option = page.locator('.inbox-document .qopts__item').filter({ hasText: new RegExp(`^${label}`) });
      await option.scrollIntoViewIfNeeded();
      const before = { option: await option.boundingBox(), ...(await boxes(page)) };
      await option.click(); await page.waitForTimeout(700);
      const after = { option: await option.boundingBox(), ...(await boxes(page)) };
      const text = await sceneText(page);
      if (words) assert.match(text, /In your words/, `${at}: « ${label} » shows the block on the same entry`);
      else assert.doesNotMatch(text, /In your words/, `${at}: « ${label} » hides the block`);
      assert.match(text, /The idea[\s\S]*Seen in[\s\S]*Lineage/, `${at}: the same entry, top to bottom`);
      assert.ok(before.option && after.option && Math.abs(before.option.y - after.option.y) <= 1 && Math.abs(before.option.x - after.option.x) <= 1, `${at}: the option did not move`);
      assert.deepEqual([after.question, after.figureTop, after.scrollY], [before.question, before.figureTop, before.scrollY], `${at}: the question, the figure's place and the window did not move`);
      await page.screenshot({ path: join(out, `part2-${words ? 'yes' : 'no'}-${at}.png`) });
    }

    // Part 3: its own rows figure; the entry is gone.
    await goTo(3);
    b = await boxes(page);
    assert.deepEqual(b.figures, ['state'], `${at}: part 3 shows its own figure only`);
    assert.match(await page.locator('.inbox-document .context-figure:visible').innerText(), /Sample agreement[\s\S]*never seen/);
    await page.screenshot({ path: join(out, `part3-${at}.png`) });
    // Back on part 2, the drafted choice still draws its state.
    await goTo(2);
    assert.match(await sceneText(page), /In your words/, `${at}: back on part 2, the chosen state shows again`);
    assert.deepEqual(errors, [], `${at}: no page errors`);
    await context.close();
  }
  console.log(`inbox-card-figure-384: ok · captures in ${out}`);
} finally {
  await browser?.close();
  await bench.stop();
}
