import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Ticket } from '../shared/contracts';
import type {
  DailyCompletedSessionRecord,
  KickoffActionResult,
  KickoffDisposition,
  KickoffFindingKind,
  KickoffProposal,
  KickoffView,
} from '../shared/kickoff';
import type { HarvestedCandidate } from './kickoff-harvester';
import { normalizeTargetRef, sanitizeKickoffText } from './kickoff-harvester';
import type { LocalTaskOptions } from '../shared/work-projects';

/*
 * Durable SQLite store for Always-On Morning Kickoff + Discovery Harvester (W4).
 *
 * - Keyed durably by `(finding_key, is_demo)` so dismissals & snoozes survive reworded re-extractions
 *   while demo rows stay 100% isolated from real user data.
 * - `snapshot()` is strictly read-only (zero collection, zero writes, zero dispatch).
 * - `promote()` executes ticket creation (`store.createTask`, preserving `private`), source link metadata,
 *   proposal state transition, and mode-scoped receipt insertion inside ONE `BEGIN IMMEDIATE` transaction.
 */

export class KickoffError extends Error {
  constructor(
    readonly code:
      | 'KICKOFF_NOT_FOUND'
      | 'KICKOFF_STALE'
      | 'KICKOFF_ALREADY_PROMOTED'
      | 'KICKOFF_REQUEST_CONFLICT'
      | 'KICKOFF_INVALID_STATE',
    readonly status: 400 | 404 | 409 = 409,
    readonly detail?: Record<string, unknown>,
  ) {
    super(code);
  }
}

export const KickoffActionSchema = z.object({
  requestId: z.string().uuid(),
  expectedRevision: z.number().int().min(0),
  snoozeHours: z.number().int().min(1).max(168).optional(),
  localProjectId: z.string().trim().min(1).max(120).optional(),
}).strict();

export interface KickoffStoreHost {
  db: DatabaseSync;
  withTransaction?: <T>(fn: () => T) => T;
  createTask?: (title: string, body?: string, options?: LocalTaskOptions) => Ticket;
}

type ProposalRow = {
  id: string;
  finding_key: string;
  evidence_key: string;
  edition_date: string;
  kind: KickoffFindingKind;
  title: string;
  summary: string;
  project_ref: string | null;
  target_ref: string | null;
  evidence_snippet: string;
  session_id: string;
  session_title: string;
  observed_at: string;
  disposition: KickoffDisposition;
  snoozed_until: string | null;
  promoted_ticket_id: string | null;
  promoted_url: string | null;
  private_flag: number;
  is_demo: number;
  revision: number;
  updated_at: string;
};

type ReceiptRow = {
  request_id: string;
  is_demo: number;
  proposal_id: string;
  action: 'promote' | 'snooze' | 'dismiss';
  payload_json: string;
};

type CompletedSessionRow = {
  session_ref: string;
  project_ref: string | null;
  completed_at: string;
  mode: string | null;
  evidence_refs_json: string;
};

function toProposal(row: ProposalRow): KickoffProposal {
  return {
    id: row.id,
    findingKey: row.finding_key,
    evidenceKey: row.evidence_key,
    editionDate: row.edition_date,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    projectRef: row.project_ref,
    targetRef: row.target_ref,
    evidenceSnippet: row.evidence_snippet,
    sessionId: row.session_id,
    sessionTitle: row.session_title,
    observedAt: row.observed_at,
    disposition: row.disposition,
    snoozedUntil: row.snoozed_until,
    promotedTicketId: row.promoted_ticket_id,
    promotedUrl: row.promoted_url,
    revision: row.revision,
    private: row.private_flag === 1,
  };
}

/** Builds a clean local ticket body without raw transcript dumps or private paths. */
function buildPromotedTicketBody(row: ProposalRow): string {
  const safeTarget = row.target_ref ? normalizeTargetRef(row.target_ref) : null;
  const lines = [
    `Harvested discovery (${row.kind}) from Morning Kickoff edition ${row.edition_date}.`,
    '',
    safeTarget ? `- Target: \`${safeTarget}\`` : null,
    row.project_ref ? `- Project: ${sanitizeKickoffText(row.project_ref, 80)}` : null,
    `- Summary: ${sanitizeKickoffText(row.summary, 240)}`,
    `- Source finding key: \`${row.finding_key}\``,
    `- Evidence key: \`${row.evidence_key}\``,
  ].filter((line): line is string => line !== null);
  return lines.join('\n');
}

function scopedProposalId(item: HarvestedCandidate, isDemo: number): string {
  if (!isDemo) return item.id;
  if (item.id.startsWith('ko:demo:')) return item.id;
  return item.id.startsWith('ko:') ? `ko:demo:${item.id.slice(3)}` : `ko:demo:${item.findingKey}`;
}

export class KickoffStore {
  constructor(
    private readonly host: KickoffStoreHost,
    private readonly clock: () => Date = () => new Date(),
  ) {
    host.db.exec(`
      CREATE TABLE IF NOT EXISTS kickoff_proposals(
        id TEXT PRIMARY KEY,
        finding_key TEXT NOT NULL,
        evidence_key TEXT NOT NULL,
        edition_date TEXT NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        project_ref TEXT,
        target_ref TEXT,
        evidence_snippet TEXT NOT NULL,
        session_id TEXT NOT NULL,
        session_title TEXT NOT NULL,
        observed_at TEXT NOT NULL,
        disposition TEXT NOT NULL CHECK(disposition IN ('pending','snoozed','dismissed','promoted')),
        snoozed_until TEXT,
        promoted_ticket_id TEXT,
        promoted_url TEXT,
        private_flag INTEGER NOT NULL DEFAULT 0,
        is_demo INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        UNIQUE(finding_key, is_demo)
      );
      CREATE TABLE IF NOT EXISTS kickoff_receipts(
        request_id TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        proposal_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('promote','snooze','dismiss')),
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(request_id, is_demo)
      );
      CREATE TABLE IF NOT EXISTS kickoff_sources(
        ticket_id TEXT PRIMARY KEY,
        proposal_id TEXT NOT NULL,
        finding_key TEXT NOT NULL,
        evidence_key TEXT NOT NULL,
        session_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS kickoff_completed_sessions(
        day TEXT NOT NULL,
        session_ref TEXT NOT NULL,
        project_ref TEXT,
        completed_at TEXT NOT NULL,
        mode TEXT,
        evidence_refs_json TEXT NOT NULL DEFAULT '[]',
        is_demo INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(day, session_ref, is_demo)
      );
      CREATE INDEX IF NOT EXISTS idx_kickoff_proposals_demo ON kickoff_proposals(is_demo, disposition, observed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_kickoff_completed_day ON kickoff_completed_sessions(day, is_demo);
    `);

    // Safe forward migrations for any pre-review tables created without mode-scoped PKs.
    const receiptCols = (host.db.prepare('PRAGMA table_info(kickoff_receipts)').all() as { name: string }[]).map(c => c.name);
    if (!receiptCols.includes('is_demo')) {
      host.db.exec(`
        CREATE TABLE kickoff_receipts_v2(
          request_id TEXT NOT NULL,
          is_demo INTEGER NOT NULL DEFAULT 0,
          proposal_id TEXT NOT NULL,
          action TEXT NOT NULL CHECK(action IN ('promote','snooze','dismiss')),
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY(request_id, is_demo)
        );
        INSERT INTO kickoff_receipts_v2(request_id, is_demo, proposal_id, action, payload_json, created_at)
        SELECT r.request_id, COALESCE(p.is_demo, 0), r.proposal_id, r.action, r.payload_json, r.created_at
        FROM kickoff_receipts r LEFT JOIN kickoff_proposals p ON p.id = r.proposal_id;
        DROP TABLE kickoff_receipts;
        ALTER TABLE kickoff_receipts_v2 RENAME TO kickoff_receipts;
      `);
    }
    const completedCols = host.db.prepare('PRAGMA table_info(kickoff_completed_sessions)').all() as { name: string; pk: number }[];
    const demoPk = completedCols.find(c => c.name === 'is_demo')?.pk ?? 0;
    if (demoPk === 0) {
      host.db.exec(`
        CREATE TABLE kickoff_completed_sessions_v2(
          day TEXT NOT NULL,
          session_ref TEXT NOT NULL,
          project_ref TEXT,
          completed_at TEXT NOT NULL,
          mode TEXT,
          evidence_refs_json TEXT NOT NULL DEFAULT '[]',
          is_demo INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(day, session_ref, is_demo)
        );
        INSERT OR IGNORE INTO kickoff_completed_sessions_v2(day, session_ref, project_ref, completed_at, mode, evidence_refs_json, is_demo)
        SELECT day, session_ref, project_ref, completed_at, mode, evidence_refs_json, is_demo FROM kickoff_completed_sessions;
        DROP TABLE kickoff_completed_sessions;
        ALTER TABLE kickoff_completed_sessions_v2 RENAME TO kickoff_completed_sessions;
        CREATE INDEX IF NOT EXISTS idx_kickoff_completed_day ON kickoff_completed_sessions(day, is_demo);
      `);
    }
  }

  private runTx<T>(fn: () => T): T {
    if (this.host.withTransaction) return this.host.withTransaction(fn);
    this.host.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.host.db.exec('COMMIT'); return value; }
    catch (error) { try { this.host.db.exec('ROLLBACK'); } catch { /* noop */ } throw error; }
  }

  /**
   * Upserts deterministically harvested proposals and daily completed sessions.
   * Terminal dispositions (`dismissed`, `promoted`) and active snoozes survive rewording & edition rebuilds.
   * Actionable content changes increment `revision` so stale tabs cannot act on outdated evidence.
   */
  ingestExtracted(
    editionDate: string,
    candidates: readonly HarvestedCandidate[],
    completedSessions: readonly DailyCompletedSessionRecord[] = [],
    options: { demo?: boolean } = {},
  ): void {
    const isDemo = options.demo ? 1 : 0;
    const now = this.clock().toISOString();
    this.runTx(() => {
      for (const item of candidates) {
        const safeTarget = item.targetRef ? normalizeTargetRef(item.targetRef) : null;
        const safeTitle = sanitizeKickoffText(item.title, 160);
        const safeSummary = sanitizeKickoffText(item.summary, 240);
        const safeSnippet = sanitizeKickoffText(item.evidenceSnippet, 200);
        const safeSessionTitle = sanitizeKickoffText(item.sessionTitle, 120);
        const privateFlag = item.private ? 1 : 0;

        const existing = this.host.db
          .prepare('SELECT * FROM kickoff_proposals WHERE finding_key=? AND is_demo=?')
          .get(item.findingKey, isDemo) as ProposalRow | undefined;
        if (!existing) {
          this.host.db
            .prepare(
              `INSERT INTO kickoff_proposals(
                id, finding_key, evidence_key, edition_date, kind, title, summary,
                project_ref, target_ref, evidence_snippet, session_id, session_title, observed_at,
                disposition, snoozed_until, promoted_ticket_id, promoted_url, private_flag, is_demo, revision, updated_at
              ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',NULL,NULL,NULL,?,?,1,?)`,
            )
            .run(
              scopedProposalId(item, isDemo),
              item.findingKey,
              item.evidenceKey,
              item.editionDate,
              item.kind,
              safeTitle,
              safeSummary,
              item.projectRef,
              safeTarget,
              safeSnippet,
              item.sessionId,
              safeSessionTitle,
              item.observedAt,
              privateFlag,
              isDemo,
              now,
            );
        } else {
          // Never resurrect dismissed or promoted findings, and never clear an active snooze.
          if (existing.disposition === 'dismissed' || existing.disposition === 'promoted') {
            this.host.db
              .prepare('UPDATE kickoff_proposals SET edition_date=?, updated_at=? WHERE id=? AND is_demo=?')
              .run(editionDate, now, existing.id, isDemo);
            continue;
          }
          const actionableChanged =
            existing.title !== safeTitle ||
            existing.summary !== safeSummary ||
            existing.evidence_snippet !== safeSnippet ||
            existing.target_ref !== safeTarget ||
            existing.project_ref !== item.projectRef ||
            existing.session_id !== item.sessionId ||
            existing.session_title !== safeSessionTitle ||
            existing.private_flag !== privateFlag;
          const nextRevision = actionableChanged ? existing.revision + 1 : existing.revision;

          this.host.db
            .prepare(
              `UPDATE kickoff_proposals
               SET evidence_key=?, edition_date=?, title=?, summary=?, project_ref=?, target_ref=?,
                   evidence_snippet=?, session_id=?, session_title=?, observed_at=?, private_flag=?,
                   revision=?, updated_at=?
               WHERE id=? AND is_demo=?`,
            )
            .run(
              item.evidenceKey,
              item.editionDate,
              safeTitle,
              safeSummary,
              item.projectRef,
              safeTarget,
              safeSnippet,
              item.sessionId,
              safeSessionTitle,
              item.observedAt,
              privateFlag,
              nextRevision,
              now,
              existing.id,
              isDemo,
            );
        }
      }

      for (const rec of completedSessions) {
        this.host.db
          .prepare(
            `INSERT INTO kickoff_completed_sessions(day, session_ref, project_ref, completed_at, mode, evidence_refs_json, is_demo)
             VALUES (?,?,?,?,?,?,?)
             ON CONFLICT(day, session_ref, is_demo) DO UPDATE SET
               project_ref=excluded.project_ref,
               completed_at=excluded.completed_at,
               mode=COALESCE(excluded.mode, kickoff_completed_sessions.mode),
               evidence_refs_json=excluded.evidence_refs_json`,
          )
          .run(
            editionDate,
            rec.sessionRef,
            rec.projectRef,
            rec.completedAt,
            rec.mode,
            JSON.stringify(rec.evidenceRefs),
            isDemo,
          );
      }
    });
  }

  /**
   * Strictly read-only snapshot shared by Today (Morning Kickoff) and Work (Harvest Queue).
   * Zero collection, zero DB writes, zero dispatch.
   * Observer receives an empty queue; demo mode is isolated from real data.
   */
  snapshot(options: { observer?: boolean; demo?: boolean; includeResolved?: boolean } = {}): KickoffView {
    const nowDate = this.clock();
    const nowIso = nowDate.toISOString();
    const demo = Boolean(options.demo);
    if (options.observer) {
      return {
        revision: 0,
        editionDate: null,
        generatedAt: nowIso,
        proposals: [],
        demo,
      };
    }

    const isDemo = demo ? 1 : 0;
    const rows = this.host.db
      .prepare('SELECT * FROM kickoff_proposals WHERE is_demo=? ORDER BY observed_at DESC, rowid DESC')
      .all(isDemo) as unknown as ProposalRow[];

    const nowMs = nowDate.getTime();
    const visible: KickoffProposal[] = [];
    let latestEdition: string | null = null;
    let totalRevision = 0;

    for (const row of rows) {
      totalRevision += row.revision;
      if (!latestEdition || row.edition_date > latestEdition) latestEdition = row.edition_date;
      if (options.includeResolved) {
        visible.push(toProposal(row));
        continue;
      }
      if (row.disposition === 'pending') {
        visible.push(toProposal(row));
      } else if (row.disposition === 'snoozed') {
        const untilMs = row.snoozed_until ? Date.parse(row.snoozed_until) : 0;
        if (!Number.isFinite(untilMs) || untilMs <= nowMs) {
          // Snooze expired: resurface cleanly without mutating DB during GET.
          visible.push({ ...toProposal(row), disposition: 'pending', snoozedUntil: null });
        }
      }
    }

    return {
      revision: totalRevision,
      editionDate: latestEdition,
      generatedAt: nowIso,
      proposals: visible,
      demo,
    };
  }

  /** W5 read interface: returns completed daily sessions indexed by local day (YYYY-MM-DD). */
  completedSessions(day: string, options: { demo?: boolean } = {}): DailyCompletedSessionRecord[] {
    const rows = this.host.db
      .prepare(
        'SELECT session_ref, project_ref, completed_at, mode, evidence_refs_json FROM kickoff_completed_sessions WHERE day=? AND is_demo=? ORDER BY completed_at DESC',
      )
      .all(day, options.demo ? 1 : 0) as unknown as CompletedSessionRow[];
    return rows.map((row) => {
      let refs: string[] = [];
      try {
        const parsed = JSON.parse(row.evidence_refs_json);
        if (Array.isArray(parsed)) refs = parsed.filter((x): x is string => typeof x === 'string');
      } catch {
        refs = [];
      }
      return {
        sessionRef: row.session_ref,
        projectRef: row.project_ref,
        completedAt: row.completed_at,
        mode: row.mode,
        evidenceRefs: refs,
      };
    });
  }

  private replayReceipt(
    requestId: string,
    proposalId: string,
    action: 'promote' | 'snooze' | 'dismiss',
    isDemo: number,
  ): KickoffActionResult | null {
    const prior = this.host.db
      .prepare('SELECT * FROM kickoff_receipts WHERE request_id=? AND is_demo=?')
      .get(requestId, isDemo) as ReceiptRow | undefined;
    if (!prior) return null;
    if (prior.proposal_id !== proposalId || prior.action !== action) {
      throw new KickoffError('KICKOFF_REQUEST_CONFLICT', 409);
    }
    // Verify proposal ownership in this exact mode before replaying receipt data.
    const owned = this.host.db
      .prepare('SELECT id FROM kickoff_proposals WHERE id=? AND is_demo=?')
      .get(proposalId, isDemo) as { id: string } | undefined;
    if (!owned) throw new KickoffError('KICKOFF_NOT_FOUND', 404);
    const saved = JSON.parse(prior.payload_json) as KickoffActionResult;
    return { ...saved, replayed: true };
  }

  /**
   * Atomically promotes a proposal into a local Work ticket + source association + receipt
   * inside ONE SQLite transaction. Preserves proposal privacy on the promoted local ticket.
   */
  promote(proposalId: string, raw: unknown, options: { demo?: boolean } = {}): KickoffActionResult {
    const input = KickoffActionSchema.parse(raw);
    const isDemo = options.demo ? 1 : 0;
    return this.runTx(() => {
      const replayed = this.replayReceipt(input.requestId, proposalId, 'promote', isDemo);
      if (replayed) return replayed;

      const row = this.host.db
        .prepare('SELECT * FROM kickoff_proposals WHERE id=? AND is_demo=?')
        .get(proposalId, isDemo) as ProposalRow | undefined;
      if (!row) throw new KickoffError('KICKOFF_NOT_FOUND', 404);
      if (row.disposition === 'promoted') {
        throw new KickoffError('KICKOFF_ALREADY_PROMOTED', 409, {
          current: toProposal(row),
          ticketId: row.promoted_ticket_id,
          workItemUrl: row.promoted_url,
        });
      }
      if (row.revision !== input.expectedRevision) {
        throw new KickoffError('KICKOFF_STALE', 409, { current: toProposal(row) });
      }

      const title = sanitizeKickoffText(row.title, 160);
      const body = buildPromotedTicketBody(row);
      if (!this.host.createTask) throw new KickoffError('KICKOFF_INVALID_STATE', 400);
      const taskOptions: LocalTaskOptions = {
        ...(input.localProjectId ? { localProjectId: input.localProjectId } : {}),
        ...(row.private_flag === 1 ? { private: true } : {}),
      };
      const ticket = this.host.createTask(title, body, taskOptions);
      const workItemUrl = `/work/item/${encodeURIComponent(ticket.id)}`;
      const now = this.clock().toISOString();
      const nextRevision = row.revision + 1;

      this.host.db
        .prepare(
          `UPDATE kickoff_proposals
           SET disposition='promoted', snoozed_until=NULL, promoted_ticket_id=?, promoted_url=?, revision=?, updated_at=?
           WHERE id=? AND is_demo=?`,
        )
        .run(ticket.id, workItemUrl, nextRevision, now, row.id, isDemo);

      this.host.db
        .prepare(
          `INSERT INTO kickoff_sources(ticket_id, proposal_id, finding_key, evidence_key, session_id, created_at)
           VALUES (?,?,?,?,?,?)`,
        )
        .run(ticket.id, row.id, row.finding_key, row.evidence_key, row.session_id, now);

      const updated = this.host.db
        .prepare('SELECT * FROM kickoff_proposals WHERE id=? AND is_demo=?')
        .get(row.id, isDemo) as ProposalRow;

      const result: KickoffActionResult = {
        ok: true,
        proposal: toProposal(updated),
        replayed: false,
        ticketId: ticket.id,
        workItemUrl,
      };
      this.host.db
        .prepare('INSERT INTO kickoff_receipts(request_id, is_demo, proposal_id, action, payload_json, created_at) VALUES (?,?,?,?,?,?)')
        .run(input.requestId, isDemo, row.id, 'promote', JSON.stringify(result), now);

      return result;
    });
  }

  /** Snoozes a proposal until `now + snoozeHours` (default 24h) with CAS & mode-scoped idempotent replay. */
  snooze(proposalId: string, raw: unknown, options: { demo?: boolean } = {}): KickoffActionResult {
    const input = KickoffActionSchema.parse(raw);
    const isDemo = options.demo ? 1 : 0;
    const hours = input.snoozeHours ?? 24;
    return this.runTx(() => {
      const replayed = this.replayReceipt(input.requestId, proposalId, 'snooze', isDemo);
      if (replayed) return replayed;

      const row = this.host.db
        .prepare('SELECT * FROM kickoff_proposals WHERE id=? AND is_demo=?')
        .get(proposalId, isDemo) as ProposalRow | undefined;
      if (!row) throw new KickoffError('KICKOFF_NOT_FOUND', 404);
      if (row.disposition === 'promoted') {
        throw new KickoffError('KICKOFF_ALREADY_PROMOTED', 409, { current: toProposal(row) });
      }
      if (row.revision !== input.expectedRevision) {
        throw new KickoffError('KICKOFF_STALE', 409, { current: toProposal(row) });
      }

      const nowDate = this.clock();
      const now = nowDate.toISOString();
      const until = new Date(nowDate.getTime() + hours * 3_600_000).toISOString();
      const nextRevision = row.revision + 1;

      this.host.db
        .prepare("UPDATE kickoff_proposals SET disposition='snoozed', snoozed_until=?, revision=?, updated_at=? WHERE id=? AND is_demo=?")
        .run(until, nextRevision, now, row.id, isDemo);

      const updated = this.host.db
        .prepare('SELECT * FROM kickoff_proposals WHERE id=? AND is_demo=?')
        .get(row.id, isDemo) as ProposalRow;

      const result: KickoffActionResult = {
        ok: true,
        proposal: toProposal(updated),
        replayed: false,
      };
      this.host.db
        .prepare('INSERT INTO kickoff_receipts(request_id, is_demo, proposal_id, action, payload_json, created_at) VALUES (?,?,?,?,?,?)')
        .run(input.requestId, isDemo, row.id, 'snooze', JSON.stringify(result), now);

      return result;
    });
  }

  /** Permanently dismisses a proposal by `findingKey` so it survives edition rebuilds and rewording. */
  dismiss(proposalId: string, raw: unknown, options: { demo?: boolean } = {}): KickoffActionResult {
    const input = KickoffActionSchema.parse(raw);
    const isDemo = options.demo ? 1 : 0;
    return this.runTx(() => {
      const replayed = this.replayReceipt(input.requestId, proposalId, 'dismiss', isDemo);
      if (replayed) return replayed;

      const row = this.host.db
        .prepare('SELECT * FROM kickoff_proposals WHERE id=? AND is_demo=?')
        .get(proposalId, isDemo) as ProposalRow | undefined;
      if (!row) throw new KickoffError('KICKOFF_NOT_FOUND', 404);
      if (row.disposition === 'promoted') {
        throw new KickoffError('KICKOFF_ALREADY_PROMOTED', 409, { current: toProposal(row) });
      }
      if (row.revision !== input.expectedRevision) {
        throw new KickoffError('KICKOFF_STALE', 409, { current: toProposal(row) });
      }

      const now = this.clock().toISOString();
      const nextRevision = row.revision + 1;

      this.host.db
        .prepare("UPDATE kickoff_proposals SET disposition='dismissed', snoozed_until=NULL, revision=?, updated_at=? WHERE id=? AND is_demo=?")
        .run(nextRevision, now, row.id, isDemo);

      const updated = this.host.db
        .prepare('SELECT * FROM kickoff_proposals WHERE id=? AND is_demo=?')
        .get(row.id, isDemo) as ProposalRow;

      const result: KickoffActionResult = {
        ok: true,
        proposal: toProposal(updated),
        replayed: false,
      };
      this.host.db
        .prepare('INSERT INTO kickoff_receipts(request_id, is_demo, proposal_id, action, payload_json, created_at) VALUES (?,?,?,?,?,?)')
        .run(input.requestId, isDemo, row.id, 'dismiss', JSON.stringify(result), now);

      return result;
    });
  }
}
