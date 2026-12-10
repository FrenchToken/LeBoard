import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Locator, type Page, type Request } from 'playwright-core';
import type { Ticket, TicketProject } from '../../shared/contracts';
import type { WorkSession } from '../../shared/work';
import type { DisplayValues } from '../../shared/display-preferences';

// Synthetic acceptance checks for the Work Board lanes, drag and ticket agent strip.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-board-drag-218.ts --no-write --out <directory>
// --before captures the unmodified build without expecting the new behaviour.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
if (outAt < 0 || !process.argv[outAt + 1] || process.argv[outAt + 1].startsWith('--')) throw Error('Pass --out <capture-directory>. Captures must have an explicit destination.');
const out = resolve(process.argv[outAt + 1]);
const before = process.argv.includes('--before');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const builder = bench.chat('sample-builder', 'Sample builder', 4);
const gardener = bench.chat('sample-gardener', 'Sample gardener', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831');
const now = new Date().toISOString();
const full = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
const projects: TicketProject[] = [
  { id: 'sample:full', title: 'Sample tools', number: 1, url: '', statuses: full, available: true },
  { id: 'sample:short', title: 'Sample garden', number: 2, url: '', statuses: ['To do', 'In progress', 'Done'], available: true },
  { id: 'sample:ambiguous', title: 'Sample studio', number: 3, url: '', statuses: ['To do', 'Ready', 'In progress'], available: true },
];
const mk = (n: number, title: string, projectId: string | null, status: string): Ticket => ({
  id: `github:example/sample#${n}`, title, number: n, body: 'Synthetic.', status, source: 'github', repository: 'example/sample',
  externalId: null, url: null, labels: [], assignees: [], updatedAt: now, threadIds: [], issueState: 'open',
  projects: projectId ? [{ projectId, itemId: `item:${n}`, status }] : [],
});
const tickets = [
  mk(1, 'Check the sample build', 'sample:full', 'Backlog'),
  mk(2, 'Read the sample specification', 'sample:full', 'Backlog'),
  mk(3, 'Water the sample plants', 'sample:short', 'In progress'),
  mk(4, 'Sort the sample inbox', null, 'Backlog'),
  mk(5, 'Arrange the sample studio', 'sample:ambiguous', 'In progress'),
];
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects, tickets, statuses: full, fetchedAt: now, stale: false,
});
const githubMoves: string[] = [];
bench.service.github.move = async (id, to, _expectedFrom, projectId) => {
  const ticket = tickets.find(t => t.id === id)!, member = ticket.projects!.find(p => p.projectId === projectId)!;
  member.status = to; githubMoves.push(`${id} -> ${to}`);
  return { outcome: 'confirmed', ticket, observedStatus: to, writtenAt: now, readAt: now, message: 'Confirmed.' };
};
const local = bench.store.createTask('Launch review', 'Synthetic.');
bench.store.updateTask(local.id, { status: 'In progress' });
for (const [chat, ticket] of [[builder, tickets[0]], [gardener, tickets[2]]] as const) {
  bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id },
    { kind: 'agent', sessionId: chat.id, ref: 'Synthetic declaration' }, ticket);
}
function conversation(id: string, name: string, state: 'working' | 'idle', expired = false): WorkSession {
  return { sessionId: id, name, provider: 'codex', parent: null, root: { sessionId: id, name, provider: 'codex' }, tickets: [], artifacts: [],
    navigation: { sessionId: id, kind: 'unavailable', parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' },
    runtimeObservation: { sessionId: id, state, since: now, expiresAt: new Date(Date.now() + (expired ? -180_000 : 1_800_000)).toISOString(),
      reason: null, evidence: { source: 'test', ref: 'Synthetic observation', observedAt: now } } };
}
const originalWork = bench.service.workSnapshot.bind(bench.service);
let stripScenario: 'outside' | 'ticket' | 'idle' = 'outside';
bench.service.workSnapshot = async () => {
  const work = await originalWork();
  return { ...work,
    tickets: work.tickets.map(ticket => ({ ...ticket, agents: ticket.agents.map(agent =>
      stripScenario === 'ticket' && agent.sessionId === builder.id
        ? { ...agent, status: 'working' as const, runtimeObservation: conversation(builder.id, 'Sample builder', 'working').runtimeObservation! }
        : agent) })),
    sessions: [...work.sessions,
    conversation('codex:sample-discussion', 'Sample discussion', stripScenario === 'outside' ? 'working' : 'idle'),
    conversation('codex:sample-review', 'Sample review conversation', stripScenario === 'outside' ? 'working' : 'idle'),
    conversation('codex:sample-idle', 'Sample idle conversation', 'idle'),
    conversation('codex:sample-expired', 'Sample expired conversation', 'working', true),
    conversation('codex:sample-background', '[MASTER_BOARD_NEWSROOM] Sample background', 'working'),
  ] };
};
const captures: { file: string; at: string }[] = [];
const findings: Record<string, unknown> = { startedAt: new Date().toISOString(), output: out, captures, result: 'running' };
function checkpoint() { writeFileSync(join(out, 'findings.json'), JSON.stringify(findings, null, 2)); }
checkpoint();
async function capture(page: Page, name: string) {
  const file = join(out, name);
  await page.screenshot({ path: file });
  captures.push({ file, at: new Date().toISOString() });
  checkpoint();
  console.log(`Capture saved: ${file}`);
}
/** Each later scenario starts with its own task and invalidates only the synthetic bench's read caches. */
function freshTask(title: string, status: string) {
  const task = bench.store.createTask(title, 'Synthetic.', { due: null });
  const updated = bench.store.updateTask(task.id, { status });
  assert.ok(updated);
  assert.equal(updated.status, status);
  invalidateBenchViews();
  return updated;
}
function invalidateBenchViews() {
  bench.service.workspaceView.invalidate();
  bench.service.workView.invalidate();
  bench.service.payloads.invalidate();
}
const errors: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function open(theme: 'dark' | 'light', width = 1440, observer = false) {
  // The server owns display preferences. A browser-only theme setting is overwritten on hydration.
  const display = { 'master-board.theme': theme, 'master-board:shape': 'square' } satisfies DisplayValues;
  bench.resetDisplay(display);
  const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme, hasTouch: width === 390, isMobile: width === 390 });
  await context.addInitScript('window.__name = (f) => f');
  // #291 made project lanes the default of All projects; these checks read the plain columns.
  await context.addInitScript(() => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.work.lanes.v1', 'flat'); });
  // The agents strip is folded under the header summary; these checks read it open.
  if (!before) await context.addInitScript(() => localStorage.setItem('master-board.work.agents-fold', 'open'));
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12_000);
  await page.goto(bench.base + '/tickets?vue=board' + (observer ? '&observer=1' : ''));
  await page.locator('.work-card').first().waitFor();
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  await page.waitForTimeout(350);
  return page;
}
const card = (page: Page, id: string) => page.locator(`.work-card:has([data-ticket="${id}"])`);
const lane = (page: Page, name: string) => page.locator(`[data-work-column="${name}"]`);
async function startDrag(page: Page, from: Locator, to: Locator, expectNative = true) {
  await from.scrollIntoViewIfNeeded();
  const source = (await from.boundingBox())!, target = (await to.boundingBox())!;
  assert.ok(source && target);
  const x = source.x + Math.min(source.width / 2, 50), y = source.y + Math.min(source.height / 2, 25);
  // Keep both ends visible before pressing. Clamp the source height inside the target's visible rectangle.
  const viewport = page.viewportSize()!;
  const left = Math.max(0, target.x), right = Math.min(viewport.width, target.x + target.width);
  const top = Math.max(0, target.y), bottom = Math.min(viewport.height, target.y + target.height);
  assert.ok(right - left > 4 && bottom - top > 4, 'target is visible before the drag');
  const tx = (left + right) / 2, ty = Math.max(top + 2, Math.min(y, bottom - 2));
  assert.ok(x > 0 && x < viewport.width && y > 0 && y < viewport.height, 'source is visible before the drag');
  await page.evaluate(() => {
    (window as any).__drag = { types: [], tag: null };
    document.addEventListener('dragstart', event => {
      // Read synchronously after React's bubbling handler, while the native data store is available.
      (window as any).__drag = { types: [...(event.dataTransfer?.types ?? [])], tag: (event.target as Element).tagName };
    }, { once: true });
  });
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(tx, ty, { steps: 12 });
  await page.mouse.move(tx + 1, ty + 1);
  await page.waitForTimeout(200);
  if (expectNative) {
    await assertNativeDrag(page);
  }
}
async function assertNativeDrag(page: Page) {
  const observed = await page.evaluate(() => (window as any).__drag);
  assert.equal(observed.tag, 'ARTICLE', 'the native title drag must start on the card');
  assert.deepEqual(observed.types, ['application/x-master-board-work'], 'a native drag must not carry a URL');
}
async function cancelDrag(page: Page) { await page.keyboard.press('Escape'); await page.mouse.up(); await page.waitForTimeout(300); }
/** Exercise the HTML5 handlers with one shared payload. Native title dragging is checked separately, without a fallback. */
async function htmlDrag(page: Page, source: Locator, target: Locator) {
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent('dragstart', { dataTransfer: transfer });
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => done())));
  await target.dispatchEvent('dragenter', { dataTransfer: transfer });
  await target.dispatchEvent('dragover', { dataTransfer: transfer });
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => done())));
  return {
    drop: async () => {
      try { await target.dispatchEvent('drop', { dataTransfer: transfer }); }
      finally {
        // A successful drop can remount the source in another lane; resolve it again by ticket ID.
        try { await source.dispatchEvent('dragend', { dataTransfer: transfer }); }
        finally { await transfer.dispose(); }
      }
    },
  };
}
const statusWrite = (request: Request, id?: string) => request.method() === 'POST'
  && (id ? new URL(request.url()).pathname === `/api/tickets/${encodeURIComponent(id)}/status` : /\/api\/tickets\/[^/]+\/status$/.test(new URL(request.url()).pathname));
async function savedMove(page: Page, id: string, action: () => Promise<unknown>) {
  const [response] = await Promise.all([
    page.waitForResponse(response => statusWrite(response.request(), id)),
    action(),
  ]);
  assert.equal(response.status(), 200);
  assert.equal((await response.json()).outcome, 'confirmed');
}
/** Keep the original tap point when the menu closes, so failures still identify what received the tap. */
async function menuDiagnostic(page: Page, id: string, target: string, previousCentre: { x: number; y: number } | null = null) {
  return page.evaluate(({ id, target, previousCentre }) => {
    const card = [...document.querySelectorAll('.work-card')].find(node => node.querySelector('[data-ticket]')?.getAttribute('data-ticket') === id);
    const trigger = card?.querySelector('[data-move-trigger]');
    const menuId = trigger?.getAttribute('aria-controls');
    const menu = menuId ? document.getElementById(menuId) : null;
    const option = [...(menu?.querySelectorAll('[role="menuitemradio"]') ?? [])].find(node => node.textContent?.trim() === target);
    const box = option?.getBoundingClientRect();
    const centre = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : previousCentre;
    const hit = centre ? document.elementFromPoint(centre.x, centre.y) : null;
    const describe = (node: Element | null) => node ? { tag: node.tagName, id: node.id, className: node.getAttribute('class'),
      role: node.getAttribute('role'), text: node.textContent?.trim().slice(0, 120) } : null;
    return { centre, elementAtCentre: describe(hit), hitIsOption: !!option && !!hit && option.contains(hit),
      menuOpen: trigger?.getAttribute('aria-expanded') === 'true' && !!menu?.getClientRects().length,
      menuInTopLayer: !!menu?.matches(':popover-open'), optionChecked: option?.getAttribute('aria-checked') ?? null,
      activeElement: describe(document.activeElement), touchPoints: navigator.maxTouchPoints,
      viewport: { width: innerWidth, height: innerHeight },
    };
  }, { id, target, previousCentre });
}
async function placed(page: Page, id: string, column: string) {
  await lane(page, column).locator(`[data-ticket="${id}"]`).waitFor();
  await card(page, id).locator('.move-note .spin').waitFor({ state: 'hidden' });
}
async function outerScroll(trigger: Locator) {
  return trigger.evaluate(element => {
    const ancestors = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      ancestors.push({ tag: node.tagName, className: node.getAttribute('class'), top: node.scrollTop, left: node.scrollLeft });
    }
    return { window: { x: scrollX, y: scrollY }, ancestors };
  });
}
async function assertFocusedInsideMenu(menu: Locator, expected: string) {
  const state = await menu.evaluate(element => {
    const focused = document.activeElement;
    if (!focused || !element.contains(focused)) return null;
    const box = element.getBoundingClientRect(), row = focused.getBoundingClientRect();
    return { label: focused.textContent?.trim(), scrollTop: element.scrollTop, scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      menu: { top: box.top + element.clientTop, bottom: box.top + element.clientTop + element.clientHeight,
        left: box.left + element.clientLeft, right: box.left + element.clientLeft + element.clientWidth },
      item: { top: row.top, bottom: row.bottom, left: row.left, right: row.right },
    };
  });
  assert.ok(state, 'focus stays in the open menu');
  assert.equal(state.label, expected);
  assert.ok(state.item.top >= state.menu.top - 1 && state.item.bottom <= state.menu.bottom + 1,
    `focused item must be fully visible vertically: ${JSON.stringify(state)}`);
  assert.ok(state.item.left >= state.menu.left - 1 && state.item.right <= state.menu.right + 1,
    'focused item must be fully visible horizontally');
  return state;
}
async function assertStrip(page: Page, working: number, outside: number) {
  await page.locator('.ws-working-count').waitFor();
  const header = Number((await page.locator('.wh-working').innerText()).match(/\d+/)?.[0]);
  const strip = Number((await page.locator('.ws-working-count').innerText()).match(/\d+/)?.[0]);
  assert.equal(header, working, 'the page header counts visible working ticket agents');
  assert.equal(strip, header, 'the strip and header use the same count');
  assert.equal(await page.locator('.ws-outside').count(), outside ? 1 : 0, 'no outside summary when none are working');
  if (outside) assert.equal(await page.locator('.ws-outside').innerText(), `${outside} working outside tickets`);
  assert.equal(await page.locator('.ws-where').count(), 0, 'no redundant scope chip');
  assert.doesNotMatch(await page.locator('.ws-strip').innerText(), /In this scope/);
  return { header, strip, outside };
}
async function assertLanes(page: Page) {
  // Board (15 Nov redesign): vertical columns left to right, compact cards inside. The page never scrolls sideways;
  // on a phone the columns swipe inside the board.
  const values = await page.evaluate(() => {
    const bg = (el: Element) => getComputedStyle(el).backgroundColor;
    const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height }; };
    const board = document.querySelector('.work-kanban')!, surface = document.querySelector('.work-page__surface')!;
    return {
      page: bg(document.querySelector('.work-page')!),
      toolbar: rect(document.querySelector('.wh-bar')!), frame: rect(board),
      boardScrollWidth: board.scrollWidth, boardClientWidth: board.clientWidth,
      surfaceOverflow: surface.scrollWidth > surface.clientWidth + 1,
      lanes: [...document.querySelectorAll('.wp-board > .work-lane')].map(l => ({ column: l.getAttribute('data-work-column'), background: bg(l), ...rect(l) })),
      cardHeight: document.querySelector('.work-card')!.getBoundingClientRect().height,
      cardWidth: document.querySelector('.work-card')!.getBoundingClientRect().width,
      empty: [...document.querySelectorAll('.work-lane__empty')].map(e => rect(e)),
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
    };
  });
  assert.equal(values.overflow, false, 'the page never scrolls sideways');
  assert.equal(values.surfaceOverflow, false, 'the outer content surface must not scroll sideways');
  const wide = page.viewportSize()!.width > 720;
  if (wide) assert.ok(values.boardScrollWidth <= values.boardClientWidth + 1, 'columns share the width instead of scrolling');
  else assert.match(await page.locator('.wp-board').evaluate(el => getComputedStyle(el).scrollSnapType), /x/, 'phone columns swipe with snap');
  assert.deepEqual(values.lanes.slice(0, 4).map(l => l.column), ['backlog', 'todo', 'active', 'review'], 'columns in the agreed order');
  for (let i = 1; i < values.lanes.length; i++) assert.ok(values.lanes[i].left > values.lanes[i - 1].left && Math.abs(values.lanes[i].top - values.lanes[0].top) <= 1,
    'columns run left to right from one top');
  if (wide) assert.ok(values.lanes.every(lane => lane.left >= values.toolbar.left - 1 && lane.right <= Math.max(values.toolbar.right, values.frame.right) + 1), 'every column stays inside the content width');
  assert.ok(values.cardHeight < values.cardWidth, 'compact cards');
  for (const l of values.lanes) {
    assert.notEqual(l.background, 'rgba(0, 0, 0, 0)');
    assert.notEqual(l.background, values.page);
  }
  for (const hint of values.empty) assert.ok(hint.height < values.cardHeight / 2, 'an empty column keeps one quiet line, not a tile-sized box');
  return values;
}
async function contrast(page: Page) {
  const result = await page.evaluate(() => {
    // Browser-resolve color-mix to sRGB, then composite transparent ancestors.
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!;
    canvas.width = canvas.height = 1;
    const rgba = (color: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data].map((v, i) => i === 3 ? v / 255 : v); };
    const over = (fg: number[], bg: number[]) => fg.slice(0, 3).map((v, i) => v * fg[3] + bg[i] * (1 - fg[3]));
    const background = (el: Element): number[] => {
      const c = rgba(getComputedStyle(el).backgroundColor);
      return over(c, el.parentElement ? background(el.parentElement) : [255, 255, 255]);
    };
    const lum = (rgb: number[]) => rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
    return [...document.querySelectorAll('.work-lane .wp-col__name, .work-lane .wp-col__h .wp-n, .wp-props, .wp-agent, .work-card__meta, .work-card__state, .work-lane__empty, .work-lane__placeholder, .work-lane__placeholder > span, .work-lane__reason, .ws-outside')]
      .filter(el => el.getClientRects().length && el.textContent?.trim()).map(el => {
        const style = getComputedStyle(el), bg = background(el), fg = over(rgba(style.color), bg), a = lum(bg), b = lum(fg);
        return { selector: el.className || el.tagName, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05), size: parseFloat(style.fontSize) };
      });
  });
  for (const r of result) { assert.ok(r.ratio >= 4.5, `${r.selector}: ${r.ratio.toFixed(2)} contrast`); assert.ok(r.size >= 14, `${r.selector}: ${r.size}px`); }
  return result;
}
try {
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    findings.stage = `board-${theme}-${width}`;
    const page = await open(theme, width);
    if (!before) {
      findings[`strip-${theme}-${width}`] = await assertStrip(page, 0, 2);
      await page.locator('.ws-outside').waitFor();
      await page.locator('.ws-agent', { hasText: 'Sample builder' }).waitFor();
      await page.locator('.ws-agent', { hasText: 'Sample gardener' }).waitFor();
    }
    // Save the reached state before any assertion can stop this scenario.
    await capture(page, `${before ? 'before' : 'after'}-board-${theme}-${width}.png`);
    if (!before) {
      assert.equal(await page.locator('.ws-outside').innerText(), '2 working outside tickets');
      assert.equal(await page.locator('.ws-outside').getAttribute('href'), '/agents');
      assert.equal(await page.locator('.ws-agent', { hasText: 'Sample discussion' }).count(), 0);
      assert.equal(await page.locator('.ws-agent', { hasText: 'Sample review conversation' }).count(), 0);
      findings[`lanes-${theme}-${width}`] = await assertLanes(page);
      findings[`contrast-${theme}-${width}`] = await contrast(page);
    }
    if (width === 1440) {
      findings.stage = `drag-${theme}-${width}`;
      await startDrag(page, card(page, local.id).locator('.work-card__title'), lane(page, 'todo'), false);
      await capture(page, `${before ? 'before' : 'after'}-drag-${theme}-1440.png`);
      if (!before) {
        await assertNativeDrag(page);
        assert.ok((await card(page, local.id).getAttribute('class'))!.includes('is-dragging'));
        assert.equal(await page.locator('.work-lane.is-accepting').count(), 4);
        assert.equal(await lane(page, 'todo').locator('.work-lane__placeholder').count(), 1);
        assert.ok((await lane(page, 'todo').getAttribute('class'))!.includes('is-over'));
        assert.deepEqual(await page.evaluate(() => (window as any).__drag.types), ['application/x-master-board-work']);
        assert.equal(await page.evaluate(() => (window as any).__drag.tag), 'ARTICLE');
        findings[`drag-contrast-${theme}`] = await contrast(page);
      }
      await cancelDrag(page);
      if (!before) assert.equal(await page.locator('.is-dragging, .work-lane.is-over').count(), 0);
    }
    await page.context().close();
  }
  if (!before) {
    // Working on a ticket never contributes to the outside summary. Filters affect both visible counts.
    try {
      stripScenario = 'ticket'; invalidateBenchViews();
      const scopedPage = await open('dark');
      await scopedPage.locator('.ws-agent[data-agent-state="working"]', { hasText: 'Sample builder' }).waitFor();
      findings.stripOnTicketOnly = await assertStrip(scopedPage, 1, 0);
      await scopedPage.locator('.ws-more').click();
      assert.equal(await scopedPage.locator('.ws-row').count(), 2);
      await assertStrip(scopedPage, 1, 0);
      await scopedPage.locator('.ws-more').click();
      await capture(scopedPage, 'after-strip-ticket-only-dark-1440.png');
      await scopedPage.locator('.wsq-projects').click();
      await scopedPage.getByRole('menuitemradio', { name: /^Sample garden/ }).click();
      await scopedPage.locator('.ws-agent', { hasText: 'Sample builder' }).waitFor({ state: 'hidden' });
      findings.stripFilteredCounts = await assertStrip(scopedPage, 0, 0);
      await scopedPage.context().close();

      stripScenario = 'idle'; invalidateBenchViews();
      const idlePage = await open('light');
      await idlePage.locator('.ws-agent', { hasText: 'Sample builder' }).waitFor();
      findings.stripNoWorking = await assertStrip(idlePage, 0, 0);
      await idlePage.context().close();
    } finally { stripScenario = 'outside'; invalidateBenchViews(); }

    // Additional source statuses scroll inside the board frame; they never widen the content surface.
    const ticketCount = tickets.length, statusCount = full.length;
    try {
      for (const [index, status] of ['Awaiting sample A', 'Awaiting sample B'].entries()) {
        full.push(status);
        tickets.push(mk(20 + index, `Check extra sample ${index + 1}`, 'sample:full', status));
      }
      invalidateBenchViews();
      const wide = await open('dark');
      await lane(wide, 'other:Awaiting sample B').waitFor();
      // Extra source statuses become extra columns after the four main ones; they share the width and never widen the page.
      const order = await wide.locator('.work-lane').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-work-column')));
      assert.deepEqual(order.slice(0, 4), ['backlog', 'todo', 'active', 'review']);
      assert.ok(order.includes('other:Awaiting sample A') && order.includes('other:Awaiting sample B'));
      await lane(wide, 'other:Awaiting sample B').scrollIntoViewIfNeeded();
      const last = await lane(wide, 'other:Awaiting sample B').boundingBox();
      assert.ok(last && last.y >= 0 && last.y < 1000 && last.x + last.width <= 1440, 'the final column is on screen');
      assert.equal(await wide.evaluate(() => {
        const page = document.querySelector('.work-page')!, surface = document.querySelector('.work-page__surface')!;
        return document.documentElement.scrollWidth > innerWidth + 1 || page.scrollWidth > page.clientWidth + 1 || surface.scrollWidth > surface.clientWidth + 1;
      }), false, 'extra columns must not create page or surface overflow');
      findings.manyColumnsScrollInside = true;
      await capture(wide, 'after-board-many-columns-dark-1440.png');
      await wide.context().close();
    } finally { tickets.splice(ticketCount); full.splice(statusCount); invalidateBenchViews(); }

    const page = await open('dark');
    const writes: string[] = [];
    page.on('request', req => { if (statusWrite(req)) writes.push(req.url()); });
    const boardUrl = page.url();
    // A title drag saves through the real API and SQLite and survives reload.
    await startDrag(page, card(page, local.id).locator('.work-card__title'), lane(page, 'todo'));
    await savedMove(page, local.id, () => page.mouse.up());
    await placed(page, local.id, 'todo');
    assert.equal(page.url(), boardUrl);
    assert.equal(writes.length, 1);
    assert.equal(bench.store.tasks().find(t => t.id === local.id)!.status, 'To do');
    await page.reload(); await placed(page, local.id, 'todo');
    findings.savedAndReloaded = true;

    // Refusal feedback covers missing statuses and ambiguous statuses. An issue outside every
    // GitHub project moves on the Board: scripts/e2e/work-board-drag-github-218.ts drags it.
    for (const [id, column, reason] of [
      [tickets[2].id, 'backlog', 'This project has no matching status'],
      [tickets[4].id, 'todo', 'Several statuses match. Use the Move menu.'],
    ]) {
      const count: number = writes.length;
      const source = await card(page, id).evaluate(el => el.closest('[data-work-column]')!.getAttribute('data-work-column'));
      const refused = await htmlDrag(page, card(page, id), lane(page, column));
      assert.ok((await lane(page, column).getAttribute('class'))!.includes('is-refusing'));
      assert.equal(await lane(page, column).getAttribute('title'), reason);
      assert.equal(await lane(page, column).locator('.work-lane__reason').innerText(), reason);
      await contrast(page);
      await refused.drop(); await page.waitForTimeout(300);
      assert.equal(writes.length, count);
      assert.equal(await card(page, id).evaluate(el => el.closest('[data-work-column]')!.getAttribute('data-work-column')), source);
    }
    assert.deepEqual(githubMoves, []);
    findings.refusals = true;

    // A delayed 409 proves optimistic placement before rollback, then the visible failure notice.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/tickets/*/status', async route => {
      await gate;
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Source changed.', code: 'CONFLICT' }) });
    });
    const failedWriteCount: number = writes.length;
    const sent = page.waitForRequest(request => statusWrite(request, local.id));
    const rejected = page.waitForResponse(response => statusWrite(response.request(), local.id) && response.status() === 409);
    try {
      const failed = await htmlDrag(page, card(page, local.id), lane(page, 'active'));
      await failed.drop();
      // Do not release the response until the request reached the route and the optimistic card is visible.
      await lane(page, 'active').locator(`[data-ticket="${local.id}"]`).waitFor();
      await sent;
    } finally { release(); }
    await (await rejected).finished();
    await placed(page, local.id, 'todo');
    await card(page, local.id).locator('.move-note--danger').waitFor();
    assert.ok((await card(page, local.id).locator('.move-note--danger').innerText()).length > 10);
    assert.equal(bench.store.tasks().find(t => t.id === local.id)!.status, 'To do');
    assert.equal(writes.length, failedWriteCount + 1, 'the failed move is not retried');
    await page.unroute('**/api/tickets/*/status');
    await page.reload(); await placed(page, local.id, 'todo');
    findings.failedSaveRollsBack = true;

    // Dropping outside the lanes sends nothing and never navigates. A later normal click still opens the ticket.
    const count = writes.length;
    await startDrag(page, card(page, local.id).locator('.work-card__title'), page.locator('.work-page h1'));
    await page.mouse.up(); await page.waitForTimeout(300);
    assert.equal(writes.length, count); assert.equal(page.url(), boardUrl);
    await card(page, local.id).locator('.work-card__title').click();
    await page.waitForFunction(url => location.href !== url, boardUrl);
    findings.dragDoesNotNavigateClickDoes = true;
    await page.goto(boardUrl); await card(page, local.id).waitFor();
    // The full filter, including project selection, controls ticket strip cards.
    await page.locator('.wsq-projects').click();
    await page.getByRole('menuitemradio', { name: /^Sample tools/ }).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get('projet') === 'sample:full');
    await page.locator('.ws-agent', { hasText: 'Sample gardener' }).waitFor({ state: 'hidden' });
    await page.locator('.ws-agent', { hasText: 'Sample builder' }).waitFor();
    assert.equal(await page.locator('.ws-outside').innerText(), '2 working outside tickets');
    await assertStrip(page, 0, 2);
    await page.locator('.ws-outside').click();
    await page.waitForURL('**/agents');
    findings.stripFilterAndLink = true;
    await page.context().close();

    // Observer mode uses a separate task. It does not depend on either menu scenario succeeding.
    findings.stage = 'observer';
    const observerTask = freshTask('Check the sample observer', 'To do');
    const observerBefore = Object.fromEntries(bench.store.tasks().map(task => [task.id, task.status]));
    const observer = await open('dark', 1440, true);
    await placed(observer, observerTask.id, 'todo');
    await capture(observer, 'after-observer-dark-1440.png');
    const observerWrites: string[] = [];
    observer.on('request', req => { if (statusWrite(req)) observerWrites.push(req.url()); });
    assert.equal(bench.store.tasks().find(task => task.id === observerTask.id)!.status, 'To do');
    assert.equal(await observer.locator('.work-card[draggable="true"]').count(), 0);
    assert.equal(await observer.locator('.work-card [data-move-trigger]').count(), 0);
    await startDrag(observer, card(observer, observerTask.id).locator('.work-card__title'), lane(observer, 'active'), false);
    await observer.mouse.up();
    assert.equal(await observer.evaluate(() => (window as any).__drag.tag), null, 'observer does not start a native drag');
    assert.equal(await observer.locator('.work-card.is-dragging, .work-lane.is-accepting').count(), 0);
    // Even a forged drop cannot call the write path in observer mode.
    await lane(observer, 'active').evaluate((el, key) => {
      const dataTransfer = new DataTransfer(); dataTransfer.setData('application/x-master-board-work', key);
      el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    }, await card(observer, observerTask.id).getAttribute('data-entry') ?? '');
    await observer.waitForTimeout(300);
    assert.deepEqual(observerWrites, []);
    assert.deepEqual(Object.fromEntries(bench.store.tasks().map(task => [task.id, task.status])), observerBefore);
    findings.observerNoDragOrWrite = true;
    checkpoint();
    await observer.context().close();

    // Each menu scenario gets a new task, a known source status and a fresh browser context.
    for (const scenario of [
      { kind: 'keyboard', width: 1440, from: 'To do', fromColumn: 'todo', to: 'In progress', toColumn: 'active' },
      { kind: 'phone', width: 390, from: 'In progress', fromColumn: 'active', to: 'To do', toColumn: 'todo' },
    ] as const) {
      const { kind, width, from, fromColumn, to, toColumn } = scenario;
      findings.stage = `${kind}-menu`;
      const task = freshTask(`Check the sample ${kind} menu`, from);
      const p = await open('light', width);
      await placed(p, task.id, fromColumn);
      assert.equal(bench.store.tasks().find(row => row.id === task.id)!.status, from, `${kind}: saved source status`);
      assert.notEqual(from, to, `${kind}: this must be a change, not the current status`);
      const taskCard = card(p, task.id), trigger = taskCard.locator('[data-move-trigger]');
      assert.equal(await trigger.isEnabled(), true);
      assert.notEqual(await trigger.getAttribute('aria-disabled'), 'true');
      if (kind === 'keyboard') { await trigger.focus(); await trigger.press('ArrowDown'); }
      else await trigger.tap();
      const menu = taskCard.getByRole('menu');
      await menu.waitFor();
      const current = menu.getByRole('menuitemradio', { name: from, exact: true });
      const option = menu.getByRole('menuitemradio', { name: to, exact: true });
      await option.waitFor();
      assert.equal(await current.getAttribute('aria-checked'), 'true', `${kind}: the menu must show the saved source`);
      assert.equal(await option.getAttribute('aria-checked'), 'false', `${kind}: the target must not already be selected`);
      if (kind === 'keyboard') {
        await p.waitForFunction(id => {
          const focused = document.activeElement;
          return focused?.getAttribute('role') === 'menuitemradio' && focused.getAttribute('aria-checked') === 'true'
            && focused.closest('.work-card')?.querySelector('[data-ticket]')?.getAttribute('data-ticket') === id;
        }, task.id);
        for (let steps = 0; !(await option.evaluate(el => el === document.activeElement)); steps++) {
          assert.ok(steps < 6, 'keyboard: arrows must reach the requested item');
          await p.keyboard.press('ArrowDown');
        }
      } else {
        await option.scrollIntoViewIfNeeded();
      }
      findings[`${kind}Precondition`] = { id: task.id, from, to,
        targetChecked: await option.getAttribute('aria-checked'),
        targetFocused: await option.evaluate(el => el === document.activeElement),
      };
      const beforeTap = kind === 'phone' ? await menuDiagnostic(p, task.id, to) : null;
      if (beforeTap) findings.phoneBeforeTap = beforeTap;
      await capture(p, `after-${kind}-menu-light-${width}.png`);
      try {
        if (beforeTap) {
          assert.ok(beforeTap.touchPoints > 0, 'phone: this context must generate touch events');
          assert.equal(beforeTap.hitIsOption, true, 'phone: the option centre must not be covered or clipped');
          assert.equal(beforeTap.menuInTopLayer, true, 'phone: the menu must escape the card stacking context');
        }
        await savedMove(p, task.id, async () => {
          assert.equal(await trigger.getAttribute('aria-expanded'), 'true', `${kind}: the menu must still be open`);
          assert.equal(await option.getAttribute('aria-checked'), 'false', `${kind}: the target is still a change`);
          if (kind === 'keyboard') {
            assert.equal(await option.evaluate(el => el === document.activeElement), true, 'keyboard: Enter must activate the intended item');
            await option.press('Enter');
          } else {
            try { await option.tap(); }
            finally {
              findings.phoneAfterTap = await menuDiagnostic(p, task.id, to, beforeTap!.centre);
              checkpoint();
            }
          }
        });
      } catch (error) {
        if (kind === 'phone') {
          findings.phoneFailure = await menuDiagnostic(p, task.id, to, beforeTap!.centre);
          checkpoint();
        }
        throw error;
      }
      await placed(p, task.id, toColumn);
      assert.equal(bench.store.tasks().find(row => row.id === task.id)!.status, to);
      await capture(p, `after-${kind}-moved-light-${width}.png`);
      await p.reload(); await placed(p, task.id, toColumn);
      findings[`${kind}MoveSavedAndReloaded`] = true;
      checkpoint();
      await p.context().close();
    }
    findings.keyboardAndPhone = true;

    // A deep current status must be visible on opening, without scrolling any ancestor of the trigger.
    const longStatuses = Array.from({ length: 24 }, (_, index) => `In progress ${index + 1}`);
    const longProject: TicketProject = { id: 'sample:long-menu', title: 'Sample long menu', number: 4,
      url: '', statuses: longStatuses, available: true };
    const longTicket = mk(50, 'Check the long sample menu', longProject.id, longStatuses[19]);
    const projectCount = projects.length, initialTicketCount = tickets.length;
    projects.push(longProject); tickets.push(longTicket); invalidateBenchViews();
    try {
      for (const width of [1440, 390]) {
        findings.stage = `long-menu-${width}`;
        const p = await open('light', width);
        const trigger = card(p, longTicket.id).locator('[data-move-trigger]');
        await trigger.scrollIntoViewIfNeeded();
        if (width === 1440) await trigger.focus();
        const beforeScroll = await outerScroll(trigger);
        const writes: string[] = [];
        p.on('request', request => { if (statusWrite(request)) writes.push(request.url()); });
        if (width === 1440) await trigger.press('ArrowDown');
        else await trigger.tap();
        const menu = card(p, longTicket.id).getByRole('menu');
        await menu.waitFor();
        assert.equal(await menu.getByRole('menuitemradio').count(), 24);
        assert.equal(await menu.getByRole('menuitemradio').nth(19).getAttribute('aria-checked'), 'true');
        await p.waitForFunction(({ menuId, status }) => {
          const focused = document.activeElement;
          return focused?.closest('[role="menu"]')?.id === menuId && focused.textContent?.trim() === status;
        }, { menuId: await menu.getAttribute('id'), status: longStatuses[19] });
        // No test-side scroll or focus on the option: the product must reveal the 20th item itself.
        const initial = await assertFocusedInsideMenu(menu, longStatuses[19]);
        assert.ok(initial.scrollHeight > initial.clientHeight && initial.scrollTop > 0, 'the long menu must scroll to its current status');
        assert.deepEqual(await outerScroll(trigger), beforeScroll, 'opening the menu must not scroll the page or board');
        findings[`longMenuInitial-${width}`] = initial;
        await capture(p, `after-long-menu-light-${width}.png`);
        const navigation = [];
        for (const [key, index] of [['Home', 0], ['End', 23], ['ArrowUp', 22], ['ArrowDown', 23], ['ArrowDown', 0], ['ArrowUp', 23]] as const) {
          await p.keyboard.press(key);
          navigation.push({ key, ...await assertFocusedInsideMenu(menu, longStatuses[index]) });
          assert.deepEqual(await outerScroll(trigger), beforeScroll, `${key} must scroll only the menu`);
        }
        findings[`longMenuNavigation-${width}`] = navigation;
        assert.deepEqual(writes, [], 'keyboard navigation does not move the ticket');
        assert.equal(longTicket.projects![0].status, longStatuses[19]);
        await p.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        checkpoint();
        await p.context().close();
      }
    } finally {
      projects.splice(projectCount); tickets.splice(initialTicketCount); invalidateBenchViews();
    }
  }
  assert.deepEqual(errors, []);
  findings.result = before ? 'before captures saved' : 'pass';
} catch (error) {
  findings.result = 'failed'; findings.error = String(error);
  const page = browser.contexts().flatMap(context => context.pages()).at(-1);
  if (page && !page.isClosed()) {
    await capture(page, 'failure.png').catch(captureError => { findings.captureError = String(captureError); });
  }
  throw error;
} finally {
  checkpoint();
  console.log(JSON.stringify(findings, null, 2));
  await browser.close(); await bench.stop();
}
