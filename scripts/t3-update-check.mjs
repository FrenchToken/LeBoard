#!/usr/bin/env node
/**
 * Deterministic T3 Code -> La Régie update inspector.
 * Compares the locally installed T3 Code app/CLI + live La Régie T3 overview
 * against docs/t3-sync-baseline.json with zero LLM cost.
 *
 * Usage:
 *   node scripts/t3-update-check.mjs                  # print JSON diff report
 *   node scripts/t3-update-check.mjs --write-baseline # update docs/t3-sync-baseline.json
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const BASELINE_PATH = join(ROOT, 'docs', 't3-sync-baseline.json');
const T3_PLIST = '/Applications/T3 Code (Beta).app/Contents/Info.plist';
const T3_CLI = join(process.env.HOME || '', '.t3', 'bin', 't3');
const BOARD_URL = process.env.MASTER_BOARD_URL || 'http://127.0.0.1:47831';

function readPlistVersion() {
  if (!existsSync(T3_PLIST)) return { version: null, build: null, mtimeIso: null };
  try {
    const raw = execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', T3_PLIST], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const parsed = JSON.parse(raw);
    const stat = statSync(T3_PLIST);
    return {
      version: typeof parsed.CFBundleShortVersionString === 'string' ? parsed.CFBundleShortVersionString : null,
      build: typeof parsed.CFBundleVersion === 'string' ? parsed.CFBundleVersion : null,
      mtimeIso: stat.mtime.toISOString(),
    };
  } catch {
    return { version: null, build: null, mtimeIso: null };
  }
}

function readCliInfo() {
  if (!existsSync(T3_CLI)) return { version: null, subcommands: [] };
  let version = null;
  let subcommands = [];
  try {
    const out = execFileSync(T3_CLI, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
    const m = out.match(/v?(\d+\.\d+\.\d+[^\s]*)/);
    version = m ? m[1] : out;
  } catch {
    version = null;
  }
  try {
    const help = execFileSync(T3_CLI, ['--help'], { encoding: 'utf8', timeout: 5000 });
    const subIdx = help.indexOf('SUBCOMMANDS');
    if (subIdx !== -1) {
      const lines = help.slice(subIdx).split('\n').slice(1);
      for (const line of lines) {
        const m = line.match(/^\s{2}([a-z][a-z0-9-]*)\s{2,}/);
        if (m) subcommands.push(m[1]);
      }
    }
    subcommands = [...new Set(subcommands)].sort();
  } catch {
    subcommands = [];
  }
  return { version, subcommands };
}

async function readLiveOverview() {
  try {
    const res = await fetch(`${BOARD_URL}/api/t3/overview`, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return { connected: false, error: `HTTP ${res.status}`, providers: {}, scopes: [] };
    const data = await res.json();
    const providers = {};
    for (const p of data.providers || []) {
      const id = String(p.id || p.provider || 'unknown');
      providers[id] = {
        provider: p.provider || id,
        enabled: Boolean(p.enabled),
        models: (p.models || []).map((m) => String(m.slug || m.id || m.name)).sort(),
      };
    }
    return {
      connected: data.engine?.state === 'connected',
      canOperate: Boolean(data.canOperate),
      scopes: Array.isArray(data.scopes) ? [...data.scopes].sort() : [],
      providers,
    };
  } catch (err) {
    return {
      connected: false,
      canOperate: false,
      error: err instanceof Error ? err.message : String(err),
      providers: {},
      scopes: [],
    };
  }
}

function diffSets(prevArr = [], curArr = []) {
  const prev = new Set(prevArr);
  const cur = new Set(curArr);
  return {
    added: [...cur].filter((x) => !prev.has(x)).sort(),
    removed: [...prev].filter((x) => !cur.has(x)).sort(),
  };
}

function flattenModels(providers = {}) {
  const out = [];
  for (const [id, info] of Object.entries(providers)) {
    for (const m of info.models || []) out.push(`${id}:${m}`);
  }
  return out.sort();
}

const writeBaseline = process.argv.includes('--write-baseline');
const plist = readPlistVersion();
const cli = readCliInfo();
const live = await readLiveOverview();

const current = {
  schemaVersion: 1,
  recordedAt: new Date().toISOString(),
  appVersion: plist.version,
  appBuild: plist.build,
  cliVersion: cli.version,
  cliSubcommands: cli.subcommands,
  t3BridgeConnected: live.connected,
  scopes: live.scopes,
  providers: live.providers,
};

let previous = null;
if (existsSync(BASELINE_PATH)) {
  try {
    previous = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  } catch {
    previous = null;
  }
}

if (writeBaseline) {
  mkdirSync(dirname(BASELINE_PATH), { recursive: true });
  writeFileSync(BASELINE_PATH, JSON.stringify(current, null, 2) + '\n', 'utf8');
}

const reasons = [];
if (!previous) {
  reasons.push('no_baseline');
} else {
  if ((previous.appVersion || null) !== (current.appVersion || null)) {
    reasons.push(`app_version:${previous.appVersion}->${current.appVersion}`);
  }
  if ((previous.cliVersion || null) !== (current.cliVersion || null)) {
    reasons.push(`cli_version:${previous.cliVersion}->${current.cliVersion}`);
  }
}

const cliDiff = diffSets(previous?.cliSubcommands || [], current.cliSubcommands);
if (cliDiff.added.length || cliDiff.removed.length) {
  reasons.push(`cli_subcommands:+${cliDiff.added.length}/-${cliDiff.removed.length}`);
}

const prevProviders = Object.keys(previous?.providers || {}).sort();
const curProviders = Object.keys(current.providers || {}).sort();
const providerDiff = live.connected ? diffSets(prevProviders, curProviders) : { added: [], removed: [] };
if (providerDiff.added.length || providerDiff.removed.length) {
  reasons.push(`providers:+${providerDiff.added.length}/-${providerDiff.removed.length}`);
}

const modelDiff = live.connected
  ? diffSets(flattenModels(previous?.providers), flattenModels(current.providers))
  : { added: [], removed: [] };
if (modelDiff.added.length || modelDiff.removed.length) {
  reasons.push(`models:+${modelDiff.added.length}/-${modelDiff.removed.length}`);
}

const report = {
  checkedAt: current.recordedAt,
  baselinePath: BASELINE_PATH,
  baselineWritten: writeBaseline,
  changed: reasons.length > 0,
  reasons,
  previousVersion: previous?.appVersion ?? previous?.cliVersion ?? null,
  currentVersion: current.appVersion ?? current.cliVersion ?? null,
  t3BridgeConnected: live.connected,
  t3CanOperate: live.canOperate,
  cliDiff,
  providerDiff,
  modelDiff,
};

console.log(JSON.stringify(report, null, 2));
