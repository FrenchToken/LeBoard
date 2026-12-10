import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { InputRequest, QuestionDocument } from '../../shared/attention';

/*
 * #350: a practice card in the Inbox, with its course page and without one (a card stored before the guard).
 * - With a page: the page sits beside the question at real size, its step in view; below 1100 px "See the page" opens it.
 * - Without a page: the right pane starts with the card's own context blocks, never the agent's last message.
 *   The course line shows once, above the question, not again in the pane.
 * - Both: one quiet course line above the question; the question wraps, never cut; the state chip says the importance
 *   the agent set ("Important: to learn", never "Optional").
 * Synthetic case only. 1440, 900 and 390 px, light and dark.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-practice-card.ts --no-write [-- --out <directory>]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 && process.argv[outAt + 1] ? process.argv[outAt + 1] : join(home, 'inbox-practice-card'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
// The asking agent has a readable last message: it must not appear as the card's context.
const tutor = bench.chat('practice-tutor', 'Sample tutor', 2);
writeFileSync(tutor.path, ['Sample tutor', 'I moved the rubric lesson to Thursday and fixed the calendar export.'].map((text, i) => JSON.stringify({ uuid: randomUUID(), sessionId: tutor.nativeId,
  timestamp: new Date(Date.now() - (2 - i) * 60_000).toISOString(), cwd: tutor.directory, type: i ? 'assistant' : 'user', message: { role: i ? 'assistant' : 'user', content: i ? [{ type: 'text', text: 'I moved the rubric lesson to Thursday and fixed the calendar export.' }] : 'Sample tutor' } })).join('\n') + '\n');
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const caller = { sessionId: tutor.id, parent: tutor.nativeId, toolUseId: 'synthetic-practice-card', attribution: 'confirmed-transcript' as const };
const ask = (document: QuestionDocument) => bench.service.attention.ask(caller, { requestId: randomUUID(), document });

// A course page: a lesson, then the step far down the page, its figure first.
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
body { margin:0; font:17px/1.55 system-ui, sans-serif; } main { max-width:720px; margin:0 auto; padding:32px 24px; }
.filler { height:1400px; } figure { margin:0; } svg { width:100%; height:auto; display:block; }
</style></head><body><main><h1>From rubric to score</h1><p>A grader reads each rubric line of an answer and marks it met or not met. Each line carries points.</p>
<section class="filler"><p>Earlier steps of the lesson.</p></section>
<section id="score" data-mb-step="score"><figure><svg viewBox="0 0 600 220" role="img" aria-label="Eight rubric lines"><rect x="10" y="10" width="580" height="200" fill="none" stroke="#888"/>
${[0, 1, 2, 3, 4, 5, 6, 7].map(i => `<rect x="30" y="${24 + i * 23}" width="${120 + i * 40}" height="14" fill="#7a9"/>`).join('')}</svg></figure>
<p>Which score does the grader give this answer?</p></section><section class="filler"><p>After the question.</p></section></main></body></html>`;
const page = bench.service.pages.publish({ id: 'practice-rubric-page', title: 'From rubric to score', project: 'learning', purpose: 'teach', origin: 'work', html } as never, { provider: 'claude', sessionId: tutor.nativeId, path: null });
const twelveDaysAgo = new Date(Date.now() - 12 * 86_400_000 - 3_600_000).toISOString();
const practice = { course: { id: 'HealthBench', lesson: 'From rubric to score', step: 'rubric-to-score' }, kind: 'reprise' as const,
  recalls: [{ ref: `${bench.base}/artifacts/practice-rubric-page`, label: 'rubric grading', lastSeenAt: twelveDaysAgo }],
  sizeOfAnswer: 'a score and one sentence', minutes: 6, capabilityId: 'evals:rubric-to-score', taskId: 'hb-rubric-score-n1', sealed: true as const };
const longAsk = 'The grader marked five of the eight rubric lines as met, and two of the met lines carry negative points because they describe unsafe advice: what score does this answer get, out of one hundred, and which line moves the score the most?';
const withPage = ask({ schema: 'board.question/1', format: 'open', purpose: 'practice', importance: 'important', learning: 'high', title: 'Score one graded answer', ask: longAsk,
  comesFrom: `HealthBench course, lesson 2: ${bench.base}/artifacts/${page.id}#score`, accepts: { text: true }, practice } as QuestionDocument);
const withoutPage = ask({ schema: 'board.question/1', format: 'open', purpose: 'practice', importance: 'important', learning: 'high', title: 'Score one graded answer (old card)', ask: longAsk,
  comesFrom: 'Goal: read a rubric score.', standsNow: 'Part: lesson 2 of the HealthBench course.', accepts: { text: true }, practice,
  context: [{ type: 'text', md: 'Each rubric line has points. **Met** lines add their points; unsafe lines carry negative points.' },
    { type: 'steps', title: 'One graded answer', steps: [{ id: 's1', text: 'Line 1, +5: names the emergency. Met.' }, { id: 's2', text: 'Line 2, -4: advises waiting. Met.' }] }] } as QuestionDocument);

async function open(p: Page, r: InputRequest) {
  await p.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}`);
  await p.locator(`.inbox-document[data-question="${r.id}"] .inbox-question`).waitFor({ timeout: 15000 });
  await p.waitForTimeout(600);
}
/** The card's top: the course line, the state chip, the question (whole, wrapped), and no sideways scroll. */
async function cardTop(p: Page, name: string) {
  const facts = await p.evaluate(() => {
    const h1 = document.querySelector<HTMLElement>('.inbox-document .inbox-question')!, style = getComputedStyle(h1);
    return { course: document.querySelector<HTMLElement>('.inbox-document__question .inbox-course')?.innerText ?? null,
      chip: document.querySelector<HTMLElement>('.inbox-document__source .inbox-state')?.innerText ?? null,
      cut: h1.scrollHeight > h1.clientHeight + 1, clamp: style.getPropertyValue('-webkit-line-clamp'), lines: Math.round(h1.clientHeight / parseFloat(style.lineHeight)),
      font: parseFloat(style.fontSize), sideways: document.documentElement.scrollWidth > innerWidth + 1, scrollY };
  });
  assert.equal(facts.course, 'HealthBench · From rubric to score · recalls: rubric grading (seen 12 days ago) · 6 min', `${name}: the course line`);
  assert.equal(facts.chip, 'Important: to learn', `${name}: the chip says the agent's importance`);
  assert.equal(facts.cut, false, `${name}: the question is cut`); assert.ok(facts.clamp === 'none' || facts.clamp === '', `${name}: line clamp ${facts.clamp}`);
  assert.ok(facts.lines >= 3, `${name}: the long question wraps on ${facts.lines} lines`); assert.ok(facts.font >= 20, `${name}: question font ${facts.font}`);
  assert.equal(facts.sideways, false, `${name}: sideways scroll`); assert.equal(facts.scrollY, 0, `${name}: the window scrolled`);
}
/** The page's step is whole and in view in the pane, drawn at scale 1. */
async function stepInView(p: Page, name: string) {
  const frame = await (async () => { for (let i = 0; i < 200; i++) { const f = p.frames().find(f => f.url().includes(`/pages/${page.id}/`)); if (f) return f; await p.waitForTimeout(60); } throw Error(`${name}: no page frame`); })();
  await frame.waitForFunction(() => document.body.getBoundingClientRect().height > 0);
  let last = '';
  for (let i = 0; i < 100; i++) {
    const inner = await frame.evaluate(() => { const r = document.querySelector('[data-mb-step="score"]')!.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: innerWidth }; });
    const view = await p.evaluate(() => {
      const f = document.querySelector<HTMLIFrameElement>('.inbox-page-pane .pages-frame')!, box = f.getBoundingClientRect();
      const pane = f.closest('.inbox-page-pane__scroll')!.getBoundingClientRect();
      let scale = 1; for (let n: HTMLElement | null = f; n; n = n.parentElement) { const t = getComputedStyle(n).transform; if (t && t !== 'none') scale *= new DOMMatrix(t).a; }
      const foot = document.querySelector<HTMLElement>('.inbox-actions'), bottom = Math.min(pane.bottom, foot && getComputedStyle(foot).position !== 'static' && foot.offsetParent ? foot.getBoundingClientRect().top : innerHeight);
      return { frameTop: box.top, shown: box.width, top: pane.top, bottom, scale };
    });
    const top = view.frameTop + inner.top, bottom = view.frameTop + inner.bottom;
    last = JSON.stringify({ top, bottom, view, inner });
    if (top >= view.top - 1 && bottom <= view.bottom + 1) {
      assert.ok(Math.abs(view.scale - 1) < 0.01, `${name}: the page is scaled ${view.scale}`);
      assert.ok(Math.abs(inner.width - view.shown) <= 20, `${name}: the page lays out at ${inner.width} px, shown at ${view.shown}`);
      return;
    }
    await p.waitForTimeout(80);
  }
  throw Error(`${name}: the step "score" is not in view in the page pane: ${last}`);
}

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const width of [1440, 900, 390]) for (const theme of ['light', 'dark'] as const) {
    bench.resetDisplay({ 'master-board:inbox-view': 'list' });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(({ theme }) => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); } catch {} }, { theme });
    const p = await context.newPage(), errors: string[] = []; p.on('pageerror', e => errors.push(e.message));
    const tag = `${width}-${theme}`;

    // With its course page.
    await open(p, withPage);
    await cardTop(p, `page card ${tag}`);
    if (width >= 1100) await stepInView(p, `page card ${tag}`);
    else {
      assert.equal(await p.locator('.inbox-page-pane').isVisible(), false, `page card ${tag}: the page waits for "See the page"`);
      await p.locator('.inbox-see-page').click();
      await stepInView(p, `page card ${tag} (sheet)`);
    }
    await p.screenshot({ path: join(out, `practice-page-${tag}.png`) });
    if (width < 1100) await p.locator('.inbox-page-pane__close').click();

    // Without a page: its own context, never the agent's last message.
    await open(p, withoutPage);
    await cardTop(p, `no-page card ${tag}`);
    const body = await p.locator('main, body').first().innerText();
    assert.doesNotMatch(body, /calendar export/, `no-page card ${tag}: the agent's chat reply is shown`);
    assert.doesNotMatch(body, /Agent’s last message|Agent's last message/, `no-page card ${tag}: "Agent's last message"`);
    if (width >= 1100) {
      const pane = p.locator('.inbox-page-pane--context');
      assert.equal(await pane.getAttribute('data-side'), 'context', `no-page card ${tag}: the pane shows the card's context`);
      const text = await pane.innerText();
      assert.doesNotMatch(text, /HealthBench · From rubric to score/, `no-page card ${tag}: the course line shows once, above the question`);
      assert.match(await pane.locator('.inbox-side').innerText(), /^Each rubric line has points/, `no-page card ${tag}: the pane starts with the context blocks`);
      assert.match(text, /unsafe lines carry negative points/); assert.match(text, /Line 2, -4: advises waiting/);
      assert.equal(await p.locator('.inbox-document__question .md, .inbox-document__question .qsteps').filter({ hasText: 'unsafe lines carry' }).count(), 0, `no-page card ${tag}: the context is not repeated in the column`);
      const small = await pane.evaluate(node => [...node.querySelectorAll<HTMLElement>('*')].filter(el => el.offsetParent && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim())
        && parseFloat(getComputedStyle(el).fontSize) < 14).map(el => el.className));
      assert.deepEqual(small, [], `no-page card ${tag}: text under 14 px in the pane`);
    } else {
      assert.match(await p.locator('.inbox-document__question').innerText(), /unsafe lines carry negative points/, `no-page card ${tag}: the context stays in the column`);
    }
    await p.screenshot({ path: join(out, `practice-nopage-${tag}.png`) });
    assert.deepEqual(errors, [], `${tag}: page errors`);
    await context.close();
  }
  console.log(`inbox-practice-card: ok · captures in ${out}`);
} finally {
  await browser?.close(); await content.close();
  await bench.stop();
}
