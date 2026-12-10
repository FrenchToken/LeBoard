import { PrivateRows } from '../components/PrivateRows';
import { PrivateGuard, usePrivateDisplay } from '../lib/privacy';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { privateName } from '../lib/privateName';
import {
  ArrowLeft, ArrowRight, Bookmark, Check, CircleSlash, Clock, ExternalLink, Eye, Folder, GitMerge, GitPullRequest, LoaderCircle, NotebookPen, Pause, RefreshCw, TriangleAlert,
} from 'lucide-react';
import type { AgentSession } from '../../shared/contracts';
import type { WorkBriefEdition, WorkBriefReceipt, WorkBriefSnapshot, WorkGithub, WorkSession, WorkText, WorkTopic, WorkTopicTerm } from '../../shared/work-brief';
import { api, isAbort, toFailure, type ApiFailure } from '../api';
import { Link, Redirect, notifyLocation, paths, type WorkBriefPanel } from '../router';
import { OutputVote } from '../components/OutputVote';
import { failureText, useI18n } from '../i18n';
import { systemText } from '../i18n/system';
import { useNow } from '../lib/hooks';
import { basename } from '../lib/format';
import { requestId } from '../lib/uuid';
import { isUnknownOutcome, safeUrl } from '../lib/briefing';
import { sessionByNativeId } from '../lib/native';
import { readRosterFilters, writeRosterFilters } from '../lib/roster';
import {
  backfillDate, byLastMessage, earlierWorkEdition, gapCount, githubWord, hasRecall, hasText, isEditionRunning, liveSessionFor, orderedTopics, parisDay,
  readCounts, resumeTarget, useWorkBrief, useWorkCatchUp, workEditionFor, workText,
  additionHref, dayBefore, useWorkNotes,
} from '../lib/workBrief';
import { useWorkspace } from '../state/workspace';
import { usePublishPage } from '../lib/pageContext';
import { CopyButton } from '../components/Copy';
import { IssueGlyph, ProviderGlyph, StateDot } from '../components/Glyphs';
import { PresenceBadge } from '../components/AgentStatus';
import { SessionNativeActions, SessionNativeNotes } from '../components/SessionNativeActions';

/*
 * The work recall: what yesterday's conversations actually produced, where
 * to pick up, and with which exact conversation. Two clocks never mix: what
 * the edition says about that day is dated; what an agent is doing now comes
 * only from the workspace resolver, and is labelled "Now". Today's activity
 * is a separate, dated view, never the recall. Coverage and gaps sit one link
 * away, at the end, never relabelled as read.
 *
 * Two kinds of "read" never mix either: the collector's (how much of a
 * conversation the reader took in, dashed chips) and yours (what you marked
 * read, solid marks), kept per edition date by the server.
 */

const ARCHIVE_SHOWN = 10;
const STAGES = ['collecting', 'reading', 'synthesizing'] as const;
const CODE = /^[A-Z][A-Z0-9_]+$/;

type ReadState = WorkSession['readState'];
type ActivitySession = WorkSession & { latestText: string };
const readStateOf = (session: WorkSession): ReadState =>
  session.readState === 'read' || session.readState === 'failed' ? session.readState : 'partial';

/** Opens a disclosure before the browser jumps to it. */
function openDetails(id: string) {
  const target = document.getElementById(id);
  if (target instanceof HTMLDetailsElement) target.open = true;
}

/** Lands on a topic of the page shown, as a link would, and keeps the address in step. */
function jumpToTopic(topicId: string) {
  const id = `topic-${topicId}`;
  const target = document.getElementById(id);
  if (!target) return;
  const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
  target.focus({ preventScroll: true });
  window.history.replaceState(null, '', `#${encodeURIComponent(id)}`);
  // An explicit selection, like following a link: the page line reads the new topic now.
  notifyLocation();
}

/**
 * A click on a link, button or disclosure inside a card is an intentional
 * interaction: it records "viewed". Scrolling past a card never does, and the
 * read controls record their own explicit state instead.
 */
function onIntent(handler: () => void) {
  return (event: MouseEvent) => {
    const control = event.target instanceof Element ? event.target.closest('a, button, summary') : null;
    if (control && !control.closest('[data-reading-control]')) handler();
  };
}

/* ───────────── Enabled setting: confirmed by the server, then re-read ───────────── */

type PrefError = { kind: 'unknown' } | { kind: 'refused'; failure: ApiFailure };
interface Pref { value: boolean | null; pending: boolean; error: PrefError | null; change: (enabled: boolean) => void }

function useEnabled(snapshot: WorkBriefSnapshot | null, loadedAt: number | null, reload: () => void): Pref {
  const [override, setOverride] = useState<{ value: boolean; at: number } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<PrefError | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const change = useCallback((enabled: boolean) => {
    setPending(true);
    setError(null);
    api.workBriefPreferences({ enabled }).then(result => {
      if (!alive.current) return;
      setOverride({ value: result.enabled, at: Date.now() });
      setPending(false);
      reload();
    }, failure => {
      if (!alive.current) return;
      const known = toFailure(failure);
      setError(isUnknownOutcome(known) ? { kind: 'unknown' } : { kind: 'refused', failure: known });
      setPending(false);
      // Whatever happened, the setting shown comes from a fresh read.
      reload();
    });
  }, [reload]);
  const value = override && (loadedAt === null || override.at > loadedAt) ? override.value : snapshot?.enabled ?? null;
  return { value, pending, error, change };
}

/* ───────────── Your reading: explicit, per edition date, confirmed by the server ───────────── */

interface Mark { topicId: string; readAt: string | null; viewedAt: string | null }
interface ReadAttempt { key: string; date: string; topicId: string; read: boolean; state: 'sending' | 'unknown' | 'refused'; failure: ApiFailure | null }

interface Reading {
  /** The edition date whose markers this page holds; null when none apply (no edition, or a fallback shown under another date). */
  date: string | null;
  /** Null when markers do not apply to the edition being rendered. */
  mark: (edition: WorkBriefEdition, topicId: string) => Mark | null;
  attempt: (topicId: string) => ReadAttempt | undefined;
  setRead: (topicId: string, read: boolean) => void;
  retry: (attempt: ReadAttempt) => void;
  dismiss: (attempt: ReadAttempt) => void;
  viewed: (edition: WorkBriefEdition, topicId: string) => void;
}

const ReadingContext = createContext<Reading | null>(null);

function useReadingMarks(): Reading {
  const value = useContext(ReadingContext);
  if (!value) throw new Error('useReadingMarks must be used inside the work recall view.');
  return value;
}

/** The later of two instants; `viewedAt` only moves forward, whichever reply arrives last. */
function later(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/** One intentional view, stamped when it was made, not when it is delivered. */
interface ViewIntent { key: string; on: string; topicId: string; viewedAt: string }

/** Real clicks only, so this is a safety bound: past it the oldest waiting view goes, never the latest. */
const VIEW_QUEUE_MAX = 50;

function useReading(snapshot: WorkBriefSnapshot | null, day: string | null, loadedAt: number | null, reload: () => void): Reading {
  /*
   * Two fields, two sources, never mixed: `readAt` only from an explicit read
   * toggle (or a snapshot read after it), `viewedAt` from any reply, the later
   * one kept. A view-only reply may have been produced before a read toggle,
   * so its `readAt` is never applied.
   */
  const [readOverrides, setReadOverrides] = useState<Record<string, { readAt: string | null; at: number }>>({});
  const [viewedOverrides, setViewedOverrides] = useState<Record<string, string>>({});
  const [attempts, setAttempts] = useState<Record<string, ReadAttempt>>({});
  // Views go out one at a time, in the order they were made: the server moves the bookmark on each.
  const views = useRef<{ busy: boolean; queue: ViewIntent[]; current: string | null }>({ busy: false, queue: [], current: null });
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // The snapshot's markers belong to the edition of the requested date, and to it only.
  const date = snapshot && day && snapshot.edition?.date === day ? day : null;
  const base = useMemo(() => new Map((snapshot?.reading ?? []).map(mark => [mark.topicId, mark])), [snapshot]);

  const applyViewed = useCallback((key: string, viewedAt: string | null) => {
    if (!viewedAt) return;
    setViewedOverrides(previous => {
      const next = later(previous[key], viewedAt);
      return next === previous[key] ? previous : { ...previous, [key]: next as string };
    });
  }, []);

  const post = useCallback((on: string, topicId: string, read: boolean) => {
    const key = `${on}:${topicId}`;
    setAttempts(previous => ({ ...previous, [key]: { key, date: on, topicId, read, state: 'sending', failure: null } }));
    api.workBriefReading({ date: on, topicId, read }).then(mark => {
      if (!alive.current) return;
      setAttempts(previous => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
      setReadOverrides(previous => ({ ...previous, [key]: { readAt: mark.readAt, at: Date.now() } }));
      applyViewed(key, mark.viewedAt);
      reload();
    }, error => {
      if (!alive.current || isAbort(error)) return;
      const failure = toFailure(error);
      setAttempts(previous => ({ ...previous, [key]: { key, date: on, topicId, read, state: isUnknownOutcome(failure) ? 'unknown' : 'refused', failure } }));
    });
  }, [applyViewed, reload]);

  /*
   * Every intentional view is sent, including a return to a topic opened
   * earlier (A → B → A ends on A). Each carries the time it was made; the
   * server keeps the newest for the bookmark, so neither this queue's order
   * nor an older page's queue finishing late can move it back. Requests still
   * go one at a time, in order. Only a repeat of the view already waiting or
   * in flight is dropped, since it could not move the bookmark.
   *
   * Delivery outlives the page: leaving for an agent's conversation while A
   * is in flight still sends B. Only React updates and the re-read, once the
   * queue is empty, depend on the page still being there.
   */
  const sendViewed = useCallback((on: string, topicId: string) => {
    const state = views.current;
    const key = `${on}:${topicId}`;
    const last = state.queue.length ? state.queue[state.queue.length - 1].key : state.current;
    if (state.busy && last === key) return;
    state.queue.push({ key, on, topicId, viewedAt: new Date().toISOString() });
    if (state.queue.length > VIEW_QUEUE_MAX) state.queue.splice(0, state.queue.length - VIEW_QUEUE_MAX);
    if (state.busy) return;
    state.busy = true;
    const drain = () => {
      const next = state.queue.shift();
      if (!next) {
        state.busy = false;
        state.current = null;
        if (alive.current) reload();
        return;
      }
      state.current = next.key;
      api.workBriefReading({ date: next.on, topicId: next.topicId, viewed: true, viewedAt: next.viewedAt })
        .then(mark => { if (alive.current) applyViewed(next.key, mark.viewedAt); }, () => { /* Quiet: the next intentional view is sent again. */ })
        .finally(drain);
    };
    drain();
  }, [applyViewed, reload]);

  return useMemo<Reading>(() => ({
    date,
    mark: (edition, topicId) => {
      if (!date || edition.date !== date) return null;
      const key = `${date}:${topicId}`;
      const stored = base.get(topicId);
      const toggled = readOverrides[key];
      // A confirmed toggle holds until a snapshot read after it arrives.
      const readAt = toggled && (loadedAt === null || toggled.at > loadedAt) ? toggled.readAt : stored?.readAt ?? null;
      return { topicId, readAt, viewedAt: later(stored?.viewedAt, viewedOverrides[key]) };
    },
    attempt: topicId => (date ? attempts[`${date}:${topicId}`] : undefined),
    setRead: (topicId, read) => { if (date) post(date, topicId, read); },
    retry: attempt => post(attempt.date, attempt.topicId, attempt.read),
    dismiss: attempt => {
      setAttempts(previous => {
        const next = { ...previous };
        delete next[attempt.key];
        return next;
      });
      reload();
    },
    viewed: (edition, topicId) => { if (date && edition.date === date) sendViewed(date, topicId); },
  }), [date, readOverrides, viewedOverrides, loadedAt, base, attempts, post, sendViewed, reload]);
}

/** A link to a topic or to the coverage lands on it once the edition is loaded. */
function useHashLanding(ready: boolean, view: string) {
  useEffect(() => {
    if (!ready || !window.location.hash) return;
    let id: string;
    try { id = decodeURIComponent(window.location.hash.slice(1)); } catch { return; }
    const target = document.getElementById(id);
    if (!target) return;
    if (target instanceof HTMLDetailsElement) target.open = true;
    target.scrollIntoView({ block: 'start' });
    if (target.tabIndex === -1) target.focus({ preventScroll: true });
  }, [ready, view]);
}

/** A stable server code, translated when known and always inspectable; any other text as the server wrote it. */
function Diagnostic({ text }: { text: string }) {
  const { t } = useI18n();
  const w = t.workBrief;
  const known = Object.hasOwn(w.codes, text) ? w.codes[text] : null;
  if (known) return <>{known} <code className="wdiag">{text}</code></>;
  if (CODE.test(text)) return <>{w.unknownCode} <code className="wdiag">{text}</code></>;
  return <>{systemText(text, t.locale)}</>;
}

/* ───────────── Page ───────────── */

/**
 * For the assistant's page line: the recall edition this page actually shows
 * (this date's own, or the last good one under it), never the latest, and its
 * version. Topic titles serve labels only; the selected topic comes from the address.
 */
function usePublishRecall(data: WorkBriefSnapshot | null, date: string | null, panel: WorkBriefPanel) {
  const { t, f, locale } = useI18n();
  const day = data ? date ?? data.today : null;
  const own = data && day ? workEditionFor(data, day) : null;
  const readable = hasRecall(own) ? own : null;
  const shown = readable ?? (data && day === data.today ? earlierWorkEdition(data, day) : null);
  const today = panel === 'today' && (!data || day === data.today);
  usePublishPage(
    today
      ? { kind: 'workBrief', panel: 'today' }
      : { kind: 'workBrief', panel: 'recall', requestedDate: date, editionId: shown?.id ?? null, editionVersion: shown ? shown.finishedAt ?? shown.startedAt : null, topicId: null },
    today ? t.companion.page.todaySoFar : shown && day ? t.companion.page.edition(f.longDay(shown.date), shown.date !== day) : null,
    !today && shown ? Object.fromEntries(shown.topics.map(topic => [topic.id, workText(topic.title, locale).children])) : null,
  );
}

export function WorkBriefView({ date, panel = 'recall' }: { date: string | null; panel?: WorkBriefPanel }) {
  const resource = useWorkBrief(date, 60_000);
  const { t, f } = useI18n();
  const now = useNow();
  const w = t.workBrief;
  const data = resource.data;
  // Catch-up belongs to this morning only, never to a selected past date.
  useWorkCatchUp(date === null ? data : null, resource.reload);
  const pref = useEnabled(data, resource.loadedAt, resource.reload);
  const reading = useReading(data, data ? date ?? data.today : null, resource.loadedAt, resource.reload);
  useHashLanding(data !== null && panel === 'recall', `${date ?? ''}:${data?.edition?.id ?? ''}:${data?.edition?.status ?? ''}:${data?.lastGood?.id ?? ''}`);
  usePublishRecall(data, date, panel);

  if (date && data && date === data.today) return <Redirect to={paths.workBrief()} />;

  if (!data) {
    return (
      <div className="view view--scroll matin reprise">
        <div className="matin__inner">
          <header className="matin__mast">
            <p className="matin__eyebrow">{w.eyebrow}</p>
            <h1 className="matin__date">{date ? f.longDay(date) : f.longDate(new Date(now))}</h1>
          </header>
          {resource.error ? (
            <div className="calm" role="alert">
              <p>{w.loadFailed(failureText(resource.error, t))}</p>
              <button type="button" className="btn btn--secondary btn--sm" onClick={resource.reload}>{t.common.retry}</button>
            </div>
          ) : (
            <p className="matin__loading" role="status"><LoaderCircle size={15} className="spin" aria-hidden="true" />{w.loading}</p>
          )}
        </div>
      </div>
    );
  }

  const day = date ?? data.today;
  const isToday = day === data.today;
  const edition = workEditionFor(data, day);
  const readable = hasRecall(edition) ? edition : null;
  // Only this date's own run; `data.running` alone may be a catch-up of another date.
  const running = !readable && isEditionRunning(edition);
  const earlier = isToday && !readable ? earlierWorkEdition(data, day) : null;
  // The edition the read line describes: never a run still collecting.
  const described = readable ?? (edition && !running ? edition : null) ?? earlier;
  const shown = readable ?? earlier;
  const recallPanel = panel === 'recall' || !isToday;

  return (
    <ReadingContext.Provider value={reading}>
      <div className="view view--scroll matin reprise">
        <div className="matin__inner">
          <header className="matin__mast">
            <p className="matin__eyebrow">
              {w.eyebrow}
              {data.demo && <span className="tag tag--warn" title={w.demoTitle}>{w.demo}</span>}
            </p>
            <h1 className="matin__date">{f.longDay(day)}</h1>
            {recallPanel && edition && <p className="reprise__covers">{w.coversLine(f.longDay(edition.sourceDate))}</p>}
            {!isToday && (
              <p className="matin__archive">
                <strong>{w.archive}.</strong> {w.archiveText}{' '}
                <Link to={paths.workBrief()} className="matin__back"><ArrowLeft size={13} aria-hidden="true" />{w.backToday}</Link>
              </p>
            )}
            {(isToday || (recallPanel && described)) && (
              <div className="matin__bar">
                {isToday && <Tabs panel={recallPanel ? 'recall' : 'today'} snapshot={data} />}
                {recallPanel && described && <ReadLine edition={described} day={day} />}
              </div>
            )}
          </header>

          {resource.error && (
            <p className="matin__warn" role="status">
              <TriangleAlert size={14} aria-hidden="true" />
              {w.refreshFailed(failureText(resource.error, t), resource.loadedAt ? f.clockTime(new Date(resource.loadedAt).toISOString()) : '—')}
              <button type="button" className="btn btn--ghost btn--sm" onClick={resource.reload}>{t.common.retry}</button>
            </p>
          )}

          <div className="matin__layout">
            {recallPanel ? (
              <div className="matin__main reprise__main">
                <ResumeReading snapshot={data} day={day} shown={shown} />
                <WorkNotes date={edition?.sourceDate ?? dayBefore(day)} />
                {readable ? <Recall edition={readable} />
                  : running && edition ? <Running edition={edition} />
                    : isToday ? <TodayState edition={edition} snapshot={data} pref={pref} reload={resource.reload} />
                      : <ArchiveMissing edition={edition} />}
                {earlier && <Recall edition={earlier} earlier />}
                {isToday && !readable && !earlier && <p className="matin__none">{w.noLastGood}</p>}
                <Archive snapshot={data} day={day} />
              </div>
            ) : (
              <div className="matin__main reprise__main">
                <WorkNotes date={data.today} />
                <TodayActivity snapshot={data} reload={resource.reload} />
              </div>
            )}
            <details className="rsimple__settings">
              <summary>{w.simple.settings}</summary>
              <Settings snapshot={data} pref={pref} />
            </details>
          </div>
        </div>
      </div>
    </ReadingContext.Provider>
  );
}

/** Morning recall | Today so far: two dated views, never one merged list. */
function Tabs({ panel, snapshot }: { panel: WorkBriefPanel; snapshot: WorkBriefSnapshot }) {
  const { t } = useI18n();
  const w = t.workBrief;
  const activity = snapshot.activityToday;
  const count = activity && activity.date === snapshot.today ? activity.sessions.length : 0;
  return (
    <nav className="matin__tabs" aria-label={w.tabs.label}>
      <Link to={paths.workBrief()} className="matin__tab" aria-current={panel === 'recall' ? 'page' : undefined}>{w.tabs.recall}</Link>
      <Link to={paths.workBriefToday()} className="matin__tab" aria-current={panel === 'today' ? 'page' : undefined}>
        {w.tabs.today}
        {count > 0 && <span className="wtab__count"><span aria-hidden="true">{count}</span><span className="sr-only">{`, ${w.act.conversations(count)}`}</span></span>}
      </Link>
    </nav>
  );
}

/** One compact line on what was read, linking to the details at the end. */
function ReadLine({ edition, day }: { edition: WorkBriefEdition; day: string }) {
  const { t, f } = useI18n();
  const w = t.workBrief;
  const gaps = gapCount(readCounts(edition));
  const partial = edition.status === 'partial';
  const failed = edition.status === 'failed' || edition.status === 'interrupted';
  const text = [
    edition.date !== day ? w.bar.editionOf(f.longDay(edition.date)) : null,
    failed ? w.outcome[edition.status] : null,
    w.bar.conversations(edition.sessions.length),
    w.bar.messages(edition.coverage.messages),
    edition.finishedAt && !failed ? w.bar.compiled(f.clockTime(edition.finishedAt)) : null,
    gaps ? w.bar.gaps(gaps) : null,
  ].filter(Boolean).join(' · ');
  const id = `coverage-${edition.id}`;
  return (
    <a href={`#${encodeURIComponent(id)}`} className={`matin__status${partial || failed || gaps ? ' is-warn' : ''}`} onClick={() => openDetails(id)}>
      {partial && <span className="matin__partial" title={w.partialHint}><TriangleAlert size={12} aria-hidden="true" />{w.partialChip}</span>}
      <span>{text}</span>
      <span className="sr-only">{` · ${w.coverage}`}</span>
      <ArrowRight size={12} aria-hidden="true" />
    </a>
  );
}

/* ───────────── Resume reading: the bookmark, restored by its exact date and topic ───────────── */

function ResumeReading({ snapshot, day, shown }: { snapshot: WorkBriefSnapshot; day: string; shown: WorkBriefEdition | null }) {
  const { t, f, locale } = useI18n();
  const reading = useReadingMarks();
  const now = useNow();
  const w = t.workBrief;
  const bookmark = snapshot.bookmark;
  if (!bookmark) return null;

  // On this page only when the bookmark's edition is shown here under its own date, with its own markers.
  const here = shown !== null && shown.date === bookmark.date && shown.date === day && reading.date === day;
  // Its title, when the snapshot carries that exact edition; otherwise the date says where it is.
  const holder = [snapshot.edition, snapshot.lastGood].find(edition => edition?.date === bookmark.date) ?? null;
  const topics = here && shown ? orderedTopics(shown) : [];
  const at = topics.findIndex(entry => entry.topic.id === bookmark.topicId);
  let target: { topicId: string; title: WorkText | null; next: boolean } = {
    topicId: bookmark.topicId, title: holder?.topics.find(topic => topic.id === bookmark.topicId)?.title ?? null, next: false,
  };
  if (here && shown && at >= 0 && reading.mark(shown, bookmark.topicId)?.readAt) {
    const after = [...topics.slice(at + 1), ...topics.slice(0, at)].find(entry => !reading.mark(shown, entry.topic.id)?.readAt);
    if (!after) return <p className="wresume wresume--done"><Check size={14} aria-hidden="true" />{w.human.allRead}</p>;
    target = { topicId: after.topic.id, title: after.topic.title, next: true };
  }
  const title = target.title && hasText(target.title) ? workText(target.title, locale) : null;

  return (
    <section className="wresume" aria-label={w.resume.label}>
      <span className="wresume__icon" aria-hidden="true"><Bookmark size={15} /></span>
      <div className="wresume__body">
        <p className="wresume__label">{target.next ? w.resume.next : w.resume.label}</p>
        {title ? <p className="wresume__title" {...title} /> : <p className="wresume__title">{w.resume.elsewhereTopic}</p>}
        <p className="wresume__meta">
          {w.resume.of(f.longDay(bookmark.date))}
          {' · '}
          <time dateTime={bookmark.at} title={f.fullDateTime(bookmark.at)}>{w.resume.at(f.relativeTime(bookmark.at, now))}</time>
        </p>
      </div>
      {here && shown ? (
        <button type="button" className="btn btn--secondary btn--sm wresume__go" onClick={() => { jumpToTopic(target.topicId); reading.viewed(shown, target.topicId); }}>
          {w.resume.go}<ArrowRight size={13} aria-hidden="true" />
        </button>
      ) : (
        <Link to={paths.workBrief(bookmark.date === snapshot.today ? null : bookmark.date, target.topicId)} className="btn btn--secondary btn--sm wresume__go">
          {w.resume.go}<ArrowRight size={13} aria-hidden="true" />
        </Link>
      )}
    </section>
  );
}

/* ───────────── Your reading marks and controls ───────────── */

function ReadToggle({ edition, topicId }: { edition: WorkBriefEdition; topicId: string }) {
  const { t } = useI18n();
  const reading = useReadingMarks();
  const w = t.workBrief;
  const mark = reading.mark(edition, topicId);
  if (!mark) return null;
  const attempt = reading.attempt(topicId);
  const read = Boolean(mark.readAt);
  const sending = attempt?.state === 'sending';
  return (
    <div className="wread-ctl" data-reading-control="">
      <button type="button" className={`mark${read ? ' is-on' : ''}`} aria-pressed={read} aria-busy={sending || undefined} disabled={sending}
        title={read ? w.human.unmarkTitle : undefined} onClick={() => reading.setRead(topicId, !read)}>
        {sending ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
        {read ? w.human.read : w.human.markRead}
      </button>
      {attempt && attempt.state !== 'sending' && (
        <p className="attempt" role="alert">
          <TriangleAlert size={13} aria-hidden="true" />
          <span>{attempt.state === 'unknown' || !attempt.failure ? w.human.notConfirmed : w.human.refused(failureText(attempt.failure, t))}</span>
          {attempt.state === 'unknown' && (
            <button type="button" className="btn btn--ghost btn--sm" title={w.human.retryTitle} onClick={() => reading.retry(attempt)}>
              <RefreshCw size={12} aria-hidden="true" />{w.human.retry}
            </button>
          )}
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => reading.dismiss(attempt)}>{w.human.dismiss}</button>
        </p>
      )}
    </div>
  );
}

/* ───────────── Work notes and Learn additions of one day ───────────── */

/**
 * What came up in that day's work, explained by the Tutor (`work-notes-YYYY-MM-DD`), and every
 * Learn passage added that day. Read from the registry, independent of the recall's own result.
 * Nothing at all when the day has neither: no empty heading, no placeholder.
 */
function WorkNotes({ date }: { date: string }) {
  const { t, f, locale } = useI18n();
  const N = t.workBrief.notes;
  const raw = useWorkNotes(date);
  const { error } = raw;
  const data = usePrivateDisplay(raw.data);
  if (error && !data) return <p className="wnotes__warn" role="status"><TriangleAlert size={13} aria-hidden="true" />{failureText(error, t)}</p>;
  if (!data || data.date !== date || (!data.note && data.additions.length === 0)) return null;
  const { note, additions } = data;
  return (
    <section className="wnotes" aria-label={N.label}>
      {note && (
        <div className={`wnotes__note${note.readAt ? ' is-read' : ''}`}>
          <p className="wnotes__label"><NotebookPen size={14} aria-hidden="true" />{N.note}</p>
          <h2 className="wnotes__title"><Link to={paths.artifact(note.id)}>{note.title}</Link></h2>
          {note.summary && <p className="wnotes__summary" lang={locale === 'fr' ? 'en' : undefined}>{note.summary}</p>}
          <Link to={paths.artifact(note.id)} className="rsimple__open">{N.open}<ArrowRight size={13} aria-hidden="true" /></Link>
        </div>
      )}
      {additions.length > 0 && (
        <div className="wnotes__added">
          <p className="wnotes__label">{N.added}</p>
          <ul className="wnotes__list">
            {additions.map(item => (
              <li key={`${item.artifactId}:${item.addition.id}`} className="wnotes__item">
                <Link to={additionHref(item)} className="wnotes__page">{item.artifactTitle}</Link>
                <span className="wnotes__what">{item.addition.title}</span>
                <span className="wnotes__from" title={f.fullDateTime(item.addition.at)}>{N.from(item.addition.source.label)} · {f.clockTime(item.addition.at)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/* ───────────── A recall ───────────── */

function Recall({ edition, earlier = false }: { edition: WorkBriefEdition; earlier?: boolean }) {
  const { t, f, locale } = useI18n();
  const w = t.workBrief;
  const sessions = useMemo(() => new Map(edition.sessions.map(session => [session.id, session])), [edition]);
  const github = useMemo(() => new Map(edition.github.map(item => [item.id, item])), [edition]);
  const topics = useMemo(() => orderedTopics(edition), [edition]);
  const linkedSessions = new Set(edition.topics.flatMap(topic => topic.sessionIds));
  const linkedGithub = new Set(edition.topics.flatMap(topic => topic.githubIds));
  const otherSessions = edition.sessions.filter(session => !linkedSessions.has(session.id)).sort(byLastMessage);
  const otherGithub = edition.github.filter(item => !linkedGithub.has(item.id));
  const headId = `recall-${edition.id}`;

  return (
    <section className={`recall${earlier ? ' edition--earlier' : ''}`} aria-labelledby={earlier ? headId : undefined}>
      {earlier && (
        <header className="edition__earlier">
          <p className="edition__earlier-label"><Clock size={13} aria-hidden="true" />{w.lastGood}</p>
          <h2 id={headId} className="edition__earlier-date">{f.longDay(edition.date)}</h2>
          <p className="edition__earlier-note">{w.lastGoodNote(f.longDay(edition.sourceDate))}</p>
          {edition.topics.length > 0 && (
            <p className="edition__earlier-note">
              {w.human.elsewhere}{' '}
              <Link to={paths.workBrief(edition.date)} className="reprise__inline-link">{w.human.elsewhereLink}</Link>
            </p>
          )}
        </header>
      )}

      {edition.sessions.length === 0 ? (
        <div className="edition__quiet">
          <p className="edition__quiet-title">{w.quietTitle}</p>
          <p>{w.quietText}</p>
        </div>
      ) : (
        <>
          <YesterdayWords key={edition.id} edition={edition} topics={topics.map(({ topic }) => topic)} />
          {topics.length > 0 ? (
            <ol className="rsimple" aria-label={w.topics}>
              <PrivateRows items={topics} fields={({topic}) => [topic, topic.sessionIds.map(id => sessions.get(id))]} as="li">{({topic}) => <TopicLine key={topic.id} topic={topic} edition={edition} sessions={sessions} />}</PrivateRows>
            </ol>
          ) : <p className="section-note reprise__note">{w.noTopics}</p>}

          {otherSessions.length > 0 && (
            <details className="made reprise__other" open={topics.length === 0}>
              <summary><span className="made__title">{w.otherSessions}</span><span className="made__summary">{w.bar.conversations(otherSessions.length)}</span></summary>
              <p className="section-note">{w.otherSessionsNote}</p>
              <ul className="wsess-list"><PrivateRows items={otherSessions} fields={session => [session]} as="li">{session => <SessionRow key={session.id} session={session} edition={edition} sessions={sessions} />}</PrivateRows></ul>
            </details>
          )}
          {otherGithub.length > 0 && (
            <details className="made reprise__other">
              <summary><span className="made__title">{w.otherGithub}</span><span className="made__summary">{f.number(otherGithub.length)}</span></summary>
              <p className="section-note">{w.otherGithubNote}</p>
              <ul className="ghs"><PrivateRows items={otherGithub} fields={item => [item]} as="li">{item => <GithubRow key={item.id} item={item} />}</PrivateRows></ul>
            </details>
          )}
        </>
      )}

      <div className="ovote-bar"><OutputVote kind="work-brief" id={edition.date} version={edition.startedAt} /></div>
      <Coverage edition={edition} />
    </section>
  );
}

/** Every conversation a topic's words row can link: the topic's own and each word's supporting ones. */
function topicWordSessions(topic: WorkTopic): string[] {
  return [...new Set([...topic.sessionIds, ...(topic.terms ?? []).flatMap(term => term.sessionIds)])];
}

/** Words shown per topic before "+N": one or two short lines at 1440 px. */
const WORDS_SHOWN = 8;

/**
 * Yesterday in words: one line per topic, its reader terms sized by weight.
 * Terms stay attached to their dated topic and exact supporting conversations.
 * Selecting a term lists those conversations under the same topic. No model call.
 */
function YesterdayWords({ edition, topics }: { edition: WorkBriefEdition; topics: WorkTopic[] }) {
  const { t, locale } = useI18n();
  const w = t.workBrief.words;
  const [selected, setSelected] = useState<{ topicId: string; key: string } | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const rows = topics.filter(topic => topic.terms?.length);
  if (!rows.length) return null;
  const keyOf = (term: WorkTopicTerm) => `${term.kind}:${term.term}`;
  return (
    <section className="rwords" aria-label={w.title}>
      <h2 className="rwords__title">{w.title}</h2>
      <ul className="rwords__list">
        {/* Privacy (Sol, PR 202): a row is masked whole when its topic, one of its words, or a linked conversation is private. */}
        <PrivateRows items={rows} as="li" fields={topic => [topic, topicWordSessions(topic).map(id => edition.sessions.find(session => session.id === id))]}>{topic => {
          const all = topic.terms!, expanded = open.has(topic.id);
          const shown = expanded ? all : all.slice(0, WORDS_SHOWN), hidden = all.length - shown.length;
          const term = selected?.topicId === topic.id ? all.find(item => keyOf(item) === selected.key) : undefined;
          const supporting = term ? edition.sessions.filter(session => term.sessionIds.includes(session.id)) : [];
          return (
            <li key={topic.id} className="rwords__row">
              <h3 className="rwords__topic" {...workText(topic.title, locale)} />
              <div className="rwords__terms">
                {shown.map(item => {
                  const on = term !== undefined && keyOf(term) === keyOf(item);
                  return (
                    <button key={keyOf(item)} type="button" aria-pressed={on}
                      className={`rwords__term rwords__term--w${Math.min(5, Math.max(1, Math.round(item.weight)))}${item.kind === 'file' || item.kind === 'ticket' ? ' is-code' : ''}${on ? ' is-on' : ''}`}
                      onClick={() => setSelected(on ? null : { topicId: topic.id, key: keyOf(item) })}>
                      {item.term}
                    </button>
                  );
                })}
                {(hidden > 0 || expanded) && all.length > WORDS_SHOWN && (
                  <button type="button" className="rwords__more" aria-expanded={expanded}
                    onClick={() => setOpen(prior => { const next = new Set(prior); if (next.has(topic.id)) next.delete(topic.id); else next.add(topic.id); return next; })}>
                    {expanded ? w.fewer : w.more(hidden)}
                  </button>
                )}
              </div>
              {term && (
                <div className="rwords__sessions">
                  <span className="rwords__in">{w.in(supporting.length)}</span>
                  <ul aria-label={w.sessions(term.term)}>
                    {supporting.map(session => <li key={session.id}><Link to={paths.agents(session.id)}>{privateName(session.title)}</Link></li>)}
                  </ul>
                </div>
              )}
            </li>
          );
        }}</PrivateRows>
      </ul>
    </section>
  );
}

/** "[label](claude:…)" becomes "label": a raw link target is never shown. */
function plain(text: string): string {
  return text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
}

/** One topic: what you did, what is left, and the conversation to open. Nothing else. */
function TopicLineContent({ topic, edition, sessions }: { topic: WorkTopic; edition: WorkBriefEdition; sessions: Map<string, WorkSession> }) {
  const { t, locale } = useI18n();
  const w = t.workBrief;
  const reading = useReadingMarks();
  const target = resumeTarget(topic, sessions);
  const done = topic.outcomes.filter(hasText).slice(0, 2);
  const mark = reading.mark(edition, topic.id);
  const text = (value: WorkText) => { const own = workText(value, locale); return { children: plain(own.children), lang: own.lang }; };
  return (
    <li className={`rsimple__item${mark?.readAt ? ' is-read' : ''}`} id={`topic-${topic.id}`} onClick={onIntent(() => reading.viewed(edition, topic.id))}>
      <h3 className="rsimple__title" {...text(topic.title)} />
      {done.length > 0 && (
        <p className="rsimple__line"><span className="rsimple__label">{w.simple.done}</span>
          {done.map((item, index) => <span key={index}>{index > 0 && ' · '}<span {...text(item)} /></span>)}</p>
      )}
      {hasText(topic.nextStep) && <p className="rsimple__line"><span className="rsimple__label">{w.simple.left}</span><span {...text(topic.nextStep)} /></p>}
      {target && <Link to={paths.agents(target.session.id)} className="rsimple__open">{w.simple.open}<ArrowRight size={13} aria-hidden="true" /></Link>}
    </li>
  );
}

/* ───────────── The exact conversation: that day, then now ───────────── */

/** Within the day read, the clock time is enough; outside it, the full date. */
function useWhen(edition: WorkBriefEdition) {
  const { f } = useI18n();
  const from = Date.parse(edition.from);
  const to = Date.parse(edition.to);
  return (at: string) => {
    const time = Date.parse(at);
    if (!Number.isFinite(time)) return '—';
    return Number.isFinite(from) && Number.isFinite(to) && time >= from && time < to ? f.clockTime(at) : f.fullDateTime(at);
  };
}

/** What the board sees now, from the workspace resolver only, with the actions it allows. */
function LiveNow({ session }: { session: WorkSession }) {
  const { t } = useI18n();
  const { snapshot, index } = useWorkspace();
  const now = useNow();
  const w = t.workBrief;
  const live: AgentSession | null = snapshot ? liveSessionFor(session, index.sessions, snapshot.sessions) : null;
  const search = paths.agents(null, writeRosterFilters({ ...readRosterFilters(''), q: session.nativeId || privateName(session.title), provider: session.provider, archived: 'all' }));
  return (
    <>
      <p className="cont__line" title={w.nowTitle}>
        <span className="cont__when cont__when--now">{w.nowLabel}</span>
        {!snapshot ? <span className="muted">{w.liveLoading}</span>
          : !live ? <span className="muted">{w.notSeen}</span>
            : (
              <>
                <PresenceBadge session={live} now={now} />
                {live.observation === 'live' ? <StateDot session={live} withLabel /> : <span className="muted">{w.activityNotObserved}</span>}
              </>
            )}
      </p>
      {live ? (
        <>
          <div className="cont__actions">
            <SessionNativeActions session={live} variant="bar" />
            <Link to={paths.agents(live.id)} className="cont__link">{w.openInAgents}<ArrowRight size={12} aria-hidden="true" /></Link>
          </div>
          <SessionNativeNotes session={live} />
        </>
      ) : snapshot && (
        <div className="cont__actions">
          <Link to={search} className="cont__link">{w.findInAgents}<ArrowRight size={12} aria-hidden="true" /></Link>
        </div>
      )}
    </>
  );
}

/**
 * Dashed chips: the machine's side. `collect` is how much the reader took in
 * for the recall; `parse` is how much of today's file was parsed on this Mac.
 * Neither is your reading, nor what the agent is doing now.
 */
function ReadChip({ session, kind = 'collect' }: { session: WorkSession; kind?: 'collect' | 'parse' }) {
  const { t } = useI18n();
  const w = t.workBrief;
  const state = readStateOf(session);
  const labels = kind === 'parse' ? w.parseState : w.readState;
  const hints = kind === 'parse' ? w.parseStateHint : w.readStateHint;
  return <span className={`wread wread--${state}`} title={hints[state]}>{labels[state]}</span>;
}

/* ───────────── Topics ───────────── */

/** Identity facts shared by the recall's and today's conversation rows. */
function SessionFacts({ session, lastLabel, stateHint, parent }: { session: WorkSession; lastLabel: string; stateHint: string; parent?: ReactNode }) {
  const { t, f } = useI18n();
  const w = t.workBrief;
  return (
    <dl className="srow__facts wsess__facts">
      <div><dt>{w.provider}</dt><dd>{t.providers[session.provider]}</dd></div>
      <div><dt>{w.titleLabel}</dt><dd>{session.title ? privateName(session.title) : '—'}</dd></div>
      <div>
        <dt>{w.nativeId}</dt>
        <dd className="wsess__id">
          {session.nativeId ? <CopyButton value={session.nativeId} label={w.copyId(session.nativeId)} /> : w.notReported}
        </dd>
      </div>
      <div><dt>{w.folder}</dt><dd className={session.cwd ? 'mono' : undefined}>{session.cwd ? privateName(session.cwd) : w.notReported}</dd></div>
      <div><dt>{lastLabel}</dt><dd><time dateTime={session.lastInteractionAt}>{f.fullDateTime(session.lastInteractionAt)}</time></dd></div>
      <div><dt>{w.readLabel}</dt><dd>{stateHint}</dd></div>
      {parent}
    </dl>
  );
}

/** One conversation of that day: its own summary first, identity and current state on demand. */
function SessionRowContent({ session, edition, sessions }: { session: WorkSession; edition: WorkBriefEdition; sessions: Map<string, WorkSession> }) {
  const { t, f, locale } = useI18n();
  const { snapshot, index } = useWorkspace();
  const now = useNow();
  const w = t.workBrief;
  const when = useWhen(edition);
  const live = snapshot ? liveSessionFor(session, index.sessions, snapshot.sessions) : null;
  const parent = session.parentId ? sessions.get(session.parentId) ?? null : null;
  const state = readStateOf(session);
  return (
    <li className="wsess">
      <p className="wsess__head">
        <ProviderGlyph provider={session.provider} size={14} />
        <span className="wsess__title">{privateName(session.title.trim()) || w.untitled}</span>
        {state !== 'read' && <ReadChip session={session} />}
        {live?.presence?.status === 'open' && <PresenceBadge session={live} now={now} />}
      </p>
      <p className="wsess__meta">
        <span>{t.providers[session.provider]}</span>
        {session.cwd && <span className="wsess__folder mono" title={privateName(session.cwd)}><Folder size={11} aria-hidden="true" />{privateName(basename(session.cwd) ?? '')}</span>}
        <time dateTime={session.lastInteractionAt} title={f.fullDateTime(session.lastInteractionAt)}>{w.lastMessage(when(session.lastInteractionAt))}</time>
        <span>{t.common.messages(session.messages)}</span>
        {session.parentId && <span>{parent ? w.subagentOf(privateName(parent.title.trim()) || w.untitled) : w.subagent}</span>}
      </p>
      {session.summary && hasText(session.summary) && privateName(`${session.summary.en ?? ''} ${session.summary.fr ?? ''}`) !== `${session.summary.en ?? ''} ${session.summary.fr ?? ''}`
        ? <p className="wsess__gist">{t.privacy.content}</p>
        : session.summary && hasText(session.summary)
        ? <p className="wsess__gist" {...workText(session.summary, locale)} />
        : <p className="wsess__gist is-empty">{state === 'failed' ? w.readStateHint.failed : w.noSessionSummary}</p>}
      <details className="wsess__more">
        <summary>{w.details}</summary>
        <SessionFacts session={session} lastLabel={w.lastMessageLabel} stateHint={w.readStateHint[state]} parent={session.parentId && (
          <div><dt>{w.parent}</dt><dd>{parent ? privateName(parent.title.trim()) || w.untitled : <code className="mono">{session.parentId}</code>}</dd></div>
        )} />
        <div className="cont cont--row">
          <div className="cont__times cont__times--flat"><LiveNow session={session} /></div>
        </div>
      </details>
    </li>
  );
}

/* ───────────── GitHub: read-only checks, unknown stays unknown ───────────── */

function GithubRowContent({ item }: { item: WorkGithub }) {
  const { t, f } = useI18n();
  const { snapshot } = useWorkspace();
  const now = useNow();
  const w = t.workBrief;
  const href = safeUrl(item.url);
  const verified = item.verification === 'verified';
  const word = verified ? githubWord(item.state) : null;
  const tone = !verified ? 'unknown' : word ?? 'other';
  const ref = `${item.repository}#${item.number}`;
  const repository = item.repository.toLowerCase();
  const ticket = snapshot?.tickets.find(entry => entry.source === 'github' && entry.number === item.number && (entry.repository ?? '').toLowerCase() === repository) ?? null;
  const stateText = !verified ? w.githubUnknown
    : [item.draft ? w.draft : null, word ? w.githubState[word] : item.state].filter(Boolean).join(' · ') || w.githubUnknown;
  const glyph: ReactNode = item.kind === 'pull'
    ? (word === 'merged' ? <GitMerge size={14} /> : <GitPullRequest size={14} />)
    : <IssueGlyph state={!verified || (!word && !item.state) ? 'draft' : word === 'closed' ? 'closed' : 'open'} size={14} />;
  const title = item.title?.trim() || ref;
  return (
    <li className="gh">
      <span className={`gh__glyph gh__glyph--${tone}`} aria-hidden="true">{glyph}</span>
      <div className="gh__body">
        <p className="gh__line">
          {href
            ? <a className="gh__title" href={href} target="_blank" rel="noreferrer noopener">{title}<ExternalLink size={12} aria-hidden="true" /></a>
            : <span className="gh__title gh__title--plain" title={w.invalidLink}>{title}</span>}
        </p>
        <p className="gh__meta">
          {title !== ref && <span className="gh__ref">{ref}</span>}
          <span>{w.kind[item.kind] ?? item.kind}</span>
          <span className={`gh__state gh__state--${tone}`}
            title={verified ? w.githubCheckedTitle(f.fullDateTime(item.checkedAt)) : w.githubUnknownTitle(f.fullDateTime(item.checkedAt))}>
            {stateText}
          </span>
          <time dateTime={item.checkedAt} title={f.fullDateTime(item.checkedAt)}>{w.githubChecked(f.relativeTime(item.checkedAt, now))}</time>
          {ticket && <Link to={paths.tickets(ticket.id)} className="gh__ticket">{w.openTicket}</Link>}
        </p>
      </div>
    </li>
  );
}

/* ───────────── Today so far: a local, dated projection, never interpreted ───────────── */

function TodayActivity({ snapshot, reload }: { snapshot: WorkBriefSnapshot; reload: () => void }) {
  const { t, f } = useI18n();
  const w = t.workBrief;
  const activity = snapshot.activityToday;
  // The recall prepared this morning, to say which of today's conversations it already covers.
  const morning = workEditionFor(snapshot, snapshot.today);
  const recall = hasRecall(morning) ? morning : null;
  const topicOf = useMemo(() => {
    const byKey = new Map<string, WorkTopic>();
    if (!recall) return byKey;
    const sessions = new Map(recall.sessions.map(session => [session.id, session]));
    for (const topic of recall.topics) {
      for (const id of topic.sessionIds) {
        const session = sessions.get(id);
        if (!session) continue;
        if (!byKey.has(`id:${session.id}`)) byKey.set(`id:${session.id}`, topic);
        if (session.nativeId && !byKey.has(`native:${session.provider}:${session.nativeId}`)) byKey.set(`native:${session.provider}:${session.nativeId}`, topic);
      }
    }
    return byKey;
  }, [recall]);

  if (!activity) {
    return snapshot.activityLoading ? (
      <section className="state state--running" aria-live="polite">
        <span className="state__icon"><LoaderCircle size={18} className="spin" aria-hidden="true" /></span>
        <div className="state__body">
          <h2 className="state__title">{w.act.loading}</h2>
          <p className="state__text">{w.act.loadingText}</p>
        </div>
      </section>
    ) : (
      <section className="state state--none">
        <span className="state__icon"><Clock size={18} aria-hidden="true" /></span>
        <div className="state__body">
          <h2 className="state__title">{w.act.unavailable}</h2>
          <p className="state__text">{w.act.unavailableText}</p>
          <button type="button" className="btn btn--secondary btn--sm state__action" onClick={reload}>{t.common.retry}</button>
        </div>
      </section>
    );
  }

  const sessions = [...activity.sessions].sort(byLastMessage);
  const notToday = activity.date !== snapshot.today;
  const warnings = activity.warnings;
  return (
    <section className="act" aria-labelledby="act-title">
      <header className="act__head">
        <h2 id="act-title" className="act__title">{w.act.title(f.longDay(activity.date))}</h2>
        {notToday && <p className="act__stale"><TriangleAlert size={14} aria-hidden="true" />{w.act.notToday(f.longDay(activity.date))}</p>}
        <p className="act__meta">
          <time dateTime={activity.observedAt} title={f.fullDateTime(activity.observedAt)}>{w.act.observed(f.clockTime(activity.observedAt))}</time>
          <span>{w.act.conversations(sessions.length)}</span>
          {snapshot.activityLoading && <span className="act__updating" role="status"><LoaderCircle size={12} className="spin" aria-hidden="true" />{w.act.updating}</span>}
        </p>
        <p className="act__note">{w.act.note}</p>
        {morning && (
          <p className="act__note">
            {w.act.recallCovers(f.longDay(morning.sourceDate))}{' '}
            <Link to={paths.workBrief()} className="reprise__inline-link">{w.tabs.recall}</Link>
          </p>
        )}
      </header>

      {warnings.length > 0 && (
        <div className="act__warn" role="note">
          <p className="act__warn-title"><TriangleAlert size={14} aria-hidden="true" />{w.act.warningsTitle}</p>
          <p>{w.act.warningsNote}</p>
          <ul className="wcov__list wcov__list--warn">{warnings.map((warning, index) => <li key={index}><Diagnostic text={warning} /></li>)}</ul>
        </div>
      )}

      {sessions.length === 0 ? (
        <p className="act__empty">{warnings.length ? w.act.noneWithWarnings : w.act.none}</p>
      ) : (
        <ul className="wsess-list act__list">
          <PrivateRows items={sessions} fields={session => [session, topicOf.get(`id:${session.id}`) ?? (session.nativeId ? topicOf.get(`native:${session.provider}:${session.nativeId}`) : undefined)]} as="li">{session => (
            <ActivityRow key={session.id} session={session} day={activity.date}
              topic={topicOf.get(`id:${session.id}`) ?? (session.nativeId ? topicOf.get(`native:${session.provider}:${session.nativeId}`) : undefined) ?? null} />
          )}</PrivateRows>
        </ul>
      )}
    </section>
  );
}

function ActivityRowContent({ session, day, topic }: { session: ActivitySession; day: string; topic: WorkTopic | null }) {
  const { t, f, locale } = useI18n();
  const { snapshot, index } = useWorkspace();
  const now = useNow();
  const w = t.workBrief;
  const live = snapshot ? liveSessionFor(session, index.sessions, snapshot.sessions) : null;
  const state = readStateOf(session);
  const at = session.lastInteractionAt;
  const when = parisDay(at) === day ? f.clockTime(at) : f.fullDateTime(at);
  const excerpt = (session.latestText ?? '').trim();
  return (
    <li className="wsess act__row">
      <p className="wsess__head">
        <ProviderGlyph provider={session.provider} size={14} />
        <span className="wsess__title">{privateName(session.title.trim()) || w.untitled}</span>
        {state !== 'read' && <ReadChip session={session} kind="parse" />}
        {live?.presence?.status === 'open' && <PresenceBadge session={live} now={now} />}
      </p>
      <p className="wsess__meta">
        <span>{t.providers[session.provider]}</span>
        {session.cwd && <span className="wsess__folder mono" title={session.cwd}><Folder size={11} aria-hidden="true" />{basename(session.cwd)}</span>}
        <time dateTime={at} title={f.fullDateTime(at)}>{w.act.lastExchange(when)}</time>
        <span>{t.common.messages(session.messages)}</span>
      </p>
      {excerpt && <Excerpt text={excerpt} />}
      {topic && (
        <p className="act__recall">
          {w.act.inRecall}{' '}
          <Link to={paths.workBrief(null, topic.id)} className="reprise__inline-link" {...workText(topic.title, locale)} />
        </p>
      )}
      <details className="wsess__more">
        <summary>{w.details}</summary>
        <SessionFacts session={session} lastLabel={w.lastMessageLabel} stateHint={w.parseStateHint[state]} />
        <div className="cont cont--row">
          <div className="cont__times cont__times--flat"><LiveNow session={session} /></div>
        </div>
      </details>
    </li>
  );
}

/** The latest visible message as written, in its own language and direction: never a summary or a verdict. */
function Excerpt({ text }: { text: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const w = t.workBrief;
  const long = text.length > 320 || text.split('\n').length > 5;
  return (
    <figure className="act__excerpt">
      <figcaption className="act__excerpt-label" title={w.act.latestHint}>{w.act.latest}</figcaption>
      <blockquote className={`act__excerpt-text${long && !open ? ' is-clamped' : ''}`} dir="auto">{text}</blockquote>
      {long && (
        <button type="button" className="btn btn--ghost btn--sm act__excerpt-more" aria-expanded={open} onClick={() => setOpen(value => !value)}>
          {open ? w.act.showLess : w.act.showMore}
        </button>
      )}
    </figure>
  );
}

/* ───────────── What was read ───────────── */

function CoverageContent({ edition }: { edition: WorkBriefEdition }) {
  const { t, f } = useI18n();
  const w = t.workBrief;
  const counts = readCounts(edition);
  const gaps = edition.sessions.filter(session => readStateOf(session) !== 'read');
  const unchecked = edition.github.filter(item => item.verification === 'unavailable');
  const warnings = edition.coverage.warnings;
  const summary = [
    w.outcome[edition.status] ?? edition.status,
    w.bar.conversations(edition.sessions.length),
    w.bar.messages(edition.coverage.messages),
    gapCount(counts) ? w.bar.gaps(gapCount(counts)) : null,
  ].filter(Boolean).join(' · ');
  const total = edition.chunksTotal;
  return (
    <details className="made wcov" id={`coverage-${edition.id}`}>
      <summary><span className="made__title">{w.coverage}</span><span className="made__summary">{summary}</span></summary>
      <p className="section-note">{w.coverageNote}</p>
      <dl className="run__facts wcov__facts">
        <div className="wcov__wide">
          <dt>{w.window}</dt>
          <dd>{w.windowValue(f.longDay(edition.sourceDate))}<code className="wcov__bounds">{edition.from} → {edition.to}</code></dd>
        </div>
        <div><dt>{w.status}</dt><dd><span className={`run__outcome run__outcome--${edition.status}`}>{w.outcome[edition.status] ?? edition.status}</span></dd></div>
        <div><dt>{w.stageLabel}</dt><dd>{w.stage[edition.stage] ?? edition.stage}</dd></div>
        <div><dt>{w.model}</dt><dd><span className="mono">{edition.model}</span> · {w.effort(edition.effort)}</dd></div>
        <div><dt>{w.started}</dt><dd><time dateTime={edition.startedAt} title={f.fullDateTime(edition.startedAt)}>{f.clockTime(edition.startedAt)}</time></dd></div>
        <div>
          <dt>{w.finished}</dt>
          <dd>{edition.finishedAt ? <time dateTime={edition.finishedAt} title={f.fullDateTime(edition.finishedAt)}>{f.clockTime(edition.finishedAt)}</time> : w.stillRunning}</dd>
        </div>
        <div><dt>{w.parts}</dt><dd>{total > 0 ? w.partsValue(Math.min(edition.chunksDone, total), total) : '—'}</dd></div>
        <div><dt>{w.sessionsRead}</dt><dd>{w.sessionsValue(counts.read, edition.sessions.length)}</dd></div>
        <div><dt>{w.messagesRead}</dt><dd>{f.number(edition.coverage.messages)}</dd></div>
        <div><dt>{w.files}</dt><dd>{f.number(edition.coverage.filesScanned)}</dd></div>
        <div><dt>{w.skipped}</dt><dd>{f.number(edition.coverage.skippedRecords)}</dd></div>
        <div><dt>{w.excluded}</dt><dd>{f.number(edition.coverage.excludedInternal)}</dd></div>
      </dl>
      <p className="section-note">{w.countsNote}</p>

      {gaps.length === 0 && unchecked.length === 0 && warnings.length === 0 ? <p className="section-note wcov__ok">{w.noGaps}</p> : (
        <>
          {gaps.length > 0 && (
            <div className="wcov__block">
              <p className="srow__label">{w.gapsTitle}</p>
              <ul className="wcov__list">
                {gaps.map(session => (
                  <li key={session.id}>
                    <ReadChip session={session} />
                    <span className="wcov__name">{privateName(session.title.trim()) || w.untitled}</span>
                    <span className="muted">{t.providers[session.provider]}</span>
                    {session.nativeId && <CopyButton value={session.nativeId} label={w.copyId(session.nativeId)} />}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {unchecked.length > 0 && (
            <div className="wcov__block">
              <p className="srow__label">{w.githubUnchecked}</p>
              <ul className="wcov__list">
                {unchecked.map(item => (
                  <li key={item.id}>
                    <code>{item.repository}#{item.number}</code>
                    {item.title && <span className="wcov__name">{item.title}</span>}
                    <span className="muted">{w.githubUnknownTitle(f.fullDateTime(item.checkedAt))}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {warnings.length > 0 && (
            <div className="wcov__block">
              <p className="srow__label">{w.warnings}</p>
              <ul className="wcov__list wcov__list--warn">{warnings.map((warning, index) => <li key={index}><Diagnostic text={warning} /></li>)}</ul>
            </div>
          )}
        </>
      )}
      {edition.error && <p className="made__error"><strong>{w.serverSaid}</strong> <Diagnostic text={edition.error} /></p>}

      <div className="wcov__block">
        <p className="srow__label">{w.auditSessions}</p>
        <p className="section-note">{w.auditNote}</p>
        {edition.nativeSessionIds.length === 0 ? <p className="section-note">{w.noAudit}</p> : (
          <ul className="wcov__list">{edition.nativeSessionIds.map(id => <AuditRow key={id} id={id} />)}</ul>
        )}
      </div>
    </details>
  );
}

function AuditRow({ id }: { id: string }) {
  const { t } = useI18n();
  const { snapshot, index } = useWorkspace();
  const w = t.workBrief;
  // Linked only when the workspace still knows this native session; the ID stays copyable either way.
  const known = snapshot ? index.sessions.get(id) ?? sessionByNativeId(snapshot.sessions, id) : null;
  return (
    <li className="wcov__audit">
      <code title={id}>{id}</code>
      <CopyButton value={id} label={w.copySession} />
      {known && <Link to={paths.agents(known.id)} className="cont__link">{w.openInAgents}<ArrowRight size={12} aria-hidden="true" /></Link>}
    </li>
  );
}

/* ───────────── Without a recall for this date ───────────── */

/** This date's own run, named by the day it reads: a catch-up of another date never shows here. */
function Running({ edition }: { edition: WorkBriefEdition }) {
  const { t, f } = useI18n();
  const w = t.workBrief;
  const stage = edition.stage ?? 'collecting';
  const current = stage === 'finished' ? STAGES.length : Math.max(0, STAGES.indexOf(stage as typeof STAGES[number]));
  const total = edition.chunksTotal ?? 0;
  const done = Math.min(edition.chunksDone ?? 0, total);
  return (
    <section className="state state--running">
      <span className="state__icon"><LoaderCircle size={18} className="spin" aria-hidden="true" /></span>
      <div className="state__body">
        <h2 className="state__title">{w.running(f.longDay(edition.sourceDate))}</h2>
        <p className="state__text">{edition.startedAt ? w.runningText(f.clockTime(edition.startedAt)) : w.runningNoStart}</p>
        <ol className="wsteps" aria-label={w.stagesLabel}>
          {STAGES.map((step, index) => (
            <li key={step} className={`wsteps__item${index < current ? ' is-done' : index === current ? ' is-current' : ''}`} aria-current={index === current ? 'step' : undefined}>
              {w.stage[step]}
            </li>
          ))}
        </ol>
        {total > 0 && (
          <div className="wprog">
            <div className="wprog__track" role="progressbar" aria-label={w.stage.reading} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-valuetext={w.chunks(done, total)}>
              <span style={{ width: `${(done / total) * 100}%` }} />
            </div>
            <p className="wprog__text" aria-hidden="true">{w.chunks(done, total)}</p>
          </div>
        )}
        <p className="sr-only" aria-live="polite">{w.stage[stage] ?? stage}</p>
      </div>
    </section>
  );
}

type StateKind = 'failed' | 'interrupted' | 'paused' | 'due' | 'pending';

function TodayState({ edition, snapshot, pref, reload }: { edition: WorkBriefEdition | null; snapshot: WorkBriefSnapshot; pref: Pref; reload: () => void }) {
  const { t, f } = useI18n();
  const w = t.workBrief;
  const enabled = pref.value ?? snapshot.enabled;
  const ended = edition?.finishedAt ? f.clockTime(edition.finishedAt) : '—';
  const backfill = backfillDate(snapshot, snapshot.today);
  let kind: StateKind;
  if (edition?.status === 'interrupted') kind = 'interrupted';
  else if (edition) kind = 'failed';
  else if (!enabled) kind = 'paused';
  // The server's flag, never a clock computed here.
  else if (snapshot.catchUpDue) kind = 'due';
  else kind = 'pending';

  const copy: Record<StateKind, { title: string; text: string; icon: ReactNode }> = {
    failed: { title: w.failed(ended), text: w.failedText, icon: <TriangleAlert size={18} aria-hidden="true" /> },
    interrupted: { title: w.interrupted(ended), text: w.failedText, icon: <CircleSlash size={18} aria-hidden="true" /> },
    paused: { title: w.paused, text: w.pausedText, icon: <Pause size={18} aria-hidden="true" /> },
    due: { title: w.due, text: w.dueText, icon: <Clock size={18} aria-hidden="true" /> },
    pending: { title: w.pending, text: w.pendingText(snapshot.collectionTime, snapshot.targetTime), icon: <Clock size={18} aria-hidden="true" /> },
  };
  const { title, text, icon } = copy[kind];

  return (
    <>
      <section className={`state state--${kind}`} aria-live="polite">
        <span className="state__icon">{icon}</span>
        <div className="state__body">
          <h2 className="state__title">{title}</h2>
          <p className="state__text">{text}</p>
          {backfill !== null && (
            <p className="state__note"><LoaderCircle size={13} className="spin" aria-hidden="true" />{backfill ? w.backfill(f.longDay(backfill)) : w.backfillUnnamed}</p>
          )}
          {edition?.error && <p className="state__error"><strong>{w.serverSaid}</strong> <Diagnostic text={edition.error} /></p>}
          {/* While another date is being caught up, the server is busy: no second request is offered. */}
          {enabled && kind !== 'paused' && backfill === null && (
            <Prepare label={kind === 'pending' ? w.prepareNow : edition ? w.prepareAgain : w.prepare} primary={kind !== 'pending'} reload={reload} />
          )}
          {!enabled && (
            <button type="button" className="btn btn--secondary btn--sm state__action" disabled={pref.pending} onClick={() => pref.change(true)}>
              {pref.pending && <LoaderCircle size={14} className="spin" aria-hidden="true" />}{w.resumeRecall}
            </button>
          )}
        </div>
      </section>
      {edition && <Coverage edition={edition} />}
    </>
  );
}

interface RunAsk { id: string; state: 'idle' | 'sending' | 'unknown' | 'refused' | 'answered'; receipt: WorkBriefReceipt | null; failure: ApiFailure | null }

function Prepare({ label, primary, reload }: { label: string; primary: boolean; reload: () => void }) {
  const { t } = useI18n();
  const w = t.workBrief;
  const [ask, setAsk] = useState<RunAsk>(() => ({ id: requestId(), state: 'idle', receipt: null, failure: null }));
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  function send() {
    // Same identity while the previous outcome is unknown; a new one after a clear answer.
    const id = ask.state === 'idle' || ask.state === 'unknown' ? ask.id : requestId();
    setAsk({ id, state: 'sending', receipt: null, failure: null });
    api.workBriefRun(id, 'manual').then(receipt => {
      if (!alive.current) return;
      setAsk({ id, state: 'answered', receipt, failure: null });
      reload();
    }, error => {
      if (!alive.current || isAbort(error)) return;
      const failure = toFailure(error);
      setAsk({ id, state: isUnknownOutcome(failure) ? 'unknown' : 'refused', receipt: null, failure });
    });
  }

  return (
    <div className="prepare">
      <button type="button" className={`btn ${primary ? 'btn--primary' : 'btn--secondary'} btn--sm`} onClick={send} disabled={ask.state === 'sending'}
        title={ask.state === 'unknown' ? w.retrySameTitle : undefined}>
        {ask.state === 'sending' ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
        {ask.state === 'sending' ? w.asking : ask.state === 'unknown' ? w.retrySame : label}
      </button>
      {ask.state === 'answered' && ask.receipt && <p className="prepare__note" role="status">{w.receipt[ask.receipt.reason] ?? w.receiptOther}</p>}
      {ask.state === 'unknown' && <p className="prepare__note prepare__note--warn" role="alert">{w.prepareUnknown}</p>}
      {ask.state === 'refused' && ask.failure && <p className="prepare__note prepare__note--warn" role="alert">{w.prepareRefused(failureText(ask.failure, t))}</p>}
    </div>
  );
}

function ArchiveMissing({ edition }: { edition: WorkBriefEdition | null }) {
  const { t } = useI18n();
  const w = t.workBrief;
  return (
    <>
      <section className="state state--none">
        <span className="state__icon"><CircleSlash size={18} aria-hidden="true" /></span>
        <div className="state__body">
          <h2 className="state__title">{edition ? w.archiveNoRecall(w.outcome[edition.status] ?? edition.status) : w.missingDate}</h2>
          {!edition && <p className="state__text">{w.missingDateText}</p>}
          {edition?.error && <p className="state__error"><strong>{w.serverSaid}</strong> <Diagnostic text={edition.error} /></p>}
          <Link to={paths.workBrief()} className="btn btn--secondary btn--sm state__action"><ArrowLeft size={14} aria-hidden="true" />{w.backToday}</Link>
        </div>
      </section>
      {edition && <Coverage edition={edition} />}
    </>
  );
}

/* ───────────── Earlier recalls ───────────── */

function Archive({ snapshot, day }: { snapshot: WorkBriefSnapshot; day: string }) {
  const { t, f } = useI18n();
  const [all, setAll] = useState(false);
  const w = t.workBrief;
  const list = snapshot.archive.filter(entry => entry.date !== day).sort((x, y) => y.date.localeCompare(x.date));
  const shown = all ? list : list.slice(0, ARCHIVE_SHOWN);
  return (
    <section className="archive" aria-labelledby="work-archive-title">
      <h2 id="work-archive-title" className="section-title">{w.earlier}</h2>
      {list.length === 0 ? <p className="section-note">{w.noArchive}</p> : (
        <ul className="archive__list">
          {shown.map(entry => (
            <li key={entry.date}>
              <Link to={paths.workBrief(entry.date === snapshot.today ? null : entry.date)} className="archive__row">
                <span className="archive__date">{f.longDay(entry.date)}</span>
                <span className="archive__meta">
                  {w.archiveCovers(f.shortDay(entry.sourceDate))}{' · '}
                  {entry.status === 'complete' ? w.archiveTopics(entry.topics)
                    : <span className={`run__outcome run__outcome--${entry.status}`}>{w.outcome[entry.status] ?? entry.status}</span>}
                  {entry.status === 'partial' && ` · ${w.archiveTopics(entry.topics)}`}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {list.length > ARCHIVE_SHOWN && !all && <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAll(true)}>{w.showAll(list.length)}</button>}
    </section>
  );
}

/* ───────────── Rail ───────────── */

function Settings({ snapshot, pref }: { snapshot: WorkBriefSnapshot; pref: Pref }) {
  const { t } = useI18n();
  const w = t.workBrief;
  return (
    <section className="rail-block" id="settings" aria-labelledby="work-settings-title">
      <h2 id="work-settings-title" className="rail-title">{w.settings}</h2>
      {pref.value !== null && (
        <label className="switch-row">
          <input type="checkbox" role="switch" checked={pref.value} disabled={pref.pending} onChange={event => pref.change(event.target.checked)} />
          <span className="switch" aria-hidden="true" />
          <span className="switch-row__text">
            <span className="switch-row__label">{w.enabled}{pref.pending && <LoaderCircle size={12} className="spin" aria-hidden="true" />}</span>
            <span className="switch-row__hint">{w.enabledHint}</span>
          </span>
        </label>
      )}
      {pref.error && (
        <p className="prepare__note prepare__note--warn" role="alert">
          {pref.error.kind === 'unknown' ? w.settingUnknown : w.settingRefused(failureText(pref.error.failure, t))}
        </p>
      )}
      <div className="setting-block">
        <p className="switch-row__label">{w.schedule}</p>
        <p className="setting-line">{w.scheduleLine(snapshot.collectionTime, snapshot.targetTime)}</p>
        <p className="switch-row__hint">{w.scheduleZone}</p>
        <p className="switch-row__hint">{snapshot.scheduleAutomationId ? w.scheduleInstalled : w.scheduleMissing}</p>
      </div>
      <div className="setting-block">
        <p className="switch-row__label">{w.elsewhere}</p>
        <p className="switch-row__hint">{w.elsewhereText}</p>
        <p className="reprise__elsewhere">
          <Link to={paths.agents()} className="cont__link">{t.nav.agents}<ArrowRight size={12} aria-hidden="true" /></Link>
          <Link to={paths.inbox()} className="cont__link">{t.attention.nav}<ArrowRight size={12} aria-hidden="true" /></Link>
        </p>
      </div>
    </section>
  );
}

function TopicLine(props: Parameters<typeof TopicLineContent>[0]) {
  return <PrivateGuard fields={[props.topic, props.topic.sessionIds.map(id => props.sessions.get(id))]}><TopicLineContent {...props} /></PrivateGuard>;
}

function SessionRow(props: Parameters<typeof SessionRowContent>[0]) {
  return <PrivateGuard fields={[props.session]}><SessionRowContent {...props} /></PrivateGuard>;
}

function GithubRow(props: Parameters<typeof GithubRowContent>[0]) {
  return <PrivateGuard fields={[props.item]}><GithubRowContent {...props} /></PrivateGuard>;
}

function ActivityRow(props: Parameters<typeof ActivityRowContent>[0]) {
  return <PrivateGuard fields={[props.session, props.topic]}><ActivityRowContent {...props} /></PrivateGuard>;
}

function Coverage(props: Parameters<typeof CoverageContent>[0]) {
  return <PrivateGuard fields={[props.edition]}><CoverageContent {...props} /></PrivateGuard>;
}
