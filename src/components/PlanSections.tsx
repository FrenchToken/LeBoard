import { useEffect, useState, type ReactNode } from 'react';
import { Check, ExternalLink, File as FileIcon, FileText, GraduationCap, Link2, Pencil, Plus, X } from 'lucide-react';
import type { PlanGoal, PlanMilestone, PlanNow, PlanPatch, PlanProjectGoal, PlanResource, PlanView, RowProject, SinceEntry } from '../../shared/project-plan';
import { LEARNING_PLAN } from '../../shared/project-plan';
import { api, ApiFailure } from '../api';
import { useI18n } from '../i18n';
import { useResource, useVisibleInterval } from '../lib/hooks';
import { projectHomePath } from '../lib/projectHome';
import { courseHref, daysLeft, isBoardPath, resourceHref, trainHref, trainRows, usedInFor } from '../lib/planPage';
import { Timeline, useDayWords, useToday } from './Timeline';
import { usePrivacy } from '../lib/privacy';
import { NoteText } from './NoteText';
import { projectName } from '../lib/privateName';
import { isObserver } from '../lib/uiTelemetry';
import { requestId } from '../lib/uuid';
import { Link, navigate, paths } from '../router';
import { useUi } from '../state/ui';
import '../styles/plan-page.css';

/*
 * #275 (layout A, approved 16 Nov): the six sections every project page and the Learning page share, in one column:
 * Goal of the week → NOW → Waiting for you → Since yesterday → Plan → Resources. Agents write them with
 * `board_project plan`; he edits Goal, NOW and Plan in place. NOW's Start makes one To-dos row in progress.
 */

export { useToday } from './Timeline';

/** The page's view, with the last saved answer shown at once (a save returns the new view). */
export function usePlanView(ref: string) {
  const resource = useResource(`plan:${ref}`, (_, signal) => api.plan(ref, signal));
  useVisibleInterval(resource.refresh, 30_000);
  const [saved, setSaved] = useState<PlanView | null>(null);
  useEffect(() => setSaved(null), [resource.data]);
  return { view: saved ?? resource.data, error: resource.error, reload: resource.reload, show: setSaved };
}

export interface SectionProps {
  view: PlanView;
  /** The address of this page's record: a project id, or `@learning`. */
  planRef: string;
  onSaved: (view: PlanView) => void;
  onReload: () => void;
}

/** One save path: the revision read; a stale page reloads and says so. #458: the project brief saves through it too. */
export function useSave({ view, planRef, onSaved, onReload }: SectionProps) {
  const P = useI18n().t.planPage;
  const { notify } = useUi();
  return async (patch: Omit<PlanPatch, 'expectedRevision'>) => {
    try {
      onSaved(await api.editPlan(planRef, { ...patch, expectedRevision: view.plan.revision }));
      return true;
    } catch (error) {
      onReload();
      notify({ tone: 'danger', title: error instanceof ApiFailure && error.code === 'PLAN_STALE' ? P.stale : P.writeFailed });
      return false;
    }
  };
}

function Section({ id, title, extra, children, onEdit, editLabel }: { id: string; title: string; extra?: ReactNode; children: ReactNode; onEdit?: () => void; editLabel?: string }) {
  return (
    <section className="pl-sec" data-plan-section={id} aria-labelledby={`pl-${id}`}>
      <h2 className="pl-sec__h" id={`pl-${id}`}>
        {title}{extra}
        {onEdit && <button type="button" className="pl-edit" onClick={onEdit} aria-label={editLabel} title={editLabel}><Pencil size={15} aria-hidden="true" /></button>}
      </h2>
      {children}
    </section>
  );
}

/* ───────────── 0. Project goal (#450) ───────────── */

/**
 * #450: « But du projet », what exists when the project is over, above the goal of the week. Agents write it with
 * `board_project plan` (`projectGoal`); he edits it in place.
 */
export function ProjectGoalSection(props: SectionProps) {
  const { view } = props;
  const P = useI18n().t.planPage;
  const observer = isObserver();
  const save = useSave(props);
  const day = useDayWords();
  const today = useToday();
  const [editing, setEditing] = useState(false);
  const goal = view.plan.projectGoal ?? null;
  return (
    <Section id="project-goal" title={P.projectGoal} extra={<span className="pl-sub">{P.projectGoalSub}</span>}
      onEdit={!observer && !editing ? () => setEditing(true) : undefined} editLabel={`${P.edit}: ${P.projectGoal}`}>
      {editing ? <ProjectGoalEditor goal={goal} onCancel={() => setEditing(false)} onSave={async next => { if (await save({ projectGoal: next })) setEditing(false); }} />
        : !goal ? <p className="pl-none">{P.noProjectGoal} {!observer && <button type="button" className="pl-link" onClick={() => setEditing(true)}>{P.setProjectGoal}</button>}</p>
          : <>
            <p className="pl-goal pl-goal--project" data-project-goal="">{goal.text}</p>
            {(goal.due || goal.source) && <dl className="pl-kv">
              {goal.due && <><dt>{P.projectEnd}</dt><dd>{day(goal.due)} · {P.daysLeft(daysLeft(goal.due, today))}</dd></>}
              {goal.source && <><dt>{P.setBy}</dt><dd>{goal.source}</dd></>}
            </dl>}
          </>}
    </Section>
  );
}

export function ProjectGoalEditor({ goal, onSave, onCancel }: { goal: PlanProjectGoal | null; onSave: (goal: PlanProjectGoal) => void; onCancel: () => void }) {
  const P = useI18n().t.planPage;
  const [text, setText] = useState(goal?.text ?? '');
  const [due, setDue] = useState(goal?.due ?? '');
  const valid = text.trim() && (!due || /^\d{4}-\d{2}-\d{2}$/.test(due));
  return (
    <form className="pl-form" onSubmit={event => { event.preventDefault(); if (valid) onSave({ ...(goal ?? {}), text: text.trim(), due: due || null, source: goal?.source || P.you }); }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onCancel(); } }}>
      <label>{P.projectGoalText}<textarea autoFocus rows={2} maxLength={600} value={text} onChange={event => setText(event.target.value)} /></label>
      <label className="pl-form__short">{P.projectEnd}<input value={due} placeholder="2026-12-20" maxLength={10} onChange={event => setDue(event.target.value.trim())} /></label>
      <FormButtons valid={!!valid} onCancel={onCancel} />
    </form>
  );
}

/* ───────────── 1. Goal of the week ───────────── */

export function GoalSection(props: SectionProps & { learning?: boolean; compact?: boolean }) {
  const { view, learning } = props;
  const { t } = useI18n(), P = t.planPage;
  const observer = isObserver();
  const save = useSave(props);
  const day = useDayWords();
  const today = useToday();
  const [editing, setEditing] = useState(false);
  const goal = view.plan.goal;
  return (
    <Section id="goal" title={P.goal} extra={goal?.source && learning ? <span className="pl-from">{P.from(goal.source)}</span> : null}
      onEdit={!observer && !editing ? () => setEditing(true) : undefined} editLabel={`${P.edit}: ${P.goal}`}>
      {editing ? <GoalEditor goal={goal} onCancel={() => setEditing(false)} onSave={async next => { if (await save({ goal: next })) setEditing(false); }} />
        : !goal ? <p className="pl-none">{P.noGoal} {!observer && <button type="button" className="pl-link" onClick={() => setEditing(true)}>{P.setGoal}</button>}</p>
          : <>
            <p className={`pl-goal${props.compact ? ' pl-goal--compact' : ''}`}>{goal.text}</p>
            <dl className="pl-kv">
              {goal.proof && <><dt>{P.proof}</dt><dd>{goal.proof}</dd></>}
              {goal.due && <><dt>{P.due}</dt><dd>{day(goal.due)} · {P.daysLeft(daysLeft(goal.due, today))}</dd></>}
              {goal.progress && <><dt>{P.progress}</dt><dd className="pl-progress">
                <span className="pl-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, (goal.progress.done / goal.progress.total) * 100)}%` }} /></span>
                {P.progressOf(goal.progress.done, goal.progress.total, goal.progress.label)}</dd></>}
              {view.tree && <><dt>{P.tasks}</dt><dd className="pl-progress" data-plan-tree="">
                <span className="pl-bar" aria-hidden="true"><i style={{ width: `${view.tree.total ? Math.min(100, (view.tree.done / view.tree.total) * 100) : 0}%` }} /></span>
                {P.treeProgress(view.tree.done, view.tree.total)}<span className="pl-tree-from">{P.treeFrom(view.tree.subTotal, view.tree.projects)}</span></dd></>}
              {goal.skill && <><dt>{P.skill}</dt><dd>{goal.skill}</dd></>}
              {view.plan.trains.length > 0 && <><dt>{P.trains}</dt><dd><Trains view={view} /></dd></>}
            </dl>
          </>}
    </Section>
  );
}

function Trains({ view }: { view: PlanView }) {
  return (
    <ul className="pl-trains">
      {trainRows(view.plan.trains).map(row => (
        <li key={row.via}>
          <span>{row.via}</span><span className="pl-arrow" aria-hidden="true">→</span>
          {row.targets.map((train, i) => {
            const target = trainHref(train);
            return <span key={`${train.kind}:${train.ref}`}>{i > 0 && ' · '}
              {target.external ? <a className="pl-a" href={target.href} target="_blank" rel="noreferrer" data-train={train.ref}>{train.label}</a>
                : <Link className="pl-a" to={target.href} data-train={train.ref}>{train.label}</Link>}</span>;
          })}
        </li>
      ))}
    </ul>
  );
}

function GoalEditor({ goal, onSave, onCancel }: { goal: PlanGoal | null; onSave: (goal: PlanGoal) => void; onCancel: () => void }) {
  const P = useI18n().t.planPage;
  const [text, setText] = useState(goal?.text ?? '');
  const [proof, setProof] = useState(goal?.proof ?? '');
  const [due, setDue] = useState(goal?.due ?? '');
  const valid = text.trim() && (!due || /^\d{4}-\d{2}-\d{2}$/.test(due));
  return (
    <form className="pl-form" onSubmit={event => { event.preventDefault(); if (valid) onSave({ ...(goal ?? { source: P.you }), text: text.trim(), proof: proof.trim(), due: due || null, source: goal?.source || P.you }); }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onCancel(); } }}>
      <label>{P.goalText}<textarea autoFocus rows={2} maxLength={600} value={text} onChange={event => setText(event.target.value)} /></label>
      <label>{P.goalProof}<textarea rows={2} maxLength={600} value={proof} onChange={event => setProof(event.target.value)} /></label>
      <label className="pl-form__short">{P.goalDue}<input value={due} placeholder="2026-11-20" maxLength={10} onChange={event => setDue(event.target.value.trim())} /></label>
      <FormButtons valid={!!valid} onCancel={onCancel} />
    </form>
  );
}

function FormButtons({ valid, onCancel }: { valid: boolean; onCancel: () => void }) {
  const P = useI18n().t.planPage;
  return <div className="pl-form__acts"><button type="button" className="pl-btn pl-btn--quiet" onClick={onCancel}>{P.cancel}</button>
    <button type="submit" className="pl-btn pl-btn--primary" disabled={!valid}>{P.save}</button></div>;
}

/* ───────────── 2. NOW ───────────── */

export function NowSection(props: SectionProps & { learning?: boolean }) {
  const { view, planRef, learning } = props;
  const P = useI18n().t.planPage;
  const observer = isObserver();
  const save = useSave(props);
  const [editing, setEditing] = useState(false);
  const now = view.now;
  const shared = !!view.plan.now?.sameAs;
  return (
    <Section id="now" title={P.now} extra={<span className="pl-sub">{P.nowSub}</span>}
      onEdit={!observer && !editing && !shared ? () => setEditing(true) : undefined} editLabel={`${P.edit}: ${P.now}`}>
      {editing ? <NowEditor now={view.plan.now} onCancel={() => setEditing(false)} onSave={async next => { if (await save({ now: next })) setEditing(false); }} />
        : !now ? <p className="pl-none">{P.noNow} {!observer && <button type="button" className="pl-link" onClick={() => setEditing(true)}>{P.setNow}</button>}</p>
          : <>
            <NowCard view={view} planRef={planRef} onSaved={props.onSaved} onReload={props.onReload} learning={learning} />
            {now.then && now.then.length > 0 && <ul className="pl-then">{now.then.map(item => <li key={`${item.when}:${item.text}`}><b>{item.when}</b><span>{item.text}</span></li>)}</ul>}
          </>}
    </Section>
  );
}

/** The NOW block with Start; Today's cards use it too. */
export function NowCard({ view, planRef, onSaved, onReload, learning, compact }: SectionProps & { learning?: boolean; compact?: boolean }) {
  const P = useI18n().t.planPage;
  const { notify } = useUi();
  const observer = isObserver();
  const [busy, setBusy] = useState(false);
  const now = view.now;
  if (!now) return null;
  async function start() {
    if (busy || observer) return;
    setBusy(true);
    try {
      const receipt = await api.startPlanNow(planRef, requestId());
      onSaved(receipt.view);
      if (receipt.link) {
        if (isBoardPath(receipt.link)) navigate(receipt.link);
        else window.open(receipt.link, '_blank', 'noopener');
      }
    } catch { onReload(); notify({ tone: 'danger', title: P.writeFailed }); }
    finally { setBusy(false); }
  }
  async function done() {
    if (busy || observer) return;
    setBusy(true);
    try { onSaved(await api.finishPlanNow(planRef)); }
    catch { onReload(); notify({ tone: 'danger', title: P.writeFailed }); }
    finally { setBusy(false); }
  }
  const who = now.who === 'You' ? P.you : now.who;
  const actions = <NowActions now={now} busy={busy} observer={observer} onStart={() => void start()} onDone={() => void done()} />;
  return (
    <div className={`pl-now${compact ? ' pl-now--compact' : ''}`} data-task-state={now.taskState ?? 'none'}>
      <div className="pl-now__what">
        {compact && <span className="pl-now__kicker">{view.plan.now?.sameAs && learning ? P.card.sameStep : `${P.now} · ${who}${now.minutes ? ` · ${P.minutes(now.minutes)}` : ''}`}</span>}
        <span className="pl-now__act">{now.text}</span>
        {!compact && <span className="pl-now__meta">
          {who}{now.minutes ? ` · ${P.minutes(now.minutes)}` : ''}{now.note ? <>{' · '}<NoteText text={now.note} /></> : ''}
          {learning && now.sharedWith && <> · <span className="pl-used">{P.usedIn} <Link className="pl-a" to={projectHomePath({ slug: now.sharedWith.slug, id: now.sharedWith.owner })}>{projectName(now.sharedWith.title, true)}</Link> {P.sameStep}</span></>}
        </span>}
      </div>
      {actions}
    </div>
  );
}

/** NOW's Start, then Done, then its done state: on the NOW block and (#458) on the project brief's « Maintenant » line. */
export function NowActions({ now, busy, observer, onStart, onDone }: { now: NonNullable<PlanView['now']>; busy: boolean; observer: boolean; onStart: () => void; onDone: () => void }) {
  const P = useI18n().t.planPage;
  return (
    <div className="pl-now__acts">
      {now.taskState === 'in-progress' && <span className="pl-state">{P.inProgress}</span>}
      {now.taskState === 'done' ? <span className="pl-state pl-state--done"><Check size={14} aria-hidden="true" />{P.doneState}</span>
        : now.taskState === 'in-progress' ? <button type="button" className="pl-btn" onClick={onDone} disabled={busy || observer}>{P.markDone}</button>
          : <button type="button" className="pl-btn pl-btn--primary pl-start" onClick={onStart} disabled={busy || observer}>{P.start}</button>}
    </div>
  );
}

/** #458: NOW's Start and Done with their writes, for the project brief. */
export function useNowRun({ planRef, onSaved, onReload }: Pick<SectionProps, 'planRef' | 'onSaved' | 'onReload'>) {
  const P = useI18n().t.planPage;
  const { notify } = useUi();
  const [busy, setBusy] = useState(false);
  const observer = isObserver();
  async function start() {
    if (busy || observer) return;
    setBusy(true);
    try {
      const receipt = await api.startPlanNow(planRef, requestId());
      onSaved(receipt.view);
      if (receipt.link) {
        if (isBoardPath(receipt.link)) navigate(receipt.link);
        else window.open(receipt.link, '_blank', 'noopener');
      }
    } catch { onReload(); notify({ tone: 'danger', title: P.writeFailed }); }
    finally { setBusy(false); }
  }
  async function done() {
    if (busy || observer) return;
    setBusy(true);
    try { onSaved(await api.finishPlanNow(planRef)); }
    catch { onReload(); notify({ tone: 'danger', title: P.writeFailed }); }
    finally { setBusy(false); }
  }
  return { busy, observer, start, done };
}

export function NowEditor({ now, onSave, onCancel }: { now: PlanNow | null; onSave: (now: PlanNow) => void; onCancel: () => void }) {
  const P = useI18n().t.planPage;
  const [text, setText] = useState(now?.text ?? '');
  const [who, setWho] = useState(now?.who ?? 'You');
  const [minutes, setMinutes] = useState(now?.minutes ? String(now.minutes) : '');
  const valid = text.trim() && who.trim() && (!minutes || /^\d{1,3}$/.test(minutes));
  return (
    <form className="pl-form" onSubmit={event => { event.preventDefault(); if (valid) onSave({ ...(now ?? {}), text: text.trim(), who: who.trim(), minutes: minutes ? Number(minutes) : null }); }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onCancel(); } }}>
      <label>{P.nowText}<textarea autoFocus rows={2} maxLength={600} value={text} onChange={event => setText(event.target.value)} /></label>
      <div className="pl-form__row">
        <label>{P.nowWho}<input value={who} maxLength={80} onChange={event => setWho(event.target.value)} /></label>
        <label className="pl-form__short">{P.nowMinutes}<input value={minutes} inputMode="numeric" maxLength={3} onChange={event => setMinutes(event.target.value.trim())} /></label>
      </div>
      <FormButtons valid={!!valid} onCancel={onCancel} />
    </form>
  );
}

/* ───────────── 3. Waiting for you ───────────── */

export function WaitingSection({ view }: { view: PlanView }) {
  const P = useI18n().t.planPage;
  const { reveal } = usePrivacy();
  return (
    <Section id="waiting" title={P.waiting} extra={view.waiting.length ? <span className="pl-chip pl-chip--need">{P.needsYou(view.waiting.length)}</span> : null}>
      {!view.waiting.length ? <p className="pl-none">{P.noWaiting}</p> : (
        <div className="pl-wait">
          {view.waiting.map(card => {
            const masked = card.private && !reveal;
            return (
              <div key={card.id} className="pl-wait__row" data-card-id={card.id}>
                <div className="pl-wait__q">{card.project && <SubTag project={card.project} />}{masked ? P.privateCard : card.title}</div>
                {!masked && card.context && <div className="pl-wait__c">{card.context}</div>}
                <div className="pl-wait__b">
                  {(masked || !card.options.length ? [{ id: '', label: P.openCard }] : card.options).map(option => (
                    <Link key={option.id || 'open'} className="pl-btn pl-wait__btn" to={paths.inbox(card.id)} data-option={option.id || undefined}>{option.label}</Link>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}

/* ───────────── 4. Since yesterday ───────────── */

export function SinceSection({ view, extra }: { view: PlanView; extra?: ReactNode }) {
  const P = useI18n().t.planPage;
  const rows: SinceEntry[] = view.since.some(row => row.mine) ? view.since
    : [...view.since, { id: 'you-none', at: '', who: P.you, mine: true, text: P.noMine, result: null, link: null }];
  return (
    <Section id="since" title={P.since}>
      <div className="pl-since">
        {rows.map(row => (
          <div key={row.id} className={`pl-since__row${row.id === 'you-none' ? ' is-none' : ''}`}>
            <span className="pl-since__who">{row.mine ? P.you : row.who}</span>
            {/* #349: the result sits beside the title when it fits, and wraps under it when it does not. */}
            <span className="pl-since__main">
              <span className="pl-since__what">{row.project && <SubTag project={row.project} />}{row.link ? <Link className="pl-a" to={row.link}>{row.text}</Link> : row.text}</span>
              {row.result && <span className="pl-chip pl-since__res">{row.result}</span>}
            </span>
          </div>
        ))}
        {!view.since.some(row => !row.mine) && <p className="pl-none">{P.noAgents}</p>}
      </div>
      {extra}
    </Section>
  );
}

/** #339: the sub-project a parent page's row comes from. A click opens the sub-project. */
export function SubTag({ project }: { project: RowProject }) {
  const P = useI18n().t.planPage;
  const name = projectName(project.title, true);
  return <Link className="pl-subtag" to={projectHomePath(project)} data-sub-project={project.slug} title={P.subFrom(name)}>{name}</Link>;
}

/* ───────────── 5. Plan ───────────── */

export function PlanSection(props: SectionProps & { learning?: boolean; children?: ReactNode }) {
  const { view, learning } = props;
  const { t } = useI18n(), P = t.planPage;
  const observer = isObserver();
  const save = useSave(props);
  const [editing, setEditing] = useState(false);
  const milestones = view.plan.milestones;
  return (
    <Section id="plan" title={P.plan} onEdit={!observer && !editing ? () => setEditing(true) : undefined} editLabel={`${P.edit}: ${P.plan}`}>
      {learning && milestones.length > 0 && <h3 className="pl-subh">{P.thisWeek}</h3>}
      {editing ? <PlanEditor milestones={milestones} onCancel={() => setEditing(false)} onSave={async next => { if (await save({ milestones: next })) setEditing(false); }} />
        : !milestones.length ? <p className="pl-none">{P.noPlan} {!observer && <button type="button" className="pl-link" onClick={() => setEditing(true)}>{P.addMilestone}</button>}</p>
          : <Timeline items={milestones} label={P.timeline.label} />}
      {view.plan.courses.length > 0 && <>
        <h3 className="pl-subh">{P.courses}</h3>
        <ul className="pl-courses">
          {view.plan.courses.map(course => {
            const target = courseHref(course);
            const used = usedInFor(view.usedIn, 'course', course.ref ?? '');
            return (
              <li key={course.id} data-course={course.id}>
                <span className="pl-courses__code">{target ? target.external ? <a className="pl-a" href={target.href} target="_blank" rel="noreferrer">{course.code}</a> : <Link className="pl-a" to={target.href}>{course.code}</Link> : course.code}</span>
                <span className="pl-courses__title">{course.title}{used.length > 0 && <UsedInLine projects={used} />}</span>
                <span className="pl-chip">{course.state}</span>
              </li>
            );
          })}
        </ul>
      </>}
      {props.children}
    </Section>
  );
}

export function UsedInLine({ projects, bare }: { projects: PlanView['usedIn'][number]['projects']; bare?: boolean }) {
  const P = useI18n().t.planPage;
  const { reveal } = usePrivacy();
  const shown = projects.filter(project => reveal || !project.private);
  if (!shown.length) return null;
  return <span className="pl-used" data-used-in="">{bare ? '' : ' · '}{P.usedIn}{' '}
    {shown.map((project, i) => <span key={project.id}>{i > 0 && ', '}<Link className="pl-a" to={projectHomePath(project)}>{projectName(project.title, true)}</Link></span>)}</span>;
}

function PlanEditor({ milestones, onSave, onCancel }: { milestones: PlanMilestone[]; onSave: (milestones: PlanMilestone[]) => void; onCancel: () => void }) {
  const P = useI18n().t.planPage;
  const [rows, setRows] = useState(() => milestones.map(m => ({ ...m, date: m.date ?? '' })));
  const valid = rows.every(row => row.text.trim() && (!row.date || /^\d{4}-\d{2}-\d{2}$/.test(row.date)));
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows(old => old.map((row, at) => (at === i ? { ...row, ...patch } : row)));
  return (
    <form className="pl-form" onSubmit={event => { event.preventDefault(); if (valid) onSave(rows.map(row => ({ ...row, text: row.text.trim(), date: row.date || null }))); }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onCancel(); } }}>
      {rows.map((row, i) => (
        <div key={row.id} className="pl-form__row pl-form__row--ms">
          <label className="pl-form__short">{P.milestoneDate}<input value={row.date} placeholder="2026-11-20" maxLength={10} onChange={event => set(i, { date: event.target.value.trim() })} /></label>
          <label>{P.milestoneText}<input value={row.text} maxLength={600} onChange={event => set(i, { text: event.target.value })} /></label>
          <button type="button" className="pl-btn pl-btn--icon" aria-label={`${P.remove}: ${row.text}`} onClick={() => setRows(old => old.filter((_, at) => at !== i))}><X size={16} aria-hidden="true" /></button>
        </div>
      ))}
      <button type="button" className="pl-btn pl-btn--quiet pl-form__add" onClick={() => setRows(old => [...old, { id: requestId(), date: '', text: '', state: 'planned' }])}><Plus size={15} aria-hidden="true" />{P.addMilestone}</button>
      <FormButtons valid={valid} onCancel={onCancel} />
    </form>
  );
}

/* ───────────── 6. Resources (Learning: the record's own) ───────────── */

export function RecordResources({ view, title }: { view: PlanView; title?: string }) {
  const P = useI18n().t.planPage;
  const { notify } = useUi();
  const groups: [PlanResource['kind'], string, typeof FileText][] = [['page', P.pages, FileText], ['file', P.files, FileIcon], ['course', P.courses, GraduationCap], ['url', P.links, Link2]];
  const shown = groups.filter(([kind]) => view.plan.resources.some(resource => resource.kind === kind));
  return (
    <Section id="resources" title={title ?? P.resources}>
      {!shown.length ? <p className="pl-none">—</p> : (
        <div className="pl-res">
          {shown.map(([kind, label]) => (
            <div key={kind} className="pl-res__col" data-resource-kind={kind}>
              <h3>{label}</h3>
              <ul>
                {view.plan.resources.filter(resource => resource.kind === kind).map(resource => {
                  const target = resourceHref(resource);
                  return (
                    <li key={resource.id}>
                      {target ? (target.external ? <a className="pl-a" href={target.href} target="_blank" rel="noreferrer">{resource.title}<ExternalLink size={13} aria-hidden="true" /></a>
                        : <Link className="pl-a" to={target.href}>{resource.title}</Link>)
                        : <button type="button" className="pl-a pl-a--btn" title={resource.ref} onClick={() => void navigator.clipboard?.writeText(resource.ref).then(() => notify({ tone: 'success', title: P.pathCopied }), () => {})}>{resource.title}</button>}
                      {resource.sub && <span className="pl-res__sub">{resource.sub}</span>}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

/* ───────────── The skills a project trains, on Learning ───────────── */

export function TrainedSkills({ view, skills }: { view: PlanView; skills: { id: string; label: string; level: number | null }[] }) {
  const P = useI18n().t.planPage;
  const rows = view.usedIn.filter(item => item.kind === 'skill');
  if (!rows.length) return null;
  return (
    <div className="pl-trained" aria-label={P.learning.trained}>
      <h3>{P.learning.trained}</h3>
      {rows.map(item => {
        const skill = skills.find(entry => entry.id === item.ref);
        return (
          <div key={item.ref} className="pl-trained__row" data-skill={item.ref}>
            <Link className="pl-a" to={paths.progres(item.ref)}>{item.label}</Link>
            <b>{skill?.level ?? '–'}</b>
            <UsedInLine projects={item.projects} bare />
          </div>
        );
      })}
    </div>
  );
}

/** The record's address in a URL. */
export const planRefOf = (owner: string) => (owner === LEARNING_PLAN ? LEARNING_PLAN : owner);

