/**
 * One graph of every workflow (agora 2026-10-29): discovered jobs give identity and status,
 * the registry (one JSON file per workflow) gives steps and the data they exchange.
 */
export type JobSource = 'board'|'codex'|'launchd'|'cloud'|'claude-task';
/** `missing`: the job ran but its expected result (a publication, a fresh file) is not observed. */
/** `scheduled`: its expected result is not due yet (before its time plus grace). */
export type GraphStatus = 'ok'|'failed'|'missing'|'paused'|'waiting'|'unknown'|'scheduled'|'not-built';

/** A scheduled job found in its own tool. Never carries prompts or program arguments. */
export interface DiscoveredJob {
  source:JobSource;nativeId:string;name:string;schedule:string|null;model:string|null;
  status:Exclude<GraphStatus,'not-built'|'missing'|'scheduled'>;lastRunAt:string|null;plainReason:string|null;
  /** Other native identities folded into this job (a Board routine and its Codex automation). */
  aliases:string[];
  /** Existing Routines page, when the Board already has one. */
  routineHref:string|null;
  /** Recent runs, newest first (at most 7), when the job records them. */
  runs?:GraphRun[];
  /** Where it runs, when a merge decided it (a Board routine started by a Claude scheduled task). */
  places?:WorkflowPlace[];
}
/**
 * One run in plain terms. `unrecorded`: a run was seen (a document, a note, a commit) but its result is not recorded.
 * `running`: running now, so no result yet (never a success). `waiting`: waiting to retry.
 */
export interface GraphRun {at:string|null;result:'ok'|'failed'|'partial'|'running'|'waiting'|'unrecorded';document:boolean;
  id?:string;startedAt?:string|null;jobKey?:string}
/** Where a workflow runs: a Board agent, a Codex cron job, a Mac (launchd) job, a claude.ai cloud routine, a Claude scheduled task. */
export type WorkflowPlace = 'board'|'codex'|'launchd'|'cloud'|'claude-task';
/** Plain definition of one piece of data, from the registry's `_data.json`. */
export interface DataDefinition {label:string;what:string;example:string|null;
  /** Read by every agent when it starts (the shared memory): shown on the map even with one workflow. */
  everyAgent?:boolean}

export type Expectation =
  | {kind:'log-line';path:string;pattern:string;withinHours:number;label?:string}
  | {kind:'file-fresh';path:string;withinHours:number;label?:string}
  | {kind:'git-published';repo:string;branch:string;label?:string};
/** A result the Board itself stores (an edition, a weekly review, the work recall). */
/**
 * A result the Board stores itself (an edition, a weekly review, the work recall).
 * `due`: Paris time it is expected by, "07:45" (daily) or "SU 18:00" (weekly);
 * the check counts only after due + `graceMinutes` (default 90). Before that the step is `scheduled`.
 */
export interface BoardExpectation {output:'news-edition'|'news-weekly'|'work-recall';due:string;graceMinutes?:number;label?:string}

export interface RegistryStep {
  id:string;title:string;
  /** `model:<name>`, `script:<name>` or `agent:<role>`. */
  actor:string;trigger:string;reads:string[];writes:string[];
  /**
   * The job behind the step. `claude-task` reads a Claude scheduled task (`~/.claude/scheduled-tasks/<id>/`);
   * its optional `withinHours` adds a check: a successful run within that many awake hours.
   */
  source?:{kind:JobSource;id:string;lastObservedAt?:string;withinHours?:number}|null;
  /** Declared state for a step that has no job: `not built` for a designed step. */
  status?:'not built'|null;
  /** One sentence; defaults to the workflow purpose. */
  does?:string;
  expects?:Expectation|Expectation[];
  /** Kept apart from `expects` so older Boards still read the file. */
  boardExpects?:BoardExpectation|BoardExpectation[];
}
export interface RegistryWorkflow {id:string;title:string;purpose:string;
  /** Explicit template setting, not an observation of a running job. */
  enabled?:boolean;
  /** What starts the workflow, in plain words. */
  trigger?:string;steps:RegistryStep[]}

export interface GraphStep {
  id:string;workflowId:string;title:string;does:string;actor:string;trigger:string;
  schedule:string|null;model:string|null;status:GraphStatus;lastRunAt:string|null;
  /** Plain words: why it is not ok, or what was checked. */
  reason:string|null;
  source:{kind:JobSource;nativeId:string}|null;routineHref:string|null;
  reads:string[];writes:string[];
  /** `scheduled`: not due yet. `waiting`: sleep left time for the result to arrive. Neither proves success. */
  checks:{label:string;met:boolean|null;detail:string;scheduled?:boolean;waiting?:boolean}[];
  /** When these output checks were executed, not when a cached graph was displayed. */
  checkedAt?:string;
  /** Runs of this exact job, even when another job supplies the workflow's run strip. */
  runs?:GraphRun[];
}
export interface GraphWorkflow {
  id:string;title:string;purpose:string;status:GraphStatus;described:boolean;
  /** Registry setting; absent for legacy definitions and discovered jobs. */
  enabled?:boolean;
  /** Registry trigger, else the schedule of its first scheduled step. */
  trigger:string|null;lastRunAt:string|null;
  /** The reason of its worst step, when it is not ok. */
  reason:string|null;
  /** Plain-words note: 'relations not described', 'coverage not verified'. */
  note:string|null;stepIds:string[];
  /** Recent runs, newest first (at most 7). Empty when no run was seen. */
  runs:GraphRun[];
  /** Where its steps run, main place first. */
  where:WorkflowPlace[];
  /** The Board routine behind it (detail, runs and settings), when there is one. */
  routineId:string|null;
  /** Open repair episode of the repair worker, when the workflow is broken. */
  repair?:{state:'retrying'|'diagnosing'|'with-manager'|'needs-owner'|'fix-ready'|'fixed'|'gave-up';text:string;cardId:string|null;
    /** True only while this Board owns a running repair worker. Saved start receipts are historical. */
    active?:boolean;
    /** With the manager: whether the hand-off reached a manager turn. `failed`: it never did, so nobody is repairing it. */
    delivery?:'not-sent'|'queued'|'delivered'|'failed';
    /** #610, needs-owner: who asked him on `cardId` (the Board's no-manager card, or the manager's own card), and whether he answered. */
    askedBy?:'board'|'manager';answered?:boolean;
    /** #610: the raw failure and diagnosis, for agents and debugging; the page folds it under « Détails techniques ». */
    technical?:string;
    worker?:import('./workflow-repair').RepairWorker;
    verification?:import('./workflow-repair').RepairIncident['verification']};
}
export interface GraphStore {id:string;label:string}
export interface GraphEdge {id:string;from:string;to:string;kind:'reads'|'writes'}
/** Data one workflow writes and another reads: the overview edges. */
export interface WorkflowLink {id:string;from:string;to:string;data:string[]}
export interface WorkflowGraph {
  observedAt:string;workflows:GraphWorkflow[];steps:GraphStep[];stores:GraphStore[];edges:GraphEdge[];links:WorkflowLink[];
  /** Steps whose status is failed, missing, paused or waiting, worst first. */
  blocked:string[];
  coverage:string[];
  registryErrors:string[];
  /** Plain definitions of data, keyed by the data name used in the registry files. */
  data:Record<string,DataDefinition>;
  /** #435: a Board notice, such as « Private routine list missing » (only public routines are shown). */
  notice?:string|null;
}
export const STATUS_RANK:Record<GraphStatus,number>={failed:0,missing:1,paused:2,waiting:3,unknown:4,scheduled:5,ok:6,'not-built':7};
export const BLOCKED_STATUSES:GraphStatus[]=['failed','missing','paused','waiting'];
