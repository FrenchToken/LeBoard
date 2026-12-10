import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { T3ThreadHub, t3Api } from '../server/t3-threads';
import { keychainT3ChatToken, T3_CHAT_KEYCHAIN_SERVICE } from '../server/t3-keychain-token';
import type { T3HttpResponse, T3Socket, T3SocketHandlers, T3Transport } from '../server/t3-client';

function makeFakeTransport(options: {
  scopes?: string[];
  onRpc?: (tag: string, payload: unknown) => unknown;
}): { transport: T3Transport; rpcCalls: Array<{ tag: string; payload: unknown }> } {
  const rpcCalls: Array<{ tag: string; payload: unknown }> = [];
  const scopes = options.scopes ?? ['orchestration:read', 'orchestration:operate', 'providers:manage'];

  const transport: T3Transport = {
    async request(url): Promise<T3HttpResponse> {
      const u = new URL(url);
      if (u.pathname === '/api/auth/session') {
        return { status: 200, json: async () => ({ authenticated: true, scopes }) };
      }
      if (u.pathname === '/api/auth/websocket-ticket/rpc') {
        return { status: 200, json: async () => ({ ticket: 'fake-ticket' }) };
      }
      if (u.pathname === '/api/orchestration/shell') {
        return { status: 200, json: async () => ({ projects: [], threads: [] }) };
      }
      return { status: 404, json: async () => ({}) };
    },
    openSocket(_url: string, handlers: T3SocketHandlers): T3Socket {
      queueMicrotask(() => handlers.onOpen());
      return {
        send(text: string) {
          const msg = JSON.parse(text) as { _tag: string; id?: string; tag?: string; payload?: unknown };
          if (msg._tag === 'Request' && msg.id && msg.tag) {
            rpcCalls.push({ tag: msg.tag, payload: msg.payload });
            const value = options.onRpc ? options.onRpc(msg.tag, msg.payload) : {};
            queueMicrotask(() => {
              if (msg.tag === 'provider.auth.subscribe') {
                handlers.onMessage(JSON.stringify({ _tag: 'Chunk', requestId: msg.id, values: [value] }));
                return;
              }
              handlers.onMessage(JSON.stringify({ _tag: 'Exit', requestId: msg.id, exit: { _tag: 'Success', value } }));
            });
          }
        },
        close() {},
      };
    },
  };

  return { transport, rpcCalls };
}

const LOCAL_HEADERS = {
  'content-type': 'application/json',
  'x-master-board-action': 'local',
};

describe('T3 Code provider management routes & hub', () => {
  it('exposes canManageProviders and refreshes/starts/completes/cancels/logs out official T3 provider auth flows', async () => {
    const { transport, rpcCalls } = makeFakeTransport({
      onRpc(tag, payload) {
        if (tag === 'server.getConfig') {
          return {
            serverVersion: '0.1.20',
            orchestrationProtocolVersion: 2,
            providers: [
              {
                id: 'codex',
                driver: 'codex',
                displayName: 'Codex',
                enabled: true,
                status: 'warning',
                auth: { status: 'unauthenticated', message: 'Sign in with ChatGPT' },
                models: [{ slug: 'gpt-5.6-sol', name: 'GPT 5.6 Sol' }],
              },
            ],
          };
        }
        if (tag === 'server.refreshProviders') {
          return {
            providers: [
              {
                id: 'codex',
                driver: 'codex',
                displayName: 'Codex',
                enabled: true,
                status: 'ready',
                auth: { status: 'authenticated', email: 'dev@example.test' },
                models: [{ slug: 'gpt-5.6-sol', name: 'GPT 5.6 Sol' }],
              },
            ],
          };
        }
        if (tag === 'provider.auth.start') {
          const p = payload as { instanceId: string };
          return {
            instanceId: p.instanceId,
            phase: 'waiting',
            flowId: 'flow-123',
            authorizationUrl: 'https://auth.example.test/oauth/authorize',
            expiresAt: '2026-12-08T18:00:00.000Z',
            message: 'Complete sign-in in your browser',
            interaction: {
              type: 'browser',
              id: 'int-1',
              url: 'https://auth.example.test/oauth/authorize',
              requiresConsent: false,
              acceptsCallback: true,
            },
          };
        }
        if (tag === 'provider.auth.subscribe') {
          return {instanceId:'codex', phase:'waiting', flowId:'flow-123', interaction:{
            type:'deviceCode', id:'step-2', url:'https://auth.example.test/device', userCode:'TEST-ONLY'
          }};
        }
        if (tag === 'provider.auth.complete') {
          return { instanceId: 'codex', phase: 'succeeded', flowId: 'flow-123', authorizationUrl: null, expiresAt: null, message: 'Signed in' };
        }
        if (tag === 'provider.auth.cancel') {
          return { instanceId: 'codex', phase: 'cancelled', flowId: 'flow-123', authorizationUrl: null, expiresAt: null, message: null };
        }
        if (tag === 'provider.auth.logout') {
          return { instanceId: 'codex', phase: 'idle', flowId: null, authorizationUrl: null, expiresAt: null, message: 'Signed out' };
        }
        return {};
      },
    });

    const app = new Hono();
    const hub = new T3ThreadHub({ token: () => 'test-token', baseUrl: 'http://127.0.0.1:3773', transport });
    t3Api(app, () => hub);

    const overviewRes = await app.request('/api/t3/overview');
    assert.equal(overviewRes.status, 200);
    const overview = (await overviewRes.json()) as { canManageProviders: boolean; t3BaseUrl: string; providers: Array<{ id: string; authStatus?: string }> };
    assert.equal(overview.canManageProviders, true);
    assert.equal(overview.t3BaseUrl, 'http://127.0.0.1:3773');
    assert.equal(overview.providers[0]?.authStatus, 'unauthenticated');

    const startRes = await app.request('/api/t3/providers/codex/auth/start', {
      method: 'POST',
      headers: LOCAL_HEADERS,
      body: JSON.stringify({}),
    });
    assert.equal(startRes.status, 200);
    const started = (await startRes.json()) as { phase: string; authorizationUrl: string; nativeSettingsUrl: string };
    assert.equal(started.phase, 'waiting');
    assert.equal(started.authorizationUrl, 'https://auth.example.test/oauth/authorize');
    const state = await app.request('/api/t3/providers/codex/auth/state', {method:'POST', headers:LOCAL_HEADERS});
    assert.equal(state.status, 200);
    assert.deepEqual((await state.json()).interaction, {
      type:'deviceCode', id:'step-2', url:'https://auth.example.test/device', userCode:'TEST-ONLY',
    });

    assert.equal(started.nativeSettingsUrl, 'http://127.0.0.1:3773/settings/providers?instanceId=codex');

    const completeRes = await app.request('/api/t3/providers/codex/auth/complete', {
      method: 'POST',
      headers: LOCAL_HEADERS,
      body: JSON.stringify({ flowId: 'flow-123', callbackUrl: 'http://127.0.0.1:1455/callback?code=ok' }),
    });
    assert.equal(completeRes.status, 200);

    const refreshRes = await app.request('/api/t3/providers/refresh', {
      method: 'POST',
      headers: LOCAL_HEADERS,
    });
    assert.equal(refreshRes.status, 200);
    const refreshed = (await refreshRes.json()) as { ok: boolean; providers: Array<{ status: string; account?: string }> };
    assert.equal(refreshed.ok, true);
    assert.equal(refreshed.providers[0]?.status, 'ready');
    assert.equal(refreshed.providers[0]?.account, 'dev@example.test');

    const logoutRes = await app.request('/api/t3/providers/codex/auth/logout', {
      method: 'POST',
      headers: LOCAL_HEADERS,
    });
    assert.equal(logoutRes.status, 200);
    assert.ok(rpcCalls.some((c) => c.tag === 'provider.auth.logout'));
    hub.close();
  });

  it('rejects provider management when token lacks providers:manage scope or caller is observer', async () => {
    const { transport } = makeFakeTransport({ scopes: ['orchestration:read', 'orchestration:operate'] });
    const app = new Hono();
    const hub = new T3ThreadHub({ token: () => 'test-token', transport });
    t3Api(app, () => hub);

    const res = await app.request('/api/t3/providers/refresh', {
      method: 'POST',
      headers: LOCAL_HEADERS,
    });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'T3_PROVIDERS_MANAGE_SCOPE_REQUIRED');

    const obsRes = await app.request('/api/t3/providers/refresh?observer=1', {
      method: 'POST',
      headers: LOCAL_HEADERS,
    });
    assert.equal(obsRes.status, 403);
    hub.close();
  });

  it('reads cross-platform T3 bearer token from private token file', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mb-token-file-'));
    try {
      const tokenFile = path.join(dir, 't3-tokens.json');
      writeFileSync(tokenFile, JSON.stringify({ [T3_CHAT_KEYCHAIN_SERVICE]: 'file-bearer-123' }), { mode: 0o600 });
      const src = keychainT3ChatToken({ tokenFile });
      assert.equal(await src.token(), 'file-bearer-123');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Guided setup requires T3 Code (simulated CLI & local T3 server, temp HOME)', () => {
  const ROOT = path.resolve(import.meta.dirname, '..');
  const SCRIPT = path.join(ROOT, 'scripts', 'guided-setup.mjs');

  it('refuses normal setup with no false success when T3 Code is absent', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'mb-no-t3-'));
    const dataDir = path.join(home, 'data');
    try {
      const env = {
        ...process.env,
        HOME: home,
        MASTER_BOARD_DATA_DIR: dataDir,
        T3_SKIP_SYSTEM_APPS: '1',
        T3_DISABLE_KEYCHAIN: '1',
        T3_BASE_URL: 'http://127.0.0.1:1',
        PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
      };
      const check = spawnSync(process.execPath, [SCRIPT, '--check', '--json'], { env, encoding: 'utf8' });
      assert.equal(check.status, 0);
      const parsed = JSON.parse(check.stdout) as { t3Installed: boolean; ready: boolean };
      assert.equal(parsed.t3Installed, false);
      assert.equal(parsed.ready, false);

      const run = spawnSync(process.execPath, [SCRIPT, '--non-interactive', '--no-service', '--no-launch'], {
        env,
        encoding: 'utf8',
      });
      assert.notEqual(run.status, 0);
      assert.equal(existsSync(path.join(dataDir, 'config.json')), false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('pairs with simulated T3 CLI & server, saves 0600 token/config, and fails relaunch if T3 stops', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'mb-sim-t3-'));
    const dataDir = path.join(home, 'data');
    const fakeBin = path.join(home, '.t3', 'bin');
    const fakeT3 = path.join(fakeBin, 't3');
    const validToken = 'sim-t3-bearer-token-xyz';

    const server = createServer((req, res) => {
      if (req.url === '/api/auth/session') {
        const auth = req.headers.authorization;
        if (auth === `Bearer ${validToken}`) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            authenticated: true,
            scopes: ['orchestration:read', 'orchestration:operate', 'diagnostics:read', 'providers:manage'],
          }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ authenticated: false, scopes: [] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      spawnSync('mkdir', ['-p', fakeBin]);
      writeFileSync(
        fakeT3,
        `#!/bin/sh\nif [ "$1" = "auth" ] && [ "$2" = "session" ] && [ "$3" = "issue" ]; then\n  echo "${validToken}"\n  exit 0\nfi\necho "t3 sim 0.1.20"\n`,
      );
      chmodSync(fakeT3, 0o755);

      const env = {
        ...process.env,
        HOME: home,
        MASTER_BOARD_DATA_DIR: dataDir,
        T3_SKIP_SYSTEM_APPS: '1',
        T3_DISABLE_KEYCHAIN: '1',
        T3_BASE_URL: baseUrl,
        T3_CLI_PATH: fakeT3,
        PATH: `${fakeBin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
      };

      const runAsync = (args: string[]) =>
        new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
          const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
          child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
          child.on('close', (status) => resolve({ status, stdout, stderr }));
        });

      const run = await runAsync([SCRIPT, '--non-interactive', '--no-service', '--no-launch']);
      assert.equal(run.status, 0, run.stderr || run.stdout);

      const tokenFile = path.join(dataDir, 't3-tokens.json');
      assert.equal(existsSync(tokenFile), true);
      assert.equal(statSync(tokenFile).mode & 0o777, 0o600);
      const savedTokens = JSON.parse(readFileSync(tokenFile, 'utf8')) as Record<string, string>;
      assert.equal(savedTokens[T3_CHAT_KEYCHAIN_SERVICE], validToken);

      const checkReady = await runAsync([SCRIPT, '--check', '--json']);
      assert.equal(checkReady.status, 0);
      const readyJson = JSON.parse(checkReady.stdout) as { t3Installed: boolean; t3Running: boolean; t3Paired: boolean; ready: boolean };
      assert.equal(readyJson.t3Installed, true);
      assert.equal(readyJson.t3Running, true);
      assert.equal(readyJson.t3Paired, true);
      assert.equal(readyJson.ready, true);

      // Stop T3 server and verify relaunch refuses false success
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const relaunchDown = await runAsync([SCRIPT, '--no-service', '--no-launch']);
      assert.notEqual(relaunchDown.status, 0);
    } finally {
      server.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});


it('limits T3 bearer destinations to a local origin', async () => {
  const { configuredT3Origin } = await import('../scripts/guided-setup.mjs');
  assert.equal(configuredT3Origin({T3_BASE_URL:"http://localhost:4550/"}), "http://localhost:4550");
  assert.throws(() => configuredT3Origin({T3_BASE_URL:"https://example.test/"}), /loopback/);
});
