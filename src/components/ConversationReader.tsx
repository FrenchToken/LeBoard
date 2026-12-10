import { agentDisplayText } from '../../shared/agents-team';
import { PrivateGuard, usePrivacy } from '../lib/privacy';
import { privateName } from '../lib/privateName';
import { createContext, memo, useCallback, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { ChevronDown, ChevronRight, History, Info, ListChecks, LoaderCircle, RotateCcw, Square, TriangleAlert, Wrench, type LucideIcon } from 'lucide-react';
import type { Provider, TranscriptMessage } from '../../shared/contracts';
import { ThreadSourceLink } from './ThreadSourceLink';
import { failureText, useI18n, type Messages } from '../i18n';
import { usePrivateText } from '../lib/privacy';
import { isStaleHistory, type SessionHistory } from '../lib/history';
import { segmentKey, segmentOf, segmentStart } from '../lib/roleHistory';
import { speakerName } from '../lib/sessions';
import { toDate } from '../lib/format';
import { ProviderGlyph } from './Glyphs';
import { Markdown } from './Markdown';
import { messageOfHash } from '../lib/messageAnchor';
import { inNextFrame, setPixels } from '../lib/frameResize';
import { CopyButton } from './Copy';
import { ThreadMessage, ToolBadge, toolStateOf, useThreadAuthor } from './chat/Thread';
import { foldSummary, projectHistoryWork } from '../lib/chatWhileWorking';
import { useToolCalls, visibleRows, type Folded } from '../lib/toolCalls';
import { ToolFold } from './chat/ToolFold';

/*
 * The reading surface of one native conversation. People's words and the
 * agent's replies read as a discussion; runtime activity (tasks, tools,
 * system events) folds into compact runs that open on demand. Older pages
 * load at the top without moving what is being read, and new messages never
 * pull a reader away from where they are.
 *
 * Only the rows near the view are in the page: the others are one spacer above
 * and one below, sized from each row's measured height (an estimate until it has
 * been seen). A chat of any length costs the same to scroll.
 */

type ActivityType = NonNullable<TranscriptMessage['activity']>['type'];
interface Activity { type: ActivityType; title: string; taskId?: string; status?: string }

type Item =
  | { kind: 'message'; key: string; first: string; last: string; message: TranscriptMessage }
  | { kind: 'activity'; key: string; first: string; last: string; events: TranscriptMessage[]; work?:{startedAt:string|null;finishedAt:string|null} };
/** #471: the rows the « Tool calls » setting shows. A folded row holds the rows it hides, in order. */
type Row = Item | (Folded<Item> & { first: string; last: string });

function rowsFor(items: Item[], mode: Parameters<typeof visibleRows>[1]): Row[] {
  return visibleRows(items, mode).map(row => row.kind === 'folded' ? { ...row, first: row.rows[0].first, last: row.rows[row.rows.length - 1].last } : row);
}
/** Whether a row shows, or folds, this record. */
const holds = (row: Row, id: string): boolean => row.kind === 'message' ? row.message.id === id : row.kind === 'activity' ? row.events.some(event => event.id === id) : row.rows.some(inner => holds(inner, id));

const NEAR_BOTTOM_PX = 80;
/** At the very bottom: nothing is left to jump to. */
const AT_BOTTOM_PX = 2;
/** Rendered beyond the view, on each side. The window moves when the view comes within `WINDOW_MARGIN_PX` of its edge. */
const OVERSCAN_PX = 800;
const WINDOW_MARGIN_PX = 240;
const WINDOW_SLACK_ROWS = 8;
/** The height of a row not seen yet. Measured rows replace it, and the position being read does not move. */
const ROW_ESTIMATE_PX = 140;

const LONG_CHARS = 2400;
const LONG_LINES = 40;
/** A collapsed message renders only its opening, enough to fill the clamp. */
const PREVIEW_CHARS = 4000;
const PREVIEW_LINES = 60;

const ACTIVITY_ICON: Record<ActivityType, LucideIcon> = { task: ListChecks, tool: Wrench, system: Info };
const ACTIVITY_ORDER: ActivityType[] = ['task', 'tool', 'system'];

const isActivity = (message: TranscriptMessage) => message.activity !== undefined || message.role === 'system';

function activityOf(message: TranscriptMessage, untitled: string): Activity {
  if (message.activity) return { ...message.activity, title: agentDisplayText(message.activity.title, untitled) };
  const line = message.text.split('\n').find(part => part.trim())?.trim() ?? '';
  return { type: 'system', title: line.length > 120 ? `${line.slice(0, 117)}…` : line || untitled };
}

/**
 * Two reads of the same record. A poll re-reads the latest page, so its
 * messages arrive as new objects even when nothing changed; rows compare what
 * they display instead, and re-render only when that differs.
 */
function sameRecord(a: TranscriptMessage, b: TranscriptMessage): boolean {
  if (a === b) return true;
  if (a.id !== b.id || a.role !== b.role || a.text !== b.text || a.createdAt !== b.createdAt || a.contentTruncated !== b.contentTruncated || a.chatTurnId !== b.chatTurnId) return false;
  const x = a.activity;
  const y = b.activity;
  return x === y || (x !== undefined && y !== undefined && x.type === y.type && x.title === y.title && x.taskId === y.taskId && x.status === y.status);
}

/**
 * `runKeys` maps each activity record to the key of the run that held it in
 * the previous build. An older page can end with activity that joins the
 * oldest run held: the merged run keeps that run's key, so the row (open or
 * not) and a window start frozen on it survive; only `first` moves back.
 */
function buildItems(messages: TranscriptMessage[], runKeys: Map<string, string>): Item[] {
  const items = groupItems(messages);
  const used = new Set<string>();
  const next = new Map<string, string>();
  for (const item of items) {
    if (item.kind !== 'activity') continue;
    const kept = item.events.map(event => runKeys.get(event.id)).find(key => key !== undefined && !used.has(key));
    if (kept) item.key = kept;
    used.add(item.key);
    for (const event of item.events) next.set(event.id, item.key);
  }
  runKeys.clear();
  next.forEach((key, id) => runKeys.set(id, key));
  return items;
}

function groupItems(messages: TranscriptMessage[]): Item[] {
  const items: Item[] = [];
  for (const row of projectHistoryWork(messages)) {
    if('kind' in row&&row.kind==='work'){
      items.push({kind:'activity',key:`run:${row.events[0].id}`,first:row.events[0].id,last:row.events.at(-1)!.id,events:row.events,work:{startedAt:row.startedAt,finishedAt:row.finishedAt}});
      continue;
    }
    const message=row as TranscriptMessage;
    const previous = items[items.length - 1];
    if (isActivity(message)) {
      // A run never spans two native conversations (a role's history read across them).
      if (previous?.kind === 'activity' && !message.activity?.compaction && !previous.events[0].activity?.compaction && !message.activity?.peer && !previous.events[0].activity?.peer && segmentKey(previous.events[previous.events.length - 1]) === segmentKey(message)) {
        previous.events.push(message);
        previous.last = message.id;
      } else {
        items.push({ kind: 'activity', key: `run:${message.id}`, first: message.id, last: message.id, events: [message] });
      }
    } else {
      items.push({ kind: 'message', key: message.id, first: message.id, last: message.id, message });
    }
  }
  return items;
}

const firstOf = (item: Row): TranscriptMessage => (item.kind === 'message' ? item.message : item.kind === 'activity' ? item.events[0] : firstOf(item.rows[0]));
const lastOf = (item: Row): TranscriptMessage => (item.kind === 'message' ? item.message : item.kind === 'activity' ? item.events[item.events.length - 1] : lastOf(item.rows[item.rows.length - 1]));
const firstDate = (item: Row) => firstOf(item).createdAt;

/** Where one native conversation begins in a history read across several: the host says it in its own words. */
export type SegmentBoundary = (start: NonNullable<ReturnType<typeof segmentStart>>) => ReactNode;

type Tone = 'done' | 'danger' | 'active' | 'neutral';
/** Statuses are native strings shown as written; only their colour is inferred. */
function statusTone(status: string): Tone {
  const value = status.toLowerCase();
  if (/(fail|error|cancel|abort|kill|denied|reject|timed? ?out)/.test(value)) return 'danger';
  if (/(incomplete|unsuccess|\bnot\b)/.test(value)) return 'neutral';
  if (/(complete|done|success|succeed|finish|pass|\bok\b)/.test(value)) return 'done';
  if (/(run|progress|start|pending|queue|wait|active)/.test(value)) return 'active';
  return 'neutral';
}

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export function ConversationReader({ history, provider, follow = 0, segmentBoundary, hideFrom = null, hideTo = null, children }: {
  history: SessionHistory;
  provider: Provider;
  /** Bumped after the person sends: the view returns to the bottom and follows the reply. */
  follow?: number;
  /** Shown above the first item of each native conversation, when messages carry their `segment`. */
  segmentBoundary?: SegmentBoundary;
  /** Rows from this time on are shown live by the host: one copy of each message, never two. */
  hideFrom?: string | null;
  /** With `hideFrom`: rows after this time stay. */
  hideTo?: string | null;
  /** Read receipts and refresh errors, shown after the last message. */
  children?: ReactNode;
}) {
  const { t, f } = useI18n();
  const r = t.reader;
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const sentinelRef = useRef<HTMLSpanElement>(null);
  const runKeys = useRef(new Map<string, string>());
  const messages = useMemo(() => {
    if (!hideFrom) return history.messages;
    const from = Date.parse(hideFrom), to = hideTo ? Date.parse(hideTo) : Infinity;
    return history.messages.filter(message => !message.createdAt || Date.parse(message.createdAt) < from || Date.parse(message.createdAt) > to);
  }, [history.messages, hideFrom, hideTo]);
  const built = useMemo(() => buildItems(messages, runKeys.current), [messages]);
  const [toolCalls] = useToolCalls();
  const items = useMemo(() => rowsFor(built, toolCalls), [built, toolCalls]);

  const rows = useReaderWindow(scrollRef, listRef, items, messages);
  const { first, last, above, below, following, away, unseen, jumpToLatest, preparePin, anchorNewMessage } = rows;
  const [focused, setFocused] = useState<string | null>(null);
  /** A folded row that holds a message an address points at: it opens. */
  const [revealed, setRevealed] = useState<string | null>(null);
  const visible = items.slice(first, last + 1);
  const anchoredTurn = useRef<string | null>(null);
  const revealTurn = rows.revealTurn;
  useEffect(() => {
    const show = () => {
      const id = /^#turn-([0-9a-f-]{36})$/i.exec(window.location.hash)?.[1];
      if (!id || anchoredTurn.current === id) return;
      if (revealTurn(id)) { anchoredTurn.current = id; return; }
      const known = history.messages.some(message => message.chatTurnId === id);
      if (!known && history.loadedAt !== null && history.hasMore && !history.older.loading && !history.older.error) history.loadOlder();
    };
    show();
    // A live or queued turn can arrive after the history. Keep its hash pending until its node is present.
    const observer = new MutationObserver(show);
    const host = listRef.current?.closest('.convo');
    if (host) observer.observe(host, { childList: true, subtree: true });
    window.addEventListener('hashchange', show);
    return () => { observer.disconnect(); window.removeEventListener('hashchange', show); };
  }, [history.messages, history.loadedAt, history.hasMore, history.older.loading, history.older.error, history.loadOlder, revealTurn]);
  // `#message-<id>`: a message clicked in a list elsewhere (an Agents tile, a pinned card). Scroll to it once and mark it.
  const anchoredMessage = useRef<string | null>(null), olderTries = useRef(0);
  const revealMessage = rows.revealMessage, revealRef = useRef(revealMessage);
  revealRef.current = revealMessage;
  // Rows near the message are measured after the first scroll and change height: hold the message in place for a
  // moment, until the person scrolls or types.
  const holdMessage = useCallback((id: string) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const end = performance.now() + 1500;
    let frame = 0;
    const stop = () => { cancelAnimationFrame(frame); for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) scroller.removeEventListener(type, stop); };
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) scroller.addEventListener(type, stop, { passive: true });
    const tick = () => { if (performance.now() > end) { stop(); return; } revealRef.current(id); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
  }, []);
  useEffect(() => {
    const show = () => {
      const id = messageOfHash(window.location.hash);
      if (!id || anchoredMessage.current === id) return;
      const key = revealMessage(id);
      if (key) { anchoredMessage.current = id; setFocused(key); if (key.startsWith('folded:')) setRevealed(key); holdMessage(id); return; }
      const known = history.messages.some(message => message.id === id);
      if (!known && history.loadedAt !== null && history.hasMore && !history.older.loading && !history.older.error && olderTries.current < 6) { olderTries.current += 1; history.loadOlder(); }
    };
    show();
    const observer = new MutationObserver(show);
    const host = listRef.current?.closest('.convo');
    if (host) observer.observe(host, { childList: true, subtree: true });
    window.addEventListener('hashchange', show);
    return () => { observer.disconnect(); window.removeEventListener('hashchange', show); };
  }, [history.messages, history.loadedAt, history.hasMore, history.older.loading, history.older.error, history.loadOlder, revealMessage, holdMessage]);
  const { restart: restartHistory } = history;
  const restart = useCallback(() => { preparePin(); restartHistory(); }, [preparePin, restartHistory]);

  const followed = useRef(follow);
  useEffect(() => {
    if (follow === followed.current) return;
    followed.current = follow;
    anchorNewMessage();
  }, [follow, anchorNewMessage]);

  // Stitching newer messages to the held ones failed: apply them only when the reader is at the bottom.
  const { pending, applyPending } = history;
  useEffect(() => {
    if (pending && following.current) applyPending();
  }, [pending, applyPending, following]);

  const { loadOlder } = history;
  const earlier = useCallback(() => { loadOlder(); }, [loadOlder]);

  const memory = useRef(new Map<string, boolean>());

  const canAuto = !history.older.loading && !history.older.error && !history.older.emptyStretch && history.hasMore;
  useAutoEarlier(scrollRef, sentinelRef, canAuto, earlier, items.length);

  // Each item's day, formatted once per list rather than on every render.
  const days = useMemo(() => items.map(item => dayOf(item, f)), [items, f]);
  let lastDay = first > 0 ? days[first - 1] : '';
  const empty = !history.messages.length && !history.hasMore;

  // The follow control floats just above the composer, so that showing it never changes the height of what you read.
  return (
    <div className="reader-frame">
      <div className="convo__scroll reader" ref={node => { scrollRef.current = scrollerOf(node); }}>
        <section className="reader__inner" aria-label={r.log} onClickCapture={rows.onDisclosure}>
          <HistoryEdge history={history} onEarlier={earlier} onRestart={restart} sentinelRef={sentinelRef} hasMessages={history.messages.length > 0} />
          {empty ? (
            <div className="intro"><p className="intro__title">{t.sessions.noMessages}</p><p className="intro__text">{t.sessions.noMessagesText}</p></div>
          ) : (
            <RowMemory.Provider value={memory.current}>
              <ol className="transcript" ref={listRef}>
                {above > 0 && <li className="transcript__spacer" aria-hidden="true" style={{ height: above }} />}
                {visible.map((item, index) => {
                  const day = days[first + index];
                  const separator = day && day !== lastDay ? day : null;
                  if (day) lastDay = day;
                  const at = first + index;
                  const begins = segmentBoundary ? segmentStart(at > 0 ? lastOf(items[at - 1]) : null, firstOf(item)) : null;
                  return (
                    <li key={item.key} className={`transcript__item${focused === item.key ? ' is-focus' : ''}`} data-row={item.key} data-first={item.first} data-last={item.last}>
                      {separator && <p className="transcript__day"><span>{separator}</span></p>}
                      {begins && segmentBoundary?.(begins)}
                      <ReaderRow row={item} provider={provider} reveal={revealed === item.key} />
                    </li>
                  );
                })}
                {below > 0 && <li className="transcript__spacer" aria-hidden="true" style={{ height: below }} />}
              </ol>
            </RowMemory.Provider>
          )}
          {isStaleHistory(history.error) && <StaleNotice onRestart={restart} />}
          {children}
          <div data-chat-tail aria-hidden="true" />
        </section>
      </div>
      <FollowPill
        unseen={unseen} away={away} pending={history.pending}
        onJump={jumpToLatest}
        onShowPending={() => { preparePin(); applyPending(); }}
      />
    </div>
  );
}

/**
 * The element that scrolls this thread: the message list itself, so the header and the composer stay where they are
 * (#471). Only the map's watch sheet scrolls as a whole, header included.
 * Before #471 a reader inside the Agents page but outside a thread shell scrolled the whole page (`.agents-page`), with
 * `.agents-page .reader { overflow: visible }` in agents-team.css: the page grew with the conversation.
 */
function scrollerOf(node: HTMLDivElement | null): HTMLDivElement | null {
  if (!node) return null;
  return node.closest<HTMLDivElement>('.map-watch-sheet') ?? node;
}

function dayOf(item: Row, f: ReturnType<typeof useI18n>['f']) {
  const at = firstDate(item);
  return toDate(at) ? f.longDate(at) : '';
}

/* ───────────── Scrolling ───────────── */

/** Where each row starts, in the list, from what is known of each height. */
interface RowLayout { offsets: Float64Array; keys: string[]; index: Map<string, number>; gap: number }

function layoutOf(items: Row[], heights: Map<string, number>, gap: number): RowLayout {
  const offsets = new Float64Array(items.length + 1);
  const keys: string[] = new Array(items.length);
  const index = new Map<string, number>();
  items.forEach((item, at) => {
    keys[at] = item.key;
    index.set(item.key, at);
    offsets[at + 1] = offsets[at] + (heights.get(item.key) ?? ROW_ESTIMATE_PX) + gap;
  });
  return { offsets, keys, index, gap };
}

/** The first row whose end is past `y`. */
function rowAt(layout: RowLayout, y: number) {
  let low = 0;
  let high = layout.keys.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (layout.offsets[middle + 1] > y) high = middle; else low = middle + 1;
  }
  return low;
}

/**
 * The rows in the page, the spacers around them and the reader's place.
 *
 * Following: the view stays at the bottom while the reply grows. Any move up is yours and stops it, however small and
 * however near the bottom; so does opening something in the thread, so that what you opened stays under your pointer.
 * Back at the bottom, or "Jump to the latest", and it follows again.
 *
 * Not following: a height that changes above the view moves the scroll by the same amount, computed from the row model
 * and not from a position read earlier, so a scroll in progress is never pulled back.
 */
function useReaderWindow(scrollRef: RefObject<HTMLDivElement | null>, listRef: RefObject<HTMLOListElement | null>, items: Row[], messages: TranscriptMessage[]) {
  const following = useRef(true);
  const lastTop = useRef(0);
  const lastId = useRef<string | null>(null);
  const started = useRef(false);
  const pin = useRef(false);
  const frame = useRef(0);
  const [away, setAway] = useState(false);
  const jumping = useRef(false);
  const jumpTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const messageAnchor=useRef<HTMLElement|null>(null);
  const [unseen, setUnseen] = useState(0);
  const heights = useRef(new Map<string, number>());
  const [version, setVersion] = useState(0);
  /** The list's `gap` in app.css: one number, so that scrolling reads no style. */
  const gap = useRef(4);
  const layout = useMemo(() => layoutOf(items, heights.current, gap.current), [items, version]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Named by key: a page of older rows above leaves it in place. `null`: to the end, the newest included. */
  const [range, setRange] = useState<{ first: string; last: string | null } | null>(null);
  const count = items.length;

  const fromEnd = () => {
    const tall = (typeof window === 'undefined' ? 900 : window.innerHeight) + OVERSCAN_PX;
    let at = Math.max(0, count - 1);
    while (at > 0 && layout.offsets[count] - layout.offsets[at] < tall) at -= 1;
    return at;
  };
  const first = range ? layout.index.get(range.first) ?? fromEnd() : fromEnd();
  const last = range?.last ? layout.index.get(range.last) ?? count - 1 : count - 1;
  const above = first > 0 ? Math.max(0, layout.offsets[first] - layout.gap) : 0;
  const below = last < count - 1 ? Math.max(0, layout.offsets[count] - layout.offsets[last + 1] - layout.gap) : 0;

  const listTop = useCallback(() => {
    const scroller = scrollRef.current;
    const list = listRef.current;
    return scroller && list ? list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop : 0;
  }, [scrollRef, listRef]);

  /** Moves the window when the view comes near its edge, or at once when the view is outside it. */
  const place = useRef<() => void>(() => undefined);
  place.current = () => {
    const scroller = scrollRef.current;
    if (!scroller || !count) return;
    const top = scroller.scrollTop - listTop();
    const bottom = top + scroller.clientHeight;
    const nextFirst = rowAt(layout, top - OVERSCAN_PX);
    const nextLast = rowAt(layout, bottom + OVERSCAN_PX);
    const nearTop = first > 0 && top - layout.offsets[first] < WINDOW_MARGIN_PX;
    const nearEnd = last < count - 1 && layout.offsets[last + 1] - bottom < WINDOW_MARGIN_PX;
    // A reply after a reply at the bottom: the rows that left the view leave the page too.
    const tooMany = first < nextFirst - WINDOW_SLACK_ROWS || last > nextLast + WINDOW_SLACK_ROWS;
    if (!nearTop && !nearEnd && !tooMany) return;
    const firstKey = layout.keys[nextFirst];
    const lastKey = nextLast >= count - 1 ? null : layout.keys[nextLast];
    if (range?.first !== firstKey || (range?.last ?? null) !== lastKey) setRange({ first: firstKey, last: lastKey });
  };

  const say = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    setAway(!following.current && !jumping.current && distance > AT_BOTTOM_PX);
    if (following.current) setUnseen(0);
  }, [scrollRef]);

  const measure = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const top = scroller.scrollTop;
    const distance = scroller.scrollHeight - top - scroller.clientHeight;
    const movedDown = top >= lastTop.current;
    const movedUp=top<lastTop.current-0.5;
    lastTop.current = top;
    // A shrinking page moves the scroll up too: at the very bottom, nothing has moved away from the reply.
    if(movedUp){following.current=false;messageAnchor.current=null;}
    else if (movedDown && distance <= AT_BOTTOM_PX) { if (jumping.current) { jumping.current = false; if (jumpTimer.current) { clearTimeout(jumpTimer.current); jumpTimer.current = null; } } following.current = true; }
    say();
    place.current();
  }, [scrollRef, say]);

  const positionMessageAnchor=useCallback(()=>{
    const scroller=scrollRef.current,anchor=messageAnchor.current;
    if(!scroller||!anchor||!anchor.isConnected)return false;
    const inner=scroller.firstElementChild as HTMLElement|null;
    const tail=scroller.querySelector<HTMLElement>('[data-chat-tail]');
    if(!inner||!tail)return false;
    const after=inner.getBoundingClientRect().bottom-anchor.getBoundingClientRect().top-tail.offsetHeight;
    setPixels(tail,'height',Math.max(0,scroller.clientHeight-24-after));
    if(after>=scroller.clientHeight-24){messageAnchor.current=null;return false;}
    scroller.scrollTop+=anchor.getBoundingClientRect().top-scroller.getBoundingClientRect().top-24;
    lastTop.current=scroller.scrollTop;
    return true;
  },[scrollRef]);

  const anchorNewMessage=useCallback(()=>{
    following.current=true;
    requestAnimationFrame(()=>{
      const nodes=scrollRef.current?.querySelectorAll<HTMLElement>('[data-user-request]');
      messageAnchor.current=nodes?.length?nodes[nodes.length-1]:null;
      positionMessageAnchor();say();
    });
  },[scrollRef,positionMessageAnchor,say]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onScroll = () => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(measure);
    };
    // Said at the gesture, not after: a reply landing in the same frame must not pull the view back down.
    const release = () => {
      if (jumpTimer.current) { clearTimeout(jumpTimer.current); jumpTimer.current = null; }
      if (jumping.current) {
        jumping.current = false;
        scroller.scrollTo({ top: scroller.scrollTop, behavior: 'instant' });
      }
      following.current = false;
      messageAnchor.current = null;
      say();
    };
    const finishJump = () => {
      if (jumpTimer.current) { clearTimeout(jumpTimer.current); jumpTimer.current = null; }
      if (!jumping.current) return;
      jumping.current = false;
      following.current = true;
      scroller.scrollTop = scroller.scrollHeight;
      lastTop.current = scroller.scrollTop;
      say();
      place.current();
    };
    const onWheel = (event: WheelEvent) => { if (jumping.current || event.deltaY < 0) release(); };
    const onKey = (event: KeyboardEvent) => { if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) release(); };
    // The target is the scroller itself only on its scrollbar.
    const onPointer = (event: PointerEvent) => { if (event.target === scroller) release(); };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    scroller.addEventListener('scrollend', finishJump);
    scroller.addEventListener('wheel', onWheel, { passive: true });
    scroller.addEventListener('touchmove', release, { passive: true });
    scroller.addEventListener('keydown', onKey);
    scroller.addEventListener('pointerdown', onPointer);
    // The reply, a question, a queue: whatever makes the page taller while it follows.
    const inner = scroller.firstElementChild;
    // #320: on the next frame, never inside the callback. The spacer under the reply is inside `inner`: sizing it in
    // the callback resized the observed element in the same frame ("ResizeObserver loop completed", 17 Nov).
    const follow = inNextFrame(() => {
      if (following.current && started.current&&!positionMessageAnchor()) {scroller.scrollTop = scroller.scrollHeight;lastTop.current=scroller.scrollTop;}
      say();
    });
    const grown = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(follow.schedule);
    if (inner) grown?.observe(inner);
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      scroller.removeEventListener('scrollend', finishJump);
      scroller.removeEventListener('wheel', onWheel);
      scroller.removeEventListener('touchmove', release);
      scroller.removeEventListener('keydown', onKey);
      scroller.removeEventListener('pointerdown', onPointer);
      grown?.disconnect();
      follow.cancel();
      cancelAnimationFrame(frame.current);
      if (jumpTimer.current) { clearTimeout(jumpTimer.current); jumpTimer.current = null; }
    };
  }, [scrollRef, measure, say,positionMessageAnchor]);

  /** Opening or closing something in the thread: what you opened stays where it is. */
  const onDisclosure = useCallback((event: MouseEvent<HTMLElement>) => {
    if ((event.target as Element).closest('[aria-expanded]')) {following.current = false;messageAnchor.current=null;}
  }, []);

  /** Reads each row in the page. A new height asks for a new layout, in the same frame. */
  const readRows = useCallback(() => {
    const list = listRef.current;
    if (!list) return false;
    let changed = false;
    for (const row of list.children) {
      const key = (row as HTMLElement).dataset.row;
      if (!key) continue;
      const height = row.getBoundingClientRect().height;
      if (Math.abs((heights.current.get(key) ?? -1) - height) > 0.5) { heights.current.set(key, height); changed = true; }
    }
    return changed;
  }, [listRef]);

  // A row that changes height later: a long message opened, a tool row opened, a font that arrived.
  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { if (readRows()) setVersion(value => value + 1); });
    for (const row of list.children) if ((row as HTMLElement).dataset.row) observer.observe(row);
    return () => observer.disconnect();
  }, [listRef, readRows, first, last, items]);

  const previous = useRef<{ layout: RowLayout; top: number } | null>(null);
  // After every change of the rows: measure, then keep what is being read in place.
  useLayoutEffect(() => {
    if (readRows()) { setVersion(value => value + 1); return; }
    const scroller = scrollRef.current;
    if (!scroller) return;
    const top = listTop();
    const before = previous.current;
    previous.current = { layout, top };
    if (!count) return;
    if (!started.current || pin.current || following.current) { if(!positionMessageAnchor()){scroller.scrollTop = scroller.scrollHeight;lastTop.current=scroller.scrollTop;} if (started.current && !pin.current) return; started.current = true; pin.current = false; following.current = true; measure(); return; }
    if (!before || (before.layout === layout && before.top === top)) return;
    const reading = rowAt(before.layout, scroller.scrollTop - before.top);
    const now = layout.index.get(before.layout.keys[reading]);
    if (now === undefined) return;
    const delta = (top - before.top) + (layout.offsets[now] - before.layout.offsets[reading]);
    if (Math.abs(delta) >= 0.5) scroller.scrollTop += delta;
  });

  useLayoutEffect(() => {
    if (!messages.length) return;
    const newest = messages[messages.length - 1].id;
    const previousNewest = lastId.current;
    lastId.current = newest;
    if (newest === previousNewest || previousNewest === null || following.current) return;
    const from = messages.findIndex(message => message.id === previousNewest);
    const fresh = from === -1 ? 0 : messages.slice(from + 1).filter(message => !isActivity(message)).length;
    if (fresh) setUnseen(value => value + fresh);
  }, [messages]);

  // Rows arrive or leave: the window follows, without waiting for a scroll.
  useEffect(() => { place.current(); }, [layout]);

  const jumpToLatest = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    messageAnchor.current=null;
    const tail=scroller.querySelector<HTMLElement>('[data-chat-tail]');if(tail)tail.style.height='0px';
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    // A long way: at once. Passing through every row would only render them.
    const near = distance < scroller.clientHeight * 2;
    const smooth = near && distance > AT_BOTTOM_PX && !prefersReducedMotion();
    if (jumpTimer.current) { clearTimeout(jumpTimer.current); jumpTimer.current = null; }
    jumping.current = smooth;
    following.current = !smooth;
    if (!near) setRange(null);
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth ? 'smooth' : 'instant' });
    if (smooth) jumpTimer.current = setTimeout(() => { jumpTimer.current = null; if (!jumping.current) return; jumping.current = false; following.current = true; scroller.scrollTop = scroller.scrollHeight; lastTop.current = scroller.scrollTop; say(); place.current(); }, 900);
    setAway(false);
    setUnseen(0);
  }, [scrollRef, say]);

  const revealTurn = useCallback((id: string) => {
    const scroller = scrollRef.current;
    if (!scroller) return false;
    const at = items.findIndex(item => item.kind === 'message' && item.message.chatTurnId === id);
    following.current = false; started.current = true; messageAnchor.current = null;
    if (at >= 0 && (at < first || at > last)) {
      setRange({ first: items[Math.max(0, at - 4)].key, last: items[Math.min(items.length - 1, at + 4)].key });
      return false;
    }
    const node = scroller.closest('.convo')?.querySelector<HTMLElement>(`[id="turn-${id}"]`);
    if (!node) return false;
    if (scroller.contains(node)) scroller.scrollTop += node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 24;
    lastTop.current = scroller.scrollTop;
    say();
    return true;
  }, [scrollRef, items, first, last, say]);

  /** Scroll to the row that holds a message. Returns that row's key once it is on screen. */
  const revealMessage = useCallback((id: string): string | null => {
    const scroller = scrollRef.current;
    if (!scroller) return null;
    const at = items.findIndex(item => holds(item, id));
    if (at < 0) return null;
    following.current = false; started.current = true; messageAnchor.current = null;
    if (at < first || at > last) {
      setRange({ first: items[Math.max(0, at - 4)].key, last: items[Math.min(items.length - 1, at + 4)].key });
      return null;
    }
    const node = scroller.querySelector<HTMLElement>(`[data-row="${CSS.escape(items[at].key)}"]`);
    if (!node) return null;
    scroller.scrollTop += node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 24;
    lastTop.current = scroller.scrollTop;
    say();
    return items[at].key;
  }, [scrollRef, items, first, last, say]);

  /** The next change lands at the bottom, whatever the current position. */
  const preparePin = useCallback(() => { pin.current = true; following.current = true; setRange(null); setUnseen(0); }, []);

  return { first, last, above, below, following, away, unseen, jumpToLatest, preparePin, onDisclosure,anchorNewMessage, revealTurn, revealMessage };
}

/**
 * Reaching the top loads earlier messages, only after the reader has scrolled
 * up themself: a short conversation never fetches on its own, and an empty
 * stretch waits for an explicit click.
 */
function useAutoEarlier(scrollRef: RefObject<HTMLDivElement | null>, sentinelRef: RefObject<HTMLSpanElement | null>, enabled: boolean, earlier: () => void, revision: number) {
  const scrolledUp = useRef(false);
  const lastTop = useRef<number | null>(null);
  const reach = useEffectEvent(earlier);

  // Pinning to the bottom and anchoring after a prepend move down, so an upward move is the reader's
  // (trimming far above can also move up, but only while the reader is at the bottom, far from the sentinel).
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    lastTop.current = scroller.scrollTop;
    const onScroll = () => {
      const top = scroller.scrollTop;
      if (lastTop.current !== null && top < lastTop.current - 2) scrolledUp.current = true;
      lastTop.current = top;
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [scrollRef]);

  useEffect(() => {
    const scroller = scrollRef.current;
    const sentinel = sentinelRef.current;
    if (!enabled || !scroller || !sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting) || !scrolledUp.current) return;
      if (scroller.scrollHeight <= scroller.clientHeight) return;
      scrolledUp.current = false;
      reach();
    }, { root: scroller, rootMargin: '240px 0px 0px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [scrollRef, sentinelRef, enabled, revision]);
}

/* ───────────── History edge ───────────── */

function StaleNotice({ onRestart }: { onRestart: () => void }) {
  const { t } = useI18n();
  const e = t.reader.edge;
  return (
    <div className="reader__notice reader__notice--warn" role="alert">
      <TriangleAlert size={14} aria-hidden="true" />
      <span><strong>{e.staleTitle}</strong> {e.staleText}</span>
      <button type="button" className="btn btn--ghost btn--sm" onClick={onRestart}><RotateCcw size={13} aria-hidden="true" />{e.restart}</button>
    </div>
  );
}

function HistoryEdge({ history, onEarlier, onRestart, sentinelRef, hasMessages }: {
  history: SessionHistory;
  onEarlier: () => void;
  onRestart: () => void;
  sentinelRef: RefObject<HTMLSpanElement | null>;
  hasMessages: boolean;
}) {
  const { t } = useI18n();
  const e = t.reader.edge;
  const { older, limitation } = history;
  const stale = isStaleHistory(older.error);
  const more = history.hasMore;
  const limit = limitation === 'large-record' || (limitation === 'bridge-window' && !history.hasMore) ? e.limitation[limitation] : null;

  return (
    <div className="reader__edge">
      <span ref={sentinelRef} className="reader__sentinel" aria-hidden="true" />
      {stale ? <StaleNotice onRestart={onRestart} /> : older.error ? (
        <div className="reader__notice reader__notice--warn" role="alert">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>{e.olderFailed(failureText(older.error, t))}</span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onEarlier}>{t.common.retry}</button>
        </div>
      ) : null}
      {more && !stale && (
        older.loading ? (
          <p className="reader__loading" role="status">
            <LoaderCircle size={14} className="spin" aria-hidden="true" />{older.all ? t.reader.full.loading(older.read) : e.loadingOlder}
            {older.all && <button type="button" className="btn btn--ghost btn--sm" title={t.reader.full.stopTitle} onClick={history.stopOlder}>{t.reader.full.stop}</button>}
          </p>
        ) : !older.error && (
          <div className="reader__more">
            {!history.hasMore && history.paged && !limitation && <p className="reader__hint">{e.fullLoaded}</p>}
            {older.emptyStretch && <p className="reader__hint">{e.emptyStretch}</p>}
            <button type="button" className="btn btn--secondary btn--sm" onClick={onEarlier}>
              <History size={14} aria-hidden="true" />{older.emptyStretch ? e.continueBack : e.loadOlder}
            </button>
          </div>
        )
      )}
      {!more && hasMessages && history.paged && !limit && <p className="reader__start">{e.start}</p>}
      {limit && <p className="reader__notice"><Info size={14} aria-hidden="true" /><span>{limit}</span></p>}
      {!history.paged && history.truncated && <p className="transcript__notice">{t.sessions.truncated}</p>}
    </div>
  );
}

/**
 * The whole conversation, asked for from where the person reads (beside the
 * read time, under the last message). Pages are read one after another into
 * memory; the reader keeps showing what it showed, and scrolling up reveals
 * them as usual. Stop keeps what was read, and the next request continues.
 * Nothing when the source is not paged or a cursor can no longer be followed.
 */
export function FullHistory({ history }: { history: SessionHistory }) {
  const { t } = useI18n();
  const x = t.reader.full;
  const { older } = history;
  if (!history.paged || isStaleHistory(older.error)) return null;
  if (older.all) {
    return (
      <>
        <span aria-hidden="true">·</span>
        <span role="status" className="inline-icon"><LoaderCircle size={12} className="spin" aria-hidden="true" />{x.loading(older.read)}</span>
        <button type="button" className="btn btn--ghost btn--sm transcript__reread" title={x.stopTitle} onClick={history.stopOlder}>
          <Square size={11} aria-hidden="true" />{x.stop}
        </button>
      </>
    );
  }
  if (history.hasMore) {
    return (
      <>
        <span aria-hidden="true">·</span>
        {older.error && <span role="alert">{x.failed(failureText(older.error, t))}</span>}
        <button type="button" className="btn btn--ghost btn--sm transcript__reread" title={x.hint}
          disabled={older.loading || history.pending} onClick={history.loadAll}>
          <History size={12} aria-hidden="true" />{older.read > 0 || older.error ? x.resume : x.load}
        </button>
      </>
    );
  }
  // Said once the source has nothing older, and only after a full read was asked for here.
  if (older.read === 0) return null;
  return (
    <>
      <span aria-hidden="true">·</span>
      <span role="status" title={x.doneTitle}>{history.limitation ? x.limited : x.done}</span>
    </>
  );
}

/* ───────────── Follow pill ───────────── */

function FollowPill({ unseen, away, pending, onJump, onShowPending }: {
  unseen: number; away: boolean; pending: boolean; onJump: () => void; onShowPending: () => void;
}) {
  const { t } = useI18n();
  const w = t.reader.follow;
  const label = pending ? w.showPending : unseen > 0 ? w.newMessages(unseen) : away ? w.latest : null;
  return (
    <div className={`reader__follow${label ? ' is-shown' : ''}`} aria-live="polite">
      {label && (
        <button type="button" className={`reader__pill${pending || unseen > 0 ? ' reader__pill--fresh' : ''}`}
          title={pending ? w.pending : undefined} onClick={pending ? onShowPending : onJump}>
          <ChevronDown size={14} aria-hidden="true" />{label}
        </button>
      )}
    </div>
  );
}

/* ───────────── Discussion ───────────── */

/** What you opened in a row outlives the row leaving the page: the rows near the view come and go as you scroll. */
export const RowMemory = createContext<Map<string, boolean> | null>(null);

function useRemembered(key: string) {
  const memory = useContext(RowMemory);
  const [value, setValue] = useState(() => memory?.get(key) ?? false);
  const set = useCallback((next: boolean | ((current: boolean) => boolean)) => {
    setValue(current => {
      const resolved = typeof next === 'function' ? next(current) : next;
      if (resolved) memory?.set(key, true); else memory?.delete(key);
      return resolved;
    });
  }, [key, memory]);
  return [value, set] as const;
}

function previewOf(text: string) {
  let end = Math.min(text.length, PREVIEW_CHARS);
  let lines = 0;
  for (let i = 0; i < end; i += 1) {
    if (text.charCodeAt(i) === 10 && (lines += 1) >= PREVIEW_LINES) { end = i; break; }
  }
  return text.slice(0, end);
}

/** One row of the reader: a message, a run of work, or work folded by the « Tool calls » setting (#471). */
function ReaderRow({ row, provider, reveal = false }: { row: Row; provider: Provider; reveal?: boolean }) {
  if (row.kind === 'message') return <Message message={row.message} provider={segmentOf(row.message)?.provider ?? provider} />;
  if (row.kind === 'activity') return <ActivityRun events={row.events} work={row.work} />;
  return <FoldedRows row={row} provider={provider} reveal={reveal} />;
}

function FoldedRows({ row, provider, reveal }: { row: Extract<Row, { kind: 'folded' }>; provider: Provider; reveal: boolean }) {
  const [open, setOpen] = useRemembered(row.key);
  useEffect(() => { if (reveal) setOpen(true); }, [reveal, setOpen]);
  return <ToolFold tools={row.tools} messages={row.messages} other={row.other} state={row.state} open={open} onToggle={() => setOpen(value => !value)}>
    {row.rows.map(inner => <div key={inner.key} className="tool-fold__row" data-folded-row={inner.key}><ReaderRow row={inner} provider={provider} /></div>)}
  </ToolFold>;
}

/**
 * Your messages read as a bubble on the right, with their time and copy below
 * (shown on hover or focus; always on touch). The agent's read as plain text
 * under its name. The name stays first in reading order for assistive technology.
 */
const Message = memo(function Message({ message, provider }: { message: TranscriptMessage; provider: Provider }) {
  const { t, f } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const lineCount = useMemo(() => message.text.split('\n').length, [message.text]);
  const long = message.text.length > LONG_CHARS || lineCount > LONG_LINES;
  const [expanded, setExpanded] = useRemembered(`message:${message.id}`);
  const clamped = long && !expanded;
  const who = message.role === 'user' ? t.sessions.you : speakerName(provider, t);

  function toggle() {
    setExpanded(value => !value);
    // Collapsing a long message must not leave the reader somewhere below it.
    if (expanded) requestAnimationFrame(() => ref.current?.scrollIntoView({ block: 'nearest' }));
  }

  const mine = message.role === 'user';
  const author = useThreadAuthor();
  const body = <>
    {message.replyTo && <p className="msg__to" data-reply-to={message.replyTo}>{t.reader.replyTo(message.replyTo)}</p>}
    <div className={`msg__body${clamped ? ' is-clamped' : ''}`}>
      <Markdown text={clamped ? previewOf(message.text) : message.text} className="md--reading md--chat" />
    </div>
    {long && (
      <button type="button" className="btn btn--ghost btn--sm msg__toggle" aria-expanded={expanded} onClick={toggle}>
        <ChevronRight size={13} className="msg__chevron" aria-hidden="true" />
        {expanded ? t.reader.long.collapse : <>{t.reader.long.showAll}<span className="muted tnum">{t.reader.long.lines(lineCount)}</span></>}
      </button>
    )}
    {message.contentTruncated && <p className="msg__cut"><TriangleAlert size={13} aria-hidden="true" />{t.reader.long.cut}</p>}
    <ThreadSourceLink note={message.fromNote} />
  </>;
  return (
    <PrivateGuard fields={[message]}><div ref={ref} className="tmsg-host">
      <ThreadMessage mine={mine} role={message.role} id={message.chatTurnId ? `turn-${message.chatTurnId}` : undefined} at={message.createdAt}
        author={mine ? null : author ?? { name: who, face: <ProviderGlyph provider={provider} size={13} /> }}
        actions={<CopyButton value={message.text} label={t.reader.copyMessage} />}>{body}</ThreadMessage>
    </div></PrivateGuard>
  );
}, (before, after) => before.provider === after.provider && sameRecord(before.message, after.message));

/* ───────────── Native activity ───────────── */

function summarize(activities: Activity[], t: Messages) {
  const counts = new Map<ActivityType, number>();
  for (const activity of activities) counts.set(activity.type, (counts.get(activity.type) ?? 0) + 1);
  return ACTIVITY_ORDER.filter(type => counts.has(type)).map(type => t.reader.activity.count[type](counts.get(type) ?? 0)).join(' · ');
}

/** Also used by a live native turn, so its steps read exactly as they will in the history. */
export const ActivityRun = memo(function ActivityRun({ events,work }: { events: TranscriptMessage[];work?:{startedAt:string|null;finishedAt:string|null} }) {
  usePrivacy();
  const { t, f } = useI18n();
  const a = t.reader.activity;
  const [open, setOpen] = useRemembered(`run:${events[0].id}`);
  const listId = useId();
  const activities = useMemo(() => events.map(event => activityOf(event, a.untitled)), [events, a.untitled]);

  if (events.length === 1&&!work) {
    return <div className="ract-run ract-run--single"><ActivityRow event={events[0]} activity={activities[0]} badge /></div>;
  }

  const latest = activities[activities.length - 1];
  const withStatus = [...activities].reverse().find(activity => activity.status);
  const types = ACTIVITY_ORDER.filter(type => activities.some(activity => activity.type === type));
  const summary = work?foldSummary({startedAt:work.startedAt??'',finishedAt:work.finishedAt,activity:events.map((event,i)=>({id:event.id,kind:activities[i].type==='tool'?'tool':'status',title:activities[i].title,detail:event.text,status:'completed'}))}):summarize(activities, t);
  const firstAt = events[0].createdAt;
  const lastAt = events[events.length - 1].createdAt;

  return (
    <div className={`ract-run${open ? ' is-open' : ''}`}>
      <button type="button" className="ract-run__head" aria-expanded={open} aria-controls={listId} aria-label={a.runLabel(privateName(summary))} onClick={() => setOpen(value => !value)}>
        <ChevronRight size={13} className="ract__chevron" aria-hidden="true" />
        {!work&&<span className="ract-run__icons" aria-hidden="true">
          {types.map(type => { const Icon = ACTIVITY_ICON[type]; return <Icon key={type} size={13} />; })}
        </span>}
        <span className="ract-run__summary">{privateName(summary)}</span>
        <ToolBadge state={toolStateOf(activities.map(activity => activity.status), Boolean(work && !work.finishedAt))} />
        {!open && !work&&<span className="ract__title ract-run__latest" title={privateName(latest.title)}>{privateName(latest.title)}</span>}
        {!open && !work&&withStatus?.status && <StatusChip status={withStatus.status} />}
        {lastAt && !work&&(
          <time className="ract__time" dateTime={lastAt} title={firstAt && firstAt !== lastAt ? `${f.fullDateTime(firstAt)} – ${f.fullDateTime(lastAt)}` : f.fullDateTime(lastAt)}>
            {f.clockTime(lastAt)}
          </time>
        )}
      </button>
      {open && (
        <ul className="ract-run__list" id={listId}>
          {events.map((event, index) => <li key={event.id}><ActivityRow event={event} activity={activities[index]} /></li>)}
        </ul>
      )}
    </div>
  );
}, (before, after) => before.work?.startedAt===after.work?.startedAt&&before.work?.finishedAt===after.work?.finishedAt&&before.events.length === after.events.length && before.events.every((event, index) => sameRecord(event, after.events[index])));

function ActivityRow({ event, activity, badge = false }: { event: TranscriptMessage; activity: Activity; badge?: boolean }) {
  const { t, f } = useI18n();
  const a = t.reader.activity;
  const [open, setOpen] = useRemembered(`row:${event.id}`);
  const panelId = useId();
  const Icon = ACTIVITY_ICON[activity.type];
  // Details can retell the whole chat (a compaction summary): masked like any global text until his reveal.
  const { masked } = usePrivateText([event.text]);
  const details = masked ? '' : event.text.trim();

  return (
    <div className={`ract ract--${activity.type}${open ? ' is-open' : ''}`}>
      <button type="button" className="ract__head" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(value => !value)}>
        <ChevronRight size={13} className="ract__chevron" aria-hidden="true" />
        <Icon size={13} className="ract__icon" aria-hidden="true" />
        <span className="ract__type">{a.type[activity.type]}</span>
        <span className="ract__title" title={privateName(activity.title)}>{privateName(activity.title)}</span>
        {activity.status && <StatusChip status={activity.status} />}
        {badge && activity.type === 'tool' ? <ToolBadge state={toolStateOf([activity.status])} /> : null}
        {event.createdAt && <time className="ract__time" dateTime={event.createdAt} title={f.fullDateTime(event.createdAt)}>{f.clockTime(event.createdAt)}</time>}
      </button>
      {open && (
        <div className="ract__panel" id={panelId}>
          {(activity.taskId || activity.status) && (
            <dl className="ract__facts">
              {activity.taskId && (
                <div><dt>{a.taskId}</dt><dd><CopyButton value={activity.taskId} label={a.copyTaskId} /></dd></div>
              )}
              {activity.status && (
                <div><dt title={a.statusHint}>{a.status}</dt><dd><code className="mono">{activity.status}</code></dd></div>
              )}
            </dl>
          )}
          {details ? (
            <div className="ract__details">
              <div className="ract__details-bar"><span>{a.details}</span><CopyButton value={event.text} label={a.copyDetails} /></div>
              <pre><code>{event.text}</code></pre>
            </div>
          ) : <p className="muted">{masked ? t.privacy.content : a.noDetails}</p>}
          {event.contentTruncated && <p className="msg__cut"><TriangleAlert size={13} aria-hidden="true" />{t.reader.long.cut}</p>}
        </div>
      )}
    </div>
  );
}

function StatusChip({ status }: { status: string }) {
  const { t } = useI18n();
  return <span className={`ract__status ract__status--${statusTone(status)}`} title={t.reader.activity.statusHint}>{status}</span>;
}
