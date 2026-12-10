import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import type { CharacterFamily, TeamState } from '../../shared/agents-team';
import { defaultAppearance } from '../../shared/agents-team';
import type { MainAgentEntry } from '../../shared/main-agents';
import type { WorkAgent } from '../../shared/work';
import { useI18n } from '../i18n';
import { privateName } from '../lib/privateName';
import {
  WORK_FILTER_KEYS,
  projectTone,
  type AgentMark,
  type WorkFilterKey,
  type WorkFilters,
} from '../lib/workPage';
import { AgentCharacter, CHARACTER_COLOURS } from './agents/AgentCharacter';
import { Floating, type Anchor } from './ChatControls';
import { Segmented } from './System';

/* Work Board and List (15 Nov 2026): card parts and the Filter, Group and Display panels. Data and moves stay in Work.tsx. */

const TONES = Object.values(CHARACTER_COLOURS);

/** The status ring of a column: dashed for Backlog, empty for To do, half for In progress, most for To validate, full for Done. */
export function StatusRing({ column }: { column: string }) {
  const shape = ['backlog', 'todo', 'active', 'review', 'done'].includes(column) ? column : 'todo';
  return <i className={`wp-ring wp-ring--${shape}`} aria-hidden="true" />;
}

export function ProjectDot({ id }: { id: string }) {
  return <i className="wp-pdot" style={{ background: TONES[projectTone(id)] }} aria-hidden="true" />;
}

/**
 * One plain state word. Green only for Working, orange only for Waiting for you. #313: a declared blocker adds its reason,
 * "Waiting for you: <reason>" or "Blocked: <reason>", cut with an ellipsis where room is short; the whole line is its title.
 */
export function StateMark({ mark, reason }: { mark: AgentMark; reason?: string | null }) {
  const p = useI18n().t.workPage.pro;
  const words = reason ? p.stateWhy(p.states[mark], reason) : null;
  return <span className={`wp-st wp-st--${mark}${words ? ' wp-st--why' : ''}`} title={words ?? undefined}>
    {mark === 'working' ? <i className="wp-dot wp-dot--live" aria-hidden="true" />
      : mark === 'waiting' ? <i className="wp-dot wp-dot--wait" aria-hidden="true" />
        : mark === 'finished' ? <Check size={12} aria-hidden="true" />
          : <i className="wp-dot wp-dot--ready" aria-hidden="true" />}
    {words ? <span className="wp-st__words">{words}</span> : p.states[mark]}
  </span>;
}

/** A helper wears its main agent's coat, as on the Agents page; an agent outside the list gets the default coat. */
export function appearanceOf(agent: WorkAgent, lead: WorkAgent, crew: MainAgentEntry[]) {
  const entryOf = (item: WorkAgent) => crew.find(e => e.sessionId === item.sessionId) ?? crew.find(e => e.sessionId === item.root.sessionId)
    ?? (item.parent ? crew.find(e => e.sessionId === item.parent!.sessionId) : undefined);
  const entry = entryOf(agent) ?? entryOf(lead);
  return entry?.appearance ?? defaultAppearance(entry);
}
export const teamState = (mark: AgentMark): TeamState =>
  mark === 'waiting' ? 'waiting' : mark === 'working' ? 'working' : mark === 'blocked' ? 'failed' : mark === 'finished' ? 'off' : 'ready';

/** The agent row of a card: character, name, live state. Only when an agent is linked. */
export function CardAgent({ lead, helpers, mark, name, crew, family, size = 18 }: {
  lead: WorkAgent; helpers: WorkAgent[]; mark: AgentMark; name: string; crew: MainAgentEntry[]; family: CharacterFamily; size?: number;
}) {
  return <span className="wp-agent">
    <span className="wp-chars">
      <AgentCharacter appearance={appearanceOf(lead, lead, crew)} family={family} state={teamState(mark)} size={size} />
      {helpers.map(agent => <AgentCharacter key={agent.sessionId} appearance={appearanceOf(agent, lead, crew)} family={family} state={teamState(mark)} size={size - 4} helper />)}
    </span>
    <span className="wp-agent__name">{privateName(name, 'agent')}</span>
    <StateMark mark={mark} />
  </span>;
}

export interface FilterOption { value: string; label: string; count: number; icon?: ReactNode }
export type FilterOptions = Partial<Record<WorkFilterKey, FilterOption[]>>;

/** Filter: the keys, then the values of one key with a search and counts. Several values combine with "or". */
export function FilterPanel({ anchor, filters, options, keys, onToggle, onClose, start = null }: {
  anchor: Anchor; filters: WorkFilters; options: FilterOptions; keys?: readonly WorkFilterKey[];
  onToggle: (key: WorkFilterKey, value: string) => void; onClose: () => void; start?: WorkFilterKey | null;
}) {
  const { t } = useI18n(), p = t.workPage.pro;
  const shown = (keys ?? WORK_FILTER_KEYS).filter(key => key !== 'thread' || (options.thread?.length ?? 0) > 0);
  const [key, setKey] = useState<WorkFilterKey | null>(start);
  const [query, setQuery] = useState('');
  useEffect(() => setQuery(''), [key]);
  const values = useMemo(() => (key ? options[key] ?? [] : []).filter(option => !query || option.label.toLowerCase().includes(query.toLowerCase())), [key, options, query]);
  return <Floating anchor={anchor} onClose={onClose} className="wp-pop wp-filter" role="dialog" label={p.filter} align="start">
    <div className={`wp-filter__panes${key ? ' has-values' : ''}`}>
      <div className="wp-filter__keys" role="group" aria-label={p.filter}>
        {shown.map(item => <button key={item} type="button" className={`wp-mi${key === item ? ' is-on' : ''}`} data-filter-key={item}
          aria-expanded={key === item} onClick={() => setKey(key === item ? null : item)}>
          <span>{p.keys[item]}</span>
          {(filters[item]?.length ?? 0) > 0 && <span className="wp-mi__n">{filters[item]!.length}</span>}
          <ChevronRight size={14} className="wp-mi__chev" aria-hidden="true" />
        </button>)}
      </div>
      {key && <div className="wp-filter__values" role="group" aria-label={p.keys[key]}>
        <button type="button" className="wp-mi wp-filter__back" onClick={() => setKey(null)}><ChevronLeft size={14} aria-hidden="true" />{p.back}</button>
        {(options[key]?.length ?? 0) > 6 && <label className="wp-search wp-search--pop">
          <Search size={14} aria-hidden="true" />
          <input autoFocus value={query} aria-label={p.search(p.keys[key])} placeholder={p.keys[key]} onChange={event => setQuery(event.target.value)} />
        </label>}
        {values.map(option => {
          const on = filters[key]?.includes(option.value) ?? false;
          return <button key={option.value} type="button" role="checkbox" aria-checked={on} className="wp-mi" data-filter-value={option.value}
            onClick={() => onToggle(key, option.value)}>
            <span className={`wp-ck${on ? ' is-on' : ''}`} aria-hidden="true">{on && <Check size={11} strokeWidth={3} />}</span>
            {option.icon}
            <span className="wp-mi__label">{option.label}</span>
            <span className="wp-mi__n">{option.count}</span>
          </button>;
        })}
        {!values.length && <p className="wp-pop__note">{p.noOption}</p>}
      </div>}
    </div>
  </Floating>;
}

/** The active filters as removable chips: "Agent is Board manager, Coach ×". */
export function FilterChips({ filters, labelOf, onRemove }: {
  filters: WorkFilters; labelOf: (key: WorkFilterKey, value: string) => string; onRemove: (key: WorkFilterKey) => void;
}) {
  const p = useI18n().t.workPage.pro;
  return <>{WORK_FILTER_KEYS.filter(key => filters[key]?.length).map(key => <span key={key} className="wp-chip wp-chip--active" data-filter-chip={key}>
    <span className="wp-chip__k">{p.keys[key]} {p.is}</span>
    <span className="wp-chip__v">{filters[key]!.map(value => labelOf(key, value)).join(', ')}</span>
    <button type="button" className="wp-chip__x" aria-label={p.removeFilter(p.keys[key])} onClick={() => onRemove(key)}><X size={13} aria-hidden="true" /></button>
  </span>)}</>;
}

export function GroupPanel<G extends string>({ anchor, groups, group, onGroup, sub, onSub, onClose }: {
  anchor: Anchor; groups: readonly G[]; group: G; onGroup: (group: G) => void;
  /** Sub-group: null where the view has none. */
  sub: { value: 'none' | 'project'; enabled: boolean; note?: string } | null; onSub: (value: 'none' | 'project') => void; onClose: () => void;
}) {
  const p = useI18n().t.workPage.pro;
  return <Floating anchor={anchor} onClose={onClose} className="wp-pop wp-group" role="dialog" label={p.group} align="start">
    <h4 className="wp-pop__h">{p.groupBy}</h4>
    <div className="wp-pop__row"><Segmented label={p.groupBy} value={group} options={groups.map(value => ({ value, label: p.groups[value as keyof typeof p.groups] }))} onChange={onGroup} /></div>
    {sub && <>
      <h4 className="wp-pop__h">{p.subGroup}</h4>
      <div className={`wp-pop__row${sub.enabled ? '' : ' is-off'}`}>
        <Segmented label={p.subGroup} value={sub.enabled ? sub.value : 'none'} options={[{ value: 'none' as const, label: p.none }, { value: 'project' as const, label: p.groups.project }]}
          onChange={value => { if (sub.enabled) onSub(value); }} />
      </div>
      {!sub.enabled && <p className="wp-pop__note">{sub.note ?? p.subGroupNeedsStatus}</p>}
    </>}
  </Floating>;
}

export type CardProp = 'project' | 'source' | 'due' | 'agent';
export const CARD_PROPS: CardProp[] = ['project', 'source', 'due', 'agent'];

/** Display: layout, Done column, empty columns, card density, corner style, order, and which properties a card shows. */
export function DisplayPanel({ anchor, layout, onLayout, done, onDone, empty, onEmpty, density, onDensity, shape, order, props, onProp, onClose }: {
  anchor: Anchor; layout: 'list' | 'board'; onLayout: (layout: 'list' | 'board') => void;
  done: 'folded' | 'open' | null; onDone: (done: 'folded' | 'open') => void;
  empty: 'show' | 'hide' | null; onEmpty: (empty: 'show' | 'hide') => void;
  /** The saved card density (Compact cards) and the global corner style, kept from the former Work display menu. */
  density: 'comfortable' | 'compact' | null; onDensity: (density: 'comfortable' | 'compact') => void;
  shape: { value: 'square' | 'sharp' | 'soft'; onChange: (shape: 'square' | 'sharp' | 'soft') => void } | null;
  order: { value: string; options: { value: string; label: string }[]; onChange: (value: string) => void } | null;
  props: Record<CardProp, boolean> | null; onProp: (prop: CardProp) => void; onClose: () => void;
}) {
  const { t } = useI18n(), w = t.workPage, p = w.pro;
  const row = (label: string, control: ReactNode) => <div className="wp-field"><span className="wp-field__k">{label}</span>{control}</div>;
  return <Floating anchor={anchor} onClose={onClose} className="wp-pop wp-display" role="dialog" label={p.display} align="end">
    {row(p.layout, <Segmented label={p.layout} value={layout} options={[{ value: 'list' as const, label: w.list }, { value: 'board' as const, label: w.board }]} onChange={onLayout} />)}
    {done && row(p.doneColumn, <Segmented label={p.doneColumn} value={done} options={[{ value: 'folded' as const, label: p.folded }, { value: 'open' as const, label: p.opened }]} onChange={onDone} />)}
    {empty && row(p.emptyColumns, <Segmented label={p.emptyColumns} value={empty} options={[{ value: 'show' as const, label: p.show }, { value: 'hide' as const, label: p.hide }]} onChange={onEmpty} />)}
    {density && row(p.cards, <Segmented label={p.cards} value={density} options={[{ value: 'comfortable' as const, label: p.comfortable }, { value: 'compact' as const, label: p.compact }]} onChange={onDensity} />)}
    {shape && row(t.display.style, <Segmented label={t.display.style} value={shape.value} onChange={shape.onChange}
      options={[{ value: 'square' as const, label: t.display.gentle }, { value: 'sharp' as const, label: t.display.sharp }, { value: 'soft' as const, label: t.display.soft }]} />)}
    {order && <>
      <div className="wp-pop__sep" role="separator" />
      <h4 className="wp-pop__h">{p.order}</h4>
      <div className="wp-order" role="radiogroup" aria-label={p.order}>
        {order.options.map(option => <button key={option.value} type="button" role="radio" aria-checked={order.value === option.value} className="wp-mi"
          onClick={() => order.onChange(option.value)}>
          <span className="wp-mi__icon" aria-hidden="true">{order.value === option.value && <Check size={14} />}</span>
          <span className="wp-mi__label">{option.label}</span>
        </button>)}
      </div>
    </>}
    {props && <>
      <div className="wp-pop__sep" role="separator" />
      <h4 className="wp-pop__h">{p.cardProperties}</h4>
      <div className="wp-toggles" role="group" aria-label={p.cardProperties}>
        {CARD_PROPS.map(prop => <button key={prop} type="button" className={`wp-tg${props[prop] ? ' is-on' : ''}`} aria-pressed={props[prop]} onClick={() => onProp(prop)}>{p.props[prop]}</button>)}
      </div>
    </>}
  </Floating>;
}

/** The inline card a column's "+" opens: a title, Enter adds a local task, Escape closes. */
export function QuickAdd({ column, project, onAdd, onClose }: {
  column: string; project: ReactNode; onAdd: (title: string) => Promise<void>; onClose: () => void;
}) {
  const w = useI18n().t.workPage, p = w.pro;
  const [title, setTitle] = useState(''), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  async function add() {
    if (!title.trim() || busy) return;
    setBusy(true); setFailed(false);
    try { await onAdd(title.trim()); setTitle(''); input.current?.focus(); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <form className="wp-quick" onSubmit={event => { event.preventDefault(); void add(); }}>
    <input ref={input} value={title} maxLength={180} disabled={busy} aria-label={p.quickLabel(column)} placeholder={p.quickPlaceholder}
      onChange={event => setTitle(event.target.value)}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); } }}
      onBlur={() => { if (!title.trim() && !busy) onClose(); }} />
    <span className="wp-props">{project}<span className="wp-quick__hint">{failed ? <span role="alert">{w.writeFailed}</span> : p.quickHint}</span></span>
  </form>;
}
