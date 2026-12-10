import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type ConsoleMessage } from 'playwright-core';

/*
 * Library and current screens on a throwaway Board, for a quick look. The same checks run in
 * the whole suite. Start it under the launcher, which gives it a temporary home:
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/artifacts-run.ts --no-write
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  console.error('Start it under scripts/chat-bench/run.ts: it needs its temporary HOME.');
  process.exit(2);
}
const repo = resolve(import.meta.dirname, '../..');
const shots = join(repo, '.local/e2e');
mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const { artifactChecks } = await import('./artifacts');
const { screenChecks } = await import('./screens');
const bench = new Bench();
bench.rolesOn = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
// The side chat holds the Coach, as on the real machine.
const directory = join(home, 'Regie/learning/coach');
mkdirSync(directory, { recursive: true });
writeFileSync(join(directory, '.session-id'), `${bench.chat('coach', 'Coach', 4).nativeId}\n`);
writeFileSync(join(directory, '.started'), '');
const worker = bench.chat('worker', 'Sandbox writer', 6);
await bench.listen(join(repo, process.env.CHAT_BENCH_DIST!));

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.error(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })).newPage();
const errors: string[] = [];
page.on('pageerror', error => errors.push(String(error)));
page.on('console', (message: ConsoleMessage) => { if (message.type() === 'error' && !/Failed to load resource|about:srcdoc|Content Security Policy|Refused to execute the redirect/.test(message.text())) errors.push(message.text()); });
const shot = (name: string) => page.screenshot({ path: join(shots, `${name}.png`) });
try {
  const checks = { bench, page, check, shot, caller: { sessionId: worker.id, parent: worker.nativeId, toolUseId: `toolu_${randomUUID()}`, attribution: 'confirmed-transcript' as const }, home };
  await artifactChecks(checks);
  await screenChecks(checks);
  check('No page error or console error', errors.length === 0, errors.slice(0, 3).join(' | ').slice(0, 300));
} catch (error) {
  failures.push(String(error));
  console.error(error);
  await shot('failure').catch(() => undefined);
} finally {
  await browser.close();
  await bench.stop();
}
console.error(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nAll checks pass.');
process.exit(failures.length ? 1 : 0);
