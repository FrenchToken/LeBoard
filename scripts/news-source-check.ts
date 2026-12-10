/*
 * Fetch-only check of the morning brief's sources (#523): `node --import tsx scripts/news-source-check.ts`.
 * It fetches every ACTIVE public default source once with the Board's own collector (the same redirects, cookies,
 * timeout and one retry), prints one row per source, and exits 1 when a source fails with a permanent answer
 * (HTTP 404, HTTP 410, not a feed). It opens no Board data directory, writes no cache and calls no model.
 */
import { collectSources, collectSpec, isPermanentError } from '../server/news-collect';
import { publicSources } from '../server/news-validation';

const now = new Date(), since = new Date(now.getTime() - 36 * 3600_000).toISOString();
const all = publicSources().filter(s => s.access !== 'personal'), active = all.filter(s => !s.suspended);
const results = await collectSources(active, { since, now: now.toISOString(), cacheDir: null });
const rows = [
  ...results.map(r => ({ id: r.sourceId, kind: collectSpec(active.find(s => s.id === r.sourceId)!).kind, state: r.state, 'items or error': r.state === 'failed' ? String(r.error) : `${r.items.length} kept of ${r.inWindow} in the window` })),
  ...all.filter(s => s.suspended).map(s => ({ id: s.id, kind: collectSpec(s).kind, state: 'suspended', 'items or error': s.suspended!.reason })),
];
const keys = Object.keys(rows[0]) as (keyof typeof rows[number])[], width = (k: keyof typeof rows[number]) => Math.max(k.length, ...rows.map(r => r[k].length));
console.log(keys.map(k => k.padEnd(width(k))).join('  '));
for (const r of rows) console.log(keys.map(k => r[k].padEnd(width(k))).join('  '));
const failed = results.filter(r => r.state === 'failed'), permanent = failed.filter(r => isPermanentError(r.error));
console.log(`\n${results.length - failed.length}/${results.length} active sources read (${results.filter(r => r.state === 'read').length} with items, ${results.filter(r => r.state === 'empty').length} empty), ${failed.length} failed, ${all.length - active.length} suspended.`);
for (const r of permanent) console.log(`FINDING: ${r.sourceId} fails with a permanent answer (${r.error}). It is not suspended by this script.`);
process.exit(permanent.length ? 1 : 0);
