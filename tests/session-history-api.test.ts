import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { createApi } from '../server/app';
import type { AgentSession } from '../shared/contracts';

test('a native alias uses canonical history and sends exactly once through its registered bridge', async () => {
  const store = new BoardStore(':memory:');
  const service = new BoardService({ home: '/unused', dataDir: '/unused', demo: false, port: 47831, config: { sessionRoots: [] } }, store);
  const alias = 'claude:11111111-1111-4111-8111-111111111111';
  const session: AgentSession = { id: 'happier:registered', nativeId: alias.slice(7), bridgeId: 'registered', provider: 'claude', source: 'happier', title: 'Synthetic', state: 'unknown', observation: 'history', observedAt: '', lastActivityAt: null, directory: null, branch: null, controllable: true, controlReason: null, capabilities: { send: true, attach: false, resume: false, switchProvider: false }, threadIds: [], identity: { nativeId: alias.slice(7), nativeIdSource: 'bridge-metadata', bridgeId: 'registered', aliases: [alias] } };
  service.snapshot = async () => ({ project: { title: '', repository: null, url: null }, sessions: [session], tickets: [], threads: [], statuses: [], connectors: [], fetchedAt: '', stale: false, warnings: [], demo: false });
  service.sessions = async () => [session];
  let sent = 0, read = 0;
  service.bridge.identity = async () => session.nativeId;
  service.native.detail = async (id, before) => { read++; assert.equal(id, alias); assert.equal(before, 'cursor'); return { session, messages: [], truncated: false, history: { before: null, hasMore: false, limitation: null } }; };
  service.bridge.send = async (id, text, requestId) => { sent++; assert.equal(id, session.id); assert.equal(text, 'Synthetic message'); return { ok: true, receiptId: requestId, message: 'Queued' }; };
  const app = createApi(service);
  const headers = { Origin: 'http://127.0.0.1:5176', 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' };
  try {
    const detail = await app.request(`/api/sessions/${encodeURIComponent(session.id)}?before=cursor`);
    assert.equal(detail.status, 200); assert.equal(read, 1);
    const requestId = randomUUID(), body = JSON.stringify({ text: 'Synthetic message', requestId });
    const first = await app.request(`/api/sessions/${encodeURIComponent(alias)}/messages`, { method: 'POST', headers, body });
    const retry = await app.request(`/api/sessions/${encodeURIComponent(session.id)}/messages`, { method: 'POST', headers, body });
    assert.equal(first.status, 200); assert.deepEqual(await retry.json(), await first.json()); assert.equal(sent, 1);
    service.bridge.identity = async () => 'different-native-id';
    const changed = await app.request(`/api/sessions/${encodeURIComponent(alias)}/messages`, { method: 'POST', headers, body: JSON.stringify({ text: 'Wrong target', requestId: randomUUID() }) });
    assert.equal(changed.status, 409); assert.equal((await changed.json()).code, 'NATIVE_IDENTITY_CHANGED'); assert.equal(sent, 1);
    session.capabilities.send = false;
    const refused = await app.request(`/api/sessions/${encodeURIComponent(alias)}/messages`, { method: 'POST', headers, body: JSON.stringify({ text: 'Other', requestId: randomUUID() }) });
    assert.equal(refused.status, 409); assert.equal(sent, 1);
    const hugeCursor = await app.request(`/api/sessions/${encodeURIComponent(alias)}?before=${'a'.repeat(1501)}`);
    assert.equal(hugeCursor.status, 400);
  } finally { store.close(); }
});

test('opening a native chat does not wait for GitHub or unrelated question scans', async () => {
  const store = new BoardStore(':memory:');
  const service = new BoardService({ home: '/unused', dataDir: '/unused', demo: false, port: 47831, config: { sessionRoots: [] } }, store);
  const id = `codex:${randomUUID()}`;
  const session: AgentSession = { id, nativeId: id.slice(6), bridgeId: null, provider: 'codex', source: 'codex', title: 'Native title', state: 'unknown', observation: 'history', observedAt: '', lastActivityAt: null, directory: '/demo', branch: null, controllable: false, controlReason: null, capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [] };
  let unrelatedReads = 0;
  const blocked = () => { unrelatedReads++; return new Promise<never>(() => {}); };
  service.github.get = blocked;
  service.nativeInputs.read = blocked;
  service.bridge.list = async () => [];
  service.native.list = async () => [session];
  service.nativeActions.decorate = async sessions => sessions;
  service.native.detail = async (requested, before) => {
    assert.equal(requested, id);
    assert.equal(before, 'older-page');
    return { session, messages: [{ id: 'reply', role: 'assistant', text: 'Saved reply.', createdAt: null }], truncated: false, history: { before: null, hasMore: false, limitation: null } };
  };
  service.attention.updatePreferences(session, { titleOverride: 'My title', pinned: true });
  const app = createApi(service);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      app.request(`/api/sessions/${encodeURIComponent(id)}?before=older-page`),
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(Error('Chat waited for an unrelated source')), 1_000); }),
    ]);
    assert.equal(response.status, 200);
    const detail = await response.json();
    assert.equal(detail.session.preferences.titleOverride, 'My title');
    assert.equal(detail.session.preferences.pinned, true);
    assert.equal(detail.session.capabilities.send, false);
    assert.equal(detail.messages[0].text, 'Saved reply.');
    assert.equal(unrelatedReads, 0);
  } finally { clearTimeout(timeout); store.close(); }
});

test('an explicitly opened terminal remains discoverable after its process disappears, without adding folder roots', async () => {
  const store = new BoardStore(':memory:');
  const service = new BoardService({ home: '/unused', dataDir: '/unused', demo: false, port: 47831, config: { sessionRoots: [] } }, store);
  const nativeId = randomUUID(), id = `claude:${nativeId}`;
  const session: AgentSession = { id, nativeId, bridgeId: null, provider: 'claude', source: 'claude', title: 'Saved conversation', state: 'unknown', observation: 'history', observedAt: '', lastActivityAt: null, directory: '/outside-configured-roots', branch: null, controllable: false, controlReason: null, capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [] };
  let pins: string[] = [], reads = 0, acted = 0;
  service.native.pinQuestions = ids => { pins = ids; };
  service.native.list = async () => [];
  service.bridge.list = async () => [];
  service.native.detail = async requested => { reads++; return requested === id ? { session, messages: [], truncated: false } : null; };
  service.nativeActions.act = async (target, action, requestId) => {
    acted++; assert.equal(target.nativeId, nativeId); assert.equal(action, 'open');
    assert.ok(pins.includes(id), 'The action-time presence scan must retain this exact identity before launch.');
    store.db.prepare('INSERT INTO native_terminal_launches VALUES(?,?,?,?,?,?,?)').run(requestId, 'claude', nativeId, 'resume', 'synthetic-terminal', new Date().toISOString(), nativeId);
    return { requestId, action, outcome: 'opened', code: 'NATIVE_OPENED', provider: 'claude', nativeId, parentNativeId: null, terminal: 'iterm-tmux', at: new Date().toISOString() };
  };
  service.nativeActions.decorate = async sessions => sessions;
  try {
    const result = await service.nativeAction(id, 'open', randomUUID());
    assert.equal(result.nativeId, nativeId); assert.equal(reads, 1); assert.equal(acted, 1);
    await service.sessions();
    assert.ok(pins.includes(id));
    assert.deepEqual(service.runtime.config.sessionRoots, []);
    await assert.rejects(service.nativeAction(`claude:${randomUUID()}`, 'open', randomUUID()), /Session introuvable/);
    assert.equal(acted, 1);
  } finally { store.close(); }
});
