import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { PageNote } from '../../shared/page-notes';

/*
 * #491: « Change it now ». Synthetic two-version page. Per run (1440 light, 1440 dark, 900 light):
 * 1. The composer offers Cancel, Save, Change it now, Send now. Change it now makes a thread with change.state requested and the mark « Waiting for the agent ».
 * 2. `working` shows « Agent working on this passage · since HH:MM »; it survives a reload.
 * 3. The agent republishes (version 2) and settles `changed`: the open page says « Page updated », stays on version 1 until he clicks,
 *    then shows version 2 with the changed passage at the same place in the window (no jump); the fold keeps his words and the exact old text.
 * 4. A figure of version 2 works as a passage: the old figure's HTML is kept in the thread.
 * 5. `declined` shows « Not changed: <reason> »; the Library list shows the fixed row.
 *
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/ask-change-491.ts --no-write [-- --shots <dir>] [-- --before]
 * --before only captures the composer (for the base branch).
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const shots = resolve(arg('--shots') ?? join(home, 'ask-change')); mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('ask-change', 'Sample course agent', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const agent = { provider: 'claude' as const, sessionId: worker.nativeId };

const OLD = 'During generation, each layer stores the key and value vectors of every past token so it does not compute them again.';
const style = '<style>body{font:17px/1.6 system-ui;max-width:720px;margin:24px auto;padding:0 16px}figure{margin:24px 0}</style>';
const filler = Array.from({ length: 14 }, (_, i) => `<p>Synthetic filler paragraph ${i + 1} keeps the page long enough to scroll. It has no meaning.</p>`).join('');
const v1 = `<!doctype html><html><head><meta charset="utf-8">${style}</head><body><h1>Sample course step</h1>${filler.slice(0, 600)}<h2 id="q-kv">The cache</h2><p id="para">${OLD}</p>${filler}</body></html>`;
const steps = ['Prompt', 'Tokens', 'Keys', 'Values', 'Cache', 'Next token'].map((label, i) => `<rect x="${10 + i * 52}" y="${70 - i * 8}" width="44" height="${30 + i * 8}" fill="#888"/><text x="${12 + i * 52}" y="118" font-size="11">${label}</text>`).join('');
const v2 = `<!doctype html><html><head><meta charset="utf-8">${style}</head><body><h1>Sample course step</h1>${filler.slice(0, 600)}<h2 id="q-kv">The cache</h2><figure id="fig-steps"><svg viewBox="0 0 330 124" width="330" height="124" role="img" aria-label="Six steps of the cache">${steps}</svg><figcaption>Six steps, one real prompt</figcaption></figure><p id="after">The new figure replaces the paragraph.</p>${filler}</body></html>`;

let n = 0;
const frame = (page: Page) => page.frameLocator('iframe.pages-frame');
const scrolls = (page: Page) => page.evaluate(() => [scrollY, ...[...document.querySelectorAll('.pages,.ndoc-view,.alibrary__reader')].map(node => node.scrollTop)]);
const errors: string[] = [];
let browser: Browser | undefined, checks = 0;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 900]] as const) {
    const name = `${width}-${theme}`, id = `synthetic-change-${++n}`;
    bench.resetDisplay({ 'master-board.theme': theme });
    bench.service.pages.publish({ id, title: 'Sample course step', project: 'master-board', purpose: 'teach', origin: 'work', reason: 'course', html: v1 }, { provider: 'claude', sessionId: worker.nativeId, path: null });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(theme => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:fold:artifacts', 'folded'); } catch { /* frame */ } }, theme);
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/artifacts/${id}`);
    await frame(page).locator('#para').waitFor({ timeout: 15000 }); await page.waitForTimeout(500);
    await frame(page).locator('#para').scrollIntoViewIfNeeded();
    const select = (selector: string) => frame(page).locator(selector).evaluate(node => {
      const range = document.createRange(), text = node.firstChild!;
      range.setStart(text, 0); range.setEnd(text, Math.min(60, text.textContent!.length));
      const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await select('#para'); await page.locator('.note-bar').waitFor();
    await page.locator('.note-bar').getByRole('button', { name: 'Ask' }).click();
    const box = page.locator('.note-card--draft, .note-popover').first(); await box.locator('textarea').waitFor();
    await box.locator('textarea').fill('would have been much better to have a real example here, with a real prompt, in a stepped figure');
    await page.screenshot({ path: join(shots, `composer-${before ? 'before' : 'after'}-${name}.png`) });
    if (before) { await context.close(); continue; }
    const labels = await box.getByRole('button').allInnerTexts();
    assert.deepEqual(labels.map(label => label.trim()).filter(Boolean), ['Cancel', 'Save', 'Change it now', 'Send now'], 'the composer buttons'); checks++;
    await box.getByRole('button', { name: 'Change it now' }).click();
    await page.locator('[data-change="requested"]').first().waitFor();
    const note = bench.service.pageNotes.list(id).find(item => item.change) as PageNote;
    assert.equal(note.change?.state, 'requested'); assert.equal(note.change?.fromVersion, 1); assert.ok(note.change?.oldText?.startsWith('During generation'), 'the old text is kept'); checks += 3;
    assert.equal(await page.locator('[data-change="requested"]').first().innerText(), 'Waiting for the agent'); checks++;
    const chip = frame(page).locator('[data-board-chip]').first();
    await chip.waitFor(); assert.equal(await chip.innerText(), 'Waiting for the agent', 'the chip sits in the page, after the passage'); checks++;
    await chip.scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `mark-waiting-${name}.png`) });
    // 2. Working: the mark survives a reload.
    await bench.service.agentPageNotes(agent, { action: 'working', noteId: note.id });
    await page.reload(); await frame(page).locator('#para').waitFor({ timeout: 15000 });
    const working = page.locator('[data-change="working"]').first(); await working.waitFor({ timeout: 10000 });
    assert.match(await working.innerText(), /^Agent working on this passage · since \d\d:\d\d$/); checks++;
    await frame(page).locator('[data-board-chip]').first().waitFor({ timeout: 10000 });
    assert.match(await frame(page).locator('[data-board-chip]').first().innerText(), /^Agent working · since \d\d:\d\d$/); checks++;
    await frame(page).locator('[data-board-chip]').first().scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `mark-working-${name}.png`) });
    // 3. The agent republishes and settles; the open page says so and does not reload by itself.
    bench.service.pages.publish({ id, title: 'Sample course step', project: 'master-board', purpose: 'teach', origin: 'work', reason: 'course', html: v2 }, { provider: 'claude', sessionId: worker.nativeId, path: null });
    await bench.service.agentPageNotes(agent, { action: 'settle', noteId: note.id, settle: { outcome: 'changed', toVersion: 2, newFigure: { id: 'fig-steps', index: 0, hash: 'x', tag: 'figure', label: 'Six steps, one real prompt' } } });
    const updated = page.locator('[data-change="updated"]').first(); await updated.waitFor({ timeout: 15000 });
    assert.equal((await updated.innerText()).replace(/\s+/g, ' '), 'Page updated Show the new version'); checks++;
    assert.equal(await frame(page).locator('#fig-steps').count(), 0, 'still version 1 until he clicks'); checks++;
    const updatedChip = frame(page).locator('[data-board-chip="' + note.id + '"]');
    await updatedChip.waitFor({ timeout: 10000 }); assert.equal(await updatedChip.innerText(), 'Page updated · Show the new version'); checks++;
    await updatedChip.scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `mark-updated-${name}.png`) });
    const passageTop = await frame(page).locator('#para').evaluate(node => node.getBoundingClientRect().top + node.ownerDocument.defaultView!.scrollY);
    const framesTop = async () => (await page.locator('iframe.pages-frame').boundingBox())!.y;
    const viewport = async (selector: string) => (await frame(page).locator(selector).boundingBox())!.y;
    const was = await viewport('#para');
    await updatedChip.click();
    await frame(page).locator("#fig-steps").waitFor({ timeout: 15000 }); await page.waitForTimeout(2200);
    const now = await viewport('#fig-steps');
    assert.ok(Math.abs(now - was) <= 40, `the changed passage keeps its place in the window (${was} -> ${now})`); checks++;
    void passageTop; void framesTop;
    const doneChip = frame(page).locator('[data-board-chip="' + note.id + '"]');
    assert.match(await doneChip.innerText(), /^Changed on \d\d\/\d\d after your comment$/); checks++;
    await page.screenshot({ path: join(shots, `page-new-version-${name}.png`) });
    // The fold: his words and the exact old text.
    const changed = page.locator('[data-change="changed"] button').first(); await changed.waitFor();
    assert.match(await changed.innerText(), /^Changed on \d\d\/\d\d after your comment$/); checks++;
    await doneChip.click();
    const fold = page.locator('[data-change-fold]'); await fold.waitFor();
    const text = await fold.innerText();
    assert.ok(text.includes('would have been much better') && text.includes(OLD.slice(0, 60)), 'the fold keeps his words and the old text'); checks++;
    await page.screenshot({ path: join(shots, `fold-open-${name}.png`) });
    assert.ok(await frame(page).locator('[data-board-chip]').first().isVisible(), 'the chip stays at the passage with the fold open'); checks++;
    await page.keyboard.press('Escape');
    // 4. A figure works as a passage; the old figure is kept; a decline shows the reason.
    if (theme === 'light' && width === 1440) {
      await frame(page).locator('#fig-steps svg').click({ position: { x: 150, y: 60 } });
      await page.locator('.note-bar').waitFor();
      await page.locator('.note-bar').getByRole('button', { name: 'Ask' }).click();
      const figBox = page.locator('.note-card--draft, .note-popover').first(); await figBox.locator('textarea').fill('Label every step with a number.');
      await figBox.getByRole('button', { name: 'Change it now' }).click();
      await page.waitForTimeout(800);
      const fig = bench.service.pageNotes.list(id).filter(item => item.change).find(item => item.anchor?.figure) as PageNote;
      assert.equal(fig.change?.state, 'requested'); assert.match(fig.change?.oldHtml ?? '', /Six steps|<rect/); checks += 2;
      await bench.service.agentPageNotes(agent, { action: 'settle', noteId: fig.id, settle: { outcome: 'declined', reason: 'No tool to draw numbers on this figure.' } });
      await page.reload(); await frame(page).locator('#fig-steps').waitFor({ timeout: 15000 });
      const declined = page.locator('[data-change="declined"]').first(); await declined.waitFor({ timeout: 10000 });
      assert.equal(await declined.innerText(), 'Not changed: No tool to draw numbers on this figure.'); checks++;
      // The chip sits in the page at the figure he asked on, and the note counts as an open feedback.
      const declinedChip = frame(page).locator('[data-board-chip="' + fig.id + '"]');
      await declinedChip.waitFor({ timeout: 10000 }); assert.equal(await declinedChip.innerText(), 'Not changed: No tool to draw numbers on this figure.'); checks++;
      await declinedChip.scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
      assert.equal(bench.service.pageNotes.feedback({ state: 'open' }).some(item => item.id === fig.id), true, 'a declined change is an open feedback'); checks++;
      await page.screenshot({ path: join(shots, `mark-declined-${name}.png`) });
      await page.goto(`${bench.base}/bibliotheque?view=feedback`); await page.locator('.feedback-log__item').first().waitFor();
      assert.equal(await page.locator('.feedback-log__item[data-state="fixed"]').count(), 1); assert.equal(await page.locator('.feedback-log__item[data-state="open"]').count(), 1); checks += 2;
      await page.screenshot({ path: join(shots, `feedback-list-fixed-${name}.png`) });
    }
    await context.close();
  }
  if (!before) {
    // Observer: the mark shows, no words, no old text.
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const res = await page.goto(`${bench.base}/api/pages/synthetic-change-1/notes?observer=1`);
    const body = await res!.text();
    assert.ok(!body.includes('would have been much better') && !body.includes('During generation'), 'no words for an observer'); checks++;
    await context.close();
  }
  assert.deepEqual(errors, [], 'no page error');
  console.log(`PASS ask-change-491${before ? ' (before captures)' : ''}: ${checks} checks; shots in ${shots}`);
} finally { await browser?.close(); await content.close?.(); await bench.stop(); }
