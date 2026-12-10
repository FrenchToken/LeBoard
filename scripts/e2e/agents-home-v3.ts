import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page, type BrowserContext } from 'playwright-core';
import type { AgentSession } from '../../shared/contracts';
import type { WorkSnapshot, WorkAssignment, WorkTicket } from '../../shared/work';
import type { RoomTransport } from '../../server/rooms';

// Synthetic bench only (#220, Agents home v3: click opens the full chat, Pinned, hold the character to move a tile).
// No native model, real service, account or personal file.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/agents-home-v3.ts --no-write -- --out /private/tmp/agents-home-v3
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
  tutor: [['assistant', 'Tonight: one exercise on attention masks, twenty minutes.', 400],
    // Native command wrappers, as a model switch writes them: never shown as markup.
    ['user', '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>claude-fable-5-2</command-args>', 398],
    ['user', '<local-command-stdout>Set model to claude-fable-5-2</local-command-stdout>', 397],
    ['user', '<system-reminder>Internal reminder.</system-reminder>', 396]],
};
// A long Board manager thread: the clicked message is far from the bottom of its full chat.
threads.bm = [...Array.from({ length: 40 }, (_, i): [role: 'user' | 'assistant', text: string, minutesAgo: number] => [i % 2 ? 'assistant' : 'user', `Earlier step ${i + 1}: a note about the board.`, 200 - i]),
  ...threads.bm.slice(0, 2), ['assistant', `Agreed. A builder makes a mock-up on the real agents first.\n\n${Array.from({ length: 40 }, (_, i) => `- Line ${i + 1} of the plan.`).join('\n')}`, 28]];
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
// The Agents page scrolls inside `.agents-page`: a full picture grows the viewport to its height for one shot.
async function shotFull(page: Page, path: string, fullPage: boolean) {
  if (!fullPage) { await page.screenshot({ path }); return; }
  const size = page.viewportSize()!, height = await page.evaluate(() => { const el = document.querySelector('.agents-page'); return el ? el.scrollHeight + (el.getBoundingClientRect().top) : document.body.scrollHeight; });
  await page.setViewportSize({ width: size.width, height: Math.max(size.height, Math.ceil(height)) }); await page.waitForTimeout(250);
  await page.screenshot({ path }); await page.setViewportSize(size);
}
// The synthetic snapshot with the Board's saved conversation pins, as the real workspace read applies them.
const withPrefs = () => {
  let rows: { id: string; pinned: number; pinned_at: string | null }[] = [];
  try { rows = bench.store.db.prepare('SELECT id,pinned,pinned_at FROM agent_preferences').all() as typeof rows; } catch { /* No preference yet. */ }
  const saved = new Map(rows.map(row => [row.id, row]));
  return { ...snapshot, sessions: snapshot.sessions.map(session => { const row = saved.get(session.id) ?? saved.get(`${session.provider}:${session.nativeId}`);
    return row ? { ...session, preferences: { titleOverride: null, promoted: false, updatedAt: null, revision: 0, ...session.preferences, pinned: Boolean(row.pinned), pinnedAt: row.pinned_at } } : session; }) };
};
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const errors: string[] = [], captured: string[] = [], passed: string[] = [];
const until = async (check: () => Promise<boolean> | boolean, label: string, ms = 12000) => { const deadline = Date.now() + ms; while (!await check()) { if (Date.now() > deadline) throw Error(`Timed out: ${label}`); await new Promise(r => setTimeout(r, 40)); } };
const raw = /\b(?:claude|codex):[^\s]+|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i;
async function shot(page: Page, name: string, fullPage = false) {
  if (!before) {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${name}: page overflow`);
    assert.doesNotMatch(await page.locator('body').innerText(), raw, `${name}: raw identifier`);
  }
  if (out) { const file = `${before ? 'before' : 'after'}-${name}.png`; await shotFull(page, join(out, file), fullPage); captured.push(file); }
}
async function context(width: number, theme: 'light' | 'dark', observer = false): Promise<BrowserContext> {
  bench.resetDisplay({ 'master-board.theme': theme });
  const ctx = await browser!.newContext({ viewport: { width, height: width > 700 ? 900 : 844 }, colorScheme: theme, reducedMotion: 'reduce', hasTouch: width <= 700 });
  await ctx.addInitScript('globalThis.__name = value => value;');
  await ctx.addInitScript(t => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', t); }, theme);
  if (observer) await ctx.addCookies([{ name: 'mb_observer', value: '1', url: bench.base }]);
  await ctx.route(/\/api\/workspace(?:\?|$)/, route => route.fulfill({ json: withPrefs() }));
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
  const coachId = bench.service.mainAgents.snapshot().entries.find(e => e.sessionId === chats[1].id)!.id;
  const tutorId = bench.service.mainAgents.snapshot().entries.find(e => e.sessionId === chats[2].id)!.id;
  const home = async (page: Page) => { await page.goto(`${bench.base}/agents`); await page.locator('.team-tile').first().waitFor(); await until(async () => (await tile(page, 'Board manager').locator('.tile-line--message').count()) === 3, 'recent messages'); };
  const noMarkup = async (page: Page, where: string) => assert.doesNotMatch(await page.locator('.main').innerText(), /<\/?(?:local-command|command-|system-reminder)/, `${where}: command markup`);
  /* ── 1440 light: real pointer input ── */
  {
    const ctx = await context(1440, 'light'), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await home(page);
    assert.equal(await page.locator('.team-tile').count(), 3, 'one tile per main agent; Other agents is its own section');
    await until(async () => /\/model claude-fable-5-2|\/model → claude-fable-5-2/.test(await tile(page, 'Tutor').innerText()), 'model command folded');
    await noMarkup(page, 'home');
    assert.equal(await page.locator('.tile__grip').count(), 0, 'no grip handle');
    // Equal heights in a row, composers on one line.
    const heights = await page.locator('.team-tile').evaluateAll(tiles => tiles.map(t => Math.round(t.getBoundingClientRect().height)));
    assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, `equal tile heights: ${heights}`);
    const composers = await page.locator('.team-tile .tile__compose').evaluateAll(list => list.map(c => Math.round(c.getBoundingClientRect().bottom)));
    assert.ok(Math.max(...composers) - Math.min(...composers) <= 1, `composers aligned: ${composers}`);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.team-lead p')!).fontSize), '15px', 'the team line is quiet');
    await shot(page, 'home-1440-light');
    passed.push('home: three equal tiles, composers aligned, quiet team line, no grip, command wrappers folded');

    // A click on the name opens the full chat; so does a short click on the character.
    await tile(page, 'Coach').locator('.tile__name').click();
    await until(async () => page.url().endsWith(`/main-agents/${encodeURIComponent(coachId)}`), 'name opens the full chat');
    await page.locator('.agent-bar__name', { hasText: 'Coach' }).waitFor();
    await page.locator('[data-thread-shell]').waitFor();
    assert.equal(await page.locator('.chat-panel').count(), 0, 'no docked chat');
    await home(page);
    const face = await center(page, `[data-grip="main:${tutorId}"]`);
    await page.mouse.click(face.x, face.y);
    await until(async () => page.url().endsWith(`/main-agents/${encodeURIComponent(tutorId)}`), 'a short click on the character opens the chat');
    await noMarkup(page, 'tutor chat');
    passed.push('click: the name and a short click on the character open the full chat, not a docked one');

    // A click on a recent message opens the full chat at that message.
    await home(page);
    const bm = tile(page, 'Board manager');
    const clicked = bm.locator('.tile-line--message').nth(2);
    assert.match(await clicked.innerText(), /I started two builders/);
    await clicked.click();
    await until(async () => page.url().includes('#message-'), 'message anchor');
    const focus = page.locator('.transcript__item.is-focus');
    await focus.waitFor();
    assert.match(await focus.innerText(), /I started two builders/);
    const inView = () => page.evaluate(() => { const f = document.querySelector('.transcript__item.is-focus')!.getBoundingClientRect(), sc = document.querySelector('[data-thread-shell] .convo__scroll')!, r = sc.getBoundingClientRect();
      return { top: f.top, scTop: r.top, scBottom: r.bottom, atBottom: sc.scrollHeight - sc.scrollTop - sc.clientHeight };
    });
    try { await until(async () => { const v = await inView(); return v.top >= v.scTop - 1 && v.top < v.scBottom - 20 && v.atBottom > 200; }, 'the clicked message is in view, away from the bottom'); }
    catch (error) { if (out) await page.screenshot({ path: join(out, 'debug-focus.png') }); throw Error(`${(error as Error).message}: ${JSON.stringify(await inView())}`); }
    await shot(page, 'chat-at-message-1440-light');
    passed.push('click: a recent message opens the full chat scrolled to it and marks it');

    // Pin an agent and a conversation; both appear in Pinned and survive a reload.
    await home(page);
    await tile(page, 'Coach').getByRole('button', { name: 'Pin Coach', exact: true }).click();
    await page.locator(`.team-pinned [data-pinned="main:${coachId}"]`).waitFor();
    await page.locator('.team-segments').getByRole('button', { name: /^Recent/ }).click();
    await page.locator('.team-other').getByRole('button', { name: 'Pin Release notes draft', exact: true }).click();
    await page.locator(`.team-pinned [data-pinned="chat:${bench.chats.get('o2')!.id}"]`).waitFor();
    await bm.getByRole('button', { name: 'Pin Fix the Work board ticket drag', exact: true }).click();
    await until(async () => (await page.locator('.team-pinned .pinned-card').count()) === 3, 'three pins');
    await page.reload(); await page.locator('.team-tile').first().waitFor();
    await until(async () => (await page.locator('.team-pinned .pinned-card').count()) === 3, 'pins after reload');
    assert.deepEqual(await page.locator('.team-pinned .pinned-card__name').allInnerTexts(), ['Coach', 'Release notes draft', 'Fix the Work board ticket drag'], 'pin order');
    assert.equal(await tile(page, 'Coach').getByRole('button', { name: 'Pin Coach', exact: true }).getAttribute('aria-pressed'), 'true');
    await noMarkup(page, 'pinned');
    await shot(page, 'home-pinned-1440-light');
    await shot(page, 'home-pinned-full-1440-light', true);
    await page.locator('.team-pinned .pinned-card__open', { hasText: 'Release notes draft' }).click();
    await until(async () => page.url().includes(`/agents/${encodeURIComponent(bench.chats.get('o2')!.id)}`), 'pinned card opens its chat');
    // The agent page header unpins.
    await page.goto(`${bench.base}/main-agents/${encodeURIComponent(coachId)}`); await page.locator('.agent-bar').waitFor();
    const headerPin = page.locator('.agent-bar').getByRole('button', { name: 'Pin Coach', exact: true });
    await until(async () => await headerPin.getAttribute('aria-pressed') === 'true', 'header shows the pin');
    await headerPin.click();
    await until(async () => (await (await page.request.get(`${bench.base}/api/agents/pins`)).json()).agents.length === 0, 'unpinned on the Board');
    await home(page);
    assert.equal(await page.locator(`.team-pinned [data-pinned="main:${coachId}"]`).count(), 0, 'unpinned from the header');
    passed.push('pin: an agent, a conversation and a helper pin from their rows, stay after a reload, open their chat; the agent header unpins');

    // Hold the character 300 ms, then drag: the order changes and survives a reload. No chat opens.
    const from = await center(page, `[data-grip="main:${tutorId}"]`), to = await center(page, '.team-tile >> nth=0');
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.waitForTimeout(380);
    for (let i = 1; i <= 12; i += 1) await page.mouse.move(from.x + (to.x - 60 - from.x) * i / 12, from.y + (to.y - 40 - from.y) * i / 12);
    await page.mouse.up();
    await until(async () => (await order(page))[0] === 'Tutor', 'held tile dropped first');
    await page.waitForTimeout(200);
    assert.ok(page.url().endsWith('/agents'), 'a hold and drag opens no chat');
    await page.reload(); await page.locator('.team-tile').first().waitFor();
    await until(async () => (await order(page))[0] === 'Tutor', 'order after reload');
    // A press that moves before 300 ms is no drag.
    const quick = await center(page, `[data-grip="main:${coachId}"]`);
    await page.mouse.move(quick.x, quick.y); await page.mouse.down(); await page.waitForTimeout(80);
    await page.mouse.move(quick.x + 200, quick.y + 10, { steps: 6 }); await page.mouse.up();
    assert.deepEqual(await order(page), ['Tutor', 'Board manager', 'Coach'], 'a quick drag does not lift');
    // Keyboard: Alt+arrow on the focused character.
    await page.locator(`[data-grip="main:${coachId}"]`).focus(); await page.keyboard.press('Alt+ArrowLeft');
    await until(async () => (await order(page)).join() === 'Tutor,Coach,Board manager', 'keyboard move');
    // Whole column: the tile spans two rows and stays so after a reload.
    await tile(page, 'Coach').getByRole('button', { name: /Tile size and position/ }).click();
    await page.getByRole('menuitemradio', { name: 'Whole column' }).click();
    await until(async () => (await tile(page, 'Coach').getAttribute('class'))!.includes('is-tall'), 'whole column');
    await page.reload(); await page.locator('.team-tile').first().waitFor();
    await until(async () => (await tile(page, 'Coach').getAttribute('class'))!.includes('is-tall'), 'whole column after reload');
    assert.match(await tile(page, 'Coach').evaluate(element => { const style = getComputedStyle(element); return `${style.gridRowStart} / ${style.gridRowEnd}`; }), /span 2/, 'whole column spans two rows');
    const tall = (await tile(page, 'Coach').boundingBox())!, other = (await tile(page, 'Tutor').boundingBox())!;
    assert.ok(tall.height >= other.height - 1, 'the whole-column tile is at least as tall as its neighbours');
    await shot(page, 'home-whole-column-1440-light');
    passed.push('move: hold the character 300 ms and drag reorders (saved); a quick press-drag does not; Alt+arrow moves');
    await ctx.close();
  }
  /* ── Phone: a finger holds the character; the pinned row scrolls inside itself ── */
  {
    const ctx = await context(390, 'light'), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    for (const key of ['h1', 'h2', 'o1', 'o3']) await page.request.patch(`${bench.base}/api/agents/${encodeURIComponent(bench.chats.get(key)!.id)}/preferences`, { data: { pinned: true }, headers: { 'X-Master-Board-Action': 'local', origin: bench.base } });
    await home(page);
    const row = page.locator('.team-pinned__row');
    await shot(page, 'home-390-light');
    await shot(page, 'home-full-390-light', true);
    const scroll = await row.evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }));
    assert.ok(scroll.scroll > scroll.client, 'six pinned cards overflow the row'); passed.push('phone: the pinned row scrolls sideways inside itself; the page does not');
    const before = await order(page);
    const last = page.locator('.team-tile').last().locator('[data-grip]');
    await last.scrollIntoViewIfNeeded();
    const box = (await last.boundingBox())!, above = (await page.locator('.team-tile').nth(-2).boundingBox())!;
    const cdp = await ctx.newCDPSession(page);
    const touch = (type: string, x: number, y: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const x = box.x + box.width / 2, y = box.y + box.height / 2, targetY = above.y + above.height - 30;
    await touch('touchStart', x, y); await page.waitForTimeout(420);
    for (let i = 1; i <= 10; i += 1) await touch('touchMove', x, y + (targetY - y) * i / 10);
    await touch('touchEnd', 0, 0);
    await until(async () => (await order(page)).join() === [...before.slice(0, -2), before.at(-1), before.at(-2)].join(), 'finger drag moved the last tile up one place');
    assert.ok(page.url().endsWith('/agents'), 'a finger hold opens no chat');
    passed.push('phone: hold the character with a finger and drag reorders');
    await ctx.close();
  }
  /* ── 1440 dark picture ── */
  {
    const ctx = await context(1440, 'dark'), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await home(page); await page.waitForTimeout(400);
    await shot(page, 'home-1440-dark');
    await shot(page, 'home-full-1440-dark', true);
    await ctx.close();
  }
  /* ── Observer: read only ── */
  {
    const ctx = await context(1440, 'light', true), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/agents?observer=1`); await page.locator('.team-tile').first().waitFor();
    assert.equal(await page.locator('.pin-toggle:enabled').count(), 0, 'observer cannot pin');
    const layoutBefore = await (await page.request.get(`${bench.base}/api/agents/layout`)).json();
    const from = await center(page, '[data-grip^="main:"] >> nth=2'), to = await center(page, '.team-tile >> nth=0');
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.waitForTimeout(380);
    await page.mouse.move(to.x, to.y, { steps: 8 }); await page.mouse.up();
    await page.waitForTimeout(300);
    assert.equal((await (await page.request.get(`${bench.base}/api/agents/layout`)).json()).version, layoutBefore.version, 'observer cannot arrange');
    passed.push('observer: no pin, no arrange');
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.log(`PASS: ${passed.length} checks, ${captured.length} captures.\n- ${passed.join('\n- ')}`);
  if (out) writeFileSync(join(out, 'checks.json'), JSON.stringify({ captured, passed, errors, benchOnly: true }, null, 2));
} finally { await browser?.close(); await bench.stop(); }
