import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AgentRooms, type RoomTransport } from '../server/rooms';
import { compositeRoomTransport, T3RoomTransport, type T3RoomHub } from '../server/room-t3';
import type { T3ThreadView, T3Timeline, T3TimelineRow } from '../shared/t3-chat';

class FakeT3Hub implements T3RoomHub {
  timelines = new Map<string, T3Timeline>();
  listeners = new Map<string, Set<(view: T3ThreadView) => void>>();
  sent: { threadId: string; text: string; dispatchMode?: string; messageId: string }[] = [];
  stopped: string[] = [];

  seed(threadId: string, rows: T3TimelineRow[] = [], opts: { working?: boolean; waitingForApproval?: boolean } = {}) {
    this.timelines.set(threadId, {
      threadId,
      title: threadId,
      projectId: 'proj-1',
      projectName: 'La Régie',
      sequence: rows.length,
      working: opts.working ?? false,
      activeRunId: opts.working ? 'run-0' : null,
      waitingForApproval: opts.waitingForApproval ?? false,
      rows: [...rows],
    });
  }

  emit(threadId: string, updater: (t: T3Timeline) => T3Timeline) {
    const cur = this.timelines.get(threadId);
    if (!cur) throw new Error(`Missing thread ${threadId}`);
    const next = updater(cur);
    this.timelines.set(threadId, next);
    const view: T3ThreadView = { threadId, engine: { state: 'connected' }, timeline: next };
    for (const fn of [...(this.listeners.get(threadId) ?? [])]) fn(view);
  }

  async snapshot(threadId: string): Promise<T3ThreadView> {
    const timeline = this.timelines.get(threadId) ?? null;
    if (!timeline) {
      return { threadId, engine: { state: 'not-connected', reason: 'unreachable', message: 'offline' }, timeline: null };
    }
    return { threadId, engine: { state: 'connected' }, timeline };
  }

  subscribe(threadId: string, listener: (view: T3ThreadView) => void): () => void {
    const set = this.listeners.get(threadId) ?? new Set();
    set.add(listener);
    this.listeners.set(threadId, set);
    const cur = this.timelines.get(threadId);
    if (cur) listener({ threadId, engine: { state: 'connected' }, timeline: cur });
    return () => { set.delete(listener); };
  }

  async sendMessage(threadId: string, input: { text: string; dispatchMode?: 'start_immediately' | 'queue_after_active' | 'steer_active' }) {
    const messageId = `msg:${randomUUID()}`;
    this.sent.push({ threadId, text: input.text, dispatchMode: input.dispatchMode, messageId });
    return { ok: true as const, threadId, messageId };
  }

  async stopThread(threadId: string) {
    this.stopped.push(threadId);
    this.emit(threadId, t => ({ ...t, working: false, activeRunId: null, waitingForApproval: false }));
    return { ok: true as const, threadId };
  }
}

function makeRoomEnv() {
  const db = new DatabaseSync(':memory:');
  const hub = new FakeT3Hub();
  let rooms!: AgentRooms;
  const t3 = new T3RoomTransport({
    getHub: () => hub,
    onUpdate: () => { void rooms.drain().catch(() => undefined); },
  });
  const legacyCalls: string[] = [];
  const legacy: RoomTransport = {
    wake: async id => { legacyCalls.push(id); return 'queued'; },
    status: () => 'queued',
    withdraw: () => {},
    turn: () => null,
  };
  const cardsAsked: string[] = [];
  rooms = new AgentRooms(db, compositeRoomTransport(legacy, t3), Date.now, {
    cards: {
      ask: input => { cardsAsked.push(input.question); return `card-${cardsAsked.length}`; },
      open: () => true,
      close: () => {},
    },
  });
  return { db, hub, rooms, t3, legacyCalls, cardsAsked };
}

test('T3 WhatsApp group: charter (Altitude/Depth/Judge/Range), role, reply quote, streaming, and known-bad stale-reply guard', async () => {
  const { hub, rooms, t3 } = makeRoomEnv();
  // Known-bad control: thread ALREADY has a prior assistant message before the group wake!
  hub.seed('thread:builder', [
    { kind: 'message', id: 'old-u1', runId: 'r0', role: 'user', text: 'Earlier task', streaming: false, createdAt: null, updatedAt: null },
    { kind: 'message', id: 'old-a1', runId: 'r0', role: 'assistant', text: 'STALE PRE-SEND REPLY THAT MUST NEVER BE CAPTURED', streaming: false, createdAt: null, updatedAt: null },
  ]);
  hub.seed('thread:judge', []);

  const created = rooms.create(
    {
      title: 'Altitude · Depth · Range Squad',
      mode: 'round',
      charter: {
        altitude: 'Ship a reliable multi-agent WhatsApp group that improves decision quality',
        depth: 'Read server/rooms.ts and server/t3-threads.ts raw, never guess',
        judge: 'Automated node:test suite + live Playwright check on http://127.0.0.1:47831',
        range: 'Builder proposes code; Judge tries to break it with a known-bad control',
      },
      members: [
        { sessionId: 't3:thread:builder', join: 'direct', role: 'Builder', provider: 'claude', model: 'claude-opus-4-6' },
        { sessionId: 't3:thread:judge', join: 'direct', role: 'Outside Judge', provider: 'codex', model: 'gpt-5.4' },
      ],
      requestId: randomUUID(),
    },
    new Map([
      ['t3:thread:builder', 'Builder Claude'],
      ['t3:thread:judge', 'Judge Codex'],
    ]),
  );

  assert.equal(created.goal, 'Ship a reliable multi-agent WhatsApp group that improves decision quality');
  assert.equal(created.charter.depth, 'Read server/rooms.ts and server/t3-threads.ts raw, never guess');
  assert.equal(created.charter.judge, 'Automated node:test suite + live Playwright check on http://127.0.0.1:47831');
  assert.equal(created.members[0]!.role, 'Builder');
  assert.equal(created.members[0]!.provider, 'claude');
  assert.equal(created.members[0]!.chatPath, '/agents/thread%3Abuilder');
  assert.equal(created.members[1]!.provider, 'codex');

  // Post message #1 then reply-quote #1 in message #2 (or post #1 first with free/round)
  const msg1 = rooms.post(created.id, { text: 'Let us audit the transport state machine.', requestId: randomUUID() });
  await rooms.drain();

  // Builder was woken with full charter + role + roster!
  assert.equal(hub.sent.length, 1);
  assert.equal(hub.sent[0]!.threadId, 'thread:builder');
  assert.match(hub.sent[0]!.text, /Role: Builder/);
  assert.match(hub.sent[0]!.text, /Depth \(raw sources & methods\): Read server\/rooms\.ts/);
  assert.match(hub.sent[0]!.text, /Outside judge \(verification\): Automated node:test/);
  assert.match(hub.sent[0]!.text, /@builder \[Builder\], @judge \[Outside Judge\]/);

  // Known-bad check: emit an unrelated idle snapshot BEFORE our user message appears -> MUST NOT capture stale reply!
  hub.emit('thread:builder', t => ({ ...t, working: false }));
  await rooms.drain();
  assert.equal(rooms.detail(created.id).messages.length, 1, 'Stale pre-send assistant message must NEVER be captured');

  // Now our user message arrives and Builder streams partial reply
  const sentMsgId = hub.sent[0]!.messageId;
  hub.emit('thread:builder', t => ({
    ...t,
    working: true,
    activeRunId: 'run-1',
    rows: [
      ...t.rows,
      { kind: 'message', id: sentMsgId, runId: 'run-1', role: 'user', text: hub.sent[0]!.text, streaming: false, createdAt: null, updatedAt: null },
      { kind: 'message', id: 'a-live-1', runId: 'run-1', role: 'assistant', text: 'Checking baseline rows...', streaming: true, createdAt: null, updatedAt: null },
    ],
  }));
  const midDetail = rooms.detail(created.id);
  assert.equal(midDetail.members[0]!.turn, 'thinking');
  assert.equal(midDetail.members[0]!.streamingText, 'Checking baseline rows...');

  // Builder finishes -> auto-posted to group AND Round mode immediately wakes Judge!
  hub.emit('thread:builder', t => ({
    ...t,
    working: false,
    activeRunId: null,
    rows: t.rows.map(r => (r.kind === 'message' && r.id === 'a-live-1' ? { ...r, streaming: false, text: 'I verified inspectPostSendRows slices strictly after sentUserMessageId.' } : r)),
  }));
  await rooms.drain();

  const afterBuilder = rooms.detail(created.id);
  assert.equal(afterBuilder.messages.length, 2);
  assert.equal(afterBuilder.messages[1]!.text, 'I verified inspectPostSendRows slices strictly after sentUserMessageId.');
  assert.equal(hub.sent.length, 2, 'Round mode must automatically wake Judge after Builder replies');
  assert.equal(hub.sent[1]!.threadId, 'thread:judge');
  assert.match(hub.sent[1]!.text, /I verified inspectPostSendRows slices strictly after sentUserMessageId/);

  // Judge waits for approval -> turn shows needs-input
  const judgeSentId = hub.sent[1]!.messageId;
  hub.emit('thread:judge', t => ({
    ...t,
    working: true,
    waitingForApproval: true,
    rows: [{ kind: 'message', id: judgeSentId, runId: 'run-2', role: 'user', text: hub.sent[1]!.text, streaming: false, createdAt: null, updatedAt: null }],
  }));
  assert.equal(rooms.detail(created.id).members[1]!.turn, 'needs-input');

  // Judge completes
  hub.emit('thread:judge', t => ({
    ...t,
    working: false,
    waitingForApproval: false,
    rows: [
      ...t.rows,
      { kind: 'message', id: 'judge-a1', runId: 'run-2', role: 'assistant', text: 'Verified: known-bad stale reply test passes.', streaming: false, createdAt: null, updatedAt: null },
    ],
  }));
  await rooms.drain();

  const afterRound = rooms.detail(created.id);
  assert.equal(afterRound.messages.length, 3);
  assert.equal(afterRound.speakingSessionId, null, 'Round should complete after final member');

  // Reply-to-message quote persisted and injected into next prompt
  const quotedPost = rooms.post(created.id, { text: 'Double-check timeout handling too.', replyToSeq: msg1.seq, requestId: randomUUID() });
  assert.equal(quotedPost.replyToSeq, msg1.seq);
  await rooms.drain();
  assert.equal(hub.sent.length, 3);
  assert.match(hub.sent[2]!.text, /\[replying to #1 Owner \(human\): "Let us audit the transport state machine\."\]/);

  t3.dispose();
});

test('T3 WhatsApp group free mode: peer @mention handoff, [NEEDS_YOU] hand-raise, Stop, and composite legacy routing', async () => {
  const { hub, rooms, t3, legacyCalls, cardsAsked } = makeRoomEnv();
  hub.seed('thread:alpha', []);
  hub.seed('thread:beta', []);

  const room = rooms.create(
    {
      title: 'Free Handoff Group',
      mode: 'free',
      members: [
        { sessionId: 't3:thread:alpha', join: 'direct', role: 'Analyst', provider: 'gemini' },
        { sessionId: 't3:thread:beta', join: 'direct', role: 'Skeptic', provider: 'claude' },
      ],
      requestId: randomUUID(),
    },
    new Map([
      ['t3:thread:alpha', 'Alpha Gemini'],
      ['t3:thread:beta', 'Beta Claude'],
    ]),
  );

  // Owner mentions @alpha -> @alpha replies mentioning @beta -> @beta wakes automatically!
  rooms.post(room.id, { text: '@alpha analyze the raw numbers', requestId: randomUUID() });
  await rooms.drain();
  assert.equal(hub.sent.length, 1);
  assert.equal(hub.sent[0]!.threadId, 'thread:alpha');

  const alphaSentId = hub.sent[0]!.messageId;
  hub.emit('thread:alpha', t => ({
    ...t,
    working: false,
    rows: [
      { kind: 'message', id: alphaSentId, runId: 'r1', role: 'user', text: hub.sent[0]!.text, streaming: false, createdAt: null, updatedAt: null },
      { kind: 'message', id: 'a1', runId: 'r1', role: 'assistant', text: 'Numbers look solid. @beta can you attack our assumptions?', streaming: false, createdAt: null, updatedAt: null },
    ],
  }));
  await rooms.drain();

  assert.equal(hub.sent.length, 2, '@beta must be woken by @alpha mention in free mode');
  assert.equal(hub.sent[1]!.threadId, 'thread:beta');

  // @beta raises hand with [NEEDS_YOU] -> pauses group + creates Inbox card
  const betaSentId = hub.sent[1]!.messageId;
  hub.emit('thread:beta', t => ({
    ...t,
    working: false,
    rows: [
      { kind: 'message', id: betaSentId, runId: 'r2', role: 'user', text: hub.sent[1]!.text, streaming: false, createdAt: null, updatedAt: null },
      { kind: 'message', id: 'b1', runId: 'r2', role: 'assistant', text: '[NEEDS_YOU] Should we optimize for p99 latency or token cost first?', streaming: false, createdAt: null, updatedAt: null },
    ],
  }));
  await rooms.drain();

  const paused = rooms.detail(room.id);
  assert.ok(paused.needsYou, 'NEEDS_YOU prefix should raise hand');
  assert.equal(paused.needsYou!.question, 'Should we optimize for p99 latency or token cost first?');
  assert.equal(cardsAsked.length, 1);
  assert.ok(paused.pausedReason?.startsWith('needs-you:'));

  // Owner answers -> hand cleared, @alpha wakes and is stopped via stopMember
  rooms.post(room.id, { text: '@alpha Latency first.', requestId: randomUUID() });
  await rooms.drain();
  assert.equal(rooms.detail(room.id).needsYou, null);
  await rooms.stopMember(room.id, 't3:thread:alpha');
  assert.deepEqual(hub.stopped, ['thread:alpha']);

  // Charter & role update APIs
  const updatedCharter = rooms.setCharter(room.id, { altitude: 'Cut p99 below 200ms', judge: 'Load test with 50 concurrent users' });
  assert.equal(updatedCharter.charter.altitude, 'Cut p99 below 200ms');
  assert.equal(updatedCharter.charter.judge, 'Load test with 50 concurrent users');
  const updatedRole = rooms.setMember(room.id, 't3:thread:beta', { role: 'Latency Critic' });
  assert.equal(updatedRole.members.find(m => m.sessionId === 't3:thread:beta')?.role, 'Latency Critic');

  // Composite transport still routes legacy claude: sessions to legacy transport
  const legacyRoom = rooms.create(
    {
      title: 'Legacy',
      mode: 'free',
      members: [{ sessionId: 'claude:11111111-1111-4111-8111-111111111111', join: 'direct' }],
      requestId: randomUUID(),
    },
    new Map([['claude:11111111-1111-4111-8111-111111111111', 'Legacy Claude']]),
  );
  rooms.post(legacyRoom.id, { text: '@legacy ping', requestId: randomUUID() });
  await rooms.drain();
  assert.deepEqual(legacyCalls, ['claude:11111111-1111-4111-8111-111111111111']);

  t3.dispose();
});
