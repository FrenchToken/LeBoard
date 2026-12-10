import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveHeadlessT3Url, wrapHubAsAgentEngine } from '../server/agent-engine';
import { T3_DEFAULT_BASE_URL } from '../server/t3-client';
import type { T3ThreadHub } from '../server/t3-threads';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';

test('#729 resolveHeadlessT3Url allows loopback overrides and rejects remote SSRF URLs', () => {
  assert.equal(resolveHeadlessT3Url(undefined), T3_DEFAULT_BASE_URL);
  assert.equal(resolveHeadlessT3Url(''), T3_DEFAULT_BASE_URL);
  assert.equal(resolveHeadlessT3Url('http://127.0.0.1:4100/extra/path'), 'http://127.0.0.1:4100');
  assert.equal(resolveHeadlessT3Url('http://localhost:3773'), 'http://localhost:3773');
  assert.equal(resolveHeadlessT3Url('http://[::1]:3773'), 'http://[::1]:3773');
  // Non-loopback / bad scheme rejected back to loopback default.
  assert.equal(resolveHeadlessT3Url('https://evil.example.com:3773'), T3_DEFAULT_BASE_URL);
  assert.equal(resolveHeadlessT3Url('http://169.254.169.254/latest'), T3_DEFAULT_BASE_URL);
  assert.equal(resolveHeadlessT3Url('file:///etc/passwd'), T3_DEFAULT_BASE_URL);
});

test('#729 AgentEngine exposes unified status and masks baseUrl for observers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-engine-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({
    home: root, dataDir: root, port: 47831, demo: false,
    config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } },
  }, store);

  const overviewFn = async () => ({
    engine: { state: 'connected' as const },
    scopes: ['orchestration:read', 'orchestration:operate'],
    canOperate: true,
    serverVersion: '0.1.14',
    orchestrationProtocolVersion: 2,
    projects: [
      { id: 'p1', title: 'La Régie', archived: false },
      { id: 'p2', title: 'Old', archived: true },
    ],
    threads: [
      { id: 't1', title: 'Active', projectId: 'p1', projectName: 'La Régie', provider: 'claude', providerInstanceId: null, model: null, status: 'idle', working: false, waitingForApproval: false, activeRunId: null, updatedAt: null, createdAt: null, archived: false },
      { id: 't2', title: 'Archived', projectId: 'p1', projectName: 'La Régie', provider: 'codex', providerInstanceId: null, model: null, status: 'idle', working: false, waitingForApproval: false, activeRunId: null, updatedAt: null, createdAt: null, archived: true },
    ],
    providers: [
      { id: 'claudeAgent', provider: 'claude', label: 'Claude', enabled: true, status: 'ready', models: [] },
      { id: 'cursor', provider: 'cursor', label: 'Cursor', enabled: false, status: 'disabled', models: [] },
    ],
  });
  const mockHub = {
    overview: overviewFn,
    reconnect: overviewFn,
  } as unknown as T3ThreadHub;

  try {
    const engine = wrapHubAsAgentEngine(mockHub, 'http://127.0.0.1:3773');
    const ownerStatus = await engine.status({ observer: false });
    assert.equal(ownerStatus.backend, 't3-headless');
    assert.equal(ownerStatus.connected, true);
    assert.equal(ownerStatus.canOperate, true);
    assert.equal(ownerStatus.baseUrl, 'http://127.0.0.1:3773');
    assert.equal(ownerStatus.providerCount, 1);
    assert.equal(ownerStatus.projectCount, 1);
    assert.equal(ownerStatus.threadCount, 1);
    assert.ok(ownerStatus.layersOnTop.includes('hey-clicky'));

    const obsStatus = await engine.status({ observer: true });
    assert.equal(obsStatus.baseUrl, null, 'observer must not see loopback baseUrl');

    const app = createApi(service, { t3Hub: mockHub });
    assert.ok(service.agentEngine(), 'service has AgentEngine attached');

    const resOwner = await app.request('http://127.0.0.1:47831/api/engine/status');
    assert.equal(resOwner.status, 200);
    const jsonOwner = await resOwner.json() as { backend: string; connected: boolean; baseUrl: string | null };
    assert.equal(jsonOwner.backend, 't3-headless');
    assert.equal(jsonOwner.connected, true);
    assert.equal(jsonOwner.baseUrl, 'http://127.0.0.1:3773');

    const resObs = await app.request('http://127.0.0.1:47831/api/engine/status?observer=1');
    assert.equal(resObs.status, 200);
    const jsonObs = await resObs.json() as { baseUrl: string | null };
    assert.equal(jsonObs.baseUrl, null);
  } finally {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.questionAnswers.shutdown(), service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
    store.close(); rmSync(root, { recursive: true, force: true });
  }
});
