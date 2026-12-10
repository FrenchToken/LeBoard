import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { demoSnapshot } from '../../server/demo';
import { projectWork } from '../../server/work-projection';
import type { AgentSession, WorkspaceSnapshot } from '../../shared/contracts';
import type { RoomTransport } from '../../server/rooms';

/* Group controls (#220): speaking order (drag with a real pointer, and keys), Round / Free, Next, Mute, Stop,
 * a hand-raise answered from the thread, and Pause / Resume. Synthetic data only: no native process, no real Board.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/agent-group-v4.ts --no-write -- --out <dir>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run agent-group-v4.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const chats = ['Builder', 'Scout', 'Reviewer', 'Tutor'].map((name, i) => bench.chat(`group-${i}`, name, 4));
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const at = new Date().toISOString();
const sessions: AgentSession[] = chats.map(chat => ({
  ...demoSnapshot().sessions[0], id: chat.id, nativeId: chat.nativeId, provider: 'claude', directory: chat.directory,
  title: chat.title, nativeName: chat.title, nativeTitle: null, state: 'unknown', observation: 'history',
  lastActivityAt: at, lastInteractionAt: { at, source: 'Synthetic fixture' }, observedAt: at, nativeSignal: null, presence: undefined,
  registration: undefined, identity: undefined, preferences: undefined, desktopConversation: undefined,
  spawnedBy: null, nativeActions: undefined, archived: null, threadIds: [],
  project: { id: 'synthetic-group', name: 'Synthetic board', root: chat.directory, source: 'cwd' },
}));
const [builder, scout, reviewer, tutor] = sessions.map(s => s.id);
const snapshot: WorkspaceSnapshot = { ...demoSnapshot(), sessions, tickets: [], threads: [], demo: false, discoveryPending: false,
  inputRequests: [], inputSources: [], warnings: [], connectors: [], fetchedAt: at, stale: false,
  project: { title: 'Synthetic group', repository: null, url: null } };
bench.service.sessions = async () => sessions;
// Synthetic transport: a woken member "replies" until the script posts for it or stops it. Nothing native runs.
const wakes: { session: string; requestId: string }[] = [], live = new Set<string>(), stopped: string[] = [];
const fake: RoomTransport = {
  wake: async (session, _text, requestId) => { wakes.push({ session, requestId }); live.add(requestId); return 'queued'; },
  status: (_session, requestId) => live.has(requestId) ? 'queued' : 'done', withdraw: () => {}, turn: () => null,
  stop: (_session, requestId) => { stopped.push(requestId); live.delete(requestId); return true; },
};
(bench.service.rooms as unknown as { transport: RoomTransport }).transport = fake;
const rooms = bench.service.rooms;
const names = new Map(sessions.map(s => [s.id, s.title]));
const outAt = Math.max(process.argv.indexOf('--out'), process.argv.indexOf('--shots'));
const out = outAt >= 0 ? resolve(process.argv[outAt + 1]) : null;
if (out) mkdirSync(out, { recursive: true });
const errors: string[] = [];
const wait = async (check: () => boolean | Promise<boolean>, what = 'condition') => { for (let i = 0; i < 120; i++) { if (await check()) return; await new Promise(done => setTimeout(done, 50)); } assert.ok(await check(), what); };
/** The member replies once, like board_room_read + board_room_post; its turn then ends. */
function reply(roomId: string, session: string, text: string) {
  rooms.read(roomId, session); rooms.post(roomId, { text, requestId: randomUUID() }, session);
  for (const w of wakes) if (w.session === session) live.delete(w.requestId);
}
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined, scenes = 0;
async function capture(page: Page, name: string, width: number, theme: string) {
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${name}: no page overflow`);
  const small = await page.locator('.group-pane').evaluateAll(roots => roots.flatMap(root => [...root.querySelectorAll<HTMLElement>('*')]
    .filter(el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0)
    .filter(el => Number.parseFloat(getComputedStyle(el).fontSize) < 14).map(el => `${el.className}: ${el.textContent!.slice(0, 30)}`)));
  assert.deepEqual(small, [], `${name}: text is at least 14 px`);
  if (out) await page.screenshot({ path: join(out, `${name}-${width}-${theme}.png`) });
  scenes++;
}
const order = (id: string) => rooms.detail(id).members.map(m => m.sessionId);
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 390]] as const) {
    bench.resetDisplay(); wakes.length = 0; live.clear(); stopped.length = 0;
    const phone = width < 700;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme: theme, hasTouch: false });
    await context.addInitScript(theme => {
      if (window !== window.top) return;
      localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme);
    }, theme);
    await context.route(/\/api\/workspace(?:\?|$)/, route => route.fulfill({ json: snapshot }));
    await context.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: projectWork(snapshot, [], [], new Date().toISOString()) }));
    await context.route(/\/api\/coordination(?:\?|$)/, route => route.fulfill({ json: { conversations: [] } }));
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    const room = rooms.create({ mode: 'free', title: 'Retry fix review', members: sessions.map(s => ({ sessionId: s.id, join: 'direct' })), requestId: randomUUID() }, names);
    assert.equal(room.turnMode, 'free', 'this group starts in free mode (new groups default to round, #279)');
    await page.goto(`${bench.base}/agents/rooms?room=${room.id}`);
    await page.locator('.group-pane').waitFor();
    const openOrder = async () => { if (phone) { await page.getByRole('button', { name: 'Speaking order and members' }).click(); } await page.locator('.group-order').waitFor(); };
    const closeOrder = async () => { if (phone) await page.locator('.group-order').getByRole('button', { name: 'Close', exact: true }).click(); };
    await openOrder();

    // 1. Reorder by drag, with a real pointer: Scout goes from place 2 to the end.
    const grip = (name: string) => page.getByRole('button', { name: new RegExp(`^Move ${name},`) });
    const from = await grip('Scout').boundingBox(), to = await grip('Tutor').boundingBox();
    assert.ok(from && to);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2); await page.mouse.down();
    for (let step = 1; step <= 8; step++) await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + (to.y + to.height - from.y) * step / 8);
    await page.mouse.up();
    await wait(() => order(room.id).join() === [builder, reviewer, tutor, scout].join(), 'drag moves Scout to the end');
    // Keyboard: the grip moves its member with the arrow keys.
    await grip('Scout').focus(); await page.keyboard.press('Alt+ArrowUp');
    await wait(() => order(room.id).join() === [builder, reviewer, scout, tutor].join(), 'Alt+ArrowUp moves Scout up');
    await grip('Scout').focus(); await page.keyboard.press('Alt+ArrowDown');
    await wait(() => order(room.id).join() === [builder, reviewer, tutor, scout].join(), 'Alt+ArrowDown moves it back');

    // 2. Round order, Mute.
    await page.getByRole('radio', { name: 'Round', exact: true }).click();
    await wait(() => rooms.detail(room.id).turnMode === 'round', 'Round mode is saved');
    await page.getByRole('button', { name: 'Mute Scout', exact: true }).click();
    await wait(() => rooms.detail(room.id).members.find(m => m.sessionId === scout)!.muted, 'Scout is muted');
    await page.getByText('Muted · skipped', { exact: true }).waitFor();
    await closeOrder();
    await page.locator('.group-composer__next', { hasText: 'Builder' }).waitFor();

    // 3. The owner starts the round from the composer; Builder answers, Reviewer replies now.
    const composer = page.getByRole('combobox', { name: 'Message the group' });
    await composer.fill('@everyone the retry fix is up. Builder first, then Reviewer, then Tutor.');
    await composer.press('Enter'); await wait(async () => await composer.inputValue() === '');
    await rooms.drain();
    assert.deepEqual(wakes.map(w => w.session), [builder], 'round order: only the first agent is woken');
    reply(room.id, builder, 'The PR is ready: the claim is now one atomic update. One new test starts two workers on the same job.\n\nTests pass locally (**14 passed**).');
    await rooms.drain();
    assert.deepEqual(wakes.map(w => w.session), [builder, reviewer]);
    await page.locator('[data-replying]').filter({ hasText: 'Reviewer' }).waitFor();
    await page.locator('.group-composer__next', { hasText: 'Tutor' }).waitFor();
    await capture(page, 'group', width, theme);

    // 4. Next: Reviewer's running turn is stopped and skipped; Tutor has the turn.
    // On a phone the header keeps Pause only (as in the approved mock): Next is checked at 1440.
    if (phone) rooms.next(room.id); else await page.getByRole('button', { name: 'Next', exact: true }).click();
    await wait(() => rooms.detail(room.id).speakingSessionId === tutor, 'Next gives the turn to Tutor');
    await rooms.drain(); await new Promise(done => setTimeout(done, 20));
    assert.equal(stopped.length, 1, 'the skipped turn was stopped');
    assert.deepEqual(wakes.map(w => w.session), [builder, reviewer, tutor]);
    await page.getByText('Reviewer was skipped', { exact: true }).waitFor();

    // 5. Tutor raises its hand: the round waits, a band and a card in the thread, and an Inbox card.
    rooms.needsYou(room.id, { roomId: room.id, question: 'Should the lease become a practice exercise for you before the fix merges?', requestId: randomUUID() }, tutor);
    for (const w of wakes) if (w.session === tutor) live.delete(w.requestId);
    const hand = rooms.detail(room.id).needsYou!;
    assert.equal(rooms.detail(room.id).pausedReason, `needs-you:${tutor}`);
    assert.ok(hand.cardId, 'an Inbox card was made');
    assert.ok(bench.service.attention.list().some(card => card.id === hand.cardId && !card.closed), 'the card is open in Inbox');
    await page.locator('.group-hand').filter({ hasText: 'Tutor needs you.' }).waitFor();
    await page.locator('[data-needs-you="open"]').waitFor();
    if (!phone) await page.getByText('1 needs you', { exact: true }).waitFor();
    await capture(page, 'group-hand', width, theme);

    // 6. Answer from the thread card: the composer gets the reply; sending clears the hand, closes the card, resumes.
    await page.locator('[data-needs-you="open"]').getByRole('button', { name: 'Answer', exact: true }).click();
    await wait(async () => (await composer.inputValue()).startsWith('@tutor '), 'Answer starts a reply to Tutor');
    await wait(async () => await page.evaluate(() => document.activeElement?.getAttribute('role')) === 'combobox', 'Answer focuses the composer');
    await composer.press('End'); await composer.pressSequentially('Yes, make it an exercise.');
    await composer.press('Enter'); await wait(() => rooms.detail(room.id).needsYou === null, 'the answer clears the hand');
    assert.equal(rooms.detail(room.id).pausedReason, null);
    assert.ok(bench.service.attention.get(hand.cardId!).closed, 'the Inbox card closes');
    await rooms.drain();
    assert.deepEqual(wakes.map(w => w.session), [builder, reviewer, tutor, tutor], 'the round resumes with Tutor');
    await page.locator('.group-hand').waitFor({ state: 'detached' });

    // 7. Stop Tutor's reply from the thread; a new message gives it the turn again; its reply passes muted Scout.
    await page.getByRole('button', { name: 'Stop Tutor’s reply', exact: true }).click();
    await page.getByText('You stopped Tutor\'s reply', { exact: true }).waitFor();
    assert.equal(stopped.length, 2);
    await composer.fill('Shorter, please: one line.'); await composer.press('Enter');
    await wait(async () => await composer.inputValue() === ''); await rooms.drain();
    assert.equal(wakes.at(-1)!.session, tutor);
    reply(room.id, tutor, 'Yes: I will turn the lease test into an exercise. @reviewer please check the timeout.');
    await rooms.drain();
    assert.equal(wakes.filter(w => w.session === scout).length, 0, 'muted Scout is skipped');
    assert.equal(rooms.detail(room.id).speakingSessionId, null, 'the round ended');
    await page.getByText('Scout is muted and was skipped', { exact: true }).waitFor();
    await capture(page, 'group-mute', width, theme);

    // 8. Pause and Resume.
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await wait(() => rooms.detail(room.id).pausedReason === 'paused-by-you', 'Pause');
    await page.getByText('You paused the group. Resume to go on.', { exact: true }).waitFor();
    await capture(page, 'group-paused', width, theme);
    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    await wait(() => rooms.detail(room.id).pausedReason === null, 'Resume');
    await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    if (!phone) { await openOrder(); await capture(page, 'group-order', width, theme); }
    else { await openOrder(); await capture(page, 'group-order', width, theme); await closeOrder(); }
    assert.equal(bench.turns.length, 0, 'no native engine was started');
    await context.close();
  }
  assert.deepEqual(errors, []); console.log(`agent-group-v4: ${scenes} scenes pass; 1440 light/dark and 390 light; no native turns.`);
} finally { await browser?.close(); await bench.stop(); }
