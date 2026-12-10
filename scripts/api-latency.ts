import { performance } from 'node:perf_hooks';
import { gzipSync, gunzipSync } from 'node:zlib';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { Hash } from 'node:crypto';
import { latencyFixture } from './api-latency-fixture';

// Run with: node --import tsx scripts/api-latency.ts [--http] [--assert]
// Instrumented synchronous self time excludes nested instrumented calls. Async I/O waits are excluded.
const fixture = await latencyFixture(process.argv.includes('--http'));
const { service, bench } = fixture;
const stages = new Map<string, { ms: number; calls: number }>();
let active = false;
const stack: { child: number; label:string }[] = [];
const restore: (() => void)[] = [];
function instrument(target: any, method: string, label: string) {
  const original = target[method]; if (typeof original !== 'function') return;
  target[method] = function (this: unknown, ...args: unknown[]) {
    if (!active) return original.apply(this, args);
    const table=label.startsWith('SQLite.')?(this as {sourceSQL?:string})?.sourceSQL?.match(/\bFROM\s+([\w]+)/i)?.[1]:undefined;
    const owner=label==='JSON.parse'?stack.at(-1)?.label:undefined;
    const measuredLabel=table?`${label} (${table})`:owner?`${label} (${owner})`:label;
    const frame = { child: 0,label:measuredLabel }, start = performance.now(); stack.push(frame);
    try { return original.apply(this, args); }
    finally {
      const duration = performance.now() - start; stack.pop();
      if (stack.length) stack[stack.length - 1].child += duration;
      const value = stages.get(measuredLabel) ?? { ms: 0, calls: 0 }; value.ms += duration - frame.child; value.calls++; stages.set(measuredLabel, value);
    }
  };
  restore.push(() => { target[method] = original; });
}
for (const [name, object, methods] of [
  ['work',service,['projectWork','indexWork','syncNativeRetention']],
  ['artifacts', service.artifacts, ['list', 'summary', 'revision', 'courseMemberships', 'courses', 'courseView', 'workTextSources', 'privateReviewNativeIds']],
  ['roles', service.personalAgents, ['snapshot', 'runs', 'events', 'conversationInbox']],
  ['reader', service.personalReader, ['list', 'progress', 'budget']],
  ['store', service.store, ['threads', 'tasks']],
  ['attention', service.attention, ['list', 'decorate']],
  ['companion', service.companionStore, ['list', 'nativeSessions']],
  ['workBrief', service.workBrief, ['snapshot', 'get', 'wakeStatus', 'preview']],
] as const) for (const method of methods) instrument(object, method, `${name}.${method}`);
instrument(JSON, 'parse', 'JSON.parse'); instrument(JSON, 'stringify', 'JSON.stringify');
instrument(DatabaseSync.prototype, 'prepare', 'SQLite.prepare');
for (const method of ['all', 'get', 'run']) instrument(StatementSync.prototype, method, `SQLite.${method}`);
for (const method of ['update', 'digest']) instrument(Hash.prototype, method, `Hash.${method}`);
const calendar = '/api/calendar?from=2026-11-02T00:00:00Z&to=2026-11-09T00:00:00Z';
const paths = ['/api/workspace', '/api/work', '/api/personal-agents', '/api/work-brief', '/api/personal-agents/tutor/history',
  `/api/sessions/${encodeURIComponent(fixture.nativeId)}/native`, calendar, '/api/health'];
const before=process.argv.includes('--before');
if(!before)paths.push('/api/personal-agents?view=shell','/api/work-brief/status','/api/work-brief/preview');
const request = (path: string, headers: Record<string, string> = {}) => process.argv.includes('--http')
  ? fetch(bench.base + path, { headers: { 'accept-encoding': 'gzip', ...headers } })
  : bench.request(path, { headers: { 'accept-encoding':'gzip',...headers } });
const measurements: unknown[] = [];
const round = (n: number) => +n.toFixed(2);
try {
  for (const path of paths) {
    stages.clear(); active = true;
    const start = performance.now(), response = await request(path), bytes=Buffer.from(await response.arrayBuffer()), coldMs = performance.now() - start;
    active = false;
    const body=!process.argv.includes('--http')&&response.headers.get('content-encoding')==='gzip'?gunzipSync(bytes).toString():bytes.toString();
    if (!response.ok) throw Error(`Synthetic endpoint failed: ${path}: ${response.status} ${body.slice(0, 100)}`);
    const top5 = [...stages].sort((a, b) => b[1].ms - a[1].ms).slice(0, 5).map(([name, value]) => ({ name, ms: round(value.ms), calls: value.calls }));
    const warmStart = performance.now(); await (await request(path)).arrayBuffer();
    measurements.push({ endpoint: path.includes('/api/sessions/') ? '/api/sessions/:id/native' : path, coldMs: round(coldMs), warmMs: round(performance.now() - warmStart),
      rawBytes: Buffer.byteLength(body), gzipBytes: gzipSync(body).length, top5SynchronousSelf: top5 });
  }
  // A committed fixture write invalidates every versioned projection, including worker and archive metadata.
  // Discovery remains complete, as on a running Board when a new page opens after a data change.
  fixture.store.db.exec('CREATE TABLE IF NOT EXISTS synthetic_perf_version(n); INSERT INTO synthetic_perf_version VALUES(1)');
  const start = performance.now();
  const probes:number[]=[];
  let stopped=false,probeDue=start+10,timer:ReturnType<typeof setTimeout>,probing:Promise<void>|undefined;
  const probe=()=>{probing=(async()=>{
    await (await request('/api/health')).arrayBuffer();probes.push(performance.now()-probeDue);
    if(!stopped){probeDue=performance.now()+10;timer=setTimeout(probe,10);}
  })();};
  timer=setTimeout(probe,10);
  // The same competing full reads run before and after. A second scenario below uses Today's smaller reads.
  const loaded = await Promise.all([...Array(6).fill('/api/workspace'), ...paths.slice(1, 4), ...paths.slice(4,6), calendar, '/api/health'].map(async path => {
    const response = await request(path); await response.arrayBuffer();
    if (!response.ok) throw Error(`Load HTTP ${response.status}`);
    return { path, ms: round(performance.now() - start) };
  }));
  stopped=true;clearTimeout(timer!);await probing;
  const healthMs = round(Math.max(loaded.find(r => r.path === '/api/health')!.ms,...probes));
  const maxApiMs = Math.max(...loaded.map(r => r.ms));
  const todayDataMs = Math.max(...loaded.filter(r => ['/api/workspace', '/api/work', calendar].includes(r.path)).map(r => r.ms));
  const todayStart=performance.now();
  const todayPaths=before?['/api/workspace','/api/work','/api/personal-agents','/api/work-brief',calendar]:
    ['/api/workspace','/api/work','/api/personal-agents?view=shell','/api/work-brief/status','/api/work-brief/preview',calendar];
  const todayReads=await Promise.all(todayPaths.map(async path=>{const response=await request(path),body=await response.arrayBuffer();if(!response.ok)throw Error(`Today HTTP ${response.status}`);return {path,ms:round(performance.now()-todayStart),bytes:body.byteLength};}));
  const coldEndpointMaxMs=Math.max(...(measurements as {coldMs:number}[]).map(e=>e.coldMs));
  const minimumBytes:Record<string,number>={'/api/workspace':2_600_000,'/api/work':1_400_000,'/api/personal-agents':800_000,'/api/work-brief':1_000_000};
  const fixtureSizesMatch=(measurements as {endpoint:string;rawBytes:number}[]).every(e=>e.rawBytes>=(minimumBytes[e.endpoint]??0));
  console.log(JSON.stringify({ fixture: 'Synthetic: 300 tickets, 350 assignments, 450 native chats, 2000 Desktop records, 40 documents, 12 courses, 60 role runs, 30 daily editions',
    transport: process.argv.includes('--http') ? 'loopback HTTP, gzip' : 'in-process API, gzip (no socket or browser)', endpoints: measurements,
    fixtureSizesMatch,coldEndpointMaxMs,coldPageApiLoad: { maxApiMs, healthMs, healthProbesMs:probes.map(ms=>round(Math.max(0,ms))), todayDataMs, requests: loaded },todayReads,
    browserTodayMs: 'Not measured. Run scripts/e2e/api-latency.ts in an authorized browser environment.' }, null, 2));
  if (process.argv.includes('--assert') && (!fixtureSizesMatch||coldEndpointMaxMs>300||maxApiMs > 300 || healthMs > 50 || todayDataMs > 1000)) process.exitCode = 1;
} finally { active = false; for (const undo of restore.reverse()) undo(); await fixture.close(); }
