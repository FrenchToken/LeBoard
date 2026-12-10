import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page, type BrowserContext } from 'playwright-core';
import type { AgentSession } from '../../shared/contracts';
import type { WorkSnapshot, WorkAssignment, WorkTicket } from '../../shared/work';
import type { RoomTransport } from '../../server/rooms';

// Synthetic bench only (#220, Map positions). No native model, real service, account or personal file.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/agents-map-positions.ts --no-write -- --out /private/tmp/agents-map-positions
// Checks with real pointer input: drag a node to place it (lines follow, it survives a reload), drag a ticket region by its label,
// a background drag pans, the Group tool moves two selected nodes together, Reset positions and Undo, observer read-only, phone long-press move.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat bench launcher.');
const { Bench } = await import('../chat-bench/server');
const { demoSnapshot } = await import('../../server/demo');
const bench = new Bench(home);
const dist = resolve(process.env.CHAT_BENCH_DIST!);
const outArg = process.argv.indexOf('--out'), out = outArg < 0 ? null : resolve(process.argv[outArg + 1]);
if (out) mkdirSync(out, { recursive: true });
await bench.start(dist);

/* ── Synthetic crew: three main agents, two earlier Coach sessions, helpers for each main agent, two other chats ── */
type Spec = { key: string; title: string; parent?: string; ticket?: number; working?: boolean; project?: string; turn?: boolean };
const specs: Spec[] = [
  { key: 'bm', title: 'Board manager', working: true, project: 'Board', turn: true },
  { key: 'coach', title: 'Coach · La Régie', project: 'Learning' },
  { key: 'tutor', title: 'Tutor', project: 'Learning' },
  { key: 'coachOld1', title: 'Coach · La Régie', project: 'Learning' },
  { key: 'coachOld2', title: 'Coach · La Régie', project: 'Learning' },
  { key: 'h1', title: 'Mock up the agents map', parent: 'bm', ticket: 220, working: true, turn: true },
  { key: 'h2', title: 'Fix the redesign tests', parent: 'bm', ticket: 220, turn: true },
  { key: 'g1', title: 'Run the map checks', parent: 'h1', ticket: 220 },
  { key: 'c1', title: 'Check the video facts', parent: 'coachOld1', project: 'Learning' },
  { key: 't1', title: 'Draw the attention figure', parent: 'tutor', project: 'Learning' },
  { key: 'o1', title: 'Release notes draft' },
  { key: 'o2', title: 'Reading list cleanup', project: 'Learning' },
];
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const chats = specs.map(spec => bench.chat(spec.key, spec.title, 6));
const chat = (key: string) => bench.chats.get(key)!;
await bench.listen(dist);
await bench.service.snapshot();
const snapshot = demoSnapshot(), observed = new Date().toISOString(), base = snapshot.sessions[0];
snapshot.demo = false; snapshot.threads = []; snapshot.tickets = []; snapshot.inputRequests = []; snapshot.warnings = []; snapshot.stale = false;
snapshot.project = { title: 'Synthetic board', url: null, repository: 'sample/board' };
const coachLine = { id: 'local_coach', currentSessionId: chat('coach').id, previousSessionIds: [chat('coachOld1').id, chat('coachOld2').id], source: 'Claude Desktop session registry' };
snapshot.sessions = chats.map((c, i): AgentSession => {
  const spec = specs[i], parent = spec.parent ? chat(spec.parent) : null, project = spec.project ?? 'Board';
  return { ...base, id: c.id, nativeId: c.nativeId, provider: 'claude', source: 'claude', title: c.title, nativeName: c.title, nativeTitle: c.title,
    state: 'unknown', observation: 'history', directory: c.directory, branch: null, threadIds: [], nativeSignal: null, observedAt: observed,
    lastActivityAt: spec.key.startsWith('coachOld') ? at(60 * 24 * (spec.key === 'coachOld1' ? 14 : 17)) : at(10 + i * 7),
    project: { id: project.toLowerCase(), name: project, root: c.directory, source: 'cwd' },
    capabilities: { send: false, attach: false, resume: true, switchProvider: false },
    ...(spec.key === 'coach' || spec.key.startsWith('coachOld') ? { desktopConversation: coachLine } : {}),
    ...(parent ? { spawnedBy: { parentSessionId: parent.id, parentNativeId: parent.nativeId, childRef: c.nativeId, address: 'conversation', relation: 'spawn', source: 'Claude Agent tool_use and child sidecar' } } : {}) };
});
(bench.service.mainAgents as any).roles = () => [];
const looks = [['oat', 'headset'], ['rose', 'whistle'], ['blue', 'book']] as const;
for (const [i, key] of ['bm', 'coach', 'tutor'].entries()) {
  const added = bench.service.mainAgents.add({ requestId: randomUUID(), sessionId: chat(key).id, label: key === 'bm' ? 'Board manager' : key === 'coach' ? 'Coach' : 'Tutor' }, snapshot.sessions[specs.findIndex(s => s.key === key)]);
  bench.service.mainAgents.appearance(added.entries.at(-1)!.id, { requestId: randomUUID(), expectedVersion: added.version, label: added.entries.at(-1)!.label, colour: looks[i][0], accessory: looks[i][1] });
}
const ticket = { id: 'github:sample:220', title: 'Agents page redesign', number: 220, repository: 'sample/board', url: 'https://github.com/sample/board/issues/220', aliases: [] };
for (const spec of specs.filter(s => s.ticket)) {
  const id = chat(spec.key).id;
  const a: WorkAssignment = { id: randomUUID(), sessionId: id, ticketId: ticket.id, ticket, role: 'implementer', revision: 1, lifecycle: 'active',
    source: { kind: 'native-tool', actorSessionId: id, ref: 'synthetic' }, createdAt: at(120), updatedAt: at(60), endedAt: null, endReason: null, nextAssignmentId: null, declaration: null, result: null };
  bench.store.db.prepare('INSERT INTO work_assignments VALUES(?,?,?,?,?)').run(a.id, a.sessionId, a.ticketId, a.lifecycle, JSON.stringify(a));
}
const observation = (id: string) => ({ sessionId: id, state: 'working' as const, since: at(20), evidence: { source: 'Board-owned native turn', ref: 'synthetic', observedAt: new Date().toISOString() }, expiresAt: new Date(Date.now() + 30000).toISOString(), reason: null });
const workTickets: WorkTicket[] = [{ ticket: { ...ticket, status: 'In progress', projects: [] }, agents: [], endedAgents: [], requests: [], related: [], artifacts: [], courses: [] }];
const work = (): WorkSnapshot => ({ observedAt: new Date().toISOString(), observationMaxAgeMs: 30000, tickets: workTickets,
  sessions: snapshot.sessions.map((s, i) => ({ sessionId: s.id, name: s.title, provider: s.provider, parent: null, root: { sessionId: s.id, name: s.title, provider: s.provider }, navigation: { sessionId: s.id, kind: 'native-conversation', parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' }, tickets: [], artifacts: [], runtimeObservation: specs[i].working ? observation(s.id) : null })),
  counts: { agentsByStatus: { working: 2, 'needs-owner': 0, 'waiting-agent': 0, blocked: 0, idle: 0, unknown: 0 }, activeAssignments: 3, ticketsWithAgents: 1, openRequests: 0, ticketsWithOpenRequests: 0, coordinatedAgents: 3 }, warnings: [], index: { entities: [], relations: [], unresolved: [] } });
bench.service.workspaceView.get = async () => snapshot;
bench.service.workSnapshot = async () => work();
// Only some agents have a Board-recorded turn: the others are in the window by their native activity today.
specs.forEach((spec, i) => {
  if (!spec.turn) return;
  const turn = { id: randomUUID(), requestId: randomUUID(), sessionId: chats[i].id, nativeId: chats[i].nativeId, provider: 'claude', status: 'completed', text: 'Synthetic step', reply: 'Step recorded.', activity: [], startedAt: at(90 - i * 3), finishedAt: at(80 - i * 3), error: null };
  bench.store.db.prepare('INSERT INTO native_chat_turns(id,request_id,session_id,input_hash,payload,owner_pid) VALUES(?,?,?,?,?,NULL)').run(turn.id, turn.requestId, turn.sessionId, 'synthetic', JSON.stringify(turn));
});
const transport: RoomTransport = { wake: async () => 'queued', status: () => 'queued', withdraw: () => {}, turn: () => null };
(bench.service.rooms as any).transport = transport;
bench.service.rooms.useForks({ fork: async id => ({ sessionId: `copy-${id}` }) });

/* ── Helpers ── */
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const errors: string[] = [], captured: string[] = [], passed: string[] = [];
const until = async (check: () => Promise<boolean> | boolean, label: string, ms = 12000) => { const deadline = Date.now() + ms; while (!await check()) { if (Date.now() > deadline) throw Error(`Timed out: ${label}`); await new Promise(r => setTimeout(r, 40)); } };
const raw = /\b(?:claude|codex):[^\s]+|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i;
async function shot(page: Page, name: string) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${name}: page overflow`);
  assert.doesNotMatch(await page.locator('body').innerText(), raw, `${name}: raw identifier`);
  if (out) { const file = `after-${name}.png`; await page.screenshot({ path: join(out, file) }); captured.push(file); }
}
async function context(width: number, theme: 'light' | 'dark', observer = false): Promise<BrowserContext> {
  bench.resetDisplay({ 'master-board.theme': theme });
  const ctx = await browser!.newContext({ viewport: { width, height: width > 700 ? 900 : 844 }, colorScheme: theme, reducedMotion: 'reduce', hasTouch: width <= 700 });
  await ctx.addInitScript('globalThis.__name = value => value;');
  await ctx.addInitScript(t => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', t); }, theme);
  if (observer) await ctx.addCookies([{ name: 'mb_observer', value: '1', url: bench.base }]);
  await ctx.route(/\/api\/workspace(?:\?|$)/, route => route.fulfill({ json: snapshot }));
  await ctx.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: work() }));
  return ctx;
}
const center = async (page: Page, selector: string) => { const box = (await page.locator(selector).first().boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
/** A real mouse drag through points, with the button held. */
async function drawPath(page: Page, points: { x: number; y: number }[], during?: () => Promise<void>) {
  await page.mouse.move(points[0].x, points[0].y); await page.mouse.down();
  for (let i = 1; i < points.length; i += 1) { const a = points[i - 1], b = points[i]; for (let s = 1; s <= 6; s += 1) await page.mouse.move(a.x + (b.x - a.x) * s / 6, a.y + (b.y - a.y) * s / 6); }
  if (during) await during();
  await page.mouse.up();
}
async function carry(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, hold = 0, during?: () => Promise<void>) {
  await page.mouse.move(from.x, from.y); await page.mouse.down(); if (hold) await page.waitForTimeout(hold);
  for (let i = 1; i <= 14; i += 1) await page.mouse.move(from.x + (to.x - from.x) * i / 14, from.y + (to.y - from.y) * i / 14);
  await page.mouse.move(to.x + 2, to.y + 2);
  if (during) await during();
  await page.mouse.up();
}
const id = (key: string) => chat(key).id;
const nodeSel = (key: string) => `[data-node="${id(key)}"]`;
const depthTo = async (page: Page, label: RegExp) => { await page.getByRole('button', { name: /^Depth:/ }).click(); await page.getByRole('menuitemradio', { name: label }).click(); };


/* ── Map helpers: world coordinates of a node, the saved set ── */
const placesNow = async () => (await (await fetch(`${bench.base}/api/agents/map-positions`)).json()) as { version: number; positions: Record<string, { x: number; y: number }> };
const leftTop = async (page: Page, selector: string) => page.locator(selector).first().evaluate(el => ({ x: parseFloat((el as HTMLElement).style.left), y: parseFloat((el as HTMLElement).style.top) }));
const scale = async (page: Page) => Number(await page.locator('.map-canvas').getAttribute('data-scale'));
const edges = async (page: Page) => page.locator('.map-edges path').evaluateAll(paths => paths.map(p => p.getAttribute('d')).join('|'));
const near = (a: number, b: number, label: string, tolerance = 2) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} ≈ ${b}`);
async function open(page: Page, query = '') {
  await page.goto(`${bench.base}/agents?view=map${query}`); await page.locator('[data-map-ready="true"]').waitFor(); await page.locator('[data-node]').first().waitFor(); await page.waitForTimeout(300);
}
const grip = async (page: Page, key: string) => center(page, `${nodeSel(key)} .map-node__text strong`);

try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  /* ── 1440 light: place, region, pan, Group tool, reset ── */
  {
    const ctx = await context(1440, 'light'), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await open(page);
    await shot(page, 'auto-1440-light');
    const s = await scale(page), lines = await page.locator('.map-edges path').count();
    const h2Before = await leftTop(page, nodeSel('h2')), regionBefore = await leftTop(page, '[data-region="github:sample:220"]');

    // Drag a helper out of its ticket region: it moves under the pointer, its lines follow live, a line keeps it linked to its region.
    const from = await grip(page, 'h2'), to = { x: from.x + 120, y: from.y + 330 };
    const edgesBefore = await edges(page);
    await carry(page, from, to, 0, async () => {
      assert.ok(await page.locator(`${nodeSel('h2')}.is-dragging`).count() === 1, 'the node lifts while dragged');
      const live = await leftTop(page, nodeSel('h2'));
      assert.ok(live.y > h2Before.y + 200 / s, 'it follows the pointer');
      assert.notEqual(await edges(page), edgesBefore, 'lines follow live');
      await shot(page, 'dragging-1440-light');
    });
    const h2After = await leftTop(page, nodeSel('h2'));
    near(h2After.x - h2Before.x, (to.x + 2 - from.x) / s, 'x moved by the pointer', 3); near(h2After.y - h2Before.y, (to.y + 2 - from.y) / s, 'y moved by the pointer', 3);
    await until(async () => (await page.locator('.map-edges path').count()) === lines + 1, 'a line from its region to the placed agent');
    await until(async () => Boolean((await placesNow()).positions[id('h2')]), 'saved on the Board');
    assert.equal(await page.locator('.chat-panel').count(), 0, 'a drag opens no chat');
    // It survives a reload.
    await open(page);
    const reloaded = await leftTop(page, nodeSel('h2'));
    near(reloaded.x, h2After.x, 'reload x', 1); near(reloaded.y, h2After.y, 'reload y', 1);
    await shot(page, 'placed-1440-light');
    passed.push('place: a helper dragged out of its region moves with the pointer, its lines follow live, a line keeps it linked; it survives a reload');

    // Drag the ticket region by its label: the region and the agents inside it move together; the placed agent stays.
    const label = '[data-region-label="github:sample:220"]';
    const inside = await Promise.all(['h1', 'g1'].map(key => leftTop(page, nodeSel(key))));
    const s2 = await scale(page), lfrom = await center(page, label), lto = { x: lfrom.x + 260, y: lfrom.y + 40 };
    await carry(page, lfrom, lto);
    const dx = (lto.x + 2 - lfrom.x) / s2, dy = (lto.y + 2 - lfrom.y) / s2;
    const regionAfter = await leftTop(page, '[data-region="github:sample:220"]');
    near(regionAfter.x - regionBefore.x, dx, 'region x', 3); near(regionAfter.y - regionBefore.y, dy, 'region y', 3);
    for (const [i, key] of ['h1', 'g1'].entries()) { const now = await leftTop(page, nodeSel(key)); near(now.x - inside[i].x, dx, `${key} x`, 3); near(now.y - inside[i].y, dy, `${key} y`, 3); }
    const h2Still = await leftTop(page, nodeSel('h2')); near(h2Still.x, reloaded.x, 'the agent placed outside stays', 1);
    await until(async () => Boolean((await placesNow()).positions['region:github:sample:220']), 'region saved');
    await shot(page, 'region-moved-1440-light');
    passed.push('region: dragging a cluster label moves the region and its agents; an agent placed outside stays');

    // A drag on the background pans: the view moves, no node does, nothing is saved.
    const version = (await placesNow()).version, world = await page.locator('.map-world').getAttribute('style'), h1 = await leftTop(page, nodeSel('h1'));
    const canvasBox = (await page.locator('.map-canvas').boundingBox())!;
    let empty = { x: canvasBox.x + canvasBox.width - 330, y: canvasBox.y + 30 };
    assert.equal(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('[data-node],[data-group],[data-region],.map-overlay')), empty), false, 'an empty spot');
    await carry(page, empty, { x: empty.x - 200, y: empty.y + 120 });
    assert.notEqual(await page.locator('.map-world').getAttribute('style'), world, 'the view panned');
    assert.deepEqual(await leftTop(page, nodeSel('h1')), h1, 'no node moved');
    await page.waitForTimeout(300); assert.equal((await placesNow()).version, version, 'nothing saved');
    passed.push('pan: a background drag pans, no node moves, nothing is saved');

    // Group tool: select two agents, drag one of them: both move together.
    await page.getByRole('button', { name: 'Fit', exact: true }).click();
    await page.getByRole('button', { name: 'Group', exact: true }).click();
    await page.locator(nodeSel('t1')).click(); await page.locator(nodeSel('c1')).click();
    await until(async () => /2 selected/.test(await page.locator('.map-selbar').innerText()), 'two selected');
    const pair = await Promise.all(['t1', 'c1'].map(key => leftTop(page, nodeSel(key)))), s3 = await scale(page);
    const pfrom = await grip(page, 't1'), pto = { x: pfrom.x - 90, y: pfrom.y + 160 };
    await carry(page, pfrom, pto);
    for (const [i, key] of ['t1', 'c1'].entries()) { const now = await leftTop(page, nodeSel(key)); near(now.x - pair[i].x, (pto.x + 2 - pfrom.x) / s3, `${key} x`, 3); near(now.y - pair[i].y, (pto.y + 2 - pfrom.y) / s3, `${key} y`, 3); }
    assert.match(await page.locator('.map-selbar').innerText(), /2 selected/, 'the selection stays');
    await until(async () => { const p = (await placesNow()).positions; return Boolean(p[id('t1')] && p[id('c1')]); }, 'both saved');
    await shot(page, 'group-move-1440-light');
    await page.getByRole('button', { name: 'Clear', exact: true }).click(); await page.keyboard.press('Escape');
    passed.push('group tool: dragging one of two selected agents moves both; a click still selects');

    // Reset positions returns to the automatic layout; Undo brings the places back.
    const saved = (await placesNow()).positions;
    await page.getByRole('button', { name: 'Reset positions', exact: true }).click();
    await until(async () => Object.keys((await placesNow()).positions).length === 0, 'reset on the Board');
    const reset = await leftTop(page, nodeSel('h2')); near(reset.x, h2Before.x, 'h2 back x', 1); near(reset.y, h2Before.y, 'h2 back y', 1);
    const toast = page.locator('.toast', { hasText: 'Positions reset' }); await toast.waitFor();
    await shot(page, 'reset-toast-1440-light');
    await toast.getByRole('button', { name: 'Undo', exact: true }).click();
    await until(async () => JSON.stringify((await placesNow()).positions) === JSON.stringify(saved), 'undo restores every place');
    const undone = await leftTop(page, nodeSel('h2')); near(undone.x, reloaded.x, 'h2 placed again', 1);
    passed.push('reset: Reset positions returns to the automatic layout with a "Positions reset · Undo" toast; Undo restores the places');
    await ctx.close();
  }
  /* ── Dark picture ── */
  {
    const ctx = await context(1440, 'dark'), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await open(page); await shot(page, 'placed-1440-dark');
    await ctx.close();
  }
  /* ── Observer: read only ── */
  {
    const ctx = await context(1440, 'light', true), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await open(page, '&observer=1');
    const before = await placesNow(), at = await leftTop(page, nodeSel('h1'));
    const from = await grip(page, 'h1');
    await carry(page, from, { x: from.x + 150, y: from.y + 150 });
    await page.waitForTimeout(400);
    assert.deepEqual(await leftTop(page, nodeSel('h1')), at, 'observer: the node does not move (the view pans)');
    assert.equal((await placesNow()).version, before.version, 'observer: nothing saved');
    assert.equal(await page.getByRole('button', { name: 'Reset positions' }).count(), 0, 'observer: no Reset positions');
    passed.push('observer: a drag on a node pans, nothing moves or saves, no Reset positions');
    await ctx.close();
  }
  /* ── Phone: a long-press lifts a node, a drag moves it; a one-finger drag on the background pans ── */
  {
    const ctx = await context(390, 'light'), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await open(page); await shot(page, 'placed-390-light');
    const cdp = await ctx.newCDPSession(page);
    const touch = (type: string, x: number, y: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const version = (await placesNow()).version;
    // One finger on the background pans.
    const box = (await page.locator('.map-canvas').boundingBox())!, h1 = await leftTop(page, nodeSel('h1')), world = await page.locator('.map-world').getAttribute('style');
    const spot = await page.evaluate(({ x, y, w, h }) => { for (let yy = y + 20; yy < y + h - 80; yy += 15) for (let xx = x + 20; xx < x + w - 20; xx += 15) { const el = document.elementFromPoint(xx, yy); if (el?.classList.contains('map-canvas') || el?.classList.contains('map-world')) return { x: xx, y: yy }; } return null; }, { x: box.x, y: box.y, w: box.width, h: box.height });
    assert.ok(spot, 'an empty spot on the phone map');
    await touch('touchStart', spot!.x, spot!.y); for (let i = 1; i <= 8; i++) await touch('touchMove', spot!.x - i * 10, spot!.y + i * 8); await touch('touchEnd', 0, 0);
    assert.notEqual(await page.locator('.map-world').getAttribute('style'), world, 'phone: the view panned');
    assert.deepEqual(await leftTop(page, nodeSel('h1')), h1, 'phone: no node moved');
    // Long-press a node, then drag it.
    const target = await grip(page, 'h1'), s = await scale(page);
    await touch('touchStart', target.x, target.y); await page.waitForTimeout(650);
    assert.equal(await page.locator(`${nodeSel('h1')}.is-dragging`).count(), 1, 'phone: the node lifts after a long-press');
    for (let i = 1; i <= 10; i++) await touch('touchMove', target.x + i * 6, target.y + i * 12);
    await shot(page, 'phone-dragging-390-light');
    await touch('touchEnd', 0, 0);
    const moved = await leftTop(page, nodeSel('h1'));
    near(moved.x - h1.x, 60 / s, 'phone x', 3); near(moved.y - h1.y, 120 / s, 'phone y', 3);
    await until(async () => (await placesNow()).version > version, 'phone: saved');
    assert.equal(await page.locator('.map-selbar').count(), 0, 'phone: a lifted node that moves is not selected');
    // A long-press without a move still selects.
    const other = await grip(page, 'h2');
    await touch('touchStart', other.x, other.y); await page.waitForTimeout(650); await touch('touchEnd', 0, 0);
    await until(async () => (await page.locator('.map-selbar').count()) === 1, 'phone: long-press and let go selects');
    await shot(page, 'phone-moved-390-light');
    passed.push('phone: one finger on the background pans; long-press then drag moves a node and saves it; long-press and let go still selects');
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.log(`PASS: ${passed.length} checks, ${captured.length} captures.\n- ${passed.join('\n- ')}`);
  if (out) writeFileSync(join(out, 'checks.json'), JSON.stringify({ captured, passed, errors, benchOnly: true }, null, 2));
} finally { await browser?.close(); await bench.stop(); }
