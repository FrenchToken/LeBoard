import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import type { AgentSession } from '../../shared/contracts';
import type { WorkSnapshot } from '../../shared/work';

// Synthetic bench only (#278): Board job runs leave the rail's conversations for "Background jobs", and the owner can
// hide a conversation or a project group from the rail, then show it again; saved per Board, read-only for observers.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/agents-rail-zephyr --no-write -- --out /private/tmp/agents-rail-jobs
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat bench launcher.');
const { Bench } = await import('../chat-bench/server');
const { demoSnapshot } = await import('../../server/demo');
const { decorateWorkers } = await import('../../server/personal');
const { boardJobDirectory } = await import('../../server/board-jobs');
const bench = new Bench(home);
const dist = resolve(process.env.CHAT_BENCH_DIST!);
const outArg = process.argv.indexOf('--out'), out = outArg < 0 ? null : resolve(process.argv[outArg + 1]);
if (out) mkdirSync(out, { recursive: true });
await bench.start(dist);

/* ── Synthetic crew: one main agent, his conversations in two projects, and the morning's Board job runs ── */
type Spec = { key: string; title: string; project: string; parent?: string; minutesAgo: number; job?: string[] };
const specs: Spec[] = [
  { key: 'bm', title: 'Board manager', project: 'board', minutesAgo: 5 },
  ...[1, 2, 3].map(n => ({ key: `p${n}`, title: `Pieces run ${n}`, project: 'pieces', minutesAgo: 20 + n })),
  { key: 'p2a', title: 'Pieces helper', project: 'pieces', parent: 'p2', minutesAgo: 23 },
  ...[1, 2].map(n => ({ key: `a${n}`, title: `Atlas note ${n}`, project: 'atlas', minutesAgo: 40 + n })),
  // The morning brief's readers and coordinator, and a work recall reader: in Board job folders, as on 16 Nov.
  ...['reader-1', 'analysis-2-r2', 'engineering-2-r2', 'coordinator'].map((leaf, n) => ({ key: `n${n}`, title: '[MASTER_BOARD_NEWSROOM]', project: leaf, minutesAgo: 60 + n, job: ['newsroom-runs', 'news:2026-11-16', '1', leaf] })),
  { key: 'w0', title: 'Claude · reader-0', project: 'reader-0', minutesAgo: 70, job: ['work-brief-runs', '2026-11-16', 'reader-0'] },
];
const JOBS = specs.filter(spec => spec.job).length, MINE = specs.filter(spec => !spec.job && spec.key !== 'bm').length;
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const chats = specs.map(spec => bench.chat(spec.key, spec.title, 4));
const chatOf = (key: string) => chats[specs.findIndex(spec => spec.key === key)];
await bench.listen(dist);
await bench.service.snapshot();
const snapshot = demoSnapshot(), observed = new Date().toISOString(), base = snapshot.sessions[0];
Object.assign(snapshot, { demo: false, threads: [], tickets: [], inputRequests: [], warnings: [], stale: false, project: { title: 'Synthetic board', url: null, repository: 'sample/board' } });
const raw = chats.map((chat, i): AgentSession => {
  const spec = specs[i], parent = spec.parent ? chatOf(spec.parent) : undefined;
  const directory = spec.job ? boardJobDirectory(home, ...(spec.job as [Parameters<typeof boardJobDirectory>[1], ...string[]])) : chat.directory;
  return { ...base, id: chat.id, nativeId: chat.nativeId, provider: 'claude', source: 'claude', title: spec.title, nativeName: spec.title, nativeTitle: spec.title,
    state: 'unknown', observation: 'history', directory, branch: null, threadIds: [], nativeSignal: null, observedAt: observed, lastActivityAt: at(spec.minutesAgo), worker: undefined,
    project: { id: spec.project, name: spec.project, root: directory, source: spec.job ? 'cwd' : 'git-common-dir' },
    capabilities: { send: false, attach: false, resume: true, switchProvider: false },
    ...(parent ? { spawnedBy: { parentSessionId: parent.id, parentNativeId: parent.nativeId, childRef: chat.nativeId, address: 'conversation', relation: 'spawn', source: 'Claude Agent tool_use and child sidecar' } } : {}) } as AgentSession;
});
// The server's own tagging, as the session index runs it: no receipt for these runs, only their Board job folders.
snapshot.sessions = await decorateWorkers(bench.store.db, raw, home);
assert.equal(snapshot.sessions.filter(s => s.worker).length, JOBS, 'every job run is tagged by its folder');
(bench.service.mainAgents as any).roles = () => [];
bench.service.mainAgents.add({ requestId: randomUUID(), sessionId: chatOf('bm').id, label: 'Board manager' }, snapshot.sessions[0]);
const work = (): WorkSnapshot => ({ observedAt: new Date().toISOString(), observationMaxAgeMs: 30000, tickets: [],
  sessions: snapshot.sessions.map(s => ({ sessionId: s.id, name: s.title, provider: s.provider, parent: null, root: { sessionId: s.id, name: s.title, provider: s.provider }, navigation: { sessionId: s.id, kind: 'native-conversation', parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' }, tickets: [], artifacts: [], runtimeObservation: null })),
  counts: { agentsByStatus: { working: 0, 'needs-owner': 0, 'waiting-agent': 0, blocked: 0, idle: 0, unknown: 0 }, activeAssignments: 0, ticketsWithAgents: 0, openRequests: 0, ticketsWithOpenRequests: 0, coordinatedAgents: 0 }, warnings: [], index: { entities: [], relations: [], unresolved: [] } } as unknown as WorkSnapshot);
bench.service.workspaceView.get = async () => snapshot;
bench.service.workSnapshot = async () => work();

/* ── Helpers ── */
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const errors: string[] = [], captured: string[] = [], passed: string[] = [];
const until = async (check: () => Promise<boolean> | boolean, label: string, ms = 12000) => { const deadline = Date.now() + ms; while (!await check()) { if (Date.now() > deadline) throw Error(`Timed out: ${label}`); await new Promise(r => setTimeout(r, 40)); } };
async function shot(page: Page, name: string) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${name}: page overflow`);
  if (!out) return;
  await page.screenshot({ path: join(out, `after-${name}.png`) }); captured.push(name);
}
async function context(width: number, theme: 'light' | 'dark', observer = false): Promise<BrowserContext> {
  bench.resetDisplay({ 'master-board.theme': theme });
  const ctx = await browser!.newContext({ viewport: { width, height: width > 700 ? 900 : 844 }, colorScheme: theme, reducedMotion: 'reduce', hasTouch: width <= 700 });
  await ctx.addInitScript('globalThis.__name = value => value;');
  await ctx.addInitScript(t => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', t); localStorage.setItem('agents-fold:other', 'open'); }, theme);
  if (observer) await ctx.addCookies([{ name: 'mb_observer', value: '1', url: bench.base }]);
  await ctx.route(/\/api\/workspace(?:\?|$)/, route => route.fulfill({ json: snapshot }));
  await ctx.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: work() }));
  return ctx;
}
const rail = (page: Page) => page.locator('.team-rail').last();
const toggles = async (page: Page) => (await rail(page).locator('.team-fold__toggle').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
const count = async (page: Page, label: RegExp) => { const text = (await toggles(page)).find(t => label.test(t)); return text ? Number(text.match(/(\d+)$/)?.[1]) : null; };
const fold = (page: Page, name: RegExp) => rail(page).locator('.team-fold').filter({ has: page.locator(':scope > .team-fold__toggle', { hasText: name }) }).first();
const open = async (page: Page, name: RegExp) => { const t = fold(page, name).locator(':scope > .team-fold__toggle'); if (await t.getAttribute('aria-expanded') === 'false') await t.click(); };
const row = (page: Page, title: string) => rail(page).locator('.other-row', { has: page.getByText(title, { exact: true }) }).first();

try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  const bmId = bench.service.mainAgents.snapshot().entries.find(e => e.sessionId === chatOf('bm').id)!.id;
  const goRail = async (page: Page, observer = false) => { await page.goto(`${bench.base}/main-agents/${encodeURIComponent(bmId)}${observer ? '?observer=1' : ''}`); await page.locator('.agent-bar__name').waitFor(); await until(async () => (await count(page, /^Other conversations/)) !== null, 'rail'); };

  // 1. Jobs leave his conversations: no reader fold, the count is his, the runs sit under Background jobs.
  const team = await (await fetch(`${bench.base}/api/agents/team`, { headers: { cookie: 'mb_observer=1' } })).json() as { nodes: { sessionId: string; background: boolean }[] };
  for (const spec of specs.filter(s => s.job)) assert.equal(team.nodes.find(n => n.sessionId === chatOf(spec.key).id)?.background, true, `${spec.key}: a background node (Map, picker, Without a main agent leave it out)`);
  passed.push('team API: every job run is a background node, so the Map, the New group picker and Without a main agent leave it out');

  {
    const ctx = await context(1440, 'light'), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await goRail(page);
    const folds = await toggles(page);
    for (const leaf of ['reader-1', 'analysis-2-r2', 'engineering-2-r2', 'coordinator', 'reader-0']) assert.ok(!folds.some(t => t.startsWith(`${leaf} `)), `no ${leaf} fold: ${folds.join(' | ')}`);
    assert.equal(await count(page, /^Other conversations/), MINE, 'Other conversations counts his conversations only');
    assert.equal(await count(page, /^Background jobs/), JOBS);
    assert.doesNotMatch(await fold(page, /^Other conversations/).innerText(), /News edition|reader-0/);
    await open(page, /^Background jobs/);
    assert.equal(await fold(page, /^Background jobs/).getByText('News edition', { exact: true }).count(), 4, 'the four news runs under Background jobs');
    assert.equal(await fold(page, /^Background jobs/).getByRole('link', { name: 'Workflows' }).count(), 1);
    passed.push(`rail: Other conversations ${MINE} (his), Background jobs ${JOBS}; no reader-1 / analysis-2-r2 / reader-0 fold`);
    await shot(page, 'rail-jobs-1440-light');

    // 2. Hide a conversation from its "…": it leaves with its sub-agent; Hidden · 1; the window does not scroll.
    const y0 = await page.evaluate(() => scrollY);
    await row(page, 'Pieces run 2').getByRole('button', { name: /^Actions · Pieces run 2$/ }).click();
    await page.getByRole('menuitem', { name: /^Hide/ }).click();
    await until(async () => (await row(page, 'Pieces run 2').count()) === 0, 'hidden row leaves');
    assert.equal(await count(page, /^Other conversations/), MINE - 2, 'the hidden conversation and its sub-agent leave the count');
    assert.equal(await count(page, /^Hidden/), 1);
    assert.equal(await page.evaluate(() => scrollY), y0, 'hiding never scrolls the window');
    passed.push('hide a conversation: "…" → Hide; it leaves with its sub-agent; Hidden 1 at the bottom');

    // 3. Hide a project group from its heading "…" (shown on hover): the group leaves whole.
    const atlas = fold(page, /^atlas/);
    await atlas.locator(':scope > .team-fold__toggle').hover();
    const more = atlas.getByRole('button', { name: /^Group actions · atlas$/ });
    assert.equal(await more.evaluate(el => getComputedStyle(el).opacity), '1', 'the "…" shows on hover');
    const before = await atlas.locator(':scope > .team-fold__toggle').boundingBox();
    await more.click();
    await page.getByRole('menuitem', { name: /^Hide group/ }).click();
    await until(async () => (await fold(page, /^atlas/).count()) === 0, 'atlas leaves');
    assert.equal(await count(page, /^Other conversations/), MINE - 4);
    assert.equal(await count(page, /^Hidden/), 2);
    assert.ok(before && before.width > 0);
    await open(page, /^Hidden/);
    await fold(page, /^Hidden/).scrollIntoViewIfNeeded();
    assert.match(await fold(page, /^Hidden/).innerText(), /atlas[\s\S]*Group · 2[\s\S]*Pieces run 2[\s\S]*and 1 related/);
    await shot(page, 'rail-hidden-1440-light');
    passed.push('hide a group: heading "…" → Hide group; the group leaves whole; Hidden 2 lists the group and the conversation');

    // 4. Saved per Board: it survives a reload, and the Board's list says the same.
    await page.reload(); await goRail(page);
    assert.equal(await count(page, /^Hidden/), 2, 'Hidden survives a reload');
    assert.equal(await fold(page, /^atlas/).count(), 0);
    const saved = await (await fetch(`${bench.base}/api/agents/hidden`)).json() as { items: { key: string; kind: string }[] };
    assert.deepEqual(saved.items.map(i => i.kind).sort(), ['conversation', 'group']);
    passed.push('hidden items survive a reload; saved on the Board (GET /api/agents/hidden)');

    // 5. Show again: each comes back where it was; the Hidden fold leaves when empty.
    await open(page, /^Hidden/);
    for (const name of ['atlas', 'Pieces run 2']) await fold(page, /^Hidden/).getByRole('button', { name: `Show again · ${name}` }).click();
    await until(async () => (await count(page, /^Hidden/)) === null, 'Hidden leaves');
    assert.equal(await count(page, /^Other conversations/), MINE);
    assert.equal(await fold(page, /^atlas/).count(), 1);
    assert.equal(await row(page, 'Pieces run 2').count(), 1);
    passed.push('Show again restores both, at their place; Hidden leaves when empty');
    await ctx.close();
  }

  // 6. Looks: dark, 900 and the phone sheet, with one hidden item; then the observer cannot change anything.
  // One hidden conversation for the pictures, written as the Board saves it (the table exists since step 4).
  bench.service.store.db.prepare('INSERT OR REPLACE INTO agents_rail_hidden VALUES(?,?,?,?)').run(chatOf('a1').id, 'conversation', null, new Date().toISOString());
  for (const [width, theme] of [[1440, 'dark'], [900, 'light'], [390, 'light']] as const) {
    const ctx = await context(width, theme), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    // The phone header folds the agent's name away: wait for the page, not for the name to show.
    await page.goto(`${bench.base}/main-agents/${encodeURIComponent(bmId)}`); await page.locator('.agent-bar__name').waitFor({ state: 'attached' });
    if (width < 861) { await page.locator('.team-phone-button').first().click(); }
    await until(async () => (await count(page, /^Hidden/)) === 1, `${width}: Hidden 1`);
    await open(page, /^Background jobs/); await open(page, /^Hidden/);
    await fold(page, /^Hidden/).scrollIntoViewIfNeeded(); await page.waitForTimeout(200);
    await shot(page, `rail-${width}-${theme}`);
    if (width === 390) {
      const box = await fold(page, /^Hidden/).getByRole('button', { name: /^Show again/ }).boundingBox();
      assert.ok(box && box.height >= 44, `phone: Show is a 44 px target (${box?.height})`);
    }
    await ctx.close();
  }
  passed.push('dark, 900 and phone sheet: no page overflow; Show is 44 px on the phone');
  {
    const ctx = await context(1440, 'light', true), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await goRail(page, true);
    await open(page, /^Hidden/);
    assert.equal(await fold(page, /^Hidden/).getByRole('button', { name: /^Show again/ }).isDisabled(), true, 'observer: Show is disabled');
    await row(page, 'Pieces run 1').getByRole('button', { name: /^Actions · Pieces run 1$/ }).click();
    assert.equal(await page.getByRole('menuitem', { name: /^Hide/ }).getAttribute('aria-disabled') ?? String(await page.getByRole('menuitem', { name: /^Hide/ }).isDisabled()), 'true', 'observer: Hide is disabled');
    await page.keyboard.press('Escape');
    const refused = await fetch(`${bench.base}/api/agents/hidden?observer=1`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: 'x', kind: 'conversation', hidden: true }) });
    assert.equal(refused.status, 403);
    passed.push('observer: Hide and Show are disabled; the Board refuses a write (403)');
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.log(`PASS: ${passed.length} checks, ${captured.length} captures.\n- ${passed.join('\n- ')}`);
  if (out) writeFileSync(join(out, 'after-checks.json'), JSON.stringify({ captured, passed, errors, benchOnly: true }, null, 2));
} finally { await browser?.close(); await bench.stop(); }
