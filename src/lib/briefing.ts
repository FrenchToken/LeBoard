import { boardTimezone } from '../../shared/board-settings';
import { useEffect } from 'react';
import { isObserver } from './uiTelemetry';
import type {
  NewsBrief, NewsCoverage, NewsEdition, NewsGroup, NewsInteractionKind, NewsItem, NewsReadingState, NewsSnapshot, NewsSourceView, NewsStory, NewsText,
} from '../../shared/news';
import type { Locale } from '../i18n/locale';
import { api, type ApiFailure } from '../api';
import { requestId } from './uuid';
import { useResource, useVisibleInterval, type Resource } from './hooks';

/*
 * Morning brief helpers. The server owns every outcome (idempotency, catch-up,
 * reading state); the client only reads it, asks, and says what it does not know.
 */

/** Editorial text in the interface language, the other one only if a version is missing. */
export const pick = (text: NewsText, locale: Locale) => (locale === 'fr' ? text.fr || text.en : text.en || text.fr);

/** Only http(s) links ever reach an anchor. */
export function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch { return null; }
}

export function domainOf(url: string | null | undefined): string | null {
  const safe = safeUrl(url);
  return safe ? new URL(safe).hostname.replace(/^www\./, '') : null;
}

const parisClockFormat = () => new Intl.DateTimeFormat('en-GB', { timeZone: boardTimezone(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** "HH:MM" in Paris time, comparable as a string with the schedule's times. */
export function parisClock(at: string): string | null {
  const time = Date.parse(at);
  return Number.isFinite(time) ? parisClockFormat().format(new Date(time)) : null;
}

/** A failed write whose outcome is unknown (no answer, or a server fault), as opposed to a clear refusal. */
export const isUnknownOutcome = (failure: ApiFailure) => failure.status === 0 || failure.status >= 500;

export interface CoverageCounts { counted: number; read: number; partial: number; failed: number; notQualified: number; suspended: number }

/** `not-qualified` and `suspended` sources are outside the denominator: an untested connector or a source stopped on purpose is not a failure. */
export function coverageCounts(coverage: NewsCoverage[]): CoverageCounts {
  const counts: CoverageCounts = { counted: 0, read: 0, partial: 0, failed: 0, notQualified: 0, suspended: 0 };
  for (const row of coverage) {
    if (row.state === 'not-qualified') { counts.notQualified += 1; continue; }
    if (row.state === 'suspended') { counts.suspended += 1; continue; }
    counts.counted += 1;
    if (row.state === 'read' || row.state === 'empty') counts.read += 1;
    else if (row.state === 'partial' || row.state === 'paywalled') counts.partial += 1;
    else counts.failed += 1;
  }
  return counts;
}

export const storyMinutes = (stories: NewsStory[]) => stories.reduce((total, story) => total + Math.max(0, story.readingMinutes), 0);

/** Failed or only partly read: what the Sources view asks to look at. Access limits and untested feeds are not problems. */
export const problemCount = (coverage: NewsCoverage[]) => coverage.filter(row => row.state === 'failed' || row.state === 'partial').length;

/**
 * Written before the news-only summary: its opening paragraph may describe
 * coverage rather than news, so it is kept for the Sources view only.
 */
export const isLegacyBrief = (brief: NewsBrief) =>
  brief.coverageNote === undefined && !brief.stories.some(story => story.priority !== undefined || story.takeaway !== undefined);

/** The line that leads the brief: the news-only lede, or, for an older brief, its first headlines. */
export function briefLead(brief: NewsBrief, locale: Locale): string | null {
  if (!isLegacyBrief(brief)) return pick(brief.lede, locale) || null;
  const headlines = brief.stories.slice(0, 2).map(story => pick(story.headline, locale)).filter(Boolean);
  return headlines.length ? headlines.join(' · ') : null;
}

const PRIORITY_RANK = { act: 0, know: 1, watch: 2 } as const;

/** Editor's order within each priority; stories without one keep their place after those with one. */
export function byPriority(stories: NewsStory[]): { story: NewsStory; index: number }[] {
  const rank = (story: NewsStory) => (story.priority ? PRIORITY_RANK[story.priority] ?? 3 : 3);
  return stories.map((story, index) => ({ story, index })).sort((x, y) => rank(x.story) - rank(y.story) || x.index - y.index);
}

const SCOPE_RANK: Record<NewsItem['scope'], number> = { full: 3, abstract: 2, excerpt: 1, headline: 0 };

/** When even the best-read item behind a story is an excerpt or a headline, say so next to it. */
export function thinEvidence(items: NewsItem[]): 'excerpt' | 'headline' | null {
  if (!items.length) return null;
  const best = items.reduce((top, item) => (SCOPE_RANK[item.scope] > SCOPE_RANK[top.scope] ? item : top));
  return best.scope === 'excerpt' || best.scope === 'headline' ? best.scope : null;
}

/** Groups that had sources to read and none was read: worth one line above the news. */
export function unreadGroups(coverage: NewsCoverage[], sources: NewsSourceView[]): NewsGroup[] {
  const groupOf = new Map(sources.map(source => [source.id, source.group]));
  const tally = new Map<NewsGroup, { counted: number; failed: number }>();
  for (const row of coverage) {
    const group = groupOf.get(row.sourceId);
    if (!group || row.state === 'not-qualified' || row.state === 'suspended') continue;
    const entry = tally.get(group) ?? { counted: 0, failed: 0 };
    entry.counted += 1;
    if (row.state === 'failed') entry.failed += 1;
    tally.set(group, entry);
  }
  return [...tally].filter(([, entry]) => entry.counted > 0 && entry.failed === entry.counted).map(([group]) => group);
}

/** Reading-state change a confirmed interaction implies, applied until a newer snapshot arrives. */
export function patchFor(kind: NewsInteractionKind, at: string): Partial<NewsReadingState> | null {
  switch (kind) {
    case 'saved': return { saved: true };
    case 'unsaved': return { saved: false };
    case 'done': return { done: true };
    case 'undone': return { done: false };
    case 'more': case 'less': case 'not-now': return { feedback: kind };
    case 'opened': return { openedAt: at };
    default: return null;
  }
}

export const EMPTY_READING = (targetId: string): NewsReadingState => ({ targetId, saved: false, done: false, feedback: null, openedAt: null });

/** Today's edition only when it carries today's date: an older one is never shown as today's. */
export function editionFor(snapshot: NewsSnapshot, date: string): NewsEdition | null {
  return snapshot.edition && snapshot.edition.date === date ? snapshot.edition : null;
}

/** An earlier successful edition, under its own date. */
export function earlierEdition(snapshot: NewsSnapshot, date: string): NewsEdition | null {
  if (snapshot.lastGood && snapshot.lastGood.date !== date && snapshot.lastGood.brief) return snapshot.lastGood;
  return null;
}

export function isRunning(snapshot: NewsSnapshot, edition: NewsEdition | null): boolean {
  return snapshot.running || edition?.status === 'running';
}

/** Reads the brief, faster while a run is in progress so its end shows up without a manual refresh. */
export function useBriefing(date: string | null, idleMs: number, targetId?:string): Resource<NewsSnapshot> {
  const resource = useResource(`briefing:${date ?? 'today'}:${targetId??''}`, (_key, signal) => api.briefing(date, signal,targetId));
  const data = resource.data;
  const running = data ? isRunning(data, editionFor(data, date ?? data.today)) : false;
  useVisibleInterval(resource.refresh, running ? 8_000 : idleMs);
  return resource;
}

/* Catch-up is asked at most once per day and tab, from whichever surface opens first. */
const asked = new Set<string>();
const ASKED_KEY = 'master-board.briefing.catch-up';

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
function requestCatchUp(snapshot: NewsSnapshot, reload: () => void) {
  // An observer (`?observer=1`) reads only: it never starts a run.
  if (isObserver()) return;
  if (snapshot.demo || !snapshot.catchUpDue || snapshot.running || !snapshot.preferences.enabled || alreadyAsked(snapshot.today)) return;
  markAsked(snapshot.today);
  api.briefingRun(requestId(), 'catch-up').then(receipt => { if (receipt.accepted || receipt.reason === 'complete') reload(); }, () => clearAsked(snapshot.today));
}

/**
 * When the server says today's edition is due and missing, ask once for the
 * same bounded run the schedule would have started. The server deduplicates;
 * the page simply re-reads afterwards.
 */
export function useCatchUp(snapshot: NewsSnapshot | null, reload: () => void) {
  useEffect(() => {
    if (snapshot) requestCatchUp(snapshot, reload);
  }, [snapshot, reload]);
}

/** Catch up when the board returns after sleep, including on Tickets, Agents or Usage. */
export function useMorningWake() {
  useEffect(() => {
    let reading = false, lastCheck = 0;
    const controller = new AbortController();
    const check = async () => {
      if (document.visibilityState !== 'visible' || reading || Date.now() - lastCheck < 30_000) return;
      reading = true; lastCheck = Date.now();
      try { requestCatchUp(await api.briefing(null, controller.signal), () => {}); } catch { /* Retry on the next visible check. */ }
      finally { reading = false; }
    };
    void check();
    const interval = window.setInterval(() => void check(), 60_000);
    window.addEventListener('focus', check); document.addEventListener('visibilitychange', check);
    return () => { controller.abort(); window.clearInterval(interval); window.removeEventListener('focus', check); document.removeEventListener('visibilitychange', check); };
  }, []);
}

const NEWS_DIAGNOSTICS: Record<string, NewsText> = {
  'source-unavailable': {en:'This source could not be reached.',fr:'Cette source n’a pas pu être consultée.'},
  'reader-error': {en:'The reader report failed validation.',fr:'Le rapport du lecteur n’a pas passé la validation.'},
  'index-unconfirmed': {en:'Reading the publication list was not confirmed.',fr:'La consultation de la liste des publications n’a pas été confirmée.'},
  'unconfirmed-link': {en:'A note was excluded because its page-open receipt was missing.',fr:'Une note a été exclue faute de preuve d’ouverture de sa page.'},
  'not-connected': {en:'This personal feed is not connected yet.',fr:'Ce fil personnel n’est pas encore connecté.'},
  'not-reported': {en:'The reader did not report this source.',fr:'Le lecteur n’a pas renseigné cette source.'},
  NEWS_MODEL_TIMEOUT: { en: 'The reader reached its time limit.', fr: 'Le lecteur a atteint sa limite de temps.' },
  NEWS_MODEL_UNAVAILABLE: { en: 'The native agent could not be started.', fr: 'L’agent natif n’a pas pu démarrer.' },
  NEWS_MODEL_FAILED: { en: 'The native agent did not finish successfully.', fr: 'L’agent natif n’a pas terminé correctement.' },
  NEWS_MODEL_MISMATCH: { en: 'The requested model was not confirmed.', fr: 'Le modèle demandé n’a pas été confirmé.' },
  NEWS_SOURCE_NOT_VISITED: { en: 'Opening this source could not be confirmed.', fr: 'L’ouverture de cette source n’a pas été confirmée.' },
  NEWS_INVALID_OUTPUT: { en: 'The report did not pass validation.', fr: 'Le rapport n’a pas passé la validation.' },
  NEWS_UNKNOWN_REFERENCE: { en: 'The summary cited an item absent from the reading notes.', fr: 'La synthèse citait un élément absent des notes de lecture.' },
  NEWS_NO_COVERAGE: { en: 'No source reading could be confirmed.', fr: 'Aucune lecture de source n’a été confirmée.' },
  NEWS_WORKER_EXITED: { en: 'The local job stopped before completion.', fr: 'Le traitement local s’est arrêté avant la fin.' },
  NEWS_WORKER_START_FAILED: { en: 'The local job could not start.', fr: 'Le traitement local n’a pas pu démarrer.' },
  NEWS_JOB_FAILED: { en: 'The local job failed. Its last successful edition is retained.', fr: 'Le traitement a échoué. La dernière édition réussie est conservée.' },
  NEWS_JOB_CANCELLED: { en: 'This run was stopped.', fr: 'Cette exécution a été arrêtée.' },
  NEWS_PAUSED: { en: 'Preparation was paused.', fr: 'La préparation a été mise en pause.' },
  NEWS_NOTE_TOO_LONG: { en: 'The reading note exceeded the summary limit.', fr: 'La note dépassait la limite du résumé.' },
  'Personal feeds await a qualified browser reading.': { en: 'Your feeds have not been read through the browser yet.', fr: 'Tes fils n’ont pas encore été lus depuis le navigateur.' },
  'Reader has not finished.': { en: 'The reader has not finished.', fr: 'Le lecteur n’a pas terminé.' },
};
export const newsDiagnostic = (text: string, locale: Locale): string => Object.hasOwn(NEWS_DIAGNOSTICS,text) ? pick(NEWS_DIAGNOSTICS[text],locale) : text;
export const newsWeeklyTime = (time: string, locale: Locale): string => locale === 'fr' ? time.replace(/^Sunday /,'Dimanche ') : time;
