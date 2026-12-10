import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, type Page } from 'playwright-core';
import type { AgentsTeam, TeamNode } from '../../shared/agents-team';

/*
 * The agent page as a fixed app shell: the page never scrolls, a wheel over the thread scrolls only the thread, the
 * composer stays on screen, the rail shows direct helpers only, and the markdown sample renders every element.
 * Synthetic bench only: temporary HOME, no native model, no real Board data.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/agent-thread.ts --no-write -- --out <dir>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat bench launcher.');
const { Bench } = await import('../chat-bench/server');
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? resolve(process.argv[outAt + 1]) : null;
if (out) mkdirSync(out, { recursive: true });

const bench = new Bench(home);
await bench.start(resolve(process.env.CHAT_BENCH_DIST!));
const lead = bench.chat('lead', 'Lead agent', 3000, 1);

const MARKDOWN = [
  '## Plan for the ledger', '',
  'The ledger keeps **one total** per day. Read [the guide](https://example.com/guide) first.', '',
  '### Steps', '',
  '1. Read `rows.amount` for each row.', '2. Add the values.', '3. Write the total.', '',
  '- A bullet with `inline code`', '- Another bullet', '',
  '> A quoted remark from the review.', '',
  '| Day | Rows | Total |', '| --- | ---: | ---: |', '| Monday | 12 | 340 |', '| Tuesday | 9 | 210 |', '',
  '```ts', 'export const total = (rows: { amount: number }[]) => rows.reduce((sum, row) => sum + row.amount, 0);', '```', '',
  'MARKDOWN-SAMPLE-END',
].join('\n');
appendFileSync(lead.path, `${JSON.stringify({ uuid: randomUUID(), sessionId: lead.nativeId, timestamp: new Date().toISOString(), cwd: lead.directory, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: MARKDOWN }] } })}\n`);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

// A main agent with 200 helpers: 40 direct (10 working), each with 4 of its own (level 3).
const now = new Date().toISOString();
const presence = (state: TeamNode['presence']['state']) => ({ state, evidence: null, observedAt: now, since: now, location: null, detail: null });
const node = (sessionId: string, name: string, parentId: string | null, state: TeamNode['presence']['state'], depth: number): TeamNode => ({
  sessionId, name, task: `Task of ${name}`, mainId: null, parentId, ownerId: parentId ? lead.id : null, depth, createdAt: now, presence: presence(state),
  appearance: { colour: 'oat', accessory: 'none' }, cardIds: [], familyCardIds: [], taskOnly: false, background: false,
});
const nodes: TeamNode[] = [node(lead.id, 'Lead agent', null, 'working', 1)];
for (let i = 0; i < 40; i += 1) {
  const id = `claude:helper-${i}`;
  nodes.push(node(id, `Direct helper ${i}`, lead.id, i < 10 ? 'working' : 'ready', 2));
  for (let j = 0; j < 4; j += 1) nodes.push(node(`claude:helper-${i}-${j}`, `Deep helper ${i}.${j}`, id, 'ready', 3));
}
assert.equal(nodes.length - 1, 200);
const team: AgentsTeam = { observedAt: now, directory: { version: 1, entries: [] }, family: 'tiles', nodes, warnings: [] };

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
const errors: string[] = [];
const results: string[] = [];
const until = async (check: () => Promise<boolean>, label: string, ms = 15000) => { const end = Date.now() + ms; while (!await check()) { if (Date.now() > end) throw Error(`Timed out: ${label}`); await new Promise(done => setTimeout(done, 50)); } };

async function open(width: number, height: number, theme: 'light' | 'dark') {
  bench.resetDisplay({ 'master-board.theme': theme });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: 'reduce' });
  await context.addInitScript('globalThis.__name = value => value;');
  await context.addInitScript(value => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', value); }, theme);
  await context.route(/\/api\/agents\/team(?:\?|$)/, route => route.fulfill({ json: team }));
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(bench.url('lead'));
  await page.locator('.agent-workspace .transcript__item').first().waitFor({ timeout: 20000 });
  await until(() => page.locator('text=MARKDOWN-SAMPLE-END').isVisible(), 'latest message visible');
  return { context, page };
}

const metrics = (page: Page) => page.evaluate(() => {
  const view = document.querySelector<HTMLElement>('.view.agents-page')!, reader = document.querySelector<HTMLElement>('.agent-workspace .convo__scroll.reader')!;
  const rail = document.querySelector<HTMLElement>('.agents-team-rail'), foot = document.querySelector<HTMLElement>('.agent-workspace .convo__foot')!.getBoundingClientRect();
  return {
    doc: document.scrollingElement!.scrollHeight, viewport: innerHeight, viewScroll: view.scrollHeight - view.clientHeight, viewTop: view.scrollTop,
    readerTop: reader.scrollTop, readerRoom: reader.scrollHeight - reader.clientHeight, readerBottom: reader.scrollHeight - reader.scrollTop - reader.clientHeight,
    railTop: rail?.scrollTop ?? 0, footTop: foot.top, footBottom: foot.bottom, rows: document.querySelectorAll('.agent-workspace .transcript__item').length,
  };
});

try {
  // ── Desktop, light: the shell, the wheel, the rail, the markdown ──
  {
    const { context, page } = await open(1440, 900, 'light');
    let m = await metrics(page);
    assert.equal(m.doc, m.viewport, 'document height equals the viewport');
    assert.ok(m.viewScroll <= 1, `the agent page does not scroll (${m.viewScroll})`);
    assert.ok(m.readerRoom > 1000, 'the thread has its own scroll room');
    assert.ok(m.readerBottom <= 4, 'the thread opens at the latest message');
    assert.ok(m.footTop >= 0 && m.footBottom <= m.viewport, 'the composer is on screen');
    assert.ok(m.rows < 80, `long thread is windowed (${m.rows} rows in the page)`);
    results.push(`1440 open: doc ${m.doc} = viewport ${m.viewport}; thread room ${m.readerRoom}px; ${m.rows} rows rendered`);

    // Markdown sample: every element.
    const sample = page.locator('.msg', { hasText: 'MARKDOWN-SAMPLE-END' });
    for (const [selector, label] of [['.md-h2', 'heading 2'], ['.md-h3', 'heading 3'], ['ol.md-list', 'ordered list'], ['ul.md-list', 'bullet list'], ['.md-table table', 'table'], ['.md-pre pre', 'code block'], ['.md-code', 'inline code'], ['a.md-link, a[href^="https://example.com"]', 'link'], ['.md-quote', 'quote']] as const)
      assert.ok(await sample.locator(selector).count() > 0, `markdown renders ${label}`);
    assert.equal((await sample.locator('.md-pre__bar span').first().innerText()).trim(), 'ts', 'code block shows its language');
    assert.equal(await sample.locator('.md-pre__bar button').count(), 1, 'code block has a copy button');
    const measure = await sample.locator('.md--chat').evaluate(element => element.getBoundingClientRect().width / parseFloat(getComputedStyle(element).fontSize));
    assert.ok(measure <= 46, `reading measure stays near 72ch (${measure.toFixed(1)}em)`);
    results.push('markdown: h2, h3, ol, ul, table, code block (ts + copy), inline code, link, quote');

    // Wheel over the thread scrolls only the thread.
    const box = (await page.locator('.agent-workspace .convo__scroll.reader').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const before = await metrics(page);
    for (let i = 0; i < 6; i += 1) { await page.mouse.wheel(0, -500); await page.waitForTimeout(60); }
    await page.waitForTimeout(300);
    m = await metrics(page);
    assert.ok(m.readerTop < before.readerTop - 1000, `the wheel scrolled the thread (${before.readerTop} → ${m.readerTop})`);
    assert.equal(m.viewTop, 0, 'the page stayed still');
    assert.equal(m.railTop, before.railTop, 'the rail stayed still');
    assert.ok(m.footTop >= 0 && m.footBottom <= m.viewport, 'the composer stayed on screen');
    results.push(`wheel: thread ${before.readerTop} → ${m.readerTop}; page top ${m.viewTop}; composer at ${Math.round(m.footTop)}–${Math.round(m.footBottom)} of ${m.viewport}`);
    // Jump to latest.
    const pill = page.locator('.reader__pill');
    await pill.waitFor();
    await pill.click();
    await until(async () => (await metrics(page)).readerBottom <= 4, 'jump to latest reaches the bottom');
    results.push('jump to latest: back at the bottom');
    // Wheel down past the end: the page still does not move.
    for (let i = 0; i < 4; i += 1) await page.mouse.wheel(0, 800);
    await page.waitForTimeout(200);
    assert.equal((await metrics(page)).viewTop, 0, 'wheel past the end leaves the page still');

    // Rail: direct helpers only, active first, deeper levels folded.
    const rail = page.locator('.agents-team-rail');
    assert.equal(await rail.locator('.rail-row[data-depth="direct"]').count(), 10, 'only the 10 active direct helpers show');
    assert.equal(await rail.locator('.rail-row[data-depth="deep"]').count(), 0, 'level 3 is hidden by default');
    assert.match(await rail.locator('.rail-helpers__title').innerText(), /Their team\s*40/);
    assert.match(await rail.locator('.rail-fold__toggle').innerText(), /Earlier\s*30/);
    const railFits = await rail.evaluate(element => element.getBoundingClientRect().bottom <= innerHeight + 1);
    assert.ok(railFits, 'the rail never makes the page longer');
    await rail.locator('.rail-row__sub').first().click();
    assert.equal(await rail.locator('.rail-row[data-depth="deep"]').count(), 4, 'a parent opens its 4 sub-helpers');
    await rail.locator('.rail-row__sub').first().click();
    await rail.locator('.rail-fold__toggle').click();
    assert.equal(await rail.locator('.rail-row[data-depth="direct"]').count(), 40, 'earlier helpers open on demand');
    await rail.locator('.rail-fold__toggle').click();
    // Wheel over the rail scrolls only the rail.
    await page.locator('.rail-fold__toggle').hover();
    const threadBefore = (await metrics(page)).readerTop;
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(200);
    m = await metrics(page);
    assert.equal(m.viewTop, 0, 'wheel over the rail leaves the page still');
    assert.equal(m.readerTop, threadBefore, 'wheel over the rail leaves the thread still');
    results.push('rail: 200 helpers → 10 active direct rows, 0 level-3 rows, "Earlier 30" folded');

    // Collapsible rail.
    await page.getByRole('button', { name: 'Hide the team' }).click();
    assert.ok((await rail.evaluate(element => element.getBoundingClientRect().width)) < 80, 'the rail folds to a strip');
    await page.getByRole('button', { name: 'Show the team' }).click();

    await page.locator('.agent-workspace .reader__pill').waitFor({ state: 'detached' }).catch(() => undefined);
    if (out) await page.screenshot({ path: join(out, 'after-1440-light.png') });
    await context.close();
  }
  // ── Desktop, dark ──
  {
    const { context, page } = await open(1440, 900, 'dark');
    const m = await metrics(page);
    assert.equal(m.doc, m.viewport);
    assert.ok(m.viewScroll <= 1);
    if (out) await page.screenshot({ path: join(out, 'after-1440-dark.png') });
    await context.close();
  }
  // ── Phone ──
  {
    const { context, page } = await open(390, 844, 'light');
    let m = await metrics(page);
    assert.ok(m.viewScroll <= 1, `phone page does not scroll (${m.viewScroll})`);
    assert.ok(m.footTop >= 0 && m.footBottom <= m.viewport, 'phone composer on screen');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'no sideways overflow');
    await page.mouse.move(195, 500);
    const before = m.readerTop;
    for (let i = 0; i < 4; i += 1) await page.mouse.wheel(0, -500);
    await page.waitForTimeout(300);
    m = await metrics(page);
    assert.ok(m.readerTop < before - 500 && m.viewTop === 0, 'phone wheel scrolls only the thread');
    await page.getByRole('button', { name: 'Team', exact: true }).click();
    const sheet = page.locator('.team-phone-sheet');
    await sheet.waitFor();
    assert.equal(await sheet.locator('.rail-row[data-depth="direct"]').count(), 10, 'phone sheet shows the same direct helpers');
    if (out) await page.screenshot({ path: join(out, 'after-390-team-sheet.png') });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /latest|new message/i }).first().click().catch(() => undefined);
    await page.waitForTimeout(300);
    if (out) await page.screenshot({ path: join(out, 'after-390-light.png') });
    results.push(`390: page still, composer on screen, team sheet with 10 rows`);
    await context.close();
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log(results.map(line => `ok  ${line}`).join('\n'));
} finally {
  await browser.close();
}
process.exit(0);
