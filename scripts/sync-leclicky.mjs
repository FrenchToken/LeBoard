#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const source = process.env.LECLICKY_DIR;
if (!source || !existsSync(join(source, 'packages/core/package.json'))) {
  console.error('Set LECLICKY_DIR to your LeClicky SDK checkout.');
  process.exit(1);
}
const build = spawnSync('pnpm', ['--dir', source, 'build:sdk'], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

const vendor = join(root, 'vendor', 'leclicky');
const temporary = mkdtempSync(join(root, 'vendor', '.leclicky-sync-'));
const next = join(temporary, 'next');
const previous = join(temporary, 'previous');
try {
  for (const pkg of ['core', 'web', 'server']) {
    const from = join(source, 'packages', pkg), to = join(next, pkg);
    const manifest = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'));
    if (manifest.name !== '@leclicky/' + pkg) throw new Error('Unexpected SDK package: ' + pkg);
    delete manifest.scripts;
    delete manifest.devDependencies;
    if (manifest.dependencies?.['@leclicky/core'] === 'workspace:*') manifest.dependencies['@leclicky/core'] = 'file:../core';
    mkdirSync(to, {recursive:true});
    writeFileSync(join(to, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
    cpSync(join(from, 'dist'), join(to, 'dist'), {recursive:true, filter: file => !file.endsWith('.map')});
    if (existsSync(join(from, 'bin'))) cpSync(join(from, 'bin'), join(to, 'bin'), {recursive:true});
  }
  if (existsSync(vendor)) renameSync(vendor, previous);
  try { renameSync(next, vendor); }
  catch (error) {
    if (existsSync(previous)) renameSync(previous, vendor);
    throw error;
  }
  rmSync(previous, {recursive:true, force:true});
} finally {
  if (!existsSync(previous)) rmSync(temporary, {recursive:true, force:true});
}
console.log('SDK refreshed. Review the vendor diff and run the Board build before committing.');
