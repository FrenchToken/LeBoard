import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Play, Plus } from 'lucide-react';
import type { CharacterFamily, TeamState } from '../../shared/agents-team';
import type { MainAgentEntry } from '../../shared/main-agents';
import { defaultAppearance } from '../../shared/agents-team';
import type { WorkAgent, WorkTicket } from '../../shared/work';
import type { AreaId } from '../../shared/work-areas';
import { AREA_IDS } from '../../shared/work-areas';
import { useI18n } from '../i18n';
import { privateName } from '../lib/privateName';
import { STATUS_ORDER } from '../lib/work';
import { AgentCharacter } from './agents/AgentCharacter';
import { ActionMenu, anchorOf, type Anchor } from './ChatControls';

/* The square Work board (15 Nov): tile parts and the New popover. Move logic stays in Work.tsx and lib/workPage. */

export function GithubMark() {
  return <svg className="wsq-gh" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" /></svg>;
}

/** The agents at work on one tile: lead character, up to two helpers, the lead's name and one plain state. */
export function TileAgents({ work, crew, family, waiting, end }: { work: WorkTicket; crew: MainAgentEntry[]; family: CharacterFamily; waiting: boolean; end?: ReactNode }) {
  const { t } = useI18n(), s = t.workPage.square;
  const active = [...work.agents, ...(work.returned ?? [])].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
  const lead = active.find(a => !a.parent) ?? active[0];
  if (!lead) return null;
  const helpers = active.filter(a => a !== lead).slice(0, 2);
  // A helper wears its main agent's coat, as on the Agents page; an agent outside the list gets the default coat.
  const entryOf = (agent: WorkAgent) => crew.find(e => e.sessionId === agent.sessionId) ?? crew.find(e => e.sessionId === agent.root.sessionId)
    ?? (agent.parent ? crew.find(e => e.sessionId === agent.parent!.sessionId) : undefined);
  const appearance = (agent: WorkAgent) => {
    const entry = entryOf(agent) ?? entryOf(lead);
    return entry?.appearance ?? defaultAppearance(entry);
  };
  const charState = (agent: WorkAgent): TeamState =>
    waiting || agent.status === 'needs-owner' ? 'waiting' : agent.status === 'working' ? 'working' : agent.status === 'blocked' ? 'failed' : 'ready';
  const leadState = waiting || lead.status === 'needs-owner' ? 'waiting' : lead.status === 'working' ? 'working' : 'other';
  const word = leadState === 'waiting' ? s.waiting : lead.returned ? t.workPage.returned : t.ticketWork.line[lead.status];
  return <div className="wsq-who">
    <span className="wsq-who__top">
      <span className="wsq-chars">
        <AgentCharacter appearance={appearance(lead)} family={family} state={charState(lead)} size={26} />
        {helpers.map(agent => <AgentCharacter key={agent.sessionId} appearance={appearance(agent)} family={family} state={charState(agent)} size={18} helper={!!agent.parent} />)}
      </span>
      <b className="wsq-who__name">{privateName(lead.name, 'agent')}</b>
    </span>
    <span className="wsq-line">
      <span className={`wsq-state is-${leadState}`}>{leadState === 'working' && <i className="wsq-dot" aria-hidden="true" />}{word}</span>
      {end}
    </span>
  </div>;
}

export type NewKind = 'task' | 'project' | 'note';
export type NewTaskRunOption = 'pick' | null;
export interface NewTaskInput { title: string; body: string; due: string; projectId: string; run?: NewTaskRunOption }

/** One New button with a small popover: Task (a local task), Project, Note. No GitHub issue switch until the Board can open one. */
export function NewPopover({ kind, onKind, onClose, projects, defaultProject, defaultArea, onTask, onProject, onNote }: {
  kind: NewKind | null; onKind: (kind: NewKind | null) => void; onClose: () => void;
  projects: { id: string; label: string }[]; defaultProject: string; defaultArea: string;
  onTask: (input: NewTaskInput) => Promise<void>; onProject: (title: string, area: string) => Promise<void>; onNote: (text: string) => Promise<void>;
}) {
  const { t, f, locale } = useI18n(), w = t.workPage, s = w.square;
  const fr = locale === 'fr';
  const root = useRef<HTMLDivElement>(null);
  const [title, setTitle] = useState(''), [body, setBody] = useState(''), [details, setDetails] = useState(false), [due, setDue] = useState('');
  const [project, setProject] = useState(defaultProject), [area, setArea] = useState(defaultArea);
  const [runOpen, setRunOpen] = useState(false);
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState(false);
  const [menu, setMenu] = useState<{ kind: 'project' | 'area'; anchor: Anchor } | null>(null);
  const open = kind !== null;
  useEffect(() => {
    if (!open) return;
    setTitle(''); setBody(''); setDetails(false); setDue(''); setFailure(false); setProject(defaultProject); setArea(defaultArea);
    setRunOpen(false);
    // Defaults are read when the popover opens, not while it is open.
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const down = (event: PointerEvent) => { if (!busy && root.current && !root.current.contains(event.target as Node)) onClose(); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy && !menu) { event.preventDefault(); onClose(); } };
    document.addEventListener('pointerdown', down); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [open, busy, menu, onClose]);
  if (!kind) return null;
  async function submit() {
    if (!title.trim() || busy) return;
    setBusy(true); setFailure(false);
    try {
      if (kind === 'task') await onTask({ title: title.trim(), body, due, projectId: project, run: runOpen ? 'pick' : null });
      else if (kind === 'project') await onProject(title.trim(), area);
      else await onNote(title.trim());
      onClose();
    } catch { setFailure(true); } finally { setBusy(false); }
  }
  const projectLabel = projects.find(p => p.id === project)?.label ?? w.unsorted;
  const areaLabel = area ? w.areas[area as AreaId] : w.areas['to-sort'];
  const chip = (label: ReactNode, onClick: (anchor: Anchor) => void, aria: string) =>
    <button type="button" className="wsq-chip" aria-label={aria} aria-haspopup="menu" onClick={event => onClick(anchorOf(event.currentTarget))}>{label}</button>;
  return <div ref={root} className="wsq-pop" role="dialog" aria-label={kind === 'task' ? w.newTask : kind === 'project' ? w.newProject : s.note}>
    <div className="wsq-kinds" role="tablist" aria-label={s.newMenu}>
      {(['task', 'project', 'note'] as const).map(id => <button key={id} type="button" role="tab" aria-selected={kind === id} className={kind === id ? 'is-on' : undefined} onClick={() => onKind(id)}>{s[id]}</button>)}
    </div>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      {kind === 'note'
        ? <textarea className="wsq-field" autoFocus rows={4} value={title} maxLength={4000} aria-label={s.note} placeholder={s.notePlaceholder} onChange={event => setTitle(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit(); } }} />
        : <input className="wsq-field" autoFocus value={title} maxLength={180} aria-label={kind === 'task' ? w.taskTitle : w.projectName}
            placeholder={kind === 'task' ? s.taskPlaceholder : s.projectPlaceholder} onChange={event => { setTitle(event.target.value);  }} />}
      {kind === 'task' && <div className="wsq-row">
        {chip(projectLabel, anchor => setMenu({ kind: 'project', anchor }), `${w.project}: ${projectLabel}`)}
        <label className="wsq-chip wsq-chip--date">
          <span>{due ? s.dueOn(f.shortDay(due)) : s.noDue}</span>
          <input type="date" aria-label={w.due} value={due} onChange={event => setDue(event.target.value)} />
        </label>
        <button type="button" className={`wsq-chip${runOpen ? ' is-on' : ' wsq-chip--quiet'}`} data-new-task-run-toggle aria-pressed={runOpen} onClick={() => setRunOpen(v => !v)}>
          <Play size={13} aria-hidden="true" />
          <span>{runOpen ? (fr ? 'Agent actif' : 'Run with agent') : (fr ? 'Lancer agent' : 'Run agent')}</span>
        </button>
        {!details && <button type="button" className="wsq-chip wsq-chip--quiet" onClick={() => setDetails(true)}><Plus size={14} aria-hidden="true" />{s.details}</button>}
      </div>}
      {kind === 'task' && details && <textarea className="wsq-body" rows={3} value={body} aria-label={w.description} placeholder={w.description} onChange={event => { setBody(event.target.value);  }} />}
      {kind === 'project' && <div className="wsq-row">{chip(`${w.area}: ${areaLabel}`, anchor => setMenu({ kind: 'area', anchor }), w.area)}</div>}
      {failure && <p className="wsq-fail" role="alert">{w.writeFailed}</p>}
      <div className="wsq-acts">
        <button type="button" className="wsq-cancel" onClick={onClose} disabled={busy}>{s.cancel}</button>
        <button type="submit" className="wsq-go" disabled={busy || !title.trim()}>
          {busy
            ? t.common.saving
            : kind === 'task'
              ? runOpen
                ? (fr ? 'Créer et lancer' : 'Create & run')
                : s.createTask
              : kind === 'project'
                ? s.createProject
                : s.createNote}
        </button>
      </div>
    </form>
    {menu && <ActionMenu anchor={menu.anchor} label={menu.kind === 'project' ? w.project : w.area} onClose={() => setMenu(null)}
      entries={menu.kind === 'project'
        ? [{ id: '', label: w.unsorted }, ...projects].map(p => ({ kind: 'radio' as const, key: p.id || 'none', label: p.label, checked: p.id === project, onSelect: () => setProject(p.id) }))
        : [{ id: '', label: w.areas['to-sort'] }, ...AREA_IDS.map(id => ({ id, label: w.areas[id] }))].map(a => ({ kind: 'radio' as const, key: a.id || 'none', label: a.label, checked: a.id === area, onSelect: () => setArea(a.id) }))} />}
  </div>;
}
