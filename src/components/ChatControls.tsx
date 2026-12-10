import { Select } from './Select';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { privateName, privateNameOrNull } from '../lib/privateName';
import { Check, ChevronRight, ListFilter, ListTree, Network, Search, X } from 'lucide-react';
import type { AgentSession, Provider } from '../../shared/contracts';
import { useI18n, type Messages } from '../i18n';
import { PROVIDER_ORDER, isOpen } from '../lib/agents';
import { providerName } from '../lib/sessions';
import { filterCount } from '../lib/chats';
import type { RosterFilters, RosterView } from '../lib/roster';
import { ProviderGlyph } from './Glyphs';

/*
 * Controls shared by the chat list and the relationship graph: one search,
 * one filter panel, one view switch, so narrowing the list narrows the graph.
 * Menus and panels are positioned on the page, not inside the scrolling list,
 * so a row near the bottom never opens a clipped menu.
 */

export type Anchor = { left: number; top: number; right: number; bottom: number };
export const anchorOf = (element: Element): Anchor => {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
};

/**
 * A panel placed next to its anchor, kept inside the viewport, closed by a pointer outside, Escape, scroll or resize.
 * `side="right"`: beside the anchor (a submenu), flipped to its left when the right has no room.
 */
export function Floating({ anchor, onClose, className, children, role, label, align = 'end', side = 'below', onKeyDown, onPointerEnter, panelRef }: {
  anchor: Anchor;
  onClose: (returnFocus: boolean) => void;
  className: string;
  children: ReactNode;
  role: 'menu' | 'dialog';
  label: string;
  align?: 'start' | 'end';
  side?: 'below' | 'right';
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onPointerEnter?: () => void;
  panelRef?: RefObject<HTMLDivElement | null>;
}) {
  const own = useRef<HTMLDivElement>(null);
  const ref = panelRef ?? own;
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight?: number } | null>(null);

  // A panel of controls takes focus on opening; a menu focuses its own item.
  useEffect(() => {
    if (role !== 'dialog') return;
    ref.current?.querySelector<HTMLElement>('[aria-checked="true"], input, select, button')?.focus({ preventScroll: true });
  }, [role, ref]);

  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const { width, height } = panel.getBoundingClientRect();
    const margin = 8;
    if (side === 'right') {
      const right = anchor.right + 2;
      const left = right + width <= window.innerWidth - margin ? right : Math.max(margin, anchor.left - 2 - width);
      setPlace({ left, top: Math.max(margin, Math.min(anchor.top - 5, window.innerHeight - margin - height)) });
      return;
    }
    const below = anchor.bottom + 4;
    const preferred = align === 'end' ? anchor.right - width : anchor.left;
    const left = Math.max(margin, Math.min(preferred, window.innerWidth - margin - width));
    // Below if it fits, else above if it fits; otherwise below and scrolling, never over the control that opened it.
    if (below + height <= window.innerHeight - margin) setPlace({ left, top: below });
    else if (anchor.top - 4 - height >= margin) setPlace({ left, top: anchor.top - 4 - height });
    else setPlace({ left, top: below, maxHeight: Math.max(120, window.innerHeight - margin - below) });
  }, [anchor, align, side, ref]);

  // When the panel opened: a scroll already under way then (a click that first brought its control into view,
  // trackpad momentum) is not the person scrolling away from it.
  const openedAt = useRef(performance.now());
  useEffect(() => {
    const onPointer = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) onClose(false); };
    const onScroll = (event: Event) => { if (performance.now() - openedAt.current > 250 && !ref.current?.contains(event.target as Node)) onClose(false); };
    const onResize = () => onClose(false);
    // Escape closes it even when focus stayed on the control that opened it.
    const onEscape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); onClose(true); } };
    document.addEventListener('keydown', onEscape);
    document.addEventListener('pointerdown', onPointer, true);
    // A menu belongs to a row that scrolls away; a panel of controls stays open while the list it filters moves.
    if (role === 'menu') document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onEscape);
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [onClose, ref, role]);

  return (
    <div ref={ref} role={role} aria-label={label} className={`floating ${className}`}
      style={place ? { left: place.left, top: place.top, ...(place.maxHeight ? { maxHeight: place.maxHeight, overflowY: 'auto' as const } : {}) } : { left: -9999, top: 0, visibility: 'hidden' }}
      onPointerEnter={onPointerEnter}
      onBlur={event => {
        // Tabbing out of a panel closes it; focus is already where the person went.
        if (role === 'dialog' && event.relatedTarget && !ref.current?.contains(event.relatedTarget as Node)) onClose(false);
      }}
      onKeyDown={event => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(true); }
      }}>
      {children}
    </div>
  );
}

export type MenuEntry =
  /**
   * `detail`: a visible second line, for a consequence the choice must state (not a tooltip).
   * `tag`: a word or two at the end of the line that tells close choices apart (“history”, “copy”, an ID start).
   * `note`: the full explanation, spoken with the item and shown as its tooltip, without a second line.
   */
  | {
    kind: 'item'; key: string; label: string; detail?: string; tag?: string; tagMono?: boolean; note?: string; icon?: ReactNode; hint?: string;
    disabled?: boolean; danger?: boolean; shortcut?: string; onSelect: () => void;
  }
  /** Choices kept one step away: opened with →, Enter or a pointer; ← or Escape comes back. */
  | { kind: 'submenu'; key: string; label: string; icon?: ReactNode; hint?: string; disabled?: boolean; busy?: boolean; entries: MenuEntry[] }
  /** `icon`: a mark after the check (a project dot); `tag`: a quiet count or word at the end of the line. */
  | { kind: 'radio' | 'check'; key: string; label: string; checked: boolean; hint?: string; icon?: ReactNode; tag?: string; onSelect: () => void }
  | { kind: 'heading'; key: string; label: string }
  | { kind: 'separator'; key: string };

/*
 * Pointer timing for a submenu. Opening waits a moment, so sweeping past the
 * item does not flash it; leaving for another item waits a little longer, so
 * a diagonal path toward the submenu (which may cross the next line) does not
 * close it. Reaching the submenu, or coming back, cancels the close. Keyboard
 * and clicks act at once.
 */
const SUB_OPEN_MS = 90;
const SUB_CLOSE_MS = 320;

/**
 * A keyboard menu: arrows, Home/End, first letter; Escape and Tab close it.
 * A submenu opens beside its item, inside this menu's own element, so a pointer
 * in it never counts as outside; `onCloseAll` closes the whole stack after a choice.
 */
export function ActionMenu({ anchor, label, entries, onClose, align, side, autoFocus = true, onCloseAll, onPointerEnter, className }: {
  anchor: Anchor; label: string; entries: MenuEntry[]; onClose: (returnFocus: boolean) => void; align?: 'start' | 'end';
  /** A scope class for one menu's sizes (the to-do row menu: 44 px lines on a phone). */
  className?: string;
  side?: 'below' | 'right'; autoFocus?: boolean; onCloseAll?: (returnFocus: boolean) => void;
  /** The pointer reached this menu (a submenu tells its parent, which then keeps it open). */
  onPointerEnter?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [sub, setSubState] = useState<{ key: string; anchor: Anchor; focus: boolean } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const cancelTimer = () => { window.clearTimeout(timer.current); timer.current = undefined; };
  const setSub = (next: { key: string; anchor: Anchor; focus: boolean } | null) => { cancelTimer(); setSubState(next); };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  /** Pointer left the submenu's item for another line of this menu: close after the grace period, unless the submenu is reached. */
  const closeSoon = () => {
    if (!sub) { cancelTimer(); return; }
    cancelTimer();
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      // Focus inside the submenu goes back to its item rather than being lost with it.
      const active = document.activeElement;
      const inSub = Boolean(active && ref.current?.contains(active) && active.parentElement !== ref.current);
      closeSub(inSub);
    }, SUB_CLOSE_MS);
  };
  const closeAll = onCloseAll ?? onClose;
  const nested = onCloseAll !== undefined;
  // Only this menu's own items: a submenu sits inside this element.
  const items = () => [...(ref.current?.querySelectorAll<HTMLButtonElement>(':scope > [data-menu-item]:not([aria-disabled="true"])') ?? [])];

  useEffect(() => {
    if (!autoFocus) return;
    const first = ref.current?.querySelector<HTMLButtonElement>(':scope > [data-menu-item][aria-checked="true"]') ?? items()[0];
    first?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openSub = (key: string, element: HTMLElement, focus: boolean) => setSub({ key, anchor: anchorOf(element), focus });
  const closeSub = (returnFocus: boolean) => {
    const key = sub?.key;
    setSub(null);
    if (returnFocus && key) ref.current?.querySelector<HTMLElement>(`:scope > [data-submenu="${CSS.escape(key)}"]`)?.focus();
  };

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    // Keys pressed in an open submenu are its own.
    if (target.parentElement !== ref.current) return;
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (next: number) => { setSub(null); list[(next + list.length) % list.length]?.focus(); };
    const subKey = target.dataset.submenu;
    if (subKey && (event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      if (target.getAttribute('aria-disabled') !== 'true') openSub(subKey, target, true);
    }
    else if (event.key === 'ArrowLeft' && nested) { event.preventDefault(); onClose(true); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); focus(index + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); focus(index - 1); }
    else if (event.key === 'Home') { event.preventDefault(); focus(0); }
    else if (event.key === 'End') { event.preventDefault(); focus(list.length - 1); }
    else if (event.key === 'Tab') { event.preventDefault(); closeAll(true); }
    else if (event.key.length === 1 && /\S/.test(event.key)) {
      const letter = event.key.toLocaleLowerCase();
      const after = [...list.slice(index + 1), ...list.slice(0, index + 1)];
      const found = after.find(item => (item.querySelector('.cmenu__label')?.textContent ?? item.textContent ?? '').trim().toLocaleLowerCase().startsWith(letter));
      if (found) { setSub(null); found.focus(); }
    }
  }

  const open = sub ? entries.find((entry): entry is Extract<MenuEntry, { kind: 'submenu' }> => entry.kind === 'submenu' && entry.key === sub.key) : undefined;

  return (
    <Floating anchor={anchor} onClose={onClose} className={`cmenu${nested ? ' cmenu--sub' : ''}${className ? ` ${className}` : ''}`} role="menu" label={label} align={align} side={side}
      onKeyDown={onKeyDown} onPointerEnter={onPointerEnter} panelRef={ref}>
      {entries.map(entry => {
        if (entry.kind === 'separator') return <div key={entry.key} role="separator" className="cmenu__sep" />;
        if (entry.kind === 'heading') return <div key={entry.key} role="presentation" className="cmenu__heading">{entry.label}</div>;
        if (entry.kind === 'submenu') {
          const expanded = sub?.key === entry.key;
          return (
            <button key={entry.key} type="button" role="menuitem" data-menu-item data-submenu={entry.key} className={`cmenu__item${expanded ? ' is-open' : ''}`}
              aria-haspopup="menu" aria-expanded={expanded} aria-disabled={entry.disabled || undefined} aria-busy={entry.busy || undefined} title={entry.hint}
              onPointerEnter={event => {
                if (entry.disabled) return;
                if (expanded) { cancelTimer(); return; }
                const element = event.currentTarget;
                cancelTimer();
                timer.current = window.setTimeout(() => { timer.current = undefined; setSubState({ key: entry.key, anchor: anchorOf(element), focus: false }); }, SUB_OPEN_MS);
              }}
              // Leaving before the delay ends: never opened. Leaving once open: closed only by the grace rule above.
              onPointerLeave={() => { if (!expanded) cancelTimer(); }}
              onClick={event => { if (!entry.disabled) openSub(entry.key, event.currentTarget, true); }}>
              <span className="cmenu__icon" aria-hidden="true">{entry.icon}</span>
              <span className="cmenu__label">{entry.label}</span>
              <ChevronRight size={13} className="cmenu__chev" aria-hidden="true" />
            </button>
          );
        }
        if (entry.kind === 'item') {
          return (
            <button key={entry.key} type="button" role="menuitem" data-menu-item className={`cmenu__item${entry.danger ? ' is-danger' : ''}`}
              aria-disabled={entry.disabled || undefined} title={entry.hint ?? entry.note}
              onPointerEnter={closeSoon}
              onClick={() => { if (entry.disabled) return; closeAll(true); entry.onSelect(); }}>
              <span className="cmenu__icon" aria-hidden="true">{entry.icon}</span>
              <span className="cmenu__label">{entry.label}{entry.detail && <span className="cmenu__detail">{entry.detail}</span>}</span>
              {entry.note && <span className="sr-only">, {entry.note}</span>}
              {entry.tag && <span className={`cmenu__tag${entry.tagMono ? ' is-mono' : ''}`}>{entry.tag}</span>}
              {entry.shortcut && <kbd className="cmenu__kbd" aria-hidden="true">{entry.shortcut}</kbd>}
            </button>
          );
        }
        return (
          <button key={entry.key} type="button" role={entry.kind === 'radio' ? 'menuitemradio' : 'menuitemcheckbox'} data-menu-item aria-checked={entry.checked}
            className="cmenu__item" title={entry.hint} onPointerEnter={closeSoon} onClick={() => { closeAll(true); entry.onSelect(); }}>
            <span className="cmenu__icon" aria-hidden="true">{entry.checked && <Check size={14} />}</span>
            {entry.icon && <span className="cmenu__mark" aria-hidden="true">{entry.icon}</span>}
            <span className="cmenu__label">{entry.label}</span>
            {entry.tag && <span className="cmenu__tag">{entry.tag}</span>}
          </button>
        );
      })}
      {open && sub && (
        <ActionMenu key={`${sub.key}:${sub.focus}`} anchor={sub.anchor} label={open.label} entries={open.entries} side="right" align="start"
          autoFocus={sub.focus} onClose={closeSub} onCloseAll={closeAll} onPointerEnter={cancelTimer} />
      )}
    </Floating>
  );
}

export function ViewSwitch({ view, onChange }: { view: RosterView; onChange: (view: RosterView) => void }) {
  const { t } = useI18n();
  const v = t.chats.views;
  return (
    <div className="segmented chat-views" role="radiogroup" aria-label={v.label}>
      {(['list', 'graph'] as const).map(value => (
        <button key={value} type="button" role="radio" aria-checked={view === value} className="segmented__item" title={v[value]} onClick={() => onChange(value)}>
          {value === 'list' ? <ListTree size={14} aria-hidden="true" /> : <Network size={14} aria-hidden="true" />}
          <span className="chat-views__label">{v[value]}</span>
        </button>
      ))}
    </div>
  );
}

export function ChatSearch({ value, onChange, onArrowDown }: { value: string; onChange: (value: string) => void; onArrowDown?: () => void }) {
  const { t } = useI18n();
  const c = t.chats;
  return (
    <label className="search search--block chat-search">
      <Search size={14} aria-hidden="true" />
      <span className="sr-only">{c.searchLabel}</span>
      <input type="search" data-view-search value={value} placeholder={c.searchPlaceholder} onChange={event => onChange(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' && onArrowDown) { event.preventDefault(); onArrowDown(); }
          else if (event.key === 'Escape' && value) { event.preventDefault(); event.stopPropagation(); onChange(''); }
        }} />
      {value && <button type="button" className="icon-btn icon-btn--sm chat-search__clear" aria-label={c.clearSearch} onClick={() => onChange('')}><X size={13} aria-hidden="true" /></button>}
    </label>
  );
}

export interface ProjectOption { id: string; name: string; count: number }

export function projectOptions(sessions: AgentSession[]): ProjectOption[] {
  const seen = new Map<string, ProjectOption>();
  for (const session of sessions) {
    const id = session.project?.id ?? 'none';
    const entry = seen.get(id) ?? { id, name: privateNameOrNull(session.project?.name) ?? '', count: 0 };
    entry.count += 1;
    seen.set(id, entry);
  }
  return [...seen.values()].sort((a, b) => (a.id === 'none' ? 1 : 0) - (b.id === 'none' ? 1 : 0) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}

/** Live filters are offered only for what the sources report; presence, signal and state stay separate. */
function liveOptions(sessions: AgentSession[], t: Messages) {
  const a = t.attention.roster;
  const out: { value: string; label: string }[] = [];
  if (sessions.some(isOpen)) out.push({ value: 'open', label: a.liveOpen });
  [...new Set(sessions.map(s => s.nativeSignal?.value).filter((v): v is string => Boolean(v)))].sort()
    .forEach(value => out.push({ value: `signal:${value}`, label: a.liveSignal(t.agentStatus.signals[value] ?? value) }));
  [...new Set(sessions.map(s => s.state).filter(state => state !== 'unknown'))].sort()
    .forEach(state => out.push({ value: `state:${state}`, label: a.liveState(t.sessionState.state[state]) }));
  return out;
}

/** The filter button and its panel. Every control is a real form control, labelled. */
/** `showProject` / `showProvider`: false where the page already shows that choice in view. */
export function FilterButton({ filters, setFilters, sessions, showProject = true, showProvider = true, extraCount = 0, children }: {
  filters: RosterFilters; setFilters: (patch: Partial<RosterFilters>) => void; sessions: AgentSession[]; showProject?: boolean; showProvider?: boolean;
  /** Choices the host adds to the panel that also narrow the view (counted on the button). */
  extraCount?: number;
  /** The host's own choices (grouping, sort…), placed after provider and project. */
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const c = t.chats.filters;
  const a = t.attention.roster;
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const active = filterCount({ ...filters, q: '' }) - (showProject ? 0 : Number(filters.project !== 'all')) - (showProvider ? 0 : Number(filters.provider !== 'all')) + extraCount;
  const projects = projectOptions(sessions);
  const live = liveOptions(sessions, t);
  const archivedCount = sessions.filter(s => s.archived).length;
  const providers = PROVIDER_ORDER.filter(p => p !== 'other' || sessions.some(s => s.provider === 'other'));
  const close = (focus: boolean) => { setAnchor(null); if (focus) button.current?.focus(); };
  return (
    <>
      <button ref={button} type="button" className={`btn btn--sm chat-tool${active ? ' is-active' : ''}`} aria-haspopup="dialog" aria-expanded={anchor !== null}
        aria-label={active ? c.active(active) : c.button} title={c.button}
        onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}>
        <ListFilter size={14} aria-hidden="true" /><span className="chat-tool__label">{c.button}</span>
        {active > 0 && <span className="chat-tool__count" aria-hidden="true">{active}</span>}
      </button>
      {anchor && (
        <Floating anchor={anchor} onClose={close} className="cfilters" role="dialog" label={c.panel} align="start">
          {showProvider && (
            <fieldset className="cfilters__set">
              <legend>{c.provider}</legend>
              <div className="segmented segmented--block" role="radiogroup" aria-label={c.provider}>
                {(['all', ...providers] as ('all' | Provider)[]).map(value => (
                  <button key={value} type="button" role="radio" aria-checked={filters.provider === value} className="segmented__item"
                    onClick={() => setFilters({ provider: value })}>
                    {value !== 'all' && <ProviderGlyph provider={value} size={12} />}{value === 'all' ? c.all : providerName(value, t)}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
          {showProject && projects.length > 0 && (
            <label className="cfilters__field" htmlFor={`${id}-project`}>
              <span>{c.project}</span>
              <Select id={`${id}-project`} className="select" value={filters.project} onChange={event => setFilters({ project: event.target.value })}>
                <option value="all">{c.allProjects}</option>
                {projects.map(project => <option key={project.id} value={project.id}>{project.id === 'none' ? t.chats.sections.noProject : project.name} ({project.count})</option>)}
                {filters.project !== 'all' && !projects.some(project => project.id === filters.project) && <option value={filters.project}>{filters.project}</option>}
              </Select>
            </label>
          )}
          {children}
          <label className="cfilters__check">
            <input type="checkbox" checked={filters.input} onChange={event => setFilters({ input: event.target.checked })} />
            <span>{c.needsYou}</span>
          </label>
          {live.length > 0 && (
            <label className="cfilters__field" htmlFor={`${id}-live`}>
              <span>{c.live}</span>
              <Select id={`${id}-live`} className="select" value={filters.live} onChange={event => setFilters({ live: event.target.value })} title={a.liveTitle}>
                <option value="all">{a.liveAll}</option>
                {live.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </Select>
            </label>
          )}
          <label className="cfilters__field" htmlFor={`${id}-archive`}>
            <span>{c.archive}</span>
            <Select id={`${id}-archive`} className="select" value={filters.archived} onChange={event => setFilters({ archived: event.target.value as RosterFilters['archived'] })}>
              <option value="active">{a.viewActive}</option>
              <option value="archived">{a.viewArchived(archivedCount)}</option>
              <option value="all">{a.viewAll}</option>
            </Select>
          </label>
          {active - extraCount > 0 && (
            <button type="button" className="btn btn--ghost btn--sm cfilters__clear"
              onClick={() => setFilters({ provider: 'all', input: false, live: 'all', archived: 'active', ...(showProject ? { project: 'all' } : {}) })}>
              {c.clearAll}
            </button>
          )}
        </Floating>
      )}
    </>
  );
}

/** What narrows the view, each removable, so a filtered list never looks complete. */
export function FilterChips({ filters, setFilters, sessions, showProject = true, showProvider = true, extra = [] }: {
  filters: RosterFilters; setFilters: (patch: Partial<RosterFilters>) => void; sessions: AgentSession[]; showProject?: boolean; showProvider?: boolean;
  /** The host's own display choices that hide or add chats, each removable like a filter. */
  extra?: { key: string; label: string; clear: Partial<RosterFilters> }[];
}) {
  const { t } = useI18n();
  const c = t.chats.filters;
  const a = t.attention.roster;
  const chips: { key: string; label: string; clear: Partial<RosterFilters> }[] = [];
  if (showProvider && filters.provider !== 'all') chips.push({ key: 'provider', label: providerName(filters.provider, t), clear: { provider: 'all' } });
  if (showProject && filters.project !== 'all') {
    const name = filters.project === 'none' ? t.chats.sections.noProject : privateName(sessions.find(s => s.project?.id === filters.project)?.project?.name ?? filters.project);
    chips.push({ key: 'project', label: name, clear: { project: 'all' } });
  }
  if (filters.input) chips.push({ key: 'input', label: c.chipNeeds, clear: { input: false } });
  if (filters.live !== 'all') {
    const label = filters.live === 'open' ? a.liveOpen : filters.live.startsWith('signal:') ? a.liveSignal(t.agentStatus.signals[filters.live.slice(7)] ?? filters.live.slice(7))
      : a.liveState(t.sessionState.state[filters.live.slice(6) as keyof typeof t.sessionState.state] ?? filters.live.slice(6));
    chips.push({ key: 'live', label, clear: { live: 'all' } });
  }
  if (filters.archived !== 'active') chips.push({ key: 'archived', label: filters.archived === 'archived' ? c.chipArchived : c.chipAll, clear: { archived: 'active' } });
  chips.push(...extra);
  if (!chips.length) return null;
  return (
    <ul className="chat-chips" aria-label={c.activeList}>
      {chips.map(chip => (
        <li key={chip.key}>
          <button type="button" className="chat-chip" aria-label={c.remove(chip.label)} onClick={() => setFilters(chip.clear)}>
            <span>{chip.label}</span><X size={11} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}
