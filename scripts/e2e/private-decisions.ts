import { PrivateWordsFile } from '../../server/private-words';
import { appendFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

/*
 * Privacy decisions read raw values (Sol, b3db023). The only private word here is an agent's own name: its native
 * title "Zorbax zephyr". Its cards, its work and its folder are neutral. Every place that decides from that name
 * must still decide "private", by default and for an observer, though the name it shows is already masked.
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/private-decisions.ts --no-write
 */

const HOME = process.env.CHAT_BENCH_HOME;
if (!HOME || process.env.HOME !== HOME || !process.env.MASTER_BOARD_NO_JOBS) {
  console.error('Start it under scripts/chat-bench/run.ts: it needs its temporary HOME.');
  process.exit(2);
}
new PrivateWordsFile(HOME).write({ words: ["Zorbax", 'Silverlake'], phrases: ['private file'], allow: [] });
const repo = resolve(import.meta.dirname, '../..');
const PRIVATE = /Zorbax|Silverlake|\bprivate file\b|zephyr/i;
const NEUTRAL = ['Confirm the 17:00 appointment?', 'Is the synthetic oven off?', 'Pick the synthetic slot', 'Is the synthetic lamp on?'];

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
bench.directory = join(HOME, 'projects/mono-atlas');
mkdirSync(bench.directory, { recursive: true });
const asker = bench.chat('asker', 'Synthetic neutral conversation', 6);
appendFileSync(asker.path, `${JSON.stringify({ type: 'custom-title', customTitle: "Zorbax zephyr", sessionId: asker.nativeId })}\n`);
await bench.listen(join(repo, process.env.CHAT_BENCH_DIST!));
await bench.service.native.list(true);
// A main agent with no label of its own: its name comes from the session.
await bench.service.addMainAgent({ requestId: randomUUID(), sessionId: asker.id });

let n = 0;
const ask = (title: string, options = 3) => bench.service.attention.ask({ sessionId: asker.id, parent: asker.nativeId, toolUseId: `toolu_d${++n}`, attribution: 'confirmed-transcript' as const }, {
  requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', accepts: { text: true }, title, ask: title,
    ...(options === 3 ? { context: [{ type: 'text', md: 'Three synthetic answers are available.' }] } : {}),
    options: [{ id: 'a', label: 'Yes' }, { id: 'b', label: 'No' }, ...(options === 3 ? [{ id: 'c', label: 'Later' }] : [])] } } as never);
ask(NEUTRAL[0]);
ask(NEUTRAL[1], 2);

// Work on a ticket by that agent, with a neutral reason: the Today project row decides from the agent's raw name.
const ticket = bench.store.createTask('Synthetic ledger task');
const now = new Date().toISOString();
const navigation = { sessionId: asker.id, kind: 'unavailable', parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' };
const work = {
  observedAt: now, observationMaxAgeMs: 60_000, warnings: [], index: { entities: [], relations: [], unresolved: [] }, sessions: [],
  counts: { agentsByStatus: { working: 0, 'needs-owner': 0, 'waiting-agent': 0, blocked: 1, idle: 0, unknown: 0 }, activeAssignments: 1, ticketsWithAgents: 1, openRequests: 0, ticketsWithOpenRequests: 0, coordinatedAgents: 0 },
  tickets: [{ ticket: { ...ticket, repository: 'synthetic/atlas_app', aliases: [], projects: [] }, endedAgents: [], requests: [], related: [], artifacts: [], courses: [],
    agents: [{ assignmentId: randomUUID(), sessionId: asker.id, name: "Zorbax zephyr", provider: 'claude', role: 'implementer', status: 'blocked', since: now, reason: 'waiting on review',
      waitingOn: null, signals: [], retiredDeclaration: null, openRequestIds: [], lastObservationAt: now, lastPresenceAt: null, runtimeObservation: null, navigation,
      assignment: { id: randomUUID(), sessionId: asker.id }, coordinator: null, movedTo: null, parent: null, root: { sessionId: asker.id, name: "Zorbax zephyr", provider: 'claude' } }] }],
};

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.error(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};
const leaks = (page: Page) => page.evaluate(() => {
  const out = [document.title, document.body.textContent ?? ''];
  for (const node of document.body.querySelectorAll('*')) for (const attribute of node.attributes) out.push(attribute.value);
  for (const field of document.querySelectorAll('input, textarea, select')) out.push((field as HTMLInputElement).value);
  return out;
}).then(values => values.filter(value => PRIVATE.test(value)).map(value => value.slice(Math.max(0, value.search(PRIVATE) - 50), value.search(PRIVATE) + 30)));
const shown = (page: Page, text: string) => page.evaluate(value => (document.body.textContent ?? '').includes(value), text);

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
try {
  for (const mode of ['default', 'observer'] as const) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    // #478: 'default' is his stored Hide (nothing stored now shows his own private items).
    await context.addInitScript(show => { if (window !== window.top) return; try { localStorage.setItem('mb.showPrivate', show ? '1' : '0'); } catch { /* none */ } }, mode === 'observer');
    const page = await context.newPage();
    await page.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: work }));
    // The session's project is nullable: the documented fallback to the asker's name must decide too (Sol's case).
    await page.route(/\/api\/workspace(?:\?|$)/, async route => {
      const response = await route.fetch();
      const data = await response.json() as { sessions?: { id: string; project: unknown }[] };
      for (const session of data.sessions ?? []) if (session.id === asker.id) session.project = null;
      await route.fulfill({ response, json: data });
    });
    const suffix = mode === 'observer' ? '?observer=1' : '';
    await page.goto(`${bench.base}/${suffix}`);
    await page.locator('[data-zone="now"]').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1500);
    // 1. Today's card rows (DecisionLine; the small card takes the same gate first).
    // Two cards on the first pass; the second pass also has the two that arrived during the first.
    const privateRows = await page.locator('[data-zone="now"] .private-group').count();
    const headlines = await Promise.all(NEUTRAL.map(text => shown(page, text)));
    check(`${mode} Today card rows: private, no neutral headline`, privateRows === 1 && !headlines.some(Boolean), `${privateRows} private rows`);
    // The Today project summary was removed; Work owns agent status rows.
    // 3. The sidebar's main agent (named from its session, no label of its own).
    check(`${mode} sidebar main agent: masked`, await page.locator('.nav__item--role', { hasText: 'Private conversation' }).count() === 1);
    // 4. A small card arriving now: the pop-up.
    ask(NEUTRAL[3], 2);
    const popup = page.locator('.smallcard');
    await popup.waitFor({ state: 'visible', timeout: 15_000 });
    check(`${mode} arriving pop-up: "Private question"`, (await popup.textContent())?.includes('Private question') === true && !(await shown(page, NEUTRAL[3])));
    await popup.getByRole('button', { name: /^Later/ }).click();
    // 5. A large card arriving now: the notification.
    ask(NEUTRAL[2]);
    const toast = page.locator('.toast', { hasText: 'A private question needs you' });
    check(`${mode} arriving notification: "A private question needs you"`, await toast.waitFor({ timeout: 15_000 }).then(() => true, () => false) && !(await shown(page, NEUTRAL[2])));
    check(`${mode} Today: no private word anywhere`, (await leaks(page)).length === 0, (await leaks(page)).slice(0, 2).join(' | '));
    // 6. The assistant: recipient list, its heading, and the page chip of the agent's own page.
    await page.goto(`${bench.base}/agents/${encodeURIComponent(asker.id)}${suffix}`);
    await page.locator('.sidebar').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1200);
    await page.locator('[data-assistant-launcher]').click();
    const select = page.locator('#cdock-recipient');
    await select.waitFor({ timeout: 10_000 });
    await select.click();
    const options = await page.getByRole('listbox').getByRole('option').allTextContents();
    check(`${mode} assistant recipient list: masked`, options.includes('Private conversation') && !options.some(option => PRIVATE.test(option)), JSON.stringify(options));
    check(`${mode} agent page with the assistant open: no private word`, (await leaks(page)).length === 0, (await leaks(page)).slice(0, 2).join(' | '));
    await context.close();
  }
  // With "Show private", the same places show the name: the seed is real.
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => { if (window !== window.top) return; try { localStorage.setItem('mb.showPrivate', '1'); } catch { /* none */ } });
    const page = await context.newPage();
    await page.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: work }));
    await page.goto(`${bench.base}/`);
    await page.locator('[data-zone="now"]').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1500);
    check('revealed: the cards and the agent show their words', await shown(page, NEUTRAL[0]) && await page.locator('.nav__item--role', { hasText: "Zorbax zephyr" }).count() === 1);
    await context.close();
  }
} finally {
  await browser.close();
  await bench.stop();
}
console.error(failures.length ? `${failures.length} failed: ${failures.join(', ')}` : 'all passed');
process.exit(failures.length ? 1 : 0);
