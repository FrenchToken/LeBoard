import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import type { GraphWorkflow, WorkflowGraph } from '../../shared/workflow-graph';
import type { RepairIncident } from '../../shared/workflow-repair';

/*
 * #610 on the synthetic Board: a repair whose diagnosis says only Owner can act posts no card from code. It hands the
 * incident to the Board manager with the ask-owner instruction, and /workflows shows « A besoin de toi » at 1440 px.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/repair-needs-owner-610.ts --no-write [--shots dir]
 */
const fixtureHome = process.env.CHAT_BENCH_HOME;
if (!fixtureHome || process.env.HOME !== fixtureHome || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the isolated chat bench environment.');
const { Bench } = await import('../chat-bench/server');
const { HUMAN_HANDOFF } = await import('../../server/workflow-repair');
const { rawDataIn } = await import('../../shared/plain-card');
const shots = process.argv.includes('--shots') ? resolve(process.argv[process.argv.indexOf('--shots') + 1]) : null;
const bench = new Bench(fixtureHome);
const dist = resolve(process.env.CHAT_BENCH_DIST ?? 'dist');
await bench.start(dist);
await bench.listen(dist);

// The bench lists the Coach as an undescribed job; on the Board it is a described workflow, shown in the main list.
// The real card of 26/11 pasted this kind of diagnosis. Here it stays in the hand-off, never in a card.
const cause = 'The Coach has not refreshed today.json since 16:16 UTC; CLAUDE.md:34 pauses the Board until 7/12.';
const real = await bench.service.workflowGraph.get(true);
const coach = real.workflows.find(w => w.id === 'coach') ?? real.workflows.find(w => /coach/i.test(w.title));
assert.ok(coach, 'the bench graph has a Coach workflow');
const coachSteps = new Set(coach.stepIds);
const broken: WorkflowGraph = {
  ...real,
  workflows: real.workflows.map(w => w.id === coach.id ? { ...w, described: true, purpose: w.purpose || 'Keeps your day up to date.', status: 'failed', reason: 'today.json is older than its freshness check.' } as GraphWorkflow : w),
  steps: real.steps.map(s => coachSteps.has(s.id) ? { ...s, status: 'failed', reason: 'today.json is older than its freshness check.', source: s.source ?? { kind: 'board', nativeId: 'coach' } } : s),
};
assert.ok(broken.steps.some(s => coachSteps.has(s.id)), 'the Coach has steps to break');
const graphs = bench.service.workflowGraph as unknown as { get: (refresh?: boolean) => Promise<WorkflowGraph> };
graphs.get = async () => broken;
const handoffs: string[] = [];
const deps = (bench.service.workflowRepair as unknown as { deps: Record<string, unknown> }).deps;
Object.assign(deps, {
  graph: async () => broken,
  retry: async () => null, // No safe re-run: the repair goes straight to its diagnosis.
  diagnose: async () => ({ diagnosis: { cause, evidence: ['CLAUDE.md:34', 'today.json:531'], fixKind: 'human', plan: 'Owner chooses one of two options.', forOwner: 'Le Coach ne met plus à jour ta journée depuis cet après-midi.' }, nativeId: null, costUsd: 0 }),
  handOff: async (text: string) => { handoffs.push(text); return { state: 'queued', code: null, sessionId: 'claude:00000000-0000-4000-8000-000000000610' }; },
  delivery: async () => null,
});
delete deps.worker;

let browser: Browser | undefined;
const checks: string[] = [];
try {
  const cardsBefore = bench.service.attention.list().length;
  await bench.service.workflowRepair.sync();
  await bench.service.workflowRepair.sync();
  const incident = (bench.service.workflowRepair.list(true) as RepairIncident[]).find(i => i.workflowId === coach.id);
  assert.ok(incident, 'one open incident for the Coach');
  assert.equal(incident.state, 'needs-owner'); checks.push('state needs-owner');
  assert.equal(incident.cardId, null);
  const cards = bench.service.attention.list();
  assert.equal(cards.length, cardsBefore, 'no card was posted');
  assert.equal(cards.filter(r => r.asker?.sessionId === 'board:workflow-repair' || r.system?.kind === 'workflow-repair').length, 0); checks.push('no system card');
  assert.equal(handoffs.length, 1, 'one hand-off');
  assert.ok(handoffs[0].includes(HUMAN_HANDOFF), 'the hand-off carries the ask-owner instruction'); checks.push('hand-off text');
  assert.ok(handoffs[0].includes(cause), 'the diagnosis goes to the manager as data');

  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'fr-FR' });
  await context.addInitScript(() => { if (window === window.top) localStorage.setItem('master-board.locale', 'fr'); });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${bench.base}/workflows`);
  const row = page.locator('.wg-row', { has: page.locator('.wg-row__title', { hasText: coach.title }) }).first();
  await row.waitFor({ timeout: 10_000 }).catch(async e => { if (shots) await page.screenshot({ path: join(shots, 'workflows-missing.png'), fullPage: true }); console.log(JSON.stringify({ coach: { id: coach.id, title: coach.title, described: coach.described }, url: page.url() })); console.log((await page.locator('#main').innerText()).slice(0, 1500)); throw e; });
  assert.equal((await row.locator('.wg-row__state').innerText()).trim(), 'A besoin de toi'); checks.push('/workflows row « A besoin de toi »');
  const reason = (await row.locator('.wg-row__reason').innerText()).trim();
  assert.equal(reason, 'Le Coach ne met plus à jour ta journée depuis cet après-midi. Transmis au Board manager : la question arrive dans ton Inbox.'); checks.push('queued row: « Transmis au Board manager »');
  assert.deepEqual(rawDataIn(reason), [], 'no path, line, UTC, JSON or third person on the row'); checks.push('row has no raw data');
  const saved = (await (await fetch(`${bench.base}/api/workflow-repairs`)).json()).incidents.find((i: RepairIncident) => i.id === incident.id);
  assert.equal(saved.diagnosis.cause, cause, 'the raw cause stays in the incident log'); checks.push('raw cause kept in the incident');
  if (shots) { mkdirSync(shots, { recursive: true }); await row.screenshot({ path: join(shots, 'workflows-row-1440.png') }); await page.screenshot({ path: join(shots, 'workflows-1440.png') }); }
  // The bell keeps clear of the header's Refresh button.
  const bell = await page.locator('.nv-bell__button:visible').first().boundingBox();
  const refresh = await page.locator('.wg-head button').first().boundingBox();
  assert.ok(bell && refresh, 'bell and Refresh are on screen');
  assert.ok(refresh.x + refresh.width <= bell.x || refresh.y + refresh.height <= bell.y, `the bell does not cover Refresh (${JSON.stringify({ refresh, bell })})`); checks.push('bell clear of Refresh');
  if (shots) await page.screenshot({ path: join(shots, 'workflows-head-1440.png'), clip: { x: 0, y: 0, width: 1440, height: 140 } });

  // The detail page: the plain sentence and the hand-off state; the raw cause only behind a closed fold.
  await page.goto(`${bench.base}/workflows/${encodeURIComponent(coach.id)}`);
  const facts = page.locator('.wp-head .wp-facts').first();
  await facts.waitFor();
  const fold = page.locator('details.wp-technical');
  assert.equal(await fold.count(), 1); assert.equal(await fold.evaluate(node => (node as HTMLDetailsElement).open), false, 'closed by default');
  assert.equal((await fold.locator('summary').innerText()).trim(), 'Détails techniques');
  const visible = await facts.evaluate(node => { const copy = node.cloneNode(true) as HTMLElement; copy.querySelectorAll('details').forEach(d => d.remove()); return copy.innerText; });
  assert.deepEqual(rawDataIn(visible), [], `no raw data outside the fold: ${visible}`); checks.push('detail page: plain text only, fold closed');
  if (shots) await page.screenshot({ path: join(shots, 'workflow-detail-folded-1440.png'), clip: { x: 0, y: 0, width: 1440, height: 420 } });
  await fold.locator('summary').click();
  assert.match(await fold.locator('pre').innerText(), /CLAUDE\.md:34/); checks.push('fold holds the raw cause');
  if (shots) await page.screenshot({ path: join(shots, 'workflow-detail-open-1440.png'), clip: { x: 0, y: 0, width: 1440, height: 560 } });

  // The manager asks with the requestId of its hand-off: the row says it, and the page links the card.
  const saved2 = (bench.service.workflowRepair.list(true) as RepairIncident[]).find(i => i.id === incident.id)!;
  assert.ok(handoffs[0].includes(`Use requestId ${saved2.askRequestId}`));
  const manager = `claude:${randomUUID()}`;
  const asked = bench.service.attention.ask({ sessionId: manager, parent: manager.slice(7), toolUseId: 't610', attribution: 'connection' }, { requestId: saved2.askRequestId!, document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Ta journée', ask: 'Le Coach ne met plus à jour ta journée. Tu fais une pause du Board ?',
    accepts: { text: true }, options: [{ id: 'pause', label: 'Oui, pause' }, { id: 'no', label: 'Non' }] } as never });
  await page.goto(`${bench.base}/workflows`);
  await row.waitFor();
  assert.match(await row.locator('.wg-row__reason').innerText(), /Le Board manager te pose la question dans l’Inbox\.$/); checks.push('row once the card exists');
  await page.goto(`${bench.base}/workflows/${encodeURIComponent(coach.id)}`);
  await page.locator('.wp-card-link').waitFor();
  assert.equal(await page.locator('.wp-card-link').getAttribute('href'), `/inbox/${encodeURIComponent(asked.id)}`); checks.push('detail links the card');
  if (shots) await page.screenshot({ path: join(shots, 'workflow-detail-card-1440.png'), clip: { x: 0, y: 0, width: 1440, height: 420 } });

  // « Pas encore » needs a note: the send button waits for words.
  const author = `claude:${randomUUID()}`;
  const net = bench.service.attention.ask({ sessionId: author, parent: author.slice(7), toolUseId: 'go610', attribution: 'connection' }, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Ton go sur une page', ask: 'La page « Plan » attend ta décision. Tu donnes ton go, ou tu dis ce qu’il faut changer ?',
    accepts: { text: true }, options: [{ id: 'go', label: 'Go' }, { id: 'not-yet', label: 'Pas encore : je dis quoi changer', needsNote: true }] } as never });
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(net.id)}`);
  await page.locator('.qopts__item', { hasText: 'Pas encore' }).first().click();
  const send = page.locator('.qform__send:visible').first();
  assert.equal(await send.isDisabled(), true, 'empty note: no send');
  await page.locator('.qform__note-needed:visible').first().waitFor(); checks.push('« Pas encore » waits for a note');
  assert.doesNotMatch(await page.locator('.qform__text:visible').first().getAttribute('placeholder') ?? '', /facultatif/, 'the note is not called optional');
  if (shots) await page.screenshot({ path: join(shots, 'page-go-note-needed-1440.png') });
  await page.locator('.qform__text:visible').first().fill('Une intro plus courte.');
  assert.equal(await send.isDisabled(), false, 'with a note: send'); checks.push('a note enables send');

  await page.goto(`${bench.base}/inbox`);
  await page.waitForLoadState('networkidle');
  assert.equal(await page.getByText(/needs you$|Check again|Ignore until it succeeds/).count(), 0, 'no repair card in the Inbox'); checks.push('Inbox has no repair card');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ scenario: 'repair-needs-owner-610', passed: checks }));
} finally {
  await browser?.close();
  await bench.stop();
}
