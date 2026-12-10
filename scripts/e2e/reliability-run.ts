import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { reliabilityChecks, staleChunkCheck, newBuildCheck, globalErrorsCheck, notesFlushCheck, notesHeldCheck, notesConflictCheck, preferencesOfflineCheck } from './reliability';

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || !process.env.MASTER_BOARD_NO_JOBS) throw Error('Run under scripts/chat-bench/run.ts.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.rolesOn = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
for (const role of ['coach', 'tutor']) {
  const directory = join(home, 'Regie/learning', role);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, '.session-id'), bench.chat(role, `Synthetic ${role}`, 4).nativeId);
  writeFileSync(join(directory, '.started'), '');
}
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
try {
  for (const check of [preferencesOfflineCheck, reliabilityChecks, staleChunkCheck, (bench: InstanceType<typeof Bench>, page: import('playwright-core').Page) => staleChunkCheck(bench, page, true), newBuildCheck, globalErrorsCheck, notesFlushCheck,
    (bench: InstanceType<typeof Bench>, page: import('playwright-core').Page) => notesHeldCheck(bench, page, true),
    (bench: InstanceType<typeof Bench>, page: import('playwright-core').Page) => notesHeldCheck(bench, page, false),
    ...([[true, 'keep'], [true, 'theirs'], [false, 'keep'], [false, 'theirs']] as const).map(([newBuild, choice]) =>
      (bench: InstanceType<typeof Bench>, page: import('playwright-core').Page) => notesConflictCheck(bench, page, newBuild, choice))]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    try { await check(bench, await context.newPage()); } finally { await context.close(); }
  }
} finally { await browser.close(); await bench.stop(); }
