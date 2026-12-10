import { CanvasOptionContext } from './BoardCanvas';
import { SourcePeekProvider, useSourcePeek } from './SourcePeekDrawer';
import { filePeekRequest } from '../../shared/source-peek';
import { isObserver } from '../lib/uiTelemetry';
import { createPortal } from 'react-dom';
import { InboxCardTalk, ClarificationMark, clarificationOf } from './InboxCardTalk';
import { CardContent, DecisionComparison } from './DecisionCard';
import { CardScenePanel } from './CardPreview';
import { ContextBlocks } from './ContextBlocks';
import { blocksOf, isPicture, pictureTitle } from '../../shared/card-picture';
import { cardOrder } from '../../shared/card-order';
import { inlineVisualPreview, scenesPerOption } from '../../shared/question-preview';
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { InputRequest, QuestionPart } from '../../shared/attention';
import type { QuestionContentBlock } from '../../shared/decision-card';
import { useWorkspace } from '../state/workspace';
import { useI18n } from '../i18n';
import { isTypingTarget, useNow, useResource, type Resource } from '../lib/hooks';
import { answerRoutes, askerOf, documentOf, hidesRecommendation, inboxAutoOpen, isDeleted, projectInboxQueue, tabOf, useAnswerAttempt, useDraft } from '../lib/attention';
import { updatePartsDraft, usePartsDraftView } from '../lib/partsDraft';
import { deckKey, deckMove, deckStart, deckStates, readDeckActive, saveDeckActive } from '../lib/questionDeck';
import { cardPage, libraryToCheck, pageLinks, pageToCheck, type PageCheck } from '../../shared/card-page';
import type { PageDetail, PageVersion } from '../../shared/pages';
import { api } from '../api';
import { Link, paths } from '../router';
import { usePrivateText } from '../lib/privacy';
import { InboxCardContext, InboxActionHost, InboxStateHost } from './InboxCardContext';
import { LivePartsContext } from './LivePartsContext';
import type { LivePartAction } from '../lib/liveParts';
import { AnswerForm } from './AnswerForm';
import { ProviderGlyph } from './Glyphs';
import { InlineFormattedText } from './InlineFormattedText';
import { InboxVisualMatrix, VisualStageBar } from './InboxVisualMatrix';
import { AnswerReceipt, ChatAnswerReceipt, ClosedNote, RequestFacts, CardDetails } from './Question';
import { AnswerDestination, answerDelivery, useQuestionAuthor } from './AnswerDestination';
import { QuestionActions } from './QuestionActions';
import { RequestDisposition, useCardDelete } from './RequestDisposition';
import { PAGE_INTERACTED, PageFrame } from './PageFrame';
import { useMarkPageRead } from './ArtifactPageReader';
import { NotesMargin, SelectionBar, usePageNotes } from './PageNotes';
import { Markdown, OpenFileContext } from './Markdown';
import { ArtifactReader } from '../views/ArtifactReader';
import { useViewportWidth } from '../lib/dockLayout';
import { observeInFrame, setStyle } from '../lib/frameResize';
import { sidePane } from './InboxCardSide';
import { ArtifactStatus, useArtifactAnchor } from './ArtifactStatus';
import { practiceLine, seenAgo, type PracticeFields } from '../../shared/practice';

/** One reading column. The Library reader keeps its own layout. */
export function InboxCard({ request, onAnswered }: { request: InputRequest; onAnswered: (request: InputRequest) => void }) {
  return <SourcePeekProvider><InboxCardBody request={request} onAnswered={onAnswered} /></SourcePeekProvider>;
}

function InboxCardBody({ request, onAnswered }: { request: InputRequest; onAnswered: (request: InputRequest) => void }) {
  const { open: openSource } = useSourcePeek();
  const barHost = useContext(InboxActionHost), stateHost = useContext(InboxStateHost);
  const stateAnchor = useRef<HTMLDivElement>(null), [stateAbove,setStateAbove] = useState(false);
  const { t, f } = useI18n(), { index } = useWorkspace();
  const now = useNow(), doc = documentOf(request), asker = askerOf(request, index.sessions);
  const author = useQuestionAuthor(request, asker), { draft, update, needsReview } = useDraft(request);
  // #425: one delivery state for the line, the receipt's summary and the part buttons (Saved, Queued, Sent, Read, Not delivered).
  const delivery = answerDelivery(request, author), notDelivered = delivery === 'not-delivered';
  const destSlot = useRef<HTMLDivElement>(null), wasStuck = useRef(notDelivered);
  useEffect(() => {
    // After Retry the alarm block (and the button he pressed) gives way to the new state: focus follows to that line.
    const node = destSlot.current, left = wasStuck.current && !notDelivered;
    wasStuck.current = notDelivered;
    if (left && node && (document.activeElement === document.body || !document.activeElement?.isConnected || node.contains(document.activeElement))) node.focus({ preventScroll: true });
  }, [notDelivered]);
  const privacy = usePrivateText([request.document, request.text, request.context, request.options]);
  useEffect(() => {
    const node=stateAnchor.current;if(!node)return;
    const watch=new IntersectionObserver(([entry])=>setStateAbove(!entry.isIntersecting && entry.boundingClientRect.top < 56),{rootMargin:'-56px 0px 0px'});
    watch.observe(node);return()=>watch.disconnect();
  }, [request.id, privacy.masked]);
  const partsView = usePartsDraftView(request);
  const parts = doc?.parts ?? [];
  const [paneOpen,setPaneOpen] = useState(false);
  // From 1100 px every card has the same two panes: the question on the left, its page (or its context) on the right.
  const wide = useViewportWidth() >= 1100;
  const article = useRef<HTMLElement>(null);
  useActionsHeight(article);
  const [active, setActive] = useState(() => readDeckActive(request));
  const [hoveredChoice, setHoveredChoice] = useState<string | null>(null);
  const at = deckStart(parts, partsView.draft?.parts ?? {}, active);
  const part = parts[at];
  useEffect(() => { setHoveredChoice(null); }, [request.id, part?.id]);
  const states = deckStates(parts, partsView.draft?.parts ?? {}, request.answer?.parts);
  // An answered part reads the delivery state of the card (#425), never « Sent » before a proof.
  const partWord = (state: (typeof states)[number]) => state === 'sent' && delivery ? t.questionCard.delivery[delivery] : t.attention.parts.state[state];
  // A card's page is a reference it makes on purpose, and it loads (shared/card-page.ts). A link its context only
  // mentions, a Library entry linked as /artifacts/<id>, or a missing page never fills the pane with « Page unavailable ».
  const links = useMemo(() => pageLinks(request), [request]);
  const target = pageToCheck(links);
  const pageLoad = useResource(target?.store === 'page' ? `page:${target.id}:${request.revision}` : null, (_, signal) => api.page(target!.id, signal));
  const pageCheck = target?.store === 'page' ? checked(pageLoad) : 'missing';
  const libraryId = target?.store === 'artifact' ? target.id : libraryToCheck(links, pageCheck);
  const documentLoad = useResource(libraryId ? `artifact:${libraryId}` : null, (_, signal) => api.artifact(libraryId!, null, signal));
  const linked = target?.store === 'artifact' ? cardPage(links, checked(documentLoad)) : cardPage(links, pageCheck, libraryId ? checked(documentLoad) : 'missing');
  // #595: a single question with one scene per option shows the chosen scene in the right pane, at real size. A page it
  // links cannot switch with a single question, so it stays a link in the card's context and never takes the pane.
  const scenesFirst = !parts.length && linked.page?.store === 'page' && doc?.purpose === 'decision' && !doc.decision && scenesPerOption(doc, false);
  // #595: a study (document.decision) takes the card's whole width, so its options stay columns side by side: no pane.
  const study = !!doc?.decision;
  const ref = scenesFirst || study ? null : linked.page;
  const [action, setAction] = useState<LivePartAction | null>(null);
  const serial = useRef(0);
  const live = useMemo(() => ({ focus: () => {}, preview: (part: QuestionPart, option?: NonNullable<QuestionPart['options']>[number]) => {
    // A choice redraws the page; the page pane moves only if the part's region is out of view (owner, 15 Nov).
    setAction({ partId: part.id, step: part.step, optionId: option?.id, serial: ++serial.current, scroll: false, center: true, outline: true, keepVisible: true });
  } }), []);
  // The shown part is pinned once the drafts load. Without it, the first letter of a note completed the part
  // and the card jumped to the next one under his cursor: question, page and footer changed while he typed.
  useEffect(() => { if (active === null && part && !partsView.loading) setActive(part.id); }, [active, part?.id, partsView.loading]);
  // A part's region of the linked page is centred and outlined each time the part changes, and when the phone sheet
  // opens (the hidden sheet's page had no layout to centre).
  useEffect(() => { if (part && ref?.store === 'page') setAction({ partId: part.id, step: part.step, serial: ++serial.current, scroll: false, center: true, outline: true }); }, [part?.id, ref?.store, paneOpen]);
  // A single question linked at a step (a practice question, #350) opens its page at that step.
  const pageStep = !parts.length && ref?.store === 'page' ? ref.step : null;
  useEffect(() => { if (pageStep) setAction({ partId: pageStep, step: pageStep, serial: ++serial.current, scroll: false, center: true, outline: false }); }, [pageStep, paneOpen]);
  const choosePart = (next: number) => { if (!parts[next]) return; setActive(parts[next].id); saveDeckActive(request, parts[next].id); };
  useEffect(() => {
    if (!parts.length) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('.inbox:not(.inbox-document), .inbox-thread, .inbox-clarification')) return;
      const option = target?.closest('.qopts__item');
      const key = deckKey(event,{typing:isTypingTarget(target),button:!!target?.closest('button,a,summary'),option:option ? option.getAttribute('aria-pressed')==='true'?'checked':'unchecked' : null});
      if (!key) return; event.preventDefault(); choosePart(deckMove(parts.length,at,key==='previous'?-1:1));
    };
    window.addEventListener('keydown',onKey,true); return () => window.removeEventListener('keydown',onKey,true);
  }, [at,parts,request.id]);
  const open = tabOf(request) === 'owe';
  const cardDelete = useCardDelete(request);
  const words = t.locale === 'fr';
  const clarification = clarificationOf(request);
  const projected = projectInboxQueue(request);
  const state = open && clarification?.state === 'clarifying' ? 'Agent is clarifying' : open && clarification?.state === 'clarified' ? 'Clarified' : !open ? tabOf(request) === 'answered' ? (words ? 'Répondu' : 'Answered') : (words ? 'Fermé' : 'Closed')
    : projected.blocking ? (words ? 'Bloquant' : 'Blocking')
    : projected.practice ? learnLabel(doc?.importance ?? request.importance, words) : doc?.kind === 'fact' || doc?.kind === 'simple' ? (words ? 'Question' : 'Question') : doc?.kind === 'review' ? (words ? 'Revue' : 'Review') : (words ? 'À décider' : 'Decide');
  // The card's own context blocks (#350): beside the question from 1100 px, in the column below it.
  // #384: a figure in a context shows the state of the option he picked (draft, else answer).
  const choiceOf = (id: string | null) => id === null ? (open ? draft.choice : request.answer?.choice ?? null)
    : partsView.draft?.parts[id]?.choice ?? request.answer?.parts?.find(item => item.id === id)?.choice ?? null;
  const viewing = choiceOf(part?.id ?? null);
  const previewViewing = hoveredChoice ?? viewing;
  const options = parts.length ? part?.options : doc?.options;
  const orderedOptions = useMemo(
    () => (options?.length ? cardOrder(parts.length && part ? `${request.id}:${part.id}` : request.id, options) : []),
    [options, parts.length, part?.id, request.id],
  );
  const selectedOption = options?.find(option => option.id === viewing) ?? null;
  const canvasOption = selectedOption ? { id: selectedOption.id, label: selectedOption.label, partId: part?.id } : null;
  const onPickOption = (optionId: string | null) => {
    if (!open || isObserver()) return;
    if (parts.length && part) {
      updatePartsDraft(request, { ...partsView.draft?.parts[part.id], id: part.id, choice: optionId ?? undefined, skip: false });
    } else {
      update({ choice: optionId });
    }
  };
  const cardBlocks = !ref && !doc?.decision && doc?.context?.length ? <ContextBlocks blocks={doc.context} part={null} choiceOf={choiceOf}
    stepPick={doc.accepts.step ? {selected:draft.step,onPick:step=>update({step}),disabled:needsReview} : undefined} /> : null;
  // #384: a part's own context shows beside that part only, before the card's context. Beside a page, and below
  // 1100 px, it sits right under the part's options instead.
  const partBlocks = part?.context?.length ? <ContextBlocks key={part.id} blocks={part.context} part={part.id} choiceOf={choiceOf} keyPrefix={`${part.id}:`} /> : null;
  const partInPane = !!partBlocks && !ref && !doc?.decision && wide;
  const blocks = partInPane || cardBlocks ? <>{partInPane && <div className="inbox-side__part" data-part={part?.id}>{partBlocks}</div>}{cardBlocks}</> : null;
  if (privacy.masked) return <p>{t.privacy.content}</p>;
  // A linked Board page sits beside the question, at its own width, never squashed into the reading column (#221).
  const paned = ref?.store === 'page';
  const pageFigure = paned ? <InboxPageFigure request={request} page={pageLoad} pageId={ref.id} version={ref.version} action={action} paneOpen={paneOpen} onClose={() => setPaneOpen(false)} /> : undefined;
  // #367 + visual engine: normalize inline visualHtml / per-option previewHtml / legacy preview into one scale-1 stage.
  const own = blocksOf(doc?.content as readonly QuestionContentBlock[] | undefined, doc?.parts, parts.length ? part?.id ?? null : null);
  const lead = own.filter(block => !isPicture(block)), looks = own.filter(isPicture);
  const scene = parts.length ? inlineVisualPreview(part) : inlineVisualPreview(doc);
  const hasPerOptionVisual = Boolean(scene && Object.keys(scene.options).length > 0);
  const visualCaption = parts.length ? (part?.visualCaption ?? scene?.today.caption ?? null) : (doc?.visualCaption ?? scene?.today.caption ?? null);
  const placesPicture = !ref;
  const added = request.clarifications?.at(-1)?.state === 'clarified' && request.clarifications.at(-1)?.changed?.includes('content')
    ? <aside className="inbox-added"><strong>Added after your question</strong><span>{request.clarifications.at(-1)?.text}</span></aside> : null;
  const picture = placesPicture && (scene || looks.length) ? <div className="inbox-picture" data-part={part?.id}>
    {looks.length > 0 && added}
    {scene && <div className="inbox-visual-stage">
      {hasPerOptionVisual && orderedOptions.length > 0 && (
        <VisualStageBar
          options={orderedOptions}
          selectedId={viewing}
          hoveredId={hoveredChoice}
          hasBaseline={Boolean(parts.length ? part?.visualHtml || part?.preview?.today : doc?.visualHtml || doc?.preview?.today)}
          caption={wide ? null : visualCaption}
          onSelect={onPickOption}
          onHover={setHoveredChoice}
          disabled={!open || isObserver()}
          words={words}
        />
      )}
      <CardScenePanel still={!hasPerOptionVisual} preview={scene} viewing={previewViewing} />
    </div>}
    {looks.length > 0 && <CardContent blocks={looks} request={request} />}
    {scene && orderedOptions.length > 0 && (
      <InboxVisualMatrix
        compact
        options={orderedOptions}
        selectedId={viewing}
        hoveredId={hoveredChoice}
        onSelect={id => onPickOption(id)}
        onHover={setHoveredChoice}
        disabled={!open || isObserver()}
        words={words}
      />
    )}
  </div> : null;
  // Auto-visual fallback: when a decision card has no custom HTML/picture/Board page, synthesize a sleek
  // Visual Decision Matrix in the right pane so Owner never faces a dead or wall-of-text context pane.
  const autoMatrix = placesPicture && !picture && !study && wide && orderedOptions.length >= 2
    ? <InboxVisualMatrix
        options={orderedOptions}
        selectedId={viewing}
        hoveredId={hoveredChoice}
        comesFrom={doc?.comesFrom}
        standsNow={doc?.standsNow}
        onSelect={id => onPickOption(id)}
        onHover={setHoveredChoice}
        disabled={!open || isObserver()}
        words={words}
      />
    : null;
  const inPane = !!picture && wide;
  const sidePicture = inPane
    ? { node: picture, title: visualCaption ?? pictureTitle(looks) }
    : autoMatrix
      ? { node: autoMatrix, title: words ? 'Synthèse de décision' : 'Decision brief' }
      : null;
  const leadNode = (placesPicture ? lead : own).length ? <div className="inbox-free-content">{!(placesPicture && looks.length) && added}<CardContent blocks={placesPicture ? lead : own} request={request} /></div> : null;
  // Right under the options of the question on screen: its picture when the right pane does not hold it, then its text.
  const partNode = partBlocks && !partInPane ? <div className="inbox-part-context" data-part={part?.id}>{partBlocks}</div> : null;
  const figure = (placesPicture || parts.length) && (leadNode || partNode || (picture && !inPane)) ? <>{!inPane && picture}{partNode}{leadNode}</> : undefined;
  // A stated page that failed: one quiet line under the context, in the pane when it shows, else under the question (#367).
  const deadLink = linked.dead ? <p className="inbox-dead-link" role="note">{words ? 'Page liée indisponible' : 'Linked page unavailable'} · <Link to={linked.dead.store === 'page'
    ? paths.artifacts(linked.dead.id, linked.dead.version) : paths.library(linked.dead.id, linked.dead.query)}>{words ? 'Ouvrir' : 'Open'}</Link></p> : null;
  // A card without a Board page: its Library page, else the picture of the question on screen, its own context and its
  // ticket (#274, #350, #367). Never the agent's last message. With none of them the pane is hidden and the question takes
  // the width: « This question has no page » is never shown (owner, 17 Nov).
  const side = study ? null : pageFigure ?? (ref?.store === 'artifact' ? <aside className="inbox-page-pane inbox-page-pane--context" aria-label={words ? 'Page liée' : 'Linked page'}>
    <header className="inbox-page-pane__head"><span className="inbox-page-pane__title">{words ? 'Page liée' : 'Linked page'}</span>
      <Link className="inbox-link-chip" to={paths.library(ref.id, ref.query)}>{words ? 'Ouvrir dans Library' : 'Open in Library'} <span aria-hidden="true">↗</span></Link></header>
    <div className="inbox-page-pane__scroll inbox-context-pane">{wide && <ArtifactReader target={ref} strip={() => null} />}</div>
  </aside> : sidePane(request, doc, blocks, sidePicture, wide ? deadLink : null, part?.id));
  const deleted = isDeleted(request);
  const chip=<span className="inbox-state" data-blocking={open && projected.blocking} data-queue={projected.queue}>{state}</span>;
  const showLeftContext = !(autoMatrix && (doc?.comesFrom?.trim() || doc?.standsNow?.trim()));
  const question = <>
    <div className="inbox-document__source">
      <span className="inbox-document__by">
        <span className="inbox-sender-badge" data-provider={author.provider}>
          <ProviderGlyph provider={author.provider} size={13} />
          <span>{author.badge}</span>
        </span>
        {doc?.ticket?.subject && <span className="inbox-document__subject">· {doc.ticket.subject}</span>}
        <span className="inbox-document__time">· {f.relativeTime(request.askedAt, now)}</span>
        {study && request.ticketId && <> <Link className="inbox-link-chip" to={paths.tickets(request.ticketId)}>{words ? 'Ouvrir dans Work' : 'Open in Work'} <span aria-hidden="true">↗</span></Link></>}
      </span>
      <span className="inbox-document__meta-right">
        <span ref={stateAnchor} className="inbox-state-anchor">{stateAbove && stateHost ? createPortal(chip,stateHost) : chip}</span>
        <details><summary>{words ? 'Détails' : 'Details'}</summary><RequestFacts request={request} asker={asker} />
          <QuestionActions request={request} asker={asker} author={author} variant="page" />{!deleted && <RequestDisposition request={request} variant="page" />}
        </details>
        {cardDelete.deleteButton}
      </span>
    </div>
    {parts.length > 0 && <nav className="inbox-stepper" aria-label={words ? 'Questions' : 'Questions'}>
      <span className="inbox-stepper__count" aria-label={words ? `Question ${at + 1} sur ${parts.length}` : `Question ${at + 1} of ${parts.length}`}>{at + 1}/{parts.length}</span>
      <div>{parts.map((p, i) => { const said = partWord(states[i]); return <button type="button" key={p.id} aria-current={i === at ? 'step' : undefined} data-state={states[i]} data-delivery={states[i] === 'sent' ? delivery ?? undefined : undefined}
        title={`${p.title ?? p.ask} · ${said}`} aria-label={`${i + 1}. ${p.title ?? p.ask} · ${said}`} onClick={() => choosePart(i)} />; })}</div>
      <button type="button" className="inbox-stepper__move" disabled={at === 0} onClick={() => choosePart(at - 1)}>{words ? 'Précédente' : 'Previous'}</button>
      <button type="button" className="inbox-stepper__move" disabled={at === parts.length - 1} onClick={() => choosePart(at + 1)}>{words ? 'Suivante' : 'Next'}</button>
    </nav>}
    {doc?.practice && <PracticeLine practice={doc.practice} words={words} />}
    <ClarificationMark request={request} part="ask" />
    <h1 className="inbox-question" title={part?.ask ?? doc?.ask ?? request.text}><InlineFormattedText text={part?.ask ?? doc?.ask ?? request.text} /></h1>
    {deleted && <div className="inbox-deleted-restore"><RequestDisposition request={request} variant="page" /></div>}
    <ClarificationMark request={request} part="comesFrom" /><ClarificationMark request={request} part="standsNow" />
    {showLeftContext && <div className="inbox-context">{doc ? <>{doc.comesFrom && <p><LinkedText text={doc.comesFrom} /></p>}{doc.standsNow && <p><LinkedText text={doc.standsNow} /></p>}{!doc.comesFrom && doc.why && <Markdown text={doc.why} />}</> : request.context && <Markdown text={request.context} />}</div>}
    {(!wide || !side) && deadLink}
    {paned && <button type="button" className="btn btn--secondary inbox-see-page" onClick={() => setPaneOpen(true)}>{words ? 'Voir la page' : 'See the page'}</button>}
    {!wide && doc?.purpose === 'practice' && cardBlocks}
    <ClarificationMark request={request} part="preview" /><ClarificationMark request={request} part="parts" /><ClarificationMark request={request} part="options" /><ClarificationMark request={request} part="decision" />
    <LivePartsContext.Provider value={live}><InboxCardContext.Provider value={{ activePart: part?.id ?? null, figure, placesPicture, onAnswered, hoveredChoice, onHoverChoice: setHoveredChoice }}>
      {open ? <AnswerForm request={request} asker={asker} variant="full" destinationShown hideRecommendations={hidesRecommendation(request)} barHost={barHost} /> : <>
        {request.closed && !request.answer && !request.chatAnswer && !request.conversationAnswer ? <ClosedNote request={request} /> : <>
          {/* Where the answer went: one line, always in this place, above the folded receipt (#425). Not delivered is the
              alarm block with Retry where it can work and Copy, never folded; any other state is a quiet line. */}
          {request.answer && <div ref={destSlot} tabIndex={-1} className={notDelivered ? 'inbox-receipt__dest inbox-receipt__dest--stuck' : 'inbox-receipt__dest'}><AnswerDestination request={request} author={author} /></div>}
          <details className="inbox-receipt"><summary>{delivery ? `${t.questionCard.delivery[delivery]} · ${delivery === 'sent' || delivery === 'read' ? t.questionCard.seeReceived : t.questionCard.seeSaved}` : words ? 'Envoyé · voir ce que l’agent a reçu' : 'Sent · see what the agent received'}</summary>
          {request.answer ? <AnswerReceipt request={request} /> : request.chatAnswer || request.conversationAnswer ? <ChatAnswerReceipt request={request} /> : <ClosedNote request={request} />}
          {doc?.content && <CardContent blocks={doc.content} request={request} />}
          {doc?.decision && doc.options && <DecisionComparison request={request} options={doc.options} chosen={request.answer?.choice ?? null} disabled onPick={() => {}} />}
          </details>
        </>}{request.answer?.decision && <Link to={paths.library(null, '?view=decisions')}>Decision log</Link>}{figure}
      </>}
    </InboxCardContext.Provider></LivePartsContext.Provider>
    <InboxCardTalk request={request} asker={asker} />
    {doc && !answerRoutes(request).length && <CardDetails doc={doc} />}
    {ref?.store === 'artifact' && !wide && <details className="inbox-read-more"><summary>{words ? 'Lire la page complète' : 'Read the full page'}</summary>
      <ArtifactReader target={ref} strip={() => <Link to={paths.library(ref.id, ref.query)}>{words ? 'Ouvrir dans Library' : 'Open in Library'}</Link>} />
    </details>}
  </>;
  const openFile = isObserver() ? null : (citation: string) => {
    const value = citation.trim();
    const root = asker?.project?.root;
    const path = value.startsWith('/') ? value : root && !value.startsWith('~') ? `${root}/${value}` : null;
    const local = value.startsWith('file:') ? value : path ? `file://${path}` : null;
    const target = local ? filePeekRequest(local) : null;
    if (target) openSource(target);
  };
  return <OpenFileContext.Provider value={openFile}><CanvasOptionContext.Provider value={canvasOption}><article ref={article} className="inbox-document inbox-document--paned" data-question={request.id} data-page={paned || undefined} data-pane={side ? undefined : 'none'} {...cardDelete.contextMenuProps}>
    <div className="inbox-document__question">{question}</div>{side}{cardDelete.menuElement}
  </article></CanvasOptionContext.Provider></OpenFileContext.Provider>;
}

/** Whether a reference loaded: its data, else its failure, else still loading. */
const checked = <T,>(resource: Resource<T>): PageCheck => resource.data ? 'found' : resource.error ? 'missing' : 'loading';

/** Context sentences keep their words; a URL becomes a short link chip, never raw text (#221). */
const URL_IN_TEXT = /https?:\/\/[^\s<>"')]+[^\s<>"').,;:!?]/g;
export function LinkedText({ text }: { text: string }) {
  const { t } = useI18n(), fr = t.locale === 'fr';
  const out: ReactNode[] = []; let last = 0;
  for (const match of text.matchAll(URL_IN_TEXT)) {
    const at = match.index ?? 0; if (at > last) out.push(<InlineFormattedText key={`t${at}`} text={text.slice(last, at)} />);
    let url: URL | null = null; try { url = new URL(match[0]); } catch { /* plain text */ }
    const board = url && url.origin === location.origin;
    const page = board && /^\/(artifacts|library|bibliotheque|pages)\//.test(url!.pathname);
    const label = page ? (fr ? 'Ouvrir la page' : 'Open the page') : board ? (fr ? 'Ouvrir' : 'Open') : url ? url.hostname.replace(/^www\./, '') : match[0];
    out.push(board ? <Link key={at} className="inbox-link-chip" to={`${url!.pathname}${url!.search}${url!.hash}`}>{label} <span aria-hidden="true">↗</span></Link>
      : <a key={at} className="inbox-link-chip" href={match[0]} target="_blank" rel="noreferrer">{label} <span aria-hidden="true">↗</span></a>);
    last = at + match[0].length;
  }
  if (last < text.length) out.push(<InlineFormattedText key="tend" text={text.slice(last)} />);
  return <>{out}</>;
}

/** The state chip of a learning card says the importance the agent set (#350): an important card never reads "Optional". */
function learnLabel(importance: string | undefined, fr: boolean) {
  return importance === 'important' ? (fr ? 'Important : apprendre' : 'Important: to learn') : (fr ? 'Facultatif : apprendre' : 'Optional: to learn');
}

/** #350: one quiet line, the question's home: "Programme · lesson · recalls: X (seen 12 days ago) · 6 min". */
function PracticeLine({ practice, words }: { practice: PracticeFields; words: boolean }) {
  const now = useNow();
  const refs = (practice.recalls ?? []).map(recall => recall.ref);
  const seen = useResource(refs.length ? `practice-seen:${refs.join('|')}` : null, (_, signal) => api.practiceLastSeen(refs, signal));
  const recalls = (practice.recalls ?? []).map(recall => {
    const ago = seenAgo(seen.data?.lastSeen[recall.ref] ?? recall.lastSeenAt, now, words);
    return { ...recall, label: ago ? `${recall.label} (${ago})` : recall.label };
  });
  return <p className="inbox-course" data-practice-kind={practice.kind}>{practiceLine({ ...practice, recalls }, words)}</p>;
}

/** Keeps the page pane above the sticky Send bar: the pane's height follows the bar's height. */
function useActionsHeight(article: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const bar = document.querySelector<HTMLElement>('.inbox-actions'), node = article.current;
    if (!bar || !node) return;
    // The pane also starts where the card starts (below the Inbox toolbar when the list is open), so it ends above Send.
    // Written on the next frame (src/lib/frameResize.ts): the pane height it sets resizes the observed body.
    return observeInFrame([bar, document.body], () => {
      setStyle(node, '--inbox-actions-h', `${Math.ceil(bar.getBoundingClientRect().height)}px`);
      setStyle(node, '--inbox-card-top', `${Math.max(0, Math.round(node.getBoundingClientRect().top + scrollY))}px`);
    });
  }, [article]);
}

/** The same sandboxed page and comments, in its own pane beside the question, focused on the chosen part. */
function InboxPageFigure({ request, page, pageId, version, action, paneOpen, onClose }: { request: InputRequest; page: Resource<PageDetail>; pageId: string; version: number | null; action: LivePartAction | null; paneOpen: boolean; onClose: () => void }) {
  const current = page.data?.versions.find(v => v.version === version) ?? page.data?.versions[0];
  // Below 1100 px the page is a full-screen sheet, so it lives on the body, above the app's own layers.
  const sheet = useViewportWidth() < 1100;
  const pane = <aside className={`inbox-page-pane${sheet ? ' is-sheet' : ''}${paneOpen ? ' is-open' : ''}`} aria-label={page.data?.title ?? 'Page'}>
    {current && page.data ? <LoadedFigure request={request} page={page.data} pageId={pageId} version={current.version} shown={current} src={current.contentUrl} title={page.data.title} action={action} onClose={onClose} />
      : <p role="status" className="inbox-page-pane__status">{page.error ? 'Page unavailable' : 'Loading page…'}</p>}
  </aside>;
  return sheet ? createPortal(pane, document.body) : pane;
}
/** The page at its real size (scale 1): the pane scrolls both ways, and the current part's region is centred and outlined (#153, #221). */
function LoadedFigure({ request, page, pageId, version, shown, src, title, action, onClose }: { request: InputRequest; page: PageDetail; pageId: string; version: number;
  /** #409: the shown version: a page opened in the Inbox pane records its views. */ shown: PageVersion; src: string | null; title: string; action: LivePartAction | null; onClose: () => void }) {
  const { t } = useI18n(), fr = t.locale === 'fr', notes = usePageNotes(pageId, version, true), draft = usePartsDraftView(request);
  // #398: docs/inbox-page.md « Read state and history », lost when the pane moved here (#243): opening the card records
  // the page read, as in Artifacts; a card the Inbox opened by itself records it only once he interacts with the page.
  // (The section folds of that paragraph stay off: the pane shows the whole page at scale 1 since #243.)
  const [seen, setSeen] = useState(() => inboxAutoOpen.id !== request.id);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => { const node = scroll.current; if (!node || seen) return; const on = () => setSeen(true); node.addEventListener(PAGE_INTERACTED, on); return () => node.removeEventListener(PAGE_INTERACTED, on); }, [seen]);
  useMarkPageRead(seen ? page : null, version, true);
  const parts = request.document?.parts ?? [];
  const restore = parts.flatMap(part => { const optionId = draft.draft?.parts[part.id]?.choice ?? request.answer?.parts?.find(p => p.id === part.id)?.choice; return optionId ? [{ partId: part.id, optionId }] : []; });
  // His click on the page's own answer control (`data-mb-choice`) records the same answer as the card's button: draft saved,
  // option marked. A card that is answered, closed, read-only or sending ignores it: the page changes its picture, the answer stays.
  const attempt = useAnswerAttempt(request.id);
  const choose = (partId: string, optionId: string) => {
    const option = parts.find(part => part.id === partId)?.options?.find(item => item.id === optionId);
    if (!option || tabOf(request) !== 'owe' || isObserver() || (attempt && ['undo', 'sending', 'checking', 'uncertain'].includes(attempt.phase))) return;
    updatePartsDraft(request, { ...draft.draft?.parts[partId], id: partId, choice: optionId, skip: false });
  };
  const wide = useViewportWidth() >= 1100, passage = useArtifactAnchor();
  useEffect(() => { const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !wide) onClose(); }; addEventListener('keydown', key); return () => removeEventListener('keydown', key); }, [wide, onClose]);
  return <>
    <header className="inbox-page-pane__head">
      <span className="inbox-page-pane__title">{title}</span>
      <Link className="inbox-link-chip" to={paths.artifacts(pageId, version)}>{fr ? 'Ouvrir la page complète' : 'Open full page'} <span aria-hidden="true">↗</span></Link>
      <button type="button" className="btn btn--ghost inbox-page-pane__close" onClick={onClose}>{fr ? 'Fermer' : 'Close'}</button>
    </header>
    {/* The page's « Current status », one folded line under the title (#425; removed with #229). */}
    <ArtifactStatus key={pageId} artifactKey={`page:${pageId}`} onAnchor={passage.go} folded />
    <div ref={scroll} className="inbox-page-pane__scroll">
      {src && <PageFrame src={src} title={title} minHeight="320px" fitWidth views={{ pageId, version: shown }} notes={isObserver() ? undefined : notes.frame}
        anchor={passage.anchor} live={{ parts, action, restore, onTop: () => {}, onChoose: choose }} />}
      {!isObserver() && <SelectionBar state={notes} stacked />}
    </div>
    <footer className="inbox-page-pane__foot">
      <button type="button" className="btn btn--ghost" disabled={isObserver()} onClick={() => notes.setDraft({ selector: null, top: 0 })}>{t.pageNotes.onPage}</button>
      {(notes.roots.length > 0 || (notes.draft && !notes.draft.float) || notes.resolvedCount > 0) && <fieldset className="inbox-comment-overlay" disabled={isObserver()}><NotesMargin state={notes} stacked /></fieldset>}
    </footer>
  </>;
}
