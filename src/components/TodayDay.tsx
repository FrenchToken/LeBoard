import { boardTimezone } from '../../shared/board-settings';
import { useMemo, useState } from 'react';
import { usePrivateRow } from '../lib/todayPrivacy';
import { ArrowRight, Send } from 'lucide-react';
import type { CalendarEvent, CalendarItemType, CalendarSnapshot } from '../../shared/calendar';
import { api, ApiFailure } from '../api';
import { Link, paths } from '../router';
import { useI18n } from '../i18n';
import { useNow, useResource, useVisibleInterval, type Resource } from '../lib/hooks';
import { setRecipient } from '../lib/personalAgents';
import { requestId as newIdentity } from '../lib/uuid';
import { companionStore, NEW_CHAT } from '../state/companion';
import { dayNotices, noticeText, shownSnapshot, unreadable } from '../lib/calendarItem';

/*
 * Today's day, from the calendar: the week strip, the coming deadlines, the
 * day hour by hour with "now" in it, the untimed items by type, and the
 * agents' proposals kept apart from what is planned. One read covers this
 * week and the next four, so the strip and the deadlines share it.
 */

const TYPES: Exclude<CalendarItemType, null>[] = ['learn', 'online', 'inperson', 'pro', 'perso'];
const DAY_MS = 86_400_000;
const dayKey = (value: number | string) => new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone() }).format(typeof value === 'string' ? new Date(value) : value);
/** The local day an event belongs to: its date when all-day, else its start in Paris. */
const eventDay = (event: CalendarEvent) => (event.allDay ? event.start.slice(0, 10) : dayKey(event.start));
const dueDay = (event: CalendarEvent) => (event.due ? (event.due.length === 10 ? event.due : dayKey(event.due)) : null);

/** ISO instant with the local offset, as the calendar API expects. */
function localIso(date: Date): string {
  const pad = (n: number) => String(Math.abs(n)).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:00${offset >= 0 ? '+' : '-'}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}
function weekStart(now: number): Date {
  const date = new Date(now);
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

export function useCalendarWindow(): Resource<CalendarSnapshot> {
  const now = useNow();
  const start = weekStart(now);
  const from = localIso(start);
  const to = localIso(new Date(start.getFullYear(), start.getMonth(), start.getDate() + 35));
  const key = `calendar-window:${from}`;
  const resource = useResource(key, (_, signal) => api.calendar(from, to, signal));
  useVisibleInterval(resource.refresh, 60_000);
  // Coming back to Today shows what it last knew at once, and reads again behind it.
  const data = resource.data ? shownSnapshot(resource.data) : null;
  if (data) lastWindow = { key, data };
  return !data && lastWindow?.key === key ? { ...resource, data: lastWindow.data } : data === resource.data ? resource : { ...resource, data };
}
let lastWindow: { key: string; data: CalendarSnapshot } | null = null;

const live = (event: CalendarEvent) => event.state !== 'dropped';

export function WeekStrip({ snapshot }: { snapshot: CalendarSnapshot }) {
  const { locale } = useI18n();
  const now = useNow();
  const start = weekStart(now);
  const today = dayKey(now);
  const days = Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  return (
    <nav className="tday-week" aria-label="Semaine">
      {days.map(day => {
        const key = dayKey(day.getTime());
        const items = snapshot.events.filter(event => live(event) && (eventDay(event) === key || dueDay(event) === key));
        const marks = items.filter(event => event.allDay || dueDay(event) === key || event.state === 'proposed').slice(0, 2);
        const types = [...new Set(items.map(event => event.type).filter(Boolean))] as Exclude<CalendarItemType, null>[];
        return (
          <Link key={key} to={paths.calendar('day', key)} className={`tday-week__day${key === today ? ' is-today' : ''}`}>
            <span className="tday-week__dow">{weekday.format(day)}</span>
            <span className="tday-week__num">{day.getDate()}</span>
            {marks.map(event => (
              <span key={event.id} className={`tday-week__mark tday-type--${event.type ?? 'none'}${event.state === 'proposed' ? ' is-proposed' : ''}`}>{event.title}</span>
            ))}
            {marks.length === 0 && types.length > 0 && (
              <span className="tday-week__dots" aria-hidden="true">{types.map(type => <span key={type} className={`tday-dot tday-dot--${type}`} />)}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

export function UpcomingDues({ snapshot }: { snapshot: CalendarSnapshot }) {
  const { t, locale } = useI18n();
  const now = useNow();
  const today = dayKey(now);
  const dues = snapshot.events
    .filter(event => live(event) && event.state !== 'done' && event.state !== 'proposed' && dueDay(event) !== null && dueDay(event)! >= today)
    .sort((a, b) => dueDay(a)!.localeCompare(dueDay(b)!))
    .slice(0, 4);
  if (dues.length === 0) return null;
  const fmt = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'short' });
  return (
    <p className="tday-dues">
      {t.today.dues}{' '}
      {dues.map((event, i) => (
        <span key={event.id}>{i > 0 && ' · '}<strong>{event.title}</strong> {fmt.format(new Date(`${dueDay(event)}T12:00:00`))}</span>
      ))}
    </p>
  );
}

/** Today hour by hour, "now" placed between past and coming items, then the untimed items by type. */
export function DayTimeline({ snapshot, onChanged }: { snapshot: CalendarSnapshot; onChanged: () => void }) {
  const { t, f } = useI18n();
  const C = t.calendar;
  const now = useNow();
  const today = dayKey(now);
  const [note, setNote] = useState<string | null>(null);
  const mine = snapshot.events.filter(event => live(event) && event.state !== 'proposed' && eventDay(event) === today);
  // Your own items first. Routines run by themselves: they stay folded.
  const dated = mine.filter(event => !event.allDay).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const timed = dated.filter(event => event.source !== 'routine');
  const routines = dated.filter(event => event.source === 'routine');
  const untimed = mine.filter(event => event.allDay);
  const nowIndex = timed.findIndex(event => Date.parse(event.start) > now);
  const reminders = snapshot.now;
  const notices = dayNotices(snapshot);
  async function mark(event: CalendarEvent, state: 'done' | 'planned') {
    try { await api.calendarUpdate(event.id, { requestId: newIdentity(), expectedRevision: event.revision, changes: { state } }); setNote(null); }
    catch (error) { setNote(error instanceof ApiFailure && error.code.endsWith('CONFLICT') ? C.conflict : C.notSaved); }
    onChanged();
  }
  const row = (event: CalendarEvent) => (
    <li key={event.id} className={`tday-row${event.state === 'done' ? ' is-done' : ''}${event.state === 'missed' ? ' is-missed' : ''}${event.source === 'routine' ? ' is-routine' : ''}`}>
      <span className="tday-row__time">{event.allDay ? '' : f.clockTime(event.start)}</span>
      <span className="tday-row__main">
        <span className="tday-row__title">{event.title}
          {event.type && <span className={`tday-badge tday-type--${event.type}`}>{C.type[event.type]}</span>}
        </span>
        <span className="tday-row__meta">{[
          event.source === 'board' ? null : (C.source[event.source]),
          event.due ? C.due(new Intl.DateTimeFormat(t.locale, { weekday: 'long', day: 'numeric' }).format(new Date(event.due.length === 10 ? `${event.due}T12:00:00` : event.due))) : null,
          event.state === 'missed' ? C.state.missed : null,
        ].filter(Boolean).join(' · ')}</span>
      </span>
      <span className="tday-row__actions">
        {event.editableFields.includes('state') && event.state !== 'done' && <button type="button" className="btn btn--secondary btn--sm" onClick={() => void mark(event, 'done')}>{C.done}</button>}
        {event.editableFields.includes('state') && event.state === 'done' && <button type="button" className="btn btn--ghost btn--sm" onClick={() => void mark(event, 'planned')}>{C.reopen}</button>}
        {event.link && <a className="btn btn--ghost btn--sm" href={event.link} target={event.link.startsWith('/') ? undefined : '_blank'} rel="noreferrer">{C.open}</a>}
      </span>
    </li>
  );
  return (
    <section className="tday-day" aria-labelledby="h-day">
      <div className="tsimple__label">
        <h2 id="h-day">{t.today.day}</h2>
        <Link to={paths.calendar('day')} className="block__more">{t.today.openCalendar}<ArrowRight size={13} aria-hidden="true" /></Link>
      </div>
      {reminders.length > 0 && (
        <ul className="tday-now">
          {reminders.map(reminder => {
            const event = snapshot.events.find(item => item.id === reminder.itemId);
            return <li key={reminder.id} className={reminder.state === 'missed' ? 'is-missed' : ''}>
              {reminder.state === 'missed' ? t.today.missedAt(f.clockTime(reminder.at)) : t.today.nowReminder} · <strong>{event?.title ?? ''}</strong>
            </li>;
          })}
        </ul>
      )}
      <ul className="tday-list">
        {timed.map((event, index) => (
          <FragmentWithNow key={event.id} showNow={index === nowIndex} label={f.clockTime(new Date(now).toISOString())}>{row(event)}</FragmentWithNow>
        ))}
        {(nowIndex === -1) && <li className="tday-nowline" aria-label={t.today.now}><span>{f.clockTime(new Date(now).toISOString())}</span><span className="tday-nowline__bar" /></li>}
      </ul>
      {routines.length > 0 && (
        <details className="tday-routines">
          <summary>{t.today.routines(routines.length)}</summary>
          <ul className="tday-list">{routines.map(row)}</ul>
        </details>
      )}
      {notices.length > 0 && (
        <ul className="tday-notices" role="status">
          {notices.map(notice => <NoticeLine key={`${notice.source}:${notice.code}:${notice.itemId ?? ''}`} notice={notice} item={snapshot.events.find(event => event.id === `coach:${notice.itemId}` || event.id === notice.itemId) ?? null} />)}
        </ul>
      )}
      {/* An unreadable source hides its items: its notice above replaces "Nothing planned today". */}
      {timed.length === 0 && routines.length === 0 && untimed.length === 0 && !notices.some(unreadable) && <p className="calm">{t.today.emptyDay}</p>}
      {untimed.length > 0 && (
        <div className="tday-untimed">
          <h3>{t.today.untimed}</h3>
          <div className="tday-untimed__grid">
            {[...TYPES, null].map(type => {
              const items = untimed.filter(event => event.type === type);
              if (items.length === 0) return null;
              return (
                <div key={type ?? 'none'} className="tday-untimed__col">
                  <span className={`tday-untimed__type tday-type--${type ?? 'none'}`}>{type ? C.type[type] : C.noType}</span>
                  <ul className="tday-list">{items.map(row)}</ul>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {note && <p className="tday-note" role="status">{note}</p>}
    </section>
  );
}
function FragmentWithNow({ showNow, label, children }: { showNow: boolean; label: string; children: React.ReactNode }) {
  return <>{showNow && <li className="tday-nowline"><span>{label}</span><span className="tday-nowline__bar" /></li>}{children}</>;
}

/** One notice of the day. On Today, a notice whose item names the private topic, by its id or its fields, does not say the id. */
function NoticeLine({ notice, item }: { notice: CalendarSnapshot['notices'][number]; item: CalendarEvent | null }) {
  const { t } = useI18n();
  const { masked } = usePrivateRow([notice.itemId, item?.title, item?.detail, item?.link, item?.provenance.label]);
  return <li className={masked ? 'is-private' : undefined}>{noticeText(notice, t.calendar, masked)}</li>;
}

/** What agents proposed and nobody added yet: never counted as planned. */
export function Proposals({ snapshot, onChanged }: { snapshot: CalendarSnapshot; onChanged: () => void }) {
  const { t, locale } = useI18n();
  const C = t.calendar;
  const now = useNow();
  const today = dayKey(now);
  const proposed = snapshot.events.filter(event => event.state === 'proposed' && eventDay(event) >= today)
    .sort((a, b) => a.start.localeCompare(b.start));
  const [note, setNote] = useState<string | null>(null);
  if (proposed.length === 0) return null;
  const fmt = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const fmtDay = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'short' });
  async function decide(event: CalendarEvent, state: 'planned' | 'dropped') {
    try { await api.calendarUpdate(event.id, { requestId: newIdentity(), expectedRevision: event.revision, changes: { state } }); setNote(null); }
    catch (error) { setNote(error instanceof ApiFailure && error.code.endsWith('CONFLICT') ? C.conflict : C.notSaved); }
    onChanged();
  }
  async function addAll() {
    for (const event of proposed) if (!(event.proposal?.kind === 'change' && event.proposal.target?.source === 'github')) await decide(event, 'planned');
  }
  return (
    <section className="tday-proposals" aria-labelledby="h-proposals">
      <div className="tsimple__label">
        <h2 id="h-proposals">{t.today.proposals(proposed.length)}</h2>
        {proposed.length > 1 && <button type="button" className="btn btn--ghost btn--sm block__more" onClick={() => void addAll()}>{t.today.addAll}</button>}
      </div>
      <ul className="tday-list">
        {proposed.map(event => <ProposalRow key={event.id} event={event} when={event.allDay ? fmtDay.format(new Date(`${event.start}T12:00:00`)) : fmt.format(new Date(event.start))}
          onChanged={onChanged} decide={state => void decide(event, state)} />)}
      </ul>
      {note && <p className="tday-note" role="status">{note}</p>}
    </section>
  );
}

/** One proposal. On Today, one that names the private topic reads "Private action" until he reveals it (lib/todayPrivacy). */
function ProposalRow({ event, when, onChanged, decide }: { event: CalendarEvent; when: string; onChanged: () => void; decide: (state: 'planned' | 'dropped') => void }) {
  const { t } = useI18n();
  const C = t.calendar;
  // Every string the row can show: its words, its link, what it would change, and who proposed it (its source label).
  const { masked } = usePrivateRow([event.title, event.detail, event.link, event.proposal, event.github, event.provenance.label]);
  return (
    <li className={`tday-proposal${masked ? ' is-private' : ''}`}>
      <span className="tday-row__main">
        <span className="tday-row__title">{masked ? t.today.v2.privateAction : event.title}
          {event.type && !masked && <span className={`tday-badge tday-type--${event.type}`}>{C.type[event.type]}</span>}
        </span>
        <span className="tday-row__meta">{when}{masked ? '' : ` · ${event.provenance.label}`}</span>
        {!masked && <ProposalExtras event={event} onChanged={onChanged} />}
      </span>
      <span className="tday-row__actions">
        {!(event.proposal?.kind === 'change' && event.proposal.target?.source === 'github') &&
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => decide('planned')}>{C.add}</button>}
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => decide('dropped')}>{C.decline}</button>
      </span>
    </li>
  );
}

/** One line to the coordinator: the text goes to the assistant, which plans with Owner. */
export function CoordinatorField() {
  const { t } = useI18n();
  const [text, setText] = useState('');
  function send() {
    const value = text.trim();
    if (!value) return;
    companionStore.updateDraft(NEW_CHAT, { text: value });
    setRecipient('assistant');
    companionStore.setOpen(true);
    companionStore.focusComposer();
    setText('');
  }
  return (
    <form className="tday-ask" onSubmit={event => { event.preventDefault(); send(); }}>
      <label htmlFor="tday-ask" className="tday-ask__label">{t.today.coordinator}</label>
      <input id="tday-ask" value={text} onChange={event => setText(event.target.value)} placeholder={t.today.coordinatorHint} />
      <button type="submit" className="btn btn--primary btn--sm" disabled={!text.trim()} aria-label={t.today.send}><Send size={14} aria-hidden="true" /></button>
    </form>
  );
}

/** Planned items of today and how many questions wait, for the date line. */
export function useDayCounts(snapshot: CalendarSnapshot | null): number | null {
  const now = useNow();
  return useMemo(() => {
    if (!snapshot) return null;
    const today = dayKey(now);
    // Things to do, not the routines that run by themselves.
    return snapshot.events.filter(event => live(event) && event.source !== 'routine' && event.state === 'planned' && eventDay(event) === today).length;
  }, [snapshot, now]);
}
export { DAY_MS };

/**
 * What a proposal from a conversation needs to be decided: for a proposed
 * change, the current values beside the proposed ones; for a possible match,
 * "is it the same as …?". Nothing merges until Owner answers.
 */
export function ProposalExtras({ event, onChanged }: { event: CalendarEvent; onChanged: () => void }) {
  const { t, locale } = useI18n();
  const C = t.calendar;
  const [note, setNote] = useState<string | null>(null);
  const proposal = event.proposal;
  if (!proposal) return null;
  const when = (item: { start: string; allDay: boolean }) => item.allDay
    ? new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'short' }).format(new Date(`${item.start}T12:00:00`))
    : new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(item.start));
  async function match(targetId: string, targetRevision: string, decision: 'same' | 'distinct') {
    try {
      await api.calendarMatch(event.id, { requestId: newIdentity(), expectedRevision: event.revision, targetId, expectedTargetRevision: targetRevision, decision });
      setNote(null);
    } catch (error) { setNote(error instanceof ApiFailure && error.code.endsWith('CONFLICT') ? C.conflict : C.notSaved); }
    onChanged();
  }
  const target = proposal.kind === 'change' ? proposal.target ?? null : null;
  return (
    <div className="tday-extra">
      {target && (
        <p className="tday-extra__change">
          <span className="tday-extra__label">{C.changeProposed}</span>
          <span className="tday-extra__before">{target.title} · {when(target)}</span>
          <ArrowRight size={13} aria-hidden="true" />
          <span className="tday-extra__after">{event.title} · {when(event)}</span>
          {target.source === 'github' && target.link && <a href={target.link} target="_blank" rel="noreferrer">{C.changeOnGithub}</a>}
        </p>
      )}
      {(proposal.matchCandidates ?? []).map(candidate => (
        <p key={candidate.id} className="tday-extra__match">
          <span>{C.sameAs(candidate.title, when(candidate))}</span>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => void match(candidate.id, candidate.revision, 'same')}>{C.yes}</button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => void match(candidate.id, candidate.revision, 'distinct')}>{C.no}</button>
        </p>
      ))}
      {note && <p className="tday-note" role="status">{note}</p>}
    </div>
  );
}
