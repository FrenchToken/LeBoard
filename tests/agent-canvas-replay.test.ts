import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { demoSnapshot } from '../server/demo';
import { createCanvasReplay, loadCanvasSnapshots } from '../scripts/chat-bench/canvas-server';
import type { WorkSnapshot } from '../shared/work';

test('the snapshot replay refuses every mutation and never redirects to a live service', async () => {
  const workspace = demoSnapshot();
  const work = { observedAt: workspace.fetchedAt, tickets: [], sessions: [], warnings: [] } as unknown as WorkSnapshot;
  const replay = createCanvasReplay({ workspace, work, messages: null }, '/nonexistent-synthetic-dist');
  const read = await replay.app.request('/api/workspace');
  assert.equal(read.status, 200); const body = await read.json();
  assert.equal(body.sessions.length, workspace.sessions.length); assert.equal(body.demo, false);
  assert.deepEqual(body.replay, { kind: 'real-data-snapshot', observedAt: work.observedAt });
  assert.equal(workspace.demo, true, 'Production demo input and its existing labels are not changed.');
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
    const response = await replay.app.request('/api/sessions/synthetic/open', { method });
    assert.equal(response.status, 403); assert.equal(response.headers.get('location'), null);
  }
  assert.equal(replay.attempts.length, 4);
  const native = await replay.app.request('/api/sessions/synthetic/native');
  assert.equal(native.status, 503); assert.equal(native.headers.get('location'), null);
  assert.match(read.headers.get('content-security-policy')!, /connect-src 'self'/);
  assert.equal(read.headers.get('cache-control'), 'no-store');
});

test('source sessions are returned by exact id and synthetic additions affect only replay memory', async () => {
  const workspace = demoSnapshot(), source = workspace.sessions[0];
  const count = workspace.sessions.length;
  const replay = createCanvasReplay({ workspace, work: {} as WorkSnapshot, messages: null }, '/synthetic-dist');
  const response = await replay.app.request(`/api/sessions/${encodeURIComponent(source.id)}`);
  const detail = await response.json();
  assert.equal(detail.session.id, source.id); assert.deepEqual(detail.messages, []); assert.equal(detail.truncated, true);
  replay.addSession({ ...source, id: 'synthetic-addition', nativeId: 'synthetic-addition' });
  assert.equal((await (await replay.app.request('/api/workspace')).json()).sessions.length, count + 1);
  assert.equal(workspace.sessions.length, count);
});

test('replay exposes explicit root bindings without exposing personal events or running roles', async () => {
  const workspace = demoSnapshot(), source = workspace.sessions[0];
  const mainAgents = { version: 1, entries: [{ id: 'sample-main', label: 'Sample main', backing: { kind: 'session' as const, sessionId: source.id },
    sessionId: source.id, provider: source.provider as 'claude' | 'codex', order: 0, removable: true }] };
  const personalAgents = [{ role: 'coach' as const, nativeId: 'sample-coach', desktopId: 'local_sample-coach' }];
  const replay = createCanvasReplay({ workspace, work: {} as WorkSnapshot, messages: null, mainAgents, personalAgents }, '/synthetic-dist');
  const data = await (await replay.app.request('/api/workspace')).json();
  assert.deepEqual(data.mainAgents, mainAgents); assert.deepEqual(data.personalAgents, personalAgents);
  assert.deepEqual((await (await replay.app.request('/api/personal-agents')).json()).agents, []);
  assert.equal(workspace.mainAgents, undefined);
});

test('private snapshots cannot be loaded from the repository', () => {
  assert.throws(() => loadCanvasSnapshots(resolve('.')), /outside the repository/);
});
