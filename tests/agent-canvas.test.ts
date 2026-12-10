import { useSyntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentMessage, AgentSession, Ticket, WorkspaceSnapshot } from '../shared/contracts';
import type { WorkAgent, WorkSnapshot } from '../shared/work';
import { demoSnapshot } from '../server/demo';
import { NO_PREFERENCES } from '../src/state/preferences';
import { canvasDisplayGroup, conversationIdentity, projectAgentCanvas } from '../src/lib/agentCanvas';
import { canvasCurvePath, canvasX, canvasStorageKey, canvasSize, CANVAS_STORAGE_KEY, emptyCanvas, layoutAgentCanvas, readCanvasState, saveCanvasState, rememberCanvasLayout, retainCanvasMeasurements } from '../src/lib/agentCanvasLayout';
import { canvasCount, canvasNeeds, canvasStatus, canvasTreeStatus, canvasTicketState, canvasTicketTitle } from '../src/lib/agentCanvasText';
import './private-patterns';

const NOW = Date.parse('2026-11-06T16:00:00Z');
const at = new Date(NOW).toISOString();
const old = '2026-09-01T10:00:00Z';
const session = (id: string, patch: Partial<AgentSession> = {}): AgentSession => ({ ...demoSnapshot().sessions[0], id, nativeId: id, bridgeId: null,
  title: id, nativeName: id, nativeTitle: null, identity: undefined, registration: null, preferences: { ...NO_PREFERENCES },
  directory: '/example/atlas-manager', project: { id: 'projects', name: 'projects', root: '/example/atlas-manager', source: 'cwd' },
  archived: null, spawnedBy: null, worker: undefined, nativeActions: undefined, desktopConversation: undefined,
  state: 'unknown', kind: null, lastActivityAt: at, lastInteractionAt: null, ...patch });
const child = (id: string, parent: AgentSession, patch: Partial<AgentSession> = {}) => session(id, { spawnedBy: { parentSessionId: parent.id, parentNativeId: parent.nativeId!,
  childRef: id, address: 'conversation', relation: 'spawn', source: 'Synthetic native receipt' }, ...patch });
const ticket = (id: string): Ticket => ({ id, externalId: id, number: 12, title: `Sample ${id}`, body: '', source: 'github', status: 'Review exact state',
  url: null, repository: 'example/atlas_app', labels: [], assignees: [], updatedAt: at, threadIds: [] });
const workspace = (sessions: AgentSession[], tickets: Ticket[] = []): WorkspaceSnapshot => ({ ...demoSnapshot(), sessions, tickets, inputRequests: [], fetchedAt: at });
const emptyWork = (): WorkSnapshot => ({ observedAt: at, observationMaxAgeMs: 60_000, sessions: [], tickets: [],
  counts: { agentsByStatus: { working: 0, 'needs-owner': 0, 'waiting-agent': 0, blocked: 0, idle: 0, unknown: 0 }, activeAssignments: 0, ticketsWithAgents: 0, openRequests: 0, ticketsWithOpenRequests: 0, coordinatedAgents: 0 },
  warnings: [], index: { entities: [], relations: [], unresolved: [] } });
function assignment(s: AgentSession, t: Ticket, status: WorkAgent['status'] = 'unknown'): WorkAgent {
  return { sessionId: s.id, name: s.title, provider: s.provider, role: 'implementer', assignmentId: `a:${s.id}:${t.id}`, status, since: at,
    reason: null, waitingOn: null, signals: [], retiredDeclaration: null, openRequestIds: [], lastObservationAt: at, lastPresenceAt: null, runtimeObservation: null,
    navigation: { sessionId: s.id, kind: 'native-conversation', parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' },
    parent: null, root: { sessionId: s.id, name: s.title, provider: s.provider }, coordinator: null, movedTo: null,
    assignment: { id: `a:${s.id}:${t.id}`, ticketId: t.id, sessionId: s.id, role: 'implementer', revision: 1, lifecycle: 'active', ticket: t,
      source: { kind: 'native-tool', actorSessionId: s.id, ref: 'synthetic' }, createdAt: at, updatedAt: at, endedAt: null, endReason: null, nextAssignmentId: null, declaration: null } };
}
function linked(sessions: AgentSession[], t: Ticket, statuses: WorkAgent['status'][] = []): WorkSnapshot {
  const w = emptyWork(); w.tickets.push({ ticket: t, agents: sessions.map((s, i) => assignment(s, t, statuses[i])), endedAgents: [],
    requests: [], related: [], artifacts: [], courses: [] }); return w;
}

test('display folders group Atlas, Learning and Board, but do not create lineage', () => {
  assert.equal(canvasDisplayGroup(session('manager', { directory: '/example/projects/atlas-manager', project: { id: 'projects', name: 'projects', root: '/example/projects', source: 'cwd' } })).label, 'Atlas');
  for (const directory of ['/example/atlas-manager', '/example/mono-atlas/backend', '/example/atlas/backend']) assert.equal(canvasDisplayGroup(session(directory, { directory })).label, 'Atlas');
  for (const directory of ['/example/learning/tutor', '/example/learning/coach']) assert.equal(canvasDisplayGroup(session(directory, { directory, project: null })).label, 'Learning');
  assert.equal(canvasDisplayGroup(session('board', { directory: '/tmp/master-board-open-any/source', project: null })).label, 'La Régie');
  const m = projectAgentCanvas(workspace([session('one'), session('two')]), null, { now: NOW });
  assert.equal(m.conversations.size, 2); assert.equal(m.lineage.length, 0);
  assert.ok([...m.conversations.values()].every(c => c.nativeState === 'unknown' && c.parentId === null));
});

test('desktop identity is stable across runs and retains every native source', () => {
  const first = session('one', { desktopConversation: { id: 'logical', currentSessionId: 'two', previousSessionIds: ['one'], source: 'native' } });
  const current = session('two', { desktopConversation: first.desktopConversation });
  const w = linked([first], ticket('shared'));
  const m = projectAgentCanvas(workspace([first, current]), w, { now: NOW });
  assert.equal(m.conversations.size, 1);
  const c = m.conversations.get(conversationIdentity(first))!;
  assert.equal(c.session.id, current.id); assert.deepEqual(c.members.map(m => m.id), ['one', 'two']);
  assert.deepEqual(c.ticketIds, ['shared']); assert.equal(m.conversationOf.get('one'), m.conversationOf.get('two'));
  assert.equal(conversationIdentity(session('future', { desktopConversation: { ...first.desktopConversation!, currentSessionId: 'future' } })), c.id);
});

test('real snapshot-shaped main-agent bindings stop at the nearest root, even within one display group', () => {
  const launcher = session('claude:launcher', { nativeId: 'launcher' });
  const board = child('claude:board', launcher, { nativeId: 'board' });
  const manager = child('claude:manager', board, { nativeId: 'manager',
    desktopConversation: { id: 'local_manager', currentSessionId: 'claude:manager', previousSessionIds: ['claude:prior-manager'], source: 'Claude Desktop session registry' } });
  const coach = child('claude:coach', manager, { nativeId: 'coach' });
  const tutor = child('claude:tutor', coach, { nativeId: 'tutor' });
  const middle = child('claude:middle', tutor, { nativeId: 'middle' });
  const worker = child('claude:worker', middle, { nativeId: 'worker' });
  const namedOnly = child('claude:named-only', worker, { nativeId: 'named-only', nativeName: 'Coach' });
  const sessions = [launcher, board, manager, coach, tutor, middle, worker, namedOnly];
  for (const s of sessions) s.provider = 'claude';
  const ws = workspace(sessions);
  ws.mainAgents = { version: 1, entries: [
    { id: 'main-board', label: 'Boardmanager', backing: { kind: 'session', sessionId: board.id }, sessionId: board.id, provider: 'claude', order: 0, removable: true },
    // A later native run may be absent from this snapshot. The provider-declared Desktop identity remains exact.
    { id: 'main-manager', label: 'atlas manager', backing: { kind: 'session', sessionId: 'claude:later-manager', desktopId: 'local_manager' }, sessionId: 'claude:later-manager', provider: 'claude', order: 1, removable: true },
  ] };
  ws.personalAgents = [{ role: 'coach', nativeId: 'coach' }, { role: 'tutor', nativeId: 'tutor' }];
  const before = JSON.stringify(ws);
  const m = projectAgentCanvas(ws, null, { now: NOW });
  for (const root of [board, manager, coach, tutor]) {
    const id = conversationIdentity(root), node = m.nodes.find(n => n.id === id)!;
    assert.ok(m.boundRoots.has(id)); assert.equal(m.leadOf.get(id), id);
    assert.equal(node.depth, 0); assert.equal(node.isLead, true); assert.equal(node.parentId, null);
    assert.ok(!m.edges.some(e => e.kind === 'tree' && e.source === m.conversationOf.get(root.spawnedBy!.parentSessionId) && e.target === id));
  }
  for (const descendant of [middle, worker, namedOnly]) assert.equal(m.leadOf.get(conversationIdentity(descendant)), conversationIdentity(tutor));
  assert.equal(m.boundRoots.has(conversationIdentity(namedOnly)), false, 'A matching title never creates a binding.');
  assert.equal(JSON.stringify(ws), before);
});

test('measured wrapped text reserves enough row height and keeps the following rows clear', async () => {
  const a = session('first'), b = session('second');
  const work = linked([a], ticket('first-ticket'), ['working']); work.tickets.push(...linked([b], ticket('second-ticket'), ['working']).tickets);
  const m = projectAgentCanvas(workspace([a, b]), work, { now: NOW });
  const first = conversationIdentity(a), second = conversationIdentity(b);
  const p = await layoutAgentCanvas(m.nodes, m.edges, { heights: { [first]: 300 } });
  assert.ok(p[second].y >= p[first].y + 300);
});

test('spawn, desktop fork, recorded fork and continue use explicit source identities', () => {
  const parent = session('parent');
  const spawned = child('spawned', parent);
  const desktopFork = session('desktopFork', { desktopConversation: { id: 'fork', currentSessionId: 'desktopFork', previousSessionIds: [], source: 'native', parent: { sessionId: parent.id, relation: 'fork' } } });
  const fork = session('fork', { nativeActions: { ...demoSnapshot().sessions[0].nativeActions!, forkedFrom: { provider: 'claude', nativeId: parent.nativeId! } } });
  const continued = session('continued', { nativeActions: { ...demoSnapshot().sessions[0].nativeActions!, continuedFrom: { sessionId: parent.id, provider: 'claude', nativeId: parent.nativeId!, mode: 'context-copy', copied: { messages: 3, truncated: false } } } });
  const m = projectAgentCanvas(workspace([parent, spawned, desktopFork, fork, continued]), null, { now: NOW });
  assert.deepEqual(new Set(m.lineage.map(l => l.relation)), new Set(['spawn', 'fork', 'continue']));
  assert.ok(m.lineage.every(l => l.source === conversationIdentity(parent)));
  assert.ok(m.edges.every(e => e.kind === 'tree'), 'Fork and continue do not add edge styles.');
});

test('a cycle in explicit metadata is broken without losing a conversation', () => {
  const a = session('a'), b = child('b', a); a.spawnedBy = child('a', b).spawnedBy;
  const m = projectAgentCanvas(workspace([a, b]), null, { now: NOW });
  assert.equal(m.conversations.size, 2); assert.equal(m.lineage.length, 1);
});

test('scheduled readers require a worker receipt, fold once per Paris date, and retain each source', () => {
  const worker = { workflow: 'work-recall' as const, role: 'Recall stage', observedAt: at };
  const a = session('reader-a', { directory: '/example/runs/reader-0', worker });
  const b = session('reader-b', { directory: a.directory, worker });
  const c = session('reader-c', { directory: '/example/runs/reader-1', worker });
  const stage = session('stage', { directory: '/example/runs/synthesis', worker });
  const unproven = session('unknown-reader', { project: null, directory: '/example/runs/reader-2' });
  const m = projectAgentCanvas(workspace([a, b, c, stage, unproven]), null, { now: NOW });
  assert.equal(m.jobs.size, 1); const job = [...m.jobs.values()][0];
  assert.equal(job.members.length, 4); assert.equal(job.readers.length, 2);
  assert.equal(m.nodes.filter(n => n.kind === 'job').length, 1);
  assert.equal(m.conversations.get(conversationIdentity(unproven))?.jobId, null);
  assert.ok(m.groups.filter(g => g.id === 'master-board').every(g => g.label === 'La Régie'));
  assert.deepEqual(new Set(job.members.map(s => s.id)), new Set(['reader-a', 'reader-b', 'reader-c', 'stage']));
  const nextDay = session('late', { worker: { ...worker, observedAt: '2026-11-06T23:30:00Z' } });
  assert.equal(projectAgentCanvas(workspace([a, nextDay]), null, { now: NOW }).jobs.size, 2);
});

test('unknown jobs with no observed date never acquire a fabricated date', () => {
  const s = session('undated', { worker: { workflow: 'morning-news', role: 'reader', observedAt: null } });
  const m = projectAgentCanvas(workspace([s]), null, { now: NOW });
  assert.equal([...m.jobs.values()][0].date, '');
});

test('an old waiting child and its whole ancestry stay visible; idle siblings fold', () => {
  const root = session('root', { lastActivityAt: old });
  const middle = child('middle', root, { lastActivityAt: old });
  const waiting = child('waiting', middle, { lastActivityAt: old });
  const quiet = child('quiet', root, { lastActivityAt: old });
  const w = linked([waiting], ticket('wait'), ['needs-owner']);
  const m = projectAgentCanvas(workspace([root, middle, waiting, quiet]), w, { now: NOW });
  const ids = new Set(m.nodes.map(n => n.id));
  for (const s of [root, middle, waiting]) assert.ok(ids.has(conversationIdentity(s)), s.id);
  assert.ok(!ids.has(conversationIdentity(quiet)));
  assert.ok(m.conversations.has(conversationIdentity(quiet)), 'Old sources survive the window filter.');
  assert.equal(m.nodes.find(n => n.sessionId === waiting.id)?.depth, 2);
  assert.ok(m.edges.some(e => e.source === conversationIdentity(middle) && e.target === conversationIdentity(waiting)));
});

test('pinned and working conversations survive age; an old unlinked conversation is retained in the projection only', () => {
  const pinned = session('pinned', { lastActivityAt: old, preferences: { ...NO_PREFERENCES, pinned: true } });
  const working = session('working', { lastActivityAt: old });
  const unknown = session('old', { lastActivityAt: old });
  const m = projectAgentCanvas(workspace([pinned, working, unknown]), linked([working], ticket('work'), ['working']), { now: NOW });
  assert.ok(m.nodes.some(n => n.sessionId === pinned.id)); assert.ok(m.nodes.some(n => n.sessionId === working.id));
  assert.ok(!m.nodes.some(n => n.sessionId === unknown.id)); assert.equal(m.conversations.size, 3);
});

test('a dragged conversation stays visible after it ages beyond the recent window', () => {
  const s = session('manually-pinned', { lastActivityAt: old });
  const ws = workspace([s]); const pinnedIds = new Set([conversationIdentity(s)]);
  assert.equal(projectAgentCanvas(ws, null, { now: NOW, pinnedIds }).nodes.filter(n => n.kind === 'agent').length, 1);
  assert.equal(projectAgentCanvas(ws, null, { now: NOW }).nodes.filter(n => n.kind === 'agent').length, 0);
  assert.equal(s.preferences?.pinned, false, 'Local layout pins do not write the Board preference.');
});

test('a waiting descendant orders its family first without inventing a waiting state for its parent', async () => {
  const lead = session('idle-lead'), middle = child('middle', lead), waiting = child('waiting', middle, { state: 'waiting' });
  const working = session('working-root', { state: 'working' });
  const m = projectAgentCanvas(workspace([working, lead, middle, waiting]), null, { now: NOW });
  const n = m.nodes.find(n => n.sessionId === lead.id)!;
  assert.equal(n.priority, 0); assert.equal(n.needsYou, false); assert.equal(n.nativeState, 'unknown');
  const p = await layoutAgentCanvas(m.nodes, m.edges);
  assert.ok(p[conversationIdentity(waiting)].y < p[conversationIdentity(working)].y);
});

test('a request does not mark every ticket in the native family as waiting', () => {
  const parent = session('board-parent', { directory: '/example/master-board', project: null });
  const a = child('waiting-atlas', parent), b = child('quiet-atlas', parent);
  const needs = ticket('needs'), other = ticket('other');
  const w = linked([a], needs, ['needs-owner']);
  w.tickets.push(...linked([b], other, ['idle']).tickets);
  const m = projectAgentCanvas(workspace([parent, a, b], [needs, other]), w, { now: NOW, view: 'ticket' });
  assert.equal(m.nodes.find(n => n.ticketId === needs.id)?.needsYou, true);
  assert.equal(m.nodes.find(n => n.ticketId === other.id)?.needsYou, false);
  assert.equal(m.nodes.find(n => n.ticketId === needs.id)?.groupId, 'atlas');
  assert.equal(m.conversations.get(conversationIdentity(a))?.parentId, conversationIdentity(parent));
});

test('a cross-group launch is a root with the native source retained as provenance', async () => {
  const root = session('root', { directory: '/example/master-board', project: null });
  const urgent = child('urgent', root);
  const quiet = Array.from({ length: 30 }, (_, i) => session(`quiet-${i}`));
  const t = ticket('urgent'); const w = linked([urgent], t, ['needs-owner']);
  for (const s of quiet) w.tickets.push(...linked([s], ticket(s.id), ['idle']).tickets);
  const m = projectAgentCanvas(workspace([root, urgent, ...quiet]), w, { now: NOW });
  const positions = await layoutAgentCanvas(m.nodes, m.edges);
  assert.ok(positions[conversationIdentity(urgent)].y < 200);
  const lead = m.nodes.find(n => n.sessionId === urgent.id)!;
  assert.equal(lead.depth, 0); assert.equal(lead.isLead, true); assert.equal(lead.parentId, null);
  assert.deepEqual(lead.origin, { conversationId: conversationIdentity(root), name: root.title, relation: 'spawn' });
  assert.ok(!m.edges.some(e => e.source === conversationIdentity(root) && e.target === lead.id));
});

test('a shared ticket keeps its exact status and both agents; native activity stays separate from work status', () => {
  const a = session('a'), b = session('b'); const t = ticket('shared'); const w = linked([a, b], t, ['idle', 'working']);
  w.sessions.push({ sessionId: a.id, name: a.title, provider: a.provider, navigation: w.tickets[0].agents[0].navigation,
    parent: null, root: { sessionId: a.id, name: a.title, provider: a.provider }, tickets: [], artifacts: [],
    runtimeObservation: { sessionId: a.id, state: 'working', since: at, expiresAt: new Date(NOW + 60_000).toISOString(), reason: null,
      evidence: { source: 'synthetic', ref: 'native', observedAt: at } } });
  const m = projectAgentCanvas(workspace([a, b], [t]), w, { now: NOW, view: 'ticket' });
  assert.equal(m.tickets.get(t.id)?.status, 'Review exact state');
  assert.equal(m.edges.filter(e => e.source === `ticket:${t.id}`).length, 2);
  assert.equal(m.conversations.get(conversationIdentity(a))?.nativeState, 'working');
  assert.equal(m.conversations.get(conversationIdentity(a))?.workStatus, 'idle');
  const expired = projectAgentCanvas(workspace([a, b]), w, { now: NOW + 60_001 });
  assert.equal(expired.conversations.get(conversationIdentity(a))?.nativeState, 'unknown');
});

test('only selected agent messages are drawn, behind the toggle, with no broadcast lineage', () => {
  const a = session('a'), b = session('b');
  const message = { id: 'message', from: { kind: 'agent', sessionId: a.id }, to: { kind: 'agent', sessionId: b.id } } as AgentMessage;
  const ws = workspace([a, b]); const w = linked([a, b], ticket('both'), ['working', 'working']);
  assert.ok(projectAgentCanvas(ws, w, { now: NOW, messages: [message] }).edges.every(e => e.kind === 'tree'));
  assert.ok(projectAgentCanvas(ws, w, { now: NOW, messages: [message], showMessages: true }).edges.every(e => e.kind === 'tree'));
  const m = projectAgentCanvas(ws, w, { now: NOW, messages: [message], showMessages: true, selectedId: a.id });
  assert.equal(m.edges.filter(e => e.kind === 'message').length, 1); assert.equal(m.lineage.length, 0);
});

test('the tidy forest centres parents over fifty-pixel leaf rows and respects pins', async () => {
  const root = session('root'), a = child('a', root), b = child('b', root), grandchild = child('grandchild', a);
  const m = projectAgentCanvas(workspace([root, a, b, grandchild]), null, { now: NOW });
  const positions = await layoutAgentCanvas(m.nodes, m.edges);
  assert.deepEqual(await layoutAgentCanvas([...m.nodes].reverse(), [...m.edges].reverse()), positions);
  const id = (s: AgentSession) => conversationIdentity(s);
  assert.equal(positions[id(root)].y, (positions[id(a)].y + positions[id(b)].y) / 2);
  assert.equal(Math.abs(positions[id(b)].y - positions[id(grandchild)].y), 50);
  for (const n of m.nodes) assert.equal(positions[n.id].x, canvasX(n.depth));
  const pin = { x: 100, y: 120 };
  const pinned = await layoutAgentCanvas(m.nodes, m.edges, { positions, pins: { [id(root)]: pin } });
  assert.deepEqual(pinned[id(root)], pin);
  for (const n of m.nodes.filter(n => n.id !== id(root))) assert.deepEqual(pinned[n.id], positions[n.id]);
});

test('auto positions survive a child added to the first lead, measurements, folding, removal, and storage reloads', async () => {
  const lead = session('first-lead'), other = session('second-lead');
  const a = child('first-child', lead), quiet = child('quiet-preview', lead), b = child('second-tree-child', other, { state: 'working' });
  const w = linked([lead, other], ticket('shared'), ['working', 'working']);
  const project = (sessions: AgentSession[]) => projectAgentCanvas(workspace(sessions), w, { now: NOW });
  const first = project([lead, a, quiet, other, b]);
  const initial = await layoutAgentCanvas(first.nodes, first.edges);
  const memory = new Map<string, string>();
  const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); } };
  const saved = rememberCanvasLayout(emptyCanvas(), first.nodes, initial);
  assert.ok(saveCanvasState(storage, saved));
  assert.deepEqual(await layoutAgentCanvas(first.nodes, first.edges, readCanvasState(storage)), initial, 'Automatic placements reload without pins.');

  const added = child('newest-child', lead, { state: 'working', lastActivityAt: new Date(NOW + 1_000).toISOString() });
  const second = project([added, b, other, lead, quiet, a]);
  for (const n of first.nodes) assert.ok(second.nodes.some(next => next.id === n.id), 'A working child never evicts either quiet preview.');
  const taller = { [conversationIdentity(a)]: 320 };
  const next = await layoutAgentCanvas(second.nodes, second.edges, { ...readCanvasState(storage), heights: taller });
  for (const [id, position] of Object.entries(initial)) assert.deepEqual(next[id], position, `Adding a child preserves ${id}.`);
  assert.equal(next[conversationIdentity(added)].x, initial[conversationIdentity(a)].x);
  assert.ok(next[conversationIdentity(added)].y >= initial[conversationIdentity(a)].y + taller[conversationIdentity(a)] + 8,
    'Only the new child moves below the parent\'s last child and other occupied space.');
  saveCanvasState(storage, rememberCanvasLayout(readCanvasState(storage), second.nodes, next, taller));
  const reloaded = readCanvasState(storage);
  assert.deepEqual(await layoutAgentCanvas(second.nodes, second.edges, reloaded), next, 'Every automatic placement survives a fresh storage read.');

  const folded = second.nodes.filter(n => n.id !== conversationIdentity(a) && n.id !== conversationIdentity(added));
  const foldedPositions = await layoutAgentCanvas(folded, second.edges, reloaded);
  for (const n of folded) assert.deepEqual(foldedPositions[n.id], next[n.id], 'Folding never moves a surviving card.');
  saveCanvasState(storage, rememberCanvasLayout(reloaded, folded, foldedPositions));
  assert.deepEqual(await layoutAgentCanvas(second.nodes, second.edges, readCanvasState(storage)), next, 'Hidden placements return to the same space.');

  const removed = project([lead, a, quiet, added]);
  const remaining = await layoutAgentCanvas(removed.nodes, removed.edges, readCanvasState(storage));
  for (const n of removed.nodes) if (next[n.id]) assert.deepEqual(remaining[n.id], next[n.id], 'Removal leaves all surviving identities in place.');
  const pinned = { ...readCanvasState(storage), pins: { [conversationIdentity(other)]: { x: 900, y: 1_800 } } };
  const withPin = await layoutAgentCanvas(second.nodes, second.edges, pinned);
  assert.deepEqual(withPin[conversationIdentity(other)], pinned.pins[conversationIdentity(other)]);
  for (const n of second.nodes) if (n.id !== conversationIdentity(other)) assert.deepEqual(withPin[n.id], next[n.id], 'A drag changes only its explicit pin.');
  assert.deepEqual(await layoutAgentCanvas(second.nodes, second.edges, emptyCanvas()), await layoutAgentCanvas(second.nodes, second.edges), 'Reset discards every placement.');
});

test('card refreshes retain measured dimensions required for React Flow connection handles', () => {
  const measured = { width: 280, height: 148 };
  const before: { id: string; measured?: typeof measured; position: { x: number; y: number } }[] = [{ id: 'lead', measured, position: { x: 498, y: 56 } }];
  const after = retainCanvasMeasurements(before, [{ id: 'lead', position: { x: 498, y: 56 } }, { id: 'new-child', position: { x: 814, y: 56 } }]);
  assert.deepEqual(after[0].measured, measured);
  assert.equal(after[1].measured, undefined, 'New nodes still use React Flow\'s first measurement.');
  assert.deepEqual(before[0].measured, measured);
});

test('all three views keep automatic positions through additions, storage reloads, and removal', async () => {
  const root = session('lead'), a = child('first', root), peer = session('peer');
  const work = linked([root, peer], ticket('shared'), ['working', 'working']);
  const memory = new Map<string, string>(), storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); } };
  for (const view of ['agent', 'ticket', 'project'] as const) {
    const first = projectAgentCanvas(workspace([root, a, peer]), work, { now: NOW, view });
    const positions = await layoutAgentCanvas(first.nodes, first.edges), key = canvasStorageKey(view);
    saveCanvasState(storage, rememberCanvasLayout(emptyCanvas(), first.nodes, positions), key);
    const added = child('new', root, { state: 'working' });
    const second = projectAgentCanvas(workspace([root, a, peer, added]), work, { now: NOW, view });
    const next = await layoutAgentCanvas(second.nodes, second.edges, readCanvasState(storage, key));
    for (const [id, position] of Object.entries(positions)) assert.deepEqual(next[id], position, `${view}: existing identity ${id}`);
    // Under a ticket, a sub-agent that is not on that ticket folds into "+N on other tickets" (6 Nov review); elsewhere it is its own node.
    if (view === 'ticket') assert.ok(second.nodes.some(n => n.kind === 'more' && (n.foldedIds ?? []).includes(conversationIdentity(added))));
    else assert.ok(second.nodes.some(n => n.conversationId === conversationIdentity(added)));
    saveCanvasState(storage, rememberCanvasLayout(readCanvasState(storage, key), second.nodes, next), key);
    assert.deepEqual(await layoutAgentCanvas(second.nodes, second.edges, readCanvasState(storage, key)), next);
    const remaining = await layoutAgentCanvas(first.nodes, first.edges, readCanvasState(storage, key));
    for (const n of first.nodes) assert.deepEqual(remaining[n.id], positions[n.id]);
  }
  assert.equal(memory.size, 3, 'Each view has its own persistent forest.');
});

test('a ticket-view pin retains its native conversation after the activity window expires', () => {
  const s = session('assigned', { lastActivityAt: old });
  const work = linked([s], ticket('bound'), ['idle']);
  const instance = `ticket:bound/assignment:${conversationIdentity(s)}/${conversationIdentity(s)}`;
  const m = projectAgentCanvas(workspace([s]), work, { now: NOW, view: 'ticket', pinnedIds: new Set([instance]) });
  assert.ok(m.nodes.some(n => n.id === instance));
  assert.equal(s.preferences?.pinned, false);
});

test('by ticket uses assignments, keeps shared tickets, and gives repeated conversations stable instance identities', () => {
  const root = session('lead'), sub = child('child', root), peer = session('peer');
  const a = ticket('one'), b = ticket('two');
  const work = linked([root, sub, peer], a); work.tickets.push(...linked([root], b).tickets);
  const ws = workspace([root, sub, peer]);
  const m = projectAgentCanvas(ws, work, { now: NOW, view: 'ticket' });
  const direct = m.nodes.filter(n => n.parentId === 'ticket:one');
  assert.deepEqual(new Set(direct.map(n => n.conversationId)), new Set([root, sub, peer].map(conversationIdentity)));
  assert.ok(m.nodes.some(n => n.parentId === 'ticket:two' && n.conversationId === conversationIdentity(root)));
  assert.equal(new Set(m.nodes.map(n => n.id)).size, m.nodes.length);
  const rootInstance = direct.find(n => n.conversationId === conversationIdentity(root))!;
  assert.ok(m.nodes.some(n => n.parentId === rootInstance.id && n.conversationId === conversationIdentity(sub)));
  assert.equal(m.lineage.length, 1, 'Assignments never invent agent lineage.');
  const next = projectAgentCanvas(workspace([peer, sub, root]), work, { now: NOW, view: 'ticket' });
  assert.deepEqual(new Set(next.nodes.map(n => n.id)), new Set(m.nodes.map(n => n.id)));
});

test('siblings sort by attention, activity, and recency; five children precede an expandable text node', async () => {
  const root = session('lead');
  const children = Array.from({ length: 8 }, (_, i) => child(`child-${i}`, root, { lastActivityAt: new Date(NOW - i * 60_000).toISOString() }));
  children[7].state = 'waiting'; children[6].state = 'working';
  const ws = workspace([root, ...children]);
  const m = projectAgentCanvas(ws, null, { now: NOW });
  const id = conversationIdentity(root), direct = m.nodes.filter(n => n.parentId === id);
  assert.deepEqual(direct.slice(0, 3).map(n => n.sessionId), [children[7].id, children[6].id, children[0].id]);
  assert.equal(direct.filter(n => n.kind === 'agent').length, 5);
  assert.equal(direct.at(-1)?.kind, 'more'); assert.equal(direct.at(-1)?.label, '+3 more');
  const tied = m.nodes.map(n => ({ ...n, priority: 2, lastActivity: 0 }));
  const p = await layoutAgentCanvas(tied, m.edges);
  const more = direct.at(-1)!;
  for (const n of direct.filter(n => n.kind === 'agent')) assert.ok(p[more.id].y > p[n.id].y, 'The expansion control stays last even without observed activity.');
  const full = projectAgentCanvas(ws, null, { now: NOW, expanded: new Set([id]) });
  assert.equal(full.nodes.filter(n => n.parentId === id).length, 8);
  assert.ok(!full.nodes.some(n => n.kind === 'more'));
});

test('by project uses display groups, while the activity window includes only qualified families and ancestors', () => {
  const atlas = session('atlas'), board = session('board', { directory: '/example/master-board', project: null });
  const learning = session('learning', { directory: '/example/learning/coach', project: null });
  const stale = session('three-days', { lastActivityAt: new Date(NOW - 3 * 86_400_000).toISOString() });
  const ws = workspace([atlas, board, learning, stale]);
  const m = projectAgentCanvas(ws, null, { now: NOW, view: 'project' });
  assert.deepEqual(m.nodes.filter(n => n.kind === 'project').map(n => n.label), ['Atlas', 'La Régie', 'Learning']);
  for (const s of [atlas, board, learning]) {
    const n = m.nodes.find(n => n.conversationId === conversationIdentity(s))!;
    assert.equal(n.parentId, `group:${n.groupId}`);
  }
  assert.ok(!m.nodes.some(n => n.sessionId === stale.id));
  const week = projectAgentCanvas(ws, null, { now: NOW, view: 'project', days: 7 });
  assert.ok(week.nodes.some(n => n.sessionId === stale.id));
  assert.equal(week.stats.active, m.stats.active + 1);
  assert.equal(canvasTreeStatus({ needsYou: false, nativeState: 'unknown', workStatus: 'unknown', lastActivity: NOW - 720_000 }, NOW), '12 min ago');
});

test('temporary, scheduled and private groups fold into Other, while old unrelated groups do not enter the map', () => {
  const samples = ['scratch-sample', 'New project 6', 'memory', 'reader-9', "Synthetic zephyr project"].map((name, i) => session(`other-${i}`, {
    directory: `/example/${name}`, project: { id: name, name, root: `/example/${name}`, source: 'cwd' },
  }));
  const stale = session('stale', { lastActivityAt: old, directory: '/example/old-project', project: { id: 'old-project', name: 'Old project', root: '/example/old-project', source: 'cwd' } });
  const m = projectAgentCanvas(workspace([...samples, stale, session('current')]), null, { now: NOW, view: 'project' });
  assert.deepEqual(new Set(m.nodes.filter(n => n.kind === 'project').map(n => n.label)), new Set(['Atlas', 'Other']));
  assert.ok(samples.every(s => m.conversations.get(conversationIdentity(s))!.groupId === 'other'));
  assert.ok(!m.nodes.some(n => n.sessionId === stale.id));
});

test('one status line uses observed activity or a dated last activity without inventing idle', () => {
  const c = { needsYou: false, nativeState: 'unknown' as const, workStatus: 'unknown' as const, lastActivity: NOW, statusSince: NOW - 600_000 };
  assert.equal(canvasStatus(c, NOW), 'Last active 17:00');
  assert.equal(canvasStatus({ ...c, needsYou: true }, NOW), 'Needs you · 17:00');
  assert.equal(canvasStatus({ ...c, nativeState: 'working' }, NOW), 'Working · 17:00');
  assert.equal(canvasStatus({ ...c, nativeState: 'idle' }, NOW), 'Idle since 16:50');
  assert.equal(canvasStatus({ ...c, lastActivity: Date.parse('2026-11-04T12:00:00Z') }, NOW), 'Last active 4 Nov');
  assert.equal(canvasStatus({ ...c, lastActivity: 0, statusSince: 0 }, NOW), 'Activity not reported');
});

test('canvas counts and GitHub issue states use English without changing source values', () => {
  assert.equal(canvasCount(1, 'conversation'), '1 conversation'); assert.equal(canvasCount(2, 'conversation'), '2 conversations');
  assert.equal(canvasCount(1, 'run'), '1 run'); assert.equal(canvasNeeds(1), '1 needs you');
  const t = { ...ticket('raw'), status: 'Ouvert', issueState: 'open' as const };
  assert.equal(canvasTicketState(t), 'Open'); assert.equal(t.status, 'Ouvert');
  assert.equal(canvasTicketState({ ...t, issueState: 'closed' }), 'Closed');
  assert.equal(canvasTicketState({ status: 'Fermé' }), 'Closed');
  assert.equal(canvasTicketTitle("Synthetic zephyr ticket"), 'Private ticket');
  assert.equal(canvasTicketTitle('A sample public title'), 'A sample public title');
});

test('curves use the reference control points and view layouts have separate storage keys', () => {
  assert.equal(canvasCurvePath({ x: 10, y: 20 }, { x: 50, y: 80 }), 'M10,20 C40,20 20,80 50,80');
  assert.notEqual(canvasStorageKey('agent'), canvasStorageKey('ticket'));
  assert.notEqual(canvasStorageKey('project'), canvasStorageKey('ticket'));
});

test('layout persistence validates storage and survives blocked or malformed storage', () => {
  const memory = new Map<string, string>();
  const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); } };
  const saved = { ...emptyCanvas(), pins: { a: { x: 10, y: 20 } }, positions: { a: { x: 10, y: 20 }, auto: { x: 216, y: 56 } },
    sizes: { auto: { width: 250, height: 140 } }, viewport: { x: 4, y: 6, zoom: .9 } };
  assert.equal(saveCanvasState(storage, saved), true); assert.deepEqual(readCanvasState(storage), saved);
  memory.set(CANVAS_STORAGE_KEY, '{bad'); assert.deepEqual(readCanvasState(storage), emptyCanvas());
  memory.set(CANVAS_STORAGE_KEY, JSON.stringify({ version: 1, pins: { bad: { x: null, y: 4 }, good: { x: 2, y: 3 } }, viewport: { x: 0, y: 0, zoom: -1 } }));
  assert.deepEqual(readCanvasState(storage), { ...emptyCanvas(), pins: { good: { x: 2, y: 3 } }, positions: { good: { x: 2, y: 3 } } }, 'Older pin-only storage migrates without moving a pin.');
  memory.set(CANVAS_STORAGE_KEY, JSON.stringify({ ...saved, positions: { bad: { x: 2, y: null }, a: { x: 900, y: 900 } }, sizes: { bad: { width: -1, height: 30 } } }));
  assert.deepEqual(readCanvasState(storage), { ...saved, positions: { a: saved.pins.a }, sizes: {} }, 'Malformed auto placements and sizes are discarded; pins take precedence.');
  const denied = { getItem: () => { throw Error('denied'); }, setItem: () => { throw Error('denied'); } };
  assert.deepEqual(readCanvasState(denied), emptyCanvas()); assert.equal(saveCanvasState(denied, saved), false);
});

test('by ticket shows only the sub-agents on that ticket and folds the rest into one line', () => {
  const root = session('lead'), on = child('on-ticket', root), off = child('off-ticket', root);
  const work = linked([root, on], ticket('shared'), ['working', 'working']);
  const model = projectAgentCanvas(workspace([root, on, off]), work, { now: NOW, view: 'ticket' });
  const lead = model.nodes.find(n => n.kind === 'agent' && n.conversationId === conversationIdentity(root) && n.depth === 1);
  assert.ok(lead, 'the lead hangs under its ticket');
  const kids = model.nodes.filter(n => n.parentId === lead!.id);
  assert.ok(kids.some(n => n.conversationId === conversationIdentity(on)));
  assert.ok(!kids.some(n => n.conversationId === conversationIdentity(off)));
  assert.ok(kids.some(n => n.kind === 'more' && /on other tickets/.test(n.label) && (n.foldedIds ?? []).includes(conversationIdentity(off))));
});
