import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { AgentSession } from '../../shared/contracts';
import type { WorkAssignment, WorkSnapshot } from '../../shared/work';

// Synthetic bench only. Private words hide conversations on the Agents page: tiles, docked chats, Map nodes and Map menus.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/agents-privacy.ts --no-write -- --out /private/tmp/agents-privacy
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat bench launcher.');
const { Bench } = await import('../chat-bench/server');
const { demoSnapshot } = await import('../../server/demo');
const { observerFilter } = await import('../../server/observer-filter');
const bench = new Bench(home), dist = resolve(process.env.CHAT_BENCH_DIST!);
const outArg = process.argv.indexOf('--out'), out = outArg < 0 ? null : resolve(process.argv[outArg + 1]);
if (out) mkdirSync(out, { recursive: true });
await bench.start(dist);

// Each private conversation hides its private word in a different place: the title, a native name under a Board
// rename, its ticket, its project. Clean conversations stay visible.
type Spec = { key: string; title: string; native?: string; rename?: string; parent?: number; ticket?: [number, string]; project?: string; working?: boolean };
const specs: Spec[] = [
  { key: 'bm', title: 'Board manager', working: true },
  { key: 'coach', title: 'Coach' },
  { key: 'h1', title: 'Mock up the canvas', parent: 0, ticket: [220, 'Agents page redesign'], working: true },
  { key: 'p3', title: 'Draft the timeline', parent: 0, ticket: [301, 'Tangerine harbour timeline'], working: true },
  { key: 'p1', title: 'Tangerine harbour notes', working: true },
  { key: 'p2', title: 'Notes for Friday', native: 'Wedding seating plan', rename: 'Notes for Friday', working: true },
  { key: 'p4', title: 'Seating chart', project: 'Family wedding', working: true },
  { key: 'c1', title: 'Release notes draft', working: true },
  { key: 'c2', title: 'Reading list cleanup' },
];
const SECRET = /harbour|wedding/i;
const chats = specs.map(spec => bench.chat(spec.key, spec.title, 4));
await bench.listen(dist);
bench.service.privateWords.write({ words: ['harbour', 'wedding'], phrases: [], allow: [] });
await bench.service.snapshot();
const snapshot = demoSnapshot(), observed = new Date().toISOString(), base = snapshot.sessions[0];
const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
Object.assign(snapshot, { demo: false, threads: [], tickets: [], inputRequests: [], warnings: [], stale: false, project: { title: 'Synthetic board', url: null, repository: 'sample/board' } });
snapshot.sessions = chats.map((chat, i): AgentSession => {
  const spec = specs[i], parent = spec.parent === undefined ? undefined : chats[spec.parent], project = spec.project ?? 'Board';
  return { ...base, id: chat.id, nativeId: chat.nativeId, provider: 'claude', source: 'claude', title: spec.title, nativeName: spec.native ?? spec.title, nativeTitle: spec.rename ?? spec.title,
    ...(spec.rename ? { preferences: { ...base.preferences, titleOverride: spec.rename } } : {}),
    // Pinned: one private conversation and one clean one. The Pinned row shows the clean one and a count.
    ...(spec.key === 'p1' || spec.key === 'c1' ? { preferences: { ...base.preferences, pinned: true, pinnedAt: at(1) } } : {}),
    state: 'unknown', observation: 'history', directory: chat.directory, branch: null, threadIds: [], nativeSignal: null, observedAt: observed, lastActivityAt: at(5 + i),
    project: { id: project.toLowerCase().replace(/\s/g, '-'), name: project, root: chat.directory, source: 'cwd' },
    capabilities: { send: false, attach: false, resume: true, switchProvider: false },
    ...(parent ? { spawnedBy: { parentSessionId: parent.id, parentNativeId: parent.nativeId, childRef: chat.nativeId, address: 'conversation', relation: 'spawn', source: 'Claude Agent tool_use and child sidecar' } } : {}) } as AgentSession;
});
(bench.service.mainAgents as any).roles = () => [];
for (const [i, chat] of chats.slice(0, 2).entries()) bench.service.mainAgents.add({ requestId: randomUUID(), sessionId: chat.id, label: chat.title }, snapshot.sessions[i]);
specs.forEach((spec, i) => {
  if (!spec.ticket) return;
  const ticket = { id: `github:sample:${spec.ticket[0]}`, title: spec.ticket[1], number: spec.ticket[0], repository: 'sample/board', url: null, aliases: [] };
  const a = { id: randomUUID(), sessionId: chats[i].id, ticketId: ticket.id, ticket, role: 'implementer', revision: 1, lifecycle: 'active', source: { kind: 'native-tool', actorSessionId: chats[i].id, ref: 'synthetic' },
    createdAt: at(60), updatedAt: at(30), endedAt: null, endReason: null, nextAssignmentId: null, declaration: null, result: null } as unknown as WorkAssignment;
  bench.store.db.prepare('INSERT INTO work_assignments VALUES(?,?,?,?,?)').run(a.id, a.sessionId, a.ticketId, a.lifecycle, JSON.stringify(a));
});
const observation = (id: string) => ({ sessionId: id, state: 'working' as const, since: at(10), evidence: { source: 'Board-owned native turn', ref: 'synthetic', observedAt: new Date().toISOString() }, expiresAt: new Date(Date.now() + 30000).toISOString(), reason: null });
const work = (): WorkSnapshot => ({ observedAt: new Date().toISOString(), observationMaxAgeMs: 30000, tickets: [],
  sessions: snapshot.sessions.map((s, i) => ({ sessionId: s.id, name: s.title, provider: s.provider, parent: null, root: { sessionId: s.id, name: s.title, provider: s.provider }, navigation: { sessionId: s.id, kind: 'native-conversation', parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' }, tickets: [], artifacts: [], runtimeObservation: specs[i].working ? observation(s.id) : null })),
  counts: { agentsByStatus: { working: 6, 'needs-owner': 0, 'waiting-agent': 0, blocked: 0, idle: 0, unknown: 0 }, activeAssignments: 2, ticketsWithAgents: 2, openRequests: 0, ticketsWithOpenRequests: 0, coordinatedAgents: 2 }, warnings: [], index: { entities: [], relations: [], unresolved: [] } } as unknown as WorkSnapshot);
bench.service.workspaceView.get = async () => snapshot;
bench.service.workSnapshot = async () => work();

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const errors: string[] = [], passed: string[] = [];
const until = async (check: () => Promise<boolean>, label: string) => { const end = Date.now() + 12000; while (!await check()) { if (Date.now() > end) throw Error(`Timed out: ${label}`); await new Promise(r => setTimeout(r, 40)); } };
// Every visible text, plus the accessible names and titles, which a screen reader or a tooltip shows.
const leaks = (page: Page) => page.evaluate(source => {
  const secret = new RegExp(source, 'i'), found: string[] = [];
  if (secret.test(document.body.innerText)) found.push('text: ' + (document.body.innerText.match(new RegExp(`.{0,30}(?:${source}).{0,30}`, 'i'))?.[0] ?? ''));
  for (const element of document.querySelectorAll('[aria-label],[title]')) for (const value of [element.getAttribute('aria-label'), element.getAttribute('title')]) if (value && secret.test(value)) found.push('attribute: ' + value);
  return found;
}, SECRET.source);
const shot = async (page: Page, name: string) => { if (out) await page.screenshot({ path: join(out, `${name}.png`) }); };

try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  for (const observer of [true, false]) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    await ctx.addInitScript('globalThis.__name = value => value;');
    await ctx.addInitScript(() => { localStorage.setItem('master-board.locale', 'en'); });
    // #478: with nothing stored his view shows private items; this run starts from his stored Hide, once per tab.
    await ctx.addInitScript(() => { try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* A sandboxed frame. */ } });
    if (observer) await ctx.addCookies([{ name: 'mb_observer', value: '1', url: bench.base }]);
    // #441: an observer's server sends these two through its filter (no private word, no private-words list), so the mock does too.
    const sent = (value: object) => observer ? observerFilter(value) as object : value;
    await ctx.route(/\/api\/workspace(?:\?|$)/, route => route.fulfill({ json: sent(snapshot) }));
    await ctx.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: sent(work()) }));
    const page = await ctx.newPage(); page.on('pageerror', error => errors.push(error.message));
    const label = observer ? 'observer' : 'owner, masked';
    await page.goto(`${bench.base}/agents${observer ? '?observer=1' : ''}`); await page.locator('.team-tile').first().waitFor();
    // Other agents: the private rows are a plain count, in every filter.
    await until(async () => /Release notes draft/.test(await page.locator('.team-other').innerText()), 'clean conversation listed');
    await until(async () => /3 private/.test(await page.locator('.team-other').innerText()), 'private count shown');
    assert.deepEqual(await leaks(page), [], `${label}: tiles`);
    for (const name of [/^Recent/, /^Open elsewhere/, /^Without a main agent/]) { await page.locator('.team-segments').getByRole('button', { name }).click(); assert.deepEqual(await leaks(page), [], `${label}: other agents ${name}`); }
    // Pinned: the clean conversation by name, the private one as a count.
    await until(async () => /Release notes draft/.test(await page.locator('.team-pinned').innerText()) && /1 private/.test(await page.locator('.team-pinned').innerText()), 'pinned row with a private count');
    assert.equal(await page.locator('.team-pinned .pinned-card').count(), 1, `${label}: one pinned card shown`);
    assert.deepEqual(await leaks(page), [], `${label}: pinned row`);
    if (observer) assert.equal(await page.locator('.pin-toggle:enabled').count(), 0, 'observer cannot pin');
    assert.match(await page.locator('.team-tile', { hasText: 'Board manager' }).innerText(), /Mock up the canvas/);
    await shot(page, `home-${observer ? 'observer' : 'owner'}`);
    passed.push(`${label}: tiles show private conversations as a count, clean ones by name`);
    // All conversations sheet keeps the old guarded list.
    await page.getByRole('button', { name: 'More options · Other agents', exact: true }).click(); await page.getByRole('menuitem', { name: 'All conversations', exact: true }).click();
    await page.getByRole('dialog', { name: 'All conversations' }).waitFor();
    const other = page.getByRole('dialog', { name: 'All conversations' }).getByRole('button', { name: /Other conversations/ });
    if (await other.getAttribute('aria-expanded') === 'false') await other.click();
    assert.deepEqual(await leaks(page), [], `${label}: all conversations`);
    await page.keyboard.press('Escape'); await page.getByRole('dialog', { name: 'All conversations' }).waitFor({ state: 'hidden' });
    // Map: every agent, every menu.
    await page.goto(`${bench.base}/agents?view=map${observer ? '&observer=1' : ''}`); await page.locator('[data-map-ready="true"]').waitFor();
    await page.getByRole('radio', { name: 'All agents', exact: true }).click();
    await until(async () => (await page.locator(`[data-node="${bench.chats.get('c1')!.id}"]`).count()) === 1, 'clean agent on the map');
    for (const id of ['p1', 'p2', 'p3', 'p4']) assert.equal(await page.locator(`[data-node="${bench.chats.get(id)!.id}"]`).count(), 0, `${label}: ${id} not on the map`);
    assert.deepEqual(await leaks(page), [], `${label}: map`);
    for (const menu of [/^Project:/, /^Ticket:/]) {
      await page.getByRole('button', { name: menu }).click(); await page.getByRole('menu').waitFor();
      assert.deepEqual(await leaks(page), [], `${label}: map menu ${menu}`);
      await page.keyboard.press('Escape');
    }
    await page.getByRole('button', { name: 'Replay', exact: true }).click(); await page.locator('.map-replay-sheet').waitFor();
    assert.deepEqual(await leaks(page), [], `${label}: replay lanes`); await page.keyboard.press('Escape');
    await shot(page, `map-${observer ? 'observer' : 'owner'}`);
    passed.push(`${label}: map nodes, regions, Project and Ticket menus and replay hold no private name`);
    if (!observer) {
      // Revealed by his own click, a private chat opens as its full chat; masking again hides its name and messages there.
      await page.goto(`${bench.base}/agents`); await page.locator('.team-tile').first().waitFor();
      await page.locator('.team-other').getByRole('button', { name: /private/ }).first().click();
      await page.locator('.team-other .agent-row__open', { hasText: 'Tangerine harbour notes' }).click();
      await until(async () => page.url().includes(`/agents/${encodeURIComponent(bench.chats.get('p1')!.id)}`), 'full chat of the private conversation');
      await until(async () => /LAST-MESSAGE-p1/.test(await page.locator('.main').innerText()), 'revealed thread');
      await page.getByRole('button', { name: 'Mask private text', exact: true }).click();
      await until(async () => !/LAST-MESSAGE-p1/.test(await page.locator('.main').innerText()), 'masked thread');
      assert.equal(await page.locator('.team-workspace textarea').count(), 0, 'no composer on a masked chat');
      assert.deepEqual(await leaks(page), [], 'full chat after masking');
      await shot(page, 'chat-masked');
      passed.push('owner: a private full chat hides its name, messages and composer when masked');
    }
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.log(`PASS: ${passed.length} checks.\n- ${passed.join('\n- ')}`);
} finally { await browser?.close(); await bench.stop(); }
