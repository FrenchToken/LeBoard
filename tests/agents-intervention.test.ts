import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import type { WorkSnapshot } from '../shared/work';
import type { WorkspaceSnapshot } from '../shared/contracts';

test('Step in marks only accepted sends, retries once, and retains owner and task-only guards', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agents-intervention-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home: root, dataDir: root, demo: true, port: 47990, config: { sessionRoots: [] } }, store);
  const app = createApi(service), base = 'http://127.0.0.1:47990';
  const headers = { 'Content-Type': 'application/json', Origin: base, 'X-Master-Board-Action': 'local' };
  const main = service.mainAgents.snapshot().entries[0].sessionId;
  const workspace = { demo: true, sessions: [{ id: main, title: 'Guide', provider: 'claude' }, { id: 'child', title: 'Launch review', provider: 'codex', spawnedBy: { address: 'conversation', parentSessionId: main, source: 'Synthetic spawn', relation: 'spawn' } }], inputRequests: [] } as unknown as WorkspaceSnapshot;
  service.workspaceView.get = async () => workspace;
  service.workSnapshot = async () => ({ sessions: [] } as unknown as WorkSnapshot);
  const accepted = new Set<string>(); let outcome: 'accepted' | 'uncertain' = 'uncertain';
  service.nativeChat.dispatch = async (_id, raw) => { const input = raw as { requestId: string }; if (outcome === 'accepted') accepted.add(input.requestId); return { requestId: input.requestId, outcome }; };
  const input = { requestId: randomUUID(), text: 'Check the button label.' };
  const send = (id = 'child', extra = {}) => app.request(`${base}/api/agents/${id}/step-in`, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(input) });
  try {
    assert.equal((await send('child', { Origin: 'https://example.com' })).status, 403);
    assert.equal((await send('child', { Cookie: 'mb_observer=1' })).status, 403);
    assert.equal((await app.request(`${base}/api/agents/child/step-in?observer=1`, { method: 'POST', headers, body: JSON.stringify(input) })).status, 403);
    assert.equal((await app.request(`${base}/api/agents/characters?observer=1`, { method: 'POST', headers, body: JSON.stringify({ family: 'drops', expectedVersion: 0, requestId: randomUUID() }) })).status, 403);
    assert.equal((await send()).status, 202);
    assert.equal(store.db.prepare('SELECT count(*) n FROM agent_interventions').get()?.n, 0);
    outcome = 'accepted';
    const first = await (await send()).json(); const second = await (await send()).json();
    assert.deepEqual(second, first); assert.equal(first.note.parentId, main); assert.equal(first.note.notification, 'unavailable');
    assert.equal(accepted.size, 1); assert.equal(store.db.prepare('SELECT count(*) n FROM agent_interventions').get()?.n, 1);
    workspace.sessions[1].spawnedBy!.address = 'task-only';
    assert.equal((await send()).status, 409);
    assert.equal((await send(main)).status, 409);
    const read = await app.request(`${base}/api/agents/child/interventions`);
    assert.equal((await read.json()).notes.length, 1);
    assert.equal(service.personalAgents.all().flatMap(agent => agent.events).length, 0, 'No parent event or native work is fabricated.');
  } finally {
    await Promise.all([service.personalAgents.shutdown(), service.personalReaderJobs.shutdown(), service.companion.shutdown(), service.coordination.shutdown(), service.continuations.shutdown()]);
    store.close(); rmSync(root, { recursive: true, force: true });
  }
});
