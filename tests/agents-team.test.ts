import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { projectAgentsTeam } from '../server/agents-team';
import { readAgentsReplay } from '../server/agents-replay';
import { MainAgents, AgentAppearanceSchema, CharacterFamilySchema } from '../server/main-agents';
import { agentDisplayText } from '../shared/agents-team';
import type { AgentSession, WorkspaceSnapshot } from '../shared/contracts';
import type { WorkAssignment, WorkSnapshot } from '../shared/work';
import type { InputRequest } from '../shared/attention';

const now = '2026-11-14T14:00:00.000Z';
const session = (id: string, parent?: string): AgentSession => ({ id, nativeId: id, title: 'Launch review', provider: 'codex', source: 'codex', bridgeId: null,
  state: 'unknown', observation: 'history', observedAt: now, lastActivityAt: now, directory: null, branch: null, controllable: false, controlReason: null,
  capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [],
  ...(parent ? { spawnedBy: { parentSessionId: parent, parentNativeId: parent, childRef: id, address: 'conversation' as const, relation: 'spawn' as const, source: 'Codex thread_spawn_edges' } } : {}) });
const main = { version: 1, entries: [{ id: 'manager', label: 'Board manager', customLabel: true, backing: { kind: 'session' as const, sessionId: 'lead' }, sessionId: 'lead', provider: 'codex' as const, order: 0, removable: true }] };
function project(sessions: AgentSession[], cards: InputRequest[] = [], assignments: WorkAssignment[] = [], work = { sessions: [] } as unknown as WorkSnapshot) {
  return projectAgentsTeam({ sessions, inputRequests: cards, demo: false } as WorkspaceSnapshot, main, work, [], assignments, now);
}

test('team retains two proven helper levels; containers, forks and unknown parents stay detached', () => {
  const container = session('container', 'lead'); container.spawnedBy!.relation = 'parent-conversation';
  const fork = session('fork'); fork.desktopConversation = { id: 'desktop', currentSessionId: 'fork', previousSessionIds: [], source: 'registry', parent: { sessionId: 'lead', relation: 'fork' } };
  const nodes = project([session('lead'), session('builder', 'lead'), session('tester', 'builder'), session('orphan', 'absent'), container, fork]).nodes;
  assert.equal(nodes.find(n => n.sessionId === 'tester')?.depth, 2);
  assert.equal(nodes.find(n => n.sessionId === 'tester')?.ownerId, 'lead');
  for (const id of ['orphan', 'container', 'fork']) assert.equal(nodes.find(n => n.sessionId === id)?.ownerId, null);
  assert.equal(nodes.find(n => n.sessionId === 'builder')?.appearance.colour, 'oat');
});

test('conflicts and cycles never manufacture ownership; verified continuations preserve it', () => {
  const conflict = session('builder', 'lead'); conflict.desktopConversation = { id: 'desktop', currentSessionId: 'builder', previousSessionIds: [], source: 'registry', parent: { sessionId: 'other', relation: 'spawn' } };
  let value = project([session('lead'), session('other'), conflict, session('a', 'b'), session('b', 'a')]);
  for (const id of ['builder', 'a', 'b']) assert.equal(value.nodes.find(n => n.sessionId === id)?.parentId, null);
  const lead = session('lead'); lead.desktopConversation = { id: 'manager', currentSessionId: 'lead', previousSessionIds: ['earlier'], source: 'registry' };
  value = project([lead, session('child', 'earlier')]);
  assert.equal(value.nodes.find(n => n.sessionId === 'child')?.parentId, 'lead');
});

test('cards deduplicate across a family; descendant activity and stale observations are not own work', () => {
  const card = { id: 'one', asker: { sessionId: 'child' }, closed: null, answer: null } as InputRequest;
  const observation = { sessionId: 'lead', state: 'working', since: now, evidence: { source: 'Native descendant turn activity', observedAt: now }, expiresAt: '2026-11-14T14:00:30.000Z' };
  const stale = { ...observation, sessionId: 'child', evidence: { source: 'Board-owned native turn', observedAt: '2026-11-14T13:00:00.000Z' } };
  const value = project([session('lead'), session('child', 'lead')], [card, card], [], { sessions: [{ sessionId: 'lead', runtimeObservation: observation }, { sessionId: 'child', runtimeObservation: stale }] } as WorkSnapshot);
  assert.deepEqual(value.nodes.find(n => n.sessionId === 'lead')?.familyCardIds, ['one']);
  assert.equal(value.nodes.find(n => n.sessionId === 'lead')?.presence.state, 'ready');
  assert.equal(value.nodes.find(n => n.sessionId === 'child')?.presence.state, 'waiting');
});

test('appearance and Tiles/Drops persist for roles; writes use version and request identity', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const directory = new MainAgents(db, () => [{ role: 'coach', nativeId: 'synthetic' }]);
    const input = { requestId: randomUUID(), expectedVersion: 1, label: 'Guide', colour: 'lilac' as const, accessory: 'book' as const };
    const after = directory.appearance('role:coach', AgentAppearanceSchema.parse(input));
    assert.equal(after.entries[0].label, 'Guide'); assert.deepEqual(directory.appearance('role:coach', input), after);
    assert.throws(() => directory.appearance('role:coach', { ...input, requestId: randomUUID() }), /VERSION_CONFLICT/);
    directory.family({ requestId: randomUUID(), expectedVersion: after.version, family: 'drops' });
    assert.equal(new MainAgents(db, () => [{ role: 'coach', nativeId: 'synthetic' }]).snapshot().family, 'drops');
    assert.equal(CharacterFamilySchema.safeParse({ requestId: randomUUID(), expectedVersion: 2, family: 'stagehands' }).success, false);
  } finally { db.close(); }
});

test('replay uses completed recorded turns, separates assignment time and never fills an open historical turn', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE native_chat_turns(payload TEXT)');
    const turn = { id: 'done', sessionId: 'lead', startedAt: '2026-11-14T13:00:00.000Z', finishedAt: '2026-11-14T13:10:00.000Z', status: 'completed' };
    for (const row of [turn, { ...turn, id: 'open', finishedAt: null }]) db.prepare('INSERT INTO native_chat_turns VALUES(?)').run(JSON.stringify(row));
    const assignment = { id: 'task', sessionId: 'lead', createdAt: '2026-11-14T12:00:00.000Z', endedAt: null, ticket: { title: 'Launch review' } } as WorkAssignment;
    const value = readAgentsReplay(db, new Set(['lead']), '2026-11-14T00:00:00.000Z', now, [], [assignment], []);
    assert.equal(value.spans.filter(s => s.kind === 'turn').length, 1);
    assert.equal(value.spans.find(s => s.kind === 'declared')?.startedAt, assignment.createdAt);
    assert(value.coverage.some(line => line.includes('External turns')));
    assert(!value.spans.some(s => s.id === 'open'));
  } finally { db.close(); }
});

test('display metadata removes IDs and paths without changing address values', () => {
  assert.equal(agentDisplayText('Builder · deadbeef'), 'Builder');
  assert.equal(agentDisplayText('claude:01234567-1234-1234-1234-123456789abc'), 'Conversation');
  assert.equal(agentDisplayText('/synthetic/long/path'), 'Conversation');
});
