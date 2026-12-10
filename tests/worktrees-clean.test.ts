import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, run, type Pr, type Worktree } from '../scripts/worktrees-clean';

/* #511: the clean-up rule. `decide` is pure; the integration test runs in a temp repository with an injected PR list. */
const NOW = Date.parse('2026-11-20T12:00:00Z');
const base: Worktree = {
  path: '/r/.worktrees/a', realPath: '/r/.worktrees/a', branch: 'a', locked: false, isMain: false, prunable: false,
  roots: ['/r/.worktrees', '/r/.claude/worktrees'], changed: 0, untracked: 0, tip: 'T1', ignoredEntries: [], missing: false, lastActivityMs: NOW - 3 * 3600_000, ignoredKb: 0,
};
const pr = (number: number, state: string, headRefName = 'a', headRefOid = 'T1'): Pr => ({ number, state, headRefName, headRefOid });
const d = (patch: Partial<Worktree>, prs: Pr[]) => decide({ ...base, ...patch }, prs, NOW);

test('decide: an open pull request keeps the worktree', () => {
  const r = d({}, [pr(1, 'CLOSED'), pr(2, 'OPEN')]);
  assert.equal(r.action, 'keep'); assert.match(r.reason!, /open/);
});
test('decide: no pull request, a dirty tree, a recent one, a lock, a detached head keep it', () => {
  assert.match(d({}, []).reason!, /no pull request/);
  assert.match(d({ changed: 1 }, [pr(1, 'MERGED')]).reason!, /not clean/);
  assert.match(d({ untracked: 1 }, [pr(1, 'MERGED')]).reason!, /not clean/);
  assert.match(d({ lastActivityMs: NOW - 3600_000 }, [pr(1, 'MERGED')]).reason!, /2 hours/);
  assert.match(d({ locked: true }, [pr(1, 'MERGED')]).reason!, /locked/);
  assert.match(d({ branch: null }, [pr(1, 'MERGED')]).reason!, /no branch/);
  assert.match(d({ isMain: true }, [pr(1, 'MERGED')]).reason!, /main/);
});
test('decide: commits after the pull request keep it, merged or closed; a fork PR does not count', () => {
  for (const state of ['MERGED', 'CLOSED']) { const r = d({ tip: 'T2' }, [pr(1, state)]); assert.equal(r.action, 'keep'); assert.equal(r.reason, 'commits after the pull request'); }
  assert.equal(d({ tip: null }, [pr(1, 'MERGED')]).action, 'keep');
  assert.match(d({}, [{ ...pr(1, 'MERGED'), isCrossRepository: true }]).reason!, /no pull request/);
});
test('decide: an ignored .env file or a missing folder keeps it', () => {
  assert.equal(d({ ignoredEntries: [{ name: 'output/', kb: 5 }] }, [pr(1, 'MERGED')]).action, 'remove');
  for (const name of ['.env', '.env.local', 'server/.env']) assert.equal(d({ ignoredEntries: [{ name, kb: 1 }] }, [pr(1, 'MERGED')]).reason, 'holds a .env file');
  assert.equal(d({ missing: true }, [pr(1, 'MERGED')]).reason, 'folder missing');
});
test('decide: a worktree outside .worktrees and .claude/worktrees is kept', () => {
  const r = d({ realPath: '/elsewhere/a', path: '/elsewhere/a' }, [pr(1, 'MERGED')]);
  assert.equal(r.action, 'keep'); assert.match(r.reason!, /outside/);
  assert.equal(d({ realPath: '/r/.claude/worktrees/a' }, [pr(1, 'MERGED')]).action, 'remove');
});
test('decide: merged, clean, old removes it and its branch; closed removes it and keeps the branch', () => {
  assert.deepEqual(d({}, [pr(1, 'MERGED')]), { action: 'remove', pr: { number: 1, state: 'MERGED' }, deleteBranch: true });
  assert.deepEqual(d({}, [pr(1, 'CLOSED')]), { action: 'remove', pr: { number: 1, state: 'CLOSED' }, deleteBranch: false });
  assert.equal(d({}, [pr(1, 'MERGED', 'other')]).action, 'keep');
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

test('--apply removes the merged clean worktree only, and deletes only its branch', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wt-clean-')));
  try {
    const repo = join(root, 'repo'); mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main'); writeFileSync(join(repo, 'f'), '1'); writeFileSync(join(repo, '.gitignore'), '.env\noutput/\n'); git(repo, 'add', 'f', '.gitignore'); git(repo, 'commit', '-q', '-m', 'one');
    git(repo, 'worktree', 'add', '-q', '.worktrees/merged', '-b', 'merged');
    git(repo, 'worktree', 'add', '-q', '.worktrees/dirty', '-b', 'dirty');
    git(repo, 'worktree', 'add', '-q', '.worktrees/closed', '-b', 'closed');
    git(repo, 'worktree', 'add', '-q', join(root, 'outside'), '-b', 'outside');
    git(repo, 'worktree', 'add', '-q', '.worktrees/after', '-b', 'after');
    git(repo, 'worktree', 'add', '-q', '.worktrees/envfile', '-b', 'envfile');
    writeFileSync(join(repo, '.worktrees/dirty/new.txt'), 'x');
    writeFileSync(join(repo, '.worktrees/envfile/.env'), 'SECRET=1');
    mkdirSync(join(repo, '.worktrees/merged/output')); writeFileSync(join(repo, '.worktrees/merged/output/shot.png'), 'png');
    const tip = (b: string) => git(repo, 'rev-parse', `refs/heads/${b}`).trim();
    const heads = Object.fromEntries(['merged', 'dirty', 'closed', 'outside', 'after', 'envfile'].map(b => [b, tip(b)]));
    writeFileSync(join(repo, '.worktrees/after/g'), '2'); git(join(repo, '.worktrees/after'), 'add', 'g'); git(join(repo, '.worktrees/after'), 'commit', '-q', '-m', 'later');
    const prs = ['merged', 'dirty', 'outside', 'after', 'envfile'].map((b, i) => pr(i + 1, 'MERGED', b, heads[b])).concat(pr(9, 'CLOSED', 'closed', heads.closed));
    const result = run({ repo, apply: true, prs, now: Date.now() + 3 * 3600_000 });
    const action = (b: string) => result.rows.find(r => r.branch === b)!.action;
    assert.equal(action('merged'), 'remove'); assert.equal(action('closed'), 'remove');
    assert.equal(action('dirty'), 'keep'); assert.equal(action('outside'), 'keep');
    assert.equal(action('after'), 'keep'); assert.equal(action('envfile'), 'keep');
    assert.equal(result.rows.find(r => r.branch === 'after')!.reason, 'commits after the pull request');
    assert.equal(result.rows.find(r => r.branch === 'envfile')!.reason, 'holds a .env file');
    assert.match(result.rows.find(r => r.branch === 'merged')!.ignoredNames, /^output\/ /);
    assert.equal(existsSync(join(repo, '.worktrees/after')), true);
    assert.equal(existsSync(join(repo, '.worktrees/merged')), false);
    assert.equal(existsSync(join(repo, '.worktrees/closed')), false);
    assert.equal(existsSync(join(repo, '.worktrees/dirty/new.txt')), true);
    assert.equal(existsSync(join(root, 'outside')), true);
    const branches = git(repo, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean).sort();
    assert.deepEqual(branches, ['after', 'closed', 'dirty', 'envfile', 'main', 'outside']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a dry run removes nothing', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wt-clean-')));
  try {
    const repo = join(root, 'repo'); mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main'); writeFileSync(join(repo, 'f'), '1'); git(repo, 'add', 'f'); git(repo, 'commit', '-q', '-m', 'one');
    git(repo, 'worktree', 'add', '-q', '.worktrees/m', '-b', 'm');
    const result = run({ repo, apply: false, prs: [pr(1, 'MERGED', 'm', git(repo, 'rev-parse', 'refs/heads/m').trim())], now: Date.now() + 3 * 3600_000 });
    assert.equal(result.rows.find(r => r.branch === 'm')!.action, 'remove');
    assert.equal(existsSync(join(repo, '.worktrees/m')), true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
