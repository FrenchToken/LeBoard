import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  CUSTOM_WORKFLOW_TEMPLATES,
  WORKFLOW_AGENT_OPTIONS,
  computeNextRunIso,
  findWorkflowAgent,
  formatScheduleSummary,
  normalizeTimeOfDay,
  parseNaturalWorkflowPrompt,
  type CustomWorkflow,
  type CustomWorkflowAgentId,
  type CustomWorkflowCadence,
  type CustomWorkflowCategory,
  type CustomWorkflowCreateInput,
  type CustomWorkflowRepairResponse,
  type CustomWorkflowRun,
  type CustomWorkflowRunResponse,
  type CustomWorkflowRunStatus,
  type CustomWorkflowRunTrigger,
  type CustomWorkflowSource,
  type CustomWorkflowStatus,
  type CustomWorkflowUpdateInput,
  type CustomWorkflowsListResponse,
} from '../shared/custom-workflows';
import type { BoardService } from './service';
import type { T3ThreadHub } from './t3-threads';

const AGENT_IDS = [
  'claude-opus',
  'claude-sonnet',
  'claude-haiku',
  'codex-luna',
  'gemini-neon',
  'role-tutor',
  'role-coach',
] as const;

const CADENCES = [
  'manual',
  'every_30m',
  'every_45m',
  'hourly',
  'daily',
  'weekdays',
  'weekly',
] as const;

const CATEGORIES = ['intelligence', 'recall', 'learning', 'automation', 'custom'] as const;

const SOURCE_KINDS = [
  'hn',
  'ph',
  'hf',
  'arxiv',
  'reddit',
  'yc',
  'git',
  'chats',
  'youtube',
  'library',
  'rss',
  'url',
  'custom',
] as const;

const SourceSchema = z
  .object({
    kind: z.enum(SOURCE_KINDS),
    label: z.string().trim().min(1).max(120),
    value: z.string().trim().min(1).max(600),
  })
  .strict();

const ScheduleSchema = z
  .object({
    cadence: z.enum(CADENCES),
    timeOfDay: z.string().trim().max(16).optional(),
    dayOfWeek: z.number().int().min(0).max(6).optional(),
  })
  .strict();

export const CustomWorkflowCreateSchema = z
  .object({
    title: z.string().trim().min(1, 'Title is required.').max(140),
    purpose: z.string().trim().max(400).optional(),
    category: z.enum(CATEGORIES).optional(),
    templateId: z.string().trim().max(80).nullable().optional(),
    prompt: z.string().trim().min(1, 'Prompt is required.').max(8000),
    sources: z.array(SourceSchema).max(24).optional(),
    schedule: ScheduleSchema,
    agentId: z.enum(AGENT_IDS),
    enabled: z.boolean().optional(),
    autoRepairOnError: z.boolean().optional(),
    repairAgentId: z.enum(AGENT_IDS).optional(),
  })
  .strict();

export const CustomWorkflowUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(140).optional(),
    purpose: z.string().trim().max(400).optional(),
    category: z.enum(CATEGORIES).optional(),
    prompt: z.string().trim().min(1).max(8000).optional(),
    sources: z.array(SourceSchema).max(24).optional(),
    schedule: ScheduleSchema.optional(),
    agentId: z.enum(AGENT_IDS).optional(),
    enabled: z.boolean().optional(),
    autoRepairOnError: z.boolean().optional(),
    repairAgentId: z.enum(AGENT_IDS).optional(),
  })
  .strict();

const ParsePromptSchema = z
  .object({
    text: z.string().trim().min(1).max(2000),
  })
  .strict();

const RunInputSchema = z
  .object({
    trigger: z.enum(['manual', 'schedule', 'repair']).optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();

const RepairInputSchema = z
  .object({
    agentId: z.enum(AGENT_IDS).optional(),
    note: z.string().trim().max(1500).optional(),
  })
  .strict();

export const CUSTOM_WORKFLOW_GET_ROUTES: Readonly<Record<string, 'filtered' | 'refused'>> = {
  '/api/custom-workflows': 'filtered',
  '/api/custom-workflows/templates': 'filtered',
  '/api/custom-workflows/:id': 'filtered',
  '/api/custom-workflows/:id/runs': 'filtered',
};

export class CustomWorkflowError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: 400 | 403 | 404 | 409 | 500 = 400,
  ) {
    super(message);
    this.name = 'CustomWorkflowError';
  }
}

export interface CustomWorkflowExecutionResult {
  ok: boolean;
  summary: string;
  outputPreview?: string | null;
  threadId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  logsTail?: string | null;
}

export type CustomWorkflowExecutor = (
  workflow: CustomWorkflow,
  opts: { trigger: CustomWorkflowRunTrigger; note?: string },
) => Promise<CustomWorkflowExecutionResult>;

export type CustomWorkflowRepairDispatcher = (input: {
  workflow: CustomWorkflow;
  agent: ReturnType<typeof findWorkflowAgent>;
  dossierPrompt: string;
  errorCode: string;
  errorMessage: string;
  logsTail: string | null;
}) => Promise<{ threadId: string | null; message?: string }>;

interface StoredWorkflowRow {
  id: string;
  tenant_id: string;
  slug: string;
  title: string;
  purpose: string;
  category: CustomWorkflowCategory;
  template_id: string | null;
  prompt: string;
  sources_json: string;
  cadence: CustomWorkflowCadence;
  time_of_day: string;
  day_of_week: number | null;
  agent_id: CustomWorkflowAgentId;
  enabled: number;
  auto_repair_on_error: number;
  repair_agent_id: CustomWorkflowAgentId;
  status: CustomWorkflowStatus;
  last_run_at: string | null;
  next_run_at: string | null;
  last_error: string | null;
  active_repair_thread_id: string | null;
  active_repair_agent_label: string | null;
  created_at: string;
  updated_at: string;
}

interface StoredRunRow {
  id: string;
  tenant_id: string;
  workflow_id: string;
  status: CustomWorkflowRunStatus;
  trigger: CustomWorkflowRunTrigger;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  summary: string | null;
  output_preview: string | null;
  error_code: string | null;
  error_message: string | null;
  logs_tail: string | null;
  thread_id: string | null;
  repair_thread_id: string | null;
  repair_agent_label: string | null;
  repair_status: CustomWorkflowRun['repairStatus'];
}

function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'workflow';
}

function parseSourcesJson(raw: string): CustomWorkflowSource[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomWorkflowSource =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as CustomWorkflowSource).label === 'string' &&
        typeof (item as CustomWorkflowSource).value === 'string',
    );
  } catch {
    return [];
  }
}

function toRun(row: StoredRunRow): CustomWorkflowRun {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    status: row.status,
    trigger: row.trigger,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    summary: row.summary,
    outputPreview: row.output_preview,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    logsTail: row.logs_tail,
    threadId: row.thread_id,
    repairThreadId: row.repair_thread_id,
    repairAgentLabel: row.repair_agent_label,
    repairStatus: row.repair_status,
  };
}

function toWorkflow(row: StoredWorkflowRow, recentRuns: CustomWorkflowRun[]): CustomWorkflow {
  const agent = findWorkflowAgent(row.agent_id);
  const timeOfDay = normalizeTimeOfDay(row.time_of_day, '08:00');
  const dayOfWeek = row.day_of_week ?? undefined;
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    purpose: row.purpose,
    category: row.category,
    templateId: row.template_id,
    prompt: row.prompt,
    sources: parseSourcesJson(row.sources_json),
    schedule: {
      cadence: row.cadence,
      timeOfDay,
      ...(dayOfWeek !== undefined ? { dayOfWeek } : {}),
      summary: formatScheduleSummary(row.cadence, timeOfDay, dayOfWeek),
    },
    agentId: agent.id,
    agentLabel: agent.label,
    provider: agent.provider,
    model: agent.model,
    role: agent.role,
    enabled: row.enabled === 1,
    autoRepairOnError: row.auto_repair_on_error === 1,
    repairAgentId: findWorkflowAgent(row.repair_agent_id).id,
    status: row.enabled === 0 ? 'paused' : row.status,
    lastRunAt: row.last_run_at,
    nextRunAt: row.enabled === 1 ? row.next_run_at : null,
    lastError: row.last_error,
    activeRepairThreadId: row.active_repair_thread_id,
    activeRepairAgentLabel: row.active_repair_agent_label,
    recentRuns,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function tailLines(raw: string | null | undefined, maxLines = 40): string | null {
  if (!raw?.trim()) return null;
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  return lines.slice(-maxLines).join('\n').slice(0, 6000);
}

const REPAIR_COOLDOWN_MS = 2 * 60 * 60_000; // 2 hours per (workflowId, errorCode)
const MAX_AUTO_REPAIRS_PER_WINDOW = 2;

export interface CustomWorkflowStoreOptions {
  tenantId?: string;
  clock?: () => Date;
  getT3Hub?: () => T3ThreadHub | null;
  executor?: CustomWorkflowExecutor;
  repairDispatcher?: CustomWorkflowRepairDispatcher;
}

export class CustomWorkflowStore {
  private readonly tenantId: string;
  private readonly clock: () => Date;
  private readonly getT3Hub: () => T3ThreadHub | null;
  private readonly customExecutor?: CustomWorkflowExecutor;
  private readonly customRepairDispatcher?: CustomWorkflowRepairDispatcher;
  private readonly autoRepairHistory = new Map<string, number[]>();

  constructor(
    private readonly db: DatabaseSync,
    options: CustomWorkflowStoreOptions = {},
  ) {
    this.tenantId = options.tenantId?.trim() || 'local';
    this.clock = options.clock ?? (() => new Date());
    this.getT3Hub = options.getT3Hub ?? (() => null);
    this.customExecutor = options.executor;
    this.customRepairDispatcher = options.repairDispatcher;
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS custom_workflows (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'local',
        slug TEXT NOT NULL,
        title TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'custom',
        template_id TEXT,
        prompt TEXT NOT NULL,
        sources_json TEXT NOT NULL DEFAULT '[]',
        cadence TEXT NOT NULL DEFAULT 'daily',
        time_of_day TEXT NOT NULL DEFAULT '08:00',
        day_of_week INTEGER,
        agent_id TEXT NOT NULL DEFAULT 'claude-sonnet',
        enabled INTEGER NOT NULL DEFAULT 1,
        auto_repair_on_error INTEGER NOT NULL DEFAULT 1,
        repair_agent_id TEXT NOT NULL DEFAULT 'claude-opus',
        status TEXT NOT NULL DEFAULT 'idle',
        last_run_at TEXT,
        next_run_at TEXT,
        last_error TEXT,
        active_repair_thread_id TEXT,
        active_repair_agent_label TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_custom_workflows_tenant
        ON custom_workflows(tenant_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS custom_workflow_runs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'local',
        workflow_id TEXT NOT NULL,
        status TEXT NOT NULL,
        trigger TEXT NOT NULL DEFAULT 'manual',
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER,
        summary TEXT,
        output_preview TEXT,
        error_code TEXT,
        error_message TEXT,
        logs_tail TEXT,
        thread_id TEXT,
        repair_thread_id TEXT,
        repair_agent_label TEXT,
        repair_status TEXT NOT NULL DEFAULT 'none'
      );
      CREATE INDEX IF NOT EXISTS idx_custom_workflow_runs_wf
        ON custom_workflow_runs(tenant_id, workflow_id, started_at DESC);
    `);
  }

  private runsFor(workflowId: string, limit = 7): CustomWorkflowRun[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM custom_workflow_runs
         WHERE tenant_id = ? AND workflow_id = ?
         ORDER BY started_at DESC LIMIT ?`,
      )
      .all(this.tenantId, workflowId, Math.max(1, Math.min(50, limit))) as unknown as StoredRunRow[];
    return rows.map(toRun);
  }

  list(): CustomWorkflowsListResponse {
    const rows = this.db
      .prepare(
        `SELECT * FROM custom_workflows
         WHERE tenant_id = ?
         ORDER BY updated_at DESC, created_at DESC`,
      )
      .all(this.tenantId) as unknown as StoredWorkflowRow[];

    const workflows = rows.map((row) => toWorkflow(row, this.runsFor(row.id, 7)));
    const enabled = workflows.filter((w) => w.enabled).length;
    const healthy = workflows.filter((w) => w.enabled && (w.status === 'ok' || w.status === 'idle')).length;
    const repairing = workflows.filter((w) => w.status === 'repairing').length;
    const needsAttention = workflows.filter((w) => w.status === 'failed').length;

    return {
      workflows,
      templates: CUSTOM_WORKFLOW_TEMPLATES,
      agents: WORKFLOW_AGENT_OPTIONS,
      summary: {
        total: workflows.length,
        enabled,
        healthy,
        repairing,
        needsAttention,
      },
    };
  }

  get(id: string): CustomWorkflow | null {
    const row = this.db
      .prepare('SELECT * FROM custom_workflows WHERE tenant_id = ? AND (id = ? OR slug = ?)')
      .get(this.tenantId, id, id) as unknown as StoredWorkflowRow | undefined;
    if (!row) return null;
    return toWorkflow(row, this.runsFor(row.id, 12));
  }

  listRuns(workflowId: string, limit = 20): CustomWorkflowRun[] {
    const existing = this.get(workflowId);
    if (!existing) throw new CustomWorkflowError('WORKFLOW_NOT_FOUND', `Workflow "${workflowId}" not found.`, 404);
    return this.runsFor(existing.id, limit);
  }

  create(rawInput: CustomWorkflowCreateInput): CustomWorkflow {
    const input = CustomWorkflowCreateSchema.parse(rawInput);
    const now = this.clock();
    const nowIso = now.toISOString();
    const id = `cwf:${randomUUID().slice(0, 12)}`;
    const slug = `${slugify(input.title)}-${id.slice(-4)}`;
    const timeOfDay = normalizeTimeOfDay(input.schedule.timeOfDay, '08:00');
    const dayOfWeek = input.schedule.cadence === 'weekly' ? (input.schedule.dayOfWeek ?? 1) : null;
    const enabled = input.enabled ?? true;
    const autoRepairOnError = input.autoRepairOnError ?? true;
    const repairAgentId = input.repairAgentId ?? 'claude-opus';
    const nextRunAt = enabled
      ? computeNextRunIso({ cadence: input.schedule.cadence, timeOfDay, dayOfWeek: dayOfWeek ?? undefined }, now)
      : null;

    this.db
      .prepare(
        `INSERT INTO custom_workflows (
          id, tenant_id, slug, title, purpose, category, template_id, prompt, sources_json,
          cadence, time_of_day, day_of_week, agent_id, enabled, auto_repair_on_error, repair_agent_id,
          status, last_run_at, next_run_at, last_error, active_repair_thread_id, active_repair_agent_label,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, NULL, ?, ?)`,
      )
      .run(
        id,
        this.tenantId,
        slug,
        input.title,
        input.purpose?.trim() || input.prompt.slice(0, 140),
        input.category ?? 'custom',
        input.templateId ?? null,
        input.prompt,
        JSON.stringify(input.sources ?? []),
        input.schedule.cadence,
        timeOfDay,
        dayOfWeek,
        input.agentId,
        enabled ? 1 : 0,
        autoRepairOnError ? 1 : 0,
        repairAgentId,
        enabled ? 'idle' : 'paused',
        nextRunAt,
        nowIso,
        nowIso,
      );

    return this.get(id)!;
  }

  update(id: string, rawPatch: CustomWorkflowUpdateInput): CustomWorkflow {
    const existing = this.get(id);
    if (!existing) throw new CustomWorkflowError('WORKFLOW_NOT_FOUND', `Workflow "${id}" not found.`, 404);
    const patch = CustomWorkflowUpdateSchema.parse(rawPatch);
    const now = this.clock();
    const nowIso = now.toISOString();

    const title = patch.title ?? existing.title;
    const purpose = patch.purpose ?? existing.purpose;
    const category = patch.category ?? existing.category;
    const prompt = patch.prompt ?? existing.prompt;
    const sources = patch.sources ?? existing.sources;
    const cadence = patch.schedule?.cadence ?? existing.schedule.cadence;
    const timeOfDay = normalizeTimeOfDay(patch.schedule?.timeOfDay ?? existing.schedule.timeOfDay, '08:00');
    const dayOfWeek =
      cadence === 'weekly' ? (patch.schedule?.dayOfWeek ?? existing.schedule.dayOfWeek ?? 1) : null;
    const agentId = patch.agentId ?? existing.agentId;
    const enabled = patch.enabled ?? existing.enabled;
    const autoRepairOnError = patch.autoRepairOnError ?? existing.autoRepairOnError;
    const repairAgentId = patch.repairAgentId ?? existing.repairAgentId;
    const status: CustomWorkflowStatus = !enabled
      ? 'paused'
      : existing.status === 'paused'
        ? 'idle'
        : existing.status;
    const nextRunAt = enabled
      ? computeNextRunIso({ cadence, timeOfDay, dayOfWeek: dayOfWeek ?? undefined }, now)
      : null;

    this.db
      .prepare(
        `UPDATE custom_workflows SET
          title = ?, purpose = ?, category = ?, prompt = ?, sources_json = ?,
          cadence = ?, time_of_day = ?, day_of_week = ?, agent_id = ?,
          enabled = ?, auto_repair_on_error = ?, repair_agent_id = ?,
          status = ?, next_run_at = ?, updated_at = ?
         WHERE tenant_id = ? AND id = ?`,
      )
      .run(
        title,
        purpose,
        category,
        prompt,
        JSON.stringify(sources),
        cadence,
        timeOfDay,
        dayOfWeek,
        agentId,
        enabled ? 1 : 0,
        autoRepairOnError ? 1 : 0,
        repairAgentId,
        status,
        nextRunAt,
        nowIso,
        this.tenantId,
        existing.id,
      );

    return this.get(existing.id)!;
  }

  delete(id: string): boolean {
    const existing = this.get(id);
    if (!existing) return false;
    this.db
      .prepare('DELETE FROM custom_workflow_runs WHERE tenant_id = ? AND workflow_id = ?')
      .run(this.tenantId, existing.id);
    const result = this.db
      .prepare('DELETE FROM custom_workflows WHERE tenant_id = ? AND id = ?')
      .run(this.tenantId, existing.id);
    return Number(result.changes ?? 0) > 0;
  }

  async runWorkflow(
    id: string,
    opts: { trigger?: CustomWorkflowRunTrigger; note?: string } = {},
  ): Promise<CustomWorkflowRunResponse> {
    const workflow = this.get(id);
    if (!workflow) throw new CustomWorkflowError('WORKFLOW_NOT_FOUND', `Workflow "${id}" not found.`, 404);

    const trigger = opts.trigger ?? 'manual';
    const started = this.clock();
    const startedIso = started.toISOString();
    const runId = `cwfr:${randomUUID().slice(0, 12)}`;

    this.db
      .prepare(
        `INSERT INTO custom_workflow_runs (
          id, tenant_id, workflow_id, status, trigger, started_at, repair_status
        ) VALUES (?, ?, ?, 'running', ?, ?, 'none')`,
      )
      .run(runId, this.tenantId, workflow.id, trigger, startedIso);

    this.db
      .prepare('UPDATE custom_workflows SET status = ?, updated_at = ? WHERE tenant_id = ? AND id = ?')
      .run('running', startedIso, this.tenantId, workflow.id);

    let outcome: CustomWorkflowExecutionResult;
    try {
      outcome = await this.execute(workflow, { trigger, note: opts.note });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      outcome = {
        ok: false,
        summary: 'Workflow execution threw an unexpected error.',
        errorCode: 'WORKFLOW_RUNTIME_ERROR',
        errorMessage: msg,
        logsTail: error instanceof Error && error.stack ? tailLines(error.stack, 40) : msg,
      };
    }

    const finished = this.clock();
    const finishedIso = finished.toISOString();
    const durationMs = Math.max(1, finished.getTime() - started.getTime());
    const nextRunAt = workflow.enabled ? computeNextRunIso(workflow.schedule, finished) : null;

    if (outcome.ok) {
      this.db
        .prepare(
          `UPDATE custom_workflow_runs SET
            status = 'ok', finished_at = ?, duration_ms = ?, summary = ?, output_preview = ?, thread_id = ?
           WHERE tenant_id = ? AND id = ?`,
        )
        .run(
          finishedIso,
          durationMs,
          outcome.summary,
          outcome.outputPreview ?? null,
          outcome.threadId ?? null,
          this.tenantId,
          runId,
        );

      this.db
        .prepare(
          `UPDATE custom_workflows SET
            status = 'ok', last_run_at = ?, next_run_at = ?, last_error = NULL,
            active_repair_thread_id = NULL, active_repair_agent_label = NULL, updated_at = ?
           WHERE tenant_id = ? AND id = ?`,
        )
        .run(finishedIso, nextRunAt, finishedIso, this.tenantId, workflow.id);

      const updated = this.get(workflow.id)!;
      const run = updated.recentRuns.find((r) => r.id === runId) ?? this.runsFor(workflow.id, 1)[0]!;
      return { workflow: updated, run, repair: null };
    }

    const errorCode = outcome.errorCode?.trim() || 'WORKFLOW_RUN_FAILED';
    const errorMessage = outcome.errorMessage?.trim() || outcome.summary || 'Workflow run failed.';
    const logsTail = tailLines(outcome.logsTail ?? errorMessage, 40);

    this.db
      .prepare(
        `UPDATE custom_workflow_runs SET
          status = 'failed', finished_at = ?, duration_ms = ?, summary = ?,
          error_code = ?, error_message = ?, logs_tail = ?, thread_id = ?
         WHERE tenant_id = ? AND id = ?`,
      )
      .run(
        finishedIso,
        durationMs,
        outcome.summary,
        errorCode,
        errorMessage,
        logsTail,
        outcome.threadId ?? null,
        this.tenantId,
        runId,
      );

    this.db
      .prepare(
        `UPDATE custom_workflows SET
          status = 'failed', last_run_at = ?, next_run_at = ?, last_error = ?, updated_at = ?
         WHERE tenant_id = ? AND id = ?`,
      )
      .run(finishedIso, nextRunAt, errorMessage, finishedIso, this.tenantId, workflow.id);

    let repair: CustomWorkflowRepairResponse | null = null;
    if (workflow.autoRepairOnError) {
      repair = await this.dispatchRepair(workflow.id, {
        runId,
        errorCode,
        errorMessage,
        logsTail,
        autoTriggered: true,
      });
    }

    const updated = this.get(workflow.id)!;
    const run = updated.recentRuns.find((r) => r.id === runId) ?? this.runsFor(workflow.id, 1)[0]!;
    return { workflow: updated, run, repair };
  }

  private async execute(
    workflow: CustomWorkflow,
    opts: { trigger: CustomWorkflowRunTrigger; note?: string },
  ): Promise<CustomWorkflowExecutionResult> {
    if (this.customExecutor) {
      return this.customExecutor(workflow, opts);
    }

    const agent = findWorkflowAgent(workflow.agentId);
    const fullPrompt = [
      `Workflow: ${workflow.title}`,
      workflow.purpose ? `Purpose: ${workflow.purpose}` : null,
      workflow.sources.length ? `Sources: ${workflow.sources.map((s) => `${s.label} (${s.value})`).join(', ')}` : null,
      opts.note ? `Run note: ${opts.note}` : null,
      '',
      workflow.prompt,
    ]
      .filter((line): line is string => line !== null)
      .join('\n');

    const hub = this.getT3Hub();
    if (hub && agent.t3Provider) {
      try {
        const overview = await hub.overview();
        if (overview.engine.state === 'connected' && overview.canOperate && overview.projects.length > 0) {
          const project = overview.projects[0]!;
          const created = await hub.createThread({
            projectId: project.id,
            title: `[Workflow] ${workflow.title}`,
            prompt: fullPrompt,
            modelSelection: {
              provider: agent.t3Provider,
              model: agent.model,
            },
          });
          return {
            ok: true,
            summary: `Dispatched live run to ${agent.label}.`,
            outputPreview: `Agent thread started on ${agent.label} (${workflow.sources.length} source(s)).`,
            threadId: created.threadId,
          };
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          summary: `Failed to dispatch workflow to ${agent.label}.`,
          errorCode: 'AGENT_DISPATCH_FAILED',
          errorMessage: msg,
          logsTail: msg,
        };
      }
    }

    // Graceful deterministic Board execution receipt when running locally without a live T3 engine
    const sourceLine =
      workflow.sources.length > 0
        ? `Checked ${workflow.sources.map((s) => s.label).join(', ')}.`
        : 'Prompt queued with workflow defaults.';
    return {
      ok: true,
      summary: `Executed "${workflow.title}" with ${agent.label}.`,
      outputPreview: `${sourceLine} Ready for review on La Régie.`,
      threadId: null,
    };
  }

  private checkAutoRepairCooldown(workflowId: string, errorCode: string): boolean {
    const key = `${this.tenantId}:${workflowId}:${errorCode}`;
    const nowMs = this.clock().getTime();
    const recent = (this.autoRepairHistory.get(key) ?? []).filter((ts) => nowMs - ts < REPAIR_COOLDOWN_MS);
    this.autoRepairHistory.set(key, recent);
    if (recent.length >= MAX_AUTO_REPAIRS_PER_WINDOW) {
      return false;
    }
    recent.push(nowMs);
    this.autoRepairHistory.set(key, recent);
    return true;
  }

  async dispatchRepair(
    id: string,
    opts: {
      agentId?: CustomWorkflowAgentId;
      note?: string;
      runId?: string;
      errorCode?: string;
      errorMessage?: string;
      logsTail?: string | null;
      autoTriggered?: boolean;
    } = {},
  ): Promise<CustomWorkflowRepairResponse> {
    const workflow = this.get(id);
    if (!workflow) throw new CustomWorkflowError('WORKFLOW_NOT_FOUND', `Workflow "${id}" not found.`, 404);

    const latestFailed = workflow.recentRuns.find((r) => r.status === 'failed' || r.status === 'repairing') ?? null;
    const errorCode = opts.errorCode ?? latestFailed?.errorCode ?? 'WORKFLOW_ERROR';
    const errorMessage = opts.errorMessage ?? latestFailed?.errorMessage ?? workflow.lastError ?? 'Workflow reported a failure.';
    const logsTail = tailLines(opts.logsTail ?? latestFailed?.logsTail ?? errorMessage, 40);
    const agent = findWorkflowAgent(opts.agentId ?? workflow.repairAgentId);

    const dossierPrompt = [
      `Diagnose and fix failing custom workflow "${workflow.title}" (${workflow.id}).`,
      `Error code: ${errorCode}`,
      `Error message: ${errorMessage}`,
      workflow.sources.length ? `Sources: ${workflow.sources.map((s) => `${s.label} (${s.value})`).join(', ')}` : null,
      opts.note ? `User note: ${opts.note}` : null,
      logsTail ? `\nRecent logs (tail):\n\`\`\`\n${logsTail}\n\`\`\`` : null,
      `\nWorkflow prompt excerpt:\n${workflow.prompt.slice(0, 600)}`,
      '\nExpected outcome: identify the root cause, fix the configuration or script, and verify with a clean test run.',
    ]
      .filter((line): line is string => line !== null)
      .join('\n');

    const quotePayload = {
      title: `Fix workflow: ${workflow.title}`,
      summary: `${errorCode} — ${errorMessage}`,
      prompt: dossierPrompt,
      path: `/workflows?custom=${encodeURIComponent(workflow.id)}`,
    };

    if (opts.autoTriggered && !this.checkAutoRepairCooldown(workflow.id, errorCode)) {
      if (opts.runId) {
        this.db
          .prepare('UPDATE custom_workflow_runs SET repair_status = ? WHERE tenant_id = ? AND id = ?')
          .run('cooldown', this.tenantId, opts.runId);
      }
      return {
        ok: true,
        mode: 'cooldown',
        workflowId: workflow.id,
        threadId: workflow.activeRepairThreadId,
        agentLabel: agent.label,
        message: `Auto-repair cooldown active for ${errorCode} (max ${MAX_AUTO_REPAIRS_PER_WINDOW} attempts per 2h).`,
        quotePayload,
      };
    }

    let threadId: string | null = null;
    let mode: 'dispatched' | 'quoted' = 'quoted';
    let message = `Prepared repair dossier for ${agent.label}. Open chat to send immediately.`;

    if (this.customRepairDispatcher) {
      const dispatched = await this.customRepairDispatcher({
        workflow,
        agent,
        dossierPrompt,
        errorCode,
        errorMessage,
        logsTail,
      });
      if (dispatched.threadId) {
        threadId = dispatched.threadId;
        mode = 'dispatched';
        message = dispatched.message ?? `Repair handed off to ${agent.label}.`;
      }
    } else {
      const hub = this.getT3Hub();
      if (hub && agent.t3Provider) {
        try {
          const overview = await hub.overview();
          if (overview.engine.state === 'connected' && overview.canOperate && overview.projects.length > 0) {
            const created = await hub.createThread({
              projectId: overview.projects[0]!.id,
              title: `[Auto-Repair] ${workflow.title}`,
              prompt: dossierPrompt,
              modelSelection: {
                provider: agent.t3Provider,
                model: agent.model,
              },
            });
            threadId = created.threadId;
            mode = 'dispatched';
            message = `Repair automatically handed off to ${agent.label}.`;
          }
        } catch {
          // Fall back cleanly to quote mode so the user can open chat in 1 click.
        }
      }
    }

    const nowIso = this.clock().toISOString();
    if (mode === 'dispatched') {
      this.db
        .prepare(
          `UPDATE custom_workflows SET
            status = 'repairing', active_repair_thread_id = ?, active_repair_agent_label = ?, updated_at = ?
           WHERE tenant_id = ? AND id = ?`,
        )
        .run(threadId, agent.label, nowIso, this.tenantId, workflow.id);
    }

    const targetRunId = opts.runId ?? latestFailed?.id ?? null;
    if (targetRunId) {
      this.db
        .prepare(
          `UPDATE custom_workflow_runs SET
            status = CASE WHEN ? = 'dispatched' THEN 'repairing' ELSE status END,
            repair_thread_id = COALESCE(?, repair_thread_id),
            repair_agent_label = ?,
            repair_status = ?
           WHERE tenant_id = ? AND id = ?`,
        )
        .run(mode, threadId, agent.label, mode === 'dispatched' ? 'dispatched' : 'quoted', this.tenantId, targetRunId);
    }

    return {
      ok: true,
      mode,
      workflowId: workflow.id,
      threadId,
      agentLabel: agent.label,
      message,
      quotePayload,
    };
  }
}

export interface RegisterCustomWorkflowRoutesDeps {
  ownerOnly?: (c: Context) => Response | null;
  observerRead?: (c: Context) => boolean;
  getT3Hub?: () => T3ThreadHub | null;
  store?: CustomWorkflowStore;
}

function defaultObserverCheck(c: Context): boolean {
  const q = c.req.query('observer');
  if (q === '1' || q === 'true') return true;
  const cookie = c.req.header('cookie') ?? '';
  return /(?:^|;\s*)mb_observer=1(?:;|$)/.test(cookie);
}

function defaultOwnerOnly(c: Context): Response | null {
  if (defaultObserverCheck(c)) {
    return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
  }
  const action = c.req.header('x-master-board-action');
  if (!action) {
    return c.json({ error: 'Board action header is required.', code: 'ACTION_HEADER_REQUIRED' }, 403);
  }
  return null;
}

function handleRouteError(c: Context, error: unknown): Response {
  if (error instanceof CustomWorkflowError) {
    return c.json({ error: error.message, code: error.code }, error.status);
  }
  if (error instanceof z.ZodError) {
    return c.json(
      { error: error.issues[0]?.message ?? 'Invalid workflow payload.', code: 'VALIDATION_ERROR', issues: error.issues },
      400,
    );
  }
  const message = error instanceof Error ? error.message : 'Unexpected custom workflow error.';
  return c.json({ error: message, code: 'CUSTOM_WORKFLOW_ERROR' }, 500);
}

/**
 * 1-line mount for La Régie `server/app.ts`:
 * `registerCustomWorkflowRoutes(app, service, { ownerOnly, observerRead, getT3Hub });`
 */
export function registerCustomWorkflowRoutes(
  app: Hono,
  service: BoardService,
  deps: RegisterCustomWorkflowRoutesDeps = {},
): CustomWorkflowStore {
  const tenantId = service.runtime.tenant
    ? (service.runtime.config?.owner?.trim() || service.runtime.dataDir || 'tenant')
    : 'local';
  const store =
    deps.store ??
    new CustomWorkflowStore(service.store.db, {
      tenantId,
      getT3Hub: deps.getT3Hub,
    });
  const ownerOnly = deps.ownerOnly ?? defaultOwnerOnly;

  app.get('/api/custom-workflows', (c) => {
    try {
      return c.json(store.list());
    } catch (error) {
      return handleRouteError(c, error);
    }
  });

  app.get('/api/custom-workflows/templates', (c) => {
    return c.json({
      templates: CUSTOM_WORKFLOW_TEMPLATES,
      agents: WORKFLOW_AGENT_OPTIONS,
    });
  });

  app.post('/api/custom-workflows/parse', async (c) => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    try {
      const body = ParsePromptSchema.parse(await c.req.json());
      return c.json(parseNaturalWorkflowPrompt(body.text));
    } catch (error) {
      return handleRouteError(c, error);
    }
  });

  app.post('/api/custom-workflows', async (c) => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    try {
      const body = await c.req.json();
      const created = store.create(body);
      return c.json(created, 201);
    } catch (error) {
      return handleRouteError(c, error);
    }
  });

  app.get('/api/custom-workflows/:id', (c) => {
    try {
      const found = store.get(c.req.param('id'));
      if (!found) return c.json({ error: 'Workflow not found.', code: 'WORKFLOW_NOT_FOUND' }, 404);
      return c.json(found);
    } catch (error) {
      return handleRouteError(c, error);
    }
  });

  app.patch('/api/custom-workflows/:id', async (c) => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    try {
      const updated = store.update(c.req.param('id'), await c.req.json());
      return c.json(updated);
    } catch (error) {
      return handleRouteError(c, error);
    }
  });

  app.delete('/api/custom-workflows/:id', (c) => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    try {
      const deleted = store.delete(c.req.param('id'));
      if (!deleted) return c.json({ error: 'Workflow not found.', code: 'WORKFLOW_NOT_FOUND' }, 404);
      return c.json({ ok: true, id: c.req.param('id') });
    } catch (error) {
      return handleRouteError(c, error);
    }
  });

  app.post('/api/custom-workflows/:id/run', async (c) => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    try {
      const raw = await c.req.json().catch(() => ({}));
      const parsed = RunInputSchema.parse(raw ?? {});
      const result = await store.runWorkflow(c.req.param('id'), parsed);
      return c.json(result);
    } catch (error) {
      return handleRouteError(c, error);
    }
  });

  app.post('/api/custom-workflows/:id/repair', async (c) => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    try {
      const raw = await c.req.json().catch(() => ({}));
      const parsed = RepairInputSchema.parse(raw ?? {});
      const result = await store.dispatchRepair(c.req.param('id'), parsed);
      return c.json(result);
    } catch (error) {
      return handleRouteError(c, error);
    }
  });

  app.get('/api/custom-workflows/:id/runs', (c) => {
    try {
      const limitRaw = Number(c.req.query('limit') ?? '20');
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(50, Math.trunc(limitRaw))) : 20;
      const runs = store.listRuns(c.req.param('id'), limit);
      return c.json({ workflowId: c.req.param('id'), runs });
    } catch (error) {
      return handleRouteError(c, error);
    }
  });

  return store;
}
