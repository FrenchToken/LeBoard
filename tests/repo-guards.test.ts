import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fullSuiteRefusal } from '../scripts/full-suite-gate.mjs';
import { isLinkedWorktree } from '../scripts/worktree-guard.mjs';

test('#511 the full suite gate refuses without MB_FULL_SUITE=1, with the rule and the targeted command', () => {
  const lines = fullSuiteRefusal({})!;
  assert.equal(lines.length, 2);
  assert.match(lines[0], /never run the full suite/i);
  assert.match(lines[1], /node --import tsx --test tests\//);
  assert.ok(fullSuiteRefusal({ MB_FULL_SUITE: '0' }));
  assert.equal(fullSuiteRefusal({ MB_FULL_SUITE: '1' }), null);
});

test('#511 the gate script exits 1 without the variable and 0 with it', () => {
  const script = resolve('scripts/full-suite-gate.mjs');
  const env = { ...process.env }; delete env.MB_FULL_SUITE;
  const refused = spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr.trim().split('\n').length, 2);
  assert.equal(spawnSync(process.execPath, [script], { env: { ...env, MB_FULL_SUITE: '1' } }).status, 0);
});

test('#511 a linked worktree is told from a main checkout and from no repository', () => {
  assert.equal(isLinkedWorktree({ gitDir: '/r/.git/worktrees/x', commonDir: '/r/.git' }), true);
  assert.equal(isLinkedWorktree({ gitDir: '/r/.git', commonDir: '/r/.git' }), false);
  assert.equal(isLinkedWorktree({ gitDir: '/r/.git', commonDir: '/r/.git/' }), false);
  assert.equal(isLinkedWorktree({ gitDir: null, commonDir: null }), false);
});

test('#511 the pre-commit hook refuses a commit on main and lets another branch commit', () => {
  const repo = mkdtempSync(join(tmpdir(), 'pre-commit-'));
  const git = (...args: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { encoding: 'utf8' });
  try {
    git('init', '-q', '-b', 'main');
    mkdirSync(join(repo, 'hooks'));
    copyFileSync(resolve('.githooks/pre-commit'), join(repo, 'hooks/pre-commit'));
    git('config', 'core.hooksPath', join(repo, 'hooks'));
    spawnSync('chmod', ['+x', join(repo, 'hooks/pre-commit')]);
    writeFileSync(join(repo, 'a.txt'), 'a'); git('add', 'a.txt');
    const refused = git('commit', '-q', '-m', 'on main');
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /Never commit on main: work in a worktree/);
    git('checkout', '-q', '-b', 'feature');
    assert.equal(git('commit', '-q', '-m', 'on a branch').status, 0);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
