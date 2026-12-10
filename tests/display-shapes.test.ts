import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const KNOWN: Record<string, string[]> = {};
const hasLiteral = (value: string) => /(?:^|[\s,(/])(?:\d*\.)?\d+(?:px|rem|em|%)?(?=[\s,)/]|$)/.test(value);
test('all page corner radii and local aliases use system tokens', () => {
  const violations: string[] = [];
  const known = new Map(Object.entries(KNOWN).map(([path, values]) => [path, [...values]]));
  const allowed = (path: string, value: string) => { const list = known.get(path) ?? []; const at = list.indexOf(value); if (at < 0) return false; list.splice(at, 1); return true; };
  function visit(directory: string) {
    for (const file of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, file.name);
      if (file.isDirectory()) { if (file.name !== 'system') visit(path); continue; }
      if (!file.name.endsWith('.css')) continue;
      const css = readFileSync(path, 'utf8');
      for (const match of css.matchAll(/border(?:-(?:top|bottom)-(?:left|right))?-radius\s*:\s*([^;}]+)/g)) {
        if (!/var\(|^inherit$/.test(match[1].trim()) || hasLiteral(match[1])) { if (!allowed(path, match[1].trim())) violations.push(`${path}: radius bypasses system (${match[1].trim()})`); }
      }
      for (const match of css.matchAll(/--(?:[\w-]*radius|r(?:-[\w-]+)?|[\w-]+-r-(?:sm|md|lg))\s*:\s*([^;}]+)/g)) {
        if (!match[1].includes('var(') || hasLiteral(match[1])) violations.push(`${path}: local radius alias bypasses system`);
      }
    }
  }
  visit('src/styles'); assert.deepEqual(violations, []);
});
