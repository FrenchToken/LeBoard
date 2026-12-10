import { boardTimezone } from '../../shared/board-settings';
import { useCallback, type ReactNode } from 'react';
import { useReveal, usePrivacyRevision } from '../lib/privacy';
import { ArrowUpRight, Play } from 'lucide-react';
import type { CatalogueEntry, CatalogueTicket } from '../../shared/catalogue';
import { Link, paths } from '../router';
import { useI18n } from '../i18n';
import { dateFormat } from '../i18n/locale';
import { useWorkspace } from '../state/workspace';
import { agentName } from '../lib/agents';
import { roleSessionId, usePersonalAgents } from '../lib/personalAgents';
import { providerName } from '../lib/sessions';
import { catalogueOpenUrl, dayKey, needsGroup, needsOf, openQuestions } from '../lib/catalogueList';
import '../styles/artifacts-shell.css';

/*
 * One Artifacts row, for the list, Read next and the ticket sheet. Reading size,
 * at most two lines, then one quiet line. No card, no border, no type chip:
 * unread is normal ink, read is grey.
 */

/** "31 Oct", in Paris, in the interface's language. */
export function useShortDay() {
  const { t } = useI18n();
  const format = dateFormat(t.locale, { day: 'numeric', month: 'short', timeZone: boardTimezone() });
  // French writes "30 oct.": a sentence that ends on it must not end on two dots.
  return useCallback((iso: string) => { const at = Date.parse(iso); return Number.isNaN(at) ? '' : format.format(at).replace(/\.$/, ''); }, [format]);
}

/** "Today", "Yesterday", "31 Oct". */
export function useDayName(now: number) {
  const { t } = useI18n();
  const short = useShortDay();
  const today = dayKey(now), yesterday = dayKey(now - 24 * 3_600_000);
  return useCallback((iso: string) => {
    const at = Date.parse(iso);
    if (Number.isNaN(at)) return '';
    const day = dayKey(at);
    return day === today ? t.catalogue.today : day === yesterday ? t.catalogue.yesterday : short(iso);
  }, [short, t, today, yesterday]);
}

/** The creator's name as the board knows it (Coach, Tutor, a chat title), else its app. Never a hash. */
export function useCreatorName() {
  const reveal = useReveal(), privacyRevision = usePrivacyRevision();
  const { index } = useWorkspace();
  const { t } = useI18n();
  const { agents } = usePersonalAgents();
  return useCallback((creator: CatalogueEntry['creator']): string | null => {
    if (!creator) return null;
    const role = agents?.find(agent => roleSessionId(agent) === creator.sessionId)?.role;
    if (role) return t.mainAgents.role[role];
    // agentName already goes through the name gate (lib/privateName).
    const known = index.sessions.get(creator.sessionId);
    return known ? agentName(known) : providerName(creator.provider, t);
  }, [agents, index, t, reveal, privacyRevision]);
}

/** A conversation's title can be a whole sentence. The row keeps its first words: "Sandbox: two sizes, OOM message" reads "Sandbox". */
export function shortAuthor(name: string): string {
  const head = name.split(/\s*[:·—–|]\s*/)[0].trim() || name;
  if (head.length <= 26) return head;
  const cut = head.slice(0, 26), space = cut.lastIndexOf(' ');
  return `${space > 12 ? cut.slice(0, space) : cut}…`;
}

/** A ticket, as a link to its sheet, or to GitHub when the Board does not hold it. `full`: its title too. */
export function TicketLink({ ticket, full = false, arrow = false, className = '' }: { ticket: CatalogueTicket; full?: boolean; arrow?: boolean; className?: string }) {
  const { t } = useI18n();
  const text = <>
    <span className="aticket__ref">{ticket.ref}</span>
    {full && ticket.title && <span className="aticket__title"> {ticket.title}</span>}
    {arrow && <ArrowUpRight size={13} aria-hidden="true" />}
  </>;
  const title = ticket.title ? `${t.catalogue.openTicket(ticket.ref)}: ${ticket.title}` : t.catalogue.openTicket(ticket.ref);
  const classes = `aticket ${className}`.trim();
  if (ticket.ticketId) return <Link to={paths.tickets(ticket.ticketId)} className={classes} title={title}>{text}</Link>;
  if (ticket.url) return <a href={ticket.url} target="_blank" rel="noreferrer noopener" className={classes} title={title}>{text}</a>;
  return <span className={classes} title={ticket.title || undefined}>{text}</span>;
}

export function CatalogueRow({ entry, to = catalogueOpenUrl(entry), line = entry.line, selected = false, label, tag, meta, note }: {
  entry: CatalogueEntry;
  /** Where the row goes: a question's row opens the page at its step. */
  to?: string;
  /** What the row says: the card's question, in place of the page's line. */
  line?: string;
  selected?: boolean;
  /** Before the line: "Start here". */
  label?: ReactNode;
  /** After the line's meta: "Old", "3 pages are newer than this". */
  tag?: ReactNode;
  /** The quiet line. */
  meta: ReactNode;
  /** Under the quiet line: a search snippet. */
  note?: ReactNode;
}) {
  const { t } = useI18n();
  // A card still waits on a page you opened: its row stays in normal ink.
  const read = entry.read && entry.store !== 'course' && needsOf(entry) === 'nothing';
  return (
    <li className={`shelfrow${read ? ' is-read' : ''}${selected ? ' is-selected' : ''}`}>
      <Link to={to} className="shelfrow__main" aria-current={selected ? 'page' : undefined} title={entry.opensInLearn ? t.catalogue.opensInLearn : undefined}
        data-track={entry.space === 'private' ? 'private row' : undefined}>
        {label && <span className="shelfrow__label">{label}</span>}
        <span className="shelfrow__line">{line}{entry.opensInLearn && <ArrowUpRight className="shelfrow__away" size={14} aria-hidden="true" />}</span>
      </Link>
      <p className="shelfrow__meta">
        {entry.hasVideo && <Play className="shelfrow__play" size={11} fill="currentColor" aria-label={t.catalogue.video} />}
        {meta}
        {tag && <span className="shelfrow__tag">{tag}</span>}
      </p>
      <CatalogueNeedInfo entry={entry} />
      {note && <p className="shelfrow__note">{note}</p>}
    </li>
  );
}

/** A count from canonical records, and one reason for each action. No urgency dot or colour code. */
export function CatalogueNeedInfo({ entry }: { entry: CatalogueEntry }) {
  const { t } = useI18n();
  if (entry.space === 'private') return null;
  const N = t.catalogue.needs;
  const count = openQuestions(entry).length;
  const group = needsGroup(entry), need = needsOf(entry);
  if (need === 'nothing' && group !== 2 && group !== 3) return null;
  const reason = entry.priority?.reason || (count ? N.reason[need === 'decide' ? 'decide' : 'answer']
    : group === 2 ? N.reason.new : group === 3 ? N.reason.updated : N.reason[need]);
  return <span className="catalogue-need" data-need={need === 'nothing' ? 'read' : need}>
    <span className="catalogue-need__label">{count ? N.questions(count) : N.labels[need === 'nothing' ? 'read' : need]}</span>
    <span className="catalogue-need__reason">{reason}</span>
  </span>;
}

/** The usual quiet line: date and author. In a date-ordered list: its ticket and author. */
export function RowMeta({ entry, day, ticket = false }: { entry: CatalogueEntry; day: string | null; ticket?: boolean }) {
  const { t } = useI18n();
  const nameOf = useCreatorName();
  const author = nameOf(entry.creator);
  if (entry.store === 'course') return <span>{t.catalogue.opensInLearn}</span>;
  return <>
    {ticket && entry.ticket && <TicketLink ticket={entry.ticket} />}
    {day && <span className="shelfrow__day">{day}</span>}
    {author && <span className="shelfrow__author" title={author}>{shortAuthor(author)}</span>}
    {entry.answered > 0 && <span className="shelfrow__answered">{t.catalogue.answered}</span>}
  </>;
}
