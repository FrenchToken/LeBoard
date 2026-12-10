import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

/*
 * #152 (one look for every page, from the Work page). Demo and synthetic data only, in the launcher's temporary HOME.
 * No job starts. Screenshots of every page at 1440 light and 390 dark (and every display style with --styles).
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/look-152.ts --no-write [--out <dir>] [--styles] [--only today,inbox]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/look-152');
const styles = process.argv.includes('--styles');
const onlyAt = process.argv.indexOf('--only');
const only = onlyAt >= 0 ? new Set(process.argv[onlyAt + 1].split(',')) : null;
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.demo = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('look-worker', 'Sample builder', 4);
// A main agent (its cards carry the Manager mark) and a chat whose only title is a fallback holding an id.
const manager = bench.chat('look-manager', 'Launch lead', 2);
const rawTitled = bench.chat('look-raw', 'Codex · 0b6f2c3e-4d5a-4e6f-8a9b-1c2d3e4f5a6b', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
bench.service.questionAnswers.notify = () => {};
bench.service.personalAgentAnswers.notify = () => {};

const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_look', attribution: 'confirmed-transcript' as const };
const note = bench.service.notes.create({ requestId: randomUUID(), text: 'Launch review plan\n\nA readable paragraph about the sample launch, with several lines of text.\n- [ ] Check the sample layout\n- [x] Draft the sample agenda' });
bench.service.notes.create({ requestId: randomUUID(), text: 'Weekly sample notes\n\nThree points for the sample week.' });
bench.service.notes.create({ requestId: randomUUID(), text: 'Reading list\n\nSample articles to read.' });
for (const [i, title] of ['Which sample layout should we use?', 'Approve the sample release notes', 'Pick a date for the sample review'].entries()) {
  bench.service.attention.ask({ ...caller, toolUseId: `toolu_look_${i}` }, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision',
    title, comesFrom: 'The sample needs one layout.', standsNow: 'Two synthetic layouts are ready.', ask: title,
    options: [{ id: 'wide', label: 'Wide' }, { id: 'narrow', label: 'Narrow' }], accepts: { text: true } } } as never);
}
for (const [i, title] of ['Synthetic system reference', 'Sample launch explainer', 'Sample reading notes', 'Sample course chapter'].entries()) {
  bench.service.pages.publish({ id: `look-page-${i}`, title, html: `<!doctype html><title>${title}</title><p>Synthetic</p>`,
    project: i % 2 ? 'learning' : 'master-board', purpose: 'explain', origin: 'work', topics: ['board', 'sample'] } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
}
const calendar = bench.service.calendar.store;
const today = new Date().toLocaleDateString('en-CA');
for (const title of ['Sample planning call', 'Sample review']) {
  calendar.createInTransaction({ requestId: randomUUID(), item: { title, start: today, end: null, allDay: true, due: null, type: 'pro', link: null }, reminders: [] } as never,
    'planned', calendar.provenance('Synthetic'), 'agent', 'coach');
}
bench.service.mainAgents.add({ requestId: randomUUID(), sessionId: manager.id, label: 'Launch lead' },
  { id: manager.id, nativeId: manager.nativeId, provider: 'claude', title: 'Launch lead' } as never);
const askAs = (chat: { id: string; nativeId: string }, title: string, extra: Record<string, unknown> = {}) => bench.service.attention.ask(
  { sessionId: chat.id, parent: chat.nativeId, toolUseId: `toolu_${randomUUID().slice(0, 8)}`, attribution: 'confirmed-transcript' },
  { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', title, comesFrom: 'Synthetic context.',
    standsNow: 'Two synthetic options.', ask: title, options: [{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }], accepts: { text: true }, ...extra } } as never);
askAs(manager, 'Approve the sample launch order');
askAs(rawTitled, 'Check the sample retry limit');
// A card on a Library page: the row says "1 question".
askAs(worker, 'Review the sample reference', { context: [{ type: 'text', md: '[Synthetic system reference](/artifacts/look-page-0)' }] });
// An agent on a ticket: the Claude mark in the Work List and Work board.
{
  const { demoSnapshot } = await import('../../server/demo');
  const ticket = demoSnapshot().tickets[0];
  bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id } as never,
    { kind: 'agent', sessionId: worker.id, ref: 'Synthetic work declaration' }, ticket);
  bench.service.workView.invalidate();
}
const todo = (title: string, domain: string, due: string | null) => bench.service.workBoard.write({ action: 'create', requestId: randomUUID(), title, domain, due }, bench.service.notes);
todo('Call the sample plumber', 'Personal', today);
todo('Send the sample invoice', 'Business', null);

const pages: [string, string][] = [
  ['today', '/'], ['work', '/tickets'], ['inbox', '/inbox'], ['notes', `/notes/${note.id}`], ['notes-list', '/notes'], ['library', '/bibliotheque'],
  ['calendar', '/calendrier'], ['learn', '/apprendre'], ['workflows', '/workflows'], ['agents', '/agents'],
  ['morning-brief', '/matin'], ['work-recall', '/reprise'], ['usage', '/usage'], ['work-board', '/work-board'],
  ['reader', '/artifacts/look-page-0'], ['learn-topics', '/apprendre/savoir'], ['learn-sources', '/apprendre/sources'],
  ['workflows-map', '/workflows?tab=map'], ['workflow-detail', ''], ['inbox-list', '/inbox'], ['work-kanban', '/tickets?vue=board'],
];
/** WCAG AA on every visible text: 4.5:1, or 3:1 for large text (24 px, or 18.66 px bold). */
// A plain string: tsx would wrap named arrow functions in a helper that the page does not have.
const CONTRAST = `(() => {
  const low = [];
  const colour = value => {
    const values = (value.match(/[\\d.]+/g) || []).map(Number);
    if (value.startsWith('color(srgb')) for (let i = 0; i < 3; i++) values[i] *= 255;
    return [values[0] || 0, values[1] || 0, values[2] || 0, values[3] ?? 1];
  };
  const over = (top, base) => top.slice(0, 3).map((v, i) => v * top[3] + base[i] * (1 - top[3]));
  const luminance = rgb => rgb.map(v => { const s = v / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  for (const node of document.querySelectorAll('body *')) {
    if (!node.getClientRects().length || node.closest('[hidden], .sr-only, [aria-hidden="true"], svg, :disabled, [aria-disabled="true"]')) continue;
    const box = node.getBoundingClientRect(), style = getComputedStyle(node);
    if (box.bottom <= 0 || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth || style.visibility === 'hidden') continue;
    if (![...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim())) continue;
    const ancestors = []; let parent = node;
    while (parent) { ancestors.unshift(parent); parent = parent.parentElement; }
    if (!ancestors.every(el => Number(getComputedStyle(el).opacity) >= .9)) continue;
    let bg = [255, 255, 255];
    const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2, y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2;
    for (const el of ancestors) {
      const r = el.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) bg = over(colour(getComputedStyle(el).backgroundColor), bg);
    }
    const fg = over(colour(style.color), bg);
    const l = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
    const ratio = (l[0] + .05) / (l[1] + .05);
    const size = parseFloat(style.fontSize), large = size >= 24 || size >= 18.66 && Number(style.fontWeight) >= 700;
    if (ratio < (large ? 3 : 4.5)) low.push(((typeof node.className === 'string' && node.className) || node.tagName) + ' ' + ratio.toFixed(2) + ' "' + node.textContent.trim().slice(0, 30) + '"');
  }
  return low;
})()`;
/** WCAG AA on every visible text: 4.5:1, or 3:1 for large text (24 px, or 18.66 px bold). */
const contrast = (page: Page) => page.evaluate(CONTRAST) as Promise<string[]>;
const errors: string[] = [];
async function settle(page: Page) {
  await page.locator('.main').waitFor();
  await page.waitForFunction(() => !document.querySelector('.is-booting,.route-loading,.workspace-pending'));
  await page.waitForTimeout(600);
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
const overflow: string[] = [];
const lowContrast: string[] = [];
const rawIds: string[] = [];
const tallBar: string[] = [];
try {
  const combos: [string, 'light' | 'dark', number][] = [['square', 'light', 1440], ['square', 'dark', 390]];
  if (styles) combos.push(['sharp', 'light', 1440], ['soft', 'light', 1440], ['soft', 'dark', 390], ['sharp', 'dark', 390]);
  for (const [shape, theme, width] of combos) {
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme, 'master-board:shape': shape } });
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: theme, deviceScaleFactor: 1 });
    await context.addInitScript(({ theme, shape }) => {
      if (window !== window.top) return;
      localStorage.setItem('master-board.theme', theme);
      localStorage.setItem('master-board:shape', shape);
      localStorage.setItem('master-board.locale', 'en');
    }, { theme, shape });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on('pageerror', error => errors.push(`${page.url()}: ${error.message}`));
    const tag = `${width}-${theme}${shape === 'square' ? '' : `-${shape}`}`;
    for (const [name, at] of pages) {
      if (only && !only.has(name)) continue;
      let path = at;
      if (name === 'workflow-detail') {
        await page.goto(bench.base + '/workflows'); await settle(page);
        for (const fold of await page.locator('.wg-main button[aria-expanded="false"]').all()) await fold.click().catch(() => {});
        path = await page.locator('a[href^="/workflows/"]').first().getAttribute('href') ?? '/workflows';
      }
      await page.goto(bench.base + path);
      await settle(page);
      if (name === 'inbox-list') { await page.getByRole('radio', { name: 'List', exact: true }).or(page.locator('.inbox-card-nav').getByRole('button', { name: 'List', exact: true })).first().click(); await page.locator('.qrow').first().waitFor(); await page.waitForTimeout(300); }
      for (const item of await contrast(page)) lowContrast.push(`${name} ${tag}: ${item}`);
      // Never a session id or a UUID on screen (#152 review): names come from the readable title.
      const ids = await page.evaluate(() => (document.body.innerText.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b(?:claude|codex):[0-9a-z-]{6,}/gi) ?? []));
      for (const id of ids) rawIds.push(`${name} ${tag}: ${id}`);
      const wide = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll<HTMLElement>('.view--scroll')]
        .filter(node => node.getClientRects().length && node.scrollWidth > node.clientWidth)
        .map(node => `${node.className || node.tagName}: ${node.scrollWidth} > ${node.clientWidth}`));
      for (const detail of wide) overflow.push(`${name} ${tag}: ${detail}`);
      const clippedActions = await page.locator('.qrow__actions button, .qrow__actions a').evaluateAll(controls => controls
        .filter(control => control.getClientRects().length)
        .filter(control => {
          const box = control.getBoundingClientRect(), row = control.closest('.qrow')!.getBoundingClientRect();
          return box.left < row.left || box.right > row.right || control.scrollWidth > control.clientWidth || control.scrollHeight > control.clientHeight;
        }).map(control => control.getAttribute('aria-label') || control.textContent?.trim() || control.className));
      for (const control of clippedActions) overflow.push(`${name} ${tag}: clipped Inbox action ${control}`);
      // On a phone the top bar keeps its own height: the page content starts on the first screen (#221).
      if (width === 390) {
        const top = await page.evaluate('Math.round(document.querySelector("main.main").getBoundingClientRect().top + scrollY)') as number;
        if (top > 120) tallBar.push(`${name} ${tag}: main starts at ${top} px`);
      }
      await page.screenshot({ path: join(out, `${name}-${tag}.png`) });
    }
    await context.close();
  }
  assert.deepEqual(errors, [], 'no page errors');
  assert.deepEqual(rawIds, [], 'no session id or UUID on screen');
  assert.deepEqual(overflow, [], 'no page overflows sideways');
  assert.deepEqual(tallBar, [], 'on a phone, main starts within 120 px of the top');
  writeFileSync(join(out, 'contrast.txt'), lowContrast.join('\n') + '\n');
  assert.deepEqual(lowContrast, [], 'every visible text reaches WCAG AA contrast');
  console.log(`PASS look-152: ${pages.length} pages, screenshots in ${out}`);
} finally {
  await browser.close();
  await bench.stop();
}
