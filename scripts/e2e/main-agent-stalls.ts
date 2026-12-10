import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import type { PersonalAgentSnapshot, PersonalRole } from '../../shared/personal-agents';
import type { RepairIncident } from '../../shared/workflow-repair';

/*
 * Synthetic Board only. Run the browser checks through scripts/chat-bench/run.ts:
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/main-agent-stalls.ts --no-write
 * --api-only uses the same Hono test server in process. It does not launch a browser or bind a socket.
 * Both modes require the launcher's temporary HOME, MASTER_BOARD_NO_JOBS=1 and stub native commands.
 */
const fixtureHome = process.env.CHAT_BENCH_HOME;
if (!fixtureHome || process.env.HOME !== fixtureHome || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the isolated chat bench environment.');
const apiOnly = process.argv.includes('--api-only');
const { Bench } = await import('../chat-bench/server');
const { PersonalAgentError } = await import('../../server/personal-agent-runtime');
const bench = new Bench(fixtureHome);
bench.rolesOn = true;
const dist = resolve(process.env.CHAT_BENCH_DIST ?? 'dist');
await bench.start(dist);
for (const role of ['coach', 'tutor'] as const) {
  const directory = join(fixtureHome, 'Regie/learning', role);
  mkdirSync(directory, { recursive: true });
  const chat = bench.chat(role, `Synthetic ${role}`, 4);
  writeFileSync(join(directory, '.session-id'), `${chat.nativeId}\n`);
  writeFileSync(join(directory, '.started'), '');
}
writeFileSync(join(fixtureHome, 'Regie/learning/coach/today.json'), JSON.stringify({ v: 1, updatedAt: new Date().toISOString(), items: [] }));
await bench.listen(dist, apiOnly);

// Fake all native execution and ownership. No process is created or signalled by this scenario.
const runtime = bench.service.personalAgents;
const controls = runtime as any;
let held = true, releases = 0, calls = 0, boardRunning = false;
controls.options.autoPump = false;
controls.options.wakeFilter = undefined;
controls.options.prepareInput = undefined;
controls.options.assertUnowned = async () => {
  if (held || boardRunning) { const error = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); error.owner = held ? 'desktop' : 'terminal'; throw error; }
};
controls.options.releaseDesktop = async () => { releases++; held = false; return true; };
controls.driver = async (input: { nativeId: string }) => { calls++; return { nativeId: input.nativeId, text: 'Synthetic completed turn', cost: 0 }; };
const native = bench.service.nativeChat;
const nativeControls = native as any;
const nativeOwner = nativeControls.deps.owner;
nativeControls.deps.owner = async (provider: string, id: string, pids: Set<number>) => held && runtime.roleOf(id)
  ? { owner: 'desktop', reason: 'NATIVE_OWNED_ELSEWHERE', pids: [] }
  : nativeOwner(provider, id, pids);
// Replace only the process-release boundary. The real native admission, queue and fake bench engine still run.
nativeControls.freeThread = async (ref: { session: { nativeId: string } }, closeUntil: number) => {
  if (!held) return false;
  assert.ok(runtime.roleOf(ref.session.nativeId));
  assert.ok(Date.now() <= closeUntil, 'only the explicit send authorizes this release');
  releases++; held = false; return true;
};
const expected: Record<PersonalRole, { count: number; hours: number }> = { coach: { count: 8, hours: 27 }, tutor: { count: 24, hours: 28 } };
for (const role of ['coach', 'tutor'] as const) {
  for (let i = 0; i < expected[role].count; i++) runtime.enqueue(role, { type: 'reader-observations', source: 'synthetic', key: `${role}-${i}`, payload: {} });
  bench.store.db.prepare('UPDATE personal_agent_events SET created_at=? WHERE role=?').run(new Date(Date.now() - expected[role].hours * 3600_000).toISOString(), role);
}
const withdrawn = { id: randomUUID(), role: 'coach', nativeId: runtime.snapshot('coach').nativeId, eventIds: [], status: 'resolved', resolution: 'withdrawn',
  startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), reply: '', error: 'PERSONAL_TURN_WITHDRAWN', ownerId: 'synthetic', ownerPid: 10101, childPid: null };
bench.store.db.prepare('INSERT INTO personal_agent_runs VALUES(?,?,?,?)').run(withdrawn.id, 'coach', 'resolved', JSON.stringify(withdrawn));
const incident: RepairIncident = { id: randomUUID(), jobKey: 'board:coach', workflowId: 'coach', workflowTitle: 'Coach', stepIds: [], reason: 'A synthetic turn did not finish.',
  openedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), state: 'with-manager', attempts: [], diagnosis: null, cardId: null, closedAt: null };
function handoff(state?: string) {
  incident.handoff = state ? { at: new Date().toISOString(), state, code: null } : null;
  bench.store.db.prepare('INSERT INTO workflow_repairs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(incident.id, incident.jobKey, 1, JSON.stringify(incident));
}
handoff();
const read = async (path: string) => {
  const response = apiOnly ? await bench.request(path) : await fetch(`${bench.base}${path}`);
  assert.equal(response.status, 200, path);
  return response.json();
};

const until = async (check: () => boolean | Promise<boolean>, label: string) => {
  const deadline = Date.now() + 5000;
  while (!await check()) {
    if (Date.now() > deadline) throw Error(label);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
const post = (path: string, body: unknown) => bench.request(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: bench.base, 'X-Master-Board-Action': 'local' },
  body: JSON.stringify(body),
});
let browser: Browser | undefined, context: BrowserContext | undefined, page: Page | undefined;
const errors: string[] = [];
try {
  const result = await read('/api/personal-agents');
  for (const agent of result.agents as PersonalAgentSnapshot[]) {
    assert.equal(agent.status, 'held');
    assert.equal(agent.hold?.owner, 'desktop');
    assert.equal(agent.hold?.queuedCount, expected[agent.role].count);
    assert.ok(agent.hold!.oldestAgeMs >= expected[agent.role].hours * 3600_000);
    assert.ok(Number.isFinite(Date.parse(agent.hold!.since)));
    const single = await read(`/api/personal-agents/${agent.role}`);
    assert.equal(single.status, 'held');
    assert.equal(single.hold.queuedCount, expected[agent.role].count);
  }
  assert.equal(releases, 0, 'reading status cannot take Desktop ownership');
  assert.equal(calls, 0);
  for (const state of [undefined, 'blocked', 'queued', 'failed', 'delivered']) {
    handoff(state);
    const repairs = await read('/api/workflow-repairs');
    const receipt = repairs.incidents.find((item: RepairIncident) => item.id === incident.id);
    assert.ok(receipt);
    assert.equal(receipt.handoff?.state, state);
  }
  handoff();

  if (!apiOnly) {
    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
    context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'en-US' });
    await context.addInitScript(() => { if (window !== window.top) return; localStorage.setItem('master-board.locale', 'en'); });
    page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/`);
    for (const role of ['coach', 'tutor'] as const) {
      await page.locator(`.nav__hold[data-role-wait="${role}"]`).waitFor();
      assert.match(await page.locator(`.nav__hold[data-role-wait="${role}"]`).innerText(), new RegExp(`Held in Claude Desktop.*${expected[role].count} events wait`));
    }
    assert.match(await page.locator('.mainagents-line').innerText(), /Claude Desktop.*24 events wait/);
    for (const role of ['coach', 'tutor'] as const) {
      await page.goto(`${bench.base}/roles/${role}`);
      await page.locator('.mainagent-bar').waitFor();
      assert.match(await page.locator('.mainagent-bar').innerText(), new RegExp(`Held in Claude Desktop.*${expected[role].count} events wait`));
      assert.equal(await page.getByText('Ready', { exact: true }).count(), 0);
      assert.ok(!/PERSONAL_[A-Z_]+|NATIVE_[A-Z_]+/.test(await page.locator('body').innerText()));
      await page.locator(`[data-role-wake="${role}"]`).click();
      // #425: the link navigates to the role's #reply first; the focus lands once that render is done.
      assert.equal(await page.waitForFunction(r => document.activeElement === document.querySelector(`textarea[data-role-compose="${r}"]`), role, { timeout: 3000 }).then(() => true, () => false), true);
    }
    assert.equal(releases, 0, 'opening or focusing the composer does not release Desktop');
    // #425 (Sol review of PR 433): the link is clicked as soon as it shows, before the conversation has loaded: the focus
    // still lands in the composer once it is ready. Read-only (observer): the held line stays, its actions go.
    // On a phone the link is a 44 px target.
    await page.goto(`${bench.base}/roles/coach`, { waitUntil: 'commit' });
    await page.locator('[data-role-wake="coach"]').click();
    assert.equal(await page.waitForFunction(() => document.activeElement === document.querySelector('textarea[data-role-compose="coach"]'), undefined, { timeout: 6000 }).then(() => true, () => false), true, 'an early click still reaches the composer');
    await page.goto(`${bench.base}/roles/coach?observer=1`);
    await page.locator('.mainagent-bar').waitFor();
    assert.match(await page.locator('.mainagent-bar').innerText(), /Held in Claude Desktop/);
    assert.equal(await page.locator('[data-role-wake="coach"]').count(), 0, 'no action in read-only');
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
    const small = await phone.newPage();
    await small.goto(`${bench.base}/roles/coach`);
    await small.locator('[data-role-wake="coach"]').waitFor();
    assert.ok((await small.locator('[data-role-wake="coach"]').boundingBox())!.height >= 44, 'a 44 px target on a phone');
    await phone.close();
    await context.clearCookies();
    // Back where the next steps start: the Tutor's page.
    await page.goto(`${bench.base}/roles/tutor`);
    await page.locator('textarea[data-role-compose="tutor"]').waitFor();
  }

  // NativeChat's role-page composer sends to the native queue, not the separate personal-agent event queue.
  const tutorId = `claude:${runtime.snapshot('tutor').nativeId}`;
  const sendPath = `/api/sessions/${encodeURIComponent(tutorId)}/native/send`;
  let requestId: string;
  if (page) {
    await page.locator('textarea[data-role-compose="tutor"]').fill('Synthetic message');
    const response = page.waitForResponse(value => new URL(value.url()).pathname === sendPath && value.request().method() === 'POST');
    await page.locator('textarea[data-role-compose="tutor"]').press('Enter');
    const accepted = await response;
    assert.equal(accepted.status(), 202);
    requestId = (await accepted.json()).requestId;
  } else {
    requestId = randomUUID();
    const accepted = await post(sendPath, { requestId, text: 'Synthetic message' });
    assert.equal(accepted.status, 202);
    assert.equal((await accepted.json()).requestId, requestId);
  }
  assert.ok(native.knows(tutorId, requestId), 'the real send route keeps the message durably');
  await until(async () => {
    const snapshot = await native.snapshot(tutorId);
    assert.equal(snapshot.queueHold, null, 'the synthetic native send must not be refused');
    return bench.turns.length === 1;
  }, 'The native message did not reach the fake engine.');
  const turn = bench.turns[0];
  assert.equal(turn.input.text, 'Synthetic message');
  assert.equal(turn.input.nativeId, runtime.snapshot('tutor').nativeId);
  assert.equal(turn.input.requestId, requestId);
  assert.equal((await native.snapshot(tutorId)).turn?.text, 'Synthetic message');
  assert.equal(runtime.snapshot('tutor').events.some(event => event.type === 'human-message'), false);
  assert.equal(releases, 1);
  assert.equal(calls, 0, 'the role-page send uses the native engine, not the background role driver');
  turn.finish();
  await until(async () => (await native.snapshot(tutorId)).turn?.status === 'completed', 'The fake native turn did not complete.');

  // An event arriving during a Board turn cannot hide Stop by reporting that driver's process as a terminal owner.
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  controls.driver = async (input: { nativeId: string }) => {
    calls++; boardRunning = true; await done; boardRunning = false;
    return { nativeId: input.nativeId, text: 'Synthetic Board result', cost: 0 };
  };
  runtime.enqueue('tutor', { type: 'evidence', source: 'synthetic', key: 'board-turn', payload: {} });
  const pump = runtime.pump('tutor');
  try {
    await until(() => boardRunning, 'The synthetic Board turn did not start.');
    runtime.enqueue('tutor', { type: 'evidence', source: 'synthetic', key: 'during-board-turn', payload: {} });
    const single = await read('/api/personal-agents/tutor');
    const listed = (await read('/api/personal-agents')).agents.find((agent: PersonalAgentSnapshot) => agent.role === 'tutor');
    for (const agent of [single, listed]) { assert.equal(agent.status, 'running'); assert.equal(agent.hold, null); assert.ok(agent.activeRunId); }
    if (page) {
      await page.goto(`${bench.base}/roles/tutor`);
      await page.locator('.mainagent-bar .role-stop__btn').waitFor();
      assert.equal(await page.locator('.mainagent-bar .role-stop__btn').isEnabled(), true);
    }
  } finally { finish(); await pump; }

  if (page) {
    // Remove only synthetic queue data to isolate Today repair copy from the ownership hold.
    bench.store.db.prepare("UPDATE personal_agent_events SET state='completed' WHERE state='queued'").run();
    for (const state of [undefined, 'blocked', 'queued', 'failed', 'delivered']) {
      handoff(state);
      const repairs = await read('/api/workflow-repairs');
      const saved = repairs.incidents.find((row: RepairIncident) => row.id === incident.id);
      assert.ok(saved);
      assert.equal(saved.handoff?.state, state);
      await page.goto(`${bench.base}/`);
      await page.locator('.mainagents-line').waitFor();
      assert.equal(await page.locator('.mainagents-line a').count(), 2);
      assert.ok(!(await page.locator('.today-zones').innerText()).includes('the Board manager is on it'));

    }
    assert.deepEqual(errors, []);
  }
  // The other send action really does use personal events. Held roles accept it and expose queued messages.
  held = true;
  for (const role of ['coach', 'tutor'] as const) {
    const message = { requestId: randomUUID(), text: 'Synthetic queued role message' };
    const accepted = await post(`/api/personal-agents/${role}/messages`, message);
    assert.equal(accepted.status, 202);
    const receipt = await accepted.json();
    const snapshot = await read(`/api/personal-agents/${role}`) as PersonalAgentSnapshot;
    const queued = snapshot.events.find(event => event.id === receipt.id);
    assert.equal(queued?.type, 'human-message');
    assert.equal(queued?.state, 'queued');
    assert.equal(queued?.payload.text, message.text);
  }
  assert.equal(releases, 1, 'queuing a role event alone releases no process');
  // #425 (Sol review of PR 433): /api/agents/team reads « held » as /api/personal-agents does, at the time of the read.
  // It never waits for that inspection (a display read polled every 5 s): it answers from the last one and starts the next
  // in the background, so with a slow inspection (250 ms) the response stays fast, and the state turns at the next refresh.
  const teamState = async () => (await read('/api/agents/team')).nodes.find((node: { name: string }) => node.name === 'Coach')?.presence.state;
  const inspect = controls.options.assertUnowned;
  controls.options.assertUnowned = async (...args: unknown[]) => { await new Promise(done => setTimeout(done, 250)); return inspect(...args); };
  const timed = async () => { const start = performance.now(); const state = await teamState(); return { state, ms: performance.now() - start }; };
  await timed(); await new Promise(done => setTimeout(done, 2500));
  const heldRead = await timed();
  assert.equal(heldRead.state, 'elsewhere', 'held: open elsewhere');
  assert.ok(heldRead.ms < 150, `the team read does not wait for the 250 ms inspection (${Math.round(heldRead.ms)} ms)`);
  held = false;
  await new Promise(done => setTimeout(done, 2500));
  await timed();
  await new Promise(done => setTimeout(done, 5000));
  const released = await timed();
  assert.notEqual(released.state, 'elsewhere', 'Desktop let go: one refresh later the team no longer says open elsewhere');
  assert.ok(released.ms < 150, `still fast (${Math.round(released.ms)} ms)`);
  controls.options.assertUnowned = inspect;
  held = true;
  console.log(JSON.stringify({ scenario: 'main-agent-stalls', api: 'passed', browser: apiOnly ? 'not-run' : 'passed' }));
} finally {
  await context?.close();
  await browser?.close();
  await runtime.shutdown();
  await bench.stop();
}
