import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page, type BrowserContext } from 'playwright-core';
import type { AgentSession } from '../../shared/contracts';
import type { WorkSnapshot, WorkAssignment, WorkTicket } from '../../shared/work';
import type { RoomTransport } from '../../server/rooms';

// Synthetic bench only (#220, Agents canvas). No native model, real service, account or personal file.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/agents-canvas-build.ts --no-write -- --out /private/tmp/agents-canvas
// `--before`: captures only, for a build of the base commit placed in the bench dist (run with --no-build).
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat bench launcher.');
const { Bench } = await import('../chat-bench/server');
const { demoSnapshot } = await import('../../server/demo');
const bench = new Bench(home), before = process.argv.includes('--before');
const dist = resolve(process.env.CHAT_BENCH_DIST!);
const outArg = process.argv.indexOf('--out'), out = outArg < 0 ? null : resolve(process.argv[outArg + 1]);
if (out) mkdirSync(out, { recursive: true });
await bench.start(dist);

/* ── Synthetic crew, shaped like a real Board: three main agents, helpers on tickets, conversations without a main agent ── */
type Spec = { key: string; title: string; parent?: number; ticket?: number; working?: boolean; project?: string; ended?: boolean };
const specs: Spec[] = [
  { key: 'bm', title: 'Board manager', working: true, project: 'Board' },
  { key: 'coach', title: 'Coach', project: 'Learning' },
  { key: 'tutor', title: 'Tutor', project: 'Learning' },
  { key: 'h1', title: 'Mock up the agents canvas', parent: 0, ticket: 220, working: true },
  { key: 'h2', title: 'Fix the redesign tests', parent: 0, ticket: 220 },
  { key: 'h3', title: 'Fix the Work board ticket drag', parent: 0, ticket: 218, working: true },
  { key: 'h4', title: 'Build the Work board lanes', parent: 0, ticket: 218, ended: true },
  { key: 'h5', title: 'Build group slice A server', parent: 0, ticket: 194 },
  { key: 'h6', title: 'Build group slice B client', parent: 0, ticket: 194 },
  { key: 'h7', title: 'Scout the group chat design', parent: 0, ticket: 194 },
  { key: 'h8', title: 'Move scheduled jobs to one runner', parent: 0, working: true },
  { key: 'c1', title: 'Check the video facts', parent: 1, project: 'Learning' },
  { key: 'o1', title: 'Comment thread review', ticket: 128, working: true },
  { key: 'o2', title: 'Release notes draft' },
  { key: 'o3', title: 'Reading list cleanup', project: 'Learning' },
];
const tickets: Record<number, { title: string; status: string }> = {
  220: { title: 'Agents page redesign', status: 'In progress' }, 218: { title: 'Work board lanes and drag', status: 'Done' },
  194: { title: 'Groups with chosen agents', status: 'Done' }, 128: { title: 'Comment threads', status: 'Done' },
};
const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const chats = specs.map(spec => bench.chat(spec.key, spec.title, 6));
// Real-looking threads: a brief, then replies, with times today.
const threads: Record<string, [role: 'user' | 'assistant', text: string, minutesAgo: number][]> = {
  bm: [['assistant', 'I started two builders in parallel with the model change.\n\n- **Ticket drag.** The earlier fix used a simulated drag.\n- **Square cards.** A mock-up runs on your tickets.', 30],
    ['user', 'For agents on the Board, each message should open one chat, one thread per agent.', 29],
    ['assistant', 'Agreed. A builder makes a mock-up on the real agents first, then we build it.\n\n**Good to know:** agent groups already exist as Rooms.', 28]],
  h3: [['user', 'Reproduce the ticket drag bug with a real mouse on a test Board. Find the cause and fix it.', 40], ['assistant', 'The drop handler read the lane before the move finished. Fixing it now.', 12]],
  h1: [['user', 'Make a mock-up of the next Agents page: docked chats, tiles you can move, a map with filters.', 50], ['assistant', 'Reading the team in observer mode.', 20]],
  coach: [['assistant', 'Your check-in is at 19:00. Bring the one result you finished today.', 300], ['user', 'Ok, I will.', 290]],
  tutor: [['assistant', 'Tonight: one exercise on attention masks, twenty minutes.', 400]],
};
for (const [key, rows] of Object.entries(threads)) {
  const chat = bench.chats.get(key)!;
  writeFileSync(chat.path, rows.map(([role, text, ago]) => JSON.stringify({ uuid: randomUUID(), sessionId: chat.nativeId, timestamp: at(ago), cwd: chat.directory, type: role, message: { role, content: role === 'user' ? text : [{ type: 'text', text }] } })).join('\n') + '\n');
}
await bench.listen(dist);
await bench.service.snapshot();
const snapshot = demoSnapshot(), observed = new Date().toISOString(), base = snapshot.sessions[0];
snapshot.demo = false; snapshot.threads = []; snapshot.tickets = []; snapshot.inputRequests = []; snapshot.warnings = []; snapshot.stale = false;
snapshot.project = { title: 'Synthetic board', url: null, repository: 'sample/board' };
const parentOf = (spec: Spec) => spec.parent === undefined ? undefined : chats[spec.parent];
snapshot.sessions = chats.map((chat, i): AgentSession => {
  const spec = specs[i], parent = parentOf(spec), project = spec.project ?? (spec.parent === 1 ? 'Learning' : 'Board');
  return { ...base, id: chat.id, nativeId: chat.nativeId, provider: 'claude', source: 'claude', title: chat.title, nativeName: chat.title, nativeTitle: chat.title,
    state: 'unknown', observation: 'history', directory: chat.directory, branch: null, threadIds: [], nativeSignal: null, observedAt: observed, lastActivityAt: at(10 + i * 7),
    project: { id: project.toLowerCase(), name: project, root: chat.directory, source: 'cwd' },
    capabilities: { send: false, attach: false, resume: true, switchProvider: false },
    ...(parent ? { spawnedBy: { parentSessionId: parent.id, parentNativeId: parent.nativeId, childRef: chat.nativeId, address: 'conversation', relation: 'spawn', source: 'Claude Agent tool_use and child sidecar' } } : {}) };
});
(bench.service.mainAgents as any).roles = () => [];
const looks = [['oat', 'headset'], ['rose', 'whistle'], ['blue', 'book']] as const;
for (const [i, chat] of chats.slice(0, 3).entries()) {
  const added = bench.service.mainAgents.add({ requestId: randomUUID(), sessionId: chat.id, label: chat.title }, snapshot.sessions[i]);
  bench.service.mainAgents.appearance(added.entries.at(-1)!.id, { requestId: randomUUID(), expectedVersion: added.version, label: chat.title, colour: looks[i][0], accessory: looks[i][1] });
}
const ticketOf = (n: number) => ({ id: `github:sample:${n}`, title: tickets[n].title, number: n, repository: 'sample/board', url: `https://github.com/sample/board/issues/${n}`, aliases: [] });
specs.forEach((spec, i) => {
  if (!spec.ticket) return;
  const a: WorkAssignment = { id: randomUUID(), sessionId: chats[i].id, ticketId: ticketOf(spec.ticket).id, ticket: ticketOf(spec.ticket), role: 'implementer', revision: 1, lifecycle: spec.ended ? 'ended' : 'active',
    source: { kind: 'native-tool', actorSessionId: chats[i].id, ref: 'synthetic' }, createdAt: at(120), updatedAt: at(60), endedAt: spec.ended ? at(60) : null, endReason: spec.ended ? 'completed' : null,
    nextAssignmentId: null, declaration: null, result: spec.ended ? { summary: 'Done', prs: [], delivered: false } : null };
  bench.store.db.prepare('INSERT INTO work_assignments VALUES(?,?,?,?,?)').run(a.id, a.sessionId, a.ticketId, a.lifecycle, JSON.stringify(a));
});
const observation = (id: string) => ({ sessionId: id, state: 'working' as const, since: at(20), evidence: { source: 'Board-owned native turn', ref: 'synthetic', observedAt: new Date().toISOString() }, expiresAt: new Date(Date.now() + 30000).toISOString(), reason: null });
const workTickets = Object.entries(tickets).map(([n, t]): WorkTicket => ({ ticket: { ...ticketOf(Number(n)), status: t.status, projects: [] }, agents: [], endedAgents: [], requests: [], related: [], artifacts: [], courses: [] }));
const work = (): WorkSnapshot => ({ observedAt: new Date().toISOString(), observationMaxAgeMs: 30000, tickets: workTickets,
  sessions: snapshot.sessions.map((s, i) => ({ sessionId: s.id, name: s.title, provider: s.provider, parent: null, root: { sessionId: s.id, name: s.title, provider: s.provider }, navigation: { sessionId: s.id, kind: 'native-conversation', parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' }, tickets: [], artifacts: [], runtimeObservation: specs[i].working ? observation(s.id) : null })),
  counts: { agentsByStatus: { working: 4, 'needs-owner': 0, 'waiting-agent': 0, blocked: 0, idle: 0, unknown: 0 }, activeAssignments: 6, ticketsWithAgents: 4, openRequests: 0, ticketsWithOpenRequests: 0, coordinatedAgents: 6 }, warnings: [], index: { entities: [], relations: [], unresolved: [] } });
bench.service.workspaceView.get = async () => snapshot;
bench.service.workSnapshot = async () => work();
// Completed turns today feed the map's time window and its replay.
specs.forEach((spec, i) => {
  if (spec.parent === undefined && i > 2) return;
  const turn = { id: randomUUID(), requestId: randomUUID(), sessionId: chats[i].id, nativeId: chats[i].nativeId, provider: 'claude', status: 'completed', text: 'Synthetic step', reply: 'Step recorded.', activity: [], startedAt: at(90 - i * 3), finishedAt: at(80 - i * 3), error: null };
  bench.store.db.prepare('INSERT INTO native_chat_turns(id,request_id,session_id,input_hash,payload,owner_pid) VALUES(?,?,?,?,?,NULL)').run(turn.id, turn.requestId, turn.sessionId, 'synthetic', JSON.stringify(turn));
});
const wakes: string[] = [];
const transport: RoomTransport = { wake: async id => { wakes.push(id); return 'queued'; }, status: () => 'queued', withdraw: () => {}, turn: () => null };
(bench.service.rooms as any).transport = transport;
bench.service.rooms.useForks({ fork: async id => ({ sessionId: `copy-${id}` }) });

/* ── Helpers ── */
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const errors: string[] = [], captured: string[] = [], passed: string[] = [];
const until = async (check: () => Promise<boolean> | boolean, label: string, ms = 12000) => { const deadline = Date.now() + ms; while (!await check()) { if (Date.now() > deadline) throw Error(`Timed out: ${label}`); await new Promise(r => setTimeout(r, 40)); } };
const raw = /\b(?:claude|codex):[^\s]+|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i;
async function shot(page: Page, name: string) {
  if (!before) {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${name}: page overflow`);
    assert.doesNotMatch(await page.locator('body').innerText(), raw, `${name}: raw identifier`);
  }
  if (out) { const file = `${before ? 'before' : 'after'}-${name}.png`; await page.screenshot({ path: join(out, file) }); captured.push(file); }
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
const tile = (page: Page, name: string) => page.locator('.team-tile').filter({ has: page.locator('h2', { hasText: name }) });
const order = (page: Page) => page.locator('.team-tile h2').allInnerTexts();
async function dragBy(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y); await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) await page.mouse.move(from.x + (to.x - from.x) * i / 12, from.y + (to.y - from.y) * i / 12);
  await page.mouse.up();
}
const center = async (page: Page, selector: string) => { const box = (await page.locator(selector).first().boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };

try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });

  if (before) {
    for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [390, 'light']] as const) {
      const ctx = await context(width, theme), page = await ctx.newPage();
      await page.goto(`${bench.base}/agents`); await page.locator('.team-home').waitFor(); await page.waitForTimeout(800);
      await shot(page, `home-${width}-${theme}`);
      await page.goto(`${bench.base}/agents?view=map`); await page.locator('.agents-map').waitFor(); await page.waitForTimeout(800);
      await shot(page, `map-${width}-${theme}`);
      await ctx.close();
    }
    console.log(`PASS (before): ${captured.length} captures.`);
  } else {
    /* ── 1440 light: every behaviour, with real pointer input ── */
    {
      const ctx = await context(1440, 'light'), page = await ctx.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${bench.base}/agents`);
      await page.locator('.team-tile').first().waitFor();
      assert.equal(await page.locator('.team-tile').count(), 3, 'one tile per main agent');
      assert.deepEqual(await order(page), ['Board manager', 'Coach', 'Tutor']);
      await until(async () => /Board manager is working with 3 helpers\./.test(await page.locator('.team-lead').innerText()), 'team sentence');
      const bm = tile(page, 'Board manager');
      await until(async () => /Helpers working · 3/.test(await bm.innerText()), 'active helpers only');
      assert.match(await bm.innerText(), /5 earlier helpers · see them on the Map/);
      assert.doesNotMatch(await page.locator('.team-tiles').innerText(), /I’m ready|I'm ready/);
      assert.match(await bm.innerText(), /Agents page redesign · #220/);
      assert.ok(await page.locator('.team-other').isVisible(), 'Other agents below the tiles');
      await until(async () => (await bm.locator('.tile-line--message').count()) === 3, 'recent messages');
      await shot(page, 'home-1440-light');
      passed.push('home: tiles, active helper count, earlier helpers, no "I’m ready", Other agents section');

      // Docked chats open from the Map only: three panels; a fourth minimises the oldest.
      await page.goto(`${bench.base}/agents?view=map`); await page.locator('[data-map-ready="true"]').waitFor();
      const mapNode = (key: string) => page.locator(`[data-node="${bench.chats.get(key)!.id}"]`);
      await page.getByRole('radio', { name: 'All agents', exact: true }).click();
      for (const key of ['bm', 'h3', 'coach']) { await mapNode(key).click(); await page.locator(`.chat-panel[data-chat="${bench.chats.get(key)!.id}"]`).waitFor(); }
      await until(async () => (await page.locator('.chat-panel').count()) === 3, 'three panels');
      await shot(page, 'chats-1440-light');
      await mapNode('tutor').click();
      await until(async () => (await page.locator('.chat-panel').count()) === 3 && (await page.locator('.chat-chip').count()) === 1, 'fourth minimises the oldest');
      assert.match(await page.locator('.chat-chip').innerText(), /Board manager/);
      passed.push('dock (Map): three panels; a fourth minimises the oldest into a chip');
      const bmPanel = page.locator(`.chat-panel[data-chat="${chats[0].id}"]`);
      // Send in a docked chat through the fake native engine.
      const coachPanel = page.locator(`.chat-panel[data-chat="${chats[1].id}"]`);
      const started = bench.nextTurn();
      await coachPanel.locator('textarea').fill('Move the check-in to 19:30.'); await coachPanel.locator('textarea').press('Enter');
      const turn = await started; assert.equal(turn.input.nativeId, chats[1].nativeId); turn.token('Done: the check-in is at 19:30.'); turn.finish();
      await until(async () => /check-in is at 19:30/.test(await coachPanel.innerText()), 'reply in the docked chat');
      passed.push('dock: send from a docked chat reaches the native engine and the reply shows');
      // Draft kept across close and reopen; restore from the chip.
      const tutorPanel = page.locator(`.chat-panel[data-chat="${chats[2].id}"]`);
      await tutorPanel.locator('textarea').fill('Draft for later');
      await tutorPanel.getByRole('button', { name: 'Close', exact: true }).click();
      await mapNode('tutor').click();
      assert.equal(await page.locator(`.chat-panel[data-chat="${chats[2].id}"] textarea`).inputValue(), 'Draft for later');
      await page.locator(`.chat-panel[data-chat="${chats[2].id}"] textarea`).fill('');
      await page.locator('.chat-chip__button').first().click();
      await bmPanel.waitFor();
      while (await page.locator('.chat-panel').count()) await page.locator('.chat-panel').first().getByRole('button', { name: 'Close', exact: true }).click();
      while (await page.locator('.chat-chip__button').count()) { await page.locator('.chat-chip__button').first().click(); await page.locator('.chat-panel').first().getByRole('button', { name: 'Close', exact: true }).click(); }
      passed.push('dock: draft kept after close; chip restores its chat');
      await page.goto(`${bench.base}/agents`); await page.locator('.team-tile').first().waitFor();

      // Hold Tutor's character, then drag it before Board manager with the mouse; the order survives a reload.
      const grip = await center(page, '[data-grip^="main:"] >> nth=2');
      const target = await center(page, '.team-tile >> nth=0');
      await page.mouse.move(grip.x, grip.y); await page.mouse.down(); await page.waitForTimeout(400);
      for (let i = 1; i <= 12; i += 1) await page.mouse.move(grip.x + (target.x - 60 - grip.x) * i / 12, grip.y + (target.y - 80 - grip.y) * i / 12);
      await page.mouse.up();
      await until(async () => (await order(page))[0] === 'Tutor', 'dropped first');
      assert.ok(page.url().endsWith('/agents'), 'a hold and drag does not open the chat');
      await until(async () => (await (await page.request.get(`${bench.base}/api/agents/layout`)).json()).version >= 1, 'layout saved');
      await page.reload(); await page.locator('.team-tile').first().waitFor();
      await until(async () => (await order(page))[0] === 'Tutor', 'order after reload');
      passed.push('tiles: hold and drag the character reorders and survives a reload');
      // Size menu, then Reset layout.
      await tile(page, 'Coach').getByRole('button', { name: /Tile size and position/ }).click();
      await page.getByRole('menuitemradio', { name: 'Two columns wide' }).click();
      await until(async () => (await tile(page, 'Coach').getAttribute('class'))!.includes('is-wide'), 'wide tile');
      await page.reload(); await page.locator('.team-tile').first().waitFor();
      await until(async () => (await tile(page, 'Coach').getAttribute('class'))!.includes('is-wide'), 'wide after reload');
      await page.getByRole('button', { name: 'Reset layout', exact: true }).click();
      await until(async () => (await order(page)).join() === 'Board manager,Coach,Tutor', 'reset');
      await until(async () => (await tile(page, 'Board manager').getAttribute('class'))!.includes('is-normal'), 'default tiles are equal');
      passed.push('tiles: size menu persists; Reset layout returns the default');
      // A mid-drag picture for the PR.
      const grip2 = await center(page, '[data-grip^="main:"] >> nth=2'), coach = await center(page, '.team-tile >> nth=1');
      await page.mouse.move(grip2.x, grip2.y); await page.mouse.down(); await page.waitForTimeout(400);
      for (let i = 1; i <= 8; i += 1) await page.mouse.move(grip2.x + (coach.x - grip2.x) * i / 8, grip2.y + (coach.y - 40 - grip2.y) * i / 8);
      await shot(page, 'home-drag-1440-light');
      await page.keyboard.press('Escape'); await page.mouse.up();
      await ctx.close();
    }
    /* ── Map: pan, zoom, filters, clusters; circle creates a Room ── */
    {
      const ctx = await context(1440, 'light'), page = await ctx.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${bench.base}/agents?view=map`); await page.locator('[data-map-ready="true"]').waitFor(); await page.locator('[data-node]').first().waitFor();
      const id = (key: string) => bench.chats.get(key)!.id;
      const node = (key: string) => page.locator(`[data-node="${id(key)}"]`);
      // Cluster by ticket: agents on one ticket sit inside one labelled region.
      assert.ok(await page.locator('.map-region').count() >= 3, 'regions by ticket');
      const region = page.locator('.map-region', { hasText: 'Agents page redesign · #220' });
      const inside = async (key: string) => { const r = (await region.boundingBox())!, n = (await node(key).boundingBox())!; return n.x >= r.x && n.y >= r.y && n.x + n.width <= r.x + r.width + 1 && n.y + n.height <= r.y + r.height + 1; };
      assert.ok(await inside('h1') && await inside('h2'), 'both #220 helpers inside the #220 region');
      assert.equal(await node('o1').count(), 0, '+ their helpers leaves out agents without a main agent');
      await shot(page, 'map-1440-light');
      // Pan with a real drag on the background.
      const canvasBox = (await page.locator('.map-canvas').boundingBox())!;
      const before = (await node('bm').boundingBox())!;
      await dragBy(page, { x: canvasBox.x + 20, y: canvasBox.y + canvasBox.height - 120 }, { x: canvasBox.x + 220, y: canvasBox.y + canvasBox.height - 60 });
      const after = (await node('bm').boundingBox())!;
      assert.ok(Math.abs(after.x - before.x - 200) < 3 && Math.abs(after.y - before.y - 60) < 3, 'drag pans the canvas');
      // Wheel zooms around the cursor; Fit shows every agent.
      const scale = async () => Number(await page.locator('.map-canvas').getAttribute('data-scale'));
      const s0 = await scale(); await page.mouse.move(canvasBox.x + 500, canvasBox.y + 300); await page.mouse.wheel(0, -400);
      await until(async () => await scale() > s0 * 1.2, 'wheel zooms in');
      await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
      await page.getByRole('button', { name: 'Fit', exact: true }).click();
      for (const element of await page.locator('[data-node]').all()) { const b = (await element.boundingBox())!; assert.ok(b.x >= canvasBox.x - 1 && b.x + b.width <= canvasBox.x + canvasBox.width + 1 && b.y >= canvasBox.y - 1 && b.y + b.height <= canvasBox.y + canvasBox.height + 1, 'Fit shows every agent'); }
      passed.push('map: drag pans, wheel zooms, Fit shows all, clusters hold one ticket each');
      // Filters.
      await page.getByRole('radio', { name: 'Main agents', exact: true }).click();
      await until(async () => (await page.locator('[data-node]').count()) === 3, 'main agents only');
      await page.getByRole('radio', { name: 'All agents', exact: true }).click();
      await until(async () => (await node('o1').count()) === 1, 'all agents adds agents without a main agent');
      await page.getByRole('button', { name: /^Project:/ }).click(); await page.getByRole('menuitemradio', { name: /^Learning/ }).click();
      await until(async () => (await node('c1').count()) === 1 && (await node('h1').count()) === 0, 'project filter');
      await page.getByRole('button', { name: /^Project:/ }).click(); await page.getByRole('menuitemradio', { name: /^All projects/ }).click();
      await page.getByRole('button', { name: /^Ticket:/ }).click(); await page.getByRole('menuitemradio', { name: /#218$/ }).click();
      await until(async () => (await node('h3').count()) === 1 && (await node('h1').count()) === 0 && (await node('o1').count()) === 0, 'ticket filter');
      await page.getByRole('button', { name: /^Ticket:/ }).click(); await page.getByRole('menuitemradio', { name: 'All tickets', exact: true }).click();
      await page.getByRole('radio', { name: '+ their helpers', exact: true }).click();
      await page.getByRole('switch', { name: 'Cluster by ticket' }).click();
      await until(async () => (await page.locator('.map-region').count()) === 0 && (await page.locator('.map-edges path').count()) === (await page.locator('[data-node]').count()) - 3, 'no clusters: one line per helper');
      await page.getByRole('switch', { name: 'Cluster by ticket' }).click();
      await until(async () => (await page.locator('.map-region').count()) >= 3, 'clusters back');
      passed.push('map: Show, Project, Ticket filters and Cluster by ticket');
      // Circle: shift-click a main agent, shift-drag around two helpers, start a circle.
      await page.getByRole('button', { name: 'Fit', exact: true }).click();
      await node('bm').click({ modifiers: ['Shift'] });
      const a = (await node('h5').boundingBox())!, b = (await node('h6').boundingBox())!;
      await page.keyboard.down('Shift');
      await dragBy(page, { x: Math.min(a.x, b.x) - 8, y: Math.min(a.y, b.y) - 8 }, { x: Math.max(a.x + a.width, b.x + b.width) - 30, y: Math.max(a.y + a.height, b.y + b.height) - 20 });
      await page.keyboard.up('Shift');
      await until(async () => /3 selected/.test(await page.locator('.map-selbar').innerText()), 'three selected');
      assert.equal(await page.locator('.chat-panel').count(), 0, 'a shift-click selects, it does not open a chat');
      await shot(page, 'circle-select-1440-light');
      await page.getByRole('button', { name: 'Start a group', exact: true }).click();
      const sheet = page.getByRole('dialog', { name: 'Start a group' });
      await sheet.getByLabel('Name', { exact: true }).fill('Group slices review');
      await sheet.getByLabel('Task', { exact: true }).fill('Decide what a circle started on the Map sends to Rooms. Three lines each.');
      await sheet.getByRole('radiogroup', { name: /Build group slice B client/ }).getByRole('radio', { name: 'Copy', exact: true }).click();
      await shot(page, 'circle-sheet-1440-light');
      await sheet.getByRole('button', { name: 'Start group', exact: true }).click();
      await until(() => bench.service.rooms.list().some(room => room.title === 'Group slices review'), 'room created');
      const room = bench.service.rooms.list().find(r => r.title === 'Group slices review')!;
      const detail = bench.service.rooms.detail(room.id);
      assert.equal(detail.goal, 'Decide what a circle started on the Map sends to Rooms. Three lines each.');
      // Every member joins as the real agent by default, busy or not (15 Nov 2026); only the member set to Copy is a fork.
      assert.deepEqual(detail.members.map(m => m.joinMode).sort(), ['direct', 'direct', 'fork']);
      assert.equal(detail.members.filter(m => m.joinMode === 'fork').length, 1, 'Copy on one row makes a fork for that member only');
      await page.locator(`.chat-panel--room[data-room="${room.id}"]`).waitFor();
      await until(async () => /Decide what a circle/.test(await page.locator('.chat-panel--room').innerText()), 'the room thread shows its first message');
      await page.waitForTimeout(500);
      await shot(page, 'circle-room-1440-light');
      passed.push('circle: shift-click and shift-drag select; the sheet creates a Room (real agent by default, Copy per member) and opens it docked');
      // Click opens the docked chat of that agent; replay stays one button away.
      await page.locator('.chat-panel--room').getByRole('button', { name: 'Minimise', exact: true }).click();
      await node('h3').click();
      await page.locator(`.chat-panel[data-chat="${id('h3')}"]`).waitFor();
      await page.getByRole('button', { name: 'Replay', exact: true }).click(); await page.locator('.map-replay-sheet .replay-span').first().waitFor(); await page.keyboard.press('Escape');
      passed.push('map: a click opens the docked chat; Replay keeps its time bars');
      await ctx.close();
    }
    for (const [width, theme] of [[1440, 'dark'], [390, 'light']] as const) {
      const ctx = await context(width, theme), page = await ctx.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${bench.base}/agents?view=map`); await page.locator('[data-map-ready="true"]').waitFor(); await page.locator('[data-node]').first().waitFor(); await page.waitForTimeout(400);
      await shot(page, `map-${width}-${theme}`);
      if (width === 390) {
        // A long-press selects on a phone; then taps add more.
        const first = (await page.locator('[data-node]').nth(1).boundingBox())!;
        const cdp = await ctx.newCDPSession(page);
        const touch = (type: string, x: number, y: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
        await touch('touchStart', first.x + 40, first.y + 20); await page.waitForTimeout(700); await touch('touchEnd', 0, 0);
        await until(async () => (await page.locator('.map-selbar').count()) === 1, 'long-press selects');
        await page.locator('[data-node]').nth(2).tap();
        await until(async () => /2 selected/.test(await page.locator('.map-selbar').innerText()), 'tap adds one');
        for (const overlay of ['.map-zoom', '.map-selbar']) { const b = (await page.locator(overlay).boundingBox())!; assert.ok(b.x >= 0 && b.x + b.width <= 390, `${overlay} stays on screen`); }
        await shot(page, 'circle-select-390-light');
        await page.getByRole('button', { name: 'Start a group', exact: true }).tap();
        await page.getByRole('dialog', { name: 'Start a group' }).waitFor();
        await shot(page, 'circle-sheet-390-light');
        passed.push('phone map: long-press selects, a tap adds, the circle sheet opens');
      } else {
        await page.locator('[data-node]').nth(4).click({ modifiers: ['Shift'] }); await page.locator('[data-node]').nth(5).click({ modifiers: ['Shift'] });
        await shot(page, 'circle-select-1440-dark');
        await page.getByRole('button', { name: 'Start a group', exact: true }).click();
        await shot(page, 'circle-sheet-1440-dark');
      }
      await ctx.close();
    }
    /* ── 1440 dark and 390 light pictures, and the phone sheet ── */
    {
      const ctx = await context(1440, 'dark'), page = await ctx.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${bench.base}/agents`); await page.locator('.team-tile').first().waitFor(); await page.waitForTimeout(600);
      await shot(page, 'home-1440-dark');
      await page.goto(`${bench.base}/agents?view=map`); await page.locator('[data-map-ready="true"]').waitFor();
      for (const key of ['bm', 'coach', 'tutor']) await page.locator(`[data-node="${bench.chats.get(key)!.id}"]`).click();
      await page.locator('.chat-panel').nth(2).waitFor(); await page.waitForTimeout(400);
      await shot(page, 'chats-1440-dark');
      await ctx.close();
    }
    {
      const ctx = await context(390, 'light'), page = await ctx.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${bench.base}/agents`); await page.locator('.team-tile').first().waitFor(); await page.waitForTimeout(600);
      await shot(page, 'home-390-light');
      await page.goto(`${bench.base}/agents?view=map`); await page.locator('[data-map-ready="true"]').waitFor();
      await page.locator(`[data-node="${bench.chats.get('bm')!.id}"]`).tap();
      await page.locator('.chat-panel').first().waitFor();
      await page.locator('.chat-panel').getByRole('button', { name: 'Minimise', exact: true }).tap();
      await page.locator(`[data-node="${bench.chats.get('coach')!.id}"]`).tap();
      await page.locator('.chat-panel').first().waitFor();
      assert.equal(await page.locator('.chat-panel').count(), 1, 'one sheet on a phone');
      assert.equal(await page.locator('.chat-chip').count(), 1, 'the other chat waits as a chip');
      await page.waitForTimeout(400);
      await shot(page, 'chats-390-light');
      passed.push('phone: one chat sheet with a chip row');
      await ctx.close();
    }
    /* ── Observer: read only ── */
    {
      const ctx = await context(1440, 'light', true), page = await ctx.newPage();
      await page.goto(`${bench.base}/agents?observer=1`); await page.locator('.team-tile').first().waitFor();
      assert.equal(await page.locator('.pin-toggle:enabled').count(), 0, 'observer cannot pin');
      assert.equal(await page.getByRole('button', { name: /Tile size and position/ }).and(page.locator(':enabled')).count(), 0, 'observer cannot arrange');
      await tile(page, 'Coach').locator('.tile-line--message').first().click();
      await until(async () => /\/main-agents\//.test(page.url()), 'observer reads the full chat');
      await page.locator('.team-workspace').waitFor();
      assert.equal(await page.locator('.team-workspace textarea:enabled').count(), 0, 'observer cannot send');
      passed.push('observer: full chat and tiles are read only');
      await ctx.close();
    }
    assert.deepEqual(errors, []);
    console.log(`PASS: ${passed.length} checks, ${captured.length} captures.\n- ${passed.join('\n- ')}`);
  }
  if (out) writeFileSync(join(out, before ? 'before.json' : 'checks.json'), JSON.stringify({ captured, passed, errors, benchOnly: true }, null, 2));
} finally { await browser?.close(); await bench.stop(); }
