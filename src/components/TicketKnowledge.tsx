import { useMemo } from 'react';
import type { WorkTicket, WorkToolsVersion } from '../../shared/work';
import { workUnknowns } from '../../shared/work-unknowns';
import { useWorkspace } from '../state/workspace';
import { useI18n } from '../i18n';
import { Link, paths } from '../router';
import { privateName } from '../lib/privateName';
import { Markdown } from './Markdown';
import './TicketKnowledge.css';

/** The version comes from a proven native call. Silence never implies current tools. */
export function BoardToolsHint({ tools }: { tools?: WorkToolsVersion }) {
  const { t } = useI18n();
  return tools?.outdated ? <span className="muted work-tools-hint" title={tools.version ?? t.ticketWork.knowledge.unversioned}>{t.ticketWork.knowledge.outdated}</span> : null;
}

/** Ticket-authored unknowns and agent-authored surprises remain distinct from assignment state. */
export function TicketKnowledge({ ticketId, work }: { ticketId: string; work: WorkTicket | null }) {
  const { snapshot } = useWorkspace();
  const { t, f } = useI18n();
  const body = snapshot?.tickets.find(ticket => ticket.id === ticketId)?.body ?? '';
  const unknowns = useMemo(() => workUnknowns(body), [body]);
  const deviations = [...work?.deviations ?? []].sort((a, b) => b.at.localeCompare(a.at));
  const words = t.ticketWork.knowledge;
  if (!unknowns.length && !deviations.length) return null;
  const authors = [...work?.agents ?? [], ...work?.endedAgents ?? []];
  return <div className="ticket-knowledge">
    {unknowns.length > 0 && <section className="sheet__section" aria-label={words.unknowns}>
      <h3 className="block__title">{words.unknowns}</h3>
      <ul className="ticket-knowledge__list" data-work-unknowns>
        {unknowns.map((row, i) => <li key={i}>
          <span className="ticket-knowledge__status">{words.status[row.status]}</span>
          <Markdown text={row.text.replace(/^(?:\[)?(?:open|answered|learned)(?:\])?\s*:\s*/i, '')} />
        </li>)}
      </ul>
    </section>}
    {deviations.length > 0 && <section className="sheet__section" aria-label={words.deviations}>
      <h3 className="block__title">{words.deviations}</h3>
      <ul className="ticket-knowledge__list" data-work-deviations>
        {deviations.map(row => <li key={row.id}>
          <p className="muted ticket-knowledge__meta">
            <Link to={paths.agents(row.sessionId)}>{privateName(authors.find(a => a.sessionId === row.sessionId)?.name ?? row.sessionId, 'agent')}</Link>
            {' · '}<time dateTime={row.at}>{f.fullDateTime(row.at)}</time>
          </p>
          <dl className="ticket-knowledge__facts">
            <div><dt>{words.fact}</dt><dd>{row.fact}</dd></div>
            <div><dt>{words.choice}</dt><dd>{row.choice}</dd></div>
            <div><dt>{words.undo}</dt><dd>{row.undo}</dd></div>
          </dl>
          {row.cardId && <Link className="ticket-knowledge__card" to={paths.inbox(row.cardId)}>
            {words.blocker} · {row.cardState ? t.ticketWork.sheet.requestStatus[row.cardState] : words.unknownState}
          </Link>}
        </li>)}
      </ul>
    </section>}
  </div>;
}
