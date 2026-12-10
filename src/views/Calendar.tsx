import { PrivateGroup } from '../components/PrivateRows';
import { Select } from '../components/Select';
import { Segmented } from '../components/System';
import { usePageView } from '../lib/pageView';
import { recordedRoutineEvents, routineDayGroups, routineNights, type RoutineDayGroup } from '../lib/calendarRoutines';
import { PrivateGuard, usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';
import { privateName } from '../lib/privateName';
import { ASSISTANT_PANEL } from '../lib/features';
import { useEffect, useMemo, useRef, useState } from 'react';
import FullCalendar from '@fullcalendar/react';
import timeGridPlugin from '@fullcalendar/timegrid';
import dayGridPlugin from '@fullcalendar/daygrid';
import interactionPlugin from '@fullcalendar/interaction';
import frLocale from '@fullcalendar/core/locales/fr';
import type { DateSelectArg, DatesSetArg, EventClickArg, EventContentArg, EventDropArg, EventInput, EventMountArg } from '@fullcalendar/core';
import type { EventResizeDoneArg } from '@fullcalendar/interaction';
import { ArrowLeft, ChevronLeft, ChevronRight, Command, ExternalLink, ListFilter, X } from 'lucide-react';
import type {
  CalendarCreatedBy, CalendarDefinition, CalendarEvent, CalendarItemState, CalendarItemType, CalendarProviderAccountView, CalendarSnapshot, CalendarSource,
} from '../../shared/calendar';
import { api, ApiFailure } from '../api';
import { Link, navigate, parseRoute, paths, type CalendarMode } from '../router';
import { useI18n } from '../i18n';
import { useNow, useResource, useVisibleInterval } from '../lib/hooks';
import { setRecipient } from '../lib/personalAgents';
import { AskCreator, ItemContext } from '../components/CalendarItemContext';
import { BlockNotes, BlockOpen } from '../components/CalendarBlockLink';
import { EventLabel, eventTooltip } from '../components/CalendarEventLabel';
import { belongsTo, boardOrigins, boardPath, isProviderSource, itemLink, noticeText, shownSnapshot } from '../lib/calendarItem';
import { CalendarProviderConnect, type ConnectTarget } from '../components/CalendarProviderConnect';
import { CalendarOffline } from '../components/CalendarOffline';
import { requestId as newIdentity } from '../lib/uuid';
import { companionStore } from '../state/companion';
import { ProposalExtras } from '../components/TodayDay';
import { ColumnLayout, NarrowFoldButton } from '../components/ColumnLayout';
import { useViewportWidth } from '../lib/dockLayout';
import { useFolded } from '../lib/columns';
import '../styles/calendar.css';

/*
 * Owner's calendar, in the manner of Notion Calendar: one grid for the day,
 * the week or the month; the calendars beside it with what agents may see;
 * a panel for the selected event or the one being created. Each source keeps
 * its own records: external events and evening slots are read-only here, a
 * Coach card changes only its state (its panel shows its detail, link and
 * source, and asks the Coach), and agents' proposals wait for "Add".
 */

const VIEW: Record<CalendarMode, string> = { day: 'timeGridDay', week: 'timeGridWeek', month: 'dayGridMonth' };
const TYPES: Exclude<CalendarItemType, null>[] = ['learn', 'online', 'inperson', 'pro', 'perso'];
const BOARD_SOURCES: CalendarSource[] = ['board', 'coach', 'trial', 'routine'];
type Group = 'board' | 'eventkit' | 'github' | 'provider';
const groupOf = (source: CalendarSource): Group =>
  source === 'eventkit' ? 'eventkit' : source === 'github' ? 'github' : isProviderSource(source) ? 'provider' : 'board';
const REFRESH_MS = 60_000;
/** While Google or Microsoft is being read: a short refresh, for at most this long, then back to the minute. */
const FAST_MS = 2_000;
const FAST_LIMIT_MS = 2 * 60_000;

/** What the grid shows beyond each calendar's own switch: kept in this browser only. */
interface Filters { proposed: boolean; done: boolean; types: Record<Exclude<CalendarItemType, null> | 'none', boolean>; hiddenAuthors: CalendarCreatedBy[] }
const FILTERS_KEY = 'master-board.calendar.filters';
const ALL_TYPES = { learn: true, online: true, inperson: true, pro: true, perso: true, none: true };
function readFilters(): Filters {
  try {
    const raw = JSON.parse(localStorage.getItem(FILTERS_KEY) ?? 'null') as Partial<Filters> | null;
    return { proposed: raw?.proposed ?? true, done: raw?.done ?? true, types: { ...ALL_TYPES, ...(raw?.types ?? {}) }, hiddenAuthors: raw?.hiddenAuthors ?? [] };
  } catch { return { proposed: true, done: true, types: { ...ALL_TYPES }, hiddenAuthors: [] }; }
}
function saveFilters(filters: Filters) { try { localStorage.setItem(FILTERS_KEY, JSON.stringify(filters)); } catch { /* private window: keep for this visit */ } }
const shown = (event: CalendarEvent, filters: Filters) =>
  (event.state !== 'proposed' || filters.proposed) && (event.state !== 'done' || filters.done) &&
  (!BOARD_SOURCES.includes(event.source) || filters.types[event.type ?? 'none'] !== false) &&
  (!event.createdBy || !filters.hiddenAuthors.includes(event.createdBy));

interface Draft { start: string; end: string; allDay: boolean }

export function CalendarView({ mode, date }: { mode: CalendarMode; date: string | null }) {
  const { t, f, locale } = useI18n();
  const C = t.calendar;
  const [routineView, setRoutineView] = usePageView('master-board:calendar:routines', ['events', 'night'], 'events');
  const [nightId, setNightId] = useState<string | null>(null);
  const { reveal, found, revision } = usePrivacy();
  const ref = useRef<FullCalendar>(null);
  // Timed blocks in the day and week grids: title first (see EventLabel). All-day and month items keep the default.
  const clock = (date: Date | null) => (date ? f.clockTime(date.toISOString()) : '');
  const timed = (arg: EventContentArg | EventMountArg) => !arg.event.allDay && arg.view.type.startsWith('timeGrid');
  const label = (arg: EventContentArg) => {
    const routine = (arg.event.extendedProps.source as CalendarEvent | undefined)?.routine;
    if (routine) return <div className="cal-routine-label"><time>{clock(arg.event.start)}</time><span>{arg.event.title}</span><span>{t.todayPage.routineOutcome[routine.outcome]}</span></div>;
    if (!timed(arg)) return true;
    const { start, end } = arg.event;
    return <EventLabel title={arg.event.title} start={clock(start)} end={end ? clock(end) : null} durationMs={start && end ? end.getTime() - start.getTime() : 0} />;
  };
  const mount = (arg: EventMountArg) => {
    if (timed(arg)) arg.el.title = eventTooltip(arg.event.title, clock(arg.event.start), arg.event.end ? clock(arg.event.end) : null);
  };
  const [range, setRange] = useState<{ from: string; to: string; title: string } | null>(null);
  const data = useResource(range ? `calendar:${range.from}:${range.to}` : null, (_, signal) => api.calendar(range!.from, range!.to, signal));
  const [kept, setKept] = useState<CalendarSnapshot | null>(null);
  const snapshot = data.data ? shownSnapshot(data.data) : kept;
  if (data.data && snapshot !== kept) setKept(snapshot);
  const fast = useBoundedFlag(snapshot?.providers?.refreshing === true, FAST_LIMIT_MS);
  useVisibleInterval(data.refresh, fast ? FAST_MS : REFRESH_MS, range !== null);
  // #446: Back from the page a block opened shows the same day, the same block and the same scroll.
  const [back] = useState(() => returnPointFor(mode, date));
  const [selectedId, setSelectedId] = useState<string | null>(back?.eventId ?? null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<ConnectTarget | null | false>(false);
  const openConnect = (target: ConnectTarget | null) => { setSelectedId(null); setNightId(null); setDraft(null); setSideOpen(false); setConnecting(target); };
  const [filters, setFiltersState] = useState<Filters>(readFilters);
  // Narrow page: the calendars and filters open over the grid instead of beside it.
  const [sideOpen, setSideOpen] = useState(false);
  const setFilters = (next: Filters) => { setFiltersState(next); saveFilters(next); };

  const hidden = useMemo(() => new Set((snapshot?.events ?? []).filter(event => !reveal && privateRow([event, snapshot?.settings.calendars.find(calendar => calendar.id === event.calendarId)])).map(event => event.id)), [snapshot, reveal, revision]);
  useEffect(() => { if (hidden.size) found(); }, [hidden, found]);
  const calendars = useMemo(() => snapshot?.settings.calendars ?? [], [snapshot]);
  const byId = useMemo(() => new Map(calendars.map(calendar => [calendar.id, calendar])), [calendars]);
  const visible = useMemo(() => (snapshot?.events ?? []).filter(event => byId.get(event.calendarId)?.enabled !== false && event.state !== 'dropped' && shown(event, filters)), [snapshot, byId, filters]);
  const nights = useMemo(() => routineNights(visible.filter(event => !hidden.has(event.id))), [visible, hidden]);
  const dayGroups = useMemo(() => routineDayGroups(visible.filter(event => !hidden.has(event.id))), [visible, hidden]);
  const selectedNight = routineView === 'night' ? nights.find(night => night.id === nightId) ?? null : dayGroups.find(group => group.id === nightId) ?? null;
  const groupTitle = selectedNight && 'name' in selectedNight ? selectedNight.name : t.todayPage.nightTitle;
  const events = useMemo<EventInput[]>(() => {
    const individual = visible.filter(event => !hidden.has(event.id) && !event.routine)
      .map(event => toInput(event, byId.get(event.calendarId) ?? null));
    if (routineView === 'night') individual.push(...nights.map(night => ({ id: night.id, title: `${t.todayPage.nightTitle} · ${t.todayPage.runs(night.events.length)}`,
      start: night.start, end: night.end, allDay: false, editable: false, durationEditable: false, classNames: ['cal-ev', 'cal-ev--night'] })));
    return individual;
  }, [visible, byId, routineView, nights, hidden, t]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') { setNightId(null); setSelectedId(null); } };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, []);
  const selected = snapshot?.events.find(event => event.id === selectedId && !hidden.has(event.id)) ?? null;

  const api_ = () => ref.current?.getApi();
  useEffect(() => { returnPoint = null; }, []);
  /** Before « Ouvrir » leaves: this history step now names the day shown, so Back returns to it, with the block and the scroll. */
  const leaveFrom = (event: CalendarEvent) => {
    const shown = api_()?.getDate();
    const day = shown ? `${shown.getFullYear()}-${String(shown.getMonth() + 1).padStart(2, '0')}-${String(shown.getDate()).padStart(2, '0')}` : date;
    returnPoint = { mode, day, eventId: event.id, scrollTime: gridTopTime(grid.current) };
    // Only the address of this step changes: no render, no move. The link then adds the new step.
    window.history.replaceState(window.history.state, '', paths.calendar(mode, day));
  };
  // Folding this column or the sidebar changes the grid's width without a window resize: measure it again.
  const sideFolded = useFolded('calendar');
  const narrow = useViewportWidth() <= 860;
  const sidebarFolded = useFolded('sidebar');
  // The narrow overlay belongs to narrow screens; a wider window uses the column's own button.
  useEffect(() => { if (!narrow) setSideOpen(false); }, [narrow]);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!grid.current) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => ref.current?.getApi().updateSize());
    });
    observer.observe(grid.current);
    return () => { observer.disconnect(); window.cancelAnimationFrame(frame); };
  }, []);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => ref.current?.getApi().updateSize());
    return () => window.cancelAnimationFrame(frame);
  }, [sideFolded, sidebarFolded]);
  const setMode = (next: CalendarMode) => {
    api_()?.changeView(VIEW[next]);
    // A new history step: Back returns to the previous view, then to the page you came from.
    navigate(paths.calendar(next, date));
  };
  const fail = (error: unknown) => {
    const code = error instanceof ApiFailure ? error.code : '';
    setNote(code.endsWith('CONFLICT') ? C.conflict : code === 'CALENDAR_DEMO_READ_ONLY' ? C.demo : C.notSaved);
    data.reload();
  };
  async function update(event: CalendarEvent, changes: Parameters<typeof api.calendarUpdate>[1]['changes']) {
    try { await api.calendarUpdate(event.id, { requestId: newIdentity(), expectedRevision: event.revision, changes }); setNote(null); data.reload(); }
    catch (error) { fail(error); }
  }
  async function move(arg: EventDropArg | EventResizeDoneArg) {
    const event = arg.event.extendedProps.source as CalendarEvent;
    const changes = { start: arg.event.startStr, end: arg.event.endStr || null, allDay: arg.event.allDay };
    try { await api.calendarUpdate(event.id, { requestId: newIdentity(), expectedRevision: event.revision, changes }); setNote(null); data.reload(); }
    catch (error) { arg.revert(); fail(error); }
  }
  function askCoordinator() {
    setRecipient('assistant');
    companionStore.setOpen(true);
    companionStore.focusComposer();
  }

  return (
    <div className={`view cal${selected || selectedNight || draft || connecting !== false ? ' has-panel' : ''}${sideOpen ? ' side-open' : ''}${narrow && sideFolded ? ' is-side-folded' : ''}`}>
      <ColumnLayout column="calendar" className="cal__layout" side={
      <aside id="cal-side" className="cal__side" aria-label={C.title}>
        <MiniMonth onPick={day => api_()?.gotoDate(day)} anchor={range?.from ?? null} />
        <CalendarList snapshot={snapshot} onChanged={data.reload} onError={fail} filters={filters} onFilters={setFilters} onConnect={openConnect} />
      </aside>}>

      <section className="cal__main">
        <header className="cal__bar" data-guide-id="calendar-header">
          <NarrowFoldButton column="calendar" controls="cal-side" className="cal__fold" />
          <Link to={paths.today()} className="btn btn--ghost btn--sm cal__back"><ArrowLeft size={14} aria-hidden="true" />{t.nav.today}</Link>
          <h1 className="cal__title">{range?.title ?? C.title}</h1>
          <button type="button" data-guide-id="calendar-today" className="btn btn--secondary btn--sm" onClick={() => api_()?.today()}>{C.today}</button>
          <button type="button" data-guide-id="calendar-prev" className="btn btn--ghost btn--icon" aria-label={C.previous} onClick={() => api_()?.prev()}><ChevronLeft size={16} /></button>
          <button type="button" data-guide-id="calendar-next" className="btn btn--ghost btn--icon" aria-label={C.next} onClick={() => api_()?.next()}><ChevronRight size={16} /></button>
          <span className="cal__spacer" />
          <button type="button" data-guide-id="calendar-filters" className="btn btn--secondary btn--sm cal__filters" aria-expanded={sideOpen} onClick={() => setSideOpen(!sideOpen)}>
            <ListFilter size={14} aria-hidden="true" />{C.calendars}</button>
          {ASSISTANT_PANEL && <button type="button" className="btn btn--secondary btn--sm cal__ask" onClick={askCoordinator}><Command size={14} aria-hidden="true" />{C.ask}</button>}
          <div className="cal__modes" role="group" aria-label={C.title}>
            {(['day', 'week', 'month'] as const).map(item => (
              <button key={item} type="button" className={item === mode ? 'is-on' : ''} aria-pressed={item === mode} onClick={() => setMode(item)}>{C.mode[item]}</button>
            ))}
          </div>
        </header>
        <div className="cal-routine-toolbar"><Segmented label={t.todayPage.routines} value={routineView} onChange={value => { setRoutineView(value); setNightId(null); }} options={[{ value: 'events', label: t.todayPage.events }, { value: 'night', label: t.todayPage.night }]} /></div>
        {note && <p className="cal__note" role="status">{note}</p>}
        <CalendarOffline access={snapshot?.eventKit} onReconnected={data.reload} className="cal__offline" />
        {!snapshot && data.error && <p className="cal__note">{C.unavailable}</p>}
        <PrivateGroup count={visible.filter(event => hidden.has(event.id)).length} />
        <div className={`cal-schedule${routineView === 'events' && dayGroups.length ? ' has-routines' : ''}`}><div ref={grid} className="cal__grid">
          <FullCalendar
            ref={ref}
            plugins={PLUGINS}
            initialView={mode === 'week' && window.innerWidth < 760 ? VIEW.day : VIEW[mode]}
            initialDate={date ?? undefined}
            locales={LOCALES}
            locale={locale === 'fr' ? 'fr' : 'en-gb'}
            firstDay={1}
            headerToolbar={false}
            height="100%"
            nowIndicator
            scrollTime={back?.scrollTime ?? '07:30:00'}
            slotMinTime={calendars.some(calendar => calendar.id === 'routine' && calendar.enabled) ? '00:00:00' : '06:00:00'}
            slotDuration={`00:${SLOT_MINUTES}:00`}
            slotEventOverlap={false}
            allDayText={C.allDay}
            dayMaxEvents={4}
            // #398 (third Sol pass): a short event is at least one line tall, and the grid places events by that height,
            // so two close short events sit side by side instead of overlapping (a CSS min-height overlapped them).
            eventMinHeight={22}
            selectable
            selectMirror
            unselectAuto={false}
            events={events}
            eventTimeFormat={CLOCK_FORMAT}
            eventContent={label}
            eventDidMount={mount}
            slotLabelFormat={CLOCK_FORMAT}
            datesSet={(arg: DatesSetArg) => setRange(previous => previous && previous.from === arg.startStr && previous.to === arg.endStr
              ? previous : { from: arg.startStr, to: arg.endStr, title: arg.view.title })}
            select={(arg: DateSelectArg) => { setSelectedId(null); setNightId(null); setConnecting(false); setDraft({ start: arg.startStr, end: arg.endStr, allDay: arg.allDay }); }}
            eventClick={(arg: EventClickArg) => { arg.jsEvent.preventDefault(); setDraft(null); setConnecting(false); setNightId(arg.event.id.startsWith('routine-night:') ? arg.event.id : null); setSelectedId(arg.event.id.startsWith('routine-night:') ? null : arg.event.id); }}
            eventDrop={arg => void move(arg)}
            eventResize={arg => void move(arg)}
          />
        </div>
        {routineView === 'events' && dayGroups.length > 0 && <RoutineRail groups={dayGroups} onOpen={group => { setDraft(null); setConnecting(false); setSelectedId(null); setNightId(group.id); }} />}
        </div>
      </section>

      <aside className="cal__panel" aria-label={connecting !== false ? C.accounts.panelLabel : selectedNight ? groupTitle : selected?.title ?? C.newTitle}>
        {connecting !== false && <CalendarProviderConnect target={connecting} onClose={() => setConnecting(false)} onConnected={data.reload} />}
        {draft && <CreatePanel draft={draft} onClose={() => { setDraft(null); api_()?.unselect(); }}
          onCreated={() => { setDraft(null); api_()?.unselect(); data.reload(); }} onError={fail} />}
        {selectedNight && !draft && <div className="cal-panel cal-night-panel">
          <div className="cal-panel__head"><h2>{groupTitle} · {f.longDay(selectedNight.day)}</h2><button type="button" className="btn btn--ghost" onClick={() => setNightId(null)}>{C.close}</button></div>
          <p>{t.todayPage.runCount(recordedRoutineEvents(selectedNight.events).length)}</p>
          <ol className="cal-night-runs">{selectedNight.events.map(event => <li key={event.id}>
            <button type="button" onClick={() => { setNightId(null); setSelectedId(event.id); }}>{event.title}</button>
            <time dateTime={event.start}>{f.fullDateTime(event.start)}</time>
            <span>{t.todayPage.routineOutcome[event.routine!.outcome]}</span>
            <ItemContext event={event} />
          </li>)}</ol>
        </div>}
        {selected && !draft && <EventPanel event={selected} calendar={byId.get(selected.calendarId) ?? null}
          onLeave={() => leaveFrom(selected)} onClose={() => setSelectedId(null)} onUpdate={changes => void update(selected, changes)} onChanged={data.reload} />}
      </aside>
      </ColumnLayout>
    </div>
  );
}

/** Routines have natural-height rows beside the day grid, never duration-based event lanes. */
function RoutineRail({ groups, onOpen }: { groups: RoutineDayGroup[]; onOpen: (group: RoutineDayGroup) => void }) {
  const { t, f } = useI18n();
  const days = [...new Set(groups.map(group => group.day))];
  return <aside className="cal-routine-rail" aria-label={t.todayPage.routines}>
    {days.map(day => <section key={day} aria-label={f.longDay(day)}>
      <h3>{f.longDay(day)}</h3>
      <ul>{groups.filter(group => group.day === day).map(group => {
        const outcomes = new Map<string, number>();
        for (const event of group.events) { const word = t.todayPage.routineOutcome[event.routine!.outcome]; outcomes.set(word, (outcomes.get(word) ?? 0) + 1); }
        const scheduled = group.events.every(event => event.routine!.outcome === 'scheduled');
        const runs=recordedRoutineEvents(group.events).length;
        const summary=[...(runs?[t.todayPage.runCount(runs)]:[]),...[...outcomes].map(([word,n])=>t.todayPage.countOutcome(n,word))].join(', ');
        return <li key={group.id}><button type="button" className={`cal-routine-row${scheduled ? ' is-scheduled' : ''}`} onClick={() => onOpen(group)}>
          <time dateTime={group.events[0].start}>{f.clockTime(group.events[0].start)}</time>
          <span className="cal-routine-row__name">{group.name}</span>
          <span className="cal-routine-row__outcome">{group.events.length > 1 ? summary : t.todayPage.routineOutcome[group.events[0].routine!.outcome]}</span>
        </button></li>;
      })}</ul>
    </section>)}
  </aside>;
}

/** One event as the grid draws it: board items by their type, external calendars by their own color. */
function toInput(event: CalendarEvent, calendar: CalendarDefinition | null): EventInput {
  const typed = BOARD_SOURCES.includes(event.source);
  const classNames = ['cal-ev', ...(event.routine ? ['cal-ev--routine'] : []), `cal-ev--${event.state}`, typed ? `cal-ev--type-${event.type ?? 'none'}` : 'cal-ev--external'];
  const color = !typed && calendar ? calendar.color : null;
  return {
    id: event.id, title: event.title, start: event.start, end: event.end ?? undefined, allDay: event.allDay,
    editable: event.editableFields.includes('start'), durationEditable: event.editableFields.includes('end'),
    classNames, extendedProps: { source: event },
    ...(color ? { backgroundColor: 'var(--surface-muted)', borderColor: 'var(--line-strong)', textColor: 'var(--ink)' } : {}),
  };
}
const withAlpha = (color: string, alpha: number) => /^#[0-9a-f]{6}$/i.test(color)
  ? `${color}${Math.round(alpha * 255).toString(16).padStart(2, '0')}` : color;

/** #446: where Back from a block's « Ouvrir » returns. Read once, by the calendar shown at that address. */
let returnPoint: { mode: CalendarMode; day: string | null; eventId: string; scrollTime: string | null } | null = null;
/**
 * The time at the top of the day grid, to the second, so the grid opens there again (FullCalendar's own `scrollTime`).
 * Read from the slot rows: their first time and their height. Null outside the day and week grids.
 */
function gridTopTime(root: HTMLElement | null): string | null {
  const scroller = root?.querySelector<HTMLElement>('.fc-timegrid-body')?.closest<HTMLElement>('.fc-scroller');
  const slots = root ? [...root.querySelectorAll<HTMLElement>('.fc-timegrid-slot-lane[data-time]')] : [];
  if (!scroller || slots.length < 2) return null;
  const height = slots[1].getBoundingClientRect().top - slots[0].getBoundingClientRect().top;
  const [h, m] = (slots[0].dataset.time ?? '00:00').split(':').map(Number);
  if (!(height > 0) || !Number.isFinite(h) || !Number.isFinite(m)) return null;
  const seconds = Math.round((h * 60 + m) * 60 + (scroller.scrollTop / height) * SLOT_MINUTES * 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}
const SLOT_MINUTES = 30;
/*
 * #446: FullCalendar's options keep one identity across renders. A new array or object on each render reset the
 * view's dates, and the grid jumped back to its scroll time each time a block was clicked.
 */
const PLUGINS = [timeGridPlugin, dayGridPlugin, interactionPlugin];
const LOCALES = [frLocale];
const CLOCK_FORMAT = { hour: '2-digit', minute: '2-digit', hour12: false } as const;
const returnPointFor = (mode: CalendarMode, date: string | null) =>
  returnPoint && returnPoint.mode === mode && returnPoint.day === date ? returnPoint : null;
const knownPath = (path: string) => parseRoute(path).view !== 'missing';

function EventPanel({ event, calendar, onLeave, onClose, onUpdate, onChanged }: {
  event: CalendarEvent; calendar: CalendarDefinition | null; onLeave: () => void; onClose: () => void; onChanged: () => void;
  onUpdate: (changes: { state?: 'planned' | 'done' | 'dropped'; type?: CalendarItemType }) => void;
}) {
  const { t, f, locale } = useI18n();
  const C = t.calendar;
  const now = useNow();
  const can = (field: string) => event.editableFields.includes(field as never);
  const sourceName = calendar?.title ?? C.source[event.source];
  const day = event.allDay ? new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${event.start}T12:00:00`)) : null;
  const when = day ?? `${f.fullDateTime(event.start)}${event.end ? ` – ${f.clockTime(event.end)}` : ''}`;
  const coach = event.source === 'coach';
  const link = event.link && !boardPath(event.link, boardOrigins(), knownPath) ? itemLink(event.link) : null;
  const outside = link && !link.internal && /^https?:\/\//i.test(link.href) ? link : null;
  return (
    <div className={`cal-panel${event.routine ? ' is-routine' : ''}`}>
      <div className="cal-panel__head">
        <span className={`cal-panel__state cal-panel__state--${event.state}`}>{event.routine ? t.todayPage.routineOutcome[event.routine.outcome] : event.state === 'proposed' ? C.proposedBy(event.provenance.label) : C.state[event.state]}</span>
        <button type="button" className="btn btn--ghost btn--icon" aria-label={C.close} onClick={onClose}><X size={16} /></button>
      </div>
      <h2 className="cal-panel__title">{event.title}</h2>
      <p className="cal-panel__when">{coach && day ? `${day} · ${C.allDayLong}` : when}</p>
      {!coach && <p className="cal-panel__source">{sourceName}</p>}
      {event.due && <p className="cal-panel__line">{C.due(f.fullDateTime(event.due))}</p>}
      {!event.routine && <BlockOpen event={event} onLeave={onLeave} />}
      {!event.routine && <BlockNotes notes={event.detail} />}
      {(coach || event.routine) && <ItemContext event={event} body={!!event.routine} />}
      {event.reminders.filter(reminder => reminder.state !== 'cancelled').map(reminder => (
        <p key={reminder.id} className="cal-panel__line">{C.reminder(f.clockTime(reminder.at))} · {reminderState(reminder.state, C)}</p>
      ))}
      {(BOARD_SOURCES.includes(event.source) && !event.routine) && (
        <div className="cal-panel__types" role="group" aria-label={C.noType}>
          {TYPES.map(type => (
            <button key={type} type="button" disabled={!can('type')} aria-pressed={event.type === type}
              className={`cal-chip cal-chip--${type}${event.type === type ? ' is-on' : ''}`} onClick={() => onUpdate({ type })}>{C.type[type]}</button>
          ))}
        </div>
      )}
      {event.state === 'proposed' && <ProposalExtras event={event} onChanged={onChanged} />}
      <div className="cal-panel__actions">
        {can('state') && event.state === 'proposed' && <>
          <button type="button" className="btn btn--primary btn--sm" onClick={() => onUpdate({ state: 'planned' })}>{C.add}</button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => onUpdate({ state: 'dropped' })}>{C.decline}</button>
        </>}
        {can('state') && (event.state === 'planned' || event.state === 'missed') && <>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => onUpdate({ state: 'done' })}>{C.done}</button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => onUpdate({ state: 'dropped' })}>{C.drop}</button>
        </>}
        {can('state') && event.state === 'done' && <button type="button" className="btn btn--ghost btn--sm" onClick={() => onUpdate({ state: 'planned' })}>{C.reopen}</button>}
        {/* A link outside the Board (GitHub) keeps its own button, named by its host; a Board link is « Ouvrir » above. */}
        {!event.routine && outside && <a className="btn btn--ghost btn--sm" href={outside.href} target="_blank" rel="noreferrer">
          <ExternalLink size={14} aria-hidden="true" />{outside.label}</a>}
      </div>
      {event.editableFields.length === 0 && <p className="cal-panel__quiet">{C.readOnly(sourceName)}</p>}
      <AskCreator event={event} when={when} />
    </div>
  );
}

const reminderState = (state: string, C: { state: Record<CalendarItemState, string> }) =>
  state === 'missed' ? C.state.missed : state === 'delivered' ? '✓' : '';

function CreatePanel({ draft, onClose, onCreated, onError }: {
  draft: Draft; onClose: () => void; onCreated: () => void; onError: (error: unknown) => void;
}) {
  const { t, f, locale } = useI18n();
  const C = t.calendar;
  const [title, setTitle] = useState('');
  const [type, setType] = useState<CalendarItemType>(null);
  const [remind, setRemind] = useState(!draft.allDay);
  const [busy, setBusy] = useState(false);
  const when = draft.allDay
    ? new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${draft.start}T12:00:00`))
    : `${f.fullDateTime(draft.start)} – ${f.clockTime(draft.end)}`;
  async function create() {
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      await api.calendarCreate({
        requestId: newIdentity(),
        item: { title: title.trim(), start: draft.start, end: draft.end, allDay: draft.allDay, due: null, type, link: null },
        reminders: remind && !draft.allDay ? [{ at: draft.start }] : [],
      });
      onCreated();
    } catch (error) { onError(error); } finally { setBusy(false); }
  }
  return (
    <form className="cal-panel" onSubmit={event => { event.preventDefault(); void create(); }}>
      <div className="cal-panel__head">
        <span className="cal-panel__state">{C.newTitle}</span>
        <button type="button" className="btn btn--ghost btn--icon" aria-label={C.cancel} onClick={onClose}><X size={16} /></button>
      </div>
      <label className="cal-panel__field">{C.titleLabel}
        <input autoFocus value={title} onChange={event => setTitle(event.target.value)} />
      </label>
      <p className="cal-panel__when">{when}</p>
      <div className="cal-panel__types" role="group" aria-label={C.noType}>
        {TYPES.map(item => (
          <button key={item} type="button" aria-pressed={type === item} className={`cal-chip cal-chip--${item}${type === item ? ' is-on' : ''}`}
            onClick={() => setType(type === item ? null : item)}>{C.type[item]}</button>
        ))}
      </div>
      {!draft.allDay && <label className="cal-panel__check"><input type="checkbox" checked={remind} onChange={event => setRemind(event.target.checked)} />{C.remind}</label>}
      <div className="cal-panel__actions">
        <button type="submit" className="btn btn--primary btn--sm" disabled={!title.trim() || busy}>{C.create}</button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>{C.cancel}</button>
      </div>
    </form>
  );
}

/** The calendars beside the grid: on/off for the grid, and what agents may see of each external one. */
function CalendarList({ snapshot, onChanged, onError, filters, onFilters, onConnect }: {
  snapshot: CalendarSnapshot | null; onChanged: () => void; onError: (error: unknown) => void; filters: Filters; onFilters: (next: Filters) => void;
  onConnect: (target: ConnectTarget | null) => void;
}) {
  const { t, f } = useI18n();
  const C = t.calendar;
  const now = useNow();
  if (!snapshot) return <p className="cal__hint">{t.calendar.loading}</p>;
  const { settings, eventKit } = snapshot;
  async function change(id: string, patch: Partial<Pick<CalendarDefinition, 'enabled' | 'agentAccess'>>) {
    try {
      await api.calendarSettings({ expectedVersion: settings.version,
        calendars: settings.calendars.map(item => ({ id: item.id, enabled: item.enabled, agentAccess: item.agentAccess, ...(item.id === id ? patch : {}) })) });
      onChanged();
    } catch (error) { onError(error); }
  }
  async function connect() {
    try { await api.calendarConnect(); } catch (error) { onError(error); }
    onChanged();
  }
  const groups: Group[] = ['board', 'eventkit', 'provider', 'github'];
  const accounts = snapshot.providers?.accounts ?? [];
  const providerCalendars = settings.calendars.filter(item => isProviderSource(item.source));
  // A provider calendar whose account is not listed (yet): kept visible, under its provider's name.
  const orphans = providerCalendars.filter(item => !accounts.some(account => belongsTo(item, account)));
  // Only the authors that appear in this window: no empty switch.
  const authors = [...new Set(snapshot.events.map(event => event.createdBy).filter(Boolean))] as CalendarCreatedBy[];
  return (
    <div className="cal-list">
      {groups.map(group => {
        if (group === 'provider') return (
          <div key="provider" className="cal-list cal-acct__all" data-track-ignore>
            {accounts.map(account => (
              <ProviderAccount key={account.id} account={account} calendars={providerCalendars.filter(item => belongsTo(item, account))}
                refreshing={snapshot.providers?.refreshing === true} onChange={change} onChanged={onChanged} onConnect={onConnect} />
            ))}
            {(['google', 'microsoft'] as const).map(provider => {
              const items = orphans.filter(item => item.source === provider);
              return items.length > 0 && (
                <section key={provider} className="cal-list__group cal-acct">
                  <h2>{C.accounts.provider[provider]}</h2>
                  {items.map(item => <CalendarRow key={item.id} item={item} showAccount={false} onChange={change} />)}
                </section>
              );
            })}
          </div>
        );
        const items = settings.calendars.filter(item => groupOf(item.source) === group)
          .sort((a, b) => group === 'eventkit' ? (a.account ?? '').localeCompare(b.account ?? '') : 0);
        if (items.length === 0 && group !== 'eventkit') return null;
        return (
          <section key={group} className="cal-list__group">
            <h2>{C.groups[group]}</h2>
            {(group === 'eventkit' ? items.filter(item => item.enabled) : items).map(item => (
              <CalendarRow key={item.id} item={item} showAccount={group === 'eventkit'} onChange={change} />
            ))}
            {/* The Mac's other calendars stay out of the way until you open this fold. */}
            {group === 'eventkit' && items.some(item => !item.enabled) && (
              <details className="cal-list__more">
                <summary>{C.otherCalendars(items.filter(item => !item.enabled).length)}</summary>
                {items.filter(item => !item.enabled).map((item, index, rest) => (
                  <div key={item.id}>
                    {item.account && item.account !== rest[index - 1]?.account && <p className="cal-list__account">{item.account}</p>}
                    <CalendarRow item={item} showAccount={false} onChange={change} />
                  </div>
                ))}
              </details>
            )}
            {group === 'eventkit' && (
              <div className="cal-list__connect">
                <p className="cal-list__status">{C.connection[eventKit.state]}{eventKit.lastSyncedAt ? ` · ${C.synced(f.relativeTime(eventKit.lastSyncedAt, now))}` : ''}</p>
                {eventKit.state !== 'connected' && eventKit.state !== 'connecting' &&
                  <button type="button" className="btn btn--secondary btn--sm" onClick={() => void connect()}>{C.connect}</button>}
              </div>
            )}
          </section>
        );
      })}
      {snapshot.providers && (
        <button type="button" className="btn btn--secondary btn--sm cal-acct__add" onClick={() => onConnect(null)}>{C.accounts.add}</button>
      )}
      <section className="cal-list__group">
        <h2>{C.show}</h2>
        <label className="cal-list__row"><input type="checkbox" checked={filters.proposed} onChange={event => onFilters({ ...filters, proposed: event.target.checked })} />
          <span className="cal-list__swatch cal-list__swatch--dashed" aria-hidden="true" /><span className="cal-list__name">{C.showProposed}</span></label>
        <label className="cal-list__row"><input type="checkbox" checked={filters.done} onChange={event => onFilters({ ...filters, done: event.target.checked })} />
          <span className="cal-list__swatch cal-list__swatch--done" aria-hidden="true" /><span className="cal-list__name">{C.showDone}</span></label>
        <div className="cal-list__types" role="group" aria-label={C.types}>
          {([...TYPES, 'none'] as const).map(type => (
            <button key={type} type="button" aria-pressed={filters.types[type] !== false}
              className={`cal-chip cal-chip--${type}${filters.types[type] !== false ? ' is-on' : ''}`}
              onClick={() => onFilters({ ...filters, types: { ...filters.types, [type]: filters.types[type] === false } })}>
              {type === 'none' ? C.noType : C.type[type]}
            </button>
          ))}
        </div>
        {authors.length > 0 && <>
          <h3 className="cal-list__sub">{C.createdByTitle}</h3>
          <div className="cal-list__types" role="group" aria-label={C.createdByTitle}>
            {authors.map(author => {
              const on = !filters.hiddenAuthors.includes(author);
              return (
                <button key={author} type="button" aria-pressed={on} className={`cal-chip${on ? ' is-on cal-chip--author' : ''}`}
                  onClick={() => onFilters({ ...filters, hiddenAuthors: on ? [...filters.hiddenAuthors, author] : filters.hiddenAuthors.filter(item => item !== author) })}>
                  {C.createdBy[author]}
                </button>
              );
            })}
          </div>
        </>}
      </section>
      {[...new Map(snapshot.notices.filter(notice => notice.code !== 'SOURCE_MISSING').map(notice => [notice.itemId ? `${notice.source}:${notice.itemId}` : notice.source, notice])).values()].map(notice => (
        <p key={`${notice.source}:${notice.code}:${notice.itemId ?? ''}`} className="cal-list__notice">{privateName(noticeText(notice, C))}</p>
      ))}
    </div>
  );
}

/** One calendar: its switch for the grid and, once ticked, what agents may see of it. */
function CalendarRowContent({ item, showAccount, onChange }: {
  item: CalendarDefinition; showAccount: boolean; onChange: (id: string, patch: Partial<Pick<CalendarDefinition, 'enabled' | 'agentAccess'>>) => void;
}) {
  const { t } = useI18n();
  const C = t.calendar;
  return (
    <div className="cal-list__item">
      <label className="cal-list__row" title={showAccount && item.account ? item.account : undefined}>
        <input type="checkbox" checked={item.enabled} onChange={event => onChange(item.id, { enabled: event.target.checked })} />
        <span className="cal-list__swatch" style={{ background: 'var(--ink-3)' }} aria-hidden="true" />
        <span className="cal-list__name">{item.source === 'eventkit' || item.source === 'github' || isProviderSource(item.source) ? item.title : C.sourceName[item.source]}</span>
      </label>
      {item.source !== 'board' && item.source !== 'coach' && item.source !== 'trial' && item.source !== 'routine' && item.enabled && (
        <label className="cal-list__access">
          <span className="sr-only">{C.access}</span>
          <Select value={item.agentAccess} onChange={event => onChange(item.id, { agentAccess: event.target.value as CalendarDefinition['agentAccess'] })}>
            <option value="busy">{C.agentAccess.busy}</option>
            <option value="titles">{C.agentAccess.titles}</option>
          </Select>
        </label>
      )}
    </div>
  );
}

/**
 * One Google or Microsoft account: its address, its state, then its calendars. Calendars it has not been shown
 * stay folded and off; the server gives them "busy" for agents until Owner chooses.
 */
function ProviderAccountContent({ account, calendars, refreshing, onChange, onChanged, onConnect }: {
  account: CalendarProviderAccountView; calendars: CalendarDefinition[]; refreshing: boolean;
  onChange: (id: string, patch: Partial<Pick<CalendarDefinition, 'enabled' | 'agentAccess'>>) => void;
  onChanged: () => void; onConnect: (target: ConnectTarget) => void;
}) {
  const { t, f } = useI18n();
  const A = t.calendar.accounts;
  const now = useNow();
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);
  const on = calendars.filter(item => item.enabled);
  const off = calendars.filter(item => !item.enabled);
  const state = refreshing && account.state !== 'sign-in-needed' ? 'syncing' : account.state;
  const warn = state === 'stale' || state === 'sign-in-needed';
  const act = (run: () => Promise<unknown>) => run().then(() => { setFailed(false); setConfirming(false); onChanged(); }, () => setFailed(true));
  const read = () => act(() => api.calendarProviderRefresh());
  const signIn = () => onConnect({ kind: account.kind, email: account.email });
  return (
    <section className="cal-list__group cal-acct" aria-label={account.email}>
      <div className="cal-acct__head">
        <h2><span className="cal-acct__provider">{A.provider[account.provider]}</span>{account.email}</h2>
        <details className="cal-acct__menu" onToggle={event => { if (!(event.currentTarget as HTMLDetailsElement).open) setConfirming(false); }}>
          <summary aria-label={A.actions(account.email)} title={A.actions(account.email)}>···</summary>
          <div className="cal-acct__actions">
            {account.state !== 'sign-in-needed' && <button type="button" className="btn btn--ghost btn--sm" disabled={refreshing} onClick={() => void read()}>{A.readNow}</button>}
            <button type="button" className="btn btn--ghost btn--sm" onClick={signIn}>{A.signInAgain}</button>
            {!confirming
              ? <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirming(true)}>{A.disconnect}</button>
              : <div className="cal-acct__confirm">
                  <p>{A.disconnectConfirm(account.email)}</p>
                  <button type="button" className="btn btn--secondary btn--sm" onClick={() => void act(() => api.calendarProviderRemove(account.id))}>{A.disconnect}</button>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirming(false)}>{t.calendar.cancel}</button>
                </div>}
          </div>
        </details>
      </div>
      {on.map(item => <CalendarRow key={item.id} item={item} showAccount={false} onChange={onChange} />)}
      {off.length > 0 && (
        <details className="cal-list__more" open={on.length === 0}>
          <summary>{A.others(off.length)}</summary>
          {off.map(item => <CalendarRow key={item.id} item={item} showAccount={false} onChange={onChange} />)}
        </details>
      )}
      <p className={`cal-list__status${warn ? ' cal-acct__warn' : ''}`} role="status">
        {A.state[state]}{state === 'connected' && account.lastSyncedAt ? ` · ${A.read(f.relativeTime(account.lastSyncedAt, now))}` : ''}
      </p>
      {state === 'sign-in-needed' && <button type="button" className="btn btn--secondary btn--sm" onClick={signIn}>{A.signInAgain}</button>}
      {state === 'stale' && <button type="button" className="btn btn--secondary btn--sm" onClick={() => void read()}>{A.readNow}</button>}
      {failed && <p className="cal-list__status cal-acct__warn" role="alert">{A.actionFailed}</p>}
    </section>
  );
}

/** True while `active` holds, for at most `limitMs`: a fast refresh never runs without end. */
function useBoundedFlag(active: boolean, limitMs: number) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!active) { setOn(false); return; }
    setOn(true);
    const timer = window.setTimeout(() => setOn(false), limitMs);
    return () => window.clearTimeout(timer);
  }, [active, limitMs]);
  return on;
}

/** A small month to jump to a day. Weeks start on Monday. */
function MiniMonth({ onPick, anchor }: { onPick: (day: string) => void; anchor: string | null }) {
  const { locale } = useI18n();
  const base = anchor ? new Date(anchor) : new Date();
  const [month, setMonth] = useState(() => new Date(base.getFullYear(), base.getMonth(), 1));
  const today = isoDay(new Date());
  const first = new Date(month);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(first.getFullYear(), first.getMonth(), 1 - offset);
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const label = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(month);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'narrow' });
  return (
    <div className="cal-mini">
      <div className="cal-mini__head">
        <span className="cal-mini__label">{label}</span>
        <button type="button" className="btn btn--ghost btn--icon" aria-label="‹" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft size={14} /></button>
        <button type="button" className="btn btn--ghost btn--icon" aria-label="›" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight size={14} /></button>
      </div>
      <div className="cal-mini__grid">
        {days.slice(0, 7).map(day => <span key={`h${day.getDay()}`} className="cal-mini__dow">{weekday.format(day)}</span>)}
        {days.map(day => {
          const key = isoDay(day);
          return (
            <button key={key} type="button" onClick={() => onPick(key)}
              className={`cal-mini__day${day.getMonth() !== month.getMonth() ? ' is-out' : ''}${key === today ? ' is-today' : ''}`}>{day.getDate()}</button>
          );
        })}
      </div>
    </div>
  );
}
const isoDay = (day: Date) => `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;

function CalendarRow(props: Parameters<typeof CalendarRowContent>[0]) {
  return <PrivateGuard fields={[props.item]}><CalendarRowContent {...props} /></PrivateGuard>;
}

function ProviderAccount(props: Parameters<typeof ProviderAccountContent>[0]) {
  return <PrivateGuard fields={[props.account]}><ProviderAccountContent {...props} /></PrivateGuard>;
}
