import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { Bench } from '../chat-bench/server';

/*
 * #607: the evening review of his feedback, on the guarded bench with a fake clock. Synthetic pages and words.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/evening-review-607.ts --no-write
 * `--baseline` (on main, before the change): only the « before » captures of Today with the same synthetic feedback.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || home !== process.env.HOME || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const baseline = process.argv.includes('--baseline');
const repo = resolve(import.meta.dirname, '../..');
const shots = resolve(repo, '.local/pr-shots-607', baseline ? 'before' : 'after');
rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });

// The Skills editor role exists when its session file does (server/service.ts). The registry gives /workflows its routine.
const learning = join(homedir(), 'Regie', 'learning'), editorId = randomUUID();
mkdirSync(join(learning, 'editor'), { recursive: true });
writeFileSync(join(learning, 'editor', '.session-id'), editorId + '\n');
const registry = resolve(repo, 'scripts/e2e/fixtures/feedback-review.json');
if (!baseline && existsSync(registry)) { mkdirSync(join(learning, 'workflows'), { recursive: true }); copyFileSync(registry, join(learning, 'workflows', 'feedback-review.json')); }

const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('fb-607-worker', 'Sample course agent', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const service = bench.service;

const html = (title: string) => `<!doctype html><html><body><h1>${title}</h1><p>A KV cache keeps earlier keys and values in memory.</p><p>The harness compacts the context when it grows.</p><figure id="f1"><svg width="200" height="80"><rect width="200" height="80" fill="#c33"/></svg><figcaption>Cache blocks</figcaption></figure></body></html>`;
const publish = (id: string, title: string, purpose: string) => service.pages.publish({ id, title, project: 'master-board', purpose, origin: 'work', reason: purpose === 'teach' ? 'course' : undefined, html: html(title) } as never,
  { provider: 'claude', sessionId: worker.nativeId, path: null });
publish('decision-cache-607', 'Choose a cache size', 'decide');
publish('decision-model-607', 'Choose a local model', 'decide');
publish('course-harness-607', 'How a harness works', 'teach');
const give = (pageId: string, text: string, exact: string | null, reasons: string[] = []) => service.addPageNote(pageId, { requestId: randomUUID(), pageVersion: 1, kind: 'feedback', text, reasons,
  anchor: exact ? { selector: { exact } } : null });
const notes = [
  await give('decision-cache-607', 'long', 'A KV cache keeps earlier keys and values in memory.', ['too-long']),
  await give('decision-model-607', 'long', 'A KV cache keeps earlier keys and values in memory.', ['too-long']),
  await give('course-harness-607', 'trop long', 'A KV cache keeps earlier keys and values in memory.', ['too-long']),
  await give('course-harness-607', 'harnais ?', 'The harness compacts the context when it grows.', ['unclear']),
  await give('decision-model-607', 'harnais ?', 'The harness compacts the context when it grows.', ['unclear']),
  await give('decision-cache-607', 'couleur', null, ['wrong-picture']),
];

let checks = 0;
const check = (ok: unknown, label: string) => { assert.ok(ok, label); checks++; console.error(`pass: ${label}`); };
const errors: string[] = [];
const base = bench.base;
// Paris: 27/11 23:31, then 28/11 08:05, then 28/11 23:31 and 29/11 08:05.
const T = { night1: Date.parse('2026-11-27T22:31:00Z'), morning1: Date.parse('2026-11-28T07:05:00Z'), night2: Date.parse('2026-11-28T22:31:00Z'), morning2: Date.parse('2026-11-29T07:05:00Z') };

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
async function today(name: string, width: number, theme: 'light' | 'dark', locale: 'fr' | 'en' = 'fr') {
  bench.resetDisplay({ 'master-board.theme': theme });
  const context = await browser!.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
  await context.addInitScript(([l, t]) => { try { localStorage.setItem('master-board.locale', l); localStorage.setItem('master-board.theme', t); } catch { /* none */ } }, [locale, theme]);
  const page = await context.newPage();
  page.on('pageerror', err => errors.push(err.message));
  await page.goto(`${base}/`);
  await page.locator('.today-zones__header h1').waitFor({ timeout: 15_000 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, `${name}-${width}-${theme}.png`), fullPage: false });
  return { context, page };
}

try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  if (baseline) {
    for (const [w, theme] of [[1440, 'light'], [390, 'light']] as const) { const { context } = await today('today', w, theme); await context.close(); }
    console.error(`BASELINE captured in ${shots}`);
  } else {
    const { FeedbackReviewRoutine } = await import('../../server/feedback-review');
    let now = T.night1;
    service.feedbackReviews.setClock(() => now);
    const items = (include: string[]) => (service as unknown as { feedbackReviewItems(include: string[]): Promise<never[]> }).feedbackReviewItems(include);
    const routine = (editorReady = true) => new FeedbackReviewRoutine(service.feedbackReviews, { enabled: () => true, editorReady: () => editorReady, items, now: () => now });
    const events = () => service.store.db.prepare("SELECT payload FROM personal_agent_events WHERE role='editor' AND type='feedback-review' ORDER BY rowid").all() as { payload: string }[];

    // 1. The night of 27/11: one event, six items; a second run queues nothing.
    await routine().tick();
    now = T.night1 + 20 * 60_000;
    await routine().tick();
    check(events().length === 1, 'one event for the night');
    const event = JSON.parse(events()[0].payload).payload;
    check(event.items.length === 6 && event.counts.feedback === 6, 'the event carries the six items');
    writeFileSync(join(shots, 'event-example.json'), JSON.stringify(JSON.parse(events()[0].payload), null, 2));

    // 2. The editor (its session, through board_page_notes) settles each one and writes three causes.
    const editor = (input: unknown) => service.agentPageNotes({ provider: 'claude', sessionId: editorId }, input);
    for (const note of notes) await editor({ action: 'settle', noteId: note.id, settle: note.text.includes('harnais')
      ? { outcome: 'no-change', text: 'A ticket defines the word in the glossary.' }
      : note.text === 'couleur' ? { outcome: 'no-change', text: 'One case only.' } : { outcome: 'changed', text: 'Shorter decision cards and pages.', rule: 'ask-owner § 3', file: 'skills/ask-owner/SKILL.md' } });
    await editor({ action: 'review', day: '2026-11-27', causes: [
      { line: 'Cartes et pages trop longues (3 retours) → ask-owner § 3 raccourci après la revue de l’éditeur', outcome: 'skill', link: `${base}/artifacts/decision-cache-607`, noteIds: notes.slice(0, 3).map(n => n.id) },
      { line: 'Mot « harnais » non défini (2 retours) → ticket ouvert pour le définir', outcome: 'ticket', link: `${base}/work`, noteIds: notes.slice(3, 5).map(n => n.id) },
      { line: 'Couleur d’une figure (1 retour) → pas de changement : un seul cas', outcome: 'no-change', link: null, noteIds: [notes[5].id] },
    ] });

    // 3. The morning of 28/11: « Hier soir », three lines, two links, at 1440 and 390, light and dark.
    now = T.morning1;
    for (const [w, theme] of [[1440, 'light'], [390, 'light'], [1440, 'dark']] as const) {
      const { context, page } = await today('hier-soir', w, theme);
      const block = page.locator('.evening-review');
      check(await block.locator('h2').innerText() === 'Hier soir', `${w}-${theme}: the block is titled Hier soir`);
      check(await block.locator('li').count() === 3, `${w}-${theme}: three lines, one per cause`);
      check(await block.locator('a.evening-review__row').count() === 2, `${w}-${theme}: two lines link what changed; « no change » has no link`);
      const box = await block.boundingBox(), header = await page.locator('.today-zones__header h1').boundingBox();
      check(box && header && Math.abs(box.x - header.x) < 2, `${w}-${theme}: one left edge with the title (block ${box?.x}, title ${header?.x})`);
      const small = await block.evaluate(node => [...node.querySelectorAll('*')].filter(el => el.childNodes.length && [...el.childNodes].some(c => c.nodeType === 3 && c.textContent!.trim()) && parseFloat(getComputedStyle(el).fontSize) < 14).length);
      check(small === 0, `${w}-${theme}: no text under 14 px`);
      if (w === 390) { const h = await block.locator('a.evening-review__row').first().boundingBox(); check(h && h.height >= 44, `390: a row is a 44 px target (${h?.height})`); }
      if (w === 1440 && theme === 'light') {
        const y = await page.evaluate(() => scrollY);
        await block.locator('a.evening-review__row').first().click();
        await page.waitForURL(/\/artifacts\/decision-cache-607/, { timeout: 8000 });
        check(true, 'a click opens what changed in the Board');
        check(y === 0, 'nothing scrolled before the click');
      }
      await context.close();
    }

    // 4. The night of 28/11 without the editor: nothing is sent, and the morning says « Pas relu hier soir ».
    await give('course-harness-607', 'exemple ?', 'The harness compacts the context when it grows.', ['unclear']);
    now = T.night2;
    const run = await routine(false).tick();
    check(run?.cause === 'EDITOR_MISSING' && events().length === 1, 'no editor: nothing queued');
    now = T.morning2;
    for (const [w, theme] of [[1440, 'light'], [390, 'light']] as const) {
      const { context, page } = await today('pas-relu', w, theme);
      const text = await page.locator('.evening-review').innerText();
      check(/Pas relu hier soir · 1 retour attend ce soir\./.test(text), `${w}: Today says « Pas relu hier soir » with the item that waits`);
      await context.close();
    }
    check(service.feedbackReviews.today()?.waiting === 1, 'the item waits for the next night');

    // 5. /workflows lists « Revue des retours » with its last run.
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'fr'); } catch { /* none */ } });
    const page = await context.newPage();
    page.on('pageerror', err => errors.push(err.message));
    await page.goto(`${base}/workflows`);
    await page.getByText('Revue des retours').first().waitFor({ timeout: 15_000 });
    await page.screenshot({ path: join(shots, 'workflows-1440-light.png') });
    const list = await service.workflows.list();
    const routineRow = list.routines.find(r => r.id === 'feedback-review');
    check(routineRow?.lastRun?.id === '2026-11-28' && routineRow.lastRun.outcome === 'failed', '/workflows: the routine shows its last run (28/11, failed: no editor)');
    await context.close();
  }
  assert.deepEqual(errors, [], `page errors: ${errors.join('; ')}`);
  console.error(`ALL PASS (${checks} checks). Shots in ${shots}`);
} finally {
  await browser?.close();
  await bench.stop();
}
