/*
 * What must never run under the chat bench. The bench measures a synthetic chat: no model, no job, no real home.
 * A process that matches, and is new and under the bench, fails the round at once.
 */

const FORBIDDEN = /(?:^|[\s/])(?:codex|claude)[-\w.]*(?=\s|$)|(?:^|[\s/])(?:newsroom|work-brief)(?:\.[cm]?[jt]s)?(?=\s|$)|claude-agent-sdk\/|@openai\/codex/;

/** A test file named after an engine (`tests/codex-activity.test.ts`) is not that engine. */
export const isForbiddenCommand = (command: string) => FORBIDDEN.test(command.replace(/\S+\.test\.[cm]?[jt]s(?=\s|$)/g, ''));

export interface ProcessRow { pid: number; ppid: number; pgid: number; command: string }

export function parseProcessList(text: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split('\n')) {
    const found = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (found) rows.push({ pid: Number(found[1]), ppid: Number(found[2]), pgid: Number(found[3]), command: found[4] });
  }
  return rows;
}

/** Under the bench: a descendant of its root, in its process group, or naming its temporary home. */
export function underBench(row: ProcessRow, rows: ProcessRow[], root: number, home: string): boolean {
  if (row.pid === root || row.pgid === root || row.command.includes(home)) return true;
  const parents = new Map(rows.map(item => [item.pid, item.ppid]));
  const seen = new Set<number>();
  for (let at = row.ppid; at > 1 && !seen.has(at); at = parents.get(at) ?? 0) {
    if (at === root) return true;
    seen.add(at);
  }
  return false;
}

/** The new forbidden processes under the bench. `before`: the process IDs seen before the bench started. */
export function findViolations(rows: ProcessRow[], before: ReadonlySet<number>, root: number, home: string): ProcessRow[] {
  return rows.filter(row => !before.has(row.pid) && isForbiddenCommand(row.command) && underBench(row, rows, root, home));
}
