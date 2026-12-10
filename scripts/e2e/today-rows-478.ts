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
 * #478 part 1: Today's rows. A row shows its time in a left column (its due time, or a calendar block linked to it) and
 * the time opens the Calendar day; a click opens the row's peek beside the list (nothing moves); a right-click opens the
 * to-do row menu; the ticket chip is a link; his own private rows show his words on his page, never to an observer.
 *
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/today-rows-478.ts --no-write
 * `-- --capture-only --out <dir> --label <avant|apres>`: only the captures (also runs on the base commit for « Avant »).
 * Synthetic data only, in the bench's temporary HOME; never the real Board.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : null; };
const captureOnly = process.argv.includes('--capture-only');
const out = resolve(arg('--out') ?? '.local/e2e/today-rows-478');
const label = arg('--label') ?? 'apres';
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');
const service = bench.service, store = service.store;
const nowIso = new Date().toISOString();
const ticket: Ticket = { id: 'github:synthetic-upload-478', title: 'Synthetic upload limits', number: 23, externalId: null, body: '', status: 'To do',
  source: 'github', repository: 'example/sample', url: null, labels: [], assignees: [], updatedAt: nowIso, threadIds: [], issueState: 'open' };
service.github.get = service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [ticket], statuses: ['To do', 'In progress', 'Done'], fetchedAt: nowIso, stale: false,
});
const today = parisDayOf(new Date());

/* ───────────── Projects: one public with a NOW, one private ───────────── */
const goal = (text: string, days: number) => ({ text, proof: 'One synthetic table.', due: addDays(today, days), source: 'Coach' });
const evals = store.workProjects.create('Synthetic eval harness');
const garden = store.workProjects.create('Synthetic private garden');
store.workProjects.edit(garden.id, { private: true }, garden.revision);

const board = service.workBoard as unknown as { recordTask(input: Record<string, unknown>, recorder: { sessionId: string; name: string }, owner: { id: string; name: string } | null): BoardRequest };
const writer = { sessionId: `claude:${randomUUID()}`, name: 'Writer' };
// The NOW's step already has its to-do (Start made it): a block linked to that to-do gives the NOW its time.
const step = board.recordTask({ requestId: randomUUID(), title: 'Write the rubric for the 5 synthetic tasks', projectId: evals.id,
  why: 'The step of the week.', doneWhen: 'Five rubric lines exist.', origin: { by: 'Coach', at: today } }, writer, null);
store.plans.apply(evals.id, { goal: goal('Score 5 tasks by hand', 2), now: { text: 'Write the rubric for the 5 synthetic tasks', who: 'You', minutes: 40, taskId: step.id } }, 0, 'coach');

/* ───────────── His to-dos ───────────── */
const write = (input: Record<string, unknown>) => service.workBoard.write({ action: 'create', requestId: randomUUID(), ...input }, service.notes) as unknown as BoardRequest;
write({ title: 'Synthetic standup with the team', due: parisTime(today, '16:30') });
const parts = board.recordTask({ requestId: randomUUID(), title: 'Confirm the synthetic catering order', due: today, projectId: evals.id,
  why: 'The caterer needs the final number of guests.', doneWhen: 'The caterer confirms the order by mail.',
  origin: { by: 'Owner', at: today, quote: 'confirm the caterer before Thursday' }, files: ['/artifacts/synthetic-guest-list'] }, writer, null);
write({ title: 'Check the synthetic upload limits', due: today, ticket: ticket.id });
write({ title: 'Water the synthetic plants', due: today, projectId: garden.id });
// #478 part 2: Today lists only this day; an undated to-do is counted under « Later ». This one is due today, no time.
write({ title: 'Sort the synthetic receipts', due: today });

/* ───────────── Calendar blocks linked to a to-do and to the NOW's step ───────────── */
const block = (title: string, at: string, end: string, link: string | null) => service.calendar.create({ requestId: randomUUID(), item: { title, start: parisTime(today, at), end: parisTime(today, end),
  allDay: false, due: null, type: 'pro', link }, reminders: [] });
block('Catering call', '21:00', '21:20', `/work/item/${encodeURIComponent(parts.id)}`);
block('Rubric block', '19:35', '20:15', `/work/item/${encodeURIComponent(step.id)}`);
block('Synthetic planning call', '23:30', '23:50', null);

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; if (process.env.E2E_TRACE) console.error('ok', message); };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; if (process.env.E2E_TRACE) console.error('ok', message); };
/** `reveal`: true stores Show, false stores Hide, null stores nothing (#478: his view shows by default). */
async function open(width: number, theme: 'light' | 'dark', reveal: boolean | null, height = 1000) {
  service.displayPreferences.write({ values: { 'master-board.theme': theme } });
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
/** The list block, same crop on both sides: from the list's title to its last row. */
async function captureList(page: Page, file: string) {
  await page.goto(`${bench.base}/`);
  await page.locator('[data-left-list]').waitFor();
  await page.waitForTimeout(900);
  await page.locator('[data-today-left]').scrollIntoViewIfNeeded();
  await page.locator('[data-today-left]').screenshot({ path: file });
}

try {
  for (const width of [1440, 390]) for (const theme of ['light', 'dark'] as const) {
    const { context, page, errors } = await open(width, theme, true, width === 390 ? 844 : 1000);
    await captureList(page, join(out, `${label}-list-${width}-${theme}.png`));
    eq(errors, [], `${width} ${theme}: no JavaScript errors`);
    await context.close();
  }
  if (!captureOnly) {
    /* ── The data: his page, an agent or a script, an observer ── */
    const read = async (headers: Record<string, string>, query = '') => await (await fetch(`${bench.base}/api/today/left${query}`, { headers })).text();
    const own = await read({ 'X-Master-Board-Action': 'local' });
    const script = await read({});
    const observer = await read({ 'X-Master-Board-Action': 'local' }, '?observer=1');
    ok(own.includes('Water the synthetic plants') && own.includes('Synthetic private garden'), 'API, his page: his private to-do and its project come with their words');
    ok(!script.includes('Water the synthetic plants'), 'API, an agent or a script (no owner header): the private to-do title stays masked, as before');
    for (const word of ['Water the synthetic plants', 'Synthetic private garden', garden.slug, garden.id])
      ok(!observer.includes(word), `API, observer: no « ${word} »`);

    /* ── His page, Show private on ── */
    const { context, page, errors } = await open(1440, 'light', true);
    await page.goto(`${bench.base}/`);
    const list = page.locator('[data-left-list]');
    await list.waitFor();
    const text = await page.locator('[data-today-left]').innerText();
    ok(text.includes('Water the synthetic plants'), 'Today: his private to-do shows its own title');
    ok(!/\bPrivate\b/.test(text), 'Today: no « Private » in his own list');
    ok(text.includes('Synthetic private garden'), 'Today: the private project tag shows its name');

    /* Time column: own due time, a linked block, a NOW's block; every title on one edge. */
    // #478 part 2: an untimed row is under « Today, no time », below the timed list: rows are read in the whole day section.
    const row = (title: string) => page.locator('[data-today-left] .work-request', { hasText: title }).first();
    const timeOf = async (title: string) => (await row(title).locator('.today-left__time').textContent())?.trim() ?? '';
    eq(await timeOf('Synthetic standup with the team'), '16:30', 'Time: a to-do with a clock time shows it');
    eq(await row('Synthetic standup with the team').locator('[data-row-time]').getAttribute('data-row-time'), 'due', 'Time: from its due date');
    eq(await timeOf('Confirm the synthetic catering order'), '21:00', 'Time: a to-do with a linked calendar block shows the block time');
    eq(await row('Confirm the synthetic catering order').locator('[data-row-time]').getAttribute('data-row-time'), 'block', 'Time: from its block');
    eq(await timeOf('Write the rubric for the 5 synthetic tasks'), '19:35', 'Time: a NOW whose step has a block shows it');
    eq(await timeOf('Sort the synthetic receipts'), '', 'Time: a row with no time keeps an empty column');
    eq(await row('Synthetic standup with the team').locator('.today-left__time').getAttribute('href'), `/calendrier?vue=jour&date=${today}`, 'Time: links to the Calendar day');
    const edges = await list.locator(':scope > .work-request .work-request__title').evaluateAll(nodes => [...new Set(nodes.map(node => Math.round(node.getBoundingClientRect().left)))]);
    eq(edges.length, 1, `Time: every title starts on one edge (${edges.join(', ')})`);

    /* Ticket link. */
    eq(await row('Check the synthetic upload limits').locator('a.ticket-chip').getAttribute('href'), `/work/item/${encodeURIComponent(ticket.id)}`, 'Ticket: the chip opens the ticket on the Board');

    /* Click: the peek opens beside the list; nothing moves, the window does not scroll. */
    const scroller = page.locator('.view--scroll').first();
    await scroller.evaluate(el => { el.scrollTop = 120; });
    await page.waitForTimeout(200);
    const before = { box: await list.boundingBox(), scroll: await scroller.evaluate(el => el.scrollTop), window: await page.evaluate(() => window.scrollY) };
    await row('Confirm the synthetic catering order').locator('.work-request__open').click();
    const peek = page.locator('[data-task-peek]');
    await peek.waitFor();
    const after = { box: await list.boundingBox(), scroll: await scroller.evaluate(el => el.scrollTop), window: await page.evaluate(() => window.scrollY) };
    eq(after, before, 'Click: the list keeps its place and nothing scrolls');
    const peekText = await peek.innerText();
    for (const words of ['The caterer needs the final number of guests.', 'The caterer confirms the order by mail.', 'confirm the caterer before Thursday', 'synthetic-guest-list', 'Synthetic eval harness', '21:00'])
      ok(peekText.includes(words), `Peek: shows « ${words} »`);
    eq(await peek.locator('[data-peek-open]').getAttribute('href'), `/work/item/${encodeURIComponent(parts.id)}`, 'Peek: « Open » goes to the item page');
    ok(await peek.locator('[data-peek-project]').count() === 1, 'Peek: the project is a link');
    await page.screenshot({ path: join(out, `${label}-peek-1440-light.png`) });
    await page.keyboard.press('Escape');
    await peek.waitFor({ state: 'detached' });
    ok(true, 'Peek: Esc closes it');
    await row('Check the synthetic upload limits').locator('.work-request__open').click();
    await peek.waitFor();
    ok((await peek.innerText()).includes('#23 Synthetic upload limits'), 'Peek: shows the ticket');
    await page.mouse.click(300, 900);
    await peek.waitFor({ state: 'detached' });
    ok(true, 'Peek: an outside click closes it');

    /* A NOW: its step, its project, its goal date. */
    await row('Write the rubric for the 5 synthetic tasks').locator('.work-request__open').click();
    await peek.waitFor();
    const nowText = await peek.innerText();
    ok(nowText.includes('Now') && nowText.includes('Synthetic eval harness') && nowText.includes('Goal date') && nowText.includes('19:35'), `Peek, NOW: step, project, goal date, time (${nowText.replace(/\s+/g, ' ').slice(0, 160)})`);
    await page.screenshot({ path: join(out, `${label}-peek-now-1440-light.png`) });
    await page.keyboard.press('Escape');
    await peek.waitFor({ state: 'detached' });

    /* Right-click: the to-do row menu, as on Work; Esc closes it. */
    const box = (await row('Sort the synthetic receipts').boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
    const menu = page.locator('[role="menu"]');
    await menu.waitFor();
    ok((await menu.innerText()).includes('Postpone'), 'Right-click: the to-do row menu opens');
    eq(await peek.count(), 0, 'Right-click: no peek');
    await page.screenshot({ path: join(out, `${label}-menu-1440-light.png`) });
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    ok(true, 'Right-click: Esc closes the menu');
    const small = await page.locator('[data-today-left]').evaluate(el => [...el.querySelectorAll('*')].filter(node => [...node.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(node).fontSize) < 14).length);
    eq(small, 0, 'Today: no text under 14 px in the list');
    eq(errors, [], 'no JavaScript errors');
    await context.close();

    /* ── His page, nothing stored: #478 default Show, his own titles ── */
    const fresh = await open(1440, 'light', null);
    await fresh.page.goto(`${bench.base}/`);
    await fresh.page.locator('[data-left-list]').waitFor();
    const freshText = await fresh.page.locator('[data-today-left]').innerText();
    ok(freshText.includes('Water the synthetic plants') && !/\bPrivate\b/.test(freshText) && !/\d+ private\b/i.test(freshText), 'Nothing stored: his private row shows its title, no fold');
    eq(await fresh.page.evaluate(() => localStorage.getItem('mb.showPrivate')), null, 'Nothing stored: the page writes no choice by itself');
    eq(await fresh.page.locator('.sidebar__private').getAttribute('aria-pressed'), 'true', 'Nothing stored: the sidebar switch reads Show');
    await fresh.context.close();

    /* ── His page, Hide stored: his switch still masks ── */
    const hidden = await open(1440, 'light', false);
    await hidden.page.goto(`${bench.base}/`);
    await hidden.page.locator('[data-left-list]').waitFor();
    ok(!(await hidden.page.locator('[data-today-left]').innerText()).includes('Water the synthetic plants'), 'Switch on Hide: the private row is folded');
    ok(await hidden.page.locator('[data-today-left] .private-group').count() >= 1, 'Switch on Hide: one « private » fold');
    await hidden.context.close();

    /* ── Observer, with Show stored and with nothing stored: always masked ── */
    for (const stored of [true, null]) {
    const watch = await open(1440, 'light', stored);
    await watch.page.goto(`${bench.base}/?observer=1`);
    await watch.page.locator('[data-left-list]').waitFor();
    const html = await watch.page.content();
    for (const word of ['Water the synthetic plants', 'Synthetic private garden', garden.slug]) ok(!html.includes(word), `Observer page (${stored === null ? 'nothing stored' : 'Show stored'}): no « ${word} »`);
    const json = await watch.page.evaluate(async () => await (await fetch('/api/today/left?observer=1', { headers: { 'X-Master-Board-Action': 'local' } })).text());
    for (const word of ['Water the synthetic plants', 'Synthetic private garden', garden.slug, garden.id]) ok(!json.includes(word), `Observer JSON from the page: no « ${word} »`);
    await watch.context.close();
    }

    /* ── Phone: no sideways scroll, 44 px time targets ── */
    for (const theme of ['light', 'dark'] as const) {
      const phone = await open(390, theme, true, 844);
      await phone.page.goto(`${bench.base}/`);
      await phone.page.locator('[data-left-list]').waitFor();
      ok(await phone.page.evaluate(() => [...document.querySelectorAll('.view--scroll')].every(el => el.scrollWidth <= el.clientWidth + 1)), `Phone ${theme}: no sideways scroll`);
      const heights = await phone.page.locator('[data-left-list] a.today-left__time').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
      ok(heights.length >= 3 && heights.every(h => h >= 44), `Phone ${theme}: time targets at least 44 px (${heights.join(', ')})`);
      const rows = await phone.page.locator('[data-left-list] > .work-request.is-openable').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
      ok(rows.every(h => h >= 44), `Phone ${theme}: each row (the title's target) at least 44 px (${rows.join(', ')})`);
      if (theme === 'light') {
        await phone.page.locator('[data-left-list] .work-request', { hasText: 'Confirm the synthetic catering order' }).locator('.work-request__open').click();
        await phone.page.locator('[data-task-peek]').waitFor();
        await phone.page.screenshot({ path: join(out, `${label}-peek-390-light.png`) });
      }
      eq(phone.errors, [], `Phone ${theme}: no JavaScript errors`);
      await phone.context.close();
    }
  }
  writeFileSync(join(out, `${label}-checks.json`), JSON.stringify({ checks, captureOnly }));
  console.log(`today-rows-478: ${checks} checks passed${captureOnly ? ' (captures only)' : ''}; captures in ${out}`);
} finally { await browser.close(); await bench.stop(); }
