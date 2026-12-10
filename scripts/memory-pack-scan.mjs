#!/usr/bin/env node
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = fileURLToPath(new URL('../templates/memory/', import.meta.url));
const forbidden = /agora|codex-reply\.py/i;
const dataFolders = new Set(['notes', 'inbox', 'sources', 'research', 'reviews', '.state']);
const testFolders = new Set(['examples', 'fixtures', 'tests']);
const placeholders = new Map([
  ['MEMORY.md', '# Memory index\n\nNo facts recorded.\n'],
  ['inbox/README.md', [
    '# Inbox', '', 'No captures recorded.', '',
    'Use [the memory pack guide](../README.md) for captures and the `memory.py` entry point.',
    'The separate `consolidate.py` entry point follows [its consolidation contract](../CONTRACT.md).',
    'Keep one supported statement per note. Preserve the source reference and date.', '',
  ].join('\n')],
  ['notes/.gitkeep', ''],
]);

/** Scan paths and text without printing file content. Runtime data must be empty placeholders. */
export function scanMemoryPack(root = defaultRoot) {
  const findings = [], seen = new Set();
  function visit(directory, prefix = '') {
    for (const name of readdirSync(directory)) {
      const relative = prefix ? `${prefix}/${name}` : name;
      const path = join(directory, name), info = lstatSync(path);
      if (forbidden.test(relative)) findings.push({ path: relative, reason: 'excluded feature path' });
      if (testFolders.has(name) && info.isDirectory()) findings.push({ path: relative, reason: 'test assets in installed pack' });
      if (info.isSymbolicLink() || !info.isFile() && !info.isDirectory()) {
        findings.push({ path: relative, reason: 'non-regular pack entry' });
      } else if (info.isDirectory()) {
        visit(path, relative);
      } else {
        const text = readFileSync(path, 'utf8');
        seen.add(relative);
        if (forbidden.test(text)) findings.push({ path: relative, reason: 'excluded feature reference' });
        if ((relative === 'MEMORY.md' || dataFolders.has(relative.split('/')[0])) && placeholders.get(relative) !== text) {
          findings.push({ path: relative, reason: 'populated memory data' });
        }
      }
    }
  }
  visit(resolve(root));
  for (const path of placeholders.keys()) {
    if (!seen.has(path)) findings.push({ path, reason: 'missing data placeholder' });
  }
  return findings;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const findings = scanMemoryPack(process.argv[2] ?? defaultRoot);
    console.log(JSON.stringify({ status: findings.length ? 'failed' : 'clean', findings }));
    process.exitCode = findings.length ? 1 : 0;
  } catch {
    console.error(JSON.stringify({ status: 'failed', error: 'pack scan unavailable' }));
    process.exitCode = 1;
  }
}
