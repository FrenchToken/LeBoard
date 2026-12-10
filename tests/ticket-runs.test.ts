import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { buildClearTicketSpecPrompt, parseAgentTagFromText } from '../shared/ticket-runs';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boundTicketThread, TicketRunDispatcher, TicketRunsStore } from '../server/ticket-runs';
import type { BoardService } from '../server/service';
import type { T3ThreadHub } from '../server/t3-threads';

test('parseAgentTagFromText detects @coach, @tutor, @new, @subagent and @room tags', () => {
  assert.deepEqual(parseAgentTagFromText('Fix login flow @coach please'), {
    raw: '@coach',
    targetKind: 'role',
    targetId: 'coach',
    label: 'Coach',
  });
  assert.deepEqual(parseAgentTagFromText('Refactor parser @subagent'), {
    raw: '@subagent',
    targetKind: 't3-new',
    executionMode: 'subagent',
    label: 'New sub-agent',
  });
  assert.deepEqual(parseAgentTagFromText('Discuss spec @room:arch'), {
    raw: '@room:arch',
    targetKind: 'room',
    targetId: 'arch',
    label: 'Room arch',
  });
  assert.equal(parseAgentTagFromText('Plain ticket with email foo@coach.com'), null);
});

test('buildClearTicketSpecPrompt produces structured brief for direct and subagent modes', () => {
  const direct = buildClearTicketSpecPrompt({
    ticketId: 'local:1',
    title: 'Fix EO/IR crop alignment',
    body: '## Goal\nAlign thermal and RGB crops.',
    boardUrl: 'http://127.0.0.1:47831/work/item/local%3A1',
    projectName: 'Meridian AI',
    due: '2026-12-04',
    executionMode: 'direct',
  });
  assert.match(direct, /# Ticket to execute: Fix EO\/IR crop alignment/);
  assert.match(direct, /Execution mode: Direct Run/);
  assert.match(direct, /Align thermal and RGB crops/);

  const sub = buildClearTicketSpecPrompt({
    ticketId: 'local:1',
    title: 'Fix EO/IR crop alignment',
    body: '',
    boardUrl: 'http://127.0.0.1:47831/work/item/local%3A1',
    executionMode: 'subagent',
  });
  assert.match(sub, /Execution mode: Dedicated Sub-Agent/);
  assert.match(sub, /Spawn a focused sub-agent/);
});

test('TicketRunDispatcher runs immediately (new T3 agent, sub-agent, role, room, existing thread) and schedules future runs', async () => {
  const db = new DatabaseSync(':memory:');
  let nowMs = Date.parse('2026-12-02T18:00:00.000Z');
  const clock = () => new Date(nowMs);
  const store = new TicketRunsStore(db, clock);

  const tasks = [
    {
      id: 'local:task-1',
      title: 'Fix Clicky nav highlight',
      body: 'Initial thin body',
      status: 'To do',
      source: 'local' as const,
      url: null,
      repository: null,
      labels: [],
      assignees: [],
      updatedAt: clock().toISOString(),
      threadIds: [],
      localProjectId: 'proj-1',
      due: '2026-12-05',
    },
  ];

  const createdThreads: Array<{ projectId: string; prompt: string; title?: string }> = [];
  const sentMessages: Array<{ threadId: string; text: string }> = [];
  const roleMessages: Array<{ role: string; text: string }> = [];
  const roomMessages: Array<{ roomId: string; text: string }> = [];

  const fakeService = {
    store: {
      tasks: () => tasks,
      updateTask: (id: string, patch: { body?: string; status?: string }) => {
        const t = tasks.find((x) => x.id === id);
        if (!t) return null;
        if (patch.body !== undefined) t.body = patch.body;
        if (patch.status !== undefined) t.status = patch.status;
        return t;
      },
      workProjects: {
        snapshot: () => ({
          projects: [{ id: 'proj-1', slug: 'master-board', title: 'LeBoard', archived: false }],
        }),
      },
    },
    workBoard: { list: () => [] },
    workspaceView: { invalidate: () => undefined },
    payloads: { invalidate: () => undefined },
    personalAgents: {
      all: () => [
        { role: 'coach', status: 'idle', enabled: true },
        { role: 'tutor', status: 'idle', enabled: true },
      ],
      humanMessage: (role: string, payload: { requestId: string; text: string }) => {
        roleMessages.push({ role, text: payload.text });
        return { id: payload.requestId };
      },
    },
    rooms: {
      list: () => [{ id: 'room-1', title: 'Architecture', status: 'open', messageCount: 3, members: [{ name: 'Coach' }] }],
      post: (roomId: string, payload: { requestId: string; text: string }) => {
        roomMessages.push({ roomId, text: payload.text });
        return { id: payload.requestId };
      },
    },
    snapshot: async () => ({ tickets: [] }),
  } as unknown as BoardService;

  const fakeT3Hub = {
    overview: async () => ({
      engine: { state: 'connected' },
      canOperate: true,
      projects: [{ id: 't3-mb', title: 'master-board' }],
      providers: [
        { id: 'prov-1', provider: 'antigravity', label: 'Antigravity', enabled: true, models: [{ slug: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
      ],
      threads: [
        {
          id: 't3-existing-1',
          title: 'Active worker',
          projectId: 't3-mb',
          projectName: 'master-board',
          provider: 'antigravity',
          model: 'gemini-4-neon',
          working: false,
          waitingForApproval: false,
          archived: false,
          updatedAt: clock().toISOString(),
        },
      ],
    }),
    createThread: async (input: { projectId: string; prompt: string; title?: string }) => {
      createdThreads.push(input);
      return { threadId: `t3-new-${createdThreads.length}` };
    },
    sendMessage: async (threadId: string, input: { text: string }) => {
      sentMessages.push({ threadId, text: input.text });
      return { threadId, messageId: 'm1' };
    },
  } as unknown as T3ThreadHub;

  const dispatcher = new TicketRunDispatcher(fakeService, store, () => fakeT3Hub, () => 'http://127.0.0.1:47831', clock);

  // 1. Unified targets snapshot
  const targets = await dispatcher.targets();
  assert.equal(targets.t3Connected, true);
  assert.equal(targets.roles.length, 2);
  assert.equal(targets.rooms.length, 1);
  assert.equal(targets.t3Threads.length, 1);

  // 2. Immediate run with new T3 sub-agent + updated clear spec (persists spec & promotes status!)
  const req1 = randomUUID();
  const res1 = await dispatcher.runOrSchedule('local:task-1', {
    requestId: req1,
    targetKind: 't3-new',
    executionMode: 'subagent',
    spec: '## Goal\nFix sidebar highlight cleanly.\n\n## Done when\nUnit + E2E green.',
  });
  assert.equal(res1.replayed, false);
  assert.equal(res1.run.status, 'dispatched');
  assert.equal(res1.run.dispatchedThreadId, 't3-new-1');
  assert.equal(res1.run.dispatchedUrl, '/agents/t3-new-1');
  assert.equal(tasks[0]!.status, 'In progress');
  assert.match(tasks[0]!.body, /Fix sidebar highlight cleanly/);
  assert.match(createdThreads[0]!.title ?? '', /^\[Sub-agent\] Fix Clicky nav highlight/);
  assert.match(createdThreads[0]!.prompt, /Execution mode: Dedicated Sub-Agent/);

  // 2b. Idempotent replay
  const replay1 = await dispatcher.runOrSchedule('local:task-1', {
    requestId: req1,
    targetKind: 't3-new',
    executionMode: 'subagent',
  });
  assert.equal(replay1.replayed, true);
  assert.equal(createdThreads.length, 1);

  // 3. Immediate run on existing T3 thread, role Coach, and Room
  const resThread = await dispatcher.runOrSchedule('local:task-1', {
    targetKind: 't3-thread',
    targetId: 't3-existing-1',
    targetLabel: 'Active worker',
  });
  assert.equal(resThread.run.status, 'dispatched');
  assert.equal(sentMessages.length, 1);

  const resRole = await dispatcher.runOrSchedule('local:task-1', {
    targetKind: 'role',
    targetId: 'coach',
  });
  assert.equal(resRole.run.status, 'dispatched');
  assert.equal(resRole.run.dispatchedUrl, '/main-agents/role%3Acoach');
  assert.equal(roleMessages.length, 1);

  const resRoom = await dispatcher.runOrSchedule('local:task-1', {
    targetKind: 'room',
    targetId: 'room-1',
  });
  assert.equal(resRoom.run.status, 'dispatched');
  assert.equal(roomMessages.length, 1);

  // 4. Scheduled run for future date -> waits until due, then drains automatically!
  const scheduledRes = await dispatcher.runOrSchedule('local:task-1', {
    targetKind: 'role',
    targetId: 'tutor',
    scheduledFor: '2026-12-03T09:00:00.000Z',
  });
  assert.equal(scheduledRes.run.status, 'scheduled');
  assert.equal(roleMessages.length, 1); // NOT sent yet!

  assert.equal(await dispatcher.drainDueScheduled(), 0);
  nowMs = Date.parse('2026-12-03T09:05:00.000Z');
  assert.equal(await dispatcher.drainDueScheduled(), 1);
  assert.equal(roleMessages.length, 2);
  assert.equal(store.get(scheduledRes.run.id)?.status, 'dispatched');

  // 5. Cancel a scheduled run
  const sched2 = await dispatcher.runOrSchedule('local:task-1', {
    targetKind: 'role',
    targetId: 'coach',
    scheduledFor: '2026-12-04T09:00:00.000Z',
  });
  const cancelled = dispatcher.cancel(sched2.run.id);
  assert.equal(cancelled.status, 'cancelled');
});

test('Run sends the saved ticket to its creator once. A delegation stays with its parent and the note stays out of the ticket.', async () => {
  const db = new DatabaseSync(':memory:');
  const creator = { sessionId: 't3:parent-thread', name: 'Atlas' };
  const row = { id: 'todo:optics', due: null, title: 'Update the optics inventory', why: 'Explain the change', doneWhen: 'All parts listed', createdBy: creator, runMode: 'subagent' };
  const sent: { id: string; text: string }[] = [];
  const hub = {
    sendMessage: async (id: string, input: { text: string }) => { sent.push({ id, text: input.text }); },
  } as unknown as T3ThreadHub;
  const service = {
    runtime: { home: '' }, store: { tasks: () => [], workProjects: { snapshot: () => ({ projects: [] }) } },
    workBoard: { list: () => [row, { ...row, id: 'todo:unowned', createdBy: null }] },
    work: { creatorAssignment: () => null }, workItems: { body: () => 'Use the modified specification.' },
  } as unknown as BoardService;
  const dispatcher = new TicketRunDispatcher(service, new TicketRunsStore(db), () => hub, () => 'http://localhost:3000');
  const input = { targetKind: 'creator', requestId: '1c41245c-a076-4371-83f8-cdc6d8dfe284', message: 'Include the diagrams.' };
  try {
    const [first, second] = await Promise.all([dispatcher.runOrSchedule(row.id, input), dispatcher.runOrSchedule(row.id, input)]);
    assert.equal(first.run.id, second.run.id);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.id, 'parent-thread');
    assert.match(sent[0]!.text, /modified specification/);
    assert.match(sent[0]!.text, /Include the diagrams/);
    assert.match(sent[0]!.text, /child conversation link/);
    assert.equal(first.run.dispatchedUrl, '/agents/parent-thread');
    await assert.rejects(dispatcher.runOrSchedule('todo:unowned', { targetKind: 'creator' }), { code: 'TICKET_CREATOR_UNKNOWN' });
    assert.equal(sent.length, 1);
  } finally { db.close(); }
});

test('creator lookup follows a single provider binding and refuses ambiguous ownership', () => {
  const home = mkdtempSync(join(tmpdir(), 'ticket-creator-'));
  try {
    assert.equal(boundTicketThread(home, 'codex:abc'), null);
    const dir = join(home, '.t3', 'userdata');
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, 'statev2.sqlite'));
    try {
      db.exec('CREATE TABLE orchestration_v2_projection_provider_threads(thread_id TEXT, driver TEXT, payload_json TEXT)');
      const add = db.prepare('INSERT INTO orchestration_v2_projection_provider_threads VALUES(?,?,?)');
      const payload = JSON.stringify({ nativeThreadRef: { nativeId: 'abc' } });
      add.run('atlas-chat', 'codex', payload);
      add.run('other-chat', 'claudeAgent', payload);
      assert.equal(boundTicketThread(home, 'codex:abc'), 'atlas-chat');
      add.run('another-codex-chat', 'codex', payload);
      assert.throws(() => boundTicketThread(home, 'codex:abc'), { code: 'TICKET_CREATOR_AMBIGUOUS' });
    } finally { db.close(); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('legacy schedules retain their identity and destination after upgrading the run store', () => {
  const db = new DatabaseSync(':memory:');
  try {
    new TicketRunsStore(db);
    const schema = String(db.prepare("SELECT sql FROM sqlite_master WHERE name='ticket_runs'").get()!.sql);
    db.exec('DROP TABLE ticket_runs');
    db.exec(schema.replace(",'session'", ''));
    db.prepare(`INSERT INTO ticket_runs(id,request_id,ticket_id,ticket_title,target_kind,target_id,target_label,status,scheduled_for,created_at,updated_at)
      VALUES('legacy','original','local:old','Old ticket','t3-thread','old-thread','Atlas','scheduled',?,?,?)`).run('2027-01-03', '2026-12-01', '2026-12-01');
    const migrated = new TicketRunsStore(db);
    assert.equal(migrated.byRequestId('original')?.targetId, 'old-thread');
    assert.equal(migrated.get('legacy')?.scheduledFor, '2027-01-03');
    assert.equal(new TicketRunsStore(db).list().length, 1);
  } finally { db.close(); }
});
