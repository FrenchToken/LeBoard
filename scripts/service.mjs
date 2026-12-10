import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { activateRuntime, copyLocalSeeds, migratePrivateWords, prepareRuntime, probeRuntime, restartRuntime, setupHooks } from './service-install.mjs';
import { acquireInstallLock, guardJobs, runCheck } from './install-jobs.mjs';
import { refuseInLinkedWorktree } from './worktree-guard.mjs';
import { boardPort } from './board-port.mjs';

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
// First effect of an install: a linked worktree never installs (AGENTS.md, Invariants).
if (process.argv[2] === 'install') refuseInLinkedWorktree(root);
const label = 'local.master-board';
const domain = `gui/${process.getuid?.()}`;
const target = `${domain}/${label}`;
const plist = join(homedir(), 'Library/LaunchAgents', `${label}.plist`);
const support = join(homedir(), 'Library/Application Support/Master Board');
const runtime = join(support, 'app');
const data = join(support, 'data');
const checkoutData = join(root, '.local');
const dataPointer = join(checkoutData, 'service-data.json');
const xml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);

function launchctl(args, required = true) {
  const result = spawnSync('/bin/launchctl', args, { encoding: 'utf8' });
  if (required && result.status !== 0) throw new Error(result.stderr.trim() || result.error?.message || `launchctl ${args[0]} a échoué.`);
  return result;
}

const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function unloadService() {
  if (launchctl(['print', target], false).status !== 0) return;
  launchctl(['bootout', target]);
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (launchctl(['print', target], false).status !== 0) {
      // The GUI domain may retain the registration briefly after print stops finding it.
      await pause(500);
      return;
    }
    await pause(100);
  }
  throw new Error('macOS n’a pas terminé l’arrêt du service. Réessaie dans quelques secondes.');
}

async function bootstrapService() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = launchctl(['bootstrap', domain, plist], false);
    if (result.status === 0) return;
    if (!result.stderr.includes('Bootstrap failed: 5') || attempt === 4) throw new Error(result.stderr.trim() || 'Démarrage du service impossible.');
    await pause(500);
  }
}

function nodeExecutable() {
  // Prefer the stable PATH symlink over a versioned Homebrew Cellar path.
  for (const directory of (process.env.PATH ?? '').split(':').filter(Boolean)) {
    const candidate = join(directory, 'node');
    try {
      accessSync(candidate, constants.X_OK);
      if (realpathSync(candidate) === realpathSync(process.execPath)) return candidate;
    } catch { /* Try the next PATH entry. */ }
  }
  return process.execPath;
}

function ensureOwned() {
  const contents = existsSync(plist) ? readFileSync(plist, 'utf8') : '';
  if (contents && !contents.includes(`<key>MASTER_BOARD_SOURCE_DIR</key><string>${xml(root)}</string>`) && !contents.includes(`<key>WorkingDirectory</key><string>${xml(root)}</string>`)) {
    throw new Error(`Le service ${label} appartient à un autre dossier. Son fichier a été conservé : ${plist}`);
  }
}

function validateDataLocation() {
  if (existsSync(dataPointer)) {
    if (JSON.parse(readFileSync(dataPointer, 'utf8')).directory !== data || !existsSync(data)) throw new Error('Emplacement des données de service incohérent ; aucune donnée remplacée.');
  } else if (existsSync(data)) {
    throw new Error('Deux dossiers de données existent. Aucun fichier ne sera remplacé.');
  }
}

function syncT3Tokens(targetDir) {
  const dest = join(targetDir, 't3-tokens.json');
  if (existsSync(dest)) return;
  const explicit = process.env.MASTER_BOARD_T3_TOKEN_FILE?.trim();
  const candidates = [
    explicit ? resolve(explicit) : null,
    join(checkoutData, 't3-tokens.json'),
  ].filter(Boolean);
  for (const src of candidates) {
    if (existsSync(src)) {
      copyFileSync(src, dest);
      try { chmodSync(dest, 0o600); } catch { /* best-effort */ }
      return;
    }
  }
}

function prepareData() {
  if (existsSync(dataPointer)) {
    syncT3Tokens(data);
    return;
  }
  const prepared = mkdtempSync(join(support, 'data-install-'));
  try {
    for (const file of ['config.json', 'github-cache.json']) {
      if (existsSync(join(checkoutData, file))) copyFileSync(join(checkoutData, file), join(prepared, file));
    }
    syncT3Tokens(prepared);
    if (existsSync(join(checkoutData, 'board.sqlite'))) {
      // SQLite creates a consistent snapshot, including any committed WAL data.
      const source = new DatabaseSync(join(checkoutData, 'board.sqlite'), { readOnly: true });
      try { source.prepare('VACUUM INTO ?').run(join(prepared, 'board.sqlite')); }
      finally { source.close(); }
    }
    renameSync(prepared, data);
    mkdirSync(checkoutData, { recursive: true, mode: 0o700 });
    writeFileSync(dataPointer, JSON.stringify({ directory: data }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (existsSync(prepared)) rmSync(prepared, { recursive: true, force: true });
    throw error;
  }
}

async function waitForServer() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const state = launchctl(['print', target], false);
    if (/^\s*state = running$/m.test(state.stdout)) {
      try {
        const response = await fetch(`http://127.0.0.1:${boardPort()}/api/health`, { signal: AbortSignal.timeout(1000) });
        if (response.ok && (await response.json()).ok === true) return;
      } catch { /* Wait for the server's listening socket. */ }
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Le service ne répond pas. Consulte ${join(data, 'service.stderr.log')}.`);
}

/** #418: the install hold (a row in the Board database), then the job check at the source, for install and restart alike. */
const jobGuard = action => () => guardJobs({
  args: process.argv.slice(3),
  lock: () => acquireInstallLock(data, action, { force: process.argv.slice(3).includes('--force') }),
  // A stopped service takes no slot: its own slots hold nothing (launchd says whether it runs, at each check).
  check: () => runCheck({ root, dataDir: data, home: homedir(), boardRunning: /^\s*state = running$/m.test(launchctl(['print', target], false).stdout ?? '') }),
  log: line => writeFileSync(join(data, 'service-install.log'), line + '\n', { flag: 'a', mode: 0o600 }),
});

function status() {
  const result = launchctl(['print', target], false);
  if (result.status !== 0) { console.log(`${label} : non chargé`); return; }
  const state = result.stdout.match(/^\s*state = (.+)$/m)?.[1] ?? 'inconnu';
  const pid = result.stdout.match(/^\s*pid = (\d+)$/m)?.[1];
  console.log(`${label} : ${state}${pid ? ` (PID ${pid})` : ''}`);
}

try {
  if (process.platform !== 'darwin') throw new Error('Ce service utilise launchd sur macOS. Sur les autres systèmes, utilise npm start avec ton gestionnaire de services.');
  const action = process.argv[2];
  if (!['install', 'status', 'restart', 'uninstall'].includes(action)) throw new Error('Usage : node scripts/service.mjs install|status|restart|uninstall');
  if (action === 'status') status();
  else {
    ensureOwned();
    if (action === 'install') {
      for (const file of ['dist/index.html', 'node_modules/tsx/package.json', 'server/index.ts']) {
        if (!existsSync(join(root, file))) throw new Error(`Fichier absent : ${file}. Lance npm ci puis npm run build.`);
      }
      const node = nodeExecutable();
      const path = [...new Set([dirname(node), join(homedir(), '.local/bin'), join(homedir(), '.bun/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(':');
      mkdirSync(dirname(plist), { recursive: true });
      mkdirSync(support, { recursive: true, mode: 0o700 });
      validateDataLocation();
      // The private-topic rule and the profile alias go to the user's local files first: a refusal here stops the install before any activation.
      const migrated = migratePrivateWords(root, support);
      if (migrated) console.log(`Local private files updated (patterns, profile alias): ${migrated}`);
      // launchd cannot access a checkout in macOS's protected Documents folder.
      // Deploy the application into Application Support; keep its state separate.
      const prepared = prepareRuntime(root, support);
      try {
        await probeRuntime(prepared, node);
        prepareData();
      } catch (error) { rmSync(prepared, { recursive: true, force: true }); throw error; }
      // #435: owner files outside git (seeds, private routine list), copied once; an existing file is never replaced.
      for (const name of copyLocalSeeds(root, data)) console.log(`Copied into the data folder: ${name}`);
      if (setupHooks(root)) console.log('Git hooks: .githooks (pre-push privacy scan).');
      for (const file of ['service.stdout.log', 'service.stderr.log']) writeFileSync(join(data, file), '', { flag: 'a', mode: 0o600 });
      const externalT3Url = process.env.MB_T3_ENGINE_URL?.trim();
      const explicitT3TokenFile = process.env.MASTER_BOARD_T3_TOKEN_FILE?.trim();
      const contents = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${[node, '--import', 'tsx', join(runtime, 'server/index.ts')].map(arg => `<string>${xml(arg)}</string>`).join('')}</array>
<key>WorkingDirectory</key><string>${xml(runtime)}</string>
<key>EnvironmentVariables</key><dict>
<key>PATH</key><string>${xml(path)}</string>
<key>MASTER_BOARD_SOURCE_DIR</key><string>${xml(root)}</string>
<key>NODE_ENV</key><string>production</string>
<key>MASTER_BOARD_DATA_DIR</key><string>${xml(data)}</string>
<key>MASTER_BOARD_DEMO</key><string>0</string>
<key>PORT</key><string>${boardPort()}</string>
<key>UV_THREADPOOL_SIZE</key><string>16</string>${externalT3Url ? `\n<key>MB_T3_ENGINE_URL</key><string>${xml(externalT3Url)}</string>` : ''}${explicitT3TokenFile ? `\n<key>MASTER_BOARD_T3_TOKEN_FILE</key><string>${xml(resolve(explicitT3TokenFile))}</string>` : ''}
</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
<key>StandardOutPath</key><string>${xml(join(data, 'service.stdout.log'))}</string>
<key>StandardErrorPath</key><string>${xml(join(data, 'service.stderr.log'))}</string>
</dict></plist>
`;
      // #418: never cut a running job (refuses, waits with --after-jobs, or logs a --force); see scripts/install-jobs.mjs.
      await activateRuntime({ prepared, runtime, plist, contents, stop: unloadService, start: bootstrapService, health: waitForServer, guard: jobGuard('install') });
      console.log(`Service installé : ${plist}\nBoard : http://127.0.0.1:${boardPort()}/tickets`);
      status();
    } else if (action === 'restart') {
      if (!existsSync(plist)) throw new Error('Installe le service avec npm run service:install.');
      await restartRuntime({ guard: jobGuard('restart'), health: waitForServer, restart: async () => {
        if (launchctl(['print', target], false).status !== 0) await bootstrapService();
        else launchctl(['kickstart', '-k', target]);
      } });
      status();
    } else {
      await unloadService();
      if (existsSync(plist)) unlinkSync(plist);
      console.log('Service retiré. Les données locales sont conservées.');
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
