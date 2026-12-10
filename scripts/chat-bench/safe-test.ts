import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { findViolations, isForbiddenCommand, parseProcessList } from './guard';

/*
 * `npm test`, under the same guard as the scorecard: a temporary HOME, no credential in the environment, stub `codex`
 * and `claude` first on PATH, and the process list read while it runs. Exit code 3: a test tried to start a real engine.
 * Usage: node --import tsx scripts/chat-bench/safe-test.ts [test files]
 */

const repo = resolve(import.meta.dirname, '../..');
const home = realpathSync(mkdtempSync(join(tmpdir(), 'mb-chat-tests-')));
const bin = join(home, 'bin');
mkdirSync(bin, { recursive: true });
const tripwire = join(home, 'tripwire');
// `claude agents` and `--version` read metadata and run no model: presence asks for them. They answer empty here.
const METADATA = /(?:^|\/)(?:claude|codex) (?:agents(?: --json)?|--version|-v)$/;
for (const name of ['codex', 'claude', 'gh']) {
  writeFileSync(join(bin, name), `#!/bin/sh\nif [ "$1" = "agents" ]; then echo '[]'; exit 0; fi\nif [ "$1" = "--version" ] || [ "$1" = "-v" ]; then echo '0.0.0'; exit 0; fi\necho "${name} $*" >> "${tripwire}"\nexit 127\n`);
  chmodSync(join(bin, name), 0o755);
}
/**
 * The programs of a command named like an engine, outside this home: a test's own fake engine lives under it. A flag's
 * value (`--model claude-opus-5-5`) names no program. The CLI tests run `scripts/work-brief.ts` on a fixture home: the
 * script alone is allowed here, and any engine it started would be caught by its own name.
 */
const enginesIn = (command: string) => command.split(/\s+/).filter((word, index, words) => !(index > 0 && words[index - 1].startsWith('-')) && isForbiddenCommand(word) && !word.startsWith(home) && !/\/scripts\/(?:work-brief|newsroom)\.ts$/.test(word));
const processes = () => parseProcessList(execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' } }));
const npmTest = process.argv.includes('--npm-test');
const selected = process.argv.slice(2).filter(arg => arg !== '--npm-test');
const files = selected.length ? selected : readdirSync(join(repo, 'tests')).filter(name => name.endsWith('.test.ts')).map(name => join('tests', name));
const before = new Set(processes().map(row => row.pid));
const env: NodeJS.ProcessEnv = {
  HOME: home, USERPROFILE: home, TMPDIR: home, MASTER_BOARD_DATA_DIR: home, TSX_DISABLE_CACHE: '1', LANG: 'en_US.UTF-8', TZ: process.env.TZ ?? 'Europe/Paris',
  // The stubs come first. Some tests need Homebrew's `python3` and `tmux`.
  PATH: `${bin}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:${dirname(process.execPath)}`, GIT_AUTHOR_NAME: 'Bench', GIT_AUTHOR_EMAIL: 'bench@example.invalid', GIT_COMMITTER_NAME: 'Bench', GIT_COMMITTER_EMAIL: 'bench@example.invalid',
};
const child = spawn(npmTest ? 'npm' : process.execPath, npmTest ? ['test'] : ['--import', 'tsx', '--test', '--test-reporter=dot', ...files], { cwd: repo, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
const root = child.pid!;
let output = '';
child.stdout!.on('data', chunk => { output += String(chunk); });
child.stderr!.on('data', chunk => { output += String(chunk); });
let samples = 0;
let ending = false;
function end(code: number, message: string) {
  if (ending) return;
  ending = true;
  clearInterval(poll);
  try { process.kill(-root, 'SIGKILL'); } catch { /* The group has ended. */ }
  try { rmSync(home, { recursive: true, force: true, maxRetries: 3 }); } catch { /* A temp folder. */ }
  console.log(output.slice(-Number(process.env.SAFE_TEST_TAIL ?? 6000)));
  console.log(`test guard ${code === 3 ? 'FAIL' : 'pass'}, ${samples} process samples. ${message}`);
  process.exit(code);
}
const poll = setInterval(() => {
  samples += 1;
  const found = findViolations(processes(), before, root, home).filter(row => !METADATA.test(row.command.trim()) && enginesIn(row.command).length > 0);
  if (found.length) end(3, `Forbidden process: ${found.map(row => `${row.pid} ${enginesIn(row.command).join(' ')} IN ${row.command.slice(0, 300)}`).join(' ; ')}`);
  if (existsSync(tripwire)) end(3, `A stub was called: ${readFileSync(tripwire, 'utf8').slice(0, 400)}`);
}, 300);
child.on('exit', code => {
  if (existsSync(tripwire)) { end(3, `A stub was called: ${readFileSync(tripwire, 'utf8').slice(0, 400)}`); return; }
  end(code ?? 1, `Tests ended with ${code}.`);
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => end(130, `Stopped by ${signal}.`));
