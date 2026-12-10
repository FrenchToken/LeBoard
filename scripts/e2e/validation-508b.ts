import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

/*
 * #508 part B: a delivery says who validates. An `owner` delivery shows « what to look at » under its row; an `agent` delivery
 * is agent activity from the start and reads « Validated by an agent » or « Returned by an agent » once a reviewer judged it.
 * Synthetic data only: a temporary HOME and data folder, no real Board, no jobs, no native agents.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/validation-508b.ts --no-write -- --out <dir> [--baseline]
 * --baseline captures the base build on the same four deliveries (none has `validation`: today every one waits for him).
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher with its temporary home.');
}
const baseline = process.argv.includes('--baseline');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt < 0 ? '.local/e2e/validation-508b' : process.argv[outAt + 1], baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } },
  projects: [{ id: 'sample-app', label: 'Library app', repositories: ['example/sample'] }] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const builder = bench.chat('validation-builder', 'Builder', 2);
const coordinator = bench.chat('validation-coordinator', 'Coordinator', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const now = Date.now(), iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
const ticket = (n: number, title: string, status: string) => ({ id: `github:example/sample#${n}`, title, number: n, body: 'Synthetic.', status, source: 'github' as const,
  repository: 'example/sample', externalId: `I_sample${n}`, url: `https://github.com/example/sample/issues/${n}`, labels: [], assignees: [], updatedAt: iso(0), threadIds: [], issueState: 'open' as const,
  projects: [{ projectId: 'PVT_sample', itemId: `ITEM_${n}`, status }] });
// After this change an agent-validated ticket sits in Done, a pending or returned one in In progress. Before it, every delivery waited in To validate.
const tickets = [
  ticket(61, 'Sample reader shows its page title', 'To validate'),
  ticket(62, 'Sample export tests cover the filters', baseline ? 'To validate' : 'Done'),
  ticket(63, 'Sample search ranks exact words first', baseline ? 'To validate' : 'In progress'),
  ticket(64, 'Sample shelf labels are sorted', baseline ? 'To validate' : 'In progress'),
];
bench.service.github.get = bench.service.github.forView = async () => ({ project: { title: 'Sample workspace', repository: 'example/sample', url: null },
  projects: [{ id: 'PVT_sample', title: 'Sample board', number: 4, url: 'https://github.com/orgs/example/projects/4', statuses: ['Backlog', 'To do', 'In progress', 'To validate', 'Done'], available: true }],
  tickets, statuses: ['Backlog', 'To do', 'In progress', 'To validate', 'Done'], fetchedAt: iso(0), stale: false }) as never;

const LOOK = 'Open the sample reader: the page title shows above the first line.';
const actor = (chat: { id: string }) => ({ kind: 'agent' as const, sessionId: chat.id, ref: 'synthetic board_work call' });
const deliver = (t: typeof tickets[number], summary: string, validation?: { by: 'owner' | 'agent'; look?: string }) => {
  const a = bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: t.id, role: 'implementer', sessionId: builder.id } as never, actor(builder), t as never).assignment;
  bench.service.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: a.id, expectedRevision: a.revision, endReason: 'completed',
    result: { summary, prs: [], delivered: true, ...(!baseline && validation ? { validation } : {}) } } as never, actor(builder), t as never);
};
deliver(tickets[0], 'The reader shows the page title above the first line.', { by: 'owner', look: LOOK });
deliver(tickets[1], 'Tests now cover the filters of the sample export.', { by: 'agent' });
deliver(tickets[2], 'Exact words rank first in the sample search.', { by: 'agent' });
deliver(tickets[3], 'Shelf labels are sorted by name.', { by: 'agent' });
bench.service.work.observeTickets(tickets as never);
const caller = { sessionId: coordinator.id, parent: coordinator.nativeId, toolUseId: 'toolu_validation508b', attribution: 'confirmed-transcript' as const };
const PROOF = '/artifacts/sample-captures';
const call = (input: Record<string, unknown>) => bench.service.applyNativeWorkCall(caller, input) as Promise<Record<string, unknown>>;
if (!baseline) {
  for (const t of [tickets[1], tickets[3]]) await call({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: t.id, role: 'coordinator' });
  await call({ action: 'validate', requestId: randomUUID(), ticket: tickets[1].id, verdict: 'pass', summary: 'All three checks hold on the installed Board.', proof: [PROOF], checks: [{ check: 'The filters test fails without the fix', result: 'yes' }] });
  await call({ action: 'validate', requestId: randomUUID(), ticket: tickets[3].id, verdict: 'fail', summary: 'The labels are sorted, but the sort ignores capitals.', proof: [PROOF], checks: [{ check: 'Labels with capitals sort with the rest', result: 'no: capitals come first' }] });
}

const errors: string[] = [];
const checks: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function open(width: number, theme: 'light' | 'dark', path: string) {
  bench.resetDisplay({ 'master-board.theme': theme, 'master-board.work.view.v2': 'board' });
  const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, colorScheme: theme, reducedMotion: 'reduce' });
  await context.addInitScript('window.__name = (f) => f');
  await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('mb.showPrivate', '0'); localStorage.setItem('master-board.work.view.v2', 'board'); localStorage.setItem('mb.nouveau.scope', 'unseen'); localStorage.setItem('mb.nouveau.order', 'time'); } catch { /* sandboxed frame */ } });
  const p = await context.newPage();
  p.setDefaultTimeout(10_000);
  p.on('pageerror', error => errors.push(error.message));
  p.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
  await p.goto(`${bench.base}${path}`);
  await p.waitForFunction(() => !document.querySelector('.is-booting, .route-loading'));
  return p;
}
const shot = async (p: Page, name: string) => { await p.waitForTimeout(500); await p.screenshot({ path: join(out, `${name}.png`) }); };
const check = async (name: string, run: () => Promise<void>) => { await run(); checks.push(name); };
const api = async (path: string) => { const r = await fetch(`${bench.base}${path}`); return { status: r.status, body: await r.json() as any }; };
const bell = (p: Page) => p.locator('[data-nouveau-bell]:visible .nv-bell__button');
const unfold = async (p: Page) => {
  const fold = p.locator('.nv-bell__panel [data-fold="activity"]');
  if (!(await fold.count())) return;
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
};

try {
  for (const [width, theme] of [[1440, 'light'], [1440, 'dark']] as const) {
    const tag = `${width}-${theme}`;
    {
      const p = await open(width, theme, '/');
      await p.locator('.today-zones__header').waitFor();
      await bell(p).click();
      await p.locator('.nv-bell__panel .nv-row').first().waitFor();
      await shot(p, `bell-${tag}`);
      await unfold(p);
      await shot(p, `bell-activity-${tag}`);
      await p.keyboard.press('Escape');
      await p.goto(`${bench.base}/work`);
      await p.locator('[data-work-card]').first().waitFor();
      await shot(p, `work-${tag}`);
      await p.goto(`${bench.base}/inbox?tab=done`);
      await p.locator('.done-row').first().waitFor();
      await shot(p, `done-${tag}`);
      await p.context().close();
    }
  }
  if (baseline) throw 'baseline-done';

  const nouveau = (await api('/api/nouveau')).body;
  const rowOf = (n: number) => nouveau.items.find((item: { kind: string; title: string }) => item.kind === 'delivery' && item.title.startsWith(`#${n} `));
  await check('the API: the owner delivery is for him with its look line; the three agent deliveries are activity, by state', async () => {
    assert.deepEqual([rowOf(61).relevance, rowOf(61).forYou, rowOf(61).action, rowOf(61).validation], ['you', true, 'validate', { by: 'owner', state: 'pending', look: LOOK }]);
    assert.deepEqual([rowOf(62).relevance, rowOf(62).forYou, rowOf(62).validation.state], ['activity', false, 'validated']);
    assert.deepEqual([rowOf(63).relevance, rowOf(63).forYou, rowOf(63).validation.state], ['activity', false, 'pending']);
    assert.deepEqual([rowOf(64).relevance, rowOf(64).forYou, rowOf(64).validation.state], ['activity', false, 'returned']);
    assert.equal(nouveau.unseen, nouveau.items.filter((item: { relevance: string; seenAt: string | null }) => item.relevance === 'you' && !item.seenAt).length, 'the badge counts only what is for him');
    assert.equal(nouveau.unseen, 1, 'only the owner delivery');
  });
  await check('the bell: the owner row shows its look line (one line, ellipsis); the agent rows sit folded under Agent activity with their verdict words', async () => {
    const p = await open(1440, 'light', '/');
    await p.locator('.today-zones__header').waitFor();
    await bell(p).click();
    const panel = p.locator('.nv-bell__panel');
    await panel.locator('.nv-row').first().waitFor();
    const owner = panel.locator(`[data-nouveau-row="${rowOf(61).id}"]`);
    assert.equal(await owner.locator('[data-look]').innerText(), LOOK);
    assert.equal(await owner.locator('.nv-row__kind').innerText(), 'To validate');
    const style = await owner.locator('[data-look]').evaluate(el => { const s = getComputedStyle(el); return { white: s.whiteSpace, overflow: s.textOverflow, size: parseFloat(s.fontSize), height: el.getBoundingClientRect().height }; });
    assert.deepEqual([style.white, style.overflow], ['nowrap', 'ellipsis']);
    assert.ok(style.size >= 14, `look font ${style.size}`);
    assert.ok(style.height < 32, `look is one line: ${style.height}`);
    for (const n of [62, 63, 64]) assert.equal(await panel.locator(`[data-nouveau-row="${rowOf(n).id}"]`).count(), 0, `#${n} is folded, not in the main list`);
    await unfold(p);
    for (const [n, words] of [[62, 'Validated by an agent'], [63, 'To validate by an agent'], [64, 'Returned by an agent']] as const)
      assert.equal(await panel.locator(`[data-nouveau-row="${rowOf(n).id}"] .nv-row__kind`).innerText(), words);
    assert.equal(await panel.locator(`[data-nouveau-row="${rowOf(62).id}"] [data-look]`).count(), 0, 'an agent row has no look line');
    await p.context().close();
  });
  await check('the Inbox New tab shows the same look line', async () => {
    const p = await open(1440, 'light', '/inbox?tab=new');
    await p.locator('[data-nouveau="page"] .nv-row').first().waitFor();
    assert.equal(await p.locator(`[data-nouveau="page"] [data-nouveau-row="${rowOf(61).id}"] [data-look]`).innerText(), LOOK);
    await p.context().close();
  });
  await check('the Work board: the owner card shows its look line; the agent cards say who validated; no agent card sits in To validate', async () => {
    const p = await open(1440, 'light', '/work');
    await p.locator('[data-work-card]').first().waitFor();
    assert.equal(await p.locator('[data-ticket="github:example/sample#61"] [data-look]').innerText(), LOOK);
    // Done is folded by default: an agent-validated ticket is out of his way, and one click shows it.
    await p.getByText('1 done').click();
    await p.locator('[data-ticket="github:example/sample#62"]').waitFor();
    await shot(p, 'work-done-open-1440-light');
    assert.equal(await p.locator('[data-ticket="github:example/sample#62"] [data-agent-validation="validated"]').innerText(), 'Validated by an agent');
    assert.equal(await p.locator('[data-ticket="github:example/sample#63"] [data-agent-validation="pending"]').innerText(), 'To validate by an agent');
    assert.equal(await p.locator('[data-ticket="github:example/sample#64"] [data-agent-validation="returned"]').innerText(), 'Returned by an agent');
    const review = await p.evaluate(() => [...document.querySelectorAll('[data-work-card]')].filter(card => card.closest('[data-column="review"]')).map(card => card.getAttribute('data-ticket')));
    assert.ok(!review.some(id => ['github:example/sample#62', 'github:example/sample#63', 'github:example/sample#64'].includes(id!)), `review column: ${review}`);
    await p.context().close();
  });
  await check('Inbox › Done: he can still send back an agent-validated ticket; the owner delivery keeps Validate and Send back', async () => {
    const p = await open(1440, 'light', '/inbox?tab=done');
    await p.locator('.done-row').first().waitFor();
    const agentRow = p.locator('.done-row[data-ticket="github:example/sample#62"]');
    assert.equal(await agentRow.locator('[data-agent-validated]').innerText(), 'Validated by an agent');
    assert.equal(await agentRow.getByRole('button', { name: 'Send back' }).isEnabled(), true);
    const ownerRow = p.locator('.done-row[data-ticket="github:example/sample#61"]');
    assert.equal(await ownerRow.locator('[data-look]').innerText(), LOOK);
    assert.equal(await ownerRow.getByRole('button', { name: 'Validate' }).isEnabled(), true);
    assert.equal(await p.locator('.done-row[data-ticket="github:example/sample#63"]').count(), 0, 'a pending agent delivery is not his to validate');
    await p.context().close();
  });
  await check('the Work snapshot carries the validation of the latest delivery', async () => {
    const work = (await api('/api/work')).body;
    const of = (n: number) => work.tickets.find((t: { ticket: { number: number } }) => t.ticket.number === n).validation;
    assert.deepEqual([of(61).by, of(61).state, of(61).look], ['owner', 'pending', LOOK]);
    assert.deepEqual([of(62).by, of(62).state, of(62).summary], ['agent', 'validated', 'All three checks hold on the installed Board.']);
    assert.equal(of(64).state, 'returned');
  });
  await check('no page error', async () => assert.deepEqual(errors, []));
} catch (error) {
  if (error !== 'baseline-done') throw error;
} finally {
  writeFileSync(join(out, 'findings.json'), JSON.stringify({ baseline, checks, errors }, null, 2));
  console.log(JSON.stringify({ baseline, checks, errors }, null, 2));
  await browser.close(); await bench.stop();
}
