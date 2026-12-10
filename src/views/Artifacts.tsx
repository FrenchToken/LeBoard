import { subscribeStream } from '../lib/sharedStream';
import { PAGE_PATCH_SSE_EVENT, type PagePatchBroadcast } from '../../shared/leclicky';
import { isObserver } from '../lib/uiTelemetry';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { BookCheck, CircleAlert, ExternalLink, LayoutTemplate, Link2, LoaderCircle, Maximize2, Minimize2, PenLine, RefreshCw, ShieldAlert, TriangleAlert, X } from 'lucide-react';
import type { ArtifactDetail, ArtifactSummary } from '../../shared/artifacts';
import { api } from '../api';
import { Link, navigate, paths } from '../router';
import { failureText, useI18n } from '../i18n';
import { useNow, useResource, useVisibleInterval } from '../lib/hooks';
import { DocumentFollowController } from '../lib/documentFollow';
import { creatorBoardId, currentOf, detailKey, isLinkOnly, loopbackContent, projectLinks, questionState, readDetail, safeExternal, type Question } from '../lib/artifacts';
import { refreshCatalogue } from '../lib/catalogue';
import { answerPending } from '../lib/answerRoute';
import { isLesson, lessonCourseId, nativeDocumentOf, unreadableDocument } from '../lib/nativeDocument';
import { apprendreModel, belongsToLearn, conceptsOfSource, originUnspecified } from '../lib/knowledge';
import { ConceptLinks } from '../components/ConceptLinks';
import { useArtifactBridge } from '../lib/artifactBridge';
import { useViewportWidth } from '../lib/dockLayout';
import { companionStore, useCompanion } from '../state/companion';
import { PersonalFailed, PersonalLoading } from '../components/Personal';
import { useLibraryItemDelete } from '../components/LibraryDelete';
import { NativeRef, StateLabel } from '../components/ArtifactAnswer';
import { AskAssistant } from '../components/AskAssistant';
import { TalkToAgentButton } from '../components/TalkToAgent';
import { ArtifactLinkChip, PinButton, QuestionCard, readThisRevision, usePreference, useMarkReadOnOpen } from '../components/DocumentChrome';
import { Markdown } from '../components/Markdown';
import { NativeReader, usePublishDocument, type ReadingPlace } from './NativeReader';
import { documentOutputKind } from '../../shared/page-notes';
import { OutputVote } from '../components/OutputVote';
import { PageEnd, usePageEnd } from '../components/PageEnd';
import { usePrivateText } from '../lib/privacy';
import { ArtifactStatus } from '../components/ArtifactStatus';
import { observerLock, unlessObserver } from '../lib/observerLock';

/*
 * The document reader. A converted document is read natively, as one Board page
 * (NativeReader). A document not converted yet keeps its original layout in an
 * isolated frame, labelled as such, with the board's own controls beside it.
 * Lessons live in Courses: their library address still works and opens them
 * there. Opening a document reads it; it never sends a draft or starts a model.
 * The list beside it is in ArtifactsShell.tsx.
 */

/** One document, read beside the Artifacts list. The list is the way back, so the reader has none of its own. */
interface LibraryProps { id: string; query: string; silent?: boolean; after?: ReactNode; missing?: ReactNode; anchor?: string | null; unseen?: boolean; variant?: 'inbox' | 'artifact' }
export function ArtifactsView({ silent = false, ...props }: LibraryProps) {
  return <LibraryReading {...props} silent={silent} />;
}

/** One document in the library; a work explanation that names concepts of your knowledge links to them in Savoir, after its text. */
function LibraryReading({ id, query, silent = false, after, missing, anchor, unseen, variant }: LibraryProps) {
  const { t } = useI18n();
  const library = useLibrary();
  const courses = useResource('apprendre:courses', (_, signal) => api.courses(signal));
  const model = useMemo(() => apprendreModel(courses.data?.courses ?? null, library.data?.artifacts ?? null), [courses.data, library.data]);
  const artifact = model.registry.get(id) ?? null;
  const concepts = artifact && !belongsToLearn(artifact) ? conceptsOfSource(artifact, model.concepts) : [];
  const place: ReadingPlace = {
    ...libraryPlace(id, query, silent),
    anchor,
    unseen, variant,
    after: <>{concepts.length > 0 && <div className="ap-after"><ConceptLinks title={t.apprendre.sources.inSavoir} intro={t.artifacts.reader.inSavoirIntro} concepts={concepts} model={model} /></div>}{after}</>,
  };
  // A different revision is a different reading: its own state from the start.
  const revision = new URLSearchParams(query).get('revision') ?? '';
  return <DocumentReader key={`${id}|${revision}`} id={id} query={query} place={place} missing={missing} />;
}

/** The address of one document in the library, keeping what the reading needs. `read`: it opens here, not in Learn, and stays here. */
function libraryLink(id: string, options: Parameters<ReadingPlace['link']>[0], read: boolean): string {
  const query = new URLSearchParams();
  if (read) query.set('read', '1');
  if (options.question) query.set('question', options.question);
  if (options.revision) query.set('revision', options.revision);
  if (options.view) query.set('view', options.view);
  if (options.at) query.set('at', options.at);
  const search = query.toString();
  return paths.library(id, search ? `?${search}` : '');
}

function libraryPlace(id: string, query: string, silent: boolean): ReadingPlace {
  const read = new URLSearchParams(query).get('read') === '1';
  return {
    kind: 'library',
    back: null,
    // The list and the strip say what it is: no kind and no origin above the title.
    eyebrow: () => null,
    silent,
    link: options => libraryLink(id, options, read),
  };
}

const LIST_MS = 60_000;

function useLibrary() {
  const resource = useResource('artifacts', (_, signal) => api.artifacts(signal));
  useVisibleInterval(resource.refresh, LIST_MS);
  return resource;
}

/* ───────────── Reader ───────────── */

const IDLE_MS = 30_000;
const RUNNING_MS = 4_000;
const POSITION = 'question:';
/** Below this reader width, the document, the answer panel and the expanded assistant don't all fit: one side area at a time. */
const BOTH_MIN = 1180;

/** An element's width, followed as it resizes; 0 until measured. */
function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/**
 * One document, wherever it is read (the Library, or a course). The board's
 * own reading when the document has one; else its original layout, labelled
 * and explained. `?view=original` opens the original layout on purpose.
 */
export function DocumentReader({ id, query, place, missing }: { id: string; query: string; place: ReadingPlace; missing?: ReactNode }) {
  const { t } = useI18n();
  const r = t.artifacts.reader;
  const params = new URLSearchParams(query);
  const requested = params.get('revision');
  // The revision first read is the one this page stays on: polling never switches it under your draft.
  // Request ordering & follow() authority live in DocumentFollowController so an in-flight poll cannot re-pin an old revision after follow().
  const follower = useRef<DocumentFollowController | null>(null);
  follower.current ??= new DocumentFollowController(requested);
  const detail = useResource(detailKey(id, requested), async (_, signal) => {
    const ctrl = follower.current!;
    const ctx = ctrl.beginFetch(requested);
    const loaded = await readDetail(detailKey(id, ctx.revisionParam), signal);
    if (!ctrl.commitResponse(ctx, loaded.artifact.revision)) {
      throw new DOMException('Superseded by follow', 'AbortError');
    }
    return loaded;
  });
  // Seed `shown` on warm-cache hits where useResource returns cached data without running the loader.
  if (detail.data) follower.current.seedDisplayed(detail.data.artifact.revision);
  // A review running or an author send not settled yet: read again soon, so its receipt or reply shows.
  const running = detail.data ? answerPending(detail.data.attempts) : false;
  useVisibleInterval(detail.refresh, running ? RUNNING_MS : IDLE_MS);
  const library = useLibrary();
  const latest = library.data?.artifacts.find(item => item.id === id) ?? null;
  const onLibraryChange = useCallback(() => { library.refresh(); refreshCatalogue(); }, [library.refresh]);
  // #314, #608: his own writing makes a new revision; the reading follows it (null: the latest one).
  // Use detail.reload() (not refresh) so any in-flight poll is aborted immediately and a fresh authoritative fetch runs.
  const follow = useCallback((revision: string | null) => {
    follower.current!.requestFollow(requested, revision);
    detail.reload();
    onLibraryChange();
  }, [requested, detail.reload, onLibraryChange]);
  // Live SSE sync when an agent calls board_document(action: "patch_block") on this native document.
  useEffect(() => {
    return subscribeStream(
      '/api/live',
      event => {
        if (event.type !== PAGE_PATCH_SSE_EVENT) return;
        try {
          const payload = JSON.parse(event.data) as PagePatchBroadcast;
          if (payload?.kind === 'document' && payload.id === id) {
            follow(payload.revision ?? null);
          }
        } catch {
          // Ignore malformed event
        }
      },
      [PAGE_PATCH_SSE_EVENT],
    );
  }, [id, follow]);
  const privacy = usePrivateText([detail.data?.artifact.project === 'career' ? 'career' : null, detail.data?.artifact.title, detail.data?.artifact.summary]);

  if (privacy.masked) return <div className="view view--scroll"><p className="pages-viewer--empty">{t.privacy.content}</p></div>;

  if (!detail.data) {
    if (!detail.error) return <PersonalLoading />;
    if (detail.error.status === 404 && detail.error.code === 'ARTIFACT_DELETED') {
      const D = t.catalogue.deletion;
      return (
        <div className="view view--scroll">
          <div className="ppage">
            {place.back}
            <div className="agent-empty is-removed" data-removed-state="document">
              <h2>{D.removedHeading}</h2>
              <p>{D.removedDocument}</p>
              <p><Link to={paths.library(null, '?view=deleted')} className="btn btn--ghost btn--sm">{D.openDeleted}</Link></p>
            </div>
            {missing}
          </div>
        </div>
      );
    }
    if (detail.error.status === 404) {
      return <div className="view view--scroll"><div className="ppage">{place.back}<div className="agent-empty"><h2>{r.missing}</h2><p>{r.missingText}</p></div>{missing}</div></div>;
    }
    return <><PersonalFailed error={detail.error} onRetry={detail.reload} />{missing}</>;
  }
  const data = detail.data;
  // An old library address of a lesson: it opens in Courses, with the same question and revision.
  if (place.kind === 'library' && isLesson(data.artifact)) return <LessonRedirect artifact={data.artifact} query={query} />;

  const refreshError = detail.error ? failureText(detail.error, t) : null;
  const document = nativeDocumentOf(data);
  const wantsOriginal = params.get('view') === 'original';
  if (document && !wantsOriginal) {
    return <NativeReader detail={data} document={document} query={query} latest={latest} place={place} reload={detail.reload} refresh={detail.refresh}
      refreshError={refreshError} onLibraryChange={onLibraryChange} follow={follow} snapshotMeta={follower.current.lastCommitted} />;
  }
  return <ReaderBody detail={data} query={query} latest={latest} place={place} hasNative={document !== null} reload={detail.reload} refresh={detail.refresh}
    refreshError={refreshError} onLibraryChange={onLibraryChange} />;
}

/** Picks a course that actually lists the lesson (else Courses' "not in a course yet") and goes there, replacing the old address. */
function LessonRedirect({ artifact, query }: { artifact: ArtifactSummary; query: string }) {
  const { t } = useI18n();
  const courses = useResource('lesson-courses', (_, signal) => api.courses(signal));
  const settled = courses.data !== null || courses.error !== null;
  useEffect(() => {
    if (!settled) return;
    const courseId = lessonCourseId(artifact, courses.data?.courses ?? null);
    navigate(`${paths.lesson(courseId, artifact.id)}${query && query !== '?' ? query : ''}`, { replace: true });
  }, [settled, artifact, courses.data, query]);
  return <div className="view view--center" role="status"><p className="inline-icon muted"><LoaderCircle size={14} className="spin" aria-hidden="true" />{t.artifacts.lesson.opening}</p></div>;
}

function ReaderBody({ detail, query, latest, place, hasNative, reload, refresh, refreshError, onLibraryChange }: {
  detail: ArtifactDetail; query: string; latest: ArtifactSummary | null; place: ReadingPlace; hasNative: boolean; reload: () => void; refresh: () => void;
  refreshError: string | null; onLibraryChange: () => void;
}) {
  const { t, f } = useI18n();
  const r = t.artifacts.reader;
  const Q = t.artifacts.questions;
  const now = useNow();
  const artifact = detail.artifact;
  const docDeleteTarget = place.kind !== 'library' && place.variant !== 'inbox'
    ? { kind: 'document' as const, id: artifact.id, title: artifact.title }
    : null;
  const { contextMenuProps: headCtxProps, deleteButton: headDeleteBtn, menuElement: headDeleteMenu } = useLibraryItemDelete(docDeleteTarget, {
    onDeleted: () => { onLibraryChange(); navigate(paths.library()); },
  });
  useEffect(() => { if (place.variant === 'inbox' && !place.unseen && !isObserver()) void api.recordRead(`artifact:${artifact.id}`, artifact.revision, true).catch(() => {}); }, [artifact.id, artifact.revision, place.variant, place.unseen]);
  const pageEnd = usePageEnd({ key: `artifact:${artifact.id}`, version: artifact.revision, unseen: place.unseen });
  const [statusAnchor, setStatusAnchor] = useState<string | null>(null);
  const params = new URLSearchParams(query);
  const requested = params.get('revision');
  const [wide, setWide] = useState(false);
  const changed = useCallback(() => { refresh(); onLibraryChange(); }, [refresh, onLibraryChange]);
  const prefs = usePreference(artifact.id, changed);
  useMarkReadOnOpen(artifact, prefs.change, latest, requested, place.unseen);

  /*
   * One side area beside the document. When the assistant is expanded and the
   * reader has no room for both, the answer panel steps aside (kept mounted,
   * so nothing typed is lost) and a tab leads back to it, collapsing the
   * assistant; the assistant keeps its own draft and chat.
   */
  const companion = useCompanion();
  const viewport = useViewportWidth();
  const rootRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(rootRef);
  const assistantSide = companion.open && viewport >= 900 && width > 0 && width < BOTH_MIN;
  const sideTitle = useRef<HTMLHeadingElement>(null);
  function backToAnswer() {
    companionStore.setOpen(false);
    window.requestAnimationFrame(() => sideTitle.current?.focus());
  }

  // The question in the address, else where you left off, else the first.
  const fromPosition = artifact.position?.startsWith(POSITION) ? artifact.position.slice(POSITION.length) : null;
  const wanted = params.get('question') ?? fromPosition;
  const question: Question | null = detail.questions.find(item => item.id === wanted) ?? detail.questions[0] ?? null;
  // The revision shown and the question open in the panel, for the assistant's page line.
  usePublishDocument(place, artifact, query, question?.id ?? null);

  function select(nextId: string) {
    if (!detail.questions.some(item => item.id === nextId)) return;
    navigate(place.link({ question: nextId, revision: requested, view: hasNative ? 'original' : null, at: params.get('at') }), { replace: true });
    // A resume marker only; it never means read or learned.
    if (artifact.position !== POSITION + nextId) void api.artifactPreferences(artifact.id, { position: POSITION + nextId, revision: artifact.revision }).catch(() => undefined);
  }

  const newer = latest && latest.revision !== artifact.revision ? latest : null;
  const content = loopbackContent(detail.contentUrl);
  // A place in the original page, asked for by a part of the native reading: a plain fragment only.
  const at = params.get('at');
  const framed = content && at && /^[A-Za-z0-9_.:-]{1,120}$/.test(at) ? `${content.split('#')[0]}#${at}` : content;
  const external = safeExternal(artifact.externalUrl);
  const projects = projectLinks(artifact.links);
  const others = artifact.links.filter(link => link.kind !== 'project');
  const problems = detail.documentProblems ?? [];
  const nativeFailed = !hasNative && (problems.length > 0 || unreadableDocument(detail));

  return (
    <div ref={rootRef} className={`view areader${wide ? ' is-wide' : ''}${assistantSide && !wide ? ' is-assist' : ''}`}>
      <header className="areader__head" {...headCtxProps}>
        <div className="areader__top">
          {place.back}
          {place.trail}
          <span className={`akind akind--${artifact.kind}`}>{t.artifacts.kinds[artifact.kind]}</span>
          {originUnspecified(artifact) && <span className="tag" title={t.artifacts.library.originTagTitle.unspecified}>{t.artifacts.library.originTag.unspecified}</span>}
          {(content || hasNative) &&<span className="tag" title={t.artifacts.library.originalLayoutTitle}><LayoutTemplate size={11} aria-hidden="true" />{r.originalLayout}</span>}
          <span className="toolbar__spacer" />
          <TalkToAgentButton
            attachment={{
              id: `artifact:${artifact.id}`,
              kind: 'artifact',
              label: artifact.title,
              path: typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : paths.artifacts(artifact.id),
              pageId: artifact.id,
              summary: artifact.summary ?? undefined,
            }}
            className="btn btn--ghost btn--sm"
          />
          <AskAssistant subject={{ kind: 'artifact', id: artifact.id, revision: artifact.revision }} label={artifact.title} text={r.ask} title={r.askTitle} />
          <PinButton artifact={artifact} onChanged={changed} compact={false} />
          {place.variant !== 'inbox' && <button type="button" className={`btn btn--sm ${artifact.readAt ? 'btn--ghost' : 'btn--secondary'}`} disabled={prefs.busy} title={r.markReadTitle}
            aria-pressed={readThisRevision(artifact)} {...observerLock(t.workPage.readOnly)} onClick={unlessObserver(() => void prefs.change({ read: !readThisRevision(artifact) }))}>
            <BookCheck size={14} aria-hidden="true" />{readThisRevision(artifact) ? r.markUnread : r.markRead}
          </button>}
          {headDeleteBtn}
        </div>
        {headDeleteMenu}
        <h1 className="areader__title">{artifact.title}</h1>
        <p className="areader__meta">
          <span title={r.creatorTitle}>{r.creator} {artifact.creator ? <NativeRef provider={artifact.creator.provider} nativeId={artifact.creator.nativeId} /> : <span className="muted">{r.creatorUnknown}</span>}</span>
          {projects.map(link => <span key={link.id} className="areader__where">{link.label}</span>)}
          {artifact.readAt && <span title={f.fullDateTime(artifact.readAt)}>{r.readAt(f.relativeTime(artifact.readAt, now))}</span>}
          {others.length > 0 && <span className="areader__links" aria-label={r.links}>{others.map(link => <ArtifactLinkChip key={`${link.kind}:${link.id}`} link={link} />)}</span>}
        </p>
        {refreshError && <p className="anote anote--warn" role="status"><TriangleAlert size={13} aria-hidden="true" /><span>{refreshError}</span></p>}
        {hasNative && (
          <p className="anote anote--info" role="status"><LayoutTemplate size={13} aria-hidden="true" /><span>{r.originalLayoutNote}</span>
            <Link to={place.link({ revision: requested })} className="subtle-link">{r.backToNative}</Link></p>
        )}
        {nativeFailed && (
          <div className="anote anote--warn" role="status">
            <TriangleAlert size={13} aria-hidden="true" />
            <span>{r.nativeUnavailable}</span>
            <ul className="areader__problems">
              {problems.map(problem => <li key={problem}>{problem}</li>)}
              {problems.length === 0 && <li>{r.nativeUnreadable}</li>}
            </ul>
          </div>
        )}
        {newer && !requested && (
          <p className="anote anote--info" role="status"><CircleAlert size={13} aria-hidden="true" /><span>{r.newer}</span>
            <Link to={place.link({ revision: newer.revision })} className="subtle-link">{r.openNewer}</Link></p>
        )}
        {requested && newer && (
          <p className="anote anote--info" role="status"><CircleAlert size={13} aria-hidden="true" /><span>{r.older}</span>
            <Link to={place.link({})} className="subtle-link">{r.openLatest}</Link></p>
        )}
        {place.notes}
        <div className="areader__more">
          {artifact.warnings.length > 0 && (
            <details className="areader__notes"><summary><TriangleAlert size={12} aria-hidden="true" />{r.notes} ({artifact.warnings.length})</summary>
              <ul>{artifact.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></details>
          )}
          <Provenance detail={detail} latest={latest} place={place} />
        </div>
      </header>

      <div className="areader__body">
        <section className="areader__doc" aria-label={r.frameTitle(artifact.title)}>
          <ArtifactStatus key={artifact.id} artifactKey={`artifact:${artifact.id}`} onAnchor={anchor => {
            if(hasNative)navigate(`${place.link({view:null,revision:requested})}#${encodeURIComponent(anchor)}`);
            else setStatusAnchor(anchor);
          }} />
          <DocumentFrame detail={detail} content={framed && statusAnchor ? `${framed.split('#')[0]}#${encodeURIComponent(statusAnchor)}` : framed} rejected={detail.contentUrl !== null && content === null} external={external}
            currentQuestion={question?.id ?? null} onFocusQuestion={select} />
          {place.variant !== 'inbox' && <PageEnd key={`${artifact.id}@${artifact.revision}`} state={pageEnd}
            vote={<OutputVote kind={documentOutputKind(artifact.kind)} id={`artifact:${artifact.id}`} version={artifact.revision} />}
            onRead={read => { if (!requested || latest?.revision === artifact.revision) return prefs.change({ read }); }} />}
          {!assistantSide && (
            <button type="button" className="btn btn--ghost btn--sm areader__widen" aria-pressed={wide} onClick={() => setWide(value => !value)}>
              {wide ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}{wide ? r.narrow : r.widen}
            </button>
          )}
        </section>

        {assistantSide && !wide && (
          <button type="button" className="areader__return" title={r.backToAnswerTitle} onClick={backToAnswer}>
            <PenLine size={15} aria-hidden="true" />
            <span className="areader__return-text">{r.backToAnswer}</span>
            {question && <StateLabel state={questionState(question.id, detail.attempts, detail.drafts, currentOf(question, artifact.revision))} />}
            <span className="sr-only">. {r.backToAnswerTitle}</span>
          </button>
        )}

        <aside className="areader__side" aria-label={r.panel} hidden={wide || assistantSide}>
          <h2 ref={sideTitle} tabIndex={-1} className="areader__side-title">{Q.title}{detail.questions.length > 0 && <span className="agent-section__count">{detail.questions.length}</span>}</h2>
          {detail.questions.length === 0
            ? <div className="aquestions__none"><p>{Q.none}</p><p className="muted">{Q.noneText}</p></div>
            : <>
              {detail.questions.length > 1 && (
                <ul className="aquestions" aria-label={Q.list}>
                  {detail.questions.map((item, index) => (
                    <li key={item.id}>
                      <button type="button" className={`aquestion-pick${item.id === question?.id ? ' is-current' : ''}`} aria-current={item.id === question?.id ? 'true' : undefined}
                        onClick={() => select(item.id)}>
                        <span className="aquestion-pick__n">{index + 1}</span>
                        <span className="aquestion-pick__title">{item.title}</span>
                        <StateLabel state={questionState(item.id, detail.attempts, detail.drafts, currentOf(item, artifact.revision))} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {question && <QuestionCard key={question.id} detail={detail} question={question} reload={reload} />}
            </>}
          {place.after && <div className="areader__after">{place.after}</div>}
        </aside>
      </div>
    </div>
  );
}

/** Where this document comes from, exactly, and every revision kept: one click away, never in the reading space. */
function Provenance({ detail, latest, place }: { detail: ArtifactDetail; latest: ArtifactSummary | null; place: ReadingPlace }) {
  const { t, f } = useI18n();
  const r = t.artifacts.reader;
  const P = t.artifacts.native.provenance;
  const artifact = detail.artifact;
  const revisions = detail.revisions ?? [];
  const newest = latest?.revision ?? revisions[0]?.revision ?? artifact.revision;
  return (
    <details className="aprov aprov--inline">
      <summary>{r.provenance}</summary>
      <dl className="aprov__facts">
        <div><dt title={r.revisionTitle}>{r.provRevision}</dt><dd className="mono">{artifact.revision}</dd></div>
        <div><dt>{r.provId}</dt><dd className="mono">{artifact.id}</dd></div>
        <div><dt>{r.provRegistered}</dt><dd>{f.fullDateTime(artifact.registeredAt)}</dd></div>
        <div><dt>{r.provStorage}</dt><dd>{isLinkOnly(artifact) ? r.linkOnly : artifact.stored ? r.provStored : r.noContent}</dd></div>
        {artifact.creator?.nativeId && <div><dt>{r.provCreator}</dt><dd className="mono">{creatorBoardId(artifact.creator)}</dd></div>}
        {revisions.length > 0 && (
          <div><dt>{P.revisions}</dt><dd>
            <ol className="ndoc-revs">
              {revisions.map(item => (
                <li key={item.revision} className={`ndoc-rev${item.revision === artifact.revision ? ' is-shown' : ''}`}>
                  <span>{f.fullDateTime(item.registeredAt)}</span>
                  <span className="mono ndoc-rev__id" title={item.revision}>{item.revision.slice(0, 12)}</span>
                  <span className="muted">{P.questions(item.questionCount)}</span>
                  {item.revision === artifact.revision
                    ? <span className="tag">{P.shown}</span>
                    : <Link to={place.link({ revision: item.revision === newest ? null : item.revision })} className="subtle-link">{P.open}</Link>}
                </li>
              ))}
            </ol>
          </dd></div>
        )}
      </dl>
    </details>
  );
}

/**
 * `loading`: no load event yet. `settling`: loaded, waiting briefly for a bridge handshake (or a late CSP report)
 * before saying anything about the page. `blocked`: this tab's CSP refused the exact content origin.
 * `stalled`: no load event after a while; it may still come, nothing is claimed.
 */
type FramePhase = 'loading' | 'settling' | 'shown' | 'blocked' | 'stalled';
const SETTLE_MS = 1_500;
const STALL_MS = 20_000;

/** An enforced frame-src refusal of this exact content URL or origin, reported to the Board's own page. */
function blocksFrame(event: SecurityPolicyViolationEvent, src: string): boolean {
  if (event.disposition && event.disposition !== 'enforce') return false;
  const directive = event.effectiveDirective || event.violatedDirective;
  if (!directive.startsWith('frame-src') && !directive.startsWith('child-src')) return false;
  try {
    const blocked = new URL(event.blockedURI);
    return blocked.href === src || blocked.origin === new URL(src).origin;
  } catch { return false; }
}

/** The Board's resolved theme, followed as it changes (same rule as DocumentFigure and PageFrame). */
function subscribeBoardTheme(callback: () => void) {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}
const readBoardTheme = (): 'light' | 'dark' => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
const useBoardTheme = () => useSyncExternalStore(subscribeBoardTheme, readBoardTheme, () => 'light' as const);

/** The content address with the Board theme (`?theme=`): the content server applies the shared <BoardCanvas> theme engine. */
function themedContent(content: string, theme: 'light' | 'dark'): string {
  try { const url = new URL(content); url.searchParams.set('theme', theme); return url.toString(); }
  catch { return content; }
}

/** A deliberate full reload: the tab gets the Board's current page and policy. The draft guard asks first if anything is unsaved. */
function ReloadBoard({ primary }: { primary: boolean }) {
  const { t } = useI18n();
  const r = t.artifacts.reader;
  return (
    <button type="button" className={primary ? 'btn btn--primary btn--sm' : 'btn btn--ghost btn--sm'} title={r.reloadBoardTitle} onClick={() => window.location.reload()}>
      <RefreshCw size={13} aria-hidden="true" />{r.reloadBoard}
    </button>
  );
}

/**
 * The document as authored, on the separate local content server. Scripts may
 * run inside it; it gets no same-origin access, no Board credentials and no
 * way to submit for you. Its own inputs stay its own.
 */
function DocumentFrame({ detail, content, rejected, external, currentQuestion, onFocusQuestion }: {
  detail: ArtifactDetail; content: string | null; rejected: boolean; external: string | null; currentQuestion: string | null; onFocusQuestion: (questionId: string) => void;
}) {
  const { t } = useI18n();
  const r = t.artifacts.reader;
  const title = detail.artifact.title;
  const summary = detail.artifact.summary;
  const frame = useRef<HTMLIFrameElement>(null);
  // Optional: only a page that completes the handshake is treated as bridge-aware. Every other page stays legacy, untouched.
  const bridge = useArtifactBridge(frame, detail, onFocusQuestion, currentQuestion);

  // Each address and each retry is its own load: its phase starts over, never inherited from the previous one.
  // A Board theme change is a new load too: the document is served again in the matching theme.
  const theme = useBoardTheme();
  const src = content ? themedContent(content, theme) : null;
  const [attempt, setAttempt] = useState(0);
  const frameKey = `${src ?? ''}#${theme}#${attempt}`;
  const [state, setState] = useState<{ key: string; phase: FramePhase }>({ key: frameKey, phase: 'loading' });
  const phase: FramePhase = state.key === frameKey ? state.phase : 'loading';
  const watched = useRef({ key: frameKey, content: src });
  watched.current = { key: frameKey, content: src };
  const blockedKey = useRef<string | null>(null);

  // Registered before the frame can navigate: a CSP report is queued as a task, after this commit.
  useLayoutEffect(() => {
    function onViolation(event: SecurityPolicyViolationEvent) {
      const { key, content: src } = watched.current;
      if (!src || !blocksFrame(event, src)) return;
      blockedKey.current = key;
      setState({ key, phase: 'blocked' });
    }
    document.addEventListener('securitypolicyviolation', onViolation);
    return () => document.removeEventListener('securitypolicyviolation', onViolation);
  }, []);

  useEffect(() => {
    if (!content) return;
    const timer = window.setTimeout(() => setState(prev => (prev.key === frameKey && prev.phase !== 'loading' ? prev : { key: frameKey, phase: 'stalled' })), STALL_MS);
    return () => window.clearTimeout(timer);
  }, [content, frameKey]);

  useEffect(() => {
    if (phase !== 'settling') return;
    const timer = window.setTimeout(() => setState(prev => (prev.key === frameKey && prev.phase === 'settling' ? { key: frameKey, phase: 'shown' } : prev)), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [phase, frameKey]);

  function onLoad(key: string) {
    // A blocked frame still fires load (on the browser's error page): that is not the document.
    // If the report comes after this load instead, it still wins: `settling` says nothing about the page meanwhile.
    if (blockedKey.current === key) return;
    setState(prev => (prev.key === key && prev.phase === 'blocked' ? prev : { key, phase: 'settling' }));
    bridge.onLoad();
  }

  if (content) {
    const loaded = phase === 'settling' || phase === 'shown';
    let note: ReactNode = <p className="aframe__note" aria-hidden="true" />;
    if (phase === 'stalled') {
      note = (
        <p className="aframe__note is-warn" role="status"><CircleAlert size={12} aria-hidden="true" /><span>{r.frameStalled}</span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAttempt(value => value + 1)}>{r.retryFrame}</button>
          <ReloadBoard primary={false} /></p>
      );
    } else if (loaded && bridge.status === 'connected') {
      note = <p className="aframe__note is-connected" role="status"><Link2 size={12} aria-hidden="true" /><span>{r.frameConnected}</span></p>;
    } else if (phase === 'shown') {
      note = (
        <p className="aframe__note"><CircleAlert size={12} aria-hidden="true" /><span>{r.frameNote}{' '}
          <button type="button" className="subtle-link aframe__blank" title={r.reloadBoardTitle} onClick={() => window.location.reload()}>{r.frameBlank}</button></span></p>
      );
    }
    return (
      <div className="aframe">
        {phase !== 'blocked' && note}
        <div className="aframe__box">
          {phase === 'blocked'
            ? (
              <div className="aframe__blocked" role="alert">
                <ShieldAlert size={22} aria-hidden="true" />
                <h3>{r.frameBlockedTitle}</h3>
                <p>{r.frameBlocked}</p>
                <ReloadBoard primary />
              </div>
            )
            : <>
              {!loaded && <p className="aframe__loading" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{r.loadingFrame}</p>}
              <iframe key={frameKey} ref={frame} className="aframe__frame" src={src ?? undefined} title={r.frameTitle(title)} sandbox="allow-scripts" referrerPolicy="no-referrer"
                allow="fullscreen" allowFullScreen loading="eager" onLoad={() => onLoad(frameKey)} />
            </>}
        </div>
      </div>
    );
  }
  return (
    <div className="aframe aframe--empty">
      {rejected && <p className="anote anote--danger" role="alert"><X size={13} aria-hidden="true" /><span>{r.frameRejected}</span></p>}
      <p className="aframe__missing">{external ? r.linkOnly : r.noContent}</p>
      {summary && <Markdown text={summary} className="aframe__summary" />}
      {external && <a href={external} className="btn btn--secondary btn--sm" target="_blank" rel="noreferrer noopener" title={r.externalTitle}><ExternalLink size={13} aria-hidden="true" />{r.openExternal}</a>}
    </div>
  );
}
