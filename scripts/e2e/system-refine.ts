import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright-core';
import type { Ticket } from '../../shared/contracts';
import { configuredLearningRoot } from '../../server/config';
import { SIDEBAR_KEY, SIDEBAR_PAGES } from '../../src/lib/sidebarPreferences';

// Always run through scripts/chat-bench/run.ts: temporary HOME, stub providers, no jobs.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const baseline = process.argv.includes('--baseline');
const out = resolve('.local/e2e/system-refine-round2', baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
const { PrivateWordsFile } = await import('../../server/private-words');
new PrivateWordsFile(home).write({ words: ["Zorbax"], phrases: [], allow: [] });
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
await bench.listen(resolve(baseline ? '.local/system-refine-round2-before-dist' : process.env.CHAT_BENCH_DIST!));
const now = new Date().toISOString();
const tickets: Ticket[] = Array.from({ length: 8 }, (_, i) => ({ id: `github:example/board#${i + 1}`, number: i + 1,
  title: i >= 3 && i <= 6 ? `Zorbax sample ${i}` : ['Check the synthetic build', 'Read the synthetic specification', 'Prepare the sample release'][i % 3], body: 'A synthetic ticket for the shell checks.',
  status: ['To do', 'In progress', 'Done'][i % 3], source: 'github', repository: 'example/board', externalId: null,
  url: null, labels: ['sample'], assignees: [], updatedAt: now, threadIds: [], issueState: 'open' }));
bench.service.github.get = bench.service.github.forView = async () => ({ project: { title: 'Synthetic board', repository: 'example/board', url: null }, tickets,
  statuses: ['To do', 'In progress', 'Done'], fetchedAt: now, stale: true, warning: 'Synthetic source unavailable.' });
const note = bench.service.notes.create({ requestId: randomUUID(), text: 'Synthetic project notes\n\nA readable paragraph with several lines.\n- [ ] Check the sample plan' });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_shell', attribution: 'confirmed-transcript' as const };
const request = bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision',
  title: 'Which sample should we use?', comesFrom: 'The sample needs one layout.', standsNow: 'Two synthetic layouts are ready.', ask: 'Choose the sample layout.',
  options: [{ id: 'wide', label: 'Wide' }, { id: 'narrow', label: 'Narrow' }], accepts: { text: true } } } as never);
bench.service.pages.publish({ id: 'shell-sample', title: 'Synthetic system reference', html: '<!doctype html><html><head><style>body{font:17px system-ui;margin:32px;background:Canvas;color:CanvasText}</style></head><body><h1>Synthetic system reference</h1><p>A sample reading page. <a href="/sources/shell-source">Synthetic source</a></p></body></html>',
  project: 'master-board', purpose: 'explain', origin: 'work', topics: ['board', 'state'] } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
await bench.service.addPageNote('shell-sample', { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'A synthetic kept comment.' });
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

for (let i = 0; i < 4; i++) {
  bench.chat(`masked-${i}`, `Zorbax sample ${i}`, 2);
  bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision',
    title: `Zorbax sample ${i}`, comesFrom: 'Synthetic context.', standsNow: 'Synthetic options.', ask: `Zorbax sample ${i}?`,
    options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }], accepts: { text: true } } } as never);
  bench.service.pages.publish({ id: `masked-${i}`, title: `Zorbax sample ${i}`, html: '<!doctype html><title>Synthetic</title><p>Synthetic</p>',
    project: 'master-board', purpose: 'explain', origin: 'work', topics: ['sample'] } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
  const calendar = bench.service.calendar.store;
  const today = new Date().toLocaleDateString('en-CA');
  calendar.createInTransaction({ requestId: randomUUID(), item: { title: `Zorbax sample ${i}`, start: today, end: null, allDay: true, due: null, type: 'pro', link: null }, reminders: [] } as never,
    'planned', calendar.provenance('Synthetic'), 'agent', 'coach');
}
const routes = [['today', '/'], ['work', '/tickets?vue=board'], ['inbox', '/inbox'], ['agents', '/agents'], ['library', '/bibliotheque'], ['notes', `/notes/${note.id}`], ['calendar', '/calendrier']];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
const errors: string[] = [], failures: string[] = [];
const rows: unknown[] = [];
let checks = 0;
const check = (ok: boolean, message: string) => { checks++; if (!ok) failures.push(message); };
async function settled(page: Page) {
  await page.locator('.main').waitFor();
  await page.waitForFunction(() => !document.querySelector('.is-booting, .route-loading, .workspace-pending'));
  await page.waitForTimeout(250);
}
async function capture(page: Page, name: string, suffix: string) {
  await page.screenshot({ path: join(out, `${name}-${suffix}.png`), animations: 'disabled' });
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
              for (const el of ancestors) {
                const r = el.getBoundingClientRect(), x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2, y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2;
                if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) bg = over(colour(getComputedStyle(el).backgroundColor), bg);
              }
              const fg = over(colour(style.color), bg);
              const l = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
              const ratio = (l[0] + .05) / (l[1] + .05);
              if (ratio < 4.5) lowContrast.push(`${node.className || node.tagName}: ${ratio.toFixed(2)} ${node.textContent?.trim().slice(0, 40)} ${style.color} over ${bg}`);
            }
          }
          if (text && parseFloat(style.fontSize) < 14) small.push(node.className || node.tagName);
          if (text && box.width && box.width < 12 && !node.closest('svg')) clipped.push(node.className || node.tagName);
        }
        return { small, clipped, lowContrast, overflow: document.documentElement.scrollWidth > innerWidth + 1,
          mainWidth: document.querySelector('.main')?.getBoundingClientRect().width,
          background: getComputedStyle(document.body).backgroundColor, text: getComputedStyle(document.body).color };
      });
  rows.push({ name, suffix, ...metrics });
  if (!baseline) { check(metrics.lowContrast.length === 0, `${name}/${suffix}: low contrast: ${metrics.lowContrast.join(', ')}`); check(metrics.small.length === 0, `${name}/${suffix}: text below 14px: ${metrics.small.join(', ')}`); }
  const native = await page.locator('select:visible').count();
  if (!baseline) check(native === 0, `${name}/${suffix}: native selects`);
}
async function controls() {
  const dist = resolve(process.env.CHAT_BENCH_DIST!);
  await build({ entryPoints: ['scripts/e2e/system-refine-controls.tsx'], bundle: true, format: 'esm', outfile: join(dist, 'refine-controls.js'), jsx: 'automatic', logLevel: 'silent' });
  writeFileSync(join(dist, 'refine-controls.html'), '<!doctype html><html><head><link rel="stylesheet" href="/refine-controls.css"></head><body><div id="root"></div><script type="module" src="/refine-controls.js"></script></body></html>');
  const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
  // #478: nothing stored now shows his private items; these checks start from his stored Hide, once per tab.
  await context.addInitScript(() => { try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* A sandboxed frame. */ } });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}/refine-controls.html`);
  const select = page.getByRole('combobox', { name: 'Pick a sample', exact: true });
  await select.waitFor();
  await select.focus(); await page.keyboard.press('ArrowDown');
  check(await select.getAttribute('aria-expanded') === 'true', 'ArrowDown opens the menu');
  const bounds = await page.getByRole('listbox').boundingBox();
  check(!!bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 900, 'menu stays inside the viewport');
  check(await select.evaluate(node => node === document.activeElement), 'combobox retains keyboard focus');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  check(await page.locator('output').textContent() === 'c', 'ArrowDown skips a disabled option and Enter commits');
  await select.press('End'); await page.keyboard.press('Escape');
  check(await page.locator('output').textContent() === 'c', 'Escape preserves the old value');
  await select.press('e'); await page.keyboard.press('Enter');
  check(await page.locator('output').textContent() === 'e', 'type-ahead selects a matching option');
  await select.press('e'); await select.press('e'); await page.keyboard.press('Tab');
  check(await page.locator('output').textContent() === 'e', 'repeated type-ahead cycles matching options');
  check(await page.getByRole('button', { name: 'Next control', exact: true }).evaluate(node => node === document.activeElement), 'Tab moves to the next control');
  await select.click();
  check(await page.getByRole('listbox').isVisible(), 'pointer opens the menu');
  await select.click();
  check(!await page.getByRole('listbox').isVisible(), 'pointer toggles the menu closed');
  await select.click(); await page.getByRole('option', { name: 'Delta', exact: true }).click();
  check(await page.locator('output').textContent() === 'd', 'pointer selects an option');
  await select.click(); await page.getByRole('button', { name: 'Next control', exact: true }).click();
  check(!await page.getByRole('listbox').isVisible(), 'outside pointer dismisses the menu');
  await page.getByRole('button', { name: 'Open dialog', exact: true }).click();
  const inside = page.getByRole('combobox', { name: 'Inside dialog', exact: true });
  await inside.click(); await page.getByRole('option', { name: 'Cedar', exact: true }).click();
  check(await page.locator('output').textContent() === 'c', 'menu stays interactive inside a modal dialog');
  await inside.press('ArrowDown'); await page.keyboard.press('Escape');
  check(await page.getByRole('dialog').isVisible(), 'first Escape closes only the menu');
  await page.keyboard.press('Escape');
  check(!await page.getByRole('dialog').isVisible(), 'second Escape closes the dialog');
  const textarea = page.getByRole('textbox', { name: 'Sample note' });
  check(await textarea.evaluate(node => getComputedStyle(node).resize === 'none'), 'textareas hide the resize grip at rest');
  await textarea.hover();
  check(await textarea.evaluate(node => getComputedStyle(node).resize === 'vertical'), 'hover exposes the resize grip');
  check(await page.locator('[data-private-list] .private-group').count() === 2, 'consecutive private runs each collapse');
  check(await page.locator('[data-private-end] .private-group').count() === 1, 'kanban private items collapse once');
  check(await page.locator('[data-private-end] > :last-child').textContent() === '4 private', 'kanban private group sits at the end');
  check(!await page.locator('body').evaluate(node => node.innerHTML.includes("Zorbax")), 'collapsed groups contain no hidden data');
  await page.locator('[data-private-list]').getByRole('button').first().click();
  check(await page.locator('[data-private-list] [data-row]').count() === 6, 'reveal uses the existing global choice');
  await page.getByRole('button', { name: 'Dismiss for today', exact: true }).click(); await page.reload();
  check(await page.locator('.source-notice').count() === 0, 'source dismissal survives reload on the same day');
  await page.evaluate(() => localStorage.setItem('master-board:source-notice:dismissed', '2000-01-01')); await page.reload();
  check(await page.locator('.source-notice').count() === 1, 'source notice returns on a later day');
  await context.addCookies([{ name: 'mb_observer', value: '1', url: bench.base }]); await page.reload();
  check(!await page.locator('body').evaluate(node => node.innerHTML.includes("Zorbax")), 'observer ignores a saved reveal choice');
  check(await page.locator('.private-group button').count() === 0, 'observer cannot reveal grouped rows');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: 'Open dialog', exact: true }).click();
  check(await page.getByRole('dialog').evaluate(node => getComputedStyle(node).animationName === 'none'), 'reduced motion disables dialog entry');
  await context.close();
}
try {
  if (!baseline) await controls();
  for (const shape of process.argv.includes('--quick') ? ['square'] : ['square', 'sharp', 'soft']) for (const theme of process.argv.includes('--quick') ? ['dark'] as const : ['dark', 'light'] as const) for (const width of process.argv.includes('--quick') ? [390] : [1440, 390]) {
    // Display choices live on the server since they sync across devices: set this combination before the page loads.
    bench.resetDisplay({ 'master-board.theme': theme, 'master-board:shape': shape });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript('globalThis.__name = value => value;');
    // #478: nothing stored now shows his private items; these checks start from his stored Hide, once per tab.
    await context.addInitScript(() => { try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* A sandboxed frame. */ } });
    await context.addInitScript(({ theme, shape }) => { localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:shape', shape); }, { theme, shape });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return (url.origin === bench.base || url.origin === bench.service.artifacts.contentOrigin) ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const suffix = `${shape}-${theme}-${width}`;
    for (const [name, path] of routes) {
      await page.goto(`${bench.base}${path}`); await settled(page);
      await capture(page, name, suffix);
      if (!baseline && name === 'library') {
        const title = await page.locator('.alibrary__top h1').boundingBox(), count = await page.locator('.alibrary__top > .note-outbox__open').boundingBox();
        check(!!title && !!count && (count.x >= title.x + title.width || count.y >= title.y + title.height), `${suffix}: comment count does not overlap the title`);
        check(await page.locator('.alib-sources__topics').count() === 1, `${suffix}: source topic filters are present`);
        check(!await page.locator('.alib-sources__topics').evaluate(node => node.textContent?.includes('·')), `${suffix}: no stray topic separator`);
        const quiet = await page.locator('.alib-sources__topics button').evaluateAll(nodes => nodes.every(node => { const css = getComputedStyle(node); return css.borderWidth === '0px' && css.backgroundColor === 'rgba(0, 0, 0, 0)'; }));
        check(quiet, `${suffix}: topic filters are quiet text`);
      }
      if (!baseline && name === 'work') {
        const radii = await page.locator('.work-card').first().evaluate(node => ({ card: getComputedStyle(node).borderRadius, control: getComputedStyle(document.querySelector('.system-segmented')!).borderRadius, sidebar: getComputedStyle(document.querySelector('.sidebar')!).borderRadius }));
        check(radii.card === (shape === 'square' ? '8px' : shape === 'sharp' ? '2px' : '18px'), `${suffix}: card radius follows the shape`);
        check(radii.control === (shape === 'square' ? '6px' : shape === 'sharp' ? '2px' : '12px'), `${suffix}: control radius follows the shape`);
        if (shape !== 'soft') check(radii.sidebar === '0px', `${suffix}: sidebar stays straight`);
      }
      check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}/${suffix}: viewport overflow`);
      if (!baseline && ['today', 'work', 'agents', 'library', 'calendar'].includes(name)) {
        check(await page.locator('#main .private-group').count() > 0, `${name}/${suffix}: compact private group`);
        check(!await page.locator('body').evaluate(node => node.innerHTML.includes("Zorbax")), `${name}/${suffix}: private DOM text`);
      }
    }
    await page.goto(bench.base); await settled(page);
    await page.getByRole('button', { name: 'Display', exact: true }).click();
    await page.getByRole('dialog').waitFor(); await capture(page, 'dialog', suffix);
    if (!baseline) {
      for (const [label, value] of [['Gentle', 'square'], ['Sharp', 'sharp'], ['Soft', 'soft']]) {
        await page.getByRole('radio', { name: label, exact: true }).click();
        await page.waitForFunction(value => document.documentElement.dataset.shape === value, value);
        check(await page.evaluate(() => localStorage.getItem('master-board:shape')) === value, `${suffix}: Display remembers ${label}`);
      }
      await page.getByRole('radio', { name: shape === 'square' ? 'Gentle' : shape === 'sharp' ? 'Sharp' : 'Soft', exact: true }).click();
    }
    await page.keyboard.press('Escape');
    await page.goto(`${bench.base}/tickets`); await settled(page);
    await page.getByRole('button', { name: 'Filter work', exact: true }).click();
    await capture(page, 'menu', suffix);
    await context.close();
  }
  if (!baseline) {
    const context = await browser.newContext();
    await context.addInitScript(() => { localStorage.setItem('mb.showPrivate', '1'); });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    for (const [name, path] of routes.filter(([name]) => name !== 'notes')) {
      await page.goto(`${bench.base}${path}${path.includes('?') ? '&' : '?'}observer=1`); await settled(page);
      check(!await page.locator('body').evaluate(node => node.innerHTML.includes("Zorbax")), `${name}: observer DOM stays masked`);
      check(await page.locator('#main .private-group button').count() === 0, `${name}: observer has no reveal control`);
    }
    await context.close();
  }
  if (!baseline) check(errors.length === 0, `Browser errors: ${errors.join('; ')}`);
} finally {
  writeFileSync(join(out, 'report.json'), JSON.stringify({ baseline, checks, rows, errors, failures }, null, 2));
  await browser.close(); await content.close(); await bench.stop();
}
assert.deepEqual(failures, []);
console.log(`System refine: ${rows.length} page states, ${checks} assertions. ${out}`);
