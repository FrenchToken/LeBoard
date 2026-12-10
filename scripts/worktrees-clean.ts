import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';

/*
 * #511: the clean-up rule for old worktrees. Dry run by default; `--apply` removes; `--json` prints the rows.
 * node --import tsx scripts/worktrees-clean.ts [--apply] [--json] [--repo <path>]
 * It reads the repository of the current folder (or --repo). It calls `gh pr list` once, never one call per worktree.
 * A worktree goes only when ALL hold: it is under `.worktrees/` or `.claude/worktrees/` of the main checkout, it is not
 * locked, it has a branch, every pull request of that branch is MERGED or CLOSED (and one exists), `git status` is empty,
 * and its last activity is older than 2 hours. `git worktree remove` runs without --force.
 * It also deletes ignored files without a word (for example `output/`): the dry run names them and shows their size.
 * It removes a worktree only when the branch tip equals the head commit of the latest pull request of that branch.
 * An ignored `.env` file keeps the worktree. A missing folder is reported, never pruned. Pull requests from forks are ignored.
 * `--repo` changes only the local path; the pull requests always come from `example/regie-private`.
 */
export const MIN_IDLE_MS = 2 * 60 * 60 * 1000;
export const GH_REPO = 'example/regie-private';

export type Pr = { number: number; state: 'OPEN' | 'MERGED' | 'CLOSED' | string; headRefName: string; headRefOid?: string; isCrossRepository?: boolean };
export type Worktree = {
  path: string; realPath: string; branch: string | null; locked: boolean; isMain: boolean; prunable: boolean;
  /** Real paths of the folders a worktree may be removed from. */
  roots: string[];
  changed: number; untracked: number;
  /** Commit the branch points at now; null when unknown. */
  tip: string | null;
  /** Ignored top-level entries other than node_modules and dist, with their size. */
  ignoredEntries: { name: string; kb: number }[];
  /** Epoch ms of the last activity; null when unknown. */
  lastActivityMs: number | null;
  ignoredKb: number;
  missing: boolean;
};
export type Decision = { action: 'remove' | 'keep'; reason?: string; pr?: { number: number; state: string }; deleteBranch: boolean };

const inside = (path: string, root: string) => { const rel = relative(root, path); return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel); };

/** The pull request that decides: the highest number among those with this head branch. */
export function latestPr(branch: string, prs: Pr[]): { latest: Pr | null; all: Pr[] } {
  const all = prs.filter(pr => pr.headRefName === branch && !pr.isCrossRepository).sort((a, b) => b.number - a.number);
  return { latest: all[0] ?? null, all };
}

/** Pure: no git, no gh, no clock. */
export function decide(wt: Worktree, prs: Pr[], now: number): Decision {
  const keep = (reason: string, pr?: Pr | null): Decision => ({ action: 'keep', reason, pr: pr ? { number: pr.number, state: pr.state } : undefined, deleteBranch: false });
  if (wt.isMain) return keep('main checkout');
  if (wt.missing) return keep('folder missing');
  if (!wt.roots.some(root => inside(wt.realPath, root))) return keep('outside .worktrees/ and .claude/worktrees/');
  if (wt.locked) return keep('locked');
  if (!wt.branch) return keep('no branch (detached)');
  const { latest, all } = latestPr(wt.branch, prs);
  if (!latest) return keep('no pull request for the branch');
  if (all.some(pr => pr.state === 'OPEN')) return keep(`pull request #${all.find(pr => pr.state === 'OPEN')!.number} is open`, all.find(pr => pr.state === 'OPEN'));
  if (!all.every(pr => pr.state === 'MERGED' || pr.state === 'CLOSED')) return keep(`pull request state ${latest.state}`, latest);
  if (!latest.headRefOid || wt.tip !== latest.headRefOid) return keep('commits after the pull request', latest);
  if (wt.ignoredEntries.some(e => /^\.env(\..*)?$/.test(e.name.replace(/\/$/, '').split('/').pop()!))) return keep('holds a .env file', latest);
  if (wt.changed + wt.untracked > 0) return keep(`not clean (${wt.changed} changed, ${wt.untracked} untracked)`, latest);
  if (wt.lastActivityMs === null) return keep('last activity unknown', latest);
  if (now - wt.lastActivityMs <= MIN_IDLE_MS) return keep('active in the last 2 hours', latest);
  return { action: 'remove', pr: { number: latest.number, state: latest.state }, deleteBranch: latest.state === 'MERGED' };
}

const git = (cwd: string, args: string[], extra: string[] = []) =>
  execFileSync('git', [...extra, ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

export function parsePorcelain(text: string) {
  return text.split('\n\n').map(block => block.trim()).filter(Boolean).map(block => {
    const row = { path: '', branch: null as string | null, locked: false, prunable: false, bare: false };
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) row.path = line.slice(9);
      else if (line.startsWith('branch ')) row.branch = line.slice(7).replace(/^refs\/heads\//, '');
      else if (line === 'locked' || line.startsWith('locked ')) row.locked = true;
      else if (line === 'prunable' || line.startsWith('prunable ')) row.prunable = true;
      else if (line === 'bare') row.bare = true;
    }
    return row;
  });
}

const real = (path: string) => { try { return realpathSync(path); } catch { return resolve(path); } };
const mtime = (path: string) => { try { return statSync(path).mtimeMs; } catch { return null; } };

/** Ignored files and folders other than node_modules/ and dist/, with their size in KB (du -sk). */
function ignoredEntries(path: string): { name: string; kb: number }[] {
  let list = '';
  try { list = git(path, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'], ['--no-optional-locks']); } catch { return []; }
  const out: { name: string; kb: number }[] = [];
  for (const entry of list.split('\n').filter(Boolean)) {
    if (/(^|\/)(node_modules|dist)\/?$/.test(entry)) continue;
    let kb = 0;
    try { kb = Number(execFileSync('du', ['-sk', join(path, entry)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\t')[0]) || 0; } catch { /* gone */ }
    out.push({ name: entry, kb });
  }
  return out;
}
const duKb = (path: string) => { try { return Number(execFileSync('du', ['-sk', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\t')[0]) || 0; } catch { return 0; } };

export type Row = { path: string; shortPath: string; branch: string | null; pr: { number: number; state: string } | null; changed: number; untracked: number; lastActivityMs: number | null; ignoredKb: number; ignoredNames: string; sizeKb: number; action: string; reason: string | null; deleteBranch: boolean; result?: string };

export function fetchPrs(): Pr[] {
  const out = execFileSync('gh', ['pr', 'list', '-R', GH_REPO, '--state', 'all', '--limit', '1000', '--json', 'number,state,headRefName,headRefOid,isCrossRepository,mergedAt,closedAt'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(out) as Pr[];
}

export function collect(repo: string, prs: Pr[], now: number): { rows: Row[]; main: string } {
  const common = real(resolve(repo, git(repo, ['rev-parse', '--git-common-dir']).trim()));
  const main = dirname(common);
  const roots = [join(main, '.worktrees'), join(main, '.claude', 'worktrees')].filter(existsSync).map(real);
  const rows: Row[] = [];
  for (const entry of parsePorcelain(git(main, ['worktree', 'list', '--porcelain']))) {
    const realPath = real(entry.path);
    const isMain = realPath === real(main);
    const gone = entry.prunable || !existsSync(entry.path);
    let changed = 0, untracked = 0, last: number | null = null, entries: { name: string; kb: number }[] = [], tip: string | null = null;
    // Outside the managed folders the worktree is kept whatever its state: no status, no scan (some are huge).
    if (!gone && !isMain && !entry.bare && roots.some(root => inside(real(entry.path), root))) {
      try {
        for (const line of git(entry.path, ['status', '--porcelain'], ['--no-optional-locks']).split('\n').filter(Boolean)) line.startsWith('??') ? untracked++ : changed++;
      } catch { changed = 1; }
      const times: number[] = [];
      try { times.push(Number(git(entry.path, ['log', '-1', '--format=%ct']).trim()) * 1000); } catch { /* no commit */ }
      try { const admin = git(entry.path, ['rev-parse', '--absolute-git-dir']).trim(); for (const name of ['index', 'HEAD']) { const t = mtime(join(admin, name)); if (t) times.push(t); } } catch { /* unknown */ }
      last = times.filter(Number.isFinite).length ? Math.max(...times.filter(Number.isFinite)) : null;
      entries = ignoredEntries(entry.path);
      if (entry.branch) try { tip = git(entry.path, ['rev-parse', `refs/heads/${entry.branch}`]).trim(); } catch { /* unknown */ }
    }
    const wt: Worktree = { path: entry.path, realPath, branch: entry.branch, locked: entry.locked, isMain, prunable: gone, roots, changed, untracked, lastActivityMs: last, ignoredKb: entries.reduce((n, e) => n + e.kb, 0), ignoredEntries: entries, tip, missing: gone };
    const d = decide(wt, prs, now);
    rows.push({ path: entry.path, shortPath: entry.path.startsWith(main) ? entry.path.slice(main.length + 1) || '.' : entry.path.replace(process.env.HOME ?? '\0', '~'), branch: entry.branch, pr: d.pr ?? null, changed, untracked, lastActivityMs: last, ignoredKb: wt.ignoredKb, ignoredNames: entries.map(e => `${e.name} ${size(e.kb)}`).join(', '), sizeKb: 0, action: d.action, reason: d.reason ?? null, deleteBranch: d.deleteBranch });
  }
  for (const row of rows) if (row.action === 'remove') row.sizeKb = duKb(row.path);
  return { rows, main };
}

/** Removes every row marked `remove`. Git refusing keeps the worktree. Never --force. */
export function apply(rows: Row[], main: string) {
  for (const row of rows.filter(r => r.action === 'remove')) {
    try { git(main, ['worktree', 'remove', row.path]); row.result = 'removed'; }
    catch (error) { const e = error as { stderr?: string; message: string }; row.action = 'keep'; row.reason = `git refused: ${(e.stderr || e.message).trim().split('\n')[0]}`; row.deleteBranch = false; continue; }
    if (row.deleteBranch && row.branch) {
      try { git(main, ['branch', '-D', row.branch]); row.result = 'removed, branch deleted'; }
      catch (error) { const e = error as { stderr?: string; message: string }; row.result = `removed, branch kept: ${(e.stderr || e.message).trim().split('\n')[0]}`; }
    }
  }
}

export const age = (ms: number | null, now: number) => {
  if (ms === null) return '?';
  const m = Math.max(0, Math.round((now - ms) / 60000));
  return m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
};
const size = (kb: number) => kb >= 1048576 ? `${(kb / 1048576).toFixed(1)} GB` : kb >= 1024 ? `${Math.round(kb / 1024)} MB` : `${kb} KB`;

export function render(rows: Row[], now: number, applied: boolean): string {
  const lines = rows.map(r => [
    r.shortPath, r.branch ?? '(detached)', r.pr ? `#${r.pr.number} ${r.pr.state}` : '-',
    r.changed + r.untracked === 0 ? 'clean' : `${r.changed} changed, ${r.untracked} untracked`,
    age(r.lastActivityMs, now), r.ignoredNames || '-',
    r.action === 'remove' ? (applied ? (r.result ?? 'removed') : `remove${r.deleteBranch ? ' (+ branch)' : ''}`) : `keep: ${r.reason}`,
  ].join(' | '));
  const removed = rows.filter(r => r.action === 'remove');
  const reasons = new Map<string, number>();
  for (const r of rows) if (r.action === 'keep') { const key = (r.reason ?? '').replace(/#\d+/g, '#N').replace(/\(\d+ changed, \d+ untracked\)/, ''); reasons.set(key, (reasons.get(key) ?? 0) + 1); }
  const free = removed.reduce((sum, r) => sum + r.sizeKb, 0);
  const ignoredGone = removed.reduce((sum, r) => sum + r.ignoredKb, 0);
  return [
    'path | branch | PR | status | last activity | ignored entries (not node_modules, dist) | action', ...lines, '',
    `${applied ? 'Removed' : 'To remove'}: ${removed.length} of ${rows.length}. Disk space to free: ${size(free)} (of which ignored files: ${size(ignoredGone)}).`,
    'Kept:', ...[...reasons].sort((a, b) => b[1] - a[1]).map(([reason, count]) => `  ${count} x ${reason}`),
  ].join('\n');
}

export function run(opts: { repo: string; apply: boolean; prs: Pr[]; now: number }) {
  const { rows, main } = collect(opts.repo, opts.prs, opts.now);
  if (opts.apply) apply(rows, main);
  return { rows, main };
}

if (process.argv[1] && import.meta.url === new URL(`file://${realpathSync(process.argv[1])}`).href) {
  const args = process.argv.slice(2);
  if (args.includes('--help')) { console.log('Usage: worktrees-clean.ts [--apply] [--json] [--repo <path>]\n--repo changes only the local path; pull requests always come from ' + GH_REPO + ' (forks ignored).'); process.exit(0); }
  const repoAt = args.indexOf('--repo');
  const doApply = args.includes('--apply');
  const now = Date.now();
  try {
    const { rows } = run({ repo: repoAt >= 0 ? args[repoAt + 1] : process.cwd(), apply: doApply, prs: fetchPrs(), now });
    console.log(args.includes('--json') ? JSON.stringify(rows, null, 2) : render(rows, now, doApply) + (doApply ? '' : '\nDry run. Nothing removed. Add --apply to remove the rows marked remove.'));
  } catch (error) { console.error(`WORKTREES_CLEAN_FAILED: ${error instanceof Error ? error.message : String(error)}`); process.exit(1); }
}
