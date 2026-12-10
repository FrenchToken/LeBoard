import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ExternalLink, Maximize2, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { Link } from '../router';
import { DocProps } from './DocPage';
import { linkOf, type TaskParts } from '../lib/tasks';
import '../styles/tasks.css';

/*
 * #365: a task's four parts. Pourquoi, D'où ça vient, Fini quand, then À faire (an open task) or Ce qui a été fait
 * (a done one), with its proof and its files. The same parts show on the row's hover card and in this peek.
 */

/** "17 Nov" or "17 Nov, 21:40" in the interface language. */
function useWhen() {
  const { f } = useI18n();
  return (at: string) => /^\d{4}-\d{2}-\d{2}$/.test(at) ? f.axisDay.format(new Date(`${at}T12:00:00Z`)) : `${f.axisDay.format(new Date(at))}, ${f.clockTime(at)}`;
}

/**
 * The hover card of a row: why and done-when, quiet, over the row (no layout shift). #376: only the parts that exist;
 * a row never says « à préciser » (the peek does). No part: no card.
 */
export function TaskHint({ task, id }: { task: Pick<TaskParts, 'why' | 'doneWhen'>; id: string }) {
  const T = useI18n().t.tasks;
  if (!task.why && !task.doneWhen) return null;
  return (
    <span className="task-hint" role="tooltip" id={id}>
      {task.why && <span className="task-hint__row"><b>{T.why}</b><span>{task.why}</span></span>}
      {task.doneWhen && <span className="task-hint__row"><b>{T.doneWhen}</b><span>{task.doneWhen}</span></span>}
    </span>
  );
}

/** The title of a row: it opens the peek; hovering it shows why and done-when when they exist. */
export function TaskTitle({ task, onOpen, children }: { task: Pick<TaskParts, 'why' | 'doneWhen' | 'title'>; onOpen: () => void; children?: ReactNode }) {
  const T = useI18n().t.tasks, hint = useId(), described = !!(task.why || task.doneWhen);
  return (
    <span className="task-title">
      <button type="button" className="ph-task__title task-title__open" aria-describedby={described ? hint : undefined} onClick={onOpen} aria-label={T.open(task.title)}>
        {children ?? task.title}
      </button>
      <TaskHint task={task} id={hint} />
    </span>
  );
}

/** Proof and file links: a Board path or an http(s) address opens; a local path is shown by its name. */
export function TaskLinks({ values, className = 'task-links' }: { values: string[]; className?: string }) {
  if (!values.length) return null;
  return (
    <span className={className}>
      {values.map(value => {
        const link = linkOf(value);
        if (!link.href) return <span key={value} className="task-link is-path" title={value}>{link.label}</span>;
        return link.href.startsWith('/')
          ? <Link key={value} to={link.href} className="task-link">{link.label}</Link>
          : <a key={value} href={link.href} target="_blank" rel="noreferrer" className="task-link">{link.label}<ExternalLink size={13} aria-hidden="true" /></a>;
      })}
    </span>
  );
}

/** A property row of the peek: a name and its value (a link, a time). */
export interface PeekRow { key: string; label: string; value: ReactNode }

/**
 * The side peek of one task, in the shell of the item and file peeks: a right panel on a desktop, the full screen on a phone.
 * #478 (Today's rows): `rows` adds properties (the project as a link, the ticket, the calendar block), `openHref` adds
 * « Open » to the bar (the full item page), and `parts: false` shows a NOW step, which has no four parts, with `kicker`.
 */
export function TaskPeek({ task, project, onClose, rows: more = [], openHref = null, parts = true, kicker, states = true, children }: {
  task: TaskParts; project?: string | null; onClose: () => void; rows?: PeekRow[]; openHref?: string | null; parts?: boolean; kicker?: string;
  /** #478 part 2: false for a calendar block, which has no owner or state of its own. */
  states?: boolean;
  /** #478 part 2: what follows the parts: a calendar block's « Open » and its notes (#446). */
  children?: ReactNode;
}) {
  const { t } = useI18n(), T = t.tasks;
  const when = useWhen();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, [task.id]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open], [role="menu"]')) { event.preventDefault(); onClose(); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const done = task.state === 'done';
  const part = (key: string, label: string, value: ReactNode, empty = false) => (
    <section className="task-part" data-part={key}>
      <h3>{label}</h3>
      <div className={empty ? 'task-part__v is-empty' : 'task-part__v'}>{value}</div>
    </section>
  );
  const origin = task.origin;
  const given = new Set(more.map(row => row.key));
  const rows: PeekRow[] = [
    ...(states ? [{ key: 'owner', label: T.owner, value: task.owner ? task.owner.name : T.you },
      { key: 'state', label: t.workItem.state, value: T.states[task.state] }] : []),
    ...(project && !given.has('project') ? [{ key: 'project', label: T.project, value: project }] : []),
    ...more,
  ];
  return (
    <>
      <div className="doc-scrim" aria-hidden="true" onClick={onClose} />
      <aside ref={panel} tabIndex={-1} className="doc-peek ph-peek task-peek" role="dialog" aria-modal="false" aria-label={T.peek(task.title)} data-task-peek={task.id}>
        <div className="doc-bar">
          <button type="button" className="doc-icon" aria-label={T.close} title={T.close} onClick={onClose}><X size={17} /></button>
          <span className="doc-bar__crumb">{project ? `${project}${states ? ' · ' : ''}` : ''}{states ? T.states[task.state] : ''}</span>
          {openHref && <span className="doc-bar__end">
            <Link className="doc-tb" to={openHref} data-peek-open=""><Maximize2 size={16} aria-hidden="true" /><span>{T.openFull}</span></Link>
          </span>}
        </div>
        <div className="task-peek__body">
          <p className="task-peek__kicker">{kicker ?? (done ? T.result : T.todo)}</p>
          <h2 className="task-peek__title">{task.title}</h2>
          <DocProps rows={rows} />
          {parts && <>{part('why', T.why, task.why ?? T.toState, !task.why)}
          {part('origin', T.origin, origin || task.createdBy ? <>
            {origin && <span>{T.originLine(origin.by, when(origin.at))}</span>}
            {origin?.quote && <q className="task-quote">{origin.quote}</q>}
            {task.createdBy && <span className="task-part__note">{T.recordedBy(task.createdBy.name)}</span>}
          </> : T.toState, !origin && !task.createdBy)}
          {part('doneWhen', T.doneWhen, task.doneWhen ?? T.toState, !task.doneWhen)}
          {done && part('result', T.result, <>
            {task.result && <span>{task.result}</span>}
            {task.doneBy && <span className="task-part__note">{T.doneByYou(task.doneBy.name)}{task.doneBy.quote && <> · <q className="task-quote">{task.doneBy.quote}</q></>}</span>}
          </>, !task.result && !task.doneBy)}
          {task.proof.length > 0 && part('proof', T.proof, <TaskLinks values={task.proof} />)}
          </>}
          {task.files.length > 0 && part('files', T.files, <TaskLinks values={task.files} />)}
          {children}
        </div>
      </aside>
    </>
  );
}
