import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkAgent, WorkAssignment, WorkDeclaration, WorkSession, WorkSnapshot, WorkTicket } from '../shared/work';
import { shownState, shownWorking } from '../src/lib/workCardAgents';
import { agentMark, workIsIdle } from '../src/lib/workPage';
import { controlRows } from '../src/lib/work';
import { stripAgents, stripSummary } from '../src/lib/workStrip';

// #313: an agent that declared `blocked` never reads as "Working", even when a later turn retired the claim on the server.
const NOW = Date.parse('2026-11-16T22:20:00.000Z');
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const evidence = { source: 'test', ref: 'test', observedAt: iso(0) };
const declaration = (state: WorkDeclaration['state'], reason: string | null, waitingOn: WorkDeclaration['waitingOn'] = null): WorkDeclaration =>
  ({ state, reason, waitingOn, since: iso(-385), evidence, declaredBy: { kind: 'agent', sessionId: 'claude:x' } });
const navigation = (sessionId: string) => ({ sessionId, kind: 'unavailable' as const, parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' as const });
/** The projection's view of the incident: a live turn says working, the agent's declaration says blocked. */
function agent(sessionId: string, declared: WorkDeclaration | null, extra: Partial<WorkAgent> = {}): WorkAgent {
  return {
    assignmentId: `a:${sessionId}`, sessionId, name: sessionId, provider: 'claude', role: 'coordinator', model: null, status: 'working', since: iso(-2), reason: null, waitingOn: null,
    signals: [{ status: 'working', since: iso(-2), evidence, expiresAt: iso(5), reason: null, waitingOn: null, requestIds: [] }],
    retiredDeclaration: declared && declared.state !== 'working' ? { declaration: declared, cause: 'session-activity', evidence } : null,
    openRequestIds: [], lastObservationAt: iso(0), lastPresenceAt: null, runtimeObservation: null, navigation: navigation(sessionId),
    assignment: { id: `a:${sessionId}`, lifecycle: 'active', declaration: declared, updatedAt: iso(-385) } as WorkAssignment,
    coordinator: null, movedTo: null, parent: null, root: { sessionId, name: sessionId, provider: 'claude' }, ...extra,
  };
}
const ticket = (id: string, agents: WorkAgent[]): WorkTicket => ({ ticket: { id, title: `Sample ${id}`, number: Number(id.slice(1)), repository: 'example/sample', url: null, status: 'In progress' },
  agents, endedAgents: [], returned: [], requests: [], related: [], artifacts: [], courses: [] });
const snapshot = (tickets: WorkTicket[], sessions: WorkSession[] = []) => ({ observedAt: iso(0), observationMaxAgeMs: 0, tickets, sessions, warnings: [],
  counts: {} as never, index: { entities: [], relations: [], unresolved: [] } }) as WorkSnapshot;

const working = agent('claude:working', declaration('working', null));
const onOwner = agent('claude:owner', declaration('blocked', 'Waiting for Owner: pick the sample layout'));
const onAgent = agent('claude:other', declaration('blocked', 'Blocked: the sample review must land first', { sessionId: 'claude:reviewer' }));

test('a blocked declaration waits on the owner when it names no agent, else it is blocked', () => {
  assert.deepEqual(shownState(working), { status: 'working', reason: null, since: iso(-2), declared: false });
  assert.deepEqual(shownState(onOwner), { status: 'needs-owner', reason: 'pick the sample layout', since: iso(-385), declared: true });
  assert.deepEqual(shownState(onAgent), { status: 'blocked', reason: 'the sample review must land first', since: iso(-385), declared: true });
  // waitingOn with an empty session names no agent.
  assert.equal(shownState(agent('claude:e', declaration('blocked', 'x', { sessionId: ' ' }))).status, 'needs-owner');
  // A reason that does not start with the state keeps its words.
  assert.equal(shownState(agent('claude:r', declaration('blocked', 'CI budget is spent'))).reason, 'CI budget is spent');
  assert.equal(shownState(agent('claude:r', declaration('blocked', 'Blocked by CI'))).reason, 'Blocked by CI');
});

test('an open card or a later declaration wins; an ended assignment keeps its own status', () => {
  const asked = agent('claude:asked', declaration('blocked', 'x', { sessionId: 'claude:reviewer' }), { status: 'needs-owner', reason: 'Pick a colour' });
  assert.deepEqual(shownState(asked), { status: 'needs-owner', reason: 'Pick a colour', since: iso(-2), declared: false });
  const ended = agent('claude:ended', declaration('blocked', 'x'), { returned: true });
  assert.equal(shownState(ended).status, 'working');
  const endedLife = agent('claude:ended2', declaration('blocked', 'x'));
  endedLife.assignment = { ...endedLife.assignment, lifecycle: 'ended' };
  assert.equal(shownState(endedLife).status, 'working');
  // An agent with no assignment in a partial row is read as is.
  assert.equal(shownState({ ...working, assignment: undefined as never }).status, 'working');
});

test('the working counter excludes blocked and waiting assignments', () => {
  const agents = [working, onOwner, onAgent];
  assert.equal(agents.filter(shownWorking).length, 1);
  assert.equal(agentMark(ticket('t1', [working])).mark, 'working');
  assert.equal(agentMark(ticket('t2', [onOwner])).mark, 'waiting');
  assert.equal(agentMark(ticket('t3', [onAgent])).mark, 'blocked');
  // A ticket whose only agent declared blocked is not "working" for the idle rule either.
  const entry = { status: 'In progress', ticket: { updatedAt: iso(-3000) } } as never;
  const stale = { ...onOwner, assignment: { ...onOwner.assignment, updatedAt: iso(-3000) } };
  assert.equal(workIsIdle(entry, ticket('t2', [stale]), NOW), true);
  assert.equal(workIsIdle(entry, ticket('t1', [working]), NOW), false);
});

test('control rows and the board summary count one agent working, not three', () => {
  const work = snapshot([ticket('t1', [working]), ticket('t2', [onOwner]), ticket('t3', [onAgent])]);
  const rows = controlRows(work, NOW);
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.sessionId, [row.state, row.reason]])), {
    'claude:working': ['working', null],
    'claude:owner': ['needs-you', 'pick the sample layout'],
    'claude:other': ['blocked', 'the sample review must land first'],
  });
  const summary = stripSummary(stripAgents(work, NOW, { scopeTicketIds: null }));
  assert.equal(summary.counts.working, 1);
});
