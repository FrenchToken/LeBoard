#!/usr/bin/env node
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { ConfigSchema, isLoopbackUrl } from '../server/config.ts';
import { boardPaths } from './config-paths.mjs';
import { installInputTools } from './install-input-tools.mjs';
import { boardPort } from './board-port.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function fill(existing, patch, prefix = '') {
  if (!plain(patch)) throw Error('Config input must be a JSON object.');
  const result = { ...existing };
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw Error('Invalid config key.');
    const path = prefix ? `${prefix}.${key}` : key;
    if (!Object.hasOwn(existing, key)) result[key] = value;
    else if (plain(value) && plain(existing[key])) result[key] = fill(existing[key], value, path);
    else if (JSON.stringify(existing[key]) !== JSON.stringify(value)) throw Error(`Existing config key preserved: ${path}`);
  }
  return result;
}
function validate(config) {
  ConfigSchema.parse(config);
  if (config.bridge && !isLoopbackUrl(config.bridge.serverUrl)) throw Error('The bridge must use a loopback HTTP URL.');
}
function writeConfig(path, config) {
  const text = JSON.stringify(config, null, 2) + '\n';
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(temp, text, { flag: 'wx', mode: 0o600 }); renameSync(temp, path); }
  finally { rmSync(temp, { force: true }); }
}
function seed(source, target) {
  if (existsSync(target) && (!lstatSync(target).isDirectory() || lstatSync(target).isSymbolicLink())) throw Error(`Template directory must be a real folder: ${target}`);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name), to = join(target, entry.name);
    if (entry.isDirectory()) seed(from, to);
    else {
      try { copyFileSync(from, to, constants.COPYFILE_EXCL); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
  }
}

try {
  const paths = boardPaths(), configFile = join(paths.dataDir, 'config.json'), args = process.argv.slice(2);
  validate(paths.config);
  if (args[0] === 'config' && args[1] === 'set') {
    let patch;
    if (args.length === 4) {
      patch = JSON.parse(args[3]);
      for (const key of args[2].split('.').reverse()) patch = { [key]: patch };
    } else if (args.length === 3) patch = JSON.parse(args[2]);
    else if (args.length === 2 && !process.stdin.isTTY) patch = JSON.parse(readFileSync(0, 'utf8'));
    else throw Error('Usage: npm run setup -- config set \'{"owner":"Your name"}\' (or key JSON-value)');
    mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });
    const lock = configFile + '.setup-lock';
    writeFileSync(lock, '', { flag: 'wx', mode: 0o600 });
    try {
      // Re-read after the lock: an earlier setup may have just added user values.
      const existing = boardPaths().config, next = fill(existing, patch);
      validate(next);
      if (JSON.stringify(next) !== JSON.stringify(existing)) writeConfig(configFile, next);
    } finally { rmSync(lock, { force: true }); }
    console.log(`Config validated: ${configFile}`);
  } else {
    if (args.length && !(args.length === 1 && ['--prepare', '--detected-clients'].includes(args[0]))) throw Error('Usage: npm run setup [-- --prepare | -- config set JSON]');
    seed(join(root, 'templates/learning'), paths.learningRoot);
    seed(join(root, 'templates/memory'), paths.memoryRoot);
    // The shipped role helper needs the app and data paths, never a personal checkout path.
    const installed = join(paths.home, 'Library/Application Support/Master Board/app');
    const app = existsSync(join(installed, 'scripts/artifacts.ts')) ? installed : root;
    const runtimeFile = join(paths.learningRoot, 'bin/board-runtime.json');
    try {
      writeFileSync(runtimeFile, JSON.stringify({ app, node: process.execPath, dataDir: paths.dataDir, port: boardPort() }) + '\n', { flag: 'wx', mode: 0o600 });
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
    mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });
    try { writeFileSync(configFile, JSON.stringify({defaultsProfile:'new-user'})+'\n', { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (args[0] !== '--prepare') installInputTools({ root, dataDir: paths.dataDir, detectedClientsOnly: args[0] === '--detected-clients' });
    console.log(`Ready. Learning: ${paths.learningRoot}. Memory: ${paths.memoryRoot}.`);
    console.log('Coach and Tutor remain off until enabled in config.');
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
