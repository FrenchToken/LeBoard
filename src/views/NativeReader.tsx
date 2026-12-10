import { WrittenFor } from '../components/WrittenFor';
import { useDocumentViews } from '../lib/conceptViews';
import { isObserver } from '../lib/uiTelemetry';
import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { BookCheck, CircleAlert, GitPullRequestDraft, History, LayoutTemplate, ListTree, Lock, LockOpen, MessageSquarePlus, Minus, Sparkle, TriangleAlert, X } from 'lucide-react';
import { parisDay } from '../lib/workBrief';
import type { ArtifactAttempt, ArtifactDetail, ArtifactSummary } from '../../shared/artifacts';
import type { DocumentBlock, NativeDocument } from '../../shared/native-documents';
import { api } from '../api';
import { Link, navigate, paths } from '../router';
import { useI18n } from '../i18n';
import { useNow } from '../lib/hooks';
import { attemptState, creatorBoardId, currentOf, isLinkOnly, newestFirst, projectLinks, questionState, type Question } from '../lib/artifacts';
import {
  BLOCK_MARKER, BLOCK_TYPES, QUESTION_MARKER, blockAnchor, documentLinks, documentSections, gateOf, gatesOf, noteReadingTime, openedAids, originalUrl, orphanAttempts, outlineOf,
  questionAnchor, resumeBlock, sectionAnchor, findAnchor, sectionOf, unplacedQuestions, type AidText, type DocSection, type Gates, type LockedRun, type OutlineItem,
} from '../lib/nativeDocument';
import { isExternalSource, originUnspecified } from '../lib/knowledge';
import type { LinkResolver } from '../components/Markdown';
import { documentPageRef, usePublishPage, useHash } from '../lib/pageContext';
import { AskAssistant } from '../components/AskAssistant';
import { TalkToAgentButton } from '../components/TalkToAgent';
import { NativeRef, StateLabel } from '../components/ArtifactAnswer';
import { ArtifactLinkChip, PinButton, QuestionCard, readThisRevision, usePreference, useMarkReadOnOpen } from '../components/DocumentChrome';
import { DocumentImage, DocumentOriginal, DocumentVideo } from '../components/DocumentMedia';
import { DocumentFigure } from '../components/DocumentFigure';
import { AidLadder } from '../components/AidLadder';
import { Markdown } from '../components/Markdown';
import { NotesMargin, SelectionBar, ShowCommentsPill, ThreadPanel, useNotes, type PageNotesState } from '../components/PageNotes';
import { useDocumentNotes } from '../lib/useDocumentNotes';
import { documentOutputKind } from '../../shared/page-notes';
import { OutputVote } from '../components/OutputVote';
import { PageEnd, usePageEnd } from '../components/PageEnd';
import { LocalKnowledgeGraph } from '../components/KnowledgeGraphView';
import { ArtifactStatus } from '../components/ArtifactStatus';
import { ContentsBar, DocSearch, SectionMark } from '../components/DocumentNav';
import { useCreatorName } from '../components/CatalogueRow';
import { flowBlocks, flowContent, type Segment } from '../lib/flowDocument';
import { useOwnerWriting, type OwnerWriting } from '../lib/useOwnerWriting';
import { changeExcerpt } from '../lib/ownerWriting';
import type { FlowEvents, FlowHandle, SectionMarks } from '../components/FlowEditor';
import type { OwnerWords } from '../../shared/owner-words';
import type { SectionEdit } from '../../shared/native-document-sections';
import { observerLock, unlessObserver } from '../lib/observerLock';
import { useLibraryItemDelete } from '../components/LibraryDelete';
import { subscribeStream } from '../lib/sharedStream';
import {
  PROBE_SSE_EVENT,
  REWRITE_TRACE_SSE_EVENT,
  type ArtifactProbe,
  type ProbeBroadcastEvent,
  type ProbeUiState,
  type RewriteTrace,
  type SemanticSelectionPayload,
} from '../../shared/artifact-probes';
import { RewriteTraceInline } from '../components/RewriteTraceInline';
import {
  ArtifactPortalStage,
  PortalStatusStrip,
  PortalTetherSvg,
  captureVisibleReadingAnchor,
  restoreReadingAnchorAfterReflow,
  type LockedReadingAnchor,
} from '../components/ArtifactPortalStage';

const ModelExplorer = lazy(() => import('../components/ModelExplorer').then(module => ({ default: module.ModelExplorer })));

/*
 * The board's own reading of a document: one page, one title, one scroll.
 * Prose, media, figures and questions follow each other in the text, in the
 * board's typography. The page's context (author, project, source, earlier
 * revisions) stays one quiet step away; the original layout is a secondary
 * path, never the default. Scrolling and playing keep a resume marker only:
 * "read" is your explicit choice, and nothing here claims learning.
 */

/** Where a reading happens: the Library or a course, with its own way back and its own address for this document. */
export interface ReadingPlace {
  kind: 'library' | 'course';
  /** A lesson's course as its address names it; null for a lesson no course lists yet. */
  courseId?: string | null;
  /** The course's title once read, for the assistant's page line. */
  courseTitle?: string | null;
  back: ReactNode;
  trail?: ReactNode;
  notes?: ReactNode;
  after?: ReactNode;
  /** A linked Inbox card keeps the document's own section anchor without changing its address. */
  anchor?: string | null;
  /** Opened by the Board, not by him: no opening is recorded. */
  unseen?: boolean;
  variant?: 'inbox' | 'artifact';
  link: (options: { question?: string | null; revision?: string | null; view?: 'original' | null; at?: string | null }) => string;
  /**
   * A navigation column beside the reading (a course's tree), told this
   * document's sections, the one you are reading and how to go to one. With
   * it, the document's own contents list is not shown: the tree has them.
   */
  nav?: (here: ReaderHere) => ReactNode;
  /**
   * With a navigation column, the document's own contents list stays in a
   * right margin when the reading is at least this wide (Apprendre); without
   * this, a page with a navigation column has no contents list.
   */
  margin?: number;
  /** The line above the title, in place of the document's kind (Apprendre: « Source · vidéo », « Concept · domaine »). Shown with or without a navigation column. */
  eyebrow?: (document: NativeDocument, artifact: ArtifactSummary) => ReactNode;
  /** Between the head and the text (a concept's own summary above its synthesis). */
  intro?: ReactNode;
  /** A private document: its id and title never reach the assistant's page line. */
  silent?: boolean;
}

export interface ReaderHere { sections: DocSection[]; section: string | null; go: (blockId: string) => void }

/**
 * What the assistant may read about the open document: its ID, the exact
 * revision displayed and the question selected, in the Library or in a course.
 * References only: the server reads its own bounded text, never drafts or
 * locked worked material. Publishing sends nothing.
 */
export function usePublishDocument(place: ReadingPlace, artifact: ArtifactSummary, query: string, questionId: string | null) {
  usePublishPage(documentPageRef(place, artifact, query, questionId), place.kind === 'course' ? place.courseTitle ?? null : null, place.silent ? null : { [artifact.id]: artifact.title });
}

const WIDE_MIN = 1100;
/** #314: the Library reading keeps Contents and search in a left column from this pane width; narrower, a sticky one-line bar. */
const SIDE_MIN = 720;
const SAVE_EVERY = 5_000;
const ARM_AFTER = 900;

export function NativeReader({ detail, document: stored, query, latest, place, reload, refresh, refreshError, onLibraryChange, follow, snapshotMeta }: {
  detail: ArtifactDetail; document: NativeDocument; query: string; latest: ArtifactSummary | null; place: ReadingPlace;
  reload: () => void; refresh: () => void; refreshError: string | null; onLibraryChange: () => void;
  /** Move the reading to a revision he just made himself (null: the latest one). */
  follow?: (revision: string | null) => void;
  /** Request-order & authority metadata from DocumentFollowController so authoritative latest fetches override hash-based catch-up guards. */
  snapshotMeta?: { seq: number; authoritative: boolean } | null;
}) {
  const { t, f } = useI18n();
  const r = t.artifacts.reader;
  const N = t.artifacts.native;
  const now = useNow();
  const artifact = detail.artifact;
  // #608: his text saved but not yet a revision is what he reads (and goes on writing).
  const draft = detail.ownerDraft && detail.ownerDraft.base === artifact.revision ? detail.ownerDraft : null;
  const doc = useMemo<NativeDocument>(() => (draft ? { ...stored, blocks: draft.blocks } : stored), [stored, draft]);
  useEffect(() => { if (place.variant === 'inbox' && !place.unseen && !isObserver()) void api.recordRead(`artifact:${artifact.id}`, artifact.revision, true).catch(() => {}); }, [artifact.id, artifact.revision, place.variant, place.unseen]);
  const pageEnd = usePageEnd({ key: `artifact:${artifact.id}`, version: artifact.revision, unseen: place.unseen });
  const params = new URLSearchParams(query);
  const requested = params.get('revision');
  const scroller = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  const portalStageRef = useRef<HTMLElement>(null);
  const lockedAnchorRef = useRef<LockedReadingAnchor | null>(null);
  const returnFocusElRef = useRef<HTMLElement | null>(null);
  const hash = useHash();
  useEffect(() => {
    if (!hash) return;
    const target=findAnchor(window.document,hash);
    if(target && article.current?.contains(target)){target.tabIndex=-1;target.scrollIntoView({block:'start'});target.focus({preventScroll:true});}
  },[hash,artifact.id,artifact.revision]);
  const layout = useRef<HTMLDivElement>(null);
  const notes = useNotes({ store: 'artifact', id: artifact.id, revision: artifact.revision });
  useDocumentNotes(notes, article, layout);
  const hasNotes = notes.roots.some(note => !note.anchor?.video || note.revision !== artifact.revision) || (notes.draft !== null && !notes.draft.float) || notes.resolvedCount > 0 || notes.error !== null;
  const showNotes = hasNotes && !notes.commentsHidden;
  const openVideoThread = notes.panelOpen ? notes.notes.find(note => note.id === notes.active && !note.replyTo) ?? null : null;
  const width = useWidth(scroller);
  // Google Docs right-hand side margin for Comment & Feedback on desktop (Contents steps aside cleanly when notes open).
  const notesWide = width >= 660;
  // In the Library's split view the pane around the reading scrolls, not the reading itself (#314).
  const scrollRoot = useScrollRoot(scroller);
  /*
   * The contents sit in a margin only when nothing needs that room: a wide
   * interactive figure (a side-by-side comparison) gets the document's whole
   * width instead, with the contents inline and collapsible. Prose keeps its
   * measure either way.
   */
  const hasWideFigure = useMemo(() => doc.blocks.some(block => block?.type === 'interactive' && block.wide === true || block?.type === 'model3d'), [doc]);
  // With a navigation column, a contents margin only where the place asks for one.
  const marginFrom = place.nav ? place.margin ?? null : WIDE_MIN;
  // #314: a Library reading (not a course, not an Inbox card) has its Contents and search on the left, or in a phone bar.
  const library = place.kind === 'library' && !place.nav && place.variant !== 'inbox';
  const docDeleteTarget = place.kind !== 'library' && place.variant !== 'inbox'
    ? { kind: 'document' as const, id: artifact.id, title: artifact.title }
    : null;
  const { contextMenuProps: headCtxProps, deleteButton: headDeleteBtn, menuElement: headDeleteMenu } = useLibraryItemDelete(docDeleteTarget, {
    onDeleted: () => { onLibraryChange(); navigate(paths.library()); },
  });
  const side = library && width >= SIDE_MIN;
  const notesHideSide = showNotes && notesWide;
  const [sideCollapsed, setSideCollapsed] = useState<boolean>(() => {
    try { return window.localStorage.getItem('mb.ndoc.sideCollapsed') === '1'; }
    catch { return false; }
  });
  const [sidePopoverOpen, setSidePopoverOpen] = useState(false);
  const sideStubRef = useRef<HTMLDivElement>(null);
  const toggleSideCollapsed = useCallback(() => {
    setSideCollapsed(prev => {
      const next = !prev;
      try { window.localStorage.setItem('mb.ndoc.sideCollapsed', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }, []);
  const sideOpen = side && !sideCollapsed && !notesHideSide;
  const sideStub = side && !sideOpen;
  useEffect(() => {
    if (!sideStub || !sidePopoverOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (sideStubRef.current && ev.target instanceof Node && !sideStubRef.current.contains(ev.target)) {
        setSidePopoverOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        setSidePopoverOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [sideStub, sidePopoverOpen]);
  useEffect(() => { if (!sideStub) setSidePopoverOpen(false); }, [sideStub]);
  const barMode = library && !side && width > 0;
  const wide = !library && !showNotes && marginFrom !== null && width >= marginFrom && !hasWideFigure;
  const changed = useCallback(() => { refresh(); onLibraryChange(); }, [refresh, onLibraryChange]);
  const prefs = usePreference(artifact.id, changed);
  useMarkReadOnOpen(artifact, prefs.change, latest, requested, place.unseen);
  // #409: a section that teaches, reached, and a tree home opened, become view events (src/lib/conceptViews.ts).
  useDocumentViews(article, artifact.id, artifact.revision, doc.blocks);

  const questions = detail.questions;
  const byQuestion = useMemo(() => new Map(questions.map(question => [question.id, question])), [questions]);
  // Worked material stays closed until a review comes back on your answer to the question as it reads now.
  const gates = useMemo(() => gatesOf(doc, questions, detail.attempts, artifact.revision), [doc, questions, detail.attempts, artifact.revision]);
  const outline = useMemo(() => outlineOf(doc, questions, gates.locked), [doc, questions, gates]);
  const sections = useMemo(() => documentSections(doc, questions, gates.locked), [doc, questions, gates]);
  // Opened aids are shown once, inside their question's card; their blocks leave the flow of the text.
  const aids = useMemo(() => openedAids(doc, detail), [doc, detail]);
  const aidBlocks = useMemo(() => new Set([...aids.values()].flat().map(aid => aid.blockId)), [aids]);
  const resolveLink = useMemo<LinkResolver>(() => documentLinks(detail.contentBase, gates, N.assetMissing), [detail.contentBase, gates, N.assetMissing]);
  const unplaced = useMemo(() => unplacedQuestions(doc, questions), [doc, questions]);
  const orphans = useMemo(() => newestFirst(orphanAttempts(detail.attempts, questions)), [detail.attempts, questions]);
  const original = originalUrl(detail, doc) ? place.link({ view: 'original', revision: requested }) : null;
  const newer = latest && latest.revision !== artifact.revision ? latest : null;
  const projects = projectLinks(artifact.links);
  const others = artifact.links.filter(link => link.kind !== 'project');
  const lead = doc.lead?.trim() || artifact.summary;

  const active = useReadingPosition(scrollRoot, doc, artifact, params.get('question'), gates, place.anchor);
  // The question you are answering (its answer box has focus), else the one the address selects, when this revision has it.
  const answering = useAnsweringQuestion(scroller, query);
  const selectedQuestion = answering ?? params.get('question');
  usePublishDocument(place, artifact, query, selectedQuestion && byQuestion.has(selectedQuestion) ? selectedQuestion : null);

  // #314: a document written with board_document shows who changed each section.
  const edits = detail.sectionEdits ?? {};
  const authored = Object.keys(edits).length > 0;
  const sectionTools: SectionTools | null = authored && library && !requested ? { edits } : null;
  // #608: in the Library, he writes in the latest revision directly: no Edit button, his text saves by itself.
  const canWrite = library && !requested && !doc.source && !isObserver() && place.variant !== 'inbox';
  const aidIds = aidBlocks;
  const writing = useOwnerWriting({
    artifactId: artifact.id, revision: artifact.revision, base: draft?.base ?? artifact.revision, draftVersion: draft?.version ?? null, ownerCommit: detail.ownerCommit ?? null, blocks: doc.blocks, enabled: canWrite,
    island: block => aidIds.has(block.id) || gates.locked.has(block.id) || gateOf(block).ids.length > 0 || anchoredTo(doc.blocks).has(block.id),
    breaks: block => (artifact.additions ?? []).some(addition => addition.blockId === block.id),
    follow: () => (follow ? follow(null) : changed()),
    snapshotMeta,
  });

  function goSection(blockId: string) {
    const target = window.document.getElementById(sectionAnchor(blockId));
    if (!target) return;
    target.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
    target.focus({ preventScroll: true });
  }

  function goTo(item: OutlineItem) {
    const target = window.document.getElementById(item.anchor);
    if (!target) return;
    target.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
    target.focus({ preventScroll: true });
    if (item.kind === 'question') navigate(place.link({ question: item.questionId, revision: requested }), { replace: true });
  }

  const nav = place.nav ? place.nav({ sections, section: sectionOf(doc, active.section), go: goSection }) : null;
  // Beside a navigation column, the contents only ever sit in the margin: the column lists the sections.
  const contents = (!nav || wide) && outline.length > 0 && (
    <Contents outline={outline} active={active.section} detail={detail} byQuestion={byQuestion} onGo={goTo} />
  );

  const writingNotice = canWrite && (writing.status === 'stale' || writing.status === 'tooLarge') ? (writing.status === 'stale' ? 'stale' : 'too-large') : null;
  const noticeRef = useRef<HTMLDivElement>(null);
  const hasNotice = Boolean(writingNotice || active.notice);
  // #606 / #615: raise scroll-padding-top by the reserved sticky notice bar's live height so it never covers reading text or the caret.
  useLayoutEffect(() => {
    const el = noticeRef.current;
    const targets = [scroller.current, scrollRoot.current].filter((node, i, list): node is HTMLElement => Boolean(node) && list.indexOf(node) === i);
    if (!hasNotice || !el) {
      for (const target of targets) target.style.removeProperty('--ndoc-notice-h');
      return;
    }
    const sync = () => {
      const h = `${Math.ceil(el.getBoundingClientRect().height)}px`;
      for (const target of targets) target.style.setProperty('--ndoc-notice-h', h);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => {
      observer.disconnect();
      for (const target of targets) target.style.removeProperty('--ndoc-notice-h');
    };
  }, [hasNotice, scrollRoot]);
  const here = outline.find(item => item.kind === 'section' && item.id === active.section);
  const currentSection = here?.kind === 'section' ? here.text : null;

  /* ── #697: 100x Agentic Artifact Interaction (Zero-Scroll Portal + Semantic Lasso + Shared Probes + Recompose) ── */
  const locale: 'fr' | 'en' = t.locale.startsWith('fr') ? 'fr' : 'en';
  const [probes, setProbes] = useState<ArtifactProbe[]>([]);
  const [activeProbeId, setActiveProbeId] = useState<string | null>(() => params.get('probe'));
  const [probesListOpen, setProbesListOpen] = useState(false);
  const [semanticSelectionByBlock, setSemanticSelectionByBlock] = useState<Record<string, string[]>>({});
  const [undoTargetRevision, setUndoTargetRevision] = useState<string | null>(null);
  const [recomposeBusy, setRecomposeBusy] = useState(false);
  const [recomposeError, setRecomposeError] = useState<string | null>(null);
  const [rerunBusy, setRerunBusy] = useState(false);
  const [rewriteTraces, setRewriteTraces] = useState<RewriteTrace[]>([]);
  const [traceBusyId, setTraceBusyId] = useState<string | null>(null);
  const [traceErrorById, setTraceErrorById] = useState<Record<string, string>>({});
  const [suggestMode, setSuggestMode] = useState(false);

  const loadProbes = useCallback(() => {
    void api.artifactProbes(artifact.id).then(
      (res) => setProbes(res.probes ?? []),
      () => undefined,
    );
  }, [artifact.id]);

  const loadRewriteTraces = useCallback(() => {
    void api.artifactRewrites(artifact.id).then(
      (res) => setRewriteTraces(res.traces ?? []),
      () => undefined,
    );
  }, [artifact.id]);

  useEffect(() => {
    loadProbes();
    loadRewriteTraces();
  }, [loadProbes, loadRewriteTraces]);

  // Live SSE sync when an async probe or rewrite trace updates (never steals focus or scroll)
  useEffect(() => {
    return subscribeStream(
      '/api/live',
      (event) => {
        if (event.type === PROBE_SSE_EVENT) {
          try {
            const payload = JSON.parse(event.data) as ProbeBroadcastEvent;
            if (payload?.artifactId === artifact.id) loadProbes();
          } catch {
            // Ignore malformed event
          }
        } else if (event.type === REWRITE_TRACE_SSE_EVENT) {
          try {
            const payload = JSON.parse(event.data) as { artifactId?: string };
            if (payload?.artifactId === artifact.id) {
              loadRewriteTraces();
              if (follow) follow(null);
              else changed();
            }
          } catch {
            // Ignore malformed event
          }
        }
      },
      [PROBE_SSE_EVENT, REWRITE_TRACE_SSE_EVENT],
    );
  }, [artifact.id, loadProbes, loadRewriteTraces, follow, changed]);

  const pendingTraceByBlock = useMemo(() => {
    const map = new Map<string, RewriteTrace>();
    for (const tr of rewriteTraces) {
      if (tr.status === 'pending_review' && !map.has(tr.blockId)) {
        map.set(tr.blockId, tr);
      }
    }
    return map;
  }, [rewriteTraces]);

  const acceptedPassByBlock = useMemo(() => {
    const map = new Map<string, number>();
    for (const tr of rewriteTraces) {
      if (tr.status === 'accepted') {
        const prev = map.get(tr.blockId) ?? 0;
        const pass = Math.max(1, tr.passNumber || 1);
        if (pass > prev) map.set(tr.blockId, pass);
      }
    }
    return map;
  }, [rewriteTraces]);

  const handleResolveRewriteTrace = useCallback(async (traceId: string, action: 'accept' | 'revert') => {
    setTraceBusyId(traceId);
    setTraceErrorById((prev) => {
      if (!(traceId in prev)) return prev;
      const next = { ...prev };
      delete next[traceId];
      return next;
    });
    const targetTrace = rewriteTraces.find((tr) => tr.id === traceId);
    // If the reader hasn't caught up from `fromRevision` to `toRevision` yet right after creating a trace,
    // send `targetTrace.toRevision` so immediate Annuler succeeds; if a later revision landed, keep `artifact.revision`.
    const expectedRevision =
      action === 'revert'
        ? targetTrace && artifact.revision === targetTrace.fromRevision
          ? targetTrace.toRevision
          : artifact.revision
        : undefined;
    try {
      const res = await api.resolveRewriteTrace(traceId, {
        action,
        expectedRevision,
      });
      setRewriteTraces((prev) => prev.map((tr) => (tr.id === traceId ? res.trace : tr)));
      if (res.revision) {
        if (follow) follow(null);
        else changed();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : (locale === 'fr' ? 'Action impossible sur cette révision.' : 'Could not update this trace.');
      setTraceErrorById((prev) => ({ ...prev, [traceId]: message }));
    } finally {
      setTraceBusyId(null);
    }
  }, [artifact.revision, rewriteTraces, follow, changed, locale]);

  const activeProbe = useMemo(
    () => (activeProbeId ? probes.find((p) => p.id === activeProbeId) ?? null : null),
    [activeProbeId, probes],
  );
  const portalOpen = Boolean(activeProbe || probesListOpen);

  // Zero-Scroll Reading Anchor Compensation right after split layout toggles open or closed
  useLayoutEffect(() => {
    if (!lockedAnchorRef.current) return;
    const anchor = lockedAnchorRef.current;
    lockedAnchorRef.current = null;
    restoreReadingAnchorAfterReflow(anchor, scrollRoot.current);
  }, [portalOpen, scrollRoot]);

  const openPortalKeepingScroll = useCallback((nextProbeId: string | null, openList = false, focusOrigin?: HTMLElement | null) => {
    if (!portalOpen) {
      lockedAnchorRef.current = captureVisibleReadingAnchor(article.current, scrollRoot.current);
      returnFocusElRef.current = focusOrigin ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    }
    setActiveProbeId(nextProbeId);
    setProbesListOpen(openList);
    setRecomposeError(null);
  }, [portalOpen, scrollRoot]);

  const closePortalKeepingScroll = useCallback(() => {
    if (!portalOpen) return;
    lockedAnchorRef.current = captureVisibleReadingAnchor(article.current, scrollRoot.current);
    setActiveProbeId(null);
    setProbesListOpen(false);
    setRecomposeError(null);
    const target = returnFocusElRef.current;
    if (target && target.isConnected) {
      requestAnimationFrame(() => {
        try {
          target.focus({ preventScroll: true });
        } catch {
          // Non-focusable
        }
        target.classList.add('aportal-focus-flash');
        window.setTimeout(() => target.classList.remove('aportal-focus-flash'), 650);
      });
    }
  }, [portalOpen, scrollRoot]);

  const buildContextAroundBlock = useCallback((blockId: string | null | undefined) => {
    const idx = blockId ? doc.blocks.findIndex((b) => b.id === blockId) : -1;
    const out: Array<{ blockId: string; label?: string; text: string }> = [];
    let sectionTitle: string | null = currentSection;
    if (idx >= 0) {
      for (let i = idx; i >= 0; i--) {
        const blk = doc.blocks[i];
        if (blk?.type === 'heading') {
          sectionTitle = blk.text;
          break;
        }
      }
      const start = Math.max(0, idx - 1);
      const end = Math.min(doc.blocks.length - 1, idx + 1);
      for (let i = start; i <= end; i++) {
        const blk = doc.blocks[i];
        if (!blk) continue;
        if (blk.type === 'text' || blk.type === 'aside') {
          out.push({ blockId: blk.id, text: blk.markdown.slice(0, 600) });
        } else if ((blk.type === 'image' || blk.type === 'interactive' || blk.type === 'video') && blk.caption) {
          out.push({ blockId: blk.id, label: `Légende (${blk.id})`, text: blk.caption.slice(0, 600) });
        }
      }
    }
    return { sectionTitle, contextBlocks: out };
  }, [doc.blocks, currentSection]);

  const handleSemanticSelect = useCallback((selection: SemanticSelectionPayload) => {
    const key = selection.blockId || selection.figureId || 'figure';
    setSemanticSelectionByBlock((prev) => ({ ...prev, [key]: selection.obsIds }));
  }, []);

  const handleSemanticCompare = useCallback(async (selection: SemanticSelectionPayload) => {
    if (selection.obsIds.length < 2) return;
    const blockId = selection.blockId || selection.figureId || null;
    const ctx = buildContextAroundBlock(blockId);
    const blockObj = blockId ? doc.blocks.find((b) => b.id === blockId) : null;
    const captionQuote = blockObj && (blockObj.type === 'image' || blockObj.type === 'interactive')
      ? blockObj.caption ?? null
      : null;
    try {
      // Async real comparison: starts in running state, NEVER hijacks scroll or shows fake curves!
      const { probe } = await api.createArtifactProbe(artifact.id, {
        intent: 'compare',
        epistemicSource: selection.dataVersion || 'document',
        dataVersion: selection.dataVersion ?? null,
        anchor: {
          blockId,
          sectionTitle: ctx.sectionTitle,
          quote: captionQuote || selection.items.map((i) => i.label).join(' vs '),
          contextBlocks: ctx.contextBlocks,
        },
        selectedIds: selection.obsIds,
        observations: selection.items,
        querySpec: { figureId: blockId, series: selection.series ?? null },
        asyncDelayMs: 900,
      });
      setProbes((prev) => [probe, ...prev.filter((p) => p.id !== probe.id)]);
    } catch {
      // Ignore observer/network error
    }
  }, [artifact.id, buildContextAroundBlock, doc.blocks]);

  const handleUpdateProbeUi = useCallback((probeId: string, patch: Partial<ProbeUiState>) => {
    setProbes((prev) => prev.map((p) => (p.id === probeId ? {
      ...p,
      uiState: {
        ...p.uiState,
        ...patch,
        sliderValues: { ...(p.uiState?.sliderValues ?? {}), ...(patch.sliderValues ?? {}) },
      },
    } : p)));
    if (!isObserver()) {
      void api.updateArtifactProbeUi(probeId, patch).catch(() => undefined);
    }
  }, []);

  const handleRerunProbe = useCallback(async (probeId: string) => {
    setRerunBusy(true);
    try {
      const { probe } = await api.rerunArtifactProbe(probeId);
      setProbes((prev) => prev.map((p) => (p.id === probe.id ? probe : p)));
    } finally {
      setRerunBusy(false);
    }
  }, []);

  const handleApplyRecompose = useCallback(async (probe: ArtifactProbe) => {
    const proposal = probe.frozenResult?.recompose;
    if (!proposal || !proposal.blocks.length) return;
    setRecomposeBusy(true);
    setRecomposeError(null);
    try {
      const res = await api.recomposeArtifact(artifact.id, {
        expectedRevision: artifact.revision,
        probeId: probe.id,
        summary: proposal.title,
        patches: proposal.blocks.map((b) => ({
          blockId: b.blockId,
          field: b.field,
          afterText: b.afterText,
        })),
      });
      setUndoTargetRevision(res.previousRevision);
      closePortalKeepingScroll();
      if (follow) follow(null);
      else changed();
    } catch (err) {
      setRecomposeError(err instanceof Error ? err.message : String(err));
    } finally {
      setRecomposeBusy(false);
    }
  }, [artifact.id, artifact.revision, closePortalKeepingScroll, follow, changed]);

  const handleUndoRecompose = useCallback(async () => {
    if (!undoTargetRevision) return;
    setRecomposeBusy(true);
    try {
      await api.revertArtifact(artifact.id, {
        expectedRevision: artifact.revision,
        targetRevision: undoTargetRevision,
      });
      setUndoTargetRevision(null);
      if (follow) follow(null);
      else changed();
    } catch {
      // Ignore stale conflict
    } finally {
      setRecomposeBusy(false);
    }
  }, [artifact.id, artifact.revision, undoTargetRevision, follow, changed]);

  // Live co-authoring caret preservation: track whether the TipTap editor actually owned focus right before
  // an `epoch` bump (with zero arbitrary timeout), clearing immediately on deliberate focus transfer outside `.ndoc-flow`.
  const activeCaretRef = useRef<{ blockId: string; offset: number } | null>(null);
  const editorOwnedFocusRef = useRef<boolean>(false);
  const prevEpochRef = useRef<number>(writing.epoch);
  useEffect(() => {
    const el = article.current;
    if (!el || !canWrite) return;
    const captureCaret = () => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return;
      const node = sel.anchorNode;
      if (!node || !el.contains(node)) return;
      const host = (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement)?.closest<HTMLElement>(
        '.ndoc-flow [data-block-id], .ndoc-flow [data-block]',
      );
      if (!host) return;
      const blockId = host.dataset.blockId || host.dataset.block;
      if (!blockId) return;
      try {
        const range = document.createRange();
        range.selectNodeContents(host);
        range.setEnd(node, sel.anchorOffset);
        activeCaretRef.current = { blockId, offset: range.toString().length };
        const activeEl = document.activeElement;
        if (activeEl && el.contains(activeEl) && activeEl.closest('.ndoc-flow')) {
          editorOwnedFocusRef.current = true;
        }
      } catch {
        // Detached node during remount
      }
    };
    const onFocusIn = (ev: FocusEvent) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (target && el.contains(target) && target.closest('.ndoc-flow')) {
        editorOwnedFocusRef.current = true;
        captureCaret();
      } else if (target && target !== document.body && target !== document.documentElement) {
        // Deliberate focus transfer to another control (Circle prompt, Ask input, sidebar, etc.) — never yank focus back.
        editorOwnedFocusRef.current = false;
        activeCaretRef.current = null;
      }
    };
    const onFocusOut = (ev: FocusEvent) => {
      const next = ev.relatedTarget instanceof Element ? ev.relatedTarget : null;
      if (next && (!el.contains(next) || !next.closest('.ndoc-flow'))) {
        editorOwnedFocusRef.current = false;
        activeCaretRef.current = null;
      }
    };
    document.addEventListener('selectionchange', captureCaret);
    el.addEventListener('input', captureCaret, true);
    document.addEventListener('focusin', onFocusIn, true);
    el.addEventListener('focusout', onFocusOut, true);
    return () => {
      document.removeEventListener('selectionchange', captureCaret);
      el.removeEventListener('input', captureCaret, true);
      document.removeEventListener('focusin', onFocusIn, true);
      el.removeEventListener('focusout', onFocusOut, true);
    };
  }, [canWrite]);

  useLayoutEffect(() => {
    if (writing.epoch === prevEpochRef.current) return;
    prevEpochRef.current = writing.epoch;
    const snap = activeCaretRef.current;
    if (!snap || !canWrite || !editorOwnedFocusRef.current) return;
    const activeEl = document.activeElement;
    // Never steal focus if another real control outside the article currently owns focus.
    if (
      activeEl &&
      activeEl !== document.body &&
      activeEl !== document.documentElement &&
      !article.current?.contains(activeEl)
    ) {
      editorOwnedFocusRef.current = false;
      activeCaretRef.current = null;
      return;
    }
    const el = article.current;
    if (!el) return;
    const blockEl = el.querySelector<HTMLElement>(
      `.ndoc-flow [data-block-id="${CSS.escape(snap.blockId)}"], .ndoc-flow [data-block="${CSS.escape(snap.blockId)}"]`,
    );
    if (!blockEl) return;
    const editorEl = blockEl.closest<HTMLElement>('.ndoc-flow__text');
    editorEl?.focus({ preventScroll: true });
    // Walk text nodes inside blockEl to restore exact character offset.
    const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
    let remaining = snap.offset;
    let targetNode: Text | null = null;
    let targetOffset = 0;
    let lastNode: Text | null = null;
    while (walker.nextNode()) {
      const txt = walker.currentNode as Text;
      lastNode = txt;
      if (remaining <= txt.data.length) {
        targetNode = txt;
        targetOffset = Math.max(0, remaining);
        break;
      }
      remaining -= txt.data.length;
    }
    const chosen = targetNode ?? lastNode;
    if (!chosen) return;
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.setStart(chosen, targetNode ? targetOffset : chosen.data.length);
      range.collapse(true);
      sel?.removeAllRanges();
      sel?.addRange(range);
    } catch {
      // Best-effort caret restore
    }
  }, [writing.epoch, canWrite]);

  // Listen to bubbling `board:obs-selection` events from BoardCanvas / DocumentFigure frames
  useEffect(() => {
    const el = article.current;
    if (!el) return;
    const onObs = (e: Event) => {
      const detail = (e as CustomEvent<SemanticSelectionPayload>).detail;
      if (detail?.obsIds) handleSemanticSelect(detail);
    };
    el.addEventListener('board:obs-selection', onObs);
    return () => el.removeEventListener('board:obs-selection', onObs);
  }, [handleSemanticSelect]);

  const runningProbe = useMemo(() => probes.find((p) => p.status === 'running') ?? null, [probes]);
  const readyCompareProbe = useMemo(
    () => probes.find((p) => p.status === 'ready' && p.intent !== 'explain') ?? probes.find((p) => p.status === 'ready') ?? null,
    [probes],
  );
  const currentVersionNumber = Math.max(1, detail.revisions?.length ?? 1);
  const currentVersionLabel = `v${currentVersionNumber}`;
  const versionBadgeText = `${currentVersionLabel} · ${artifact.revision.slice(0, 7)}`;

  const bar = (
    <div className="ndoc__bar">
      {place.back}
      {place.trail}
      <span className="toolbar__spacer" />
      {canWrite && (
        <button
          type="button"
          className={`btn btn--sm ${suggestMode ? 'btn--secondary ndoc__suggest-on' : 'btn--ghost'}`}
          aria-pressed={suggestMode}
          title={locale === 'fr' ? 'Mode Suggestion : supprimer ou modifier crée une proposition suivie (Accepter / Annuler)' : 'Suggestion mode: deletions and edits create tracked suggestions'}
          onClick={() => setSuggestMode(v => !v)}
        >
          <GitPullRequestDraft size={14} aria-hidden="true" />
          {locale === 'fr' ? (suggestMode ? 'Suggestions' : 'Suggérer') : (suggestMode ? 'Suggesting' : 'Suggest')}
        </button>
      )}
      <button type="button" className="btn btn--ghost btn--sm" {...observerLock(t.workPage.readOnly)} onClick={unlessObserver(() => { notes.setSelection(null); notes.setDraft({ selector: null, top: 0 }); })}>
        <MessageSquarePlus size={14} aria-hidden="true" />{t.pageNotes.onPage}
      </button>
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
      <AskAssistant subject={{ kind: 'artifact', id: artifact.id, revision: artifact.revision }} label={artifact.title} text={r.ask} title={r.askTitle} className="btn btn--ghost btn--sm" />
      <PinButton artifact={artifact} onChanged={changed} compact={false} />
      {place.variant !== 'inbox' && <button type="button" className={`btn btn--sm ${artifact.readAt ? 'btn--ghost' : 'btn--secondary'}`} disabled={prefs.busy} title={r.markReadTitle}
        aria-pressed={readThisRevision(artifact)} {...observerLock(t.workPage.readOnly)} onClick={unlessObserver(() => void prefs.change({ read: !readThisRevision(artifact) }))}>
        <BookCheck size={14} aria-hidden="true" />{readThisRevision(artifact) ? r.markUnread : r.markRead}
      </button>}
      {headDeleteBtn}
    </div>
  );

  return (
    <div ref={scroller} className={`view view--scroll ndoc-view${barMode ? ' has-cbar' : ''}`} data-mb-untrusted={isExternalSource(artifact) ? 'external' : undefined}>
      {/* #615: a locked editor or a text too long to save is said where he is, at the top of the reader, wherever he writes. */}
      {writingNotice ? (
        <div ref={noticeRef} className="ndoc-resume-bar ndoc-resume-bar--warn">
          <div className="ndoc-resume ndoc-resume--warn" role="alert" data-writing={writingNotice}>
            <TriangleAlert size={14} aria-hidden="true" />
            <span>{writingNotice === 'stale' ? N.writing.staleNote : N.writing.tooLargeNote}</span>
            {writingNotice === 'stale' && <button type="button" className="btn btn--ghost btn--sm" onClick={writing.reload}>{N.writing.reload}</button>}
          </div>
        </div>
      ) : active.notice && (
        <div ref={noticeRef} className="ndoc-resume-bar">
          <div className="ndoc-resume" role="status">
            <span>{active.notice === 'resumed' ? N.resumed : N.resumeMissing}</span>
            {active.notice === 'resumed' && <button type="button" className="btn btn--ghost btn--sm" onClick={active.toTop}>{N.fromTop}</button>}
            <button type="button" className="icon-btn icon-btn--sm" aria-label={N.dismiss} onClick={active.dismiss}><X size={13} aria-hidden="true" /></button>
          </div>
        </div>
      )}
      <div className={`ndoc${wide ? ' is-wide' : ''}${sideOpen ? ' is-side' : ''}${sideStub ? ' has-side-stub' : ''}${library ? ' is-library' : ''}${nav ? ' has-nav' : ''}${showNotes ? ` has-notes${notesWide ? ' is-note-wide has-notes-open' : ''}` : ''}${portalOpen ? ' has-portal-open' : ''}`}>
        {nav && <aside className="ndoc__nav">{nav}</aside>}
        {sideOpen && (
          <aside className="ndoc__side" aria-label={N.contentsLabel} data-search-skip>
            <DocSearch article={article} scroller={scrollRoot} version={`${artifact.revision}:${writing.epoch}`} />
            {contents ? (
              <>
                <p className="ndoc__side-title">
                  <ListTree size={15} aria-hidden="true" />
                  <span>{N.contents}</span>
                  <button
                    type="button"
                    className="icon-btn icon-btn--sm ndoc__side-collapse"
                    data-ndoc-side-collapse
                    aria-label={locale === 'fr' ? 'Masquer le sommaire' : 'Hide contents'}
                    title={locale === 'fr' ? 'Masquer le sommaire' : 'Hide contents'}
                    onClick={toggleSideCollapsed}
                  >
                    <Minus size={14} aria-hidden="true" />
                  </button>
                </p>
                {contents}
              </>
            ) : (
              <div className="ndoc__side-title">
                <button
                  type="button"
                  data-guide-id="reader-toc-collapse"
                  className="icon-btn icon-btn--sm ndoc__side-collapse"
                  data-ndoc-side-collapse
                  aria-label={locale === 'fr' ? 'Masquer la recherche' : 'Hide search'}
                  title={locale === 'fr' ? 'Masquer la recherche' : 'Hide search'}
                  onClick={toggleSideCollapsed}
                >
                  <Minus size={14} aria-hidden="true" />
                </button>
              </div>
            )}
          </aside>
        )}
        {sideStub && (
          <div ref={sideStubRef} className="ndoc__side-stub" data-search-skip>
            <button
              type="button"
              data-guide-id="reader-toc-toggle"
              className="icon-btn icon-btn--sm ndoc__side-expand"
              data-ndoc-side-expand
              aria-expanded={notesHideSide ? sidePopoverOpen : false}
              aria-label={locale === 'fr' ? 'Afficher le sommaire' : 'Show contents'}
              title={locale === 'fr' ? 'Afficher le sommaire' : 'Show contents'}
              onClick={() => {
                if (notesHideSide) setSidePopoverOpen(open => !open);
                else toggleSideCollapsed();
              }}
            >
              <ListTree size={15} aria-hidden="true" />
            </button>
            {notesHideSide && sidePopoverOpen && (
              <div className="ndoc-side-popover" role="dialog" aria-label={N.contentsLabel}>
                <div className="ndoc-side-popover__head">
                  <span className="ndoc__side-title"><ListTree size={14} aria-hidden="true" />{N.contents}</span>
                  <button type="button" className="icon-btn icon-btn--sm" aria-label={N.dismiss} onClick={() => setSidePopoverOpen(false)}>
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
                <DocSearch article={article} scroller={scrollRoot} version={`${artifact.revision}:${writing.epoch}`} onJump={() => setSidePopoverOpen(false)} />
                {outline.length > 0 && (
                  <Contents outline={outline} active={active.section} detail={detail} byQuestion={byQuestion} onGo={item => { setSidePopoverOpen(false); goTo(item); }} />
                )}
              </div>
            )}
          </div>
        )}
        <div className="ndoc__main">
        {barMode && bar}
        {barMode && outline.length > 0 && (
          <ContentsBar current={currentSection}>
            {close => <>
              <DocSearch article={article} scroller={scrollRoot} version={`${artifact.revision}:${writing.epoch}`} onJump={close} />
              <Contents outline={outline} active={active.section} detail={detail} byQuestion={byQuestion} onGo={item => { close(); goTo(item); }} />
            </>}
          </ContentsBar>
        )}
        <header className="ndoc__head" data-guide-id="reader-header" {...headCtxProps}>
          {headDeleteMenu}
          {!barMode && bar}
          {place.eyebrow ? place.eyebrow(doc, artifact) : !nav && (
            <p className="ndoc__eyebrow">
              <span className="ndoc__kind">{t.artifacts.kinds[artifact.kind]}</span>
              {projects.map(link => <span key={link.id} className="ndoc__where">{link.label}</span>)}
              {originUnspecified(artifact) && <span className="ndoc__where" title={t.artifacts.library.originTagTitle.unspecified}>{t.artifacts.library.originTag.unspecified}</span>}
            </p>
          )}
          <h1 id="ndoc-title" className="ndoc__title" tabIndex={-1}>{artifact.title}</h1>
          {lead && <p className="ndoc__lead" lang={doc.lead ? doc.lang : undefined}>{lead}</p>}
          <p className="ndoc__meta">
            <span title={r.creatorTitle}>{r.creator} {artifact.creator ? <NativeRef provider={artifact.creator.provider} nativeId={artifact.creator.nativeId} /> : <span className="muted">{r.creatorUnknown}</span>}</span>
            {artifact.readAt && <span title={f.fullDateTime(artifact.readAt)}><BookCheck size={12} aria-hidden="true" />{r.readAt(f.relativeTime(artifact.readAt, now))}</span>}
            {original && <Link to={original} className="subtle-link ndoc__original" title={N.openOriginalTitle}><LayoutTemplate size={12} aria-hidden="true" />{N.openOriginal}</Link>}
            {canWrite && writing.status !== 'idle' && writing.status !== 'stale' && writing.status !== 'tooLarge' && <span className="ndoc__saved" role="status">{N.writing[writing.status]}</span>}
            {others.length > 0 && <span className="ndoc__links" aria-label={r.links}>{others.map(link => <ArtifactLinkChip key={`${link.kind}:${link.id}`} link={link} />)}</span>}
          </p>
          {/* #497 phase 3: what the document assumes he knows. Absent when it declares nothing. */}
          {doc.assumes?.length ? <WrittenFor key={`${artifact.id}:${artifact.revision}`} assumes={doc.assumes} /> : null}
          {(refreshError || (newer && !requested) || (requested && newer) || place.notes || (canWrite && (writing.offers.length > 0 || (detail.removedWords?.length ?? 0) > 0))) && (
            <div className="ndoc__notes">
              {canWrite && writing.offers.map((change, index) => (
                <p key={`${change.id}:${index}`} className="anote anote--info" role="status" data-kept-words={change.id}>
                  <History size={13} aria-hidden="true" />
                  <span><b>{N.writing.keptTitle}</b> « {changeExcerpt(change)} »</span>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => writing.restoreOffer(index)}>{N.writing.restore}</button>
                  <button type="button" className="icon-btn icon-btn--sm" aria-label={N.writing.forget} title={N.writing.forget} onClick={() => writing.dropOffer(index)}><X size={13} aria-hidden="true" /></button>
                </p>
              ))}
              {canWrite && detail.removedWords?.map(words => <RemovedWords key={words.id} artifactId={artifact.id} words={words} writing={writing} done={revision => (follow ? follow(revision) : changed())} />)}
              {refreshError && <p className="anote anote--warn" role="status"><TriangleAlert size={13} aria-hidden="true" /><span>{refreshError}</span></p>}
              {newer && !requested && (
                <p className="anote anote--info" role="status"><CircleAlert size={13} aria-hidden="true" /><span>{r.newer}</span>
                  <Link to={place.link({ revision: newer.revision })} className="subtle-link">{r.openNewer}</Link></p>
              )}
              {requested && newer && (
                <p className="anote anote--info" role="status"><CircleAlert size={13} aria-hidden="true" /><span>{r.older}</span>
                  <Link to={place.link({})} className="subtle-link">{r.openLatest}</Link></p>
              )}
              {place.notes}
            </div>
          )}
        </header>

        <ArtifactStatus key={artifact.id} artifactKey={`artifact:${artifact.id}`} onAnchor={anchor => {
          const target = findAnchor(window.document, anchor);
          if (target && article.current?.contains(target)) { target.tabIndex = -1; target.scrollIntoView({ block: 'start' }); target.focus({ preventScroll: true }); }
        }} />
        {place.intro}

        {!wide && !library && contents && (
          <details className="ndoc__toc-m">
            <summary><ListTree size={14} aria-hidden="true" />{N.contents}<span className="agent-section__count">{outline.length}</span></summary>
            {contents}
          </details>
        )}

        {place.variant !== 'inbox' && !isObserver() && (
          <PortalStatusStrip
            versionLabel={versionBadgeText}
            isUpdated={Boolean(undoTargetRevision)}
            canUndo={Boolean(undoTargetRevision)}
            undoLabel={locale === 'fr' ? `Annuler → v${Math.max(1, currentVersionNumber - 1)}` : `Undo → v${Math.max(1, currentVersionNumber - 1)}`}
            onUndo={() => void handleUndoRecompose()}
            probes={probes}
            runningProbe={runningProbe}
            readyProbe={readyCompareProbe}
            onOpenProbe={(id) => openPortalKeepingScroll(id, false)}
            onOpenProbesList={() => openPortalKeepingScroll(null, true)}
            locale={locale}
          />
        )}

        {hasNotes && !portalOpen && notes.commentsHidden && <ShowCommentsPill state={notes} />}
        <div ref={layout} className={`ndoc__layout${portalOpen ? ' has-portal' : ''}`}>
          <PortalTetherSvg
            articleRef={article}
            stageRef={portalStageRef}
            scrollRootRef={scrollRoot}
            originBlockId={activeProbe?.anchor.blockId}
            active={Boolean(activeProbe)}
          />
          <article
            ref={article}
            className="ndoc__article"
            lang={doc.lang || undefined}
            aria-labelledby="ndoc-title"
            data-artifact-id={artifact.id}
            data-artifact-revision={artifact.revision}
            data-artifact-pinned={requested ? 'true' : 'false'}
            data-artifact-writable={canWrite ? 'true' : 'false'}
          >
            <Blocks sections={sectionTools} writing={canWrite ? writing : null} suggestMode={suggestMode} onDocumentMutated={() => { loadRewriteTraces(); if (follow) follow(null); else changed(); }} label={artifact.title} notes={notes} blocks={doc.blocks} detail={detail} byQuestion={byQuestion} reload={reload} scroller={scrollRoot} lang={doc.lang} gates={gates} resolveLink={resolveLink}
              aids={aids} aidBlocks={aidBlocks} originalFor={anchor => (original ? place.link({ view: 'original', revision: requested, at: anchor ?? null }) : null)}
              semanticSelectionByBlock={semanticSelectionByBlock}
              onSemanticSelect={!isObserver() ? handleSemanticSelect : undefined}
              onSemanticCompare={!isObserver() ? (sel) => void handleSemanticCompare(sel) : undefined}
              pendingTraceByBlock={!isObserver() ? pendingTraceByBlock : undefined}
              acceptedPassByBlock={!isObserver() ? acceptedPassByBlock : undefined}
              traceBusyId={traceBusyId}
              traceErrorById={traceErrorById}
              onResolveTrace={!isObserver() ? (id, action) => void handleResolveRewriteTrace(id, action) : undefined} />

            {unplaced.length > 0 && (
              <section className="ndoc-section ndoc-others" aria-labelledby="ndoc-others">
                <h2 id="ndoc-others" className="ndoc-h ndoc-h2">{N.otherQuestions}</h2>
                <p className="ndoc-intro">{N.otherQuestionsIntro}</p>
                {unplaced.map(question => (
                  <div key={question.id} className="ndoc-block ndoc-block--question">
                    <QuestionCard detail={detail} question={question} reload={reload} anchor={questionAnchor(question.id)} level="h3"
                      aids={aids.get(question.id)} ladder={<AidLadder detail={detail} questionId={question.id} reload={reload} />} />
                  </div>
                ))}
              </section>
            )}
          </article>
          <SelectionBar state={notes} stacked={!notesWide} />
          {portalOpen && (
            <ArtifactPortalStage
              stageRef={portalStageRef}
              probe={activeProbe}
              probes={probes}
              listOpen={probesListOpen}
              currentRevision={artifact.revision}
              currentVersionLabel={currentVersionLabel}
              recomposeBusy={recomposeBusy}
              recomposeError={recomposeError}
              rerunBusy={rerunBusy}
              onClose={closePortalKeepingScroll}
              onSelectProbe={(id) => openPortalKeepingScroll(id, false)}
              onUpdateUiState={handleUpdateProbeUi}
              onRerunProbe={(id) => void handleRerunProbe(id)}
              onApplyRecompose={(p) => void handleApplyRecompose(p)}
              locale={locale}
            />
          )}
          {showNotes && !portalOpen && <NotesMargin state={notes} stacked={!notesWide} />}
          {/* #398: comments at a video time live under the video, and the margin is absent when they are the only ones.
              Their thread (replies, « Send now », Continue in chat) still opens in the same panel the margin opens. */}
          {!hasNotes && openVideoThread && <ThreadPanel key={openVideoThread.id} note={openVideoThread} replies={notes.notes.filter(reply => reply.replyTo === openVideoThread.id)} state={notes} margin={scroller} />}

          {wide && contents && (
            <aside className="ndoc__toc" aria-label={N.contentsLabel}>
              <p className="ndoc__toc-title"><ListTree size={13} aria-hidden="true" />{N.contents}</p>
              {contents}
            </aside>
          )}
        </div>

        {place.variant !== 'inbox' && <PageEnd key={`${artifact.id}@${artifact.revision}`} state={pageEnd}
          vote={<OutputVote kind={documentOutputKind(artifact.kind, doc)} id={`artifact:${artifact.id}`} version={artifact.revision} />}
          onRead={read => { if (!requested || latest?.revision === artifact.revision) return prefs.change({ read }); }} />}
        {place.variant !== 'inbox' && <LocalKnowledgeGraph nodeKey={`artifact:${artifact.id}`} />}
        {place.after}

        {orphans.length > 0 && <OrphanAnswers attempts={orphans} place={place} />}

        <footer className="ndoc__foot">
          <DocumentProvenance detail={detail} document={doc} latest={latest} place={place} original={original} />
        </footer>
        </div>
      </div>
    </div>
  );
}

/* ───────────── #608: he writes in the document ───────────── */

type FlowModule = typeof import('../components/FlowEditor');
let flowModule: FlowModule | null = null;
let flowLoading: Promise<FlowModule | null> | null = null;
function loadFlow(): Promise<FlowModule | null> {
  flowLoading ??= import('../components/FlowEditor').then(module => (flowModule = module), () => { flowLoading = null; return null; });
  return flowLoading;
}

/** One flow: its headings and text as one editor. Until the editor's chunk is there, the same blocks read as usual. */
function Flow({ segment, writing, suggestMode, marks, passMarks, label, repository, pageContext, fallback }: {
  segment: Extract<Segment, { kind: 'flow' }>; writing: OwnerWriting; suggestMode?: boolean; marks: SectionMarks; passMarks?: ReadonlyMap<string, number>; label: string; repository: string | null; pageContext?: import('../components/SlashPageMenu').SlashPageContext; fallback: () => ReactNode;
}) {
  const { t } = useI18n();
  const [module, setModule] = useState<FlowModule | null>(flowModule);
  useEffect(() => { if (!module) void loadFlow().then(loaded => { if (loaded) setModule(loaded); }); }, [module]);
  const [content] = useState(() => flowContent(segment.blocks));
  const handle = useRef<FlowHandle | null>(null);
  const [empty, setEmpty] = useState(segment.blocks.length === 0);
  const events = useRef<FlowEvents>({ change: () => {} });
  events.current.change = () => { setEmpty(handle.current?.isEmpty() ?? false); writing.change(); };
  const { register, ids } = writing;
  useEffect(() => {
    register(segment.key, {
      blocks: () => {
        const json = handle.current?.json();
        if (!json) return segment.blocks;
        const out = flowBlocks(json, segment.blocks, content.plans, ids);
        handle.current?.assign(out.assigned);
        return out.blocks;
      },
    });
    return () => register(segment.key, null);
  }, [register, ids, segment, content]);
  if (!module) return <>{fallback()}</>;
  const Editor = module.default;
  // An empty flow after a figure stays a thin line until he writes in it.
  return (
    <div className={`ndoc-flow${segment.blocks.length === 0 && empty ? ' is-gap' : ''}`} data-flow={segment.key}>
      <Editor content={content.doc} label={label} placeholder={t.artifacts.native.writing.placeholder} repository={repository} marks={marks} passMarks={passMarks} handle={handle} events={events} editable={!writing.locked} suggestMode={suggestMode} pageContext={pageContext} />
    </div>
  );
}

/** « Edited by Tutor · 16 Nov » for each heading, as the editor draws it. */
function useSectionMarks(sections: SectionTools | null): SectionMarks {
  const { t, f } = useI18n(), N = t.artifacts.native;
  const nameOf = useCreatorName();
  const entries = Object.entries(sections?.edits ?? {}).map(([id, edit]) => {
    const day = f.shortDay(parisDay(edit.at) ?? edit.at.slice(0, 10));
    return [id, { text: edit.owner ? N.editedByYou(day) : N.editedBy((edit.by && nameOf(edit.by)) || N.someAgent, day), title: f.fullDateTime(edit.at) }] as const;
  });
  const key = JSON.stringify(entries);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => new Map(entries), [key]);
}

/** A passage in one line of at most 160 characters. */
function excerptOf(text: string): string {
  const plain = text.replace(/\s+/g, ' ').trim();
  return plain.length > 160 ? `${plain.slice(0, 159).trimEnd()}…` : plain;
}

/** « What changed since you read: Tutor removed your words « … » · Restore ». */
function RemovedWords({ artifactId, words, writing, done }: { artifactId: string; words: OwnerWords; writing: OwnerWriting; done: (revision: string) => void }) {
  const { t } = useI18n(), N = t.artifacts.native;
  const nameOf = useCreatorName();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const who = (words.removed?.by && nameOf(words.removed.by)) || N.someAgent;
  const excerpt = excerptOf(words.text);
  async function act(action: 'restore' | 'dismiss') {
    setBusy(true); setFailed(false);
    try { await writing.flush(); const result = await api.artifactWords(artifactId, { wordsId: words.id, action }); done(result.revision); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return (
    <p className="anote anote--info" role="status" data-removed-words={words.id}>
      <History size={13} aria-hidden="true" />
      <span><b>{N.writing.sinceRead}</b> {N.writing.removed(who)} « {excerpt} »</span>
      <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void act('restore')}>{N.writing.restore}</button>
      <button type="button" className="icon-btn icon-btn--sm" aria-label={N.writing.forget} title={N.writing.forget} disabled={busy} onClick={() => void act('dismiss')}><X size={13} aria-hidden="true" /></button>
      {failed && <span role="alert">{t.workItem.saveFailed}</span>}
    </p>
  );
}

/* ───────────── Added passages ───────────── */

/** « Added 27 Oct · what » above a passage added to an existing page; its source on hover, and the work document behind it when one is named. */
function AddedTags({ additions }: { additions: NonNullable<ArtifactDetail['artifact']['additions']> }) {
  const { t, f } = useI18n();
  const A = t.artifacts.native.added;
  return (
    <>
      {additions.map(addition => (
        <p key={addition.id} id={`added-${addition.id}`} className="ndoc-added" title={A.from(addition.source.label, f.fullDateTime(addition.at))}>
          <Sparkle size={12} aria-hidden="true" />
          <span className="ndoc-added__when">{A.on(f.shortDay(parisDay(addition.at) ?? addition.at.slice(0, 10)))}</span>
          <span className="ndoc-added__what">{addition.title}</span>
          {addition.change?.kind === 'corrected' && <span className="ndoc-added__fixed">{A.corrected}</span>}
          {addition.source.artifactId && <Link to={paths.artifact(addition.source.artifactId)} className="subtle-link" title={A.evidenceTitle}>{A.evidence}</Link>}
        </p>
      ))}
    </>
  );
}

/* ───────────── Blocks ───────────── */

/** #314: who last changed each section, for a document written with board_document. */
interface SectionTools { edits: Record<string, SectionEdit> }

/** Text blocks with margin notes beside them: they stay out of the editor, the notes need their frame. */
function anchoredTo(blocks: readonly DocumentBlock[]): Set<string> {
  const ids = new Set(blocks.map(block => block?.id));
  return new Set(blocks.flatMap(block => (block?.type === 'aside' && block.anchor && ids.has(block.anchor) && block.anchor !== block.id ? [block.anchor] : [])));
}

function Blocks({ sections, writing, suggestMode, onDocumentMutated, label, notes, blocks, detail, byQuestion, reload, scroller, lang, gates, resolveLink, aids, aidBlocks, originalFor, semanticSelectionByBlock, onSemanticSelect, onSemanticCompare, pendingTraceByBlock, acceptedPassByBlock, traceBusyId, traceErrorById, onResolveTrace }: {
  sections: SectionTools | null; writing: OwnerWriting | null; suggestMode?: boolean; onDocumentMutated?: () => void; label: string; notes: PageNotesState; blocks: DocumentBlock[]; detail: ArtifactDetail; byQuestion: Map<string, Question>; reload: () => void; scroller: RefObject<HTMLElement | null>; lang: string;
  gates: Gates; resolveLink: LinkResolver; aids: Map<string, AidText[]>; aidBlocks: ReadonlySet<string>; originalFor: (anchor: string | undefined) => string | null;
  semanticSelectionByBlock?: Record<string, string[]>;
  onSemanticSelect?: (selection: SemanticSelectionPayload) => void;
  onSemanticCompare?: (selection: SemanticSelectionPayload) => void;
  pendingTraceByBlock?: Map<string, RewriteTrace>;
  acceptedPassByBlock?: Map<string, number>;
  traceBusyId?: string | null;
  traceErrorById?: Record<string, string>;
  onResolveTrace?: (traceId: string, action: 'accept' | 'revert') => void;
}) {
  const { t } = useI18n();
  const N = t.artifacts.native;
  const contentBase = detail.contentBase ?? null;
  // Currently valid additions, by the block they precede: a retracted one never reaches the client.
  const added = new Map<string, NonNullable<ArtifactDetail['artifact']['additions']>>();
  for (const addition of detail.artifact.additions ?? []) added.set(addition.blockId, [...(added.get(addition.blockId) ?? []), addition]);
  const shown = new Set<string>();
  // Margin notes, by the block they extend. One without an anchor, or whose anchor is missing, stays in the flow.
  const ids = new Set(blocks.map(block => block?.id));
  const asides = new Map<string, Extract<DocumentBlock, { type: 'aside' }>[]>();
  for (const block of blocks) {
    if (block?.type === 'aside' && block.anchor && ids.has(block.anchor) && block.anchor !== block.id) asides.set(block.anchor, [...(asides.get(block.anchor) ?? []), block]);
  }
  const marginNotes = (block: DocumentBlock, rendered: ReactNode, key: string) => {
    const notes = asides.get(block.id);
    if (!notes?.length) return rendered;
    return (
      <div key={key} className="ndoc-anchored">
        {rendered}
        <div className="ndoc-margin">
          {notes.map(note => {
            const pCount = acceptedPassByBlock?.get(note.id);
            const pTier = pCount ? Math.min(3, pCount) : undefined;
            return (
              <aside
                key={note.id}
                id={blockAnchor(note.id)}
                data-block-id={note.id}
                data-rewrite-pass={pTier}
                title={pCount ? `Modifié par l’agent · Passe ${pCount}` : undefined}
                className="ndoc-aside"
              >
                <Markdown text={note.markdown} className="md--doc" resolveLink={resolveLink} />
              </aside>
            );
          })}
        </div>
      </div>
    );
  };
  let level: 1 | 2 | 3 = 1;
  let openedFor: string | null = null;
  const marks = useSectionMarks(sections);
  // #608: he writes in the flows (headings and text); figures, questions and media are islands between them.
  if (writing) {
    return (
      <>
        {writing.segments.map(segment => {
          if (segment.kind === 'island') return one(segment.block, segment.index);
          openedFor = null;
          for (const block of segment.blocks) if (block.type === 'heading') level = block.level === 3 ? 3 : 2;
          const tags = segment.blocks[0] ? added.get(segment.blocks[0].id) : undefined;
          const segTraces = pendingTraceByBlock
            ? segment.blocks.map(b => pendingTraceByBlock.get(b.id)).filter((tr): tr is RewriteTrace => Boolean(tr))
            : [];
          const key = `${writing.epoch}:${segment.key}`;
          // Keep ONE stable Fragment parent and Flow child slot regardless of tags or trace count so accepting/reverting
          // a rewrite trace NEVER unmounts/remounts FlowEditor and discards unsaved typing in a neighboring block.
          return (
            <Fragment key={key}>
              {tags ? <AddedTags additions={tags} /> : null}
              {segTraces.length > 0 && onResolveTrace ? (
                <div className="ndoc-flow__traces">
                  {segTraces.map(tr => (
                    <RewriteTraceInline
                      key={tr.id}
                      trace={tr}
                      busy={traceBusyId === tr.id}
                      error={traceErrorById?.[tr.id] ?? null}
                      onAccept={(id) => onResolveTrace(id, 'accept')}
                      onRevert={(id) => onResolveTrace(id, 'revert')}
                      locale={t.locale.startsWith('fr') ? 'fr' : 'en'}
                    />
                  ))}
                </div>
              ) : null}
              <Flow
                segment={segment}
                writing={writing}
                suggestMode={suggestMode}
                marks={marks}
                passMarks={acceptedPassByBlock}
                label={label}
                repository={null}
                pageContext={{
                  parentKey: `artifact:${detail.artifact.id}`,
                  artifactId: detail.artifact.id,
                  revision: detail.artifact.revision,
                  title: detail.artifact.title,
                  project: detail.artifact.project ?? null,
                  onDocumentMutated,
                }}
                fallback={() => segment.blocks.map((block, index) => renderBlock(block, `${key}:${index}`))}
              />
            </Fragment>
          );
        })}
      </>
    );
  }
  return <>{blocks.map((block, index) => one(block, index))}</>;

  function one(block: DocumentBlock, index: number): ReactNode {
        const key = typeof block?.id === 'string' && block.id ? `${block.id}` : `#${index}`;
        if (!block || typeof block !== 'object' || !BLOCK_TYPES.has(block.type)) {
          const type = block && typeof block === 'object' && typeof (block as { type?: unknown }).type === 'string' ? String((block as { type: string }).type) : '?';
          return <p key={key} className="ndoc-block anote anote--warn" role="note"><CircleAlert size={13} aria-hidden="true" /><span>{N.unknownBlock(type)}</span></p>;
        }
        // An opened aid: shown once, inside its question's card.
        if (aidBlocks.has(block.id)) return null;
        // Locked worked material: one notice per stretch, and nothing of the blocks themselves.
        if (gates.locked.has(block.id)) {
          openedFor = null;
          const run = gates.runs.get(block.id);
          return run ? <LockedNotice key={key} run={run} byQuestion={byQuestion} /> : null;
        }
        const ids = block.type !== 'question' ? gateOf(block).ids : [];
        const gate = ids.length ? JSON.stringify(ids) : null;
        const opens = gate !== null && gate !== openedFor;
        openedFor = gate;
        const rendered = renderBlock(block, key);
        const trace = pendingTraceByBlock?.get(block.id);
        const withTrace = trace && onResolveTrace ? (
          <Fragment key={key}>
            <RewriteTraceInline
              trace={trace}
              busy={traceBusyId === trace.id}
              onAccept={(id) => onResolveTrace(id, 'accept')}
              onRevert={(id) => onResolveTrace(id, 'revert')}
              locale={t.locale.startsWith('fr') ? 'fr' : 'en'}
            />
            {rendered}
          </Fragment>
        ) : rendered;
        const tags = added.get(block.id);
        const element = tags ? <Fragment key={key}><AddedTags additions={tags} />{withTrace}</Fragment> : withTrace;
        return opens
          ? <Fragment key={key}><p className="ndoc-worked"><LockOpen size={12} aria-hidden="true" />{N.locked.opened}</p>{element}</Fragment>
          : element;
  }

  function renderBlock(block: DocumentBlock, key: string): ReactNode {
        switch (block.type) {
          case 'heading': {
            level = block.level === 3 ? 3 : 2;
            const Tag = level === 3 ? 'h3' : 'h2';
            const heading = <Tag key={key} id={sectionAnchor(block.id)} tabIndex={-1} data-section={block.id} data-block-id={block.id} className={`ndoc-h ndoc-h${level}`}>{block.text}</Tag>;
            if (!sections) return heading;
            return (
              <Fragment key={key}>
                <SectionMark edit={sections.edits[block.id]} />
                {heading}
              </Fragment>
            );
          }
          case 'text':
            const passCount = acceptedPassByBlock?.get(block.id);
            const passTier = passCount ? Math.min(3, passCount) : undefined;
            return marginNotes(
              block,
              <div
                key={key}
                id={blockAnchor(block.id)}
                data-block-id={block.id}
                data-rewrite-pass={passTier}
                title={passCount ? `Modifié par l’agent · Passe ${passCount}` : undefined}
                className="ndoc-block ndoc-text"
              >
                <Markdown text={block.markdown} className="md--doc" resolveLink={resolveLink} />
              </div>,
              key,
            );
          case 'aside': {
            // Anchored notes are drawn beside their block (see `marginNotes`); the rest reads as a side note in the flow.
            if (block.anchor && asides.get(block.anchor)?.some(note => note.id === block.id)) return null;
            const asidePass = acceptedPassByBlock?.get(block.id);
            const asideTier = asidePass ? Math.min(3, asidePass) : undefined;
            return (
              <aside
                key={key}
                id={blockAnchor(block.id)}
                data-block-id={block.id}
                data-rewrite-pass={asideTier}
                title={asidePass ? `Modifié par l’agent · Passe ${asidePass}` : undefined}
                className="ndoc-aside is-flow"
              >
                <Markdown text={block.markdown} className="md--doc" resolveLink={resolveLink} />
              </aside>
            );
          }
          case 'image': {
            const mediaPass = acceptedPassByBlock?.get(block.id);
            const mediaTier = mediaPass ? Math.min(3, mediaPass) : undefined;
            return (
              <div
                key={key}
                data-block-id={block.id}
                data-rewrite-pass={mediaTier}
                title={mediaPass ? `Légende modifiée par l’agent · Passe ${mediaPass}` : undefined}
                className={`ndoc-block ndoc-block--media${block.wide ? ' is-wide' : ''}`}
              >
                <DocumentImage block={block} contentBase={contentBase} artifactId={detail.artifact.id} selectedObsIds={semanticSelectionByBlock?.[block.id]} onSemanticSelect={onSemanticSelect} onSemanticCompare={onSemanticCompare} />
              </div>
            );
          }
          case 'video': {
            const mediaPass = acceptedPassByBlock?.get(block.id);
            const mediaTier = mediaPass ? Math.min(3, mediaPass) : undefined;
            return (
              <div
                key={key}
                data-block-id={block.id}
                data-rewrite-pass={mediaTier}
                title={mediaPass ? `Légende modifiée par l’agent · Passe ${mediaPass}` : undefined}
                className={`ndoc-block ndoc-block--media${block.wide ? ' is-wide' : ''}`}
              >
                <DocumentVideo key={detail.artifact.revision} block={block} contentBase={contentBase} lang={lang} notes={notes} />
              </div>
            );
          }
          case 'interactive': {
            const mediaPass = acceptedPassByBlock?.get(block.id);
            const mediaTier = mediaPass ? Math.min(3, mediaPass) : undefined;
            return (
              <div
                key={key}
                data-block-id={block.id}
                data-rewrite-pass={mediaTier}
                title={mediaPass ? `Légende modifiée par l’agent · Passe ${mediaPass}` : undefined}
                className={`ndoc-block ndoc-block--media${block.wide ? ' is-wide' : ''}`}
              >
                <DocumentFigure block={block} contentBase={contentBase} lang={lang} scrollRoot={scroller} />
              </div>
            );
          }
          case 'model3d':
            return <div key={key} id={blockAnchor(block.id)} className="ndoc-block ndoc-block--media is-wide"><Suspense fallback={<p>Loading the model explorer…</p>}><ModelExplorer key={`${detail.artifact.revision}:${block.id}`} block={block} lessonId={detail.artifact.id} /></Suspense></div>;
          case 'original':
            return <div key={key} className="ndoc-block"><DocumentOriginal block={block} originalHref={originalFor(block.anchor)} /></div>;
          case 'question': {
            const question = byQuestion.get(block.questionId);
            // A question appears once, where the text first places it.
            if (question && shown.has(question.id)) return null;
            if (question) shown.add(question.id);
            const heading = level >= 3 ? 'h4' : level === 2 ? 'h3' : 'h2';
            return (
              <div key={key} id={blockAnchor(block.id)} className="ndoc-block ndoc-block--question">
                {question
                  ? <QuestionCard detail={detail} question={question} reload={reload} anchor={questionAnchor(question.id)} level={heading}
                    aids={aids.get(question.id)} ladder={<AidLadder detail={detail} questionId={question.id} reload={reload} />} />
                  : <p className="anote anote--warn" role="note"><CircleAlert size={13} aria-hidden="true" /><span>{N.questionMissing}</span></p>}
              </div>
            );
          }
          default:
            return null;
        }
  }
}

/**
 * Where locked worked material sits: what opens it and the way to the
 * question(s) still waiting, never the material's own title, text or media.
 * A joint gate names each remaining question by its title.
 */
function LockedNotice({ run, byQuestion }: { run: LockedRun; byQuestion: Map<string, Question> }) {
  const { t } = useI18n();
  const L = t.artifacts.native.locked;
  function go(event: MouseEvent<HTMLAnchorElement>, questionId: string) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = window.document.getElementById(questionAnchor(questionId));
    if (!target) return;
    event.preventDefault();
    target.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
    target.focus({ preventScroll: true });
  }
  const remaining = run.waitingOn.map(id => byQuestion.get(id)).filter((question): question is Question => question !== undefined);
  const unknown = run.waitingOn.some(id => !byQuestion.has(id));
  const single = run.joint ? null : run.questionIds[0];
  return (
    <div id={run.anchor} tabIndex={-1} className="ndoc-block nlocked" role="note" aria-label={L.label}>
      <Lock size={14} aria-hidden="true" className="nlocked__icon" />
      <div className="nlocked__body">
        <p className="nlocked__label">{L.label}</p>
        {single !== null
          ? <>
            <p className="nlocked__text">{byQuestion.has(single) ? L.text : L.missingQuestion}</p>
            {byQuestion.has(single) && <a className="subtle-link nlocked__go" href={`#${questionAnchor(single)}`} onClick={event => go(event, single)}>{L.go}</a>}
          </>
          : <>
            <p className="nlocked__text">{remaining.length ? L.textAll : L.missingQuestion}</p>
            {remaining.length > 0 && (
              <ul className="nlocked__list">
                {remaining.map(question => (
                  <li key={question.id}>
                    <a className="subtle-link" href={`#${questionAnchor(question.id)}`} onClick={event => go(event, question.id)}>{question.title}</a>
                  </li>
                ))}
              </ul>
            )}
            {remaining.length > 0 && unknown && <p className="nlocked__text">{L.missingQuestion}</p>}
          </>}
      </div>
    </div>
  );
}

/* ───────────── Contents ───────────── */

function Contents({ outline, active, detail, byQuestion, onGo }: {
  outline: OutlineItem[]; active: string | null; detail: ArtifactDetail; byQuestion: Map<string, Question>; onGo: (item: OutlineItem) => void;
}) {
  const { t } = useI18n();
  const N = t.artifacts.native;
  return (
    <nav className="ntoc" aria-label={N.contentsLabel}>
      <ol className="ntoc__list">
        {outline.map(item => {
          const current = item.kind === 'section' && item.id === active;
          const question = item.kind === 'question' ? byQuestion.get(item.questionId) : undefined;
          return (
            <li key={`${item.kind}:${item.id}`} className={`ntoc__item ntoc__item--${item.kind}${item.kind === 'section' && item.level === 3 ? ' is-sub' : ''}`}>
              <a href={`#${item.anchor}`} className={`ntoc__link${current ? ' is-current' : ''}`} aria-current={current ? 'location' : undefined}
                onClick={event => { event.preventDefault(); onGo(item); }}>
                {item.kind === 'section'
                  ? <span className="ntoc__text">{item.text}</span>
                  : <>
                    <span className="ntoc__text"><span className="sr-only">{N.contentsQuestion}: </span>{item.title}</span>
                    {question && <StateLabel state={questionState(question.id, detail.attempts, detail.drafts, currentOf(question, detail.artifact.revision))} />}
                  </>}
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/* ───────────── Where you are ───────────── */

/**
 * The section you are reading, for the contents; the resume marker, saved a
 * few seconds after you settle (never "read"); and the place a link or your
 * last visit asks for, once, when the page opens.
 */
function useReadingPosition(scroller: RefObject<HTMLElement | null>, doc: NativeDocument, artifact: ArtifactSummary, wantedQuestion: string | null, gates: Gates, anchor?: string | null) {
  const [section, setSection] = useState<string | null>(null);
  const [notice, setNotice] = useState<'resumed' | 'missing' | null>(null);
  const armed = useRef(false);
  const saved = useRef<string | null>(artifact.pagePosition ?? null);
  const savedQuestion = useRef<string | null>(artifact.position ?? null);
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(artifact);
  latest.current = artifact;

  // Once, on open: the question in the address, a section in the hash, else where you left off.
  useLayoutEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const hash = window.location.hash.slice(1) || anchor;
    const resume = resumeBlock(artifact);
    // A place still locked opens at its notice: the place is kept, its content is not shown.
    const placeOf = (blockId: string) => {
      const locked = gates.anchorOf.get(blockId);
      if (locked) return window.document.getElementById(locked);
      return window.document.getElementById(sectionAnchor(blockId)) ?? window.document.getElementById(blockAnchor(blockId));
    };
    const fromHash = hash && /^[sb]-/.test(hash) ? placeOf(hash.slice(2)) : hash && hash.startsWith('q-') ? window.document.getElementById(hash) : null;
    const target = (wantedQuestion && window.document.getElementById(questionAnchor(wantedQuestion))) || fromHash;
    if (target) {
      target.scrollIntoView({ block: 'start' });
      target.focus({ preventScroll: true });
    } else if (resume) {
      const place = placeOf(resume);
      if (place) { setNotice('resumed'); window.requestAnimationFrame(() => place.scrollIntoView({ block: 'start' })); } else setNotice('missing');
    }
    const arm = window.setTimeout(() => { armed.current = true; }, ARM_AFTER);
    return () => window.clearTimeout(arm);
    // Only when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const top = root.getBoundingClientRect().top + 96;
      let current: string | null = null;
      root.querySelectorAll<HTMLElement>('[data-section]').forEach(element => {
        if (element.getBoundingClientRect().top <= top) current = element.dataset.section ?? null;
      });
      setSection(current);
      if (root.scrollTop < 40) setNotice(value => (value === 'resumed' ? null : value));
      if (!armed.current) return;
      const marker = current ? BLOCK_MARKER + current : null;
      if (!marker || marker === saved.current) return;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        saved.current = marker;
        const { id, revision } = latest.current;
        // A resume marker for this revision only. Never read, never learned.
        void api.artifactPreferences(id, { pagePosition: marker, revision }).then(() => noteReadingTime(id), () => undefined);
      }, SAVE_EVERY);
    };
    const onScroll = () => { if (!frame) frame = window.requestAnimationFrame(measure); };
    measure();
    root.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      root.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
      window.clearTimeout(timer.current);
    };
  }, [scroller, doc]);

  // The question you work on, kept as the other resume marker, like the original-layout reader does.
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const onFocus = (event: FocusEvent) => {
      const card = (event.target as HTMLElement | null)?.closest?.('[data-question]') as HTMLElement | null;
      const id = card?.dataset.question;
      if (!id) return;
      const marker = QUESTION_MARKER + id;
      if (marker === savedQuestion.current) return;
      savedQuestion.current = marker;
      const { id: artifactId, revision } = latest.current;
      void api.artifactPreferences(artifactId, { position: marker, revision }).then(() => noteReadingTime(artifactId), () => undefined);
    };
    root.addEventListener('focusin', onFocus);
    return () => root.removeEventListener('focusin', onFocus);
  }, [scroller]);

  const toTop = () => {
    scroller.current?.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
    window.document.getElementById('ndoc-title')?.focus({ preventScroll: true });
    setNotice(null);
  };
  return { section, notice, toTop, dismiss: () => setNotice(null) };
}

/**
 * The question whose answer box last received focus, for the assistant's page
 * line: its ID only, never the draft, and no navigation. A new address (a
 * contents choice, a link) takes over again.
 */
function useAnsweringQuestion(scroller: RefObject<HTMLDivElement | null>, query: string): string | null {
  const [answering, setAnswering] = useState<{ id: string; query: string } | null>(null);
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const onFocus = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest?.('.aanswer textarea, .aanswer input, .aanswer select')) return;
      const id = (target.closest('[data-question]') as HTMLElement | null)?.dataset.question;
      if (id) setAnswering(previous => (previous?.id === id && previous.query === window.location.search ? previous : { id, query: window.location.search }));
    };
    root.addEventListener('focusin', onFocus);
    return () => root.removeEventListener('focusin', onFocus);
  }, [scroller]);
  return answering && answering.query === query ? answering.id : null;
}

/* ───────────── Earlier answers and provenance ───────────── */

function OrphanAnswers({ attempts, place }: { attempts: ArtifactAttempt[]; place: ReadingPlace }) {
  const { t, f } = useI18n();
  const P = t.artifacts.native.provenance;
  const now = useNow();
  return (
    <section className="ndoc-orphans" aria-labelledby="ndoc-orphans">
      <h2 id="ndoc-orphans" className="ndoc-orphans__title"><History size={14} aria-hidden="true" />{P.orphanAnswers}</h2>
      <p className="ndoc-intro">{P.orphanAnswersIntro}</p>
      <ul className="acourse-attempts">
        {attempts.map(attempt => (
          <li key={attempt.id} className="acourse-attempt">
            <StateLabel state={attemptState(attempt)} />
            <span className="mono">{attempt.questionId}</span>
            <span className="muted" title={f.fullDateTime(attempt.createdAt)}>{t.artifacts.attempts.at(f.relativeTime(attempt.createdAt, now))} · {P.answeredOn(short(attempt.revision))}</span>
            <Link to={place.link({ revision: attempt.revision, question: attempt.questionId })} className="subtle-link">{P.openThere}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function DocumentProvenance({ detail, document: doc, latest, place, original }: {
  detail: ArtifactDetail; document: NativeDocument; latest: ArtifactSummary | null; place: ReadingPlace; original: string | null;
}) {
  const { t, f } = useI18n();
  const r = t.artifacts.reader;
  const P = t.artifacts.native.provenance;
  const artifact = detail.artifact;
  const source = doc.source;
  const revisions = detail.revisions ?? [];
  const newest = latest?.revision ?? revisions[0]?.revision ?? artifact.revision;
  const coverage = source?.coverage;
  const full = coverage ? coverage.placedChars >= coverage.sourceChars : false;
  return (
    <details className="aprov ndoc-prov">
      <summary>{P.title}{artifact.warnings.length > 0 && <span className="tag tag--warn"><TriangleAlert size={11} aria-hidden="true" />{artifact.warnings.length}</span>}</summary>
      <dl className="aprov__facts">
        <div><dt title={r.revisionTitle}>{r.provRevision}</dt><dd className="mono">{artifact.revision}</dd></div>
        <div><dt>{r.provId}</dt><dd className="mono">{artifact.id}</dd></div>
        <div><dt>{r.provRegistered}</dt><dd>{f.fullDateTime(artifact.registeredAt)}</dd></div>
        <div><dt>{r.provStorage}</dt><dd>{isLinkOnly(artifact) ? r.linkOnly : artifact.stored ? r.provStored : r.noContent}</dd></div>
        {artifact.creator?.nativeId && <div><dt>{r.provCreator}</dt><dd className="mono">{creatorBoardId(artifact.creator)}</dd></div>}
        {source && (
          <>
            <div><dt>{P.converted}</dt><dd>{f.fullDateTime(source.convertedAt)} · {source.fromRevision ? P.convertedFrom(source.fromRevision) : P.importedSource}</dd></div>
            <div><dt>{P.converter}</dt><dd className="mono">{source.converter}</dd></div>
            {coverage && (
              <div><dt>{r.originalLayout}</dt><dd>
                {full ? P.coverageFull : <span className="tag tag--warn">{P.coverage(f.exact(coverage.placedChars), f.exact(coverage.sourceChars))}</span>}
                {original && <> · <Link to={original} className="subtle-link">{t.artifacts.native.openOriginal}</Link></>}
              </dd></div>
            )}
          </>
        )}
      </dl>
      {artifact.warnings.length > 0 && (
        <div className="ndoc-prov__block">
          <p className="ndoc-prov__label">{r.notes}</p>
          <ul className="ndoc-prov__notes">{artifact.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
        </div>
      )}
      {revisions.length > 0 && (
        <div className="ndoc-prov__block">
          <p className="ndoc-prov__label">{P.revisions}</p>
          <p className="muted">{P.revisionsIntro}</p>
          <ol className="ndoc-revs">
            {revisions.map(item => {
              const shown = item.revision === artifact.revision;
              const isNewest = item.revision === newest;
              return (
                <li key={item.revision} className={`ndoc-rev${shown ? ' is-shown' : ''}`}>
                  <span title={f.fullDateTime(item.registeredAt)}>{f.fullDateTime(item.registeredAt)}</span>
                  <span className="mono ndoc-rev__id" title={item.revision}>{short(item.revision)}</span>
                  {item.title !== artifact.title && <span className="ndoc-rev__title">{item.title}</span>}
                  <span className="muted">{P.questions(item.questionCount)}</span>
                  {isNewest && <span className="tag">{P.latest}</span>}
                  {shown
                    ? <span className="tag">{P.shown}</span>
                    : <Link to={place.link({ revision: isNewest ? null : item.revision })} className="subtle-link">{P.open}</Link>}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </details>
  );
}

const short = (revision: string) => (revision.length > 12 ? revision.slice(0, 12) : revision);

function reducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/** The element that really scrolls this reading: the reading itself, or the pane around it when the reading does not scroll. */
function useScrollRoot(view: RefObject<HTMLDivElement | null>): RefObject<HTMLElement | null> {
  return useMemo(() => ({
    get current(): HTMLElement | null {
      for (let node: HTMLElement | null = view.current; node; node = node.parentElement) {
        const overflow = getComputedStyle(node).overflowY;
        if (overflow === 'auto' || overflow === 'scroll') return node;
      }
      return view.current;
    },
  }) as RefObject<HTMLElement | null>, [view]);
}

function useWidth(ref: RefObject<HTMLElement | null>): number {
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
