import { ArrowRight, Calendar, CalendarX2, Check, CheckSquare, ChevronDown, ChevronRight, Layers, MessageSquare, MoreHorizontal, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { CalendarConnection, CalendarEvent } from '../../shared/calendar';
import { LEARNING_PLAN } from '../../shared/project-plan';
import type { TodayAgentWork, TodaySnapshot } from '../../shared/today';
import type { LeftItem, LeftProject, ResumeItem, TodayLeft as TodayLeftData } from '../../shared/today-left';
import { addDays, dueWords, isLate, parisDayOf, type BoardRequest } from '../../shared/work-board';
import { api } from '../api';
import { useI18n } from '../i18n';
import { dateFormat } from '../i18n/locale';
import { useStoredChoice } from '../lib/hooks';
import { useNotToday } from '../lib/notToday';
import { usePrivacy } from '../lib/privacy';
import { projectName } from '../lib/privateName';
import { projectHomePath } from '../lib/projectHome';
import { talkToAgentWithContext } from '../lib/t3SideChannelActions';
import { taskParts, type TaskParts } from '../lib/tasks';
import { blockDetail, dayModel, rowMinutes, type DayModel, type DayRow } from '../lib/todayDay';
import { privateRow } from '../lib/todayPage';
import { isObserver } from '../lib/uiTelemetry';
import { requestId } from '../lib/uuid';
import { parseWorkCapture } from '../lib/workPage';
import { Link, paths } from '../router';
import { useUi } from '../state/ui';
import { BlockNotes, BlockOpen } from './CalendarBlockLink';
import { CalendarOffline, calendarBlocked } from './CalendarOffline';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './ChatControls';
import { PrivateRows } from './PrivateRows';
import { TaskPeek, type PeekRow } from './TaskPeek';
import { TodayStrip } from './TodayStrip';
import { deletableTask, menuTarget, useTodoMenu } from './TodoMenu';
import '../styles/today-left.css';
import '../styles/today-day.css';

/*
 * Redesigned Today layout:
 * - Left primary column:
 *   1. Hero #1: Today's To-Dos (tactile checklist + inline quick-add + overdue & due time pills + Later link)
 *   2. Needs Your Decision (compact Inbox decision rows, passed in via `decisions` slot)
 *   3. Active Today (collapsible agent work tickets moving today)
 *   4. Conditional extras (MorningKickoffStrip, NightReview, EveningFeedbackReview, FocusBand)
 * - Right calm rail:
 *   1. Up Next Today (clean vertical calendar agenda with current-time indicator)
 *   2. Daily Briefings & Learning (unified 3-tab compact card, passed in via `briefings` slot)
 * - Agenda toggle preserves the hourly schedule view cleanly within the same shell.
 */

const itemFields = (item: LeftItem): unknown[] =>
  item.kind === 'todo' ? [item.row] : [item.now.text, item.project.title];
const eventFields = (event: CalendarEvent | null): unknown[] =>
  event ? [event.title, event.detail, event.link, event.provenance?.label, event.github] : [];
const rowFields = (row: DayRow): unknown[] => [
  ...(row.item ? itemFields(row.item) : []),
  ...eventFields(row.event),
  ...row.twins.flatMap(eventFields),
];

/** His to-dos done today that « What's left » no longer lists: they keep their place, struck. */
export function doneItems(rows: readonly BoardRequest[], items: readonly LeftItem[]): LeftItem[] {
  const open = new Set(items.map((item) => item.id));
  const projects = new Map(items.flatMap((item) => (item.project?.id ? [[item.project.id, item.project] as const] : [])));
  return rows
    .filter((row) => row.kind === 'todo' && row.state === 'done' && !open.has(row.id))
    .map((row) => ({
      kind: 'todo',
      id: row.id,
      rank: 9,
      row,
      project: row.projectId ? projects.get(row.projectId) ?? null : null,
      private: false,
    }));
}

/** Partition a DayModel into Today's actionable checklist rows (timed + untimed) and Calendar events. */
export function partitionTodayModel(model: DayModel) {
  const timedActions = model.timed.filter((row) => row.item !== null);
  const untimedActions = model.untimed.filter((row) => row.item !== null && !row.older);
  const olderActions = model.untimed.filter((row) => row.item !== null && row.older);

  // Open actionable items first (timed/overdue first, then untimed by rank), done-today quietly at bottom.
  const openTimed = timedActions.filter((row) => !row.done);
  const openUntimed = untimedActions.filter((row) => !row.done);
  const doneRows = [...timedActions.filter((row) => row.done), ...untimedActions.filter((row) => row.done)];

  const activeRows = [...openTimed, ...openUntimed];
  const openCount = activeRows.length;

  // Calendar events for the right rail (timed events including linked blocks + all-day events).
  const timedEvents = model.timed.filter((row) => row.event !== null);
  const allDayEvents = model.untimed.filter((row) => row.item === null && row.event !== null);

  return { activeRows, doneRows, olderActions, openCount, timedEvents, allDayEvents };
}

export function TodayDay({
  data,
  error,
  now,
  reload,
  events = [],
  day,
  done = [],
  view = 'list',
  available = true,
  access,
  agentWork = [],
  onReconnected = () => undefined,
  decisions,
  briefings,
  extras,
  band,
  resumeNode,
}: {
  data: TodayLeftData | null;
  error: boolean;
  now: string;
  reload: () => void;
  events?: readonly CalendarEvent[];
  day: string;
  done?: readonly BoardRequest[];
  view?: 'list' | 'agenda';
  available?: boolean;
  access?: CalendarConnection;
  agentWork?: TodaySnapshot['agentWork'];
  onReconnected?: () => void;
  /** Compact Needs Your Decision section (rendered directly under Today's To-Dos). */
  decisions?: ReactNode;
  /** Unified 3-tab Daily Briefings & Learning card (rendered in right rail). */
  briefings?: ReactNode;
  /** Conditional sections (Kickoff ribbon, NightReview, EveningFeedbackReview). */
  extras?: ReactNode;
  /** Coach's focus band (#156), shown only when non-empty. */
  band?: ReactNode;
  /** Optional quiet 1-line continue chip for a non-duplicate unfinished item. */
  resumeNode?: ReactNode;
}) {
  const { t } = useI18n();
  const m = t.todayPage.left;
  const d = t.todayPage.day;
  const r = t.todayPage.redesign;
  const privacy = usePrivacy();
  const { notify } = useUi();
  const [peekKey, setPeekKey] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const aside = useNotToday(day);
  const [earlierOpen, setEarlierOpen] = useStoredChoice('master-board:today:earlier', 'closed', ['open', 'closed'] as const);
  const items = data?.items ?? [];
  const doneList = useMemo(() => doneItems(done, items), [done, items]);
  const model = useMemo(
    () => dayModel({ items, done: doneList, events, day, now, hidden: aside.hidden }),
    [items, doneList, events, day, now, aside.hidden],
  );
  const partitioned = useMemo(() => partitionTodayModel(model), [model]);
  const masked = (row: DayRow) =>
    (!!row.item?.private && !privacy.reveal) || (!privacy.reveal && privateRow(rowFields(row)));

  // A peek opens beside the list: nothing in the list moves, the window does not scroll.
  const open = (row: DayRow) => {
    opener.current = document.activeElement as HTMLElement | null;
    setPeekKey(row.key);
  };
  const close = () => {
    setPeekKey(null);
    opener.current?.focus({ preventScroll: true });
  };

  const { locale } = useI18n();
  const fr = locale === 'fr';
  const [selectMode, setSelectMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const lastSelectedKey = useRef<string | null>(null);

  const visibleSelectableRows = useMemo(
    () => [...partitioned.activeRows, ...partitioned.olderActions].filter((row) => row.item && !masked(row)),
    [partitioned.activeRows, partitioned.olderActions, privacy.reveal],
  );

  useEffect(() => {
    if (selectedKeys.size === 0 && !selectMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectedKeys(new Set());
        setSelectMode(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedKeys.size, selectMode]);

  function clearSelection() {
    setSelectedKeys(new Set());
    setSelectMode(false);
    lastSelectedKey.current = null;
  }

  function handleSelectRow(row: DayRow, event: ReactMouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    const order = visibleSelectableRows.map((r) => r.key);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (event.shiftKey && lastSelectedKey.current) {
        const a = order.indexOf(lastSelectedKey.current);
        const b = order.indexOf(row.key);
        if (a >= 0 && b >= 0) {
          const [start, end] = a < b ? [a, b] : [b, a];
          for (let i = start; i <= end; i++) next.add(order[i]!);
          return next;
        }
      }
      if (next.has(row.key)) next.delete(row.key);
      else next.add(row.key);
      return next;
    });
    lastSelectedKey.current = row.key;
  }

  function rowTitleText(row: DayRow): string {
    if (row.item?.kind === 'todo') return row.item.row.title;
    if (row.item?.kind === 'now') return row.item.now.text;
    return row.event?.title ?? '';
  }

  function sendRowsToAgent(rows: DayRow[]) {
    if (rows.length === 0) return;
    const lines = rows.map((row) => {
      const title = rowTitleText(row);
      const proj = row.item?.project?.title ? ` [${row.item.project.title}]` : '';
      const due =
        row.item?.kind === 'todo' && row.item.row.due
          ? ` (due ${row.item.row.due})`
          : row.item?.kind === 'now' && row.item.goalDue
            ? ` (goal ${row.item.goalDue})`
            : '';
      const note = row.item?.kind === 'now' && row.item.now.note ? ` — Note: ${row.item.now.note}` : '';
      const ref = row.item?.kind === 'todo' ? row.item.row.id : row.item?.kind === 'now' ? `plan:${row.item.owner}` : row.key;
      return `- ${title}${proj}${due}${note} (${ref})`;
    });
    const label =
      rows.length === 1
        ? `${fr ? 'To-do' : 'To-do'}: ${rowTitleText(rows[0]!).slice(0, 60)}`
        : fr
          ? `${rows.length} to-dos Today`
          : `${rows.length} Today to-dos`;
    talkToAgentWithContext({
      id: `today-todos:${rows.map((r) => r.key).join(',').slice(0, 80)}`,
      kind: 'page',
      label,
      title: label,
      url: paths.today(),
      summary: `${fr ? 'Tâches sélectionnées sur Today' : 'Selected Today to-dos'}:\n${lines.join('\n')}`,
    });
  }

  async function deleteRow(row: DayRow, silent = false) {
    if (!writable || !row.item) return;
    if (row.item.kind === 'todo') {
      const todo = row.item.row;
      try {
        const saved = await api.deleteTask(todo.id, { requestId: requestId(), expectedRevision: todo.revision });
        reload();
        if (!silent) {
          notify({
            tone: 'success',
            title: fr ? `Supprimé : ${todo.title}` : `Deleted: ${todo.title}`,
            action: {
              label: d.undo,
              run: () => {
                void api
                  .restoreTask(saved.id, { requestId: requestId(), ...(saved.revision !== undefined ? { expectedRevision: saved.revision } : {}) })
                  .then(() => { reload(); notify({ tone: 'neutral', title: d.restored }); }, () => notify({ tone: 'danger', title: d.failed }));
              },
            },
          });
        }
      } catch {
        if (!silent) notify({ tone: 'danger', title: d.failed });
      }
      return;
    }
    if (row.item.kind === 'now') {
      const owner = row.item.owner;
      const text = row.item.now.text;
      try {
        const planView = await api.plan(owner);
        const prevNow = planView.plan.now;
        const saved = await api.editPlan(owner, { expectedRevision: planView.plan.revision, now: null });
        reload();
        if (!silent) {
          notify({
            tone: 'success',
            title: fr ? `Écarté : ${text}` : `Dismissed: ${text}`,
            action: prevNow
              ? {
                  label: d.undo,
                  run: () => {
                    void api
                      .editPlan(owner, { expectedRevision: saved.plan.revision, now: prevNow })
                      .then(() => { reload(); notify({ tone: 'neutral', title: d.restored }); }, () => notify({ tone: 'danger', title: d.failed }));
                  },
                }
              : undefined,
          });
        }
      } catch {
        if (!silent) notify({ tone: 'danger', title: d.failed });
      }
    }
  }

  const tomorrow = addDays(day, 1);
  async function notToday(row: DayRow, silent = false) {
    const keys = [row.key, ...(row.event ? [row.event.id] : []), ...row.twins.map((event) => event.id)];
    const target = row.item?.kind === 'todo' && !row.done ? menuTarget(row.item.row) : null;
    aside.add(keys);
    if (!target) {
      // For project `now` items that also have a linked Work task, postpone that task too so it stays synced.
      if (row.item?.kind === 'now' && row.item.now.taskId) {
        void api
          .workBoard()
          .then((board) => {
            const linked = board.rows.find((r) => r.id === row.item?.kind && false);
            void linked;
          })
          .catch(() => undefined);
      }
      if (!silent) {
        notify({
          tone: 'success',
          title: d.movedTomorrow,
          action: {
            label: d.undo,
            run: () => {
              aside.remove(keys);
              notify({ tone: 'neutral', title: d.restored });
            },
          },
        });
      }
      return;
    }
    try {
      const saved = await api.workBoardTodo({
        action: 'postpone',
        requestId: requestId(),
        id: target.id,
        expectedRevision: target.revision,
        to: tomorrow,
        reason: null,
      });
      reload();
      if (!silent) {
        notify({
          tone: 'success',
          title: d.movedTomorrow,
          action: {
            label: d.undo,
            run: () => {
              void api
                .workBoardTodo({
                  action: 'unpostpone',
                  requestId: requestId(),
                  id: saved.id,
                  expectedRevision: saved.revision,
                })
                .then(
                  () => {
                    aside.remove(keys);
                    reload();
                    notify({ tone: 'neutral', title: d.restored });
                  },
                  () => notify({ tone: 'danger', title: d.failed }),
                );
            },
          },
        });
      }
    } catch {
      aside.remove(keys);
      if (!silent) notify({ tone: 'danger', title: d.failed });
    }
  }

  const selectedRows = useMemo(
    () => visibleSelectableRows.filter((row) => selectedKeys.has(row.key)),
    [visibleSelectableRows, selectedKeys],
  );

  async function bulkMoveTomorrow() {
    if (bulkBusy || selectedRows.length === 0) return;
    setBulkBusy(true);
    const count = selectedRows.length;
    try {
      for (const row of selectedRows) {
        await notToday(row, true);
      }
      clearSelection();
      notify({
        tone: 'success',
        title: fr
          ? `${count} tâche${count > 1 ? 's' : ''} reportée${count > 1 ? 's' : ''} à demain`
          : `Moved ${count} task${count === 1 ? '' : 's'} to tomorrow`,
      });
    } finally {
      setBulkBusy(false);
    }
  }

  async function bulkDelete() {
    if (bulkBusy || selectedRows.length === 0) return;
    setBulkBusy(true);
    const count = selectedRows.length;
    try {
      for (const row of selectedRows) {
        await deleteRow(row, true);
      }
      clearSelection();
      reload();
      notify({
        tone: 'success',
        title: fr
          ? `${count} tâche${count > 1 ? 's' : ''} supprimée${count > 1 ? 's' : ''}`
          : `Removed ${count} task${count === 1 ? '' : 's'}`,
      });
    } finally {
      setBulkBusy(false);
    }
  }

  function bulkAskAgent() {
    if (selectedRows.length === 0) return;
    sendRowsToAgent(selectedRows);
    clearSelection();
  }

  const writable = !isObserver();
  const skip = (row: DayRow, title: string) =>
    writable && !row.done ? (
      <button
        type="button"
        className={`todo-more today-day__skip${row.item?.kind === 'todo' && menuTarget(row.item.row) ? ' has-menu' : ''}`}
        aria-label={d.notTodayRow(title)}
        title={fr ? 'Reporter à demain' : 'Move to tomorrow'}
        onClick={(e) => { e.stopPropagation(); void notToday(row); }}
        data-not-today=""
      >
        <CalendarX2 size={15} aria-hidden="true" />
      </button>
    ) : null;

  const todoLine = (row: DayRow) => (
    <TodoChecklistRow
      key={row.key}
      row={row}
      now={now}
      day={day}
      reload={reload}
      onOpen={() => open(row)}
      skip={skip}
      onMoveTomorrow={() => void notToday(row)}
      onDelete={() => void deleteRow(row)}
      onAskAgent={() => sendRowsToAgent([row])}
      selected={selectedKeys.has(row.key)}
      selectMode={selectMode}
      onSelect={(event) => handleSelectRow(row, event)}
      menuFirst={writable && !row.done ? { label: fr ? 'Reporter à demain' : 'Move to tomorrow', onSelect: () => void notToday(row) } : null}
    />
  );

  const agendaLine = (row: DayRow) => (
    <AgendaDayLine
      key={row.key}
      row={row}
      now={now}
      day={day}
      reload={reload}
      onOpen={() => open(row)}
      skip={skip}
      menuFirst={writable && !row.done ? { label: d.notToday, onSelect: () => void notToday(row) } : null}
    />
  );

  const renderTodoList = (rows: DayRow[]) => (
    <PrivateRows items={rows} fields={rowFields} masked={masked}>
      {todoLine}
    </PrivateRows>
  );
  const renderAgendaList = (rows: DayRow[]) => (
    <PrivateRows items={rows} fields={rowFields} masked={masked}>
      {agendaLine}
    </PrivateRows>
  );

  const peeked = [...model.timed, ...model.untimed].find((row) => row.key === peekKey && !masked(row)) ?? null;
  const later = <LaterLine later={model.later} day={day} />;
  const stripRows = useMemo(() => model.timed.filter((row) => !masked(row)), [model.timed, privacy.reveal]);
  const dayStrip = (
    <div className="today-strip-wrap">
      <TodayStrip
        day={day}
        rows={stripRows}
        access={access}
        onReconnected={onReconnected}
        agentWork={agentWork}
        available={available}
        onOpen={open}
      />
    </div>
  );

  // Agenda view: full chronological hourly schedule on left + clean stacked checklist on right, same calm shell.
  if (view === 'agenda') {
    const nowMs = Date.parse(now);
    const allTimed = model.timed;
    const ruleAt = allTimed.findIndex((row) => Date.parse(row.at!) > nowMs);
    const before = ruleAt < 0 ? allTimed : allTimed.slice(0, ruleAt);
    const after = ruleAt < 0 ? [] : allTimed.slice(ruleAt);
    const rule = <NowRule key="now-rule" now={now} />;
    const untimed = partitioned.activeRows.filter((row) => row.at === null);
    const older = partitioned.olderActions;
    return (
      <>
        {dayStrip}
        <div className="today-grid today-grid--agenda">
          <div className="today-primary">
            <section className="today-card today-agenda-card" data-today-left="" aria-labelledby="today-agenda-title">
              <div className="today-card__head">
                <h2 id="today-agenda-title" className="today-card__title">
                  {d.agenda}
                </h2>
                <Link to={paths.calendar('day', day)} className="today-card__link">
                  {r.openCalendar}
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </div>
              {!data ? (
                <p className="today-card__quiet" role="status">
                  {error ? m.unavailable : m.loading}
                </p>
              ) : (
                <div className="today-agenda__day" data-day-list="" data-day-agenda="">
                  <Hours rows={before} list={renderAgendaList} />
                  {allTimed.length > 0 && rule}
                  <Hours rows={after} list={renderAgendaList} />
                  {allTimed.length === 0 && <p className="today-card__quiet">{d.empty}</p>}
                </div>
              )}
            </section>
          </div>
          <aside className="today-rail">
            <section className="today-card today-todos-card" aria-labelledby="today-untimed-agenda">
              <div className="today-card__head today-card__head--personal">
                <div className="today-card__title-stack">
                  <div className="today-card__title-group">
                    <h2 id="today-untimed-agenda" className="today-card__title">
                      {r.todosTitle}
                    </h2>
                    <span className="today-pill today-pill--muted">{r.leftToday(partitioned.openCount)}</span>
                  </div>
                  <p className="today-card__subtitle">{r.todosSubtitle}</p>
                </div>
              </div>
              {writable && <QuickAddTodo day={day} now={now} onAdded={reload} />}
              <div className="today-todos__list">
                {untimed.length === 0 ? (
                  <p className="today-todos__empty">{r.emptyTodos}</p>
                ) : (
                  renderTodoList(untimed)
                )}
                {older.length > 0 && (
                  <details className="today-day__older">
                    <summary>{d.older(older.length)}</summary>
                    {renderTodoList(older)}
                  </details>
                )}
              </div>
              {later}
            </section>
          </aside>
        </div>

        <div className="today-below">
          {decisions}
          {extras}
          {agentWork && agentWork.length > 0 && <TodayAgentWorkCard agentWork={agentWork} day={day} />}
          {band}
          {briefings}
        </div>

        {selectedRows.length > 0 && (
        <div className="today-bulk-bar" role="region" aria-label={fr ? 'Actions groupées' : 'Bulk actions'} data-testid="today-bulk-bar">
          <span className="today-bulk-bar__count">
            {fr
              ? `${selectedRows.length} sélectionnée${selectedRows.length > 1 ? 's' : ''}`
              : `${selectedRows.length} selected`}
          </span>
          <span className="today-bulk-bar__sep" aria-hidden="true" />
          <button type="button" className="today-bulk-bar__btn" disabled={bulkBusy} onClick={() => void bulkMoveTomorrow()}>
            <CalendarX2 size={14} aria-hidden="true" />
            <span>{fr ? 'Demain' : 'Tomorrow'}</span>
          </button>
          <button type="button" className="today-bulk-bar__btn" disabled={bulkBusy} onClick={bulkAskAgent}>
            <MessageSquare size={14} aria-hidden="true" />
            <span>{fr ? 'Envoyer à un agent' : 'Ask agent'}</span>
          </button>
          <button type="button" className="today-bulk-bar__btn today-bulk-bar__btn--danger" disabled={bulkBusy} onClick={() => void bulkDelete()}>
            <Trash2 size={14} aria-hidden="true" />
            <span>{fr ? 'Supprimer' : 'Delete'}</span>
          </button>
          <button type="button" className="today-bulk-bar__close" onClick={clearSelection} aria-label={fr ? 'Annuler la sélection' : 'Clear selection'} title="Esc">
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {peeked && (
        <RowPeek
          key={peeked.key}
          row={peeked}
          day={day}
          reload={reload}
          onMoveTomorrow={writable && !peeked.done ? () => { close(); void notToday(peeked); } : undefined}
          onDelete={writable && peeked.item ? () => { close(); void deleteRow(peeked); } : undefined}
          onAskAgent={peeked.item ? () => { close(); sendRowsToAgent([peeked]); } : undefined}
          onClose={close}
        />
      )}
      </>
    );
  }

  // Default List view:
  // Top 24h day progress bar + Hero band (Left = Today's To-Dos, Right = Up Next Today)
  // Below hero band: Compact Needs Your Decision strip -> Horizontal Ticket Proposals -> Agent & Project Work -> Bottom Briefings!
  return (
    <>
      {dayStrip}
      <div className="today-grid">
        <div className="today-primary">
          <section
            className="today-card today-todos-card"
            data-today-left=""
            data-testid="today-todos-hero"
            aria-labelledby="today-todos-heading"
          >
            <div className="today-card__head today-card__head--personal">
              <div className="today-card__title-stack">
                <div className="today-card__title-group">
                  <h2 id="today-todos-heading" className="today-card__title">
                    {r.todosTitle}
                  </h2>
                  <span
                    className={`today-pill ${partitioned.openCount > 0 ? 'today-pill--strong' : 'today-pill--ok'}`}
                    data-testid="today-todos-counter"
                  >
                    {r.leftToday(partitioned.openCount)}
                  </span>
                </div>
                <p className="today-card__subtitle">{r.todosSubtitle}</p>
              </div>
              <div className="today-card__head-right">
                {partitioned.doneRows.length > 0 && (
                  <span className="today-card__submeta">{r.doneTodayCount(partitioned.doneRows.length)}</span>
                )}
                {writable && visibleSelectableRows.length > 0 && (
                  <button
                    type="button"
                    className={`today-select-toggle${selectMode || selectedRows.length > 0 ? ' is-active' : ''}`}
                    data-testid="today-select-toggle"
                    onClick={() => {
                      if (selectMode || selectedRows.length > 0) clearSelection();
                      else setSelectMode(true);
                    }}
                    title={fr ? 'Sélectionner plusieurs tâches (ou ⌘+clic)' : 'Select multiple tasks (or ⌘+click)'}
                  >
                    <CheckSquare size={13} aria-hidden="true" />
                    <span>{selectMode || selectedRows.length > 0 ? (fr ? 'Terminer' : 'Done') : (fr ? 'Sélectionner' : 'Select')}</span>
                  </button>
                )}
              </div>
            </div>

            {writable && <QuickAddTodo day={day} now={now} onAdded={reload} />}

            {!data ? (
              <p className="today-card__quiet" role="status">
                {error ? m.unavailable : m.loading}
              </p>
            ) : (
              <div className="today-todos__list" data-day-list="" data-left-list="">
                {partitioned.activeRows.length === 0 && partitioned.doneRows.length === 0 ? (
                  <p className="today-todos__empty">{r.emptyTodos}</p>
                ) : (
                  <>
                    {renderTodoList(partitioned.activeRows)}
                    {partitioned.doneRows.length > 0 && (
                      <details className="today-todos__completed" data-testid="today-completed-toggle">
                        <summary className="today-todos__completed-summary">
                          <Check size={14} className="today-todos__completed-icon" aria-hidden="true" />
                          <span>{r.completedToday(partitioned.doneRows.length)}</span>
                        </summary>
                        <div className="today-todos__done-group">{renderTodoList(partitioned.doneRows)}</div>
                      </details>
                    )}
                  </>
                )}
                {partitioned.olderActions.length > 0 && (
                  <details className="today-day__older">
                    <summary>{d.older(partitioned.olderActions.length)}</summary>
                    {renderTodoList(partitioned.olderActions)}
                  </details>
                )}
              </div>
            )}

            {later}
          </section>
          {resumeNode}
        </div>

        <aside className="today-rail" aria-label={r.upNextTitle}>
          <TodayCalendarCard
            day={day}
            now={now}
            timedEvents={partitioned.timedEvents}
            allDayEvents={partitioned.allDayEvents}
            available={available}
            access={access}
            masked={masked}
            onReconnected={onReconnected}
            onOpen={open}
          />
        </aside>
      </div>

      <div className="today-below">
        {decisions}
        {extras}
        {agentWork && agentWork.length > 0 && <TodayAgentWorkCard agentWork={agentWork} day={day} />}
        {band}
        {briefings}
      </div>

      {selectedRows.length > 0 && (
        <div className="today-bulk-bar" role="region" aria-label={fr ? 'Actions groupées' : 'Bulk actions'} data-testid="today-bulk-bar">
          <span className="today-bulk-bar__count">
            {fr
              ? `${selectedRows.length} sélectionnée${selectedRows.length > 1 ? 's' : ''}`
              : `${selectedRows.length} selected`}
          </span>
          <span className="today-bulk-bar__sep" aria-hidden="true" />
          <button type="button" className="today-bulk-bar__btn" disabled={bulkBusy} onClick={() => void bulkMoveTomorrow()}>
            <CalendarX2 size={14} aria-hidden="true" />
            <span>{fr ? 'Demain' : 'Tomorrow'}</span>
          </button>
          <button type="button" className="today-bulk-bar__btn" disabled={bulkBusy} onClick={bulkAskAgent}>
            <MessageSquare size={14} aria-hidden="true" />
            <span>{fr ? 'Envoyer à un agent' : 'Ask agent'}</span>
          </button>
          <button type="button" className="today-bulk-bar__btn today-bulk-bar__btn--danger" disabled={bulkBusy} onClick={() => void bulkDelete()}>
            <Trash2 size={14} aria-hidden="true" />
            <span>{fr ? 'Supprimer' : 'Delete'}</span>
          </button>
          <button type="button" className="today-bulk-bar__close" onClick={clearSelection} aria-label={fr ? 'Annuler la sélection' : 'Clear selection'} title="Esc">
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {peeked && (
        <RowPeek
          key={peeked.key}
          row={peeked}
          day={day}
          reload={reload}
          onMoveTomorrow={writable && !peeked.done ? () => { close(); void notToday(peeked); } : undefined}
          onDelete={writable && peeked.item ? () => { close(); void deleteRow(peeked); } : undefined}
          onAskAgent={peeked.item ? () => { close(); sendRowsToAgent([peeked]); } : undefined}
          onClose={close}
        />
      )}
    </>
  );
}

/** Inline quick-add input directly inside the Today's To-Dos hero card. */
function QuickAddTodo({ day, now, onAdded }: { day: string; now: string; onAdded: () => void }) {
  const { t } = useI18n();
  const r = t.todayPage.redesign;
  const { notify } = useUi();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const parsed = parseWorkCapture(trimmed, now);
      const title = (parsed.title || trimmed).slice(0, 600);
      const due = !parsed.invalid && parsed.due ? parsed.due : day;
      await api.workBoardTodo({
        action: 'create',
        requestId: requestId(),
        title,
        due,
      });
      setText('');
      notify({ tone: 'success', title: r.addedToast });
      onAdded();
      inputRef.current?.focus({ preventScroll: true });
    } catch {
      setError(r.addFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="today-quickadd" onSubmit={(e) => void submit(e)} data-testid="today-quickadd-form">
      <Plus size={16} className="today-quickadd__icon" aria-hidden="true" />
      <input
        ref={inputRef}
        type="text"
        className="today-quickadd__input"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (error) setError(null);
        }}
        placeholder={r.addPlaceholder}
        aria-label={r.addPlaceholder}
        maxLength={600}
        disabled={busy}
        data-testid="today-quickadd-input"
      />
      {text.trim().length > 0 && (
        <button
          type="submit"
          className="today-quickadd__btn"
          disabled={busy}
          data-testid="today-quickadd-submit"
        >
          {busy ? r.addSaving : r.addButton}
        </button>
      )}
      {error && (
        <p className="today-quickadd__err" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** Deterministic subtle project dot hue so personal checklist metadata stays calm & distinct. */
const PROJECT_DOT_TONES = ['#60a5fa', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#38bdf8'];
function projectDotColor(project: LeftProject | null): string {
  if (!project) return 'var(--text-3)';
  if (project.id === LEARNING_PLAN) return '#a78bfa';
  const key = project.slug || project.id || project.title || '';
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return PROJECT_DOT_TONES[hash % PROJECT_DOT_TONES.length];
}

/** Tactile 1-click personal checklist row (Things 3 / Apple Reminders feel) — zero Start/Done buttons! */
function TodoChecklistRow({
  row,
  now,
  day,
  reload,
  onOpen,
  skip,
  onMoveTomorrow,
  onDelete,
  onAskAgent,
  selected,
  selectMode,
  onSelect,
  menuFirst,
}: {
  row: DayRow;
  now: string;
  day: string;
  reload: () => void;
  onOpen: () => void;
  skip: (row: DayRow, title: string) => ReactNode;
  onMoveTomorrow: () => void;
  onDelete: () => void;
  onAskAgent: () => void;
  selected: boolean;
  selectMode: boolean;
  onSelect: (event: ReactMouseEvent) => void;
  menuFirst: { label: string; onSelect: () => void } | null;
}) {
  const { t, f } = useI18n();
  const m = t.todayPage.left;
  const minutes = rowMinutes(row);

  if (row.item?.kind === 'todo') {
    return (
      <PersonalTodoRow
        row={row}
        item={row.item}
        now={now}
        day={day}
        minutes={minutes}
        reload={reload}
        onOpen={onOpen}
        skip={skip}
        onAskAgent={onAskAgent}
        selected={selected}
        selectMode={selectMode}
        onSelect={onSelect}
        menuFirst={menuFirst}
      />
    );
  }
  if (row.item?.kind === 'now') {
    return (
      <PersonalNowRow
        row={row}
        item={row.item}
        day={day}
        minutes={minutes}
        timeLabel={row.at ? f.clockTime(row.at) : null}
        reload={reload}
        onOpen={onOpen}
        onMoveTomorrow={onMoveTomorrow}
        onDelete={onDelete}
        onAskAgent={onAskAgent}
        selected={selected}
        selectMode={selectMode}
        onSelect={onSelect}
        m={m}
      />
    );
  }
  return null;
}

/** Personal checklist row backed by a BoardRequest to-do (instant 1-click strike-through + uncheck). */
function PersonalTodoRow({
  row,
  item,
  now,
  day,
  minutes,
  reload,
  onOpen,
  skip,
  onAskAgent,
  selected,
  selectMode,
  onSelect,
  menuFirst,
  lead,
}: {
  row: DayRow;
  item: Extract<LeftItem, { kind: 'todo' }>;
  now: string;
  day: string;
  minutes: number | null;
  reload: () => void;
  onOpen: () => void;
  skip: (row: DayRow, title: string) => ReactNode;
  onAskAgent?: () => void;
  selected?: boolean;
  selectMode?: boolean;
  onSelect?: (event: ReactMouseEvent) => void;
  menuFirst: { label: string; onSelect: () => void } | null;
  lead?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const fr = locale === 'fr';
  const m = t.todayPage.left;
  const d = t.todayPage.day;
  const { notify } = useUi();
  const todo = item.row;
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(false);
  const [title, setTitle] = useState(todo.title);
  const [pending, setPending] = useState<{ state: BoardRequest['state']; revision: number } | null>(null);
  const state = pending?.revision === todo.revision ? pending.state : todo.state;
  const checked = state === 'done';
  const own = todo.kind === 'todo';
  const writable = own && !isObserver();
  const late = !checked && isLate(todo.due, now);

  const menu = useTodoMenu(
    writable ? menuTarget({ ...todo, state }) : null,
    {
      now,
      onChanged: reload,
      onEdit: () => {
        setTitle(todo.title);
        setEdit(true);
      },
      first: menuFirst,
      deletable: isObserver() ? null : deletableTask(todo.id, todo.title, todo.revision),
    },
  );

  async function update(fields: { state?: BoardRequest['state']; title?: string; due?: string | null }) {
    if (!writable || busy) return;
    setBusy(true);
    if (fields.state) setPending({ state: fields.state, revision: todo.revision });
    try {
      const saved = await api.workBoardTodo({
        action: 'update',
        requestId: requestId(),
        id: todo.id,
        expectedRevision: todo.revision,
        ...fields,
      });
      setEdit(false);
      reload();
      if (fields.state === 'done') {
        notify({
          tone: 'success',
          title: todo.title,
          action: {
            label: d.undo,
            run: () => {
              void api
                .workBoardTodo({
                  action: 'update',
                  requestId: requestId(),
                  id: saved.id,
                  expectedRevision: saved.revision,
                  state: 'todo',
                })
                .then(reload, () => notify({ tone: 'danger', title: d.failed }));
            },
          },
        });
      }
    } catch {
      setPending(null);
      notify({ tone: 'danger', title: d.failed });
    } finally {
      setBusy(false);
    }
  }

  const dueText = !checked && todo.due ? dueWords(todo.due, now) : null;

  return (
    <>
      <article
        className={`today-check-row${checked ? ' is-done' : ''}${late ? ' is-late' : ''}${selected ? ' is-selected' : ''}${lead ? ' has-lead' : ''}`}
        data-request-id={todo.id}
        data-kind={todo.kind}
        data-testid="today-todo-row"
        onClick={(event) => {
          if (onSelect && (selectMode || event.metaKey || event.ctrlKey || event.shiftKey)) {
            onSelect(event);
          }
        }}
        {...menu.rowProps}
      >
        {lead && <div className="today-check-row__lead">{lead}</div>}
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          aria-label={`${checked ? 'Uncheck' : 'Complete'} ${todo.title}`}
          className={`today-check-circle${checked ? ' is-checked' : ''}`}
          disabled={!writable || busy}
          onClick={() => void update({ state: checked ? 'todo' : 'done' })}
          data-testid="today-todo-checkbox"
        >
          {checked && <Check size={12} strokeWidth={2.75} aria-hidden="true" />}
        </button>

        <div className="today-check-row__main">
          {edit ? (
            <input
              className="today-check-row__edit"
              aria-label="To-do title"
              value={title}
              autoFocus
              maxLength={600}
              disabled={busy}
              onChange={(event) => setTitle(event.target.value)}
              onBlur={() => {
                const next = title.trim();
                if (next && next !== todo.title) void update({ title: next });
                else setEdit(false);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') {
                  setTitle(todo.title);
                  setEdit(false);
                }
              }}
            />
          ) : (
            <button
              type="button"
              className="today-check-row__title"
              aria-label={m.openRow(todo.title)}
              aria-haspopup="dialog"
              onClick={(event) => {
                if (onSelect && (selectMode || event.metaKey || event.ctrlKey || event.shiftKey)) {
                  onSelect(event);
                  return;
                }
                onOpen();
              }}
            >
              {todo.title}
            </button>
          )}
        </div>

        <div className="today-check-row__meta">
          {dueText && (
            <Link
              to={paths.calendar('day', day)}
              className={`today-check-meta__time${late ? ' is-overdue' : ''}`}
            >
              {dueText}
            </Link>
          )}
          {minutes && row.event ? <span className="today-check-meta__quiet">{m.minutes(minutes)}</span> : null}
          {item.project && <ProjectMetaTag project={item.project} />}
        </div>
        <span className="today-check-row__hover-acts">
          {skip(row, todo.title)}
          {writable && onAskAgent && (
            <button
              type="button"
              className="todo-more today-row-act"
              aria-label={fr ? `Envoyer à un agent : ${todo.title}` : `Ask agent about ${todo.title}`}
              title={fr ? 'Envoyer à un agent' : 'Ask agent'}
              onClick={(e) => { e.stopPropagation(); onAskAgent(); }}
            >
              <MessageSquare size={14} aria-hidden="true" />
            </button>
          )}
          {menu.deleteButton}
          {menu.button}
        </span>
      </article>
      {menu.element}
    </>
  );
}

/** Personal checklist row backed by a project/learning NOW item — 1-click circular check + hover actions (Demain / Agent / Supprimer / right-click menu). */
function PersonalNowRow({
  row,
  item,
  day,
  minutes,
  timeLabel,
  reload,
  onOpen,
  skip,
  onMoveTomorrow,
  onDelete,
  onAskAgent,
  selected,
  selectMode,
  onSelect,
  m,
  lead,
}: {
  row: DayRow;
  item: Extract<LeftItem, { kind: 'now' }>;
  day: string;
  minutes: number | null;
  timeLabel: string | null;
  reload: () => void;
  onOpen: () => void;
  skip?: (row: DayRow, title: string) => ReactNode;
  onMoveTomorrow?: () => void;
  onDelete?: () => void;
  onAskAgent?: () => void;
  selected?: boolean;
  selectMode?: boolean;
  onSelect?: (event: ReactMouseEvent) => void;
  m: ReturnType<typeof useI18n>['t']['todayPage']['left'];
  lead?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const fr = locale === 'fr';
  const d = t.todayPage.day;
  const { notify } = useUi();
  const shortDay = useShortDate();
  const [busy, setBusy] = useState(false);
  const [optimisticDone, setOptimisticDone] = useState<boolean | null>(null);
  const [createdTaskId, setCreatedTaskId] = useState<string | null>(item.now.taskId ?? null);
  const [ctxMenu, setCtxMenu] = useState<{ anchor: Anchor; trigger: HTMLElement | null } | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);

  const serverDone = item.now.taskState === 'done' || row.done;
  const checked = optimisticDone !== null ? optimisticDone : serverDone;
  const writable = !isObserver();
  const dur = minutes ?? item.now.minutes ?? null;

  async function toggleCheck() {
    if (!writable || busy) return;
    const nextDone = !checked;
    setBusy(true);
    setOptimisticDone(nextDone);
    try {
      if (nextDone) {
        let taskId = createdTaskId ?? item.now.taskId ?? null;
        if (!taskId) {
          const started = await api.startPlanNow(item.owner, requestId());
          taskId = started.taskId;
          setCreatedTaskId(taskId);
        }
        await api.finishPlanNow(item.owner);
        reload();
        notify({
          tone: 'success',
          title: item.now.text,
          action: taskId
            ? {
                label: d.undo,
                run: () => {
                  void api
                    .workBoard()
                    .then((board) => {
                      const existing = board.rows.find((r) => r.id === taskId);
                      if (!existing) return;
                      return api.workBoardTodo({
                        action: 'update',
                        requestId: requestId(),
                        id: existing.id,
                        expectedRevision: existing.revision,
                        state: 'todo',
                      });
                    })
                    .then(reload, () => reload());
                },
              }
            : undefined,
        });
      } else {
        const taskId = createdTaskId ?? item.now.taskId ?? null;
        if (taskId) {
          const board = await api.workBoard();
          const existing = board.rows.find((r) => r.id === taskId);
          if (existing) {
            await api.workBoardTodo({
              action: 'update',
              requestId: requestId(),
              id: existing.id,
              expectedRevision: existing.revision,
              state: 'todo',
            });
          }
        }
        reload();
      }
    } catch {
      setOptimisticDone(null);
      notify({ tone: 'danger', title: d.failed });
    } finally {
      setBusy(false);
    }
  }

  const menuEntries: MenuEntry[] = [];
  if (!checked && onMoveTomorrow) {
    menuEntries.push({
      kind: 'item',
      key: 'tomorrow',
      label: fr ? 'Reporter à demain' : 'Move to tomorrow',
      icon: <CalendarX2 size={14} />,
      onSelect: onMoveTomorrow,
    });
  }
  menuEntries.push({
    kind: 'item',
    key: 'note',
    label: fr ? 'Ajouter une note / Détails' : 'Add note / Details',
    onSelect: onOpen,
  });
  if (onAskAgent) {
    menuEntries.push({
      kind: 'item',
      key: 'agent',
      label: fr ? 'Envoyer à un agent' : 'Ask an agent',
      icon: <MessageSquare size={14} />,
      onSelect: onAskAgent,
    });
  }
  if (onDelete) {
    menuEntries.push({ kind: 'separator', key: 'sep' });
    menuEntries.push({
      kind: 'item',
      key: 'delete',
      label: fr ? 'Supprimer / Écarter' : 'Delete / Dismiss',
      icon: <Trash2 size={14} />,
      danger: true,
      onSelect: onDelete,
    });
  }

  return (
    <>
      <article
        className={`today-check-row${checked ? ' is-done' : ''}${row.late && !checked ? ' is-late' : ''}${selected ? ' is-selected' : ''}${lead ? ' has-lead' : ''}`}
        data-left-kind="now"
        data-left-id={item.id}
        data-task-state={checked ? 'done' : (item.now.taskState ?? 'none')}
        data-testid="today-todo-row"
        data-menu-open={ctxMenu ? '' : undefined}
        onClick={(event) => {
          if (onSelect && (selectMode || event.metaKey || event.ctrlKey || event.shiftKey)) {
            onSelect(event);
          }
        }}
        onContextMenu={(event) => {
          if (!writable || menuEntries.length === 0) return;
          event.preventDefault();
          setCtxMenu({ anchor: { top: event.clientY, bottom: event.clientY, left: event.clientX, right: event.clientX }, trigger: event.currentTarget });
        }}
      >
        {lead && <div className="today-check-row__lead">{lead}</div>}
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          aria-label={`${checked ? 'Uncheck' : 'Complete'} ${item.now.text}`}
          className={`today-check-circle${checked ? ' is-checked' : ''}`}
          disabled={!writable || busy}
          onClick={(e) => { e.stopPropagation(); void toggleCheck(); }}
          data-testid="today-todo-checkbox"
        >
          {checked && <Check size={12} strokeWidth={2.75} aria-hidden="true" />}
        </button>

        <div className="today-check-row__main">
          <button
            type="button"
            className="today-check-row__title"
            aria-label={m.openRow(item.now.text)}
            aria-haspopup="dialog"
            onClick={(event) => {
              if (onSelect && (selectMode || event.metaKey || event.ctrlKey || event.shiftKey)) {
                onSelect(event);
                return;
              }
              onOpen();
            }}
          >
            {item.now.text}
          </button>
        </div>

        <div className="today-check-row__meta">
          {timeLabel && !checked && (
            <Link
              to={paths.calendar('day', day)}
              className={`today-check-meta__time${row.late ? ' is-overdue' : ''}`}
            >
              {timeLabel}
            </Link>
          )}
          {dur ? <span className="today-check-meta__quiet">{m.minutes(dur)}</span> : null}
          {item.project && <ProjectMetaTag project={item.project} />}
        </div>
        <span className="today-check-row__hover-acts">
            {writable && !checked && onMoveTomorrow ? (
              <button
                type="button"
                className="todo-more today-row-act"
                aria-label={fr ? `Reporter à demain : ${item.now.text}` : `Move ${item.now.text} to tomorrow`}
                title={fr ? 'Reporter à demain' : 'Move to tomorrow'}
                onClick={(e) => { e.stopPropagation(); onMoveTomorrow(); }}
                data-not-today=""
              >
                <CalendarX2 size={14} aria-hidden="true" />
              </button>
            ) : (
              skip?.(row, item.now.text)
            )}
            {writable && onAskAgent && (
              <button
                type="button"
                className="todo-more today-row-act"
                aria-label={fr ? `Envoyer à un agent : ${item.now.text}` : `Ask agent about ${item.now.text}`}
                title={fr ? 'Envoyer à un agent' : 'Ask agent'}
                onClick={(e) => { e.stopPropagation(); onAskAgent(); }}
              >
                <MessageSquare size={14} aria-hidden="true" />
              </button>
            )}
            {writable && onDelete && (
              <button
                type="button"
                className="todo-more today-row-act today-row-act--danger"
                aria-label={fr ? `Supprimer : ${item.now.text}` : `Dismiss ${item.now.text}`}
                title={fr ? 'Supprimer / Écarter' : 'Delete / Dismiss'}
                onClick={(e) => { e.stopPropagation(); onDelete(); }}
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            )}
            {writable && menuEntries.length > 0 && (
              <button
                ref={moreBtnRef}
                type="button"
                className="todo-more today-row-act"
                aria-label={fr ? 'Plus d’actions' : 'More actions'}
                aria-haspopup="menu"
                onClick={(e) => {
                  e.stopPropagation();
                  setCtxMenu({ anchor: anchorOf(e.currentTarget), trigger: e.currentTarget });
                }}
              >
                <MoreHorizontal size={14} aria-hidden="true" />
              </button>
            )}
          </span>
      </article>
      {ctxMenu && (
        <ActionMenu
          anchor={ctxMenu.anchor}
          align="end"
          label={item.now.text}
          entries={menuEntries}
          onClose={() => {
            setCtxMenu(null);
            moreBtnRef.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}

/** Right-rail vertical calendar agenda: Up Next Today. */
function TodayCalendarCard({
  day,
  now,
  timedEvents,
  allDayEvents,
  available,
  access,
  masked,
  onReconnected,
  onOpen,
}: {
  day: string;
  now: string;
  timedEvents: readonly DayRow[];
  allDayEvents: readonly DayRow[];
  available: boolean;
  access?: CalendarConnection;
  masked: (row: DayRow) => boolean;
  onReconnected: () => void;
  onOpen: (row: DayRow) => void;
}) {
  const { t, f } = useI18n();
  const r = t.todayPage.redesign;
  const m = t.todayPage.left;
  const d = t.todayPage.day;

  const nowMs = Date.parse(now);
  const visibleTimed = timedEvents.filter((row) => !masked(row));
  const hiddenTimedCount = timedEvents.length - visibleTimed.length;
  const visibleAllDay = allDayEvents.filter((row) => !masked(row));

  const pastEvents = visibleTimed.filter((row) => Date.parse(row.end ?? row.at!) <= nowMs);
  const upcomingEvents = visibleTimed.filter((row) => Date.parse(row.end ?? row.at!) > nowMs);
  const nowTime = f.clockTime(now);

  const renderEventRow = (row: DayRow, isPast: boolean) => {
    const event = row.event!;
    const mins = rowMinutes(row);
    const title = row.item ? (row.item.kind === 'todo' ? row.item.row.title : row.item.now.text) : event.title;
    const isNowActive =
      !isPast && row.at !== null && Date.parse(row.at) <= nowMs && (row.end ? Date.parse(row.end) > nowMs : false);
    return (
      <li key={row.key} className={`today-cal__row${isPast ? ' is-past' : ''}${isNowActive ? ' is-current' : ''}`}>
        <button
          type="button"
          className="today-cal__btn"
          aria-label={m.openRow(title)}
          aria-haspopup="dialog"
          onClick={() => onOpen(row)}
        >
          <span className="today-cal__time">
            {row.at ? f.clockTime(row.at) : r.allDay}
          </span>
          <span className="today-cal__body">
            <span className="today-cal__title">{title}</span>
            {mins ? <span className="today-cal__meta">{m.minutes(mins)}</span> : null}
          </span>
        </button>
      </li>
    );
  };

  return (
    <section className="today-card today-cal-card" aria-labelledby="today-upnext-heading" data-testid="today-calendar-rail">
      <div className="today-card__head">
        <div className="today-card__title-group">
          <Calendar size={16} className="today-card__icon" aria-hidden="true" />
          <h2 id="today-upnext-heading" className="today-card__title">
            {r.upNextTitle}
          </h2>
        </div>
        <Link to={paths.calendar('day', day)} className="today-card__link">
          {r.openCalendar}
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>

      {calendarBlocked(access) && <CalendarOffline access={access} onReconnected={onReconnected} className="today-cal__offline" />}
      {!available && !calendarBlocked(access) && (
        <p className="today-card__quiet" role="status">
          {t.today.zones.calendarUnavailable}
        </p>
      )}

      {available && (
        <>
          {visibleAllDay.length > 0 && (
            <ul className="today-cal__list today-cal__list--allday">
              {visibleAllDay.map((row) => renderEventRow(row, false))}
            </ul>
          )}

          {visibleTimed.length === 0 && visibleAllDay.length === 0 && hiddenTimedCount === 0 ? (
            <div className="today-cal__empty">
              <span className="today-cal__now-dot" aria-hidden="true" />
              <span className="today-cal__now-label">{d.now(nowTime)}</span>
              <span className="today-cal__empty-text">{r.noEvents}</span>
            </div>
          ) : (
            <div className="today-cal__timeline">
              {pastEvents.length > 0 && (
                <ul className="today-cal__list">
                  {pastEvents.map((row) => renderEventRow(row, true))}
                </ul>
              )}

              <div className="today-cal__now-rule" role="separator" aria-label={d.nowLabel(nowTime)}>
                <span className="today-cal__now-chip">{nowTime}</span>
                <span className="today-cal__now-line" aria-hidden="true" />
              </div>

              {upcomingEvents.length > 0 && (
                <ul className="today-cal__list">
                  {upcomingEvents.map((row) => renderEventRow(row, false))}
                </ul>
              )}

              {hiddenTimedCount > 0 && (
                <p className="today-cal__private-note">
                  {hiddenTimedCount} {t.todayPage.strip.private.toLowerCase()}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Compact collapsible section for active agent tickets working today. */
function TodayAgentWorkCard({ agentWork }: { agentWork: readonly TodayAgentWork[]; day: string }) {
  const { t, f } = useI18n();
  const r = t.todayPage.redesign;
  const s = t.todayPage.strip;
  const { reveal } = usePrivacy();
  const [collapsed, setCollapsed] = useState(false);
  const [expandedAll, setExpandedAll] = useState(false);

  const sorted = useMemo(() => {
    return [...agentWork]
      .map((entry) => {
        const lastEnd = entry.periods.reduce((max, p) => Math.max(max, Date.parse(p.to) || 0), 0);
        const totalMs = entry.periods.reduce(
          (sum, p) => sum + Math.max(0, (Date.parse(p.to) || 0) - (Date.parse(p.from) || 0)),
          0,
        );
        const masked = entry.private || (!reveal && privateRow([entry.title]));
        return { entry, lastEnd, totalMs, masked };
      })
      .sort((a, b) => b.lastEnd - a.lastEnd);
  }, [agentWork, reveal]);

  const INITIAL_CAP = 4;
  const shown = expandedAll ? sorted : sorted.slice(0, INITIAL_CAP);

  return (
    <section
      className="today-card today-active-card today-work-card"
      aria-labelledby="today-active-heading"
      data-testid="today-active-agents"
    >
      <div className="today-card__head today-work-card__head">
        <button
          type="button"
          className="today-active__toggle"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((v) => !v)}
        >
          {collapsed ? <ChevronRight size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
          <Layers size={15} className="today-work-card__icon" aria-hidden="true" />
          <div className="today-work-card__titles">
            <div className="today-card__title-group">
              <h2 id="today-active-heading" className="today-card__title">
                {r.activeTitle}
              </h2>
              <span className="today-pill today-pill--live">{r.activeCount(sorted.length)}</span>
            </div>
            <span className="today-work-card__sub">{r.activeSubtitle}</span>
          </div>
        </button>
        <Link to={paths.workBoard()} className="today-card__link">
          {r.openWork}
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>

      {!collapsed && (
        <>
          <ul className="today-active__list">
            {shown.map(({ entry, totalMs, masked }) => (
              <li key={entry.ticketId} className="today-active__item">
                {masked ? (
                  <div className="today-active__row is-private">
                    <span className="today-work-dot" aria-hidden="true" />
                    <span className="today-active__title">{s.private}</span>
                    {totalMs > 0 && <span className="today-active__dur">{f.duration(totalMs)}</span>}
                  </div>
                ) : (
                  <Link to={paths.tickets(entry.ticketId)} className="today-active__row">
                    <span className="today-work-dot" aria-hidden="true" />
                    {entry.number !== null && <span className="today-active__num">#{entry.number}</span>}
                    <span className="today-active__title">{entry.title}</span>
                    {totalMs > 0 && <span className="today-active__dur">{f.duration(totalMs)}</span>}
                  </Link>
                )}
              </li>
            ))}
          </ul>
          {sorted.length > INITIAL_CAP && (
            <button
              type="button"
              className="today-active__more"
              onClick={() => setExpandedAll((v) => !v)}
            >
              {expandedAll ? r.showLessActive : r.showAllActive(sorted.length)}
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** Agenda: the rows of each hour under that hour. */
function Hours({ rows, list }: { rows: DayRow[]; list: (rows: DayRow[]) => ReactNode }) {
  const { f } = useI18n();
  const groups: { hour: string; rows: DayRow[] }[] = [];
  for (const row of rows) {
    const hour = f.clockTime(row.at!).slice(0, 2);
    const last = groups.at(-1);
    if (last?.hour === hour) last.rows.push(row);
    else groups.push({ hour, rows: [row] });
  }
  return (
    <>
      {groups.map((group) => (
        <div key={`${group.hour}:${group.rows[0].key}`} className="today-agenda__hour" data-agenda-hour={group.hour}>
          <span className="today-agenda__h" aria-hidden="true">
            {group.hour}
          </span>
          <div className="today-agenda__rows">{list(group.rows)}</div>
        </div>
      ))}
    </>
  );
}

function NowRule({ now }: { now: string }) {
  const { t, f } = useI18n();
  const d = t.todayPage.day;
  const time = f.clockTime(now);
  return (
    <div className="today-day__now" role="separator" aria-label={d.nowLabel(time)} data-day-now="">
      <em>{d.now(time)}</em>
    </div>
  );
}

/** « Later · 6 · tomorrow 1 · Sat 2 · no date 2 », and Work. Rows for other days are not listed on Today. */
function LaterLine({ later, day }: { later: ReturnType<typeof dayModel>['later']; day: string }) {
  const { t } = useI18n();
  const d = t.todayPage.day;
  const short = useShortDate();
  if (!later.total) return null;
  const tomorrow = addDays(day, 1);
  const parts = later.groups.map((group) =>
    group.day === null
      ? d.noDate(group.count)
      : group.day === tomorrow
        ? d.tomorrow(group.count)
        : d.dayCount(short(group.day).split(' ')[0], group.count),
  );
  return (
    <Link className="today-todos__later" to={paths.workBoard()} title={d.laterTitle} data-day-later="">
      <span>
        <span className="today-day__later-n">{d.later(later.total)}</span>
        {parts.length > 0 && <span className="today-day__later-parts"> · {parts.join(' · ')}</span>}
      </span>
      <span className="today-day__later-go">
        {d.toWork}
        <ArrowRight size={15} aria-hidden="true" />
      </span>
    </Link>
  );
}

/** One row in Agenda view: his to-do, his NOW, or a calendar block. */
function AgendaDayLine({
  row,
  now,
  day,
  reload,
  onOpen,
  skip,
  menuFirst,
}: {
  row: DayRow;
  now: string;
  day: string;
  reload: () => void;
  onOpen: () => void;
  skip: (row: DayRow, title: string) => ReactNode;
  menuFirst: { label: string; onSelect: () => void } | null;
}) {
  const { t, f } = useI18n();
  const m = t.todayPage.left;
  const time = row.at ? (
    <Link
      className={`today-left__time${row.late ? ' is-late' : ''}`}
      to={paths.calendar('day', day)}
      title={m.timeTitle(f.clockTime(row.at))}
      data-row-time={row.from ?? 'block'}
    >
      <time dateTime={row.at}>{f.clockTime(row.at)}</time>
    </Link>
  ) : (
    <span className="today-left__time is-empty" aria-hidden="true" />
  );
  const minutes = rowMinutes(row);
  const state = `today-day__row${row.late ? ' is-late' : ''}${row.done ? ' is-done' : ''}`;
  if (row.item?.kind === 'todo') {
    return (
      <PersonalTodoRow
        row={row}
        item={row.item}
        now={now}
        day={day}
        minutes={minutes}
        reload={reload}
        onOpen={onOpen}
        skip={skip}
        menuFirst={menuFirst}
        lead={time}
      />
    );
  }
  if (row.item?.kind === 'now') {
    return (
      <PersonalNowRow
        row={row}
        item={row.item}
        day={day}
        minutes={minutes}
        timeLabel={null}
        reload={reload}
        onOpen={onOpen}
        skip={skip}
        m={m}
        lead={time}
      />
    );
  }
  const ev = row.event!;
  const isPast = Date.parse(row.end ?? row.at ?? now) <= Date.parse(now);
  return (
    <button
      type="button"
      className={`today-agenda__event-row${isPast ? ' is-past' : ''}`}
      onClick={onOpen}
      aria-label={m.openRow(ev.title)}
      aria-haspopup="dialog"
    >
      <span className="today-agenda__event-time">{row.at ? f.clockTime(row.at) : ''}</span>
      <span className="today-agenda__event-title">{ev.title}</span>
      {minutes ? <span className="today-agenda__event-dur">{m.minutes(minutes)}</span> : null}
    </button>
  );
}

/** A calendar block alone in Agenda view. */
function EventLine({
  row,
  lead,
  onOpen,
  className,
  actions,
  minutes,
}: {
  row: DayRow;
  lead: ReactNode;
  onOpen: () => void;
  className: string;
  actions: ReactNode;
  minutes: number | null;
}) {
  const { t } = useI18n();
  const m = t.todayPage.left;
  const d = t.todayPage.day;
  const event = row.event!;
  return (
    <article
      className={`work-request work-request--compact has-lead is-openable today-day__event ${className}`}
      data-left-kind="event"
      data-event-id={event.id}
      data-event-copies={1 + row.twins.length}
    >
      <div className="work-request__lead">{lead}</div>
      <div className="work-request__control">
        <span className="today-day__block" aria-hidden="true" />
      </div>
      <div className="work-request__title">
        <button
          type="button"
          className="work-request__open"
          aria-label={m.openRow(event.title)}
          aria-haspopup="dialog"
          onClick={onOpen}
        >
          {event.title}
        </button>
      </div>
      <div className="work-request__acts">{actions}</div>
      <div className="work-request__line">
        <span>{d.calendar}</span>
        {minutes ? (
          <>
            <span aria-hidden="true"> · </span>
            <span>{m.minutes(minutes)}</span>
          </>
        ) : null}
      </div>
    </article>
  );
}

/** The project's name and its page, as the row's tag shows it. */
function projectLink(
  project: LeftProject | null,
  m: ReturnType<typeof useI18n>['t']['todayPage']['left'],
  reveal: boolean,
): { name: string; to: string | null } | null {
  if (!project) return null;
  const learning = project.id === LEARNING_PLAN;
  const name = learning ? m.learning : project.private && !reveal ? m.privateProject : projectName(project.title, true);
  if (!learning && !project.id) return { name, to: null };
  return { name, to: learning ? paths.progres() : projectHomePath({ slug: project.slug ?? '', id: project.id }) };
}

/** Row peek beside the list without scrolling, with quick actions (Demain / Agent / Supprimer) + inline quick note. */
function RowPeek({
  row,
  day,
  reload,
  onMoveTomorrow,
  onDelete,
  onAskAgent,
  onClose,
}: {
  row: DayRow;
  day: string;
  reload: () => void;
  onMoveTomorrow?: () => void;
  onDelete?: () => void;
  onAskAgent?: () => void;
  onClose: () => void;
}) {
  const { t, f, locale } = useI18n();
  const fr = locale === 'fr';
  const m = t.todayPage.left;
  const d = t.todayPage.day;
  const { notify } = useUi();
  const shortDay = useShortDate();
  const { reveal } = usePrivacy();
  const item = row.item;
  const writable = !isObserver();
  const [noteText, setNoteText] = useState<string>(() => (item?.kind === 'now' ? item.now.note ?? '' : ''));
  const [noteRev, setNoteRev] = useState<string | null>(null);
  const [savingNote, setSavingNote] = useState(false);

  useEffect(() => {
    if (item?.kind !== 'todo') return;
    let alive = true;
    void api
      .workItemPage(item.row.id)
      .then((page) => {
        if (!alive) return;
        setNoteText(page.body ?? '');
        setNoteRev(page.revision);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [item]);

  async function saveNote(event: FormEvent) {
    event.preventDefault();
    if (!writable || !item || savingNote) return;
    setSavingNote(true);
    try {
      if (item.kind === 'now') {
        const planView = await api.plan(item.owner);
        if (planView.plan.now) {
          await api.editPlan(item.owner, {
            expectedRevision: planView.plan.revision,
            now: { ...planView.plan.now, note: noteText.trim() || null },
          });
        }
        reload();
        notify({ tone: 'success', title: fr ? 'Note enregistrée' : 'Note saved' });
      } else if (item.kind === 'todo') {
        const rev = noteRev ?? (await api.workItemPage(item.row.id)).revision;
        const saved = await api.editWorkItem(item.row.id, { body: noteText.trim(), expectedRevision: rev });
        setNoteRev(saved.revision);
        reload();
        notify({ tone: 'success', title: fr ? 'Note enregistrée' : 'Note saved' });
      }
    } catch {
      notify({ tone: 'danger', title: d.failed });
    } finally {
      setSavingNote(false);
    }
  }

  const quickControls = item && writable ? (
    <div className="today-peek-controls">
      <div className="today-peek-actions">
        {onMoveTomorrow && (
          <button type="button" className="today-peek-btn" onClick={onMoveTomorrow}>
            <CalendarX2 size={14} aria-hidden="true" />
            <span>{fr ? 'Reporter à demain' : 'Tomorrow'}</span>
          </button>
        )}
        {onAskAgent && (
          <button type="button" className="today-peek-btn" onClick={onAskAgent}>
            <MessageSquare size={14} aria-hidden="true" />
            <span>{fr ? 'Envoyer à un agent' : 'Ask agent'}</span>
          </button>
        )}
        {onDelete && (
          <button type="button" className="today-peek-btn today-peek-btn--danger" onClick={onDelete}>
            <Trash2 size={14} aria-hidden="true" />
            <span>{fr ? 'Supprimer' : 'Delete'}</span>
          </button>
        )}
      </div>
      <form className="today-peek-note" onSubmit={(e) => void saveNote(e)}>
        <label className="today-peek-note__label" htmlFor="today-peek-note-input">
          {fr ? 'Note rapide' : 'Quick note'}
        </label>
        <textarea
          id="today-peek-note-input"
          className="today-peek-note__input"
          rows={3}
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          placeholder={fr ? 'Ajouter un commentaire, un blocage ou un contexte pour demain…' : 'Add a quick note, blocker, or context for tomorrow…'}
        />
        <div className="today-peek-note__foot">
          <button type="submit" className="today-peek-btn" disabled={savingNote}>
            {savingNote ? (fr ? 'Enregistrement…' : 'Saving…') : (fr ? 'Enregistrer la note' : 'Save note')}
          </button>
        </div>
      </form>
    </div>
  ) : null;
  const project = item ? projectLink(item.project, m, reveal) : null;
  const rows: PeekRow[] = [];
  const minutes = rowMinutes(row);
  if (project)
    rows.push({
      key: 'project',
      label: t.tasks.project,
      value: project.to ? (
        <Link className="doc-link" to={project.to} data-peek-project="">
          {project.name}
        </Link>
      ) : (
        project.name
      ),
    });
  if (row.at)
    rows.push({
      key: 'time',
      label: row.from === 'due' ? m.fromDue : row.event ? m.block : d.time,
      value: (
        <Link className="doc-link" to={paths.calendar('day', day)} data-peek-time={row.from === 'due' ? 'due' : 'block'}>
          {m.blockAt(f.clockTime(row.at))}
        </Link>
      ),
    });
  const block = row.event ? blockDetail(row) : null;
  const blockParts = block && (
    <div className="today-day__peek-block" data-peek-block="">
      <h3 className="cal-panel__label">{d.block}</h3>
      <BlockOpen event={block} onLeave={onClose} />
      <BlockNotes notes={block.detail} />
    </div>
  );
  if (item?.kind === 'todo') {
    const ticket = item.row.ticket;
    if (ticket)
      rows.push({
        key: 'ticket',
        label: m.ticket,
        value: (
          <Link className="doc-link" to={paths.workItem(ticket.id)} data-peek-ticket="">
            {ticket.number !== null ? `#${ticket.number} ` : ''}
            {ticket.title}
          </Link>
        ),
      });
    if (minutes && row.event) rows.push({ key: 'minutes', label: d.duration, value: m.minutes(minutes) });
    return (
      <TaskPeek
        task={taskParts(item.row)}
        project={project?.name ?? null}
        rows={rows}
        openHref={paths.workItem(item.row.id)}
        onClose={onClose}
      >
        {quickControls}
        {blockParts}
      </TaskPeek>
    );
  }
  const empty: Omit<TaskParts, 'id' | 'title' | 'state'> = {
    due: null,
    doneAt: null,
    owner: null,
    why: null,
    origin: null,
    doneWhen: null,
    result: null,
    proof: [],
    files: [],
    doneBy: null,
    createdBy: null,
    label: null,
  };
  if (item?.kind === 'now') {
    const { now } = item;
    if (item.goalDue) rows.push({ key: 'goal', label: m.goalDate, value: shortDay(item.goalDue) });
    if (minutes) rows.push({ key: 'minutes', label: m.minutesLabel, value: m.minutes(minutes) });
    if (now.note) rows.push({ key: 'note', label: m.note, value: now.note });
    const openHref = now.taskId ? paths.workItem(now.taskId) : project?.to ?? null;
    return (
      <TaskPeek
        task={{ ...empty, id: item.id, title: now.text, state: now.taskState ?? 'todo' }}
        project={project?.name ?? null}
        rows={rows}
        openHref={openHref}
        parts={false}
        kicker={m.nowKicker}
        onClose={onClose}
      >
        {quickControls}
        {blockParts}
      </TaskPeek>
    );
  }
  const event = row.event!;
  if (minutes) rows.push({ key: 'minutes', label: d.duration, value: m.minutes(minutes) });
  return (
    <TaskPeek
      task={{ ...empty, id: event.id, title: event.title, state: event.state === 'done' ? 'done' : 'todo' }}
      rows={rows}
      parts={false}
      states={false}
      kicker={d.blockKicker}
      onClose={onClose}
    >
      <div className="today-day__peek-block" data-peek-block="">
        <BlockOpen event={block!} onLeave={onClose} />
        <BlockNotes notes={block!.detail} />
      </div>
    </TaskPeek>
  );
}

function useShortDate() {
  const { locale } = useI18n();
  const format = dateFormat(locale, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  return (day: string) => format.format(new Date(`${day}T12:00:00Z`)).replace(',', '');
}

/** Quiet project indicator with subtle color dot — never a bulky ticket box. */
function ProjectMetaTag({ project }: { project: LeftProject | null }) {
  const m = useI18n().t.todayPage.left;
  const { reveal } = usePrivacy();
  if (!project) return null;
  const learning = project.id === LEARNING_PLAN;
  const name = learning ? m.learning : project.private && !reveal ? m.privateProject : projectName(project.title, true);
  const dot = <span className="today-proj-dot" style={{ background: projectDotColor(project) }} aria-hidden="true" />;
  if (!learning && !project.id) {
    return (
      <span className="today-proj-quiet">
        {dot}
        <span>{name}</span>
      </span>
    );
  }
  const to = learning ? paths.progres() : projectHomePath({ slug: project.slug ?? '', id: project.id });
  return (
    <Link className="today-proj-quiet" to={to} data-left-project={project.slug ?? project.id}>
      {dot}
      <span>{name}</span>
    </Link>
  );
}

/** Quiet 1-line continue chip for a non-duplicate unfinished item (e.g. a Library page or started to-do). */
export function QuietResumeLine({ item }: { item: ResumeItem }) {
  const { t, f } = useI18n();
  const m = t.todayPage.left;
  const r = t.todayPage.redesign;
  const day = useShortDate();
  const { reveal } = usePrivacy();
  const when =
    parisDayOf(item.at) === parisDayOf(new Date())
      ? f.clockTime(item.at)
      : `${day(parisDayOf(item.at))} ${f.clockTime(item.at)}`;
  const title = item.private && !reveal ? t.todayPage.strip.private : item.title;
  const body = (
    <>
      <span className="today-continue__label">{r.continuePrefix}</span>
      <span className="today-continue__title">{title}</span>
      <span className="today-continue__when">{m.since(when)}</span>
      {item.href && <ArrowRight className="today-continue__go" size={14} aria-hidden="true" />}
    </>
  );
  if (!item.href) {
    return (
      <div className="today-continue is-private" data-resume-kind={item.kind}>
        {body}
      </div>
    );
  }
  return (
    <Link className="today-continue" to={item.href} data-resume-kind={item.kind} data-resume-id={item.id}>
      {body}
    </Link>
  );
}
