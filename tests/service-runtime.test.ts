import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { build } from 'esbuild';
import serviceFiles from '../scripts/service-files.json';
import { probeRuntime } from '../scripts/service-install.mjs';

const repo = resolve(import.meta.dirname, '..');
const installed = (file: string) => serviceFiles.some(item => file === item || file.startsWith(`${item}/`));

function modules(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) return modules(file);
    return /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name) ? [file] : [];
  });
}

test('service files cover every local import from server, shared and scripts', async () => {
  // Bundle without writing or executing. The metafile includes transitive imports,
  // re-exports and literal dynamic imports; packages stay in node_modules.
  const result = await build({
    absWorkingDir: repo,
    entryPoints: ['server', 'shared', 'scripts'].flatMap(directory => modules(join(repo, directory)))
      .map(file => ({ in: file, out: relative(repo, file) })),
    bundle: true, packages: 'external', platform: 'node', format: 'esm',
    metafile: true, write: false, outdir: 'unused-service-audit', logLevel: 'silent',
  });
  const missing = Object.keys(result.metafile!.inputs).filter(file => !installed(file)).sort();
  assert.deepEqual(missing, [], `Dependencies missing from scripts/service-files.json:\n${missing.join('\n')}`);
});

test('installed server dependency graph imports with only the service files and an isolated HOME', { timeout: 60_000 }, async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'board-service-runtime-')));
  const home = join(directory, 'home'), data = join(home, 'data'), runtime = join(directory, 'app');
  mkdirSync(data, { recursive: true });
  mkdirSync(runtime);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const item of serviceFiles) {
    // npm test also works before npm run build. The server graph does not need UI assets.
    if (item === 'dist' && !existsSync(join(repo, item))) { mkdirSync(join(runtime, item)); continue; }
    cpSync(join(repo, item), join(runtime, item), { recursive: true, verbatimSymlinks: true });
  }
  assert.ok(!relative(runtime, realpathSync(join(runtime, 'node_modules/tsx/package.json'))).startsWith(`..${sep}`));
  // Keep the entry point's real imports, without constructing BoardService or
  // starting its timers, native providers, listeners or scheduled jobs.
  const graph = await build({
    absWorkingDir: repo, entryPoints: ['server/index.ts'], bundle: false,
    platform: 'node', format: 'esm', metafile: true, write: false, logLevel: 'silent',
  });
  const imports = Object.values(graph.metafile!.outputs).flatMap(output => output.imports)
    .filter(item => item.kind === 'import-statement').map(item => item.path);
  assert.ok(imports.length > 0);
  const probe = `for (const specifier of ${JSON.stringify(imports)}) {
    await import(specifier.startsWith('.') ? new URL(specifier, new URL('./server/index.ts', import.meta.url)).href : specifier);
  }`;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', probe], {
    cwd: runtime,
    env: {
      HOME: home, USERPROFILE: home, TMPDIR: home, PATH: join(home, 'bin'),
      NODE_ENV: 'production', PORT: '0', TSX_DISABLE_CACHE: '1',
      MASTER_BOARD_DATA_DIR: data, MASTER_BOARD_DEMO: '1', MASTER_BOARD_NO_JOBS: '1',
    },
    encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr + (result.error?.message ?? ''));
  assert.equal(existsSync(join(data, 'board.sqlite')), false);
  assert.equal(existsSync(join(home, 'Library/LaunchAgents')), false);
  // Exercise the real installed entry point, not just its imports. The probe owns
  // a separate temporary home and data folder, an ephemeral port and no jobs.
  await probeRuntime(runtime);
});
