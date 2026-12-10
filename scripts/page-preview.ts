import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs, UsageError, USAGE } from './page-preview/lib';

/*
 * #513: the one-line command. It starts the e2e bench (scripts/chat-bench/run.ts, with its guard), which runs
 * scripts/e2e/page-preview-run.ts. The bench is stopped and its temporary folder removed at the end, also on error.
 */
const repo = resolve(import.meta.dirname, '..');
const started = Date.now();
let args;
try { args = parseArgs(process.argv.slice(2)); } catch (error) {
  console.error(`${error instanceof UsageError ? error.message : String(error)}\n\n${USAGE}`);
  process.exit(2);
}
for (const path of [args.file, args.document]) if (path && !existsSync(path)) { console.error(`No such file: ${path}\n\n${USAGE}`); process.exit(2); }
// One folder per run: another run never empties the client this one serves. The bench script builds into it.
const dist = join(repo, '.local', `page-preview-dist-${process.pid}`);
const pass = ['--dist', dist, ...(args.file ? ['--file', args.file] : []), ...(args.document ? ['--document', args.document] : []), '--out', args.out, '--title', args.title, '--widths', args.widths.join(','), '--themes', args.themes.join(',')];
const run = spawnSync(process.execPath, ['--import', 'tsx', join(repo, 'scripts/chat-bench/run.ts'), '--script', 'scripts/e2e/page-preview-run.ts', '--no-write', '--no-build', ...pass, ...(args.noBuild ? ['--no-build'] : []), ...(args.matchOnly ? ['--match-only'] : [])], { cwd: repo, stdio: 'inherit' });
rmSync(dist, { recursive: true, force: true });
const totalMs = Date.now() - started;
const report = join(args.out, 'report.json');
if (run.status === 0 && existsSync(report)) {
  const data = JSON.parse(readFileSync(report, 'utf8'));
  writeFileSync(report, `${JSON.stringify({ ...data, totalMs }, null, 2)}\n`);
  console.log(`Done in ${(totalMs / 1000).toFixed(1)} s. Captures and report.json are in ${args.out}`);
}
process.exit(run.status ?? 1);
