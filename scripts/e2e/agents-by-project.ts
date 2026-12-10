import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import type { AgentSession } from '../../shared/contracts';
import type { WorkAssignment, WorkSnapshot } from '../../shared/work';

// Synthetic bench only (#220, Agents by project): Other agents grouped by project with sub-agents under their parent,
// a cleaner rail with one closed "Scratch & one-off" group, and clickable headings. No native model, real service or personal file.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/agents-by-project.ts --no-write -- --out /private/tmp/agents-by-project
// Before pictures: build the main branch into .local/chat-bench-dist, then add --no-build and -- --before.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat bench launcher.');
const { Bench } = await import('../chat-bench/server');
const { demoSnapshot } = await import('../../server/demo');
const { observerFilter } = await import('../../server/observer-filter');
const bench = new Bench(home), before = process.argv.includes('--before');
const dist = resolve(process.env.CHAT_BENCH_DIST!);
const outArg = process.argv.indexOf('--out'), out = outArg < 0 ? null : resolve(process.argv[outArg + 1]);
if (out) mkdirSync(out, { recursive: true });
await bench.start(dist);

/* ── Synthetic crew: two main agents; one project with ten conversations; a parent with five sub-agents; scratch and one-off folders ── */
type Spec = { key: string; title: string; project: string; parent?: string; working?: boolean; minutesAgo: number; ticket?: boolean };
const specs: Spec[] = [
  { key: 'bm', title: 'Board manager', project: 'board', working: true, minutesAgo: 5 },
  { key: 'coach', title: 'Coach', project: 'learning', minutesAgo: 60 },
  { key: 'h1', title: 'Mock up the agents canvas', project: 'board', parent: 'bm', working: true, minutesAgo: 8, ticket: true },
  { key: 'a0', title: 'Atlas planning', project: 'atlas', working: true, minutesAgo: 12 },
  ...[1, 2, 3, 4, 5].map(n => ({ key: `a${n}`, title: `Atlas helper ${n}`, project: 'atlas', parent: 'a0', working: true, minutesAgo: 12 + n })),
  { key: 'd0', title: 'Atlas docs', project: 'atlas', working: true, minutesAgo: 40 },
  { key: 'd1', title: 'Docs outline', project: 'atlas', parent: 'd0', working: true, minutesAgo: 41 },
  { key: 'd2', title: 'Docs examples', project: 'atlas', parent: 'd0', working: true, minutesAgo: 42 },
  ...Array.from({ length: 10 }, (_, i) => ({ key: `p${i + 1}`, title: `Parcels run ${i + 1}`, project: 'parcels', minutesAgo: 30 + i * 10 })),
  ...[1, 2, 3].map(n => ({ key: `s${n}`, title: `Scratch try ${n}`, project: 'scratch-2026-11-07-000edf', minutesAgo: 2 * 1440 + n })),
  { key: 'q1', title: 'One-off cleanup', project: 'quitter', minutesAgo: 10 * 1440 },
  // Private words in a title, and in a project name.
  { key: 'x1', title: 'Harbour notes', project: 'parcels', minutesAgo: 35 },
  { key: 'x2', title: 'Seating chart', project: 'Family harbour', working: true, minutesAgo: 20 },
];
const SECRET = /harbour/i;
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const chats = specs.map(spec => bench.chat(spec.key, spec.title, 4));
const chatOf = (key: string) => chats[specs.findIndex(spec => spec.key === key)];
await bench.listen(dist);
bench.service.privateWords.write({ words: ['harbour'], phrases: [], allow: [] });
await bench.service.snapshot();
const snapshot = demoSnapshot(), observed = new Date().toISOString(), base = snapshot.sessions[0];
Object.assign(snapshot, { demo: false, threads: [], tickets: [], inputRequests: [], warnings: [], stale: false, project: { title: 'Synthetic board', url: null, repository: 'sample/board' } });
snapshot.sessions = chats.map((chat, i): AgentSession => {
  const spec = specs[i], parent = spec.parent ? chatOf(spec.parent) : undefined;
  return { ...base, id: chat.id, nativeId: chat.nativeId, provider: 'claude', source: 'claude', title: spec.title, nativeName: spec.title, nativeTitle: spec.title,
    state: 'unknown', observation: 'history', directory: chat.directory, branch: null, threadIds: [], nativeSignal: null, observedAt: observed, lastActivityAt: at(spec.minutesAgo),
    // A git project: the bench folder lives in the system temp folder, which alone would make a folder-only project scratch.
    project: { id: spec.project.toLowerCase().replace(/\s/g, '-'), name: spec.project, root: chat.directory, source: 'git-common-dir' },
    capabilities: { send: false, attach: false, resume: true, switchProvider: false },
    ...(parent ? { spawnedBy: { parentSessionId: parent.id, parentNativeId: parent.nativeId, childRef: chat.nativeId, address: 'conversation', relation: 'spawn', source: 'Claude Agent tool_use and child sidecar' } } : {}) } as AgentSession;
});
(bench.service.mainAgents as any).roles = () => [];
for (const key of ['bm', 'coach']) bench.service.mainAgents.add({ requestId: randomUUID(), sessionId: chatOf(key).id, label: specs.find(spec => spec.key === key)!.title }, snapshot.sessions[specs.findIndex(spec => spec.key === key)]);
const ticket = { id: 'github:sample:220', title: 'Agents page redesign', number: 220, repository: 'sample/board', url: null, aliases: [] };
for (const [i, spec] of specs.entries()) {
  if (!spec.ticket) continue;
  const a = { id: randomUUID(), sessionId: chats[i].id, ticketId: ticket.id, ticket, role: 'implementer', revision: 1, lifecycle: 'active', source: { kind: 'native-tool', actorSessionId: chats[i].id, ref: 'synthetic' },
    createdAt: at(60), updatedAt: at(30), endedAt: null, endReason: null, nextAssignmentId: null, declaration: null, result: null } as unknown as WorkAssignment;
  bench.store.db.prepare('INSERT INTO work_assignments VALUES(?,?,?,?,?)').run(a.id, a.sessionId, a.ticketId, a.lifecycle, JSON.stringify(a));
}
const observation = (id: string) => ({ sessionId: id, state: 'working' as const, since: at(10), evidence: { source: 'Board-owned native turn', ref: 'synthetic', observedAt: new Date().toISOString() }, expiresAt: new Date(Date.now() + 30000).toISOString(), reason: null });
const work = (): WorkSnapshot => ({ observedAt: new Date().toISOString(), observationMaxAgeMs: 30000, tickets: [],
  sessions: snapshot.sessions.map((s, i) => ({ sessionId: s.id, name: s.title, provider: s.provider, parent: null, root: { sessionId: s.id, name: s.title, provider: s.provider }, navigation: { sessionId: s.id, kind: 'native-conversation', parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' }, tickets: [], artifacts: [], runtimeObservation: specs[i].working ? observation(s.id) : null })),
  counts: { agentsByStatus: { working: 12, 'needs-owner': 0, 'waiting-agent': 0, blocked: 0, idle: 0, unknown: 0 }, activeAssignments: 1, ticketsWithAgents: 1, openRequests: 0, ticketsWithOpenRequests: 0, coordinatedAgents: 1 }, warnings: [], index: { entities: [], relations: [], unresolved: [] } } as unknown as WorkSnapshot);
bench.service.workspaceView.get = async () => snapshot;
bench.service.workSnapshot = async () => work();

/* ── Helpers ── */
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const errors: string[] = [], captured: string[] = [], passed: string[] = [];
const until = async (check: () => Promise<boolean> | boolean, label: string, ms = 12000) => { const deadline = Date.now() + ms; while (!await check()) { if (Date.now() > deadline) throw Error(`Timed out: ${label}`); await new Promise(r => setTimeout(r, 40)); } };
const leaks = (page: Page) => page.evaluate(source => {
  const secret = new RegExp(source, 'i'), found: string[] = [];
  if (secret.test(document.body.innerText)) found.push('text: ' + (document.body.innerText.match(new RegExp(`.{0,30}(?:${source}).{0,30}`, 'i'))?.[0] ?? ''));
  for (const element of document.querySelectorAll('[aria-label],[title]')) for (const value of [element.getAttribute('aria-label'), element.getAttribute('title')]) if (value && secret.test(value)) found.push('attribute: ' + value);
  return found;
}, SECRET.source);
async function shot(page: Page, name: string, full = false) {
  if (!before) assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${name}: page overflow`);
  if (!out) return;
  const file = `${before ? 'before' : 'after'}-${name}.png`;
  if (!full) await page.screenshot({ path: join(out, file) });
  else {
    // The Agents page scrolls inside `.agents-page`: grow the viewport to its height for one shot.
    const size = page.viewportSize()!, height = await page.evaluate(() => { const el = document.querySelector('.agents-page'); return el ? el.scrollHeight + el.getBoundingClientRect().top : document.body.scrollHeight; });
    await page.setViewportSize({ width: size.width, height: Math.max(size.height, Math.ceil(height)) }); await page.waitForTimeout(250);
    await page.screenshot({ path: join(out, file) }); await page.setViewportSize(size);
  }
  captured.push(file);
}
async function context(width: number, theme: 'light' | 'dark', observer = false): Promise<BrowserContext> {
  bench.resetDisplay({ 'master-board.theme': theme });
  const ctx = await browser!.newContext({ viewport: { width, height: width > 700 ? 900 : 844 }, colorScheme: theme, reducedMotion: 'reduce', hasTouch: width <= 700 });
  await ctx.addInitScript('globalThis.__name = value => value;');
  await ctx.addInitScript(t => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', t); try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* none */ } }, theme);
  if (observer) await ctx.addCookies([{ name: 'mb_observer', value: '1', url: bench.base }]);
  // #441: an observer's server sends these two through its filter, so the mock does too.
  const sent = (value: object) => observer ? observerFilter(value) as object : value;
  await ctx.route(/\/api\/workspace(?:\?|$)/, route => route.fulfill({ json: sent(snapshot) }));
  await ctx.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: sent(work()) }));
  return ctx;
}
const other = (page: Page) => page.locator('.team-other');
const group = (page: Page, name: string) => other(page).locator('.other-group').filter({ has: page.locator('.other-group__name', { hasText: new RegExp(`^${name}$`) }) });
const tab = (page: Page, name: RegExp) => page.locator('.team-segments').getByRole('button', { name });
const rail = (page: Page) => page.locator('.agents-team-rail');
async function openOther(scope: ReturnType<Page['locator']>) {
  const toggle = scope.getByRole('button', { name: /^Other conversations/ });
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  const bmId = bench.service.mainAgents.snapshot().entries.find(e => e.sessionId === chatOf('bm').id)!.id;
  const goHome = async (page: Page, observer = false) => { await page.goto(`${bench.base}/agents${observer ? '?observer=1' : ''}`); await page.locator('.team-tile').first().waitFor(); await other(page).waitFor(); };
  const goRail = async (page: Page) => { await page.goto(`${bench.base}/main-agents/${encodeURIComponent(bmId)}`); await page.locator('.agent-bar__name').waitFor(); };

  for (const theme of ['light', 'dark'] as const) {
    const ctx = await context(1440, theme), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await goHome(page);
    await tab(page, /^Without a main agent/).click();
    await other(page).scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    if (!before && theme === 'light') {
      // Without a main agent: one project fold, the parent with five sub-agents folded behind one line, the other parent's two open.
      await until(async () => (await group(page, 'atlas').count()) === 1, 'atlas group');
      assert.match(await group(page, 'atlas').locator('.other-group__count').innerText(), /^9$/, 'the group counts its sub-agents');
      const planning = group(page, 'atlas').locator('.agent-node', { has: page.locator('.agent-row__name', { hasText: /^Atlas planning$/ }) }).first();
      const toggle = planning.locator('> .agent-row .agent-row__sub');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'more than three sub-agents start folded');
      assert.match(await toggle.innerText(), /5/);
      assert.equal(await planning.locator('.agent-node--sub').count(), 0);
      const docs = group(page, 'atlas').locator('.agent-node', { has: page.locator('.agent-row__name', { hasText: /^Atlas docs$/ }) }).first();
      assert.deepEqual(await docs.locator('.agent-node--sub .agent-row__name').allInnerTexts(), ['Docs outline', 'Docs examples'], 'three or fewer sub-agents sit open under their parent');
      await toggle.click();
      assert.equal(await planning.locator('.agent-node--sub').count(), 5, 'a click opens the five sub-agents');
      assert.match(await other(page).locator('.team-other__foot').innerText(), /1 private/, 'a private project name is a plain count');
      passed.push('home, Without a main agent: grouped by project, sub-agents indented under their parent, folded above three');
      await shot(page, 'home-without-1440-light');
      // Recent: a ten-conversation project shows its three newest, then "7 more".
      await tab(page, /^Recent/).click();
      await until(async () => (await group(page, 'parcels').count()) === 1, 'parcels group');
      const heads = await other(page).locator('.other-group__name').allInnerTexts();
      assert.deepEqual(heads, ['parcels', 'scratch-2026-11-07-000edf'], 'groups sort by last activity');
      assert.deepEqual(await group(page, 'parcels').locator('.agent-row__name').allInnerTexts(), ['Parcels run 1', 'Parcels run 2', 'Parcels run 3']);
      const more = group(page, 'parcels').getByRole('button', { name: '7 more', exact: true });
      await more.click();
      assert.equal(await group(page, 'parcels').locator('.agent-row__open').count(), 10, '"7 more" shows the whole project');
      await group(page, 'parcels').getByRole('button', { name: 'Show less', exact: true }).click();
      // A project heading folds its group, and the fold is remembered.
      const head = group(page, 'parcels').locator('.other-group__head');
      await head.click(); assert.equal(await head.getAttribute('aria-expanded'), 'false');
      assert.equal(await group(page, 'parcels').locator('.agent-row__open').count(), 0);
      await page.reload(); await other(page).waitFor(); await until(async () => (await group(page, 'parcels').count()) === 1, 'parcels after reload');
      assert.equal(await group(page, 'parcels').locator('.other-group__head').getAttribute('aria-expanded'), 'false', 'fold remembered');
      await group(page, 'parcels').locator('.other-group__head').click();
      passed.push('home, Recent: a 10-conversation project shows 3 + "7 more"; a project heading folds its group and is remembered');
      // A row opens its full chat.
      await group(page, 'parcels').locator('.agent-row__open', { hasText: 'Parcels run 2' }).click();
      await until(() => page.url().includes(`/agents/${encodeURIComponent(chatOf('p2').id)}`), 'chat of Parcels run 2');
      await until(async () => (await page.locator('.agent-bar__name').innerText()) === 'Parcels run 2', 'chat title');
      passed.push('home: a row opens its full chat');
      await goHome(page);
    }
    if (before || theme === 'dark') { await tab(page, /^Without a main agent/).click(); await other(page).scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot(page, `home-without-1440-${theme}`); }
    await tab(page, /^Recent/).click(); await other(page).scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    await shot(page, `home-recent-1440-${theme}`);
    await shot(page, `home-full-1440-${theme}`, true);

    // The rail beside a chat.
    await goRail(page);
    await openOther(rail(page));
    await page.waitForTimeout(300);
    if (!before && theme === 'light') {
      const scratch = rail(page).locator('.team-fold--scratch');
      await scratch.waitFor();
      const scratchToggle = scratch.locator('> .team-fold__toggle');
      assert.match(await scratchToggle.innerText(), /Scratch & one-off\s*4/, 'scratch folders and the quiet one-off fold together');
      assert.equal(await scratchToggle.getAttribute('aria-expanded'), 'false', 'Scratch & one-off starts closed');
      const folds = await rail(page).locator('.team-fold__toggle').allInnerTexts();
      assert.ok(folds.some(text => /^parcels\s*11$/.test(text)), `parcels stays a project: ${folds.join(' | ')}`);
      assert.ok(!folds.some(text => /scratch-2026|quitter/.test(text)), 'no fold per scratch folder');
      // The groups of Other conversations (#278: Background jobs and Hidden are folds of their own after it).
      const order = await rail(page).locator('.team-fold').evaluateAll(nodes => {
        const other = nodes.find(node => /^Other conversations/.test((node.querySelector(':scope > .team-fold__toggle') as HTMLElement | null)?.innerText ?? ''));
        return [...(other?.querySelectorAll('.team-fold') ?? [])].map(node => node.classList.contains('team-fold--scratch'));
      });
      assert.ok(order.length > 1, 'the groups of Other conversations');
      assert.equal(order.lastIndexOf(true), order.length - 1, 'Scratch & one-off is the last group');
      await scratchToggle.click();
      assert.match(await scratch.innerText(), /Scratch try 1[\s\S]*One-off cleanup/);
      await scratchToggle.click();
      passed.push('rail: projects stay groups; scratch and one-off folders fold into one closed "Scratch & one-off · 4" at the bottom');
      // Their team folds from its heading.
      const team = rail(page).locator('.rail-helpers__toggle');
      assert.equal(await team.getAttribute('aria-expanded'), 'true');
      await team.click(); assert.equal(await team.getAttribute('aria-expanded'), 'false');
      assert.equal(await rail(page).locator('.rail-helpers .rail-row').count(), 0, 'Their team folded');
      await team.click(); assert.equal(await rail(page).locator('.rail-helpers .rail-row').count(), 1);
      const detached = rail(page).getByRole('button', { name: /^Without a main agent/ }), wasOpen = await detached.getAttribute('aria-expanded') === 'true';
      await detached.click();
      assert.equal(await detached.getAttribute('aria-expanded'), wasOpen ? 'false' : 'true');
      assert.equal(await rail(page).locator('.team-tree__row').count() > 0, !wasOpen, 'Without a main agent opens and closes from its heading');
      await detached.click();
      const otherToggle = rail(page).getByRole('button', { name: /^Other conversations/ });
      await otherToggle.click(); assert.equal(await rail(page).locator('.other-tools').count(), 0, 'Other conversations closes from its heading');
      await otherToggle.click(); assert.equal(await rail(page).locator('.other-tools').count(), 1);
      passed.push('rail: Their team, Without a main agent and Other conversations headings toggle their fold');
      // A rail row opens its chat; the Agents heading goes home; Back returns.
      await rail(page).locator('.other-row a', { hasText: 'Parcels run 4' }).click();
      await until(() => page.url().includes(`/agents/${encodeURIComponent(chatOf('p4').id)}`), 'rail row opens its chat');
      await until(async () => (await page.locator('.agent-bar__name').innerText()) === 'Parcels run 4', 'rail chat title');
      await page.locator('.agents-header__home').click();
      await until(() => new URL(page.url()).pathname === '/agents', 'Agents heading opens the Agents home');
      await page.locator('.team-tile').first().waitFor();
      await page.goBack();
      await until(() => page.url().includes(`/agents/${encodeURIComponent(chatOf('p4').id)}`), 'Back returns to the chat');
      passed.push('navigation: a rail row opens its chat, the Agents heading opens the home, Back returns');
      await goRail(page); await openOther(rail(page));
      await rail(page).locator('.other-row a').first().hover();
    }
    await shot(page, `rail-1440-${theme}`);
    await rail(page).locator(before ? '.team-fold >> nth=-1' : '.team-fold--scratch').scrollIntoViewIfNeeded(); await page.waitForTimeout(200);
    await shot(page, `rail-bottom-1440-${theme}`);
    await ctx.close();
  }

  /* ── Phone ── */
  {
    const ctx = await context(390, 'light'), page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await goHome(page);
    await tab(page, /^Without a main agent/).click(); await other(page).scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    await shot(page, 'home-without-390-light');
    await tab(page, /^Recent/).click(); await other(page).scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    await shot(page, 'home-recent-390-light');
    await goRail(page);
    await page.getByRole('button', { name: 'Team', exact: true }).click();
    const sheet = page.locator('.team-phone-sheet'); await sheet.waitFor();
    await openOther(sheet); await page.waitForTimeout(300);
    if (!before) assert.equal(await sheet.locator('.team-fold--scratch > .team-fold__toggle').getAttribute('aria-expanded'), 'false', 'phone sheet: scratch closed');
    await shot(page, 'rail-390-light');
    if (!before) { await sheet.locator('.team-fold--scratch').scrollIntoViewIfNeeded(); await page.waitForTimeout(200); await shot(page, 'rail-bottom-390-light'); }
    await ctx.close();
  }

  /* ── Privacy and observer ── */
  if (!before) for (const observer of [true, false]) {
    const ctx = await context(1440, 'light', observer), page = await ctx.newPage(), label = observer ? 'observer' : 'owner, masked';
    page.on('pageerror', error => errors.push(error.message));
    await goHome(page, observer);
    for (const name of [/^Without a main agent/, /^Recent/, /^Open elsewhere/]) {
      await tab(page, name).click();
      for (const toggle of await other(page).locator('.agent-row__sub[aria-expanded="false"]').all()) await toggle.click();
      for (const more of await other(page).getByRole('button', { name: /^\d+ more$/ }).all()) await more.click();
      assert.deepEqual(await leaks(page), [], `${label}: home ${name}`);
    }
    if (observer) assert.equal(await page.locator('.pin-toggle:enabled').count(), 0, 'observer cannot pin');
    await page.goto(`${bench.base}/main-agents/${encodeURIComponent(bmId)}${observer ? '?observer=1' : ''}`); await page.locator('.agent-bar__name').waitFor();
    await openOther(rail(page));
    const scratch = rail(page).locator('.team-fold--scratch > .team-fold__toggle');
    if (await scratch.getAttribute('aria-expanded') === 'false') await scratch.click();
    assert.match(await rail(page).innerText(), /1 private/, `${label}: the private conversation is a plain count in the rail`);
    assert.deepEqual(await leaks(page), [], `${label}: rail`);
    if (observer) assert.equal(await page.locator('.pin-toggle:enabled').count(), 0, 'observer cannot pin in the rail');
    passed.push(`${label}: no private title or project name on the home groups or the rail; private rows are a plain count`);
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.log(`PASS: ${passed.length} checks, ${captured.length} captures.\n- ${passed.join('\n- ')}`);
  if (out) writeFileSync(join(out, `${before ? 'before' : 'after'}-checks.json`), JSON.stringify({ captured, passed, errors, benchOnly: true }, null, 2));
} finally { await browser?.close(); await bench.stop(); }
