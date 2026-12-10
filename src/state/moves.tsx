import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CloseReason, Ticket, TicketMove } from '../../shared/contracts';
import { api, ApiFailure, toFailure } from '../api';
import { failureText, serverSentence, type Messages } from '../i18n';
import { requestId } from '../lib/uuid';
import { moveKey } from '../lib/tickets';
import { workColumn } from '../../shared/work-projects';
import { morph } from '../lib/motion';
import { useUi } from './ui';
import { useWorkspace } from './workspace';

export interface MoveState {
  ticketId: string;
  /** Project whose status is moving; null for a local task. */
  projectId: string | null;
  from: string;
  to: string;
  phase: 'pending' | 'settled';
  outcome: TicketMove['outcome'] | null;
  /** Why it did not move, worded at render time in the interface language. */
  explain: ((t: Messages) => string) | null;
}

interface Moves {
  /** Keyed by `moveKey(ticket)`: one entry per (project, ticket). */
  moves: Map<string, MoveState>;
  /**
   * Returns true only when the server confirmed the move by re-reading the source. `closeReason` (#364): a move into
   * Done closes the GitHub issue as not planned.
   */
  move: (ticket: Ticket, to: string, options?: { closeReason?: CloseReason }) => Promise<boolean>;
  dismiss: (key: string) => void;
}

const MovesContext = createContext<Moves | null>(null);

/**
 * A card changes column only on `confirmed`. Every other outcome keeps the
 * server's re-read ticket and explains why. Nothing is retried automatically:
 * a new drag is a new decision with a new requestId and the current status as
 * `expectedFrom`. A GitHub ticket moves only inside one project: the ticket
 * passed here is the projected one, carrying `projectId`.
 */
export function MovesProvider({ children }: { children: ReactNode }) {
  const { snapshot, mergeTicket, afterMutation } = useWorkspace();
  const { notify } = useUi();
  const [moves, setMoves] = useState<Map<string, MoveState>>(() => new Map());
  const pending = useRef(new Set<string>());
  const projects = snapshot?.projects;

  /**
   * `animate: false` when nothing moves on screen. A view transition makes the page ignore the pointer
   * while it runs, so a needless one after a saved move swallows the next drag (#218).
   */
  const put = useCallback((state: MoveState | null, key: string, animate = true) => {
    const update = () => setMoves(previous => {
      const next = new Map(previous);
      if (state) next.set(key, state); else next.delete(key);
      return next;
    });
    if (animate) morph(update); else update();
  }, []);

  const move = useCallback(async (ticket: Ticket, to: string, options?: { closeReason?: CloseReason }): Promise<boolean> => {
    const key = moveKey(ticket);
    if (pending.current.has(key) || to === ticket.status) return false;
    if (ticket.source === 'github' && !ticket.projectId && ticket.boardStatus === undefined) {
      notify({ tone: 'neutral', title: t => t.moves.pickProject, detail: t => t.moves.pickProjectText });
      return false;
    }
    if (ticket.movable === false) {
      const reason = ticket.moveReason;
      notify({ tone: 'neutral', title: t => t.moves.notMovable, detail: reason ?? undefined });
      return false;
    }
    const from = ticket.status;
    const projectId = ticket.projectId ?? null;
    const project = projectId ? projects?.find(item => item.id === projectId) : undefined;
    const where = (t: Messages) => (project ? t.moves.inProject(project.title) : '');
    pending.current.add(key);
    put({ ticketId: ticket.id, projectId, from, to, phase: 'pending', outcome: null, explain: null }, key);
    try {
      const result = await api.moveTicket(ticket.id, to, from, requestId(), projectId ?? undefined, options?.closeReason);
      if (result.ticket) mergeTicket(result.ticket); else void afterMutation();
      // Success is silent: the card already sits in its new column. Only problems raise a toast.
      if (result.outcome === 'confirmed') {
        // The card already sits in its new column: a confirmation changes nothing on screen.
        put(null, key, false);
        // #291: a move into Done closes the ticket (GitHub closes the issue after it); out of Done reopens it. Undo moves it back.
        const into = workColumn(to) === 'done' && workColumn(from) !== 'done', outOf = workColumn(from) === 'done' && workColumn(to) !== 'done';
        const ref = ticket.number != null ? `#${ticket.number}` : `“${ticket.title.length > 40 ? `${ticket.title.slice(0, 39)}…` : ticket.title}”`;
        const notPlanned = into && options?.closeReason === 'not_planned';
        notify({ tone: 'success', title: t => (notPlanned ? t.workPage.closedNotPlannedNote(ref) : into ? t.workPage.closedNote(ref) : outOf ? t.workPage.reopenedNote(ref) : t.workPage.moved),
          action: { label: t => t.workPage.undo, run: () => { void move({ ...ticket, status: to }, from); } } });
        return true;
      }
      const outcome = result.outcome;
      const explain = (t: Messages) => serverSentence(result.message, t.moves.outcomeDetail[outcome], t);
      put({ ticketId: ticket.id, projectId, from, to, phase: 'settled', outcome, explain }, key);
      notify({
        tone: outcome === 'uncertain' ? 'neutral' : 'danger',
        title: t => `${t.moves.outcome[outcome]}${where(t)}`,
        detail: t => `${explain(t)}${result.observedStatus ? t.moves.observed(where(t), result.observedStatus) : ''}`,
      });
      return false;
    } catch (error) {
      const failure = toFailure(error);
      // Without a response the write may have happened: say so and re-read, never resend.
      const lost = failure.code === 'NETWORK' || failure.code === 'TIMEOUT' || (failure instanceof ApiFailure && failure.status >= 500);
      const outcome = lost ? 'uncertain' : 'failed';
      const explain = (t: Messages) => (lost ? t.moves.lost : failureText(failure, t));
      put({ ticketId: ticket.id, projectId, from, to, phase: 'settled', outcome, explain }, key);
      notify({ tone: lost ? 'neutral' : 'danger', title: t => `${t.moves.outcome[outcome]}${where(t)}`, detail: explain });
      void afterMutation();
      return false;
    } finally {
      pending.current.delete(key);
    }
  }, [afterMutation, mergeTicket, notify, put, projects]);

  const dismiss = useCallback((key: string) => put(null, key), [put]);
  const value = useMemo(() => ({ moves, move, dismiss }), [moves, move, dismiss]);
  return <MovesContext.Provider value={value}>{children}</MovesContext.Provider>;
}

export function useMoves(): Moves {
  const value = useContext(MovesContext);
  if (!value) throw new Error('useMoves must be used inside MovesProvider.');
  return value;
}
