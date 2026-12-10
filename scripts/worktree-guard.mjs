import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

/** A linked git worktree has a git dir that differs from the common git dir. Pure: no process, no disk. */
export function isLinkedWorktree({ gitDir, commonDir }) {
  if (!gitDir || !commonDir) return false;
  return resolve(gitDir) !== resolve(commonDir);
}

export const WORKTREE_REFUSAL = 'Refused: this checkout is a linked git worktree; the coordinator installs from the main checkout (AGENTS.md, Invariants).';

/** Outside a git repository (or without git) the answer is false, so the script behaves as before. */
export function checkoutIsLinkedWorktree(root) {
  const run = flag => {
    const result = spawnSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', flag], { encoding: 'utf8' });
    return result.status === 0 ? result.stdout.trim() : null;
  };
  return isLinkedWorktree({ gitDir: run('--git-dir'), commonDir: run('--git-common-dir') });
}

/** Call first in an install script: prints one sentence and exits 1 in a linked worktree. */
export function refuseInLinkedWorktree(root) {
  if (!checkoutIsLinkedWorktree(root)) return;
  console.error(WORKTREE_REFUSAL);
  process.exit(1);
}
