import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { Ticket } from '../../shared/contracts';
import { configuredLearningRoot } from '../../server/config';
import { SIDEBAR_KEY, SIDEBAR_PAGES } from '../../src/lib/sidebarPreferences';

// Always run through scripts/chat-bench/run.ts: temporary HOME, stub providers, no jobs.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const baseline = process.argv.includes('--baseline');
const onlyAt = process.argv.indexOf('--only');
const only = onlyAt >= 0 ? process.argv[onlyAt + 1]?.split(',') : null;
const quick = process.argv.includes('--quick');
const review = process.argv.includes('--review-before') ? 'review-before' : process.argv.includes('--review-after') ? 'review-after' : null;
const controlsOnly = process.argv.includes('--controls-only') || review !== null;
const out = resolve('.local/e2e/system-shell', baseline ? 'before' : review ?? (controlsOnly ? 'controls' : quick ? 'smoke' : 'after'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.rolesOn = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('shell-worker', 'Synthetic builder', 8);
const learningRoot = configuredLearningRoot({ home, config: { sessionRoots: [home] } });
for (const role of ['coach', 'tutor']) {
  const chat = bench.chat(role, role === 'coach' ? 'Coach' : 'Tutor', 4);
  const directory = join(learningRoot, role);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, '.session-id'), chat.nativeId);
}
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const now = new Date().toISOString();
const tickets: Ticket[] = Array.from({ length: 8 }, (_, i) => ({ id: `github:example/board#${i + 1}`, number: i + 1,
  title: ['Check the synthetic build', 'Read the synthetic specification', 'Prepare the sample release'][i % 3], body: 'A synthetic ticket for the shell checks.',
  status: ['To do', 'In progress', 'Done'][i % 3], source: 'github', repository: 'example/board', externalId: null,
  url: null, labels: ['sample'], assignees: [], updatedAt: now, threadIds: [], issueState: 'open' }));
bench.service.github.get = bench.service.github.forView = async () => ({ project: { title: 'Synthetic board', repository: 'example/board', url: null }, tickets,
  statuses: ['To do', 'In progress', 'Done'], fetchedAt: now, stale: false });
const note = bench.service.notes.create({ requestId: randomUUID(), text: 'Synthetic project notes\n\nA readable paragraph with several lines.\n- [ ] Check the sample plan' });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_shell', attribution: 'confirmed-transcript' as const };
const request = bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision',
  title: 'Which sample should we use?', comesFrom: 'The sample needs one layout.', standsNow: 'Two synthetic layouts are ready.', ask: 'Choose the sample layout.',
  options: [{ id: 'wide', label: 'Wide' }, { id: 'narrow', label: 'Narrow' }], accepts: { text: true } } } as never);
bench.service.pages.publish({ id: 'shell-sample', title: 'Synthetic system reference', html: '<!doctype html><html><head><style>body{font:17px system-ui;margin:32px;background:Canvas;color:CanvasText}</style></head><body><h1>Synthetic system reference</h1><p>A sample reading page.</p></body></html>',
  project: 'master-board', purpose: 'explain', origin: 'work', topics: ['sample'] } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const { startArtifactContent } = await import('../../server/artifact-content');
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
// A native document, a raw source, and a work thread exercise the reading and detail layouts.
const bundle = join(home, 'shell-document');
mkdirSync(bundle);
writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
  { type: 'heading', id: 'intro', level: 2, text: 'Synthetic reading document' },
  { type: 'text', id: 'body', markdown: 'A synthetic paragraph for the shared reading scale.\n\n- One sample point.\n- Another sample point.' },
] }));
bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'shell-document', title: 'Synthetic reading document', kind: 'explanation', summary: 'Synthetic document.',
  document: 'document.json', project: 'learning', purpose: 'teach', links: [], questions: [], conceptIds: [], creator: null } as never, bundle);
const sourceDir = join(learningRoot, 'knowledge/sources/shell-source');
mkdirSync(join(sourceDir, 'versions'), { recursive: true });
const sourceText = '# Synthetic source\n\nA synthetic passage for the raw source reader.\n';
const sha = createHash('sha256').update(sourceText).digest('hex');
writeFileSync(join(sourceDir, 'versions', `${sha}.md`), sourceText);
writeFileSync(join(sourceDir, 'meta.json'), JSON.stringify({ id: 'shell-source', key: 'url:example.invalid/shell-source', url: 'https://example.invalid/shell-source',
  added: '2026-11-07', use: 'study', current: sha, kind: 'post', title: 'Synthetic source', author: 'Synthetic Lab', authority: 'primary', page_artifact: null,
  versions: [{ sha256: sha, file: `versions/${sha}.md`, added: '2026-11-07', supersedes: null }] }));
const thread = bench.store.createThread('Synthetic work thread', [tickets[0].id], [worker.id]);
const mainAgent = bench.service.mainAgents.snapshot().entries[0];
const routes: [string, string][] = [
  ['today', '/'], ['tickets', '/tickets'], ['ticket', `/tickets/${encodeURIComponent(tickets[0].id)}`], ['work-board', '/work-board'],
  ['inbox', '/inbox'], ['question', `/inbox/${request.id}`], ['agents', '/agents'], ['chat', `/agents/${encodeURIComponent(worker.id)}`],
  ['main-agent', `/main-agents/${mainAgent.id}`], ['rooms', '/agents/rooms'], ['coach', '/roles/coach'], ['tutor', '/roles/tutor'], ['notes', '/notes'], ['note', `/notes/${note.id}`],
  ['library', '/bibliotheque'], ['artifacts', '/artifacts'], ['page', '/artifacts/shell-sample'], ['document', '/bibliotheque/shell-document'], ['source', '/sources/shell-source'],
  ['learn', '/apprendre'], ['sources', '/apprendre/sources'], ['topics', '/apprendre/savoir'], ['progress', '/apprendre/progres'],
  ['calendar', '/calendrier'], ['workflows', '/workflows'], ['workflow-map', '/workflows?tab=map'], ['workflow', '/workflows/reader'],
  ['briefing', '/matin'], ['briefing-sources', '/matin/sources'], ['recall', '/reprise'], ['recall-today', '/reprise/aujourdhui'],
  ['threads', '/fils'], ['thread', `/fils/${thread.thread.id}`], ['exchanges', '/echanges'], ['usage', '/usage'], ['legacy-learning', '/apprentissage'], ['legacy-courses', '/cours'],
  ['legacy-routines', '/routines'], ['legacy-sessions', '/sessions'], ['library-alias', '/library'], ['sources-alias', '/sources'],
];
const errors: string[] = [];
const rows: unknown[] = [];
let checks = 0;
const failures: string[] = [];
const check = (ok: boolean, message: string) => { checks++; if (!ok) failures.push(message); };
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function settled(page: Page) {
  await page.locator('.main').waitFor();
  await page.waitForFunction(() => !document.querySelector('.is-booting, .route-loading, .workspace-pending'));
  await page.waitForTimeout(350);
}
async function rowActions(page: Page, name: string) {
  await page.mouse.move(1000, 30); await page.locator('#main').focus();
  const row = page.locator('[data-nav-page="today"]');
  const action = row.locator('.nav__row-actions');
  check(await action.evaluate(node => getComputedStyle(node).opacity === '0'), 'row actions stay hidden at rest');
  await page.screenshot({ path: join(out, `row-rest-${name}.png`) });
  await row.hover();
  check(await action.evaluate(node => getComputedStyle(node).opacity === '1'), 'row hover reveals its action');
  await page.screenshot({ path: join(out, `row-hover-${name}.png`) });
  await page.mouse.move(1000, 30); await row.getByRole('link').focus();
  await page.keyboard.press('Tab');
  check(await action.evaluate(node => node === document.activeElement && getComputedStyle(node).opacity === '1'), 'keyboard focus reveals the row action');
  await page.screenshot({ path: join(out, `row-focus-${name}.png`) });
  await page.locator('#main').focus();
  check(await action.evaluate(node => getComputedStyle(node).opacity === '0'), 'row actions hide after focus leaves');
}
async function fullTicketList(page: Page) {
  // The Work page (#209): its list is the column-side content; without a selected ticket both wrappers are display: contents.
  const layout = await page.locator('.work-page__body').evaluate(node => {
    const body = node.getBoundingClientRect();
    const list = node.querySelector(':scope > .column-side > *')!.getBoundingClientRect();
    const side = node.querySelector(':scope > .column-side')!;
    const detail = node.querySelector(':scope > .column-content')!;
    return { body: body.width, list: list.width, inset: list.top - body.top, wrappers: side.getClientRects().length + detail.getClientRects().length };
  });
  check(Math.abs(layout.body - layout.list) <= 1, 'Tickets list uses the full width without a detail');
  check(layout.wrappers === 0 && Math.abs(layout.inset) <= 1, 'inactive Tickets columns leave no panel or padding');
}
try {
  for (const shape of baseline || quick ? ['square'] : ['square', 'soft']) for (const theme of quick ? ['dark'] : ['dark', 'light']) for (const width of quick ? [1440] : [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme as 'dark' | 'light' });
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(({ theme, shape }) => { try { localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:shape', shape); } catch { /* Sandboxed page frame. */ } }, { theme, shape });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return (url.origin === bench.base || url.origin === bench.service.artifacts.contentOrigin) ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    page.on('response', async response => { if (response.status() >= 400) errors.push(`${new URL(response.url()).pathname} ${response.status()} ${(await response.text()).slice(0, 400)}`); });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    for (const [name, path] of routes.filter(([name]) => !controlsOnly && (!only || only.includes(name)))) {
      await page.goto(`${bench.base}${path}`); await settled(page);
      const metrics = await page.evaluate(() => {
        const small: string[] = [];
        const clipped: string[] = [];
        const lowContrast: string[] = [];
        const colour = (value: string) => {
          const values = (value.match(/[\d.]+/g) ?? []).map(Number);
          if (value.startsWith('color(srgb')) for (let i = 0; i < 3; i++) values[i] *= 255;
          return [values[0] || 0, values[1] || 0, values[2] || 0, values[3] ?? 1];
        };
        const over = (top: number[], base: number[]) => top.slice(0, 3).map((v, i) => v * top[3] + base[i] * (1 - top[3]));
        const luminance = (rgb: number[]) => rgb.map(v => { const s = v / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);

        for (const node of document.querySelectorAll<HTMLElement>('body *')) {
          if (!node.getClientRects().length || node.closest('[hidden], .sr-only, [aria-hidden="true"]')) continue;
          const box = node.getBoundingClientRect(), style = getComputedStyle(node);
          if (box.bottom <= 0 || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth || style.visibility === 'hidden') continue;
          const text = [...node.childNodes].some(child => child.nodeType === 3 && child.textContent?.trim());
          if (text && !node.closest(':disabled, [aria-disabled="true"]')) {
            const ancestors: Element[] = []; let parent: Element | null = node;
            while (parent) { ancestors.unshift(parent); parent = parent.parentElement; }
            if (ancestors.every(el => Number(getComputedStyle(el).opacity) >= .9)) {
              let bg = [255, 255, 255];
              // Only the ancestors drawn under the text count (a 1 px rule beside a label is not its background).
              const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2, y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2;
              for (const el of ancestors) { const r = el.getBoundingClientRect(); if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) bg = over(colour(getComputedStyle(el).backgroundColor), bg); }
              const fg = over(colour(style.color), bg);
              const l = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
              const ratio = (l[0] + .05) / (l[1] + .05);
              const large = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 600);
              if (ratio < (large ? 3 : 4.5) - .05) lowContrast.push(`${node.className || node.tagName}: ${ratio.toFixed(2)} (${style.color} on rgb(${bg.map(Math.round).join(" ")}) "${node.textContent?.trim().slice(0, 20)}")`);
            }
          }
          if (text && parseFloat(style.fontSize) < 14) small.push(node.className || node.tagName);
          if (text && box.width && box.width < 12 && !node.closest('svg')) clipped.push(node.className || node.tagName);
        }
        return { small, clipped, lowContrast, overflow: document.documentElement.scrollWidth > innerWidth + 1,
          mainWidth: document.querySelector('.main')?.getBoundingClientRect().width,
          background: getComputedStyle(document.body).backgroundColor, text: getComputedStyle(document.body).color };
      });
      rows.push({ name, path, shape, theme, width, ...metrics });
      await page.screenshot({ path: join(out, `${name}-${shape}-${theme}-${width}.png`) });
      if (!baseline) {
        check(metrics.small.length === 0, `${name}/${shape}/${theme}/${width}: text below 14 px: ${metrics.small.join(', ')}`);
        check(metrics.lowContrast.length === 0, `${name}/${shape}/${theme}/${width}: low contrast: ${metrics.lowContrast.join(', ')}`);
        check(!metrics.overflow, `${name}/${shape}/${theme}/${width}: viewport overflow`);
        check((metrics.mainWidth ?? 0) > 300, `${name}/${shape}/${theme}/${width}: collapsed page`);
      }
    }
    await context.close();
  }
  if (!baseline && !only) for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript('globalThis.__name = value => value;');
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(bench.base); await settled(page);
    await page.evaluate('window.__shellTransitions = 0; const start = document.startViewTransition?.bind(document); if (start) document.startViewTransition = update => { window.__shellTransitions++; return start(update); };');
    check(await page.locator('[data-nav-zone="main"] > .nav-entry').count() === 7, 'seven default places');
    if (width === 390) {
      const library = (await page.locator('[data-nav-zone="main"]').getByRole('link', { name: 'Library', exact: true }).boundingBox())!;
      const places = (await page.locator('[data-nav-zone="main"]').boundingBox())!;
      check(library.x + library.width <= places.x + places.width + 1, 'the phone Library label stays fully visible');
    }
    if (width === 1440) await rowActions(page, `square-${theme}`);
    for (const [letter, target] of [['w', '/tickets'], ['i', '/inbox'], ['n', '/notes'], ['l', '/bibliotheque'], ['a', '/apprendre/progres'], ['c', '/calendrier'], ['t', '/']]) {
      await page.keyboard.press('g'); await page.keyboard.press(letter);
      await page.waitForURL(url => url.pathname === target); await settled(page); checks++;
    }
    check(await page.evaluate('window.__shellTransitions > 0'), 'navigation starts view transitions');
    check(await page.evaluate("getComputedStyle(document.documentElement, '::view-transition-group(root)').animationDuration === '0.2s'"), 'view transitions last 200 ms');
    await page.getByRole('button', { name: 'More', exact: true }).click();
    for (const name of ['Agents', 'Work board', 'Workflows', 'Work threads', 'Exchanges', 'Usage'])
      check(await page.locator('#nav-more').getByRole('link', { name, exact: true }).isVisible(), `More retains ${name}`);
    await page.screenshot({ path: join(out, `more-${theme}-${width}.png`) });
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.keyboard.press('?'); await page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true }).waitFor();
    await page.screenshot({ path: join(out, `shortcuts-${theme}-${width}.png`) });
    await page.keyboard.press('Escape'); check(await page.locator('dialog[open]').count() === 0, 'Escape closes shortcut sheet');
    await page.keyboard.press('Meta+k'); await page.getByRole('combobox').waitFor();
    await page.keyboard.press('Escape'); checks++;
    await page.getByRole('button', { name: 'Display', exact: true }).click();
    await page.getByRole('radio', { name: 'Soft', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.shape === 'soft');
    check(await page.locator('html').getAttribute('data-shape') === 'soft', 'Display selects soft');
    await page.screenshot({ path: join(out, `display-${theme}-${width}.png`) });
    // The alternate desktop/phone menu sees the same live preference, without a reload.
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: width === 1440 ? 390 : 1440, height: 900 });
    await page.getByRole('button', { name: 'Display', exact: true }).click();
    check(await page.getByRole('radio', { name: 'Soft', exact: true }).getAttribute('aria-checked') === 'true', 'style follows a width change');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width, height: 900 });
    await page.reload(); await settled(page);
    check(await page.locator('html').getAttribute('data-shape') === 'soft', 'shape survives reload');
    await page.goto(`${bench.base}/tickets`); await settled(page);
    // Sticky rows follow the actual page header; a page without a sticky header (Work since #209) leaves no offset.
    const headerOffset = await page.evaluate(() => {
      const header = document.querySelector('#main :is([data-page-header], .view__head, .page-head)');
      const offset = parseFloat(getComputedStyle(document.querySelector('#main')!).getPropertyValue('--header-h')) || 0;
      if (header && getComputedStyle(header).position === 'sticky') return Math.abs(header.getBoundingClientRect().height - offset);
      // No sticky header on this page (Work since #209): every sticky row must then sit at the top, with no gap left for
      // a header that is not there. The worst gap is the result.
      return Math.max(0, ...[...document.querySelectorAll<HTMLElement>('#main *')].filter(node => getComputedStyle(node).position === 'sticky')
        .map(node => parseFloat(getComputedStyle(node).top) || 0));
    });
    check(headerOffset < 1, `sticky height follows the actual header (${headerOffset})`);
    if (width === 1440) {
      await fullTicketList(page);
      await page.screenshot({ path: join(out, `tickets-list-${theme}-${width}.png`) });
      const search = page.getByRole('searchbox', { name: /Search work/ });
      await search.fill('build');
      await page.locator('a.wl-row').first().click(); await page.waitForURL('**/tickets/**');
      await page.locator('.sheet').waitFor();
      check(await page.locator('.work-page__body').getAttribute('data-column-layout') === 'tickets', 'opening a ticket restores the split layout');
      check(await search.inputValue() === 'build', 'opening a detail preserves the list filter');
      await page.screenshot({ path: join(out, `tickets-detail-${theme}-${width}.png`) });
      await page.locator('.sheet__bar button[aria-label]').click();
      await page.waitForURL(url => url.pathname === '/tickets'); await settled(page);
      await fullTicketList(page);
      check(await search.inputValue() === 'build', 'closing a detail preserves the list filter');
      await rowActions(page, `soft-${theme}`);
    }
    await page.goto(`${bench.base}/notes/${note.id}`); await settled(page);
    if (width === 1440) {
      const handle = page.locator('[data-resize-column="notes"]');
      await handle.focus(); const before = Number(await handle.getAttribute('aria-valuenow'));
      await page.keyboard.press('ArrowRight');
      check(Number(await handle.getAttribute('aria-valuenow')) === before + 16, 'keyboard resizes the docked list');
      const box = (await handle.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 60); await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 32, box.y + 60, { steps: 8 }); await page.mouse.up();
      check(Number(await handle.getAttribute('aria-valuenow')) === before + 48, 'pointer resizes the docked list');
      await page.reload(); await settled(page);
      check(Number(await handle.getAttribute('aria-valuenow')) === before + 48, 'pane size survives reload');
      await page.screenshot({ path: join(out, `resized-pane-${theme}-${width}.png`) });
    }
    // The note body reads as text until you click a line; the click opens the editing field with the caret there.
    const editor = page.locator('textarea.notes-editor__text');
    if (!await editor.isVisible()) await page.locator('.notes-line:not(.notes-line--gap) .notes-line__text, .notes-editor__start').first().click();
    await editor.waitFor(); await editor.focus();
    await page.keyboard.type('gwi?');
    check(new URL(page.url()).pathname.startsWith('/notes/'), 'typing cannot trigger navigation');
    check(await page.locator('dialog[open]').count() === 0, 'typing cannot open shortcuts');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate('window.__shellTransitions = 0; const start = document.startViewTransition?.bind(document); if (start) document.startViewTransition = update => { window.__shellTransitions++; return start(update); };');
    await page.locator('.sidebar__brand').click();
    await page.keyboard.press('g'); await page.keyboard.press('w'); await page.waitForURL('**/tickets'); await settled(page);
    check(await page.evaluate('window.__shellTransitions === 0'), 'reduced motion skips view transitions');
    check(await page.evaluate(() => [...document.getAnimations()].every(animation => animation.playState !== 'running')), 'reduced motion stops animations');
    await context.close();
  }
  if (!baseline && !only) for (const shape of ['square', 'soft']) for (const theme of ['dark', 'light'] as const) {
    // The sidebar placement syncs through the server: every page in main navigation, for this regression.
    bench.resetDisplay({ [SIDEBAR_KEY]: JSON.stringify({ version: 1, knowledge: true, placements: Object.fromEntries(SIDEBAR_PAGES.map(page => [page, 'main'])), order: [...SIDEBAR_PAGES] }), 'master-board:shape': shape });
    const context = await browser.newContext({ viewport: { width: 390, height: 900 }, colorScheme: theme });
    await context.addInitScript(({ key, pages, shape }) => {
      localStorage.setItem(key, JSON.stringify({ version: 1, knowledge: true, placements: Object.fromEntries(pages.map(page => [page, 'main'])), order: pages }));
      localStorage.setItem('master-board:shape', shape);
    }, { key: SIDEBAR_KEY, pages: [...SIDEBAR_PAGES], shape });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.goto(bench.base); await settled(page);
    const more = page.getByRole('button', { name: 'More', exact: true });
    const hasMore = await more.isVisible();
    check(hasMore, 'phone retains More when every page is in main navigation');
    if (hasMore) {
      await more.click();
      await page.waitForFunction(() => document.querySelectorAll('#nav-more .nav__more-agents a').length >= 2);
    }
    const roles = page.locator('#nav-more .nav__more-agents');
    const coach = roles.getByRole('link', { name: /^Coach/ }), tutor = roles.getByRole('link', { name: /^Tutor/ });
    check(await coach.isVisible() && await tutor.isVisible(), 'Coach and Tutor stay reachable without overflow pages');
    await page.screenshot({ path: join(out, `all-main-agents-${shape}-${theme}-390.png`) });
    if (hasMore) {
      check(await page.locator('#nav-more [data-nav-page]').count() === 0, 'the regression really has no overflow page');
      for (const role of [coach, tutor]) {
        const target = await role.getAttribute('href');
        await role.click(); await page.waitForURL(url => url.pathname === target); checks++;
      }
      await page.reload(); await settled(page);
      check(await more.isVisible(), 'the agents menu survives reload with all pages in main');
    }
    await context.close();
  }
  if (!baseline) check(errors.length === 0, `browser errors: ${errors.join('; ')}`);
} finally {
  writeFileSync(join(out, 'report.json'), JSON.stringify({ baseline, checks, routes: routes.length, rows, errors, failures }, null, 2));
  await browser.close(); await content.close(); await bench.stop();
}
assert.deepEqual(failures, [], 'shell checks');
console.log(`Shell sweep: ${routes.length} routes, ${rows.length} states, ${checks} assertions. Report: ${out}/report.json`);
