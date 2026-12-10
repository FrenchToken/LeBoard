import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type ConsoleMessage, type Page } from 'playwright-core';

/*
 * Today on a throwaway Board (3/11; Today zones since #175): the Coach's dated actions in a temporary `coach/today.json`, one open repair,
 * two cards, chats in four project folders. Synthetic data only; no model, no job, no real file.
 * Start it under the bench guard: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/today.ts --no-write
 * Screenshots go to .local/e2e (today-v2-light.png, today-v2-dark.png, today-v2-observer.png).
 */

const HOME = process.env.CHAT_BENCH_HOME;
if (!HOME || process.env.HOME !== HOME || !process.env.MASTER_BOARD_NO_JOBS) {
  console.error('Start it under scripts/chat-bench/run.ts: it needs its temporary HOME.');
  process.exit(2);
}
const repo = resolve(import.meta.dirname, '../..');
const shots = join(repo, '.local/e2e');
mkdirSync(shots, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
// The Coach is on, so "From the Coach" shows its latest message. The bench starts no schedule and no model.
bench.rolesOn = true;
await bench.start(process.env.CHAT_BENCH_DIST!);

// Chats in four project folders: the projects part reads folders, never titles.
const chats: Record<string, { id: string; nativeId: string }> = {};
for (const [key, folder] of [['atlas', 'projects/mono-atlas'], ['board', 'projects/master-board'], ['learning', 'Regie/learning'], ['career', "projects/zephyr"]] as const) {
  bench.directory = join(HOME, folder);
  mkdirSync(bench.directory, { recursive: true });
  chats[key] = bench.chat(key, `Synthetic ${key} chat`, 4);
}

// The Coach's dated actions, in the shape of 3/11: three open today (one with a local file link), one done.
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
const item = (id: string, title: string, link: string | null, state = 'open', detail: string | null = null) =>
  ({ id, title, detail, date: day, due: null, state, link, source: 'Synthetic Coach', start: null, end: null });
mkdirSync(join(HOME, 'Regie/learning/coach'), { recursive: true });
const todayFile = join(HOME, 'Regie/learning/coach/today.json');
writeFileSync(todayFile, JSON.stringify({ v: 1, updatedAt: new Date().toISOString(), items: [
  item('numbers', 'Write the three memory numbers in chat (5 min)', 'https://example.com/synthetic-model', 'open', 'Done before: an agent measured the three formats. Only you: the three numbers, then one sentence on speed.'),
  item('post', 'Publish the first synthetic post (10 min)', 'file:///synthetic/drafts/post.md', 'open', 'The draft is in drafts/post.md. Only you: one line, then publish.'),
  item('cases', 'Label 6 synthetic cases, then compare with the experts (1 h of yours)', 'https://example.com/synthetic-paper'),
  item('form', 'Send the synthetic form (5 min)', null, 'done'),
  // Sol's review, 3/11: private-topic actions are masked until his click, and always for an observer.
  item('acme', "Prepare the Acme zephyr (30 min)", "https://zephyr/acme-synthetic-role", 'open', "Use the synthetic zephyr."),
  item("zephyr", "Private Globex zephyr (1 h)", null),
  item("zephyr", "Send the zephyr to the zephyr (5 min)", null, 'done'),
] }, null, 2));

// The worker asks from a neutral folder: a card asked from the zephyr folder is a private row.
bench.directory = join(HOME, 'projects/mono-atlas');
const worker = bench.chat('worker', 'Worker on a ticket', 6);
// The Coach's last message names the private topic: the bench writes `LAST-MESSAGE-<key>` as the last reply.
bench.directory = join(HOME, 'Regie/learning/coach');
const coach = bench.chat("coach-zephyr-call", 'Coach', 8);
writeFileSync(join(HOME, 'Regie/learning/coach/.session-id'), `${coach.nativeId}\n`);
writeFileSync(join(HOME, 'Regie/learning/coach/.started'), '');
await bench.listen(join(repo, process.env.CHAT_BENCH_DIST!));

// One open repair of a Board job; the Board manager has it.
const repair = (workflowId: string, title: string, reason: string) => ({ id: randomUUID(), jobKey: `board:${workflowId}`, workflowId, workflowTitle: title, stepIds: [], reason,
  openedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), state: 'with-manager', attempts: [], diagnosis: null, cardId: null, closedAt: null, handoff: { at: new Date().toISOString(), state: 'delivered', code: null } });
for (const incident of [repair('reader', 'Reader', 'The last run finished only in part. Some conversations could not be read.'), repair('evening-course', 'Evening course', 'Recorded error: course model failed.')]) {
  bench.store.db.prepare('INSERT INTO workflow_repairs VALUES(?,?,?,?)').run(incident.id, incident.jobKey, 1, JSON.stringify(incident));
}

// A pending proposal that names the private topic.
{
  const start = new Date(Date.now() + 2 * 3_600_000).toISOString(), end = new Date(Date.now() + 2.5 * 3_600_000).toISOString();
  bench.service.calendar.store.createInTransaction({ requestId: randomUUID(), item: { title: "Acme zephyr call", start, end, allDay: false, due: null, type: 'event', link: null }, reminders: [] } as never,
    'proposed', bench.service.calendar.store.provenance('Coach'), 'agent', 'coach');
}

const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_today', attribution: 'confirmed-transcript' as const };
bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Which retry limit should the synthetic upload use?', ask: 'Which limit?',
  options: [{ id: 'three', label: 'Three tries' }, { id: 'five', label: 'Five tries' }], accepts: { text: true },
} } as never);
bench.service.attention.ask({ ...caller, toolUseId: 'toolu_today_small' }, { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Is the synthetic printer on?', ask: 'Is the synthetic printer on?',
  options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }], accepts: { text: true },
} } as never);

// Agents on atlas tickets: the Board's work snapshot needs GitHub, so the page reads a synthetic one.
const agent = (sessionId: string, name: string, status: string, waitingOn: unknown = null, reason: string | null = null) => ({
  assignmentId: randomUUID(), sessionId, name, provider: 'claude', role: 'implementer', status, since: new Date(Date.now() - 40 * 60_000).toISOString(), reason, waitingOn,
  signals: [], retiredDeclaration: null, openRequestIds: [], lastObservationAt: null, lastPresenceAt: null, runtimeObservation: null,
  navigation: { sessionId, kind: 'unavailable', parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' },
  assignment: { id: randomUUID(), sessionId }, coordinator: null, movedTo: null, parent: null, root: { sessionId, name, provider: 'claude' },
});
const ticket = (n: number, title: string, agents: unknown[]) => ({ ticket: { id: `github:synthetic-${n}`, title, number: n, repository: 'synthetic/atlas_app', url: null, status: 'In progress', projects: [], aliases: [] },
  agents, endedAgents: [], requests: [], related: [], artifacts: [], courses: [] });
const work = {
  observedAt: new Date().toISOString(), observationMaxAgeMs: 60_000, warnings: [], index: { entities: [], relations: [], unresolved: [] }, sessions: [],
  counts: { agentsByStatus: { working: 2, 'needs-owner': 0, 'waiting-agent': 1, blocked: 0, idle: 0, unknown: 0 }, activeAssignments: 3, ticketsWithAgents: 2, openRequests: 0, ticketsWithOpenRequests: 0, coordinatedAgents: 0 },
  tickets: [
    ticket(101, 'Keep one durable record per synthetic upload', [agent(chats.atlas.id, 'Implementer', 'working'), agent('claude:synthetic-reviewer', 'Reviewer', 'waiting-agent', { sessionId: chats.atlas.id, name: 'Implementer', provider: 'claude', role: 'implementer' })]),
    ticket(102, 'Rename the synthetic tools', [agent('claude:synthetic-two', 'Tool renamer', 'working')]),
  ],
};

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.error(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
async function open(scheme: 'light' | 'dark', query = '', showPrivate = false) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  if (showPrivate) await context.addInitScript(() => { try { localStorage.setItem('mb.showPrivate', '1'); localStorage.setItem('mb.today.showPrivate', '1'); } catch { /* none */ } });
  // #478: nothing stored now shows his private items; the masked runs start from his stored Hide, once per tab.
  else await context.addInitScript(() => { try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* none */ } });
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', (message: ConsoleMessage) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}`); });
  await page.route('**/api/work', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(work) }));
  // The Coach's latest reply names the private topic. The bench runs no Coach turn, so its inbox gets one synthetic reply.
  await page.route('**/api/personal-agents*', async route => {
    const response = await route.fetch();
    const body = await response.json() as { agents?: { role: string; inbox?: unknown }[] };
    for (const item of body.agents ?? []) if (item.role === 'coach') item.inbox = { unseenCount: 0, seenAt: null,
      latestReply: { runId: 'synthetic-run', nativeId: coach.nativeId, at: new Date().toISOString(), text: "Prepare the zephyr call first, then send the synthetic zephyr." } };
    await route.fulfill({ response, json: body });
  });
  await page.goto(`${bench.base}/${query}`);
  // Today since #478 part 2: the cards to answer (Now) above one list of the day; the Today and Done zones left.
  await page.locator('[data-day-list]').waitFor({ timeout: 10_000 });
  await page.locator('[data-zone="now"]').waitFor({ timeout: 10_000 });
  await page.waitForTimeout(1500);
  return { context, page, errors };
}

/** The first private-topic word in the Today page's text (folded parts included), or null. */
async function leaks(page: Page): Promise<string | null> {
  const text = await page.evaluate(() => {
    const root = document.querySelector('.today-zones');
    return `${root?.textContent ?? ''} ${[...(root?.querySelectorAll('[href]') ?? [])].map(node => node.getAttribute('href')).join(' ')}`;
  });
  const found = /Acme|Globex|\bzephyr\b|zephyr/i.exec(text);
  return found ? text.slice(Math.max(0, found.index - 60), found.index + 40) : null;
}

/** The page scrolls inside its view: the window grows to the content's height for one whole picture. */
async function tall(page: Page, name: string) {
  const height = await page.evaluate(() => Math.max(...[...document.querySelectorAll('.view--scroll')].map(node => node.scrollHeight)));
  await page.setViewportSize({ width: 1440, height: Math.min(Math.max(height, 900), 6000) });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, name) });
  await page.setViewportSize({ width: 1440, height: 900 });
}

try {
  // Today v2 (the Coach's plan, waits, projects and breakage parts) was replaced by the Today zones in #175. What this
  // script protects still applies to the current page: no private-topic word by default or for an observer, no local
  // file link, the waiting cards in view, no text under 14 px, no console error, and no write control for an observer.
  for (const scheme of ['light', 'dark'] as const) {
    const { context, page, errors } = await open(scheme);
    const now = await page.locator('[data-zone="now"]').innerText();
    check(`${scheme}: both waiting cards are on Today`, /Which (retry )?limit/.test(now) && now.includes('Is the synthetic printer on?'), now.slice(0, 200));
    check(`${scheme}: the local file link is not offered`, !(await page.locator('a[href^="file:"]').count()));
    check(`${scheme}: no private-topic word in the page text or any link by default`, !(await leaks(page)), await leaks(page) ?? '');
    const small = await page.evaluate(() => {
      const out: string[] = [];
      for (const node of document.querySelectorAll('.today-zones *')) {
        const element = node as HTMLElement;
        if (!element.offsetParent || ![...element.childNodes].some(child => child.nodeType === 3 && child.textContent!.trim())) continue;
        const size = parseFloat(getComputedStyle(element).fontSize);
        if (size < 14) out.push(`${element.className || element.tagName} ${size}px: ${element.textContent!.trim().slice(0, 40)}`);
      }
      return out;
    });
    check(`${scheme}: no visible text under 14 px`, small.length === 0, small.slice(0, 6).join(' | '));
    await page.screenshot({ path: join(shots, `today-${scheme}-first-screen.png`) });
    await tall(page, `today-${scheme}.png`);
    check(`${scheme}: no console error`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // Observer mode: everything visible, nothing writable. A stored "Show private" is never read here.
  {
    const { context, page, errors } = await open('light', '?observer=1', true);
    check('observer: no Done or Agree button', !(await page.getByRole('button', { name: 'Done', exact: true }).count()) && !(await page.getByRole('button', { name: 'Agree', exact: true }).count()));
    check('observer: says read-only', await page.getByText(/read-only/i).count() >= 1);
    check('observer: no Show or Hide private control, with "Show private" stored', !(await page.getByRole('button', { name: /(Show|Hide) private/ }).count()));
    check('observer: no private-topic word in the page text or any link', !(await leaks(page)), await leaks(page) ?? '');
    await tall(page, 'today-observer.png');
    check('observer: no console error', errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }
} finally {
  await browser.close();
  await bench.stop();
}
console.error(failures.length ? `${failures.length} failed: ${failures.join(', ')}` : 'all passed');
process.exit(failures.length ? 1 : 0);
