import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { FocusProject, FocusProjectView, FocusSlot, FocusStep, FocusStepUpdate, FocusStepView } from '../../shared/projects';
import { rawProject, slotTomorrow, viewProjects } from '../../shared/projects';
import { api, ApiFailure } from '../api';
import { useI18n, type Messages } from '../i18n';
import { clock, dayWord, periodWords, shortTitle, slotWords, untilWords } from '../lib/focus';
import { useResource, useVisibleInterval } from '../lib/hooks';
import { usePrivacy } from '../lib/privacy';
import { useUi } from '../state/ui';
import { Dialog } from './Dialog';

/*
 * Focus (#156): the Coach's project of the week or weekend, at the top of Today. A full band by default, a one-line
 * view he can switch to (remembered by this browser), only the next step until he opens all of them. His Done shows at
 * once with Undo; the Coach's file records it through the Board's locked helper (server/focus.ts).
 */

export const COMPACT_KEY = 'mb.focus.compact';
function readCompact(): boolean {
  try { return window.localStorage.getItem(COMPACT_KEY) === '1'; } catch { return false; }
}
function storeCompact(value: boolean) {
  try { window.localStorage.setItem(COMPACT_KEY, value ? '1' : '0'); } catch { /* The page keeps its own choice. */ }
}

export type FocusAct = 'done' | 'drop' | 'tomorrow';
type SendBody = Pick<FocusStepUpdate, 'action' | 'slot'>;

/** `hideEmpty` (#275): Today shows its project and Learning cards in this place, so the empty line steps aside. */
export function FocusBand({ hideEmpty = false }: { hideEmpty?: boolean } = {}) {
  const { t, locale } = useI18n();
  const { notify } = useUi();
  const resource = useResource('focus', (_, signal) => api.focus(signal));
  const [now, setNow] = useState(() => Date.now());
  const [projects, setProjects] = useState<FocusProject[] | null>(() => resource.data ? resource.data.projects.map(rawProject) : null);
  const [compact, setCompact] = useState(readCompact);
  const [expanded, setExpanded] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const revision = useRef<string | null>(resource.data?.revision ?? null);
  const pending = useRef(0);
  const failed = useRef(false);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  useVisibleInterval(resource.refresh, 60_000);
  // A slot that ends while the page is open turns Missed without a reload.
  useVisibleInterval(() => setNow(Date.now()), 30_000);
  // His own clicks stay on screen while they are saved; the next complete read replaces them.
  useEffect(() => {
    if (!resource.data || pending.current > 0) return;
    setProjects(resource.data.projects.map(rawProject));
    revision.current = resource.data.revision;
    setNow(Date.now());
  }, [resource.data]);
  const views = useMemo(() => projects ? viewProjects(projects, now) : [], [projects, now]);

  const change = useCallback((projectId: string, stepId: string, patch: Partial<FocusStep>) => setProjects(list => list?.map(project => project.id !== projectId ? project
    : { ...project, steps: project.steps.map(step => step.id === stepId ? { ...step, ...patch } : step) }) ?? list), []);

  const send = useCallback((projectId: string, stepId: string, body: SendBody) => {
    pending.current += 1;
    const run = chain.current.then(async () => {
      const receipt = await api.focusStep(stepId, { projectId, expectedRevision: revision.current ?? '', ...body } as FocusStepUpdate);
      revision.current = receipt.revision;
      change(projectId, stepId, { state: receipt.state, slot: receipt.slot, doneAt: receipt.doneAt });
    });
    chain.current = run.catch(() => undefined);
    run.catch((error: unknown) => {
      if (failed.current) return;
      failed.current = true;
      const code = error instanceof ApiFailure ? error.code : '';
      notify({ tone: 'danger', title: (m: Messages) => code === 'OBSERVER_READ_ONLY' ? m.focus.toast.readOnly : code === 'FOCUS_CONFLICT' ? m.focus.toast.conflict : m.focus.toast.failed });
    }).finally(() => {
      pending.current -= 1;
      if (pending.current === 0) { failed.current = false; resource.reload(); }
    });
  }, [change, notify, resource]);

  const act = useCallback((project: FocusProjectView, step: FocusStepView, what: FocusAct) => {
    const before = { state: step.state, slot: step.slot, doneAt: step.doneAt };
    let moved: FocusSlot | null = null;
    if (what === 'done') { change(project.id, step.id, { state: 'done', doneAt: new Date().toISOString() }); send(project.id, step.id, { action: 'done' }); }
    else if (what === 'drop') { change(project.id, step.id, { state: 'dropped' }); send(project.id, step.id, { action: 'drop' }); }
    else if (step.slot) { moved = slotTomorrow(step.slot, new Date()); change(project.id, step.id, { slot: moved }); send(project.id, step.id, { action: 'reschedule-tomorrow' }); }
    else return;
    const undo = () => {
      change(project.id, step.id, before);
      send(project.id, step.id, what === 'tomorrow' && before.slot ? { action: 'set-slot', slot: before.slot } : { action: 'reopen' });
    };
    const target = moved;
    notify({
      tone: 'success',
      title: (m: Messages) => what === 'done' ? m.focus.toast.done : what === 'drop' ? m.focus.toast.dropped : m.focus.toast.moved(slotWords(target, Date.now(), locale, m)),
      action: { label: (m: Messages) => m.focus.toast.undo, run: undo },
    });
  }, [change, send, notify, locale]);

  const toggleCompact = useCallback((value: boolean) => { setCompact(value); storeCompact(value); }, []);
  const snapshot = resource.data;
  if (!snapshot && !projects) return null;
  if (snapshot?.warning === 'PROJECTS_MISSING') return null;
  if (snapshot?.warning === 'PROJECTS_UNREADABLE') return <p className="focus-scope focus-warning" role="status" title={t.focus.unreadableTitle(snapshot.warningDetail ?? '')}>{t.focus.unreadable}</p>;
  return <>
    <FocusBandView projects={views} now={now} compact={compact} expanded={expanded} canAct={!!revision.current} hideEmpty={hideEmpty}
      onAct={act} onExpand={() => setExpanded(value => !value)} onCompact={toggleCompact} onHistory={() => setHistoryOpen(true)} />
    <FocusHistory open={historyOpen} onClose={() => setHistoryOpen(false)} projects={views} />
  </>;
}

interface ViewProps {
  projects: FocusProjectView[]; now: number; compact: boolean; expanded: boolean; canAct: boolean;
  onAct: (project: FocusProjectView, step: FocusStepView, what: FocusAct) => void;
  onExpand: () => void; onCompact: (value: boolean) => void; onHistory: () => void;
  hideEmpty?: boolean;
}

/** Whether private words show now: his one Board choice, never for an observer (lib/privacy). */
function usePrivateFocus(projects: FocusProjectView[]) {
  const { reveal, found } = usePrivacy();
  const any = projects.some(project => project.private || project.steps.some(step => step.private));
  useEffect(() => { if (any) found(); }, [any, found]);
  return (flag: boolean) => flag && !reveal;
}

const ownerName = (owner: string) => owner.charAt(0).toUpperCase() + owner.slice(1);

function stateWord(step: FocusStepView, next: FocusProjectView['nextStep'], m: Messages): string {
  if (next?.id === step.id && !next.late) return m.focus.next;
  if (step.state === 'done') return m.focus.state.done;
  if (step.state === 'dropped') return m.focus.state.dropped;
  if (step.missed) return m.focus.state.missed;
  return step.mine ? m.focus.state.todo : m.focus.state.open;
}

/** The band as the page draws it, from props only (tests render it without a server). */
export function FocusBandView({ projects, now, compact, expanded, canAct, onAct, onExpand, onCompact, onHistory, hideEmpty }: ViewProps) {
  const { t, locale } = useI18n();
  const f = t.focus;
  const hidden = usePrivateFocus(projects);
  const current = projects.filter(project => project.current);
  if (!current.length && hideEmpty) return null;
  if (!current.length) return <section className="focus-scope focus-empty" aria-label={f.label}>
    <p>{f.empty}</p>
    {projects.length > 0 && <button type="button" className="focus-link" onClick={onHistory}>{f.history}</button>}
  </section>;
  const [project, ...others] = current;
  const masked = hidden(project.private);
  const title = masked ? f.privateProject : project.title;
  const stepTitle = (step: FocusStepView) => hidden(step.private) ? f.privateStep : step.title;
  const next = project.nextStep ? project.steps.find(step => step.id === project.nextStep!.id) ?? null : null;
  const late = !!project.nextStep?.late;
  const c = project.counts;
  const slot = next ? slotWords(next.slot, now, locale, t) : '';

  if (compact) return <section className="focus-scope focus-line" aria-label={f.label} data-focus-project={project.id}>
    <span className="focus-line__label">{f.current[project.horizon]}</span>
    <span className="focus-line__title">{masked ? title : shortTitle(title)}</span>
    <span className="focus-line__space" />
    <span className="focus-line__next">{next ? (late ? f.missedLine : f.nextLine)(stepTitle(next), slot) : f.noNext}</span>
    {next && <button type="button" className="focus-btn focus-btn--primary" disabled={!canAct} onClick={() => onAct(project, next, 'done')}>{f.done}</button>}
    <button type="button" className="focus-link" title={f.fullTitle} onClick={() => onCompact(false)}>{f.full}</button>
  </section>;

  const done = f.doneOf(c.done, c.total), missed = f.missedCount(c.missed);
  const until = next && !late ? untilWords(next.slot, now, t) : '';
  return <>
    <section className="focus-scope focus-band" aria-labelledby="focus-band-title" data-focus-project={project.id}>
      <div className="focus-band__top">
        <span className="focus-band__when">{periodWords(project, locale, t)}</span>
        <span className="focus-band__space" />
        <button type="button" className="focus-link" onClick={onHistory}>{f.history}</button>
        <button type="button" className="focus-link" aria-expanded={expanded} aria-controls="focus-band-steps" onClick={onExpand}>{expanded ? f.hideSteps : f.allSteps(c.total)}</button>
        <button type="button" className="focus-link" title={f.compactTitle} onClick={() => onCompact(true)}>{f.compact}</button>
      </div>
      <h2 id="focus-band-title" className={`focus-band__title${masked ? ' is-private' : ''}`}>{title}</h2>
      {!masked && (project.tags.length > 0 || project.why) && <p className="focus-band__meta">
        {project.tags.length > 0 && <span className="focus-band__tags">{project.tags.join(' · ')}</span>}
        {project.tags.length > 0 && project.why && ' · '}{project.why}
      </p>}
      <div className="focus-band__track" role="img" aria-label={f.progressLabel(c.done, c.total, c.missed, c.agent)}>
        {project.steps.map(step => <span key={step.id} title={`${stepTitle(step)} · ${stateWord(step, project.nextStep, t)}`} className={`focus-seg${
          step.state === 'done' ? ' is-done' : step.state === 'dropped' ? ' is-dropped' : step.missed ? ' is-missed' : next?.id === step.id ? ' is-next' : !step.mine ? ' is-agent' : ''}`} />)}
      </div>
      <p className="focus-band__words">
        <span><b>{done.count}</b>{done.rest}</span>
        {c.missed > 0 && <span><b>{missed.count}</b>{missed.rest}</span>}
        <span>{f.withAgent(c.agent)}</span>
      </p>
      {next ? <div key={next.id} className={`focus-band__next${late ? ' is-late' : ''}`} data-step-id={next.id}>
        <span className="focus-band__label">{late ? f.missedWas(slot) : f.nextForYou}</span>
        <div className="focus-band__what-wrap">
          <p className={`focus-band__what${hidden(next.private) ? ' is-private' : ''}`}>{stepTitle(next)}</p>
          <p className={`focus-band__slot${late ? ' is-late' : ''}`}>{late ? f.missedHint : next.slot ? [slot, until].filter(Boolean).join(' · ') : f.noSlot}</p>
        </div>
        <div className="focus-band__act">
          {late ? <>
            <button type="button" className="focus-btn" title={f.tomorrowTitle} disabled={!canAct} onClick={() => onAct(project, next, 'tomorrow')}>{f.tomorrowButton}</button>
            <button type="button" className="focus-btn" disabled={!canAct} onClick={() => onAct(project, next, 'drop')}>{f.drop}</button>
          </> : next.slot && <button type="button" className="focus-btn" title={f.laterTitle} disabled={!canAct} onClick={() => onAct(project, next, 'tomorrow')}>{f.later}</button>}
          <button type="button" className="focus-btn focus-btn--primary" disabled={!canAct} onClick={() => onAct(project, next, 'done')}>{f.done}</button>
        </div>
      </div> : <div className="focus-band__next is-empty">
        <span className="focus-band__label">{f.nextForYou}</span>
        <p className="focus-band__what">{f.nothingLeft}{c.open + c.missed > 0 ? ` ${f.agentsHaveRest}` : ''}</p>
      </div>}
      {expanded && <ol id="focus-band-steps" className="focus-band__steps" aria-label={f.stepsLabel}>
        {project.steps.map(step => <li key={step.id} data-step-id={step.id} className={`focus-step${step.state === 'done' ? ' is-done' : ''}${step.state === 'dropped' ? ' is-dropped' : ''}${step.missed ? ' is-missed' : ''}${next?.id === step.id ? ' is-next' : ''}`}>
          <span className="focus-step__time">{step.slot ? `${dayWord(step.slot.start, now, locale, t)} ${clock(step.slot.start, locale)}` : ''}</span>
          <span className={`focus-step__title${hidden(step.private) ? ' is-private' : ''}`}>{stepTitle(step)}</span>
          <span className="focus-step__who">{step.mine ? f.you : ownerName(step.owner)}</span>
          <span className="focus-step__state">{stateWord(step, project.nextStep, t)}</span>
        </li>)}
      </ol>}
    </section>
    {others.length > 0 && <div className="focus-scope focus-also">
      {others.map(other => <FocusAlsoRow key={other.id} project={other} now={now} hidden={hidden} />)}
    </div>}
  </>;
}

function FocusAlsoRow({ project, now, hidden }: { project: FocusProjectView; now: number; hidden: (flag: boolean) => boolean }) {
  const { t, locale } = useI18n();
  const f = t.focus;
  const next = project.nextStep ? project.steps.find(step => step.id === project.nextStep!.id) ?? null : null;
  const title = hidden(project.private) ? f.privateProject : project.title;
  const stepTitle = next ? (hidden(next.private) ? f.privateStep : next.title) : '';
  return <div className="focus-also__row" data-focus-project={project.id}>
    <span className="focus-also__title">{title}</span>
    <span className="focus-also__next">{next ? (project.nextStep!.late ? f.missedLine : f.nextLine)(stepTitle, slotWords(next.slot, now, locale, t)) : f.noNext}</span>
    <span className="focus-also__count">{f.doneCount(project.counts.done, project.counts.total)}</span>
  </div>;
}

/** Past and current periods with what got done: the Sunday review counts from here. */
export function FocusHistory({ open, onClose, projects }: { open: boolean; onClose: () => void; projects: FocusProjectView[] }) {
  const { t, locale } = useI18n();
  const f = t.focus;
  const hidden = usePrivateFocus(projects);
  const rows = [...projects].sort((a, b) => b.start.localeCompare(a.start) || b.end.localeCompare(a.end));
  return <Dialog open={open} onClose={onClose} title={f.historyTitle} bare className="focus-scope focus-history">
    <header className="focus-history__head">
      <span>{f.historyTitle}</span>
      <button type="button" className="focus-icon-btn" onClick={onClose} aria-label={t.common.close} data-autofocus><X size={17} /></button>
    </header>
    <div className="focus-history__body">
      <h2>{f.historyHeading}</h2>
      <ol className="focus-history__list">
        {rows.map(project => { const masked = hidden(project.private), c = project.counts; return <li key={project.id} className="focus-history__row" data-focus-project={project.id}>
          <span className="focus-history__period">{periodWords(project, locale, t)}</span>
          <div>
            <span className="focus-history__title">{masked ? f.privateProject : project.title}{!masked && project.tags.length > 0 && <span className="focus-history__tags"> · {project.tags.join(' · ')}</span>}</span>
            <span className="focus-history__counts">{f.historyCounts(c.done, c.missed, c.dropped, c.open)}</span>
          </div>
        </li>; })}
      </ol>
      {!projects.some(project => !project.current) && <p className="focus-history__empty">{f.historyEmpty}</p>}
    </div>
  </Dialog>;
}

