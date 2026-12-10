import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { ObserverRule } from './observer-filter';
import { observerRead } from './observer-titles';
import {
  MAX_DOSSIER_LOG_LINES,
  WorkflowSupervisor,
  sanitizeDiagnosticText,
  type RepairAgentDispatchOutcome,
  type RepairAgentDispatchTarget,
} from './workflow-supervisor';
import type { WorkflowRepair } from './workflow-repair';
import type {
  WorkflowAutoRepairPatch,
  WorkflowBugDossier,
  WorkflowDispatchRepairResult,
  WorkflowLogsResponse,
  WorkflowRunTriggerResponse,
} from '../shared/workflow-supervisor';

/**
 * Observer GET route policy for workflow repair endpoints.
 * Both endpoints expose operational logs or repair agent configuration, so observers are refused (`403 OBSERVER_PRIVATE`).
 * Integrator mounts with `...WORKFLOW_REPAIR_GET_ROUTES` inside `OBSERVER_GET_ROUTES` in `server/observer-filter.ts`.
 */
export const WORKFLOW_REPAIR_GET_ROUTES = {
  '/api/workflows/:id/logs': 'refused',
  '/api/workflows/:id/auto-repair': 'refused',
} as const satisfies Readonly<Record<string, ObserverRule>>;

const WORKFLOW_ID_PATTERN = /^[a-zA-Z0-9._:*\-]{1,120}$/;

const DispatchRepairBodySchema = z.object({
  provider: z.string().trim().min(1).max(60).optional(),
  model: z.string().trim().min(1).max(120).nullable().optional(),
  agentLabel: z.string().trim().min(1).max(100).optional(),
  note: z.string().trim().max(1000).optional(),
}).strict();

const AutoRepairPatchSchema = z.object({
  enabled: z.boolean().optional(),
  provider: z.string().trim().min(1).max(60).optional(),
  model: z.string().trim().min(1).max(120).nullable().optional(),
  agentLabel: z.string().trim().min(1).max(100).optional(),
  cooldownMs: z.number().int().min(60_000).max(7 * 24 * 60 * 60_000).optional(),
  maxAutoAttemptsPerSignature: z.number().int().min(1).max(10).optional(),
}).strict();

export interface T3RepairHubLike {
  overview(): Promise<{
    engine: { state: string };
    canOperate?: boolean;
    projects?: Array<{ id: string; name?: string; path?: string; cwd?: string }>;
  }>;
  createThread(input: {
    projectId: string;
    title: string;
    prompt: string;
    runtimeMode?: 'full-access' | 'approval-required';
    modelSelection?: { provider: string; model: string };
  }): Promise<{ threadId: string }>;
}

export interface WorkflowRepairRouteService {
  workflowSupervisor: WorkflowSupervisor;
  workflowRepair?: Pick<WorkflowRepair, 'list' | 'attachRepairThread'>;
  workflowGraph?: { get(refresh?: boolean): Promise<{ workflows: Array<{ id: string; title: string; status: string; reason: string | null }> }> };
  runtime?: { dataDir?: string; demo?: boolean; tenant?: boolean; home?: string };
  t3HubGetter?: (() => T3RepairHubLike | null | undefined) | null;
}

export interface WorkflowRepairRouteDeps {
  isObserver?: (c: Context) => boolean;
  isTenantMode?: (c: Context) => boolean;
  dispatchRepairAgent?: (dossier: WorkflowBugDossier, target: RepairAgentDispatchTarget) => Promise<RepairAgentDispatchOutcome>;
  runWorkflow?: (workflowId: string) => Promise<WorkflowRunTriggerResponse>;
  readWorkflowLogTail?: (workflowId: string, maxLines: number) => Promise<string[]> | string[];
  getT3Hub?: () => T3RepairHubLike | null | undefined;
}

function defaultIsObserver(c: Context): boolean {
  if (observerRead(c)) return true;
  const cookie = c.req.header('cookie') ?? '';
  if (/(?:^|;\s*)master_board_observer=1(?:;|$)/.test(cookie)) return true;
  try {
    const flag = (c as unknown as { get?: (k: string) => unknown }).get?.('observer');
    if (flag === true) return true;
  } catch { /* ignore */ }
  return false;
}

function defaultIsTenantMode(c: Context, service: WorkflowRepairRouteService): boolean {
  if (service.runtime?.tenant === true) return true;
  try {
    const tenant = (c as unknown as { get?: (k: string) => unknown }).get?.('tenant');
    if (tenant) return true;
  } catch { /* ignore */ }
  return false;
}

function tailFileLines(filePath: string, maxLines: number): string[] {
  if (!existsSync(filePath)) return [];
  try {
    const raw = readFileSync(filePath, 'utf8');
    const slice = raw.length > 64_000 ? raw.slice(-64_000) : raw;
    return slice
      .split(/\r?\n/)
      .map(line => sanitizeDiagnosticText(line, 400))
      .filter((line): line is string => Boolean(line))
      .slice(-maxLines);
  } catch {
    return [];
  }
}

/**
 * Reads bounded, sanitized log lines from local Board data directories for a workflow.
 * Never invoked in observer or multi-tenant mode.
 */
export function readLocalWorkflowLogTail(dataDir: string | undefined, workflowId: string, maxLines = MAX_DOSSIER_LOG_LINES): string[] {
  if (!dataDir) return [];
  const candidates: string[] = [];
  if (workflowId === 'work-recall') {
    candidates.push(join(dataDir, 'work-brief', 'diagnostics.log'));
  }
  if (workflowId === 'morning-brief') {
    candidates.push(join(dataDir, 'newsroom', 'diagnostics.log'));
  }
  candidates.push(join(dataDir, 'service.stderr.log'));
  const collected: string[] = [];
  for (const path of candidates) {
    const lines = tailFileLines(path, maxLines);
    if (lines.length) collected.push(...lines);
    if (collected.length >= maxLines) break;
  }
  return collected.slice(-maxLines);
}

/**
 * Creates a live repair agent dispatcher backed by the Board's T3 headless hub.
 * Picks the first connected workspace project, spawns a dedicated repair thread with the packaged bug dossier,
 * and returns `{ ok: true, threadId, sessionId, agentLabel, status: 'repairing' }`.
 */
export function createT3RepairDispatcher(
  getHub: () => T3RepairHubLike | null | undefined,
): (dossier: WorkflowBugDossier, target: RepairAgentDispatchTarget) => Promise<RepairAgentDispatchOutcome> {
  return async (dossier, target) => {
    const hub = getHub();
    if (!hub) return { ok: false, error: 'T3_HUB_UNAVAILABLE' };
    try {
      const overview = await hub.overview();
      if (overview.engine?.state !== 'connected') {
        return { ok: false, error: 'T3_ENGINE_NOT_CONNECTED' };
      }
      const projectId = overview.projects?.[0]?.id ?? null;
      if (!projectId) {
        return { ok: false, error: 'T3_NO_PROJECT_AVAILABLE' };
      }
      const modelSelection = target.provider && ['codex', 'claude', 'claudeAgent', 'gemini'].includes(target.provider)
        ? {
            provider: target.provider === 'claude' ? 'claudeAgent' : target.provider,
            model: target.model ?? '',
          }
        : undefined;
      const created = await hub.createThread({
        projectId,
        title: `Repair · ${dossier.workflowTitle}`.slice(0, 120),
        prompt: dossier.prompt,
        runtimeMode: 'full-access',
        ...(modelSelection ? { modelSelection } : {}),
      });
      return {
        ok: true,
        threadId: created.threadId,
        sessionId: `t3:${created.threadId}`,
        agentLabel: target.agentLabel,
        status: 'repairing',
      };
    } catch (err) {
      return {
        ok: false,
        error: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 240) ?? 'T3_DISPATCH_FAILED',
      };
    }
  };
}

function validateWorkflowId(id: string | undefined): string | null {
  if (!id || !WORKFLOW_ID_PATTERN.test(id)) return null;
  return id;
}

/**
 * Registers the Workflow Repair & Live Controls API routes on a Hono app:
 * - `POST /api/workflows/:id/dispatch-repair` — 1-click manual "Fix with agent"
 * - `POST /api/workflows/:id/run` — 1-click "Run now" for any workflow
 * - `GET  /api/workflows/:id/logs` — structured runs, error code, sanitized log tail, suspected files (observer `R`)
 * - `GET  /api/workflows/:id/auto-repair` — read workflow auto-repair configuration (observer `R`)
 * - `PATCH /api/workflows/:id/auto-repair` — toggle auto-repair + preferred repair agent/model
 */
export function registerWorkflowRepairRoutes(
  app: Hono<any>,
  service: WorkflowRepairRouteService,
  deps: WorkflowRepairRouteDeps = {},
): void {
  const isObserver = (c: Context) => (deps.isObserver ? deps.isObserver(c) : defaultIsObserver(c));
  const isTenant = (c: Context) => (deps.isTenantMode ? deps.isTenantMode(c) : defaultIsTenantMode(c, service));

  // 1. GET /api/workflows/:id/logs (observer refused: R)
  app.get('/api/workflows/:id/logs', async c => {
    if (isObserver(c)) {
      return c.json({ code: 'OBSERVER_PRIVATE', error: 'Workflow logs are private in observer mode.' }, 403);
    }
    const workflowId = validateWorkflowId(c.req.param('id'));
    if (!workflowId) {
      return c.json({ code: 'INVALID_WORKFLOW_ID', error: 'Invalid workflow id.' }, 400);
    }
    const tenant = isTenant(c);
    const extraLogLines: string[] = [];

    // Include open WorkflowRepair incident reason & diagnosis evidence if present.
    const repairIncident = service.workflowRepair?.list(true).find(i => i.workflowId === workflowId) ?? null;
    if (repairIncident) {
      if (repairIncident.reason) extraLogLines.push(`Incident: ${repairIncident.reason}`);
      if (repairIncident.diagnosis?.cause) extraLogLines.push(`Diagnosis: ${repairIncident.diagnosis.cause}`);
      if (repairIncident.diagnosis?.evidence?.length) extraLogLines.push(...repairIncident.diagnosis.evidence);
    }

    if (!tenant) {
      try {
        const hostLines = deps.readWorkflowLogTail
          ? await deps.readWorkflowLogTail(workflowId, MAX_DOSSIER_LOG_LINES)
          : readLocalWorkflowLogTail(service.runtime?.dataDir, workflowId, MAX_DOSSIER_LOG_LINES);
        extraLogLines.push(...hostLines);
      } catch { /* ignore unreadable host logs */ }
    }

    const logs: WorkflowLogsResponse = await service.workflowSupervisor.getWorkflowLogs(workflowId, {
      extraLogLines,
      includeHostLogs: !tenant,
    });

    // Surface repair incident reason / live repair thread if supervisor has no open incident yet.
    if (!logs.latestErrorMessage && repairIncident?.reason) {
      logs.latestErrorMessage = sanitizeDiagnosticText(repairIncident.reason, 1000);
    }
    if (!logs.activeRepair && repairIncident && (repairIncident.repairStatus === 'repairing' || repairIncident.repairStatus === 'dispatched')) {
      logs.activeRepair = {
        threadId: repairIncident.repairThreadId ?? null,
        sessionId: repairIncident.repairSessionId ?? null,
        agentLabel: repairIncident.repairAgentLabel ?? null,
        startedAt: repairIncident.repairStartedAt ?? null,
        status: repairIncident.repairStatus,
      };
    }

    return c.json(logs);
  });

  // 2. GET /api/workflows/:id/auto-repair (observer refused: R)
  app.get('/api/workflows/:id/auto-repair', c => {
    if (isObserver(c)) {
      return c.json({ code: 'OBSERVER_PRIVATE', error: 'Auto-repair settings are private in observer mode.' }, 403);
    }
    const workflowId = validateWorkflowId(c.req.param('id'));
    if (!workflowId) {
      return c.json({ code: 'INVALID_WORKFLOW_ID', error: 'Invalid workflow id.' }, 400);
    }
    const config = service.workflowSupervisor.getAutoRepairConfig(workflowId);
    const globalConfig = service.workflowSupervisor.getAutoRepairConfig('*');
    return c.json({ workflowId, config, globalConfig });
  });

  // 3. PATCH /api/workflows/:id/auto-repair
  app.patch('/api/workflows/:id/auto-repair', async c => {
    if (isObserver(c)) {
      return c.json({ code: 'OBSERVER_READ_ONLY', error: 'Observer mode cannot modify auto-repair settings.' }, 403);
    }
    const workflowId = validateWorkflowId(c.req.param('id'));
    if (!workflowId) {
      return c.json({ code: 'INVALID_WORKFLOW_ID', error: 'Invalid workflow id.' }, 400);
    }
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: 'INVALID_JSON', error: 'Request body must be valid JSON.' }, 400);
    }
    const parsed = AutoRepairPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ code: 'INVALID_AUTO_REPAIR_PATCH', error: 'Invalid auto-repair settings payload.' }, 400);
    }
    const patch: WorkflowAutoRepairPatch = parsed.data;
    if (isTenant(c) && patch.enabled === true) {
      return c.json({ code: 'AUTO_REPAIR_TENANT_DISABLED', error: 'Automatic host repair cannot be enabled in tenant mode.' }, 403);
    }
    const config = service.workflowSupervisor.setAutoRepairConfig(workflowId, patch);
    return c.json({ workflowId, config });
  });

  // 4. POST /api/workflows/:id/dispatch-repair (1-click manual "Fix with agent")
  app.post('/api/workflows/:id/dispatch-repair', async c => {
    if (isObserver(c)) {
      return c.json({ code: 'OBSERVER_READ_ONLY', error: 'Observer mode cannot dispatch repair agents.' }, 403);
    }
    const workflowId = validateWorkflowId(c.req.param('id'));
    if (!workflowId) {
      return c.json({ code: 'INVALID_WORKFLOW_ID', error: 'Invalid workflow id.' }, 400);
    }
    let rawBody: unknown = {};
    try {
      const text = await c.req.text();
      if (text.trim()) rawBody = JSON.parse(text);
    } catch {
      return c.json({ code: 'INVALID_JSON', error: 'Request body must be valid JSON.' }, 400);
    }
    const parsed = DispatchRepairBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ code: 'INVALID_DISPATCH_PAYLOAD', error: 'Invalid repair dispatch payload.' }, 400);
    }

    const tenant = isTenant(c);
    const graphWf = await service.workflowGraph?.get(false)
      .then(g => g.workflows.find(w => w.id === workflowId) ?? null)
      .catch(() => null);
    const repairIncident = service.workflowRepair?.list(true).find(i => i.workflowId === workflowId) ?? null;
    const errorMessage = repairIncident?.reason ?? graphWf?.reason ?? undefined;
    const extraLogLines: string[] = [];
    if (repairIncident?.diagnosis?.evidence?.length) extraLogLines.push(...repairIncident.diagnosis.evidence);
    if (!tenant) {
      try {
        const hostLines = deps.readWorkflowLogTail
          ? await deps.readWorkflowLogTail(workflowId, MAX_DOSSIER_LOG_LINES)
          : readLocalWorkflowLogTail(service.runtime?.dataDir, workflowId, MAX_DOSSIER_LOG_LINES);
        extraLogLines.push(...hostLines);
      } catch { /* ignore */ }
    }

    // If tenant mode, never invoke local host dispatcher — return a clean quotePayload instead.
    if (tenant) {
      const dossier = service.workflowSupervisor.buildBugDossier({
        workflowId,
        workflowTitle: graphWf?.title ?? workflowId,
        errorMessage,
        logLines: extraLogLines,
        note: parsed.data.note,
      });
      const cfg = service.workflowSupervisor.getAutoRepairConfig(workflowId);
      const provider = parsed.data.provider ?? cfg.provider;
      const model = parsed.data.model !== undefined ? parsed.data.model : cfg.model;
      const agentLabel = parsed.data.agentLabel ?? cfg.agentLabel;
      const result: WorkflowDispatchRepairResult = {
        ok: true,
        dispatched: false,
        workflowId,
        trigger: 'manual',
        status: 'quote_ready',
        reason: 'Live host repair dispatch is disabled in tenant mode; use quotePayload in chat.',
        cooldownUntil: null,
        repairThreadId: null,
        repairSessionId: null,
        repairAgentLabel: agentLabel,
        repairStartedAt: null,
        repairStatus: 'quote_ready',
        incident: null,
        dossier,
        quotePayload: {
          kind: 'workflow',
          workflowId,
          title: dossier.workflowTitle,
          errorCode: dossier.errorCode,
          prompt: dossier.prompt,
          provider,
          model,
          agentLabel,
        },
      };
      return c.json(result);
    }

    // Resolve live dispatcher: explicit dep > supervisor's own dispatcher > live T3 hub if connected.
    const dispatcherOverride = deps.dispatchRepairAgent
      ?? ((deps.getT3Hub || service.t3HubGetter) ? createT3RepairDispatcher(() => (deps.getT3Hub ? deps.getT3Hub() : service.t3HubGetter?.())) : undefined);

    const result = await service.workflowSupervisor.autoDispatchRepair({
      workflowId,
      workflowTitle: graphWf?.title ?? workflowId,
      errorMessage,
      trigger: 'manual',
      provider: parsed.data.provider,
      model: parsed.data.model,
      agentLabel: parsed.data.agentLabel,
      note: parsed.data.note,
      logLines: extraLogLines,
      ...(dispatcherOverride ? { dispatcherOverride } : {}),
    });

    if (result.dispatched && service.workflowRepair) {
      service.workflowRepair.attachRepairThread(workflowId, {
        threadId: result.repairThreadId,
        sessionId: result.repairSessionId,
        agentLabel: result.repairAgentLabel ?? 'Repair Agent',
        startedAt: result.repairStartedAt ?? new Date().toISOString(),
        status: result.repairStatus === 'dispatched' ? 'dispatched' : 'repairing',
      });
    }

    return c.json(result);
  });

  // 5. POST /api/workflows/:id/run (1-click "Run now" for any workflow)
  app.post('/api/workflows/:id/run', async c => {
    if (isObserver(c)) {
      return c.json({ code: 'OBSERVER_READ_ONLY', error: 'Observer mode cannot trigger workflow runs.' }, 403);
    }
    const workflowId = validateWorkflowId(c.req.param('id'));
    if (!workflowId) {
      return c.json({ code: 'INVALID_WORKFLOW_ID', error: 'Invalid workflow id.' }, 400);
    }
    if (isTenant(c)) {
      return c.json({ code: 'WORKFLOW_RUN_TENANT_DISABLED', error: 'Host workflow execution is disabled in tenant mode.' }, 403);
    }
    const result: WorkflowRunTriggerResponse = deps.runWorkflow
      ? await deps.runWorkflow(workflowId)
      : await service.workflowSupervisor.retryWorkflow(workflowId);
    return c.json(result);
  });
}
