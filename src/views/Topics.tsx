import { PrivateGuard } from '../lib/privacy';
import { useEffect, useMemo, useState } from 'react';
import type { KnowledgeActivityEvent } from '../../shared/knowledge-changes';
import { api } from '../api';
import { ArrowLeft, ArrowRight, Check, CircleAlert, Lightbulb, TriangleAlert } from 'lucide-react';
import type { ArtifactSummary } from '../../shared/artifacts';
import type { PageSummary } from '../../shared/pages';
import type { ConceptState } from '../../shared/concept-state';
import { isArtifactRef, isLearning, topicPrerequisites } from '../../shared/library';
import type { LibraryPathView, LibraryRef, LibraryStep, LibraryTopic, LibraryTreeView } from '../../shared/library';
import { Link, Redirect, paths } from '../router';
import { useI18n, type Messages } from '../i18n';
import { useNow, useResource } from '../lib/hooks';
import { axisLabel } from '../lib/learningAxes';
import {
  conceptChip, resolveTopicId, topicSources, topicSteps, topicTrail, type StepUseSources, topicsByAxis, type TopicNode, type TopicStep,
} from '../lib/libraryTree';
import type { TreeNode } from '../lib/tree';
import { PersonalFailed, PersonalLoading } from '../components/Personal';

/*
 * Learn by theme (contract 29/10, C1, C3, C4, C9). Topics: the Tutor's tree,
 * axis by axis, or one path's steps in order. A topic page: its home document,
 * the path steps that use it, and the other documents that name it. Every
 * document opens in Knowledge. Nothing here writes, scores or shows an answer.
 */

export interface PathsRead { views: LibraryPathView[]; failed: string[] }

/** Where a path step's reference opens: its document in Knowledge, at its question or block; a Board page at its step (#409). */
export function refLink(ref: LibraryRef): string {
  if (!isArtifactRef(ref)) return `${paths.artifacts(ref.pageId)}${ref.step ? `#${encodeURIComponent(ref.step)}` : ''}`;
  return `${paths.library(ref.artifactId, ref.questionId ? `?question=${encodeURIComponent(ref.questionId)}` : '')}${ref.blockId ? `#s-${encodeURIComponent(ref.blockId)}` : ''}`;
}

const stepLink = (step: LibraryStep) => (step.refs[0] ? refLink(step.refs[0]) : undefined);

/* ───────────── The tree beside the page ───────────── */

export function topicTreeNodes(view: LibraryTreeView | null, current: string | null, t: Messages): TreeNode[] {
  if (!view?.tree) return [];
  const T = t.apprendre.topics;
  const node = (item: TopicNode): TreeNode => (item.kind === 'topic'
    ? { id: `t:${item.topic.id}`, label: item.topic.title, to: paths.savoir(item.topic.id), current: item.topic.id === current ? 'page' : undefined, variant: 'item', hint: isLearning(item.topic) ? T.learning : undefined, ...(item.children.length ? { open: true, children: item.children.map(node) } : {}) }
    : { id: `g:${item.group.id}`, label: item.group.title, variant: 'group', open: true, children: item.children.map(node) });
  return topicsByAxis(view.tree).map((axis, index) => ({
    id: `ax:${axis.axis?.id ?? 'to-sort'}`, label: axis.axis ? `${index + 1}. ${axisLabel(axis.axis.label, t.locale)}` : T.toSort, variant: 'group',
    count: axis.topicCount || undefined,
    ...(axis.nodes.length ? { children: axis.nodes.map(node) } : { hint: T.empty.toLocaleLowerCase(t.locale) }),
  }));
}

/* ───────────── Topics ───────────── */

export function TopicsMain({ tree, pathList, pathsRead, artifacts, pages, id, query }: {
  tree: { data: LibraryTreeView | null; error: unknown; reload: () => void };
  pathList: { id: string; title: string }[];
  pathsRead: PathsRead | null;
  artifacts: ArtifactSummary[];
  pages: PageSummary[];
  id: string | null; query: string;
}) {
  const { t } = useI18n();
  if (!tree.data) return tree.error ? <PersonalFailed error={tree.error as never} onRetry={tree.reload} /> : <PersonalLoading />;
  const view = tree.data;
  if (!view.tree) return <Empty text={t.apprendre.topics.noTree} />;
  if (!id) return <TopicsHome view={view} pathList={pathList} pathsRead={pathsRead} artifacts={artifacts} pages={pages} pathId={new URLSearchParams(query).get('path')} />;
  const resolved = resolveTopicId(view, id);
  if (!resolved) return <Empty text={t.apprendre.topics.notFound} />;
  // An old concept address opens its topic at the topic's own address.
  if (resolved !== id) return <Redirect to={paths.savoir(resolved)} />;
  const topic = view.tree.topics.find(item => item.id === resolved)!;
  return <TopicPage key={topic.id} view={view} topic={topic} pathsRead={pathsRead} artifacts={artifacts} pages={pages} />;
}

function Empty({ text }: { text: string }) {
  return <div className="view view--scroll apage-view"><div className="apage"><p className="asec__empty">{text}</p></div></div>;
}

function TopicsHome({ view, pathList, pathsRead, artifacts, pages, pathId }: {
  view: LibraryTreeView; pathList: { id: string; title: string }[]; pathsRead: PathsRead | null; artifacts: ArtifactSummary[]; pages: PageSummary[]; pathId: string | null;
}) {
  const { t } = useI18n();
  const T = t.apprendre.topics;
  return (
    <div className="view view--scroll apage-view">
      <div className="apage apage--wide">
        <header className="apage__head">
          <h1 className="apage__title">{T.title}</h1>
          <p className="apage__lead">{T.intro}</p>
        </header>
        <nav className="atopic-filter" aria-label={T.filterLabel}>
          <Link to={paths.savoir()} className={`atopic-filter__item${pathId ? '' : ' is-current'}`} aria-current={pathId ? undefined : 'page'}>{T.all}</Link>
          {pathList.map(path => (
            <Link key={path.id} to={paths.savoir(null, path.id)} className={`atopic-filter__item${pathId === path.id ? ' is-current' : ''}`} aria-current={pathId === path.id ? 'page' : undefined}>{path.title}</Link>
          ))}
        </nav>
        {pathId
          ? <PathSteps pathId={pathId} pathsRead={pathsRead} artifacts={artifacts} pages={pages} />
          : topicsByAxis(view.tree!).map(axis => (
            <section key={axis.axis?.id ?? 'to-sort'} className="asec" aria-labelledby={`ap-axis-${axis.axis?.id ?? 'to-sort'}`}>
              <h2 id={`ap-axis-${axis.axis?.id ?? 'to-sort'}`} className="asec__title">
                {axis.axis ? axisLabel(axis.axis.label, t.locale) : T.toSort}
                {axis.topicCount > 0 && <span className="asec__count">{axis.topicCount}</span>}
              </h2>
              {axis.nodes.length === 0 ? <p className="asec__empty">{T.empty}</p> : <TopicList nodes={axis.nodes} />}
            </section>
          ))}
      </div>
    </div>
  );
}

function TopicList({ nodes }: { nodes: TopicNode[] }) {
  const { t } = useI18n();
  const T = t.apprendre.topics;
  return (
    <ul className="atopics">
      {nodes.map(node => (node.kind === 'topic'
        ? (
          <li key={node.topic.id} className="atopics__item">
            <Link to={paths.savoir(node.topic.id)} className="atopics__link">{node.topic.title}</Link>
            {isLearning(node.topic) && <span className="atopics__mark" title={T.learningTitle}>{T.learning}</span>}
            {node.children.length > 0 && <TopicList nodes={node.children} />}
          </li>
        )
        : (
          <li key={node.group.id} className="atopics__group">
            <p className="atopics__heading">{node.group.title}</p>
            {node.children.length > 0 && <TopicList nodes={node.children} />}
          </li>
        )))}
    </ul>
  );
}

function refDeleted(ref: LibraryRef | undefined, deletedIds: Set<string>): boolean {
  if (!ref) return false;
  return deletedIds.has(isArtifactRef(ref) ? ref.artifactId : ref.pageId);
}

function PathSteps({ pathId, pathsRead, artifacts, pages }: { pathId: string; pathsRead: PathsRead | null; artifacts: ArtifactSummary[]; pages: PageSummary[] }) {
  const { t } = useI18n();
  const T = t.apprendre.topics;
  if (!pathsRead) return <PersonalLoading />;
  const view = pathsRead.views.find(item => item.path.id === pathId);
  if (!view) return <p className="asec__empty">{T.pathMissing}</p>;
  const titles = new Map(artifacts.map(item => [item.id, item.title]));
  const pageTitles = new Map(pages.map(item => [item.id, item.title]));
  const deletedIds = new Set(view.deletedIds ?? []);
  const done = new Set(view.done.filter(item => item.done).map(item => item.stepId));
  return (
    <section className="asec" aria-labelledby="ap-path">
      <h2 id="ap-path" className="asec__title">{view.path.title}</h2>
      <p className="asec__intro">{T.pathIntro(view.path.steps.length, view.path.steps.filter(step => done.has(step.id)).length)}</p>
      {(() => {
        // The path's next step, first: one line and one button (the old Courses "Resume" card, 29/10).
        const next = view.path.steps.find(step => step.id === view.path.next);
        const link = next && !refDeleted(next.refs[0], deletedIds) ? stepLink(next) : null;
        return next && link ? (
          <p className="asteps__resume">
            <span>{T.resumeLabel(next.title)}</span>
            <Link to={link} className="btn btn--primary btn--sm">{T.continue}</Link>
          </p>
        ) : null;
      })()}
      <ol className="asteps">
        {view.path.steps.map((step, index) => (
          <PathStepRow
            key={step.id}
            step={step}
            index={index}
            isDone={done.has(step.id)}
            isNext={view.path.next === step.id}
            titles={titles}
            pageTitles={pageTitles}
            deletedIds={deletedIds}
          />
        ))}
      </ol>
    </section>
  );
}

function PathStepRow({ step, index, isDone, isNext, titles, pageTitles, deletedIds }: {
  step: LibraryStep; index: number; isDone: boolean; isNext: boolean;
  titles: Map<string, string>; pageTitles: Map<string, string>; deletedIds: Set<string>;
}) {
  const { t } = useI18n();
  const T = t.apprendre.topics;
  const deleted = refDeleted(step.refs[0], deletedIds);
  const link = deleted ? null : stepLink(step);
  return (
    <li className={`astep${isDone ? ' is-done' : ''}${deleted ? ' is-removed' : ''}`} data-removed={deleted ? 'true' : undefined}>
      <span className="astep__n" aria-hidden="true">{isDone ? <Check size={14} /> : index + 1}</span>
      <span className="astep__body">
        {link ? <Link to={link} className="astep__title">{step.title}</Link> : <span className="astep__title">{step.title}</span>}
        <span className="astep__meta">
          {deleted
            ? <><span className="astep__removed">{T.stepRemoved}</span>{' · '}<Link to={paths.library(null, '?view=deleted')} className="subtle-link">{T.openDeleted}</Link></>
            : <>
              {T.kinds[step.kind]} · {T.minutes(step.estMinutes)}
              {isDone && <> · {T.done}</>}
              {isNext && <span className="astep__next"> · {T.next}</span>}
            </>}
        </span>
        {step.refs.length > 1 && (
          <span className="astep__refs">
            {step.refs.slice(1).map(ref => {
              const id = isArtifactRef(ref) ? ref.artifactId : ref.pageId;
              const key = isArtifactRef(ref) ? `${ref.artifactId}|${ref.questionId ?? ''}|${ref.blockId ?? ''}` : `page|${ref.pageId}|${ref.step ?? ''}`;
              if (deletedIds.has(id)) return <span key={key} className="astep__removed">{T.removed}</span>;
              return isArtifactRef(ref)
                ? <Link key={key} to={refLink(ref)} className="subtle-link">{titles.get(ref.artifactId) ?? ref.artifactId}</Link>
                : <Link key={key} to={refLink(ref)} className="subtle-link">{pageTitles.get(ref.pageId) ?? ref.pageId}</Link>;
            })}
          </span>
        )}
      </span>
    </li>
  );
}

/* ───────────── One topic ───────────── */

function TopicPage({ view, topic, pathsRead, artifacts, pages }: { view: LibraryTreeView; topic: LibraryTopic; pathsRead: PathsRead | null; artifacts: ArtifactSummary[]; pages: PageSummary[] }) {
  const { t } = useI18n();
  const T = t.apprendre.topics;
  const tree = view.tree!;
  const trail = topicTrail(tree, topic);
  // #526: a home is a native document or a Board page; each opens in its own reader, as in the Library.
  const deletedIds = useMemo(() => new Set([...(view.deletedIds ?? []), ...(pathsRead?.views ?? []).flatMap(v => v.deletedIds ?? [])]), [view.deletedIds, pathsRead]);
  const homeDeleted = Boolean(topic.homeArtifactId && deletedIds.has(topic.homeArtifactId));
  const homeDoc = !homeDeleted && topic.homeArtifactId ? artifacts.find(item => item.id === topic.homeArtifactId) ?? null : null;
  const homePage = homeDeleted || homeDoc || !topic.homeArtifactId ? null : pages.find(item => item.id === topic.homeArtifactId) ?? null;
  const homeTitle = homeDoc?.title ?? homePage?.title ?? topic.homeArtifactId ?? '';
  const homeLink = !topic.homeArtifactId || homeDeleted ? '' : homePage ? paths.artifacts(topic.homeArtifactId) : paths.library(topic.homeArtifactId, '?read=1');

  const steps = useMemo(() => (pathsRead ? topicSteps(topic, view, pathsRead.views, { artifacts, pages }) : []), [topic, view, pathsRead, artifacts, pages]);
  const sources = useMemo(() => topicSources(topic, artifacts), [topic, artifacts]);
  const byId = new Map(tree.topics.map(item => [item.id, item]));
  const goals = topic.learning?.goals ?? [], prerequisites = topicPrerequisites(topic);
  return (
    <div className="view view--scroll apage-view">
      <article className="apage" aria-labelledby="ap-topic-title">
        <header className="apage__head">
          <p className="ndoc__eyebrow ap-label ap-label--concept">
            <span className="ap-kind"><Lightbulb size={14} aria-hidden="true" />{T.label}</span>
            <span className="ap-label__where">{[trail.axis ? axisLabel(trail.axis.label, t.locale) : T.toSort, ...trail.parents.map(item => item.title)].join(' › ')}</span>
          </p>
          <h1 id="ap-topic-title" className="apage__title">{topic.title}</h1>
          {isLearning(topic) && <p className="atopics__mark atopics__mark--head" title={T.learningTitle}>{T.learning}</p>}
        </header>

        <section className="asec" aria-labelledby="ap-home">
          <h2 id="ap-home" className="asec__title">{T.home}</h2>
          {homeDeleted && topic.homeArtifactId
            ? <p className="anote anote--info is-removed" data-removed="true"><CircleAlert size={13} aria-hidden="true" /><span>{T.homeRemoved(topic.homeArtifactId)}</span> <Link to={paths.library(null, '?view=deleted')} className="subtle-link">{T.openDeleted}</Link></p>
            : topic.homeArtifactId
              ? <>
                {topic.homeKind === 'transitional' && !homeDoc && !homePage && <p className="anote anote--info"><CircleAlert size={13} aria-hidden="true" /><span>{T.transitional(homeTitle)}</span></p>}
                <ul className="alist">
                  <li className="alist__item">
                    <Link to={homeLink} className="alist__title">{homeTitle}</Link>
                    <span className="alist__meta">{homePage ? T.openHomePage : T.openHome}</span>
                  </li>
                </ul>
              </>
              : <p className="asec__empty">{T.noHome}</p>}
        </section>

        {/* #409: what to learn first comes from the topic itself (topicPrerequisites), with or without a learning layer;
            only a learning layer makes « Tu apprends ce sujet » and its goals. */}
        {(goals.length > 0 || prerequisites.length > 0) && (
          <section className="asec" aria-labelledby="ap-goals">
            <h2 id="ap-goals" className="asec__title">{goals.length > 0 ? T.goals : T.prerequisites}</h2>
            {goals.length > 0 && <ul className="agoals">{goals.map(goal => <li key={goal}>{goal}</li>)}</ul>}
            {prerequisites.length > 0 && (
              <p className="asec__intro" data-prerequisites>{goals.length > 0 && <>{T.prerequisites}{': '}</>}
                {prerequisites.map((id, index) => (
                  <span key={id}>{index > 0 && ' · '}<Link to={paths.savoir(id)} className="subtle-link">{byId.get(id)?.title ?? id}</Link></span>
                ))}
              </p>
            )}
          </section>
        )}

        <section className="asec" aria-labelledby="ap-paths">
          <h2 id="ap-paths" className="asec__title">{T.paths}{steps.length > 0 && <span className="asec__count">{steps.length}</span>}</h2>
          {!pathsRead
            ? <p className="asec__empty" role="status">{t.apprendre.loading}</p>
            : steps.length === 0
              ? <p className="asec__empty">{T.notInPath}</p>
              : <>
                <p className="asec__intro">{T.pathsIntro}</p>
                {steps.map(item => <TopicStepRow key={`${item.pathId}|${item.step.id}`} item={item} deletedIds={deletedIds} />)}
              </>}
          {pathsRead && pathsRead.failed.length > 0 && <p className="anote anote--warn"><TriangleAlert size={13} aria-hidden="true" /><span>{T.pathMissing}</span></p>}
        </section>

        <section className="asec" aria-labelledby="ap-sources">
          <h2 id="ap-sources" className="asec__title">{T.sources}{sources.length > 0 && <span className="asec__count">{sources.length}</span>}</h2>
          {sources.length === 0
            ? <p className="asec__empty">{T.noSources}</p>
            : <>
              <p className="asec__intro">{T.sourcesIntro}</p>
              <ul className="alist">
                {sources.map(source => (
                  <li key={source.id} className="alist__item">
                    <Link to={paths.library(source.id)} className="alist__title">{source.title}</Link>
                  </li>
                ))}
              </ul>
            </>}
        </section>

        <p className="asec"><Link to={paths.savoir()} className="btn btn--ghost btn--sm"><ArrowLeft size={15} aria-hidden="true" />{T.back}</Link></p>
      </article>
    </div>
  );
}

/** One path step that uses the topic: its path, "step N of M", and the previous and next steps. */
function TopicStepRow({ item, deletedIds }: {
  item: TopicStep; deletedIds: Set<string>;
}) {
  const { t } = useI18n();
  const T = t.apprendre.topics;
  const prevDeleted = item.previous ? refDeleted(item.previous.refs[0], deletedIds) : false;
  const nextDeleted = item.next ? refDeleted(item.next.refs[0], deletedIds) : false;
  const hereDeleted = refDeleted(item.step.refs[0], deletedIds);
  const previous = item.previous && !prevDeleted ? stepLink(item.previous) : undefined;
  const next = item.next && !nextDeleted ? stepLink(item.next) : undefined;
  const here = hereDeleted ? undefined : stepLink(item.step);
  return (
    <div className={`atopic-step${hereDeleted ? ' is-removed' : ''}`} data-removed={hereDeleted ? 'true' : undefined}>
      <p className="aseen__collection">
        <Link to={paths.savoir(null, item.pathId)} className="subtle-link">{item.pathTitle}</Link> · {T.position(item.index + 1, item.total)}
        {item.done && <> · {T.done}</>}
        {hereDeleted && <> · <span className="astep__removed">{T.removed}</span></>}
      </p>
      <nav className="nlesson-steps" aria-label={item.pathTitle}>
        {item.previous && previous
          ? <Link to={previous} className="nlesson-step nlesson-step--prev" rel="prev">
            <span className="nlesson-step__dir"><ArrowLeft size={14} aria-hidden="true" />{T.previous}</span>
            <span className="nlesson-step__title">{item.previous.title}</span>
          </Link>
          : <span className="nlesson-step is-empty" aria-hidden="true" />}
        {here ? <Link to={here} className="nlesson-steps__of">{item.step.title}</Link> : <span className="nlesson-steps__of">{item.step.title}</span>}
        {item.next && next
          ? <Link to={next} className="nlesson-step nlesson-step--next" rel="next">
            <span className="nlesson-step__dir">{T.nextStep}<ArrowRight size={14} aria-hidden="true" /></span>
            <span className="nlesson-step__title">{item.next.title}</span>
          </Link>
          : <span className="nlesson-step is-empty" aria-hidden="true" />}
      </nav>
    </div>
  );
}

/* ───────────── Progress: the topics being learned ───────────── */

/**
 * C9: per topic being learned, its status, its last answer (date and link,
 * never the text or a review) and its done path steps. Reads only.
 */
function LearningTopicsContent({ view, pathsRead, artifacts, pages }: { view: LibraryTreeView | null; pathsRead: PathsRead | null } & StepUseSources) {
  const { t, f } = useI18n();
  const P = t.apprendre.progres;
  const now = useNow();
  const learning = useMemo(() => (view?.tree?.topics ?? []).filter(topic => topic.kind === 'topic' && isLearning(topic)), [view]);
  // #409 D: one source for the status and the last answer: the server's read model (seen, unmeasured, earlier, never; the
  // last answer, from a document or the Inbox). Nothing is computed here.
  const ids = learning.map(topic => topic.id);
  const states = useResource(ids.length ? `concept-states:${view?.revision ?? ''}:${ids.join(',')}` : null, async (_key, signal) => {
    const parts = await Promise.all(Array.from({ length: Math.ceil(ids.length / 60) }, (_, i) => api.conceptStates(ids.slice(i * 60, i * 60 + 60), signal)));
    return Object.assign({}, ...parts.map(part => part.states)) as Record<string, ConceptState>;
  });
  // #497 phase 3: his degree on each topic and the record that decides it (kind, date, link). Same read as the agents'.
  const degrees = useResource(ids.length ? `concept-degrees:${view?.revision ?? ''}:${ids.join(',')}` : null, async (_key, signal) => {
    // One request, one server pass for all topics (the route's cap is 200).
    const part = await api.conceptDegrees(ids.slice(0, 200), signal);
    return new Map(part.concepts.map(read => [read.id, read] as const));
  });
  if (!view?.tree) return null;
  return (
    <section className="psection psection--first atopic-progress" aria-labelledby="learn-topics">
      <h2 id="learn-topics" className="psection__title">{P.topics}</h2>
      <p className="psection__intro">{P.topicsIntro}</p>
      {learning.length === 0
        ? <p className="pcard__missing">{P.noTopics}</p>
        : (
          <ul className="alist">
            {learning.map(topic => {
              const state = states.data?.[topic.id], status = conceptChip(state);
              const steps = pathsRead ? topicSteps(topic, view, pathsRead.views, { artifacts, pages }) : [];
              const doneSteps = steps.filter(step => step.done).length;
              return (
                <li key={topic.id} className="alist__item atopic-progress__row">
                  <Link to={paths.savoir(topic.id)} className="alist__title">{topic.title}</Link>
                  <span className="alist__meta atopic-progress__meta">
                    <span className={`atopic-status atopic-status--${status}`} data-state={states.data ? status : 'loading'} title={P.statusTitle}>
                      {states.data ? P.status[status] : states.error ? P.status.unknown : t.apprendre.loading}</span>
                    {state?.read.state === 'unmeasured' && state.read.page && <>
                      {' · '}
                      <Link to={paths.artifacts(state.read.page)} className="atopic-progress__link atopic-progress__where">{P.unmeasuredWhere(state.read.title ?? null, state.read.heading ?? null)}</Link>
                    </>}
                    {degrees.data?.get(topic.id) && <>{' · '}<Degree read={degrees.data.get(topic.id)!} /></>}
                    {' · '}
                    <LastAnswer result={state?.result ?? null} topic={topic.id} />
                    {' · '}
                    {steps.length ? P.steps(doneSteps, steps.length) : P.noSteps}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
    </section>
  );

  /** The last answer, from the read model: a document question opens it; an Inbox answer opens its card when the server gave its id. */
  function Degree({ read }: { read: import('../../shared/concept-state').ConceptDegreeRead }) {
    const evidence = read.evidence;
    const when = evidence?.at ? f.relativeTime(evidence.at, now) : null;
    return <span title={P.degreeTitle}>{P.degree(read.degreeName)}{evidence && <>{' ('}
      {evidence.link ? <Link to={evidence.link} className="atopic-progress__link" title={evidence.at ? f.fullDateTime(evidence.at) : undefined}>{P.degreeEvidence(evidence.kind, when)}</Link> : <span title={evidence.at ? f.fullDateTime(evidence.at) : undefined}>{P.degreeEvidence(evidence.kind, when)}</span>}{')'}</>}</span>;
  }

  function LastAnswer({ result, topic }: { result: ConceptState['result'] | null; topic: string }) {
    if (!result?.at || !result.where) return <>{P.noEvidence}</>;
    const when = f.relativeTime(result.at, now), title = f.fullDateTime(result.at);
    // #467: an evening answer names its night and its result; it opens this concept's evening answers below.
    if (result.where.store === 'night')
      return <Link to={`${paths.progres()}#soir=${encodeURIComponent(topic)}`} className="atopic-progress__link" title={title}>{P.nightEvidence(result.where.day, P.nightResult[result.where.result] ?? result.where.result)}</Link>;
    if (result.where.store === 'document')
      return <Link to={paths.library(result.where.artifactId, `?question=${encodeURIComponent(result.where.questionId)}`)} className="atopic-progress__link" title={title}>{P.lastEvidence(when)}</Link>;
    const card = result.evidence?.[0];
    return card
      ? <Link to={paths.inbox(card)} className="atopic-progress__link" title={title}>{P.inboxEvidence(when)}</Link>
      : <span title={title}>{P.inboxEvidence(when)}</span>;
  }
}

/** C9: the C8 change log, newest first. Ids, actor and reason only; each line links to what changed. */
export function ActivityFeed() {
  const { t, f } = useI18n();
  const P = t.apprendre.progres;
  const now = useNow();
  const [events, setEvents] = useState<KnowledgeActivityEvent[]>([]);
  const [before, setBefore] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const load = (cursor: number | null) => {
    setState('loading');
    api.knowledgeActivity(cursor).then(page => {
      setEvents(previous => (cursor === null ? page.events : [...previous, ...page.events]));
      setBefore(page.nextBefore); setMore(page.hasMore); setState('ready');
    }, () => setState('failed'));
  };
  useEffect(() => { load(null); }, []);
  return (
    <section className="psection atopic-activity" aria-labelledby="learn-activity">
      <h2 id="learn-activity" className="psection__title">{P.activity}</h2>
      <p className="psection__intro">{P.activityIntro}</p>
      {state === 'failed' && events.length === 0 ? <p className="pcard__missing">{P.activityFailed}</p>
        : events.length === 0 && state === 'ready' ? <p className="pcard__missing">{P.activityEmpty}</p>
        : (
          <ul className="alist">
            {events.map(event => {
              // The whole tree has no page of its own: its changes open the Topics list.
              const target = event.target ?? (event.entity.kind === 'theme-tree' ? paths.savoir() : null);
              return (
              <li key={event.eventId} className="alist__item"><PrivateGuard fields={[event]}>
                {target ? <Link to={target} className="alist__title">{event.entity.id}</Link> : <span className="alist__title">{event.entity.id}</span>}
                <span className="alist__meta">
                  {P.kind(event.entity.kind)} {P.op[event.op] ?? event.op} · {event.actor.agentName ?? event.actor.role} · <span title={f.fullDateTime(event.at)}>{f.relativeTime(event.at, now)}</span>
                  {event.reason && <><br />{event.reason}</>}
                </span>
              </PrivateGuard></li>
              );
            })}
          </ul>
        )}
      {more && <button type="button" className="btn btn--ghost btn--sm" disabled={state === 'loading'} onClick={() => load(before)}>{P.activityMore}</button>}
    </section>
  );
}

export function LearningTopics(props: Parameters<typeof LearningTopicsContent>[0]) {
  return <PrivateGuard fields={[props.view, props.pathsRead]}><LearningTopicsContent {...props} /></PrivateGuard>;
}
