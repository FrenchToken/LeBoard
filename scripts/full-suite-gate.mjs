#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

/** #511: the full suite (`npm test`, `npm run e2e`) refuses unless MB_FULL_SUITE=1. Returns the refusal lines, or null. */
export function fullSuiteRefusal(env = process.env) {
  if (env.MB_FULL_SUITE === '1') return null;
  return [
    'Refused: never run the full suite unless the coordinator asks (AGENTS.md, Invariants).',
    'Run the tests of your change: node --import tsx --test tests/<name>.test.ts',
  ];
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const lines = fullSuiteRefusal();
  if (lines) { console.error(lines.join('\n')); process.exit(1); }
}
