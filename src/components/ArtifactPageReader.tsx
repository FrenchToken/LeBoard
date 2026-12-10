import { applyCommittedPagePatchToFrame, setActiveArtifactMeta } from '../lib/leclickyBridge';
import { subscribeStream } from '../lib/sharedStream';
import { PAGE_PATCH_SSE_EVENT, type PagePatchBroadcast } from '../../shared/leclicky';
import { PAGE_PATCHED_EVENT } from './ClickyLivePatchBar';
import { WrittenFor } from './WrittenFor';
import { Select } from './Select';
import { ReaderSideSlot } from './ReaderSideSlot';
import { isObserver } from '../lib/uiTelemetry';
import { MenuChoice } from './MenuChoice';
import { pageStepStates } from '../lib/pageSteps';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ExternalLink, MessageSquarePlus } from 'lucide-react';
import { pageAuthor, pageCreator, type PageDetail, type PageVersion } from '../../shared/pages';
import { api, ApiFailure } from '../api';
import { Link, navigate, paths } from '../router';
import { useI18n } from '../i18n';
import { useResource } from '../lib/hooks';
import { useHash } from '../lib/pageContext';
import { refreshCatalogue } from '../lib/catalogue';
import { useShortDay } from '../components/CatalogueRow';
import { DesktopLink, PageFrame, type FramePick } from './PageFrame';
import { pageOutputKind } from '../../shared/page-notes';
import { OutputVote } from './OutputVote';
import { PageEnd, usePageEnd } from './PageEnd';
import { LinkedFrom } from './LinkedFrom';
import { LocalKnowledgeGraph } from './KnowledgeGraphView';
import { ArtifactStatus, useArtifactAnchor, type ArtifactAnchor } from './ArtifactStatus';
import { NotesMargin, SelectionBar, ShowCommentsPill, usePageNotes, type PageNotesState } from '../components/PageNotes';
import type { PartHosts } from '../components/PartsForm';
import { tabOf, useAttention } from '../lib/attention';
import { linkedPageIds, linkedStep } from '../lib/pageQuestions';
import { usePrivacy, usePrivateText } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';
import { ReaderQuestion } from './ReaderQuestions';
import type { InputRequest } from '../../shared/attention';
import { PageCardParts } from './PageCardParts';
import { PageOutline } from './PageOutline';
import { CaughtUp, ResumeLine, sinceRead, useNewSinceWords, useReadMark } from './ReadSince';
import '../styles/pages.css';

/*
 * One agent HTML page, opened from Artifacts. Opening the latest version
 * marks it read (the list shows it grey). The page runs on the separate
 * content origin, sandboxed, without network access. Nothing here edits or
 * deletes a page. The questions that link this page come under it, with
 * their answer form (Owner, 29/10).
 */

/** What the page gives the strip above it (ArtifactsShell): its own controls, and who wrote the version shown. */
export interface PageChrome { controls: ReactNode; author: { sessionId: string; provider: 'claude' | 'codex' | 'gemini' } | null; title: string; href: string }

interface ReaderProps {
  id: string; version: number | null; strip: (chrome: PageChrome | null) => ReactNode;
  step?: string | null; request?: InputRequest; onVersionChange?: (version: number) => void;
  /** Opened by the Board, not by him: it is not marked read and no opening is recorded. */
  unseen?: boolean;
  variant?: 'inbox' | 'artifact';
}

/** One page, beside the Artifacts list. The strip above it comes from the list's entry. */
export function ArtifactPageReader(props: ReaderProps) {
  return <div className="pages"><PageViewer {...props} /></div>;
}

function PageViewer({ id, version, strip, ...placement }: ReaderProps) {
  const { t } = useI18n();
  const detail = useResource(`page:${id}`, (_, signal) => api.page(id, signal));
  const privacy = usePrivateText([detail.data?.project === 'career' ? 'career' : null, detail.data?.title, detail.data?.summary]);
  useMarkPageRead(placement.unseen || privacy.masked ? null : detail.data, version, placement.variant === 'inbox');
  if (!detail.data) {
    if (detail.error instanceof ApiFailure && detail.error.code === 'PAGE_DELETED') {
      const D = t.catalogue.deletion;
      return (
        <>
          {strip(null)}
          <div className="pages-viewer pages-viewer--empty is-removed" role="status" data-removed-state="page">
            <h2>{D.removedHeading}</h2>
            <p>{D.removedPage}</p>
            <p><Link to={paths.library(null, '?view=deleted')} className="btn btn--ghost btn--sm">{D.openDeleted}</Link></p>
          </div>
          {placement.request && <section className="page-questions"><ReaderQuestion request={placement.request} /></section>}
        </>
      );
    }
    return <>{strip(null)}<div className="pages-viewer pages-viewer--empty" role="status"><p>{detail.error ? (detail.error instanceof ApiFailure && detail.error.status === 404 ? t.pages.missing : t.pages.failed) : t.pages.loading}</p></div>{detail.error && placement.request && <section className="page-questions"><ReaderQuestion request={placement.request} /></section>}</>;
  }
  return <LoadedPage key={`${id}:${version}`} page={detail.data} version={version} strip={strip} reloadPage={detail.refresh} {...placement} />;
}

function LoadedPage(props: Omit<ReaderProps, 'id'> & { page: PageDetail; reloadPage?: () => void }) {
  const { page, version, strip, request } = props;
  const privacy = usePrivateText([page.project === 'career' ? 'career' : null, page.title, page.summary]);
  const { t } = useI18n();
  if (privacy.masked) return <>{strip(null)}<p className="pages-viewer--empty">{t.privacy.content}</p></>;
  if (version !== null && !page.versions.some(item => item.version === version)) return <>{strip(null)}<p className="pages-viewer--empty" role="status">{t.pages.versionMissing}</p>{request && <section className="page-questions"><ReaderQuestion request={request} /></section>}</>;
  return <LoadedVersion {...props} />;
}

function LoadedVersion({ page, version, strip, step, request, onVersionChange, unseen, variant, reloadPage }: Omit<ReaderProps, 'id'> & { page: PageDetail; reloadPage?: () => void }) {
  const { t } = useI18n();
  const short = useShortDay();
  // #491: the version he opened stays until he asks for another: a republish by the page's agent never reloads the page under him.
  const [pinned, setPinned] = useState(page.versions[0].version);
  const current = page.versions.find(v => v.version === (version ?? pinned)) ?? page.versions[0];
  const notesRef = useRef<ReturnType<typeof usePageNotes> | null>(null);
  const restore = useRef<{ id: string; offset: number; scroll: number; reset?: boolean } | null>(null);
  const notes = usePageNotes(page.id, current.version, false, note => {
    // « Show the new version »: the page loads at the same place. The changed passage keeps its distance from the top of the window.
    const toVersion = note.change?.toVersion;
    if (!toVersion) return;
    const frame = document.querySelector<HTMLElement>('iframe.pages-frame'), stage = document.querySelector<HTMLElement>('.page-stage');
    const top = notesRef.current?.tops[note.id];
    const scroller = frame ? scrollParent(frame) : null;
    if (frame && scroller) {
      restore.current = { id: note.id, offset: top === undefined ? 0 : frame.getBoundingClientRect().top + top, scroll: scroller.scrollTop };
      // Keep the room the page had while the new version loads, so nothing clamps the scroll.
      if (stage) stage.style.minHeight = `${stage.offsetHeight}px`;
    }
    setPinned(toVersion);
    if (version !== null) navigate(`${paths.artifacts(page.id, toVersion === page.latest.version ? null : toVersion)}#note-${note.id}`, { replace: true });
  });
  notesRef.current = notes;
  // The new version is not in this page's list yet: read the page again.
  const waitingFor = Math.max(0, ...notes.notes.map(note => note.change?.state === 'changed' ? note.change.toVersion ?? 0 : 0));
  useEffect(() => { if (waitingFor > page.latest.version) reloadPage?.(); }, [waitingFor, page.latest.version, notes.notes.length]);
  // Expose active page id/version to Clicky Live Studio & reload cleanly when a live DOM patch commits v+1.
  useEffect(() => {
    setActiveArtifactMeta({ pageId: page.id, pageVersion: current.version, title: page.title });
    return () => setActiveArtifactMeta(null);
  }, [page.id, current.version, page.title]);
  const [livePatchNotice, setLivePatchNotice] = useState<{ version: number; summary: string } | null>(null);
  const lastAppliedPatchRef = useRef<string | null>(null);

  useEffect(() => {
    const onPatched = (ev: Event) => {
      const detail = (ev as CustomEvent<{ pageId?: string; version?: number }>).detail;
      if (!detail || detail.pageId !== page.id || typeof detail.version !== 'number') return;
      // If SSE already patched the DOM in-place for this version, keep the live frame without a jarring reload.
      if (lastAppliedPatchRef.current === `${page.id}:${detail.version}`) return;
      reloadPage?.();
      setPinned(detail.version);
      if (version !== null) navigate(paths.artifacts(page.id, null), { replace: true });
    };
    window.addEventListener(PAGE_PATCHED_EVENT, onPatched);
    return () => window.removeEventListener(PAGE_PATCHED_EVENT, onPatched);
  }, [page.id, reloadPage, version]);

  // Zero-reload live DOM sync when an agent calls board_document(action: "patch_block") or Clicky commits v+1.
  useEffect(() => {
    let clearTimer: number | null = null;
    const off = subscribeStream(
      '/api/live',
      event => {
        if (event.type !== PAGE_PATCH_SSE_EVENT) return;
        let payload: PagePatchBroadcast | null = null;
        try {
          payload = JSON.parse(event.data) as PagePatchBroadcast;
        } catch {
          return;
        }
        if (!payload || payload.kind !== 'page' || payload.id !== page.id) return;
        const patchKey = `${payload.id}:${payload.version ?? payload.at}`;
        if (lastAppliedPatchRef.current === patchKey) return;
        void applyCommittedPagePatchToFrame(payload).then(patchedInPlace => {
          if (patchedInPlace) {
            lastAppliedPatchRef.current = patchKey;
            if (typeof payload!.version === 'number') {
              setActiveArtifactMeta({ pageId: page.id, pageVersion: payload!.version, title: page.title });
              setLivePatchNotice({ version: payload!.version, summary: payload!.summary });
              if (clearTimer) window.clearTimeout(clearTimer);
              clearTimer = window.setTimeout(() => setLivePatchNotice(null), 3200);
            }
          } else {
            reloadPage?.();
            if (typeof payload!.version === 'number') setPinned(payload!.version);
          }
        });
      },
      [PAGE_PATCH_SSE_EVENT],
    );
    return () => {
      if (clearTimer) window.clearTimeout(clearTimer);
      off();
    };
  }, [page.id, page.title, reloadPage]);
  // After the new version reports where its passages are, put the changed passage back where it was in the window.
  useEffect(() => {
    const wanted = restore.current;
    if (!wanted) return;
    // The reader first forgets the old version's positions; only the new frame's report counts.
    if (!notes.reported) { wanted.reset = true; return; }
    if (!wanted.reset) return;
    const frame = document.querySelector<HTMLElement>('iframe.pages-frame'), scroller = frame ? scrollParent(frame) : null, top = notes.tops[wanted.id];
    if (!frame || !scroller) return;
    const place = () => {
      const at = notesRef.current?.tops[wanted.id];
      scroller.scrollTop = at === undefined ? wanted.scroll : scroller.scrollTop + (frame.getBoundingClientRect().top + at) - wanted.offset;
      return scroller.scrollTop;
    };
    // The page keeps laying out for a moment (fonts, figures): put the passage back again, unless he scrolled meanwhile.
    let set = place();
    const timers = [250, 700, 1400].map(delay => window.setTimeout(() => { if (Math.abs(scroller.scrollTop - set) <= 2) set = place(); }, delay));
    restore.current = null;
    const stage = document.querySelector<HTMLElement>('.page-stage');
    timers.push(window.setTimeout(() => { if (stage) stage.style.minHeight = ''; }, 1600));
  }, [notes.reported, notes.tops, current.version]);
  // #450: outside the Inbox, the read version is the one he had read when the page opened (opening it marks it read).
  const mark = useReadMark(page);
  const since = useNewSinceWords(mark);
  const inbox = variant === 'inbox';
  const readVersion = inbox ? page.readVersion : mark.version && mark.version < current.version ? mark.version : null;
  const steps = pageStepStates(page.steps?.[current.version] ?? [], readVersion ? page.steps?.[readVersion] ?? null : null, request, inbox);
  const stepState = { steps, inbox, show: t.attention.page.show, answered: t.attention.page.answered, earlier: t.attention.page.earlier, fresh: inbox ? t.attention.page.newExplanation : since.fresh };
  const fresh = inbox ? [] : sinceRead(page, current.version, mark);
  const [resume, setResume] = useState<{ id: string; serial: number } | null>(null);
  // #449: Today's « Reprendre où tu t'es arrêté » opens `?reprendre=1`: land on the first section new since his read, once.
  useEffect(() => {
    if (!inbox && fresh.length && new URLSearchParams(window.location.search).has('reprendre')) setResume({ id: fresh[0].id, serial: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The end of the page (#69): read, rating and a last comment, in Artifacts and in the Inbox alike.
  const end = usePageEnd({ key: `page:${page.id}`, version: String(current.version), unseen });
  const passage = useArtifactAnchor();
  const controls = <>
    {page.versions.length > 1 && (
      variant === 'inbox' ? <MenuChoice className="pages-bar__version" label={t.pages.versions(page.versions.length)} value={String(current.version)}
        options={page.versions.map(v => ({ value: String(v.version), label: t.catalogue.strip.version(v.version, short(v.publishedAt)) }))}
        onChange={value => onVersionChange?.(Number(value))} /> : (
      <Select className="pages-bar__version" value={current.version} aria-label={t.pages.versions(page.versions.length)}
        onChange={event => { const v = Number(event.target.value); setPinned(v); if (onVersionChange) onVersionChange(v); else navigate(`${paths.artifacts(page.id, v === page.latest.version ? null : v)}${window.location.hash}`, { replace: true }); }}>
        {page.versions.map(v => <option key={v.version} value={v.version} title={v.note ?? undefined}>{t.catalogue.strip.version(v.version, short(v.publishedAt))}</option>)}
      </Select>)
    )}
    <button type="button" data-guide-id="reader-add-note" className="icon-btn" title={t.pageNotes.onPage} aria-label={t.pageNotes.onPage} onClick={() => {
      notes.setDraft({ selector: null, top: 0 });
      // The margin opens at the top of the page, or under it on a narrow reader: the box you write in comes into view.
      window.requestAnimationFrame(() => document.querySelector('.note-composer')?.scrollIntoView({ block: 'center' }));
    }}><MessageSquarePlus size={14} aria-hidden="true" /></button>
    {page.desktop && <DesktopLink url={page.desktop.url} />}
    {current.contentUrl && <a className="icon-btn" data-guide-id="reader-open-raw" href={current.contentUrl} target="_blank" rel="noreferrer" title={t.pages.openRaw} aria-label={t.pages.openRaw}><ExternalLink size={14} /></a>}
  </>;
  return (
    <article className="pages-viewer" aria-label={page.title}>
      {strip({ controls, author: pageAuthor(current.source) ?? pageCreator(page), title: page.title, href: `${paths.artifacts(page.id, current.version)}${step ? `#${encodeURIComponent(step)}` : window.location.hash}` })}
      {/* #497 phase 3: what the page assumes he knows. Absent when it declares nothing. */}
      {current.assumes?.length ? <WrittenFor key={`${page.id}:${current.version}`} assumes={current.assumes} page /> : null}
      <ArtifactStatus key={page.id} artifactKey={`page:${page.id}`} onAnchor={passage.go} />
      {livePatchNotice ? (
        <div className="pages-live-patch-toast" role="status" aria-live="polite" data-live-patch-version={livePatchNotice.version}>
          <span>Mis à jour en direct · v{livePatchNotice.version}</span>
          {livePatchNotice.summary ? <span> — {livePatchNotice.summary}</span> : null}
        </div>
      ) : null}
      {current.contentUrl && <ResumeLine steps={fresh} mark={mark} onResume={id => setResume(old => ({ id, serial: (old?.serial ?? 0) + 1 }))} />}
      {current.contentUrl
        ? <PageOutline key={current.version} pageId={page.id} focused={request} fresh={fresh.map(step => step.id)}><PageStage pageId={page.id} src={current.contentUrl} title={t.pages.frame(page.title)} pageVersion={current.version} notes={notes} step={step} request={request} stepState={stepState} anchor={passage.anchor} onAddress={passage.go} views={{ pageId: page.id, version: current }} resume={resume} /></PageOutline>
        : <><div className="pages-viewer--empty"><p>{t.pages.unavailable}</p></div>{request && <section className="page-questions"><ReaderQuestion request={request} /></section>}</>}
      {current.contentUrl && !inbox && <CaughtUp pageId={page.id} version={current.version} active={fresh.length > 0} />}
      {current.contentUrl && variant !== 'inbox' && <PageEnd key={`${end.target.key}@${end.target.version}`} state={end} vote={<OutputVote kind={pageOutputKind(page)} id={`page:${page.id}`} version={String(current.version)} />} onComment={notes.reload} />}
      {/* #458: « Lié depuis », the projects and pages that link this page (Obsidian's backlinks). */}
      {variant !== 'inbox' && page.linkedFrom && <div className="lf-page"><LinkedFrom items={page.linkedFrom} /></div>}
      {variant !== 'inbox' && <div className="lf-page"><LocalKnowledgeGraph nodeKey={`page:${page.id}`} /></div>}
    </article>
  );
}

/** The nearest ancestor that scrolls (the window when none does). */
function scrollParent(from: HTMLElement): HTMLElement {
  for (let node = from.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return (document.scrollingElement ?? document.documentElement) as HTMLElement;
}

/** Opening the latest version marks the page read once; an earlier version does not. */
export function useMarkPageRead(page: PageDetail | null, version: number | null, inbox: boolean) {
  const recorded = useRef<string | null>(null);
  useEffect(() => {
    if (!page || !inbox || isObserver()) return;
    const selected = version ?? page.latest.version;
    if (!page.versions.some(v => v.version === selected)) return;
    const key = `${page.id}:${selected}`; if (recorded.current === key) return; recorded.current = key;
    void api.recordRead(`page:${page.id}`, String(selected), true).catch(() => { recorded.current = null; });
  }, [page, version, inbox]);
  const marked = useRef<string | null>(null);
  useEffect(() => {
    if (!page || isObserver() || page.read || (version !== null && version !== page.latest.version)) return;
    const key = `${page.id}:${page.latest.version}`;
    if (marked.current === key) return;
    marked.current = key;
    void api.markPageRead(page.id, page.latest.version).then(refreshCatalogue, () => { marked.current = null; });
  }, [page, version]);
}

/**
 * A focused parts card uses the adjacent reader slot. Other linked questions
 * keep their existing step placement and fallback under the page.
 * Open and answered questions only; the Inbox keeps the rest.
 */
type PageStageProps = { pageId: string; pageVersion: number; src: string; title: string; notes: PageNotesState; step?: string | null; request?: InputRequest; pick?: FramePick; anchor?: ArtifactAnchor | null; stepState?: Parameters<typeof PageFrame>[0]['stepState'];
  /** #395: a step named by the address goes to the framed page as a `master-board:anchor`. */
  onAddress?: (step: string) => void;
  /** #409: the shown version, for its view events. */
  views?: { pageId: string; version: PageVersion };
  /** #450 « Reprendre ici ». */
  resume?: { id: string; serial: number } | null };

function PageStage(props: PageStageProps) {
  return props.request?.document?.parts
    // A new revision can reorder or replace the parts: the deck starts again from its own start rule.
    ? <PageCardParts key={`${props.request.id}:${props.request.revision}:${props.request.contentHash}`} {...props} request={props.request} />
    : <StepPageStage {...props} />;
}

function StepPageStage({ pageId, pageVersion, src, title, notes, step, request: focused, pick, anchor, stepState, onAddress, views, resume }: PageStageProps) {
  const { t } = useI18n();
  const { requests } = useAttention();
  const addressHash = useHash();
  const docked = stepState?.inbox && focused && !focused.document?.parts;
  const { reveal } = usePrivacy();
  // A private card linked to this page never shows here while private items are hidden, even under a public card.
  const linked = requests.filter(request => !docked && (['owe', 'answered'].includes(tabOf(request)) || addressHash === `q-${request.id}`) && linkedPageIds(request).includes(pageId) && (!docked || request.id !== focused.id) && (!stepState?.inbox || tabOf(request) === 'owe')
    && (reveal || !privateRow([request.document, request.text, request.context, request.options])));
  if (!docked && focused && !linked.some(request => request.id === focused.id)) linked.push(focused);
  const [partHosts, setPartHosts] = useState<Record<string, PartHosts>>({});
  const registerPart = useCallback((cardId: string, partId: string, element: HTMLDivElement | null) => {
    setPartHosts(current => {
      if (current[cardId]?.[partId] === element || !element && !current[cardId]?.[partId]) return current;
      const hosts = { ...current[cardId] };
      if (element) hosts[partId] = element; else delete hosts[partId];
      return { ...current, [cardId]: hosts };
    });
  }, []);
  const steps = new Map<string, { request: InputRequest; partId?: string }[]>();
  for (const request of linked) {
    if (request.document?.parts) {
      if (linkedPageIds(request).length === 1)
        for (const part of request.document.parts) if (part.step) steps.set(part.step, [...(steps.get(part.step) ?? []), { request, partId: part.id }]);
    } else {
      const step = linkedStep(request, pageId); if (step) steps.set(step, [...(steps.get(step) ?? []), { request }]);
    }
  }
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [tops, setTops] = useState<Record<string, number> | null>(null);
  const slots = [...steps.keys()].map(id => ({ id, height: (heights[id] ?? 0) + 32 }));
  // A step the page does not report is not on it: its questions fall back under the page.
  const placed = (id: string) => tops !== null && tops[id] !== undefined;
  const below = linked.filter(request => { if (request.document?.parts) return true; const step = linkedStep(request, pageId); return !step || (tops !== null && !placed(step)); });
  // The margin takes its room only for notes that exist and are not collapsed: the page keeps the whole width otherwise.
  const hasNotes = notes.roots.length > 0 || (notes.draft !== null && !notes.draft.float) || notes.resolvedCount > 0;
  const showMargin = hasNotes && !notes.commentsHidden;
  // The address names a step: the question there comes into view, once per step, as soon as the page has placed it.
  const hash = addressHash || step;
  const stage = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);
  const stepTop = hash && tops ? tops[hash] : undefined;
  const landing = focused ?? (hash ? linked.find(request => `q-${request.id}` === hash || linkedStep(request, pageId) === hash || request.document?.parts?.some(part => part.step === hash)) : undefined);
  useEffect(() => {
    const target = hash || (landing ? `q-${landing.id}` : null);
    if (!target || tops === null || shown.current === target) return;
    // Portaled parts resize the preceding slots. Land after their positions settle, without following later scrolling.
    const timer = window.setTimeout(() => {
      const card = [...stage.current?.querySelectorAll<HTMLElement>('.page-step-questions') ?? []].find(element => element.dataset.step === hash && tops[hash!] !== undefined)
        ?? (landing ? document.getElementById(`q-${landing.id}`) : null);
      if (!card) return;
      shown.current = target;
      card.scrollIntoView({ block: 'center' });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [hash, stepTop, tops, landing?.id]);
  // #395: a direct link to a step (/artifacts/<id>#<step>) opens the step, on load and on a fragment change, as a status row's
  // anchor does. A step that holds a card, a card address (#q-<id>) and the Inbox keep the card lookup above.
  const holdsCard = !!hash && (steps.has(hash) || !!landing);
  useEffect(() => {
    if (stepState?.inbox || !hash || hash.startsWith('q-') || holdsCard) return;
    onAddress?.(hash);
  }, [hash, holdsCard]);
  const body = <>
    <div ref={stage} className={`page-stage${showMargin ? ' page-stage--notes' : ''}`}>
    {hasNotes && notes.commentsHidden && <ShowCommentsPill state={notes} />}
    <div className="page-stage__page">
      <PageFrame src={src} title={title} minHeight="calc(100vh - 140px)" slots={slots} onSlots={setTops} notes={notes.frame} pick={pick} anchor={anchor} stepState={stepState} views={views} resume={resume}
        onPractice={practice => { void api.recordPractice(pageId, pageVersion, { ...practice }).catch(() => { /* observer or offline: the page keeps the answer */ }); }} />
      <SelectionBar state={notes} />
      {[...steps].map(([id, group]) => (
        <StepQuestions key={id} id={id} top={placed(id) ? tops![id] : null} hidden={!placed(id)}
          onHeight={height => setHeights(current => current[id] === height ? current : { ...current, [id]: height })}>
          {(tops === null || placed(id)) && group.map(({request, partId}) => partId
            ? <PartSlot key={`${request.id}:${partId}`} request={request} partId={partId} active={placed(id)} register={registerPart} />
            : <ReaderQuestion key={request.id} request={request} />)}
        </StepQuestions>
      ))}
    </div>
    {showMargin && <NotesMargin state={notes} />}
    </div>
    {below.length > 0 && (
      <section className="page-questions" aria-label={t.pages.questions}>
        {below.map(request => <ReaderQuestion key={request.id} request={request} partHosts={partHosts[request.id]} />)}
      </section>
    )}
  </>;
  return docked ? <ReaderSideSlot sideFirst label={t.pages.questions} mode="panel" side={<ReaderQuestion request={focused} />}>{body}</ReaderSideSlot> : body;
}

/** The cards of one step, laid over the room the page keeps for them; their height sizes that room. */
function StepQuestions({ id, top, hidden, onHeight, children }: { id: string; top: number | null; hidden: boolean; onHeight: (height: number) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const report = useRef(onHeight); report.current = onHeight;
  useEffect(() => {
    const element = box.current; if (!element) return;
    const observer = new ResizeObserver(() => report.current(Math.ceil(element.getBoundingClientRect().height)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <div ref={box} className="page-step-questions" data-step={id} style={{ top: (top ?? 0) + 16, visibility: hidden ? 'hidden' : undefined }}>{children}</div>;
}

function PartSlot({request,partId,active,register}:{request:InputRequest;partId:string;active:boolean;register:(cardId:string,partId:string,element:HTMLDivElement|null)=>void}) {
  const {t}=useI18n();
  const host=useRef<HTMLDivElement>(null);
  useEffect(()=>{ if(active)register(request.id,partId,host.current); return ()=>register(request.id,partId,null); },[active,request.id,partId,register]);
  const part=request.document!.parts!.find(p=>p.id===partId)!;
  const answer=request.answer?.parts?.find(p=>p.id===partId);
  return <div ref={host} data-part-slot={partId} className="page-question">{request.answer && <><h3>{part.ask}</h3><p>{answer?.skipped?t.attention.parts.skipped:answer?.label}</p><p>{answer?.text}</p></>}</div>;
}

