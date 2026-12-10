import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_SIZES, parseSizes } from './card-check/decide';

/*
 * `npm run card:check -- --card <card.json> [--page <page.html>] [--sizes 1291x1133,1440x900,1780x1100] [--views one,list] [--out <dir>] [--dark]`
 * (#537, part 4). A decision card is tested the way skills/ask-owner asks: posted on a bench Board, each real answer
 * clicked, and measured. This file checks the arguments and starts scripts/card-check/run.ts under scripts/chat-bench/run.ts
 * (temporary HOME and data folder, process guard). Put `--out` inside your own working directory: some agents (Gemini in T3 Code) cannot open files under /tmp. At the end it prints one line per capture
 * (file, size, what was clicked, and whether the right pane changed). Exit code 1 when a check fails or the Board refuses the card.
 */
const repo = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const usage = 'Usage: npm run card:check -- --card <card.json> [--page <page.html>] [--sizes WxH,WxH] [--views one,list] [--out <dir>] [--dark] [--no-build]\n--out: use a folder inside your own working directory (some agents cannot open files under /tmp); the last lines list each capture.';
const value = (name: string) => { const at = args.indexOf(name); return at < 0 ? null : args[at + 1] ?? null; };
const known = new Set(['--card', '--page', '--sizes', '--views', '--out', '--dark', '--no-build']);
const stray = args.filter(a => a.startsWith('--') && !known.has(a));
if (stray.length) { console.error(`Unknown option ${stray[0]}. ${usage}`); process.exit(2); }
const card = value('--card');
if (!card) { console.error(usage); process.exit(2); }
const page = value('--page'), out = value('--out');
try { parseSizes(value('--sizes') ?? DEFAULT_SIZES); } catch (error) { console.error((error as Error).message); process.exit(2); }
for (const [name, file] of [['--card', card], ['--page', page]] as const) if (file && !existsSync(resolve(file))) { console.error(`${name} ${file}: no such file.`); process.exit(2); }

// Paths are made absolute here: the bench runs from the repository.
const pass = ['--card', resolve(card), ...(page ? ['--page', resolve(page)] : []), ...(value('--sizes') ? ['--sizes', value('--sizes')!] : []), ...(value('--views') ? ['--views', value('--views')!] : []), ...(out ? ['--out', resolve(out)] : []),
  ...(args.includes('--dark') ? ['--dark'] : []), ...(args.includes('--no-build') ? ['--no-build'] : [])];
const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/chat-bench/run.ts', '--script', 'scripts/card-check/run.ts', '--no-write', ...pass], { cwd: repo, stdio: 'inherit', env: { ...process.env, NODE_NO_WARNINGS: '1' } });
process.exit(run.status ?? 1);
