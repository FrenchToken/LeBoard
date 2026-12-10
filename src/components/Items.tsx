import type { ReactNode } from 'react';
import { GitBranch, NotebookPen } from 'lucide-react';
import type { AgentSession, Ticket } from '../../shared/contracts';
import { ProviderGlyph, StateDot, StatusGlyph } from './Glyphs';
import { providerName } from '../lib/sessions';
import { agentName } from '../lib/agents';
import { privateTitle } from '../lib/privateName';
import { useI18n } from '../i18n';
import { useWorkspace } from '../state/workspace';
import { ticketLabel } from '../../shared/ticket-repositories';

export function TicketRef({ ticket }: { ticket: Ticket }) {
  const { t } = useI18n();
  const { snapshot } = useWorkspace();
  const several = (snapshot?.repositories?.length ?? 0) > 1;
  if (ticket.source === 'local') {
    return <span className="ref ref--local"><NotebookPen size={12} aria-hidden="true" />{t.common.local}</span>;
  }
  return <span className={`ref${several ? ' ref--repository' : ''}`} title={several ? ticket.repository ?? undefined : undefined}>
    {ticket.number !== null ? ticketLabel(ticket, several) : <>{several && ticket.repository && `${ticket.repository.split('/').at(-1)} · `}{t.common.draft}</>}
  </span>;
}

export function TicketLine({ ticket, order, trailing }: { ticket: Ticket; order: string[]; trailing?: ReactNode }) {
  return (
    <span className="line">
      <span className="line__lead" title={ticket.status}><StatusGlyph status={ticket.status} order={order} /></span>
      <TicketRef ticket={ticket} />
      <span className="line__title">{privateTitle(ticket.title)}</span>
      {trailing}
    </span>
  );
}

export function SessionLine({ session, now, trailing }: { session: AgentSession; now: number; trailing?: ReactNode }) {
  const { t, f } = useI18n();
  return (
    <span className="line">
      <span className="line__lead"><StateDot session={session} /></span>
      <span className="line__provider" title={providerName(session.provider, t)}><ProviderGlyph provider={session.provider} /></span>
      <span className="line__title">{agentName(session)}</span>
      {session.branch && <span className="line__meta mono"><GitBranch size={11} aria-hidden="true" />{session.branch}</span>}
      <time className="line__time" dateTime={session.lastActivityAt ?? undefined} title={f.fullDateTime(session.lastActivityAt)}>
        {f.shortTime(session.lastActivityAt, now)}
      </time>
      {trailing}
    </span>
  );
}
