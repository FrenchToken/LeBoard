import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readRegistry } from '../server/workflow-graph';
import { scanMemoryPack } from '../scripts/memory-pack-scan.mjs';

test('generic memory pack contracts pass under a temporary HOME', { timeout: 60_000 }, t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'memory-pack-suite-')));
  try {
    const result = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', 'tests/memory-pack', '-v'], {
      cwd: resolve('.'), encoding: 'utf8', timeout: 55_000,
      env: { ...process.env, HOME: home, TMPDIR: home, MASTER_BOARD_DATA_DIR: join(home, 'data'), PYTHONDONTWRITEBYTECODE: '1' },
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stderr, /Ran \d+ tests/);
    t.diagnostic(result.stderr.match(/Ran \d+ tests/)![0]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('memory pack definition uses the existing workflow registry contract', async () => {
  const result = await readRegistry(resolve('templates/memory/workflows'));
  assert.deepEqual(result.errors, []);
  assert.equal(result.workflows.length, 1);
  assert.equal(result.workflows[0].steps[0].source?.id, 'local.memory-pack.consolidate');
});

test('shipped memory data contains placeholders and the pack leak scan passes', () => {
  assert.deepEqual(scanMemoryPack(resolve('templates/memory')), []);
});

test('pack leak scan rejects excluded feature paths and references', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'memory-pack-leaks-')));
  try {
    const cases = [
      { path: 'agora', directory: true },
      { path: 'bin/agora', text: '' },
      { path: 'bin/codex-reply.py', text: '' },
      { path: 'README.md', text: 'AGORA' },
      { path: 'bin/prompt.md', text: 'agora' },
      { path: 'config.json', text: '{"feature":"agora"}' },
    ];
    for (const [index, entry] of cases.entries()) {
      const pack = join(home, String(index));
      cpSync(resolve('templates/memory'), pack, { recursive: true });
      const path = join(pack, entry.path);
      if (entry.directory) mkdirSync(path);
      else writeFileSync(path, entry.text!);
      assert.ok(scanMemoryPack(pack).some(finding => finding.path === entry.path), entry.path);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('pack leak scan rejects seeded notes, captures and index facts', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'memory-pack-data-')));
  try {
    for (const [index, relative] of ['notes/sample.md', 'inbox/sample.md', 'MEMORY.md'].entries()) {
      const pack = join(home, String(index));
      cpSync(resolve('templates/memory'), pack, { recursive: true });
      writeFileSync(join(pack, relative), 'A synthetic populated memory record.\n');
      assert.ok(scanMemoryPack(pack).some(finding => finding.path === relative && finding.reason === 'populated memory data'));
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
