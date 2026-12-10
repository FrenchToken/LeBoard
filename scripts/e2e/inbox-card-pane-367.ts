import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { InputRequest, QuestionDocument } from '../../shared/attention';

/*
 * #367 (owner, 17 Nov): « la question doit être à gauche et le changement de représentation à droite ». The cards copy
 * the shape of two real cards (a single question with one preview scene per option; a card with parts and a bar figure),
 * with neutral text.
 * 1. From 1100 px, a card without a page shows the picture of the question on screen in the right pane, at the pane's
 *    width, titled by the figure or « Aperçu » (Preview). The question, its context line and its options stay on the left.
 * 2. An option click changes the picture in place. The window does not scroll; the option, the question column and the
 *    pane do not move.
 * 3. A card with parts: each part shows only its own picture. Part 1 and part 3 have none: no pane, the question takes
 *    the width. The source line and the stepper never move between parts. A loose figure stored before #367 stays on part 1.
 * 4. No picture and no page: no pane, and « This question has no page » is never shown. Text blocks stay on the left.
 * 5. Under 1100 px, and at 390 px: the picture sits right under the options, and an option click changes it.
 * 6. A card with a page is unchanged: the page beside the question, its preview scene under the options.
 * 7. An answered card shows the picture of the option he chose.
 * 8. The footer fits: on a card with parts, every footer control (Dismiss, the status, Send answer, Send all) stays inside
 *    the window and clear of the assistant button, at every width. At 900 px « Send answer » ran past the window.
 * 9. A link the context only mentions is never the card's page (the shape of three Tutor cards, 17 Nov: their context listed
 *    Library entries as full Board URLs, and the pane showed only « Page unavailable »). The pane shows the context, and
 *    the link reads as the page's title. A page the card states (here in standsNow) that fails to load falls back to the
 *    context, with one quiet « Linked page unavailable · Open » line; with no context, the pane hides and the line sits
 *    under the question. « Page unavailable » never fills the pane.
 * 10. #384: each part has its own context. The pane shows the context of the part on screen only; a part with none has
 *    no pane, and the header does not move. A card-level context follows the part's own, on every part. Below 1100 px
 *    the part's context sits right under its options.
 * Synthetic data only. 1440, 1280, 900 and 390 px, light and dark.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-card-pane-367.ts --no-write [-- --out <directory>]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 && process.argv[outAt + 1] ? process.argv[outAt + 1] : join(home, 'inbox-card-pane-367'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('card-pane-367', 'Sample planner', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async () => ({ state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }) });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-card-pane-367', attribution: 'confirmed-transcript' as const };
const ask = (document: QuestionDocument) => bench.service.attention.ask(caller, { requestId: randomUUID(), document });

const scene = (caption: string, free: number) => ({ caption, html: `<div class="v-bar"><span class="on">Free</span><i style="--v:${free / 120}"></i><span>${free} GB</span></div>
<div class="v-bar"><span>Model A</span><i style="--v:${18 / 120}"></i><span>18 GB</span></div><div class="v-bar"><span>Model C</span><i style="--v:${62 / 120}"></i><span>62 GB</span></div>` });
const preview = { today: scene('Today: 20 GB free.', 20), options: { caches: scene('After old caches: 51 GB free.', 51), copies: scene('After caches and copies: 103 GB free.', 103), none: scene('Nothing removed: 20 GB free.', 20) } };
const options = [{ id: 'caches', label: 'Old caches', consequence: 'Frees about 31 GB.' }, { id: 'copies', label: 'Caches and copies', consequence: 'Frees up to 83 GB.', recommended: { reason: 'Room for all three.' } },
  { id: 'none', label: 'Remove nothing', consequence: 'The largest model waits.' }];
const single = (extra: Partial<QuestionDocument> = {}): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Free space for the sample models',
  ask: 'What can the sample cleaner remove to free space?', comesFrom: 'Goal: three sample models measured on Friday.', standsNow: 'Today: 20 GB free; the downloads wait.',
  accepts: { text: true }, options, preview, ...extra });
const bars = (part?: string) => ({ type: 'bars' as const, metric: 'Space on the sample disk', unit: 'GB', max: 110, rows: [{ label: 'Free today', value: 20 }, { label: 'Model C', value: 62 }, { label: 'Free after old caches', value: 51 }],
  evidence: { command: 'df -h /', date: '2026-11-17' }, ...(part ? { part } : {}) });
const partsCard = (content: QuestionDocument['content']): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Three sample questions',
  ask: 'Three sample questions.', comesFrom: 'Goal: three sample models measured on Friday.', standsNow: 'These questions waited in the chat today.', accepts: { text: true }, content,
  parts: [{ id: 'order', title: 'Order', ask: 'Which sample model runs first?', options: [{ id: 'small', label: 'The small one', consequence: 'Results tonight.' }, { id: 'large', label: 'The large one', consequence: 'Results tomorrow.' }] },
    { id: 'space', title: 'Space', ask: 'What can the sample cleaner remove?', options: [{ id: 'caches', label: 'Old caches', consequence: 'Frees about 31 GB.' }, { id: 'none', label: 'Remove nothing', consequence: 'The largest model waits.' }] },
    { id: 'note', title: 'Note', ask: 'Send the sample note today?', options: [{ id: 'yes', label: 'Yes' }, { id: 'later', label: 'Later' }] }] });

const pictureCard = ask(single());
const bound = ask(partsCard([bars('space'), { type: 'text', text: 'The space part only: the cleaner never touches the sample models.', part: 'space' }]));
const loose = ask(partsCard([bars()]));
const plain = ask({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Keep the sample filter', ask: 'Keep the visible sample filter above the list?',
  comesFrom: 'Goal: no hidden filter.', standsNow: 'Part: the sample list.', accepts: { text: true }, options: [{ id: 'keep', label: 'Keep' }, { id: 'drop', label: 'Drop' }],
  content: [{ type: 'text', text: 'One sentence the agent added under the options.' }] });
const pageHtml = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font:17px/1.5 system-ui,sans-serif}section{padding:32px}</style></head>
<body><section data-mb-step="filter"><h1>Sample list</h1><p>A synthetic page beside the question.</p></section></body></html>`;
const linked = bench.service.pages.publish({ id: 'card-367-page', title: 'Synthetic list page', project: 'master-board', purpose: 'decide', origin: 'work', html: pageHtml } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const withPage = ask(single({ title: 'Free space, with a page', liveExempt: 'The page is a static synthetic list.', context: [{ type: 'text', md: `[Page](${bench.base}/artifacts/${linked.id})` }] }));
const answered = ask(single({ title: 'Free space, answered' }));
bench.service.attention.answer(answered.id, { requestId: randomUUID(), revision: answered.revision, contentHash: answered.contentHash, route: 'tool-response', choice: 'copies' });
// 9. A Library entry (not a Board page), linked by its full address in a context, as the Tutor's cards do.
const bundle = join(home, 'sample-note-bundle'); mkdirSync(bundle, { recursive: true });
writeFileSync(join(bundle, 'index.html'), '<!doctype html><meta charset="utf-8"><title>Sample note one</title><h1>Sample note one</h1><p>A synthetic Library entry.</p>');
bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'sample-note-one', title: 'Sample note one', kind: 'explanation', summary: 'A synthetic Library entry.',
  entry: 'index.html', creator: null, links: [], conceptIds: [], questions: [] } as never, bundle);
const decision = (extra: Partial<QuestionDocument>): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'A sample wiki rule',
  ask: 'Who writes a sample note?', comesFrom: 'Goal: a sample spec.', standsNow: 'Part: section 7 of the sample spec.', accepts: { text: true },
  options: [{ id: 'tutor', label: 'The tutor places it' }, { id: 'any', label: 'Any agent writes it' }], ...extra });
const mentions = ask(decision({ context: [{ type: 'text', md: `**Sample notes that exist:**\n- ${bench.base}/artifacts/sample-note-one\n- ${bench.base}/artifacts/sample-note-missing\n\nOne sample sentence of context.` }] }));
const statedDead = ask(decision({ title: 'A sample stated page', standsNow: `Mock-up: ${bench.base}/artifacts/sample-gone`, context: [{ type: 'text', md: 'The sample mock-up shows the rule.' }] }));
const statedBare = ask(decision({ title: 'A sample stated page, no context', standsNow: `Mock-up: ${bench.base}/artifacts/sample-gone` }));
// 10. #384: the shape of the rejected wiki card, one context per part, neutral text.
const wikiParts = (card?: QuestionDocument['context']): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Three sample wiki rules',
  ask: 'Three sample wiki rules.', comesFrom: 'Goal: a sample wiki.', standsNow: 'Part: section 7 of the sample spec.', accepts: { text: true }, ...(card ? { context: card } : {}),
  parts: [{ id: 'writers', title: 'Writers', ask: 'Who writes a sample entry?', options: [{ id: 'tutor', label: 'The tutor places it' }, { id: 'any', label: 'Any agent writes it' }],
    context: [{ type: 'text', md: 'Six sample entries exist; three agents propose new ones.' }] },
    { id: 'entry', title: 'Entry', ask: 'Does an entry keep your own words?', options: [{ id: 'yes', label: 'Yes, a part in your words' }, { id: 'no', label: 'No' }],
      context: [{ type: 'steps', title: 'One sample entry, top to bottom', steps: [{ id: 'idea', text: 'The idea' }, { id: 'seen', text: 'Seen in' }, { id: 'words', text: 'In your words' }, { id: 'line', text: 'Lineage' }] }] },
    { id: 'example', title: 'Example', ask: 'Show the sample state per concept?', options: [{ id: 'show', label: 'Show it' }, { id: 'hide', label: 'Hide it' }] }] } as QuestionDocument);
const perPart = ask(wikiParts());
const perPartAndCard = ask({ ...wikiParts([{ type: 'text', md: 'A card-level sample sentence.' }]), title: 'Three sample wiki rules, with a card context' });
const statedLibrary = ask(decision({ title: 'A sample stated Library entry', standsNow: `Notes: ${bench.base}/artifacts/sample-note-one`, context: [{ type: 'text', md: 'The sample note explains the rule.' }] }));

async function open(page: Page, r: InputRequest, query = '') {
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}${query}`);
  await page.locator(`.inbox-document[data-question="${r.id}"] .inbox-question`).waitFor({ timeout: 15000 });
  await page.waitForTimeout(600);
}
const round = (r: { x: number; y: number; width: number; height: number } | null) => r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null;
const layout = (page: Page) => page.evaluate(() => {
  const box = (el: Element | null | undefined) => { const r = el?.getBoundingClientRect(); return r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null; };
  const pane = document.querySelector<HTMLElement>('.inbox-document > .inbox-page-pane');
  const shown = !!pane && getComputedStyle(pane).display !== 'none';
  const question = document.querySelector('.inbox-document__question');
  return {
    question: box(question), pane: shown ? box(pane) : null, side: shown ? pane!.dataset.side ?? 'page' : null,
    title: shown ? pane!.querySelector('.inbox-page-pane__title')?.textContent ?? null : null,
    sceneInPane: !!pane?.querySelector('.cscene'), sceneLeft: !!question?.querySelector('.cscene'),
    barsInPane: !!pane?.querySelector('.decision-bars'), barsLeft: !!question?.querySelector('.decision-bars'),
    caption: (shown ? pane : question)?.querySelector('.cscene__caption')?.textContent ?? null,
    text: document.querySelector<HTMLElement>('.inbox-document')!.innerText,
    source: box(document.querySelector('.inbox-document__source')), stepper: box(document.querySelector('.inbox-stepper')),
    next: box([...document.querySelectorAll('.inbox-stepper__move')].at(-1)),
    picture: box(question?.querySelector('.inbox-picture')), lastOption: box([...(question?.querySelectorAll('.qopts__item') ?? [])].at(-1)),
    note: box(question?.querySelector('.inbox-note')), overflow: document.documentElement.scrollWidth > innerWidth + 1, scrollY,
    small: shown ? [...pane!.querySelectorAll<HTMLElement>('*')].filter(el => el.offsetParent && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(el).fontSize) < 14).map(el => el.className) : [],
  };
});
const count = (text: string, needle: string) => text.split(needle).length - 1;
/** 8. Each visible footer control lies inside the window and does not sit under the assistant button. */
const footerOutside = (page: Page) => page.evaluate(() => {
  const foot = document.querySelector<HTMLElement>('.inbox-actions'), bubble = document.querySelector('.cbubble')?.getBoundingClientRect();
  if (!foot) return ['no footer'];
  return [...foot.querySelectorAll<HTMLElement>('button, a, [role=status], kbd')].filter(el => el.offsetParent && el.getBoundingClientRect().width > 0).flatMap(el => {
    const r = el.getBoundingClientRect(), name = `${el.className || el.tagName} "${el.textContent?.trim().slice(0, 30)}" [${Math.round(r.left)}, ${Math.round(r.right)}]`;
    if (r.left < -0.5 || r.right > innerWidth + 0.5) return [`${name} is outside the ${innerWidth} px window`];
    if (bubble && r.left < bubble.right && r.right > bubble.left && r.top < bubble.bottom && r.bottom > bubble.top) return [`${name} is under the assistant button`];
    return [];
  });
});

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const [width, theme, locale] of [[1440, 'light', 'en'], [1440, 'dark', 'fr'], [1280, 'light', 'en'], [900, 'light', 'en'], [900, 'dark', 'fr'], [775, 'light', 'en'], [390, 'light', 'en'], [390, 'dark', 'en']] as const) {
    bench.resetDisplay({ 'master-board:inbox-view': 'list' });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(({ theme, locale }) => { try { localStorage.setItem('master-board.locale', locale); localStorage.setItem('master-board.theme', theme); } catch {} }, { theme, locale });
    const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    const at = `${width}-${theme}`, wide = width >= 1100;

    // 1 and 2. The single card with one preview scene per option.
    await open(page, pictureCard);
    let l = await layout(page);
    if (wide) {
      assert.equal(l.side, 'picture', `${at}: the picture is in the right pane`);
      assert.ok(l.sceneInPane && !l.sceneLeft, `${at}: the scene is in the pane, not in the question column`);
      assert.equal(l.title, locale === 'fr' ? 'Aperçu' : 'Preview', `${at}: the pane is titled « Aperçu », never « Context »`);
      assert.equal(l.caption, 'Today: 20 GB free.');
      assert.deepEqual(l.small, [], `${at}: no text under 14 px in the pane`);
    } else {
      assert.ok(l.sceneLeft && l.picture && l.lastOption && l.note, `${at}: the picture is in the question column`);
      assert.ok(l.picture![1] >= l.lastOption![1] + l.lastOption![3] && l.picture![1] < l.note![1], `${at}: the picture sits right under the options, before the note: ${JSON.stringify(l)}`);
    }
    assert.equal(count(l.text, 'Goal: three sample models measured on Friday.'), 1, `${at}: the context line shows once`);
    assert.ok(!/This question has no page|Cette question n’a pas de page/.test(l.text), `${at}: never « This question has no page »`);
    assert.equal(l.overflow, false, `${at}: no sideways scroll`);
    await page.screenshot({ path: join(out, `single-${at}.png`) });
    if (!wide) {
      // #398: on a phone the card's last option was scrolled under the fixed footer (« Dismiss » / Send), so a tap on it
      // landed on the footer. What the browser scrolls into view now stops above the footer: focus it and hit-test it.
      const last = page.locator('.inbox-document .qopts__item').last();
      await last.focus();
      const hit = await last.evaluate(el => { const r = el.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return at && el.contains(at) ? 'option' : `${(at as HTMLElement | null)?.className} at y ${Math.round(r.top)}`; });
      assert.equal(hit, 'option', `${at}: the last option, scrolled into view, is not under the fixed footer`);
    }
    const option = page.locator('.inbox-document .qopts__item').filter({ hasText: 'Caches and copies' });
    // The option order is shuffled per card id (cardOrder), so this option is sometimes the last one. Bring the option
    // that is clicked to the middle of the screen before the first measure: the place where he taps it, with nothing
    // over it. (It was measured where scrollIntoViewIfNeeded left the last option; Playwright then scrolled 385 px
    // before its pointerdown, and the check read the scroll as a move.)
    await option.evaluate(el => el.scrollIntoView({ block: 'center' }));
    const before = { option: round(await option.boundingBox()), layout: await layout(page) };
    await option.click(); await page.waitForTimeout(500);
    l = await layout(page);
    assert.equal(l.caption, 'After caches and copies: 103 GB free.', `${at}: the picture changes with the option`);
    assert.deepEqual(round(await option.boundingBox()), before.option, `${at}: the option did not move under the pointer`);
    assert.deepEqual([l.question, l.pane, l.scrollY], [before.layout.question, before.layout.pane, before.layout.scrollY], `${at}: the click moved nothing and did not scroll the window`);
    await page.screenshot({ path: join(out, `single-option-${at}.png`) });

    // 3. Parts: only part 2 ("space") has a picture.
    await open(page, bound);
    const p1 = await layout(page);
    assert.ok(!p1.barsInPane && !p1.barsLeft, `${at}: part 1 shows no picture of part 2`);
    assert.ok(!p1.text.includes('the cleaner never touches'), `${at}: part 1 shows no text block of part 2`);
    if (wide) assert.equal(p1.pane, null, `${at}: part 1 has no picture: no pane`);
    assert.deepEqual(await footerOutside(page), [], `${at}: the footer of a card with parts fits in the window`);
    await page.screenshot({ path: join(out, `parts-1-${at}.png`) });
    await page.locator('.inbox-stepper__move').last().click(); await page.waitForTimeout(500);
    const p2 = await layout(page);
    if (wide) {
      assert.ok(p2.barsInPane && !p2.barsLeft, `${at}: part 2's figure is in the pane`);
      assert.equal(p2.title, 'Space on the sample disk', `${at}: the pane says the figure's own title`);
      assert.equal(count(p2.text, 'Space on the sample disk'), 1, `${at}: the title shows once`);
      assert.deepEqual([p2.question![0], p2.question![1]], [p1.question![0], p1.question![1]], `${at}: the question column keeps its x and y between parts`);
      assert.equal(p2.question![2] + p2.pane![2], p1.question![2], `${at}: without a picture the question takes the pane's width`);
    } else assert.ok(p2.barsLeft && p2.picture && p2.picture[1] >= p2.lastOption![1] + p2.lastOption![3], `${at}: part 2's figure sits under its options`);
    assert.ok(p2.text.includes('the cleaner never touches'), `${at}: part 2's text block shows`);
    assert.deepEqual([p2.source, p2.stepper, p2.next], [p1.source, p1.stepper, p1.next], `${at}: the source line, the stepper and Next do not move between parts`);
    await page.screenshot({ path: join(out, `parts-2-${at}.png`) });
    await page.locator('.inbox-stepper__move').last().click(); await page.waitForTimeout(500);
    const p3 = await layout(page);
    assert.ok(!p3.barsInPane && !p3.barsLeft && !p3.text.includes('the cleaner never touches'), `${at}: part 3 shows nothing of part 2`);
    if (wide) assert.equal(p3.pane, null, `${at}: part 3 has no pane`);
    assert.deepEqual([p3.source, p3.stepper, p3.next], [p1.source, p1.stepper, p1.next], `${at}: the header does not move on part 3`);
    await page.screenshot({ path: join(out, `parts-3-${at}.png`) });
    assert.equal((await layout(page)).scrollY, 0, `${at}: switching parts did not scroll the window`);

    // A loose figure stored before #367: on part 1 only.
    await open(page, loose);
    assert.ok((await layout(page))[wide ? 'barsInPane' : 'barsLeft'], `${at}: a loose figure shows on part 1`);
    await page.locator('.inbox-stepper__move').last().click(); await page.waitForTimeout(400);
    l = await layout(page);
    assert.ok(!l.barsInPane && !l.barsLeft, `${at}: a loose figure never shows on part 2`);

    // 4. No picture, no page: no pane. The agent's text block stays on the left.
    await open(page, plain);
    l = await layout(page);
    if (wide) { assert.equal(l.pane, null, `${at}: no picture and no page: no pane`); assert.deepEqual(l.question!.slice(0, 2), p1.question!.slice(0, 2), `${at}: the question starts where it does on every card`); }
    assert.ok(l.text.includes('One sentence the agent added under the options.'), `${at}: the text block stays with the question`);
    assert.ok(!/This question has no page|Cette question n’a pas de page/.test(l.text));
    await page.screenshot({ path: join(out, `plain-${at}.png`) });

    // 6. A card with a page is unchanged: the page beside the question, its preview scene under the options.
    await open(page, withPage);
    l = await layout(page);
    assert.ok(l.sceneLeft && !l.sceneInPane, `${at}: with a page, the scene stays under the options`);
    if (wide) { await page.locator('.inbox-page-pane .pages-frame').waitFor(); assert.equal((await layout(page)).side, 'page', `${at}: the page is beside the question`); }

    // 7. An answered card shows the picture of the option he chose.
    await open(page, answered, '?tab=answered');
    l = await layout(page);
    assert.equal(l.caption, 'After caches and copies: 103 GB free.', `${at}: the answered card shows the chosen option's picture`);
    if (wide) assert.ok(l.sceneInPane, `${at}: in the pane`);
    await page.screenshot({ path: join(out, `answered-${at}.png`) });

    // 10. #384: one context per part. Labels may be drawn in capitals: compare in lower case.
    const low = (text: string) => text.toLowerCase();
    await open(page, perPart);
    const w1 = await layout(page);
    assert.ok(low(w1.text).includes('Six sample entries exist'.toLowerCase()), `${at}: part 1 shows its own context`);
    assert.ok(!low(w1.text).includes('One sample entry, top to bottom'.toLowerCase()), `${at}: part 1 never shows part 2's context`);
    if (wide) { assert.equal(w1.side, 'context', `${at}: part 1's context is in the pane`); assert.equal(w1.title, locale === 'fr' ? 'Contexte' : 'Context'); }
    else {
      const box = await page.locator('.inbox-document__question .inbox-part-context').boundingBox();
      assert.ok(box && w1.lastOption && box.y >= w1.lastOption[1] + w1.lastOption[3], `${at}: part 1's context sits right under its options`);
    }
    if (at === '1440-light') await page.screenshot({ path: join(out, `part-context-1-${at}.png`) });
    await page.locator('.inbox-stepper__move').last().click(); await page.waitForTimeout(400);
    const w2 = await layout(page);
    assert.ok(low(w2.text).includes('One sample entry, top to bottom'.toLowerCase()) && low(w2.text).includes('In your words'.toLowerCase()), `${at}: part 2 shows its own context`);
    assert.ok(!low(w2.text).includes('Six sample entries exist'.toLowerCase()), `${at}: part 2 never shows part 1's context`);
    if (wide) assert.equal(w2.side, 'context');
    assert.deepEqual([w2.source, w2.stepper, w2.next], [w1.source, w1.stepper, w1.next], `${at}: the header does not move between parts`);
    if (at === '1440-light') await page.screenshot({ path: join(out, `part-context-2-${at}.png`) });
    await page.locator('.inbox-stepper__move').last().click(); await page.waitForTimeout(400);
    const w3 = await layout(page);
    assert.ok(!low(w3.text).includes('Six sample entries exist'.toLowerCase()) && !low(w3.text).includes('One sample entry, top to bottom'.toLowerCase()), `${at}: part 3 shows no other part's context`);
    if (wide) assert.equal(w3.pane, null, `${at}: part 3 has no context: no pane`);
    assert.deepEqual([w3.source, w3.stepper, w3.next], [w1.source, w1.stepper, w1.next], `${at}: the header does not move on part 3`);
    assert.equal(w3.scrollY, 0, `${at}: switching parts did not scroll the window`);
    if (wide) {
      await open(page, perPartAndCard);
      await page.locator('.inbox-stepper__move').last().click(); await page.waitForTimeout(400);
      const both = low((await layout(page)).text);
      assert.ok(both.indexOf('one sample entry, top to bottom') >= 0 && both.indexOf('one sample entry, top to bottom') < both.indexOf('a card-level sample sentence.'), `${at}: the part's context comes first, then the card's`);
      assert.ok(!both.includes('six sample entries exist'), `${at}: never another part's context`);
    }

    // 9. Links in a context, and a stated page that fails.
    await open(page, mentions); await page.waitForTimeout(400);
    l = await layout(page);
    assert.equal(await page.locator('.inbox-page-pane__status').count(), 0, `${at}: never « Page unavailable » in the pane`);
    assert.equal(await page.locator('.inbox-document .pages-frame').count(), 0, `${at}: a link the context mentions is not a page in the pane`);
    if (wide) {
      assert.equal(l.side, 'context', `${at}: the pane shows the card's context`);
      assert.equal(l.title, locale === 'fr' ? 'Contexte' : 'Context');
      assert.ok(l.text.includes('One sample sentence of context.'), `${at}: the context block shows`);
      assert.equal(await page.locator('.inbox-page-pane a.md-ref', { hasText: 'Sample note one' }).getAttribute('href'), '/bibliotheque/sample-note-one', `${at}: the link reads as the entry's title and opens it in the Library`);
    }
    assert.equal(await page.locator('.inbox-dead-link').count(), 0, `${at}: a mentioned link is not a dead page`);
    if (at === '1440-light') await page.screenshot({ path: join(out, `context-links-${at}.png`) });
    await open(page, statedDead); await page.waitForTimeout(400);
    l = await layout(page);
    assert.equal(await page.locator('.inbox-page-pane__status').count(), 0, `${at}: never « Page unavailable » in the pane`);
    if (wide) {
      assert.equal(l.side, 'context', `${at}: a stated page that fails falls back to the context`);
      assert.ok(l.text.includes('The sample mock-up shows the rule.'));
      const line = page.locator('.inbox-page-pane .inbox-dead-link');
      assert.equal((await line.innerText()).trim(), locale === 'fr' ? 'Page liée indisponible · Ouvrir' : 'Linked page unavailable · Open', `${at}: one quiet line names the failed page`);
      assert.equal(await line.locator('a').getAttribute('href'), '/artifacts/sample-gone');
    }
    if (at === '1440-light') await page.screenshot({ path: join(out, `stated-dead-${at}.png`) });
    await open(page, statedBare); await page.waitForTimeout(400);
    l = await layout(page);
    if (wide) assert.equal(l.pane, null, `${at}: a stated page that fails, with no context: no pane`);
    assert.equal(await page.locator('.inbox-document__question .inbox-dead-link').count(), 1, `${at}: the line sits under the question`);
    if (at === '1440-light') await page.screenshot({ path: join(out, `stated-dead-bare-${at}.png`) });
    // A stated /artifacts/<id> that is a Library entry, not a Board page: the pane shows it in the Library reader.
    await open(page, statedLibrary); await page.waitForTimeout(600);
    assert.equal(await page.locator('.inbox-page-pane__status').count(), 0, `${at}: never « Page unavailable »`);
    assert.equal(await page.locator('.inbox-dead-link').count(), 0, `${at}: a Library entry the card states is not a dead page`);
    if (wide) assert.equal((await layout(page)).title, locale === 'fr' ? 'Page liée' : 'Linked page', `${at}: the stated Library entry shows in the pane`);

    assert.deepEqual(errors, [], `${at}: no page errors`);
    await context.close();
  }
  console.log(`inbox-card-pane-367: ok · captures in ${out}`);
} finally {
  await browser?.close(); await content.close();
  await bench.stop();
}
