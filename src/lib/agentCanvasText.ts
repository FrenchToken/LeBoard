import { boardTimezone } from '../../shared/board-settings';
import type { CanvasConversation } from './agentCanvas';
import type { Ticket } from '../../shared/contracts';
import { privateName, isPrivatePlaceholder } from './privateName';

const parisDay = (at: number) => new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
const clock = (at: number) => new Intl.DateTimeFormat('en-GB', { timeZone: boardTimezone(), hour: '2-digit', minute: '2-digit' }).format(at);
export const canvasDate = (at: number) => at ? new Intl.DateTimeFormat('en-GB', { timeZone: boardTimezone(), day: 'numeric', month: 'short' }).format(at) : 'Date not recorded';
export const canvasCount = (n: number, singular: string, plural = `${singular}s`) => `${n} ${n === 1 ? singular : plural}`;
export const canvasNeeds = (n: number) => `${n} ${n === 1 ? 'needs' : 'need'} you`;
export const canvasTicketTitle = (raw: string) => { const title = privateName(raw); return isPrivatePlaceholder(title) ? 'Private ticket' : title; };

export function canvasTreeStatus(c: Pick<CanvasConversation, 'needsYou' | 'nativeState' | 'workStatus' | 'lastActivity'>, now: number): string {
  if (c.needsYou) return 'needs you';
  if (c.nativeState === 'working' || c.workStatus === 'working') return 'working';
  if (!c.lastActivity) return 'Activity not reported';
  const minutes = Math.max(1, Math.round((now - c.lastActivity) / 60_000));
  return minutes < 60 ? `${minutes} min ago` : minutes < 1_440 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1_440)} d ago`;
}

/** Missing activity is a missing observation. It is never changed into idle. */
export function canvasStatus(c: Pick<CanvasConversation, 'needsYou' | 'nativeState' | 'workStatus' | 'lastActivity' | 'statusSince'>, now: number): string {
  const at = c.lastActivity || c.statusSince;
  if (c.needsYou) return `Needs you${at ? ` · ${clock(at)}` : ''}`;
  if (c.nativeState === 'working' || c.workStatus === 'working') return `Working${at ? ` · ${clock(at)}` : ''}`;
  if (!at) return 'Activity not reported';
  if (parisDay(at) !== parisDay(now)) return `Last active ${canvasDate(at)}`;
  if ((c.nativeState === 'idle' || c.workStatus === 'idle') && c.statusSince) return `Idle since ${parisDay(c.statusSince) === parisDay(now) ? clock(c.statusSince) : canvasDate(c.statusSince)}`;
  return `Last active ${clock(at)}`;
}

/** GitHub issue state is separate from the project's workflow status. Preserve the raw status in the model. */
export function canvasTicketState(ticket: Pick<Ticket, 'status'> & Partial<Pick<Ticket, 'issueState' | 'source'>>): string {
  if (ticket.issueState === 'open') return 'Open';
  if (ticket.issueState === 'closed') return 'Closed';
  if (ticket.issueState === 'draft') return 'Draft';
  if (/^(?:open|ouvert|ouverte)$/i.test(ticket.status)) return 'Open';
  if (/^(?:closed|fermé|fermée|clos|close|clôturé|clôturée)$/i.test(ticket.status)) return 'Closed';
  return ticket.source === 'github' ? 'State not reported' : ticket.status;
}
