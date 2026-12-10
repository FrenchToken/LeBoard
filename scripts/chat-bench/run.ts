import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { findChromium } from './cdp';
import { findViolations, isForbiddenCommand, parseProcessList, underBench, type ProcessRow } from './guard';

/*
 * The launcher of the chat scorecard. It starts `round.ts` in its own process group, with HOME set to a temporary
 * folder, no credential in its environment and stub `codex`, `claude` and `gh` commands first on PATH, then watches
 * the process list. A new codex, claude, newsroom or work-brief process under the bench ends the round at once with
 * exit code 3, and nothing is written to the scores. Whatever the outcome, every process of the group is killed.
 *
 * Usage: node --import tsx scripts/chat-bench/run.ts --label "name" [--only S1,F3] [--shots dir] [--no-build] [--no-write]
 * --guard-selftest starts a harmless script named `codex` under the bench: the guard must trip (exit code 3).
 */

const repo = resolve(import.meta.dirname, '../..');
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log([
    'Usage: node --import tsx scripts/chat-bench/run.ts [options]',
    '',
    'Runs the chat scorecard (or --script) in an isolated HOME with stubbed codex, claude and gh and a process guard.',
    '',
    'Options:',
    '  --script <path>     Run another script under the same guard instead of scripts/chat-bench/round.ts',
    '  --label <name>      Label for the scorecard entry',
    '  --only <ids>        Run only matching criteria (e.g. S1,F3)',
    '  --shots <dir>       Directory for screenshots',
    '  --no-build          Reuse existing .local/chat-bench-dist',
    '  --no-write          Do not append results to docs/chat-quality-scores.md',
    '  --guard-selftest    Verify the process guard trips with exit code 3',
    '  -h, --help          Print this usage and exit without building or running anything',
  ].join('\n'));
  process.exit(0);
}
const dist = '.local/chat-bench-dist';
const POLL_MS = 150;
const DEADLINE_MS = 20 * 60_000;

function processes(): ProcessRow[] {
  return parseProcessList(execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' } }));
}

const chromium = findChromium();
// The real path: a browser can name its profile by it, and the guard looks for this exact text.
// Not `chat-bench-` at the start: the Board hides sessions under `/T/chat-bench-`, and here its own list must show them.
// Some sandboxes set TMPDIR under the user's home; pin the bench home to a system temp root so assertBench accepts it.
const tempBase = /^\/(?:private\/)?(?:var\/folders|tmp)(?:\/|$)/.test(tmpdir()) ? tmpdir() : '/tmp';
const home = realpathSync(mkdtempSync(join(tempBase, 'mb-chat-bench-')));
const bin = join(home, 'bin');
mkdirSync(bin, { recursive: true });
const tripwire = join(home, 'tripwire');
for (const name of ['codex', 'claude', 'gh']) {
  writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${tripwire}"\nexit 127\n`);
  chmodSync(join(bin, name), 0o755);
}

// An explicit environment: nothing of the real session (tokens, CLAUDE_*, CODEX_*, config folders) reaches the round.
const env: NodeJS.ProcessEnv = {
  HOME: home, USERPROFILE: home, TMPDIR: home, LANG: 'en_US.UTF-8', TZ: 'Europe/Paris',
  PATH: `${bin}:/usr/bin:/bin:/usr/sbin:${dirname(process.execPath)}`,
  MASTER_BOARD_NO_JOBS: '1', MASTER_BOARD_DATA_DIR: home, TSX_DISABLE_CACHE: '1',
  CHAT_BENCH_HOME: home, CHAT_BENCH_CHROMIUM: chromium, CHAT_BENCH_DIST: dist,
};
if (args.includes('--guard-selftest')) env.CHAT_BENCH_SELFTEST = '1';

// The build needs no server and starts nothing. It still runs in the bench's environment, like every child.
if (!args.includes('--no-build')) execFileSync(join(repo, 'node_modules/.bin/vite'), ['build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: repo, stdio: 'inherit', env });

const before = new Set(processes().map(row => row.pid));
console.error(`guard: ${before.size} processes seen before the bench.`);
// `--script`: another program under the same guard (the Playwright suite, scripts/e2e/suite.ts).
const at = args.indexOf('--script');
const script = at >= 0 ? args[at + 1] : 'scripts/chat-bench/round.ts';
// Explicit private snapshot input for this read-only replay only. Never inherited by other bench scripts.
if (script === 'scripts/e2e/agents-canvas-real.ts' && process.env.CANVAS_DATA_DIR) env.CANVAS_DATA_DIR = realpathSync(process.env.CANVAS_DATA_DIR);
const child = spawn(process.execPath, ['--import', 'tsx', script, ...args], { cwd: repo, env, detached: true, stdio: 'inherit' });
const root = child.pid!;

let samples = 0;
let ending = false;

function end(code: number, message: string) {
  if (ending) return;
  ending = true;
  clearInterval(poll);
  clearTimeout(deadline);
  try { process.kill(-root, 'SIGKILL'); } catch { /* The group has ended. */ }
  // Anything left under the bench is killed by name of its home: nothing may outlive a round.
  let left: ProcessRow[] = [];
  for (let i = 0; i < 20; i += 1) {
    const rows = processes();
    left = rows.filter(row => row.pid !== process.pid && row.pid !== root && underBench(row, rows, root, home));
    if (!left.length) break;
    for (const row of left) { try { process.kill(row.pid, 'SIGKILL'); } catch { /* Gone. */ } }
    execFileSync('/bin/sleep', ['0.1']);
  }
  const card = code === 0 ? readCard() : null;
  try { rmSync(home, { recursive: true, force: true, maxRetries: 3 }); } catch { /* A temp folder. */ }
  const summary = `guard ${code === 0 && !left.length ? 'pass' : 'FAIL'}, ${samples} process samples, ${left.length} processes left`;
  console.error(`${summary}. ${message}`);
  if (card && !left.length && !args.includes('--no-write')) writeScores(card, summary);
  process.exit(code === 0 && left.length ? 5 : code);
}

function readCard() {
  try { return JSON.parse(readFileSync(join(home, 'card.json'), 'utf8')) as { label: string; at: string; commit: string; passed: number; measured: number; results: Record<string, { pass: boolean; target: string; value: unknown; note?: string }> }; } catch { return null; }
}

/** Only after the last look at the processes: a round the guard failed leaves no score. */
function writeScores(card: NonNullable<ReturnType<typeof readCard>>, summary: string) {
  const file = join(repo, 'docs/chat-quality-scores.md');
  if (!existsSync(file)) writeFileSync(file, '# Chat quality: scores\n\nEach round comes from `node --import tsx scripts/chat-bench/run.ts`. The criteria are in `docs/chat-quality.md`. V1 rows come from the blind judge.\n');
  const rows = Object.entries(card.results).map(([name, r]) => `| ${name} | ${r.pass ? 'pass' : '**under**'} | ${r.target} | \`${JSON.stringify(r.value)?.replaceAll('|', '/') ?? 'null'}\`${r.note ? ` ${r.note.replaceAll('|', '/').replaceAll('\n', ' ')}` : ''} |`);
  appendFileSync(file, `\n## ${card.label} (${card.commit}, ${card.at.slice(0, 16)}): ${card.passed}/${card.measured} pass, ${summary}\n\n| # | Result | Target | Measured |\n|---|---|---|---|\n${rows.join('\n')}\n`);
}

/** A forbidden process that left the bench's tree: it still carries the bench's home in its environment. */
function escaped(rows: ProcessRow[]): ProcessRow[] {
  return rows.filter(row => !before.has(row.pid) && isForbiddenCommand(row.command) && !underBench(row, rows, root, home)).filter(row => {
    try { return execFileSync('/bin/ps', ['-E', '-p', String(row.pid), '-o', 'command='], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'ignore'] }).includes(`CHAT_BENCH_HOME=${home}`); } catch { return false; }
  });
}

function check() {
  samples += 1;
  const rows = processes();
  const found = [...findViolations(rows, before, root, home), ...escaped(rows)];
  if (found.length) end(3, `Forbidden process under the bench: ${found.map(row => `${row.pid} ${row.command.slice(0, 160)}`).join(' ; ')}`);
  if (existsSync(tripwire)) end(3, `A stub was called: ${readFileSync(tripwire, 'utf8').slice(0, 300)}`);
  const refused = join(home, 'refused');
  if (existsSync(refused)) end(3, `The round refused a launch: ${readFileSync(refused, 'utf8').slice(0, 300)}`);
}

const poll = setInterval(check, POLL_MS);
const deadline = setTimeout(() => end(4, 'The round passed its 20 minute limit.'), DEADLINE_MS);
child.on('exit', (code, signal) => {
  // Ends the same way as during the run: a last look at the process list, the stubs and the refusals.
  if (!ending) check();
  end(code ?? 1, `Round ended with ${signal ?? code}.`);
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => end(130, `Stopped by ${signal}.`));
