#!/usr/bin/env node
// board-kit: the page kit outside the Board (visual standard, 30/10).
//   node scripts/board-kit.mjs inline <page.html> [out.html]   page with every kit marker replaced, as the Board serves it
//   node scripts/board-kit.mjs list                            kit versions and their sha256
// Same bundling as shared/page-kits.ts (a test checks they match).
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KITS = fileURLToPath(new URL('../shared/kits/', import.meta.url));
const ORDER = ['tokens.css', 'figure.css', 'reading.css', 'figure.js', 'charts.js', 'reading.js'];
const MARKER = /<script\s+data-board-kit="([a-z][a-z0-9-]*@\d+)"\s*>\s*<\/script>/gi;

export function bundle(name) {
  const folder = join(KITS, name);
  if (!/^[a-z][a-z0-9-]*@\d+$/.test(name) || !existsSync(folder)) return null;
  const files = readdirSync(folder).sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  const html = files.map(file => {
    const text = readFileSync(join(folder, file), 'utf8');
    if (file.endsWith('.css')) return `<style data-board-kit-part="${name}/${file}">\n${text}\n</style>`;
    if (file.endsWith('.js')) return `<script data-board-kit-part="${name}/${file}">\n${text.replace(/<\/script/gi, '<\\/script')}\n</script>`;
    return '';
  }).join('\n');
  return { name, sha256: createHash('sha256').update(html).digest('hex'), html };
}

function main([command, file, out]) {
  if (command === 'list') {
    for (const name of readdirSync(KITS).sort()) { const b = bundle(name); if (b) console.log(`${name}  ${b.sha256}`); }
    return 0;
  }
  if (command !== 'inline' || !file) { console.error('Usage: board-kit inline <page.html> [out.html] | board-kit list'); return 2; }
  let missing = null;
  const html = readFileSync(file, 'utf8').replace(MARKER, (whole, name) => { const b = bundle(name.toLowerCase()); if (!b) missing = name; return b ? b.html : whole; });
  if (missing) { console.error(`Unknown kit: ${missing}. Known: ${readdirSync(KITS).join(', ')}`); return 1; }
  if (out) writeFileSync(out, html); else process.stdout.write(html);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
