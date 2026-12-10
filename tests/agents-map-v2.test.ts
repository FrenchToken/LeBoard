import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { projectAgentsTeam } from '../server/agents-team';
import { AgentRooms, type RoomTransport } from '../server/rooms';
import { groupPickerRows } from '../src/lib/rooms';
import { levelOf, withinDepth, insidePolygon, layoutGroups, layoutMap } from '../src/components/agents/mapLayout';
import { busyNow, defaultJoin } from '../src/components/agents/dropToChat';
import type { AgentSession, WorkspaceSnapshot } from '../shared/contracts';
import type { MainAgentsSnapshot } from '../shared/main-agents';
import type { PersonalAgentSnapshot } from '../shared/personal-agents';
import type { TeamNode } from '../shared/agents-team';
import type { WorkSnapshot } from '../shared/work';

// #220, Agents Map v2: one entry per main agent, every main agent's helpers, depth, groups on the Map.
const now = '2026-11-15T10:00:00.000Z';
const session = (id: string, title: string, extra: Partial<AgentSession> = {}): AgentSession => ({ id, nativeId: id.split(':')[1] ?? id, title, provider: 'claude', source: 'claude', bridgeId: null,
  state: 'unknown', observation: 'history', observedAt: now, lastActivityAt: now, directory: null, branch: null, controllable: false, controlReason: null,
  capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [], ...extra });
const spawned = (parent: string) => ({ spawnedBy: { parentSessionId: parent, parentNativeId: parent, childRef: 'x', address: 'conversation' as const, relation: 'spawn' as const, source: 'Claude Agent tool_use and child sidecar' } });
const directory: MainAgentsSnapshot = { version: 1, entries: [
  { id: 'role:coach', label: 'Coach', backing: { kind: 'role', role: 'coach' }, sessionId: 'claude:coach-now', provider: 'claude', order: 0, removable: false },
  { id: 'role:tutor', label: 'Tutor', backing: { kind: 'role', role: 'tutor' }, sessionId: 'claude:tutor-now', provider: 'claude', order: 1, removable: false },
  { id: 'manager', label: 'Board manager', customLabel: true, backing: { kind: 'session', sessionId: 'claude:bm' }, sessionId: 'claude:bm', provider: 'claude', order: 2, removable: true },
] };
const roles = [{ role: 'tutor', sessions: [{ nativeId: 'tutor-now', retiredAt: null, reason: null }, { nativeId: 'tutor-lane', retiredAt: '2026-11-10T00:00:00.000Z', reason: 'background-lane' }], runs: [{ nativeId: 'tutor-run' }] }] as unknown as PersonalAgentSnapshot[];
const desktop = (current: string, previous: string[]) => ({ desktopConversation: { id: `local_${current}`, currentSessionId: current, previousSessionIds: previous, source: 'Claude Desktop session registry' } });
function crew() {
  const sessions = [
    session('claude:coach-now', 'Coach · La Régie', desktop('claude:coach-now', ['claude:coach-1', 'claude:coach-2', 'claude:coach-3'])),
    session('claude:coach-1', 'Coach · La Régie', { ...desktop('claude:coach-now', ['claude:coach-1', 'claude:coach-2', 'claude:coach-3']), lastActivityAt: '2026-11-14T09:00:00.000Z' }),
    session('claude:coach-2', 'Coach · La Régie', desktop('claude:coach-now', ['claude:coach-1', 'claude:coach-2', 'claude:coach-3'])),
    session('claude:coach-3', 'Coach · La Régie', desktop('claude:coach-now', ['claude:coach-1', 'claude:coach-2', 'claude:coach-3'])),
    session('claude:tutor-now', 'Tutor', { directory: '/role/tutor' }), session('claude:tutor-lane', 'Claude Code'), session('claude:tutor-run', 'Claude Code'),
    session('claude:tutor-plain', 'Tutor · La Régie', { directory: '/role/tutor' }),
    session('claude:tutor-fork', 'Tutor (fork)', { directory: '/role/tutor', desktopConversation: { id: 'local_fork', currentSessionId: 'claude:tutor-fork', previousSessionIds: [], source: 'registry', parent: { sessionId: 'claude:tutor-now', relation: 'fork' } } }),
    session('claude:bm', 'Board manager'),
    session('claude:coach-helper', 'Check the video facts', spawned('claude:coach-2')),
    session('claude:tutor-helper', 'Draw the attention figure', spawned('claude:tutor-lane')),
    session('claude:bm-helper', 'Build the map', spawned('claude:bm')),
    session('claude:bm-grandchild', 'Run the e2e', spawned('claude:bm-helper')),
    session('claude:other-now', 'Learning skills', desktop('claude:other-now', ['claude:other-old'])),
    session('claude:other-old', 'Learning skills', desktop('claude:other-now', ['claude:other-old'])),
  ];
  return projectAgentsTeam({ sessions, inputRequests: [], demo: false } as unknown as WorkspaceSnapshot, directory, { sessions: [] } as unknown as WorkSnapshot, roles, [], now);
}

test('sessions of the same main agent fold into one node; the picker lists each main agent once', () => {
  const team = crew(), ids = team.nodes.map(n => n.sessionId);
  for (const old of ['claude:coach-1', 'claude:coach-2', 'claude:coach-3', 'claude:tutor-lane', 'claude:tutor-run', 'claude:other-old']) assert.ok(!ids.includes(old), `${old} folds`);
  const coach = team.nodes.find(n => n.mainId === 'role:coach')!;
  assert.deepEqual([...coach.earlierSessionIds!].sort(), ['claude:coach-1', 'claude:coach-2', 'claude:coach-3']);
  assert.deepEqual([...team.nodes.find(n => n.mainId === 'role:tutor')!.earlierSessionIds!].sort(), ['claude:tutor-lane', 'claude:tutor-plain', 'claude:tutor-run'], 'role sessions and a plain session in the role folder');
  assert.ok(ids.includes('claude:tutor-fork'), 'a Desktop fork of the role stays its own conversation');
  assert.deepEqual(team.nodes.find(n => n.sessionId === 'claude:other-now')!.earlierSessionIds, ['claude:other-old']);
  assert.equal(team.nodes.filter(n => n.name.includes('Coach')).length, 1, 'one Coach');

  const sessions = [...['coach-now', 'coach-1', 'coach-2', 'coach-3', 'other-now', 'other-old', 'loose'].map(id => session(`claude:${id}`, id.startsWith('coach') ? 'Coach · La Régie' : id === 'loose' ? 'Release notes' : 'Learning skills / coach'))];
  const rows = groupPickerRows(sessions, team, 'coach');
  assert.deepEqual(rows.mains.map(n => n.mainId), ['role:coach'], 'Coach once, as a main agent');
  assert.deepEqual(rows.others.map(s => s.id), ['claude:other-now'], 'no earlier Coach session, the other chat once');
  assert.deepEqual(groupPickerRows(sessions, team, '').mains.map(n => n.mainId), ['role:coach', 'role:tutor', 'manager']);
});

test('every main agent keeps its helpers, also those started from an earlier session or a role lane', () => {
  const team = crew(), owner = (id: string) => team.nodes.find(n => n.sessionId === id)?.ownerId;
  assert.equal(owner('claude:coach-helper'), 'claude:coach-now');
  assert.equal(owner('claude:tutor-helper'), 'claude:tutor-now');
  assert.equal(owner('claude:bm-helper'), 'claude:bm');
  assert.equal(owner('claude:bm-grandchild'), 'claude:bm');
  assert.equal(team.nodes.find(n => n.mainId === 'role:coach')!.lastActivityAt, now, 'newest activity of the folded sessions');
});

test('depth levels: main 1, direct helper 2, deeper 3+; other conversations start at 1', () => {
  const team = crew(), byId = new Map(team.nodes.map(n => [n.sessionId, n])), level = (id: string) => levelOf(byId.get(id)!, byId);
  assert.deepEqual(['claude:bm', 'claude:bm-helper', 'claude:bm-grandchild', 'claude:other-now'].map(level), [1, 2, 3, 1]);
  assert.equal(withinDepth(2, 1), false); assert.equal(withinDepth(2, 2), true); assert.equal(withinDepth(3, 2), false); assert.equal(withinDepth(5, 3), true);
});

test('a free lasso selects by shape; groups sit at the right with one line per member', () => {
  const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  assert.equal(insidePolygon(50, 50, square), true); assert.equal(insidePolygon(150, 50, square), false);
  const vee = [{ x: 0, y: 0 }, { x: 50, y: 100 }, { x: 100, y: 0 }, { x: 50, y: 40 }];
  assert.equal(insidePolygon(50, 20, vee), false, 'the notch of a concave lasso is outside');
  const team = crew(), mains = team.nodes.filter(n => n.mainId), helpers = team.nodes.filter(n => n.ownerId && !n.mainId);
  const world = layoutMap(mains, helpers, false);
  const placed = layoutGroups(world, [{ id: 'room', memberIds: ['claude:bm', 'claude:coach-helper', 'claude:absent'] }, { id: 'empty', memberIds: ['claude:absent'] }]);
  assert.equal(placed.groups.length, 1, 'a group with no member on the map is not drawn');
  assert.deepEqual(placed.groups[0].members, ['claude:bm', 'claude:coach-helper']);
  assert.equal(placed.edges.length, 2);
  assert.ok(placed.groups[0].x > Math.max(...world.nodes.map(n => n.x + n.w)), 'right of every agent');
  assert.ok(placed.width >= placed.groups[0].x + placed.groups[0].w);
});

test('every member joins as the real agent by default, busy or not; a dropped agent joins with one "joined" line', async () => {
  const node = (state: TeamNode['presence']['state'], mainId: string | null) => ({ mainId, presence: { state } } as TeamNode);
  for (const state of ['working', 'waiting', 'elsewhere', 'ready'] as const) assert.equal(defaultJoin(node(state, 'role:coach')), 'direct', `a ${state} main agent joins as itself`);
  assert.equal(defaultJoin(node('working', null)), 'direct');
  assert.equal(busyNow(node('working', 'role:coach')), true, 'a busy main agent only gets a note');
  assert.equal(busyNow(node('elsewhere', 'role:coach')), true);
  assert.equal(busyNow(node('ready', 'role:coach')), false);
  assert.equal(busyNow(node('working', null)), false);
  const db = new DatabaseSync(':memory:');
  const transport: RoomTransport = { wake: async () => 'queued', status: () => 'queued', withdraw: () => {}, turn: () => null };
  const rooms = new AgentRooms(db, transport);
  rooms.useForks({ fork: async id => ({ sessionId: `copy-${id}` }) });
  try {
    const room = rooms.create({ title: 'Review', requestId: randomUUID(), members: [{ sessionId: 'a', join: 'direct' }] }, new Map([['a', 'Alpha']]));
    const after = rooms.addMember(room.id, 'coach', 'Coach', 'fork');
    assert.equal(after.members.find(m => m.mainSessionId === 'coach')?.joinMode, 'fork');
    assert.deepEqual(after.messages.map(m => [m.kind, m.text]), [['notice', 'Coach joined as a copy']]);
    const again = rooms.addMember(room.id, 'coach', 'Coach', 'direct');
    assert.equal(again.messages.length, 1, 'joining twice adds no member and no line');
    assert.equal(rooms.addMember(room.id, 'b', 'Beta').messages.at(-1)!.text, 'Beta joined');
    await rooms.forksSettled();
  } finally { await rooms.stop(); db.close(); }
});

test('choosing Copy for one member creates a fork for that member only; the others join as the real agent', async () => {
  const db = new DatabaseSync(':memory:');
  const transport: RoomTransport = { wake: async () => 'queued', status: () => 'queued', withdraw: () => {}, turn: () => null };
  const rooms = new AgentRooms(db, transport), forked: string[] = [];
  rooms.useForks({ fork: async id => { forked.push(id); return { sessionId: `copy-${id}` }; } });
  try {
    const node = (sessionId: string) => ({ sessionId, mainId: `role:${sessionId}`, presence: { state: 'working' } } as TeamNode);
    const chosen: Record<string, 'fork'> = { b: 'fork' };
    const members = ['a', 'b', 'c'].map(id => ({ sessionId: id, join: chosen[id] ?? defaultJoin(node(id)) }));
    const room = rooms.create({ title: 'Plan', requestId: randomUUID(), members }, new Map([['a', 'Alpha'], ['b', 'Beta'], ['c', 'Gamma']]));
    await rooms.forksSettled();
    const detail = rooms.detail(room.id);
    assert.deepEqual(forked, ['b']);
    assert.deepEqual(detail.members.map(m => [m.mainSessionId, m.joinMode, m.sessionId]).sort(), [['a', 'direct', 'a'], ['b', 'fork', 'copy-b'], ['c', 'direct', 'c']]);
  } finally { await rooms.stop(); db.close(); }
});
