import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { Ticket } from '../../shared/contracts';
import type { BoardRequest } from '../../shared/work-board';
import { addDays, parisDayOf } from '../../shared/work-board';
import { parisTime } from '../../server/calendar-validation';

/*
 * #478 part 2 and #477: Today is one list of the day in time order (the owner's choice on the card of 19 Nov:
 * « One list in time order », switch « List / Agenda »). Calendar blocks and to-dos are one kind of row with the time on
 * the left; past rows fold under « Earlier »; a « now » rule; a step that is a block and a to-do is one row; the Coach's
 * today.json item and its calendar copy are one row; « Today, no time »; one « Later · n → Work » line; each row has
 * « Not today » with Undo; a calendar block's panel shows its notes and « Open »; an observer never reads a private title.
 *
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/today-one-list-478.ts --no-write
 * `-- --capture-only --out <dir> --label <avant|apres>`: only the page captures (also runs on the base commit for « Avant »).
 * Synthetic data only, in the bench's temporary HOME; never the real Board.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : null; };
const captureOnly = process.argv.includes('--capture-only');
const out = resolve(arg('--out') ?? '.local/e2e/today-one-list-478');
const label = arg('--label') ?? 'apres';
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
// The Coach is on, so its `coach/today.json` items reach the calendar. The bench starts no schedule and no model.
bench.rolesOn = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
const nowIso = new Date().toISOString();
const today = parisDayOf(new Date());

/* ───────────── Times around now, inside today ───────────── */
const hm = (date: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
const nowMinute = (() => { const [h, m] = hm(new Date()).split(':').map(Number); return h * 60 + m; })();
/** A wall time `offset` minutes from now, on 5 minutes, kept inside today (00:05 to 23:50). */
const at = (offset: number) => {
  const minute = Math.max(5, Math.min(23 * 60 + 50, Math.round((nowMinute + offset) / 5) * 5));
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
};
const when = (offset: number) => parisTime(today, at(offset))!;

/* ───────────── The Coach's today.json: one item that is also a calendar block (#477 point 4) ───────────── */
mkdirSync(join(home, 'Regie/learning/coach'), { recursive: true });
const reviewAt = at(150), reviewEnd = at(180);
writeFileSync(join(home, 'Regie/learning/coach/today.json'), JSON.stringify({ v: 1, updatedAt: nowIso, items: [
  { id: 'review', title: 'Synthetic review block (30 min)', detail: 'Read the two synthetic drafts, then write one line.\nOÙ : /work', date: today, due: null, state: 'open',
    link: null, source: 'Synthetic Coach', start: parisTime(today, reviewAt), end: parisTime(today, reviewEnd) },
] }, null, 2));
// A worker chat in a neutral folder, for one card to answer (the « Now » zone shows only when a card exists).
bench.directory = join(home, 'projects/sample');
mkdirSync(bench.directory, { recursive: true });
const worker = bench.chat('worker', 'Worker on a ticket', 6);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');
const service = bench.service, store = service.store;

const ticket: Ticket = { id: 'github:synthetic-upload-478', title: 'Synthetic upload limits', number: 23, externalId: null, body: '', status: 'To do',
  source: 'github', repository: 'example/sample', url: null, labels: [], assignees: [], updatedAt: nowIso, threadIds: [], issueState: 'open' };
service.github.get = service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [ticket], statuses: ['To do', 'In progress', 'Done'], fetchedAt: nowIso, stale: false,
});

/* ───────────── Projects: one with a NOW, one private, one hidden (paused) with a NOW ───────────── */
const goal = (text: string, days: number) => ({ text, proof: 'One synthetic table.', due: addDays(today, days), source: 'Coach' });
const evals = store.workProjects.create('Synthetic eval harness');
const garden = store.workProjects.create('Synthetic private garden');
store.workProjects.edit(garden.id, { private: true }, garden.revision);
const paused = store.workProjects.create('Synthetic paused project');
store.plans.apply(paused.id, { goal: goal('A paused goal', 3), now: { text: 'Launch the five paused synthetic tasks', who: 'You', minutes: 20 } }, 0, 'coach');
store.workProjects.visibility(paused.id, true);

const board = service.workBoard as unknown as { recordTask(input: Record<string, unknown>, recorder: { sessionId: string; name: string }, owner: { id: string; name: string } | null): BoardRequest };
const writer = { sessionId: `claude:${randomUUID()}`, name: 'Writer' };
const step = board.recordTask({ requestId: randomUUID(), title: 'Write the rubric for the 5 synthetic tasks', projectId: evals.id,
  why: 'The step of the week.', doneWhen: 'Five rubric lines exist.', origin: { by: 'Coach', at: today } }, writer, null);
store.plans.apply(evals.id, { goal: goal('Score 5 tasks by hand', 2), now: { text: 'Write the rubric for the 5 synthetic tasks', who: 'You', minutes: 40, taskId: step.id } }, 0, 'coach');

/* ───────────── His to-dos ───────────── */
const write = (input: Record<string, unknown>) => service.workBoard.write({ action: 'create', requestId: randomUUID(), ...input }, service.notes) as unknown as BoardRequest;
write({ title: 'Synthetic standup with the team', due: when(60) });
const catering = board.recordTask({ requestId: randomUUID(), title: 'Confirm the synthetic catering order', due: today, projectId: evals.id,
  why: 'The caterer needs the final number of guests.', doneWhen: 'The caterer confirms the order by mail.',
  origin: { by: 'Owner', at: today, quote: 'confirm the caterer before Thursday' }, files: ['/artifacts/synthetic-guest-list'] }, writer, null);
write({ title: 'Check the synthetic upload limits', due: today, ticket: ticket.id });
write({ title: 'Water the synthetic plants', due: today, projectId: garden.id });
write({ title: 'Reply to the synthetic survey', due: addDays(today, -1) });
write({ title: 'Sort the synthetic receipts' });
write({ title: 'Book the synthetic venue', due: addDays(today, 1) });
write({ title: 'Plan the synthetic offsite', due: addDays(today, 3) });
// A to-do due at an old time whose calendar block moved later: it follows the block (#477 point 5).
const invites = write({ title: 'Send the 6 synthetic invitations', due: when(-240) });
// Done today, with a time: it stays in place, struck.
const badges = write({ title: 'Print the synthetic badges', due: when(-60) });
service.workBoard.write({ action: 'update', requestId: randomUUID(), id: badges.id, expectedRevision: badges.revision, state: 'done' }, service.notes);

/* ───────────── Calendar blocks ───────────── */
const block = (title: string, from: number, to: number, link: string | null) => service.calendar.create({ requestId: randomUUID(), item: { title, start: when(from), end: when(to),
  allDay: false, due: null, type: 'pro', link }, reminders: [] });
block('Synthetic morning swim', -420, -360, null);
block('Synthetic reading hour', -200, -140, null);
block('Synthetic workshop, day 1', -30, 45, null);
block('Catering call', 90, 110, `/work/item/${encodeURIComponent(catering.id)}`);
block('Rubric block', 200, 240, `/work/item/${encodeURIComponent(step.id)}`);
block('Invitations block', 250, 280, `/work/item/${encodeURIComponent(invites.id)}`);
// The Coach's item, also written in the calendar by hand: same start, matching title.
service.calendar.create({ requestId: randomUUID(), item: { title: 'Synthetic review block', start: parisTime(today, reviewAt)!, end: parisTime(today, reviewEnd)!,
  allDay: false, due: null, type: 'pro', link: null }, reminders: [] });
// A private block: its title never reaches an observer.
block("Synthetic zephyr prep call", 300, 330, null);

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; if (process.env.E2E_TRACE) console.error('ok', message); };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; if (process.env.E2E_TRACE) console.error('ok', message); };
/** `reveal`: true stores Show, false stores Hide, null stores nothing (#478: his view shows by default). */
async function open(width: number, theme: 'light' | 'dark', reveal: boolean | null, height = 1000, view: string | null = null) {
  service.displayPreferences.write({ values: { 'master-board.theme': theme, 'master-board:today:view': view ?? 'list' } });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, locale: 'en-GB', deviceScaleFactor: 1 });
  await context.addInitScript(([value, show]) => { try {
    localStorage.setItem('master-board.theme', value as string); localStorage.setItem('master-board.locale', 'en');
    if (show === null) localStorage.removeItem('mb.showPrivate'); else localStorage.setItem('mb.showPrivate', show ? '1' : '0');
  } catch { /* A sandboxed frame. */ } }, [theme, reveal]);
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  return { context, page, errors };
}
/** The whole page, top to bottom: the window grows to the page's height, so nothing is cut. */
async function captureWhole(page: Page, file: string, width: number) {
  await page.goto(`${bench.base}/`);
  await page.locator('[data-day-list], [data-left-list]').first().waitFor();
  await page.waitForTimeout(900);
  const height = await page.evaluate(() => Math.max(...[...document.querySelectorAll('.view--scroll')].map(el => el.scrollHeight)));
  await page.setViewportSize({ width, height: Math.min(4000, Math.max(600, height)) });
  await page.waitForTimeout(400);
  await page.screenshot({ path: file });
}

try {
  // The two views: List (before: the 24-hour view) and Agenda (before: « Two panes », the nearest older view).
  const views = [['list', label === 'avant' ? 'timeline' : 'list'], ['agenda', label === 'avant' ? 'panes' : 'agenda']] as const;
  for (const [name, view] of views) for (const width of [1440, 900, 390]) for (const theme of ['light', 'dark'] as const) {
    const { context, page, errors } = await open(width, theme, true, 900, view);
    await captureWhole(page, join(out, `${label}-${name}-${width}-${theme}.png`), width);
    eq(errors, [], `${name} ${width} ${theme}: no JavaScript errors`);
    await context.close();
  }
  service.displayPreferences.write({ values: { 'master-board:today:view': 'list' } });
  if (!captureOnly) {
    const times = { catering: at(90), rubric: at(200), invites: at(250), review: reviewAt, standup: at(60), badges: at(-60) };
    /* ── The data an observer receives ── */
    const observerToday = await (await fetch(`${bench.base}/api/today?observer=1`)).text();
    for (const words of ["Synthetic zephyr prep call", 'Read the two synthetic drafts'])
      ok(!observerToday.includes(words), `API /api/today, observer: no « ${words} »`);
    ok(observerToday.includes('Synthetic review block'), 'API /api/today, observer: a neutral block keeps its title');
    const observerLeft = await (await fetch(`${bench.base}/api/today/left?observer=1`, { headers: { 'X-Master-Board-Action': 'local' } })).text();
    for (const word of ['Water the synthetic plants', 'Synthetic private garden', garden.slug, garden.id]) ok(!observerLeft.includes(word), `API /api/today/left, observer: no « ${word} »`);

    /* ── His page, Show stored ── */
    const { context, page, errors } = await open(1440, 'light', true);
    await page.goto(`${bench.base}/`);
    const list = page.locator('[data-day-list]');
    await list.waitFor();
    await page.waitForTimeout(500);
    const section = page.locator('section.today-day');
    eq(await page.locator('[data-zone="today"], [data-zone="doneToday"], .skills-card, .night-review').count(), 0, 'Leaves the page: the Today zone, Done today, the skills card, the evening-review line');
    eq(await page.locator('.today-zones__header [role="radio"], .today-zones__header button').allInnerTexts().then(texts => texts.map(text => text.trim()).filter(Boolean)), ['List', 'Agenda'], 'The switch: List / Agenda');
    ok((await page.locator('.today-zones__header').innerText()).includes('Today = what concerns this day. Work = everything, every date.'), 'The model line under the title');
    eq(await page.locator('[data-zone="now"]').count(), 0, 'No card to answer: no « Now » zone, no « Plan your day »');
    // #553: the compact 24-hour line, fed by the same rows as the list: one bar per timed row, one title (the next row).
    const line = page.locator('[data-today-strip]');
    ok((await line.boundingBox())!.height <= 64.01, 'Line: at most 64 px high');
    ok(await line.locator('.today-clock__bar').count() >= 7, 'Line: one bar per timed row');
    ok(await line.locator('.today-clock__hour:not(.is-quiet)').count() >= 3 && /^\d\d:\d\d$/.test((await line.locator('.today-clock__now-time').innerText()).trim()), 'Line: hour numbers and the time of now');
    const lineKeys = await line.locator('.today-clock__bar').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-strip-row')!).sort());
    const listKeys = await list.locator('[data-day-earlier] .work-request, :scope > .work-request').evaluateAll(nodes => nodes.length);
    ok(lineKeys.length === new Set(lineKeys).size && lineKeys.length === listKeys, `Line: the same rows as the list (${lineKeys.length} of ${listKeys})`);
    eq(await line.locator('.today-clock__next').count(), 1, 'Line: one title above the bars');
    ok((await line.locator('.today-clock__next').innerText()).includes('Synthetic standup with the team'), 'Line: the title is the next row');
    ok((await line.locator('.today-clock__bar', { has: page.locator('.today-clock__tip', { hasText: 'Print the synthetic badges' }) }).evaluate(node => node.classList.contains('is-done'))), 'Line: a done bar is quiet');
    // A real click on a bar opens what the row's title opens in the list.
    const clickMid = async (locator: ReturnType<Page['locator']>) => { const b = (await locator.boundingBox())!; await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); };
    const linePeek = page.locator('[data-task-peek]');
    await clickMid(line.locator('.today-clock__bar', { has: page.locator('.today-clock__tip', { hasText: 'Synthetic standup with the team' }) }));
    await linePeek.waitFor();
    ok((await linePeek.innerText()).includes('Synthetic standup with the team'), 'Line: a click on a bar opens the row\'s peek');
    await page.keyboard.press('Escape'); await linePeek.waitFor({ state: 'detached' });
    await clickMid(line.locator('.today-clock__bar').first());
    await linePeek.waitFor();
    await page.keyboard.press('Escape'); await linePeek.waitFor({ state: 'detached' });

    const rows = list.locator(':scope > .work-request');
    const row = (title: string) => section.locator('.work-request', { hasText: title });
    const timeOf = async (title: string) => (await row(title).first().locator('.today-left__time').textContent())?.trim() ?? '';
    const shown = await rows.evaluateAll(nodes => nodes.map(node => node.querySelector('.today-left__time')?.textContent?.trim() ?? ''));
    eq([...shown].sort(), shown, `One list in time order (${shown.join(' ')})`);
    eq(await page.locator('[data-day-earlier]').getAttribute('open'), null, 'Earlier: folded');
    eq((await page.locator('[data-day-earlier] > summary').innerText()).trim(), 'Earlier · 2', 'Earlier: counts the two past blocks');
    eq(await page.locator('[data-day-now]').count(), 1, 'One « now » rule');
    eq(await row('Synthetic review block').count(), 1, '#477 point 4: the Coach item and its calendar copy are one row');
    eq(await row('Synthetic review block').getAttribute('data-event-copies'), '2', 'The review row holds both copies');
    eq(await timeOf('Synthetic review block'), times.review, 'The review row at its time');
    eq(await row('Catering call').count(), 0, 'A block linked to a to-do is no row of its own');
    eq(await row('Confirm the synthetic catering order').count(), 1, 'The catering to-do: one row');
    eq(await timeOf('Confirm the synthetic catering order'), times.catering, 'The catering to-do at its block\'s time');
    eq(await row('Rubric block').count(), 0, 'The NOW\'s block is no row of its own');
    eq(await timeOf('Write the rubric for the 5 synthetic tasks'), times.rubric, 'The NOW at its block\'s time');
    eq(await timeOf('Send the 6 synthetic invitations'), times.invites, '#477 point 5: a to-do follows its moved block');
    eq(await timeOf('Synthetic standup with the team'), times.standup, 'A to-do at its own time');
    ok(await row('Print the synthetic badges').evaluate(node => node.classList.contains('is-done') && !node.closest('details')), 'A done row stays in place, struck');
    eq(await timeOf('Print the synthetic badges'), times.badges, 'The done row keeps its time');
    ok(!(await page.locator('main, .view').first().innerText()).includes('Launch the five paused synthetic tasks'), '#477: no row for a paused (hidden) project');
    const untimed = await page.locator('[data-day-untimed]').innerText();
    for (const title of ['Reply to the synthetic survey', 'Check the synthetic upload limits', 'Water the synthetic plants']) ok(untimed.includes(title), `Today, no time: « ${title} »`);
    for (const title of ['Sort the synthetic receipts', 'Book the synthetic venue', 'Plan the synthetic offsite']) eq(await row(title).count(), 0, `Not on Today: « ${title} » (another day or no date)`);
    const laterText = (await page.locator('[data-day-later]').innerText()).replace(/\s+/g, ' ');
    ok(laterText.startsWith('Later · 3') && laterText.includes('tomorrow 1') && laterText.includes('no date 1'), `Later: one line (${laterText})`);
    eq(await page.locator('[data-day-later]').getAttribute('href'), '/work-board', 'Later opens Work');

    /* Peeks: a block shows its notes and « Open »; a to-do with a block shows the block part; nothing moves. */
    const scroller = page.locator('.view--scroll').first();
    const before = { box: await list.boundingBox(), scroll: await scroller.evaluate(el => el.scrollTop) };
    await row('Synthetic review block').locator('.work-request__open').click();
    const peek = page.locator('[data-task-peek]');
    await peek.waitFor();
    eq({ box: await list.boundingBox(), scroll: await scroller.evaluate(el => el.scrollTop) }, before, 'Click: the list keeps its place and nothing scrolls');
    ok((await peek.innerText()).includes('Read the two synthetic drafts'), 'Block peek: its notes (from the Coach item)');
    eq(await peek.locator('[data-block-target]').first().getAttribute('data-block-target'), '/work', 'Block peek: « Open » goes to the « OÙ » line');
    await page.screenshot({ path: join(out, `${label}-peek-block-1440-light.png`) });
    await page.keyboard.press('Escape');
    await peek.waitFor({ state: 'detached' });
    await row('Confirm the synthetic catering order').locator('.work-request__open').click();
    await peek.waitFor();
    const peekText = await peek.innerText();
    for (const words of ['The caterer needs the final number of guests.', 'The caterer confirms the order by mail.', 'Synthetic eval harness', times.catering]) ok(peekText.includes(words), `To-do peek: « ${words} »`);
    eq(await peek.locator('[data-peek-block]').count(), 1, 'To-do peek: its calendar block part');
    await page.keyboard.press('Escape');
    await peek.waitFor({ state: 'detached' });

    /* Right-click: the Work menu, « Not today » first. */
    const box = (await row('Synthetic standup with the team').boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
    const menu = page.locator('[role="menu"]');
    await menu.waitFor();
    const items = await menu.locator('[role^="menuitem"]').allInnerTexts();
    ok(items[0]?.includes('Not today') && items.some(text => text.includes('Tomorrow')), `Right-click: the to-do menu, « Not today » first (${items.slice(0, 3).join(' | ')})`);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });

    /* Not today: a NOW leaves for today (stored in this browser); Undo brings it back. */
    const skip = async (title: string) => { const target = row(title).first(); await target.hover(); await target.locator('[data-not-today]').click(); };
    const undo = async () => { await page.locator('.toasts button', { hasText: 'Undo' }).last().click(); };
    await skip('Write the rubric for the 5 synthetic tasks');
    await row('Write the rubric for the 5 synthetic tasks').waitFor({ state: 'detached' });
    ok(true, 'Not today, NOW: the row leaves');
    await undo();
    await row('Write the rubric for the 5 synthetic tasks').waitFor();
    ok(true, 'Not today, NOW: Undo brings it back');
    /* A block alone: leaves for today, still gone after a reload. */
    await skip('Synthetic review block');
    await row('Synthetic review block').waitFor({ state: 'detached' });
    await page.reload();
    await list.waitFor();
    await page.waitForTimeout(500);
    eq(await row('Synthetic review block').count(), 0, 'Not today, block: still gone after a reload (this day)');
    ok((await page.evaluate(() => localStorage.getItem('mb.today.notToday')) ?? '').includes(today), 'Not today, block: kept for this day only');
    /* A to-do with a block: moves to tomorrow (stored), its block does not come back as a row; Undo restores both. */
    await skip('Confirm the synthetic catering order');
    await row('Confirm the synthetic catering order').waitFor({ state: 'detached' });
    await page.waitForTimeout(800);
    const moved = service.workBoard.list().find(item => item.id === catering.id)!;
    eq(parisDayOf(moved.due!), addDays(today, 1), 'Not today, to-do: due tomorrow (its postpone)');
    eq(await row('Catering call').count(), 0, 'Not today, to-do: its block does not come back alone');
    const counted = await page.waitForFunction(() => document.querySelector('[data-day-later]')?.textContent?.includes('Later · 4'), null, { timeout: 5000 }).then(() => true, () => false);
    ok(counted, `Not today, to-do: counted in Later (${await page.locator('[data-day-later]').innerText()})`);
    await undo();
    await row('Confirm the synthetic catering order').waitFor();
    eq(parisDayOf(service.workBoard.list().find(item => item.id === catering.id)!.due!), today, 'Not today, to-do: Undo brings the date back');
    await page.evaluate(() => localStorage.removeItem('mb.today.notToday'));

    /* The cards to answer: above the list, only when one exists. */
    bench.service.attention.ask({ sessionId: worker.id, parent: worker.nativeId, toolUseId: randomUUID(), attribution: 'confirmed-transcript' }, { requestId: randomUUID(), document: {
      schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Which retry limit should the synthetic upload use?', ask: 'Which limit?',
      options: [{ id: 'three', label: 'Three tries' }, { id: 'five', label: 'Five tries' }], accepts: { text: true } } } as never);
    await page.reload();
    await page.locator('[data-zone="now"]').waitFor();
    ok(await page.evaluate(() => {
      const zone = document.querySelector('[data-zone="now"]')!, day = document.querySelector('[data-day-list]')!;
      return !!(zone.compareDocumentPosition(day) & Node.DOCUMENT_POSITION_FOLLOWING);
    }), 'A card to answer: the « Now » zone, above the list');
    await page.screenshot({ path: join(out, `${label}-card-1440-light.png`) });
    const small = await page.locator('.today-zones__inner').evaluate(el => [...el.querySelectorAll('*')].filter(node => [...node.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(node).fontSize) < (node.closest('.today-clock__hour, .today-clock__fold, .today-clock__now-time') ? 12 : 14)).map(node => node.textContent!.trim().slice(0, 30)));
    eq(small, [], 'Today: no text under 14 px (12 px for the hour numbers of the line)');

    /* Agenda: the timed day by hour; untimed and Later on the right. */
    await page.locator('.today-zones__header button', { hasText: 'Agenda' }).click();
    await page.locator('[data-day-agenda]').waitFor();
    ok(await page.locator('[data-agenda-hour]').count() >= 4, 'Agenda: rows under their hours');
    ok(await page.locator('.today-agenda__side [data-day-untimed]').count() === 1 && await page.locator('.today-agenda__side [data-day-later]').count() === 1, 'Agenda: no time and Later on the right');
    await page.locator('.today-zones__header button', { hasText: 'List' }).click();
    await list.waitFor();
    eq(errors, [], 'no JavaScript errors');
    await context.close();

    /* ── Hide stored: the private block folds; observer: never its words ── */
    const hidden = await open(1440, 'light', false);
    await hidden.page.goto(`${bench.base}/`);
    await hidden.page.locator('[data-day-list]').waitFor();
    ok(!(await hidden.page.locator('section.today-day').innerText()).includes("Synthetic zephyr prep call"), 'Hide: the private block is folded');
    ok(await hidden.page.locator('section.today-day .private-group').count() >= 1, 'Hide: one « private » fold');
    for (const words of ["Synthetic zephyr prep call", 'Water the synthetic plants'])
      ok(!(await hidden.page.locator('[data-today-strip]').innerHTML()).includes(words), `Hide: the line has neither bar nor title for « ${words} »`);
    await hidden.context.close();
    for (const stored of [true, null]) {
      const watch = await open(1440, 'light', stored);
      await watch.page.goto(`${bench.base}/?observer=1`);
      await watch.page.locator('[data-day-list]').waitFor();
      await watch.page.waitForTimeout(500);
      const html = await watch.page.content();
      for (const word of ["Synthetic zephyr prep call", 'Read the two synthetic drafts', 'Water the synthetic plants', 'Synthetic private garden', garden.slug])
        ok(!html.includes(word), `Observer page (${stored === null ? 'nothing stored' : 'Show stored'}): no « ${word} »`);
      eq(await watch.page.locator('[data-not-today]').count(), 0, `Observer (${stored === null ? 'nothing stored' : 'Show stored'}): no « Not today »`);
      await watch.context.close();
    }

    /* ── Widths: no sideways scroll; phone targets ── */
    for (const width of [1440, 900, 390]) for (const theme of ['light', 'dark'] as const) {
      const sized = await open(width, theme, true, width === 390 ? 844 : 1000);
      await sized.page.goto(`${bench.base}/`);
      await sized.page.locator('[data-day-list]').waitFor();
      ok(await sized.page.evaluate(() => [...document.querySelectorAll('.view--scroll')].every(el => el.scrollWidth <= el.clientWidth + 1)), `${width} ${theme}: no sideways scroll`);
      if (width === 390) {
        const heights = await sized.page.locator('[data-day-list] > .work-request').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().height)));
        ok(heights.every(h => h >= 44), `Phone ${theme}: each row at least 44 px (${heights.join(', ')})`);
        ok(await sized.page.locator('[data-day-list] .today-day__skip.has-menu').evaluateAll(nodes => nodes.every(node => getComputedStyle(node).display === 'none')), `Phone ${theme}: a to-do keeps one button (« Not today » is in its menu)`);
        const blockSkips = await sized.page.locator('[data-day-list] > .today-day__event [data-not-today]').evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return `${getComputedStyle(node).display}:${Math.round(r.width)}x${Math.round(r.height)}`; }));
        ok(blockSkips.length > 0 && blockSkips.every(value => value.startsWith('grid') || value.startsWith('inline-grid') ? !value.endsWith('0x0') : false), `Phone ${theme}: a block shows « Not today » (${blockSkips.join(', ')})`);
      }
      ok((await sized.page.locator('[data-today-strip]').boundingBox())!.height <= 64.01, `${width} ${theme}: the line is at most 64 px high`);
      ok(await sized.page.locator('[data-today-strip] .today-clock__line').evaluate(node => node.scrollWidth <= node.clientWidth + 1), `${width} ${theme}: the day fits the line`);
      eq(sized.errors, [], `${width} ${theme}: no JavaScript errors`);
      await sized.context.close();
    }
  }
  writeFileSync(join(out, `${label}-checks.json`), JSON.stringify({ checks, captureOnly }));
  console.log(`today-one-list-478: ${checks} checks passed${captureOnly ? ' (captures only)' : ''}; captures in ${out}`);
} finally { await browser.close(); await bench.stop(); }
