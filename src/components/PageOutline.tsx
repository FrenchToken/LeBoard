import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { List, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { InputRequest } from '../../shared/attention';
import { questionsAtHeadings, type PageHeading, type OutlineQuestion } from '../../shared/page-outline';
import { useI18n } from '../i18n';
import { tabOf, useAttention } from '../lib/attention';
import { linkedPageIds } from '../lib/pageQuestions';
import { usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';
import { Dialog } from './Dialog';
import { pageOutlineQuestions } from '../lib/pageOutline';
import '../styles/page-outline.css';

const OUTLINE_FOLD_KEY = 'master-board:page-outline-folded';

function readOutlineFolded(): boolean {
  try { return localStorage.getItem(OUTLINE_FOLD_KEY) === '1'; } catch { return false; }
}

interface OutlineBridge {
  report: (items: PageHeading[]) => void; active: (id: string) => void;
  bind: (send: ((id: string) => void) | null) => void;
  bindQuestion: (requestId: string, select: ((partId: string) => void) | null) => void;
  /** A deck owns its card's part list (#209): Contents leaves those parts out and lends the deck its left column. */
  bindDeck: (requestId: string, on: boolean) => void;
  partsHost: HTMLElement | null;
}
const OutlineContext = createContext<OutlineBridge | null>(null);
export const usePageOutline = () => useContext(OutlineContext);

/** One outline for the HTML reader, including an Inbox parts card. */
export function PageOutline({ pageId, focused, fresh = [], children }: {
  pageId: string; focused?: InputRequest;
  /** #450: the ids of the sections new since his last read. Their headings get a dot; a click goes there, as any heading. */
  fresh?: string[];
  children: ReactNode;
}) {
  const { t } = useI18n(), L = t.pages.outline;
  const fr = t.locale.startsWith('fr');
  const { requests } = useAttention(), { reveal } = usePrivacy();
  const [items, setItems] = useState<PageHeading[]>([]), [active, setActive] = useState(''), [open, setOpen] = useState(false);
  const [folded, setFoldedState] = useState<boolean>(readOutlineFolded);
  const setFolded = useCallback((next: boolean) => {
    setFoldedState(next);
    try { localStorage.setItem(OUTLINE_FOLD_KEY, next ? '1' : '0'); } catch { /* ignore */ }
  }, []);
  const [send, setSend] = useState<((id: string) => void) | null>(null);
  const bind = useCallback((next: ((id: string) => void) | null) => setSend(() => next), []);
  const questionHandlers = useRef(new Map<string, (partId: string) => void>());
  const bindQuestion = useCallback((requestId: string, select: ((partId: string) => void) | null) => {
    if (select) questionHandlers.current.set(requestId, select); else questionHandlers.current.delete(requestId);
  }, []);
  const [decks, setDecks] = useState<string[]>([]);
  const [partsHost, setPartsHost] = useState<HTMLElement | null>(null);
  const bindDeck = useCallback((requestId: string, on: boolean) => setDecks(current => on
    ? current.includes(requestId) ? current : [...current, requestId]
    : current.filter(id => id !== requestId)), []);

  const linked = requests.filter(request => ['owe', 'answered'].includes(tabOf(request)) && linkedPageIds(request).includes(pageId)
    && (reveal || !privateRow([request.document, request.text, request.context, request.options])));
  if (focused && !linked.some(request => request.id === focused.id)) linked.push(focused);
  const byHeading = questionsAtHeadings(items, pageOutlineQuestions(linked.filter(request => !decks.includes(request.id)), pageId));
  const listed = items.length >= 3 || byHeading.size > 0;
  const visible = listed || decks.length > 0;
  const canFold = listed && decks.length === 0;
  const isFolded = canFold && folded;
  const bridge = useMemo(() => ({ report: setItems, active: setActive, bind, bindQuestion, bindDeck, partsHost }), [bind, bindQuestion, bindDeck, partsHost]);
  const go = (id: string) => { send?.(id); setOpen(false); };
  const goQuestion = (question: OutlineQuestion) => {
    const select = questionHandlers.current.get(question.requestId);
    if (select && question.partId) { select(question.partId); setOpen(false); }
    else go(question.step);
  };
  const isNew = (item: PageHeading) => fresh.includes(item.id) || item.anchors.some(anchor => fresh.includes(anchor));
  const contents = <nav aria-label={L.contents}>{items.map(item => <div key={item.id}>
    <button type="button" className={`page-outline__item page-outline__level-${item.level}${isNew(item) ? ' is-new' : ''}`} aria-current={active === item.id ? 'location' : undefined} onClick={() => go(item.id)}
      data-new={isNew(item) ? '' : undefined}>{isNew(item) && <i className="page-outline__new" title={L.fresh} aria-hidden="true" />}{item.text}{isNew(item) && <span className="page-outline__sr"> · {L.fresh}</span>}</button>
    {byHeading.get(item.id)?.map(question => <button type="button" className="page-outline__question" key={question.id} onClick={() => goQuestion(question)}>
      <span>{question.text}</span><span className="page-outline__state">{L.question} · {question.answered ? L.answered : L.open}</span>
    </button>)}
  </div>)}</nav>;
  const hideLabel = fr ? 'Réduire le sommaire' : 'Hide contents';
  const showLabel = fr ? 'Afficher le sommaire' : 'Show contents';
  return <OutlineContext.Provider value={bridge}><div className={`page-outline${visible ? ' page-outline--visible' : ''}${decks.length ? ' page-outline--deck' : ''}${isFolded ? ' page-outline--folded' : ''}`}>
    {visible && <><aside className="page-outline__rail" aria-hidden={isFolded || undefined}>
      {decks.length > 0 && <section className="page-outline__parts" ref={setPartsHost} aria-label={L.parts} />}
      {listed && <>
        <div className="page-outline__head">
          <h2>{L.contents}</h2>
          {canFold && (
            <button
              type="button"
              className="page-outline__fold"
              data-page-outline-collapse=""
              aria-label={hideLabel}
              title={hideLabel}
              onClick={() => setFolded(true)}
            >
              <PanelLeftClose size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        {contents}
      </>}
    </aside>
      {listed && <div className="page-outline__toggle"><button type="button" onClick={() => setOpen(true)}><List size={15} aria-hidden="true" />{L.contents}</button></div>}
      <Dialog open={open} onClose={() => setOpen(false)} title={L.contents} className="page-outline__sheet" size="sm">{contents}</Dialog></>}
    <div className="page-outline__body">
      {isFolded && (
        <button
          type="button"
          className="page-outline__unfold"
          data-page-outline-expand=""
          aria-label={showLabel}
          title={showLabel}
          onClick={() => setFolded(false)}
        >
          <PanelLeftOpen size={14} aria-hidden="true" />
          <span>{L.contents}</span>
        </button>
      )}
      {children}
    </div>
  </div></OutlineContext.Provider>;
}
