import type { DatabaseSync } from 'node:sqlite';
import type { BoardSync, Ticket, TicketMove } from '../shared/contracts';
import { LOCAL_STATUSES } from '../shared/work-projects';

/**
 * The Board owns the column of a GitHub issue on the Work board.
 *
 * - An issue outside every GitHub project keeps its column here only; GitHub has no status to write.
 * - An issue inside a GitHub project moves here at once. The GitHub project write follows in the
 *   background. A failed write stays on the card as a quiet note; the move is kept.
 *
 * The row of a project membership is ignored as soon as GitHub shows a status other than the one
 * the move started from: either the write arrived, or someone moved the issue on GitHub later.
 */
export interface BoardStatusRow {
  ticketId: string;
  /** '' for an issue outside every project. */
  projectId: string;
  status: string;
  /** The GitHub project status when the move was made; null outside a project. */
  fromStatus: string | null;
  requestId: string;
  movedAt: string;
  sync: BoardSync | null;
}

export const defaultBoardStatus = (ticket: Pick<Ticket, 'issueState'>) => (ticket.issueState === 'closed' ? 'Done' : 'Backlog');

/** Pure: applies Board rows to tickets read from GitHub. Local tasks and drafts are unchanged. */
export function applyBoardStatus(tickets: Ticket[], rows: BoardStatusRow[]): Ticket[] {
  if (!tickets.some(t => t.source === 'github')) return tickets;
  const byKey = new Map(rows.map(row => [`${row.ticketId}\n${row.projectId}`, row]));
  return tickets.map(ticket => {
    if (ticket.source !== 'github' || ticket.issueState === 'draft') return ticket;
    const items = ticket.projects ?? [];
    if (!items.length) {
      const row = byKey.get(`${ticket.id}\n`);
      return { ...ticket, boardStatus: row?.status ?? defaultBoardStatus(ticket), movable: true, moveReason: null };
    }
    let changed = false;
    const projects = items.map(item => {
      const row = byKey.get(`${ticket.id}\n${item.projectId}`);
      if (!row || row.fromStatus !== item.status || row.status === item.status) return item;
      changed = true;
      return { ...item, status: row.status, ...(row.sync ? { sync: row.sync } : {}) };
    });
    return changed ? { ...ticket, projects } : ticket;
  });
}

export class BoardTicketStatus {
  constructor(private db: DatabaseSync, private now: () => Date = () => new Date()) {
    db.exec(`CREATE TABLE IF NOT EXISTS board_ticket_status(
      ticket_id TEXT NOT NULL, project_id TEXT NOT NULL, status TEXT NOT NULL, from_status TEXT,
      request_id TEXT NOT NULL, moved_at TEXT NOT NULL, sync TEXT, PRIMARY KEY(ticket_id, project_id))`);
  }
  rows(): BoardStatusRow[] {
    return (this.db.prepare('SELECT * FROM board_ticket_status').all() as any[]).map(row => ({
      ticketId: row.ticket_id, projectId: row.project_id, status: row.status, fromStatus: row.from_status,
      requestId: row.request_id, movedAt: row.moved_at, sync: row.sync ? JSON.parse(row.sync) : null,
    }));
  }
  decorate(tickets: Ticket[]): Ticket[] { return applyBoardStatus(tickets, this.rows()); }
  private put(row: Omit<BoardStatusRow, 'movedAt'>) {
    this.db.prepare('INSERT OR REPLACE INTO board_ticket_status VALUES(?,?,?,?,?,?,?)').run(row.ticketId, row.projectId, row.status, row.fromStatus,
      row.requestId, this.now().toISOString(), row.sync ? JSON.stringify(row.sync) : null);
  }
  /** Drops the row of an issue outside every project, once the issue has joined a project. */
  forgetLocal(ticketId: string) { this.clear(ticketId, ''); }
  private clear(ticketId: string, projectId: string, requestId?: string) {
    if (requestId) this.db.prepare('DELETE FROM board_ticket_status WHERE ticket_id=? AND project_id=? AND request_id=?').run(ticketId, projectId, requestId);
    else this.db.prepare('DELETE FROM board_ticket_status WHERE ticket_id=? AND project_id=?').run(ticketId, projectId);
  }
  /** Records the GitHub write result, only if no later move replaced this one. */
  private settle(ticketId: string, projectId: string, requestId: string, result: TicketMove | null, error?: unknown) {
    if (result?.outcome === 'confirmed') { this.clear(ticketId, projectId, requestId); return; }
    const message = result?.message || (error instanceof Error ? error.message : null) || 'GitHub did not confirm the write.';
    this.db.prepare('UPDATE board_ticket_status SET sync=? WHERE ticket_id=? AND project_id=? AND request_id=?')
      .run(JSON.stringify({ state: 'failed', message, at: this.now().toISOString() } satisfies BoardSync), ticketId, projectId, requestId);
  }

  /**
   * Moves one GitHub issue on the Board. `tickets` is the current GitHub read, `write` the GitHub
   * project write. The returned move is final for the Board; `followUp` resolves after the GitHub write.
   */
  move(tickets: Ticket[], id: string, input: { to: string; expectedFrom: string; requestId: string; projectId?: string },
    write: (id: string, to: string, expectedFrom: string, projectId: string) => Promise<TicketMove>,
    projectStatuses: (projectId: string) => string[] | null,
    /** Runs after the move is saved and, in a project, after GitHub confirms the Status: closes or reopens the issue. */
    afterMove?: (ticket: Ticket, projectId: string, from: string, to: string) => Promise<void>): { result: TicketMove; followUp: Promise<void> } {
    const at = this.now().toISOString();
    const read = tickets.find(t => t.id === id || t.aliases?.includes(id)) ?? null;
    const failed = (message: string, ticket: Ticket | null = read): { result: TicketMove; followUp: Promise<void> } =>
      ({ result: { outcome: 'failed', ticket, observedStatus: null, writtenAt: null, readAt: at, message }, followUp: Promise.resolve() });
    if (!read || read.source !== 'github' || read.issueState === 'draft') return failed('This ticket cannot be moved on the Board.');
    const current = this.decorate([read])[0];
    const projectId = input.projectId ?? '';
    const member = projectId ? current.projects?.find(p => p.projectId === projectId) : undefined;
    const githubMember = projectId ? read.projects?.find(p => p.projectId === projectId) : undefined;
    if (projectId && (!member || !githubMember)) return failed('This ticket is not in that project.', current);
    if (!projectId && (read.projects?.length ?? 0) > 0) return failed('Choose one of this ticket’s projects.', current);
    const statuses = projectId ? projectStatuses(projectId) : LOCAL_STATUSES;
    if (!statuses?.includes(input.to)) return failed('This status does not exist here.', current);
    const status = member ? member.status : current.boardStatus!;
    if (status !== input.expectedFrom)
      return { result: { outcome: 'conflict-before-write', ticket: current, observedStatus: status, writtenAt: null, readAt: at,
        message: `This ticket changed: ${status}. Refresh before you move it.` }, followUp: Promise.resolve() };
    const ok = (ticket: Ticket): TicketMove => ({ outcome: 'confirmed', ticket, observedStatus: input.to, writtenAt: at, readAt: at, message: 'Saved on the Board.' });
    if (!projectId) {
      if (input.to === defaultBoardStatus(read)) this.clear(read.id, '');
      else this.put({ ticketId: read.id, projectId: '', status: input.to, fromStatus: null, requestId: input.requestId, sync: null });
      const followUp = afterMove && input.to !== status ? Promise.resolve().then(() => afterMove(read, '', status, input.to)).catch(() => undefined) : Promise.resolve();
      return { result: ok(this.decorate([read])[0]), followUp };
    }
    const from = githubMember!.status;
    if (input.to === from) {
      // Back to the GitHub status: nothing is left to write.
      this.clear(read.id, projectId);
      return { result: ok(this.decorate([read])[0]), followUp: Promise.resolve() };
    }
    this.put({ ticketId: read.id, projectId, status: input.to, fromStatus: from, requestId: input.requestId,
      sync: { state: 'pending', message: null, at } });
    const result = ok(this.decorate([read])[0]);
    const followUp = Promise.resolve()
      .then(() => write(read.id, input.to, from, projectId))
      .then(written => {
        this.settle(read.id, projectId, input.requestId, written);
        if (written?.outcome === 'confirmed' && afterMove) return afterMove(read, projectId, from, input.to);
      }, error => this.settle(read.id, projectId, input.requestId, null, error))
      .catch(() => undefined);
    return { result, followUp };
  }
}
