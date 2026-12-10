#!/usr/bin/env node
import {externalEngine, engineStatus, managedTokenFile, startManagedEngine} from './managed-engine.mjs';
import {availablePort, openWhenListening} from './local-launch.mjs';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { boardPaths } from './config-paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_T3_BASE_URL = 'http://127.0.0.1:3773';
const T3_CHAT_SERVICE = 'master-board-t3-chat';
const T3_USAGE_SERVICE = 'master-board-t3-diagnostics';
const T3_REQUIRED_SCOPES = ['orchestration:read', 'orchestration:operate', 'providers:manage'];
const T3_ISSUE_SCOPES = ['orchestration:read', 'orchestration:operate', 'diagnostics:read', 'providers:manage'];

const LINKS = {
  node: 'https://nodejs.org/en/download',
  t3: 'https://github.com/pingdotgg/t3code',
  gh: 'https://cli.github.com/',
  openaiKeys: 'https://platform.openai.com/api-keys',
};

function runProbe(cmd, args, env = process.env, timeout = 5000) {
  try {
    return spawnSync(cmd, args, { encoding: 'utf8', timeout, env });
  } catch (error) {
    return { status: null, stdout: '', stderr: '', error };
  }
}

function parseEnvFile(filePath) {
  const out = {};
  if (!existsSync(filePath)) return out;
  const raw = readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key) out[key] = val;
  }
  return out;
}

function serializeEnvValue(value) {
  const safe = String(value).replace(/[\r\n]/g, '');
  if (/^[A-Za-z0-9_./:@+-]+$/.test(safe)) return safe;
  return `"${safe.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function writeEnvFile(filePath, updates) {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const existing = parseEnvFile(filePath);
  const merged = { ...existing };
  for (const [k, v] of Object.entries(updates)) {
    if (v === undefined) continue;
    if (v === '') delete merged[k];
    else merged[k] = v;
  }
  const lines = ['# Shared LeClicky local environment for LeBoard voice (mode 0600 — keep private)'];
  for (const [k, v] of Object.entries(merged)) {
    lines.push(`${k}=${serializeEnvValue(v)}`);
  }
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, `${lines.join('\n')}\n`, { flag: 'wx', mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
    chmodSync(filePath, 0o600);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function writeJsonSecure(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
    chmodSync(filePath, 0o600);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function findT3Cli(env, homeDir) {
  const explicit = env.T3_CLI_PATH?.trim();
  if (explicit && existsSync(explicit)) return explicit;

  const homeBin = path.join(homeDir, '.t3', 'bin', process.platform === 'win32' ? 't3.exe' : 't3');
  if (existsSync(homeBin)) return homeBin;

  const pathDirs = (env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, process.platform === 'win32' ? 't3.exe' : 't3');
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function findT3DesktopApp(env, homeDir) {
  if (process.platform !== 'darwin' && !env.T3_APP_PATH?.trim()) return null;
  if (env.T3_APP_PATH?.trim()) {
    return existsSync(env.T3_APP_PATH.trim()) ? env.T3_APP_PATH.trim() : null;
  }
  if (env.T3_SKIP_SYSTEM_APPS === '1') return null;
  const candidates = [
    path.join(homeDir, 'Applications', 'T3 Code (Beta).app'),
    path.join(homeDir, 'Applications', 'T3 Code.app'),
    '/Applications/T3 Code (Beta).app',
    '/Applications/T3 Code.app',
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function readStoredT3Token(dataDir, env) {
  const tokenFile = env.MASTER_BOARD_T3_TOKEN_FILE?.trim()
    ? path.resolve(env.MASTER_BOARD_T3_TOKEN_FILE.trim())
    : path.join(dataDir, 't3-tokens.json');
  const fromFile = readJsonSafe(tokenFile)[T3_CHAT_SERVICE];
  if (typeof fromFile === 'string' && fromFile.trim()) {
    return { token: fromFile.trim(), source: 'file', tokenFile };
  }
  if (process.platform === 'darwin' && env.T3_DISABLE_KEYCHAIN !== '1' && !env.MASTER_BOARD_T3_TOKEN_FILE) {
    const probe = runProbe('/usr/bin/security', ['find-generic-password', '-a', 'master-board', '-s', T3_CHAT_SERVICE, '-w'], env, 3000);
    if (probe.status === 0 && probe.stdout.trim()) {
      return { token: probe.stdout.trim(), source: 'keychain', tokenFile };
    }
  }
  return { token: null, source: null, tokenFile };
}

function persistT3Token(tokenFile, token) {
  const existing = readJsonSafe(tokenFile);
  writeJsonSecure(tokenFile, {
    ...existing,
    [T3_CHAT_SERVICE]: token,
    [T3_USAGE_SERVICE]: token,
  });
}

async function probeT3Server(baseUrl, token) {
  const headers = {
    accept: 'application/json',
    'x-t3-orchestration-protocol': '2',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  try {
    const res = await fetch(new URL('/api/auth/session', baseUrl), {
      method: 'GET',
      redirect: 'error',
      headers,
      signal: AbortSignal.timeout(2500),
    });
    const json = await res.json().catch(() => ({}));
    const authenticated = res.status === 200 && json?.authenticated === true;
    const scopes = [...new Set([...(Array.isArray(json?.scopes) ? json.scopes : []), ...(Array.isArray(json?.permissions) ? json.permissions : [])])].filter(s => typeof s === 'string');
    const hasRequiredScopes = authenticated && T3_REQUIRED_SCOPES.every((s) => scopes.includes(s));
    return {
      running: true,
      authenticated,
      scopes,
      hasRequiredScopes,
      httpStatus: res.status,
    };
  } catch {
    return {
      running: false,
      authenticated: false,
      scopes: [],
      hasRequiredScopes: false,
      httpStatus: null,
    };
  }
}

function issueT3TokenViaCli(t3CliPath, env) {
  const args = ['auth', 'session', 'issue'];
  for (const scope of T3_ISSUE_SCOPES) {
    args.push('--scope', scope);
  }
  args.push('--ttl', '30d', '--label', 'master-board', '--token-only');
  const res = runProbe(t3CliPath, args, env, 10000);
  if (res.status !== 0) {
    return { ok: false, error: `t3 auth session issue exited ${res.status ?? 'unavailable'}` };
  }
  const token = (res.stdout || '').trim().split(/\r?\n/).pop()?.trim() || '';
  if (!token) {
    return { ok: false, error: 'T3 CLI did not return a bearer token.' };
  }
  return { ok: true, token };
}

export function configuredT3Origin(env = process.env) {
  const url = new URL(env.MB_T3_ENGINE_URL || env.T3_ENGINE_URL || env.T3_BASE_URL || DEFAULT_T3_BASE_URL);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('T3 Code must use a loopback HTTP(S) origin.');
  }
  return url.origin;
}

/** Read-only startup gate, also used by the direct server and background service. */
export async function assertLocalT3Ready(dataDir, demo = false, env = process.env, home = os.homedir()) {
  const hasLocalT3 = Boolean(findT3Cli(env, home) || findT3DesktopApp(env, home));
  if (demo) {
    if (!hasLocalT3 && !externalEngine(env)) throw new Error('Install T3 Code first: ' + LINKS.t3);
    return;
  }
  const origin = configuredT3Origin(env);
  const stored = readStoredT3Token(dataDir, env);
  const session = await probeT3Server(origin, stored.token);
  if (session.running && session.hasRequiredScopes) return;
  if (!hasLocalT3 && !session.running) throw new Error('Install T3 Code first: ' + LINKS.t3);
  throw new Error('Start T3 Code and run ./install.sh --reconfigure to pair LeBoard.');
}

export async function detectEnvironment(env = process.env, homeDir = os.homedir()) {
  const paths = boardPaths(homeDir, ROOT);
  const dataDir = paths.dataDir;
  const configFile = path.join(dataDir, 'config.json');
  const existingConfig = paths.config ?? {};
  const leclickyHome = env.LECLICKY_HOME?.trim()
    ? path.resolve(env.LECLICKY_HOME.trim())
    : path.join(homeDir, '.leclicky');
  const leclickyEnv = parseEnvFile(path.join(leclickyHome, '.env'));

  const [major, minor] = process.versions.node.split('.').map(Number);
  const nodeOk = major > 22 || (major === 22 && minor >= 13);
  const npmProbe = runProbe('npm', ['--version'], env);
  const gitProbe = runProbe('git', ['--version'], env);
  const hasGitDir = existsSync(path.join(ROOT, '.git'));

  const managed = !externalEngine(env);
  const component = managed ? engineStatus(dataDir) : null;
  const t3BaseUrl = managed ? component.origin : configuredT3Origin(env);
  const t3CliPath = managed ? null : findT3Cli(env, homeDir);
  const t3DesktopAppPath = managed ? null : findT3DesktopApp(env, homeDir);
  const t3Installed = managed ? component.prepared : Boolean(t3CliPath || t3DesktopAppPath);
  const storedToken = readStoredT3Token(dataDir, managed ? {...env, MASTER_BOARD_T3_TOKEN_FILE:managedTokenFile(dataDir)} : env);
  const t3Server = t3BaseUrl ? await probeT3Server(t3BaseUrl, storedToken.token) :
    {running:false, authenticated:false, scopes:[], hasRequiredScopes:false};

  const ghProbe = runProbe('gh', ['--version'], env);
  let ghLoggedIn = false;
  if (ghProbe.status === 0) {
    const auth = runProbe('gh', ['auth', 'status'], env);
    ghLoggedIn = auth.status === 0;
  }

  const hasOpenAiKey = Boolean(env.OPENAI_API_KEY?.trim() || leclickyEnv.OPENAI_API_KEY?.trim());
  const configured = existsSync(configFile);
  const t3Reachable = Boolean(t3Server.running && t3Server.authenticated && t3Server.hasRequiredScopes);
  const ready = Boolean(nodeOk && npmProbe.status === 0 && (t3Installed || t3Reachable) && t3Server.running && t3Server.hasRequiredScopes);

  return {
    nodeVersion: process.versions.node,
    nodeOk,
    npmInstalled: npmProbe.status === 0,
    npmVersion: npmProbe.status === 0 ? (npmProbe.stdout || '').trim() : null,
    gitInstalled: gitProbe.status === 0,
    hasGitDir,
    managedEngine: managed,
    engineVersion: component?.version,
    t3BaseUrl,
    t3CliPath,
    t3DesktopAppPath,
    t3Installed,
    t3Running: t3Server.running,
    t3Paired: t3Server.authenticated,
    t3Scopes: t3Server.scopes,
    t3HasRequiredScopes: t3Server.hasRequiredScopes,
    t3TokenFile: storedToken.tokenFile,
    t3TokenSource: storedToken.source,
    ghInstalled: ghProbe.status === 0,
    ghLoggedIn,
    hasOpenAiKey,
    dataDir,
    configFile,
    leclickyHome,
    leclickyEnvFile: path.join(leclickyHome, '.env'),
    configured,
    existingConfig,
    ready,
  };
}

function parseArgs(argv) {
  const opts = {
    reconfigure: false,
    demo: false,
    noService: false,
    noAgent: false,
    noLaunch: false,
    check: false,
    json: false,
    help: false,
    nonInteractive: false,
  };
  for (const a of argv) {
    if (a === '--reconfigure' || a === '--wizard') opts.reconfigure = true;
    else if (a === '--demo') opts.demo = true;
    else if (a === '--no-service') opts.noService = true;
    else if (a === '--no-agent') opts.noAgent = true;
    else if (a === '--no-launch') opts.noLaunch = true;
    else if (a === '--check') opts.check = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--non-interactive') opts.nonInteractive = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option: ${a}\nRun "./install.sh --help" to see valid options.`);
  }
  return opts;
}

function createPrompter() {
  if (!process.stdin.isTTY) {
    let lines = null;
    let idx = 0;
    const ensureLines = () => {
      if (lines === null) {
        const raw = readFileSync(0, 'utf8');
        lines = raw.split(/\r?\n/);
      }
    };
    return {
      async ask(question) {
        ensureLines();
        process.stdout.write(question);
        const val = idx < lines.length ? lines[idx++] : '';
        process.stdout.write('\n');
        return val.trim();
      },
      async secret(label) {
        ensureLines();
        process.stdout.write(`${label} (hidden): \n`);
        const val = idx < lines.length ? lines[idx++] : '';
        return val.trim();
      },
      pause() {},
      resume() {},
      close() {},
    };
  }

  let rl = null;
  let ac = null;
  let cancelled = false;
  const ensureRl = () => {
    if (!rl) {
      ac = new AbortController();
      rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.on('SIGINT', () => {
        cancelled = true;
        process.stdout.write('\n');
        ac?.abort();
        rl?.close();
        rl = null;
      });
    }
    return rl;
  };
  const closeRl = () => {
    if (rl) {
      rl.close();
      rl = null;
    }
    ac = null;
  };

  return {
    async ask(question) {
      if (cancelled) throw new Error('Setup cancelled.');
      try {
        const iface = ensureRl();
        return (await iface.question(question, { signal: ac.signal })).trim();
      } catch (err) {
        if (cancelled || err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || err?.code === 'ERR_USE_AFTER_CLOSE') {
          throw new Error('Setup cancelled.');
        }
        throw err;
      }
    },
    async secret(label) {
      if (cancelled) throw new Error('Setup cancelled.');
      closeRl();
      return new Promise((resolve, reject) => {
        const stdin = process.stdin;
        const stdout = process.stdout;
        let value = '';
        const wasRaw = stdin.isRaw;
        stdin.setRawMode(true);
        stdin.resume();
        stdout.write(`${label} (hidden, press Enter to skip): `);

        const cleanup = () => {
          stdin.removeListener('data', onData);
          stdin.setRawMode(Boolean(wasRaw));
          stdin.pause();
        };

        const onData = (buf) => {
          const str = buf.toString('utf8');
          for (const ch of str) {
            if (ch === '\u0003') {
              cleanup();
              stdout.write('\n');
              reject(new Error('Setup cancelled.'));
              return;
            }
            if (ch === '\r' || ch === '\n') {
              cleanup();
              stdout.write('\n');
              resolve(value.trim());
              return;
            }
            if (ch === '\u007f' || ch === '\b') {
              if (value.length > 0) {
                value = value.slice(0, -1);
                stdout.write('\b \b');
              }
              continue;
            }
            if (ch >= ' ') {
              value += ch;
              stdout.write('*');
            }
          }
        };
        stdin.on('data', onData);
      });
    },
    pause() { closeRl(); },
    resume() {},
    close() { closeRl(); },
  };
}

function printT3InstallHelp() {
  console.error('\nT3 Code is required for normal LeBoard installation and operation.');
  console.error(`  1. Install T3 Code: ${LINKS.t3}`);
  if (process.platform === 'darwin') {
    console.error('     • macOS: install T3 Code Desktop (/Applications/T3 Code (Beta).app) or the `t3` CLI (~/.t3/bin/t3).');
    console.error('  2. Start T3 Code: open "T3 Code (Beta)" or run `t3 serve --no-browser`.');
  } else {
    console.error('     • Linux / CLI: install the `t3` CLI and start it with `t3 serve --no-browser` (or `t3 service install`).');
  }
  console.error('  3. Re-run `./install.sh` once T3 Code is running.');
  console.error('  (For a synthetic local trial after installing T3 Code, use `./install.sh --demo`.)\n');
}

function printStatus(info) {
  console.log('\nLeBoard — Environment Check');
  console.log('─'.repeat(56));
  console.log(`Node.js          : v${info.nodeVersion} ${info.nodeOk ? '(OK)' : `(requires >= 22.13 — ${LINKS.node})`}`);
  console.log(`npm              : ${info.npmInstalled ? `${info.npmVersion} (OK)` : `missing (${LINKS.node})`}`);
  console.log(`Git checkout     : ${info.hasGitDir ? 'yes' : 'no (ZIP / archive mode — supported)'}`);
  if (info.managedEngine) {
    console.log(`Chat engine: managed by LeBoard (T3 ${info.engineVersion}; ${info.t3Running ? 'running' : info.t3Installed ? 'installed' : 'downloads on first launch'}).`);
  } else {
  console.log(
    `T3 Code (req.)   : ${
      info.t3Installed
        ? `${info.t3DesktopAppPath ? 'macOS app' : 'CLI'} detected (${info.t3CliPath || info.t3DesktopAppPath})`
        : `MISSING — install T3 Code (${LINKS.t3})`
    }`,
  );
  console.log(
    `T3 local server  : ${
      info.t3Running
        ? `reachable at ${info.t3BaseUrl}`
        : `NOT RUNNING at ${info.t3BaseUrl} (start T3 Code app or run "t3 serve --no-browser")`
    }`,
  );
  console.log(
    `T3 pairing       : ${
      info.t3HasRequiredScopes
        ? `paired (${info.t3Scopes.join(', ')})`
        : info.t3Paired
          ? `paired, missing scopes (need ${T3_REQUIRED_SCOPES.join(', ')})`
          : 'not paired yet (run ./install.sh to pair with local T3 Code)'
    }`,
  );
  }
  console.log('Studio providers : managed inside T3 Code and from LeBoard -> Agents -> Providers (T3 is the source of truth).');
  console.log(
    `GitHub CLI (gh)  : ${
      info.ghInstalled
        ? info.ghLoggedIn
          ? 'installed & logged in (optional ticket sync)'
          : 'installed, not logged in (optional ticket sync)'
        : `not installed (optional — ${LINKS.gh})`
    }`,
  );
  console.log(`Voice OpenAI key : ${info.hasOpenAiKey ? 'configured (hidden)' : 'not set (optional, Hey Clicky Realtime voice only)'}`);
  console.log(`Data folder      : ${info.dataDir}`);
  console.log(`Saved config     : ${info.configured ? `yes (owner: ${info.existingConfig.owner || 'unset'}, lang: ${info.existingConfig.language || 'default'})` : 'not configured yet'}`);
  console.log(`Ready (normal)   : ${info.ready ? 'yes' : info.managedEngine ? 'engine starts automatically' : 'external engine must be running and paired'}`);
  console.log('');
}

let parallelLaunch = false;
function runBoardSetup(prepareOnly = false) {
  const args = ['run', 'setup'];
  args.push('--', prepareOnly || parallelLaunch ? '--prepare' : '--detected-clients');
  const res = spawnSync('npm', args, { cwd: ROOT, stdio: 'inherit', env: process.env });
  if (res.status !== 0) {
    throw new Error(`"npm ${args.join(' ')}" exited with code ${res.status ?? 1}.`);
  }
}

function launchServer(demo, firstRun = false) {
  const port = process.env.PORT || '47831';
  const env = { ...process.env };
  if (demo) {
    env.MASTER_BOARD_DEMO = '1';
    if (parallelLaunch) env.MASTER_BOARD_DATA_DIR = path.join(ROOT, '.local', 'parallel-' + port, 'demo');
  }
  console.log(`\nStarting LeBoard${demo ? ' in local demo mode' : ''} on http://127.0.0.1:${port} ...`);
  const useGroup = process.platform !== 'win32';
  const child = spawn('npm', ['start'], { cwd: ROOT, stdio: 'inherit', env, detached: useGroup });
  void openWhenListening(child, Number(port), firstRun ? '/agents?connectProviders=1' : '/');
  const stopChild = (sig) => {
    if (!child.pid || child.exitCode !== null) return;
    try {
      if (useGroup) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {
      try { child.kill(sig); } catch {}
    }
  };
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => stopChild(sig));
  }
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

async function ensureT3ConnectedAndPaired(info, rl, interactive) {
  if (!info.t3Installed && !info.t3Running && !info.managedEngine) {
    printT3InstallHelp();
    throw new Error('T3 Code is not installed.');
  }

  let running = info.t3Running;
  if (!running && interactive && rl) {
    console.log(`\nT3 Code is installed but not running at ${info.t3BaseUrl}.`);
    if (process.platform === 'darwin' && info.t3DesktopAppPath) {
      const startNow = (await rl.ask('Launch T3 Code Desktop app now? [Y/n]: ')).toLowerCase();
      if (!startNow || startNow === 'y' || startNow === 'yes') {
        runProbe('open', ['-a', info.t3DesktopAppPath], process.env, 5000);
        for (let i = 0; i < 10; i++) {
          await new Promise((r) => setTimeout(r, 600));
          const probe = await probeT3Server(info.t3BaseUrl, null);
          if (probe.running) {
            running = true;
            break;
          }
        }
      }
    } else {
      console.log('Start T3 Code in another terminal with: t3 serve --no-browser (or t3 service install)');
      const retry = (await rl.ask('Press Enter once T3 Code is running to re-check (or type "q" to abort): ')).toLowerCase();
      if (retry !== 'q') {
        const probe = await probeT3Server(info.t3BaseUrl, null);
        running = probe.running;
      }
    }
  }

  if (!running) {
    printT3InstallHelp();
    throw new Error(`T3 Code server is not reachable at ${info.t3BaseUrl}. Start T3 Code and re-run ./install.sh.`);
  }

  if (info.t3HasRequiredScopes) {
    console.log(`  • T3 Code connected & paired at ${info.t3BaseUrl} (scopes: ${info.t3Scopes.join(', ')}).`);
    return { paired: true, scopes: info.t3Scopes };
  }

  // Pair Master Board with local T3 Code using T3's official scoped session issuance.
  let issuedToken = '';
  if (info.t3CliPath) {
    const issued = issueT3TokenViaCli(info.t3CliPath, process.env);
    if (issued.ok) {
      issuedToken = issued.token;
    } else {
      console.error(`  ! Automatic T3 pairing via CLI failed: ${issued.error}`);
    }
  }

  if (!issuedToken && interactive && rl) {
    console.log('\nPair LeBoard with your running T3 Code server:');
    console.log('  Run in another terminal:');
    console.log(
      `  t3 auth session issue --scope orchestration:read --scope orchestration:operate --scope diagnostics:read --scope providers:manage --ttl 30d --label master-board --token-only`,
    );
    issuedToken = await rl.secret('T3 bearer token');
  }

  if (!issuedToken) {
    throw new Error('Could not obtain a T3 Code bearer token. Ensure T3 Code is running and pair with `t3 auth session issue`.');
  }

  const verified = await probeT3Server(info.t3BaseUrl, issuedToken);
  if (!verified.authenticated || !verified.hasRequiredScopes) {
    throw new Error(
      `T3 Code rejected the bearer token or it lacks required scopes (${T3_REQUIRED_SCOPES.join(', ')}).`,
    );
  }

  persistT3Token(info.t3TokenFile, issuedToken);
  console.log(`  • Paired with T3 Code at ${info.t3BaseUrl} (stored privately in ${info.t3TokenFile}, mode 0600).`);
  return { paired: true, scopes: verified.scopes };
}

async function prepareWithoutLaunching(info, opts) {
  if (!info.managedEngine || !opts.noLaunch || info.t3Running) return;
  console.log('Preparing and checking the local chat engine…');
  const engine = await startManagedEngine(info.dataDir);
  await engine.stop();
  console.log('Chat engine verified. It will start automatically with the Board.');
}

async function runWizard(info, opts) {
  const rl = createPrompter();
  try {
    printStatus(info);

    const interactive = !opts.nonInteractive;

    if (!opts.reconfigure && !opts.demo && interactive) {
      console.log('Choose how to start LeBoard:');
      console.log('  1. Set up LeBoard and connect your providers in Agents → Providers');
      console.log('  2. Synthetic demo trial (isolated .local/demo, zero changes to $HOME, no provider login required)');
      const choice = await rl.ask('\nSelect [1-2] (default 1): ');
      if (choice === '2') {
        console.log('\nSynthetic demo trial selected. Nothing in your home directory will be modified.');
        console.log('Run "./install.sh --reconfigure" later whenever you want to connect T3 Code.');
        if (!opts.noLaunch) launchServer(true);
        return;
      }
      if (choice && choice !== '1') {
        throw new Error(`Invalid selection "${choice}". Enter 1 or 2.`);
      }
    }

    // An explicitly configured external server retains its own pairing and lifecycle.
    if (!info.managedEngine) await ensureT3ConnectedAndPaired(info, rl, interactive);

    const nextConfig = {
      defaultsProfile: 'new-user',
      ...info.existingConfig,
    };
    let pendingOpenAiKey = '';
    let installService = false;

    if (interactive) {
      const currentOwner = nextConfig.owner || '';
      const ownerPrompt = currentOwner
        ? `Your display name (default "${currentOwner}"): `
        : 'Your display name (optional, press Enter to skip): ';
      const ownerInput = (await rl.ask(ownerPrompt)).slice(0, 120).trim();
      if (ownerInput) nextConfig.owner = ownerInput;

      const currentLang = nextConfig.language || 'en';
      const langInput = (await rl.ask(`Interface language [en/fr] (default ${currentLang}): `)).toLowerCase();
      if (langInput === 'en' || langInput === 'fr') nextConfig.language = langInput;
      else if (!nextConfig.language) nextConfig.language = currentLang;

      const detectedTz = nextConfig.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      const tzInput = opts.reconfigure ? await rl.ask(`Timezone (default ${detectedTz}): `) : detectedTz;
      const chosenTz = tzInput || detectedTz;
      try {
        new Intl.DateTimeFormat('en', { timeZone: chosenTz });
        nextConfig.timezone = chosenTz;
      } catch {
        console.log(`  Invalid timezone "${chosenTz}", keeping "${detectedTz}".`);
        nextConfig.timezone = detectedTz;
      }

      console.log('\nStudio providers (Claude, Codex, Gemini/Antigravity):');
      console.log(
        info.t3BaseUrl
          ? `  • Managed through T3 Code (${info.t3BaseUrl}/settings/providers) and directly inside LeBoard -> Agents -> Providers.`
          : '  • Managed directly inside LeBoard -> Agents -> Providers (T3 Code starts automatically on launch).',
      );

      if (!opts.noAgent) {
        // Optional Hey Clicky voice (OpenAI Realtime API key — distinct from T3 provider accounts)
        if (!info.hasOpenAiKey) {
          const voice = (await rl.ask('  • Enable optional Hey Clicky voice (needs an OpenAI API key)? [y/N]: ')).toLowerCase();
          if (voice === 'y' || voice === 'yes') {
            console.log(`    OpenAI API keys console: ${LINKS.openaiKeys}`);
            console.log('    (Note: a ChatGPT subscription does not cover OpenAI API billing.)');
            pendingOpenAiKey = await rl.secret('OPENAI_API_KEY');
          }
        } else {
          console.log('  • Hey Clicky OpenAI API key already configured (preserved).');
          const replace = (await rl.ask('    Replace stored OPENAI_API_KEY? [y/N]: ')).toLowerCase();
          if (replace === 'y' || replace === 'yes') {
            pendingOpenAiKey = await rl.secret('OPENAI_API_KEY');
          }
        }
      }

      if (!opts.noService && process.platform === 'darwin') {
        const svcChoice = (await rl.ask('\nInstall macOS background service (auto-start on login)? [y/N]: ')).toLowerCase();
        installService = svcChoice === 'y' || svcChoice === 'yes';
      }
    }

    // All prompts completed without cancellation — persist configuration atomically.
    if (pendingOpenAiKey) {
      writeEnvFile(info.leclickyEnvFile, { OPENAI_API_KEY: pendingOpenAiKey });
      console.log(`Saved OPENAI_API_KEY to ${info.leclickyEnvFile} (mode 0600).`);
    }
    writeJsonSecure(info.configFile, nextConfig);
    await prepareWithoutLaunching(info, opts);

    if (installService) {
      runBoardSetup(true);
      const svc = spawnSync('node', ['scripts/service.mjs', 'install'], { cwd: ROOT, stdio: 'inherit', env: process.env });
      if (svc.status !== 0) {
        throw new Error('macOS service install failed. You can still run manually with: ./install.sh --no-service');
      }
      runBoardSetup(false);
      console.log('LeBoard service installed.');
      if (!opts.noLaunch) void openWhenListening(null, Number(process.env.PORT || 47831), !info.configured ? '/agents?connectProviders=1' : '/');
    } else {
      runBoardSetup(false);
      console.log('\nLeBoard configuration saved (existing data preserved).');
      console.log('Connect a provider in LeBoard → Agents → Providers.');
      console.log('Reopen setup anytime with: ./install.sh --reconfigure');
      if (!opts.noLaunch) {
        launchServer(false, !info.configured);
      } else {
        console.log('Start the Board anytime with: npm start');
      }
    }
  } finally {
    rl.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`Usage: ./install.sh [options]

Options:
  --demo             Start synthetic demo trial (isolated .local/demo, zero $HOME changes)
  --reconfigure      Reopen guided setup (preserves existing data & settings)
  --no-service       Skip macOS background service installation
  --no-agent         Skip optional Hey Clicky voice prompt
  --no-launch        Configure without starting the server
  --non-interactive  Run with detected defaults without prompting (uses the managed engine by default)
  --check            Inspect prerequisites & saved setup without changing files
  --json             Print --check output as JSON
  --help             Show this help
`);
    return;
  }

  if (!opts.check && !opts.noLaunch) {
    const port = await availablePort(process.env.PORT || 47831, Boolean(process.env.PORT));
    if (!process.env.PORT && port !== 47831) {
      parallelLaunch = true;
      opts.noService = true;
      const home = os.homedir();
      if (externalEngine()) {
        const cli = findT3Cli(process.env, home);
        if (cli) process.env.T3_CLI_PATH = cli;
        process.env.T3CODE_HOME ||= path.join(home, '.t3');
      }
      process.env.HOME = path.join(ROOT, '.local', 'parallel-' + port, 'home');
      process.env.MASTER_BOARD_DATA_DIR ||= path.join(ROOT, '.local', 'parallel-' + port, 'data');
      mkdirSync(process.env.HOME, {recursive:true, mode:0o700});
      console.log(`Another Board is using port 47831. Starting this copy on ${port} with a separate workspace.`);
    }
    process.env.PORT = String(port);
  }

  const info = await detectEnvironment();
  if (opts.check) {
    if (opts.json) {
      console.log(JSON.stringify({
        nodeVersion: info.nodeVersion,
        nodeOk: info.nodeOk,
        npmInstalled: info.npmInstalled,
        npmVersion: info.npmVersion,
        gitInstalled: info.gitInstalled,
        hasGitDir: info.hasGitDir,
        t3BaseUrl: info.t3BaseUrl,
        t3CliPath: info.t3CliPath,
        t3DesktopAppPath: info.t3DesktopAppPath,
        managedEngine: info.managedEngine,
        engineVersion: info.engineVersion,
        t3Installed: info.t3Installed,
        t3Running: info.t3Running,
        t3Paired: info.t3Paired,
        t3Scopes: info.t3Scopes,
        t3HasRequiredScopes: info.t3HasRequiredScopes,
        ghInstalled: info.ghInstalled,
        ghLoggedIn: info.ghLoggedIn,
        hasOpenAiKey: info.hasOpenAiKey,
        dataDir: info.dataDir,
        configured: info.configured,
        ready: info.ready,
      }, null, 2));
    } else {
      printStatus(info);
    }
    return;
  }

  if (!info.nodeOk) {
    console.error(`Node.js 22.13+ is required (found v${info.nodeVersion}). Download: ${LINKS.node}`);
    process.exit(1);
  }
  if (!info.npmInstalled) {
    console.error(`npm is required (bundled with Node.js). Download: ${LINKS.node}`);
    process.exit(1);
  }

  if (!info.t3Installed && !info.t3Running && !info.managedEngine) {
    printT3InstallHelp();
    throw new Error('Install T3 Code before starting LeBoard.');
  }
  if (opts.demo) {
    console.log('Starting LeBoard in synthetic demo trial mode (no changes to $HOME)...');
    if (!opts.noLaunch) launchServer(true);
    return;
  }

  if (info.configured && !opts.reconfigure && !opts.nonInteractive) {
    if (!info.managedEngine && (!info.t3Running || !info.t3HasRequiredScopes)) {
      printStatus(info);
      const rl = createPrompter();
      try {
        await ensureT3ConnectedAndPaired(info, rl, process.stdin.isTTY);
      } finally {
        rl.close();
      }
    }
    console.log(`Using saved LeBoard setup (data: ${info.dataDir}, owner: ${info.existingConfig.owner || 'unset'}, lang: ${info.existingConfig.language || 'default'}).`);
    console.log('To change settings, run: ./install.sh --reconfigure');
    runBoardSetup(false);
    if (!opts.noLaunch) {
      launchServer(false);
    }
    return;
  }

  await runWizard(info, opts);

}

const isEntrypoint = Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === 'Setup cancelled.') {
      console.error('Setup cancelled. No changes were saved.');
      process.exit(130);
    }
    console.error(`Setup error: ${msg}`);
    process.exit(1);
  });
}
