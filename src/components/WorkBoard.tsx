import { Select } from './Select';
import { useI18n } from '../i18n';
import { workDueWords } from '../lib/workDue';
import { boardTimezone } from '../../shared/board-settings';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { addDays, doneWords, dueWords, etaWords, isLate, parisDayOf, parisDateTime, parisDateTimeInput, type BoardRequest } from '../../shared/work-board';
import { chipColours, paperColour } from '../../shared/ticket-hue';
import { api } from '../api';
import { requestId } from '../lib/uuid';
import { isObserver } from '../lib/uiTelemetry';
import { Link, paths } from '../router';
import { PostponedLine, deletableTask, menuTarget, useTodoMenu } from './TodoMenu';
import '../styles/work-board.css';

export function WorkBoardNav() {
  return <nav className="work-board__nav" aria-label="Daily work"><Link to={paths.today()}>Today</Link><Link to={paths.workBoard()}>Work board</Link></nav>;
}
export function ticketStyle(ticket: BoardRequest['ticket']): CSSProperties {
  const slot = ticket?.slot ?? null, light = chipColours(slot, false), dark = chipColours(slot, true);
  return { '--chip-light': light.background, '--chip-dark': dark.background, '--chip-light-ink': light.color, '--chip-dark-ink': dark.color,
    '--paper-light': paperColour(slot, false), '--paper-dark': paperColour(slot, true) } as CSSProperties;
}
export function TicketChip({ ticket, href }: { ticket: BoardRequest['ticket']; href?: string }) {
  if (!ticket) return <span className="work-board__meta">No ticket</span>;
  const text = <>{ticket.number !== null ? `#${ticket.number} ` : ''}{ticket.title}</>;
  // #478: on Today the chip opens the ticket's item page on the Board.
  if (href) return <Link className="ticket-chip ticket-chip--link" style={ticketStyle(ticket)} to={href} data-row-ticket={ticket.id}>{text}</Link>;
  return <span className="ticket-chip" style={ticketStyle(ticket)}>{text}</span>;
}
/**
 * `compact` (Today): the box and the title on one line, then one grey line: ticket chip · owner when not you · date.
 * #478 (Today's « Ce qu'il te reste »): `lead` is the time column before the box; `onOpen` makes the title a button that
 * opens the row's peek (the whole row is its target, the box, the links and the menu stay their own); `ticketHref`
 * makes the ticket chip a link.
 */
export function RequestLine({ row, now, refresh, sticky = false, compact = false, tag, lead, onOpen, openLabel, ticketHref, actions, className = '', menuFirst = null }: {
  row: BoardRequest; now: string; refresh: () => void; sticky?: boolean; compact?: boolean; tag?: ReactNode;
  lead?: ReactNode; onOpen?: () => void; openLabel?: string; ticketHref?: string;
  /** #478 part 2 (compact): controls before the « … » menu, in the same column (Today's « Not today »). */
  actions?: ReactNode; className?: string;
  /** #478 part 2: an action first in the row menu (Today's « Not today »). */
  menuFirst?: { label: string; onSelect: () => void } | null;
}) {
  const [failure, setFailure] = useState(false), [busy, setBusy] = useState(false), [edit, setEdit] = useState(false), [title, setTitle] = useState(row.title);
  // The box ticks at once; the saved row (a new revision) replaces this local state, a failed save drops it.
  const [pending, setPending] = useState<{ state: BoardRequest['state']; revision: number } | null>(null);
  const state = pending?.revision === row.revision ? pending.state : row.state;
  const own = row.kind === 'todo', writable = own && !isObserver();
  async function update(fields: { state?: BoardRequest['state']; title?: string; due?: string | null }) {
    if (isObserver() || busy || !own && (fields.title !== undefined || fields.state !== undefined)) return;
    setBusy(true); setFailure(false);
    if (fields.state) setPending({ state: fields.state, revision: row.revision });
    try { await api.workBoardTodo({ action: 'update', requestId: requestId(), id: row.id, expectedRevision: row.revision, ...fields }); setEdit(false); refresh(); }
    catch { setPending(null); setFailure(true); } finally { setBusy(false); }
  }
  const late = state !== 'done' && isLate(row.due, now);
  // #336: Today's rows (compact) have the to-do row menu; Edit opens the title in place.
  const menu = useTodoMenu(compact && writable ? menuTarget({ ...row, state }) : null, { now, onChanged: refresh, onEdit: () => { setTitle(row.title); setEdit(true); }, first: menuFirst, deletable: isObserver() ? null : deletableTask(row.id, row.title, row.revision) });
  const control = own
    ? <input type="checkbox" aria-label={`Complete ${row.title}`} checked={state === 'done'} disabled={!writable || busy} onChange={() => void update({ state: state === 'done' ? 'todo' : 'done' })} />
    : <span className={`work-request__ring work-request__ring--${row.state}`} role="img" aria-label={{ todo: 'To do', 'in-progress': 'In progress', done: 'Done with proof' }[row.state]} />;
  if (compact) return <><article className={`work-request work-request--compact${state === 'done' ? ' is-done' : ''}${lead !== undefined ? ' has-lead' : ''}${onOpen ? ' is-openable' : ''}${className ? ` ${className}` : ''}`} style={ticketStyle(row.ticket)} data-request-id={row.id} data-kind={row.kind} {...menu.rowProps}>
    {lead !== undefined && <div className="work-request__lead">{lead}</div>}
    <div className="work-request__control">{control}</div>
    {edit ? <input className="work-request__edit-title" aria-label="To-do title" value={title} autoFocus maxLength={600} disabled={busy}
      onChange={event => setTitle(event.target.value)}
      onBlur={() => { const next = title.trim(); if (next && next !== row.title) void update({ title: next }); else setEdit(false); }}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { setTitle(row.title); setEdit(false); } }} />
      : onOpen ? <div className="work-request__title"><button type="button" className="work-request__open" aria-label={openLabel} aria-haspopup="dialog" onClick={onOpen}>{row.title}</button></div>
      : <div className="work-request__title">{row.title}</div>}
    {actions !== undefined ? <div className="work-request__acts">{actions}{menu.deleteButton}{menu.button}</div> : (menu.deleteButton || menu.button) ? <div className="todo-row-acts">{menu.deleteButton}{menu.button}</div> : null}
    <div className="work-request__line">
      {row.ticket && <><TicketChip ticket={row.ticket} href={ticketHref} /><span aria-hidden="true"> · </span></>}
      {/* #449: Today's « Ce qu'il te reste » names the project of each row, quietly. */}
      {tag && <>{tag}<span aria-hidden="true"> · </span></>}
      {!own && <span>{row.owner?.name ?? 'Agent'} · </span>}
      <span className={late ? 'is-late' : undefined}>{row.doneAt ? doneWords(row.doneAt) : !own ? etaWords(row, now) : dueWords(row.due, now)}</span>
      {failure && <span role="alert"> · Could not save. Reload and try again.</span>}
    </div>
    <PostponedLine row={row} />
  </article>{menu.element}</>;
  return <article className={`work-request${sticky ? ' work-request--sticky' : ''}${sticky && own ? ' work-request--paper' : ''}${state === 'done' ? ' is-done' : ''}`}
    style={ticketStyle(row.ticket)} data-request-id={row.id} data-kind={row.kind}
    draggable={sticky && writable && !busy} onDragStart={event => { event.dataTransfer.setData('text/plain', row.id); event.dataTransfer.effectAllowed = 'move'; }}>
    <div className="work-request__control">{control}</div>
    <div className="work-request__body">
      {edit ? <form onSubmit={event => { event.preventDefault(); void update({ title }); }}><input aria-label="To-do title" value={title} onChange={event => setTitle(event.target.value)} required maxLength={600} />
        <button type="submit" disabled={busy}>Save</button><button type="button" onClick={() => setEdit(false)}>Cancel</button></form>
        : <div className="work-request__title">{row.title}{writable && <button className="work-request__edit" type="button" aria-label={`Edit ${row.title}`} onClick={() => { setTitle(row.title); setEdit(true); }}>Edit</button>}</div>}
      <div className="work-board__meta">{row.domain}{row.noteLine && <> · <Link to={paths.notes(row.noteLine.noteId)}>From your note</Link></>}
        {row.proof.map(url => <a key={url} href={url} target="_blank" rel="noreferrer"> · Proof</a>)}</div>
      {sticky && writable && <label className="work-board__meta">Move to <Select aria-label={`Move ${row.title}`} value={state} disabled={busy} onChange={event => void update({ state: event.target.value as BoardRequest['state'] })}>
        <option value="todo">To do</option><option value="in-progress">In progress</option><option value="done">Done</option></Select></label>}
      {failure && <p role="alert">Could not save this change. Reload and try again.</p>}
    </div>
    <div className="work-request__ticket"><TicketChip ticket={row.ticket} /></div>
    <div className="work-request__owner">{own ? 'You' : row.owner?.name ?? 'Agent'}{!own && <span className="work-board__meta"> · {{ todo: 'to do', 'in-progress': 'in progress', done: 'done' }[row.state]}</span>}</div>
    <div className={`work-request__date${late ? ' is-late' : ''}`}>
      {row.doneAt ? <span>{doneWords(row.doneAt)}</span> : !isObserver() ? <DateControl due={row.due} now={now} disabled={busy} onChange={due => void update({ due })} /> : <span>{dueWords(row.due, now)}</span>}
      {!own && <span className="work-request__eta">{etaWords(row, now)}</span>}
    </div>
  </article>;
}
export function DateControl({ due, now, disabled, onChange }: { due: string | null; now: string; disabled?: boolean; onChange: (due: string | null) => void }) {
  const [timeError,setTimeError]=useState(false);
  const {t,f}=useI18n(),w=t.workPage;
  const today = parisDayOf(now), day = new Date(`${today}T12:00:00Z`).getUTCDay();
  const monday = addDays(today, (8 - day) % 7 || 7), nextWeek = addDays(today, 8 - (day || 7));
  return <details className="work-date"><summary aria-label={w.changeDate} aria-disabled={disabled}>{workDueWords(due,now,t,f)}</summary>
    <div className="work-date__menu">
      {([[w.today, today], [w.tomorrow, addDays(today, 1)], [w.monday, monday], [w.nextWeek, nextWeek], [w.noDate, null]] as const).map(([label, date]) =>
        <button key={label} type="button" disabled={disabled} onClick={event => { onChange(date); event.currentTarget.closest('details')?.removeAttribute('open'); }}>{label}</button>)}
      <label>{w.pickDate}<input type="date" aria-label={w.due} value={due ? parisDayOf(due) : ''} disabled={disabled} onChange={event => { onChange(event.target.value || null); event.target.closest('details')?.removeAttribute('open'); }} /></label>
      <label>{w.dateTime(boardTimezone())}<input type="datetime-local" aria-label={w.dateTime(boardTimezone())} defaultValue={due&&due.length>10?parisDateTimeInput(due):''} disabled={disabled} onChange={event=>{
        const at=parisDateTime(event.target.value);setTimeError(!at);if(at){onChange(at);event.target.closest('details')?.removeAttribute('open');}
      }} /></label>{timeError&&<span role="alert">{w.dateError}</span>}
    </div>
  </details>;
}
