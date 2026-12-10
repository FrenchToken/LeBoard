import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, request } from 'playwright-core';
import type { AgentSession, WorkspaceSnapshot } from '../../shared/contracts';
import type { TodaySnapshot } from '../../shared/today';

// Only synthetic questions and metadata. The guard owns HOME, data, server and browser.
// Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/today-question-privacy.ts --no-write
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use scripts/chat-bench/run.ts.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const publicWorker = bench.chat('pump', 'Synthetic pump', 2);
const candidate = bench.chat('scenario', 'Synthetic scenario', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const publicText = 'Keep the synthetic pump enabled?';
const candidateText = 'Allow 43 units and 12 percent?';
function ask(worker: typeof candidate, text: string) {
  return bench.service.attention.ask({ sessionId: worker.id, parent: worker.nativeId, toolUseId: randomUUID(), attribution: 'confirmed-transcript' }, {
    requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: text, ask: text,
      accepts: { text: true }, options: [{ id: 'yes', label: 'Allow' }, { id: 'no', label: 'Wait' }] },
  });
}
const publicQuestion = ask(publicWorker, publicText), candidateQuestion = ask(candidate, candidateText);
const client = await request.newContext({ baseURL: bench.base });
const workspace = await (await client.get('/api/workspace')).json() as WorkspaceSnapshot;
const today = await (await client.get('/api/today')).json() as TodaySnapshot;
const session: AgentSession = { id: candidate.id, nativeId: candidate.nativeId, bridgeId: null, provider: 'claude',
  title: 'Synthetic scenario', state: 'unknown', observation: 'history', observedAt: today.generatedAt, lastActivityAt: null,
  directory: join(home, 'synthetic-project'), branch: null, source: 'claude', controllable: false, controlReason: null,
  capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [] };
workspace.sessions = [...workspace.sessions.filter(row => row.id !== candidate.id), session];
const item = (id: string) => today.now.items.find(row => row.request.id === id)!;
assert.ok(item(publicQuestion.id) && item(candidateQuestion.id), 'both fixture questions are in Today');
// Pin their order and keep catalogue privacy false: only the browser's session gate can mask metadata cases.
today.now = { ...today.now, more: 0, items: [item(publicQuestion.id), { ...item(candidateQuestion.id), private: false }] };
today.visitThrough = null;
const cases: { name: string; patch: Partial<AgentSession>; private: boolean; flag?: boolean }[] = [
  { name: 'session-name', patch: { title: "Synthetic zephyr session" }, private: true },
  { name: 'native-name', patch: { nativeName: "Synthetic zephyr native name" }, private: true },
  { name: 'native-title', patch: { nativeTitle: "Synthetic zephyr native title" }, private: true },
  { name: 'registration-name', patch: { registration: { name: "Synthetic zephyr registration", registeredAt: today.generatedAt } }, private: true },
  { name: 'directory', patch: { directory: join(home, "synthetic-zephyr") }, private: true },
  { name: 'project', patch: { project: { id: 'synthetic', name: "Synthetic zephyr project", root: null, source: 'cwd' } }, private: true },
  { name: 'catalogue-flag', patch: {}, private: true, flag: true },
  { name: 'public-control', patch: {}, private: false },
];
const out = resolve('output/playwright/today-question-privacy'); mkdirSync(out, { recursive: true });
const errors: string[] = [];
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  for (const width of [1440, 390]) for (const mode of ['masked', 'revealed', 'observer'] as const) for (const scenario of cases) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
    // Observers must ignore the same stored reveal that works for a normal user.
    await context.addInitScript(mode => { if (window !== window.top) return; localStorage.setItem('mb.showPrivate', mode === 'masked' ? '0' : '1'); }, mode); // #478: 'masked' is his stored Hide
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.route(/\/api\/workspace(?:\?|$)/, route => route.fulfill({ json: { ...workspace, unchanged: [],
      sessions: workspace.sessions.map(session => session.id === candidate.id ? { ...session, ...scenario.patch } : session) } }));
    await page.route('**/api/today', route => route.fulfill({ json: { ...today, now: { ...today.now,
      items: today.now.items.map(row => row.request.id === candidateQuestion.id ? { ...row, private: scenario.flag ?? false } : row) } } }));
    await page.goto(`${bench.base}/${mode === 'observer' ? '?observer=1' : ''}`);
    await page.locator('[data-zone="now"]').waitFor();
    const masked = scenario.flag || (scenario.private && mode !== 'revealed');
    const zone = page.locator('[data-zone="now"]');
    await page.locator('.today-now-card').waitFor();
    if (masked) {
      await zone.locator('.private-group').waitFor();
      check(await zone.locator('.private-group').count() === 1, `${scenario.name}/${mode}/${width}: one private group`);
      check(await zone.locator('.today-next__row').count() === 0, `${scenario.name}/${mode}/${width}: hidden questions have no Next row`);
      const dom = await zone.evaluate(root => root.outerHTML);
      check(!dom.includes(candidateText) && !dom.includes('43 units'), `${scenario.name}/${mode}/${width}: no question text or attribute leaks`);
    } else {
      const next = zone.locator('.today-next__row'); await next.waitFor();
      check(await next.textContent() === candidateText, `${scenario.name}/${mode}/${width}: Next shows the public question`);
      await next.click();
      check((await zone.locator('.today-now-card:visible').textContent())!.includes(candidateText), `${scenario.name}/${mode}/${width}: opening shows the same question`);
      await zone.locator('.today-next__row').click();
      check(await next.textContent() === candidateText, `${scenario.name}/${mode}/${width}: returning keeps the question`);
    }
    if (mode === 'masked' && scenario.name === 'session-name') await page.screenshot({ path: join(out, `after-${width}.png`) });
    await context.close();
  }
  check(errors.length === 0, 'no browser errors');
  console.log(`Question privacy: ${checks} assertions passed; 48 scenarios; zero browser errors.`);
} finally { await browser.close(); await client.dispose(); await bench.stop(); }
