import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  REWRITE_TRACE_SSE_EVENT,
  type RewriteTrace,
  type RewriteTraceStatus,
} from '../shared/artifact-probes';
import type { ArtifactStore } from './artifacts';
import type { DocumentSource, NativeDocumentTool } from './native-document-tool';

export class RewriteTraceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

export const CreateRewriteSchema = z.object({
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
  blockId: z.string().min(1).max(120),
  field: z.enum(['markdown', 'caption']).default('markdown'),
  afterText: z.string().min(1).max(200_000),
  feedback: z.string().trim().min(1).max(4000),
});

export const ResolveRewriteSchema = z.object({
  action: z.enum(['accept', 'revert']),
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

interface TraceRow {
  id: string;
  artifact_id: string;
  block_id: string;
  field: 'markdown' | 'caption';
  before_text: string;
  after_text: string;
  feedback: string;
  from_revision: string;
  to_revision: string;
  pass_number?: number;
  status: RewriteTraceStatus;
  created_at: string;
  resolved_at: string | null;
}

const rowToTrace = (row: TraceRow): RewriteTrace => ({
  id: row.id,
  artifactId: row.artifact_id,
  blockId: row.block_id,
  field: row.field,
  beforeText: row.before_text,
  afterText: row.after_text,
  feedback: row.feedback,
  fromRevision: row.from_revision,
  toRevision: row.to_revision,
  passNumber: typeof row.pass_number === 'number' && row.pass_number >= 1 ? row.pass_number : 1,
  status: row.status,
  createdAt: row.created_at,
  resolvedAt: row.resolved_at,
});

export function rewriteReviewId(trace: Pick<RewriteTrace, 'id' | 'status' | 'resolvedAt'>): string {
  const hex = createHash('sha256')
    .update(JSON.stringify(['rewrite', trace.id, trace.status, trace.resolvedAt ?? '']))
    .digest('hex');
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

export class RewriteTraceStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly artifacts: ArtifactStore,
    private readonly nativeDocuments: NativeDocumentTool,
    private readonly broadcast?: (event: string, payload: { artifactId: string; traceId: string; status: RewriteTraceStatus }) => void,
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS document_rewrite_traces (
        id TEXT PRIMARY KEY,
        artifact_id TEXT NOT NULL,
        block_id TEXT NOT NULL,
        field TEXT NOT NULL,
        before_text TEXT NOT NULL,
        after_text TEXT NOT NULL,
        feedback TEXT NOT NULL,
        from_revision TEXT NOT NULL,
        to_revision TEXT NOT NULL,
        pass_number INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'pending_review',
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_rewrite_traces_artifact ON document_rewrite_traces(artifact_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_rewrite_traces_status ON document_rewrite_traces(status, created_at DESC);
    `);
    const cols = this.db.prepare('PRAGMA table_info(document_rewrite_traces)').all() as Array<{ name?: string }>;
    if (!cols.some((c) => c.name === 'pass_number')) {
      // Transactional DDL + backfill: if anything interrupts the backfill, SQLite rolls back the ALTER too so next startup retries cleanly.
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const recheck = this.db.prepare('PRAGMA table_info(document_rewrite_traces)').all() as Array<{ name?: string }>;
        if (!recheck.some((c) => c.name === 'pass_number')) {
          this.db.exec('ALTER TABLE document_rewrite_traces ADD COLUMN pass_number INTEGER NOT NULL DEFAULT 1');
          this.db.exec(`
            UPDATE document_rewrite_traces
            SET pass_number = 1 + COALESCE((
              SELECT COUNT(*)
              FROM document_rewrite_traces AS earlier
              WHERE earlier.artifact_id = document_rewrite_traces.artifact_id
                AND earlier.block_id = document_rewrite_traces.block_id
                AND earlier.status != 'reverted'
                AND (
                  earlier.created_at < document_rewrite_traces.created_at
                  OR (earlier.created_at = document_rewrite_traces.created_at AND earlier.rowid < document_rewrite_traces.rowid)
                )
            ), 0)
          `);
        }
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  /**
   * Records a permanent `(beforeText, feedback, afterText)` trace for a block modification.
   * Visible inline with strikethrough until accepted/reverted, and ALWAYS kept in SQLite
   * so evening / future LLM review loops can improve instructions.
   */
  record(input: {
    artifactId: string;
    blockId: string;
    field: 'markdown' | 'caption';
    beforeText: string;
    afterText: string;
    feedback: string;
    fromRevision: string;
    toRevision: string;
  }): RewriteTrace {
    const id = `rwt_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const now = new Date().toISOString();
    // Atomic single-statement pass allocation so separate connections cannot claim the same count.
    this.db
      .prepare(`
        INSERT INTO document_rewrite_traces
          (id, artifact_id, block_id, field, before_text, after_text, feedback, from_revision, to_revision, pass_number, status, created_at, resolved_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?,
          COALESCE((SELECT COUNT(*) FROM document_rewrite_traces WHERE artifact_id = ? AND block_id = ? AND status != 'reverted'), 0) + 1,
          'pending_review', ?, NULL
      `)
      .run(
        id,
        input.artifactId,
        input.blockId,
        input.field,
        input.beforeText,
        input.afterText,
        input.feedback.trim() || 'Réécriture demandée',
        input.fromRevision,
        input.toRevision,
        input.artifactId,
        input.blockId,
        now,
      );
    const trace = this.get(id);
    this.broadcast?.(REWRITE_TRACE_SSE_EVENT, {
      artifactId: trace.artifactId,
      traceId: trace.id,
      status: trace.status,
    });
    return trace;
  }

  get(id: string): RewriteTrace {
    const row = this.db
      .prepare('SELECT * FROM document_rewrite_traces WHERE id = ?')
      .get(id) as TraceRow | undefined;
    if (!row) throw new RewriteTraceError('REWRITE_TRACE_NOT_FOUND', `Rewrite trace ${id} not found.`, 404);
    return rowToTrace(row);
  }

  listForArtifact(artifactId: string): RewriteTrace[] {
    const rows = this.db
      .prepare('SELECT * FROM document_rewrite_traces WHERE artifact_id = ? ORDER BY created_at DESC')
      .all(artifactId) as unknown as TraceRow[];
    return rows.map(rowToTrace);
  }

  /** Recent permanent `(before, feedback, after)` records for the evening LLM instruction review. */
  listRecentForReview(limit = 50): RewriteTrace[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT * FROM document_rewrite_traces ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit) as unknown as TraceRow[];
    return rows.map(rowToTrace);
  }

  /** Applies a single-block rewrite atomically via `expectedRevision` AND records its strikethrough trace. */
  applyRewrite(artifactId: string, rawInput: unknown, source: DocumentSource): {
    revision: string;
    previousRevision: string;
    trace: RewriteTrace;
  } {
    const parsed = CreateRewriteSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new RewriteTraceError('REWRITE_INPUT_INVALID', `Invalid rewrite request: ${parsed.error.message}`, 400);
    }
    const input = parsed.data;
    const beforeDoc = this.nativeDocuments.documentAt(artifactId, input.expectedRevision);
    const beforeBlock = beforeDoc?.blocks.find((b) => b.id === input.blockId);
    let beforeText = '';
    if (beforeBlock) {
      if (input.field === 'markdown' && (beforeBlock.type === 'text' || beforeBlock.type === 'aside')) {
        beforeText = beforeBlock.markdown;
      } else if (input.field === 'caption' && (beforeBlock.type === 'image' || beforeBlock.type === 'interactive' || beforeBlock.type === 'video')) {
        beforeText = beforeBlock.caption ?? '';
      }
    }
    const res = this.nativeDocuments.recomposeBlocks(
      artifactId,
      {
        expectedRevision: input.expectedRevision,
        patches: [{ blockId: input.blockId, field: input.field, afterText: input.afterText }],
        summary: input.feedback.slice(0, 240),
      },
      source,
    );
    const trace = this.record({
      artifactId,
      blockId: input.blockId,
      field: input.field,
      beforeText,
      afterText: input.afterText,
      feedback: input.feedback,
      fromRevision: res.previousRevision,
      toRevision: res.revision,
    });
    return { revision: res.revision, previousRevision: res.previousRevision, trace };
  }

  /**
   * Resolves the inline strikethrough suggestion:
   * - `accept`: hides inline strikethrough while PERMANENTLY keeping `(beforeText, feedback, afterText)` in SQLite.
   * - `revert`: restores `beforeText` into the document (under `expectedRevision`) and marks trace `reverted`.
   */
  resolve(
    traceId: string,
    rawInput: unknown,
    source: DocumentSource,
  ): { trace: RewriteTrace; revision?: string } {
    const parsed = ResolveRewriteSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new RewriteTraceError('REWRITE_RESOLVE_INVALID', `Invalid resolve input: ${parsed.error.message}`, 400);
    }
    const existing = this.get(traceId);
    if (existing.status !== 'pending_review') {
      throw new RewriteTraceError(
        'REWRITE_TRACE_ALREADY_RESOLVED',
        `Rewrite trace ${traceId} is already ${existing.status}.`,
        409,
      );
    }
    const now = new Date().toISOString();

    if (parsed.data.action === 'accept') {
      this.db
        .prepare("UPDATE document_rewrite_traces SET status = 'accepted', resolved_at = ? WHERE id = ?")
        .run(now, traceId);
      const updated = this.get(traceId);
      this.broadcast?.(REWRITE_TRACE_SSE_EVENT, {
        artifactId: updated.artifactId,
        traceId: updated.id,
        status: updated.status,
      });
      return { trace: updated };
    }

    // Revert: bind strictly to the trace's revision (or caller's expectedRevision) AND verify the
    // target block's field still equals `afterText`, so reverting an old suggestion can NEVER
    // silently overwrite a newer intervening edit (A -> B -> C).
    const current = this.nativeDocuments.get(existing.artifactId);
    const expectedRev = parsed.data.expectedRevision ?? existing.toRevision;
    if (current.revision !== expectedRev) {
      throw new RewriteTraceError(
        'REWRITE_TRACE_STALE_CONFLICT',
        `Document changed since this rewrite (${current.revision.slice(0, 7)} vs ${expectedRev.slice(0, 7)}). Revert cancelled to protect newer edits.`,
        409,
      );
    }
    const block = current.document.blocks.find((b) => b.id === existing.blockId);
    const liveText = block
      ? existing.field === 'markdown' && (block.type === 'text' || block.type === 'aside')
        ? block.markdown
        : existing.field === 'caption' && (block.type === 'image' || block.type === 'interactive' || block.type === 'video')
          ? (block.caption ?? '')
          : null
      : null;
    if (liveText !== existing.afterText) {
      throw new RewriteTraceError(
        'REWRITE_TRACE_STALE_CONFLICT',
        `Block "${existing.blockId}" was edited after this rewrite. Revert cancelled to protect newer text.`,
        409,
      );
    }
    const reverted = this.nativeDocuments.recomposeBlocks(
      existing.artifactId,
      {
        expectedRevision: expectedRev,
        patches: [{ blockId: existing.blockId, field: existing.field, afterText: existing.beforeText }],
        summary: `Annuler réécriture (${existing.blockId})`,
      },
      source,
    );
    this.db
      .prepare("UPDATE document_rewrite_traces SET status = 'reverted', resolved_at = ? WHERE id = ?")
      .run(now, traceId);
    const updated = this.get(traceId);
    this.broadcast?.(REWRITE_TRACE_SSE_EVENT, {
      artifactId: updated.artifactId,
      traceId: updated.id,
      status: updated.status,
    });
    return { trace: updated, revision: reverted.revision };
  }
}
