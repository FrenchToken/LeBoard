import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { LEARNING_PLAN } from '../../shared/project-plan';
import { addDays, parisDayOf } from '../../shared/work-board';
import { parisTime } from '../../server/calendar-validation';

/*
 * #449: Today opens on « Ce qu'il te reste » and « Reprendre où tu t'es arrêté ». Six synthetic projects, two of them
 * paused (no NOW): Today shows no project card and no paused project; the list holds his open to-dos and the active
 * NOWs ranked by importance; the resume line opens the page he did not finish at its first new section.
 *
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/today-left-449.ts --no-write
 * `-- --capture-only --out <dir> --label <avant|apres>`: only the captures (also runs on the base commit for « Avant »).
 * Synthetic data only, in the bench's temporary HOME; never the real Board.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : null; };
const captureOnly = process.argv.includes('--capture-only');
const out = resolve(arg('--out') ?? '.local/e2e/today-left-449');
const label = arg('--label') ?? 'apres';
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');
const { startArtifactContent } = await import('../../server/artifact-content');
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const service = bench.service, store = service.store;
service.github.get = service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});
const today = parisDayOf(new Date());

/* ───────────── Six projects: four active (a NOW), two paused (a goal, no NOW) ───────────── */
const goal = (text: string, days: number | null) => ({ text, proof: 'One synthetic table.', due: days === null ? null : addDays(today, days), source: 'Coach' });
const make = (title: string) => store.workProjects.create(title);
const evals = make('Synthetic eval harness'), reader = make('Synthetic paper reader'), upload = make('Synthetic upload service'), notes = make('Synthetic notes app');
const pausedA = make('Synthetic paused health'), pausedB = make('Synthetic paused model');
store.plans.apply(evals.id, { goal: goal('Score 5 tasks by hand', 2), now: { text: 'Write the rubric for the 5 synthetic tasks', who: 'You', minutes: 40 } }, 0, 'coach');
store.plans.apply(reader.id, { goal: goal('Read 3 papers on evals', 4), now: { text: 'Read section 3 of the synthetic paper', who: 'You', minutes: 25 } }, 0, 'coach');
store.plans.apply(upload.id, { goal: goal('Retry limits chosen', 1), now: { text: 'Choose the retry limit', who: 'You', minutes: 10 } }, 0, 'coach');
store.plans.apply(notes.id, { goal: goal('Agents ship the sync', 5), now: { text: 'Nothing for you: agents build the sync', who: 'Board manager', minutes: null } }, 0, 'coach');
store.plans.apply(pausedA.id, { goal: goal('Paused since 18/11', null) }, 0, 'coach');
store.plans.apply(pausedB.id, { goal: goal('Paused: one model kept', null) }, 0, 'coach');
store.plans.apply(LEARNING_PLAN, { goal: goal('Lesson 12 and its practice', 3), now: { text: 'Synthetic course, lesson 12 (video, 79 min)', who: 'You', minutes: 60 } }, 0, 'tutor');
service.news.updatePreferences({ mainProject: upload.slug });

/* ───────────── One calendar event: #478 part 2, a row of the day's one list ───────────── */
service.calendar.create({ requestId: randomUUID(), item: { title: 'Synthetic planning call', start: parisTime(today, '23:30'), end: parisTime(today, '23:50'),
  allDay: false, due: null, type: 'pro', link: null }, reminders: [] });

/* ───────────── His to-dos ───────────── */
const write = (input: Record<string, unknown>) => service.workBoard.write({ action: 'create', requestId: randomUUID(), ...input }, service.notes);
write({ title: 'Send the two synthetic status messages', due: addDays(today, -2), projectId: evals.id });
write({ title: 'Book the synthetic dentist', due: today });
write({ title: 'Reply to the synthetic plumber', due: addDays(today, 3), projectId: pausedA.id });
write({ title: 'Sort the synthetic receipts' });
write({ title: 'Someday: a synthetic idea', backlog: true });

/* ───────────── What he started: a card draft first, then a page read to the middle ───────────── */
const parent = randomUUID();
const card = service.attention.ask({ sessionId: `claude:${parent}`, parent, toolUseId: `toolu_${randomUUID().slice(0, 8)}`, attribution: 'confirmed-transcript' }, { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Three synthetic upload decisions', ask: 'Choose the three upload settings.', comesFrom: 'Finish the synthetic upload.', standsNow: 'Two limits to choose before the build.', accepts: { text: true },
  parts: [
    { id: 'retry', ask: 'Which retry limit?', options: [{ id: 'one', label: 'One try' }, { id: 'three', label: 'Three tries' }] },
    { id: 'size', ask: 'Which size limit?', options: [{ id: 'small', label: '10 MB' }, { id: 'large', label: '100 MB' }] },
  ] } as never });
service.attention.saveDraft(card.id, { revision: card.revision, contentHash: card.contentHash, part: { id: 'retry', choice: 'three' } });
const AGENT = randomUUID(), src = { provider: 'claude' as const, sessionId: AGENT, path: null };
const NAMES = ['Why this project', 'What exists', 'The options', 'The choice', 'The dated plan'];
const html = (n: number) => '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><style>body{font:17px/1.55 system-ui;margin:0;padding:20px 24px}h1{font-size:28px}section{min-height:520px}</style></head><body>'
  + '<h1>Synthetic eval harness audit</h1><p>A page read in part, then grown.</p>'
  + NAMES.slice(0, n).map((name, i) => `<section id="s${i + 1}"><h2>${i + 1}. ${name}</h2><p>Synthetic text of part ${i + 1}.</p></section>`).join('') + '</body></html>';
const meta = { title: 'Synthetic eval harness audit', project: 'none', purpose: 'explain', origin: 'work', reason: 'asked' } as const;
const first = service.pages.publish({ ...meta, html: html(3) } as never, src);
service.pages.publish({ ...meta, id: first.id, html: html(3).replace('part 1.', 'part 1, reread.') } as never, src);
service.pages.markRead(first.id, 2);
service.pages.publish({ ...meta, id: first.id, html: html(5).replace('part 1.', 'part 1, reread.'), note: 'Added parts 4 and 5' } as never, src);
await new Promise(done => setTimeout(done, 20));
// He opened version 3 and stopped before its end.
service.pages.markRead(first.id, 3);

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; if (process.env.E2E_TRACE) console.error('ok', message); };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
async function open(width: number, theme: 'light' | 'dark', height = 1000) {
  service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, locale: 'fr-FR', deviceScaleFactor: 1 });
  await context.addInitScript(value => { try { localStorage.setItem('master-board.theme', value); localStorage.setItem('master-board.locale', 'fr'); } catch { /* A sandboxed frame. */ } }, theme);
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  return { context, page, errors };
}
/** Today, whole: the scroll view grows to its content so one picture holds every block, same crop on both sides. */
async function captureToday(page: Page, file: string) {
  await page.goto(`${bench.base}/`);
  await page.locator('#night-block, .night-review').first().waitFor({ state: 'attached' }).catch(() => undefined);
  await page.locator('[data-zone="now"]').waitFor();
  await page.waitForTimeout(1200);
  const height = await page.evaluate(() => Math.max(...[...document.querySelectorAll('.view--scroll')].map(el => el.scrollHeight)));
  await page.setViewportSize({ width: page.viewportSize()!.width, height: Math.min(Math.max(height + 40, 1000), 4000) });
  await page.waitForTimeout(500);
  await page.screenshot({ path: file });
  // The block that changed (the cards before, the list after) and the crop: down to the Now zone, for the pair.
  const box = await page.evaluate(() => {
    const block = document.querySelector('[data-today-left], [data-plan-cards]')!.getBoundingClientRect();
    const resume = document.querySelector('.today-resume')?.getBoundingClientRect();
    const top = Math.min(block.top, resume?.top ?? block.top);
    return { x: block.left, y: top, width: block.width, height: block.bottom - top, cropBottom: Math.round(document.querySelector('[data-zone="now"]')!.getBoundingClientRect().top + 120) };
  });
  writeFileSync(file.replace(/\.png$/, '.json'), JSON.stringify(box));
}

try {
  for (const width of [1440, 900]) for (const theme of ['light', 'dark'] as const) {
    const { context, page, errors } = await open(width, theme);
    await captureToday(page, join(out, `${label}-today-${width}-${theme}.png`));
    eq(errors, [], `${width} ${theme}: no JavaScript errors`);
    await context.close();
  }
  if (!captureOnly) {
    /* The data: the list and the resume line, as the server ranks them. */
    const left = await (await fetch(`${bench.base}/api/today/left`)).json() as { items: { id: string; kind: string; project: { id: string } | null }[]; resume: { kind: string; href: string } | null };
    const nows = left.items.filter(item => item.kind === 'now').map(item => item.project?.id);
    eq(nows.sort(), [evals.id, reader.id, upload.id, LEARNING_PLAN].sort(), 'API: one row per active NOW that is his; no paused project, no agent NOW');
    ok(!left.items.some(item => item.project?.id === pausedB.id), 'API: a paused project without a to-do never appears');
    eq(left.resume?.kind, 'page', 'API: the page opened last and not read to the end is the resume line');

    const { context, page, errors } = await open(1440, 'light');
    await page.goto(`${bench.base}/`);
    const list = page.locator('[data-left-list]');
    await list.waitFor();
    // #478 part 2: the day is one list in time order; « What's left » with no time is « Today, no time » under it.
    const untimed = page.locator('[data-day-untimed]');
    eq(await page.locator('.plc, .plc__card, [data-plan-card]').count(), 0, 'Today: no project card');
    const text = await page.locator('[data-today-left]').innerText();
    for (const paused of [pausedA, pausedB]) eq(await page.locator(`[data-today-left] .today-left__now [data-left-project="${paused.slug}"]`).count(), 0, `Today: no row for the paused project ${paused.title}`);
    ok(!text.includes(pausedB.title), 'Today: a paused project with no to-do of his is not on Today at all');
    ok(!text.includes('Paused since'), 'Today: no paused project goal');
    ok(!text.includes('agents build the sync'), "Today: an agent's NOW is not his to-do");
    const rows = await untimed.locator('.work-request').evaluateAll(nodes => nodes.map(node => node.querySelector('.work-request__title')!.textContent!.trim()));
    eq(rows, [
      'Send the two synthetic status messages',
      'Book the synthetic dentist',
      'Choose the retry limit',
      'Write the rubric for the 5 synthetic tasks',
      'Synthetic course, lesson 12 (video, 79 min)',
      'Read section 3 of the synthetic paper',
    ], 'Today, no time: late first, then today and the main project, the other NOWs by goal date');
    // #478 part 2: rows for another day or with no date are not listed on Today; one line counts them and opens Work.
    ok((await page.locator('[data-day-later]').innerText()).replace(/\s+/g, ' ').startsWith('Plus tard · 2'), 'Today: the later and undated to-dos are one « Later » line');
    for (const title of ['Reply to the synthetic plumber', 'Sort the synthetic receipts']) ok(!text.includes(title), `Today: « ${title} » (another day or no date) is not listed`);
    ok(!text.includes('Someday'), 'Today: a backlog to-do is not left for today');
    ok(await page.locator('[data-today-left] [data-left-project]').count() >= 5, 'Today: each row names its project as a tag (5 of the 6 rows have one; the plumber row went to Later)');
    eq(await page.locator('[data-today-left] .today-left__now .pl-start').count(), 4, 'Today: each NOW keeps its Start');
    // #478 part 2: the 24-hour label cloud became one thin strip; the Today and Done today zones left the page.
    eq(await page.locator('[data-today-strip]').count(), 1, 'Today: the 24-hour strip stays');
    eq(await page.locator('.today-clock__anytime').count(), 0, 'Today: no « Dans la journée » to-do row under the strip');
    eq(await page.locator('[data-zone="today"], [data-zone="doneToday"]').count(), 0, 'Today: no second Today zone, no Done today block');
    ok(await list.locator('.work-request', { hasText: 'Synthetic planning call' }).count() === 1, 'Today: the day\'s calendar event is a row of the one list');
    for (const title of ['Send the two synthetic status messages', 'Book the synthetic dentist']) {
      const seen = await page.locator('.view--scroll').evaluate((root, text) => [...root.querySelectorAll('[data-request-id], [data-strip-row]')].filter(node => node.textContent!.includes(text)).length, title);
      eq(seen, 1, `Today: « ${title} » shows once`);
    }
    eq(await page.locator('[data-zone]').count(), 1, 'Today: the Now zone shows while a card waits');
    // #478 part 2 order: the strip, the resume line, the cards to answer, then the day's list.
    const y = async (selector: string) => (await page.locator(selector).first().boundingBox())?.y ?? -1;
    ok(await y('[data-zone="now"]') < await y('[data-today-left]'), 'Today: the cards to answer come before the list');
    const small = await page.locator('[data-today-left]').evaluate(el => [...el.querySelectorAll('*')].filter(node => [...node.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(node).fontSize) < 14).length);
    eq(small, 0, 'Today: no text under 14 px in the list');

    /* A tag opens its project; nothing moves when he clicks a row's tag and comes back. */
    const tag = page.locator(`[data-today-left] [data-left-project="${evals.slug}"]`).first();
    await tag.click();
    await page.waitForURL(url => url.pathname === `/projects/${evals.slug}`);
    await page.goBack();
    await list.waitFor();

    /* The resume line: the page he did not finish, at its first new section. */
    const resume = page.locator('.today-resume');
    await resume.waitFor();
    const resumeText = (await resume.innerText()).replace(/\s+/g, ' ');
    ok(/Reprendre où tu t’es arrêté/.test(resumeText) && resumeText.includes(meta.title) && /Page en cours de lecture/.test(resumeText), `Resume: names the page (${resumeText})`);
    ok((await resume.boundingBox())!.y < (await list.boundingBox())!.y, 'Resume: the line sits on top of the list');
    await page.screenshot({ path: join(out, `${label}-resume-1440-light.png`) });
    await resume.click();
    await page.waitForURL(url => url.pathname === `/artifacts/${first.id}`);
    const frame = page.frameLocator('iframe.pages-frame').first();
    await frame.locator('#s4[data-mb-state="new"]').waitFor();
    await page.waitForTimeout(1500);
    const frameTop = (await page.locator('iframe.pages-frame').first().boundingBox())!.y;
    const landed = frameTop + await frame.locator('#s4').evaluate(el => (el.parentElement?.hasAttribute('data-mb-fold') ? el.parentElement : el).getBoundingClientRect().top + window.scrollY);
    ok(landed > 0 && landed < 400, `Resume: one click lands on the first section new since his read (${Math.round(landed)})`);
    await page.screenshot({ path: join(out, `${label}-resumed-page-1440-light.png`) });

    /* #478 part 2: a ticked to-do stays in its place, struck (« Done today » left the page). */
    await page.goto(`${bench.base}/`);
    await list.waitFor();
    const dentist = untimed.locator('.work-request', { hasText: 'Book the synthetic dentist' });
    await dentist.scrollIntoViewIfNeeded();
    const place = (await dentist.boundingBox())!.y;
    await dentist.locator('input[type="checkbox"]').check();
    await page.waitForTimeout(1500);
    await untimed.locator('.work-request.is-done', { hasText: 'Book the synthetic dentist' }).waitFor();
    const after = (await dentist.boundingBox())!.y;
    ok(Math.abs(after - place) < 1, `A ticked to-do stays in place, struck (${Math.round(place)} → ${Math.round(after)}; ${(await untimed.locator('.work-request .work-request__title').allInnerTexts()).join(' | ')})`);
    eq(errors, [], 'no JavaScript errors');
    await context.close();

    /* Phone: one column, no sideways scroll. */
    const phone = await open(390, 'light', 844);
    await phone.page.goto(`${bench.base}/`);
    await phone.page.locator('[data-left-list]').waitFor();
    ok(await phone.page.evaluate(() => [...document.querySelectorAll('.view--scroll')].every(el => el.scrollWidth <= el.clientWidth + 1)), 'Phone: no sideways scroll');
    await phone.page.locator('[data-today-left]').screenshot({ path: join(out, `${label}-left-390-light.png`) });
    await phone.context.close();
  }
  console.error(`today-left-449: ${checks} checks passed; captures in ${out}`);
} finally { await browser.close(); await content.close(); await bench.stop(); }
