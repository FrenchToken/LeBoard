import { chmodSync, constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import serviceFiles from './service-files.json' with { type: 'json' };

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * #515: the stamp that tells running tool servers (scripts/human-input.mjs) that the tool files changed.
 * It holds the build commit and a hash of every tool definition file (scripts/*.mjs, shared/artifact-topics.json).
 * It is the last file written into the prepared app, so a server that sees it finds all the files in place.
 */
export function writeToolsStamp(directory, commit = null) {
  const hash = createHash('sha256');
  const scripts = join(directory, 'scripts'), topics = join(directory, 'shared/artifact-topics.json');
  if (existsSync(scripts)) for (const name of readdirSync(scripts).filter(file => file.endsWith('.mjs')).sort()) hash.update(name).update(readFileSync(join(scripts, name)));
  if (existsSync(topics)) hash.update(readFileSync(topics));
  const stamp = join(directory, 'tools-stamp.json');
  writeFileSync(stamp + '.tmp', JSON.stringify({ commit, hash: hash.digest('hex'), at: new Date().toISOString() }) + '\n');
  renameSync(stamp + '.tmp', stamp);
}

/** Install from the lock, rather than trusting a checkout's possibly stale node_modules. */
export function prepareRuntime(root, support, installDependencies = directory => {
  const result = spawnSync('npm', ['ci', '--include=dev', '--no-audit', '--no-fund'], {
    cwd: directory, encoding: 'utf8', timeout: 180_000,
  });
  if (result.error || result.status !== 0) throw new Error(`Prepared dependencies failed: ${result.error?.message ?? result.stderr}`);
}) {
  const prepared = mkdtempSync(join(support, 'app-install-'));
  try {
    for (const item of serviceFiles) {
      if (item !== 'node_modules') cpSync(join(root, item), join(prepared, item), { recursive: true, verbatimSymlinks: true });
    }
    installDependencies(prepared);
    const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
    writeToolsStamp(prepared, commit.status === 0 ? commit.stdout.trim() : null);
    return prepared;
  } catch (error) {
    rmSync(prepared, { recursive: true, force: true });
    throw error;
  }
}

/** Boot the actual prepared entry point, on an OS-assigned port, without personal state or jobs. */
export async function probeRuntime(directory, node = process.execPath, timeout = 30_000) {
  const home = mkdtempSync(join(tmpdir(), 'board-install-probe-'));
  const data = join(home, 'data');
  mkdirSync(data);
  const child = spawn(node, ['--import', 'tsx', join(directory, 'server/index.ts')], {
    cwd: directory, env: {
      HOME: home, USERPROFILE: home, TMPDIR: home, PATH: process.env.PATH,
      NODE_ENV: 'production', PORT: '0', UV_THREADPOOL_SIZE: '16', TSX_DISABLE_CACHE: '1',
      MASTER_BOARD_DATA_DIR: data, MASTER_BOARD_DEMO: '0', MASTER_BOARD_NO_JOBS: '1',
    }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '', failure;
  child.on('error', error => { failure = error; });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-16_000); });
  const closed = new Promise(resolve => child.once('close', resolve));
  try {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (failure || child.exitCode !== null || child.signalCode !== null) break;
      const port = output.match(/http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
      if (port && port !== '0') {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
          if (response.ok && (await response.json()).ok === true && child.exitCode === null) return;
        } catch { /* Wait for this child's listener. */ }
      }
      await pause(100);
    }
    throw new Error(`Prepared app failed its startup check: ${failure?.message ?? output.trim()}`);
  } finally {
    // Only this temporary child is ever signalled. Never touch the installed service here.
    if (child.exitCode === null && child.signalCode === null && !failure) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await closed;
      clearTimeout(timer);
    } else await closed;
    rmSync(home, { recursive: true, force: true });
  }
}

/**
 * Keep the previous app and service definition until the replacement passes health.
 * #418: `guard` is required and runs here, so no caller can stop the Board without it. It takes the install hold and
 * checks the jobs (scripts/install-jobs.mjs). The hold is kept until the new (or restored) Board answers.
 */
export async function activateRuntime({ prepared, runtime, plist, contents, stop, start, health, guard }) {
  let release;
  try {
    if (typeof guard !== 'function') throw new Error('Not installed: the job guard (#418) is missing. Nothing was stopped.');
    ({ release } = await guard());
  } catch (error) { rmSync(prepared, { recursive: true, force: true }); throw error; }
  try { await swapRuntime({ prepared, runtime, plist, contents, stop, start, health }); }
  finally { release(); }
}

/** #418: a restart takes the same lock and the same check as an install. */
export async function restartRuntime({ guard, restart, health }) {
  if (typeof guard !== 'function') throw new Error('Not restarted: the job guard (#418) is missing. Nothing was stopped.');
  const { release } = await guard();
  try { await restart(); await health(); } finally { release(); }
}

async function swapRuntime({ prepared, runtime, plist, contents, stop, start, health }) {
  const previous = existsSync(runtime) ? `${prepared}-previous` : null;
  const oldPlist = existsSync(plist) ? readFileSync(plist) : null;
  let moved = false, swapped = false;
  try {
    await stop();
    if (previous) { renameSync(runtime, previous); moved = true; }
    renameSync(prepared, runtime); swapped = true;
    writeFileSync(plist, contents, { mode: 0o600 });
    await start();
    await health();
  } catch (error) {
    try {
      if (swapped) await stop();
      if (swapped) rmSync(runtime, { recursive: true, force: true });
      if (moved) renameSync(previous, runtime);
      if (oldPlist) writeFileSync(plist, oldPlist, { mode: 0o600 });
      else rmSync(plist, { force: true });
      if (oldPlist) { await start(); await health(); }
    } catch (rollback) {
      throw new Error(`Install failed: ${error.message}. Rollback failed: ${rollback.message}. Previous app: ${previous ?? 'none'}`, { cause: error });
    }
    throw new Error(`Install failed; previous installation restored: ${error.message}`, { cause: error });
  } finally {
    rmSync(prepared, { recursive: true, force: true });
  }
  if (previous) rmSync(previous, { recursive: true, force: true });
}

/*
 * #435: the owner's files that never enter git, copied into the data folder at install.
 * `.local-seed/seed/*` goes to `<data>/seed/`, the other files of `.local-seed/` to `<data>/`, except the privacy scan's
 * own list and exceptions and the private words additions (a merge, done by hand). From `.local/`, which also holds the
 * development data and logs, only the named config files are copied. A file already in the data folder is never
 * replaced. Returns the target names copied, never their contents.
 */
export const SCAN_ONLY = new Set(['privacy-terms.txt', 'privacy-exceptions.json', 'private-words-additions.json', 'owner-private-words.json']);
export const LOCAL_CONFIG = ['news-source-allow.json', 'export-deny.json'];
export function copyLocalSeeds(root, dataDir) {
  const plan = [];
  const seed = join(root, '.local-seed');
  const files = dir => existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name).sort() : [];
  for (const name of files(seed)) if (!SCAN_ONLY.has(name)) plan.push([join(seed, name), name]);
  for (const name of files(join(seed, 'seed'))) plan.push([join(seed, 'seed', name), `seed/${name}`]);
  for (const name of LOCAL_CONFIG) if (existsSync(join(root, '.local', name))) plan.push([join(root, '.local', name), name]);
  const copied = [];
  for (const [source, name] of plan) {
    const target = join(dataDir, name);
    if (existsSync(target)) continue;
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    copyFileSync(source, target, constants.COPYFILE_EXCL);
    chmodSync(target, 0o600);
    copied.push(name);
  }
  return copied;
}

/*
 * Owner settings of an existing Board that the code no longer holds. `.local-seed/owner-private-words.json` is a local file of
 * the private checkout, never tracked by git (the privacy scan refuses these words). At install, once, it adds to the user's local files in the support folder:
 * its `patterns` to `private-patterns.json` (the private-topic rule; `private-words.json` is never touched), and its `profileAliases` to `profile-aliases.json` (other ids
 * of the profile document). Nothing else in those files changes. Without the data file this is a no-op.
 * Returns the number of entries added.
 */
export function migratePrivateWords(root, supportDir) {
  const source = join(root, '.local-seed/owner-private-words.json');
  if (!existsSync(source)) {
    // The owner checkout (it holds the private term list) must have the seed: without it the Board would run with no private rule.
    if (existsSync(join(root, '.local-seed/privacy-terms.txt'))) throw new Error('The owner seed .local-seed/owner-private-words.json is missing; install refused.');
    return 0;
  }
  const data = JSON.parse(readFileSync(source, 'utf8'));
  const list = value => value === undefined ? [] : Array.isArray(value) && value.every(item => typeof item === 'string' && item) ? value : null;
  const patterns = list(data.patterns), aliases = list(data.profileAliases);
  if (patterns === null || aliases === null) throw new Error('.local-seed/owner-private-words.json is not valid.');
  const write = (target, content) => {
    mkdirSync(supportDir, { recursive: true, mode: 0o700 });
    const temporary = `${target}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, target);
  };
  const read = (file, fallback) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
  let added = 0;
  // Patterns: their own file, next to private-words.json. The literal list file is never touched here.
  const patternsFile = join(supportDir, 'private-patterns.json');
  const have = read(patternsFile, { patterns: [] }).patterns ?? [];
  const newPatterns = patterns.filter(item => !have.includes(item));
  if (newPatterns.length) { write(patternsFile, { patterns: [...have, ...newPatterns] }); added += newPatterns.length; }
  // Check what the Board will read: every owner pattern is present and each one compiles.
  const reread = read(patternsFile, { patterns: [] });
  const written = reread.patterns;
  // The server's schema (PrivatePatternsSchema): only the key `patterns`, at most 50 sources of 1 to 4000 characters.
  if (Object.keys(reread).join() !== 'patterns' || !Array.isArray(written) || written.length > 50 || written.some(item => typeof item !== 'string' || !item.trim() || item.length > 4000)) throw new Error('The migrated patterns file is not valid; install refused.');
  for (const item of patterns) {
    try { new RegExp(item, 'iu'); } catch { throw new Error('An owner pattern does not compile; install refused.'); }
    if (!written.includes(item)) throw new Error('The migrated patterns are incomplete; install refused.');
  }
  const ids = join(supportDir, 'profile-aliases.json');
  const known = read(ids, []);
  const newAliases = aliases.filter(item => !known.includes(item));
  if (newAliases.length) { write(ids, [...known, ...newAliases]); added += newAliases.length; }
  return added;
}

/** #435: the tracked hooks (`.githooks/pre-push` runs the privacy scan). Local repository config only. */
export function setupHooks(root) {
  if (!existsSync(join(root, '.githooks'))) return false;
  return spawnSync('git', ['config', '--local', 'core.hooksPath', '.githooks'], { cwd: root, stdio: 'ignore' }).status === 0;
}
