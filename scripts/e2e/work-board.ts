import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { addDays, parisDayOf } from '../../shared/work-board';
import type { Ticket } from '../../shared/contracts';

// Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-board.ts --no-write [--shots <directory>]
// The launcher supplies an isolated HOME, stub providers and no real jobs or credentials.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the chat-bench launcher.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('work-board-worker', 'Synthetic board worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const service = bench.service;
const today = parisDayOf(new Date()), now = new Date().toISOString();
const ticket: Ticket = { id: 'github:synthetic-work-board', title: 'Synthetic upload', number: 23, externalId: null, body: '', status: 'To do',
  source: 'github', repository: 'example/board', url: null, labels: [], assignees: [], updatedAt: now, threadIds: [], issueState: 'open' };
// Replace the GitHub transport only. The new API, SQLite, projections, notes and Today service stay real.
service.github.get = service.github.forView = async () => ({ project: { title: 'Synthetic board', repository: 'example/board', url: null }, tickets: [ticket],
  statuses: ['To do', 'In progress', 'Done'], fetchedAt: now, stale: false });
const create = (title: string, due: string | null) => service.workBoard.write({ action: 'create', requestId: randomUUID(), title, due, ticket: ticket.id }, service.notes);
const due = create('Check the synthetic upload', today);
const late = create('Call the synthetic agency', addDays(today, -2));
const old = create('Read the old synthetic report', addDays(today, -8));
const drag = create('Move the synthetic sticky', null);
service.notes.create({ requestId: randomUUID(), text: '- [ ] Check the synthetic plan' });
const assignment = service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id,
  eta: new Date(Date.now() + 3_600_000).toISOString(), note: 'The synthetic build is ready for review.' },
  { kind: 'agent', sessionId: worker.id, ref: 'Synthetic native declaration' }, ticket).assignment;
const noEtaTicket = { ...ticket, id: 'github:synthetic-second', number: 34, title: 'Synthetic second result' };
service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: noEtaTicket.id },
  { kind: 'agent', sessionId: `claude:${randomUUID()}`, ref: 'Synthetic native declaration' }, noEtaTicket);
const shotsAt = process.argv.indexOf('--shots');
const shots = resolve(shotsAt >= 0 && process.argv[shotsAt + 1] && !process.argv[shotsAt + 1].startsWith('--') ? process.argv[shotsAt + 1] : '.local/e2e/work-board');
mkdirSync(shots, { recursive: true });
const errors: string[] = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
// The page scrolls inside `.view--scroll`, so a full-page shot first grows the viewport to the content, then restores it.
async function shot(page: Page, name: string) {
  const size = page.viewportSize()!;
  const height = await page.evaluate(() => Math.max(innerHeight, ...[...document.querySelectorAll('.view--scroll, .notes-editor__inner')]
    .map(node => node.scrollHeight + node.getBoundingClientRect().top)));
  await page.setViewportSize({ width: size.width, height: Math.ceil(Math.min(height, 6000)) });
  await page.screenshot({ path: join(shots, name) });
  await page.setViewportSize(size);
}
// The summary line is hidden on a phone since #209: the to-do list itself says the page is ready.
async function settled(page: Page) { await page.locator('.work-page .work-todos').first().waitFor(); }
async function checkLayout(page: Page, root: string) {
  const violations = await page.locator(root).evaluate(node => {
    const text: string[] = [];
    for (const child of node.querySelectorAll('*')) {
      const element = child as HTMLElement;
      if (!element.getClientRects().length || ![...element.childNodes].some(n => n.nodeType === 3 && n.textContent?.trim())) continue;
      if (parseFloat(getComputedStyle(element).fontSize) < 14) text.push(element.className || element.tagName);
    }
    return text;
  });
  assert.deepEqual(violations, [], 'no new text below 14 px');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'the page fits its viewport');
}
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    // Display choices (the to-do layout among them) sync through the server: each combination starts from the defaults.
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/work-board`); await settled(page);
    assert.equal(await page.locator(`[data-request-id="${due.id}"]`).count(), 1);
    const agent = page.locator(`[data-request-id="assignment:${assignment.id}"]`);
    assert.equal(await agent.locator('input[type="checkbox"]').count(), 0);
    assert.ok(!(await agent.innerText()).includes('No ETA given'));
    assert.ok((await page.locator('.work-page').innerText()).includes('No ETA given'));
    await checkLayout(page, '.work-page');
    await shot(page, `list-${theme}-${width}.png`);
    // The to-do layout lives in Work's Display panel (15 Nov 2026 redesign).
    await page.locator('[data-control="display"]:visible').click();
    await page.locator('.wp-display').getByRole('radio', { name: 'Board', exact: true }).click();
    await page.keyboard.press('Escape');
    await page.locator('.work-todo-board').waitFor();
    await page.waitForTimeout(250);
    assert.equal(await agent.getAttribute('draggable'), 'false');
    const sticky = page.locator(`[data-request-id="${drag.id}"]`);
    if (width === 1440) {
      // A real mouse drag, straight across to the Done column at the same height: nothing scrolls between press and drop.
      // (Locator.dragTo scrolls the tall target into view after the press, so the press lands on another sticky.)
      await sticky.scrollIntoViewIfNeeded();
      const from = (await sticky.boundingBox())!, column = (await page.locator('[data-todo-column="done"]').boundingBox())!;
      const y = from.y + 30;
      assert.ok(y > column.y && y < column.y + column.height, 'the Done column is beside the sticky');
      await page.mouse.move(from.x + from.width / 2, y); await page.mouse.down();
      await page.mouse.move(column.x + column.width / 2, y, { steps: 12 }); await page.mouse.up();
    } else {
      // Touch widths have no HTML5 drag: the sticky's own "Move to" menu is the same move, and the keyboard path.
      await sticky.scrollIntoViewIfNeeded();await page.waitForTimeout(250);
      await sticky.getByRole('button', { name: 'Move to', exact: true }).click();
      await page.getByRole('menuitemradio',{name:'Done',exact:true}).waitFor();await page.waitForTimeout(200);
      await page.getByRole('menuitemradio', { name: 'Done', exact: true }).click();
    }
    await page.locator(`[data-todo-column="done"] [data-request-id="${drag.id}"]`).waitFor();
    assert.ok(service.workBoard.list().find(row => row.id === drag.id)!.doneAt);
    await checkLayout(page, '.work-page');
    await shot(page, `sticky-${theme}-${width}.png`);
    // Untick through the same real interface so the next viewport repeats the drag.
    await page.locator(`[data-request-id="${drag.id}"] input[type="checkbox"]`).click();
    await page.locator(`[data-todo-column="todo"] [data-request-id="${drag.id}"]`).waitFor();
    await page.goto(`${bench.base}/`); await page.locator('[data-day-list]').waitFor();
    // #449: Today's one place for to-dos is « Ce qu'il te reste »: late first, due today next, late by 7 days or more last.
    const listed = await page.locator('[data-today-left] [data-request-id]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-request-id')));
    assert.ok(listed.includes(due.id) && listed.includes(late.id) && listed.includes(old.id), 'his to-dos are in « Ce qu\'il te reste »');
    assert.ok(listed.indexOf(late.id) < listed.indexOf(due.id) && listed.indexOf(due.id) < listed.indexOf(old.id), 'late, then today, then late by a week or more');
    // #478 part 2: the second « Today » zone left; each to-do is one row of the day.
    for (const id of [due.id, late.id, old.id]) assert.equal(listed.filter(value => value === id).length, 1, 'each to-do shows once on Today');
    await shot(page, `in-today-${theme}-${width}.png`);
    if (width === 1440) for (const id of [due.id, late.id]) {
      const height = (await page.locator(`[data-today-left] [data-request-id="${id}"]`).boundingBox())!.height;
      assert.ok(height <= 64, `a Today to-do is one title line and one meta line (${height} px)`);
    }
    const note = service.notes.create({ requestId: randomUUID(), text: `Read the synthetic specification ${theme} ${width}\n- [ ] Check the synthetic note plan` });
    await page.goto(`${bench.base}/notes/${note.id}`);
    // Only the "- [ ]" line is a to-do: it shows as one quiet linked line; the plain line is never copied under the editor.
    // Since #174 the linked to-dos sit in one folded line under the note ("1 linked to-do"): open it first.
    await page.locator('.work-note-lines summary').click();
    await page.locator('.work-note-line', { hasText: 'Check the synthetic note plan' }).waitFor();
    assert.equal(await page.locator('.work-note-line', { hasText: 'Read the synthetic specification' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Make a to-do', exact: true }).count(), 0);
    assert.equal(await page.getByText('Select text on the page', { exact: false }).count(), 0, 'no empty comment bar');
    assert.equal(service.notes.snapshot().notes.find(n => n.id === note.id)!.text, note.text, 'making a to-do preserves the note');
    // No comment yet: no margin, and one quiet Comment button still starts the first one (Sol, PR 148).
    const margin = page.locator('.notes-margin');
    const startComment = page.getByRole('button', { name: 'Comment', exact: true });
    assert.equal(await margin.count(), 0, 'no empty comment margin');
    assert.equal(await startComment.isVisible(), true, 'the first comment stays reachable');
    await shot(page, `notes-${theme}-${width}.png`);
    await startComment.click();
    const first = `First synthetic comment ${theme} ${width}`;
    await margin.getByRole('textbox', { name: 'Your comment', exact: true }).fill(first);
    await shot(page, `notes-draft-${theme}-${width}.png`);
    // The note autosaves while the draft is open: the draft stays, and the comment saves on the note's new revision.
    const editor = page.locator('.notes-editor__text');
    const edited = `${note.text} edited`;
    // Since #174 the body reads as text until a line is clicked; the click opens the editing field.
    if (!await editor.isVisible()) await page.locator('.notes-editor__reading .notes-line:not(.notes-line--gap) .notes-line__text').last().click();
    await editor.waitFor();
    // The click places its caret on the next frame; set ours after it.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await editor.evaluate((area: HTMLTextAreaElement) => { area.focus(); area.setSelectionRange(area.value.length, area.value.length); });
    await page.keyboard.type(' edited');
    for (let wait = 0; service.notes.snapshot().notes.find(n => n.id === note.id)!.text !== edited; wait += 1) {
      assert.ok(wait < 100, `the note autosaves (${JSON.stringify(service.notes.snapshot().notes.find(n => n.id === note.id)!.text)})`); await page.waitForTimeout(50);
    }
    await page.locator('.notes-editor__state--saved').waitFor();
    assert.equal(await margin.getByRole('textbox', { name: 'Your comment', exact: true }).inputValue(), first, 'the draft survives the note\'s autosave');
    // Leave the note's editing field first: on a phone, closing it moves the margin, so a press on Save would land elsewhere.
    await page.locator('.notes-editor__date').click();
    await margin.getByRole('button', { name: 'Save', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'Comment thread', exact: true });
    await panel.waitFor();
    await panel.getByRole('button', { name: 'Back to the page', exact: true }).click();
    await panel.waitFor({ state: 'hidden' });
    await margin.locator('[data-thread-card]', { hasText: first }).waitFor();
    // Since #174 the note toolbar keeps its one Comment button; the margin adds no second start button.
    assert.equal(await startComment.count(), 1, 'one Comment button, no second one in the margin');
    await shot(page, `notes-comment-${theme}-${width}.png`);
    // Selecting text in the note opens the shared bar, Comment only, under the selected line. Since #174 the body is
    // selected in its reading view (the editing field opens only on a click), as in scripts/e2e/notes-selection.ts.
    const passage = 'synthetic note plan';
    await page.locator('.notes-editor__date').click();
    const line = page.locator('.notes-line__text', { hasText: passage }).first();
    await line.waitFor();
    await line.evaluate((node, exact) => {
      const content = node.firstChild!, at = content.textContent!.indexOf(exact);
      const range = document.createRange(); range.setStart(content, at); range.setEnd(content, at + exact.length);
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange')); node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    }, passage);
    const bar = page.getByRole('toolbar', { name: 'Note on the selected text', exact: true });
    await bar.waitFor();
    assert.deepEqual(await bar.getByRole('button').allInnerTexts(), ['Comment']);
    const [box, lineBox] = [(await bar.boundingBox())!, (await line.boundingBox())!];
    assert.ok(box.y >= lineBox.y + lineBox.height - 2 && box.y <= lineBox.y + 3 * lineBox.height + 10, `the bar sits under the selected line (${box.y - lineBox.y} px)`);
    assert.ok(box.x >= 0 && box.x + box.width <= width, 'the bar stays in the window');
    await shot(page, `notes-selection-${theme}-${width}.png`);
    await bar.getByRole('button', { name: 'Comment', exact: true }).click();
    const draft = margin.locator('.note-card--draft');
    assert.equal(await draft.locator('.note-card__quote').innerText(), passage);
    const second = `Synthetic comment on a passage ${theme} ${width}`;
    await draft.getByRole('textbox', { name: 'Your comment', exact: true }).fill(second);
    await shot(page, `notes-selection-draft-${theme}-${width}.png`);
    await draft.getByRole('button', { name: 'Save', exact: true }).click();
    await panel.locator('.note-card__quote', { hasText: passage }).waitFor();
    await panel.getByRole('button', { name: 'Back to the page', exact: true }).click();
    await panel.waitFor({ state: 'hidden' });
    // Both are stored on the note, and a reload shows them again.
    const stored = service.notesFor('note', note.id).filter(entry => !entry.replyTo);
    assert.deepEqual(stored.map(entry => [entry.text, entry.anchor?.selector?.exact ?? null]).sort(), [[first, null], [second, passage]].sort());
    await page.reload();
    for (const text of [first, second]) await margin.locator('[data-thread-card]', { hasText: text }).waitFor();
    assert.equal(await startComment.count(), 1, 'still one Comment button after a reload');
    assert.equal(service.notes.snapshot().notes.find(n => n.id === note.id)!.text, edited, 'commenting never changes the note');
    // Private wording is synthetic and never used as an application fixture.
    service.workBoard.write({ action: 'create', requestId: randomUUID(), title: "zephyr synthetic task" }, service.notes);
    await page.goto(`${bench.base}/work-board?observer=1`); await settled(page);
    // No write control for an observer: neither a to-do box (a button since #209) nor a row checkbox. "Show done" is a view filter.
    assert.equal(await page.locator('.work-page input[type="checkbox"]:enabled:not(.wh-toggle input), .work-page button.wl-box:enabled').count(), 0);
    assert.ok(!(await page.locator('.work-page').innerText()).includes("zephyr synthetic task"));
    const refused = await page.request.post(`${bench.base}/api/work-board/todos`, { headers: { origin: bench.base, 'x-master-board-action': 'local' },
      data: { action: 'update', requestId: randomUUID(), id: due.id, expectedRevision: due.revision, state: 'done' } });
    assert.equal(refused.status(), 403);
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log('Work board: List, Sticky drag, Today, Notes and their first comments, observer, light/dark, 1440/390 passed.');
} finally { await browser?.close(); await bench.stop(); }
