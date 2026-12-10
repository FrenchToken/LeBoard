import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { DiscoveredJob, GraphRun } from '../shared/workflow-graph';
import { safeWorkflowText } from './workflow-safe';

/**
 * Claude scheduled tasks (#352), read-only. Three places, each bounded:
 * - `~/.claude/scheduled-tasks/<id>/SKILL.md` defines a task. Only its existence is read, never its prompt.
 * - Claude's task registry (`claude-code-sessions/<account>/<org>/scheduled-tasks.json`) gives the schedule, the on/off
 *   switch and the last start time.
 * - Each run is a Claude session record with `scheduledTaskId`. Its post-turn summary gives the outcome in a short line.
 * `outputs/` in the task folder is the fallback evidence when Claude's records cannot be read.
 */
export const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SESSION_FILE = /^local_[a-f0-9-]{36}\.json$/i;
const MAX_FOLDERS = 20, MAX_SESSIONS = 2000, MAX_TASKS = 200, MAX_ENTRIES = 500, MAX_BYTES = 2 * 1024 * 1024;
/** A run with no finish and no summary counts as running for this long; after that its result is unrecorded. */
export const CLAUDE_TASK_RUNNING_MS = 3 * 3_600_000;

export interface ClaudeTaskEntry {id:string;displayName:string|null;enabled:boolean;cron:string|null;lastRunAt:string|null}
/** One run, from its session record. `category` is Claude's own word (`completed`, `blocked`, `review_ready`). */
export interface ClaudeTaskRun {taskId:string;sessionId:string;startedAt:string;finishedAt:string|null;category:string|null;detail:string|null;needs:string|null;waitsForPerson:boolean}
export interface ClaudeTaskRecords {
  /** null: Claude's task registry is absent or unreadable on this Mac. */
  registry:Map<string,ClaudeTaskEntry>|null;
  runs:Map<string,ClaudeTaskRun[]>;
  /** False when a session record could not be read or a bound was reached. */
  complete:boolean;
}
/** What a `withinHours` check reads: the newest successful run, else (no run records at all) the newest output. */
export interface ClaudeTaskEvidence {okAt:string|null;outputsAt:string|null;records:boolean}

const iso = (v:unknown):string|null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null;
};
const text = (v:unknown, max = 200) => typeof v === 'string' && v.trim() ? safeWorkflowText(v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim(), max).markdown : null;

/** Bounded JSON read: no symlink, a regular file, at most 2 MiB. `needle` skips files that cannot hold a task run. */
async function readJson(path:string, needle?:string):Promise<unknown>{
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > MAX_BYTES) throw Error('CLAUDE_TASK_RECORD_SIZE');
    const raw = await handle.readFile('utf8');
    return needle && !raw.includes(needle) ? null : JSON.parse(raw);
  } finally { await handle.close(); }
}
const dirs = async (path:string) => (await readdir(path, { withFileTypes: true })).filter(e => e.isDirectory() && UUID.test(e.name)).map(e => e.name);

/** Reads Claude's records. Session rows are cached by file size and time: most files never change. */
export class ClaudeTaskReader {
  private cache = new Map<string, {mtimeMs:number;size:number;run:ClaudeTaskRun|null}>();
  constructor(readonly home:string){}
  get root(){return join(this.home, 'Library/Application Support/Claude/claude-code-sessions');}
  async records():Promise<ClaudeTaskRecords>{
    let complete = true, registry:Map<string,ClaudeTaskEntry>|null = null;
    const runs = new Map<string,ClaudeTaskRun[]>(), seen = new Map<string,{mtimeMs:number;size:number;run:ClaudeTaskRun|null}>();
    let accounts:string[] = [];
    try { accounts = await dirs(this.root); } catch { return {registry:null, runs, complete:false}; }
    if (accounts.length > MAX_FOLDERS) complete = false;
    for (const account of accounts.slice(0, MAX_FOLDERS)) {
      let orgs:string[] = [];
      try { orgs = await dirs(join(this.root, account)); } catch { complete = false; continue; }
      if (orgs.length > MAX_FOLDERS) complete = false;
      for (const org of orgs.slice(0, MAX_FOLDERS)) {
        const folder = join(this.root, account, org);
        try {
          const data = await readJson(join(folder, 'scheduled-tasks.json')) as {scheduledTasks?:unknown};
          registry ??= new Map();
          for (const raw of Array.isArray(data?.scheduledTasks) ? data.scheduledTasks.slice(0, MAX_TASKS) : []) {
            const t = raw as Record<string, unknown>;
            if (typeof t?.id !== 'string' || !TASK_ID.test(t.id)) continue;
            const entry:ClaudeTaskEntry = {id:t.id, displayName:text(t.displayName, 120), enabled:t.enabled !== false,
              cron:typeof t.cronExpression === 'string' ? t.cronExpression.slice(0, 120) : null, lastRunAt:iso(t.lastRunAt)};
            // Two account folders can list one task: the one that ran last is the live one.
            const prior = registry.get(t.id);
            if (!prior || (entry.lastRunAt ?? '') > (prior.lastRunAt ?? '')) registry.set(t.id, entry);
          }
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') complete = false; }
        let files:string[] = [];
        try { files = (await readdir(folder, { withFileTypes: true })).filter(e => e.isFile() && SESSION_FILE.test(e.name)).map(e => e.name); } catch { complete = false; continue; }
        if (files.length > MAX_SESSIONS) complete = false;
        const batch = files.slice(0, MAX_SESSIONS);
        for (let at = 0; at < batch.length; at += 16) {
          await Promise.all(batch.slice(at, at + 16).map(async name => {
            const path = join(folder, name);
            try {
              const st = await lstat(path), cached = this.cache.get(path);
              const value = cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size ? cached
                : {mtimeMs:st.mtimeMs, size:st.size, run:sessionRun(await readJson(path, '"scheduledTaskId"'), name)};
              seen.set(path, value);
              if (value.run) {
                // Account folders can hold migrated copies of one session: keep the copy with the latest turn.
                const list = runs.get(value.run.taskId) ?? [], copy = list.findIndex(r => r.sessionId === value.run!.sessionId);
                if (copy < 0) list.push(value.run);
                else if ((value.run.finishedAt ?? '') > (list[copy].finishedAt ?? '')) list[copy] = value.run;
                runs.set(value.run.taskId, list);
              }
            } catch { complete = false; }
          }));
        }
      }
    }
    this.cache = seen;
    for (const list of runs.values()) list.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return {registry, runs, complete};
  }
}
/** One session record as a task run: only its task, times and the post-turn summary line. Never prompts or messages. */
export function sessionRun(data:unknown, fileName:string):ClaudeTaskRun|null{
  const d = data as Record<string, unknown> | null;
  if (!d || typeof d.scheduledTaskId !== 'string' || !TASK_ID.test(d.scheduledTaskId) || d.sessionId + '.json' !== fileName) return null;
  const startedAt = iso(d.createdAt);if (!startedAt) return null;
  const finished = iso(d.lastTurnEdgeAt), summary = d.postTurnSummary as Record<string, unknown> | null | undefined;
  return {taskId:d.scheduledTaskId, sessionId:String(d.sessionId), startedAt, finishedAt:finished && finished >= startedAt ? finished : null,
    category:typeof summary?.status_category === 'string' ? summary.status_category.slice(0, 40) : null,
    detail:text(summary?.status_detail), needs:text(summary?.needs_action), waitsForPerson:Boolean(d.interruptedAwaitingPerson)};
}

/** A run in the graph's words. Claude's `completed` and `review_ready` are a finished run; `blocked` stopped short. */
export function claudeRunResult(run:ClaudeTaskRun, now:Date):GraphRun['result']{
  if (run.waitsForPerson) return 'waiting';
  const c = run.category?.toLowerCase() ?? null;
  if (c === 'completed' || c === 'review_ready') return 'ok';
  if (c === 'blocked' || (c && /fail|error/.test(c))) return 'failed';
  if (!c && !run.finishedAt && now.getTime() - Date.parse(run.startedAt) < CLAUDE_TASK_RUNNING_MS) return 'running';
  return 'unrecorded';
}

/** Newest entry time in `outputs/`, one level into dated folders. Links are never followed; dot files do not count. */
export async function outputsFreshness(folder:string):Promise<string|null>{
  let newest = 0;
  const scan = async (path:string, depth:number) => {
    let entries;try { entries = await readdir(path, { withFileTypes: true }); } catch { return; }
    for (const e of entries.slice(0, MAX_ENTRIES)) {
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      try { const st = await lstat(join(path, e.name)); if (st.mtimeMs > newest) newest = st.mtimeMs; } catch { continue; }
      if (e.isDirectory() && depth < 1) await scan(join(path, e.name), depth + 1);
    }
  };
  await scan(join(folder, 'outputs'), 0);
  return newest ? new Date(newest).toISOString() : null;
}

const pad = (n:string|number) => String(n).padStart(2, '0');
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** A five-field cron line in plain English, in the Mac's time; null when there is none. */
export function cronText(expr:string|null|undefined):string|null{
  if (!expr) return null;
  const f = expr.trim().split(/\s+/);if (f.length !== 5) return 'Custom schedule';
  const [m, h, dom, mon, dow] = f, every = (v:string) => v.match(/^\*\/(\d+)$/)?.[1];
  if (dom !== '*' || mon !== '*') return 'Custom schedule';
  if (h === '*' && dow === '*') return m === '*' ? 'Every minute' : every(m) ? `Every ${every(m)} minutes` : /^\d+$/.test(m) ? 'Every hour' : 'Custom schedule';
  if (/^\d+$/.test(m) && every(h) && dow === '*') return `Every ${every(h)} hours`;
  if (!/^\d+$/.test(m) || !/^\d+(,\d+)*$/.test(h)) return 'Custom schedule';
  const at = ' at ' + h.split(',').map(x => pad(x) + ':' + pad(m)).join(', ');
  if (dow === '*') return 'Every day' + at;
  const days = new Set<number>();
  for (const part of dow.split(',')) {
    const r = part.match(/^(\d)(?:-(\d))?$/);if (!r) return 'Custom schedule';
    for (let d = Number(r[1]); d <= Number(r[2] ?? r[1]); d++) days.add(d % 7);
  }
  return days.size === 7 ? 'Every day' + at : 'Every ' + [...days].sort().map(d => DOW[d]).join(', ') + at;
}

const words = (run:ClaudeTaskRun) => [run.detail, run.needs ? 'It needs: ' + run.needs : null].filter(Boolean).join(' ');
/** The job of one task folder: status, reason and runs. `isPrivate` hides private words from the reason. */
export function claudeTaskJob(id:string, records:ClaudeTaskRecords, outputsAt:string|null, now:Date, isPrivate:(...t:(string|null)[])=>boolean)
  :{job:DiscoveredJob;evidence:ClaudeTaskEvidence}{
  const entry = records.registry?.get(id) ?? null, list = records.runs.get(id) ?? [];
  const runs:GraphRun[] = list.slice(0, 7).map(r => ({at:r.finishedAt ?? r.startedAt, startedAt:r.startedAt, result:claudeRunResult(r, now), document:false}));
  const latest = list[0] ?? null;
  // Claude recorded a start the Board cannot find a session for (deleted or not yet written).
  const unseen = entry?.lastRunAt && (!latest || Date.parse(entry.lastRunAt) - Date.parse(latest.startedAt) > 60_000) ? entry.lastRunAt : null;
  if (unseen) runs.unshift({at:unseen, startedAt:unseen, result:'unrecorded', document:false});
  const okAt = runs.find(r => r.result === 'ok')?.at ?? null;
  let status:DiscoveredJob['status'] = 'unknown', reason:string|null = null;
  const said = latest && !isPrivate(latest.detail, latest.needs) ? words(latest) : '';
  if (entry && !entry.enabled) { status = 'paused'; reason = 'Turned off in Claude.'; }
  else if (unseen) reason = `Claude started a run at ${unseen.slice(0, 16).replace('T', ' ')} UTC; its session record was not found.`;
  else if (latest) {
    const result = runs[0].result;
    if (result === 'ok') status = 'ok';
    else if (result === 'running') { status = 'ok'; reason = 'Running now.'; }
    else if (result === 'waiting') { status = 'waiting'; reason = 'The last run waits for a person in Claude.' + (said ? ' ' + said : ''); }
    else if (result === 'failed') { status = 'failed'; reason = (latest.category === 'blocked' ? 'The last run stopped before the end.' : 'The last run failed.') + (said ? ' ' + said : ''); }
    else reason = latest.category ? `The last run ended as “${safeWorkflowText(latest.category, 40).markdown}”, which the Board does not read as success or failure.` : 'The last run has no recorded outcome.';
  }
  else if (records.registry === null) reason = outputsAt ? `Claude's run records cannot be read on this Mac. Its outputs folder changed at ${outputsAt.slice(0, 16).replace('T', ' ')} UTC.` : "Claude's run records cannot be read on this Mac, and it has no outputs yet.";
  else if (!entry) reason = "Claude's task registry does not list it, so no schedule is known.";
  else reason = 'No run yet.';
  // Without run records, the newest output is the only trace of a run.
  if (records.registry === null && !list.length && outputsAt) runs.push({at:outputsAt, result:'unrecorded', document:true});
  const name = entry?.displayName && !isPrivate(entry.displayName) ? entry.displayName : id;
  return {
    job:{source:'claude-task', nativeId:id, name, schedule:cronText(entry?.cron), model:null, status, plainReason:reason,
      lastRunAt:[runs[0]?.at ?? null, entry?.lastRunAt ?? null].filter((t):t is string => !!t).sort().at(-1) ?? null, aliases:[], routineHref:null, runs},
    evidence:{okAt, outputsAt, records:records.registry !== null || list.length > 0},
  };
}
