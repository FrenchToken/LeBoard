/**
 * Shared contracts for Pillar 6: Reliable Workflow Supervisor, Lease Lock Manager,
 * Deterministic Error Classifier, Self-Healing Policy, and Health API.
 */

export const WORKFLOW_ERROR_CATEGORIES = [
  'transient_network',
  'rate_limit',
  'provider_auth_or_quota',
  'stale_lock',
  'timeout',
  'schema_or_contract',
  'missing_input',
  'code_bug',
] as const;

export type WorkflowErrorCategory = (typeof WORKFLOW_ERROR_CATEGORIES)[number];

export interface WorkflowErrorClassification {
  category: WorkflowErrorCategory;
  errorCode: string;
  summary: string;
  retryable: boolean;
  needsFallback: boolean;
  needsDiagnostics: boolean;
  suggestedFix: string;
  fingerprint: string;
}

export interface WorkflowLockLease {
  lockKey: string;
  workflowId: string;
  holderId: string;
  ownerPid: number;
  acquiredAt: string;
  heartbeatAt: string;
  expiresAt: string;
  ttlMs: number;
  stale: boolean;
  meta: Record<string, unknown> | null;
}

export interface WorkflowDiagnosticBundle {
  stage: string;
  command: string | null;
  stderrTail: string | null;
  stdoutTail: string | null;
  inputFingerprint: string | null;
  errorCode: string;
  errorMessage: string;
  category: WorkflowErrorCategory;
  suggestedFix: string;
  capturedAt: string;
}

export interface WorkflowRepairReceipt {
  id: string;
  ranAt: string;
  /** Strictly read-only diagnostic mode — never mutates main blindly. */
  mode: 'diagnostic-only';
  engine: string;
  summary: string;
  rootCause: string;
  suggestedPatchPlan: string;
  safeToRetry: boolean;
  evidence: string[];
}

export type WorkflowIncidentStatus =
  | 'open'
  | 'retrying'
  | 'diagnosing'
  | 'fallback_succeeded'
  | 'blocker'
  | 'resolved';

export type WorkflowRepairDispatchStatus =
  | 'idle'
  | 'dispatched'
  | 'repairing'
  | 'completed'
  | 'cooldown'
  | 'disabled'
  | 'failed'
  | 'quote_ready';

export interface WorkflowAutoRepairConfig {
  workflowId: string;
  enabled: boolean;
  provider: string;
  model: string | null;
  agentLabel: string;
  cooldownMs: number;
  maxAutoAttemptsPerSignature: number;
  updatedAt: string;
}

export interface WorkflowAutoRepairPatch {
  enabled?: boolean;
  provider?: string;
  model?: string | null;
  agentLabel?: string;
  cooldownMs?: number;
  maxAutoAttemptsPerSignature?: number;
}

export interface WorkflowBugDossier {
  workflowId: string;
  workflowTitle: string;
  incidentId: string | null;
  errorCode: string;
  errorCategory: WorkflowErrorCategory;
  errorMessage: string;
  signature: string;
  logTail: string[];
  suspectedFiles: string[];
  verificationCommand: string;
  prompt: string;
  generatedAt: string;
}

export interface WorkflowRepairDispatchRecord {
  id: string;
  workflowId: string;
  errorCode: string;
  signature: string;
  incidentId: string | null;
  trigger: 'auto' | 'manual';
  status: WorkflowRepairDispatchStatus;
  provider: string;
  model: string | null;
  agentLabel: string;
  threadId: string | null;
  sessionId: string | null;
  error: string | null;
  createdAt: string;
}

export interface WorkflowDispatchRepairResult {
  ok: boolean;
  dispatched: boolean;
  workflowId: string;
  trigger: 'auto' | 'manual';
  status: WorkflowRepairDispatchStatus;
  reason: string | null;
  cooldownUntil: string | null;
  repairThreadId: string | null;
  repairSessionId: string | null;
  repairAgentLabel: string | null;
  repairStartedAt: string | null;
  repairStatus: WorkflowRepairDispatchStatus;
  incident: WorkflowIncident | null;
  dossier: WorkflowBugDossier;
  quotePayload: {
    kind: 'workflow';
    workflowId: string;
    title: string;
    errorCode: string;
    prompt: string;
    provider: string;
    model: string | null;
    agentLabel: string;
  };
}

export interface WorkflowLogsResponse {
  workflowId: string;
  observedAt: string;
  latestErrorCode: string | null;
  latestErrorCategory: WorkflowErrorCategory | null;
  latestErrorMessage: string | null;
  logTail: string[];
  suspectedFiles: string[];
  verificationCommand: string;
  recentRuns: WorkflowSupervisorRun[];
  openIncidents: WorkflowIncident[];
  recentDispatches: WorkflowRepairDispatchRecord[];
  autoRepair: WorkflowAutoRepairConfig;
  activeRepair: {
    threadId: string | null;
    sessionId: string | null;
    agentLabel: string | null;
    startedAt: string | null;
    status: WorkflowRepairDispatchStatus;
  } | null;
}

export interface WorkflowRunTriggerResponse {
  workflowId: string;
  ok: boolean;
  reapedStaleLock: boolean;
  outcome: string;
  run: WorkflowSupervisorRun | null;
  incident: WorkflowIncident | null;
}

export interface WorkflowIncident {
  id: string;
  workflowId: string;
  runKey: string;
  category: WorkflowErrorCategory;
  status: WorkflowIncidentStatus;
  errorCode: string;
  errorMessage: string;
  attempts: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  fallbackProvider: string | null;
  fallbackModel: string | null;
  blockerNotice: string | null;
  diagnosticBundle: WorkflowDiagnosticBundle;
  repairReceipt: WorkflowRepairReceipt | null;
  openedAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  resolvedNote: string | null;
  mttrMs: number | null;
  repairThreadId?: string | null;
  repairSessionId?: string | null;
  repairAgentLabel?: string | null;
  repairProvider?: string | null;
  repairModel?: string | null;
  repairStartedAt?: string | null;
  repairStatus?: WorkflowRepairDispatchStatus | null;
  repairAttempts?: number;
  repairLastError?: string | null;
}

export type WorkflowSupervisorRunStatus = 'running' | 'ok' | 'recovered' | 'failed' | 'blocked';

export interface WorkflowSupervisorRun {
  id: string;
  workflowId: string;
  runKey: string;
  status: WorkflowSupervisorRunStatus;
  provider: string | null;
  model: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  attempts: number;
  reapedStaleLock: boolean;
  fallbackUsed: string | null;
  errorCategory: WorkflowErrorCategory | null;
  errorCode: string | null;
  incidentId: string | null;
}

export interface WorkflowProviderHealth {
  provider: string;
  model: string | null;
  state: 'healthy' | 'degraded' | 'unhealthy';
  reason: string | null;
  cooldownUntil: string | null;
  lastFailureAt: string | null;
  lastSuccessAt: string | null;
}

export type WorkflowHealthState = 'healthy' | 'running' | 'degraded' | 'failing' | 'blocked' | 'unknown';

export interface WorkflowHealthEntry {
  workflowId: string;
  title: string;
  status: WorkflowHealthState;
  totalRuns: number;
  succeededRuns: number;
  recoveredRuns: number;
  failedRuns: number;
  successRate: number | null;
  mttrMs: number | null;
  staleLocksReaped: number;
  lastRun: WorkflowSupervisorRun | null;
  activeLock: WorkflowLockLease | null;
  openIncidents: WorkflowIncident[];
  recentIncidents: WorkflowIncident[];
  canRetry: boolean;
  autoRepair?: WorkflowAutoRepairConfig | null;
  activeRepair?: {
    threadId: string | null;
    sessionId: string | null;
    agentLabel: string | null;
    startedAt: string | null;
    status: WorkflowRepairDispatchStatus;
  } | null;
}

export interface WorkflowHealthSummary {
  totalWorkflows: number;
  healthy: number;
  running: number;
  degraded: number;
  failing: number;
  blocked: number;
  activeLocks: number;
  staleLocksReaped: number;
  openIncidents: number;
  overallSuccessRate: number | null;
  avgMttrMs: number | null;
}

export interface WorkflowHealthSnapshot {
  observedAt: string;
  summary: WorkflowHealthSummary;
  workflows: WorkflowHealthEntry[];
  locks: WorkflowLockLease[];
  incidents: WorkflowIncident[];
  providers: WorkflowProviderHealth[];
}

export interface WorkflowDiagnoseResponse {
  workflowId: string;
  incident: WorkflowIncident | null;
  receipt: WorkflowRepairReceipt;
  staleLocksReaped: number;
}

export interface WorkflowRetryResponse {
  workflowId: string;
  ok: boolean;
  reapedStaleLock: boolean;
  outcome: string;
  run: WorkflowSupervisorRun | null;
  incident: WorkflowIncident | null;
}

export const ERROR_CATEGORY_LABEL: Readonly<Record<WorkflowErrorCategory, string>> = {
  transient_network: 'Transient network',
  rate_limit: 'Rate limit',
  provider_auth_or_quota: 'Provider auth / quota',
  stale_lock: 'Stale lock',
  timeout: 'Timeout',
  schema_or_contract: 'Schema / contract',
  missing_input: 'Missing input',
  code_bug: 'Code bug',
};
