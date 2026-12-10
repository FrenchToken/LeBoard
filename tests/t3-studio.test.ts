import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { observerReadGuard, OBSERVER_GET_ROUTES } from '../server/observer-filter';
import { T3ThreadHub, noT3Token, t3Api } from '../server/t3-threads';
import { canonicalT3Provider, parseT3Providers, parseT3Shell, type T3Transport } from '../server/t3-client';
import { parseRoute, paths } from '../src/router';
import type { T3OverviewView, T3ThreadView } from '../shared/t3-chat';
import { THREAD_ID, recordedTurn } from './fixtures/t3-engine-turn';

/* #530 Studio slices 3-4: multi-provider overview, instant reconnect, thread launch,
 * message dispatch (send/queue/steer with targetRunId), stop, inline approval responses
 * (including 397-char recorded v0.1.3 requestIds), owner-only header/origin enforcement,
 * token-rotation safety, and generation-guarded backoff.
 * Uses a fake transport only — never touches Keychain or 127.0.0.1:3773. */

const TOKEN = 'synthetic-studio-token-not-real-0000';
const PROJECT_ID = 'project:demo-1';
const LOCAL_POST = { 'content-type': 'application/json', 'x-master-board-action': 'local' };

interface FakeT3Options {
  scopes?: string[];
  authenticated?: boolean;
  shellStatus?: number;
  delayShellMs?: number;
}

function fakeStudioT3(options: FakeT3Options = {}) {
  const calls: string[] = [];
  const rpcRequests: Array<{ tag: string; payload: unknown }> = [];
  let authenticated = options.authenticated ?? true;
  let scopes = options.scopes ?? ['orchestration:read', 'orchestration:operate'];
  let shellDelay = options.delayShellMs ?? 0;

  const transport: T3Transport = {
    async request(url, init) {
      const path = new URL(url).pathname;
      calls.push(`${init.method} ${path}`);
      if (path === '/api/auth/session') {
        return {
          status: authenticated ? 200 : 401,
          json: async () => ({ authenticated, scopes }),
        };
      }
      if (path === '/api/orchestration/shell') {
        if (shellDelay > 0) await new Promise(resolve => setTimeout(resolve, shellDelay));
        const status = options.shellStatus ?? (authenticated ? 200 : 401);
        return {
          status,
          json: async () => ({
            projects: [
              { id: PROJECT_ID, title: 'La Régie', workspaceRoot: '/private/local/master-board' },
              { id: 'project:demo-2', title: 'Research Lab', workspaceRoot: '/private/local/lab' },
            ],
            threads: [
              {
                id: THREAD_ID,
                title: 'Refactor streaming timeline',
                projectId: PROJECT_ID,
                modelSelection: { provider: 'claudeAgent', instanceId: 'claudeAgent', model: 'claude-opus-5-5' },
                activityRunStatus: 'running',
                activeRunId: 'run:active-1',
                updatedAt: '2026-11-30T10:00:00.000Z',
                createdAt: '2026-11-30T09:00:00.000Z',
              },
              {
                id: 'thread:codex-1',
                title: 'Verify auth scopes',
                projectId: 'project:demo-2',
                modelSelection: { provider: 'codex', instanceId: 'codex', model: 'gpt-6.2-sol' },
                status: 'idle',
                updatedAt: '2026-11-30T08:00:00.000Z',
              },
              {
                id: 'thread:gemini-1',
                title: 'Polish studio UX',
                projectId: PROJECT_ID,
                modelSelection: { provider: 'antigravity', instanceId: 'antigravity', model: 'gemini-4-neon-high' },
                pendingRuntimeRequest: { requestId: 'req-pending-1', kind: 'command' },
                activeRunId: 'run:gemini-1',
                updatedAt: '2026-11-30T11:00:00.000Z',
              },
            ],
          }),
        };
      }
      if (path === '/api/auth/websocket-ticket/rpc') {
        if (!authenticated) return { status: 401, json: async () => ({}) };
        return { status: 200, json: async () => ({ ticket: 'ws-studio-ticket' }) };
      }
      return { status: 404, json: async () => ({}) };
    },
    openSocket(url, next) {
      calls.push(`WS ${new URL(url).pathname}`);
      queueMicrotask(() => next.onOpen());
      return {
        send(text) {
          const frame = JSON.parse(text) as Record<string, unknown>;
          if (frame._tag !== 'Request') return;
          const tag = String(frame.tag);
          calls.push(`RPC ${tag}`);
          rpcRequests.push({ tag, payload: frame.payload });
          if (tag === 'server.getConfig') {
            queueMicrotask(() => next.onMessage(JSON.stringify({
              _tag: 'Exit',
              requestId: frame.id,
              exit: {
                _tag: 'Success',
                value: {
                  providers: [
                    {
                      id: 'my-claude-work',
                      driver: 'claudeAgent',
                      label: 'Claude Work',
                      enabled: true,
                      status: 'ready',
                      models: [{ slug: 'claude-opus-5-5', name: 'Claude Opus 5.5' }],
                    },
                    {
                      id: 'codex',
                      driver: 'codex',
                      label: 'Codex',
                      enabled: true,
                      status: 'ready',
                      models: [{ slug: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' }],
                    },
                    {
                      id: 'antigravity',
                      driver: 'antigravity',
                      label: 'Gemini',
                      enabled: true,
                      status: 'ready',
                      models: [{ slug: 'gemini-4-neon-high', name: 'Gemini 4 Neon High' }],
                    },
                  ],
                },
              },
            })));
          } else if (tag === 'orchestration.launchThread') {
            queueMicrotask(() => next.onMessage(JSON.stringify({
              _tag: 'Exit',
              requestId: frame.id,
              exit: { _tag: 'Success', value: { threadId: 'thread:launched-1' } },
            })));
          } else if (tag === 'orchestration.dispatchCommand') {
            queueMicrotask(() => next.onMessage(JSON.stringify({
              _tag: 'Exit',
              requestId: frame.id,
              exit: { _tag: 'Success', value: { ok: true } },
            })));
          } else if (tag === 'orchestration.subscribeThread') {
            queueMicrotask(() => next.onMessage(JSON.stringify({
              _tag: 'Chunk',
              requestId: frame.id,
              values: recordedTurn().map(item =>
                item.kind === 'snapshot'
                  ? { ...item, projection: { ...item.projection, thread: { ...item.projection.thread, projectId: PROJECT_ID } } }
                  : item,
              ),
            })));
          }
        },
        close() {
          queueMicrotask(() => next.onClose(1000));
        },
      };
    },
  };

  return {
    transport,
    calls,
    rpcRequests,
    setAuth(nextAuth: boolean, nextScopes?: string[]) {
      authenticated = nextAuth;
      if (nextScopes) scopes = nextScopes;
    },
    setShellDelay(ms: number) {
      shellDelay = ms;
    },
  };
}

function app(hub: T3ThreadHub) {
  const api = new Hono();
  api.use('/api/*', observerReadGuard(() => []));
  t3Api(api, () => hub);
  return api;
}

test('observer declaration & router support /t3 Studio cleanly', () => {
  assert.equal(OBSERVER_GET_ROUTES['/api/t3/overview'], 'filtered');
  assert.deepEqual(parseRoute('/t3'), { view: 't3Studio', threadId: null });
  assert.deepEqual(parseRoute('/t3?thread=thread%3A1'), { view: 't3Studio', threadId: 'thread:1' });
  assert.equal(paths.t3Studio(), '/t3');
  assert.equal(paths.t3Studio('thread:1'), '/t3?thread=thread%3A1');
});

test('parseT3Shell & parseT3Providers handle pendingRuntimeRequest, activityRunStatus, driver, and omit local paths', () => {
  assert.equal(canonicalT3Provider('claudeAgent'), 'claude');
  assert.equal(canonicalT3Provider('codex'), 'codex');
  assert.equal(canonicalT3Provider('antigravity'), 'gemini');

  const shell = parseT3Shell({
    shell: {
      projects: [{ id: 'p1', name: 'Board', workspaceRoot: '/tmp/regie-home/secret/board' }],
      threads: [
        { id: 't1', title: 'Active', projectId: 'p1', provider: 'codex', activityRunStatus: 'running', activeRunId: 'run-9', updatedAt: '2026-11-29T00:00:00Z' },
        { id: 't2', title: 'Pending', projectId: 'p1', provider: 'antigravity', pendingRuntimeRequest: { requestId: 'r1' }, updatedAt: '2026-11-30T00:00:00Z' },
      ],
    },
  });
  assert.deepEqual(shell.projects, [{ id: 'p1', title: 'Board' }]);
  assert.deepEqual(shell.threads.map(t => [t.id, t.provider, t.status, t.waitingForApproval, t.activeRunId]), [
    ['t2', 'gemini', 'waiting', true, null],
    ['t1', 'codex', 'working', false, 'run-9'],
  ]);

  const providers = parseT3Providers({
    providerInstances: [{ instanceId: 'custom-work', driver: 'claudeAgent', displayName: 'Claude Work', models: ['claude-opus-5-5'] }],
  });
  assert.equal(providers[0]?.id, 'custom-work');
  assert.equal(providers[0]?.provider, 'claude');
  assert.equal(providers[0]?.models[0]?.slug, 'claude-opus-5-5');
});

test('overview without token answers 200 not-connected without calling T3', async () => {
  const fake = fakeStudioT3();
  const hub = new T3ThreadHub({ token: noT3Token, transport: fake.transport });
  try {
    const res = await app(hub).request('/api/t3/overview');
    assert.equal(res.status, 200);
    const view = (await res.json()) as T3OverviewView;
    assert.equal(view.engine.state, 'not-connected');
    if (view.engine.state === 'not-connected') assert.equal(view.engine.reason, 'no-token');
    assert.equal(view.canOperate, false);
    assert.deepEqual(fake.calls, []);
  } finally {
    hub.close();
  }
});

test('overview never leaks tokens or local workspaceRoot paths, and masks all metadata for observers', async () => {
  const fake = fakeStudioT3({ scopes: ['orchestration:read', 'orchestration:operate'] });
  const hub = new T3ThreadHub({ token: () => TOKEN, transport: fake.transport });
  try {
    const res = await app(hub).request('/api/t3/overview');
    assert.equal(res.status, 200);
    const bodyText = await res.text();
    assert.equal(bodyText.includes(TOKEN), false, 'token never leaks');
    assert.equal(bodyText.includes('/private/local'), false, 'local workspaceRoot never leaks');
    const view = JSON.parse(bodyText) as T3OverviewView;
    assert.equal(view.engine.state, 'connected');
    assert.equal(view.canOperate, true);
    assert.equal(view.projects.length, 2);
    assert.deepEqual(view.threads.map(t => [t.id, t.provider, t.status]), [
      ['thread:gemini-1', 'gemini', 'waiting'],
      [THREAD_ID, 'claude', 'working'],
      ['thread:codex-1', 'codex', 'idle'],
    ]);
    assert.equal(view.providers[0]?.provider, 'claude');

    // Observer mode receives zero private project/thread/provider metadata and no scopes
    const obsRes = await app(hub).request('/api/t3/overview?observer=1');
    const obsView = (await obsRes.json()) as T3OverviewView;
    assert.equal(obsView.canOperate, false);
    assert.deepEqual(obsView.scopes, []);
    assert.deepEqual(obsView.projects, []);
    assert.deepEqual(obsView.threads, []);
    assert.deepEqual(obsView.providers, []);

    // Thread snapshot resolves projectName from cached shell projects
    const snapRes = await app(hub).request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}`);
    const snap = (await snapRes.json()) as T3ThreadView;
    assert.equal(snap.timeline?.projectName, 'La Régie');
  } finally {
    hub.close();
  }
});

test('owner-only guard blocks POST routes missing local action header or from cross-site before hub runs', async () => {
  const fake = fakeStudioT3({ scopes: ['orchestration:read', 'orchestration:operate'] });
  const hub = new T3ThreadHub({ token: () => TOKEN, transport: fake.transport });
  const server = app(hub);
  try {
    const noHeader = await server.request('/api/t3/reconnect', { method: 'POST' });
    assert.equal(noHeader.status, 403);
    assert.equal(((await noHeader.json()) as { code: string }).code, 'INVALID_ORIGIN');

    const crossSite = await server.request('/api/t3/threads', {
      method: 'POST',
      headers: { ...LOCAL_POST, 'sec-fetch-site': 'cross-site' },
      body: JSON.stringify({ projectId: PROJECT_ID, prompt: 'Hi' }),
    });
    assert.equal(crossSite.status, 403);
    assert.deepEqual(fake.calls, [], 'hub was never called when owner-only guard rejected');
  } finally {
    hub.close();
  }
});

test('reconnect invalidates stale in-flight overview and clears auth backoff', async () => {
  let token: string | undefined = TOKEN;
  let invalidated = 0;
  const fake = fakeStudioT3({ scopes: ['orchestration:read', 'orchestration:operate'], delayShellMs: 40 });
  const hub = new T3ThreadHub({
    token: () => token,
    transport: fake.transport,
    onAuthRefused: () => { invalidated += 1; },
  });
  const server = app(hub);
  try {
    // Start a slow operate overview, then immediately rotate to read-only and reconnect faster
    const slowOperate = server.request('/api/t3/overview');
    await new Promise(resolve => setTimeout(resolve, 10));
    fake.setAuth(true, ['orchestration:read']);
    fake.setShellDelay(0);
    const reconRes = await server.request('/api/t3/reconnect', { method: 'POST', headers: LOCAL_POST });
    const reconView = (await reconRes.json()) as T3OverviewView;
    assert.equal(reconView.canOperate, false);
    assert.equal(invalidated, 1);

    // Wait for the older slow overview to finish; cached overview must still be read-only!
    await slowOperate;
    const after = (await (await server.request('/api/t3/overview')).json()) as T3OverviewView;
    assert.equal(after.canOperate, false, 'stale in-flight overview did not overwrite newer reconnect');
  } finally {
    hub.close();
  }
});

test('token rotation to read-only immediately returns 403 T3_READ_ONLY_SCOPE before opening RPC', async () => {
  const fake = fakeStudioT3({ scopes: ['orchestration:read', 'orchestration:operate'] });
  const hub = new T3ThreadHub({ token: () => TOKEN, transport: fake.transport });
  const server = app(hub);
  try {
    // Initially operate
    const overview = (await (await server.request('/api/t3/overview')).json()) as T3OverviewView;
    assert.equal(overview.canOperate, true);
    const rpcsBefore = fake.rpcRequests.length;

    // Token rotated to read-only on T3: write MUST fail with 403 without any RPC call
    fake.setAuth(true, ['orchestration:read']);
    const sendRes = await server.request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}/send`, {
      method: 'POST',
      headers: LOCAL_POST,
      body: JSON.stringify({ text: 'Hello' }),
    });
    assert.equal(sendRes.status, 403);
    assert.equal(((await sendRes.json()) as { code: string }).code, 'T3_READ_ONLY_SCOPE');
    assert.equal(fake.rpcRequests.length, rpcsBefore, 'no RPC socket opened on read-only token');
  } finally {
    hub.close();
  }
});

test('operate token launches with default title/model, steers with targetRunId, handles 397-char approval ids, and conflicts when run ended', async () => {
  const fake = fakeStudioT3({ scopes: ['orchestration:read', 'orchestration:operate'] });
  const hub = new T3ThreadHub({ token: () => TOKEN, transport: fake.transport });
  const server = app(hub);
  try {
    // 1. Launch thread with blank title & omitted model -> auto-generates title and resolves first enabled model
    const createRes = await server.request('/api/t3/threads', {
      method: 'POST',
      headers: LOCAL_POST,
      body: JSON.stringify({
        projectId: PROJECT_ID,
        title: '   ',
        prompt: 'Check build speed across bundles\nSecond line ignored for title',
      }),
    });
    assert.equal(createRes.status, 201);
    assert.deepEqual(await createRes.json(), { ok: true, threadId: 'thread:launched-1' });
    const launchReq = fake.rpcRequests.find(r => r.tag === 'orchestration.launchThread')!;
    const launchPayload = launchReq.payload as { title: string; modelSelection: { model: string; instanceId: string } };
    assert.equal(launchPayload.title, 'Check build speed across bundles');
    assert.equal(launchPayload.modelSelection.model, 'claude-opus-5-5');
    assert.equal(launchPayload.modelSelection.instanceId, 'my-claude-work');

    // 2. Steer without targetRunId -> 409 T3_RUN_ENDED
    const steerNoRun = await server.request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}/send`, {
      method: 'POST',
      headers: LOCAL_POST,
      body: JSON.stringify({ text: 'Steer', dispatchMode: 'steer_active' }),
    });
    assert.equal(steerNoRun.status, 409);
    assert.equal(((await steerNoRun.json()) as { code: string }).code, 'T3_RUN_ENDED');

    // 3. Steer with targetRunId -> forwards { type: 'steer_active', targetRunId }
    const sendRes = await server.request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}/send`, {
      method: 'POST',
      headers: LOCAL_POST,
      body: JSON.stringify({
        text: 'Focus on bundle size',
        dispatchMode: 'steer_active',
        targetRunId: 'run:active-1',
        modelSelection: { provider: 'codex', instanceId: 'codex', model: 'gpt-6.2-sol' },
      }),
    });
    assert.equal(sendRes.status, 200);
    const dispatchPayloads = fake.rpcRequests.filter(r => r.tag === 'orchestration.dispatchCommand').map(r => r.payload as Record<string, unknown>);
    assert.deepEqual(dispatchPayloads[0]?.dispatchMode, { type: 'steer_active', targetRunId: 'run:active-1' });

    // 4. Stop active run
    const stopRes = await server.request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}/stop`, { method: 'POST', headers: LOCAL_POST });
    assert.equal(stopRes.status, 200);

    // 5. Recorded 397-character v0.1.3 requestId containing `%` and `:` succeeds and forwards intact
    const longRequestId = `runtime-request:provider:claudeAgent:${'scope%3Athread%3A'.repeat(21)}abc123`;
    assert.ok(longRequestId.length > 350 && longRequestId.includes('%'));
    const approveRes = await server.request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}/approvals/${encodeURIComponent(longRequestId)}`, {
      method: 'POST',
      headers: LOCAL_POST,
      body: JSON.stringify({ decision: 'accept' }),
    });
    assert.equal(approveRes.status, 200);
    const approveJson = (await approveRes.json()) as { ok: boolean; requestId: string; decision: string };
    assert.equal(approveJson.requestId, longRequestId);
    const lastDispatch = fake.rpcRequests.at(-1)!.payload as { type: string; requestId: string; decision: string };
    assert.equal(lastDispatch.type, 'runtime-request.respond');
    assert.equal(lastDispatch.requestId, longRequestId);

    // 6. Observer cannot call any write route even with local header
    const obsSend = await server.request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}/send?observer=1`, {
      method: 'POST',
      headers: LOCAL_POST,
      body: JSON.stringify({ text: 'Nope' }),
    });
    assert.equal(obsSend.status, 403);
  } finally {
    hub.close();
  }
});

test('re-check regressions: observer snapshot redacts projectName, project default model wins, custom instance joins driver, steer RPC conflict returns 409, and late 401 never reinstates backoff', async () => {
  let shellCalls = 0;
  let steerShouldFail = false;
  let releaseStaleAuth!: () => void;
  let firstSessionHeld = false;
  let tokenVersion = 1;
  const launchedPayloads: Array<Record<string, unknown>> = [];

  const transport: T3Transport = {
    async request(url, init) {
      const path = new URL(url).pathname;
      const auth = init.headers?.authorization ?? '';
      if (path === '/api/auth/session') {
        if (auth.includes('old-token') && !firstSessionHeld) {
          firstSessionHeld = true;
          await new Promise<void>(resolve => { releaseStaleAuth = resolve; });
          return { status: 401, json: async () => ({ authenticated: false, scopes: [] }) };
        }
        return { status: 200, json: async () => ({ authenticated: true, scopes: ['orchestration:read', 'orchestration:operate'] }) };
      }
      if (path === '/api/orchestration/shell') {
        shellCalls += 1;
        await new Promise(resolve => setTimeout(resolve, 15));
        return {
          status: 200,
          json: async () => ({
            projects: [
              {
                id: PROJECT_ID,
                title: 'Private Secret Project',
                defaultModelSelection: { provider: 'codex', instanceId: 'codex-custom', model: 'gpt-6.2-sol' },
              },
            ],
            threads: [
              {
                id: THREAD_ID,
                title: 'Custom instance thread',
                projectId: PROJECT_ID,
                modelSelection: { instanceId: 'acme-claude-inst', model: 'claude-opus-5-5' },
                activityRunStatus: 'running',
                activeRunId: 'run:live-9',
              },
            ],
          }),
        };
      }
      if (path === '/api/auth/websocket-ticket/rpc') {
        return { status: 200, json: async () => ({ ticket: 'ws-recheck-ticket' }) };
      }
      return { status: 404, json: async () => ({}) };
    },
    openSocket(_url, next) {
      queueMicrotask(() => next.onOpen());
      return {
        send(text) {
          const frame = JSON.parse(text) as Record<string, unknown>;
          if (frame._tag !== 'Request') return;
          const tag = String(frame.tag);
          if (tag === 'server.getConfig') {
            queueMicrotask(() => next.onMessage(JSON.stringify({
              _tag: 'Exit',
              requestId: frame.id,
              exit: {
                _tag: 'Success',
                value: {
                  providers: [
                    { id: 'acme-claude-inst', driver: 'claudeAgent', label: 'Acme Claude', enabled: true, models: [{ slug: 'claude-opus-5-5', name: 'Claude Opus 5.5' }] },
                    { id: 'codex-custom', driver: 'codex', label: 'Codex Custom', enabled: true, models: [{ slug: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' }] },
                  ],
                },
              },
            })));
          } else if (tag === 'orchestration.launchThread') {
            launchedPayloads.push(frame.payload as Record<string, unknown>);
            queueMicrotask(() => next.onMessage(JSON.stringify({
              _tag: 'Exit',
              requestId: frame.id,
              exit: { _tag: 'Success', value: { threadId: 'thread:proj-default-1' } },
            })));
          } else if (tag === 'orchestration.dispatchCommand') {
            if (steerShouldFail) {
              queueMicrotask(() => next.onMessage(JSON.stringify({
                _tag: 'Exit',
                requestId: frame.id,
                exit: { _tag: 'Failure', cause: { _tag: 'Fail', error: { _tag: 'SteerActiveRunMismatch', message: 'Target run has already ended' } } },
              })));
            } else {
              queueMicrotask(() => next.onMessage(JSON.stringify({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Success', value: { ok: true } } })));
            }
          } else if (tag === 'orchestration.subscribeThread') {
            queueMicrotask(() => {
              const events = recordedTurn().map(event => event.kind === 'snapshot' ? { ...event, projection: { ...event.projection, thread: { ...event.projection.thread, projectId: PROJECT_ID } } } : event);
              next.onMessage(JSON.stringify({ _tag: 'Chunk', requestId: frame.id, values: events }));
            });
          }
        },
        close() {},
      };
    },
  };

  let currentToken = 'old-token-1111';
  const hub = new T3ThreadHub({ token: () => currentToken, transport });
  const server = app(hub);
  try {
    // 1. Start an overview with old token that will return 401 late, then reconnect with fresh token
    const staleOverview = hub.overview();
    await new Promise(resolve => setTimeout(resolve, 10));
    currentToken = `fresh-token-${++tokenVersion}`;
    const reconnected = await hub.reconnect();
    assert.equal(reconnected.engine.state, 'connected');
    // Now release the stale old-token 401 -> must NOT reinstate 60s backoff
    releaseStaleAuth();
    await staleOverview;
    const afterStale = await hub.overview({ force: true });
    assert.equal(afterStale.engine.state, 'connected');

    // 2. Custom instance ID on thread joined to catalog driver ('claude')
    assert.equal(afterStale.threads[0]?.provider, 'claude');
    assert.equal(afterStale.threads[0]?.providerInstanceId, 'acme-claude-inst');

    // 3. Concurrent forced refreshes coalesce on the same generation
    const beforeCalls = shellCalls;
    const [f1, f2] = await Promise.all([hub.overview({ force: true }), hub.overview({ force: true })]);
    assert.equal(f1.engine.state, 'connected');
    assert.equal(f2.engine.state, 'connected');
    assert.equal(shellCalls - beforeCalls, 1, 'concurrent forced refreshes should coalesce');

    // 4. Observer snapshot redacts projectName while owner snapshot keeps it
    const ownerSnap = (await (await server.request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}`)).json()) as T3ThreadView;
    assert.equal(ownerSnap.timeline?.projectName, 'Private Secret Project');
    const obsSnap = (await (await server.request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}?observer=1`)).json()) as T3ThreadView;
    assert.equal(obsSnap.timeline?.projectName, null);

    // 5. Launch with no model uses project defaultModelSelection (codex) rather than first catalog entry (claude)
    const launchRes = await server.request('/api/t3/threads', {
      method: 'POST',
      headers: LOCAL_POST,
      body: JSON.stringify({ projectId: PROJECT_ID, prompt: 'Run project default' }),
    });
    assert.equal(launchRes.status, 201);
    const modelSel = launchedPayloads[0]?.modelSelection as { provider: string; model: string; instanceId?: string };
    assert.equal(modelSel.provider, 'codex');
    assert.equal(modelSel.model, 'gpt-6.2-sol');

    // 6. Upstream steer RPC failure (run ended after local check) returns 409 T3_RUN_ENDED
    steerShouldFail = true;
    const steerRes = await server.request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}/send`, {
      method: 'POST',
      headers: LOCAL_POST,
      body: JSON.stringify({ text: 'Steer late', dispatchMode: 'steer_active', targetRunId: 'run:live-9' }),
    });
    assert.equal(steerRes.status, 409);
    assert.equal(((await steerRes.json()) as { code: string }).code, 'T3_RUN_ENDED');
  } finally {
    hub.close();
  }
});

test('sign-off regressions: launch honors overview cache TTL for project defaults and non-conflict steer RPC rejection does not masquerade as 409', async () => {
  let clock = 1_000_000;
  let projectModel = 'gpt-6.2-sol';
  const launched: Array<Record<string, unknown>> = [];
  const transport: T3Transport = {
    async request(url) {
      const path = new URL(url).pathname;
      if (path === '/api/auth/session') return { status: 200, json: async () => ({ authenticated: true, scopes: ['orchestration:read', 'orchestration:operate'] }) };
      if (path === '/api/orchestration/shell') {
        return {
          status: 200,
          json: async () => ({
            projects: [{ id: PROJECT_ID, title: 'La Régie', defaultModelSelection: { provider: 'codex', instanceId: 'codex', model: projectModel } }],
            threads: [],
          }),
        };
      }
      if (path === '/api/auth/websocket-ticket/rpc') return { status: 200, json: async () => ({ ticket: 'ws-ttl-ticket' }) };
      return { status: 404, json: async () => ({}) };
    },
    openSocket(_url, next) {
      queueMicrotask(() => next.onOpen());
      return {
        send(text) {
          const frame = JSON.parse(text) as Record<string, unknown>;
          if (frame._tag !== 'Request') return;
          if (frame.tag === 'server.getConfig') {
            queueMicrotask(() => next.onMessage(JSON.stringify({
              _tag: 'Exit',
              requestId: frame.id,
              exit: { _tag: 'Success', value: { providers: [{ id: 'codex', driver: 'codex', label: 'Codex', enabled: true, models: [{ slug: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' }] }] } },
            })));
          } else if (frame.tag === 'orchestration.launchThread') {
            launched.push(frame.payload as Record<string, unknown>);
            queueMicrotask(() => next.onMessage(JSON.stringify({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Success', value: { threadId: 'thread:ttl-1' } } })));
          } else if (frame.tag === 'orchestration.dispatchCommand') {
            queueMicrotask(() => next.onMessage(JSON.stringify({
              _tag: 'Exit',
              requestId: frame.id,
              exit: { _tag: 'Failure', cause: { _tag: 'Fail', error: { _tag: 'TurnRejected', message: 'Separate turn already queued on this thread' } } },
            })));
          }
        },
        close() {},
      };
    },
  };

  const hub = new T3ThreadHub({ token: () => TOKEN, transport, now: () => clock });
  const server = app(hub);
  try {
    await hub.overview();
    // Advance clock past T3_OVERVIEW_CACHE_MS and change the project default on T3
    clock += 60_000;
    projectModel = 'gpt-6.3-nova';
    const launchRes = await server.request('/api/t3/threads', {
      method: 'POST',
      headers: LOCAL_POST,
      body: JSON.stringify({ projectId: PROJECT_ID, prompt: 'Use refreshed default' }),
    });
    assert.equal(launchRes.status, 201);
    assert.equal((launched[0]?.modelSelection as { model: string }).model, 'gpt-6.3-nova');

    // A non-conflict steer rejection must NOT masquerade as 409 T3_RUN_ENDED
    const steerRes = await server.request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}/send`, {
      method: 'POST',
      headers: LOCAL_POST,
      body: JSON.stringify({ text: 'Steer', dispatchMode: 'steer_active', targetRunId: 'run:still-active' }),
    });
    assert.equal(steerRes.status, 503);
    assert.notEqual(((await steerRes.json()) as { code: string }).code, 'T3_RUN_ENDED');
  } finally {
    hub.close();
  }
});
