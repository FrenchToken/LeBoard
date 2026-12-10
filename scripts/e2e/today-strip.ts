import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { parisDay, parisTime } from '../../server/calendar-validation';
import type { Ticket } from '../../shared/contracts';
import type { TodaySnapshot } from '../../shared/today';

// #553: the line is fed by the rows of Today's list (`/api/today/left` and the day's events), not by its own source.
// Run only with: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/today-strip.ts --no-write -- --out <dir>
// Synthetic to-dos, tickets and agents only. The guard owns HOME, the data folder, the server and the browser.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/today-strip');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const builder = bench.chat('strip-builder', 'Synthetic builder', 2), reviewer = bench.chat('strip-reviewer', 'Synthetic reviewer', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const now = new Date(), day = parisDay(now), dayStart = parisTime(day, '00:00')!;
const todo = (title: string, due: string | null) => bench.service.workBoard.write({ action: 'create', requestId: randomUUID(), title, due }, bench.service.notes);
// Two timed to-dos (one already past, so late; one at 23:59) and three date-only to-dos today; one tomorrow stays off.
const late = todo('Send the sample invoice', parisTime(day, '00:05'));
const evening = todo('Water the test plants', parisTime(day, '23:59'));
const anytime = ['Read the sample notes', 'Sort the demo photos', 'Check the lab order'].map(title => todo(title, day));
const tomorrow = new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
todo('Plan the next sample run', tomorrow);

// Agent work: two assignments on two synthetic tickets, the second one named with a private word.
const ticket = (number: number, title: string): Ticket => ({ id: `issue:${number}`, title, number, externalId: null, body: '', status: 'In progress',
  source: 'github', repository: 'example/sample', url: null, labels: [], assignees: [], updatedAt: now.toISOString(), threadIds: [], issueState: 'open' });
const work = (chat: { id: string }, t: Ticket, startedAt: string) => {
  const a = bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: t.id, role: 'implementer' },
    { kind: 'agent', sessionId: chat.id, ref: 'Synthetic board_work call' }, t).assignment;
  // Back-date the recorded start: the lane reads the revision times.
  bench.service.work.db.prepare("UPDATE work_events SET payload=json_set(payload,'$.at',?) WHERE assignment_id=?").run(startedAt, a.id);
};
const ago = (hours: number) => new Date(Math.max(Date.parse(dayStart), now.getTime() - hours * 3_600_000)).toISOString();
work(builder, ticket(41, 'Sample export retry'), ago(3));
work(reviewer, ticket(42, "Synthetic zephyr review"), ago(1));

const errors: string[] = [];
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function settle(page: Page) {
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.locator('.today-clock').waitFor();
}
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  // 1. The real snapshot: placement, Anytime row, agent lane, clicks; captures at 1440 light and dark, 390 light.
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 390]] as const) {
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme, reducedMotion: 'reduce' });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.goto(bench.base); await settle(page);
    const strip = page.locator('.today-clock');
    await strip.locator('.today-clock__bar').first().waitFor();
    const tag = `${theme}-${width}`;
    check(await strip.locator('.today-clock__bar').count() === 2, `${tag}: two timed to-dos on the line`);
    check((await strip.boundingBox())!.height <= 64.01, `${tag}: the line block is at most 64 px high`);
    const lateMark = strip.locator('.today-clock__bar', { has: page.locator('.today-clock__tip', { hasText: late.title }) });
    const eveningMark = strip.locator('.today-clock__bar', { has: page.locator('.today-clock__tip', { hasText: evening.title }) });
    // The 23:59 bar sits at the right end of the line: after the 23 hour number, before the line's end.
    const placement = await eveningMark.evaluate(mark => {
      const line = mark.closest('.today-clock__line') as HTMLElement;
      return { left: parseFloat((mark as HTMLElement).style.left), h23: parseFloat(line.querySelector<HTMLElement>('[data-hour="23"]')!.style.left), width: line.clientWidth };
    });
    check(placement.left > placement.h23 && placement.left < placement.width, `${tag}: the 23:59 bar at x=${placement.left.toFixed(1)} (hour 23 at ${placement.h23.toFixed(1)}, line ${placement.width})`);
    check(await strip.locator('.today-clock__empty').count() === 0, `${tag}: no "Nothing timed" when to-dos are timed`);
    // A to-do with no time is in the list only, once, and not on the line.
    check(await strip.locator('.today-clock__anytime').count() === 0, `${tag}: no Anytime row under the strip`);
    for (const row of anytime) {
      check(await page.locator(`section.today-day .work-request`, { hasText: row.title }).count() === 1, `${tag}: ${row.title} is listed once`);
      check(!(await strip.textContent())!.includes(row.title), `${tag}: ${row.title} has no time, so no bar`);
    }
    // The line shows what the list shows: the time and the title of each timed row; hour numbers; the time of now.
    check(/^00:05 · Send the sample invoice/.test((await lateMark.getAttribute('aria-label'))!) && (await lateMark.locator('.today-clock__tip').textContent())!.startsWith('00:05 · Send the sample invoice'), `${tag}: a bar names its time and its title`);
    check(await strip.locator('.today-clock__hour:not(.is-quiet)').count() >= 3, `${tag}: hour numbers show`);
    check(await strip.locator('.today-clock__now-time').count() === 1 && /^\d\d:\d\d$/.test((await strip.locator('.today-clock__now-time').textContent())!), `${tag}: the time of now shows`);
    check(!(await strip.textContent())!.includes('Plan the next sample run'), `${tag}: tomorrow stays off the strip`);
    const segments = strip.locator('.today-clock__work');
    check(await segments.count() === 2, `${tag}: two agent segments`);
    check(await strip.locator('.today-clock__work[data-ticket-id="issue:41"]').getAttribute('href') === '/tickets/issue%3A41', `${tag}: a segment opens its ticket`);
    check((await strip.locator('.today-clock__work[data-ticket-id="issue:41"]').getAttribute('title'))!.startsWith('#41 Sample export retry · '), `${tag}: segment label names the ticket`);
    const privateSegment = strip.locator('.today-clock__work.is-private');
    check(await privateSegment.count() === 1 && (await privateSegment.getAttribute('title'))!.startsWith('Private · '), `${tag}: a private ticket's segment says Private`);
    check(!(await strip.evaluate(node => node.outerHTML)).includes("zephyr"), `${tag}: no private ticket title in the strip DOM`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    check(!overflow, `${tag}: no page overflow`);
    await page.screenshot({ path: join(out, `today-strip-${tag}.png`) });
    if (theme === 'light' && width === 1440) {
      await page.screenshot({ path: join(out, `today-strip-${tag}-strip.png`), clip: { ...(await strip.boundingBox())! } });
      // A plain to-do opens in place: its row in « Ce qu'il te reste » is selected and focused.
      // A real mouse click on the title opens what a click on the row's title opens in the list: the row's peek.
      const box = (await lateMark.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      const peek = page.locator('[data-task-peek]');
      await peek.waitFor();
      check((await peek.innerText()).includes('Send the sample invoice'), `${tag}: clicking a mark opens the row's peek`);
      await page.keyboard.press('Escape');
      await peek.waitFor({ state: 'detached' });
      // The list title opens the same peek.
      const listTitle = (await page.locator('[data-day-list] .work-request', { hasText: late.title }).locator('.work-request__open').boundingBox())!;
      await page.mouse.click(listTitle.x + listTitle.width / 2, listTitle.y + listTitle.height / 2);
      await peek.waitFor();
      check((await peek.innerText()).includes('Send the sample invoice'), `${tag}: the list title opens the same peek`);
      await page.screenshot({ path: join(out, `today-strip-${tag}-opened.png`) });
    }
    await context.close();
  }

  // 2. Privacy: a private title shows for the owner who chose "Show private"; an observer with the same choice sees "Private".
  const client = await (await import('playwright-core')).request.newContext({ baseURL: bench.base });
  const today = await (await client.get('/api/today')).json() as TodaySnapshot;
  const left = await (await client.get('/api/today/left', { headers: { 'X-Master-Board-Action': 'local' } })).json() as { items: { kind: string; row?: { id: string; title: string } }[] };
  await client.dispose();
  const secret = "Synthetic zephyr call";
  const patchedLeft = { ...left, items: left.items.map(item => item.row?.id === late.id ? { ...item, row: { ...item.row, title: secret } } : item) };
  for (const mode of ['owner', 'observer'] as const) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    await context.addInitScript(() => { if (window === window.top) localStorage.setItem('mb.showPrivate', '1'); });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/today/left**', route => route.fulfill({ json: patchedLeft }));
    await page.goto(`${bench.base}/${mode === 'observer' ? '?observer=1' : ''}`); await settle(page);
    const strip = page.locator('.today-clock');
    await strip.locator('.today-clock__bar').first().waitFor();
    const html = await strip.evaluate(node => node.outerHTML);
    if (mode === 'owner') {
      check(html.includes(secret), 'owner with Show private: the private to-do title shows');
    } else {
      // The list hides the private row, so the line holds neither its bar nor its title, nor a « Private » stand-in.
      check(!html.includes(secret) && !html.includes("zephyr"), 'observer: no private title in the strip DOM');
      check(await strip.locator('.today-clock__bar', { has: page.locator('.today-clock__tip', { hasText: late.title }) }).count() === 0 && !html.includes(late.title), 'observer: no bar for the private row');
      await page.screenshot({ path: join(out, 'today-strip-observer-1440-strip.png'), clip: { ...(await strip.boundingBox())! } });
    }
    await context.close();
  }

  // 3. Nothing due and no event: the line keeps its hours and has no bar and no title.
  {
    const empty: TodaySnapshot = { ...today, visitThrough: null, today: { ...today.today, events: [] }, agentWork: [],
      workBoard: today.workBoard && { ...today.workBoard, due: [], late: [], older: [], done: [] } };
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/today', route => route.fulfill({ json: empty }));
    await page.goto(bench.base); await settle(page);
    const strip = page.locator('.today-clock');
    await page.route('**/api/today/left**', route => route.fulfill({ json: { items: [], resume: null } }));
    await page.reload(); await settle(page);
    check(await strip.locator('.today-clock__bar, .today-clock__next').count() === 0, 'empty: no bar and no title');
    check(await strip.locator('.today-clock__hour:not(.is-quiet)').count() >= 3, 'empty: the hour numbers stay');
    check(await strip.locator('.today-clock__anytime, .today-clock__empty').count() === 0, 'empty: no Anytime row');
    await page.screenshot({ path: join(out, 'today-strip-empty-1440-strip.png'), clip: { ...(await strip.boundingBox())! } });
    await context.close();
  }
  check(errors.length === 0, `no browser errors: ${errors.join(' | ')}`);
  console.log(`Today strip: ${checks} assertions passed; captures in ${out}.`);
} finally { await browser.close(); await bench.stop(); }
