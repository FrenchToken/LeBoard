import { INBOX_CLARIFY_EVENT, clarificationOf } from '../components/InboxCardTalk';
import { INBOX_SEND_EVENT, undoInboxSend } from '../lib/attention';
import { coursePractice, inboxWords, readGroupFold, writeGroupFold } from '../lib/inboxCards';
import { InboxActionHost, InboxStateHost } from '../components/InboxCardContext';
import { InboxCard } from '../components/InboxCard';
import { useColumnResize } from '../components/ColumnLayout';
import { CONTENT_MIN, INBOX_QUESTION_W } from '../lib/columns';
import { agentLabel } from '../../shared/work-areas';
import { PrivateRows } from '../components/PrivateRows';
import { CardGroupRow } from '../components/CardGroup';
import type { DecisionRow } from '../lib/cardGroups';
import { useReveal, usePrivacyRevision } from '../lib/privacy';
import { privateName, privateNameOrNull } from '../lib/privateName';
import { isSmallRequest, SmallCardButtons } from '../components/SmallCard';
import { ASSISTANT_PANEL } from '../lib/features';
import { TicketChip } from '../components/WorkAgents';
import { ticketOfRequest, useWork } from '../lib/work';
import { systemText } from '../i18n/system';
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowDownUp, ArrowLeft, ChevronDown, ExternalLink, Inbox as InboxIcon, ListFilter, Maximize2, MessageSquarePlus, PanelLeftClose, PanelLeftOpen, Search, TriangleAlert, X } from 'lucide-react';
import { compareRequestMatrix, requestMatrix, type InputRequest } from '../../shared/attention';

import type { AgentSession, Provider } from '../../shared/contracts';
import { Link, navigate, paths } from '../router';
import { profilePath } from '../../shared/profile';
import { useProfile } from '../components/ProfilePrinciples';
import { useWorkspace } from '../state/workspace';
import { failureText, useI18n } from '../i18n';
import { isTypingTarget, useNow } from '../lib/hooks';
import { useViewportWidth } from '../lib/dockLayout';
import { agentName, nativeAgentName } from '../lib/agents';
import { formatAskerBadge } from '../lib/questionCard';
import { providerName } from '../lib/sessions';
import { matches } from '../lib/text';
import { folderTails, useStableOrder } from '../lib/roster';
import {
  INBOX_TABS, actionClosureOf, activityOf, answerRoutes, askerOf, byAsked, calendarActionOf, densityOf, documentOf, inboxReturn, inboxAutoOpen, INBOX_OPEN_EVENT, isDeleted, isRefused, openQuickAnswer, oweGroupOf, readInboxFilters,
  requestHeadline, settledAt, tabOf, useAttention, useAttentionPolling, useDraft, useAnswerAttempt, useRequestPolling, writeInboxFilters,
  type InboxFilters, type InboxListTab, isInferredClosure, owedRows,
  INBOX_QUEUES, focusQueue, hidesRecommendation, partitionInboxQueues, projectInboxQueue, queueScope, queueWords, type InboxQueue,
} from '../lib/attention';
import { toDate } from '../lib/format';
import { ProviderGlyph } from '../components/Glyphs';
import { AnswerForm, CloseControl } from '../components/AnswerForm';
import { AnswerReceipt, ChatAnswerReceipt, ClosedNote, QuestionContent, RequestFacts, RequestLabels } from '../components/Question';
import { askNewQuestion, QuestionActions, QuestionRowMenu } from '../components/QuestionActions';
import { AnswerDestination, useQuestionAuthor } from '../components/AnswerDestination';
import { DispositionNote, RequestDisposition, useCardDelete, useDispositionEntries } from '../components/RequestDisposition';
import { AskerOpenButton, CalendarNote, CalendarOpenButton, DoneButton } from '../components/NativeOnlyActions';
import { ConversationButton } from '../components/ConversationButton';
import { Floating, anchorOf, type Anchor, type MenuEntry } from '../components/ChatControls';
import { listScope, useHash, usePublishPage } from '../lib/pageContext';
import { useDeliveryIncidents } from '../lib/plan';
import { UndeliveredQuestions, incidentText } from '../components/UndeliveredQuestions';
import { isCareerText } from '../../shared/private-text';
import { inboxListQuery, inboxReader, type ReaderReference } from '../lib/pageQuestions';
import { PAGE_INTERACTED } from '../components/PageFrame';
import { ArtifactReader, type PageChrome } from './ArtifactReader';
import { usePrivateText } from '../lib/privacy';
import { InboxMail, MailTabButton, isMailTab } from './InboxMail';
import { DoneLine, DoneTabButton, InboxDone, isDoneTab } from './InboxDone';
import { Segmented } from '../components/System';
import { useInboxView } from '../lib/inboxView';
import { isMainAgentSession, useKnownMainAgents, useMainAgents } from '../lib/mainAgents';
import { observeInFrame, setStyle } from '../lib/frameResize';
import { InboxSendAll } from '../components/InboxSendAll';
import { NouveauList, NouveauTabButton, isNouveauTab } from '../components/Nouveau';
import '../styles/inbox-page.css';

/**
 * The Send footer is fixed to the bottom of the screen, aligned with the workspace (15 Nov feedback).
 * A sticky footer at the end of the document moved whenever the card above it grew, for example a note box
 * growing by one line as he typed. The workspace keeps the footer's height free at its end.
 */
function useFixedFooter(footer: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const foot = footer.current, space = foot?.parentElement;
    if (!foot || !space) return;
    // Written on the next frame (src/lib/frameResize.ts): the padding it sets resizes the observed workspace.
    const stop = observeInFrame([space, foot], () => {
      const box = space.getBoundingClientRect();
      setStyle(foot, 'left', `${Math.round(box.left)}px`); setStyle(foot, 'width', `${Math.round(box.width)}px`);
      setStyle(space, '--inbox-foot-h', `${foot.offsetHeight}px`);
      // #398: what the browser scrolls into view (a focused option, a found word) stops above the fixed footer, never under
      // it. On a phone the last option of a card sat under « Dismiss » / Send at the bottom of the screen.
      setStyle(document.documentElement, 'scroll-padding-bottom', `${foot.offsetHeight + 8}px`);
      // #615: a toast on a phone sits above the whole action bar (Send, Dismiss, a card's own bar), whatever its height.
      setStyle(document.documentElement, '--inbox-foot-h', `${foot.offsetHeight}px`);
    });
    return () => { stop(); document.documentElement.style.removeProperty('scroll-padding-bottom'); document.documentElement.style.removeProperty('--inbox-foot-h'); };
  }, [footer]);
}

/** Outside "You owe", rows are ordered and dated by their latest event; a deleted card by when you deleted it. */
const listedAt = (request: InputRequest) => request.disposition?.deletedAt ?? settledAt(request);
/** Lot 3: « Blocking » before « Decide & Learn ». */
const queueRank = (request: InputRequest) => INBOX_QUEUES.indexOf(projectInboxQueue(request).queue);

/** The list and the one-card view share the same URLs, filters and drafts. */
export function InboxView({ id, query }: { id: string | null; query: string }) {
  const { t } = useI18n();
  const a = t.attention.inbox;
  const { index, snapshot } = useWorkspace();
  const { requests } = useAttention();
  useAttentionPolling();
  const [sending, setSending] = useState<{ id: string; to: string } | null>(null);
  const [stateHost, setStateHost] = useState<HTMLSpanElement | null>(null);
  const [barHost, setBarHost] = useState<HTMLDivElement | null>(null);
  const footer = useRef<HTMLElement>(null);
  useFixedFooter(footer);
  const [view, setView] = useInboxView();
  const filters = readInboxFilters(query);
  const practice = filters.group === 'practice', words = inboxWords(t.locale === 'fr');
  const width = useViewportWidth();
  const selected = requests.find(request => request.id === id);
  const rows = requests.filter(request => {
    const asker = askerOf(request, index.sessions);
    return queueScope(request, practice, filters.focus) && tabOf(request) === filters.tab && (filters.tab !== 'owe' || filters.group === 'all' || oweGroupOf(request) === filters.group)
      && (!filters.agent || request.asker.sessionId === filters.agent)
      && (!filters.cards || filters.cards.split(',').includes(request.id))
      && (filters.provider === 'all' || asker?.provider === filters.provider)
      && (filters.project === 'all' || asker?.project?.id === filters.project)
      && (filters.kind === 'all' || request.kind === filters.kind)
      && (filters.where === 'all' || (answerRoutes(request).length > 0 ? filters.where === 'here' : filters.where === 'native'))
      && matches(filters.q, requestHeadline(request), request.text, request.context, textOf(request.document), request.answer?.rendered, asker ? agentName(asker) : null);
  // Lot 3: the card view moves through the cards in the list's order: « Blocking » first, then « Decide & Learn ».
  }).sort((a, b) => (filters.tab === 'owe' && !practice ? queueRank(a) - queueRank(b) : 0) || compareRequestMatrix(a,b) || (filters.tab === 'owe' ? byAsked(a,b) : listedAt(b).localeCompare(listedAt(a))));
  const at = rows.findIndex(request => request.id === id);
  const queue = rows.filter(r => clarificationOf(r)?.state !== 'clarifying');
  const first = queue[0];
  const [arrivals, setArrivals] = useState<InputRequest[]>([]);
  const seenRevisions = useRef<Map<string, number> | null>(null);
  useEffect(() => {
    if (seenRevisions.current) {
      const fresh = requests.filter(r => clarificationOf(r)?.state === 'clarified' && r.id !== id && r.revision > (seenRevisions.current!.get(r.id) ?? r.revision));
      if (fresh.length) setArrivals(old => [...old.filter(r => !fresh.some(n => n.id === r.id)), ...fresh]);
    }
    seenRevisions.current = new Map(requests.map(r => [r.id,r.revision]));
  }, [requests,id]);
  const listOnly = filters.tab === 'undelivered';
  const filtering = Boolean(filters.q.trim() || filters.agent || filters.cards || filters.group !== 'all' || filters.provider !== 'all' || filters.project !== 'all' || filters.kind !== 'all' || filters.where !== 'all');
  useEffect(() => { inboxReturn.query = inboxListQuery(query); }, [query]);
  useEffect(() => {
    if (!id && first && !listOnly && !isMailTab(query) && !isNouveauTab(query) && (view === 'card' || width >= 1180) && !inboxReturn.keepList) {
      inboxAutoOpen.id = first.id;
      navigate(paths.inbox(first.id, query), { replace: true });
    }
  }, [id, first?.id, view, query, width, listOnly]);
  useEffect(() => {
    const advance = (event: Event) => { if ((event as CustomEvent<string>).detail !== id) return; const next = queue.find(r => r.id !== id); inboxReturn.keepList = !next; navigate(paths.inbox(next?.id ?? null, query), { replace:true }); };
    window.addEventListener(INBOX_CLARIFY_EVENT,advance); return () => window.removeEventListener(INBOX_CLARIFY_EVENT,advance);
  }, [id,query,queue.map(r=>r.id).join('|')]);
  const move = (delta: number) => { const next = rows[at + delta]; if (next) navigate(paths.inbox(next.id, query), { replace: true }); };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target) || document.querySelector('dialog[open], .qdeck')) return;
      if (view === 'list' && width >= 1180) return; // The list owns J/K beside its card.
      if (event.key === 'j' || event.key === 'k') { event.preventDefault(); move(event.key === 'j' ? 1 : -1); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [id, query, view, rows.map(row => row.id).join('|'), width]);
  const sendingRef = useRef(sending); sendingRef.current = sending;
  const locationRef = useRef({ id, query, rows }); locationRef.current = { id, query, rows };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sent = (event: Event) => {
      const { id: sentId, delay } = (event as CustomEvent<{ id: string; delay: number }>).detail;
      const current = locationRef.current;
      if (current.id !== sentId) return;
      const row = current.rows.find(row => row.id === sentId);
      const owner = row && index.sessions.get(row.asker.sessionId);
      setSending({ id: sentId, to: owner ? agentName(owner) : t.attention.card.anAgent });
      clearTimeout(timer);
      timer = setTimeout(() => {
        setSending(null);
        if (sendingRef.current?.id === sentId && locationRef.current.id === sentId && locationRef.current.query === current.query) {
          inboxReturn.keepList = false;
          const next = locationRef.current.rows.find(row => row.id !== sentId);
          if (!next) inboxReturn.keepList = true;
          navigate(paths.inbox(next?.id ?? null, current.query), { replace: true });
        }
      }, delay);
    };
    window.addEventListener(INBOX_SEND_EVENT, sent);
    return () => { clearTimeout(timer); window.removeEventListener(INBOX_SEND_EVENT, sent); };
  }, [t]);
  useEffect(() => { setSending(null); }, [id, query]);
  // Send all and chat answers use the same queue, after a saved receipt arrives.
  useEffect(() => {
    if (selected && filters.tab === 'owe' && tabOf(selected) !== 'owe' && !sending) {
      inboxReturn.keepList = !first;
      navigate(paths.inbox(first?.id ?? null, query), { replace: true });
    }
  }, [selected?.answer, selected?.chatAnswer, selected?.closed, selected?.disposition?.deletedAt, sending, filters.tab]);
  const setFilters = (patch: Partial<InboxFilters>) => { inboxReturn.keepList = false; navigate(paths.inbox(null, writeInboxFilters({ ...filters, ...patch })), { replace: true }); };
  const projects = [...new Map((snapshot?.sessions ?? []).filter(s => s.project).map(s => [s.project!.id, privateName(s.project!.name)])).entries()];
  useEffect(() => { if (!isMailTab(query)) document.documentElement.classList.add('inbox-document-scroll'); return () => document.documentElement.classList.remove('inbox-document-scroll'); }, [isMailTab(query)]);
  // One layout for every card (#221, 15 Nov): the list keeps its narrow column whether or not the card links a page.
  // He folds it with the List / Card switch, which is remembered; a folded list gives its width to the page pane.
  const showList = listOnly || !id && inboxReturn.keepList || view === 'list' && (width >= 1180 || !id);
  const showCard = !listOnly && Boolean(id);
  // #425: the list beside a card keeps its drag handle (width remembered, double-click resets). Its maximum leaves the
  // question column and a readable page pane (CONTENT_MIN). A hook: called before the tab returns below, on every tab.
  const docked = Boolean(showList && showCard && width >= 1180 && !isMailTab(query) && !isDoneTab(query));
  const listColumn = useColumnResize('inbox', docked, INBOX_QUESTION_W + CONTENT_MIN);
  // One Inbox shell for every tab (15 Nov): the same header and tab bar; only what is under the tab bar changes.
  const toTab = (tab: InboxListTab) => setFilters({ tab, group: 'all' });
  if (isMailTab(query)) return <div className="view inbox-workspace" data-view="mail">
    <InboxHeader current="mail" title={a.title} line={a.mail.tab} onTab={toTab} />
    <div className="inbox-workspace__body"><InboxMail shell /></div>
  </div>;
  if (isDoneTab(query)) return <div className="view inbox-workspace" data-view="done">
    <InboxHeader current="done" title={a.title} line={<DoneLine />} onTab={toTab} />
    <div className="inbox-workspace__body"><InboxDone /></div>
  </div>;
  // #443: « Nouveau », right after his cards: everything that arrived on the Board, full width, no card pane. It adds
  // to no count of things he owes; the bell at the top right shows the same list.
  if (isNouveauTab(query)) return <div className="view inbox-workspace" data-view="new" data-detail={false}>
    <InboxHeader current="new" title={a.title} line={t.nouveau.title} onTab={toTab} />
    <div className="inbox-workspace__body"><NouveauList variant="page" /></div>
  </div>;
  const controls = <>
    <Segmented label={t.attention.page.view} value={view} options={[{ value: 'card', label: t.attention.page.card }, { value: 'list', label: t.attention.page.list }]} onChange={value => { inboxReturn.keepList = false; setView(value); }} />
    <InboxSearch value={filters.q} onChange={q => setFilters({ q })} />
    <InboxFilterButton filters={filters} setFilters={setFilters} projects={projects} />
  </>;
  return <InboxStateHost.Provider value={stateHost}><InboxActionHost.Provider value={barHost}><div className="view inbox-workspace" data-view={view} data-detail={showCard}>
    <InboxHeader current={filters.tab} title={practice ? words.practice : a.title} line={<OweLine filters={filters} shown={rows.length} />}
      onTab={tab => setFilters({ tab, group: practice ? 'practice' : 'all' })} controls={controls} />
    {(view === 'list' || !showCard) && <InboxFocus practice={practice} focus={filters.focus} onFocus={focus => setFilters({ focus })} />}
    {!!arrivals.length && <div className="inbox-arrival" role="status">{arrivals.map(r => <button type="button" className="btn btn--ghost" key={r.id} onClick={() => { setArrivals(old=>old.filter(x=>x.id!==r.id)); navigate(paths.inbox(r.id,query)); }}>{requestHeadline(r)}: clarified · Open</button>)}</div>}
    <div className={`inbox-workspace__body${docked ? ' is-docked' : ''}`} ref={listColumn.ref} style={docked ? listColumn.style : undefined}>
      {showList && <InboxList query={query} openId={id} split={showCard} />}
      {docked && listColumn.handle}
      {showCard ? <section className={`inbox-card-pane${selected && inboxReader(selected, query, '') ? ' has-page' : ''}`} aria-label={t.attention.page.card}>
        <div className="inbox-card-nav"><Link to={paths.inbox(null, query)} className="inbox-card-nav__back" onClick={() => { inboxReturn.keepList = true; setView('list'); }}><ArrowLeft size={16} />{a.title}</Link>
          <span>{at >= 0 ? t.attention.page.position(at + 1, rows.length) : ''}</span><span ref={setStateHost} className="inbox-nav-state" /><span className="toolbar__spacer" /><button className="btn btn--ghost inbox-list-toggle" type="button" onClick={() => { if (view === 'card' && width < 1180) { setView('list'); inboxReturn.keepList = true; navigate(paths.inbox(null, query)); } else setView(view === 'card' ? 'list' : 'card'); }}>{width >= 1180 && (view === 'card' ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />)}{view === 'card' ? t.attention.page.list : t.attention.page.card}</button>
          <button type="button" className="icon-btn" aria-label={t.attention.page.previous} disabled={at <= 0} onClick={() => move(-1)}><ChevronDown size={16} style={{ transform: 'rotate(180deg)' }} /></button>
          <button type="button" className="icon-btn" aria-label={t.attention.page.next} disabled={at < 0 || at >= rows.length - 1} onClick={() => move(1)}><ChevronDown size={16} /></button>
        </div>
        <div className="inbox-card-stage"><div className="inbox-cardbox">{sending?.id === id ? <p className="inbox-sent" role="status">{t.locale === 'fr' ? 'Envoi à' : 'Sending to'} {sending.to} · <button type="button" className="btn btn--ghost" onClick={() => { if (undoInboxSend(sending.id)) setSending(null); }}>{t.locale === 'fr' ? 'Annuler' : 'Undo'}</button></p> : <InboxDetail key={id} id={id!} query={query} />}</div>{view === 'card' && rows.length > 1 && <div className="inbox-card-edge" aria-hidden="true" />}{view === 'card' && rows.length > 2 && <div className="inbox-card-edge is-back" aria-hidden="true" />}</div>
      </section> : !showList && <div className="inbox-zero"><InboxIcon size={28} aria-hidden="true" />{chipEmpty(filters) ? <ChipEmpty filters={filters} onFocus={focus => setFilters({ focus })} /> : <><h2>{filtering ? a.noMatch : a.empty[filters.tab]}</h2>
        <button type="button" className="btn btn--secondary" onClick={() => setFilters({ tab: filtering ? filters.tab : filters.tab === 'owe' ? 'answered' : 'owe', q: '', group: 'all', project: 'all', provider: 'all', kind: 'all', where: 'all', agent: '', cards: '' })}>{filtering ? a.clearFilters : filters.tab === 'owe' ? a.tabs.answered : a.tabs.owe}</button></>}</div>}
    </div>
    <footer ref={footer} className="inbox-actions"><div ref={setBarHost} /><InboxSendAll /></footer>
  </div></InboxActionHost.Provider></InboxStateHost.Provider>;
}

/* ───────────── List ───────────── */

function InboxList({ query, openId = null, split = false }: { query: string; openId?: string | null; split?: boolean }) {
  const reveal = useReveal(), privacyRevision = usePrivacyRevision();
  const { snapshot, index } = useWorkspace();
  const { t, f } = useI18n();
  const now = useNow();
  const attention = useAttention();
  useMainAgents(); // Loads the main agents once, for the Manager mark on each row.
  const incidents = useDeliveryIncidents();
  const pollError = useAttentionPolling();
  const filters = readInboxFilters(query);
  const practice = filters.group === 'practice', words = inboxWords(t.locale === 'fr');
  const [foldRevision, setFoldRevision] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const a = t.attention.inbox;
  const sessions = useMemo(() => snapshot?.sessions ?? [], [snapshot]);
  const tails = useMemo(() => folderTails(sessions.map(s => s.directory)), [sessions]);

  function setFilters(patch: Partial<InboxFilters>) {
    navigate(paths.inbox(null, writeInboxFilters({ ...filters, ...patch })), { replace: true });
  }

  function chooseTab(tab: InboxListTab) {
    if (tab === 'undelivered' || filters.tab === 'undelivered') {
      navigate(paths.inbox(null, writeInboxFilters({ ...readInboxFilters(''), tab })), { replace: true });
    } else setFilters({ tab, group: 'all' });
  }

  useEffect(() => { inboxReturn.query = inboxListQuery(query); }, [query]);

  const projects = useMemo(() => {
    const seen = new Map<string, string>();
    for (const request of attention.requests) {
      const project = index.sessions.get(request.asker.sessionId)?.project;
      if (project) seen.set(project.id, privateName(project.name));
    }
    return [...seen].sort((x, y) => x[1].localeCompare(y[1]));
  }, [attention.requests, index, reveal, privacyRevision]);

  const visible = useMemo(() => attention.requests.filter(request => {
    if (!queueScope(request, practice, filters.focus) || tabOf(request) !== filters.tab) return false;
    if (filters.tab === 'owe' && filters.group !== 'all' && oweGroupOf(request) !== filters.group) return false;
    const asker = askerOf(request, index.sessions);
    if (filters.agent && request.asker.sessionId !== filters.agent) return false;
    if (filters.cards && !filters.cards.split(',').includes(request.id)) return false;
    if (filters.provider !== 'all' && asker?.provider !== filters.provider) return false;
    if (filters.project !== 'all' && asker?.project?.id !== filters.project) return false;
    if (filters.kind !== 'all' && request.kind !== filters.kind) return false;
    if (filters.where === 'here' && answerRoutes(request).length === 0) return false;
    if (filters.where === 'native' && answerRoutes(request).length > 0) return false;
    return matches(filters.q, requestHeadline(request), request.text, request.context, textOf(request.document), request.answer?.rendered, request.chatAnswer?.text,
      asker ? agentName(asker) : null, asker ? nativeAgentName(asker) : null, asker?.directory, asker?.nativeId, asker?.project?.name, request.asker.sessionId);
  }), [attention.requests, filters.tab, filters.group, filters.agent, filters.cards, filters.provider, filters.project, filters.kind, filters.where, filters.q, filters.focus, practice, index, reveal, privacyRevision]);
  const visibleIncidents = incidents.filter(incident => matches(filters.q,
    isCareerText(incident.title) && !reveal ? t.today.v2.privateQuestions(1) : incident.title,
    incidentText(incident.cause, t.plan.incident)));

  // Matrix, then Coach rank. Dates break ties: oldest owed, latest settled.
  const sorted = useMemo(() => (filters.tab === 'owe'
    ? [...visible].sort((a,b)=>compareRequestMatrix(a,b)||byAsked(a,b))
    : [...visible].sort((x, y) => compareRequestMatrix(x,y)||(toDate(listedAt(y))?.getTime() ?? 0) - (toDate(listedAt(x))?.getTime() ?? 0))), [visible, filters.tab]);
  const stable = useStableOrder(sorted.map(request => request.id), `${filters.tab}|${query}`);
  const byId = attention.byId;
  const ordered = stable.order.map(id => byId.get(id)).filter((request): request is InputRequest => Boolean(request)).sort(compareRequestMatrix);
  const queues = partitionInboxQueues(ordered.filter(request => clarificationOf(request)?.state !== 'clarifying'));
  const queueLabels = queueWords(t.locale === 'fr');

  // Return to the row the full page or the popup was opened from.
  useEffect(() => {
    if (openId) return;
    const target = inboxReturn.focusId;
    if (!target) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-request="${CSS.escape(target)}"] .qrow__title`);
    const scroller = listRef.current?.closest('.inbox');
    if (scroller) scroller.scrollTop = inboxReturn.scrollTop;
    if (!row) return;
    inboxReturn.focusId = null;
    row.scrollIntoView({ block: 'nearest' });
    row.focus({ preventScroll: true });
  }, [openId, attention.requests]);

  // j / k move between rows, f opens the focused one in full; only when nothing else holds the keyboard.
  useEffect(() => {
    let lastG = 0;
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || isTypingTarget(event.target)) return;
      if (document.querySelector('dialog[open]')) return;
      const key = event.key.toLowerCase();
      if (key === 'g') { lastG = Date.now(); return; }
      if (Date.now() - lastG < 900) return;
      const titles = [...(listRef.current?.querySelectorAll<HTMLElement>('.qrow__title') ?? [])];
      if (!titles.length) return;
      const focused = titles.findIndex(title => title === document.activeElement);
      // Beside the open question, J and K start from it even when the keyboard is elsewhere.
      const current = focused >= 0 ? focused : titles.findIndex(title => title.closest('.qrow.is-open'));
      if (key === 'j' || key === 'k') {
        event.preventDefault();
        const next = current < 0 ? 0 : Math.min(titles.length - 1, Math.max(0, current + (key === 'j' ? 1 : -1)));
        titles[next].focus();
        titles[next].scrollIntoView({ block: 'nearest' });
        const moved = titles[next].closest<HTMLElement>('[data-request]')?.dataset.request;
        if (split && moved) navigate(paths.inbox(moved, query), { replace: true });
      } else if (key === 'f' && current >= 0) {
        const id = titles[current].closest<HTMLElement>('[data-request]')?.dataset.request;
        if (id) { event.preventDefault(); inboxReturn.focusId = id; navigate(paths.inbox(id)); }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [split, query]);

  const counts = attention.counts;
  // What the tab counts is what asks for him now: one per decision. Learning and reports have their own folded lines.
  const owed = owedRows(attention.requests).length;
  const agentFilter = filters.agent ? index.sessions.get(filters.agent) ?? null : null;
  const providerLabel = (value: string) => (value === 'claude' || value === 'codex' || value === 'other' ? providerName(value, t) : value);
  const projectLabel = (value: string) => projects.find(([id]) => id === value)?.[1] ?? value;

  // For the assistant's page line: the questions this list shows, in its order, and the filters as displayed. Never a draft answer.
  usePublishPage({
    kind: 'inbox', query, questionId: null,
    list: listScope(filters.tab === 'undelivered' ? visibleIncidents.map(incident => incident.id) : ordered.map(request => request.id),
      filters.tab === 'undelivered' ? visibleIncidents.length : ordered.length, {
      tab: a.tabs[filters.tab],
      group: filters.tab === 'owe' && filters.group !== 'all' && a.group[filters.group],
      search: filters.q.trim(),
      provider: filters.provider !== 'all' && (filters.provider === 'claude' || filters.provider === 'codex' || filters.provider === 'other') && providerName(filters.provider, t),
      project: filters.project !== 'all' && projectLabel(filters.project),
      kind: filters.kind !== 'all' && t.attention.kind[filters.kind],
      where: filters.where !== 'all' && (filters.where === 'here' ? a.whereHere : a.whereNative),
      agent: agentFilter ? agentName(agentFilter) : filters.agent || null,
    }),
  }, t.companion.page.shown(filters.tab === 'undelivered' ? visibleIncidents.length : ordered.length));
  const filtering = filters.q.trim() !== '' || filters.group !== 'all' || filters.provider !== 'all' || filters.project !== 'all' || filters.kind !== 'all' || filters.where !== 'all' || Boolean(filters.agent || filters.cards);

  // Only what is set shows, each removable, so a filtered list never looks complete.
  const chips: { key: string; label: string; aria: string; glyph?: Provider; clear: Partial<InboxFilters> }[] = [];
  if (filters.group !== 'all') chips.push({ key: 'group', label: a.group[filters.group], aria: a.removeFilter(a.group[filters.group]), clear: { group: 'all' } });
  if (filters.cards) chips.push({ key: 'cards', label: t.locale === 'fr' ? 'Cartes de l’équipe' : 'Team cards', aria: a.clearAgent, clear: { cards: '' } });
  if (filters.agent) {
    const label = agentFilter ? agentName(agentFilter) : filters.agent;
    chips.push({ key: 'agent', label, aria: a.clearAgent, glyph: agentFilter?.provider, clear: { agent: '' } });
  }
  if (filters.provider !== 'all') chips.push({ key: 'provider', label: providerLabel(filters.provider), aria: a.removeFilter(providerLabel(filters.provider)), clear: { provider: 'all' } });
  if (filters.project !== 'all') chips.push({ key: 'project', label: projectLabel(filters.project), aria: a.removeFilter(projectLabel(filters.project)), clear: { project: 'all' } });
  if (filters.kind !== 'all') chips.push({ key: 'kind', label: t.attention.kind[filters.kind], aria: a.removeFilter(t.attention.kind[filters.kind]), clear: { kind: 'all' } });
  if (filters.where !== 'all') {
    const label = filters.where === 'here' ? a.whereHere : a.whereNative;
    chips.push({ key: 'where', label, aria: a.removeFilter(label), clear: { where: 'all' } });
  }

  const row = (request: InputRequest) => (
    <InboxRow key={request.id} request={request} asker={askerOf(request, index.sessions)} tails={tails}
      expanded={expanded === request.id} onToggle={() => setExpanded(value => (value === request.id ? null : request.id))}
      split={split} open={openId === request.id} query={query} />
  );

  return (
    <div className="view view--scroll inbox" onScroll={event => { inboxReturn.scrollTop = event.currentTarget.scrollTop; }}>
      <div className="inbox__inner">
        <header className="inbox__head" data-guide-id="inbox-header">
          <h1 className="view__title">{a.title}</h1>
          {/* Your own question goes to whoever you pick in the assistant; it never becomes a card you owe. */}
          {ASSISTANT_PANEL && <button type="button" className="btn btn--secondary btn--sm inbox__ask" data-guide-id="inbox-ask" title={t.questionCard.askTitle} onClick={askNewQuestion}>
            <MessageSquarePlus size={16} aria-hidden="true" />{t.questionCard.ask}
          </button>}
        </header>

        {(attention.down.length > 0 || pollError) && (
          <div className="inbox__sources" role="status">
            {attention.down.map(source => (
              <p key={source.provider} className="presence-source is-down" title={systemText(source.error, t.locale) ?? undefined}>
                <TriangleAlert size={14} aria-hidden="true" />
                {a.sourceDown(t.attention.sourceName[source.provider], f.relativeTime(source.checkedAt, now))}
              </p>
            ))}
            {pollError && <p className="presence-source is-down"><TriangleAlert size={14} aria-hidden="true" />{a.pollFailed(failureText(pollError, t))}</p>}
          </div>
        )}

        <div className="inbox__bar" data-guide-id="inbox-filter-bar">
          <div className="segmented inbox__tabs" data-guide-id="inbox-tabs" role="radiogroup" aria-label={a.tabsLabel}>
            {INBOX_TABS.map(tab => (
              <button key={tab} type="button" role="radio" aria-checked={filters.tab === tab} className="segmented__item" onClick={() => chooseTab(tab)}>
                {a.tabs[tab]}{tab === 'owe' && owed > 0 && <span className="segmented__count" aria-live="polite">{owed}</span>}
                {tab === 'undelivered' && incidents.length > 0 && <span className="segmented__count">{incidents.length}</span>}
              </button>
            ))}
            <DoneTabButton />
            <MailTabButton />
          </div>
          <div className="inbox__tools">
            <InboxSearch value={filters.q} onChange={q => setFilters({ q })} />
            {filters.tab !== 'undelivered' && <InboxFilterButton filters={filters} setFilters={setFilters} projects={projects} />}
          </div>
        </div>

        {(chips.length > 0 || stable.changed) && (
          <div className="inbox__chips">
            {chips.length > 0 && (
              <ul className="chat-chips" aria-label={a.activeFilters}>
                {chips.map(chip => (
                  <li key={chip.key}>
                    <button type="button" className="chat-chip" aria-label={chip.aria} title={chip.aria} onClick={() => setFilters(chip.clear)}>
                      {chip.glyph && <ProviderGlyph provider={chip.glyph} size={12} />}<span>{chip.label}</span><X size={13} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {stable.changed && (
              <button type="button" className="btn btn--ghost btn--sm inbox__reorder" onClick={stable.apply}>
                <ArrowDownUp size={14} aria-hidden="true" />{a.reorder}
              </button>
            )}
          </div>
        )}

        <div ref={listRef}>
          {filters.tab === 'undelivered' && visibleIncidents.length > 0
            ? <UndeliveredQuestions incidents={visibleIncidents} t={t} f={f} now={now} />
            : (filters.tab === 'undelivered' || ordered.length === 0)
            ? <div className="agent-empty"><InboxIcon size={26} aria-hidden="true" />{filters.tab !== 'undelivered' && chipEmpty(filters) ? <ChipEmpty filters={filters} onFocus={focus => setFilters({ focus })} /> : <><h2>{filtering ? a.noMatch : a.empty[filters.tab]}</h2>
              <button type="button" className="btn btn--secondary" onClick={() => filtering ? setFilters({ ...readInboxFilters(''), tab: filters.tab }) : chooseTab(filters.tab === 'owe' ? 'answered' : 'owe')}>{filtering ? a.clearFilters : filters.tab === 'owe' ? a.tabs.answered : a.tabs.owe}</button></>}</div>
            : (practice ? ['practice','clarifying'] as const : [...INBOX_QUEUES,'clarifying'] as const).map(group => {
              // Lot 3: two queues, each in the list's priority order (shared/inbox-queues.ts).
              const items = group === 'clarifying' ? ordered.filter(request => clarificationOf(request)?.state === 'clarifying')
                : group === 'practice' ? ordered.filter(request => clarificationOf(request)?.state !== 'clarifying')
                : queues[group];
              if (!items.length) return null;
                // Keep a group at its first card; practice and native-only cards keep their places.
                const grouped = new Map<string, DecisionRow | null>();
                for (const item of filters.tab === 'owe' ? owedRows(items) : []) {
                  if (item.kind === 'group') item.requests.forEach((request, index) => grouped.set(request.id, index === 0 ? item : null));
                }
                const rows = items.flatMap<DecisionRow>(request => {
                  const group = grouped.get(request.id);
                  return group ? [group] : grouped.has(request.id) ? [] : [{ kind: 'card', request }];
                });
              return <section key={group} className="inbox__group" data-work-group={group} data-queue={group === 'blocking' || group === 'async' ? group : undefined} aria-labelledby={`inbox-matrix-${group}`}>
                <h2 id={`inbox-matrix-${group}`} className="inbox__group-head"><button type="button" aria-expanded={!readGroupFold(practice, group)} onClick={() => { writeGroupFold(practice, group, !readGroupFold(practice, group)); setFoldRevision(foldRevision + 1); }}>{group === 'clarifying' ? 'Agent is clarifying' : group === 'practice' ? words.practice : queueLabels[group]} <span>{items.length}</span></button></h2>
                  <ul className="qrows" hidden={readGroupFold(practice, group)}><PrivateRows items={rows} fields={item => item.kind === 'card' ? [item.request, askerOf(item.request, index.sessions)] : [item.requests]} as="li">{item => item.kind === 'card' ? row(item.request) : <li key={item.key}><CardGroupRow group={item.key} requests={item.requests} query={query} /></li>}</PrivateRows></ul>
              </section>;
            })}
        </div>
      </div>
    </div>
  );
}

/** Every string inside a structured question (context blocks, steps, choices), for search. */
function textOf(value: unknown, out: string[] = []): string | null {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach(item => textOf(item, out));
  else if (value && typeof value === 'object') Object.values(value).forEach(item => textOf(item, out));
  return out.length ? out.join(' ') : null;
}

/** A search icon that opens into a field: on click, on Tab, or with "/" from anywhere. It stays open while it holds text. */
function InboxSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useI18n();
  const a = t.attention.inbox;
  const [focused, setFocused] = useState(false);
  const open = focused || value !== '';
  return (
    <label className={`search inbox__search${open ? ' is-open' : ''}`} title={open ? undefined : `${a.searchLabel} (/)`}>
      <Search size={16} aria-hidden="true" />
      <span className="sr-only">{a.searchLabel}</span>
      <input type="search" data-view-search value={value} placeholder={a.searchPlaceholder}
        onChange={event => onChange(event.target.value)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onKeyDown={event => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          if (value) onChange('');
          else event.currentTarget.blur();
        }} />
    </label>
  );
}

/** Native radio semantics keep filter groups usable without nested popovers. */
function FilterChoices<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  const id = useId();
  return <fieldset className="inbox-filter-choices" aria-label={label}>{options.map(option => <label key={option.value}>
    <input type="radio" name={id} checked={option.value === value} onChange={() => onChange(option.value)} /><span>{option.label}</span>
  </label>)}</fieldset>;
}

/** One button exposes every filter, without a native select. */
function InboxFilterButton({ filters, setFilters, projects }: {
  filters: InboxFilters; setFilters: (patch: Partial<InboxFilters>) => void; projects: [string, string][];
}) {
  const { t } = useI18n();
  const a = t.attention.inbox;
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const active = [filters.provider !== 'all', filters.project !== 'all', filters.kind !== 'all', filters.where !== 'all'].filter(Boolean).length;
  const close = (focus: boolean) => { setAnchor(null); if (focus) button.current?.focus(); };
  // The panel is placed after its first frame; the first select takes focus once it can be seen.
  const open = anchor !== null;
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('input:checked, input')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [open]);
  return (
    <>
      <button ref={button} type="button" className={`btn btn--sm chat-tool inbox__filter${active ? ' is-active' : ''}`} aria-haspopup="dialog" aria-expanded={open}
        aria-label={active ? a.filtersActive(active) : a.filters} title={a.filters}
        onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}
        onKeyDown={event => { if (event.key === 'Escape' && open) { event.preventDefault(); close(false); } }}>
        <ListFilter size={16} aria-hidden="true" /><span className="chat-tool__label">{a.filters}</span>
        {active > 0 && <span className="chat-tool__count" aria-hidden="true">{active}</span>}
      </button>
      {anchor && (
        <Floating anchor={anchor} onClose={close} className="cfilters inbox-filters" role="dialog" label={a.filters} align="end" panelRef={panel}>
          <div className="cfilters__field"><span>{a.provider}</span><FilterChoices label={a.provider} value={filters.provider} onChange={provider => setFilters({ provider })}
            options={[{ value: 'all', label: a.allProviders }, ...(['claude', 'codex', 'gemini', 'other'] as const).map(value => ({ value, label: providerName(value, t) }))]} /></div>
          {projects.length > 0 && <div className="cfilters__field"><span>{a.project}</span><FilterChoices label={a.project} value={filters.project} onChange={project => setFilters({ project })}
            options={[{ value: 'all', label: a.allProjects }, ...projects.map(([value, label]) => ({ value, label }))]} /></div>}
          <div className="cfilters__field"><span>{a.kind}</span><FilterChoices label={a.kind} value={filters.kind} onChange={kind => setFilters({ kind: kind as InboxFilters['kind'] })}
            options={[{ value: 'all', label: a.allKinds }, ...(['question', 'decision', 'permission'] as const).map(value => ({ value, label: t.attention.kind[value] }))]} /></div>
          <div className="cfilters__field"><span>{a.where}</span><FilterChoices label={a.where} value={filters.where} onChange={where => setFilters({ where: where as InboxFilters['where'] })}
            options={[{ value: 'all', label: a.whereAll }, { value: 'here', label: a.whereHere }, { value: 'native', label: a.whereNative }]} /></div>
        </Floating>
      )}
    </>
  );
}

/** The small dot that replaced the coloured bar: which list the row belongs to, at a glance. */
function dotOf(request: InputRequest): string {
  const tab = tabOf(request);
  if (tab === 'owe') return oweGroupOf(request);
  if (tab === 'closed' && isRefused(request)) return 'refused';
  return tab;
}

function InboxRow({ request, asker, tails, expanded, onToggle, split = false, open = false, query = '' }: {
  request: InputRequest;
  asker: AgentSession | null;
  tails: Map<string, string>;
  expanded: boolean;
  onToggle: () => void;
  split?: boolean;
  open?: boolean;
  query?: string;
}) {
  const { t, f } = useI18n();
  const now = useNow();
  const a = t.attention.inbox;
  const tab = tabOf(request);
  const routes = answerRoutes(request);
  const projected = projectInboxQueue(request);
  const { snapshot: work } = useWork();
  const density = densityOf(request);
  const inline = tab === 'owe' && density === 'inline' && routes.length > 0;
  // The agent waits for Owner's view in its own conversation (answerIn chat, 29/10): open it first; the card answer stays secondary.
  const chatFirst = tab === 'owe' && request.answerIn === 'chat';
  const doc = documentOf(request);
  const tail = asker?.directory ? tails.get(asker.directory) : null;
  const { draft } = useDraft(request);
  const attempt = useAnswerAttempt(request.id);
  // A small card says it beside its own check, when the row has its buttons.
  const unconfirmed = attempt?.phase === 'uncertain' && (split || !isSmallRequest(request));
  const drafting = tab === 'owe' && Boolean(draft.text.trim() || draft.choice || draft.step || draft.code.trim());
  const deleted = isDeleted(request);
  const disposition = useDispositionEntries(request);
  const cardDelete = useCardDelete(request);
  const rowRef = useRef<HTMLLIElement>(null);
  // "Things I talked with my manager" (#111, Owner 12/11): a card asked by any main agent, whatever its name.
  const mainAgents = useKnownMainAgents();
  const manager = isMainAgentSession(mainAgents, request.asker.sessionId);
  // An asker the Board no longer lists: its main agent name when it is one, else its provider; never its id (#152 review).
  const mainEntry = manager ? mainAgents?.find(entry => entry.sessionId === request.asker.sessionId || (entry.backing.kind === 'session' && entry.backing.sessionId === request.asker.sessionId)) ?? null : null;

  function full() { inboxReturn.focusId = request.id; navigate(paths.inbox(request.id, query)); }
  function primary() {
    // Beside the list, a row opens in the pane: the list keeps its place and the answer form is there.
    if (split || document.querySelector('.inbox-workspace')) { inboxAutoOpen.id = null; window.dispatchEvent(new CustomEvent(INBOX_OPEN_EVENT, { detail: request.id })); navigate(paths.inbox(request.id, query)); return; }
    if (inline) { onToggle(); return; }
    if (density === 'full') { full(); return; }
    openQuickAnswer(request.id);
  }

  const when = tab === 'owe' ? request.askedAt : listedAt(request);
  const refused = isRefused(request);
  // Owed and not answerable here: the row itself opens where to act, then takes Done.
  const actHere = tab === 'owe' && !deleted && routes.length === 0;
  // A calendar action is acted on from the row whatever its routes; an answer route, when there is one, stays beside it.
  const calendar = tab === 'owe' && !deleted ? calendarActionOf(request) : null;
  const closure = actionClosureOf(request);
  // The usual case (answer here, as a plain question) says nothing; only what differs is written.
  const status = tab === 'deleted'
    ? (request.closed || request.answer ? a.status.deleted : a.status.deletedOpen)
    : tab === 'answered' && request.answer
      ? (request.answer.outcome ? a.status.settled[request.answer.outcome.state] : request.answer.collected ? a.status.collected : request.answer.delivery?.state === 'queued' && request.answer.delivery.code ? a.status.waitsForChat : request.answer.delivery?.code === 'NATIVE_OWNED_ELSEWHERE' ? a.status.inMailbox : request.answer.delivery?.state === 'blocked' ? a.status.deliveryFailed : a.status.saved)
      : tab === 'answered' && (request.chatAnswer || request.conversationAnswer) ? (request.chatAnswer ? a.status.chat : a.status.conversation)
      : tab === 'closed' && request.closed
        ? (closure ? t.attention.act.short[closure === 'verified' ? 'closedVerified' : 'closedDone'] : isInferredClosure(request) ? t.attention.closedInferred : t.attention.closedShort[request.closed.by])
        : routes.length === 0 && !calendar ? a.status.nativeOnly : null;
  // Work or study beside who asked, only when its author declared it.
  const activity = activityOf(request);
  // A permission or a decision request says so; practice and reported have their own section under You owe, a word elsewhere.
  const labels = [
    request.kind !== 'question' ? t.attention.kind[request.kind] : null,
    tab !== 'owe' && doc?.purpose === 'practice' ? t.attention.purpose.practice : null,
    tab !== 'owe' && request.origin === 'reported' ? t.attention.origin.reported : null,
  ].filter((label): label is string => Boolean(label));

  // After Done the row leaves the list: the keyboard moves to the next row, else the previous one, else the tabs.
  function neighbour(): HTMLElement | null {
    const list = rowRef.current?.closest('.inbox');
    const titles = [...(list?.querySelectorAll<HTMLElement>('.qrow__title') ?? [])];
    const own = titles.findIndex(title => rowRef.current?.contains(title));
    return titles[own + 1] ?? titles[own - 1] ?? list?.querySelector<HTMLElement>('.inbox__tabs [aria-checked="true"]') ?? null;
  }
  const where = [privateNameOrNull(asker?.project?.name), privateNameOrNull(tail), asker?.archived ? t.attention.facts.archived : null].filter(Boolean).join(' · ');
  const keys = `↵ ${a.keysOpen} · F ${a.keysFull} · J K ${a.keysMove}`;

  // Read already opens the full view; elsewhere (an open-where-to-act button in its place too) it is the first line of "…".
  const readShown = density === 'full' && !deleted && !(actHere && (calendar || asker));
  const lead: MenuEntry[] = readShown ? [] : [{ kind: 'item', key: 'full', label: a.fullView, icon: <Maximize2 size={14} />, shortcut: 'F', onSelect: full }];

  return (
    <li ref={rowRef} className={`qrow qrow--${tab}${expanded ? ' is-expanded' : ''}${refused ? ' qrow--refused' : ''}${open ? ' is-open' : ''}`} data-request={request.id}
      data-queue={tab === 'owe' ? projected.queue : undefined} data-learning={tab === 'owe' ? projected.learning : undefined} aria-current={open ? 'true' : undefined} {...cardDelete.contextMenuProps}>
      <span className={`qrow__dot qrow__dot--${dotOf(request)}`} aria-hidden="true" />
      <div className="qrow__main">
        <p className="qrow__who" title={where || undefined}>
          {asker
            ? <><ProviderGlyph provider={asker.provider} size={14} /><span className="qrow__agent">{agentName(asker)}</span></>
            : <span className="qrow__agent" title={t.attention.facts.unknownAskerTitle}>{privateName(formatAskerBadge(request, null, mainEntry?.label ?? null, request.asker.role ? t.mainAgents.role[request.asker.role] : null).label || agentLabel(mainEntry?.label ?? null, request.asker.sessionId.startsWith('codex:') ? 'codex' : request.asker.sessionId.startsWith('claude:') ? 'claude' : request.asker.sessionId.startsWith('gemini:') ? 'gemini' : 'other'), 'agent')}</span>}
          {manager && <span className="qrow__activity qrow__activity--manager" title={a.managerHint}>{a.manager}</span>}
          {activity && <span className={`qrow__activity qrow__activity--${activity}`} title={t.attention.activityHint[activity]}>{t.attention.activity[activity]}</span>}
          <span className="qrow__time" title={f.fullDateTime(when)}>{f.shortTime(when, now)}</span>
          {cardDelete.deleteButton}
        </p>
        <button type="button" className="qrow__title" onClick={primary} aria-expanded={inline ? expanded : undefined} title={keys}>
          {requestHeadline(request) || t.attention.card.untitled}
        </button>
        <TicketChip work={ticketOfRequest(work, request.id)} />
        {(labels.length > 0 || chatFirst || status || calendar || drafting || unconfirmed) && (
          <p className="qrow__meta">
            {labels.map((label, i) => <span key={i} className="qrow__label">{label}</span>)}
            {chatFirst && <span className="qrow__status qrow__status--chat">{a.waitsForView}</span>}
            {status && <span className={`qrow__status${routes.length === 0 && tab === 'owe' ? ' is-native' : ''}${refused ? ' is-refused' : ''}${tab === 'deleted' ? ' is-deleted' : ''}`}>{status}</span>}
            {calendar && <CalendarNote request={request} action={calendar} short />}
            {drafting && <span className="qrow__draft">{a.draft}</span>}
            {unconfirmed && <span className="qrow__warn">{a.uncertain}</span>}
          </p>
        )}
      </div>
      {!split && <div className="qrow__actions">
        {calendar && <CalendarOpenButton request={request} action={calendar} />}
        {chatFirst && !deleted && <ConversationButton request={request} asker={asker} primary />}
        {deleted
          ? <RequestDisposition request={request} variant="row" />
          : tab === 'owe' && isSmallRequest(request)
            ? <SmallCardButtons request={request} />
          : calendar && routes.length === 0
            ? null
            : actHere && asker
              ? <AskerOpenButton asker={asker} />
              : inline
                ? <button type="button" className="btn btn--secondary btn--sm" aria-expanded={expanded} onClick={onToggle}>
                  {a.answer}<ChevronDown size={14} className={expanded ? 'is-flipped' : undefined} aria-hidden="true" />
                </button>
                : density === 'full'
                  ? <Link to={paths.inbox(request.id)} className="btn btn--secondary btn--sm" onClick={() => { inboxReturn.focusId = request.id; }}>{a.read}</Link>
                  : <button type="button" className="btn btn--secondary btn--sm" onClick={() => openQuickAnswer(request.id)}>
                    {tab === 'owe' && routes.length > 0 ? a.answer : a.view}
                  </button>}
        {tab === 'owe' && !deleted && !chatFirst && routes.length > 0 && <ConversationButton request={request} asker={asker} iconOnly />}
        {(actHere || calendar) && <DoneButton request={request} focusAfter={neighbour} />}
        <QuestionRowMenu request={request} asker={asker} lead={lead} tail={deleted ? [] : disposition.entries} />
        {disposition.dialog}
      </div>}
      {inline && expanded && !split && (
        <div className="qrow__inline">
          <AnswerForm request={request} asker={asker} variant="inline" autoFocus hideRecommendations={hidesRecommendation(request)} />
        </div>
      )}
      {cardDelete.menuElement}
    </li>
  );
}

/* ───────────── Full page ───────────── */

function InboxDetail({ id, query }: { id: string; query: string }) {
  const { t } = useI18n();
  const { byId } = useAttention();
  const polling = useRequestPolling(id);
  const request = byId.get(id) ?? null;
  const hash = useHash();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isTypingTarget(event.target) || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      inboxReturn.focusId = id; inboxReturn.keepList = true;
      navigate(paths.inbox(null, inboxReturn.query));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [id]);
  const back = (
    <Link to={paths.inbox(null, inboxReturn.query)} className="btn btn--ghost btn--sm qpage__back" onClick={() => { inboxReturn.focusId = id; inboxReturn.keepList = true; }}>
      <ArrowLeft size={15} aria-hidden="true" />{t.attention.nav}
    </Link>
  );
  if (!request) {
    return (
      <div className="view view--scroll qpage">
        <div className="qpage__inner">
          {back}
          {polling.loading
            ? <div className="qpage__loading" aria-busy="true"><span className="skeleton" style={{ width: '60%', height: 22 }} /><span className="skeleton" style={{ width: '90%', height: 14, marginTop: 14 }} /></div>
            : <div className="agent-empty"><h2>{t.attention.quick.missing}</h2><p>{polling.error ? failureText(polling.error, t) : t.attention.quick.missingText}</p></div>}
        </div>
      </div>
    );
  }
  const target = inboxReader(request, query, hash);
  return <InboxCard key={request.id} request={request} onAnswered={() => {}} />;
}

/** The Inbox header, the same on every tab: title, one quiet line, the controls slot, then every tab in one order. */
function InboxHeader({ current, title, line, extra = null, controls, onTab }: { current: InboxListTab | 'new' | 'done' | 'mail'; title: string; line: ReactNode; extra?: ReactNode; controls?: ReactNode; onTab: (tab: InboxListTab) => void }) {
  const { t } = useI18n(), a = t.attention.inbox;
  const { counts } = useAttention(), incidents = useDeliveryIncidents(), profile = useProfile();
  const owed = counts.owe + counts.practice + counts.reported;
  return <header className="inbox-toolbar inbox-shell">
    <div className="inbox-toolbar__title"><h1>{title}</h1><span>{line}{extra}
      {/* #463: the standard of every card, one quiet permanent line; it opens section 3 of the profile document. */}
      <span className="inbox-toolbar__standard"> · <Link to={`${profile.data?.profile?.path ?? profilePath()}#s-inbox-manager`}>{t.locale === 'fr' ? 'Chaque carte = l’étude d’un employé à son manager' : 'Each card = a brief from a team member to the manager'}</Link></span></span></div>
    <div className="inbox-toolbar__controls">{controls}</div>
    <nav className="inbox-toolbar__tabs" aria-label={a.tabsLabel}>
      {INBOX_TABS.map(tab => <Fragment key={tab}><button type="button" className="inbox-tab" aria-current={current === tab ? 'page' : undefined} onClick={() => onTab(tab)}>
        {a.tabs[tab]}{tab === 'owe' && owed > 0 && <span className="segmented__count inbox-tab__count">{owed}</span>}
        {tab === 'undelivered' && incidents.length > 0 && <span className="segmented__count inbox-tab__count">{incidents.length}</span>}
      </button>{tab === 'owe' && <><NouveauTabButton current={current === 'new'} /><DoneTabButton variant="tab" current={current === 'done'} /></>}</Fragment>)}
      <MailTabButton variant="tab" current={current === 'mail'} />
    </nav>
  </header>;
}

/*
 * Lot 3 (was #398). The chips are one partition (shared/inbox-queues.ts): « Blocking » or « Decide & Learn ». An empty
 * chip names itself and links the queues that hold his owed cards, with their counts. A search or a filter still says
 * « No question matches ».
 */
function chipEmpty(filters: InboxFilters): boolean {
  const narrowed = filters.group === 'practice' || filters.focus !== 'all';
  const filtered = Boolean(filters.q.trim() || filters.agent || filters.cards || filters.provider !== 'all' || filters.project !== 'all' || filters.kind !== 'all' || filters.where !== 'all'
    || filters.group !== 'all' && filters.group !== 'practice');
  return filters.tab === 'owe' && narrowed && !filtered;
}

function ChipEmpty({ filters, onFocus }: { filters: InboxFilters; onFocus: (focus: InboxFilters['focus']) => void }) {
  const { t } = useI18n(), a = t.attention.inbox, fr = t.locale === 'fr', labels = queueWords(fr);
  const { requests } = useAttention();
  const practice = filters.group === 'practice';
  const current = focusQueue(filters.focus);
  const owed = requests.filter(request => tabOf(request) === 'owe' && (!practice || !coursePractice(request)) && clarificationOf(request)?.state !== 'clarifying');
  const split = partitionInboxQueues(owed);
  const elsewhere = INBOX_QUEUES.filter(queue => practice || queue !== current).map(queue => ({ queue, count: split[queue].length })).filter(item => item.count > 0);
  const title = practice ? a.chipEmpty.practice : current === 'blocking' ? (fr ? 'Rien de bloquant' : 'Nothing blocking') : (fr ? 'Rien à décider ni à apprendre' : 'Nothing to decide or learn');
  const label = (queue: InboxQueue, count: number) => `${labels[queue]} · ${count} →`;
  return <>
    <h2>{title}</h2>
    {elsewhere.length > 0 && <p className="inbox-chip-elsewhere">{elsewhere.map(item => practice
      ? <Link key={item.queue} to={paths.inbox(null, writeInboxFilters({ ...filters, group: 'all', focus: item.queue }))} data-elsewhere={item.queue}>{label(item.queue, item.count)}</Link>
      : <button key={item.queue} type="button" className="btn btn--ghost" data-elsewhere={item.queue} title={labels[item.queue]} onClick={() => onFocus(item.queue)}>{label(item.queue, item.count)}</button>)}</p>}
  </>;
}

/** The header line: the cards this chip shows; when a chip narrows « You owe », also the tab's own count. */
function OweLine({ filters, shown }: { filters: InboxFilters; shown: number }) {
  const { t } = useI18n();
  const { counts } = useAttention();
  const owed = counts.owe + counts.practice + counts.reported;
  const narrowed = filters.tab === 'owe' && (filters.group === 'practice' || filters.focus !== 'all') && owed !== shown;
  return <>{t.attention.page.questions(shown)}{narrowed ? ` · ${t.attention.inbox.inYouOwe(owed)}` : ''}</>;
}

function InboxFocus({ practice, focus, onFocus }: { practice: boolean; focus: InboxFilters['focus']; onFocus: (focus: InboxFilters['focus']) => void }) {
  const { t } = useI18n(), fr = t.locale === 'fr', words = inboxWords(fr), labels = queueWords(fr);
  // The same row as the filters, so the card below starts at the same height in Practice (one layout, 15 Nov).
  if (practice) return <div className="inbox-focus" role="group" aria-label="Work filters"><Link to={paths.inbox()}>{t.attention.inbox.title}</Link></div>;
  // Lot 3: « All », then the two queues, then Practice. An older chip in the URL (`blocks`, `decisions`, `learning`)
  // lights the queue it now belongs to.
  const pressed = focusQueue(focus) ?? 'all';
  return <div className="inbox-focus" role="group" aria-label="Work filters">{(['all', ...INBOX_QUEUES] as const).map(value =>
    <button key={value} type="button" data-queue={value} aria-pressed={pressed === value} onClick={() => onFocus(value)}>{labels[value]}</button>)}
    <Link to={paths.inbox(null, '?group=practice')}>{words.practice}</Link></div>;
}
