import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { observerReadGuard, OBSERVER_GET_ROUTES } from '../server/observer-filter';
import {
  parseT3ModelOptions,
  parseT3Providers,
  parseT3ServerConfig,
  parseT3Shell,
  type T3Transport,
} from '../server/t3-client';
import {
  T3ThreadHub,
  buildT3SyncStatus,
  noT3Token,
  readLocalT3SyncInfo,
  t3Api,
  type T3LocalSyncInfo,
} from '../server/t3-threads';
import { resolveReasoningOption } from '../src/components/T3ChatComposer';
import type { T3OverviewView, T3SyncStatusView } from '../shared/t3-chat';

const TOKEN = 'synthetic-v0-1-13-token-0000';
const LOCAL_POST = { 'content-type': 'application/json', 'x-master-board-action': 'local' };

function fakeV0113T3(options: { serverVersion?: string | null; authenticated?: boolean } = {}) {
  const rpcRequests: Array<{ tag: string; payload: unknown }> = [];
  const serverVersion = options.serverVersion === undefined ? '0.1.13' : options.serverVersion;
  const authenticated = options.authenticated ?? true;

  const transport: T3Transport = {
    async request(url) {
      const path = new URL(url).pathname;
      if (path === '/api/auth/session') {
        return {
          status: authenticated ? 200 : 401,
          json: async () => ({ authenticated, scopes: ['orchestration:read', 'orchestration:operate'] }),
        };
      }
      if (path === '/api/orchestration/shell') {
        return {
          status: authenticated ? 200 : 401,
          json: async () => ({
            schemaVersion: 2,
            snapshotSequence: 42,
            projects: [
              {
                id: 'proj-1',
                title: 'Alpha Project',
                workspaceRoot: '/tmp/regie-home/private/alpha',
                pinnedAt: '2026-12-01T08:00:00.000Z',
                defaultThreadEnvMode: 'worktree',
                defaultModelSelection: {
                  instanceId: 'antigravity',
                  model: 'gemini-4-neon',
                  options: [{ id: 'thought_level', value: 'high' }],
                },
              },
              {
                id: 'proj-archived',
                title: 'Old Project',
                archivedAt: '2026-11-01T00:00:00.000Z',
              },
            ],
            threads: [
              {
                id: 'thread:codex-v13',
                title: 'Sync v0.1.13',
                projectId: 'proj-1',
                modelSelection: {
                  instanceId: 'codex',
                  model: 'gpt-6.2-sol',
                  options: [
                    { id: 'reasoningEffort', value: 'xhigh' },
                    { id: 'serviceTier', value: 'priority' },
                  ],
                },
                runtimeMode: 'auto-accept-edits',
                interactionMode: 'default',
                settledAt: '2026-12-02T10:00:00.000Z',
                snoozedUntil: '2026-12-03T09:00:00.000Z',
                worktreePath: '/tmp/regie-home/private/.t3/worktrees/sync',
                hasActionableProposedPlan: true,
                status: 'completed',
                updatedAt: '2026-12-02T10:05:00.000Z',
              },
            ],
          }),
        };
      }
      if (path === '/api/auth/websocket-ticket/rpc') {
        return authenticated
          ? { status: 200, json: async () => ({ ticket: 'ws-v13-ticket' }) }
          : { status: 401, json: async () => ({}) };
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
          rpcRequests.push({ tag, payload: frame.payload });
          if (tag === 'server.getConfig') {
            queueMicrotask(() =>
              next.onMessage(
                JSON.stringify({
                  _tag: 'Exit',
                  requestId: frame.id,
                  exit: {
                    _tag: 'Success',
                    value: {
                      hostname: 'private-laptop.local',
                      cwd: '/tmp/regie-home/private/secret-dir',
                      environment: {
                        environmentId: 'env-1',
                        label: 'Private Laptop Label',
                        serverVersion,
                        orchestrationProtocolVersion: 2,
                      },
                      providers: [
                        {
                          instanceId: 'claudeAgent',
                          driver: 'claudeAgent',
                          displayName: 'Claude',
                          enabled: true,
                          status: 'ready',
                          version: '2.1.0',
                          supportedRuntimeModes: ['approval-required', 'auto-accept-edits', 'auto', 'full-access'],
                          models: [
                            {
                              slug: 'claude-opus-5-5',
                              name: 'Claude Opus 5.5',
                              aliases: ['opus'],
                              isDefault: true,
                              capabilities: {
                                optionDescriptors: [
                                  {
                                    id: 'effort',
                                    label: 'Reasoning',
                                    type: 'select',
                                    options: [
                                      { id: 'low', label: 'Low' },
                                      { id: 'medium', label: 'Medium', isDefault: true },
                                      { id: 'high', label: 'High' },
                                      { id: 'xhigh', label: 'Extra High' },
                                      { id: 'max', label: 'Max' },
                                      { id: 'ultrathink', label: 'Ultrathink' },
                                    ],
                                  },
                                  { id: 'fastMode', label: 'Fast Mode', type: 'boolean' },
                                ],
                              },
                            },
                          ],
                        },
                        {
                          instanceId: 'codex',
                          driver: 'codex',
                          displayName: 'Codex',
                          enabled: true,
                          status: 'ready',
                          models: [
                            {
                              slug: 'gpt-6.2-sol',
                              name: 'GPT-6.2-Sol',
                              capabilities: {
                                optionDescriptors: [
                                  {
                                    id: 'reasoningEffort',
                                    label: 'Reasoning',
                                    type: 'select',
                                    currentValue: 'low',
                                    options: [
                                      { id: 'low', label: 'Low', isDefault: true },
                                      { id: 'medium', label: 'Medium' },
                                      { id: 'high', label: 'High' },
                                      { id: 'xhigh', label: 'Extra High' },
                                      { id: 'max', label: 'Max' },
                                    ],
                                  },
                                  {
                                    id: 'serviceTier',
                                    label: 'Service Tier',
                                    type: 'select',
                                    currentValue: 'priority',
                                    options: [
                                      { id: 'default', label: 'Standard' },
                                      { id: 'priority', label: 'Fast', isDefault: true },
                                    ],
                                  },
                                ],
                              },
                            },
                          ],
                        },
                        {
                          instanceId: 'antigravity',
                          driver: 'antigravity',
                          displayName: 'Antigravity',
                          enabled: true,
                          status: 'ready',
                          models: [
                            {
                              slug: 'gemini-4-neon',
                              name: 'Gemini 4 Neon',
                              isDefault: true,
                              capabilities: {
                                optionDescriptors: [
                                  {
                                    id: 'thought_level',
                                    label: 'Thinking Level',
                                    type: 'select',
                                    role: 'reasoning',
                                    currentValue: 'high',
                                    options: [
                                      { id: 'low', label: 'Low' },
                                      { id: 'medium', label: 'Medium' },
                                      { id: 'high', label: 'High' },
                                      { id: 'xhigh', label: 'Extra' },
                                    ],
                                  },
                                ],
                              },
                            },
                          ],
                        },
                      ],
                    },
                  },
                }),
              ),
            );
          } else if (tag === 'orchestration.launchThread') {
            queueMicrotask(() =>
              next.onMessage(
                JSON.stringify({
                  _tag: 'Exit',
                  requestId: frame.id,
                  exit: { _tag: 'Success', value: { threadId: 'thread:launched-v13' } },
                }),
              ),
            );
          } else if (tag === 'orchestration.dispatchCommand') {
            queueMicrotask(() =>
              next.onMessage(
                JSON.stringify({
                  _tag: 'Exit',
                  requestId: frame.id,
                  exit: { _tag: 'Success', value: { ok: true } },
                }),
              ),
            );
          }
        },
        close() {},
      };
    },
  };

  return { transport, rpcRequests };
}

function makeApp(hub: T3ThreadHub, localInfo?: T3LocalSyncInfo) {
  const api = new Hono();
  api.use('/api/*', observerReadGuard(() => []));
  t3Api(api, () => hub, {
    readLocalSyncInfo: localInfo ? () => localInfo : undefined,
  });
  return api;
}

test('parseT3ModelOptions handles v0.1.13 array format and legacy object format cleanly', () => {
  assert.deepEqual(
    parseT3ModelOptions([
      { id: 'effort', value: 'xhigh' },
      { id: 'fastMode', value: false },
      { id: 'thought_level', value: 'high' },
      { id: '', value: 'ignored' },
    ]),
    { effort: 'xhigh', fastMode: false, thought_level: 'high' },
  );
  assert.deepEqual(
    parseT3ModelOptions({ reasoningEffort: 'max', serviceTier: 'priority', bad: { nested: 1 } }),
    { reasoningEffort: 'max', serviceTier: 'priority' },
  );
});

test('parseT3Shell preserves v0.1.13 options and thread/project metadata without leaking local paths', () => {
  const shell = parseT3Shell({
    projects: [
      {
        id: 'p1',
        title: 'Main',
        workspaceRoot: '/tmp/regie-home/secret/main',
        pinnedAt: '2026-12-01T00:00:00Z',
        defaultThreadEnvMode: 'worktree',
        defaultModelSelection: {
          instanceId: 'claudeAgent',
          model: 'claude-opus-5-5',
          options: [
            { id: 'effort', value: 'medium' },
            { id: 'fastMode', value: false },
          ],
        },
      },
      {
        id: 'p2',
        title: 'Archived',
        archivedAt: '2026-11-10T00:00:00Z',
      },
    ],
    threads: [
      {
        id: 't1',
        title: 'Worktree thread',
        projectId: 'p1',
        modelSelection: {
          instanceId: 'codex',
          model: 'gpt-6.2-sol',
          options: [
            { id: 'reasoningEffort', value: 'xhigh' },
            { id: 'serviceTier', value: 'default' },
          ],
        },
        runtimeMode: 'auto',
        settledAt: '2026-12-02T10:00:00Z',
        snoozedUntil: '2026-12-03T10:00:00Z',
        worktreePath: '/tmp/regie-home/secret/.t3/worktrees/wt-1',
        hasActionableProposedPlan: true,
        updatedAt: '2026-12-02T10:05:00Z',
      },
    ],
  });

  const serialized = JSON.stringify(shell);
  assert.equal(serialized.includes('/tmp/regie-home/secret'), false, 'never leaks workspaceRoot or worktreePath');

  assert.deepEqual(shell.projects[0]?.defaultModelSelection, {
    provider: 'claude',
    instanceId: 'claudeAgent',
    model: 'claude-opus-5-5',
    options: { effort: 'medium', fastMode: false },
  });
  assert.equal(shell.projects[0]?.pinnedAt, '2026-12-01T00:00:00Z');
  assert.equal(shell.projects[0]?.defaultThreadEnvMode, 'worktree');
  assert.equal(shell.projects[1]?.archived, true);

  assert.deepEqual(shell.threads[0]?.modelOptions, { reasoningEffort: 'xhigh', serviceTier: 'default' });
  assert.equal(shell.threads[0]?.runtimeMode, 'auto');
  assert.equal(shell.threads[0]?.settledAt, '2026-12-02T10:00:00Z');
  assert.equal(shell.threads[0]?.snoozedUntil, '2026-12-03T10:00:00Z');
  assert.equal(shell.threads[0]?.hasWorktree, true);
  assert.equal(shell.threads[0]?.hasActionableProposedPlan, true);
});

test('parseT3ServerConfig extracts serverVersion, protocol version, and optionDescriptors while omitting hostnames/paths', () => {
  const cfg = parseT3ServerConfig({
    hostname: 'secret-host.local',
    cwd: '/tmp/regie-home/secret/dir',
    environment: {
      label: 'Secret Machine',
      serverVersion: '0.1.13',
      orchestrationProtocolVersion: 2,
    },
    providers: [
      {
        instanceId: 'antigravity',
        driver: 'antigravity',
        displayName: 'Antigravity',
        enabled: true,
        version: '1.0.0',
        supportedRuntimeModes: ['approval-required', 'auto-accept-edits', 'auto', 'full-access'],
        models: [
          {
            slug: 'gemini-4-neon',
            name: 'Gemini 4 Neon',
            isDefault: true,
            aliases: ['antigravity-default'],
            capabilities: {
              optionDescriptors: [
                {
                  id: 'thought_level',
                  label: 'Thinking Level',
                  type: 'select',
                  role: 'reasoning',
                  currentValue: 'high',
                  options: [
                    { id: 'low', label: 'Low' },
                    { id: 'high', label: 'High', isDefault: true },
                    { id: 'xhigh', label: 'Extra' },
                  ],
                },
              ],
            },
          },
        ],
      },
    ],
  });

  const serialized = JSON.stringify(cfg);
  assert.equal(serialized.includes('secret-host'), false);
  assert.equal(serialized.includes('Secret Machine'), false);
  assert.equal(serialized.includes('/tmp/regie-home/secret'), false);

  assert.equal(cfg.serverVersion, '0.1.13');
  assert.equal(cfg.orchestrationProtocolVersion, 2);
  assert.equal(cfg.providers[0]?.version, '1.0.0');
  assert.deepEqual(cfg.providers[0]?.supportedRuntimeModes, ['approval-required', 'auto-accept-edits', 'auto', 'full-access']);
  assert.equal(cfg.providers[0]?.models[0]?.isDefault, true);
  assert.deepEqual(cfg.providers[0]?.models[0]?.aliases, ['antigravity-default']);
  assert.deepEqual(cfg.providers[0]?.models[0]?.optionDescriptors, [
    {
      id: 'thought_level',
      label: 'Thinking Level',
      type: 'select',
      role: 'reasoning',
      defaultValue: 'high',
      currentValue: 'high',
      options: [
        { id: 'low', label: 'Low' },
        { id: 'high', label: 'High', isDefault: true },
        { id: 'xhigh', label: 'Extra' },
      ],
    },
  ]);

  // parseT3Providers remains backwards compatible for minimal string models
  const legacy = parseT3Providers({
    providers: [{ id: 'codex', driver: 'codex', label: 'Codex', models: ['gpt-6-sol'] }],
  });
  assert.deepEqual(legacy[0]?.models, [{ slug: 'gpt-6-sol', name: 'gpt-6-sol' }]);
});

test('overview, launchThread, and sendMessage support v0.1.13 serverVersion, options, and runtimeModes', async () => {
  const fake = fakeV0113T3();
  const hub = new T3ThreadHub({ token: () => TOKEN, transport: fake.transport });
  const server = makeApp(hub);
  try {
    const ovRes = await server.request('/api/t3/overview');
    const ovText = await ovRes.text();
    assert.equal(ovText.includes('private-laptop'), false);
    assert.equal(ovText.includes('Private Laptop Label'), false);
    assert.equal(ovText.includes('/tmp/regie-home/private'), false);

    const overview = JSON.parse(ovText) as T3OverviewView;
    assert.equal(overview.serverVersion, '0.1.13');
    assert.equal(overview.orchestrationProtocolVersion, 2);
    assert.deepEqual(overview.threads[0]?.modelOptions, { reasoningEffort: 'xhigh', serviceTier: 'priority' });
    assert.equal(overview.threads[0]?.hasWorktree, true);

    // Launch with v0.1.13 array options + auto-accept-edits runtimeMode
    const launchRes = await server.request('/api/t3/threads', {
      method: 'POST',
      headers: LOCAL_POST,
      body: JSON.stringify({
        projectId: 'proj-1',
        prompt: 'Check v0.1.13 options',
        runtimeMode: 'auto-accept-edits',
        modelSelection: {
          provider: 'gemini',
          instanceId: 'antigravity',
          model: 'gemini-4-neon',
          options: [{ id: 'thought_level', value: 'xhigh' }],
        },
      }),
    });
    assert.equal(launchRes.status, 201);
    const launchReq = fake.rpcRequests.find(r => r.tag === 'orchestration.launchThread')!;
    const launchPayload = launchReq.payload as { runtimeMode: string; modelSelection: { options: Record<string, unknown> } };
    assert.equal(launchPayload.runtimeMode, 'auto-accept-edits');
    assert.deepEqual(launchPayload.modelSelection.options, { thought_level: 'xhigh' });

    // Send with Claude effort + fastMode options
    const sendRes = await server.request('/api/t3/threads/thread%3Acodex-v13/send', {
      method: 'POST',
      headers: LOCAL_POST,
      body: JSON.stringify({
        text: 'Use Claude effort',
        modelSelection: {
          provider: 'claude',
          instanceId: 'claudeAgent',
          model: 'claude-opus-5-5',
          options: { effort: 'high', fastMode: true },
        },
      }),
    });
    assert.equal(sendRes.status, 200);
    const dispatchReq = fake.rpcRequests.find(r => r.tag === 'orchestration.dispatchCommand')!;
    const dispatchPayload = dispatchReq.payload as { modelSelection: { options: Record<string, unknown> } };
    assert.deepEqual(dispatchPayload.modelSelection.options, { effort: 'high', fastMode: true });
  } finally {
    hub.close();
  }
});

test('GET /api/t3/sync-status is observer-safe, detects synced vs update-available, and handles offline fallback', async () => {
  assert.equal(OBSERVER_GET_ROUTES['/api/t3/sync-status'], 'filtered');

  // 1. Connected and synced
  const fakeSynced = fakeV0113T3({ serverVersion: '0.1.13' });
  const hubSynced = new T3ThreadHub({ token: () => TOKEN, transport: fakeSynced.transport });
  const appSynced = makeApp(hubSynced, {
    baselineVersion: '0.1.13',
    baselineRecordedAt: '2026-12-02T18:29:06.467Z',
    installedVersion: '0.1.13',
  });
  try {
    const res = await appSynced.request('/api/t3/sync-status');
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.equal(text.includes(TOKEN), false);
    assert.equal(text.includes('/Applications'), false);
    const view = JSON.parse(text) as T3SyncStatusView;
    assert.deepEqual(view, {
      baselineVersion: '0.1.13',
      baselineRecordedAt: '2026-12-02T18:29:06.467Z',
      serverVersion: '0.1.13',
      installedVersion: '0.1.13',
      currentVersion: '0.1.13',
      orchestrationProtocolVersion: 2,
      connected: true,
      status: 'synced',
      reasons: [],
    });

    // Observer mode gets the exact same safe status payload
    const obsRes = await appSynced.request('/api/t3/sync-status?observer=1');
    assert.equal(obsRes.status, 200);
    const obsView = (await obsRes.json()) as T3SyncStatusView;
    assert.equal(obsView.status, 'synced');
    assert.equal(obsView.currentVersion, '0.1.13');
  } finally {
    hubSynced.close();
  }

  // 2. Update available (baseline 0.1.12 vs live 0.1.13)
  const fakeNew = fakeV0113T3({ serverVersion: '0.1.13' });
  const hubNew = new T3ThreadHub({ token: () => TOKEN, transport: fakeNew.transport });
  const appNew = makeApp(hubNew, {
    baselineVersion: '0.1.12',
    baselineRecordedAt: '2026-11-30T10:00:00.000Z',
    installedVersion: '0.1.13',
  });
  try {
    const view = (await (await appNew.request('/api/t3/sync-status')).json()) as T3SyncStatusView;
    assert.equal(view.status, 'update-available');
    assert.deepEqual(view.reasons, ['version:0.1.12->0.1.13']);
  } finally {
    hubNew.close();
  }

  // 3. Offline T3 falls back to installedVersion without calling T3
  const hubOffline = new T3ThreadHub({ token: noT3Token, transport: fakeV0113T3().transport });
  const appOffline = makeApp(hubOffline, {
    baselineVersion: '0.1.13',
    baselineRecordedAt: '2026-12-02T18:29:06.467Z',
    installedVersion: '0.1.13',
  });
  try {
    const view = (await (await appOffline.request('/api/t3/sync-status')).json()) as T3SyncStatusView;
    assert.equal(view.connected, false);
    assert.equal(view.serverVersion, null);
    assert.equal(view.installedVersion, '0.1.13');
    assert.equal(view.currentVersion, '0.1.13');
    assert.equal(view.status, 'synced');
  } finally {
    hubOffline.close();
  }

  // 4. Server vs installed app mismatch + unknown states
  const mismatch = buildT3SyncStatus(
    { baselineVersion: '0.1.13', baselineRecordedAt: null, installedVersion: '0.1.14' },
    { engine: { state: 'connected' }, scopes: [], canOperate: false, serverVersion: '0.1.13', projects: [], threads: [], providers: [] },
  );
  assert.equal(mismatch.status, 'update-available');
  assert.deepEqual(mismatch.reasons, ['server_vs_app:0.1.13->0.1.14']);

  const unknown = buildT3SyncStatus(
    { baselineVersion: null, baselineRecordedAt: null, installedVersion: null },
    null,
  );
  assert.equal(unknown.status, 'unknown');
  assert.deepEqual(unknown.reasons, ['no_baseline', 'no_current_version']);
});

test('readLocalT3SyncInfo parses baseline JSON and XML Info.plist cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 't3-sync-info-'));
  try {
    const baselinePath = join(dir, 'baseline.json');
    const plistPath = join(dir, 'Info.plist');
    writeFileSync(
      baselinePath,
      JSON.stringify({ appVersion: '0.1.13', recordedAt: '2026-12-02T18:29:06.467Z' }),
      'utf8',
    );
    writeFileSync(
      plistPath,
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>0.1.13</string></dict></plist>`,
      'utf8',
    );
    const info = await readLocalT3SyncInfo({ baselinePath, plistPath });
    assert.deepEqual(info, {
      baselineVersion: '0.1.13',
      baselineRecordedAt: '2026-12-02T18:29:06.467Z',
      installedVersion: '0.1.13',
    });

    const missing = await readLocalT3SyncInfo({
      baselinePath: join(dir, 'missing.json'),
      plistPath: join(dir, 'missing.plist'),
    });
    assert.deepEqual(missing, {
      baselineVersion: null,
      baselineRecordedAt: null,
      installedVersion: null,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveReasoningOption picks exact v0.1.13 option key per provider/model with legacy fallback', () => {
  const providers = parseT3Providers({
    providers: [
      {
        instanceId: 'claudeAgent',
        driver: 'claudeAgent',
        displayName: 'Claude',
        enabled: true,
        models: [
          {
            slug: 'claude-opus-5-5',
            name: 'Claude Opus 5.5',
            capabilities: {
              optionDescriptors: [
                {
                  id: 'effort',
                  type: 'select',
                  options: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }, { id: 'max' }],
                },
              ],
            },
          },
        ],
      },
      {
        instanceId: 'codex',
        driver: 'codex',
        displayName: 'Codex',
        enabled: true,
        models: [
          {
            slug: 'gpt-6.2-sol',
            name: 'GPT-6.2-Sol',
            capabilities: {
              optionDescriptors: [
                {
                  id: 'reasoningEffort',
                  type: 'select',
                  options: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }, { id: 'max' }],
                },
              ],
            },
          },
        ],
      },
      {
        instanceId: 'antigravity',
        driver: 'antigravity',
        displayName: 'Antigravity',
        enabled: true,
        models: [
          {
            slug: 'gemini-4-neon',
            name: 'Gemini 4 Neon',
            capabilities: {
              optionDescriptors: [
                {
                  id: 'thought_level',
                  type: 'select',
                  role: 'reasoning',
                  options: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }],
                },
              ],
            },
          },
          {
            slug: 'gemini-pro-orchestrator-neon',
            name: 'Orchestrator (Neon)',
          },
        ],
      },
    ],
  });

  assert.deepEqual(resolveReasoningOption(providers, 'claudeAgent::claude-opus-5-5'), {
    optionKey: 'effort',
    levels: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
  });
  assert.deepEqual(resolveReasoningOption(providers, 'codex::gpt-6.2-sol'), {
    optionKey: 'reasoningEffort',
    levels: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
  });
  assert.deepEqual(resolveReasoningOption(providers, 'antigravity::gemini-4-neon'), {
    optionKey: 'thought_level',
    levels: ['auto', 'low', 'medium', 'high', 'xhigh'],
  });
  assert.equal(resolveReasoningOption(providers, 'antigravity::gemini-pro-orchestrator-neon'), null);

  // Thread-default resolution & legacy fallback without descriptors
  assert.deepEqual(resolveReasoningOption([], '', 'claude', 'claude-opus-5-5'), {
    optionKey: 'effort',
    levels: ['auto', 'low', 'medium', 'high', 'max'],
  });
  assert.deepEqual(resolveReasoningOption([], '', 'codex', 'gpt-6.2-sol'), {
    optionKey: 'reasoningEffort',
    levels: ['auto', 'low', 'medium', 'high', 'max'],
  });
  assert.deepEqual(resolveReasoningOption([], '', 'gemini', 'gemini-4-neon'), {
    optionKey: 'thought_level',
    levels: ['auto', 'low', 'medium', 'high'],
  });
});
