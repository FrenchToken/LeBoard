import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { demoSnapshot } from '../../server/demo';
import { projectWork } from '../../server/work-projection';
import type { AgentSession, WorkspaceSnapshot } from '../../shared/contracts';
import type { RoomTransport } from '../../server/rooms';
import type { DesktopInbox, InboxPresence } from '../../server/desktop-inbox';

/* #279: a member held open in Claude Desktop. A new group speaks in round order (one member at a time). A message that
 * did not reach a member shows "Not delivered · Retry" with its reason, and Retry sends it again. Adding a Desktop chat
 * that the Board cannot reach is refused, with "Join as a copy". Synthetic data only: no native process, no real Board.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/rooms-desktop.ts --no-write -- --out <dir>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run rooms-desktop.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const chats = ['Coach · La Régie', 'Tutor'].map((name, i) => bench.chat(`desk-${i}`, name, 4));
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const at = new Date().toISOString();
const sessions: AgentSession[] = chats.map(chat => ({
  ...demoSnapshot().sessions[0], id: chat.id, nativeId: chat.nativeId, provider: 'claude', directory: chat.directory,
  title: chat.title, nativeName: chat.title, nativeTitle: null, state: 'unknown', observation: 'history',
  lastActivityAt: at, lastInteractionAt: { at, source: 'Synthetic fixture' }, observedAt: at, nativeSignal: null, presence: undefined,
  registration: undefined, identity: undefined, preferences: undefined, desktopConversation: undefined,
  spawnedBy: null, nativeActions: undefined, archived: null, threadIds: [],
  project: { id: 'synthetic-desk', name: 'Synthetic board', root: chat.directory, source: 'cwd' },
}));
const [coach, tutor] = sessions.map(s => s.id);
const snapshot: WorkspaceSnapshot = { ...demoSnapshot(), sessions, tickets: [], threads: [], demo: false, discoveryPending: false,
  inputRequests: [], inputSources: [], warnings: [], connectors: [], fetchedAt: at, stale: false,
  project: { title: 'Synthetic group', repository: null, url: null } };
bench.service.sessions = async () => sessions;
// Synthetic transport: the Coach's open chat first has no inbox (Not delivered), then takes the retry (delivered).
const wakes: { session: string; requestId: string }[] = [], failed = new Map<string, string>(), live = new Set<string>();
let inboxReady = false;
const fake: RoomTransport = {
  wake: async (session, _text, requestId) => {
    wakes.push({ session, requestId });
    if (session === coach && !inboxReady) { failed.set(requestId, 'DESKTOP_NO_INBOX'); return 'unreachable'; }
    live.add(requestId); return session === coach ? 'delivered' : 'queued';
  },
  status: (_s, id) => failed.has(id) ? 'unreachable' : live.has(id) ? 'queued' : 'done', withdraw: () => {}, turn: () => null,
  error: (_s, id) => failed.get(id) ?? null,
  delivery: (_s, id) => failed.has(id) ? { delivered: false, code: failed.get(id)!, via: 'inbox' } : { delivered: true, code: null, via: 'inbox' },
};
(bench.service.rooms as unknown as { transport: RoomTransport }).transport = fake;
// The add check reads who holds a chat: the Coach is open in Claude Desktop without an inbox.
(bench.service as unknown as { desktopInbox: Pick<DesktopInbox, 'holder'> }).desktopInbox = {
  holder: async (id: string): Promise<InboxPresence | null> => id === `claude:${chats[0].nativeId}` ? { pid: 1, status: 'idle', since: null, socket: null, surface: 'claude-desktop' } : null,
};
const rooms = bench.service.rooms;
const names = new Map(sessions.map(s => [s.id, s.title]));
const outAt = Math.max(process.argv.indexOf('--out'), process.argv.indexOf('--shots'));
const out = outAt >= 0 ? resolve(process.argv[outAt + 1]) : null;
if (out) mkdirSync(out, { recursive: true });
const errors: string[] = [];
const wait = async (check: () => boolean | Promise<boolean>, what = 'condition') => { for (let i = 0; i < 120; i++) { if (await check()) return; await new Promise(done => setTimeout(done, 50)); } assert.ok(await check(), what); };
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined, scenes = 0;
async function capture(page: Page, name: string, width: number, theme: string) {
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${name}: no page overflow`);
  const small = await page.locator('.group-pane, .group-dialog[open]').evaluateAll(roots => roots.flatMap(root => [...root.querySelectorAll<HTMLElement>('*')]
    .filter(el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0)
    .filter(el => Number.parseFloat(getComputedStyle(el).fontSize) < 14).map(el => `${el.className}: ${el.textContent!.slice(0, 30)}`)));
  assert.deepEqual(small, [], `${name}: text is at least 14 px`);
  if (out) await page.screenshot({ path: join(out, `${name}-${width}-${theme}.png`) });
  scenes++;
}
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 390]] as const) {
    bench.resetDisplay(); wakes.length = 0; failed.clear(); live.clear(); inboxReady = false;
    const phone = width < 700;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme: theme });
    await context.addInitScript(theme => {
      if (window !== window.top) return;
      localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme);
    }, theme);
    await context.route(/\/api\/workspace(?:\?|$)/, route => route.fulfill({ json: snapshot }));
    await context.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: projectWork(snapshot, [], [], new Date().toISOString()) }));
    await context.route(/\/api\/coordination(?:\?|$)/, route => route.fulfill({ json: { conversations: [] } }));
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));

    // 1. A new group with a first message: round order by default, so only the Coach is woken, never both.
    const room = rooms.create({ title: `Decide my project ${theme} ${width}`, firstMessage: 'I need to set up my project and daily routine.', members: [coach, tutor].map(sessionId => ({ sessionId, join: 'direct' })), requestId: randomUUID() }, names);
    assert.equal(room.turnMode, 'round', 'a new group speaks in round order');
    await rooms.drain(); await rooms.drain();
    // The Coach first; it could not be reached, so the round goes on to the Tutor (never both woken by one message).
    assert.deepEqual(wakes.map(w => w.session), [coach, tutor], 'one member at a time: the Coach, then (skipped) the Tutor');
    await page.goto(`${bench.base}/agents/rooms?room=${room.id}`);
    await page.locator('.group-pane').waitFor();
    if (phone) await page.getByRole('button', { name: 'Speaking order and members' }).click();
    await page.locator('.group-order').waitFor();
    // 2. The Coach's open chat has no inbox: Not delivered, with its reason, never "Replying".
    await page.locator('.group-mem', { hasText: 'Coach' }).getByText('Not delivered', { exact: true }).waitFor();
    await page.getByRole('button', { name: /^Retry Coach/ }).waitFor();
    await page.getByText('Its chat is open in Claude Desktop, and the Board cannot reach it.', { exact: true }).waitFor();
    await page.locator('.group-mem', { hasText: 'Tutor' }).getByText('Replying').waitFor();
    await capture(page, 'not-delivered', width, theme);
    // 3. The Tutor answers and its turn ends. Retry: the inbox takes it now; the Coach is replying, and one Board line says so.
    rooms.read(room.id, tutor); rooms.post(room.id, { text: 'Work first, learning in the evening.', requestId: randomUUID() }, tutor);
    for (const w of wakes) live.delete(w.requestId);
    await rooms.drain();
    await page.locator('.group-mem', { hasText: 'Tutor' }).getByText('Answered', { exact: false }).waitFor();
    inboxReady = true;
    const button = page.getByRole('button', { name: /^Retry Coach/ });
    const before = await button.boundingBox();
    await button.click();
    await wait(() => wakes.length === 3, 'Retry sends one more wake');
    await page.locator('.group-mem', { hasText: 'Coach' }).getByText('Replying').waitFor();
    assert.ok(before, 'the Retry button had a place');
    assert.equal(await page.evaluate(() => scrollY), 0, 'a click never scrolls the window');
    await capture(page, 'retried', width, theme);
    if (phone) await page.locator('.group-order').getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByText('Sent again to Coach · La Régie').first().waitFor();

    // 4. Adding the Coach as the real agent is refused while its Desktop chat has no inbox; one click joins a copy.
    rooms.useForks({ fork: async () => ({ sessionId: `claude:${randomUUID()}` }) });
    await page.goto(`${bench.base}/agents/rooms`);
    await page.getByRole('button', { name: 'New', exact: true }).first().click();
    await page.getByRole('menuitem', { name: 'Group', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New group', exact: true });
    await dialog.waitFor();
    for (const session of sessions) await dialog.locator('.group-pick:not(.group-pick--main)', { hasText: session.title }).click();
    await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill(`Refused ${theme} ${width}`);
    await dialog.getByRole('textbox', { name: 'First message', exact: true }).fill('Which project first?');
    await dialog.getByRole('button', { name: 'Create group', exact: true }).click();
    await dialog.getByRole('alert').filter({ hasText: 'has no inbox the Board can reach' }).waitFor();
    assert.ok(await dialog.getByRole('button', { name: 'Join as a copy', exact: true }).isVisible(), 'the refusal and its button are in view');
    await capture(page, 'refused', width, theme);
    await dialog.getByRole('button', { name: 'Join as a copy', exact: true }).click();
    await dialog.locator('.group-pick-wrap:not(:has(.group-pick--main))', { hasText: 'Coach · La Régie' }).getByRole('radio', { name: 'Copy', checked: true }).waitFor();
    await dialog.getByRole('button', { name: 'Create group', exact: true }).click();
    await page.getByRole('heading', { name: `Refused ${theme} ${width}`, exact: true }).waitFor();
    const created = new URL(page.url()).searchParams.get('room')!;
    const joined = rooms.detail(created).members;
    assert.deepEqual(joined.map(m => m.joinMode).sort(), ['direct', 'fork'], 'the Coach joined as a copy, the Tutor as itself');
    // Close both groups so the next viewport starts with no wake in flight.
    await rooms.forksSettled(); await rooms.drain();
    for (const id of [room.id, created]) rooms.close(id, { conclusion: 'Synthetic end.', requestId: randomUUID() });
    await rooms.drain();
    await context.close();
  }
  assert.deepEqual(errors, [], 'no page error');
  console.log(`rooms-desktop: ${scenes} scenes passed`);
} finally { await browser?.close(); await bench.stop(); }
