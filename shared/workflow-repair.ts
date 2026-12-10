import type {GraphStep,GraphWorkflow} from './workflow-graph';

/** One failure of one workflow, kept while it stays broken. A new incident opens only after a verified success. */
export type RepairState='retrying'|'diagnosing'|'with-manager'|'needs-owner'|'fix-ready'|'fixed'|'gave-up';
export type FixKind='rerun'|'code'|'config'|'human';
export interface RepairAttempt {
  at:string;kind:'retry'|'diagnosis'|'worker';
  /** Retry: the receipt of the job launcher. Diagnosis: the model's verdict. */
  outcome:string;
  nativeId?:string|null;costUsd?:number|null;
  worker?:RepairWorker;
}
/** A fresh native conversation. Reservation, process start, result and recovery are distinct receipts. */
export interface RepairWorker {
  id:string;nativeId:string;jobKey:string;
  state:'queued'|'started'|'completed'|'blocked';
  startedAt:string|null;finishedAt:string|null;
  startReceipt:{pid:number;at:string;nativeId:string}|null;
  allowedFiles:string[];
  result:RepairWorkerResult|null;
  blockedReason:string|null;
}
export interface RepairWorkerResult {
  summary:string;evidence:string[];changedFiles:string[];costUsd:number|null;
  /** The isolated candidate is retained for the manager. A completion claim never proves recovery. */
  workspace:string|null;
  /** Server-written process receipt, used when a restart preceded the database update. */
  startReceipt?:RepairWorker['startReceipt'];
}
/**
 * `forOwner` (#610): one plain French sentence he reads on /workflows. It holds no path, line number, UTC time, JSON or
 * third person; a model sentence that does is dropped at parse time. Older diagnoses have none. `cause` stays the raw log.
 */
export interface RepairDiagnosis {cause:string;evidence:string[];fixKind:FixKind;plan:string;forOwner?:string}
export interface RepairIncident {
  id:string;
  /** Optimistic write revision. Older saved episodes start at zero. */
  revision?:number;
  /** Canonical job identity (`launchd:com.x`, `board:work-recall`), else `workflow:<id>`. One episode per job. */
  jobKey:string;workflowId:string;workflowTitle:string;stepIds:string[];
  /** The current failure reason, rechecked each cycle, in plain words. */
  reason:string;openedAt:string;updatedAt:string;state:RepairState;
  attempts:RepairAttempt[];diagnosis:RepairDiagnosis|null;
  /** Inbox card that asks Owner, only when the fix needs him. */
  cardId:string|null;closedAt:string|null;
  /** Why the condition no longer needs repair. Kept with the closed episode. */
  resolvedNote?:string;
  /**
   * The last hand-off to the Board manager. `state`: blocked (not sent; tried again next tick), queued (sent, waiting in
   * the thread's queue), delivered (a manager turn started), failed (never delivered; sent again after an hour).
   * `requestId`/`sessionId` find it again; hand-offs saved before 3 Nov have neither. A client-error hand-off also
   * keeps its `text` and `clientSignature`, so a blocked one is replayed with the same receipt and words.
   */
  handoff?:{at:string;state:string;code:string|null;requestId?:string|null;sessionId?:string|null;text?:string;clientSignature?:string}|null;
  /** Distinct browser error groups currently represented by this incident. Counts update without another wake. */
  clientErrorSignature?:string;
  /** What Owner typed on the card, when he typed instead of clicking. */
  ownerSaid?:string|null;
  /** #610: the open card is the plain fallback posted because no Board manager exists. It stays until he answers it. */
  fallbackCard?:boolean;
  /** #610: the requestId the Board manager is told to use in board_ask_human, so its card links to this incident (`input:<id>`). */
  askRequestId?:string;
  /** Original failed runs and conditions, never replaced by worker activity or a queue message. */
  failure?:{observedAt:string;steps:GraphStep[];runs:GraphWorkflow['runs']};
  verification?:{state:'pending'|'failed'|'verified';after:string;verifiedAt:string|null;jobKey:string;runAt?:string|null;checkedAt?:string|null};
  /** Current activity or missing coverage, kept apart from the observed failure cause. */
  observation?:{at:string;reason:string|null};
  /** Active or latest automatic/manual repair agent thread dispatched for this incident. */
  repairThreadId?:string|null;
  repairSessionId?:string|null;
  repairAgentLabel?:string|null;
  repairStartedAt?:string|null;
  repairStatus?:'idle'|'dispatched'|'repairing'|'completed'|'cooldown'|'disabled'|'failed'|'quote_ready'|null;
}
export const REPAIR_MAX_ATTEMPTS=2;
export const REPAIR_MAX_WORKERS=1;

/** Steps that count as broken. Paused, manual (`waiting`), not-built and on-demand steps are not failures. */
export const brokenSteps=(w:GraphWorkflow,steps:GraphStep[])=>
  steps.filter(s=>w.stepIds.includes(s.id)&&(s.status==='failed'||s.status==='missing'));

/** The job behind the broken steps: four failed steps of one job are one failure, so one incident. */
export const jobKey=(w:GraphWorkflow,broken:GraphStep[])=>{const s=broken.find(x=>x.source)?.source;return s?`${s.kind}:${s.nativeId}`:`workflow:${w.id}`;};

/** Errors a plain re-run repeats: they need a code, config or human change first. */
const NOT_RETRYABLE=/non-fast-forward|not published to the remote|operation not permitted|EPERM|permission denied|no such file|credential|unauthori[sz]ed|forbidden/i;
export function retryable(reason:string,prior:RepairAttempt[]):boolean{
  if(NOT_RETRYABLE.test(reason))return false;
  return !prior.some(a=>a.kind==='retry');
}

/**
 * Recheck the exact job and original conditions. Fresh checks can resolve an output alarm without another run.
 * Cached checks, unrelated jobs and runs started before the last attempt cannot prove recovery.
 * A running process, a future schedule or missing evidence cannot prove a repair.
 */
export function verifiedFixed(incident:RepairIncident,w:GraphWorkflow,steps:GraphStep[]):boolean{
  const mine=steps.filter(s=>w.stepIds.includes(s.id)&&incident.stepIds.includes(s.id)&&(s.source
    ?`${s.source.kind}:${s.source.nativeId}`===incident.jobKey:`workflow:${w.id}`===incident.jobKey));
  if(!mine.length||mine.length!==incident.stepIds.length||!mine.every(s=>s.status==='ok'&&s.checks.every(c=>c.met===true)))return false;
  if(steps.some(s=>w.stepIds.includes(s.id)&&s.source&&`${s.source.kind}:${s.source.nativeId}`===incident.jobKey
    &&(s.status!=='ok'||s.checks.some(c=>c.met!==true))))return false;
  const worker=incident.attempts.filter(a=>a.kind==='worker').at(-1)?.worker;
  if(worker&&['queued','started'].includes(worker.state))return false;
  const since=incident.verification?.after??incident.attempts.at(-1)?.at??incident.openedAt;
  // A workflow may contain several jobs. Only that step's own runs can prove its recovery.
  const singleJob=steps.filter(s=>w.stepIds.includes(s.id)&&s.source).every(s=>`${s.source!.kind}:${s.source!.nativeId}`===incident.jobKey);
  const newerRun=mine.every(s=>{
    const run=(s.runs?s.runs.filter(r=>!r.jobKey||r.jobKey===incident.jobKey):w.runs.filter(r=>r.jobKey===incident.jobKey||!r.jobKey&&singleJob))[0];
    return !!run?.at&&run.result==='ok'&&Date.parse(run.startedAt??run.at)>Date.parse(since);
  });
  if(newerRun)return true;
  // Fresh checks can clear an output alarm without rerunning a scheduled job. A cached green check cannot.
  // New episodes must show an originally unmet condition. Old output-only episodes have no snapshot.
  return mine.every(s=>s.checks.length>0&&!!s.checkedAt&&Date.parse(s.checkedAt)>Date.parse(since)
    &&(!incident.failure||incident.failure.steps.find(old=>old.id===s.id)?.checks.some(c=>c.met!==true)));
}
