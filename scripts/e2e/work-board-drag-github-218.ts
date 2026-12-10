import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Locator, type Page, type Request } from 'playwright-core';
import type { Ticket, TicketMove, TicketProject } from '../../shared/contracts';
import type { DisplayValues } from '../../shared/display-preferences';

// #218, second pass: a person drags GitHub issues on Work → Board with the real mouse.
// The issues have the shape of the live Board: no GitHub project membership, `movable: false`, status "Ouvert".
// One issue is in a GitHub project whose write fails, one in a project whose write is slow.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-board-drag-github-218.ts --no-write --out <directory>
// --before captures the unmodified build and records what failed instead of stopping at the first failure.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
if (outAt < 0 || !process.argv[outAt + 1] || process.argv[outAt + 1].startsWith('--')) throw Error('Pass --out <capture-directory>.');
const out = resolve(process.argv[outAt + 1]);
const before = process.argv.includes('--before');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831');
const now = new Date().toISOString();
const statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
const projects: TicketProject[] = [{ id: 'sample:project', title: 'Sample project', number: 1, url: '', statuses, available: true }];
const issue = (n: number, title: string, project: string | null = null, status = 'Backlog'): Ticket => ({
  id: `github:I_sample${n}`, externalId: `I_sample${n}`, number: n, title, body: 'Synthetic.', status: 'Ouvert', source: 'github',
  repository: 'example/sample', url: `https://github.com/example/sample/issues/${n}`, labels: [], assignees: [], updatedAt: now,
  threadIds: [], issueState: 'open', aliases: [],
  projects: project ? [{ projectId: project, itemId: `item:${n}`, status }] : [],
  // What the GitHub reader sends today for an issue outside every project.
  movable: false, moveReason: 'Choisis un projet pour déplacer ce ticket dans ses statuts.',
});
const tickets = [
  issue(77, 'Rename the sample product'),
  issue(89, 'Show sample calendars together'),
  issue(112, 'Group sample words by topic'),
  issue(164, 'Check the sample reader'),
  issue(301, 'Sample issue whose GitHub write fails', 'sample:project'),
  issue(302, 'Sample issue whose GitHub write is slow', 'sample:project'),
];
const github = () => ({ project: { title: 'example/sample', repository: 'example/sample', url: null }, projects, tickets,
  statuses: ['Backlog', 'En cours', 'Terminé'], fetchedAt: now, stale: false,
  repositoryCoverage: { complete: true, projectsComplete: true, total: tickets.length, warning: null } });
bench.service.github.get = bench.service.github.forView = async () => github() as any;
const githubWrites: string[] = [];
let releaseSlow!: () => void;
const slowGate = new Promise<void>(done => { releaseSlow = done; });
bench.service.github.move = async (id, to, expectedFrom, projectId): Promise<TicketMove> => {
  githubWrites.push(`${id} ${expectedFrom} -> ${to}`);
  const ticket = tickets.find(t => t.id === id)!;
  if (ticket.number === 301) return { outcome: 'failed', ticket, observedStatus: expectedFrom, writtenAt: null, readAt: now, message: 'GitHub refused the write.' };
  await slowGate;
  ticket.projects = ticket.projects!.map(p => p.projectId === projectId ? { ...p, status: to } : p);
  return { outcome: 'confirmed', ticket, observedStatus: to, writtenAt: now, readAt: now, message: 'Confirmed.' };
};
const captures: string[] = [];
const findings: Record<string, unknown> = { startedAt: now, output: out, captures, checks: {} as Record<string, string>, result: 'running' };
const checks = findings.checks as Record<string, string>;
const checkpoint = () => writeFileSync(join(out, 'findings.json'), JSON.stringify(findings, null, 2));
checkpoint();
async function capture(page: Page, name: string) {
  const file = join(out, `${before ? 'before' : 'after'}-${name}.png`);
  await page.screenshot({ path: file }); captures.push(file); checkpoint();
}
const errors: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function open() {
  bench.resetDisplay({ 'master-board.theme': 'light', 'master-board:shape': 'square' } satisfies DisplayValues);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
  await context.addInitScript('window.__name = (f) => f');
  // #291 made project lanes the default of All projects; these checks read the plain columns.
  await context.addInitScript(() => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.work.lanes.v1', 'flat'); });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(8_000);
  await page.goto(bench.base + '/tickets?vue=board');
  await page.locator('.work-card').first().waitFor();
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  await page.waitForTimeout(300);
  return page;
}
const card = (page: Page, id: string) => page.locator(`.work-card:has([data-ticket="${id}"])`);
const lane = (page: Page, column: string) => page.locator(`[data-work-column="${column}"]`);
const columnOf = (page: Page, id: string) => card(page, id).evaluate(el => el.closest('[data-work-column]')!.getAttribute('data-work-column'));
const statusWrite = (request: Request) => request.method() === 'POST' && /\/api\/tickets\/[^/]+\/status$/.test(new URL(request.url()).pathname);
/** A person's drag: press on the card title, move across the lanes in small steps, release over the target. */
async function humanDrag(page: Page, from: Locator, to: Locator) {
  // A person presses once the cards stop moving. During a view transition the page ignores the pointer.
  await page.waitForFunction(() => !document.documentElement.matches(':active-view-transition'));
  await from.scrollIntoViewIfNeeded();
  const a = (await from.boundingBox())!, b = (await to.boundingBox())!;
  // Press on a visible part of the card: the top of the right column can sit under the "Moved" notices.
  const x = a.x + Math.min(a.width / 2, 60);
  const y = await from.evaluate((el, x) => {
    const card = el.closest('.work-card')!, r = card.getBoundingClientRect();
    for (let y = r.bottom - 4; y > r.top; y -= 3) if (card.contains(document.elementFromPoint(x, y))) return y;
    return r.y + r.height * 0.72;
  }, x);
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 12, y + 4, { steps: 3 });
  // Drop in the column body, as a person does: the column's top can sit under the "Moved" notices.
  const ty = b.y + Math.min(b.height / 2, 200);
  await page.mouse.move(b.x + b.width / 2, ty, { steps: 20 });
  await page.mouse.move(b.x + b.width / 2 + 1, ty + 1);
  await page.waitForTimeout(150);
  await page.mouse.up();
}
async function check(name: string, run: () => Promise<void>) {
  findings.stage = name; checkpoint();
  try { await run(); checks[name] = 'pass'; }
  catch (error) {
    checks[name] = `fail: ${String(error).split('\n')[0]}`;
    if (!before) throw error;
  } finally { checkpoint(); }
}
async function landed(page: Page, id: string, column: string) {
  await lane(page, column).locator(`[data-ticket="${id}"]`).waitFor({ timeout: 4_000 });
}
try {
  const page = await open();
  const writes: string[] = [];
  page.on('request', request => { if (statusWrite(request)) writes.push(request.url()); });
  await capture(page, 'board');
  const [a, b, c, d, failing, slow] = tickets;

  await check('mouse drag of an issue outside any project, to an empty lane', async () => {
    assert.equal(await columnOf(page, a.id), 'backlog');
    await capture(page, 'drag-start');
    await humanDrag(page, card(page, a.id).locator('.work-card__title'), lane(page, 'todo'));
    await landed(page, a.id, 'todo');
  });
  await capture(page, 'drag-done');

  await check('drop onto a card that sits in the target lane', async () => {
    await humanDrag(page, card(page, b.id).locator('.work-card__title'), card(page, a.id).locator('.work-card__title'));
    await landed(page, b.id, 'todo');
  });

  await check('locator.dragTo across two lanes', async () => {
    await page.waitForFunction(() => !document.documentElement.matches(':active-view-transition'));
    await card(page, c.id).locator('.work-card__title').dragTo(lane(page, 'active'));
    await landed(page, c.id, 'active');
  });

  await check('a saved move leaves no page transition behind, so the next drag starts at once', async () => {
    // A view transition makes the whole page ignore the pointer while it runs: a press then starts a text selection.
    await page.evaluate(() => {
      const w = window as any; w.__transitions = [];
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = ((update: any) => { w.__transitions.push(performance.now()); return start(update); }) as any;
    });
    // The server answers 600 ms after the drop, as GitHub-backed answers often do.
    await page.route('**/api/tickets/*/status', async route => { await new Promise(r => setTimeout(r, 600)); await route.continue(); });
    const [response] = await Promise.all([
      page.waitForResponse(r => statusWrite(r.request()) && r.url().includes(encodeURIComponent(d.id))),
      humanDrag(page, card(page, d.id).locator('.work-card__title'), lane(page, 'review')),
    ]);
    await page.unroute('**/api/tickets/*/status');
    assert.equal((await response.json()).outcome, 'confirmed');
    await landed(page, d.id, 'review');
    await page.waitForTimeout(300);
    const times: number[] = await page.evaluate(() => (window as any).__transitions);
    assert.ok(times.length > 0, 'the drop itself animates');
    assert.deepEqual(times.filter(t => t > times[0] + 300), [], 'no transition when the server confirms the move');
    // A second drag of the same card as soon as the drop animation ends.
    await humanDrag(page, card(page, d.id).locator('.work-card__title'), lane(page, 'todo'));
    await landed(page, d.id, 'todo');
  });

  await check('the Board keeps the moves after reload, with no GitHub write', async () => {
    await page.reload(); await page.locator('.work-card').first().waitFor();
    await landed(page, a.id, 'todo'); await landed(page, b.id, 'todo'); await landed(page, c.id, 'active');
    await landed(page, d.id, 'todo');
    assert.deepEqual(githubWrites, [], 'an issue outside every project writes nothing to GitHub');
    assert.equal(writes.length, 5);
  });

  await check('a failed GitHub project write keeps the move and shows a quiet note', async () => {
    await humanDrag(page, card(page, failing.id).locator('.work-card__title'), lane(page, 'review'));
    await landed(page, failing.id, 'review');
    await Promise.all([...bench.service.boardSyncs]);
    await page.reload(); await page.locator('.work-card').first().waitFor();
    await landed(page, failing.id, 'review');
    const note = card(page, failing.id).locator('.work-card__sync');
    await note.waitFor({ timeout: 4_000 });
    assert.match(await note.innerText(), /GitHub not updated/);
    assert.equal(await note.getAttribute('title'), 'GitHub refused the write.');
    assert.equal(await card(page, failing.id).locator('.move-note--danger').count(), 0, 'the note is quiet, not an error');
    assert.ok(githubWrites.includes(`${failing.id} Backlog -> To validate`));
  });
  await capture(page, 'sync-failed');

  await check('a slow GitHub project write never holds the card back', async () => {
    await humanDrag(page, card(page, slow.id).locator('.work-card__title'), lane(page, 'active'));
    await landed(page, slow.id, 'active');
    await page.waitForTimeout(400);
    await landed(page, slow.id, 'active');
    assert.equal(await card(page, slow.id).locator('.move-note .spin').count(), 0, 'the card does not wait for GitHub');
    releaseSlow();
    await Promise.all([...bench.service.boardSyncs]);
    assert.equal(slow.projects![0].status, 'In progress', 'the GitHub write follows');
    await page.reload(); await page.locator('.work-card').first().waitFor();
    await landed(page, slow.id, 'active');
    assert.equal(await card(page, slow.id).locator('.work-card__sync').count(), 0);
  });

  await check('no page error', async () => { assert.deepEqual(errors, []); });
  await page.context().close();
  const failed = Object.entries(checks).filter(([, value]) => value !== 'pass');
  findings.result = before ? `before: ${failed.length} of ${Object.keys(checks).length} checks fail` : 'pass';
  if (!before) assert.deepEqual(failed, []);
} catch (error) {
  findings.result = 'failed'; findings.error = String(error);
  const page = browser.contexts().flatMap(context => context.pages()).at(-1);
  if (page && !page.isClosed()) await capture(page, 'failure').catch(() => undefined);
  throw error;
} finally {
  releaseSlow?.();
  checkpoint();
  console.log(JSON.stringify(findings, null, 2));
  await browser.close(); await bench.stop();
}
