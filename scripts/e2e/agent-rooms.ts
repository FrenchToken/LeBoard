import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { demoSnapshot } from '../../server/demo';
import { projectWork } from '../../server/work-projection';
import type { AgentSession, WorkspaceSnapshot } from '../../shared/contracts';
import type { RoomTransport } from '../../server/rooms';

/* Synthetic data only. No real native process, job, credential, Keychain or installed Board is used.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/agent-rooms.ts --no-write --shots .local/e2e/agent-rooms
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run agent-rooms.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const chats = ['Alpha', 'Beta', 'Gamma', "Synthetic zephyr sample"].map((name, i) => bench.chat(`room-${i}`, name, 6));
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const at = new Date().toISOString();
const sessions: AgentSession[] = chats.map(chat => ({
  ...demoSnapshot().sessions[0], id: chat.id, nativeId: chat.nativeId, provider: 'claude', directory: chat.directory,
  title: chat.title, nativeName: chat.title, nativeTitle: null, state: 'unknown', observation: 'history',
  lastActivityAt: at, lastInteractionAt: { at, source: 'Synthetic fixture' }, observedAt: at, nativeSignal: null, presence: undefined,
  registration: undefined, identity: undefined, preferences: undefined, desktopConversation: undefined,
  spawnedBy: null, nativeActions: undefined, archived: null, threadIds: [],
  project: { id: 'synthetic-rooms', name: 'Synthetic board', root: chat.directory, source: 'cwd' },
}));
const snapshot: WorkspaceSnapshot = { ...demoSnapshot(), sessions, tickets: [], threads: [], demo: false, discoveryPending: false,
  inputRequests: [], inputSources: [], warnings: [], connectors: [], fetchedAt: at, stale: false,
  project: { title: 'Synthetic rooms', repository: null, url: null } };
// These reads and transport receipts are synthetic. They never invoke native-chat or a coordination worker.
bench.service.sessions = async () => sessions;
const wakes: { session: string; requestId: string }[] = [];
const fake: RoomTransport = {
  wake: async (session, _text, requestId) => { wakes.push({ session, requestId }); return 'queued'; },
  status: () => 'done', withdraw: () => {}, turn: () => null,
};
(bench.service.rooms as unknown as { transport: RoomTransport }).transport = fake;
const rooms = bench.service.rooms;
const names = new Map(sessions.map(s => [s.id, s.title]));
const shotsAt = process.argv.indexOf('--shots'), shots = shotsAt >= 0 ? resolve(process.argv[shotsAt + 1]) : null;
if (shots) mkdirSync(shots, { recursive: true });
const errors: string[] = [];
const wait = async (check: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(done => setTimeout(done, 50)); } assert.ok(await check()); };
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined, scenes = 0;
async function capture(page: Page, name: string, width: number, theme: string) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${name}: no page overflow`);
  assert.equal(await page.locator('.group-pane, .group-dialog[open]').evaluateAll(roots => roots.some(root => [...root.querySelectorAll<HTMLElement>('*')]
    .filter(el => el.textContent?.trim() && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0)
    .some(el => Number.parseFloat(getComputedStyle(el).fontSize) < 14))), false, `${name}: text is at least 14 px`);
  if (shots) await page.screenshot({ path: join(shots, `${name}-${width}-${theme}.png`), fullPage: true });
  scenes++;
}
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    bench.resetDisplay();
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(theme => {
      if (window !== window.top) return;
      localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme);
    }, theme);
    await context.route(/\/api\/workspace(?:\?|$)/, route => route.fulfill({ json: snapshot }));
    await context.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: projectWork(snapshot, [], [], new Date().toISOString()) }));
    await context.route(/\/api\/coordination(?:\?|$)/, route => route.fulfill({ json: { conversations: [] } }));
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    const room = rooms.create({ mode: 'free', title: `Synthetic discussion ${theme} ${width}`, members: sessions.slice(0, 3).map(s => ({ sessionId: s.id, join: 'direct' })), requestId: randomUUID() }, names);
    const first = rooms.post(room.id, { text: '@alpha @beta compare these two designs.', requestId: randomUUID() });
    await rooms.drain(); assert.deepEqual(first.mentions, [sessions[0].id, sessions[1].id]);
    for (let i = 0; i < 12; i++) {
      const actor = sessions[i % 2].id; rooms.read(room.id, actor);
      rooms.post(room.id, { text: i === 11 ? '@alpha compare the final point.' : `Synthetic argument ${i + 1}. Keep the room history separate from each session.`, requestId: randomUUID() }, actor);
    }
    rooms.read(room.id, sessions[0].id); await rooms.drain();
    await page.goto(`${bench.base}/agents/rooms?room=${room.id}`);
    await page.locator('.group-pane').waitFor();
    assert.equal(await page.locator('.group-mem').count(), 3);
    await page.getByText('Paused after 12 agent messages. Send a message to start a new round.', { exact: true }).waitFor();
    assert.equal(rooms.detail(room.id).members.find(member => member.sessionId === sessions[0].id)!.cursorSeq, rooms.detail(room.id).messages.at(-1)!.seq);
    await capture(page, 'group-paused', width, theme);
    // The old Continue button and per-message read badges were removed. A human message starts the next round.
    const composer = page.getByRole('combobox', { name: 'Message the group' });
    await composer.fill('@be'); await page.getByRole('listbox', { name: 'Mention an agent' }).waitFor();
    await capture(page, 'group-mention', width, theme);
    await composer.press('Enter'); assert.equal(await composer.inputValue(), '@beta ');
    await composer.fill('@beta compare the next point.');
    const before = rooms.detail(room.id).messages.length, callsBefore = wakes.length, requests: string[] = [];
    let lost = true;
    await context.route(`**/api/rooms/${room.id}/messages`, async route => {
      requests.push(route.request().postDataJSON().requestId);
      const response = await route.fetch();
      if (lost) { lost = false; await route.fulfill({ status: 503, json: { error: 'Synthetic lost acknowledgement' } }); }
      else await route.fulfill({ response });
    });
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'The message could not be sent. Try again.' }).waitFor();
    await page.getByRole('button', { name: 'Send', exact: true }).click(); await wait(async () => await composer.inputValue() === '');
    assert.equal(new Set(requests).size, 1); assert.equal(rooms.detail(room.id).messages.length, before + 1);
    await rooms.drain(); assert.equal(wakes.length, callsBefore + 1); assert.equal(wakes.at(-1)!.session, sessions[1].id);
    // Browser history reads never advance a member's native read cursor.
    assert.ok(rooms.detail(room.id).members.every(member => member.cursorSeq < rooms.detail(room.id).messages.at(-1)!.seq));
    assert.equal(rooms.detail(room.id).pausedReason, null);
    await capture(page, 'room-sent', width, theme);
    // Members join as the real agent unless their row says Copy. Here every row is set to Copy, so a synthetic fork adapter keeps every native runtime out of this check.
    rooms.useForks({ fork: async () => ({ sessionId: `claude:${randomUUID()}` }) });
    await page.goto(`${bench.base}/agents/rooms`);
    // New → Group (the old "New group" button moved into the New menu).
    await page.getByRole('button', { name: 'New', exact: true }).first().click();
    await page.getByRole('menuitem', { name: 'Group', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New group', exact: true });
    await dialog.waitFor();
    assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 0);
    assert.equal(await dialog.getByRole('button', { name: 'Create group', exact: true }).isDisabled(), true);
    // The checkbox is visually hidden inside its row: a click on the row checks it.
    for (const session of sessions.slice(0, 3)) await dialog.locator('.group-pick', { hasText: session.title }).click();
    assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 3);
    assert.equal(await dialog.getByRole('radio', { name: 'Real agent', checked: true }).count(), 3, 'each chosen row defaults to the real agent');
    for (const session of sessions.slice(0, 3)) await dialog.locator('.group-pick-wrap', { hasText: session.title }).getByRole('radio', { name: 'Copy', exact: true }).click();
    assert.ok(!(await dialog.innerText()).includes("Synthetic zephyr sample"));
    await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill(`New group ${theme} ${width}`);
    await dialog.getByRole('textbox', { name: 'First message', exact: true }).fill('Synthetic first message: compare the options.');
    await capture(page, 'create-group', width, theme);
    await dialog.getByRole('button', { name: 'Create group', exact: true }).click();
    await page.getByRole('heading', { name: `New group ${theme} ${width}`, exact: true }).waitFor();
    const current = new URL(page.url()).searchParams.get('room')!;
    await wait(async () => rooms.detail(current).members.every(member => member.joinState === 'ready'));
    assert.equal(rooms.detail(current).members.length, 3);
    assert.ok(rooms.detail(current).members.every(member => member.joinMode === 'fork' && member.mainSessionId !== member.sessionId));
    await capture(page, 'group-open', width, theme);
    // Membership is fixed in the current group UI; the removed member editor is no longer asserted.
    rooms.post(current, { text: "Synthetic zephyr note.", requestId: randomUUID() });
    await page.getByText('[Private content]', { exact: true }).waitFor();
    assert.ok(!(await page.locator('.group-pane').innerText()).includes("Synthetic zephyr note."));
    assert.equal(bench.turns.length, 0, 'no native engine was started');
    await context.close();
  }
  assert.deepEqual(errors, []); console.log(`agent-rooms: ${scenes} scenes pass; light/dark × 1440/390; no native turns.`);
} finally { await browser?.close(); await bench.stop(); }
