import { boardTimezone } from '../../shared/board-settings';
import { useEffect } from 'react';
import { isObserver } from './uiTelemetry';
import type { AgentSession } from '../../shared/contracts';
import type { WorkBriefEdition, WorkBriefSnapshot, WorkSession, WorkText, WorkTopic, WorkBriefWake } from '../../shared/work-brief';
import type { Locale } from '../i18n/locale';
import { api } from '../api';
import { requestId } from './uuid';
import { sessionByNativeId } from './native';
import { useResource, useVisibleInterval, type Resource } from './hooks';
import type { WorkNotesAddition, WorkNotesDay } from '../../shared/work-notes';
import { paths } from '../router';
import { isSynthesis } from './knowledge';

/*
 * Work recall helpers. The server owns every outcome (schedule, idempotency,
 * catch-up, coverage); the client reads it, asks, and never turns yesterday's
 * messages into a claim about what an agent is doing now. Live state comes
 * from the workspace resolver only.
 */

/**
 * Text in the interface language, the other one only if a version is missing.
 * Spread onto an element: `lang` is set only when the fallback is used, so
 * assistive technology reads it in its own language.
 */
export function workText(value: WorkText | null | undefined, locale: Locale): { children: string; lang: Locale | undefined } {
  if (!value) return { children: '', lang: undefined };
  const own = (locale === 'fr' ? value.fr : value.en)?.trim();
  if (own) return { children: own, lang: undefined };
  const other = (locale === 'fr' ? value.en : value.fr)?.trim() ?? '';
  return { children: other, lang: other ? (locale === 'fr' ? 'en' : 'fr') : undefined };
}

export const hasText = (value: WorkText | null | undefined) => Boolean(value && (value.en?.trim() || value.fr?.trim()));

/** A finished edition with something to read; a partial one says so where it is shown. */
export const hasRecall = (edition: WorkBriefEdition | null | undefined): edition is WorkBriefEdition =>
  Boolean(edition && (edition.status === 'complete' || edition.status === 'partial'));

/** The edition of that morning only: an older one is never shown as today's. */
export function workEditionFor(snapshot: WorkBriefSnapshot, date: string): WorkBriefEdition | null {
  return snapshot.edition && snapshot.edition.date === date ? snapshot.edition : null;
}

/** An earlier usable edition, always under its own date. */
export function earlierWorkEdition(snapshot: WorkBriefSnapshot, date: string): WorkBriefEdition | null {
  const last = snapshot.lastGood;
  return last && last.date !== date && hasRecall(last) ? last : null;
}

/**
 * Only this edition's own status says it is being prepared: `snapshot.running`
 * may describe a missed earlier date being caught up, never today's recall.
 */
export const isEditionRunning = (edition: WorkBriefEdition | null): boolean => edition?.status === 'running';

/**
 * A catch-up of another date while this one has no run of its own: that
 * date when the archive names it, `''` when it does not, `null` when none.
 */
export function backfillDate(snapshot: WorkBriefSnapshot, date: string): string | null {
  if (!snapshot.running || isEditionRunning(workEditionFor(snapshot, date))) return null;
  return snapshot.archive.find(entry => entry.status === 'running' && entry.date !== date)?.date ?? '';
}

const parisDayFormat = () => new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone(), year: 'numeric', month: '2-digit', day: '2-digit' });

/** The Paris calendar day (YYYY-MM-DD) of an instant, to compare with an edition or activity date. */
export function parisDay(at: string | null | undefined): string | null {
  const time = at ? Date.parse(at) : NaN;
  return Number.isFinite(time) ? parisDayFormat().format(new Date(time)) : null;
}

/** The calendar day before `day` (YYYY-MM-DD): the day a morning recall covers when it has no edition to say so. */
export function dayBefore(day: string): string {
  const time = Date.parse(`${day}T12:00:00Z`);
  return Number.isFinite(time) ? new Date(time - 86_400_000).toISOString().slice(0, 10) : day;
}

/**
 * Where a Learn addition is read: a concept page (`savoir-…`) in Savoir, anything else at its
 * Documents address, which opens a declared source in Sources; the hash lands on the added block.
 */
export function additionHref(item: WorkNotesAddition): string {
  const hash = `b-${item.addition.blockId}`;
  if (isSynthesis({ id: item.artifactId }) && item.conceptIds[0]) return `${paths.savoir(item.conceptIds[0])}#${hash}`;
  return `${paths.artifact(item.artifactId)}#${hash}`;
}

export interface ReadCounts { read: number; partial: number; failed: number; githubUnknown: number; warnings: number }

/** Coverage of the read itself: a conversation partly read or a GitHub item left unchecked is a gap, never a failure of the work. */
export function readCounts(edition: WorkBriefEdition): ReadCounts {
  const counts: ReadCounts = { read: 0, partial: 0, failed: 0, githubUnknown: 0, warnings: edition.coverage.warnings.length };
  // A state this board does not know is counted as a gap, never as read.
  for (const session of edition.sessions) counts[session.readState === 'read' ? 'read' : session.readState === 'failed' ? 'failed' : 'partial'] += 1;
  counts.githubUnknown = edition.github.filter(item => item.verification === 'unavailable').length;
  return counts;
}

export const gapCount = (counts: ReadCounts) => counts.partial + counts.failed + counts.githubUnknown + counts.warnings;

const time = (at: string | null | undefined) => {
  const value = at ? Date.parse(at) : NaN;
  return Number.isFinite(value) ? value : 0;
};

export const byLastMessage = (a: WorkSession, b: WorkSession) => time(b.lastInteractionAt) - time(a.lastInteractionAt) || a.id.localeCompare(b.id);

/** Priority topics first, in the summarizer's order, then the others as written. */
export function orderedTopics(edition: Pick<WorkBriefEdition,'topics'|'priorityTopicIds'>): { topic: WorkTopic; priority: boolean }[] {
  const byId = new Map(edition.topics.map(topic => [topic.id, topic]));
  const first = edition.priorityTopicIds.map(id => byId.get(id)).filter((topic): topic is WorkTopic => topic !== undefined);
  const seen = new Set(first.map(topic => topic.id));
  return [...first.map(topic => ({ topic, priority: true })), ...edition.topics.filter(topic => !seen.has(topic.id)).map(topic => ({ topic, priority: false }))];
}

/**
 * Where to pick a topic up: the reader's own choice when it names one of the
 * topic's conversations; otherwise its latest top-level conversation of that
 * day (a subagent's parent is where work resumes), else its latest one.
 * `by` says which, so the interface labels the choice honestly.
 */
export function resumeTarget(topic: WorkTopic, sessions: Map<string, WorkSession>): { session: WorkSession; by: 'reader' | 'latest' } | null {
  const chosen = topic.resumeSessionId && topic.sessionIds.includes(topic.resumeSessionId) ? sessions.get(topic.resumeSessionId) : undefined;
  if (chosen) return { session: chosen, by: 'reader' };
  const linked = topic.sessionIds.map(id => sessions.get(id)).filter((session): session is WorkSession => session !== undefined);
  if (!linked.length) return null;
  const roots = linked.filter(session => !session.parentId);
  return { session: [...(roots.length ? roots : linked)].sort(byLastMessage)[0], by: 'latest' };
}

/** The board's current view of that exact conversation, only when the provider matches. */
export function liveSessionFor(session: WorkSession, index: Map<string, AgentSession>, all: AgentSession[]): AgentSession | null {
  const byId = index.get(session.id);
  if (byId && byId.provider === session.provider) return byId;
  const byNative = session.nativeId ? sessionByNativeId(all, session.nativeId) : null;
  return byNative && byNative.provider === session.provider ? byNative : null;
}

/**
 * Reads the recall. Faster while something is being prepared (this date's
 * edition, a catch-up, or today's activity); a settled past date is not re-read.
 */
export function useWorkBrief(date: string | null, idleMs: number): Resource<WorkBriefSnapshot> {
  const resource = useResource(`work-brief:${date ?? 'today'}`, (_key, signal) => api.workBrief(date, signal));
  const data = resource.data;
  const current = date === null || (data !== null && date === data.today);
  const busy = data !== null && (isEditionRunning(workEditionFor(data, date ?? data.today)) || (current && (data.running || data.activityLoading)));
  useVisibleInterval(resource.refresh, busy ? 8_000 : idleMs, current || busy);
  return resource;
}
export function useWorkBriefPreview() {
  const resource=useResource('work-brief:preview',(_key,signal)=>api.workBriefPreview(signal));
  useVisibleInterval(resource.refresh,resource.data?.running?8_000:120_000);
  return resource;
}

/** The work notes and Learn additions of one Paris day. Refreshed while the page is visible: the Tutor may add to today's. */
export function useWorkNotes(date: string | null, idleMs = 120_000): Resource<WorkNotesDay> {
  const resource = useResource(date ? `work-notes:${date}` : null, (key, signal) => api.workNotes(key.slice('work-notes:'.length), signal));
  useVisibleInterval(resource.refresh, idleMs, date !== null);
  return resource;
}

/* Catch-up is asked at most once per edition date and tab, from whichever surface reads first. */
const asked = new Set<string>();
const ASKED_KEY = 'master-board.work-brief.catch-up';

function alreadyAsked(day: string): boolean {
  if (asked.has(day)) return true;
  try { return sessionStorage.getItem(ASKED_KEY) === day; } catch { return false; }
}
function markAsked(day: string) {
  asked.add(day);
  try { sessionStorage.setItem(ASKED_KEY, day); } catch { /* In-memory only. */ }
}
function clearAsked(day: string) {
  asked.delete(day);
  try { if (sessionStorage.getItem(ASKED_KEY) === day) sessionStorage.removeItem(ASKED_KEY); } catch { /* In-memory only. */ }
}

/*
 * After a failure or a cooldown the day is released later, not at once: the
 * page, the Today card and the wake check all read snapshots, and none of them
 * may turn a refusal into a request per poll.
 */
const RETRY_AFTER_MS = 5 * 60_000;
function releaseLater(day: string) {
  window.setTimeout(() => clearAsked(day), RETRY_AFTER_MS);
}

/**
 * Only on the server's word: enabled, due, not running (a catch-up of an
 * earlier date included), and only while someone is looking.
 */
function requestCatchUp(snapshot: WorkBriefWake, reload: () => void) {
  if (document.visibilityState !== 'visible') return;
  // An observer (`?observer=1`) reads only: it never starts a run.
  if (isObserver()) return;
  if (snapshot.demo || !snapshot.enabled || !snapshot.catchUpDue || snapshot.running || alreadyAsked(snapshot.today)) return;
  markAsked(snapshot.today);
  api.workBriefRun(requestId(), 'catch-up').then(receipt => {
    if (receipt.reason === 'cooldown') releaseLater(snapshot.today);
    if (receipt.accepted || receipt.reason === 'running' || receipt.reason === 'complete') reload();
  }, () => releaseLater(snapshot.today));
}

/** For a page showing this morning's recall: never pass the snapshot of a selected past date. */
export function useWorkCatchUp(snapshot: WorkBriefWake | null, reload: () => void) {
  useEffect(() => {
    if (snapshot) requestCatchUp(snapshot, reload);
  }, [snapshot, reload]);
}

const WAKE_TICK_MS = 60_000;
const WAKE_IDLE_MS = 5 * 60_000;
const WAKE_MIN_GAP_MS = 60_000;

/**
 * Catch up after the Mac sleeps through 08:00, from any page. A visible return
 * or a long gap between ticks (sleep) checks at once; otherwise at most one
 * read every five minutes, and never two at a time.
 */
export function useWorkBriefWake() {
  useEffect(() => {
    let reading = false, lastCheck = 0, lastTick = Date.now();
    const controller = new AbortController();
    const check = async (prompt: boolean) => {
      if (document.visibilityState !== 'visible' || reading) return;
      const since = Date.now() - lastCheck;
      if (since < WAKE_MIN_GAP_MS || (!prompt && since < WAKE_IDLE_MS)) return;
      reading = true; lastCheck = Date.now();
      try { requestCatchUp(await api.workBriefStatus(controller.signal), () => {}); } catch { /* Retry on the next visible check. */ }
      finally { reading = false; }
    };
    const onWake = () => void check(true);
    const tick = () => {
      const now = Date.now();
      const slept = now - lastTick > WAKE_TICK_MS * 3;
      lastTick = now;
      void check(slept);
    };
    void check(true);
    const interval = window.setInterval(tick, WAKE_TICK_MS);
    window.addEventListener('focus', onWake); document.addEventListener('visibilitychange', onWake);
    return () => { controller.abort(); window.clearInterval(interval); window.removeEventListener('focus', onWake); document.removeEventListener('visibilitychange', onWake); };
  }, []);
}

/** GitHub state words the dictionaries name; anything else is shown as GitHub wrote it. */
export type GithubWord = 'open' | 'closed' | 'merged';
export function githubWord(state: string | null): GithubWord | null {
  const value = state?.trim().toLowerCase();
  return value === 'open' || value === 'closed' || value === 'merged' ? value : null;
}
