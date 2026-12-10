import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { createApi } from '../server/app';
import type { AgentSession, WorkspaceSnapshot } from '../shared/contracts';

const headers = { Origin: 'http://127.0.0.1:47831', 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' };
function fixture() {
  const store = new BoardStore(':memory:');
  const service = new BoardService({ home: '/unused', dataDir: '/unused', demo: false, port: 47831, config: { sessionRoots: [] } }, store);
  const nativeId = randomUUID(), id = `claude:${nativeId}`;
  const session: AgentSession = { id, nativeId, bridgeId: null, provider: 'claude', source: 'claude', title: 'Synthetic ticket worker', state: 'unknown', observation: 'history', observedAt: '', lastActivityAt: null, directory: '/outside-discovery', branch: null, controllable: false, controlReason: null, capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [] };
  let retained: string[] = [], reads = 0;
  service.native.pinQuestions = ids => { retained = ids; };
  service.native.list = async () => retained.includes(id) ? [session] : [];
  service.bridge.list = async () => [];
  service.nativeActions.decorate = async sessions => sessions;
  service.native.detail = async requested => { reads++; return requested === id ? { session, messages: [], truncated: false } : null; };
  service.snapshot = async () => ({ project: { title: '', repository: null, url: null }, sessions: await service.sessions(), tickets: [], threads: store.threads(), statuses: [], connectors: [], fetchedAt: '', stale: false, warnings: [], demo: false } satisfies WorkspaceSnapshot);
  service.nativeActions.act = async () => { throw Error('Linking must never launch or focus a runtime'); };
  return { store, service, session, id, app: createApi(service), retained: () => retained, reads: () => reads };
}

test('an exact saved worker omitted by discovery can be linked and remains in the roster', async () => {
  const f = fixture();
  try {
    assert.equal((await f.service.sessions()).length, 0);
    const response = await f.app.request('/api/threads', { method: 'POST', headers, body: JSON.stringify({ title: 'Synthetic task', ticketIds: [], sessionIds: [f.id] }) });
    assert.equal(response.status, 201);
    const detail = await response.json();
    assert.deepEqual(detail.thread.sessionIds, [f.id]);
    assert.equal(f.reads(), 1);
    assert.ok(f.retained().includes(f.id));
    const listed = (await f.service.sessions()).find(s => s.id === f.id)!;
    assert.ok(listed.threadIds.includes(detail.thread.id));
    assert.equal(listed.capabilities.send, false);
    assert.equal(listed.state, 'unknown');
    assert.deepEqual(f.service.runtime.config.sessionRoots, []);
  } finally { f.store.close(); }
});

test('adding a saved worker to existing work retains it without a GitHub read', async () => {
  const f = fixture();
  try {
    const thread = f.store.createThread('Existing task', [], []).thread;
    f.service.snapshot = async () => { throw Error('Session linking must not wait for GitHub'); };
    const response = await f.app.request(`/api/threads/${thread.id}/sessions`, { method: 'POST', headers, body: JSON.stringify({ sessionId: f.id }) });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).thread.sessionIds, [f.id]);
    assert.ok(f.retained().includes(f.id));
  } finally { f.store.close(); }
});

test('missing, purged and private assessment identities cannot create a work link', async () => {
  const f = fixture();
  try {
    const create = (id: string) => f.app.request('/api/threads', { method: 'POST', headers, body: JSON.stringify({ title: 'Refused', ticketIds: [], sessionIds: [id] }) });
    assert.equal((await create(`claude:${randomUUID()}`)).status, 404);
    f.service.artifacts.privateReviewNativeIds = () => new Set([f.id]);
    const before = f.reads();
    assert.equal((await create(f.id)).status, 404);
    assert.equal(f.reads(), before);
    f.service.artifacts.privateReviewNativeIds = () => new Set();
    f.service.personalAgents.isPurgedSession = id => id === f.session.nativeId;
    assert.equal((await create(f.id)).status, 404);
    assert.equal(f.reads(), before);
    assert.equal(f.store.threads().length, 0);
    assert.ok(!f.retained().includes(f.id));
  } finally { f.store.close(); }
});

test('work links preserve a visible native alias for later history retention', async () => {
  const f = fixture();
  try {
    const bridge = { ...f.session, id: 'happier:synthetic', identity: { nativeId: f.session.nativeId!, nativeIdSource: 'bridge-metadata' as const, bridgeId: 'synthetic', aliases: [f.id] } };
    f.service.snapshot = async () => ({ project: { title: '', repository: null, url: null }, sessions: [bridge], tickets: [], threads: [], statuses: [], connectors: [], fetchedAt: '', stale: false, warnings: [], demo: false });
    const linked = await f.service.createThread({ title: 'Alias task', ticketIds: [], sessionIds: [f.id] });
    assert.deepEqual(linked.thread.sessionIds, [f.id]);
    assert.ok(f.retained().includes(f.id));
    assert.equal(f.reads(), 0);
  } finally { f.store.close(); }
});
