import { performance } from 'node:perf_hooks';
import { join, resolve } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Use the same isolated, synthetic Board as the browser suite.
const inProcess = process.argv.includes('--in-process');
if (!inProcess && (!process.env.CHAT_BENCH_HOME || process.env.HOME !== process.env.CHAT_BENCH_HOME || !process.env.MASTER_BOARD_NO_JOBS)) {
  throw Error('Run under scripts/chat-bench/run.ts.');
}
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(inProcess ? mkdtempSync(join(tmpdir(), 'mb-workspace-profile-')) : undefined);
await bench.start(process.env.CHAT_BENCH_DIST ?? 'dist');
bench.chat('worker', 'Synthetic workspace profile', 6);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST ?? 'dist'), inProcess);
if (process.argv.includes('--uncached')) bench.service.workspaceView.get = refresh => bench.service.snapshot(refresh, true);
const stages: Record<string, number[]> = {};
for (const name of ['snapshot', 'decorateSessions', 'syncNativeRetention', 'requests'] as const) {
  const service = bench.service as any, original = service[name].bind(service);
  service[name] = (...args: unknown[]) => {
    const start = performance.now();
    const done = () => (stages[name] ??= []).push(performance.now() - start);
    const result = original(...args);
    if (result instanceof Promise) return result.finally(done);
    done(); return result;
  };
}
try {
  const times: number[] = [];
  for (let i = 0; i < 8; i++) {
    const start = performance.now();
    const response = inProcess ? await bench.request('/api/workspace') : await fetch(`${bench.base}/api/workspace`);
    if (!response.ok) throw Error(`Workspace HTTP ${response.status}`);
    await response.json();
    times.push(performance.now() - start);
  }
  console.log(JSON.stringify({ fixture: '2000 synthetic Desktop records, one conversation', httpMs: times.map(ms => +ms.toFixed(1)), stagesMs: Object.fromEntries(Object.entries(stages).map(([name, times]) => [name, times.map(ms => +ms.toFixed(1))])) }));
} finally { await bench.stop(); if (inProcess) rmSync(bench.home, { recursive: true, force: true }); }
