import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { NativeApps } from '../server/native-apps';
import { NativeChat, NativeChatError, type NativeChatDeps } from '../server/native-chat';
import type { NativeDriver, NativeDriverInput } from '../server/native-chat-drivers';
import type { AgentSession } from '../shared/contracts';
import { DESKTOP_FINISH_WAIT_MS, DESKTOP_WAIT_EXPIRED, finishDeadline, takeoverPhase } from '../server/desktop-takeover';

// #335: the Board takes a Desktop-held conversation over and runs the turn itself. Synthetic files and fakes only:
// no real `claude`, no real ~/.claude, no process is signalled (the release is a stub here; native-release.test.ts tests it).

const until = async (check: () => boolean | Promise<boolean>) => { for (let i = 0; i < 300; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 10)); } assert.ok(await check()); };

test('the ownership state machine: free, take over an idle Desktop, wait for a busy one, then stop waiting at the limit', () => {
  const now = 1_000_000;
  assert.equal(takeoverPhase({ owner: 'none', now }), 'free');
  assert.equal(takeoverPhase({ owner: 'board', now }), 'free');
  assert.equal(takeoverPhase({ owner: 'desktop', desktopStatus: 'idle', now }), 'take-over');
  assert.equal(takeoverPhase({ owner: 'desktop', now }), 'take-over', 'an unknown status is checked again by the release itself');
  assert.equal(takeoverPhase({ owner: 'desktop', desktopStatus: 'busy', now }), 'finishing');
  assert.equal(takeoverPhase({ owner: 'desktop', hold: 'NATIVE_TURN_RUNNING', waitingSince: now - 1000, now }), 'finishing');
  assert.equal(takeoverPhase({ owner: 'desktop', hold: 'NATIVE_BACKGROUND_WORK', waitingSince: now, now }), 'finishing');
  assert.equal(takeoverPhase({ owner: 'desktop', hold: 'NATIVE_TURN_RUNNING', waitingSince: now - DESKTOP_FINISH_WAIT_MS, now }), 'expired');
  assert.equal(takeoverPhase({ owner: 'desktop', desktopStatus: 'busy', waitingSince: now - 5000, now, limitMs: 5000 }), 'expired');
  assert.equal(takeoverPhase({ owner: 'terminal', now }), 'refused', 'a terminal is never closed');
  assert.equal(takeoverPhase({ owner: 'unknown', now }), 'refused');
  assert.equal(finishDeadline('NATIVE_TURN_RUNNING', now), now + DESKTOP_FINISH_WAIT_MS);
  assert.equal(finishDeadline('NATIVE_HELD_IN_CLAUDE', now), null);
  assert.equal(finishDeadline('NATIVE_TURN_RUNNING', null), null);
});

/** A Desktop-held conversation: `desktop` says what Desktop does now; the release ends it only when it is idle. */
async function fixture(extra: Partial<NativeChatDeps> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'takeover-')), path = join(root, 'session.jsonl'), nativeId = randomUUID(), id = `claude:${nativeId}`, db = new DatabaseSync(':memory:');
  await writeFile(path, `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-desktop', content: [{ type: 'text', text: 'Earlier' }] } })}\n`);
  const session = { id, nativeId, provider: 'claude', directory: root, title: 'Coach', spawnedBy: null } as AgentSession;
  const world = { desktop: 'idle' as 'idle' | 'busy' | 'gone', releases: 0, inbox: [] as string[], inputs: [] as NativeDriverInput[] };
  const driver: NativeDriver = async input => { world.inputs.push(input); input.onPid(process.pid); input.onText('first token'); return { status: 'completed' }; };
  const chat = new NativeChat(db, { home: root, dataDir: root, demo: false, port: 47831, config: { sessionRoots: [] } } as never, new NativeApps(root), {
    reference: async selected => selected === id ? { session, path } : null,
    settings: async () => ({ sandbox: 'read-only', claudePermission: 'default', model: 'claude-opus-desktop', effort: 'high' }),
    owner: async (_p, _n, pids) => world.desktop !== 'gone' ? { owner: 'desktop', reason: 'NATIVE_OWNED_ELSEWHERE', pids: [4242] } : { owner: pids.size ? 'board' : 'none', reason: null, pids: [...pids] },
    openTerminal: async () => { throw Error('No terminal'); }, retained: () => {}, blocked: () => false, waitRetryMs: 20,
    desktopInbox: { held: async () => world.desktop !== 'gone', post: async (_id, text) => { world.inbox.push(text); return { ok: true }; } },
    ...extra,
  }, driver);
  (chat as unknown as { freeThread: () => Promise<boolean> }).freeThread = async () => {
    if (world.desktop === 'gone') return false;
    if (world.desktop === 'busy') throw new NativeChatError('NATIVE_TURN_RUNNING');
    world.releases++; world.desktop = 'gone'; return true;
  };
  return { id, chat, db, world, binding: () => JSON.parse((db.prepare('SELECT payload FROM native_chat_bindings WHERE id=?').get(id) as { payload: string }).payload),
    close: async () => { await chat.shutdown(); db.close(); await rm(root, { recursive: true, force: true }); } };
}

test('Desktop idle: Send takes the conversation over at once and runs his exact words here, with no inbox line', async () => {
  const f = await fixture();
  try {
    const before = await f.chat.snapshot(f.id);
    assert.equal(before.owner, 'desktop');
    assert.deepEqual(before.settings, { model: 'claude-opus-desktop', effort: 'high', permissions: 'default' }, 'the composer shows what Desktop runs with');
    await f.chat.dispatch(f.id, { requestId: randomUUID(), text: 'Hello Coach from the Board' });
    await until(() => f.world.inputs.length === 1);
    assert.equal(f.world.releases, 1, 'the idle Desktop process ended first');
    assert.deepEqual(f.world.inbox, [], 'nothing went to the Desktop inbox');
    assert.equal(f.world.inputs[0].text, 'Hello Coach from the Board', 'his words, exactly: no header, no wrapper');
    assert.equal(f.world.inputs[0].nativeId, f.id.slice('claude:'.length), 'the same session');
    assert.equal(f.world.inputs[0].settings.model, 'claude-opus-desktop'); assert.equal(f.world.inputs[0].settings.effort, 'high');
    await until(async () => (await f.chat.snapshot(f.id)).turn?.status === 'completed');
    const after = await f.chat.snapshot(f.id);
    assert.equal(after.turn?.closedInClaude, true); assert.equal(after.turn?.reply, 'first token');
    assert.equal(after.deliveries?.length, 0, 'no Desktop delivery to follow, so no history re-read for it');
  } finally { await f.close(); }
});

test('Desktop busy: the message waits ("Finishing in Desktop"), bounded, then the Board takes over once Desktop is idle', async () => {
  const f = await fixture();
  try {
    f.world.desktop = 'busy';
    const sentAt = Date.now();
    await f.chat.dispatch(f.id, { requestId: randomUUID(), text: 'After your turn' });
    await until(async () => (await f.chat.snapshot(f.id)).queueHold === 'NATIVE_TURN_RUNNING');
    const waiting = await f.chat.snapshot(f.id);
    assert.equal(waiting.turn, null); assert.equal(f.world.inputs.length, 0, 'never two writers: nothing runs while Desktop works');
    const until_ = Date.parse(waiting.holdUntil!);
    assert.ok(until_ >= sentAt + DESKTOP_FINISH_WAIT_MS && until_ <= Date.now() + DESKTOP_FINISH_WAIT_MS, 'the wait ends ten minutes after it began');
    await new Promise(r => setTimeout(r, 120));
    assert.equal(f.binding().queueHoldSince, Date.parse(waiting.holdUntil!) - DESKTOP_FINISH_WAIT_MS, 'each new look keeps the first wait time');
    f.world.desktop = 'idle';
    await until(() => f.world.inputs.length === 1);
    assert.equal(f.world.releases, 1); assert.equal(f.world.inputs[0].text, 'After your turn'); assert.deepEqual(f.world.inbox, []);
  } finally { await f.close(); }
});

test('Desktop stays busy past the limit: the Board stops waiting; the message stays for "Send now", which waits again from zero', async () => {
  const f = await fixture();
  try {
    f.world.desktop = 'busy';
    const requestId = randomUUID();
    await f.chat.dispatch(f.id, { requestId, text: 'Long wait' });
    await until(async () => (await f.chat.snapshot(f.id)).queueHold === 'NATIVE_TURN_RUNNING');
    // Ten minutes and one second have passed since the wait began.
    const binding = f.binding();
    f.db.prepare('UPDATE native_chat_bindings SET payload=? WHERE id=?').run(JSON.stringify({ ...binding, queueHoldSince: Date.now() - DESKTOP_FINISH_WAIT_MS - 1000 }), f.id);
    await until(async () => (await f.chat.snapshot(f.id)).queueHold === DESKTOP_WAIT_EXPIRED);
    const expired = await f.chat.snapshot(f.id);
    assert.equal(expired.queue.length, 1); assert.equal(expired.queue[0].sending, undefined, 'it waits for you now');
    assert.equal(expired.holdUntil, null); assert.equal(f.world.inputs.length, 0);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(f.world.inputs.length, 0, 'no more looks after the limit');
    // "Send now": a new bounded wait, and the turn runs once Desktop lets go.
    await f.chat.sendQueued(f.id, requestId);
    assert.equal((await f.chat.snapshot(f.id)).queueHold, 'NATIVE_TURN_RUNNING');
    f.world.desktop = 'idle';
    await until(() => f.world.inputs.length === 1);
    assert.equal(f.world.inputs[0].text, 'Long wait');
  } finally { await f.close(); }
});

test('"Send to Desktop" keeps the inbox route, and its failure never turns into a Board turn', async () => {
  const f = await fixture();
  try {
    await f.chat.dispatch(f.id, { requestId: randomUUID(), text: 'For Desktop only', delivery: 'desktop' });
    await until(() => f.world.inbox.length === 1);
    assert.match(f.world.inbox[0], /\nFor Desktop only$/);
    assert.equal(f.world.inputs.length, 0); assert.equal(f.world.releases, 0, 'Desktop keeps its chat');
  } finally { await f.close(); }
});
