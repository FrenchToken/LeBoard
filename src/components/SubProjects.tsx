import { useEffect } from 'react';
import { ArrowLeft, ChevronRight, File as FileIcon, FileText, Link2, Lock } from 'lucide-react';
import type { LocalProjectRef, ProjectChild } from '../../shared/work-projects';
import { useI18n } from '../i18n';
import { projectHomePath } from '../lib/projectHome';
import { projectName } from '../lib/privateName';
import { isObserver } from '../lib/uiTelemetry';
import { usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';
import { askPlace, railOf, refCounts, refTotal, type Rail } from '../lib/projectTree';
import { useStoredSet } from '../lib/tasks';
import { Link, navigate, paths, previousLocation } from '../router';
import { useDayWords, useToday } from './Timeline';
import '../styles/project-tree.css';

/*
 * #339: a project inside another one. The convention of Linear sub-issues and Notion sub-pages: the parent lists its
 * sub-projects in one block (each with its open, late and due-today counts and its NOW line; a click opens it), and the
 * child names its parent above its title. Agents set the relation with `board_project relate`.
 * #458: the block is a tree, like a Notion page that holds pages: each sub-project shows its goal, where it stands on its
 * own dates (a short rail with today), its NOW, and folds its pages, files and links; its own sub-projects sit under it.
 * A private sub-project is one masked row: never its title, goal, NOW or references. The breadcrumb names every project
 * above (« Parent › Child ») and Back returns to the parent at the same tab and scroll.
 */

const observerQuery = () => (isObserver() ? '?observer=1' : '');
/** A masked row opens by id: a slug is made from the title, so it would show it. */
export const projectHref = (project: Pick<LocalProjectRef, 'slug' | 'id'>, masked = false) =>
  `${masked ? `/projects/${encodeURIComponent(project.id)}` : projectHomePath(project)}${observerQuery()}`;

/**
 * #458 round 3: whether a project shows as « Projet privé »: `private: true` until he reveals private text with the
 * Board's « Show private » control; for an observer, also a career word in its title (the server already sends no title).
 */
export function useHiddenProject() {
  const { reveal, observer } = usePrivacy();
  return (project: Pick<LocalProjectRef, 'private' | 'title'>) => !reveal && (project.private || (observer && (!project.title || privateRow([project.title]))));
}

/** Back: the parent page, at the tab and scroll it had. The browser's own Back when he came from there. */
export function goBackTo(parent: LocalProjectRef, masked = false) {
  askPlace(parent.slug);
  const before = previousLocation();
  const path = new URL(projectHref(parent, masked), window.location.origin).pathname;
  if (before && new URL(before, window.location.origin).pathname === path) window.history.back();
  else navigate(projectHref(parent, masked));
}

/**
 * The breadcrumb: every project above, the root first, each a link that returns to it at the same place. `current` adds
 * this project's name at the end (« Parent › Child »). `back` adds Back at the end of the line, so the line keeps the
 * title's left edge.
 */
export function ParentCrumb({ parent, ancestors, current, className, back }: {
  parent: LocalProjectRef; ancestors?: LocalProjectRef[]; current?: string; className?: string; back?: boolean;
}) {
  const P = useI18n().t.planPage;
  const hidden = useHiddenProject();
  const { found } = usePrivacy();
  const chain = ancestors?.length ? ancestors : [parent];
  const anyHidden = chain.some(hidden) || hidden(parent);
  useEffect(() => { if (anyHidden) found(); }, [anyHidden, found]);
  // A private project above is « Projet privé », linked by id: never its title or slug, in text, href or data-*.
  const nameOf = (item: LocalProjectRef) => (hidden(item) ? P.crumb.privateProject : projectName(item.title, true));
  const parentHidden = hidden(parent);
  const parentName = nameOf(parent);
  const backButton = back && (
    <button type="button" className="pl-crumb__back" data-crumb-back="" onClick={() => goBackTo(parent, parentHidden)}
      aria-label={P.crumb.backTo(parentName)} title={P.crumb.backTo(parentName)}>
      <ArrowLeft size={15} aria-hidden="true" /><span>{P.crumb.back}</span>
    </button>
  );
  return (
    <nav className={`pl-crumb${className ? ` ${className}` : ''}`} aria-label={P.crumb.label} {...(parentHidden ? { 'data-parent-private': '' } : { 'data-parent-project': parent.slug })}>
      <span className="pl-crumb__path">
        {chain.map(item => {
          const masked = hidden(item);
          const name = nameOf(item);
          return (
            <span key={item.id} className="pl-crumb__step">
              <Link className={`pl-crumb__a${masked ? ' pl-crumb__a--private' : ''}`} to={projectHref(item, masked)} title={item.id === parent.id ? `${P.parentProject}: ${name}` : name} onClick={() => askPlace(item.slug)}>
                {masked && <Lock size={13} aria-hidden="true" className="pl-crumb__lock" />}{name}</Link>
              <ChevronRight size={14} aria-hidden="true" className="pl-crumb__sep" />
            </span>
          );
        })}
        {current && <span className="pl-crumb__here" aria-current="page">{current}</span>}
      </span>
      {backButton}
    </nav>
  );
}

/** #458: where a project stands on its own dates: a short rail, its steps (filled: done), today (the dark tick). */
export function MiniRail({ rail, label }: { rail: Rail; label: string }) {
  return (
    <span className="pl-rail" role="img" aria-label={label} data-rail="">
      <span className="pl-rail__line" />
      <span className="pl-rail__past" style={{ width: `${rail.today}%` }} />
      {rail.end !== null && <i className="pl-rail__end" style={{ left: `${rail.end}%` }} />}
      {rail.points.map(point => <i key={point.id} className={`pl-rail__pt${point.done ? ' is-done' : ''}${point.late ? ' is-late' : ''}`} style={{ left: `${point.left}%` }} />)}
      <i className="pl-rail__today" style={{ left: `${rail.today}%` }} />
    </span>
  );
}

/** The words beside the rail: « 1 of 4 steps done · next Fri 21 Nov · … », and how many are late. */
export function RailWords({ rail }: { rail: Rail | null }) {
  const T = useI18n().t.planPage.tree;
  const day = useDayWords();
  if (!rail || !rail.total) return <span className="pl-rail__words pl-subs__quiet">{T.noDates}</span>;
  return (
    <span className="pl-rail__words">
      <span>{T.milestones(rail.done, rail.total)}</span>
      {rail.late > 0 && <span className="pl-rail__late">{T.late(rail.late)}</span>}
      {rail.next && <span className="pl-rail__next">{rail.next.date ? T.next(day(rail.next.date), rail.next.text) : T.nextThen(rail.next.text)}</span>}
    </span>
  );
}

/**
 * The parent's Sub-projects tree, on Accueil (its plan) and on Work. Nothing without sub-projects. `onOpen` runs before a
 * sub-project opens: the parent keeps its tab and scroll for Back.
 */
export function SubProjects({ items, onOpen }: { items: ProjectChild[]; onOpen?: () => void }) {
  const P = useI18n().t.planPage;
  const [open, toggle] = useStoredSet('master-board.subprojects.refs');
  const privacy = usePrivacy();
  const hidden = useHiddenProject();
  // A private sub-project anywhere in the tree (or one he revealed): the Board's « Show private » control, never for an observer.
  const anyPrivate = (list: ProjectChild[]): boolean => list.some(child => child.private || anyPrivate(child.children ?? []));
  const anyHidden = (list: ProjectChild[]): boolean => list.some(child => hidden(child) || anyHidden(child.children ?? []));
  const masked = anyHidden(items);
  useEffect(() => { if (masked) privacy.found(); }, [masked, privacy.found]);
  if (!items.length) return null;
  const control = !privacy.observer && (masked || (privacy.clicked && anyPrivate(items)));
  return (
    <section className="pl-sec" data-plan-section="subprojects" aria-labelledby="pl-subprojects">
      <h2 className="pl-sec__h" id="pl-subprojects">{P.subProjects}<span className="pl-sub">{items.length}</span>
        {control && <button type="button" className="pl-link pl-subs__reveal" data-sub-reveal="" aria-pressed={privacy.clicked} onClick={privacy.toggle}>
          {privacy.clicked ? P.tree.hidePrivate : P.tree.showPrivate}</button>}
      </h2>
      <ul className="pl-subs">
        {items.map(child => <SubRow key={child.id} child={child} depth={0} open={open} toggle={toggle} onOpen={onOpen} hidden={hidden} />)}
      </ul>
    </section>
  );
}

type TreeWords = { refs: { pages: (n: number) => string; files: (n: number) => string; urls: (n: number) => string } };
const refWords = (T: TreeWords, counts: { pages: number; files: number; urls: number }) =>
  [counts.pages && T.refs.pages(counts.pages), counts.files && T.refs.files(counts.files), counts.urls && T.refs.urls(counts.urls)].filter(Boolean).join(' · ');
const hostOf = (url: string) => { try { return new URL(url).hostname; } catch { return url; } };

function SubRow({ child, depth, open, toggle, onOpen, hidden }: {
  child: ProjectChild; depth: number; open: Set<string>; toggle: (id: string) => void; onOpen?: () => void; hidden: (project: ProjectChild) => boolean;
}) {
  const P = useI18n().t.planPage, T = P.tree;
  const today = useToday();
  const masked = hidden(child);
  const c = child.counts;
  const name = masked ? T.privateChild : projectName(child.title, true);
  const rail = masked ? null : railOf(child.timeline, today);
  const total = masked ? 0 : refTotal(child.refs);
  const unfolded = open.has(child.id) && total > 0;
  const words = refWords(T, refCounts(child.refs));
  // Under a masked row, nothing: its own sub-projects are part of what it hides.
  const kids = masked ? [] : child.children ?? [];
  const deeper = masked ? 0 : child.deeper ?? 0;
  return (
    <li className={`pl-subs__item${masked ? ' is-private' : ''}`} data-depth={depth}>
      <Link className="pl-subs__row" to={projectHref(child, masked)} onClick={() => onOpen?.()}
        {...(masked ? { 'data-sub-private': '' } : { 'data-sub-project': child.slug })}>
        <span className="pl-subs__name">{name}{masked && <Lock size={15} aria-hidden="true" className="pl-subs__lock" />}</span>
        <span className="pl-subs__counts" data-sub-counts={`${c.open}/${c.late}/${c.dueToday}`}>
          {c.open ? <span>{P.subOpen(c.open)}</span> : <span className="pl-subs__quiet">{P.subNone}</span>}
          {c.late > 0 && <span className="pl-subs__late">{P.subLate(c.late)}</span>}
          {c.dueToday > 0 && <span>{P.subToday(c.dueToday)}</span>}
        </span>
        {!masked && <span className="pl-subs__goal" data-sub-goal="">{child.goal ?? <span className="pl-subs__quiet">{P.brief.noGoal}</span>}</span>}
        {!masked && <span className="pl-subs__state" data-sub-state="">
          {rail && rail.total > 0 && <MiniRail rail={rail} label={T.rail(rail.done, rail.total)} />}
          <RailWords rail={rail} />
        </span>}
        {!masked && <span className="pl-subs__now">
          {child.now ? <><span className="pl-subs__k">{P.subNowLabel}</span>{child.now.text}<span className="pl-subs__who"> · {child.now.who}</span></>
            : <span className="pl-subs__quiet">{P.subNoNow}</span>}
        </span>}
        <ChevronRight size={16} aria-hidden="true" className="pl-subs__go" />
      </Link>
      {!masked && total > 0 && <div className="pl-subs__refs" data-sub-refs={child.slug}>
        <button type="button" className="pl-subs__fold" aria-expanded={unfolded} onClick={() => toggle(child.id)} title={T.showRefs(name)}>
          <ChevronRight size={15} aria-hidden="true" className="pl-subs__chev" />{words}
        </button>
        {unfolded && child.refs && <ul className="pl-refs">
          {child.refs.pages.map(page => <li key={`p:${page.id}`} data-ref-kind="page"><FileText size={15} aria-hidden="true" />
            <Link className="pl-refs__a" to={`${paths.artifacts(page.id)}${observerQuery()}`} onClick={() => onOpen?.()}>{page.title}</Link>
            {page.read === false && <span className="pl-refs__q">{T.unread}</span>}</li>)}
          {child.refs.files.map(file => <li key={`f:${file.linkId}`} data-ref-kind="file"><FileIcon size={15} aria-hidden="true" />
            <Link className="pl-refs__a" to={projectHref(child)} onClick={() => onOpen?.()}>{file.title}</Link></li>)}
          {child.refs.urls.map(link => <li key={`u:${link.url}`} data-ref-kind="url"><Link2 size={15} aria-hidden="true" />
            <a className="pl-refs__a" href={link.url} target="_blank" rel="noreferrer">{link.title || hostOf(link.url)}</a>
            <span className="pl-refs__q">{hostOf(link.url)}</span></li>)}
        </ul>}
      </div>}
      {kids.length > 0 && <ul className="pl-subs pl-subs--nested">
        {kids.map(kid => <SubRow key={kid.id} child={kid} depth={depth + 1} open={open} toggle={toggle} onOpen={onOpen} hidden={hidden} />)}
      </ul>}
      {deeper > 0 && <Link className="pl-subs__deeper" data-sub-deeper={deeper} to={projectHref(child)} onClick={() => onOpen?.()}>{T.deeper(deeper)}</Link>}
    </li>
  );
}
