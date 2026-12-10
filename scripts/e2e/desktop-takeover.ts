import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';

/*
 * #335: a message to a conversation that Claude Desktop holds is run by the Board itself, like T3 Code: the Board takes the
 * conversation over and streams the reply live. Desktop idle: its process ends first, then the turn runs here. Desktop
 * busy: "Finishing in Desktop…", then the Board takes over. Never two writers; no inbox line on the normal path.
 *
 * The engine is the Board's real Claude driver (Agent SDK) with a fake engine (scripts/chat-bench/fake-engine.mjs) that
 * streams tokens and writes the transcript. Desktop is a fake holder process with its presence file. Synthetic data only.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/desktop-takeover.ts --no-write -- --out <dir>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run desktop-takeover.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const { Bench } = await import('../chat-bench/server');
const { runClaudeChat } = await import('../../server/native-chat-drivers');
const engine = resolve(import.meta.dirname, '../chat-bench/fake-engine.mjs');
const engineLog = join(home, 'engine.log');
process.env.FAKE_ENGINE_LOG = engineLog;
process.env.FAKE_ENGINE_TOKEN_MS = '150';
process.env.FAKE_ENGINE_TOKENS = '12';

const bench = new Bench(home);
bench.rolesOn = true;
const dist = resolve(process.env.CHAT_BENCH_DIST ?? 'dist');
await bench.start(dist);
const alpha = bench.chat('alpha', 'Synthetic alpha', 6), beta = bench.chat('beta', 'Synthetic beta', 6), gamma = bench.chat('gamma', 'Synthetic gamma', 6);
const chats = {} as Record<'coach' | 'tutor', { id: string; nativeId: string; path: string }>;
for (const role of ['coach', 'tutor'] as const) {
  const directory = join(home, 'Regie/learning', role);
  mkdirSync(directory, { recursive: true });
  chats[role] = bench.chat(role, `Synthetic ${role}`, 4);
  writeFileSync(join(directory, '.session-id'), `${chats[role].nativeId}\n`);
  writeFileSync(join(directory, '.started'), '');
}
await bench.listen(dist);
(bench.service.personalAgents as any).options.autoPump = false;

// The Board's real driver, with the fake engine in place of `claude`. The real binary is never looked up.
const native = bench.service.nativeChat as any;
native.driver = (input: Parameters<typeof runClaudeChat>[0]) => runClaudeChat(input, engine);
// The Desktop inbox stays reachable: a normal send must still never use it.
const posted: { id: string; text: string }[] = [];
native.deps.desktopInbox = { held: async () => true, post: async (id: string, text: string) => { posted.push({ id, text }); return { ok: true }; } };

type EngineEvent = { at: number; pid: number; kind: string; id?: string; text?: string; writers?: number[]; reply?: string };
const events = (nativeId: string): EngineEvent[] => {
  let rows: EngineEvent[] = [];
  try { rows = readFileSync(engineLog, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch { return []; }
  const pids = new Set(rows.filter(row => row.kind === 'spawn' && row.id === nativeId).map(row => row.pid));
  return rows.filter(row => pids.has(row.pid));
};
const rows = (path: string) => readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, any>);
/** The row Claude Code writes for a message typed in its own composer: a plain user row, his words, nothing around them. */
const plainUserRow = (path: string, text: string) => rows(path).some(row => row.type === 'user' && row.message?.role === 'user' && row.message.content === text && !row.isMeta && !row.origin);

const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? resolve(process.argv[outAt + 1]) : null;
if (out) mkdirSync(out, { recursive: true });
const errors: string[] = [];
const timings: Record<string, number> = {};
let browser: Browser | undefined;
const shot = async (page: Page, name: string) => { if (out) await page.screenshot({ path: join(out, `${name}.png`) }); };

/** Types and sends; resolves with the ms from Enter to the first streamed token on screen. */
async function sendAndTimeFirstToken(page: Page, box: ReturnType<Page['locator']>, text: string, timeout = 15_000) {
  await box.fill(text);
  await page.evaluate(`(() => {
    window.__first = {};
    document.addEventListener('keydown', event => { if (event.key === 'Enter') window.__first.enter = performance.now(); }, { capture: true, once: true });
    const observer = new MutationObserver(() => {
      if (document.body.innerText.includes('token0')) { window.__first.token = performance.now(); observer.disconnect(); }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  })()`);
  await box.press('Enter');
  await page.waitForFunction('window.__first && window.__first.token', undefined, { timeout });
  const times = await page.evaluate('window.__first') as { enter: number; token: number };
  return Math.round(times.token - times.enter);
}

try {
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, locale: 'en-US' });
  await context.addInitScript(() => { if (window === window.top) localStorage.setItem('master-board.locale', 'en'); });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const box = page.locator('.nchat-composer .composer__input').first();

  // 1. Desktop holds alpha, idle. Send: the Board takes it over and streams the reply here, first token in under 2 s.
  const idle = await bench.holdInDesktop(alpha, 'idle');
  await page.goto(bench.url('alpha'));
  await box.waitFor({ timeout: 15_000 });
  await page.locator('[data-send-to-desktop]').waitFor({ timeout: 5000 });
  const firstAlpha = await sendAndTimeFirstToken(page, box, 'Hello alpha, from the Board');
  timings.idleFirstTokenMs = firstAlpha;
  assert.ok(firstAlpha < 2000, `first token ${firstAlpha} ms after Send (target < 2000)`);
  assert.ok(idle.ended(), 'Desktop\'s idle process ended before the turn');
  assert.match(idle.signals(), /^SIGINT 0/, 'it ended cleanly, as Desktop does');
  const alphaEvents = events(alpha.nativeId);
  assert.deepEqual(alphaEvents.find(row => row.kind === 'spawn')?.writers, [], 'no other writer alive when the engine started');
  assert.equal(alphaEvents.find(row => row.kind === 'user')?.text, 'Hello alpha, from the Board', 'the engine got his exact words');
  assert.equal(posted.length, 0, 'no inbox delivery on the normal path');
  await shot(page, '1-streaming-here');
  // Tool steps stream too, then the reply ends; the thread shows it with no history re-read step.
  await page.getByText(/token11 done\./).first().waitFor({ timeout: 8000 });
  const alphaTurn = (await native.snapshot(alpha.id)).turn;
  assert.ok(alphaTurn.activity.some((step: { title: string }) => step.title === 'Read: src/widgets/ledger.ts'), 'the tool step streamed into the turn');
  await page.locator('[data-work-turn]').first().waitFor({ timeout: 5000 });
  assert.ok(plainUserRow(alpha.path, 'Hello alpha, from the Board'), 'the transcript row is a normal user row with exactly his text');
  assert.equal(rows(alpha.path).filter(row => JSON.stringify(row).includes('La Régie ·')).length, 0, 'no Board header in the transcript');
  await page.locator('[data-running-here]', { hasText: 'Running here' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-running-here] [data-open-in-desktop]').count(), 1, 'Open in Desktop hands it back');
  assert.equal(await page.locator('[data-delivery]').count(), 0, 'never "Replying in Desktop…"');
  await shot(page, '2-running-here');

  // 2. Desktop holds beta and is busy: "Finishing in Desktop…", nothing runs, then the Board takes over once it is idle.
  const busy = await bench.holdInDesktop(beta, 'busy');
  await page.goto(bench.url('beta'));
  await box.waitFor({ timeout: 15_000 });
  await box.fill('Hello beta, after your turn');
  const sentBusy = Date.now();
  await box.press('Enter');
  const finishing = page.locator('[data-finishing-in-desktop]', { hasText: 'Finishing in Desktop' });
  await finishing.waitFor({ timeout: 6000 });
  assert.match(await finishing.innerText(), /waits until \d{1,2}:\d{2}/, 'the wait is bounded, and says until when');
  await shot(page, '3-finishing-in-desktop');
  await page.waitForTimeout(2500);
  assert.ok(!busy.ended() && !busy.signals(), 'a running Desktop turn is never cut');
  assert.equal(events(beta.nativeId).length, 0, 'no engine starts while Desktop writes: one writer');
  busy.presence('idle');
  const idleAt = Date.now();
  await page.getByText('token0').first().waitFor({ timeout: 8000 });
  timings.busyTakeoverAfterIdleMs = Date.now() - idleAt;
  timings.busyTotalMs = Date.now() - sentBusy;
  assert.ok(busy.ended(), 'Desktop\'s process ended once idle');
  assert.deepEqual(events(beta.nativeId).find(row => row.kind === 'spawn')?.writers, [], 'one writer after the take-over too');
  await page.getByText(/token11 done\./).first().waitFor({ timeout: 8000 });
  assert.ok(plainUserRow(beta.path, 'Hello beta, after your turn'));
  assert.equal(posted.length, 0, 'still no inbox delivery');
  await shot(page, '4-taken-over');

  // 3. "Send to Desktop" stays as the explicit choice: the inbox takes it, Desktop keeps its chat, nothing runs here.
  const kept = await bench.holdInDesktop(gamma, 'idle');
  await page.goto(bench.url('gamma'));
  await box.waitFor({ timeout: 15_000 });
  await box.fill('For the Desktop chat only');
  await page.locator('[data-send-to-desktop]').click();
  await page.locator('[data-delivery]', { hasText: 'Delivered to Desktop' }).waitFor({ timeout: 5000 });
  assert.equal(posted.length, 1); assert.match(posted[0].text, /\nFor the Desktop chat only$/);
  await page.waitForTimeout(500);
  assert.ok(!kept.ended(), 'Desktop keeps its chat'); assert.equal(events(gamma.nativeId).length, 0, 'no engine for an explicit Desktop send');
  await shot(page, '5-send-to-desktop');

  // 4. The Companion panel: the Coach is open in Desktop and idle; the panel streams the Board's own turn too.
  const coachHeld = await bench.holdInDesktop(chats.coach as any, 'idle');
  const panelPage = await context.newPage();
  panelPage.on('pageerror', error => errors.push(error.message));
  await panelPage.addInitScript(() => {
    if (window !== window.top) return;
    localStorage.setItem('master-board:companion', JSON.stringify({ open: true }));
    localStorage.setItem('mb.assistant.recipient', 'role:coach');
  });
  await panelPage.goto(`${bench.base}/`);
  const panel = panelPage.locator('#companion');
  const panelBox = panel.locator('textarea[data-role-compose="coach"]');
  await panelBox.waitFor({ timeout: 15_000 });
  const firstCoach = await sendAndTimeFirstToken(panelPage, panelBox, 'Hello Coach from the panel');
  timings.companionFirstTokenMs = firstCoach;
  assert.ok(firstCoach < 2000, `Companion first token ${firstCoach} ms (target < 2000)`);
  assert.ok(coachHeld.ended());
  await panel.getByText(/token11 done\./).first().waitFor({ timeout: 8000 });
  assert.ok(plainUserRow(chats.coach.path, 'Hello Coach from the panel'));
  assert.equal(posted.length, 1, 'the panel never used the inbox');
  assert.equal(await panel.locator('[data-delivery]').count(), 0);
  await shot(panelPage, '6-companion');

  assert.deepEqual(errors, [], 'no page error');
  console.log(JSON.stringify({ scenario: 'desktop-takeover', ...timings, passed: true }));
  await context.close();
} finally {
  await browser?.close();
  await bench.service.personalAgents.shutdown();
  await bench.stop();
}
