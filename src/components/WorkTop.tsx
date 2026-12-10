import { useState } from 'react';
import { ChevronDown, ChevronUp, Columns3, Inbox, LayoutGrid, LockKeyhole, MoreHorizontal, Plus, Star } from 'lucide-react';
import { useI18n } from '../i18n';
import { usePrivacy } from '../lib/privacy';
import { privateName, projectName } from '../lib/privateName';
import type { AreaFilter } from '../../shared/work-areas';
import { type stripSummary, type StripAgent, type StripState } from '../lib/workStrip';
import { navigate, paths } from '../router';
import { anchorOf, type Anchor } from './ChatControls';

/* #209: the Work header. Area filter, then project chips, then the agents strip. No menu hides them. */

export function AreaFilterBar({ value, counts, onChange }: {
  value: AreaFilter; counts: Record<AreaFilter, number>; onChange: (value: AreaFilter) => void;
}) {
  const w = useI18n().t.workPage;
  const ids = Object.keys(counts) as AreaFilter[];
  return <div className="wh-frow" data-guide-id="work-area-filter">
    <span className="wh-key" aria-hidden="true">{w.area}</span>
    <div className="wh-seg" role="radiogroup" aria-label={w.area}>
      {ids.map((id, index) => <button key={id} type="button" role="radio" aria-checked={value === id} tabIndex={value === id ? 0 : -1}
        className={counts[id] === 0 && value !== id ? 'is-zero' : undefined} onClick={() => onChange(id)}
        onKeyDown={event => {
          const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
          if (!step) return;
          event.preventDefault();
          const next = ids[(index + step + ids.length) % ids.length];
          onChange(next);
          (event.currentTarget.parentElement?.children[(index + step + ids.length) % ids.length] as HTMLElement | undefined)?.focus();
        }}>
        {w.areas[id === 'all' ? 'all' : id]} <span className="wh-c">{counts[id]}</span>
      </button>)}
    </div>
  </div>;
}

export interface ProjectChip { id: string; title: string; open: number; favourite: boolean; local: boolean; none?: boolean }

export function ProjectChips({ chips, selected, allCount, onSelect, onAdd, onMore }: {
  chips: ProjectChip[]; selected: string; allCount: number; onSelect: (id: string) => void; onAdd: (() => void) | null;
  /** The project menu: new project, hide this project, hidden projects. */
  onMore: (anchor: Anchor) => void;
}) {
  const w = useI18n().t.workPage;
  return <div className="wh-frow" data-guide-id="work-project-chips">
    <span className="wh-key" aria-hidden="true">{w.projects}</span>
    <div className="wh-chips" role="group" aria-label={w.projects}>
      <button type="button" className={`wh-chip${selected === 'all' ? ' is-on' : ''}`} aria-pressed={selected === 'all'} onClick={() => onSelect('all')}>
        <LayoutGrid size={14} aria-hidden="true" />{w.all} <span className="wh-c">{allCount}</span>
      </button>
      <span className="wh-vsep" aria-hidden="true" />
      {chips.map(chip => <button key={chip.id} type="button" className={`wh-chip${selected === chip.id ? ' is-on' : ''}`} aria-pressed={selected === chip.id}
        onClick={() => onSelect(chip.id)}>
        {chip.none ? <Inbox size={14} aria-hidden="true" /> : <Columns3 size={14} aria-hidden="true" />}
        {chip.none ? w.noProject : projectName(chip.title, chip.local)}
        {chip.favourite && <Star size={12} className="wh-star" aria-label={w.favourite} fill="currentColor" />}
        <span className="wh-c">{chip.open}</span>
      </button>)}
      {onAdd && <button type="button" className="wh-chip wh-chip--add" data-guide-id="work-new-project" onClick={onAdd}><Plus size={14} aria-hidden="true" />{w.addProject}</button>}
      <button type="button" className="wh-chip wh-chip--more" aria-label={w.projectActions} aria-haspopup="menu" onClick={event => onMore(anchorOf(event.currentTarget))}><MoreHorizontal size={15} /></button>
    </div>
  </div>;
}

const PROVIDER: Record<string, string> = { claude: 'Claude', codex: 'Codex' };

function StateMark({ state }: { state: StripState }) {
  const s = useI18n().t.workPage.strip;
  return <span className={`ws-st ws-st--${state}`}><i aria-hidden="true" />{s.state[state]}</span>;
}

/** Scoped ticket agents, with a single link for live conversations outside tickets. */
export function AgentsStrip({ summary, jobs = 0, loading, failed }: { summary: ReturnType<typeof stripSummary>; jobs?: number; loading: boolean; failed: boolean }) {
  const { t, f } = useI18n(), s = t.workPage.strip, now = Date.now();
  const privacy = usePrivacy();
  const [open, setOpen] = useState(false);
  const { shown, hidden, counts, outsideWorking } = summary;
  const empty = !shown.length && !hidden.length && !outsideWorking;
  // A live state gives its start; idle and not observed give how long ago the thread was last seen ("last seen 3 h ago").
  const age = (agent: StripAgent) => agent.state === 'working' || agent.state === 'needs-you' || agent.state === 'blocked' || agent.state === 'waiting'
    ? agent.since ? s.since(f.shortTime(agent.since, now)) : ''
    : agent.lastSeen ?? agent.since ? s.lastSeen(f.relativeTime(agent.lastSeen ?? agent.since, now)) : '';
  const task = (agent: StripAgent) => agent.tickets.length
    ? `${agent.tickets[0].ref} ${agent.tickets[0].title}${agent.tickets.length > 1 ? ` · +${agent.tickets.length - 1}` : ''}`
    : agent.outside ? s.outsideTicket : agent.reason ?? s.conversation;
  const openAgent = (agent: StripAgent) => navigate(paths.agents(agent.sessionId));
  const top = shown.slice(0, 4);
  return <section className={`ws-strip${open ? ' is-open' : ''}`} aria-label={s.title}>
    <div className="ws-head">
      <span className="ws-title">{s.title}</span>
      {loading && empty ? <span className="ws-counts">{t.common.loading}</span> : failed && empty ? <span className="ws-counts">{t.workPage.unread}</span> :
        <span className="ws-counts">
          <span className="ws-working-count">{counts.working ? <StateMark state="working" /> : s.state.working} {counts.working}</span>
          {counts.idle > 0 && <span className="ws-dim">· {s.count.idle(counts.idle)}</span>}
          {counts.unknown > 0 && <span className="ws-dim">· {s.count.unknown(counts.unknown)}</span>}
          {jobs > 0 && <a className="ws-jobs" href={paths.workflows()} onClick={event => { event.preventDefault(); navigate(paths.workflows()); }}>· {s.jobs(jobs)}</a>}
        </span>}
      {!!shown.length && <button type="button" className="ws-more" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? s.hide : s.showAll}{open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>}
    </div>
    {outsideWorking > 0 && <a className="ws-outside" href={paths.agents()} onClick={event => {
      if (!event.metaKey && !event.ctrlKey && event.button === 0) { event.preventDefault(); navigate(paths.agents()); }
    }}>{s.outsideWorking(outsideWorking)}</a>}
    {!shown.length && !hidden.length && !loading && <p className="ws-none">{s.none}</p>}
    {!open && !!top.length && <div className="ws-cards">
      {top.map(agent => <button key={agent.sessionId} type="button" className="ws-agent" data-agent-state={agent.state} onClick={() => openAgent(agent)}>
        <span className="ws-agent__top"><StateMark state={agent.state} /><span className="ws-agent__name">{privateName(agent.name, 'agent')}</span></span>
        <span className="ws-agent__meta"><span className={`ws-prov ws-prov--${agent.provider}`}>{PROVIDER[agent.provider] ?? agent.provider}</span><span className="ws-ell">{task(agent)}</span><span className="ws-agent__m">· {age(agent)}</span></span>
        <span className="ws-agent__meta"><span>{age(agent)}</span></span>
      </button>)}
      {shown.length > top.length && <button type="button" className="ws-agent ws-agent--more" onClick={() => setOpen(true)}>{s.more(shown.length - top.length)}</button>}
    </div>}
    {open && <div className="ws-groups">
        {shown.map(agent => <div key={agent.sessionId} className="ws-row" data-agent-state={agent.state}>
          <StateMark state={agent.state} />
          <button type="button" className="ws-row__name" onClick={() => openAgent(agent)}>
            <span className={`ws-prov ws-prov--${agent.provider}`}>{PROVIDER[agent.provider] ?? agent.provider}</span>{privateName(agent.name, 'agent')}
          </button>
          <span className="ws-row__task">{task(agent)}</span>
          <span className="ws-row__age">{age(agent)}</span>
          {(agent.paths.length > 0 || agent.state === 'unknown') && <div className="ws-row__det">
            {agent.paths.length > 0 && <>{s.details}: {agent.paths.map(path => <code key={path}>{path}</code>)}</>}
            {agent.state === 'unknown' && <span>{s.notWorking}</span>}
          </div>}
        </div>)}
    </div>}
    {hidden.length > 0 && <div className="ws-foot"><LockKeyhole size={14} aria-hidden="true" />{s.privateHidden(hidden.length)}
      {!privacy.observer && <button type="button" className="wl-show" onClick={privacy.toggle}>{t.workPage.show}</button>}</div>}
  </section>;
}
