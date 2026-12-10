import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NativeApps, type DesktopSession } from '../server/native-apps';
import { desktopCatalog, withDesktopMetadata } from '../server/desktop-catalog';
import { NativeSessions } from '../server/native-sessions';
import { AttentionStore } from '../server/attention';
import type { LocalPresence } from '../server/presence';
import type { AgentSession } from '../shared/contracts';
import { demoSnapshot } from '../server/demo';
import { desktopRuns, preferCurrentRuns } from '../src/lib/chats';
import { lineageOf, readRosterFilters } from '../src/lib/roster';
import { buildGraph } from '../src/lib/chatGraph';

const sid = (id: string) => `claude:${id}`;
const session = (id: string = randomUUID()): AgentSession => ({ ...demoSnapshot().sessions[0], id: sid(id), nativeId: id,
  provider: 'claude', title: 'Transcript title', nativeName: 'Transcript title', identity: undefined,
  preferences: undefined, archived: null, spawnedBy: null, nativeActions: undefined,
  lastInteractionAt: { at: '2026-10-26T12:00:00.000Z', source: 'Claude transcript' },
  lastActivityAt: '2026-10-28T12:00:00.000Z' });
const desktop = (nativeId: string = randomUUID(), extra: Partial<DesktopSession> = {}): DesktopSession => ({
  id: sid(nativeId), nativeId, provider: 'claude', desktopId: `local_${randomUUID()}`, scope: 'account/org',
  title: 'Native title', titleDeclared: true, directory: '/example/project', local: true, pinned: false,
  archived: false, model: null, effort: null, permissionMode: null, modifiedAt: Date.now(), ...extra,
});

test('desktop lineage resolves stable desktop IDs to current native runs and keeps forks distinct', () => {
  const old = randomUUID(), parent = desktop(undefined, { priorNativeIds: [old] });
  const worker = desktop(undefined, { title: 'Named worker', parentDesktopId: parent.desktopId, parentRelation: 'spawn' });
  const fork = desktop(undefined, { title: parent.title, parentDesktopId: parent.desktopId, parentRelation: 'fork' });
  const unrelated = desktop(undefined, { title: parent.title });
  const catalog = desktopCatalog([parent, worker, fork, unrelated]);
  assert.equal(catalog.get(sid(old))?.conversation.currentSessionId, parent.id);
  const child = withDesktopMetadata(session(worker.nativeId), catalog);
  assert.equal(child.nativeName, 'Named worker');
  assert.equal(child.spawnedBy?.parentSessionId, parent.id);
  assert.equal(child.spawnedBy?.address, 'conversation');
  const forked = withDesktopMetadata(session(fork.nativeId), catalog);
  assert.equal(forked.spawnedBy, null);
  assert.equal(forked.desktopConversation?.parent?.relation, 'fork');
  assert.equal(withDesktopMetadata(session(unrelated.nativeId), catalog).spawnedBy, null);
  assert.deepEqual(child.capabilities, session().capabilities, 'A graph edge grants no control');
});

test('desktop activity uses native events, never focus, mtime or another run activity', () => {
  const old = session(), current = session();
  const metadata = desktop(current.nativeId!, { priorNativeIds: [old.nativeId!],
    interactionAt: '2026-10-27T13:00:00.000Z', activityAt: '2026-10-27T14:00:00.000Z' });
  const catalog = desktopCatalog([metadata]);
  const updated = withDesktopMetadata(current, catalog), prior = withDesktopMetadata(old, catalog);
  assert.equal(updated.lastInteractionAt?.at, metadata.interactionAt);
  assert.equal(updated.lastActivityAt, metadata.activityAt);
  assert.equal(prior.lastInteractionAt, old.lastInteractionAt);
  assert.equal(prior.title, old.title);
  assert.equal(prior.id, old.id);
  assert.equal(updated.identity, current.identity, 'Previous histories are never aliases');
  const noTitle = desktopCatalog([{ ...metadata, titleDeclared: false, title: 'Generic fallback' }]);
  assert.equal(withDesktopMetadata(current, noTitle).nativeName, current.nativeName);
});

test('exact parents survive account migration while ambiguous identities, self links, cycles and remote records remain excluded', () => {
  const a = desktop(), b = desktop(), c = desktop();
  const crossScope = { ...b, scope: 'other/org', parentDesktopId: a.desktopId, parentRelation: 'spawn' as const };
  assert.deepEqual(desktopCatalog([a, crossScope]).get(b.id)?.conversation.parent, {sessionId:a.id,relation:'spawn'});
  assert.equal(desktopCatalog([{ ...a, local: false }]).size, 0);
  assert.equal(desktopCatalog([a, { ...b, desktopId: a.desktopId }]).size, 0);
  const duplicate = { ...b, priorNativeIds: [a.nativeId] };
  const ambiguous = desktopCatalog([a, duplicate]);
  assert.equal(ambiguous.has(a.id), false);
  assert.deepEqual(ambiguous.get(b.id)?.conversation.previousSessionIds, []);
  const self = desktopCatalog([{ ...a, parentDesktopId: a.desktopId, parentRelation: 'spawn' }]);
  assert.equal(self.get(a.id)?.conversation.parent, undefined);
  const cycle = desktopCatalog([{ ...a, parentDesktopId: b.desktopId, parentRelation: 'spawn' },
    { ...b, parentDesktopId: a.desktopId, parentRelation: 'spawn' },
    { ...c, parentDesktopId: a.desktopId, parentRelation: 'spawn' }]);
  assert.equal(cycle.get(a.id)?.conversation.parent, undefined);
  assert.equal(cycle.get(b.id)?.conversation.parent, undefined);
  assert.equal(cycle.get(c.id)?.conversation.parent?.sessionId, a.id);
});

test('the native reader accepts declared lineage and event clocks but excludes private payloads and mismatched files', async () => {
  const home = await mkdtemp(join(tmpdir(), 'desktop-lineage-'));
  const folder = join(home, 'Library/Application Support/Claude/claude-code-sessions', randomUUID(), randomUUID());
  await mkdir(folder, { recursive: true });
  const id = randomUUID(), old = randomUUID(), parent = `local_${randomUUID()}`, desktopId = `local_${randomUUID()}`;
  const path = join(folder, `${desktopId}.json`);
  try {
    const data = { sessionId: desktopId, cliSessionId: id, cwd: home,
      priorCliSessionIds: [old, old, id, '../bad'], spawnedFrom: { sessionId: parent, title: 'Worker title', userFork: true },
      latestUserFrameAt: Date.parse('2026-10-27T10:00:00Z'), lastTurnEdgeAt: Date.parse('2026-10-27T11:00:00Z'),
      lastFocusedAt: Date.parse('2026-10-28T12:00:00Z'), indexedAt: Date.parse('2026-10-28T13:00:00Z'),
      origin: { body: 'PRIVATE_TRANSCRIPT_CANARY' } };
    await writeFile(path, JSON.stringify(data));
    await utimes(path, new Date('2026-10-29'), new Date('2026-10-29'));
    await writeFile(join(folder, `local_${randomUUID()}.json`), JSON.stringify(data));
    const rows = await new NativeApps(home).claude();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, 'Worker title');
    assert.deepEqual(rows[0].priorNativeIds, [old]);
    assert.equal(rows[0].parentDesktopId, parent);
    assert.equal(rows[0].parentRelation, 'fork');
    assert.equal(rows[0].interactionAt, '2026-10-27T10:00:00.000Z');
    assert.equal(rows[0].activityAt, '2026-10-27T11:00:00.000Z');
    assert.doesNotMatch(JSON.stringify(rows), /CANARY|origin|lastFocusedAt|indexedAt/);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('retained prior runs discover the current desktop family outside recent roots without merging histories', async () => {
  const home = await mkdtemp(join(tmpdir(), 'desktop-discovery-'));
  const project = join(home, '.claude/projects/fixture'), registry = join(home, 'Library/Application Support/Claude/claude-code-sessions', randomUUID(), randomUUID());
  await mkdir(project, { recursive: true }); await mkdir(registry, { recursive: true });
  const old = randomUUID(), current = randomUUID(), child = randomUUID(), unrelated = randomUUID(), logical = `local_${old}`;
  const metadata = async (nativeId: string, data: object) => {
    const desktopId = nativeId === current ? logical : `local_${randomUUID()}`;
    await writeFile(join(registry, desktopId + '.json'), JSON.stringify({ sessionId: desktopId, cliSessionId: nativeId, cwd: home, ...data }));
  };
  for (const id of [old, current, child, unrelated]) await writeFile(join(project, id + '.jsonl'),
    JSON.stringify({ type: 'user', uuid: randomUUID(), sessionId: id, cwd: home, timestamp: '2026-10-26T10:00:00Z', message: { role: 'user', content: 'History of ' + id } }) + '\n');
  try {
    await metadata(current, { title: 'Coordinator now', priorCliSessionIds: [old], latestUserFrameAt: Date.parse('2026-10-27T10:00:00Z') });
    await metadata(child, { title: 'Worker now', spawnedFrom: { sessionId: logical, taskId: 'synthetic-task' } });
    await metadata(unrelated, { title: 'Coordinator now' });
    const presence = { read: async () => ({ records: [], sources: [] }) } as unknown as LocalPresence;
    const native = new NativeSessions({ home, dataDir: home, port: 1, demo: false, config: { sessionRoots: [join(home, 'selected')] } }, presence);
    native.pinQuestions([sid(old)]);
    let rows = await native.list();
    assert.deepEqual(new Set(rows.map(s => s.id)), new Set([sid(old), sid(current), sid(child)]));
    assert.equal(rows.find(s => s.id === sid(current))?.nativeName, 'Coordinator now');
    assert.equal(rows.find(s => s.id === sid(child))?.spawnedBy?.parentSessionId, sid(current));
    assert.equal(rows.find(s => s.id === sid(current))?.lastInteractionAt?.at, '2026-10-27T10:00:00.000Z');
    const oldDetail = await native.detail(sid(old));
    assert.equal(oldDetail?.session.id, sid(old));
    assert.ok(oldDetail?.messages.some(m => m.text.includes(old)));
    assert.ok(!oldDetail?.messages.some(m => m.text.includes(current)));
    await metadata(current, { title: 'Renamed coordinator', priorCliSessionIds: [old], latestUserFrameAt: Date.parse('2026-10-27T14:00:00Z') });
    rows = await native.list(true);
    assert.equal(rows.find(s => s.id === sid(current))?.nativeName, 'Renamed coordinator');
    assert.equal(rows.find(s => s.id === sid(current))?.lastInteractionAt?.at, '2026-10-27T14:00:00.000Z');
    assert.equal((await native.references()).length, 0, 'Exact discovery does not authorize bulk history ingestion');
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('preferences follow declared desktop generations and explicit edits win without changing historical rows', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const store = new AttentionStore(db), old = session(), current = session(), next = session(), sibling = session();
    store.updatePreferences(old, { pinned: true, titleOverride: 'My coordinator' });
    const oldRow = db.prepare('SELECT * FROM agent_preferences WHERE id=?').get(old.id);
    current.desktopConversation = { id: 'local_' + old.nativeId, currentSessionId: current.id, previousSessionIds: [old.id], source: 'Synthetic desktop' };
    let decorated = store.decorate([old, current, sibling]);
    assert.equal(decorated[1].preferences?.pinned, true);
    assert.equal(decorated[1].preferences?.titleOverride, 'My coordinator');
    assert.equal(decorated[2].preferences?.pinned, false);
    assert.deepEqual(db.prepare('SELECT * FROM agent_preferences WHERE id=?').get(old.id), oldRow);
    store.updatePreferences(current, { pinned: false, titleOverride: 'Changed name' });
    next.desktopConversation = { ...current.desktopConversation, currentSessionId: next.id, previousSessionIds: [old.id, current.id] };
    decorated = store.decorate([next]);
    assert.equal(decorated[0].preferences?.pinned, false);
    assert.equal(decorated[0].preferences?.titleOverride, 'Changed name');
  } finally { db.close(); }
});

test('the current graph keeps named workers and independent forks, while historical readers retain exact runs', () => {
  const old = session(), current = session(), worker = session(), oldTask = session(), fork = session();
  const descriptor = { id: 'local_' + old.nativeId, currentSessionId: current.id, previousSessionIds: [old.id], source: 'Synthetic desktop' };
  old.desktopConversation = descriptor; current.desktopConversation = descriptor;
  const childOf = (s: AgentSession, parent: AgentSession) => ({ ...s, spawnedBy: { parentSessionId: parent.id, parentNativeId: parent.nativeId!, childRef: s.nativeId!, address: 'conversation' as const, source: 'Native registry', relation: 'spawn' as const } });
  fork.nativeActions = { open: { kind: 'resume-terminal', enabled: true, reason: null }, fork: { enabled: true, reason: null }, forkedFrom: { provider: 'claude', nativeId: current.nativeId! } };
  const sessions = [old, current, childOf(worker, current), childOf(oldTask, old), fork];
  const lineage = lineageOf(sessions, new Map(sessions.map(s => [s.id, s]))), runs = desktopRuns(sessions);
  const drawn = preferCurrentRuns(sessions, lineage, runs);
  assert.deepEqual(drawn.map(s => s.id), [current.id, worker.id, fork.id]);
  assert.equal(runs.currentOf.get(old.id), current.id);
  assert.deepEqual(runs.previousOf.get(current.id)?.map(s => s.id), [old.id]);
  assert.ok(preferCurrentRuns(sessions, lineage, runs, new Set([old.id])).some(s => s.id === old.id));
  const graph = buildGraph({ sessions: drawn, lineage, needsOf: () => 0, providerLabel: s => s.provider, keep: new Set() }, readRosterFilters(''), current.id, new Set());
  assert.equal(graph.familyOf.get(worker.id), current.id);
  assert.equal(graph.familyOf.get(fork.id), current.id);
  const codex = { ...session(), provider: 'codex' as const };
  const unchanged = [codex, session()];
  assert.equal(preferCurrentRuns(unchanged, lineage, desktopRuns(unchanged)), unchanged);
  assert.equal(desktopRuns([old]).currentOf.size, 0, 'No current run means no hidden history');
});
