import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { z } from 'zod';
import {
  TICKET_RUN_EXECUTION_MODES,
  TICKET_RUN_TARGET_KINDS,
  buildClearTicketSpecPrompt,
  type TicketRunExecutionMode,
  type TicketRunInput,
  type TicketRunModelSelection,
  type TicketRunRecord,
  type TicketRunStatus,
  type TicketRunTargetKind,
  type TicketRunTargetsSnapshot,
} from '../shared/ticket-runs';
import type { BoardService } from './service';
import type { T3ThreadHub } from './t3-threads';

const ModelSelectionSchema = z
  .object({
    provider: z.string().trim().min(1).max(80).optional(),
    instanceId: z.string().trim().min(1).max(200).optional(),
    model: z.string().trim().min(1).max(200),
    options: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const TicketRunInputSchema = z
  .object({
    requestId: z.string().uuid().optional(),
    targetKind: z.enum([...TICKET_RUN_TARGET_KINDS, 'creator']),
    message: z.string().trim().max(4000).optional(),
    targetId: z.string().trim().max(240).nullable().optional(),
    targetLabel: z.string().trim().max(160).nullable().optional(),
    executionMode: z.enum(TICKET_RUN_EXECUTION_MODES).optional(),
    modelSelection: ModelSelectionSchema.nullable().optional(),
    scheduledFor: z.string().trim().max(64).nullable().optional(),
    spec: z.string().max(20_000).nullable().optional(),
    ticketTitle: z.string().trim().max(240).nullable().optional(),
    projectName: z.string().trim().max(160).nullable().optional(),
    due: z.string().trim().max(32).nullable().optional(),
  })
  .strict();

interface TicketRunRow {
  id: string;
  request_id: string;
  ticket_id: string;
  ticket_title: string;
  ticket_body: string;
  project_name: string | null;
  due: string | null;
  github_url: string | null;
  target_kind: TicketRunTargetKind;
  target_id: string | null;
  target_label: string;
  execution_mode: TicketRunExecutionMode;
  model_selection_json: string | null;
  scheduled_for: string | null;
  status: TicketRunStatus;
  dispatched_url: string | null;
  dispatched_thread_id: string | null;
  error: string | null;
  created_at: string;
  dispatched_at: string | null;
  updated_at: string;
}

function toRecord(row: TicketRunRow): TicketRunRecord {
  let modelSelection: TicketRunModelSelection | null = null;
  if (row.model_selection_json) {
    try {
      modelSelection = JSON.parse(row.model_selection_json) as TicketRunModelSelection;
    } catch {
      modelSelection = null;
    }
  }
  return {
    id: row.id,
    requestId: row.request_id,
    ticketId: row.ticket_id,
    ticketTitle: row.ticket_title,
    projectName: row.project_name,
    targetKind: row.target_kind,
    targetId: row.target_id,
    targetLabel: row.target_label,
    executionMode: row.execution_mode,
    modelSelection,
    scheduledFor: row.scheduled_for,
    status: row.status,
    dispatchedUrl: row.dispatched_url?.startsWith('/t3/threads/') && row.dispatched_thread_id
      ? '/agents/' + encodeURIComponent(row.dispatched_thread_id) : row.dispatched_url,
    dispatchedThreadId: row.dispatched_thread_id,
    error: row.error,
    createdAt: row.created_at,
    dispatchedAt: row.dispatched_at,
    updatedAt: row.updated_at,
  };
}

export class TicketRunError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = 'TicketRunError';
  }
}

export function normalizeScheduledIso(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  // Support calendar date only (`YYYY-MM-DD`) by scheduling at 09:00 local time
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T09:00:00` : trimmed;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) {
    throw new TicketRunError('TICKET_RUN_INVALID_DATE', `Invalid schedule date: ${raw}`, 400);
  }
  return new Date(ms).toISOString();
}

export class TicketRunsStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly clock: () => Date = () => new Date(),
  ) {
    const schema = this.db.prepare("SELECT sql FROM sqlite_master WHERE name='ticket_runs'").get();
    const migrate = schema && !String(schema.sql).includes("'session'");
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (migrate) this.db.exec('ALTER TABLE ticket_runs RENAME TO ticket_runs_previous');
      this.db.exec(`CREATE TABLE IF NOT EXISTS ticket_runs(
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL UNIQUE,
        ticket_id TEXT NOT NULL,
        ticket_title TEXT NOT NULL,
        ticket_body TEXT NOT NULL DEFAULT '',
        project_name TEXT,
        due TEXT,
        github_url TEXT,
        target_kind TEXT NOT NULL CHECK(target_kind IN ('t3-new','t3-thread','role','room','session')),
        target_id TEXT,
        target_label TEXT NOT NULL,
        execution_mode TEXT NOT NULL DEFAULT 'direct' CHECK(execution_mode IN ('direct','subagent')),
        model_selection_json TEXT,
        scheduled_for TEXT,
        status TEXT NOT NULL CHECK(status IN ('scheduled','running','dispatched','failed','cancelled')),
        dispatched_url TEXT,
        dispatched_thread_id TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        dispatched_at TEXT,
        updated_at TEXT NOT NULL
      );`);
      if (migrate) this.db.exec('INSERT INTO ticket_runs SELECT * FROM ticket_runs_previous; DROP TABLE ticket_runs_previous');
      this.db.exec(`CREATE INDEX IF NOT EXISTS idx_ticket_runs_ticket ON ticket_runs(ticket_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ticket_runs_sched ON ticket_runs(status, scheduled_for);
      `);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  get(id: string): TicketRunRecord | null {
    const row = this.db.prepare('SELECT * FROM ticket_runs WHERE id=?').get(id) as unknown as TicketRunRow | undefined;
    return row ? toRecord(row) : null;
  }

  getRow(id: string): TicketRunRow | null {
    const row = this.db.prepare('SELECT * FROM ticket_runs WHERE id=?').get(id) as unknown as TicketRunRow | undefined;
    return row ?? null;
  }

  byRequestId(requestId: string): TicketRunRecord | null {
    const row = this.db.prepare('SELECT * FROM ticket_runs WHERE request_id=?').get(requestId) as unknown as TicketRunRow | undefined;
    return row ? toRecord(row) : null;
  }

  list(options: { ticketId?: string; activeOnly?: boolean; limit?: number } = {}): TicketRunRecord[] {
    const limit = Math.max(1, Math.min(200, options.limit ?? 80));
    if (options.ticketId) {
      const rows = this.db
        .prepare('SELECT * FROM ticket_runs WHERE ticket_id=? ORDER BY created_at DESC LIMIT ?')
        .all(options.ticketId, limit) as unknown as TicketRunRow[];
      return rows.map(toRecord);
    }
    if (options.activeOnly) {
      const rows = this.db
        .prepare("SELECT * FROM ticket_runs WHERE status IN ('scheduled','running','dispatched') ORDER BY created_at DESC LIMIT ?")
        .all(limit) as unknown as TicketRunRow[];
      return rows.map(toRecord);
    }
    const rows = this.db
      .prepare('SELECT * FROM ticket_runs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as unknown as TicketRunRow[];
    return rows.map(toRecord);
  }

  create(params: {
    requestId: string;
    ticketId: string;
    ticketTitle: string;
    ticketBody: string;
    projectName: string | null;
    due: string | null;
    githubUrl: string | null;
    targetKind: TicketRunTargetKind;
    targetId: string | null;
    targetLabel: string;
    executionMode: TicketRunExecutionMode;
    modelSelection: TicketRunModelSelection | null;
    scheduledFor: string | null;
    status: TicketRunStatus;
  }): { record: TicketRunRecord; created: boolean } {
    const existing = this.byRequestId(params.requestId);
    if (existing) return { record: existing, created: false };

    const id = `trun:${randomUUID()}`;
    const now = this.clock().toISOString();
    this.db
      .prepare(
        `INSERT INTO ticket_runs(
          id, request_id, ticket_id, ticket_title, ticket_body, project_name, due, github_url,
          target_kind, target_id, target_label, execution_mode, model_selection_json,
          scheduled_for, status, dispatched_url, dispatched_thread_id, error, created_at, dispatched_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,?,NULL,?)`,
      )
      .run(
        id,
        params.requestId,
        params.ticketId,
        params.ticketTitle,
        params.ticketBody,
        params.projectName,
        params.due,
        params.githubUrl,
        params.targetKind,
        params.targetId,
        params.targetLabel,
        params.executionMode,
        params.modelSelection ? JSON.stringify(params.modelSelection) : null,
        params.scheduledFor,
        params.status,
        now,
        now,
      );
    return { record: this.get(id)!, created: true };
  }

  dueScheduled(nowIso = this.clock().toISOString()): TicketRunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM ticket_runs WHERE status='scheduled' AND scheduled_for IS NOT NULL AND scheduled_for <= ? ORDER BY scheduled_for ASC LIMIT 20")
      .all(nowIso) as unknown as TicketRunRow[];
    return rows.map(toRecord);
  }

  claimForExecution(id: string): boolean {
    const now = this.clock().toISOString();
    const res = this.db
      .prepare("UPDATE ticket_runs SET status='running', error=NULL, updated_at=? WHERE id=? AND status IN ('scheduled','failed')")
      .run(now, id);
    return Number(res.changes ?? 0) > 0;
  }

  markDispatched(id: string, details: { url: string | null; threadId?: string | null; targetLabel?: string }): TicketRunRecord {
    const now = this.clock().toISOString();
    this.db
      .prepare(
        `UPDATE ticket_runs
         SET status='dispatched',
             dispatched_url=?,
             dispatched_thread_id=?,
             target_label=COALESCE(?, target_label),
             error=NULL,
             dispatched_at=?,
             updated_at=?
         WHERE id=?`,
      )
      .run(details.url, details.threadId ?? null, details.targetLabel ?? null, now, now, id);
    return this.get(id)!;
  }

  markFailed(id: string, message: string): TicketRunRecord {
    const now = this.clock().toISOString();
    this.db
      .prepare("UPDATE ticket_runs SET status='failed', error=?, updated_at=? WHERE id=?")
      .run(message.slice(0, 600), now, id);
    return this.get(id)!;
  }

  cancel(id: string): TicketRunRecord {
    const existing = this.get(id);
    if (!existing) throw new TicketRunError('TICKET_RUN_NOT_FOUND', 'Scheduled run not found.', 404);
    if (existing.status !== 'scheduled' && existing.status !== 'failed') {
      throw new TicketRunError('TICKET_RUN_NOT_CANCELLABLE', `Cannot cancel a run in status "${existing.status}".`, 409);
    }
    const now = this.clock().toISOString();
    this.db
      .prepare("UPDATE ticket_runs SET status='cancelled', updated_at=? WHERE id=?")
      .run(now, id);
    return this.get(id)!;
  }
}

const ROLE_LABELS: Record<'coach' | 'tutor' | 'editor', string> = {
  coach: 'Coach',
  tutor: 'Tutor',
  editor: 'Skills editor',
};

function parseRoleId(raw: string | null | undefined): 'coach' | 'tutor' | 'editor' | null {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === 'coach' || v === 'role:coach') return 'coach';
  if (v === 'tutor' || v === 'tuteur' || v === 'role:tutor') return 'tutor';
  if (v === 'editor' || v === 'skills editor' || v === 'skills-editor' || v === 'role:editor') return 'editor';
  return null;
}

// A native session can belong to a T3 conversation. Only a unique provider binding identifies it.
export function boundTicketThread(home: string, sessionId: string): string | null {
  if (sessionId.startsWith('t3:')) return sessionId.slice(3);
  const match = /^(codex|claude|gemini):(.+)$/.exec(sessionId);
  if (!match) return null;
  const driver = { codex: 'codex', claude: 'claudeAgent', gemini: 'antigravity' }[match[1]!];
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(join(home, '.t3/userdata/statev2.sqlite'), { readOnly: true, timeout: 250 });
    const rows = db.prepare(`SELECT DISTINCT thread_id FROM orchestration_v2_projection_provider_threads
      WHERE driver=? AND json_extract(payload_json,'$.nativeThreadRef.nativeId')=? LIMIT 2`).all(driver!, match[2]!);
    if (rows.length > 1) throw new TicketRunError('TICKET_CREATOR_AMBIGUOUS', 'The creator has multiple conversations.', 409);
    return rows.length ? String(rows[0]!.thread_id) : null;
  } catch (error) {
    if (error instanceof TicketRunError) throw error;
    if ((error as { errcode?: number }).errcode === 14) return null;
    throw error;
  } finally { db?.close(); }
}

export class TicketRunDispatcher {
  private draining = false;

  constructor(
    private readonly service: BoardService,
    private readonly store: TicketRunsStore,
    private readonly getT3Hub: () => T3ThreadHub | null,
    private readonly boardBaseUrl: () => string,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async creator(ticketId: string) {
    const row = ticketId.startsWith('todo:') ? this.service.workBoard.list().find(row => row.id === ticketId) : undefined;
    if (row?.createdBy) return { ...row.createdBy, runMode: row.runMode ?? 'direct' as const };
    const author = this.service.work.creatorAssignment(ticketId);
    if (!author) return null;
    return { sessionId: author.sessionId, name: await this.service.recorderName(author.sessionId), runMode: author.creatorRunMode! };
  }

  async targets(ticketId?: string): Promise<TicketRunTargetsSnapshot> {
    const roles = this.service.personalAgents.all().map((r) => ({
      role: r.role,
      label: ROLE_LABELS[r.role],
      status: r.status,
      enabled: r.enabled,
      url: `/roles/${r.role}`,
    }));

    const rooms = this.service.rooms
      .list()
      .filter((r) => r.status === 'open')
      .slice(0, 12)
      .map((r) => ({
        id: r.id,
        title: r.title,
        messageCount: r.messageCount ?? 0,
        members: r.members.map((m) => m.name),
        url: `/agents/rooms?room=${encodeURIComponent(r.id)}`,
      }));

    let t3Connected = false;
    let t3CanOperate = false;
    let t3Message: string | null = null;
    let t3Projects: TicketRunTargetsSnapshot['t3Projects'] = [];
    let t3Providers: TicketRunTargetsSnapshot['t3Providers'] = [];
    let t3Threads: TicketRunTargetsSnapshot['t3Threads'] = [];

    const hub = this.getT3Hub();
    if (hub) {
      try {
        const overview = await hub.overview();
        if (overview.engine.state === 'connected') {
          t3Connected = true;
          t3CanOperate = overview.canOperate;
          t3Projects = overview.projects.map((p) => ({ id: p.id, title: p.title }));
          t3Providers = overview.providers
            .filter((p) => p.enabled && p.models.length > 0)
            .map((p) => ({
              id: p.id,
              provider: p.provider,
              label: p.label || p.provider,
              enabled: p.enabled,
              models: p.models.slice(0, 12).map((m) => ({ slug: m.slug, name: m.name })),
            }));
          t3Threads = overview.threads
            .filter((t) => !t.archived)
            .slice(0, 18)
            .map((t) => ({
              id: t.id,
              title: t.title,
              projectId: t.projectId ?? '',
              projectName: t.projectName,
              provider: t.provider ?? 'unknown',
              model: t.model,
              working: t.working,
              waitingForApproval: t.waitingForApproval,
              updatedAt: t.updatedAt ?? '',
              url: `/t3/threads/${encodeURIComponent(t.id)}`,
            }));
        } else {
          t3Message = overview.engine.message;
        }
      } catch (error) {
        t3Message = error instanceof Error ? error.message : String(error);
      }
    } else {
      t3Message = 'T3 Code hub not attached.';
    }

    return {
      roles,
      rooms,
      t3Connected,
      t3CanOperate,
      t3Message,
      ...(ticketId ? { creator: await this.creator(ticketId) } : {}),
      sessions: this.service.mainAgents?.snapshot().entries.filter(e => e.backing.kind === 'session' && !e.unavailableReason).map(e => ({ id: e.sessionId, label: e.label })) ?? [],
      t3Projects,
      t3Providers,
      t3Threads,
    };
  }

  private async resolveTicketMeta(ticketId: string, input: TicketRunInput): Promise<{
    ticketId: string;
    title: string;
    body: string;
    projectName: string | null;
    status: string | null;
    due: string | null;
    githubUrl: string | null;
    isLocalTask: boolean;
  }> {
    const cleanId = ticketId.trim();
    const localTasks = this.service.store.tasks();
    const localTask = localTasks.find((t) => t.id === cleanId || t.aliases?.includes(cleanId));
    if (localTask) {
      const localProjects = this.service.store.workProjects.snapshot().projects;
      const proj = localTask.localProjectId ? localProjects.find((p) => p.id === localTask.localProjectId) : null;
      return {
        ticketId: localTask.id,
        title: input.ticketTitle?.trim() || localTask.title,
        body: input.spec !== undefined && input.spec !== null ? input.spec : localTask.body,
        projectName: input.projectName?.trim() || proj?.title || null,
        status: localTask.status,
        due: input.due !== undefined ? input.due : localTask.due ?? null,
        githubUrl: null,
        isLocalTask: true,
      };
    }

    // Check WorkBoard todos
    const todoRow = this.service.workBoard.list().find((r) => r.id === cleanId);
    if (todoRow) {
      const localProjects = this.service.store.workProjects.snapshot().projects;
      const proj = todoRow.projectId ? localProjects.find((p) => p.id === todoRow.projectId) : null;
      return {
        ticketId: todoRow.id,
        title: input.ticketTitle?.trim() || todoRow.title,
        body: input.spec !== undefined && input.spec !== null ? input.spec : [todoRow.why, todoRow.doneWhen].filter(Boolean).join('\n\n'),
        projectName: input.projectName?.trim() || proj?.title || todoRow.domain || null,
        status: todoRow.state,
        due: input.due !== undefined ? input.due : todoRow.due,
        githubUrl: null,
        isLocalTask: false,
      };
    }

    // Check GitHub / workspace tickets
    try {
      const snap = await this.service.snapshot();
      const gh = snap.tickets.find((t) => t.id === cleanId || t.aliases?.includes(cleanId));
      if (gh) {
        return {
          ticketId: gh.id,
          title: input.ticketTitle?.trim() || gh.title,
          body: input.spec !== undefined && input.spec !== null ? input.spec : gh.body,
          projectName: input.projectName?.trim() || gh.repository || null,
          status: gh.status,
          due: input.due !== undefined ? input.due : gh.due ?? null,
          githubUrl: gh.url,
          isLocalTask: false,
        };
      }
    } catch {
      // Fallback below
    }

    if (!input.ticketTitle?.trim()) {
      throw new TicketRunError('TICKET_NOT_FOUND', `Ticket "${cleanId}" not found.`, 404);
    }
    return {
      ticketId: cleanId,
      title: input.ticketTitle.trim(),
      body: input.spec ?? '',
      projectName: input.projectName?.trim() || null,
      status: null,
      due: input.due ?? null,
      githubUrl: null,
      isLocalTask: false,
    };
  }

  private defaultTargetLabel(kind: TicketRunTargetKind, targetId: string | null, mode: TicketRunExecutionMode, model?: TicketRunModelSelection | null): string {
    if (kind === 'role') {
      const role = parseRoleId(targetId);
      return role ? ROLE_LABELS[role] : targetId || 'Agent';
    }
    if (kind === 'room') {
      const room = targetId ? this.service.rooms.list().find((r) => r.id === targetId) : null;
      return room ? `Room · ${room.title}` : targetId || 'Room';
    }
    if (kind === 't3-thread') {
      return targetId ? `Thread ${targetId.slice(0, 12)}` : 'Existing agent';
    }
    const base = mode === 'subagent' ? 'New sub-agent' : 'New agent';
    return model?.model ? `${base} (${model.model})` : base;
  }

  async runOrSchedule(ticketId: string, rawInput: unknown): Promise<{ run: TicketRunRecord; replayed: boolean }> {
    const input = TicketRunInputSchema.parse(rawInput);
    const reqId = input.requestId ?? randomUUID();

    const replay = this.store.byRequestId(reqId);
    if (replay) {
      if (replay.ticketId !== ticketId && (await this.resolveTicketMeta(ticketId, input)).ticketId !== replay.ticketId) throw new TicketRunError('TICKET_RUN_REQUEST_CONFLICT', 'Request belongs to another ticket.', 409);
      return { run: replay, replayed: true };
    }

    const meta = await this.resolveTicketMeta(ticketId, input);
    if (input.spec == null && meta.ticketId.startsWith('todo:')) {
      const body = this.service.workItems.body(meta.ticketId);
      meta.body = [meta.body, body.trim()].filter(Boolean).join('\n\n');
    }

    // If the user clarified or wrote a clear spec before running a local task, persist it onto the ticket!
    if (meta.isLocalTask && input.spec !== undefined && input.spec !== null) {
      const current = this.service.store.tasks().find((t) => t.id === meta.ticketId);
      if (current && current.body !== input.spec) {
        this.service.store.updateTask(meta.ticketId, { body: input.spec });
        this.service.workspaceView.invalidate();
        this.service.payloads.invalidate();
      }
    }

    const scheduledIso = normalizeScheduledIso(input.scheduledFor);
    const nowMs = this.clock().getTime();
    const isFuture = Boolean(scheduledIso && Date.parse(scheduledIso) > nowMs + 15_000);
    const session = input.targetKind === 'creator' ? await this.creator(meta.ticketId) : null;
    if (input.targetKind === 'creator' && !session) {
      throw new TicketRunError('TICKET_CREATOR_UNKNOWN', 'Choose the agent who should receive this ticket.', 409);
    }
    const targetKind = input.targetKind === 'creator' ? 'session' : input.targetKind;
    const targetId = session?.sessionId ?? (input.targetId?.trim() || null);
    const executionMode = input.executionMode ?? session?.runMode ?? 'direct';
    const targetLabel =
      session?.name || input.targetLabel?.trim() ||
      this.defaultTargetLabel(targetKind, targetId, executionMode, input.modelSelection);

    const { record, created } = this.store.create({
      requestId: reqId,
      ticketId: meta.ticketId,
      ticketTitle: meta.title,
      ticketBody: input.message ? [meta.body, "## Message", input.message].join("\n\n") : meta.body,
      projectName: meta.projectName,
      due: meta.due,
      githubUrl: meta.githubUrl,
      targetKind,
      targetId,
      targetLabel,
      executionMode,
      modelSelection: input.modelSelection ?? null,
      scheduledFor: isFuture ? scheduledIso : null,
      status: isFuture ? 'scheduled' : 'running',
    });

    if (!created) return { run: record, replayed: true };
    if (isFuture) {
      return { run: record, replayed: false };
    }

    const finalRecord = await this.executeRow(record.id);
    return { run: finalRecord, replayed: false };
  }

  async runNow(runId: string): Promise<TicketRunRecord> {
    const existing = this.store.get(runId);
    if (!existing) throw new TicketRunError('TICKET_RUN_NOT_FOUND', 'Run not found.', 404);
    if (existing.status === 'dispatched') return existing;
    if (!this.store.claimForExecution(runId)) {
      throw new TicketRunError('TICKET_RUN_ALREADY_RUNNING', `Run is currently "${existing.status}".`, 409);
    }
    return this.executeRow(runId);
  }

  cancel(runId: string): TicketRunRecord {
    return this.store.cancel(runId);
  }

  async drainDueScheduled(): Promise<number> {
    if (this.draining) return 0;
    this.draining = true;
    let count = 0;
    try {
      const due = this.store.dueScheduled();
      for (const run of due) {
        if (!this.store.claimForExecution(run.id)) continue;
        await this.executeRow(run.id);
        count += 1;
      }
    } finally {
      this.draining = false;
    }
    return count;
  }

  private async executeRow(runId: string): Promise<TicketRunRecord> {
    const row = this.store.getRow(runId);
    if (!row) throw new TicketRunError('TICKET_RUN_NOT_FOUND', 'Run not found.', 404);

    let modelSelection: TicketRunModelSelection | undefined;
    if (row.model_selection_json) {
      try {
        modelSelection = JSON.parse(row.model_selection_json) as TicketRunModelSelection;
      } catch {
        modelSelection = undefined;
      }
    }

    const boardUrl = `${this.boardBaseUrl().replace(/\/+$/, '')}/work/item/${encodeURIComponent(row.ticket_id)}`;
    const brief = buildClearTicketSpecPrompt({
      ticketId: row.ticket_id,
      title: row.ticket_title,
      body: row.ticket_body,
      boardUrl,
      projectName: row.project_name,
      due: row.due,
      githubUrl: row.github_url,
      executionMode: row.execution_mode,
    });

    try {
      if (row.target_kind === 'session') {
        const sessionId = row.target_id;
        if (!sessionId) throw new TicketRunError('TICKET_RUN_SESSION_REQUIRED', 'The agent has no conversation.', 409);
        const threadId = boundTicketThread(this.service.runtime.home, sessionId);
        if (threadId) {
          const hub = this.getT3Hub();
          if (!hub) throw new TicketRunError('TICKET_RUN_T3_UNAVAILABLE', 'The conversation is offline.', 503);
          await hub.sendMessage(threadId, { text: brief, dispatchMode: 'queue_after_active' }, row.request_id);
        } else if (sessionId.startsWith('claude:') && this.service.personalAgents.roleOf(sessionId.slice(7))) {
          const role = this.service.personalAgents.roleOf(sessionId.slice(7))!;
          this.service.personalAgents.humanMessage(role, { requestId: row.request_id, text: brief });
          this.promoteLocalStatusBestEffort(row.ticket_id);
          return this.store.markDispatched(runId, { url: '/main-agents/' + encodeURIComponent('role:' + role) });
        } else {
          const result = await this.service.nativeChat.dispatch(sessionId, { requestId: row.request_id, text: brief, delivery: 'queue' });
          if (result.outcome === 'uncertain') throw new TicketRunError('TICKET_RUN_UNCERTAIN', 'Delivery could not be confirmed. Check the conversation.', 502);
        }
        this.promoteLocalStatusBestEffort(row.ticket_id);
        return this.store.markDispatched(runId, { url: '/agents/' + encodeURIComponent(threadId ?? sessionId), threadId: threadId ?? undefined });
      }
      if (row.target_kind === 'role') {
        const role = parseRoleId(row.target_id);
        if (!role) throw new TicketRunError('TICKET_RUN_INVALID_ROLE', `Unknown role agent "${row.target_id ?? ''}".`, 400);
        this.service.personalAgents.humanMessage(role, { requestId: row.request_id, text: brief });
        this.promoteLocalStatusBestEffort(row.ticket_id);
        return this.store.markDispatched(runId, {
          url: `/main-agents/${encodeURIComponent('role:' + role)}`,
          targetLabel: ROLE_LABELS[role],
        });
      }

      if (row.target_kind === 'room') {
        const needle = (row.target_id ?? '').trim().toLowerCase();
        const room = this.service.rooms
          .list()
          .find((r) => r.status === 'open' && (r.id === row.target_id || r.title.toLowerCase() === needle || r.title.toLowerCase().includes(needle)));
        if (!room) throw new TicketRunError('TICKET_RUN_ROOM_NOT_FOUND', `Open room "${row.target_id ?? ''}" not found.`, 404);
        this.service.rooms.post(room.id, { requestId: row.request_id, text: brief });
        this.promoteLocalStatusBestEffort(row.ticket_id);
        return this.store.markDispatched(runId, {
          url: `/agents/rooms?room=${encodeURIComponent(room.id)}`,
          targetLabel: `Room · ${room.title}`,
        });
      }

      const hub = this.getT3Hub();
      if (!hub) throw new TicketRunError('TICKET_RUN_T3_UNAVAILABLE', 'T3 Code hub is not connected.', 503);

      const wireModelSelection =
        modelSelection && modelSelection.provider
          ? {
              provider: modelSelection.provider,
              model: modelSelection.model,
              ...(modelSelection.instanceId ? { instanceId: modelSelection.instanceId } : {}),
              ...(modelSelection.options ? { options: modelSelection.options } : {}),
            }
          : undefined;

      if (row.target_kind === 't3-thread') {
        const threadId = (row.target_id ?? '').trim();
        if (!threadId) throw new TicketRunError('TICKET_RUN_THREAD_REQUIRED', 'Choose an existing T3 thread first.', 400);
        await hub.sendMessage(threadId, { text: brief, dispatchMode: 'queue_after_active', ...(wireModelSelection ? { modelSelection: wireModelSelection } : {}) }, row.request_id);
        this.promoteLocalStatusBestEffort(row.ticket_id);
        return this.store.markDispatched(runId, {
          url: `/agents/${encodeURIComponent(threadId)}`,
          threadId,
        });
      }

      // target_kind === 't3-new'
      const overview = await hub.overview();
      if (overview.engine.state !== 'connected') {
        throw new TicketRunError('TICKET_RUN_T3_OFFLINE', overview.engine.message || 'T3 Code is offline.', 503);
      }
      if (!overview.canOperate) {
        throw new TicketRunError('TICKET_RUN_T3_READONLY', 'T3 Code token is read-only (orchestration:operate required).', 403);
      }
      const wantedProj = (row.target_id || row.project_name || '').trim().toLowerCase();
      const project =
        (wantedProj
          ? overview.projects.find((p) => p.id.toLowerCase() === wantedProj || p.title.toLowerCase() === wantedProj) ??
            overview.projects.find((p) => p.title.toLowerCase().includes(wantedProj))
          : null) ?? overview.projects[0];
      if (!project) {
        throw new TicketRunError('TICKET_RUN_NO_T3_PROJECT', 'No T3 Code project available.', 404);
      }
      const threadTitle = `${row.execution_mode === 'subagent' ? '[Sub-agent] ' : ''}${row.ticket_title}`.slice(0, 110);
      const created = await hub.createThread({
        projectId: project.id,
        prompt: brief,
        title: threadTitle,
        ...(wireModelSelection ? { modelSelection: wireModelSelection } : {}),
      });
      this.promoteLocalStatusBestEffort(row.ticket_id);
      return this.store.markDispatched(runId, {
        url: `/agents/${encodeURIComponent(created.threadId)}`,
        threadId: created.threadId,
        targetLabel: row.target_label,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.store.markFailed(runId, msg);
      if (error instanceof TicketRunError) throw error;
      throw new TicketRunError('TICKET_RUN_DISPATCH_FAILED', msg, 502);
    }
  }

  private promoteLocalStatusBestEffort(ticketId: string) {
    if (!ticketId.startsWith('local:')) return;
    try {
      const current = this.service.store.tasks().find((t) => t.id === ticketId);
      if (current && (current.status === 'Backlog' || current.status === 'To do')) {
        this.service.store.updateTask(ticketId, { status: 'In progress' });
        this.service.workspaceView.invalidate();
        this.service.payloads.invalidate();
      }
    } catch {
      // Best-effort status sync
    }
  }
}
