import { useState } from 'react';
import { Pencil } from 'lucide-react';
import type { PlanView } from '../../shared/project-plan';
import type { ProjectHome } from '../../shared/work-projects';
import { useI18n } from '../i18n';
import { projectName } from '../lib/privateName';
import { railOf } from '../lib/projectTree';
import { Link } from '../router';
import { MiniRail, RailWords, projectHref, useHiddenProject } from './SubProjects';
import { useDayWords, useToday } from './Timeline';
import { daysLeft } from '../lib/planPage';
import { NowActions, NowEditor, ProjectGoalEditor, useNowRun, useSave } from './PlanSections';
import { isObserver } from '../lib/uiTelemetry';

/*
 * #458: every project page opens with one fixed block of three lines, before its tabs' content: But (the project's goal,
 * what exists at the end), Maintenant (its one next action and who does it), Vue d'ensemble (where it sits: inside its parent, with the
 * parent's dates and next step; or the sub-projects it holds; or alone). All from the plan (`projectGoal`, `now`) and
 * the tree. A missing part says so in one line and who to ask. The block keeps its rows while the plan loads.
 * On Accueil the band is the header: the plan below drops « But du projet » and « Maintenant », so the band carries
 * their pencils (the same editors) and NOW's Start / Done.
 */
export function ProjectBrief({ view, home, onOpen, planRef, onSaved, onReload }: {
  view: PlanView | null; home: ProjectHome; onOpen?: () => void;
  planRef: string; onSaved: (view: PlanView) => void; onReload: () => void;
}) {
  const P = useI18n().t.planPage, B = P.brief, T = P.tree;
  const observer = isObserver();
  const [editing, setEditing] = useState<'goal' | 'now' | null>(null);
  const save = useSave({ view: view as PlanView, planRef, onSaved, onReload });
  const run = useNowRun({ planRef, onSaved, onReload });
  const edit = (part: 'goal' | 'now', label: string) => view && !observer && editing === null
    ? <button type="button" className="pl-edit pb__edit" onClick={() => setEditing(part)} aria-label={`${P.edit}: ${label}`} title={`${P.edit}: ${label}`}><Pencil size={15} aria-hidden="true" /></button>
    : null;
  const day = useDayWords();
  const today = useToday();
  const goal = view?.plan.projectGoal ?? null;
  const now = view?.now ?? null;
  const loading = !view;
  const who = now ? (now.who === 'You' ? P.you : now.who) : '';
  const parent = home.parent;
  const hidden = useHiddenProject();
  // #458 round 3: a private parent is « Projet privé », linked by id: never its title, slug, goal or dates.
  const parentHidden = !!parent && hidden(parent);
  const parentPlan = parentHidden ? null : home.parentPlan ?? null;
  const parentRail = parent && parentPlan ? railOf(parentPlan, today) : null;
  const ownRail = railOf(home.timeline, today);
  const hint = (text: string) => <span className="pb__hint">{loading ? '…' : text}</span>;
  let overview;
  if (parent) {
    const next = parentRail?.next;
    overview = <>
      <span className="pb__line">{B.partOf} {parentHidden
        ? <Link className="pb__a pb__a--quiet" to={projectHref(parent, true)} onClick={() => onOpen?.()} data-brief-parent-private="">{B.privateParent}</Link>
        : <Link className="pb__a" to={projectHref(parent)} onClick={() => onOpen?.()} data-brief-parent={parent.slug}>{projectName(parent.title, true)}</Link>}
        {parentPlan?.goal && <span className="pb__q"> · {parentPlan.goal}</span>}</span>
      {!parentHidden && <span className="pb__line pb__line--rail">
        {parentRail && parentRail.total > 0 && <MiniRail rail={parentRail} label={T.rail(parentRail.done, parentRail.total)} />}
        <span className="pb__q">{next ? (next.date ? B.parentNext(day(next.date), next.text) : T.nextThen(next.text))
          : parentRail?.total ? B.parentDone : B.noDates}{parentPlan?.end ? ` · ${B.ends(day(parentPlan.end))}` : ''}</span>
      </span>}
    </>;
  } else if (home.children.length) {
    overview = <>
      <span className="pb__line">{B.holds(home.children.length)}{' '}
        {home.children.map((child, i) => <span key={child.id}>{i > 0 && ' · '}{hidden(child)
          ? <Link className="pb__a pb__a--quiet" to={projectHref(child, true)} onClick={() => onOpen?.()}>{B.privateChild}</Link>
          : <Link className="pb__a" to={projectHref(child)} onClick={() => onOpen?.()}>{projectName(child.title, true)}</Link>}</span>)}
      </span>
      <OwnRail rail={ownRail} />
    </>;
  } else {
    overview = <>
      <span className="pb__line">{B.alone}</span>
      <OwnRail rail={ownRail} />
    </>;
  }
  return (
    <section className="pb" aria-label={B.label} data-project-brief="" aria-busy={loading || undefined}>
      <div className="pb__row" data-brief="why">
        <span className="pb__k">{B.why}</span>
        {editing === 'goal' && view ? <div className="pb__v"><ProjectGoalEditor goal={goal} onCancel={() => setEditing(null)} onSave={async next => { if (await save({ projectGoal: next })) setEditing(null); }} /></div>
          : <p className="pb__v pb__v--why">{goal ? <><span data-project-goal="">{goal.text}</span>
            {goal.due && <span className="pb__q" data-goal-due=""> · {B.ends(day(goal.due))} · {P.daysLeft(daysLeft(goal.due, today))}</span>}
            {goal.source && <span className="pb__q" data-goal-source=""> · {P.setBy} {goal.source}</span>}</> : hint(B.noGoal)}</p>}
        {edit('goal', P.projectGoal)}
      </div>
      <div className="pb__row" data-brief="now">
        <span className="pb__k">{B.now}</span>
        {editing === 'now' && view ? <div className="pb__v"><NowEditor now={view.plan.now} onCancel={() => setEditing(null)} onSave={async next => { if (await save({ now: next })) setEditing(null); }} /></div>
          : <div className="pb__v pb__v--now">
            <p className="pb__nowtext">{now ? <>{now.text}<span className="pb__q"> · {who}{now.minutes ? ` · ${P.minutes(now.minutes)}` : ''}</span>
              {now.note && <span className="pb__q" data-now-note=""> · {now.note}</span>}</> : hint(B.noNow)}</p>
            {now && <NowActions now={now} busy={run.busy} observer={run.observer} onStart={() => void run.start()} onDone={() => void run.done()} />}
          </div>}
        {!view?.plan.now?.sameAs && edit('now', P.now)}
      </div>
      <div className="pb__row" data-brief="overview">
        <span className="pb__k">{B.overview}</span>
        <div className="pb__v pb__v--stack">{overview}</div>
      </div>
    </section>
  );
}

function OwnRail({ rail }: { rail: ReturnType<typeof railOf> }) {
  const P = useI18n().t.planPage;
  if (!rail || !rail.total) return <span className="pb__line pb__line--rail"><span className="pb__hint">{P.brief.noDates}</span></span>;
  return (
    <span className="pb__line pb__line--rail">
      <MiniRail rail={rail} label={P.tree.rail(rail.done, rail.total)} />
      <RailWords rail={rail} />
    </span>
  );
}
