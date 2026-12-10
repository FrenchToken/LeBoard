import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page, type BrowserContext } from 'playwright-core';
import type { AgentSession } from '../../shared/contracts';
import type { WorkSnapshot, WorkAssignment, WorkTicket } from '../../shared/work';
import type { RoomTransport } from '../../server/rooms';

// Synthetic bench only (#220, Agents Map v2). No native model, real service, account or personal file.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/agents-map-v2.ts --no-write -- --out /private/tmp/agents-map-v2
// Checks with real pointer input: one Coach everywhere, every main agent's helpers, Depth, All agents, the Group tool
// (clicks and a free lasso), a group node on the Map, a character dropped on a docked group chat or a one-agent chat.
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

try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  let roomId = '';
  /* ── 1440 light: every behaviour, real pointer input ── */
  {
    const ctx = await context(1440, 'light'), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/agents?view=map`); await page.locator('[data-map-ready="true"]').waitFor(); await page.locator('[data-node]').first().waitFor();
    const node = (key: string) => page.locator(nodeSel(key));
    // One node per main agent; every main agent's helpers, also one started from an earlier Coach session.
    await until(async () => (await node('c1').count()) === 1 && (await node('t1').count()) === 1, 'Coach and Tutor helpers');
    for (const key of ['coachOld1', 'coachOld2', 'o1', 'o2']) assert.equal(await node(key).count(), 0, `${key} not shown with + their helpers`);
    assert.equal(await page.locator('.map-node--main').count(), 3, 'three main agents, one Coach');
    for (const key of ['h1', 'h2', 'g1']) assert.equal(await node(key).count(), 1, `${key} shown`);
    await shot(page, 'map-1440-light');
    passed.push('map: one Coach; + their helpers shows Board manager’s, Coach’s (from an earlier session) and Tutor’s helpers');

    // Depth: Level 1 main agents only, Level 2 direct helpers, Level 3+ all.
    await depthTo(page, /^Level 1/); await until(async () => (await page.locator('[data-node]').count()) === 3, 'level 1');
    await depthTo(page, /^Level 2/); await until(async () => (await node('h1').count()) === 1 && (await node('g1').count()) === 0, 'level 2');
    await depthTo(page, /^Level 3\+/); await until(async () => (await node('g1').count()) === 1, 'level 3+');
    passed.push('depth: Level 1 shows main agents, Level 2 adds direct helpers, Level 3+ adds deeper helpers');

    // All agents adds the other chats, also those with no Board-recorded turn.
    await page.getByRole('radio', { name: 'All agents', exact: true }).click();
    await until(async () => (await node('o1').count()) === 1 && (await node('o2').count()) === 1, 'other chats');
    assert.equal(await node('coachOld1').count(), 0, 'an earlier Coach session is never another agent');
    await shot(page, 'map-all-1440-light');
    await page.getByRole('radio', { name: '+ their helpers', exact: true }).click();
    await until(async () => (await node('o1').count()) === 0, 'back to helpers');
    passed.push('all agents: adds the conversations without a main agent, never an earlier session');

    // Group tool: click three agents, start a group; it is a Room, docked, and drawn on the Map.
    await page.getByRole('button', { name: 'Fit', exact: true }).click();
    await page.getByRole('button', { name: 'Group', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: 'Group', exact: true }).getAttribute('aria-pressed'), 'true');
    for (const key of ['bm', 'c1', 't1']) await node(key).click();
    await until(async () => /3 selected/.test(await page.locator('.map-selbar').innerText()), 'three selected');
    assert.equal(await page.locator('.chat-panel').count(), 0, 'a click with the Group tool selects, it does not open a chat');
    assert.equal(await page.locator('.map-node.is-selected').count(), 3, 'a check on each');
    await shot(page, 'group-select-1440-light');
    await page.getByRole('button', { name: 'Start a group', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Start a group' });
    await sheet.getByLabel('Name', { exact: true }).fill('Evening plan');
    await sheet.getByLabel('Task', { exact: true }).fill('Agree on tonight’s exercise and its figure. Three lines each.');
    assert.match(await sheet.locator('.circle-member', { hasText: 'Board manager' }).innerText(), /Busy now — it will read the group after its current turn/, 'a busy real agent shows the quiet note');
    await shot(page, 'group-sheet-1440-light');
    await sheet.getByRole('button', { name: 'Start group', exact: true }).click();
    await until(() => bench.service.rooms.list().some(room => room.title === 'Evening plan'), 'room created');
    roomId = bench.service.rooms.list().find(r => r.title === 'Evening plan')!.id;
    const detail = bench.service.rooms.detail(roomId);
    assert.equal(detail.members.length, 3);
    assert.equal(detail.members.find(m => m.mainSessionId === id('bm'))?.joinMode, 'direct', 'a working main agent joins as the real agent by default');
    assert.deepEqual(detail.members.map(m => m.joinMode), ['direct', 'direct', 'direct'], 'no member is a copy unless chosen');
    await page.locator(`.chat-panel--room[data-room="${roomId}"]`).waitFor();
    await until(async () => (await page.locator(`[data-group="${roomId}"]`).count()) === 1, 'group node on the map');
    await until(async () => (await page.locator('.map-node.is-grouped').count()) === 3 && (await page.locator('.map-edges__group').count()) === 3, 'outlines and lines to the group');
    assert.equal(await page.getByRole('button', { name: 'Group', exact: true }).getAttribute('aria-pressed'), 'false', 'the tool turns off after the group starts');
    await page.getByRole('button', { name: 'Fit', exact: true }).click();
    await page.waitForTimeout(300);
    await shot(page, 'group-room-1440-light');
    passed.push('group tool: click three agents → Start a group → a Room, docked, a group node with an outline and a line per member');

    // A free lasso, without shift, selects the agents inside it.
    await page.getByRole('button', { name: 'Group', exact: true }).click();
    const a = (await node('h1').boundingBox())!, b = (await node('h2').boundingBox())!;
    const left = Math.min(a.x, b.x) - 14, right = Math.max(a.x + a.width, b.x + b.width) + 14, top = Math.min(a.y, b.y) - 14, bottom = Math.max(a.y + a.height, b.y + b.height) + 14;
    await drawPath(page, [{ x: left, y: top }, { x: right, y: top + 6 }, { x: right + 4, y: bottom }, { x: left + 8, y: bottom - 4 }, { x: left, y: top + 2 }], async () => {
      assert.equal(await page.locator('.map-free polygon').count(), 1, 'the lasso is drawn as it goes'); await shot(page, 'lasso-drawing-1440-light'); });
    await until(async () => /2 selected/.test(await page.locator('.map-selbar').innerText()), 'lasso selects two');
    assert.ok(await node('h1').evaluate(el => el.classList.contains('is-selected')) && await node('h2').evaluate(el => el.classList.contains('is-selected')), 'the two inside');
    await shot(page, 'lasso-1440-light');
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await page.keyboard.press('Escape');
    await until(async () => await page.getByRole('button', { name: 'Group', exact: true }).getAttribute('aria-pressed') === 'false', 'Esc leaves the tool');
    passed.push('group tool: a free lasso without shift selects the agents inside it; Esc leaves the tool');

    // Drag a character onto the docked group chat: it joins, with a drop highlight and a "joined" line.
    await page.getByRole('button', { name: 'Fit', exact: true }).click();
    const room = `.chat-panel--room[data-room="${roomId}"]`;
    await carry(page, await center(page, `${nodeSel('h2')} .agent-character`), await center(page, room), 0, async () => {
      await until(async () => (await page.locator(`${room}.is-drop`).count()) === 1, 'drop highlight');
      await shot(page, 'drag-to-group-1440-light');
    });
    await until(() => bench.service.rooms.detail(roomId).members.some(m => m.mainSessionId === id('h2')), 'member added');
    assert.equal(bench.service.rooms.detail(roomId).members.find(m => m.mainSessionId === id('h2'))?.joinMode, 'direct');
    await until(async () => /Fix the redesign tests joined/.test(await page.locator(room).innerText()), '"joined" line in the chat', 8000);
    assert.equal(await page.locator('.chat-panel').count(), 1, 'a drag does not open the dragged agent’s chat');
    await until(async () => (await page.locator('.map-node.is-grouped').count()) === 4 && (await page.locator('.map-edges__group').count()) === 4, 'the new member gets its outline and line');
    await page.waitForTimeout(300);
    await shot(page, 'dropped-joined-1440-light');
    passed.push('drag: a character dropped on the docked group chat joins it (same Rooms route) with a "joined" line');
    // The "joined" line offers "Make it a copy": the real agent leaves, a copy of it joins.
    await page.locator(room).getByRole('button', { name: 'Make it a copy', exact: true }).click();
    await until(() => bench.service.rooms.detail(roomId).members.find(m => m.mainSessionId === id('h2'))?.joinMode === 'fork', 'the dropped agent becomes a copy');
    assert.equal(bench.service.rooms.detail(roomId).members.filter(m => m.mainSessionId === id('h2')).length, 1, 'one member, now a copy');
    await until(async () => /joins as a copy/.test(await page.locator(room).innerText()), '"joins as a copy" line', 8000);
    passed.push('drag: the "joined" line offers "Make it a copy", which swaps the real agent for a copy');

    // Drop onto a one-agent chat: it offers a group with both.
    await page.locator(room).getByRole('button', { name: 'Minimise', exact: true }).click();
    await node('h1').click(); const h1Panel = `.chat-panel[data-chat="${id('h1')}"]`; await page.locator(h1Panel).waitFor();
    await carry(page, await center(page, `${nodeSel('t1')} .agent-character`), await center(page, h1Panel));
    await until(async () => /Start a group with Mock up the agents map and Draw the attention figure\?/.test(await page.locator(h1Panel).innerText()), 'offer');
    await page.locator(h1Panel).getByRole('button', { name: 'Start a group', exact: true }).click();
    const offerSheet = page.getByRole('dialog', { name: 'Start a group' });
    await offerSheet.waitFor();
    assert.match(await offerSheet.innerText(), /Members · 2/);
    await shot(page, 'drop-offer-1440-light');
    await offerSheet.getByRole('button', { name: 'Cancel', exact: true }).click();
    passed.push('drag: a character dropped on a one-agent chat offers "Start a group with X and Y"');

    // The Team tiles: hold Tutor's character and drop it on the docked group chat.
    await page.locator('.chat-chip__button').first().click(); await page.locator(room).waitFor();
    await page.getByRole('link', { name: 'Team', exact: true }).click(); await page.locator('.team-tile').first().waitFor();
    await page.locator(room).waitFor();
    await carry(page, await center(page, '[data-grip^="main:"] >> nth=2'), await center(page, room), 450);
    await until(() => bench.service.rooms.detail(roomId).members.some(m => m.mainSessionId === id('tutor')), 'tile dropped joins');
    await until(async () => /Tutor joined/.test(await page.locator(room).innerText()), 'tile "joined" line', 8000);
    passed.push('drag: a Team tile’s character dropped on the docked group chat joins it');

    // New group picker: Coach once, as a main agent; no earlier Coach session.
    await page.getByRole('button', { name: 'New', exact: true }).click(); await page.getByRole('menuitem', { name: 'Group', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New group' }); await dialog.waitFor();
    await dialog.getByRole('searchbox', { name: 'Search sessions' }).fill('coach');
    await until(async () => (await dialog.locator('.group-pick').count()) === 1, 'one Coach row');
    assert.equal(await dialog.locator('.group-pick--main').count(), 1);
    assert.match(await dialog.locator('.group-pick--main').innerText(), /Coach[\s\S]*Main agent · 2 earlier sessions/);
    await shot(page, 'new-group-coach-1440-light');
    await dialog.getByRole('searchbox', { name: 'Search sessions' }).fill('');
    await until(async () => (await dialog.locator('.group-pick--main').count()) === 3, 'three main agents');
    assert.equal(await dialog.locator('.group-pick', { hasText: 'Coach · La Régie' }).count(), 0, 'no earlier Coach session row');
    passed.push('new group: each main agent once with its character; earlier sessions folded ("2 earlier sessions")');
    // Each chosen row joins as the real agent by default; Copy on one row makes a fork for that member only.
    await dialog.locator('.group-pick--main', { hasText: 'Board manager' }).click();
    await dialog.locator('.group-pick--main', { hasText: 'Tutor' }).click();
    assert.equal(await dialog.getByRole('radio', { name: 'Real agent', checked: true }).count(), 2, 'two chosen rows, both Real agent');
    assert.match(await dialog.locator('.group-pick-wrap', { hasText: 'Board manager' }).innerText(), /Busy now — it will read the group after its current turn/);
    await dialog.getByRole('radiogroup', { name: /Tutor/ }).getByRole('radio', { name: 'Copy', exact: true }).click();
    assert.ok(!(await dialog.innerText()).includes('Each agent joins as a copy'), 'no "joins as a copy" note');
    await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill('Picker joins');
    await dialog.getByRole('textbox', { name: 'First message', exact: true }).fill('Say hello in one line.');
    await shot(page, 'new-group-joins-1440-light');
    await dialog.getByRole('button', { name: 'Create group', exact: true }).click();
    await until(() => bench.service.rooms.list().some(r => r.title === 'Picker joins'), 'picker room created');
    const picked = bench.service.rooms.detail(bench.service.rooms.list().find(r => r.title === 'Picker joins')!.id);
    assert.equal(picked.members.find(m => m.mainSessionId === id('bm'))?.joinMode, 'direct', 'a busy main agent joins as the real agent');
    assert.equal(picked.members.find(m => m.mainSessionId === id('tutor'))?.joinMode, 'fork', 'the row set to Copy joins as a copy');
    passed.push('new group: each row defaults to Real agent (busy note on a busy one); Copy on one row makes a fork for that member only');
    await ctx.close();
  }
  /* ── Pictures: dark and phone ── */
  for (const [width, theme] of [[1440, 'dark'], [390, 'light']] as const) {
    const ctx = await context(width, theme), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/agents?view=map`); await page.locator('[data-map-ready="true"]').waitFor(); await page.locator('[data-node]').first().waitFor(); await page.waitForTimeout(500);
    await until(async () => (await page.locator(`[data-group="${roomId}"]`).count()) === 1, 'group node');
    await shot(page, `map-${width}-${theme}`);
    await page.getByRole('button', { name: 'Group', exact: true }).click();
    const nodes = page.locator('.map-node:not(.map-node--main)');
    if (width === 390) { await nodes.nth(0).tap(); await nodes.nth(1).tap(); } else { await nodes.nth(0).click(); await nodes.nth(1).click(); }
    await until(async () => /2 selected/.test(await page.locator('.map-selbar').innerText()), 'two selected');
    for (const overlay of ['.map-selbar', '.map-bar']) { const box = (await page.locator(overlay).boundingBox())!; assert.ok(box.x >= 0 && box.x + box.width <= width + 1, `${overlay} on screen`); }
    await shot(page, `group-select-${width}-${theme}`);
    await ctx.close();
  }
  /* ── Observer: read only ── */
  {
    const ctx = await context(1440, 'light', true), page = await ctx.newPage();
    await page.goto(`${bench.base}/agents?view=map&observer=1`); await page.locator('[data-map-ready="true"]').waitFor();
    assert.ok(await page.getByRole('button', { name: 'Group', exact: true }).isDisabled(), 'observer: no Group tool');
    await page.locator(`[data-group="${roomId}"]`).click(); await page.locator('.chat-panel--room').waitFor();
    const before = bench.service.rooms.detail(roomId).members.length;
    await carry(page, await center(page, `${nodeSel('g1')} .agent-character`), await center(page, '.chat-panel--room'));
    await page.waitForTimeout(800);
    assert.equal(bench.service.rooms.detail(roomId).members.length, before, 'observer: a drag adds nobody');
    assert.equal(await page.locator('.chat-panel--room.is-drop').count(), 0);
    passed.push('observer: no Group tool, a drag onto a group chat adds nobody');
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.log(`PASS: ${passed.length} checks, ${captured.length} captures.\n- ${passed.join('\n- ')}`);
  if (out) writeFileSync(join(out, 'checks.json'), JSON.stringify({ captured, passed, errors, benchOnly: true }, null, 2));
} finally { await browser?.close(); await bench.stop(); }
