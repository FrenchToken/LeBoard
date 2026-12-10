import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { Bench } from '../chat-bench/server';
import { artifactChecks } from './artifacts';

// Run through chat-bench/run.ts. It owns the temporary HOME and all child processes.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || !process.env.MASTER_BOARD_NO_JOBS) throw Error('Use the guarded chat-bench launcher.');
const repo = resolve(import.meta.dirname, '../..');
const shots = join(repo, '.local/e2e/artifacts-library');
mkdirSync(shots, { recursive: true });
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('library-lead', 'Library lead', 4);
const failures: string[] = [];
const check = (name: string, ok: boolean) => { console.error(`${ok ? 'pass' : 'FAIL'} ${name}`); if (!ok) failures.push(name); };
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  await bench.listen(join(repo, process.env.CHAT_BENCH_DIST!));
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  const page = await browser.newPage();
  page.on('pageerror', error => { failures.push(String(error)); });
  await artifactChecks({ bench, page, check, shot: name => page.screenshot({ path: join(shots, `${name}.png`) }), caller: { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_library', attribution: 'confirmed-transcript' }, home });
} finally { await browser?.close(); await bench.stop(); }
if (failures.length) throw Error(`${failures.length} library checks failed: ${failures.join(', ')}`);
console.error('Artifact library checks passed.');
