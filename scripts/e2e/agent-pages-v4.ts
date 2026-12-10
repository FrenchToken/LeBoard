import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { AgentSession } from '../../shared/contracts';

/*
 * Agent pages v4 (#220): one agent bar, one rail row grammar, the shared message anatomy, composer states and the
 * watch bar. Synthetic bench only: temporary HOME, the fake native engine, neutral sample text, real pointer.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/agent-pages-v4.ts --no-write -- --out <dir>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat bench launcher.');
const { Bench } = await import('../chat-bench/server');
const { demoSnapshot } = await import('../../server/demo');
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? resolve(process.argv[outAt + 1]) : null;
if (out) mkdirSync(out, { recursive: true });
const dist = resolve(process.env.CHAT_BENCH_DIST!);

const bench = new Bench(home);
await bench.start(dist);
const chats = ['Coach', 'Tutor', 'Builder', 'Scout'].map((title, i) => bench.chat(`crew-${i}`, title, i === 0 ? 6 : 4, i === 0 ? 2 : 0));
const coach = chats[0];
const SAMPLE = 'Yes, it can. The worker marks a job as running only after it starts the task. In that short window a second worker can claim the same row, and the job runs twice. The fix is to claim the row in one atomic update, so the worker owns the job before it starts.';
appendFileSync(coach.path, `${JSON.stringify({ uuid: randomUUID(), sessionId: coach.nativeId, timestamp: new Date().toISOString(), cwd: coach.directory, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: SAMPLE }] } })}\n`);
await bench.listen(dist);

await bench.service.snapshot();
const snapshot = demoSnapshot(), observed = new Date().toISOString(), base = snapshot.sessions[0];
snapshot.demo = false; snapshot.threads = []; snapshot.tickets = []; snapshot.inputRequests = []; snapshot.warnings = []; snapshot.stale = false;
snapshot.project = { title: 'Synthetic board', url: null, repository: 'sample/board' };
snapshot.sessions = chats.map((chat, i): AgentSession => ({ ...base, id: chat.id, nativeId: chat.nativeId, provider: 'claude', source: 'claude', title: chat.title, nativeName: chat.title, nativeTitle: chat.title,
  state: 'unknown', observation: 'history', directory: chat.directory, branch: null, threadIds: [], nativeSignal: null, observedAt: observed, lastActivityAt: observed,
  capabilities: { send: false, attach: false, resume: true, switchProvider: false },
  ...(i === 3 ? { spawnedBy: { parentSessionId: chats[0].id, parentNativeId: chats[0].nativeId, childRef: chat.nativeId, address: 'conversation', relation: 'spawn', source: 'Claude Agent tool_use and child sidecar' } } : {}),
}));
(bench.service.mainAgents as any).roles = () => [];
for (const [i, chat] of chats.slice(0, 3).entries()) {
  const added = bench.service.mainAgents.add({ requestId: randomUUID(), sessionId: chat.id, label: chat.title }, snapshot.sessions[i]);
  bench.service.mainAgents.appearance(added.entries.at(-1)!.id, { requestId: randomUUID(), expectedVersion: added.version, label: chat.title, colour: (['rose', 'blue', 'oat'] as const)[i], accessory: (['whistle', 'book', 'headset'] as const)[i] });
}
bench.service.workspaceView.get = async () => snapshot;
const coachEntry = (await bench.service.mainAgents.snapshot()).entries.find(entry => entry.sessionId === coach.id)!;

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
const errors: string[] = [], passed: string[] = [];
const until = async (check: () => Promise<boolean>, label: string, ms = 15000) => { const end = Date.now() + ms; while (!await check()) { if (Date.now() > end) throw Error(`Timed out: ${label}`); await new Promise(done => setTimeout(done, 40)); } };
const coachUrl = () => `${bench.base}/main-agents/${encodeURIComponent(coachEntry.id)}`;
const shot = async (page: Page, name: string) => { if (out) await page.screenshot({ path: join(out, `${name}.png`) }); };

async function open(width: number, theme: 'light' | 'dark', url = coachUrl()) {
  bench.resetDisplay({ 'master-board.theme': theme });
  const context = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 900 }, colorScheme: theme, reducedMotion: 'reduce' });
  await context.addInitScript('globalThis.__name = value => value;');
  await context.addInitScript(value => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', value); }, theme);
  await context.route(/\/api\/workspace(?:\?|$)/, route => route.fulfill({ json: snapshot }));
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.locator('.agent-bar').waitFor({ timeout: 20000 });
  return { context, page };
}

try {
  // ── Header: one bar, its height, the Agents nav item, tabs by keyboard and in the URL ──
  {
    const { context, page } = await open(1440, 'light');
    await page.locator('.agent-bar__name', { hasText: 'Coach' }).waitFor();
    await page.locator('.nchat-composer textarea').waitFor({ timeout: 20000 });
    const chrome = await page.evaluate(() => {
      const main = document.querySelector('main.main')!.getBoundingClientRect(), bar = document.querySelector('.agent-bar')!.getBoundingClientRect();
      return { chrome: Math.round(bar.bottom - main.top), bar: Math.round(bar.height), heads: document.querySelectorAll('.agent-workspace header.agent-bar').length };
    });
    assert.ok(chrome.chrome <= 120, `chrome above the thread is ${chrome.chrome} px`);
    assert.equal(chrome.heads, 1);
    // In the bench Agents sits under More: open it first.
    if (!await page.locator('.sidebar a.nav__item', { hasText: /^\s*Agents\s*$/ }).count()) await page.locator('.sidebar .nav__more').first().click();
    const current = await page.locator('a.nav__item[aria-current="page"]').allInnerTexts();
    assert.ok(current.some(text => /^\s*Agents\s*$/.test(text)), `Agents stays selected on /main-agents/…: ${JSON.stringify(current)} ${await page.locator('.sidebar a.nav__item').allInnerTexts()}`);
    passed.push(`header: one bar of ${chrome.bar} px, ${chrome.chrome} px of chrome at 1440, Agents selected`);

    const conversation = page.getByRole('tab', { name: 'Conversation' }), exchanges = page.getByRole('tab', { name: 'Exchanges' });
    const panel = await conversation.getAttribute('aria-controls');
    assert.ok(panel && await page.locator(`#${panel.replace(/:/g, '\\:')}[role="tabpanel"]`).count() === 1, 'aria-controls names the panel');
    await conversation.focus(); await page.keyboard.press('ArrowRight');
    await until(async () => await exchanges.getAttribute('aria-selected') === 'true', 'ArrowRight selects Exchanges');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Exchanges');
    assert.equal(new URL(page.url()).searchParams.get('tab'), 'exchanges');
    await page.reload(); await page.locator('.agent-bar').waitFor();
    await until(async () => await page.getByRole('tab', { name: 'Exchanges' }).getAttribute('aria-selected') === 'true', 'a reload keeps Exchanges');
    await page.getByRole('tab', { name: 'Exchanges' }).focus(); await page.keyboard.press('ArrowLeft');
    await until(async () => await page.getByRole('tab', { name: 'Conversation' }).getAttribute('aria-selected') === 'true', 'ArrowLeft back');
    assert.equal(new URL(page.url()).searchParams.get('tab'), null);
    passed.push('tabs: arrow keys move focus and selection, aria-controls, the open tab is in the URL and survives a reload');

    // ── Message: the agent's name and time, never the provider; tool rows with a badge ──
    await page.locator('.tmsg--agent .tmsg__who', { hasText: 'Coach' }).first().waitFor({ timeout: 15000 });
    assert.equal(await page.locator('.tmsg--agent .tmsg__who', { hasText: /^Claude/ }).count(), 0, 'no provider as author');
    const time = page.locator('.tmsg--agent time.tmsg__time').last();
    assert.match(await time.innerText(), /^\d{1,2}:\d{2}/);
    assert.equal(await time.evaluate(node => getComputedStyle(node).fontVariantNumeric), 'tabular-nums');
    assert.ok(await page.locator('.tmsg--mine time.tmsg__time').count() > 0, 'your messages carry a time');
    assert.ok(await page.locator('.ract-run .tbadge[data-tool-state="ok"]').count() > 0, 'a tool run shows Done');
    const measure = await page.locator('.tmsg--agent .tmsg__body').last().evaluate(node => { const style = getComputedStyle(node); return { width: node.getBoundingClientRect().width, size: parseFloat(style.fontSize) }; });
    assert.ok(measure.width <= measure.size * 0.62 * 72 + 2 || measure.width <= 72 * 9, `body measure ${measure.width} px`);
    assert.equal(await page.locator('textarea[placeholder="Message Coach…"]').count(), 1, 'placeholder names the agent with "…"');
    passed.push('message: author Coach, tabular time on agent and own messages, tool badge Done, ≤ 72ch, "…" placeholder');

    // ── Composer: idle, ready, sending/streaming with Stop; nothing floats over it ──
    const form = page.locator('.nchat-composer');
    assert.equal(await form.getAttribute('data-composer-state'), 'idle');
    const box = page.locator('.nchat-composer textarea');
    // Typing moves nothing but the text: the bar, the composer's bottom and the window stay still.
    const frame = () => page.evaluate(() => ({ bar: JSON.stringify(document.querySelector('.agent-bar')!.getBoundingClientRect()), bottom: Math.round(document.querySelector('.nchat-composer')!.getBoundingClientRect().bottom), y: scrollY }));
    await box.click(); const still = await frame();
    await page.keyboard.type('Neutral sample text for the typing check.');
    assert.deepEqual(await frame(), still, 'typing 40 characters moves nothing');
    await box.fill('');
    await box.click(); await page.keyboard.type('Can a failed job run twice?');
    assert.equal(await form.getAttribute('data-composer-state'), 'ready');
    const started = bench.nextTurn();
    await page.keyboard.press('Enter');
    const turn = await started;
    turn.tool('running', 'Read queue/worker.py'); turn.stream(60);
    await until(async () => await form.getAttribute('data-composer-state') === 'streaming', 'streaming state');
    await page.locator('.nchat-reply .tmsg__who', { hasText: 'Coach' }).waitFor();
    await page.locator('.nchat-reply .tbadge[data-tool-state="running"]').first().waitFor({ timeout: 8000 }).catch(() => undefined);
    const stop = page.locator('button[data-primary-action="stop"]');
    await stop.waitFor();
    const covered = await page.evaluate(() => {
      const composer = document.querySelector('.nchat-composer')!.getBoundingClientRect();
      return [...document.querySelectorAll<HTMLElement>('.cbubble, .chat-dock__chips')].filter(node => { const r = node.getBoundingClientRect(); return r.width && r.left < composer.right && r.right > composer.left && r.top < composer.bottom && r.bottom > composer.top; }).length;
    });
    assert.equal(covered, 0, 'no fixed button covers the composer');
    assert.equal(await page.locator('.agents-header [data-assistant-launcher]').count(), 1, 'the assistant launcher sits in the top row');
    await shot(page, 'composer-streaming-1440-light');
    // While streaming, typing keeps Stop one click away.
    await box.click(); await page.keyboard.type('One more thing');
    await page.locator('button[data-composer-stop]').waitFor();
    await box.fill('');
    await stop.click();
    await until(async () => turn.aborted, 'Stop ends the turn');
    await until(async () => ['idle', 'ready'].includes(await form.getAttribute('data-composer-state') ?? ''), 'idle after stop');
    passed.push('composer: typing 40 characters moves nothing; idle → ready → streaming with Stop → stopped; Stop beside a new draft; no fixed button over it');
    await context.close();
  }

  // ── Watch bar → Step in ──
  {
    const { context, page } = await open(1440, 'light', bench.url('crew-3'));
    const bar = page.locator('.watch-bar[data-watch="watch"]');
    await bar.waitFor();
    assert.match(await bar.innerText(), /Watching · read only/);
    assert.equal(await page.locator('.convo__foot p.readonly').count(), 0, 'no disabled "Read only." field');
    await shot(page, 'watch-1440-light');
    await page.getByRole('button', { name: 'Step in', exact: true }).click();
    await page.locator('.team-workspace textarea:enabled').waitFor();
    await page.locator('[data-watch="stepped-in"]').waitFor();
    passed.push('watch: a quiet bar with Step in; Step in opens the composer');
    await context.close();
  }

  // ── Captures per part ──
  for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [900, 'light'], [390, 'light']] as const) {
    const { context, page } = await open(width, theme);
    await page.locator('.nchat-composer textarea').waitFor({ timeout: 20000 });
    await page.locator('.tmsg--agent').first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `${width}: no sideways scroll`);
    // The agent bar never hides the name or cuts a control, whatever the pane's width.
    const bar = await page.evaluate(() => ({ name: document.querySelector('.agent-bar__name')!.getBoundingClientRect().width,
      cut: [...document.querySelectorAll<HTMLElement>('.agent-bar button, .agent-bar a')].filter(el => { const r = el.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.right > document.querySelector('.agent-bar')!.getBoundingClientRect().right + 1); }).length }));
    assert.ok(bar.name >= 40, `${width}: the name shows (${bar.name} px)`);
    assert.equal(bar.cut, 0, `${width}: no control cut off in the agent bar`);
    if (width === 390) {
      const chrome = await page.evaluate(() => Math.round(document.querySelector('.agent-bar')!.getBoundingClientRect().bottom - document.querySelector('main.main')!.getBoundingClientRect().top));
      assert.ok(chrome <= 150, `phone chrome ${chrome} px`);
      assert.equal(await page.locator('.agents-header').count(), 0, 'the phone drops the page header');
      assert.ok(await page.locator('.agent-bar__back').isVisible(), 'the phone has a back chevron');
    }
    for (const part of ['header', 'rail', 'message', 'composer']) await shot(page, `${part}-${width}-${theme}`);
    await context.close();
    const watch = await open(width, theme, bench.url('crew-3'));
    await watch.page.locator('.watch-bar').waitFor();
    await shot(watch.page, `watch-${width}-${theme}`);
    await watch.context.close();
  }
  passed.push('captures and agent bar fit: 1440 light, 1440 dark, 900 light, 390 light');

  assert.deepEqual(errors, []);
  for (const line of passed) console.log(`ok  ${line}`);
} finally {
  await browser.close();
  await bench.stop();
}
