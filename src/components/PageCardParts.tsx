import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { InputRequest, PartInput, QuestionPart } from '../../shared/attention';
import type { ArtifactAnchor } from './ArtifactStatus';
import { api } from '../api';
import { useI18n } from '../i18n';
import { choiceMessage, placeParts, type LivePartAction } from '../lib/liveParts';
import { LivePartsContext } from './LivePartsContext';
import { NotesMargin, SelectionBar, ShowCommentsPill, type PageNotesState } from './PageNotes';
import { PageFrame, type FramePick } from './PageFrame';
import type { PartHosts } from './PartsForm';
import { ReaderQuestion } from './ReaderQuestions';
import { ReaderSideSlot } from './ReaderSideSlot';
import { CardReceipt } from './CardReceipt';
import { useViewportWidth } from '../lib/dockLayout';
import { tabOf, useAttention } from '../lib/attention';
import { isTypingTarget } from '../lib/hooks';
import { linkedPageIds } from '../lib/pageQuestions';
import { usePartsDraftView } from '../lib/partsDraft';
import { useHash } from '../lib/pageContext';
import { PART_STATES, deckBehind, deckKey, deckMove, deckNext, deckStart, deckStates, partState, readDeckActive, saveDeckActive, type PartState } from '../lib/questionDeck';
import { usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';
import '../styles/question-deck.css';
import { usePageOutline } from './PageOutline';

type Mode = 'deck' | 'beside' | 'panel';
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const partTitle = (part: QuestionPart) => part.title ?? (part.ask.length > 32 ? `${part.ask.slice(0, 31).trimEnd()}…` : part.ask);

/**
 * The existing form owns the drafts and Send. Only its part controls move into the right slot.
 * Several parts on a page with steps become a deck (#153): one part at a time, fixed beside the
 * screen, its step centred on the page. An answered card shows its receipt and the answers instead.
 */
export function PageCardParts({ request, pageId, pageVersion, src, title, notes, pick, anchor, step, stepState, views }: {
  stepState?: Parameters<typeof PageFrame>[0]['stepState'];
  /** #409: the shown version, for its view events. */
  views?: Parameters<typeof PageFrame>[0]['views'];
  request: InputRequest; pageId: string; pageVersion: number; src: string; title: string;
  notes: PageNotesState; pick?: FramePick; anchor?: ArtifactAnchor | null; step?: string | null;
}) {
  const { t } = useI18n();
  const { requests } = useAttention();
  const { reveal } = usePrivacy();
  const others = stepState?.inbox ? [] : requests.filter(other => other.id !== request.id && ['owe', 'answered'].includes(tabOf(other))
    && linkedPageIds(other).includes(pageId) && (reveal || !privateRow([other.document, other.text, other.context, other.options])));
  const parts = request.document!.parts!;
  const [hosts, setHosts] = useState<PartHosts>({});
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [tops, setTops] = useState<Record<string, number | null>>({});
  const [action, setAction] = useState<LivePartAction | null>(null);
  const serial = useRef(0);
  const wide = useViewportWidth() >= 1200;
  const open = tabOf(request) === 'owe';
  const hasSteps = parts.some(part => part.step) || Object.values(tops).some(top => top != null);
  const mode: Mode = !open ? 'panel' : parts.length >= 2 && hasSteps ? 'deck' : 'beside';
  const draftView = usePartsDraftView(request);
  // Only an address that names a step lands the deck there; the reader's default step is the first part.
  const addressHash = useHash();
  const drafts = useMemo(() => draftView.draft?.parts ?? {}, [draftView.draft]);
  const register = useCallback((id: string, element: HTMLDivElement | null) => {
    setHosts(current => { const next = { ...current }; if (element) next[id] = element; else delete next[id]; return next; });
  }, []);
  const measure = useCallback((id: string, height: number) => setHeights(current => current[id] === height ? current : { ...current, [id]: height }), []);
  const onTop = useCallback((id: string, top: number | null) => setTops(current => current[id] === top ? current : { ...current, [id]: top }), []);
  // The deck and the answers list put the step in the middle of the free screen; beside, a part stays at its step.
  const centred = mode !== 'beside';
  const show = useCallback((part: QuestionPart, optionId?: string | null) => {
    setAction({ partId: part.id, step: part.step, ...(optionId ? { optionId } : {}), serial: ++serial.current, scroll: false, center: true });
  }, []);
  const focus = useCallback((part: QuestionPart) => {
    if (!centred && part.step) setAction({ partId: part.id, step: part.step, serial: ++serial.current });
  }, [centred]);
  const context = useMemo(() => ({ focus, preview: (part: QuestionPart, option?: NonNullable<QuestionPart['options']>[number], showIt = false) => {
    const message = option ? choiceMessage(part, option) : null;
    if (centred) { show(part, message?.optionId); return; }
    // Beside the page, an option tap keeps its step in view. Stacked under it, only "Show on the page" moves the reader.
    setAction({ partId: part.id, step: part.step, ...(message ? { optionId: message.optionId } : {}), serial: ++serial.current, scroll: showIt || wide });
  } }), [focus, wide, centred, show]);
  useEffect(() => { if (mode !== 'beside') return; const part = parts.find(part => part.step === step); if (part) focus(part); }, [step, focus, request.id, mode]);

  // The page loads with its defaults: the drafted (or answered) choices go back on it once per load.
  const restore = useMemo(() => parts.flatMap(part => {
    const choice = open ? drafts[part.id]?.choice : request.answer?.parts?.find(answer => answer.id === part.id)?.choice;
    const option = part.options?.find(option => option.id === choice);
    return option && choiceMessage(part, option) ? [{ partId: part.id, optionId: option.id }] : [];
  }), [parts, drafts, open, request.answer]);

  const side = useRef<HTMLDivElement>(null);
  const [barHost, setBarHost] = useState<HTMLDivElement | null>(null);
  // Under 1200 px the deck is a sheet at the bottom: a centred step sits in the screen above it.
  const free = useCallback(() => {
    const sheet = mode === 'deck' && !wide ? side.current?.closest<HTMLElement>('.reader-side-slot__side') : null;
    const scroller = sheet ? scrollParent(sheet) : null;
    if (!sheet || !scroller) return null;
    const box = scroller.getBoundingClientRect();
    // Sticky bars at the top of the reader (the card's title bar, the Contents button) cover the page under them.
    // Both stick at the reader's top edge once it scrolls, so the tallest one sets the free top.
    const covered = [...scroller.querySelectorAll<HTMLElement>('.reader-bar, .page-outline__toggle')]
      .filter(bar => getComputedStyle(bar).position === 'sticky').reduce((height, bar) => Math.max(height, bar.offsetHeight), 0);
    const top = box.top + Math.min(covered, 120);
    return { top, bottom: Math.max(top + 120, box.bottom - sheet.offsetHeight) };
  }, [mode, wide]);

  const ordered = [...parts.filter(part => part.step), ...parts.filter(part => !part.step)];
  const placement = placeParts(ordered, Object.fromEntries(parts.filter(part => part.step).map(part => [part.id, tops[part.id] ?? null])), heights, action?.partId);
  const hasNotes = notes.roots.length > 0 || (notes.draft !== null && !notes.draft.float) || notes.resolvedCount > 0;
  const sideContent = mode === 'deck'
    ? <Deck request={request} parts={parts} drafts={drafts} loading={draftView.loading} landing={addressHash || null} register={register} onShow={show}
      setBarHost={setBarHost} root={side} wide={wide} />
    : mode === 'panel'
      ? <AnsweredPanel request={request} parts={parts} onShow={show} root={side} />
      : <div className="reader-parts" style={{ '--parts-height': `${placement.height}px` } as CSSProperties}>
        {parts.map((part, index) => <PartHost key={part.id} part={part} top={placement.positions[part.id]} register={register} measure={measure}
          request={request} number={index + 1} />)}
      </div>;
  return <div className="page-card-parts"><LivePartsContext.Provider value={context}>
    <ReaderSideSlot label={t.pages.questions} sideFirst={stepState?.inbox} mode={mode === 'beside' ? undefined : mode} side={sideContent}>
      <div className={`page-stage${hasNotes && !notes.commentsHidden ? ' page-stage--notes' : ''}`} data-live-parts>
        {hasNotes && notes.commentsHidden && <ShowCommentsPill state={notes} />}
        <div className="page-stage__page">
          <PageFrame src={src} title={title} minHeight="calc(100vh - 140px)" notes={notes.frame} pick={pick} anchor={anchor} stepState={stepState} views={views}
            live={{ parts, action, onTop, restore, free }} onPractice={practice => { void api.recordPractice(pageId, pageVersion, { ...practice }).catch(() => {}); }} />
          <SelectionBar state={notes} />
        </div>
        {hasNotes && !notes.commentsHidden && <NotesMargin state={notes} />}
      </div>
    </ReaderSideSlot>
    <section className="page-questions" aria-label={t.pages.questions}>
      <ReaderQuestion request={request} partHosts={hosts} {...(mode === 'deck' ? { barHost, deck: true } : {})} />
    </section>
  </LivePartsContext.Provider>
    {others.length > 0 && <section className="page-questions" aria-label={t.pages.questions}>
      {others.map(other => <ReaderQuestion key={other.id} request={other} />)}
    </section>}
  </div>;
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  let scroll = element.parentElement;
  while (scroll && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement;
  return scroll;
}

/**
 * The deck stays as tall as the reader's visible height, so it can sit in the middle of the screen.
 * A sticky bar at the top of the reader (the Inbox card's title bar) is not visible room: the deck starts under it.
 */
function useViewHeight(root: RefObject<HTMLDivElement | null>) {
  const [view, setView] = useState<{ height: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const element = root.current;
    // The phone sheet scrolls itself: the reader is the scroller around the whole slot.
    const scroller = element ? scrollParent(element.closest<HTMLElement>('.reader-side-slot') ?? element) : null;
    if (!scroller) return;
    const bar = [...scroller.querySelectorAll<HTMLElement>('.reader-bar')].find(node => !node.contains(element) && getComputedStyle(node).position === 'sticky') ?? null;
    const read = () => {
      const top = bar?.offsetHeight ?? 0;
      // The left column (Contents and the part list) also starts under the bar.
      scroller.style.setProperty('--reader-bar-h', `${top}px`);
      // The phone sheet takes a share of the reader's height.
      scroller.style.setProperty('--reader-view-h', `${scroller.clientHeight}px`);
      setView(current => current?.height === scroller.clientHeight - top && current.top === top ? current : { height: scroller.clientHeight - top, top });
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(scroller);
    if (bar) observer.observe(bar);
    return () => { observer.disconnect(); scroller.style.removeProperty('--reader-bar-h'); scroller.style.removeProperty('--reader-view-h'); };
  }, [root]);
  return view;
}
const viewStyle = (view: { height: number; top: number } | null) => view ? { '--qdeck-view': `${view.height}px`, '--qdeck-top': `${view.top}px` } as CSSProperties : undefined;

/**
 * One question at a time. The active part is the top card; the next ones show as edges behind it.
 * Next sends it to the back (240 ms) and brings the next unanswered part forward (320 ms).
 * One part list (#209): one line per part with its state. Wide, it sits in the left column;
 * on a phone, a "3/5 · Inbox" button opens it.
 */
function Deck({ request, parts, drafts, loading, landing, register, onShow, setBarHost, root, wide }: {
  request: InputRequest; parts: QuestionPart[]; drafts: Record<string, Omit<PartInput, 'id'>>; loading: boolean; landing: string | null;
  register: (id: string, element: HTMLDivElement | null) => void; onShow: (part: QuestionPart, optionId?: string | null) => void;
  setBarHost: (element: HTMLDivElement | null) => void; root: RefObject<HTMLDivElement | null>; wide: boolean;
}) {
  const { t } = useI18n();
  const p = t.attention.parts;
  const view = useViewHeight(root);
  const [active, setActive] = useState<number | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const cards = useRef<Record<string, HTMLDivElement | null>>({});
  const picker = useRef<HTMLDivElement>(null);
  const motion = useRef<{ from: string | null; to: string; focus: boolean } | null>(null);
  const latest = useRef({ active, drafts }); latest.current = { active, drafts };

  const activate = useCallback((index: number, how: 'start' | 'move', focus = false) => {
    const part = parts[index];
    const previous = latest.current.active;
    if (!part || (how === 'move' && previous === index)) return;
    latest.current.active = index;
    setActive(index);
    saveDeckActive(request, part.id);
    const from = how === 'move' && previous !== null ? parts[previous].id : null;
    motion.current = { from, to: part.id, focus };
    if (from && !reducedMotion()) setLeaving(from);
    // On a phone the sheet scrolls inside itself: a new part starts at its heading.
    const sheet = root.current?.closest<HTMLElement>('.reader-side-slot__side');
    if (sheet && sheet.scrollTop > 0 && getComputedStyle(sheet).overflowY === 'auto') sheet.scrollTop = 0;
    // The active part's current choice goes on the page with it.
    onShow(part, latest.current.drafts[part.id]?.choice ?? null);
  }, [parts, request, onShow, root]);

  // The deck owns its part list: Contents leaves these parts out and lends its left column.
  const outline = usePageOutline();
  useEffect(() => {
    if (!outline) return;
    outline.bindDeck(request.id, true);
    outline.bindQuestion(request.id, partId => {
      const at = parts.findIndex(part => part.id === partId);
      if (at < 0) return;
      if (latest.current.active === at) onShow(parts[at], latest.current.drafts[partId]?.choice ?? null);
      else activate(at, 'move');
    });
    return () => { outline.bindQuestion(request.id, null); outline.bindDeck(request.id, false); };
  }, [outline?.bindDeck, outline?.bindQuestion, request.id, parts, activate, onShow]);

  // Open where he left the deck, on the step the address names, else on the first unanswered part.
  // A revision that removes parts starts the deck again.
  useEffect(() => {
    if (latest.current.active !== null && latest.current.active < parts.length) return;
    if (loading) return;
    const at = landing ? parts.findIndex(part => part.step === landing || part.id === landing) : -1;
    activate(at >= 0 ? at : deckStart(parts, latest.current.drafts, readDeckActive(request)), 'start');
  }, [loading, landing, parts, request, activate]);

  useLayoutEffect(() => {
    const move = motion.current;
    motion.current = null;
    if (!move) return;
    const incoming = cards.current[move.to];
    if (move.focus) incoming?.focus({ preventScroll: true });
    if (!move.from || reducedMotion()) return;
    incoming?.animate([{ transform: 'translateY(14px) scale(.96)', opacity: 0.35 }, { transform: 'none', opacity: 1 }],
      { duration: 320, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    const out = cards.current[move.from];
    if (!out) { setLeaving(null); return; }
    const animation = out.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(24px) scale(.92)', opacity: 0 }],
      { duration: 240, easing: 'cubic-bezier(.4, 0, 1, 1)' });
    const done = () => setLeaving(current => current === move.from ? null : current);
    animation.onfinish = done; animation.oncancel = done;
  }, [active]);

  const count = parts.length;
  const next = useCallback((focus = false) => { const at = latest.current.active; if (at !== null) activate(deckNext(parts, latest.current.drafts, at), 'move', focus); }, [parts, activate]);
  const step = useCallback((delta: 1 | -1, focus = false) => { const at = latest.current.active; if (at !== null) activate(deckMove(count, at, delta), 'move', focus); }, [count, activate]);

  // ← / → or K / J move without answering; Enter is Next. Typing in a note is never a command.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      // The part list can live outside the deck (the left column, #209): a key pressed there still moves the deck.
      const inside = !!target && (!!root.current?.contains(target) || !!target.closest('.qdeck__parts'));
      if (!inside && target !== document.body && target !== document.documentElement) return;
      const option = inside ? target!.closest<HTMLElement>('.qopts__item') : null;
      const key = deckKey(event, { typing: isTypingTarget(target), option: option ? (option.getAttribute('aria-pressed') === 'true' ? 'checked' : 'unchecked') : null,
        button: !!target?.closest('button, a, select, summary') });
      if (!key) return;
      event.preventDefault(); event.stopPropagation();
      if (key === 'advance') next(true); else step(key === 'next' ? 1 : -1, true);
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [next, step, root]);

  // The phone list closes on Escape, on a tap outside it, and when the screen gets wide.
  useEffect(() => {
    if (!listOpen) return;
    if (wide) { setListOpen(false); return; }
    picker.current?.querySelector<HTMLElement>('.qdeck__part[aria-current="step"]')?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation(); setListOpen(false);
      picker.current?.querySelector<HTMLElement>('.qdeck__picker')?.focus({ preventScroll: true });
    };
    const onDown = (event: PointerEvent) => { if (!picker.current?.contains(event.target as Node)) setListOpen(false); };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onDown, true); };
  }, [listOpen, wide]);

  const doc = request.document!;
  const states = deckStates(parts, drafts);
  const chosen = states.filter(state => state === 'draft').length;
  const behind = active === null ? [] : deckBehind(count, active);
  const current = active === null ? null : parts[active];
  const choose = (index: number) => { setListOpen(false); activate(index, 'move'); };
  const list = <PartList parts={parts} states={states} active={active} onChoose={choose} />;
  const progress = <div className="qdeck__progress">
    <span className="qdeck__chosen">{p.chosen(chosen, count)}</span><PartMeter states={states} />
  </div>;
  const host = wide ? outline?.partsHost ?? null : null;
  return <div ref={root} className="qdeck" role="region" style={viewStyle(view)} aria-label={p.deck}>
    <div className="qdeck__inner">
      {wide && <div className="qdeck__head"><p className="qdeck__card-title">{doc.title}</p>{progress}</div>}
      {wide && (host ? createPortal(<>{list}<PartLegend /></>, host) : list)}
      {!wide && current && <div ref={picker} className="qdeck__picker-row">
        <button type="button" className="qdeck__picker" aria-expanded={listOpen} aria-label={p.openList} onClick={event => {
          // The list opens above the sheet, which scrolls inside itself: it is placed on the screen, not in the sheet.
          picker.current?.style.setProperty('--qdeck-menu-bottom', `${window.innerHeight - event.currentTarget.getBoundingClientRect().top + 8}px`);
          setListOpen(open => !open);
        }}>
          <span className="qdeck__picker-label">{p.short(active! + 1, count, partTitle(current))}</span>
          <StateChip state={states[active!]} />
          {listOpen ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronUp size={16} aria-hidden="true" />}
        </button>
        {/* One row on a phone: the part button, then Back and Next. The sheet leaves the page room above it. */}
        <button type="button" className="btn btn--ghost btn--sm qdeck__back" onClick={() => step(-1)}>{p.back}</button>
        <button type="button" className="btn btn--secondary btn--sm qdeck__next" onClick={() => next()}>{p.next}</button>
        {listOpen && <div className="qdeck__menu">
          <div className="qdeck__menu-head"><span className="qdeck__menu-title">{doc.title}</span><span className="qdeck__chosen">{p.chosen(chosen, count)}</span></div>
          <PartMeter states={states} />
          {list}
        </div>}
      </div>}
      {wide && current && <p className="qdeck__position" aria-live="polite">{p.position(active! + 1, count, partTitle(current))}</p>}
      <div className="qdeck__stack" style={{ '--qdeck-behind': behind.length } as CSSProperties}>
        {behind.map((_, index) => <span key={index} className="qdeck__edge" style={{ '--qdeck-edge': index + 1 } as CSSProperties} aria-hidden="true" />)}
        {parts.map((part, index) => <DeckCard key={part.id} part={part} register={register} cards={cards}
          state={index === active ? 'active' : part.id === leaving ? 'leaving' : 'idle'} />)}
      </div>
      {wide && <div className="qdeck__nav">
        <span className="qdeck__keys" aria-hidden="true">{p.keys}</span>
        <button type="button" className="btn btn--ghost btn--sm qdeck__back" onClick={() => step(-1)}>{p.back}</button>
        <button type="button" className="btn btn--secondary btn--sm qdeck__next" onClick={() => next()}>{p.next}</button>
      </div>}
      <div ref={setBarHost} className="qdeck__bar" />
    </div>
  </div>;
}

function StateChip({ state }: { state: PartState }) {
  const { t } = useI18n();
  return <span className={`qdeck__chip qdeck__chip--${state}`}>{t.attention.parts.state[state]}</span>;
}

/** One small segment per part, coloured by its state. */
function PartMeter({ states }: { states: PartState[] }) {
  return <span className="qdeck__meter" aria-hidden="true">{states.map((state, index) => <i key={index} data-state={state} />)}</span>;
}

/** The one part navigation: number, title on one line, state. */
function PartList({ parts, states, active, onChoose }: { parts: QuestionPart[]; states: PartState[]; active: number | null; onChoose: (index: number) => void }) {
  const { t } = useI18n();
  const p = t.attention.parts;
  return <ol className="qdeck__parts" aria-label={p.titles}>
    {parts.map((part, index) => <li key={part.id}>
      <button type="button" className="qdeck__part" data-state={states[index]} aria-current={index === active ? 'step' : undefined}
        aria-label={p.partLabel(partTitle(part), p.state[states[index]])} title={partTitle(part)} onClick={() => onChoose(index)}>
        <span className="qdeck__part-no" aria-hidden="true">{index + 1}</span>
        <span className="qdeck__part-title">{partTitle(part)}</span>
        <StateChip state={states[index]} />
      </button>
    </li>)}
  </ol>;
}

function PartLegend() {
  const { t } = useI18n();
  const p = t.attention.parts;
  return <dl className="qdeck__legend">{PART_STATES.map(state => <div key={state}><dt><StateChip state={state} /></dt><dd>{p.stateHint[state]}</dd></div>)}</dl>;
}

function DeckCard({ part, state, register, cards }: {
  part: QuestionPart; state: 'active' | 'leaving' | 'idle';
  register: (id: string, element: HTMLDivElement | null) => void; cards: RefObject<Record<string, HTMLDivElement | null>>;
}) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = host.current!;
    register(part.id, element);
    cards.current[part.id] = element;
    return () => { register(part.id, null); delete cards.current[part.id]; };
  }, [part.id, register, cards]);
  return <div ref={host} className="qdeck__card" data-state={state} data-part-slot={part.id} tabIndex={-1}
    inert={state !== 'active'} aria-hidden={state !== 'active' ? true : undefined} />;
}

/** An answered card: the receipt first, then each answer; one click puts its step back on the screen. */
function AnsweredPanel({ request, parts, onShow, root }: {
  request: InputRequest; parts: QuestionPart[]; onShow: (part: QuestionPart, optionId?: string | null) => void; root: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useI18n();
  const view = useViewHeight(root);
  const r = t.attention.cardReceipt;
  return <div ref={root} className="qdeck qdeck--panel" style={viewStyle(view)}>
    <div className="qdeck__inner">
      <p className="qdeck__card-title">{request.document!.title}</p>
      <CardReceipt request={request} />
      <p className="qdeck__label">{r.answers}</p>
      <ol className="qdeck__answers">
        {parts.map((part, index) => {
          const answer = request.answer?.parts?.find(answer => answer.id === part.id);
          return <li key={part.id} data-part-slot={part.id}>
            <button type="button" className="qdeck__answer" title={r.show(partTitle(part))} onClick={() => onShow(part, answer?.choice)}>
              <span className="qdeck__answer-title">{index + 1}. {partTitle(part)}<StateChip state={partState(undefined, answer ?? { skipped: true })} /></span>
              <span className="qdeck__answer-value">{!answer ? '—' : answer.skipped ? t.attention.parts.skipped : answer.label ?? answer.text}</span>
              {answer?.label && answer.text && <span className="qdeck__answer-note">{answer.text}</span>}
            </button>
          </li>;
        })}
      </ol>
    </div>
  </div>;
}

function PartHost({ part, top, register, measure, request, number }: {
  part: QuestionPart; top: number; register: (id: string, element: HTMLDivElement | null) => void;
  measure: (id: string, height: number) => void; request: InputRequest; number: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  useLayoutEffect(() => {
    const element = host.current!;
    register(part.id, element);
    const observer = new ResizeObserver(() => measure(part.id, Math.ceil(element.getBoundingClientRect().height)));
    observer.observe(element);
    return () => { observer.disconnect(); register(part.id, null); };
  }, [part.id, register, measure]);
  const answer = request.answer?.parts?.find(answer => answer.id === part.id);
  return <div ref={host} data-part-slot={part.id} className="reader-parts__part" style={{ '--part-top': `${top}px` } as CSSProperties}>
    {answer && <><h3>{number}. {part.title ?? part.ask}</h3><p>{answer.skipped ? t.attention.parts.skipped : answer.label}</p><p>{answer.text}</p></>}
  </div>;
}
