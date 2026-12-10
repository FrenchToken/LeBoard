import { ArrowUpRight } from 'lucide-react';
import type { CalendarEvent } from '../../shared/calendar';
import { useI18n } from '../i18n';
import { blockTarget, boardOrigins, noteParts, type BlockTarget } from '../lib/calendarItem';
import { useWork } from '../lib/work';
import { Link, parseRoute, paths } from '../router';

 

const known = (path: string) => parseRoute(path).view !== 'missing';

/** « Ouvrir » and where it goes; or one quiet line when the block names no Board object. */
export function BlockOpen({ event, onLeave }: { event: Pick<CalendarEvent, 'detail' | 'link'>; onLeave?: () => void }) {
  const target = blockTarget(event, boardOrigins(), known);
  if (target?.kind === 'path') return <Go to={target.path} destination={target.path} onLeave={onLeave} />;
  if (target?.kind === 'ticket') return <TicketGo target={target} onLeave={onLeave} />;
  return <None />;
}

function Go({ to, destination, onLeave }: { to: string; destination: string; onLeave?: () => void }) {
  const { t } = useI18n();
  return <div className="cal-panel__go" data-block-target={to}>
    <Link to={to} className="btn btn--primary btn--sm" onClick={() => onLeave?.()}>{t.calendar.block.open}<ArrowUpRight size={14} aria-hidden="true" /></Link>
    <span className="cal-panel__dest">{destination}</span>
  </div>;
}

/** No Board object: one quiet line. An outside address stays in the notes below, as text; it is never followed. */
function None({ message }: { message?: string }) {
  const { t } = useI18n();
  return <div className="cal-panel__go is-none" data-block-target="">
    <p className="cal-panel__quiet">{message ?? t.calendar.block.none}</p>
  </div>;
}

/** A ticket reference opens its ticket page once the Work tickets on screen name exactly one match. */
function TicketGo({ target, onLeave }: { target: Extract<BlockTarget, { kind: 'ticket' }>; onLeave?: () => void }) {
  const { t } = useI18n();
  const B = t.calendar.block;
  const { snapshot } = useWork();
  const tickets = snapshot?.tickets;
  if (!tickets) return <div className="cal-panel__go" data-block-target="">
    <button type="button" className="btn btn--primary btn--sm" disabled>{B.open}<ArrowUpRight size={14} aria-hidden="true" /></button>
    <span className="cal-panel__dest" role="status">{B.ticketsLoading}</span>
  </div>;
  const matches = tickets.filter(item => item.ticket.number === target.number
    && (!target.repository || item.ticket.repository?.toLowerCase() === target.repository.toLowerCase()));
  if (matches.length !== 1) return <None message={B.ticketMissing(target.text)} />;
  const found = matches[0].ticket;
  return <Go to={paths.tickets(found.id)} destination={`#${target.number} · ${found.title}`} onLeave={onLeave} />;
}

/** The block's notes as plain text, line breaks kept. Board addresses are links inside the Board; nothing else is. */
export function BlockNotes({ notes }: { notes: string | null | undefined }) {
  const { t } = useI18n();
  if (!notes?.trim()) return null;
  const parts = noteParts(notes.trim(), boardOrigins(), known);
  return <section className="cal-panel__notes" aria-label={t.calendar.block.notes}>
    <h3 className="cal-panel__label">{t.calendar.block.notes}</h3>
    <p className="cal-panel__detail">{parts.map((part, i) => part.path
      ? <Link key={i} to={part.path} className="cal-panel__inline">{part.text}</Link>
      : <span key={i}>{part.text}</span>)}</p>
  </section>;
}
