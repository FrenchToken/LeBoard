import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium, type Locator } from 'playwright-core';
import { COLUMN_SIZES, CONTENT_MIN, INBOX_QUESTION_W, type FoldableColumn } from '../../src/lib/columns';
import type { MailAccountsView, MailListItem } from '../../shared/mail';
import type { WorkflowGraph } from '../../shared/workflow-graph';

/* Synthetic Board only. Run under the existing process guard:
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/columns.ts --no-write
 * The launcher supplies CHAT_BENCH_CHROMIUM and CHAT_BENCH_DIST.
 */
const testHome = process.env.CHAT_BENCH_HOME;
if (!testHome || process.env.HOME !== testHome || process.env.MASTER_BOARD_DATA_DIR !== testHome || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw new Error('Run columns.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const repo = resolve(import.meta.dirname, '../..');
const { Bench } = await import('../chat-bench/server');
const { startArtifactContent } = await import('../../server/artifact-content');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const chat = bench.chat('columns', 'Synthetic column chat', 4);
await bench.listen(resolve(repo, process.env.CHAT_BENCH_DIST!));
const task = bench.store.createTask('Synthetic column task', 'A sample detail.');
const thread = bench.store.createThread('Synthetic column thread', [task.id], [chat.id]);
const note = bench.service.notes.create({ requestId: randomUUID(), text: 'Synthetic note\nA sample detail.' });
const otherNote = bench.service.notes.create({ requestId: randomUUID(), text: 'Other synthetic note\nA second detail.' });
const question = bench.service.attention.ask({ sessionId: chat.id, parent: chat.nativeId, toolUseId: 'column-question', attribution: 'confirmed-transcript' }, {
  requestId: randomUUID(), document: { schema: 'board.question/1', format: 'open', purpose: 'decision', accepts: { text: true }, title: 'Which sample should stay?', ask: 'Which sample should stay?' },
});
// #425: a closed card. « Closed » opens its first card by itself, as every list tab does, with the list beside it.
const closedAsk = bench.service.attention.ask({ sessionId: chat.id, parent: chat.nativeId, toolUseId: 'column-closed', attribution: 'confirmed-transcript' }, {
  requestId: randomUUID(), document: { schema: 'board.question/1', format: 'open', purpose: 'decision', accepts: { text: true }, title: 'Which closed sample?', ask: 'Which closed sample?' },
});
bench.service.attention.close(closedAsk.id, closedAsk.revision, closedAsk.contentHash);
/*
 * #425: a decision card whose page reflows with its width: a long paragraph above the region « middle ». A narrower page
 * pane wraps it on more lines and pushes the region down; a wider one pulls it up. The list's drag changes that width.
 */
const roomHtml = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
body { margin:0; font:17px/1.5 system-ui, sans-serif; } section { padding:24px 32px; } .region { padding:20px; border:1px solid #999; height:200px; box-sizing:border-box; }
</style></head><body><section><div class="region" id="top" data-mb-step="top"><b data-v="top">A</b></div></section>
<section><p>${'A synthetic sentence that wraps with the width of the pane. '.repeat(140)}</p></section>
<section><div class="region" id="middle" data-mb-step="middle"><b data-v="middle">A</b></div></section><section style="height:2400px"><p>The rest of the page.</p></section>
<script>window.masterBoard = { apply: function (c) { var v = document.querySelector('[data-v="' + c.part + '"]'); if (v) v.textContent = c.option; } };</script></body></html>`;
bench.service.pages.publish({ id: 'column-room', project: 'master-board', purpose: 'decide', origin: 'work', title: 'Synthetic room page', html: roomHtml } as never, { provider: 'claude', sessionId: chat.nativeId, path: null });
const roomPart = (id: string, title: string) => ({ id, title, ask: `${title}?`, step: id, options: [{ id: 'a', label: `${title} A`, preview: { choice: `${id}=a` } }, { id: 'b', label: `${title} B`, preview: { choice: `${id}=b` } }] });
const roomCard = bench.service.attention.ask({ sessionId: chat.id, parent: chat.nativeId, toolUseId: 'column-room', attribution: 'confirmed-transcript' }, {
  requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', accepts: { text: true }, title: 'Synthetic room', ask: 'Choose each region, then send once.',
    comesFrom: 'Goal: a synthetic page.', standsNow: `Mock-up: /artifacts/column-room`, context: [{ type: 'text', md: '[Mock-up](/artifacts/column-room)' }], parts: [roomPart('top', 'Top'), roomPart('middle', 'Middle')] },
});
bench.service.pages.publish({ id: 'column-sample', project: 'master-board', purpose: 'explain', origin: 'work', title: 'Synthetic column page', html: '<!doctype html><html><body><h1>A sample page</h1><p>A simple reader.</p></body></html>' }, { provider: 'claude', sessionId: chat.nativeId, path: null });
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
const errors: string[] = [];
const failures: string[] = [];
/** A column's handle reports this width. */
const waitFor = (page: import('playwright-core').Page, column: FoldableColumn, width: number) =>
  page.waitForFunction(({ column, width }) => Number(document.querySelector(`[data-resize-column="${column}"]`)?.getAttribute('aria-valuenow')) === width, { column, width }, { timeout: 10_000 });

const graph: WorkflowGraph = { observedAt: new Date().toISOString(), workflows: [], steps: [], stores: [], edges: [], links: [], blocked: [], coverage: ['Synthetic graph only.'], registryErrors: [], data: {} };
const accounts: MailAccountsView = { accounts: [{ id: 'sample', provider: 'gmail', email: 'sample@example.test', state: 'ready', syncedAt: null, pending: 0, filter: 'none', capped: false }], connect: { state: 'idle' }, vip: [], style: '', reusable: [] };
const mail: MailListItem = { id: 'sample-mail', account: 'sample', receivedAt: 1_800_000_000, important: false, unread: false, from: 'Sample sender', address: 'sender@example.test', to: 'sample@example.test', subject: 'A sample message', snippet: 'Synthetic text.', verifiedDomain: null, summary: null, rank: null, needsReply: false, deadline: null, filterFailed: false, openUrl: null };

/*
 * #425: the Agents rail (#230) and the Inbox list beside a card (#179) left their ColumnLayout on purpose: no fold
 * button any more (the fold moved to the Card/List switch and a fixed rail). Their drag handle is back: `resizeOnly`
 * runs the same drag, reload, keyboard and reset checks on the page's own column, without the fold button. It keeps the
 * checks that still apply: the room left beside the column at its maximum, and the rail's own fold (« Hide the team »).
 * `/agents` (the team home) has no rail.
 */
type ResizeOnly = {
  side: string; open?: string;
  /** What the rest of the grid keeps at its maximum: the conversation, or the question and its page. */
  rest: { selector: string; min: number };
  /** The rail's own fold (« Hide the team »): the 64 px band, no handle, then the remembered width. */
  collapse?: string;
  /** The Inbox tabs: list → Mail, Done, Activity and back, without reload, with no page error (Sol's block on PR 436). */
  tabs?: boolean;
  /** The address the tab opens by itself. */
  opens?: string;
};
const inboxRest = { selector: '.inbox-card-pane', min: INBOX_QUESTION_W + CONTENT_MIN };
const allPages: { column: FoldableColumn; path: string; right?: boolean; resizeOnly?: ResizeOnly }[] = [
  { column: 'library', path: '/artifacts/column-sample' },
  { column: 'agents', path: `/agents/${encodeURIComponent(chat.id)}`, resizeOnly: { side: 'aside.agents-team-rail', rest: { selector: '.agents-conversation-pane', min: CONTENT_MIN }, collapse: '.team-rail .rail-collapse' } },
  // #425: the Agents map (#230) has no side column any more (no ColumnLayout in AgentsMap): flagged on #425, not restored here.
  { column: 'notes', path: `/notes/${note.id}` },
  { column: 'learn', path: '/learn' },
  { column: 'learn', path: '/apprendre/savoir' },
  { column: 'learn', path: '/apprendre/progres' },
  { column: 'calendar', path: '/calendrier' },
  { column: 'tickets', path: `/tickets/${encodeURIComponent(task.id)}` },
  { column: 'inbox', path: `/inbox/${question.id}`, resizeOnly: { side: '.inbox-workspace__body > .inbox', open: '.inbox-list-toggle', rest: inboxRest, tabs: true } },
  // Sol's note on PR 436: with a closed card, « Closed » opens it by itself and shows the list beside it, so it has the handle.
  { column: 'inbox', path: '/inbox?tab=closed', resizeOnly: { side: '.inbox-workspace__body > .inbox', open: '.inbox-list-toggle', rest: inboxRest, opens: `/inbox/${closedAsk.id}` } },
  { column: 'threads', path: '/fils' },
  { column: 'threads', path: `/fils/${thread.thread.id}` },
  { column: 'workflows', path: '/workflows?tab=map', right: true },
  { column: 'mail', path: '/inbox?tab=mail' },
];
// `--only artifacts` runs one column while debugging (the bench passes no outside environment).
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const pages = allPages.filter(page => !only || page.column === only);

try {
  for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, colorScheme: theme });
    // Init scripts also run in sandboxed page frames, which have no storage.
    await context.addInitScript(() => { if (window !== window.top) return; try { localStorage.setItem('master-board.locale', 'en'); } catch { /* Sandboxed frame. */ } });
    await context.route('**/api/workflow-graph*', route => route.fulfill({ json: graph }));
    await context.route('**/api/mail/**', route => {
      const path = new URL(route.request().url()).pathname;
      const json = path.endsWith('/accounts') ? accounts : path.endsWith('/list') ? { messages: [mail] }
        : path.endsWith('/message') ? { id: mail.id, text: 'Synthetic message.', html: null, draft: null }
        : { ready: true, accounts: 1, total: 1, importantUnread: 0 };
      return route.fulfill({ json });
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(`${theme}: ${error.message}`));
    page.on('console', message => { if (message.type() === 'error') errors.push(`${theme}: ${message.text()}`); });
    let step = '';
    const waitWidth = async (column: FoldableColumn, width: number) => {
      step = `${column} width ${width}, line ${new Error().stack?.split('\n')[2]?.match(/:(\d+):\d+\)?$/)?.[1]}`;
      try {
        await page.waitForFunction(({ column, width }) => Number(document.querySelector(`[data-resize-column="${column}"]`)?.getAttribute('aria-valuenow')) === width, { column, width }, { timeout: 10_000 });
      } catch (error) {
        const seen = await page.evaluate(column => ({ now: document.querySelector(`[data-resize-column="${column}"]`)?.getAttribute('aria-valuenow') ?? 'no handle', saved: localStorage.getItem(`master-board:width:${column}`), folded: localStorage.getItem(`master-board:fold:${column}`), url: location.pathname }), column);
        throw new Error(`${String(error).split('\n')[0]} Seen: ${JSON.stringify(seen)}`);
      }
    };
    const drag = async (handle: Locator, delta: number) => {
      const box = await handle.boundingBox();
      assert.ok(box, 'The separator has a hit target.');
      // Press near the bottom of the handle: beside a page frame (another process), Chrome can
      // route a press by a stale frame position. Below the frame it reaches the handle.
      const at = { x: box.x + box.width / 2, y: box.y + box.height - 24 };
      // The press must land on the handle itself, not on something drawn over it.
      const hit = await page.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); return e?.getAttribute('role') === 'separator' ? 'separator' : `${e?.tagName}.${e?.className}`; }, at);
      assert.equal(hit, 'separator', `The handle is under the pointer at ${at.x},${at.y}`);
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x + delta, at.y, { steps: 8 });
      await page.mouse.up();
    };
    for (const scene of pages) {
      const { column, path, right } = scene;
      try {
        await page.goto(bench.base + path);
        if (scene.resizeOnly) {
          const { side: sideSelector, open, rest, collapse, tabs, opens } = scene.resizeOnly;
          // The column shows beside the page: for the Inbox, the list beside the card (« List » in the card's top row).
          const showSide = async () => {
            for (let tries = 0; tries < 3 && open && !(await page.locator(`[data-resize-column="${column}"]`).count()); tries++) { await page.locator(open).first().click(); await page.waitForTimeout(600); }
          };
          await page.locator('.sidebar').waitFor(); await page.waitForTimeout(600);
          await showSide();
          if (opens) await page.waitForURL(url => decodeURIComponent(url.pathname) === opens, { timeout: 10_000 });
          const side = page.locator(sideSelector);
          await side.waitFor({ state: 'visible', timeout: 10_000 });
          const handle = page.locator(`[data-resize-column="${column}"]`);
          await handle.dblclick();
          await waitWidth(column, COLUMN_SIZES[column].default);
          // Nothing shows at rest: the handle's line is transparent until hover or focus.
          await page.mouse.move(2, 2); await handle.evaluate(element => (element as HTMLElement).blur());
          assert.equal(await handle.evaluate(element => getComputedStyle(element, '::after').backgroundColor), 'rgba(0, 0, 0, 0)', `${path}: no chrome at rest`);
          assert.equal(await handle.evaluate(element => getComputedStyle(element).cursor), 'col-resize');
          const before = Number(await handle.getAttribute('aria-valuenow'));
          await drag(handle, 48);
          await waitWidth(column, before + 48);
          assert.ok(Math.abs((await side.boundingBox())!.width - (before + 48)) <= 1, `${path}: actual width matches ARIA`);
          await page.reload();
          await page.locator('.sidebar').waitFor(); await page.waitForTimeout(600);
          await showSide();
          await waitWidth(column, before + 48);
          assert.ok(Math.abs((await side.boundingBox())!.width - (before + 48)) <= 1, `${path}: width remembered`);
          if (collapse) {
            await page.locator(collapse).click();
            await page.locator('.team-rail.is-collapsed').waitFor();
            await page.waitForFunction(selector => Math.abs(document.querySelector(selector)!.getBoundingClientRect().width - 64) <= 1, sideSelector, { timeout: 5_000 });
            assert.equal(await handle.isVisible(), false, `${path}: no handle on the folded rail`);
            await page.locator(collapse).click();
            await page.locator('.team-rail:not(.is-collapsed)').waitFor();
            await page.waitForFunction(({ selector, width }) => Math.abs(document.querySelector(selector)!.getBoundingClientRect().width - width) <= 1, { selector: sideSelector, width: before + 48 }, { timeout: 5_000 });
            assert.equal(await handle.isVisible(), true, `${path}: the handle is back with the rail`);
          }
          await handle.focus();
          await handle.press('ArrowRight');
          await waitWidth(column, before + 64);
          await handle.press('ArrowLeft');
          await waitWidth(column, before + 48);
          await handle.press('Home');
          await waitWidth(column, COLUMN_SIZES[column].min);
          await handle.press('End');
          await waitWidth(column, Number(await handle.getAttribute('aria-valuemax')));
          const restWidth = (await page.locator(rest.selector).first().boundingBox())!.width;
          assert.ok(restWidth >= rest.min - 1, `${path}: at its maximum the column leaves ${Math.round(restWidth)} px, under ${rest.min}`);
          await handle.dblclick();
          await waitWidth(column, COLUMN_SIZES[column].default);
          assert.ok(Math.abs((await side.boundingBox())!.width - COLUMN_SIZES[column].default) <= 1, `${path}: double-click resets`);
          if (tabs) {
            // Sol's block on PR 436: the list's hook ran after the tab returns, so a tab change crashed the Inbox.
            const seen = errors.length;
            const tab = (selector: string, view: string) => async () => { await page.locator(selector).first().click(); await page.locator(`.inbox-workspace[data-view="${view}"]`).waitFor({ timeout: 10_000 }); };
            const owe = async () => { await page.locator('.inbox-toolbar__tabs .inbox-tab').first().click(); await handle.waitFor({ timeout: 10_000 }); };
            for (const go of [tab('.inbox-toolbar__tabs [data-tab="mail"]', 'mail'), owe, tab('.inbox-toolbar__tabs [data-tab="done"]', 'done'), owe,
              tab('.inbox-focus a:has-text("Activity"), .inbox-focus button:has-text("Activity")', 'activity'), owe]) {
              await go();
              await page.waitForTimeout(300);
              assert.deepEqual(errors.slice(seen), [], `${path}: a tab change raised a page error`);
            }
          }
          console.error(`pass ${theme} ${path}: drag, reload, ${collapse ? 'fold, ' : ''}keyboard, room, reset${tabs ? ', tabs' : ''} (resize only)`);
          continue;
        }
        const frame = page.locator(`[data-column-layout="${column}"]`);
        const button = frame.locator(`[data-fold-column="${column}"]`);
        await button.waitFor();
        if (await button.getAttribute('aria-expanded') === 'false') await button.click();
        const side = frame.locator(':scope > .column-side');
        await side.waitFor({ state: 'visible', timeout: 10_000 });
        const handle = frame.locator(`[data-resize-column="${column}"]`);
        await handle.dblclick();
        await waitWidth(column, COLUMN_SIZES[column].default);
        const controlBox = await button.boundingBox();
        assert.ok(controlBox && controlBox.width >= 28 && controlBox.height >= 28);
        await button.click();
        await side.waitFor({ state: 'hidden', timeout: 10_000 });
        assert.equal(await handle.count(), 0);
        assert.equal(await button.isVisible(), true);
        await button.click();
        await side.waitFor({ state: 'visible', timeout: 10_000 });
        const before = Number(await handle.getAttribute('aria-valuenow'));
        await drag(handle, right ? -48 : 48);
        await waitWidth(column, before + 48);
        assert.ok(Math.abs((await side.boundingBox())!.width - (before + 48)) <= 1, `${path}: actual width matches ARIA`);
        await page.reload();
        await waitWidth(column, before + 48);
        assert.ok(Math.abs((await side.boundingBox())!.width - (before + 48)) <= 1);
        await handle.focus();
        await handle.press('ArrowRight');
        await waitWidth(column, right ? before + 32 : before + 64);
        await handle.press('ArrowLeft');
        await waitWidth(column, before + 48);
        await handle.press('Home');
        await waitWidth(column, COLUMN_SIZES[column].min);
        await handle.press('End');
        const max = Number(await handle.getAttribute('aria-valuemax'));
        await waitWidth(column, max);
        await drag(handle, (right ? -1 : 1) * (COLUMN_SIZES[column].min - 60 - max));
        await side.waitFor({ state: 'hidden', timeout: 10_000 });
        await button.click();
        await waitWidth(column, max);
        await handle.dblclick();
        await waitWidth(column, COLUMN_SIZES[column].default);
        const bounds = await frame.boundingBox();
        assert.ok(bounds && bounds.width - (await side.boundingBox())!.width >= CONTENT_MIN);
        await page.setViewportSize({ width: 1024, height: 900 });
        if (column !== 'inbox') {
          await page.waitForFunction(({ column, min }) => {
            const root = document.querySelector(`[data-column-layout="${column}"]`);
            return root && root.querySelector('.column-content')!.getBoundingClientRect().width >= min;
          }, { column, min: CONTENT_MIN });
        }
        if (column === 'learn') {
          assert.equal(await page.locator('.ap__bar').evaluate(element => element.scrollWidth <= element.clientWidth + 1), true, 'Learn tabs stay within the header');
        }
        await page.setViewportSize({ width: 1600, height: 1000 });
        await waitWidth(column, COLUMN_SIZES[column].default);
        console.error(`pass ${theme} ${path}: fold, drag, reload, keyboard, reset, resize`);
      } catch (error) {
        const seen = await page.evaluate(column => ({ now: document.querySelector(`[data-resize-column="${column}"]`)?.getAttribute('aria-valuenow') ?? 'no handle', saved: localStorage.getItem(`master-board:width:${column}`), folded: localStorage.getItem(`master-board:fold:${column}`), resizing: document.documentElement.classList.contains('is-column-resizing'), at: location.pathname + location.search }), column).catch(() => null);
        failures.push(`${theme} ${path} (${step}): ${String(error).split('\n')[0]} Seen: ${JSON.stringify(seen)}`);
      }
    }

    // The screenshot's path: search remains present while the reader is open.
    await page.goto(`${bench.base}/bibliotheque`);
    await page.locator('.alibrary__top input').fill('Synthetic column page');
    await page.locator('.alibrary__rows .alibrary__title').first().click();
    const artifactFold = page.locator('[data-fold-column="library"]');
    await artifactFold.click();
    await artifactFold.click();
    assert.equal(await page.locator('.alibrary__top input').inputValue(), 'Synthetic column page');
    await page.locator('.alibrary__top input').fill('No matching synthetic page');
    await artifactFold.click();
    await artifactFold.click();
    assert.equal(await page.locator('.alibrary__top input').inputValue(), 'No matching synthetic page');

    // Both shortcuts, width persistence across tabs, and mobile without handles.
    await page.goto(`${bench.base}/notes/${note.id}`);
    const sidebar = page.locator('[data-resize-column="sidebar"]');
    await sidebar.dblclick();
    await drag(sidebar, 48);
    await waitWidth('sidebar', COLUMN_SIZES.sidebar.default + 48);
    await page.reload();
    await waitWidth('sidebar', COLUMN_SIZES.sidebar.default + 48);
    await drag(sidebar, COLUMN_SIZES.sidebar.min - 60 - COLUMN_SIZES.sidebar.default - 48);
    assert.equal(await page.locator('[data-fold-column="sidebar"]').getAttribute('aria-expanded'), 'false');
    await page.locator('[data-fold-column="sidebar"]').click();
    await waitWidth('sidebar', COLUMN_SIZES.sidebar.default + 48);
    const peer = await context.newPage();
    await peer.goto(`${bench.base}/notes/${note.id}`);
    await peer.locator('[data-resize-column="notes"]').focus();
    await peer.locator('[data-resize-column="notes"]').press('ArrowRight');
    await waitWidth('notes', COLUMN_SIZES.notes.default + 16);
    // Sol's case: a fold from another tab leaves the cursor in the note being typed.
    await page.locator('.notes-editor__reading').press('Enter');
    await page.locator('.notes-editor__text').focus();
    await peer.locator('[data-fold-column="notes"]').click();
    await page.waitForFunction(() => document.querySelector('[data-column-layout="notes"]')?.getAttribute('data-column-folded') === 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('notes-editor__text')), true, 'A fold from another tab keeps the note editor focused');
    await peer.close();
    await page.keyboard.press('Control+Shift+Y');
    await page.locator('[data-resize-column="notes"]').waitFor();
    await page.keyboard.press('Control+b');
    assert.equal(await page.locator('[data-fold-column="sidebar"]').getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('Control+b');
    await page.locator('body').click({ position: { x: 2, y: 2 } });
    await page.keyboard.press('[');
    assert.equal(await page.locator('[data-fold-column="sidebar"]').getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('[');
    await page.keyboard.press("Metzorbax+quoklax");
    assert.equal(await page.locator('[data-fold-column="sidebar"]').getAttribute('aria-expanded'), 'false');
    await page.keyboard.press("Metzorbax+quoklax");
    await page.keyboard.press('Meta+Shift+y');
    assert.equal(await page.locator('[data-fold-column="notes"]').getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('Meta+Shift+y');
    await page.setViewportSize({ width: 860, height: 900 });
    for (const scene of pages) {
      await page.goto(bench.base + scene.path);
      assert.equal(await page.locator('.column-resize:visible').count(), 0, `${scene.path}: no handles at 860`);
    }
    await context.close();
  }
  // Sol's case (PR 58): 1280px with the assistant open leaves no room beside the page.
  // The list must stay reachable: its button opens it over the page.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addInitScript(() => { if (window !== window.top) return; try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board:companion', JSON.stringify({ open: true })); } catch { /* Sandboxed frame. */ } });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(`drawer: ${error.message}`));
    page.on('console', message => { if (message.type() === 'error') errors.push(`drawer: ${message.text()}`); });
    try {
      await page.goto(`${bench.base}/notes/${note.id}`);
      await page.locator('aside.cdock').waitFor();
      const layout = page.locator('[data-column-layout="notes"]');
      await page.waitForFunction(() => document.querySelector('[data-column-layout="notes"]')?.getAttribute('data-column-folded') === 'true');
      const button = layout.locator('[data-fold-column="notes"]');
      assert.equal(await button.isDisabled(), false, 'The list button stays usable without room');
      const drawer = layout.locator(':scope > .column-side.is-drawer');
      await button.click();
      await drawer.waitFor();
      await drawer.getByText('Other synthetic note').first().click();
      await page.waitForURL(`**/notes/${otherNote.id}`);
      await drawer.waitFor({ state: 'detached' });
      await button.click();
      await drawer.waitFor();
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'detached' });
      await button.click();
      await drawer.waitFor();
      await page.mouse.click(1000, 450);
      await drawer.waitFor({ state: 'detached' });
      // A fold saved on a wider window: one click still opens the drawer.
      await page.evaluate(() => localStorage.setItem('master-board:fold:notes', 'folded'));
      await page.reload();
      await page.waitForFunction(() => document.querySelector('[data-column-layout="notes"]')?.getAttribute('data-column-folded') === 'true');
      await button.click();
      await drawer.waitFor();
      // Sol's case: Calendar at 1280px with the assistant. One control opens the calendars: the column's button.
      await page.goto(`${bench.base}/calendrier`);
      const calendar = page.locator('[data-column-layout="calendar"]');
      await page.waitForFunction(() => document.querySelector('[data-column-layout="calendar"]')?.getAttribute('data-column-folded') === 'true');
      assert.equal(await page.locator('.cal__filters').isVisible(), false, 'No second calendars button on a wide screen');
      await calendar.locator('[data-fold-column="calendar"]').click();
      await calendar.locator(':scope > .column-side.is-drawer .cal__side').waitFor();
      await page.keyboard.press('Escape');
      await calendar.locator(':scope > .column-side.is-drawer').waitFor({ state: 'detached' });
      // Sol's case: a press on the reader's page frame beside the drawer closes it.
      await page.goto(`${bench.base}/artifacts/column-sample`);
      const artifacts = page.locator('[data-column-layout="library"]');
      await page.waitForFunction(() => document.querySelector('[data-column-layout="library"]')?.getAttribute('data-column-folded') === 'true');
      await page.locator('.aframe__frame, .pages-frame').first().waitFor();
      const artifactDrawer = artifacts.locator(':scope > .column-side.is-drawer');
      await artifacts.locator('[data-fold-column="library"]').click();
      await artifactDrawer.waitFor();
      const frameBox = (await page.locator('.aframe__frame, .pages-frame').first().boundingBox())!;
      await page.mouse.click(frameBox.x + frameBox.width - 40, frameBox.y + frameBox.height / 2);
      await artifactDrawer.waitFor({ state: 'detached' });
      console.error('pass drawer: 1280px with the assistant, the notes list opens over the page');
    } catch (error) { failures.push(`drawer: ${String(error).split('\n')[0]}`); }
    await context.close();
  }
  /*
   * #425, Sol's second read of PR 436: the agent's name stays readable at every rail width the handle allows, with the
   * status « Waiting for you » and cards in the bar. 1440 px: the rail from 300 to 520 px, then a reload at 380 px.
   */
  for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
    await context.addInitScript(() => { if (window !== window.top) return; try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('agents-rail', 'open'); } catch { /* Sandboxed frame. */ } });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(`bar ${theme}: ${error.message}`));
    page.on('console', message => { if (message.type() === 'error') errors.push(`bar ${theme}: ${message.text()}`); });
    let maxFit = 0;
    const readable = async (name: string) => {
      await page.waitForTimeout(250);
      const seen = await page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>('.agent-bar')!, title = bar.querySelector<HTMLElement>('.agent-bar__name')!;
        return { rail: Math.round(document.querySelector('aside.agents-team-rail')!.getBoundingClientRect().width), name: title.clientWidth, full: title.scrollWidth,
          overflow: bar.scrollWidth - bar.clientWidth, status: bar.querySelector('.team-status')?.textContent ?? '', cards: !!bar.querySelector('.agent-bar__cards'), fit: Number(bar.dataset.fit ?? 0),
          // What he reads: the status words and « N cards » stay on screen (a 1 px clip is not shown).
          statusShown: (bar.querySelector('.team-status__words')?.getBoundingClientRect().width ?? 0) > 2,
          cardsShown: (bar.querySelector('.agent-bar__cards-word')?.getBoundingClientRect().width ?? 0) > 2 };
      });
      assert.ok(seen.status.includes('Waiting for you') && seen.cards, `${name}: the fixture shows « Waiting for you » and cards (${JSON.stringify(seen)})`);
      assert.ok(seen.name > 0 && seen.full <= seen.name + 1, `${name}: the agent's name is cut (${JSON.stringify(seen)})`);
      assert.ok(seen.overflow <= 1, `${name}: the bar overflows (${JSON.stringify(seen)})`);
      assert.ok(seen.cardsShown, `${name}: the cards are a bare number (${JSON.stringify(seen)})`);
      assert.ok(seen.statusShown, `${name}: the status words are hidden (${JSON.stringify(seen)})`);
      maxFit = Math.max(maxFit, seen.fit);
      return seen;
    };
    try {
      await page.goto(`${bench.base}/agents/${encodeURIComponent(chat.id)}`);
      const handle = page.locator('[data-resize-column="agents"]');
      await handle.waitFor(); await page.locator('.agent-bar__name').waitFor(); await page.waitForTimeout(600);
      await handle.dblclick(); await waitFor(page, 'agents', 300);
      const first = await readable(`bar ${theme} rail 300`);
      console.error(`pass bar ${theme} rail 300: name ${first.name}/${first.full} px, step ${first.fit}`);
      // The drag, 40 px at a time, up to the maximum (520 px at 1440).
      for (let width = 300; width < 520; width += 40) {
        const box = (await handle.boundingBox())!, at = { x: box.x + box.width / 2, y: box.y + box.height - 24 };
        await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + 40, at.y, { steps: 4 }); await page.mouse.up();
        const next = Math.min(520, width + 40);
        await waitFor(page, 'agents', next);
        const seen = await readable(`bar ${theme} rail ${next}`);
        console.error(`pass bar ${theme} rail ${seen.rail}: name ${seen.name}/${seen.full} px, step ${seen.fit}`);
      }
      await handle.focus(); await page.keyboard.press('Home');
      for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowRight');
      await waitFor(page, 'agents', 384);
      await page.reload();
      await handle.waitFor(); await page.locator('.agent-bar__name').waitFor(); await page.waitForTimeout(800);
      const seen = await readable(`bar ${theme} reload at 384`);
      console.error(`pass bar ${theme} reload, rail ${seen.rail}: name ${seen.name}/${seen.full} px, step ${seen.fit}`);
      await handle.dblclick();
      await readable(`bar ${theme} back at 300`);
      // With « Waiting for you », the cards and « Open in », the full row needs more than 888 px: a 2,000 px window gives it
      // back, and the bar returns to its full form.
      await page.setViewportSize({ width: 2000, height: 900 });
      assert.ok(maxFit >= 2, `bar ${theme}: the bench reached the two-row form (step ${maxFit})`);
      await page.waitForFunction(() => !document.querySelector('.agent-bar')?.hasAttribute('data-fit'), undefined, { timeout: 5_000 });
      const wide = await readable(`bar ${theme} 2000`);
      assert.ok(wide.status.includes('Waiting for you'), `bar ${theme}: the full form shows the status words`);
      await page.setViewportSize({ width: 1440, height: 900 });
      await readable(`bar ${theme} 1440 again`);
      console.error(`pass bar ${theme}: full form at 2000, steps again at 1440`);
    } catch (error) { failures.push(`bar ${theme}: ${String(error).split('\n')[0]}`); }
    await context.close();
  }

  /*
   * #425, Sol's block 3 on PR 436: the list's maximum keeps the page pane readable. Beside a card the list leaves the
   * question column (INBOX_QUESTION_W) and CONTENT_MIN for the page, at 1440 and 2000, the assistant closed and open.
   * With no room to grow, the list stays at its minimum and shows no handle. Opening the assistant, closing it and a
   * window resize clamp the list at once; the saved width comes back when the room does. After a drag, the step he is on
   * is in the middle of the page pane again.
   */
  for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, colorScheme: theme });
    await context.addInitScript(() => { if (window !== window.top) return; try { localStorage.setItem('master-board.locale', 'en'); localStorage.removeItem('master-board:width:inbox');
      // Sol's case: the assistant dragged to its 320 px minimum (its default is half of the page).
      localStorage.setItem('master-board:companion', JSON.stringify({ open: false, panelWidth: 320 })); } catch { /* Sandboxed frame. */ } });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(`room ${theme}: ${error.message}`));
    page.on('console', message => { if (message.type() === 'error') errors.push(`room ${theme}: ${message.text()}`); });
    const label = (width: number, assistant: boolean) => `room ${theme} ${width}${assistant ? ' + assistant' : ''}`;
    const measure = () => page.evaluate(() => {
      // No named helper inside: the test runner's transform would add a `__name` call the page does not have.
      const body = document.querySelector<HTMLElement>('.inbox-workspace__body.is-docked'), style = body && getComputedStyle(body);
      const handle = document.querySelector('[data-resize-column="inbox"]');
      return {
        available: body ? Math.floor(body.clientWidth - (parseFloat(style!.paddingLeft) || 0) - (parseFloat(style!.paddingRight) || 0) - (parseFloat(style!.columnGap) || 0)) : 0,
        list: Math.round(document.querySelector('.inbox-workspace__body > .inbox')?.getBoundingClientRect().width ?? 0),
        pane: Math.round(document.querySelector('.inbox-document > .inbox-page-pane')?.getBoundingClientRect().width ?? 0),
        handle: handle ? { now: Number(handle.getAttribute('aria-valuenow')), max: Number(handle.getAttribute('aria-valuemax')) } : null,
      };
    });
    const assistant = async (open: boolean) => {
      if ((await page.locator('aside.cdock').count() > 0) !== open) await page.locator('[aria-keyshortcuts="\\\\"]').first().click();
      await page.locator('aside.cdock').waitFor({ state: open ? 'visible' : 'detached', timeout: 10_000 });
    };
    /** The list at its maximum leaves the page pane at least CONTENT_MIN; with no room it stays at its minimum, no handle. */
    const roomy = async (name: string, saved: number | null = null) => {
      await page.waitForTimeout(300);
      let seen = await measure();
      const largest = Math.min(COLUMN_SIZES.inbox.max, seen.available - INBOX_QUESTION_W - CONTENT_MIN);
      // `saved`: no key press, the list shows the saved width clamped by the room; else End takes it to its maximum.
      const expected = saved === null ? largest : Math.min(saved, largest);
      if (largest > COLUMN_SIZES.inbox.min && saved !== null) {
        await page.waitForFunction(width => Math.round(document.querySelector('.inbox-workspace__body > .inbox')?.getBoundingClientRect().width ?? 0) === width, expected, { timeout: 5_000 });
        seen = await measure();
      } else if (largest > COLUMN_SIZES.inbox.min) {
        await page.locator('[data-resize-column="inbox"]').focus();
        await page.keyboard.press('End');
        await page.waitForFunction(width => Number(document.querySelector('[data-resize-column="inbox"]')?.getAttribute('aria-valuenow')) === width, expected, { timeout: 5_000 });
        await page.waitForTimeout(200);
        seen = await measure();
        assert.ok(Math.abs(seen.list - expected) <= 1, `${name}: the list at its maximum is ${seen.list} px, expected ${expected} (${JSON.stringify(seen)})`);
      } else {
        await page.waitForFunction(min => Math.round(document.querySelector('.inbox-workspace__body > .inbox')?.getBoundingClientRect().width ?? 0) === min, COLUMN_SIZES.inbox.min, { timeout: 5_000 });
        seen = await measure();
        assert.equal(seen.handle, null, `${name}: no room to grow, so no handle (${JSON.stringify(seen)})`);
      }
      // The page pane keeps CONTENT_MIN whenever the list can give it (the list never goes under its minimum).
      assert.ok(seen.pane >= Math.min(CONTENT_MIN, seen.available - COLUMN_SIZES.inbox.min - INBOX_QUESTION_W) - 1, `${name}: the page pane is ${seen.pane} px (${JSON.stringify(seen)})`);
      console.error(`pass ${name}: available ${seen.available}, list ${seen.list}, page pane ${seen.pane}, handle ${seen.handle ? `max ${seen.handle.max}` : 'none'}`);
      return seen;
    };
    try {
      await page.goto(`${bench.base}/inbox/${roomCard.id}`);
      await page.locator('.inbox-document .inbox-page-pane .pages-frame').waitFor({ timeout: 15_000 });
      // The List / Card choice is a display preference kept by the Board, not this browser: open the list beside the card.
      for (let tries = 0; tries < 3 && !(await page.locator('.inbox-workspace__body.is-docked').count()); tries++) { await page.locator('.inbox-list-toggle').first().click(); await page.waitForTimeout(600); }
      await page.locator('.inbox-workspace__body.is-docked').waitFor({ timeout: 10_000 });
      await page.waitForTimeout(600);
      for (const width of [1440, 2000]) {
        await page.setViewportSize({ width, height: 950 });
        await assistant(false);
        const wide = await roomy(label(width, false));
        // Opening the assistant clamps the list at once; closing it gives back the width he set.
        await assistant(true);
        await roomy(label(width, true));
        await assistant(false);
        await page.waitForFunction(width => Math.round(document.querySelector('.inbox-workspace__body > .inbox')?.getBoundingClientRect().width ?? 0) === width, wide.list, { timeout: 5_000 });
      }
      // A narrower window clamps the list; the wider one gives back the saved width.
      const saved = (await measure()).list;
      await page.setViewportSize({ width: 1280, height: 950 });
      await page.waitForFunction(() => { const list = document.querySelector('.inbox-workspace__body > .inbox')?.getBoundingClientRect().width ?? 0, pane = document.querySelector('.inbox-document > .inbox-page-pane')?.getBoundingClientRect().width ?? 0; return list > 0 && pane > 0; });
      await roomy(`room ${theme} 1280`, saved);
      await page.setViewportSize({ width: 2000, height: 950 });
      await page.waitForFunction(width => Math.round(document.querySelector('.inbox-workspace__body > .inbox')?.getBoundingClientRect().width ?? 0) === width, saved, { timeout: 5_000 });
      // After a drag the step he is on is in the middle of the page pane again (the page reflowed at its new width).
      for (const width of [1440, 2000]) {
        await page.setViewportSize({ width, height: 950 });
        await page.locator('[data-resize-column="inbox"]').dblclick();
        await page.waitForTimeout(400);
        await page.locator('.inbox-stepper').getByRole('button', { name: /^2\./ }).click();
        const frame = await (async () => { for (let i = 0; i < 100; i++) { const f = page.frames().find(f => f.url().includes('/pages/column-room/')); if (f) return f; await page.waitForTimeout(60); } throw Error('no room page frame'); })();
        const middle = async () => {
          const inner = await frame.evaluate(() => { const r = document.getElementById('middle')!.getBoundingClientRect(); return { top: r.top, height: r.height }; });
          return page.evaluate(inner => {
            const f = document.querySelector<HTMLIFrameElement>('.inbox-document .inbox-page-pane .pages-frame')!;
            let scroller: HTMLElement | null = f.parentElement;
            while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
            const view = scroller!.getBoundingClientRect(), top = f.getBoundingClientRect().top + inner.top;
            return Math.round(Math.abs(top + inner.height / 2 - (view.top + view.bottom) / 2));
          }, inner);
        };
        const centred = async (name: string) => {
          let offset = Infinity;
          for (let i = 0; i < 60 && offset > 40; i++) { await page.waitForTimeout(100); offset = await middle(); }
          assert.ok(offset <= 40, `${name}: the step's region is ${offset} px off the middle of the page pane`);
          return offset;
        };
        await centred(label(width, false) + ' before the drag');
        // The settle watch after a step lasts 5 s: drag after it, as he would.
        await page.waitForTimeout(5_500);
        const handle = page.locator('[data-resize-column="inbox"]'), box = (await handle.boundingBox())!;
        const at = { x: box.x + box.width / 2, y: box.y + box.height - 24 };
        await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + 120, at.y, { steps: 8 }); await page.mouse.up();
        await page.waitForTimeout(300);
        const offset = await centred(label(width, false) + ' after a 120 px drag');
        console.error(`pass ${label(width, false)}: after a 120 px drag the step is ${offset} px off the middle`);
        // Sol's second read: after an option click (it keeps the region where it is if in view), a small drag shifts the
        // region but leaves it in view. The resize is not his scroll: the step comes back to the middle all the same.
        await page.locator('[data-resize-column="inbox"]').dblclick();
        await page.waitForTimeout(400);
        await centred(label(width, false) + ' after the reset');
        await page.locator('.inbox-document .qopts__item', { hasText: 'Middle B' }).first().click();
        await frame.waitForFunction(() => document.querySelector('[data-v="middle"]')?.textContent === 'b');
        await page.waitForTimeout(5_500);
        const small = width < 1700 ? 16 : 60, handle2 = page.locator('[data-resize-column="inbox"]'), box2 = (await handle2.boundingBox())!;
        const at2 = { x: box2.x + box2.width / 2, y: box2.y + box2.height - 24 };
        await page.mouse.move(at2.x, at2.y); await page.mouse.down(); await page.mouse.move(at2.x + small, at2.y, { steps: 4 }); await page.mouse.up();
        await page.waitForTimeout(300);
        const offset2 = await centred(`${label(width, false)} after an option and a ${small} px drag`);
        console.error(`pass ${label(width, false)}: after an option and a ${small} px drag the step is ${offset2} px off the middle`);
      }
    } catch (error) { failures.push(`room ${theme}: ${String(error).split('\n')[0]}`); }
    await context.close();
  }
} finally {
  await browser.close();
  await content.close();
  await bench.stop();
}
assert.deepEqual(errors, [], 'No page or console error in either theme.');
assert.deepEqual(failures, [], 'Every column passes.');
console.error('All column checks pass.');
