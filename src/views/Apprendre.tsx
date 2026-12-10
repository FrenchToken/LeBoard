import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react';
import {
  ArrowLeft, ArrowRight, CircleAlert, CirclePlay, ExternalLink, FileText, Globe, Mic, Newspaper, TriangleAlert,
} from 'lucide-react';
import type { ArtifactSummary } from '../../shared/artifacts';
import { api } from '../api';
import { NightLearn } from '../components/NightLearn';
import { Link, Redirect, paths, readingQuery, type ApprendreTab, type ReadingOptions } from '../router';
import { failureText, useI18n, type Messages } from '../i18n';
import { useResource, useVisibleInterval, type Resource } from '../lib/hooks';
import { usePrivateDisplay } from '../lib/privacy';
import { safeExternal } from '../lib/artifacts';
import { courseSubtitle } from '../lib/nativeDocument';
import { learningAxes } from '../lib/learningAxes';
import { resolveTopicId, treeAxisConfig } from '../lib/libraryTree';
import { CoursesMain } from './CoursesTab';
import { MockRoundsMain } from './MockRounds';
import { ActivityFeed, LearningTopics, TopicsMain, topicTreeNodes, type PathsRead } from './Topics';
import {
  apprendreModel, belongsToLearn, collectionOf, conceptsOfSource, isSynthesis, readingParams, sourceOrigin, synthesisHome,
  type ApprendreModel, type KnowledgeConcept, type SourceCollection, type SourceType,
} from '../lib/knowledge';
import { usePublishPage } from '../lib/pageContext';
import { useCompanion } from '../state/companion';
import { ASSISTANT_PANEL } from '../lib/features';
import { columnBounds, useColumnWidth, useFolded } from '../lib/columns';
import { ColumnLayout, NarrowFoldButton } from '../components/ColumnLayout';
import { useViewportWidth } from '../lib/dockLayout';
import { KnowledgeTree, documentNode, type TreeNode, type TreeText } from '../components/KnowledgeTree';
import { PersonalFailed, PersonalLoading } from '../components/Personal';
import { ConceptLinks } from '../components/ConceptLinks';
import { DocumentReader } from './Artifacts';
import { LearningView } from './Learning';
import { LearnOverview, type OverviewInputs } from './LearnOverview';
import { ProfileNotice, useProfile } from '../components/ProfilePrinciples';
import { subscribeLibraryDeletion } from '../components/LibraryDelete';
import type { ReaderHere, ReadingPlace } from './NativeReader';
import '../styles/apprendre.css';

/*
 * Apprendre: one learning space, two tabs, one tree (agora 2026-10-25,
 * tours 10–12, D19–D25; #292).
 *
 * - Overview (route `progres`, where Learn opens): the main Learning page.
 *   Its first screen holds the radar, the goal of the week, NOW, what waits
 *   for him and since yesterday (#275, #292); everything else (plan,
 *   resources, improve next, this week, the library, topics being learned,
 *   recent changes, skills by axis, attempts) sits in one "More" fold.
 * - Topics (route `savoir`): the Tutor's theme tree by axis, or one path's
 *   steps; a topic page shows its home document, its path steps and its
 *   sources (Topics.tsx, contract 29/10). Old concept IDs redirect to topics.
 * - Both tabs show the same left bar: the topic tree (#292).
 * - Sources is not a tab any more (#292): the Library lists the sources, and
 *   `/apprendre/sources` opens it. A collection or a document still opens
 *   here, in the board's own reader (the Library sends external sources
 *   here), with its own outline on the left.
 *
 * The tree hugs the app's sidebar; the reading column follows it at a
 * reading measure; a document's own contents take the right margin only
 * when there is room. Below 880px of page, or with the side assistant open,
 * the tree folds behind a toggle. Every number and name is read from the
 * API; nothing here scores, ranks or writes.
 */

const COURSES_MS = 5 * 60_000;
const LIBRARY_MS = 60_000;
/** The page is too narrow for the tree beside the reading below this width: it folds. */
const FOLD_BELOW = 880;
/** Reading width from which a document's own contents sit in the right margin: 68ch, its gutters, a 220px margin. */
const MARGIN_FROM = 1010;

/**
 * Where you were in each tab, for this visit: a tab opens where you left it,
 * and the tab you are on opens its first page.
 */
const lastPlace = new Map<ApprendreTab, string>();
const tabRoot = (tab: ApprendreTab) => (tab === 'savoir' ? paths.savoir() : tab === 'tests-blancs' ? paths.mockRounds() : tab === 'cours' ? paths.courseList() : paths.progres());
/** Learn's tabs, in order (#292: no Sources tab). */
const TABS = ['progres', 'cours', 'tests-blancs', 'savoir'] as const;

export function ApprendreView({ tab, id, sub, query }: { tab: ApprendreTab | null; id: string | null; sub: string | null; query: string }) {
  // Learn opens on its main page (contract 29/10, #292).
  if (tab === null) return <Redirect to={paths.progres()} />;
  // The old Sources tab: the Library lists the sources now (#292).
  if (tab === 'sources' && !id) return <Redirect to={paths.library()} />;
  return <Space tab={tab} id={id} sub={sub} query={query} />;
}

/** The open document's sections, as its reader gives them, for the tree. */
interface Live extends ReaderHere { docId: string }

function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

function Space({ tab, id, sub, query }: { tab: ApprendreTab; id: string | null; sub: string | null; query: string }) {
  const { t } = useI18n();
  const A = t.apprendre;
  const courses = useResource('apprendre:courses', (_, signal) => api.courses(signal));
  useVisibleInterval(courses.refresh, COURSES_MS);
  const library = useResource('apprendre:artifacts', (_, signal) => api.artifacts(signal));
  useVisibleInterval(library.refresh, LIBRARY_MS);
  const model = useMemo(() => apprendreModel(courses.data?.courses ?? null, library.data?.artifacts ?? null), [courses.data, library.data]);
  const ready = courses.data !== null && library.data !== null;
  const settled = (courses.data !== null || courses.error !== null) && (library.data !== null || library.error !== null);

  const [live, setLive] = useState<Live | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const width = useElementWidth(root);
  const companion = useCompanion();
  const desktop = useViewportWidth() > 860;
  const bounds = columnBounds('learn', useColumnWidth('learn'), width || Infinity);
  // The header follows the same width and fold bounds as the tree below it.
  const forced = desktop ? bounds.forced : (ASSISTANT_PANEL && companion.open) || (width > 0 && width < FOLD_BELOW);
  const userFolded = useFolded('learn');
  const folded = forced || userFolded;

  // The Tutor's theme tree and paths (C1, C4): Topics, the topic pages and Progress read them.
  const rawTree = useResource('apprendre:library-tree', (_, signal) => api.libraryTree(signal));
  const tree = { ...rawTree, data: usePrivateDisplay(rawTree.data) };
  useVisibleInterval(tree.refresh, LIBRARY_MS);
  const pathList = useResource('apprendre:library-paths', (_, signal) => api.libraryPaths(signal));
  useVisibleInterval(pathList.refresh, LIBRARY_MS);
  const pathsKey = pathList.data ? `apprendre:library-path-views:${JSON.stringify(pathList.data.paths.map(item => [item.id, item.revision]))}` : null;
  const pathViews = useResource(pathsKey, async () => {
    const ids = pathList.data?.paths.map(item => item.id) ?? [];
    const results = await Promise.allSettled(ids.map(item => api.libraryPath(item)));
    const read: PathsRead = { views: [], failed: [] };
    results.forEach((result, index) => (result.status === 'fulfilled' ? read.views.push(result.value) : read.failed.push(ids[index])));
    return read;
  });
  // C1: the radar's axes are the tree's axes. Before the first import, the provisional file.
  const radarAxes = useMemo(() => (tree.data?.tree ? treeAxisConfig(tree.data.tree) : learningAxes), [tree.data]);
  const artifacts = library.data?.artifacts ?? [];
  // #526: Board pages, read for the topic page (a home that is a page; steps that use a page naming the topic).
  const pageList = useResource('apprendre:pages', (_, signal) => api.pages(signal));
  useVisibleInterval(pageList.refresh, LIBRARY_MS);
  const pages = pageList.data?.pages ?? [];
  useEffect(() => subscribeLibraryDeletion(() => {
    courses.refresh();
    library.refresh();
    rawTree.refresh();
    pathList.refresh();
    pathViews.refresh();
    pageList.refresh();
  }), [courses.refresh, library.refresh, rawTree.refresh, pathList.refresh, pathViews.refresh, pageList.refresh]);
  const topicId = tab === 'savoir' && id && tree.data ? resolveTopicId(tree.data, id) : null;

  const axis = tab === 'progres' ? new URLSearchParams(query).get('axe') : null;
  const openEveningQuiz = tab === 'progres' && (
    new URLSearchParams(query).get('evening') === '1'
    || (typeof window !== 'undefined' && window.location.hash === '#evening-quiz')
  );
  useEffect(() => { lastPlace.set(tab, window.location.pathname + window.location.search); }, [tab, id, sub, query]);
  // One left bar on both tabs (#292): the topic tree. A source read here keeps its own outline.
  const bar = tab === 'sources' ? 'sources' : 'savoir';
  const nodes = useMemo(() => (tab === 'sources' ? sourceNodes(model, id, sub, live, t) : topicTreeNodes(tree.data, topicId, t)),
    [tab, model, id, sub, live, t, tree.data, topicId]);
  const text = useMemo<TreeText>(() => ({
    label: A.tree.label[bar], toggle: A.tree.toggle[bar], show: A.tree.show, hide: A.tree.hide,
    loading: t.artifacts.tree.loading, failed: t.artifacts.tree.failed, noChildren: t.artifacts.tree.noSections,
    count: (n, node) => (node.variant === 'group' ? (bar === 'savoir' ? A.topics.count(n) : A.tree.documents(n)) : t.artifacts.tree.questions(n)),
  }), [A, t, bar]);

  // The Overview (#264) reads what the tabs already read: no request of its own.
  const attempts = useMemo(() => (courses.data ? courses.data.courses.flatMap(course => course.attempts) : null), [courses.data]);
  const sourceDocs = useMemo(() => {
    const seen = new Map<string, ArtifactSummary>();
    for (const collection of model.collections) for (const doc of collection.docs) if (doc.artifact) seen.set(doc.id, doc.artifact);
    for (const artifact of model.isolated) seen.set(artifact.id, artifact);
    return [...seen.values()];
  }, [model]);
  // #460: his principles, read once for the Overview's band and the header's notice.
  const profile = useProfile();
  const overviewInputs: OverviewInputs = {
    profile, tree: tree.data, documents: library.data?.artifacts ?? null, attempts, sources: sourceDocs, pathList: pathList.data?.paths ?? [], openEveningQuiz,
  };

  const failure = courses.error ?? library.error;
  let main: ReactNode;
  if (tab === 'progres') {
    main = <LearningView skillId={id} embedded axis={axis} link={skillId => paths.progres(skillId)} axes={radarAxes}
      overview={context => <LearnOverview {...context} inputs={overviewInputs} />}
      before={<><LearningTopics view={tree.data} pathsRead={pathViews.data} artifacts={artifacts} pages={pages} /><NightLearn /><ActivityFeed /></>} />;
  } else if (tab === 'cours') {
    main = <CoursesMain courses={courses} collectionIds={new Set(model.collections.map(collection => collection.id))} />;
  } else if (tab === 'tests-blancs') {
    main = <MockRoundsMain tree={tree.data} />;
  } else if (tab === 'sources') {
    main = <SourcesMain model={model} ready={ready} settled={settled} library={library} id={id} sub={sub} query={query} onLive={setLive} />;
  } else {
    main = <TopicsMain tree={tree} pathList={pathList.data?.paths ?? []} pathsRead={pathViews.data} artifacts={artifacts} pages={pages} id={id} query={query} />;
  }
  // A document in its collection opens at once; one segment may be a collection or a resource: known once the space is read.
  if (!settled && failure === null && tab === 'sources' && !sub) main = <PersonalLoading />;
  if (settled && !courses.data && !library.data && tab === 'sources') main = <PersonalFailed error={failure} onRetry={() => { courses.reload(); library.reload(); }} />;

  return (
    <div ref={root} className={`view ap${folded ? ' is-folded' : ''}`} style={desktop ? { '--ap-tree': `${bounds.width}px` } as CSSProperties : undefined}>
      <header className="ap__bar">
        <p className="ap__title">{!forced && <NarrowFoldButton column="learn" controls="ap-tree" className="ap__fold" />}{A.title}</p>
        <nav className="ap__tabs" aria-label={A.tabsLabel}>
          {TABS.map(value => (
            <Link key={value} to={value === tab ? tabRoot(value) : lastPlace.get(value) ?? tabRoot(value)}
              className={`ap__tab${tab === value ? ' is-current' : ''}`} aria-current={tab === value ? 'page' : undefined} title={A.tabTitles[value]}>
              {A.tabs[value]}
            </Link>
          ))}
        </nav>
        <div className="ap__notes">
          {failure && (courses.data || library.data) && (
            <p className="ap__warn" role="status" title={failureText(failure, t)}><TriangleAlert size={14} aria-hidden="true" />{A.partial}</p>
          )}
          {/* #460: no principle to show (missing profile, failed read): said here, so Learn's first screen keeps its room. */}
          {tab === 'progres' && <ProfileNotice resource={profile} />}
        </div>
      </header>
      <ColumnLayout column="learn" className="ap__body" side={
        <aside id="ap-tree" className="ap__tree">
          {/* One topic tree for both tabs (#292): it keeps its open rows across them. A source's outline is its own tree. */}
          <KnowledgeTree key={bar} nodes={nodes} text={text} empty={settled ? undefined : A.loading} folded={folded} />
        </aside>}>
        <div className="ap__main">{main}</div>
      </ColumnLayout>
    </div>
  );
}

/* ───────────── The trees ───────────── */

function attemptCount(collection: SourceCollection, artifactId: string): number {
  return collection.course.attempts.filter(attempt => attempt.artifactId === artifactId).length;
}

/** Which document a Sources address opens, and in which collection: `/sources/:collection/:doc`, or `/sources/:doc` (its first collection, if any). */
function sourcePlace(model: ApprendreModel, id: string | null, sub: string | null): { collection: SourceCollection | null; docId: string | null } {
  if (!id) return { collection: null, docId: null };
  if (sub) return { collection: model.collections.find(item => item.id === id) ?? null, docId: sub };
  if (model.collections.some(item => item.id === id)) return { collection: model.collections.find(item => item.id === id) ?? null, docId: null };
  return { collection: collectionOf(model.collections, id), docId: id };
}

function sourceNodes(model: ApprendreModel, id: string | null, sub: string | null, live: Live | null, t: Messages): TreeNode[] {
  const A = t.apprendre;
  const place = sourcePlace(model, id, sub);
  const here = (docId: string) => (live && live.docId === docId ? live : undefined);
  const collections: TreeNode = {
    id: 'g:collections', label: A.tree.collections, variant: 'group', open: true,
    children: model.collections.map(collection => ({
      id: `c:${collection.id}`, label: collection.label, title: collection.title, to: paths.sources(collection.id),
      hint: A.tree.parts(collection.docs.length, collection.unit),
      current: place.collection?.id === collection.id && place.docId === null ? 'page' : undefined,
      children: collection.docs.map(doc => {
        const current = place.collection?.id === collection.id && place.docId === doc.id;
        return documentNode({
          key: `d:${collection.id}:${doc.id}`, id: doc.id, artifact: doc.artifact, title: doc.title, link: paths.sources(collection.id, doc.id),
          attempts: attemptCount(collection, doc.id), current, here: current ? here(doc.id) : undefined, missing: t.artifacts.tree.unavailable,
        });
      }),
    })),
  };
  const isolated: TreeNode = model.isolated.length
    ? {
      id: 'g:isolated', label: A.tree.isolated, variant: 'group', open: true,
      children: model.isolated.map(artifact => {
        const current = place.collection === null && place.docId === artifact.id;
        return documentNode({
          key: `i:${artifact.id}`, id: artifact.id, artifact, title: artifact.title, link: paths.sources(artifact.id), attempts: 0, current,
          here: current ? here(artifact.id) : undefined, missing: t.artifacts.tree.unavailable,
        });
      }),
    }
    : { id: 'g:isolated', label: A.tree.isolated, variant: 'group', hint: A.tree.none };
  return [collections, isolated];
}

/* ───────────── Sources ───────────── */

function SourcesMain({ model, ready, settled, library, id, sub, query, onLive }: {
  model: ApprendreModel; ready: boolean; settled: boolean; library: Resource<{ artifacts: ArtifactSummary[] }>;
  id: string | null; sub: string | null; query: string; onLive: Dispatch<SetStateAction<Live | null>>;
}) {
  const place = sourcePlace(model, id, sub);
  if (!id) return <Redirect to={paths.library()} />;
  if (place.docId === null && place.collection) return <CollectionPage collection={place.collection} model={model} />;
  const docId = place.docId ?? id;
  /*
   * Only the library says what a document is: until it is read, the document
   * waits; when it cannot be read, its error and a retry, never a guess from a
   * course's copy. A library read once stays the reference while it refreshes.
   */
  if (!library.data) return library.error ? <PersonalFailed error={library.error} onRetry={library.reload} /> : <PersonalLoading />;
  const known = model.registry.get(docId);
  const reading = `${readingQuery(readingParams(query))}${window.location.hash}`;
  // A consolidated page is read in Savoir under the concept that shows it, else in Documents; work and unspecified documents in Documents.
  if (known && isSynthesis(known)) {
    const home = synthesisHome(known, library.data.artifacts);
    return <Redirect to={home ? `${paths.savoir(home)}${reading}` : `${paths.library(docId)}${reading}`} />;
  }
  if (known && !belongsToLearn(known)) return <Redirect to={`${paths.library(docId)}${reading}`} />;
  // A document opens at once; its collection joins when the courses are read.
  const revision = new URLSearchParams(query).get('revision') ?? '';
  return <SourceDocument key={`${docId}|${revision}`} docId={docId} collection={place.collection} asked={sub ? id : null} model={model} ready={ready && settled} query={query} onLive={onLive} />;
}

/** One collection: its title and line, its documents in order, and the concepts they feed. */
function CollectionPage({ collection, model }: { collection: SourceCollection; model: ApprendreModel }) {
  const { t } = useI18n();
  const S = t.apprendre.sources;
  const subtitle = courseSubtitle(collection.course.summary);
  const concepts = collection.course.concepts.map(concept => model.conceptById.get(concept.id)).filter((item): item is KnowledgeConcept => item !== undefined);
  usePublishPage({ kind: 'courses', query: '', courseId: collection.id, artifactId: null, revision: collection.course.revision, questionId: null }, null, { [collection.id]: collection.title });
  return (
    <div className="view view--scroll apage-view">
      <div className="apage">
        <header className="apage__head">
          <p className="ap-label ap-label--source"><span className="ap-kind"><FileText size={14} aria-hidden="true" />{S.collection}</span>
            <span className="ap-label__where">{t.apprendre.tree.parts(collection.docs.length, collection.unit)}</span></p>
          <h1 className="apage__title">{collection.title}</h1>
          {subtitle && <p className="apage__lead">{subtitle}</p>}
          {collection.course.warnings.map(warning => <p key={warning} className="cnote"><CircleAlert size={14} aria-hidden="true" />{warning}</p>)}
        </header>
        <ol className="clessons">
          {collection.docs.map((doc, index) => (
            <CollectionDocRow key={doc.id} collectionId={collection.id} doc={doc} index={index} questionsLabel={doc.artifact ? S.questions(doc.artifact.questionCount) : t.artifacts.tree.unavailable} />
          ))}
        </ol>
        {concepts.length > 0 && <ConceptLinks title={S.collectionConcepts} concepts={concepts} model={model} />}
      </div>
    </div>
  );
}

const SOURCE_ICONS: Record<SourceType, typeof CirclePlay> = { video: CirclePlay, paper: FileText, podcast: Mic, article: Newspaper, link: Globe };

/** « Source · vidéo », where it sits in its collection, and its original. Kind and original only from the address its author declared. */
function SourceLabel({ artifact, collection }: { artifact: ArtifactSummary; collection: SourceCollection | null }) {
  const { t } = useI18n();
  const S = t.apprendre.sources;
  const origin = sourceOrigin(artifact);
  const Icon = origin ? SOURCE_ICONS[origin.type] : FileText;
  const index = collection ? collection.docs.findIndex(doc => doc.id === artifact.id) : -1;
  const href = safeExternal(origin?.url ?? null);
  return (
    <p className="ndoc__eyebrow ap-label ap-label--source">
      <span className="ap-kind"><Icon size={14} aria-hidden="true" />{S.label}{origin && <> · {S.kinds[origin.type]}</>}</span>
      {collection && index >= 0 && (
        <Link to={paths.sources(collection.id)} className="ap-label__where" title={collection.title}>{collection.label} · {S.position(index + 1, collection.docs.length)}</Link>
      )}
      {href && (
        <a href={href} className="ap-label__original" target="_blank" rel="noreferrer noopener" title={S.originalTitle}>
          {S.original}<ExternalLink size={12} aria-hidden="true" />
        </a>
      )}
    </p>
  );
}

/** Previous and next documents of the collection: two plain links on a hairline. */
function SourceSteps({ collection, docId }: { collection: SourceCollection; docId: string }) {
  const { t } = useI18n();
  const S = t.apprendre.sources;
  const index = collection.docs.findIndex(doc => doc.id === docId);
  if (index < 0 || collection.docs.length < 2) return null;
  const previous = collection.docs[index - 1] ?? null;
  const next = collection.docs[index + 1] ?? null;
  return (
    <nav className="nlesson-steps" aria-label={collection.title}>
      {previous
        ? (
          <Link to={paths.sources(collection.id, previous.id)} className="nlesson-step nlesson-step--prev" rel="prev">
            <span className="nlesson-step__dir"><ArrowLeft size={14} aria-hidden="true" />{S.previous}</span>
            <span className="nlesson-step__title">{previous.title}</span>
          </Link>
        )
        : <span className="nlesson-step is-empty" aria-hidden="true" />}
      <span className="nlesson-steps__of">{S.position(index + 1, collection.docs.length)}</span>
      {next
        ? (
          <Link to={paths.sources(collection.id, next.id)} className="nlesson-step nlesson-step--next" rel="next">
            <span className="nlesson-step__dir">{S.next}<ArrowRight size={14} aria-hidden="true" /></span>
            <span className="nlesson-step__title">{next.title}</span>
          </Link>
        )
        : <span className="nlesson-step is-empty" aria-hidden="true" />}
    </nav>
  );
}

/**
 * Tells the tree the open document's sections and the one being read. The
 * reader asks for a navigation column; Apprendre's column is the shared tree,
 * outside the reader, so this only reports, when something changed.
 */
function LiveSections({ docId, here, onLive }: { docId: string; here: ReaderHere; onLive: Dispatch<SetStateAction<Live | null>> }) {
  const go = useRef(here.go);
  go.current = here.go;
  const key = JSON.stringify([docId, here.section, here.sections.map(section => [section.id, section.text, section.questions])]);
  useEffect(() => {
    onLive({ docId, sections: here.sections, section: here.section, go: blockId => go.current(blockId) });
    // Only when the sections or the place change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => () => onLive(current => (current?.docId === docId ? null : current)), [docId, onLive]);
  return null;
}

/** A source read with the board's reader, in its collection when it has one. */
function SourceDocument({ docId, collection, asked, model, ready, query, onLive }: {
  docId: string; collection: SourceCollection | null; asked: string | null; model: ApprendreModel; ready: boolean; query: string;
  onLive: Dispatch<SetStateAction<Live | null>>;
}) {
  const { t } = useI18n();
  const S = t.apprendre.sources;
  const artifact = model.documents.find(item => item.id === docId) ?? null;
  const concepts = artifact ? conceptsOfSource(artifact, model.concepts) : [];
  const link = (options: ReadingOptions) => (collection ? paths.sources(collection.id, docId, options) : paths.sources(docId, null, options));
  const place: ReadingPlace = {
    kind: 'course',
    courseId: collection?.id ?? null,
    courseTitle: collection?.title ?? null,
    back: <Link to={collection ? paths.sources(collection.id) : paths.library()} className="btn btn--ghost btn--sm areader__back"><ArrowLeft size={15} aria-hidden="true" />{collection?.label ?? S.back}</Link>,
    notes: ready && asked && !collection ? <p className="anote anote--info" role="status"><CircleAlert size={13} aria-hidden="true" /><span>{S.collectionMissing}</span></p> : undefined,
    link,
    nav: here => <LiveSections docId={docId} here={here} onLive={onLive} />,
    margin: MARGIN_FROM,
    eyebrow: (_, shown) => <SourceLabel artifact={shown} collection={collection} />,
    after: (concepts.length > 0 || collection) && (
      <div className="ap-after">
        {concepts.length > 0 && <ConceptLinks title={S.inSavoir} intro={S.inSavoirIntro} concepts={concepts} model={model} />}
        {collection && <SourceSteps collection={collection} docId={docId} />}
      </div>
    ),
  };
  return <DocumentReader id={docId} query={query} place={place} />;
}

function CollectionDocRow({ collectionId, doc, index, questionsLabel }: {
  collectionId: string; doc: SourceCollection['docs'][number]; index: number; questionsLabel: string;
}) {
  return (
    <li className={`clesson${doc.artifact ? '' : ' is-removed'}`} data-removed={doc.artifact ? undefined : 'true'}>
      <span className="clesson__n" aria-hidden="true">{index + 1}</span>
      <span className="clesson__body">
        {doc.artifact
          ? <Link to={paths.sources(collectionId, doc.id)} className="clesson__title">{doc.title}</Link>
          : <span className="clesson__title is-missing"><span className="mono">{doc.id}</span></span>}
      </span>
      <span className="clesson__meta">{questionsLabel}</span>
    </li>
  );
}
