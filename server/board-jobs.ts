import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AgentSession } from '../shared/contracts';
import { BOARD_JOB_TAGS, jobTag } from '../shared/work-areas';

/*
 * Where Board jobs run (#278). Every model run a Board job launches works in a folder under one of these roots of
 * the Board's data directory, built with `boardJobDirectory`. The session index tags a session in such a folder as a
 * background job, so it never shows as one of Owner's conversations. A Board-owned folder is proof, unlike a folder
 * name: `~/projects/reader-1` is a chat; `<data>/newsroom/runs/…/reader-1` is a news reader.
 * Main agents (Coach, Tutor) run in the learning folder, never under these roots.
 */
type Workflow = NonNullable<AgentSession['worker']>['workflow'];
export const BOARD_JOB_ROOTS = {
  'newsroom-runs': { path: ['newsroom', 'runs'], workflow: 'morning-news', role: 'News reader' },
  'newsroom-weekly': { path: ['newsroom', 'weekly'], workflow: 'morning-news', role: 'Weekly edition' },
  'work-brief-runs': { path: ['work-brief', 'runs'], workflow: 'work-recall', role: 'Recall stage' },
  'course-evening': { path: ['artifacts', 'evening'], workflow: 'course-consolidation', role: 'Course consolidation' },
  'personal-reader': { path: ['personal-reader'], workflow: 'reader', role: 'Reader' },
  mail: { path: ['mail', 'filter-empty'], workflow: 'mail-triage', role: 'Mail triage' },
  'wake-filter': { path: ['wake-filter'], workflow: 'wake-filter', role: 'Wake filter' },
  'workflow-repair': { path: ['workflow-repair'], workflow: 'workflow-repair', role: 'Repair worker' },
  'cold-reader': { path: ['cold-reader'], workflow: 'cold-reader', role: 'Cold reader' },
} as const satisfies Record<string, { path: readonly string[]; workflow: Workflow; role: string }>;
export type BoardJobRoot = keyof typeof BOARD_JOB_ROOTS;

/** The folder a Board job launches its model in. Every launcher builds its folder here, so the index can tag it. */
export function boardJobDirectory(dataDir: string, root: BoardJobRoot, ...rest: string[]): string {
  return join(dataDir, ...BOARD_JOB_ROOTS[root].path, ...rest);
}

/** The first-line tags a Board job writes ("[MASTER_BOARD_NEWSROOM]"): registered here, never any bracket text. */
const TAG_WORKFLOWS: Record<string, { workflow: Workflow; role: string }> = {
  [BOARD_JOB_TAGS.newsroom]: { workflow: 'morning-news', role: 'News reader' },
  [BOARD_JOB_TAGS.workBrief]: { workflow: 'work-recall', role: 'Recall stage' },
};

function inside(directory: string, root: string): string | null {
  const rel = relative(root, directory);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)) ? rel : null;
}

/**
 * The Board job a session belongs to, from its folder under a job root of `dataDirs` (the data directory, and its
 * real path when it differs), else from a registered first-line tag. Null for anything else.
 */
export function boardJobOf(session: Pick<AgentSession, 'directory' | 'title' | 'nativeTitle'>, dataDirs: readonly string[]): NonNullable<AgentSession['worker']> | null {
  const directory = session.directory && isAbsolute(session.directory) ? resolve(session.directory) : null;
  if (directory) for (const dataDir of dataDirs) {
    for (const job of Object.values(BOARD_JOB_ROOTS)) {
      const rel = inside(directory, resolve(dataDir, ...job.path));
      if (rel === null) continue;
      const coordinator = job.workflow === 'morning-news' && rel.split(sep).includes('coordinator');
      return { workflow: job.workflow, role: coordinator ? 'Coordinator' : job.role, observedAt: null, source: 'directory' };
    }
  }
  const tag = jobTag(session.title) ?? jobTag(session.nativeTitle);
  const known = tag ? TAG_WORKFLOWS[tag] : undefined;
  return known ? { ...known, observedAt: null, source: 'title' } : null;
}

/** Tags every Board job session without a receipt. A receipt (`worker` already set) is kept as it is. */
export function tagBoardJobs(sessions: AgentSession[], dataDirs: readonly string[]): AgentSession[] {
  return sessions.map(session => {
    if (session.worker) return session;
    const worker = boardJobOf(session, dataDirs);
    return worker ? { ...session, worker } : session;
  });
}
