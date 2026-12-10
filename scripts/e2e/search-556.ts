import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { PrivateWordsFile } from '../../server/private-words';

/*
 * #556: the palette (⌘K or ⌘P) as a search over the whole Board, on a throwaway Board with synthetic data.
 * Real keyboard and page.mouse only. Run:
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/search-556.ts --no-write
 * Captures: add --shots <dir> --label "Après · PR 000" to write the pairs of the PR next to the checks.
 * --capture-only skips every check (the base build has none of the new behaviour): « Avant ».
 */

const HOME = process.env.CHAT_BENCH_HOME;
if (!HOME || process.env.HOME !== HOME || !process.env.MASTER_BOARD_NO_JOBS) { console.error('Start it under scripts/chat-bench/run.ts.'); process.exit(2); }
new PrivateWordsFile(HOME).write({ words: ["Zorbax"], phrases: [], allow: [] });
const repo = resolve(import.meta.dirname, '../..');
// The launcher passes only its own arguments on: --shots <dir> --label <text> --capture-only.
const argv = process.argv.slice(2);
const flag = (name: string) => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] ?? '' : ''; };
const shotDir = flag('--shots');
const label = flag('--label') || 'Après';
const captureOnly = argv.includes('--capture-only');
if (shotDir) mkdirSync(shotDir, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const lead = bench.chat('search-lead', 'Harness migration chat', 4);
await bench.listen(join(repo, process.env.CHAT_BENCH_DIST!));

// Synthetic pages: the text of the first one holds a word that its title does not.
const html = (title: string, text: string) => `<!doctype html><html><body><h1>${title}</h1><p>${text}</p></body></html>`;
const caller = { provider: 'claude' as const, sessionId: lead.nativeId, path: null };
const publish = (id: string, title: string, text: string) => bench.service.pages.publish({ id, title, html: html(title, text), project: 'atlas', purpose: 'explain', origin: 'work', topics: [] } as never, caller);
publish('sandbox-sizing', 'Sandbox sizing review', 'The measurement shows the zeppelin allocation grows with each tenant.');
publish('rollout-plan', 'Rollout plan for staging', 'Steps for the next release.');
publish('evaluation-agents', 'Évaluation des agents', 'How we grade the runs.');
for (let i = 1; i <= 7; i++) publish(`bulk-${i}`, `Bulk page ${i}`, `Filler number ${i}.`);
// Tickets, a thread, a project, a card, and private items.
bench.store.createTask('Fix the retry budget');
bench.store.createTask('Document the hinge pattern');
bench.store.createTask("Zorbax quarterly plan");
bench.store.createTask('Quarterly sync notes', "Call with Zorbax about pricing and the contract.");
bench.store.createThread('Weekly harness thread', [], []);
bench.store.workProjects.create('Atlas migration', 'Moving the synthetic ledger.');
const secret = bench.store.workProjects.create('Hidden northwind project', 'A private synthetic project.');
bench.store.workProjects.edit(secret.id, { private: true }, secret.revision);
bench.service.attention.ask({ sessionId: lead.id, parent: lead.nativeId, toolUseId: 'toolu_search', attribution: 'confirmed-transcript' as const }, { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'choose', purpose: 'decision', accepts: { text: true }, title: 'Which synthetic slot should we pick?', ask: 'Which synthetic slot should we pick? Choose one.',
  options: [{ id: 'a', label: 'Monday' }, { id: 'b', label: 'Tuesday' }, { id: 'c', label: 'Unknown' }] } } as never);

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => { console.error(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name); };
const errors: string[] = [];

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const open = async (context: BrowserContext, path = '/', width = 1291, height = 1133) => {
  const page = await context.newPage();
  await page.setViewportSize({ width, height });
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(`console: ${message.text()}`); });
  // Synthetic Learn data: a course and a topic.
  await page.route('**/api/courses', route => route.fulfill({ json: { courses: [{ id: 'dist-training', title: 'Distributed training basics', goal: 'Understand sharding.', summary: 'Data and model parallelism.', concepts: [], sections: [], artifactIds: [], consolidation: null, revision: 'r', source: '', warnings: [], artifacts: [], attempts: [], next: [], schema: 'master-board.course/1' }], problems: [], evening: { hour: 18, minute: 30, timezone: 'Europe/Paris', enabled: false, lastRun: null } } }));
  await page.route('**/api/library/tree', route => route.fulfill({ json: { revision: 'r1', tree: { schema: 'board.library-tree/1', axes: [], topics: [{ id: 'attention-heads', kind: 'topic', title: 'Attention heads', axis: 'core', parent: null, homeArtifactId: null, homeKind: null, aliases: [], learning: null }] }, aliases: {}, diagnostics: [] } }));
  await page.goto(`${bench.base}${path}`);
  await page.locator('.sidebar').waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1200);
  return page;
};
const palette = (page: Page) => page.locator('.palette');
const input = (page: Page) => page.locator('.palette input');
const items = (page: Page) => page.locator('.palette__item');
const type = async (page: Page, text: string) => { await page.keyboard.press('Meta+a'); await page.keyboard.press('Backspace'); await page.keyboard.type(text); };
const found = (page: Page, text: string, timeout = 4000) => items(page).filter({ hasText: text }).first().waitFor({ timeout }).then(() => true, () => false);
const click = async (page: Page, selector: string, nth = 0) => {
  const box = await page.locator(selector).nth(nth).boundingBox();
  if (!box) throw Error(`no box for ${selector}`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
};
const label_ = (page: Page, text: string) => page.evaluate(value => {
  const tag = document.createElement('div');
  tag.textContent = value;
  tag.style.cssText = 'position:fixed;top:6px;left:6px;z-index:99999;padding:3px 8px;background:#fff;color:#1d1b18;border:2px solid #1d1b18;font:600 14px system-ui;border-radius:4px';
  tag.id = 'shot-label';
  document.body.appendChild(tag);
}, text);
const shoot = async (page: Page, name: string) => {
  if (!shotDir) return;
  await label_(page, `${label} · ${name}`);
  await page.screenshot({ path: join(shotDir, `${name}.png`) });
  await page.evaluate(() => document.getElementById('shot-label')?.remove());
};

try {
  // Captures: the empty box and one query, light and dark at 1291, light at 390.
  if (shotDir) {
    for (const [theme, width, height] of [['light', 1291, 1133], ['dark', 1291, 1133], ['light', 390, 844]] as const) {
      const context = await browser.newContext({ colorScheme: theme });
      const page = await open(context, '/inbox', width, height);
      await page.goto(`${bench.base}/tickets`); await page.locator('.sidebar').waitFor(); await page.waitForTimeout(1400);
      await page.goto(`${bench.base}/`); await page.locator('.sidebar').waitFor(); await page.waitForTimeout(1200);
      await page.keyboard.press('Meta+k');
      await palette(page).waitFor();
      await page.waitForTimeout(900);
      await shoot(page, `empty-${theme}-${width}`);
      await page.keyboard.type('harness');
      await page.waitForTimeout(1500);
      await shoot(page, `query-${theme}-${width}`);
      // A word that only a page's text holds: the line shows, the word marked.
      await type(page, 'zeppelin');
      await page.waitForTimeout(2500);
      await shoot(page, `text-${theme}-${width}`);
      await context.close();
    }
  }
  if (captureOnly) { console.error('Captures written; checks skipped.'); } else {
    const context = await browser.newContext();
    // « Show private » is off for this part: private rows must not show.
    await context.addInitScript(() => { try { if (window === window.top && !sessionStorage.getItem('seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('seeded', '1'); } } catch { /* none */ } });
    const page = await open(context);

    // 1. ⌘K and ⌘P open it, focus is in the box, ⌘P never prints, Esc closes.
    await page.keyboard.press('Meta+k');
    check('⌘K opens the palette', await palette(page).waitFor({ timeout: 4000 }).then(() => true, () => false));
    check('the box has focus', await input(page).evaluate(el => el === document.activeElement));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    check('Esc closes it', await palette(page).count() === 0);
    await page.keyboard.press('Meta+p');
    check('⌘P opens the palette', await palette(page).waitFor({ timeout: 4000 }).then(() => true, () => false));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    // A cancelable ⌘P: the app must call preventDefault, or the browser prints.
    check('⌘P is prevented: no print dialog', await page.evaluate(() => { const event = new KeyboardEvent('keydown', { key: 'p', metaKey: true, cancelable: true, bubbles: true }); window.dispatchEvent(event); return event.defaultPrevented; }));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    // From inside a text field of the page (the sidebar has none: use a temporary field).
    await page.evaluate(() => { const field = document.createElement('textarea'); field.id = 'probe'; document.body.appendChild(field); field.focus(); });
    await page.keyboard.press('Meta+k');
    check('⌘K opens from inside a text field', await palette(page).waitFor({ timeout: 4000 }).then(() => true, () => false));
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.getElementById('probe')?.remove());
    await page.waitForTimeout(300);

    // 2. Recent: after visiting two pages.
    await page.goto(`${bench.base}/tickets`); await page.locator('.sidebar').waitFor(); await page.waitForTimeout(1500);
    await page.goto(`${bench.base}/inbox`); await page.locator('.sidebar').waitFor(); await page.waitForTimeout(1500);
    await page.goto(`${bench.base}/`); await page.locator('.sidebar').waitFor(); await page.waitForTimeout(1500);
    await page.keyboard.press('Meta+k');
    await palette(page).waitFor();
    const recent = page.locator('[role="group"][aria-label="Recent"] .palette__item');
    const recentTexts = await recent.allTextContents();
    check('Recent lists the two pages visited', recentTexts.length >= 2, recentTexts.join(' | '));
    check('Recent comes before Sections', await page.locator('.palette__group').first().textContent() === 'Recent');
    check('the main sections follow', await page.locator('[role="group"][aria-label="Sections"] .palette__item').count() >= 4);
    await page.keyboard.press('Escape');

    // 3. Ten known items by title, one by a word of its text, one with a typo.
    await page.keyboard.press('Meta+k'); await palette(page).waitFor();
    const byTitle: [string, string][] = [
      ['rollout plan', 'Rollout plan for staging'], ['sandbox sizing', 'Sandbox sizing review'], ['evaluation', 'Évaluation des agents'],
      ['retry budget', 'Fix the retry budget'], ['hinge', 'Document the hinge pattern'], ['weekly harness', 'Weekly harness thread'],
      ['atlas', 'Atlas migration'], ['synthetic slot', 'Which synthetic slot'], ['distributed', 'Distributed training basics'], ['attention heads', 'Attention heads'],
    ];
    for (const [query, title] of byTitle) {
      await type(page, query);
      check(`"${query}" finds "${title}"`, await found(page, title, 6000));
    }
    await type(page, 'zeppelin');
    const snippet = page.locator('.palette__item.has-snippet').first();
    check('a word of a page text finds the page, with its line', await snippet.waitFor({ timeout: 12_000 }).then(() => true, () => false) && /Sandbox sizing review/.test(await snippet.textContent() ?? ''));
    check('the matching word is highlighted in the line', (await snippet.locator('mark').allTextContents()).some(text => /zeppelin/i.test(text)));
    await type(page, 'evalution');
    check('one typo ("evalution") still finds "Évaluation des agents"', await found(page, 'Évaluation des agents'));
    await type(page, 'EVALUATION');
    check('accents and case are ignored', await found(page, 'Évaluation des agents'));

    // 4. Groups, "Show all N", Tab between groups, preview.
    await type(page, 'bulk page');
    await found(page, 'Bulk page');
    check('at most 5 results of a kind show', await items(page).filter({ hasText: /^Bulk page/ }).count() === 5);
    const more = page.locator('.palette__item.is-more');
    check('« Show all 7 » is offered', await more.first().textContent().then(text => /Show all 7/.test(text ?? ''), () => false));
    await click(page, '.palette__item.is-more');
    await page.waitForTimeout(300);
    check('the box keeps focus after a click on the list', await input(page).evaluate(el => el === document.activeElement));
    check('« Show all 7 » expands the group with the mouse', await items(page).filter({ hasText: /^Bulk page/ }).count() === 7);
    await type(page, 'harness');
    await found(page, 'Weekly harness thread');
    const groupOf = () => page.locator('.palette__item.is-active').getAttribute('data-group');
    await page.waitForTimeout(250);
    const groups = await page.locator('.palette__group').allTextContents();
    check('a query gives several groups', groups.length >= 2, groups.join(', '));
    const firstGroup = await groupOf();
    await page.keyboard.press('Tab');
    await page.waitForTimeout(250);
    const secondGroup = await groupOf();
    check('Tab moves to the next group', firstGroup !== secondGroup, `${firstGroup} -> ${secondGroup}`);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    check('↑ and ↓ move inside the list', await page.locator('.palette__item.is-active').count() === 1);
    check('the preview shows on a 1291 px window', await page.locator('.palette__preview').isVisible() && (await page.locator('.palette__preview-title').textContent() ?? '').length > 0);
    check('the preview names the kind', (await page.locator('.palette__preview-meta').textContent() ?? '').length > 0);

    // 5. Enter opens in place; ⌘Enter opens a new tab; Esc closes.
    await type(page, 'sandbox sizing');
    await found(page, 'Sandbox sizing review');
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/artifacts\/sandbox-sizing/, { timeout: 6000 }).then(() => check('Enter opens the page in place', true), () => check('Enter opens the page in place', false, page.url()));
    check('the palette closed after Enter', await palette(page).count() === 0);
    await page.keyboard.press('Meta+k'); await palette(page).waitFor();
    await type(page, 'rollout plan');
    await found(page, 'Rollout plan for staging');
    const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 6000 }), page.keyboard.press('Meta+Enter')]);
    check('⌘Enter opens a new tab', /\/artifacts\/rollout-plan/.test(tab.url()), tab.url());
    await tab.close();
    await page.keyboard.press('Meta+k'); await palette(page).waitFor();
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
    check('Esc closes it again', await palette(page).count() === 0);

    // 6. Private: masked until « Show private ».
    await page.keyboard.press('Meta+k'); await palette(page).waitFor();
    await type(page, "Zorbax");
    await page.waitForTimeout(800);
    check('a private ticket is masked by default', (await items(page).allTextContents()).join(' ').toLowerCase().includes("Zorbax") === false);
    await type(page, 'northwind');
    await page.waitForTimeout(800);
    check('a private project is masked by default', (await items(page).allTextContents()).join(' ').toLowerCase().includes('northwind') === false);
    await page.keyboard.press('Escape');
    await context.close();

    const shown = await browser.newContext();
    await shown.addInitScript(() => { try { localStorage.setItem('mb.showPrivate', '1'); } catch { /* none */ } });
    const revealed = await open(shown);
    await revealed.keyboard.press('Meta+k'); await palette(revealed).waitFor();
    await type(revealed, "Zorbax");
    check('with « Show private » the private ticket is found', await found(revealed, "Zorbax quarterly plan"));
    await type(revealed, 'northwind');
    check('with « Show private » the private project is found', await found(revealed, 'Hidden northwind project'));
    await shown.close();

    const observer = await browser.newContext();
    await observer.addInitScript(() => { try { localStorage.setItem('mb.showPrivate', '1'); } catch { /* none */ } });
    const viewer = await open(observer, '/?observer=1');
    await viewer.keyboard.press('Meta+k'); await palette(viewer).waitFor();
    await type(viewer, "Zorbax"); await viewer.waitForTimeout(900);
    check('observer: no private text in the palette', !/Zorbax/i.test((await items(viewer).allTextContents()).join(' ')));
    await type(viewer, 'northwind'); await viewer.waitForTimeout(900);
    check('observer: no private project in the palette', !/northwind/i.test((await items(viewer).allTextContents()).join(' ')));
    await type(viewer, 'rollout plan');
    check('observer: ordinary pages are searchable', await found(viewer, 'Rollout plan for staging'));
    await observer.close();

    // 6b. Recent never keeps a private title: visit a private project with « Show private », then hide it.
    const profile = await browser.newContext();
    await profile.addInitScript(() => { try { if (window === window.top && !sessionStorage.getItem('seed2')) { localStorage.setItem('mb.showPrivate', '1'); sessionStorage.setItem('seed2', '1'); } } catch { /* none */ } });
    const visitor = await open(profile, `/projects/${secret.slug}`);
    await visitor.waitForTimeout(1500);
    const stored = await visitor.evaluate(() => localStorage.getItem('mb.recentPlaces') ?? '');
    check('Recent stores paths, never a title', stored.includes(`/projects/${secret.slug}`) && !/"title"/.test(stored), stored.slice(0, 120));
    await visitor.evaluate(() => { localStorage.setItem('mb.showPrivate', '0'); localStorage.setItem('mb.recentPlaces', JSON.stringify([{ path: '/projects/old', title: 'Hidden northwind project', at: 1 }, ...JSON.parse(localStorage.getItem('mb.recentPlaces') ?? '[]')])); });
    await visitor.goto(`${bench.base}/`); await visitor.locator('.sidebar').waitFor(); await visitor.waitForTimeout(1200);
    await visitor.keyboard.press('Meta+k'); await palette(visitor).waitFor();
    check('Hide on: the empty box shows no title of the private project', !/northwind/i.test(await palette(visitor).textContent() ?? '') && !/"title"/.test(await visitor.evaluate(() => localStorage.getItem('mb.recentPlaces') ?? '')));
    await visitor.keyboard.press('Escape');
    // A ticket with a plain title and a private word in its body: with Hide on, its preview shows no body text.
    await visitor.keyboard.press('Meta+k'); await palette(visitor).waitFor();
    await type(visitor, 'quarterly sync');
    check('the ticket with a plain title is found', await found(visitor, 'Quarterly sync notes'));
    await visitor.waitForTimeout(400);
    check('Hide on: its preview shows no body text', !/Zorbax|pricing/i.test(await visitor.locator('.palette__preview').textContent() ?? ''));
    await visitor.keyboard.press('Escape');
    await visitor.goto(`${bench.base}/?observer=1`); await visitor.locator('.sidebar').waitFor(); await visitor.waitForTimeout(1200);
    await visitor.keyboard.press('Meta+k'); await palette(visitor).waitFor();
    check('observer in the same profile: the empty box shows no title of the private project', !/northwind/i.test(await palette(visitor).textContent() ?? ''));
    await type(visitor, 'quarterly sync'); await found(visitor, 'Quarterly sync notes'); await visitor.waitForTimeout(400);
    check('observer: the preview shows no private body text', !/Zorbax/i.test(await visitor.locator('.palette__preview').textContent() ?? ''));
    await profile.close();

    // 7. A phone: no horizontal scroll, no preview.
    const phoneContext = await browser.newContext();
    const phone = await open(phoneContext, '/', 390, 844);
    await phone.keyboard.press('Meta+k'); await palette(phone).waitFor();
    await type(phone, 'sandbox'); await found(phone, 'Sandbox sizing review');
    await phone.waitForTimeout(800);
    const overflow = await phone.evaluate(() => ({ page: document.documentElement.scrollWidth - innerWidth, palette: (() => { const el = document.querySelector('.palette') as HTMLElement; return el.scrollWidth - el.clientWidth; })() }));
    check('390 px: no horizontal scroll', overflow.page <= 0 && overflow.palette <= 0, JSON.stringify(overflow));
    check('390 px: no preview pane', !(await phone.locator('.palette__preview').isVisible()));
    await phoneContext.close();

    check('zero client errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  }
} finally { await browser.close(); await bench.stop(); }
if (failures.length) { console.error(`${failures.length} check(s) failed: ${failures.join('; ')}`); process.exit(1); }
console.error('Search checks passed.');
