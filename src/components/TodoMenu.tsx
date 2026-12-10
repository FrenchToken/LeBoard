import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { Archive, Check, MoreHorizontal, Tag, Trash2, X } from 'lucide-react';
import { ActionMenu, Floating, anchorOf, type Anchor, type MenuEntry } from './ChatControls';
import { api } from '../api';
import { useI18n } from '../i18n';
import { requestId } from '../lib/uuid';
import { isObserver } from '../lib/uiTelemetry';
import { DELETE_UNDO_MS, useUi } from '../state/ui';
import { addDays, currentPostpone, parisDayOf, type BoardRequest, type TodoPostpone } from '../../shared/work-board';
import { todoLabels } from '../../shared/board-settings';
import '../styles/todo-menu.css';

/**
 * #336: one row menu for his to-dos, on the project page, the To-dos view and Today (the Things / Todoist row menu).
 * Open it with the "…" button (shown on hover and focus, always on a touch screen), a right-click, or a long press.
 * Done, Postpone (Tomorrow, Next week, Pick a date), Label and Move to backlog (#337), Close as not needed, Edit, Delete. Postpone and Close ask
 * "Why? (optional)" in a small panel over the row: nothing under it moves. Every write goes through the To-dos write
 * path with the revision he read, and its toast has Undo.
 */
export interface TodoMenuTarget {
  id: string;
  title: string;
  revision: number;
  due: string | null;
  state: BoardRequest['state'];
  /** #337: its label (null: none) and its backlog bucket. */
  label?: string | null;
  backlog?: boolean;
}

/** #598: any task row that can be soft-deleted by the owner (todo:* or local:*). */
export interface TaskDeleteTarget {
  id: string;
  title: string;
  revision?: number;
}

/** Returns a delete target for owner-deletable tasks (todo:* and local:*); GitHub tickets stay read-only. */
export function deletableTask(id: string | null | undefined, title: string, revision?: number): TaskDeleteTarget | null {
  if (!id || (!id.startsWith('todo:') && !id.startsWith('local:'))) return null;
  return { id, title, ...(revision !== undefined ? { revision } : {}) };
}

interface TodoMenuOptions {
  now: string;
  /** Reload the surface after a write or an Undo. */
  onChanged: () => void;
  onFailure?: () => void;
  /** The surface's own tick (it already shows its Undo toast). Without it, the menu ticks and shows its own. */
  onDone?: () => void;
  /** The surface's in-place title edit. Without it, Edit is not in the menu. */
  onEdit?: () => void;
  /** #478 part 2: one action of the surface first in the menu (Today's « Not today »). */
  first?: { label: string; onSelect: () => void } | null;
  /** #598: when the row is not an own to-do (agent task or local project task), still allow × and right-click Delete. */
  deletable?: TaskDeleteTarget | null;
}

type Step = { kind: 'menu'; anchor: Anchor; align: 'start' | 'end' } | { kind: 'postpone'; anchor: Anchor; to: string | null } | { kind: 'close'; anchor: Anchor };

const LONG_PRESS_MS = 500;

/** The day after `today`, and the next Monday (the Work date menu's "Next week"). */
export function postponeDays(now: string) {
  const today = parisDayOf(now), weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  return { today, tomorrow: addDays(today, 1), nextWeek: addDays(today, 8 - (weekday || 7)) };
}

/** Only his own stored to-dos have the menu: a local task (Work Board) and an agent request do not. */
export function menuTarget(row: Pick<BoardRequest, 'id' | 'kind' | 'title' | 'revision' | 'due' | 'state' | 'owner' | 'label' | 'backlog'> | null | undefined): TodoMenuTarget | null {
  if (!row || row.kind !== 'todo' || row.owner || !row.id.startsWith('todo:')) return null;
  return { id: row.id, title: row.title, revision: row.revision, due: row.due, state: row.state, label: row.label ?? null, backlog: !!row.backlog };
}

export interface TodoMenuApi {
  /** Spread on the row: right-click and long press open the menu. */
  rowProps: {
    'data-todo-row': '';
    'data-menu-open'?: '';
    onContextMenu?: (event: MouseEvent<HTMLElement>) => void;
    onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
    onPointerMove?: (event: PointerEvent<HTMLElement>) => void;
    onPointerUp?: () => void;
    onPointerCancel?: () => void;
    onClickCapture?: (event: MouseEvent<HTMLElement>) => void;
  };
  /** The "…" button; null when the row has no menu (observer, not his to-do). */
  button: ReactNode;
  /** #598: the hover/focus × delete button (always visible on touch); null for observer or non-deletable rows. */
  deleteButton: ReactNode;
  /** The open menu or Why panel. Render it once, next to the row. */
  element: ReactNode;
  /** #364: the same menu, opened from another control (the item page's Done arrow). */
  open: (anchor: Anchor) => void;
  /** #364: Done, or not done when it is done, with the same toast and Undo as the menu's line. */
  tick: () => void;
  busy: boolean;
}

export function useTodoMenu(item: TodoMenuTarget | null, options: TodoMenuOptions): TodoMenuApi {
  const { t, locale } = useI18n(), m = t.workPage.todoMenu;
  const { notify } = useUi();
  const [step, setStep] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const press = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);
  const wasOpen = useRef(false);
  const live = !!item && !isObserver();
  const delTarget: TaskDeleteTarget | null = item ? { id: item.id, title: item.title, revision: item.revision } : (options.deletable ?? null);
  const canDelete = !!delTarget && !isObserver();
  const interactive = live || canDelete;
  const dayWords = useMemo(() => new Intl.DateTimeFormat(locale === 'fr' ? 'fr-FR' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }), [locale]);
  const day = (value: string) => dayWords.format(new Date(`${parisDayOf(value)}T12:00:00Z`)).replace(',', '');
  useEffect(() => () => { if (press.current) window.clearTimeout(press.current.timer); }, []);

  const close = (returnFocus: boolean) => {
    setStep(null);
    if (returnFocus) button.current?.focus({ preventScroll: true });
  };
  const failed = () => {
    if (options.onFailure) options.onFailure();
    else notify({ tone: 'danger', title: (dict) => dict.workPage.todoMenu.failed });
  };
  /** One write with the revision he read; the toast's Undo is a second write with the saved revision. */
  async function write(input: Parameters<typeof api.workBoardTodo>[0], toast: string, undo: (saved: BoardRequest) => Parameters<typeof api.workBoardTodo>[0]) {
    if (busy) return;
    setBusy(true);
    try {
      const saved = await api.workBoardTodo(input);
      options.onChanged();
      notify({ tone: 'success', title: toast, action: { label: (dict) => dict.workPage.undo, run: () => {
        void api.workBoardTodo(undo(saved)).then(() => { options.onChanged(); notify({ tone: 'neutral', title: (dict) => dict.workPage.todoMenu.restored }); }, failed);
      } } });
    } catch { failed(); } finally { setBusy(false); }
  }
  const base = () => ({ requestId: requestId(), id: item!.id, expectedRevision: item!.revision });
  const postpone = (to: string, reason: string) => void write({ action: 'postpone', ...base(), to, reason: reason.trim() || null }, m.postponedTo(day(to)),
    (saved) => ({ action: 'unpostpone', requestId: requestId(), id: saved.id, expectedRevision: saved.revision }));
  const closeAsNotNeeded = (reason: string) => void write({ action: 'close', ...base(), reason: reason.trim() || null }, m.closedToast,
    (saved) => ({ action: 'restore', requestId: requestId(), id: saved.id, expectedRevision: saved.revision }));
  // #337: retag and the backlog bucket; Undo writes the old value back.
  const retag = (label: string | null) => {
    const old = item!.label ?? null;
    if (label === old) return;
    void write({ action: 'update', ...base(), label }, label ? m.labelSet(label) : m.labelCleared,
      (saved) => ({ action: 'update', requestId: requestId(), id: saved.id, expectedRevision: saved.revision, label: old }));
  };
  const shelve = (backlog: boolean) => void write({ action: 'update', ...base(), backlog }, backlog ? m.backlogToast : m.outOfBacklogToast,
    (saved) => ({ action: 'update', requestId: requestId(), id: saved.id, expectedRevision: saved.revision, backlog: !backlog }));
  const remove = () => {
    if (!delTarget || busy) return;
    setBusy(true);
    void api.deleteTask(delTarget.id, {
      requestId: requestId(),
      ...(delTarget.revision !== undefined ? { expectedRevision: delTarget.revision } : {}),
    }).then((saved) => {
      options.onChanged();
      notify({
        tone: 'success',
        title: m.deletedToast,
        durationMs: DELETE_UNDO_MS,
        action: {
          label: (dict) => dict.workPage.undo,
          run: () => {
            void api.restoreTask(delTarget.id, {
              requestId: requestId(),
              ...(saved.revision !== undefined ? { expectedRevision: saved.revision } : {}),
            }).then(() => {
              options.onChanged();
              notify({ tone: 'neutral', title: (dict) => dict.workPage.todoMenu.restored });
            }, failed);
          },
        },
      });
    }, failed).finally(() => setBusy(false));
  };
  const tick = () => {
    if (options.onDone) { options.onDone(); return; }
    const state = item!.state === 'done' ? 'todo' : 'done';
    void write({ action: 'update', ...base(), state }, state === 'done' ? m.doneToast : m.reopenedToast,
      (saved) => ({ action: 'update', requestId: requestId(), id: saved.id, expectedRevision: saved.revision, state: item!.state }));
  };

  const openAt = (anchor: Anchor, align: 'start' | 'end') => { if (interactive) setStep({ kind: 'menu', anchor, align }); };
  const days = postponeDays(options.now);
  const finished = item?.state === 'done';
  const entries: MenuEntry[] = item ? [
    ...(options.first && !finished ? [{ kind: 'item', key: 'first', label: options.first.label, onSelect: options.first.onSelect } as MenuEntry, { kind: 'separator', key: 'sep-first' } as MenuEntry] : []),
    { kind: 'item', key: 'done', label: finished ? m.notDone : m.done, icon: <Check size={14} />, onSelect: tick },
    { kind: 'separator', key: 'sep-done' },
    { kind: 'heading', key: 'postpone', label: m.postpone },
    { kind: 'item', key: 'tomorrow', label: m.tomorrow, tag: day(days.tomorrow), disabled: finished, onSelect: () => setStep({ kind: 'postpone', anchor: step!.anchor, to: days.tomorrow }) },
    { kind: 'item', key: 'next-week', label: m.nextWeek, tag: day(days.nextWeek), disabled: finished, onSelect: () => setStep({ kind: 'postpone', anchor: step!.anchor, to: days.nextWeek }) },
    { kind: 'item', key: 'pick', label: m.pickDate, disabled: finished, onSelect: () => setStep({ kind: 'postpone', anchor: step!.anchor, to: null }) },
    { kind: 'separator', key: 'sep-postpone' },
    { kind: 'submenu', key: 'label', label: m.labelMenu, icon: <Tag size={14} />, entries: [
      ...labelChoices(item.label).map((label): MenuEntry => ({ kind: 'radio', key: `label:${label}`, label, checked: item.label === label, onSelect: () => retag(label) })),
      { kind: 'separator', key: 'sep-label' },
      { kind: 'radio', key: 'label:none', label: m.noLabel, checked: !item.label, onSelect: () => retag(null) },
    ] },
    { kind: 'item', key: 'backlog', label: item.backlog ? m.outOfBacklog : m.toBacklog, icon: <Archive size={14} />, disabled: finished, onSelect: () => shelve(!item.backlog) },
    { kind: 'separator', key: 'sep-bucket' },
    { kind: 'item', key: 'close', label: m.close, disabled: finished, onSelect: () => setStep({ kind: 'close', anchor: step!.anchor }) },
    ...(options.onEdit ? [{ kind: 'item', key: 'edit', label: m.edit, onSelect: options.onEdit } as MenuEntry] : []),
    { kind: 'item', key: 'delete', label: m.delete, danger: true, onSelect: remove },
  ] : canDelete ? [
    { kind: 'item', key: 'delete', label: m.delete, icon: <Trash2 size={14} />, danger: true, onSelect: remove },
  ] : [];

  const clearPress = () => { if (press.current && !press.current.fired) { window.clearTimeout(press.current.timer); press.current = null; } };
  const rowProps: TodoMenuApi['rowProps'] = !interactive ? { 'data-todo-row': '' } : {
    'data-todo-row': '',
    ...(step ? { 'data-menu-open': '' as const } : {}),
    onContextMenu: (event) => {
      // The title field keeps the browser's own menu (copy, paste).
      const field = (event.target as HTMLElement).closest<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
      if (field && (!field.classList.contains('work-todo__title') || (field.selectionStart !== null && field.selectionStart !== field.selectionEnd))) return;
      event.preventDefault();
      const keyboard = event.clientX === 0 && event.clientY === 0;
      openAt(keyboard ? anchorOf(event.currentTarget) : { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY }, 'start');
    },
    onPointerDown: (event) => {
      // #365: the task title is a button (it opens the peek); a long press on it still opens the menu.
      if (event.pointerType !== 'touch' || (event.target as HTMLElement).closest('input, textarea, button:not(.task-title__open), a')) return;
      const row = event.currentTarget;
      press.current = { x: event.clientX, y: event.clientY, fired: false, timer: window.setTimeout(() => {
        if (!press.current) return;
        press.current.fired = true;
        openAt(anchorOf(row), 'start');
      }, LONG_PRESS_MS) };
    },
    onPointerMove: (event) => {
      if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 10) clearPress();
    },
    onPointerUp: clearPress,
    onPointerCancel: clearPress,
    onClickCapture: (event) => {
      // The click that ends a long press only opened the menu.
      if (press.current?.fired) { event.preventDefault(); event.stopPropagation(); press.current = null; }
    },
  };

  const more = live ? <button ref={button} type="button" className="todo-more" aria-label={m.more(item!.title)} aria-haspopup="menu"
    aria-expanded={step?.kind === 'menu'} disabled={busy}
    onPointerDown={() => { wasOpen.current = !!step; }}
    onClick={(event) => {
      event.preventDefault(); event.stopPropagation();
      if (wasOpen.current || step) { wasOpen.current = false; setStep(null); return; }
      openAt(anchorOf(event.currentTarget), 'end');
    }}>
    <MoreHorizontal size={16} aria-hidden="true" />
  </button> : null;

  const deleteButton = canDelete ? <button type="button" className="item-delete-btn" data-delete-item="task"
    aria-label={m.deleteTask(delTarget!.title)} title={m.delete} disabled={busy}
    onClick={(event) => { event.preventDefault(); event.stopPropagation(); remove(); }}>
    <X size={14} aria-hidden="true" />
  </button> : null;

  const element = !interactive || !step ? null
    : step.kind === 'menu' ? <ActionMenu anchor={step.anchor} align={step.align} label={item ? m.label(item.title) : m.taskMenu(delTarget!.title)} entries={entries} className="todo-menu"
      onClose={(focus) => { setStep(null); if (focus) button.current?.focus({ preventScroll: true }); }} />
    : <WhyPanel key={`${step.kind}:${'to' in step ? step.to : ''}`} anchor={step.anchor} title={step.kind === 'close' ? m.close : step.to ? m.postponeTo(day(step.to)) : m.postpone}
      pick={step.kind === 'postpone' && !step.to ? days : null} submit={step.kind === 'close' ? m.close : m.postpone}
      onCancel={close} onSave={(reason, picked) => {
        setStep(null);
        button.current?.focus({ preventScroll: true });
        if (step.kind === 'close') closeAsNotNeeded(reason);
        else postpone(step.to ?? picked!, reason);
      }} />;
  return { rowProps, button: more, deleteButton, element, open: (anchor) => openAt(anchor, 'end'), tick: () => { if (live) tick(); }, busy };
}

/** The small "Why? (optional)" panel. Enter saves; Escape or a click outside cancels. */
function WhyPanel({ anchor, title, pick, submit, onCancel, onSave }: {
  anchor: Anchor; title: string; pick: { today: string; tomorrow: string } | null; submit: string;
  onCancel: (returnFocus: boolean) => void; onSave: (reason: string, picked: string | null) => void;
}) {
  const { t } = useI18n(), m = t.workPage.todoMenu;
  const [reason, setReason] = useState('');
  const [picked, setPicked] = useState(pick?.tomorrow ?? '');
  const panel = useRef<HTMLFormElement>(null);
  // The panel is placed in its first frame (hidden until then); focus its first field once it shows.
  useEffect(() => {
    const frame = requestAnimationFrame(() => panel.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);
  return <Floating anchor={anchor} onClose={onCancel} className="todo-why" role="dialog" label={title} align="start">
    <form ref={panel} onSubmit={(event) => { event.preventDefault(); if (pick && !/^\d{4}-\d{2}-\d{2}$/.test(picked)) return; onSave(reason, pick ? picked : null); }}>
      <p className="todo-why__title">{title}</p>
      {pick && <label className="todo-why__field"><span>{m.newDate}</span>
        <input type="date" value={picked} min={pick.today} required onChange={(event) => setPicked(event.target.value)} /></label>}
      <input className="todo-why__reason" aria-label={m.why} placeholder={m.why} value={reason} maxLength={300}
        onChange={(event) => setReason(event.target.value)} />
      <div className="todo-why__actions">
        <button type="button" className="todo-why__cancel" onClick={() => onCancel(true)}>{m.cancel}</button>
        <button type="submit" className="todo-why__save">{submit}</button>
      </div>
    </form>
  </Floating>;
}

/** #598: standalone task delete + 6 s Undo toast for surfaces that own their own menu (Work board & list). */
export function useDeleteTaskAction(onChanged: () => void, onFailure?: () => void) {
  const { t } = useI18n(), m = t.workPage.todoMenu;
  const { notify } = useUi();
  return (target: TaskDeleteTarget) => {
    if (isObserver()) return;
    const failed = () => {
      if (onFailure) onFailure();
      else notify({ tone: 'danger', title: (dict) => dict.workPage.todoMenu.failed });
    };
    void api.deleteTask(target.id, {
      requestId: requestId(),
      ...(target.revision !== undefined ? { expectedRevision: target.revision } : {}),
    }).then((saved) => {
      onChanged();
      notify({
        tone: 'success',
        title: m.deletedToast,
        durationMs: DELETE_UNDO_MS,
        action: {
          label: (dict) => dict.workPage.undo,
          run: () => {
            void api.restoreTask(target.id, {
              requestId: requestId(),
              ...(saved.revision !== undefined ? { expectedRevision: saved.revision } : {}),
            }).then(() => {
              onChanged();
              notify({ tone: 'neutral', title: (dict) => dict.workPage.todoMenu.restored });
            }, failed);
          },
        },
      });
    }, failed);
  };
}

/** Render-prop host, for lists that build rows in a plain function. */
export function TodoMenuHost({ item, children, ...options }: TodoMenuOptions & { item: TodoMenuTarget | null; children: (menu: TodoMenuApi) => ReactNode }) {
  const menu = useTodoMenu(item, options);
  return <>{children(menu)}{menu.element}</>;
}

/** The quiet line under a postponed to-do: "Postponed · <reason>" (or "Postponed 2×"). Null when no postpone is in effect. */
export function PostponedLine({ row, className = 'todo-postponed' }: { row: { postponed?: TodoPostpone[]; due: string | null; state: BoardRequest['state'] }; className?: string }) {
  const { t } = useI18n(), m = t.workPage.todoMenu;
  const last = currentPostpone(row);
  if (!last) return null;
  return <span className={className} data-postponed="">{m.postponed(row.postponed!.length)}{last.reason ? ` · ${last.reason}` : ''}</span>;
}

/** #337: the configured labels, plus the row's own label when the config no longer has it (so it shows checked). */
export function labelChoices(current: string | null | undefined): string[] {
  const labels = [...todoLabels()];
  return current && !labels.includes(current) ? [...labels, current] : labels;
}

/** #337: the quiet label chip on a to-do row. Nothing when the row has no label. */
export function TodoLabel({ label }: { label: string | null | undefined }) {
  if (!label) return null;
  return <span className="todo-label" data-todo-label={label}>{label}</span>;
}
