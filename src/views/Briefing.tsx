import { Select } from '../components/Select';
import { newsDiagnostic, newsWeeklyTime } from '../lib/briefing';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft, ArrowRight, Bookmark, BookmarkCheck, BookPlus, Check, ChevronDown, CircleSlash, Clock, ExternalLink, Flame, LoaderCircle, MessageSquareQuote, Pause, Play, Radar, RefreshCw, SlidersHorizontal, Sparkles, TriangleAlert, Undo2,
} from 'lucide-react';
import {
  INTEL_CATEGORY_META, type IntelItem, type IntelRadarFilter, type IntelRadarSnapshot,
} from '../../shared/intel-radar';
import { NEWS_SECTIONS, NEWS_TOPICS } from '../../shared/news';
import { IntelSourcesDrawer } from '../components/IntelSourcesDrawer';
import { talkToAgentWithContext } from '../lib/t3SideChannelActions';
import { isObserver } from '../lib/uiTelemetry';
import '../styles/intel-radar.css';
import type {
  NewsAgentRun, NewsCoverage, NewsEdition, NewsGroup, NewsInteraction, NewsInteractionKind, NewsItem, NewsPreferences, NewsReadingState, NewsRunReceipt,
  NewsSnapshot, NewsSourceState, NewsSourceView, NewsStory, NewsWeeklyReview,
} from '../../shared/news';
import { api, isAbort, toFailure, type ApiFailure } from '../api';
import { Link, Redirect, paths } from '../router';
import { OutputVote } from '../components/OutputVote';
import { failureText, useI18n } from '../i18n';
import { numberFormat } from '../i18n/locale';
import { isTypingTarget, useNow } from '../lib/hooks';
import { middleTruncate } from '../lib/format';
import { requestId } from '../lib/uuid';
import {
  EMPTY_READING, coverageCounts, domainOf, earlierEdition, editionFor, isLegacyBrief, isRunning, isUnknownOutcome, parisClock, patchFor, pick,
  problemCount, safeUrl, thinEvidence, unreadGroups, useBriefing, useCatchUp,
} from '../lib/briefing';
import type { BriefingPanel } from '../router';
import { useWorkspace } from '../state/workspace';
import { usePublishPage } from '../lib/pageContext';
import { CopyButton } from '../components/Copy';

/*
 * The morning brief: a calm reading page first, its provenance second.
 * Every state comes from the server; a write is shown as done only once the
 * server confirms it, and an older edition always carries its own date.
 * The Brief view carries the news; coverage, failures and runs live in the
 * Sources view, one link away, never relabelled as read.
 */

const GROUPS: NewsGroup[] = ['releases', 'papers', 'engineering', 'clinical', 'analysis', 'community', 'personal'];
const READING_OPTIONS = [10, 15, 20, 30, 45, 60];
const FEEDBACK = ['more', 'less', 'not-now'] as const;
const ARCHIVE_SHOWN = 10;

/* ───────────── Interactions: confirmed by the server, retried with the same identity ───────────── */

type Slot = 'save' | 'done' | 'feedback';

interface Attempt {
  key: string; id: string; slot: Slot; editionId: string; targetId: string; kind: NewsInteractionKind;
  state: 'sending' | 'unknown' | 'refused'; failure: ApiFailure | null;
}

interface Actions {
  reading: (targetId: string) => NewsReadingState;
  attempt: (slot: Slot, targetId: string) => Attempt | undefined;
  send: (slot: Slot, editionId: string, targetId: string, kind: NewsInteractionKind) => void;
  retry: (attempt: Attempt) => void;
  dismiss: (attempt: Attempt) => void;
  /** Outbound link clicked: recorded quietly, never treated as a read. */
  opened: (editionId: string, itemId: string) => void;
  expanded: (editionId: string, storyId: string) => void;
}

interface Brief { actions: Actions; sources: Map<string, NewsSourceView>; snapshot: NewsSnapshot; day: string }

const BriefContext = createContext<Brief | null>(null);

function useBrief(): Brief {
  const value = useContext(BriefContext);
  if (!value) throw new Error('useBrief must be used inside the briefing view.');
  return value;
}

type Overrides = Record<string, { patch: Partial<NewsReadingState>; at: number }>;

function useInteractions(snapshot: NewsSnapshot | null, loadedAt: number | null, reload: () => void): Actions {
  const [attempts, setAttempts] = useState<Record<string, Attempt>>({});
  // Confirmed changes, applied only over a snapshot read before them.
  const [overrides, setOverrides] = useState<Overrides>({});
  const expandedSent = useRef(new Set<string>());
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const apply = useCallback((interaction: NewsInteraction) => {
    const patch = patchFor(interaction.kind, interaction.at);
    if (!patch) return false;
    setOverrides(previous => ({ ...previous, [interaction.targetId]: { patch: { ...previous[interaction.targetId]?.patch, ...patch }, at: Date.now() } }));
    return true;
  }, []);

  const post = useCallback((slot: Slot, editionId: string, targetId: string, kind: NewsInteractionKind, id: string) => {
    const key = `${slot}:${targetId}`;
    setAttempts(previous => ({ ...previous, [key]: { key, id, slot, editionId, targetId, kind, state: 'sending', failure: null } }));
    api.briefingEvent({ id, editionId, targetId, kind }).then(interaction => {
      if (!alive.current) return;
      setAttempts(previous => {
        if (previous[key]?.id !== id) return previous;
        const next = { ...previous };
        delete next[key];
        return next;
      });
      apply(interaction);
      reload();
    }, error => {
      if (!alive.current || isAbort(error)) return;
      const failure = toFailure(error);
      setAttempts(previous => previous[key]?.id !== id ? previous
        : { ...previous, [key]: { ...previous[key], state: isUnknownOutcome(failure) ? 'unknown' : 'refused', failure } });
    });
  }, [apply, reload]);

  const quiet = useCallback((editionId: string, targetId: string, kind: NewsInteractionKind) => {
    const id = requestId();
    const attempt = (retries: number) => {
      api.briefingEvent({ id, editionId, targetId, kind }).then(interaction => { if (alive.current) apply(interaction); }, error => {
        // One later retry with the same identity when the answer was lost; never a second record.
        if (retries > 0 && !isAbort(error) && isUnknownOutcome(toFailure(error))) window.setTimeout(() => attempt(retries - 1), 4_000);
      });
    };
    attempt(1);
  }, [apply]);

  const reading = useMemo(() => new Map((snapshot?.reading ?? []).map(state => [state.targetId, state])), [snapshot]);

  return useMemo<Actions>(() => ({
    reading: targetId => {
      const base = reading.get(targetId) ?? EMPTY_READING(targetId);
      const override = overrides[targetId];
      return override && (loadedAt === null || override.at > loadedAt) ? { ...base, ...override.patch } : base;
    },
    attempt: (slot, targetId) => attempts[`${slot}:${targetId}`],
    send: (slot, editionId, targetId, kind) => post(slot, editionId, targetId, kind, requestId()),
    retry: attempt => post(attempt.slot, attempt.editionId, attempt.targetId, attempt.kind, attempt.id),
    dismiss: attempt => {
      setAttempts(previous => {
        const next = { ...previous };
        delete next[attempt.key];
        return next;
      });
      reload();
    },
    opened: (editionId, itemId) => quiet(editionId, itemId, 'opened'),
    expanded: (editionId, storyId) => {
      const key = `${editionId}:${storyId}`;
      if (expandedSent.current.has(key)) return;
      expandedSent.current.add(key);
      quiet(editionId, storyId, 'expanded');
    },
  }), [reading, overrides, loadedAt, attempts, post, quiet, reload]);
}

/* ───────────── Preferences ───────────── */

type PrefField = 'enabled' | 'includeConversations' | 'readingMinutes';
type PrefError = { kind: 'unknown' } | { kind: 'refused'; failure: ApiFailure };

interface Prefs {
  value: NewsPreferences | null;
  pending: PrefField | null;
  error: PrefError | null;
  change: (field: PrefField, patch: Partial<Pick<NewsPreferences, PrefField>>) => void;
}

function usePreferences(snapshot: NewsSnapshot | null, loadedAt: number | null, reload: () => void): Prefs {
  const [override, setOverride] = useState<{ value: NewsPreferences; at: number } | null>(null);
  const [pending, setPending] = useState<PrefField | null>(null);
  const [error, setError] = useState<PrefError | null>(null);
  const change = useCallback((field: PrefField, patch: Partial<Pick<NewsPreferences, PrefField>>) => {
    setPending(field);
    setError(null);
    api.briefingPreferences(patch).then(value => {
      setOverride({ value, at: Date.now() });
      setPending(null);
      reload();
    }, failure => {
      const known = toFailure(failure);
      setError(isUnknownOutcome(known) ? { kind: 'unknown' } : { kind: 'refused', failure: known });
      setPending(null);
      // Whatever happened, the setting shown comes from a fresh read.
      reload();
    });
  }, [reload]);
  const value = override && (loadedAt === null || override.at > loadedAt) ? override.value : snapshot?.preferences ?? null;
  return { value, pending, error, change };
}

/* ───────────── Page ───────────── */

/**
 * For the assistant's page line: the edition this page actually shows (today's
 * when it has a brief, else the last good one shown under it; on Sources, the
 * one covered), never the latest, with its attempt. Story headlines serve
 * labels only; the selected story comes from the address.
 */
function usePublishBriefing(data: NewsSnapshot | null, date: string | null, panel: BriefingPanel, storyId: string | null) {
  const { t, f, locale } = useI18n();
  const day = data ? date ?? data.today : null;
  const own = data && day ? editionFor(data, day) : null;
  const earlier = data && day === data.today && !own?.brief ? earlierEdition(data, day) : null;
  const shown = panel === 'sources' ? own ?? earlier : own?.brief ? own : earlier ?? own;
  usePublishPage(
    { kind: 'briefing', requestedDate: date, editionId: shown?.id ?? null, editionAttempt: shown?.attempt ?? null, panel, storyId },
    shown && day ? t.companion.page.edition(f.longDay(shown.date), shown.date !== day) : null,
    shown ? Object.fromEntries((shown.brief?.stories ?? []).map(story => [story.id, pick(story.headline, locale)])) : null,
  );
}

export function BriefingView({ date, panel = 'brief',targetId }: { date: string | null; panel?: BriefingPanel;targetId?:string }) {
  const resource = useBriefing(date, 60_000,targetId);
  const { t, f } = useI18n();
  const now = useNow();
  const b = t.briefing;
  const data = resource.data;
  useCatchUp(date === null ? data : null, resource.reload);
  const actions = useInteractions(data, resource.loadedAt, resource.reload);
  const prefs = usePreferences(data, resource.loadedAt, resource.reload);
  useStoryKeys();
  useHashTarget(data !== null, `${date}:${panel}:${targetId??''}:${data?.edition?.attempt??''}`);
  usePublishBriefing(data, date, panel, targetId ?? null);
  const sources = useMemo(() => new Map((data?.sources ?? []).map(source => [source.id, source])), [data]);

  if (date && data && date === data.today && !targetId) return <Redirect to={panel === 'sources' ? paths.briefingSources() : paths.briefing()} />;

  if (!data) {
    return (
      <div className="view view--scroll matin">
        <div className="matin__inner">
          <header className="matin__mast">
            <p className="matin__eyebrow">{b.eyebrow}</p>
            <h1 className="matin__date">{date ? f.longDay(date) : f.longDate(new Date(now))}</h1>
          </header>
          {resource.error ? (
            <div className="calm" role="alert">
              <p>{b.loadFailed(failureText(resource.error, t))}</p>
              <button type="button" className="btn btn--secondary btn--sm" onClick={resource.reload}>{t.common.retry}</button>
            </div>
          ) : (
            <p className="matin__loading" role="status"><LoaderCircle size={15} className="spin" aria-hidden="true" />{b.loading}</p>
          )}
        </div>
      </div>
    );
  }

  const day = date ?? data.today;
  const isToday = day === data.today;
  const edition = editionFor(data, day);
  const earlier = isToday && !edition?.brief ? earlierEdition(data, day) : null;
  const running = isToday && isRunning(data, edition);
  const brief: Brief = { actions, sources, snapshot: data, day };
  // The edition whose sources are discussed: today's, even without a brief; else the one shown below it.
  const covered = edition ?? earlier;

  return (
    <BriefContext.Provider value={brief}>
      <div className="view view--scroll matin">
        <div className="matin__inner">
          <header className="matin__mast">
            <p className="matin__eyebrow">
              {b.eyebrow}
              {data.demo && <span className="tag tag--warn" title={b.demoTitle}>{b.demo}</span>}
            </p>
            <h1 className="matin__date">{f.longDay(day)}</h1>
            {!isToday && (
              <p className="matin__archive">
                <strong>{b.archive}.</strong> {b.archiveText}{' '}
                <Link to={panel === 'sources' ? paths.briefingSources() : paths.briefing()} className="matin__back"><ArrowLeft size={13} aria-hidden="true" />{b.backToday}</Link>
              </p>
            )}
            {targetId && data.edition && data.lastGood?.date===data.edition.date && data.edition.attempt!==data.lastGood.attempt && <p className="matin__archive">{b.savedVersion} · <Link to={paths.briefing()}>{b.backToday}</Link></p>}
            <BriefBar edition={covered} panel={panel} targetId={targetId} />
          </header>

          {resource.error && (
            <p className="matin__warn" role="status">
              <TriangleAlert size={14} aria-hidden="true" />
              {b.refreshFailed(failureText(resource.error, t), resource.loadedAt ? f.clockTime(new Date(resource.loadedAt).toISOString()) : '—')}
              <button type="button" className="btn btn--ghost btn--sm" onClick={resource.reload}>{t.common.retry}</button>
            </p>
          )}

          <div className="matin__layout">
            {panel === 'sources' ? (
              <div className="matin__main matin__main--sources">
                <SourcesPanel edition={covered} />
              </div>
            ) : (
              <div className="matin__main">
                {isToday && <LiveIntelRadarSection />}
                {edition?.brief ? <EditionBody edition={edition} />
                  : isToday ? <TodayState edition={edition} running={running} prefs={prefs} reload={resource.reload} />
                    : <ArchiveMissing edition={edition} />}
                {earlier && <EditionBody edition={earlier} earlier />}
                {isToday && !edition?.brief && !earlier && <p className="matin__none">{b.noLastGood}</p>}
                <Weekly review={data.weekly} reload={resource.reload} />
                <Archive />
              </div>
            )}
            <aside className="matin__rail" aria-label={b.eyebrow}>
              <Queue />
              <Settings prefs={prefs} />
            </aside>
          </div>
          <p className="matin__keys">{b.keys}</p>
        </div>
      </div>
    </BriefContext.Provider>
  );
}

/** j / k move between stories, outside fields and dialogs. */
function useStoryKeys() {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'j' && event.key !== 'k') return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || isTypingTarget(event.target)) return;
      if (document.querySelector('dialog[open]')) return;
      const stories = [...document.querySelectorAll<HTMLElement>('.story')];
      if (!stories.length) return;
      const current = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>('.story') : null;
      let index = current ? stories.indexOf(current) : -1;
      if (index < 0) {
        const below = stories.findIndex(story => story.getBoundingClientRect().top > 24);
        index = event.key === 'j' ? (below < 0 ? stories.length - 1 : below) : Math.max(0, (below < 0 ? stories.length : below) - 1);
      } else {
        index = Math.min(stories.length - 1, Math.max(0, index + (event.key === 'j' ? 1 : -1)));
      }
      event.preventDefault();
      const target = stories[index];
      const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** A link to a story (or a source) in another view lands on it once that edition is loaded; a source opens. */
function useHashTarget(ready: boolean, view: string) {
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

/* ───────────── An edition with its brief ───────────── */

function EditionBody({ edition, earlier = false }: { edition: NewsEdition; earlier?: boolean }) {
  const { t, f } = useI18n();
  const b = t.briefing;
  const brief = edition.brief;
  const items = useMemo(() => new Map(edition.items.map(item => [item.id, item])), [edition]);
  if (!brief) return null;
  const stories = brief.stories;
  // An older opening may describe coverage: it stays in Sources, and the stories lead instead.
  const legacy = isLegacyBrief(brief);
  const summarised = stories.length > 1 || stories.some(story => story.takeaway !== undefined);
  const also = brief.alsoNoted.map(id => items.get(id)).filter((item): item is NewsItem => item !== undefined);
  // #266: an edition written in the five fixed sections reads section by section; older editions keep their stories.
  const sectioned = stories.some(story => story.section !== undefined);
  // #276: the day's headlines lead, each with its long explanation; the sections hold the other entries.
  const headlines = sectioned ? (brief.headlines ?? []).filter(id => stories.some(story => story.id === id)) : [];

  return (
    <section className={`edition${earlier ? ' edition--earlier' : ''}`} aria-label={earlier ? `${b.lastGood} · ${f.longDay(edition.date)}` : undefined}>
      {earlier && (
        <header className="edition__earlier">
          <p className="edition__earlier-label"><Clock size={13} aria-hidden="true" />{b.lastGood}</p>
          <h2 className="edition__earlier-date">{f.longDay(edition.date)}</h2>
          <p className="edition__earlier-note">{b.lastGoodNote}</p>
        </header>
      )}
      {!legacy && <Lede edition={edition} />}

      {sectioned && <NotRead edition={edition} />}
      {stories.length === 0 ? (
        <div className="edition__quiet">
          <p className="edition__quiet-title">{b.quietTitle}</p>
          <p>{b.quietText}</p>
        </div>
      ) : !sectioned && summarised && <KeyNews edition={edition} items={items} />}

      {headlines.length > 0 && <Headlines edition={edition} items={items} ids={headlines} />}
      {sectioned && <Sections edition={edition} items={items} skip={headlines} />}
      {!sectioned && stories.length > 0 && (
        <div className="stories">
          {stories.map((story, index) => <Story key={story.id} story={story} index={index} edition={edition} items={items} />)}
          <p className="stories__hint">{b.feedbackHint}</p>
        </div>
      )}

      {also.length > 0 && (
        <section className="also" aria-labelledby={`also-${edition.id}`}>
          <h2 id={`also-${edition.id}`} className="section-title">{b.alsoNoted}</h2>
          <p className="section-note">{b.alsoNotedNote}</p>
          <ul className="also__list">
            {also.map(item => (
              <li key={item.id} className="also__item">
                <SourceRef item={item} editionId={edition.id} />
                {item.note && <p className="also__note" lang="en">{item.note}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="ovote-bar"><OutputVote kind="morning-brief" id={edition.id} version={String(edition.attempt)} /></div>
    </section>
  );
}

/** Partial edition: the sources that failed, named once and quietly; the Sources view has the details. */
function NotRead({ edition }: { edition: NewsEdition }) {
  const { t } = useI18n();
  const { sources, snapshot, day } = useBrief();
  const failed = edition.coverage.filter(c => c.state === 'failed').map(c => sources.get(c.sourceId)?.name ?? c.sourceId);
  if (!failed.length) return null;
  const shown = failed.slice(0, 4);
  return (
    <p className="brief__notread" data-brief-notread>
      {t.briefing.notRead(shown, failed.length - shown.length)}{' '}
      <Link to={paths.briefingSources(day === snapshot.today ? null : day)}>{t.briefing.panelSources}</Link>
    </p>
  );
}

/** The five fixed sections, in order; an empty section is left out. */
function Sections({ edition, items, skip = [] }: { edition: NewsEdition; items: Map<string, NewsItem>; skip?: string[] }) {
  const { t } = useI18n();
  const b = t.briefing;
  const stories = (edition.brief?.stories ?? []).filter(story => !skip.includes(story.id));
  let index = 0;
  return (
    <div className="brief__sections">
      {NEWS_SECTIONS.map(section => {
        const entries = stories.filter(story => story.section === section);
        if (!entries.length) return null;
        const titleId = `section-${edition.id}-${section}`;
        return (
          <section key={section} className={`brief__section brief__section--${section}`} aria-labelledby={titleId} data-brief-section={section}>
            <header className="brief__section-head">
              <h2 id={titleId} className="brief__section-title">{b.briefSections[section]}</h2>
              <p className="brief__section-note">{b.briefSectionNotes[section]}</p>
            </header>
            {entries.map(story => <Entry key={story.id} story={story} index={index++} edition={edition} items={items} />)}
          </section>
        );
      })}
      <p className="stories__hint">{b.feedbackHint}</p>
    </div>
  );
}

/** The Tutor's link wins; without his answer, the Board's own match shows, quieter. "none" shows nothing. */
function LearnLine({ story, edition }: { story: NewsStory; edition: NewsEdition }) {
  const { t } = useI18n();
  const b = t.briefing;
  const tutor = edition.tutorLinks?.[story.id];
  if (tutor?.kind === 'none') return null;
  if (tutor) {
    const href = tutor.kind === 'skill' ? paths.progres(tutor.id) : tutor.kind === 'concept' ? paths.savoir(tutor.id) : null;
    return (
      <p className="entry__learn" title={b.learnTutor} data-learn="tutor">
        <span aria-hidden="true">→ </span>{href ? <Link to={href}>{tutor.label}</Link> : tutor.label}
      </p>
    );
  }
  const guesses = story.learnLinks ?? [];
  if (!guesses.length) return null;
  return (
    <p className="entry__learn entry__learn--guess" title={b.learnGuess} data-learn="guess">
      <span aria-hidden="true">→ </span>
      {guesses.map((link, i) => (
        <span key={link.kind + link.id}>{i > 0 && ', '}<Link to={link.kind === 'skill' ? paths.progres(link.id) : paths.savoir(link.id)}>{link.label}</Link></span>
      ))}
    </p>
  );
}

/** One entry: its headline, its dated source link, what changed, why it matters, and its course or skill. */
function Entry({ story, index, edition, items }: { story: NewsStory; index: number; edition: NewsEdition; items: Map<string, NewsItem> }) {
  const { t, locale } = useI18n();
  const { actions } = useBrief();
  const b = t.briefing;
  const state = actions.reading(story.id);
  const linked = story.itemIds.map(id => items.get(id)).filter((item): item is NewsItem => item !== undefined);
  const next = pick(story.nextStep, locale), tradeoff = story.tradeoff ? pick(story.tradeoff, locale) : '';
  const headingId = `story-${story.id}-title`;
  return (
    <article className={`story entry${state.done ? ' is-done' : ''}`} id={`story-${story.id}`} tabIndex={-1} aria-labelledby={headingId} data-entry={story.section}>
      <h3 className="entry__headline" id={headingId}>
        <span className="story__num" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
        {pick(story.headline, locale)}
      </h3>
      {linked.length > 0 && <ul className="entry__sources">{linked.map(item => <li key={item.id}><SourceRef item={item} editionId={edition.id} /></li>)}</ul>}
      <div className="entry__body">
        <p><span className="story__label">{b.whatChanged}</span>{pick(story.whatChanged, locale)}</p>
        <p><span className="story__label">{b.whyItMatters}</span>{pick(story.whyItMatters, locale)}</p>
        {tradeoff && <p><span className="story__label">{b.tradeoff}</span>{tradeoff}</p>}
        {story.section === 'try' && next && <p className="story__next"><span className="story__label">{b.firstStep}</span>{next}</p>}
      </div>
      <LearnLine story={story} edition={edition} />
      <RoleNotes story={story} edition={edition} />
      <StoryActions story={story} editionId={edition.id} state={state} />
      {linked.length > 0 && (
        <details className="story__details" onToggle={event => { if (event.currentTarget.open) actions.expanded(edition.id, story.id); }}>
          <summary>{b.details}</summary>
          <p className="story__details-note">{b.detailsNote}</p>
          {linked.map(item => <ItemNotes key={item.id} item={item} />)}
        </details>
      )}
    </article>
  );
}

/**
 * The day's headlines (#276), most important first. A row opens in place, with no navigation: the long explanation,
 * the source link, and the Coach's and the Tutor's notes. Only the opened row grows; nothing above it moves.
 */
function Headlines({ edition, items, ids }: { edition: NewsEdition; items: Map<string, NewsItem>; ids: string[] }) {
  const { t, locale } = useI18n();
  const { actions } = useBrief();
  const b = t.briefing;
  const stories = new Map((edition.brief?.stories ?? []).map(story => [story.id, story]));
  const [open, setOpen] = useState<Set<string>>(() => {
    try { const hash = decodeURIComponent(window.location.hash.slice(1)); return new Set(ids.filter(id => hash === `story-${id}`)); } catch { return new Set(); }
  });
  const toggle = (id: string) => setOpen(prior => {
    const next = new Set(prior);
    if (next.has(id)) next.delete(id); else { next.add(id); actions.expanded(edition.id, id); }
    return next;
  });
  const titleId = `headlines-${edition.id}`;
  return (
    <section className="headlines" aria-labelledby={titleId} data-brief-headlines>
      <header className="headlines__head">
        <h2 id={titleId} className="headlines__title">{b.headlines}</h2>
        <p className="headlines__note">{b.headlinesNote}</p>
      </header>
      <ol className="headlines__list">
        {ids.map((id, index) => {
          const story = stories.get(id);
          if (!story) return null;
          const linked = story.itemIds.map(itemId => items.get(itemId)).filter((item): item is NewsItem => item !== undefined);
          const isOpen = open.has(id), state = actions.reading(id), panelId = `headline-${id}-panel`;
          const explanation = story.explanation ? pick(story.explanation, locale) : '';
          return (
            <li key={id} id={`story-${id}`} tabIndex={-1} className={`headline${isOpen ? ' is-open' : ''}${state.done ? ' is-done' : ''}`} data-headline={id}>
              <button type="button" className="headline__row" aria-expanded={isOpen} aria-controls={panelId} title={isOpen ? b.headlineClose : b.headlineOpen} onClick={() => toggle(id)}>
                <span className="headline__num" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                <span className="headline__text">
                  <span className="headline__title">{pick(story.headline, locale)}</span>
                  <span className="headline__take">{pick(story.whatChanged, locale)}</span>
                </span>
                <ChevronDown className="headline__chevron" size={18} aria-hidden="true" />
              </button>
              {isOpen && (
                <div className="headline__panel" id={panelId} data-headline-panel>
                  {linked.length > 0 && <ul className="entry__sources">{linked.map(item => <li key={item.id}><SourceRef item={item} editionId={edition.id} /></li>)}</ul>}
                  {explanation
                    ? <div className="headline__explanation" data-explanation>{explanation.split(/\n\s*\n/).map((part, i) => <p key={i}>{part.trim()}</p>)}</div>
                    : (
                      <div className="entry__body">
                        <p className="headline__missing">{b.explanationMissing}</p>
                        <p><span className="story__label">{b.whyItMatters}</span>{pick(story.whyItMatters, locale)}</p>
                      </div>
                    )}
                  <RoleNotes story={story} edition={edition} />
                  <LearnLine story={story} edition={edition} />
                  <StoryActions story={story} editionId={edition.id} state={state} />
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** The Coach's and the Tutor's triage of an entry (#276): importance for him and how it fits. */
function RoleNotes({ story, edition }: { story: NewsStory; edition: NewsEdition }) {
  const { t } = useI18n();
  const b = t.briefing;
  const notes = edition.roleNotes?.[story.id];
  const rows = (['coach', 'tutor'] as const).flatMap(role => notes?.[role] ? [{ role, note: notes[role]! }] : []);
  if (!rows.length) return null;
  return (
    <ul className="rolenotes" data-role-notes>
      {rows.map(({ role, note }) => (
        <li key={role} className="rolenote" data-role-note={role}>
          <span className="rolenote__role">{b.roleNotes[role]}</span>
          <span className={`rolenote__level rolenote__level--${note.importance}`} title={b.noteImportanceHint}>{b.noteImportance[note.importance]}</span>
          <span className="rolenote__text">{note.integrate}</span>
        </li>
      ))}
    </ul>
  );
}

function Lede({ edition }: { edition: NewsEdition }) {
  const { locale } = useI18n();
  if (!edition.brief) return null;
  const text = pick(edition.brief.lede, locale);
  return text ? <p className="edition__lede">{text}</p> : null;
}

/**
 * What matters this morning, in priority order: each headline with why to
 * care. An older brief without takeaways leads with its own story summaries.
 */
function KeyNews({ edition, items }: { edition: NewsEdition; items: Map<string, NewsItem> }) {
  const { t, locale } = useI18n();
  const { actions } = useBrief();
  const b = t.briefing;
  const titleId = `keynews-${edition.id}`;
  return (
    <section className="keynews" aria-labelledby={titleId}>
      <h2 id={titleId} className="keynews__title">{b.keyNews}</h2>
      <ol className="keynews__list">
        {(edition.brief?.stories ?? []).map((story, index) => {
          const state = actions.reading(story.id);
          const takeaway = story.takeaway ? pick(story.takeaway, locale) : '';
          const linked = story.itemIds.map(id => items.get(id)).filter((item): item is NewsItem => item !== undefined);
          const thin = thinEvidence(linked);
          return (
            <li key={story.id} className={`keynews__item${state.done ? ' is-done' : ''}`}>
              <span className="keynews__num" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
              <div className="keynews__body">
                <p className="keynews__head">
                  {story.priority && (
                    <span className={`prio prio--${story.priority}`} title={b.priorityHint[story.priority]}>{b.priority[story.priority]}</span>
                  )}
                  <a href={`#story-${encodeURIComponent(story.id)}`} className="keynews__headline">{pick(story.headline, locale)}</a>
                </p>
                {takeaway
                  ? <p className="keynews__take">{takeaway}</p>
                  : (
                    <p className="keynews__take keynews__take--summary">
                      {pick(story.whatChanged, locale)}{' '}
                      <span className="keynews__why"><span className="keynews__label">{b.whyItMatters}.</span> {pick(story.whyItMatters, locale)}</span>
                    </p>
                  )}
                <p className="keynews__meta">
                  {thin && <span className={`src__scope src__scope--${thin}`} title={b.thinEvidence}>{b.scope[thin]}</span>}
                  <span>{b.depth[story.depth]} · {b.minutes(story.readingMinutes)}</span>
                  {state.saved && <span className="keynews__mark"><Bookmark size={12} aria-hidden="true" />{b.saved}</span>}
                  {state.done && <span className="keynews__mark"><Check size={12} aria-hidden="true" />{b.done}</span>}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Brief | Sources, and one compact line on freshness and coverage. */
function BriefBar({ edition, panel, targetId }: { edition: NewsEdition | null; panel: BriefingPanel; targetId?:string }) {
  const { t, f } = useI18n();
  const { snapshot, day } = useBrief();
  const b = t.briefing;
  const param = day === snapshot.today ? null : day;
  const problems = edition ? problemCount(edition.coverage) : 0;
  const counts = edition ? coverageCounts(edition.coverage) : null;
  const gaps = edition && panel === 'brief' ? unreadGroups(edition.coverage, snapshot.sources) : [];
  const status = edition && counts ? [
    edition.date !== day ? b.editionOf(f.shortDay(edition.date)) : null,
    edition.finishedAt ? b.compiled(f.clockTime(edition.finishedAt)) : null,
    counts.counted ? b.sourcesRead(counts.read, counts.counted) : null,
    problems ? b.problems(problems) : null,
    counts.suspended ? b.suspendedSources(counts.suspended) : null,
    counts.notQualified ? b.notConnected(counts.notQualified) : null,
  ].filter(Boolean).join(' · ') : '';
  const partial = edition?.status === 'partial';
  const statusBody = (
    <>
      {partial && <span className="matin__partial" title={b.partialHint}><TriangleAlert size={12} aria-hidden="true" />{b.partialChip}</span>}
      <span>{status}</span>
    </>
  );
  return (
    <>
      <div className="matin__bar">
        <nav className="matin__tabs" aria-label={b.panels}>
          <Link to={paths.briefing(param,targetId)} className="matin__tab" aria-current={panel === 'brief' ? 'page' : undefined}>{b.panelBrief}</Link>
          <Link to={paths.briefingSources(param,null,targetId)} className="matin__tab" aria-current={panel === 'sources' ? 'page' : undefined}>
            {b.panelSources}
            {problems > 0 && <span className="matin__count" title={b.problemsTitle}><span aria-hidden="true">{problems}</span><span className="sr-only">{`, ${b.problems(problems)}`}</span></span>}
          </Link>
        </nav>
        {status && (panel === 'brief'
          ? <Link to={paths.briefingSources(param,null,targetId)} className={`matin__status${partial || problems ? ' is-warn' : ''}`}>{statusBody}<ArrowRight size={12} aria-hidden="true" /></Link>
          : <p className={`matin__status${partial || problems ? ' is-warn' : ''}`}>{statusBody}</p>)}
      </div>
      {gaps.length > 0 && (
        <p className="matin__gap">
          <TriangleAlert size={13} aria-hidden="true" />
          <span>{b.gap(gaps.map(group => b.groups[group]).join(', '))}</span>
          <Link to={paths.briefingSources(param,null,targetId)}>{b.gapLink}</Link>
        </p>
      )}
    </>
  );
}

function Story({ story, index, edition, items }: { story: NewsStory; index: number; edition: NewsEdition; items: Map<string, NewsItem> }) {
  const { t, locale } = useI18n();
  const { actions } = useBrief();
  const b = t.briefing;
  const state = actions.reading(story.id);
  const linked = story.itemIds.map(id => items.get(id)).filter((item): item is NewsItem => item !== undefined);
  const missing = story.itemIds.length - linked.length;
  const next = pick(story.nextStep, locale);
  const headingId = `story-${story.id}-title`;

  return (
    <article className={`story${state.done ? ' is-done' : ''}`} id={`story-${story.id}`} tabIndex={-1} aria-labelledby={headingId}>
      <p className="story__kicker">
        <span className="story__num" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
        {story.topics.map(topic => <span key={topic} className="story__topic">{b.topics[topic]}</span>)}
        <span className={`story__depth story__depth--${story.depth}`}>{b.depth[story.depth]} · {b.minutes(story.readingMinutes)}</span>
      </p>
      <h2 className="story__headline" id={headingId}>{pick(story.headline, locale)}</h2>
      <div className="story__body">
        <p><span className="story__label">{b.whatChanged}</span>{pick(story.whatChanged, locale)}</p>
        <p><span className="story__label">{b.whyItMatters}</span>{pick(story.whyItMatters, locale)}</p>
        {next && <p className="story__next"><span className="story__label">{b.nextStep}</span>{next}</p>}
      </div>

      {linked.length > 0 && (
        <div className="story__sources">
          <p className="story__sources-title">{b.sources}</p>
          <ul>{linked.map(item => <li key={item.id}><SourceRef item={item} editionId={edition.id} /></li>)}</ul>
        </div>
      )}
      {missing > 0 && <p className="story__missing">{b.missingItems(missing)}</p>}

      <StoryActions story={story} editionId={edition.id} state={state} />

      {linked.length > 0 && (
        <details className="story__details" onToggle={event => { if (event.currentTarget.open) actions.expanded(edition.id, story.id); }}>
          <summary>{b.details}</summary>
          <p className="story__details-note">{b.detailsNote}</p>
          {linked.map(item => <ItemNotes key={item.id} item={item} />)}
        </details>
      )}
    </article>
  );
}

function SourceRef({ item, editionId }: { item: NewsItem; editionId: string }) {
  const { t, f } = useI18n();
  const { actions, sources } = useBrief();
  const now = useNow();
  const b = t.briefing;
  const href = safeUrl(item.url);
  const domain = domainOf(item.url);
  const source = sources.get(item.sourceId);
  const openedAt = actions.reading(item.id).openedAt;
  const onOpen = () => actions.opened(editionId, item.id);
  return (
    <div className="src">
      <p className="src__line">
        <span className={`src__kind src__kind--${item.kind}`}>{b.kinds[item.kind]}</span>
        {href ? (
          <a className="src__title" href={href} target="_blank" rel="noreferrer noopener" onClick={onOpen} onAuxClick={event => { if (event.button === 1) onOpen(); }}>
            {item.title}<ExternalLink size={12} aria-hidden="true" />
          </a>
        ) : <span className="src__title src__title--plain" title={b.invalidLink}>{item.title}</span>}
      </p>
      <p className="src__meta">
        <span>{source?.name ?? b.unknownSource}</span>
        {domain && <span className="src__domain">{domain}</span>}
        <span className={`src__scope src__scope--${item.scope}`} title={b.scopeHint[item.scope]}>{b.scope[item.scope]}</span>
        <span>
          {item.publishedAt
            ? <time dateTime={item.publishedAt} title={f.fullDateTime(item.publishedAt)}>{b.published(f.relativeTime(item.publishedAt, now))}</time>
            : b.publishedUnknown}
          {' · '}
          <time dateTime={item.observedAt} title={f.fullDateTime(item.observedAt)}>{b.seen(f.relativeTime(item.observedAt, now))}</time>
        </span>
        {openedAt && <span className="src__opened" title={b.openedTitle(f.fullDateTime(openedAt))}>{b.opened}</span>}
      </p>
    </div>
  );
}

function ItemNotes({ item }: { item: NewsItem }) {
  const { t } = useI18n();
  const { sources } = useBrief();
  const b = t.briefing;
  return (
    <div className="note">
      <p className="note__title">{sources.get(item.sourceId)?.name ?? b.unknownSource} · {item.title}</p>
      {item.note && <p className="note__text" lang="en">{item.note}</p>}
      {item.claims.length > 0 && (
        <ul className="claims">
          {item.claims.map((claim, index) => (
            <li key={index} className={`claim claim--${claim.basis}`}>
              <span className="claim__basis" title={claim.basis === 'stated-by-source' ? b.statedHint : b.inferenceHint}>
                {claim.basis === 'stated-by-source' ? b.stated : b.inference}
              </span>
              <span className="claim__text" lang="en">{claim.text}</span>
            </li>
          ))}
        </ul>
      )}
      {item.caveats.length > 0 && (
        <div className="note__caveats">
          <p className="note__label">{b.caveats}</p>
          <ul lang="en">{item.caveats.map((caveat, index) => <li key={index}>{caveat}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

function StoryActions({ story, editionId, state }: { story: NewsStory; editionId: string; state: NewsReadingState }) {
  const { t } = useI18n();
  const { actions } = useBrief();
  const b = t.briefing;
  const save = actions.attempt('save', story.id);
  const done = actions.attempt('done', story.id);
  const feedback = actions.attempt('feedback', story.id);
  const label = { more: b.more, less: b.less, 'not-now': b.notNow };
  return (
    <div className="story__actions">
      <div className="story__marks">
        <button type="button" className={`mark${state.saved ? ' is-on' : ''}`} aria-pressed={state.saved} aria-busy={save?.state === 'sending'}
          disabled={save?.state === 'sending'} title={state.saved ? b.unsaveTitle : undefined}
          onClick={() => actions.send('save', editionId, story.id, state.saved ? 'unsaved' : 'saved')}>
          {save?.state === 'sending' ? <LoaderCircle size={14} className="spin" aria-hidden="true" />
            : state.saved ? <BookmarkCheck size={14} aria-hidden="true" /> : <Bookmark size={14} aria-hidden="true" />}
          {state.saved ? b.saved : b.save}
        </button>
        <button type="button" className={`mark${state.done ? ' is-on' : ''}`} aria-pressed={state.done} aria-busy={done?.state === 'sending'}
          disabled={done?.state === 'sending'} title={state.done ? b.undoneTitle : undefined}
          onClick={() => actions.send('done', editionId, story.id, state.done ? 'undone' : 'done')}>
          {done?.state === 'sending' ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
          {state.done ? b.done : b.markDone}
        </button>
      </div>
      <div className="feedback" role="group" aria-label={b.feedback} title={b.feedbackHint}>
        {FEEDBACK.map(kind => (
          <button key={kind} type="button" className="feedback__item" aria-pressed={state.feedback === kind}
            disabled={feedback?.state === 'sending'} aria-disabled={state.feedback===kind||undefined}
            onClick={() => {if(state.feedback!==kind&&feedback?.state!=='sending')actions.send('feedback', editionId, story.id, kind);}}>
            {feedback?.state === 'sending' && feedback.kind === kind && <LoaderCircle size={12} className="spin" aria-hidden="true" />}
            {label[kind]}
          </button>
        ))}
      </div>
      <AttemptNote attempt={save} />
      <AttemptNote attempt={done} />
      <AttemptNote attempt={feedback} />
    </div>
  );
}

/** Only failures speak: the outcome is unknown (retry with the same identity) or refused. */
function AttemptNote({ attempt }: { attempt: Attempt | undefined }) {
  const { t } = useI18n();
  const { actions } = useBrief();
  const b = t.briefing;
  if (!attempt || attempt.state === 'sending') return null;
  return (
    <p className="attempt" role="alert">
      <TriangleAlert size={13} aria-hidden="true" />
      <span>{attempt.state === 'unknown' || !attempt.failure ? b.notConfirmed : b.refused(failureText(attempt.failure, t))}</span>
      {attempt.state === 'unknown' && (
        <button type="button" className="btn btn--ghost btn--sm" title={b.retrySameTitle} onClick={() => actions.retry(attempt)}>
          <RefreshCw size={12} aria-hidden="true" />{b.retrySame}
        </button>
      )}
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => actions.dismiss(attempt)}>{b.dismiss}</button>
    </p>
  );
}

/* ───────────── Today without a brief ───────────── */

type StateKind = 'running' | 'failed' | 'interrupted' | 'no-brief' | 'paused' | 'due' | 'none';

function TodayState({ edition, running, prefs, reload }: { edition: NewsEdition | null; running: boolean; prefs: Prefs; reload: () => void }) {
  const { t, f } = useI18n();
  const { snapshot } = useBrief();
  const b = t.briefing;
  const enabled = prefs.value?.enabled ?? snapshot.preferences.enabled;
  const clock = parisClock(snapshot.now) ?? '';
  const ended = edition?.finishedAt ? f.clockTime(edition.finishedAt) : '—';
  let kind: StateKind;
  if (running) kind = 'running';
  else if (edition?.status === 'failed') kind = 'failed';
  else if (edition?.status === 'interrupted') kind = 'interrupted';
  else if (edition) kind = 'no-brief';
  else if (!enabled) kind = 'paused';
  else if (clock && clock < snapshot.schedule.collectionTime) kind = 'due';
  else kind = 'none';

  const started = edition?.startedAt ? f.clockTime(edition.startedAt) : null;
  const copy: Record<StateKind, { title: string; text: string; icon: ReactNode }> = {
    running: { title: b.running, text: started ? b.runningText(started) : b.runningNoStart, icon: <LoaderCircle size={18} className="spin" aria-hidden="true" /> },
    failed: { title: b.failed(ended), text: b.failedText, icon: <TriangleAlert size={18} aria-hidden="true" /> },
    interrupted: { title: b.interrupted(ended), text: b.failedText, icon: <CircleSlash size={18} aria-hidden="true" /> },
    'no-brief': { title: b.noBrief, text: b.failedText, icon: <CircleSlash size={18} aria-hidden="true" /> },
    paused: { title: b.paused, text: b.pausedText, icon: <Pause size={18} aria-hidden="true" /> },
    due: { title: b.due(snapshot.schedule.targetTime), text: b.dueText(snapshot.schedule.collectionTime), icon: <Clock size={18} aria-hidden="true" /> },
    none: { title: b.none, text: b.noneText, icon: <Clock size={18} aria-hidden="true" /> },
  };
  const { title, text, icon } = copy[kind];
  const canPrepare = enabled && (kind === 'none' || kind === 'failed' || kind === 'interrupted' || kind === 'no-brief');

  return (
    <>
      <section className={`state state--${kind}`} aria-live="polite">
        <span className="state__icon">{icon}</span>
        <div className="state__body">
          <h2 className="state__title">{title}</h2>
          <p className="state__text">{text}</p>
          {edition?.error && kind !== 'running' && <p className="state__error"><strong>{b.serverSaid}</strong> {newsDiagnostic(edition.error, t.locale)}</p>}
          {canPrepare && <Prepare again={edition !== null} reload={reload} />}
          {kind === 'paused' && (
            <button type="button" className="btn btn--secondary btn--sm state__action" disabled={prefs.pending !== null}
              onClick={() => prefs.change('enabled', { enabled: true })}>
              {prefs.pending === 'enabled' ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : null}{b.resume}
            </button>
          )}
        </div>
      </section>
      {edition && edition.brief === null && (edition.runs.length > 0 || edition.coverage.length > 0) && <HowMade edition={edition} open={kind === 'running'} />}
    </>
  );
}

interface RunAsk { id: string; state: 'idle' | 'sending' | 'unknown' | 'refused' | 'answered'; receipt: NewsRunReceipt | null; failure: ApiFailure | null }

function Prepare({ again, reload }: { again: boolean; reload: () => void }) {
  const { t } = useI18n();
  const b = t.briefing;
  const [ask, setAsk] = useState<RunAsk>(() => ({ id: requestId(), state: 'idle', receipt: null, failure: null }));
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  function send() {
    // Same identity while the previous outcome is unknown; a new one after a clear answer.
    const id = ask.state === 'idle' || ask.state === 'unknown' ? ask.id : requestId();
    setAsk({ id, state: 'sending', receipt: null, failure: null });
    api.briefingRun(id, 'manual').then(receipt => {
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
      <button type="button" className="btn btn--primary btn--sm" onClick={send} disabled={ask.state === 'sending'}
        title={ask.state === 'unknown' ? b.retrySameTitle : undefined}>
        {ask.state === 'sending' ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
        {ask.state === 'sending' ? b.asking : ask.state === 'unknown' ? b.retrySame : again ? b.prepareAgain : b.prepare}
      </button>
      {ask.state === 'answered' && ask.receipt && <p className="prepare__note" role="status">{b.receipt[ask.receipt.reason]}</p>}
      {ask.state === 'unknown' && <p className="prepare__note prepare__note--warn" role="alert">{b.prepareUnknown}</p>}
      {ask.state === 'refused' && ask.failure && <p className="prepare__note prepare__note--warn" role="alert">{b.prepareRefused(failureText(ask.failure, t))}</p>}
    </div>
  );
}

function ArchiveMissing({ edition }: { edition: NewsEdition | null }) {
  const { t } = useI18n();
  const b = t.briefing;
  return (
    <>
      <section className="state state--none">
        <span className="state__icon"><CircleSlash size={18} aria-hidden="true" /></span>
        <div className="state__body">
          <h2 className="state__title">{edition ? b.noBrief : b.missingDate}</h2>
          <p className="state__text">{edition ? b.archiveNoBrief(b.outcome[edition.status]) : b.missingDateText}</p>
          {edition?.error && <p className="state__error"><strong>{b.serverSaid}</strong> {newsDiagnostic(edition.error, t.locale)}</p>}
          <Link to={paths.briefing()} className="btn btn--secondary btn--sm state__action"><ArrowLeft size={14} aria-hidden="true" />{b.backToday}</Link>
        </div>
      </section>
      {edition && <HowMade edition={edition} />}
    </>
  );
}

/* ───────────── Provenance: the actual runs ───────────── */

function HowMade({ edition, open = false }: { edition: NewsEdition; open?: boolean }) {
  const { t, f } = useI18n();
  const b = t.briefing;
  const runs = [...edition.runs].sort((x, y) => Date.parse(x.startedAt) - Date.parse(y.startedAt));
  const span = `${f.clockTime(edition.startedAt)}–${edition.finishedAt ? f.clockTime(edition.finishedAt) : b.stillRunning}`;
  const extra = [b.trigger[edition.trigger], edition.attempt > 1 ? b.attempt(edition.attempt) : null, b.outcome[edition.status]].filter(Boolean).join(' · ');
  return (
    <details className="made" open={open}>
      <summary>
        <span className="made__title">{b.howMade}</span>
        <span className="made__summary">{b.howMadeSummary(runs.length, span)} · {extra}</span>
      </summary>
      <p className="section-note">{b.howMadeNote}</p>
      {runs.length === 0 ? <p className="section-note">{b.noRuns}</p> : <ol className="runs">{runs.map(run => <RunRow key={run.id} run={run} />)}</ol>}
      {edition.error && <p className="made__error"><strong>{b.serverSaid}</strong> {newsDiagnostic(edition.error, t.locale)}</p>}
    </details>
  );
}

function RunRow({ run }: { run: NewsAgentRun }) {
  const { t, f } = useI18n();
  const { snapshot } = useWorkspace();
  const b = t.briefing;
  const id = run.nativeSessionId;
  // Linked only when the workspace still knows this native session; the ID stays copyable either way.
  const session = id ? snapshot?.sessions.find(item => item.id === id || item.nativeId === id || (item.identity?.aliases ?? []).includes(id)) ?? null : null;
  const took = run.finishedAt ? f.duration(Date.parse(run.finishedAt) - Date.parse(run.startedAt)) : b.stillRunning;
  const tokens = run.inputTokens === null && run.outputTokens === null ? b.notReported : b.tokensValue(f.tokens(run.inputTokens), f.tokens(run.outputTokens));
  return (
    <li className="run">
      <p className="run__head">
        <span className={`run__glyph run__glyph--${run.provider}`} aria-hidden="true" />
        <span className="run__role">{b.role[run.role]}{run.group ? ` · ${b.groups[run.group]}` : ''}</span>
        <span className={`run__outcome run__outcome--${run.outcome}`}>{b.outcome[run.outcome]}</span>
      </p>
      {run.reused && <p className="section-note">{b.reusedRead}</p>}
      <dl className="run__facts">
        <div><dt>{b.model}</dt><dd>{b.provider[run.provider]} · <span className="mono">{run.model}</span></dd></div>
        <div><dt>{b.effort}</dt><dd className="mono">{run.effort}</dd></div>
        <div><dt>{b.started}</dt><dd><time dateTime={run.startedAt} title={f.fullDateTime(run.startedAt)}>{f.clockTime(run.startedAt)}</time></dd></div>
        <div><dt>{b.took}</dt><dd>{took}</dd></div>
        <div><dt>{b.itemsOut}</dt><dd>{f.number(run.items)}</dd></div>
        <div><dt>{b.tokens}</dt><dd>{tokens}</dd></div>
        <div className="run__session">
          <dt>{b.session}</dt>
          <dd>
            {id ? (
              <>
                <code className="mono" title={id}>{id}</code>
                <CopyButton value={id} label={b.copySession} />
                {session && <Link to={paths.agents(session.id)} className="run__agent">{b.openAgent}<ArrowRight size={12} aria-hidden="true" /></Link>}
              </>
            ) : <span className="muted">{b.notReported}</span>}
          </dd>
        </div>
      </dl>
      {run.error && <p className="run__error"><strong>{b.error}</strong> {newsDiagnostic(run.error, t.locale)}</p>}
    </li>
  );
}

/* ───────────── Weekly adaptation ───────────── */

function Weekly({ review, reload }: { review: NewsWeeklyReview | null; reload: () => void }) {
  const { t, f, locale } = useI18n();
  const { snapshot } = useBrief();
  const now = useNow();
  const b = t.briefing;
  const weight = numberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (
    <section className="weekly" aria-labelledby="weekly-title">
      <div className="section-head">
        <h2 id="weekly-title" className="section-title">{b.weekly}</h2>
        {review && <span className="section-aside">{b.weekOf(f.longDay(review.weekOf))} · {b.reviewed(f.relativeTime(review.createdAt, now))}</span>}
      </div>
      {!review ? <p className="section-note">{b.weeklyNone(newsWeeklyTime(snapshot.schedule.weeklyTime, t.locale))}</p> : (
        <>
          <p className="weekly__summary">{pick(review.summary, locale)}</p>
          {review.changes.length === 0 ? <p className="section-note">{b.noChange}</p> : (
            <ul className="shifts">
              {review.changes.map(change => {
                const evidence = (['more', 'less', 'saved', 'done', 'requests'] as const)
                  .filter(key => change.evidence[key] > 0).map(key => `${f.number(change.evidence[key])} ${b.evidence[key]}`).join(' · ');
                return (
                  <li key={change.topic} className={`shift${review.revertedAt ? ' is-reverted' : ''}`}>
                    <p className="shift__head">
                      <span className="shift__topic">{b.topics[change.topic]}</span>
                      <span className="shift__values">
                        {b.weight(weight.format(change.before))}<ArrowRight size={12} aria-hidden="true" /><strong>{b.weight(weight.format(change.after))}</strong>
                      </span>
                    </p>
                    <WeightTrack before={change.before} after={change.after} />
                    <p className="shift__reason">{pick(change.reason, locale)}</p>
                    {evidence && <p className="shift__evidence" title={b.evidenceTitle}>{evidence}</p>}
                  </li>
                );
              })}
            </ul>
          )}
          <Traces review={review} />
          {review.revertedAt
            ? <p className="weekly__reverted"><Undo2 size={13} aria-hidden="true" />{b.reverted(f.relativeTime(review.revertedAt, now))}</p>
            : review.changes.length > 0 && <Revert review={review} reload={reload} />}
          <details className="made made--weekly">
            <summary><span className="made__title">{b.weeklyRun}</span><span className="made__summary">{b.outcome[review.run.outcome]}</span></summary>
            <ol className="runs"><RunRow run={review.run} /></ol>
          </details>
        </>
      )}
    </section>
  );
}

function Traces({ review }: { review: NewsWeeklyReview }) {
  const { t, f } = useI18n();
  const b = t.briefing;
  const traces = review.traces;
  if (!traces.enabled) return <p className="weekly__traces">{b.tracesOff}</p>;
  const topics = [...traces.topics].sort((x, y) => y.count - x.count).filter(entry => entry.count > 0);
  return (
    <div className="weekly__traces">
      <p>
        {b.traces(traces.sessions, traces.requests, f.shortDay(traces.from.slice(0, 10)), f.shortDay(traces.to.slice(0, 10)))}
        {traces.excluded > 0 && b.tracesExcluded(traces.excluded)}
        {traces.truncated && b.tracesTruncated}
      </p>
      {topics.length > 0 && (
        <p className="weekly__trace-topics">
          <span className="sr-only">{b.tracesCounts}: </span>
          {topics.map(entry => <span key={entry.topic} className="trace-chip">{b.topics[entry.topic]} <b>{f.number(entry.count)}</b></span>)}
        </p>
      )}
    </div>
  );
}

/** Bounds 0.5–2 drawn on one track: the earlier value hollow, the current one filled. */
function WeightTrack({ before, after }: { before: number; after: number }) {
  const at = (value: number) => `${Math.min(100, Math.max(0, ((value - 0.5) / 1.5) * 100))}%`;
  const [from, to] = before < after ? [before, after] : [after, before];
  return (
    <span className="wtrack" aria-hidden="true">
      <span className="wtrack__base" style={{ left: at(1) }} />
      <span className={`wtrack__span${after >= before ? ' is-up' : ' is-down'}`} style={{ left: at(from), width: `calc(${at(to)} - ${at(from)})` }} />
      <span className="wtrack__dot wtrack__dot--before" style={{ left: at(before) }} />
      <span className="wtrack__dot" style={{ left: at(after) }} />
    </span>
  );
}

function Revert({ review, reload }: { review: NewsWeeklyReview; reload: () => void }) {
  const { t } = useI18n();
  const b = t.briefing;
  const [ask, setAsk] = useState<{ id: string; state: 'idle' | 'sending' | 'unknown' | 'refused'; failure: ApiFailure | null }>(() => ({ id: requestId(), state: 'idle', failure: null }));
  function send() {
    const id = ask.state === 'refused' ? requestId() : ask.id;
    setAsk({ id, state: 'sending', failure: null });
    api.revertWeekly(review.id, id).then(() => { setAsk({ id: requestId(), state: 'idle', failure: null }); reload(); }, error => {
      if (isAbort(error)) return;
      const failure = toFailure(error);
      setAsk({ id, state: isUnknownOutcome(failure) ? 'unknown' : 'refused', failure });
    });
  }
  return (
    <div className="weekly__revert">
      <button type="button" className="btn btn--secondary btn--sm" onClick={send} disabled={ask.state === 'sending'}
        title={ask.state === 'unknown' ? b.retrySameTitle : undefined}>
        {ask.state === 'sending' ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Undo2 size={14} aria-hidden="true" />}
        {ask.state === 'sending' ? b.reverting : ask.state === 'unknown' ? b.retrySame : b.revert}
      </button>
      {ask.state === 'unknown' && <p className="prepare__note prepare__note--warn" role="alert">{b.revertUnknown}</p>}
      {ask.state === 'refused' && ask.failure && <p className="prepare__note prepare__note--warn" role="alert">{b.revertRefused(failureText(ask.failure, t))}</p>}
    </div>
  );
}

/* ───────────── Earlier editions ───────────── */

function Archive() {
  const { t, f } = useI18n();
  const { snapshot, day } = useBrief();
  const [all, setAll] = useState(false);
  const b = t.briefing;
  const list = snapshot.archive.filter(entry => entry.date !== day).sort((x, y) => y.date.localeCompare(x.date));
  const shown = all ? list : list.slice(0, ARCHIVE_SHOWN);
  return (
    <section className="archive" aria-labelledby="archive-title">
      <h2 id="archive-title" className="section-title">{b.earlier}</h2>
      {list.length === 0 ? <p className="section-note">{b.noArchive}</p> : (
        <ul className="archive__list">
          {shown.map(entry => (
            <li key={entry.id}>
              <Link to={paths.briefing(entry.date === snapshot.today ? null : entry.date)} className="archive__row">
                <span className="archive__date">{f.longDay(entry.date)}</span>
                <span className="archive__meta">
                  {entry.status === 'complete' ? b.archiveStories(entry.stories)
                    : <span className={`run__outcome run__outcome--${entry.status}`}>{b.outcome[entry.status]}</span>}
                  {entry.status === 'partial' && ` · ${b.archiveStories(entry.stories)}`}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {list.length > ARCHIVE_SHOWN && !all && <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAll(true)}>{b.showAll(list.length)}</button>}
    </section>
  );
}

/* ───────────── Rail ───────────── */

function Queue() {
  const { t } = useI18n();
  const { snapshot, actions } = useBrief();
  const b = t.briefing;
  const entries = snapshot.saved.map(entry => ({ entry, state: actions.reading(entry.story.id) })).filter(({ state }) => state.saved);
  const open = entries.filter(({ state }) => !state.done);
  const finished = entries.filter(({ state }) => state.done);
  return (
    <section className="rail-block" id="queue" aria-labelledby="queue-title">
      <h2 id="queue-title" className="rail-title">{b.queue}</h2>
      {open.length === 0 && <p className="rail-note">{b.queueEmpty}</p>}
      {open.length > 0 && <ul className="queue">{open.map(({ entry, state }) => <QueueItem key={`${entry.editionId}:${entry.story.id}`} entry={entry} state={state} />)}</ul>}
      {finished.length > 0 && (
        <details className="queue__done">
          <summary>{b.queueDone(finished.length)}</summary>
          <ul className="queue">{finished.map(({ entry, state }) => <QueueItem key={`${entry.editionId}:${entry.story.id}`} entry={entry} state={state} />)}</ul>
        </details>
      )}
    </section>
  );
}

function QueueItem({ entry, state }: { entry: NewsSnapshot['saved'][number]; state: NewsReadingState }) {
  const { t, f, locale } = useI18n();
  const { actions, snapshot, day } = useBrief();
  const b = t.briefing;
  const story = entry.story;
  const headline = pick(story.headline, locale);
  const done = actions.attempt('done', story.id);
  const save = actions.attempt('save', story.id);
  const links = entry.items.flatMap(item => (safeUrl(item.url) ? [item] : [])).slice(0, 2);
  const hash = `#story-${encodeURIComponent(story.id)}`;
  return (
    <li className={`queue__item${state.done ? ' is-done' : ''}`}>
      {entry.date === day && editionFor(snapshot,day)?.brief?.stories.some(s=>s.id===story.id)
        ? <a href={hash} className="queue__headline" title={b.queueOpenStory}>{headline}</a>
        : <Link to={paths.briefing(entry.date === snapshot.today ? null : entry.date, story.id)} className="queue__headline" title={b.queueOpenStory}>{headline}</Link>}
      <p className="queue__meta">{b.queueFrom(f.shortDay(entry.date))} · {b.depth[story.depth]} · {b.minutes(story.readingMinutes)}</p>
      {links.length > 0 && (
        <p className="queue__links">
          {links.map(item => (
            <a key={item.id} href={safeUrl(item.url) ?? undefined} target="_blank" rel="noreferrer noopener" title={item.title}
              onClick={() => actions.opened(entry.editionId, item.id)} onAuxClick={event => { if (event.button === 1) actions.opened(entry.editionId, item.id); }}>
              {domainOf(item.url)}<ExternalLink size={11} aria-hidden="true" />
            </a>
          ))}
        </p>
      )}
      <div className="queue__actions">
        <button type="button" className={`mark mark--sm${state.done ? ' is-on' : ''}`} aria-pressed={state.done} disabled={done?.state === 'sending'}
          title={state.done ? b.undoneTitle : undefined} onClick={() => actions.send('done', entry.editionId, story.id, state.done ? 'undone' : 'done')}>
          {done?.state === 'sending' ? <LoaderCircle size={12} className="spin" aria-hidden="true" /> : <Check size={12} aria-hidden="true" />}
          {state.done ? b.done : b.markDone}
        </button>
        <button type="button" className="mark mark--sm mark--quiet" disabled={save?.state === 'sending'} title={b.unsaveTitle}
          onClick={() => actions.send('save', entry.editionId, story.id, 'unsaved')}>
          {save?.state === 'sending' ? <LoaderCircle size={12} className="spin" aria-hidden="true" /> : null}{b.queueRemove}
        </button>
      </div>
      <AttemptNote attempt={done} />
      <AttemptNote attempt={save} />
    </li>
  );
}

/* ───────────── Sources: coverage, failures and their evidence ───────────── */

type SourceSection = 'problems' | 'limited' | 'read' | 'suspended' | 'notConnected' | 'absent';
const SOURCE_SECTIONS: SourceSection[] = ['problems', 'limited', 'read', 'suspended', 'notConnected', 'absent'];
const SECTION_OF: Record<NewsSourceState, SourceSection> = {
  failed: 'problems', partial: 'problems', paywalled: 'limited', read: 'read', empty: 'read', 'not-qualified': 'notConnected', suspended: 'suspended',
};
const HISTORY_SHOWN = 7;

interface SourceEntry { id: string; row: NewsCoverage | null; source: NewsSourceView | null }

const sectionOf = (entry: SourceEntry): SourceSection => (entry.row ? SECTION_OF[entry.row.state] ?? 'problems' : 'absent');

/**
 * Every source of the edition, problems first. Each one carries its own
 * evidence: the reported reason and HTTP status (only when given), the
 * reader run and its native session, the stories it fed, its access limits
 * and its recent history. Nothing is counted as read that was not.
 */
function SourcesPanel({ edition }: { edition: NewsEdition | null }) {
  const { t, f, locale } = useI18n();
  const { snapshot, day } = useBrief();
  const b = t.briefing;
  const entries = useMemo<SourceEntry[]>(() => {
    if (!edition) return [];
    const known = new Map(snapshot.sources.map(source => [source.id, source]));
    const listed = edition.coverage.map(row => ({ id: row.sourceId, row, source: known.get(row.sourceId) ?? null }));
    const absent = snapshot.sources.filter(source => !edition.coverage.some(row => row.sourceId === source.id)).map(source => ({ id: source.id, row: null, source }));
    // Unlisted sources keep their raw ID and sort after the known groups.
    const rank = (entry: SourceEntry) => (entry.source ? GROUPS.indexOf(entry.source.group) : GROUPS.length);
    return [...listed, ...absent].sort((x, y) => rank(x) - rank(y) || (x.source?.name ?? x.id).localeCompare(y.source?.name ?? y.id));
  }, [edition, snapshot.sources]);

  if (!edition) return <section className="sources"><p className="section-note">{b.coverageNone}</p></section>;

  const counts = coverageCounts(edition.coverage);
  const brief = edition.brief;
  const legacyLede = brief && isLegacyBrief(brief) ? pick(brief.lede, locale) : '';
  const note = brief?.coverageNote ? pick(brief.coverageNote, locale) : '';
  const summary = [
    edition.finishedAt ? b.compiled(f.clockTime(edition.finishedAt)) : null,
    counts.counted ? b.sourcesRead(counts.read, counts.counted) : null,
    counts.partial ? b.partialSources(counts.partial) : null,
    counts.failed ? b.failedSources(counts.failed) : null,
    counts.notQualified ? b.notConnected(counts.notQualified) : null,
  ].filter(Boolean).join(' · ');

  return (
    <section className="sources" aria-labelledby="sources-title">
      <header className="sources__head">
        <h2 id="sources-title" className="sources__title">{b.coverageFor(f.longDay(edition.date))}</h2>
        {edition.date !== day ? <p className="sources__context">{b.sourcesEarlier}</p>
          : !brief && <p className="sources__context">{b.sourcesTodayFailed}</p>}
        {summary && <p className="sources__summary">{summary}</p>}
      </header>
      {edition.status === 'partial' && (
        <p className="edition__partial"><TriangleAlert size={14} aria-hidden="true" /><span><strong>{b.partialEdition}</strong> {b.partialEditionText}</span></p>
      )}
      {note && (
        <div className="sources__note">
          <p className="sources__note-title">{b.coverageNote}</p>
          <p>{note}</p>
        </div>
      )}
      {edition.error && <p className="sources__error"><strong>{b.serverSaid}</strong> {newsDiagnostic(edition.error, t.locale)}</p>}
      {entries.length === 0 && <p className="section-note">{b.noSources}</p>}

      {SOURCE_SECTIONS.map(section => {
        const list = entries.filter(entry => sectionOf(entry) === section);
        if (!list.length) return null;
        return (
          <section key={section} className={`srcs srcs--${section}`} aria-labelledby={`srcs-${section}`}>
            <h3 id={`srcs-${section}`} className="srcs__title">{b.sections[section]}<span className="srcs__count">{list.length}</span></h3>
            <p className="srcs__note">{b.sectionNotes[section]}</p>
            <ul className="srcs__list">
              {list.map(entry => <li key={entry.id}><SourceRow entry={entry} edition={edition} open={section === 'problems'} /></li>)}
            </ul>
          </section>
        );
      })}

      {legacyLede && (
        <div className="sources__note sources__note--legacy">
          <p className="sources__note-title">{b.legacyLede}</p>
          <p className="sources__note-hint">{b.legacyLedeNote}</p>
          <p className="sources__lede">{legacyLede}</p>
        </div>
      )}
      <HowMade edition={edition} />
    </section>
  );
}

function SourceRow({ entry, edition, open }: { entry: SourceEntry; edition: NewsEdition; open: boolean }) {
  const { t, f, locale } = useI18n();
  const { snapshot } = useBrief();
  const now = useNow();
  const b = t.briefing;
  const { row, source } = entry;
  const state = row?.state ?? null;
  const site = safeUrl(source?.url);
  const feed = safeUrl(source?.feedUrl);
  const items = edition.items.filter(item => item.sourceId === entry.id);
  const itemIds = new Set(items.map(item => item.id));
  const stories = (edition.brief?.stories ?? []).filter(story => story.itemIds.some(id => itemIds.has(id)));
  const run = row?.runId ? edition.runs.find(candidate => candidate.id === row.runId) ?? null : null;
  // A known code is translated, and the raw code stays visible for investigation; an unknown one is shown as sent.
  const reason = row?.reason ? newsDiagnostic(row.reason, t.locale) : null;
  const param = edition.date === snapshot.today ? null : edition.date;

  return (
    <details className={`srow srow--${state ?? 'absent'}`} id={`source-${entry.id}`} tabIndex={-1} open={open}>
      <summary className="srow__summary">
        <span className={`cov__dot cov__dot--${state ?? 'absent'}`} aria-hidden="true" />
        <span className="srow__main">
          <span className="srow__name">{source?.name ?? entry.id}</span>
          <span className="srow__meta">
            <span className="srow__state">{state ? b.sourceState[state] : b.notInEdition}</span>
            <span>{source ? b.groups[source.group] : b.unknownSource}</span>
            {row && row.items > 0 && <span>{b.items(row.items)}</span>}
            {row?.httpStatus != null && <span className="mono">HTTP {row.httpStatus}</span>}
            {row && <span>{row.checkedAt ? b.checked(f.shortTime(row.checkedAt, now)) : b.notChecked}</span>}
          </span>
        </span>
        <SourceStrip id={entry.id} />
      </summary>

      <div className="srow__body">
        {state && <p className="srow__hint">{b.sourceStateHint[state]}</p>}
        <dl className="srow__facts">
          {row?.reason && (
            <div><dt>{b.reason}</dt><dd>{reason}{reason !== row.reason && <code className="srow__code">{row.reason}</code>}</dd></div>
          )}
          {row?.httpStatus != null && <div><dt>{b.httpStatus}</dt><dd className="mono">{row.httpStatus}</dd></div>}
          {row?.note && <div><dt>{b.noteLabel}</dt><dd>{newsDiagnostic(row.note, t.locale)}</dd></div>}
          {row?.checkedAt && (
            <div><dt>{b.checkedLabel}</dt><dd><time dateTime={row.checkedAt}>{f.fullDateTime(row.checkedAt)}</time></dd></div>
          )}
          {source && <div><dt>{b.accessLabel}</dt><dd>{b.access[source.access]}{source.note ? ` · ${source.note}` : ''}</dd></div>}
          {site && <div><dt>{b.site}</dt><dd><a href={site} target="_blank" rel="noreferrer noopener" className="srow__link">{domainOf(site)}<ExternalLink size={12} aria-hidden="true" /></a></dd></div>}
          {feed && <div><dt>{b.feed}</dt><dd><a href={feed} target="_blank" rel="noreferrer noopener" className="srow__link mono">{middleTruncate(feed, 64)}<ExternalLink size={12} aria-hidden="true" /></a></dd></div>}
          {row && (
            <div>
              <dt>{b.usedIn}</dt>
              <dd>
                {stories.length
                  ? <ul className="srow__stories">{stories.map(story => <li key={story.id}><Link to={paths.briefing(param, story.id)}>{pick(story.headline, locale)}</Link></li>)}</ul>
                  : <span className="muted">{b.notUsed}</span>}
              </dd>
            </div>
          )}
        </dl>

        {items.length > 0 && (
          <div className="srow__block">
            <p className="srow__label">{b.itemsLabel}</p>
            <ul className="srow__items">{items.map(item => <li key={item.id}><SourceRef item={item} editionId={edition.id} /></li>)}</ul>
          </div>
        )}
        {row && (
          <div className="srow__block">
            <p className="srow__label">{b.readerRun}</p>
            {run ? <ol className="runs"><RunRow run={run} /></ol>
              : <p className="srow__hint">{row.runId ? b.runMissing(row.runId) : b.runNotLinked}</p>}
          </div>
        )}
        <SourceHistory id={entry.id} />
      </div>
    </details>
  );
}

function useSourceHistory(id: string): { date: string; state: NewsSourceState | null }[] {
  const { snapshot } = useBrief();
  return useMemo(() => [...(snapshot.sourceHistory ?? [])]
    .sort((x, y) => x.date.localeCompare(y.date))
    .slice(-HISTORY_SHOWN)
    .map(entry => ({ date: entry.date, state: entry.states.find(item => item.sourceId === id)?.state ?? null })), [snapshot.sourceHistory, id]);
}

/** Recent states at a glance; the same days are spelled out in the expanded row. */
function SourceStrip({ id }: { id: string }) {
  const days = useSourceHistory(id);
  if (!days.length) return null;
  return (
    <span className="hist" aria-hidden="true">
      {days.map(day => <span key={day.date} className={`cov__dot cov__dot--${day.state ?? 'absent'}`} />)}
    </span>
  );
}

function SourceHistory({ id }: { id: string }) {
  const { t, f } = useI18n();
  const b = t.briefing;
  const days = useSourceHistory(id);
  if (!days.length) return null;
  return (
    <div className="srow__block">
      <p className="srow__label">{b.history}</p>
      <ol className="hist-list">
        {[...days].reverse().map(day => (
          <li key={day.date}>
            <span className={`cov__dot cov__dot--${day.state ?? 'absent'}`} aria-hidden="true" />
            {b.historyDay(f.shortDay(day.date), day.state ? b.sourceState[day.state] : b.historyAbsent)}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Settings({ prefs }: { prefs: Prefs }) {
  const { t, f, locale } = useI18n();
  const { snapshot } = useBrief();
  const now = useNow();
  const b = t.briefing;
  const value = prefs.value;
  if (!value) return null;
  const weight = numberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const weights = new Map(value.topics.map(entry => [entry.topic, entry.weight]));
  const options = READING_OPTIONS.includes(value.readingMinutes) ? READING_OPTIONS : [...READING_OPTIONS, value.readingMinutes].sort((x, y) => x - y);
  const schedule = snapshot.schedule;
  const busy = prefs.pending !== null;
  return (
    <section className="rail-block" id="settings" aria-labelledby="settings-title">
      <h2 id="settings-title" className="rail-title">{b.settings}</h2>
      <label className="switch-row">
        <input type="checkbox" role="switch" checked={value.enabled} disabled={busy} onChange={event => prefs.change('enabled', { enabled: event.target.checked })} />
        <span className="switch" aria-hidden="true" />
        <span className="switch-row__text">
          <span className="switch-row__label">{b.enabled}{prefs.pending === 'enabled' && <LoaderCircle size={12} className="spin" aria-hidden="true" />}</span>
          <span className="switch-row__hint">{b.enabledHint}</span>
        </span>
      </label>
      <label className="switch-row">
        <input type="checkbox" role="switch" checked={value.includeConversations} disabled={busy}
          onChange={event => prefs.change('includeConversations', { includeConversations: event.target.checked })} />
        <span className="switch" aria-hidden="true" />
        <span className="switch-row__text">
          <span className="switch-row__label">{b.conversations}{prefs.pending === 'includeConversations' && <LoaderCircle size={12} className="spin" aria-hidden="true" />}</span>
          <span className="switch-row__hint">{b.conversationsHint}</span>
        </span>
      </label>
      <label className="setting-field">
        <span className="switch-row__label">{b.readingTime}</span>
        <Select className="select" value={value.readingMinutes} disabled={busy}
          onChange={event => prefs.change('readingMinutes', { readingMinutes: Number(event.target.value) })}>
          {options.map(option => <option key={option} value={option}>{b.readingOption(option)}</option>)}
        </Select>
        <span className="switch-row__hint">{b.readingTimeHint}</span>
      </label>
      {prefs.error && (
        <p className="prepare__note prepare__note--warn" role="alert">
          {prefs.error.kind === 'unknown' ? b.settingUnknown : b.settingRefused(failureText(prefs.error.failure, t))}
        </p>
      )}

      <div className="setting-block">
        <p className="switch-row__label">{b.topicWeights}</p>
        <p className="switch-row__hint">{b.topicWeightsHint}</p>
        <ul className="weights">
          {NEWS_TOPICS.map(topic => {
            const current = weights.get(topic) ?? 1;
            return (
              <li key={topic} className="weights__row">
                <span>{b.topics[topic]}</span>
                <span className="weights__bar" aria-hidden="true"><span style={{ width: `${Math.min(100, Math.max(0, (current / 2) * 100))}%` }} /></span>
                <span className="weights__value">{b.weight(weight.format(current))}</span>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="setting-block">
        <p className="switch-row__label">{b.schedule}</p>
        <p className="setting-line">{b.scheduleLine(schedule.collectionTime, schedule.targetTime)}</p>
        <p className="setting-line">{b.scheduleWeekly(newsWeeklyTime(schedule.weeklyTime, t.locale))}</p>
        <p className="switch-row__hint">{b.scheduleZone}</p>
        <p className="switch-row__hint">
          {schedule.installedAt && schedule.dailyAutomationId ? b.scheduleInstalled(f.relativeTime(schedule.installedAt, now)) : b.scheduleMissing}
          {' '}{b.scheduleReadOnly}
        </p>
      </div>
    </section>
  );
}

/* ───────────── Continuous Live Intelligence Radar (Anti-FOMO) ───────────── */

async function fetchIntelRadar(signal?: AbortSignal): Promise<IntelRadarSnapshot | null> {
  const response = await fetch('/api/intel/radar?limit=80', {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as IntelRadarSnapshot;
}

async function postIntelAction<T>(path: string, method: 'POST' | 'PATCH', body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Master-Board-Action': 'local',
    },
    credentials: 'same-origin',
    body: JSON.stringify(body ?? {}),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload as T;
}

const RADAR_TABS: { id: IntelRadarFilter; en: string; fr: string }[] = [
  { id: 'all', en: 'All', fr: 'Tout' },
  { id: 'breaking', en: 'Breaking / Actionable', fr: 'Breaking / Actionnable' },
  { id: 'ai-papers', en: INTEL_CATEGORY_META['ai-papers'].en, fr: INTEL_CATEGORY_META['ai-papers'].fr },
  { id: 'tech-builders', en: INTEL_CATEGORY_META['tech-builders'].en, fr: INTEL_CATEGORY_META['tech-builders'].fr },
  { id: 'launches-startups', en: INTEL_CATEGORY_META['launches-startups'].en, fr: INTEL_CATEGORY_META['launches-startups'].fr },
  { id: 'founder-gtm', en: INTEL_CATEGORY_META['founder-gtm'].en, fr: INTEL_CATEGORY_META['founder-gtm'].fr },
];

function LiveIntelRadarSection() {
  const { f, locale } = useI18n();
  const fr = locale === 'fr';
  const now = useNow();
  const observer = isObserver();

  const [snapshot, setSnapshot] = useState<IntelRadarSnapshot | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<IntelRadarFilter>('all');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyItems, setBusyItems] = useState<Record<string, 'read' | 'library' | null>>({});

  const reload = useCallback(async () => {
    try {
      const data = await fetchIntelRadar();
      if (!data) {
        setUnavailable(true);
        setSnapshot(null);
      } else {
        setUnavailable(false);
        setSnapshot(data);
        setError(null);
      }
    } catch (err) {
      if (!isAbort(err)) {
        setError(err instanceof Error ? err.message : fr ? 'Radar indisponible.' : 'Radar unavailable.');
      }
    } finally {
      setLoading(false);
    }
  }, [fr]);

  useEffect(() => {
    const controller = new AbortController();
    fetchIntelRadar(controller.signal)
      .then(data => {
        if (!data) setUnavailable(true);
        else setSnapshot(data);
      })
      .catch(err => {
        if (!isAbort(err)) setError(err instanceof Error ? err.message : 'Radar unavailable.');
      })
      .finally(() => setLoading(false));

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void reload();
    }, 90_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [reload]);

  const handleScanNow = useCallback(async () => {
    if (observer || scanning) return;
    setScanning(true);
    setError(null);
    setScanNotice(null);
    try {
      const result = await postIntelAction<{
        summary: { sourcesOk: number; sourcesScanned: number; itemsAdded: number; breakingFound: number };
      }>('/api/intel/scan', 'POST', {});
      setScanNotice(
        fr
          ? `Scan terminé : ${result.summary.sourcesOk}/${result.summary.sourcesScanned} sources lues · ${result.summary.itemsAdded} nouveaux éléments${result.summary.breakingFound ? ` · ${result.summary.breakingFound} breaking` : ''}.`
          : `Scan complete: ${result.summary.sourcesOk}/${result.summary.sourcesScanned} sources read · ${result.summary.itemsAdded} new items${result.summary.breakingFound ? ` · ${result.summary.breakingFound} breaking` : ''}.`,
      );
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : fr ? 'Échec du scan.' : 'Scan failed.');
    } finally {
      setScanning(false);
    }
  }, [observer, scanning, fr, reload]);

  const handleTogglePause = useCallback(async () => {
    if (observer || !snapshot) return;
    try {
      await postIntelAction('/api/intel/config', 'PATCH', { paused: !snapshot.status.paused });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Config update failed.');
    }
  }, [observer, snapshot, reload]);

  const handleMarkRead = useCallback(
    async (item: IntelItem) => {
      if (observer) return;
      setBusyItems(prev => ({ ...prev, [item.id]: 'read' }));
      try {
        await postIntelAction(`/api/intel/items/${encodeURIComponent(item.id)}/read`, 'POST', {
          read: !item.readAt,
          feedNightBlock: true,
        });
        await reload();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not update read state.');
      } finally {
        setBusyItems(prev => ({ ...prev, [item.id]: null }));
      }
    },
    [observer, reload],
  );

  const handleSaveLibrary = useCallback(
    async (item: IntelItem) => {
      if (observer || item.savedLibraryId) return;
      setBusyItems(prev => ({ ...prev, [item.id]: 'library' }));
      try {
        await postIntelAction(`/api/intel/items/${encodeURIComponent(item.id)}/save-library`, 'POST', {});
        await reload();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save to Library.');
      } finally {
        setBusyItems(prev => ({ ...prev, [item.id]: null }));
      }
    },
    [observer, reload],
  );

  const handleQuoteInChat = useCallback(
    (item: IntelItem) => {
      if (observer) return;
      const quotedText = [
        `${item.title} (${item.sourceName})`,
        `URL: ${item.url}`,
        `Why it matters: ${item.insight.whyItMatters}`,
        `Launch playbook: ${item.insight.launchPlaybookTakeaway}`,
        `Next step: ${item.insight.concreteAction}`,
      ].join('\n');
      const draft = fr
        ? `Analyse cet insight de veille (${item.sourceName}) et dis-moi ce qu'on peut appliquer concrètement à nos produits ou notre prochain lancement :`
        : `Analyze this intelligence signal (${item.sourceName}) and tell me what concrete tactic we can apply to our products or next launch:`;
      talkToAgentWithContext(
        {
          id: `intel:${item.id}`,
          kind: 'page',
          label: `${item.sourceName} · ${item.title.slice(0, 64)}`,
          title: item.title,
          url: item.url,
          summary: item.insight.whyItMatters,
          quotedText,
          sourceLabel: item.sourceName,
        },
        { draft },
      );
    },
    [observer, fr],
  );

  const visibleItems = useMemo(() => {
    const items = snapshot?.items ?? [];
    if (activeTab === 'all') return items;
    if (activeTab === 'breaking') return items.filter(i => i.importance === 'breaking' || i.importance === 'high');
    return items.filter(i => i.category === activeTab);
  }, [snapshot, activeTab]);

  if (unavailable) return null;
  if (loading && !snapshot) {
    return (
      <section className="intel-radar" aria-label={fr ? 'Radar de veille en continu' : 'Live Intelligence Radar'}>
        <p className="matin__loading" role="status">
          <LoaderCircle size={15} className="spin" aria-hidden="true" />
          {fr ? 'Chargement du radar…' : 'Loading live radar…'}
        </p>
      </section>
    );
  }
  if (!snapshot) return null;

  const { status, counts, breaking, sources } = snapshot;

  const countForTab = (tab: IntelRadarFilter): number => {
    if (tab === 'all') return counts.total;
    if (tab === 'breaking') return counts.breaking + counts.high;
    return counts.byCategory[tab] ?? 0;
  };

  return (
    <section className="intel-radar" aria-labelledby="intel-radar-heading" data-intel-radar>
      <header className="intel-radar__header">
        <div className="intel-radar__heading-group">
          <div className="intel-radar__title-row">
            <Radar size={18} aria-hidden="true" />
            <h2 id="intel-radar-heading" className="intel-radar__title">
              {fr ? 'Radar Continu · Anti-FOMO' : 'Live Intelligence Radar'}
            </h2>
            <span
              className={`intel-radar__pulse${
                scanning || status.scanning ? ' is-scanning' : status.paused ? ' is-paused' : ''
              }`}
            >
              <span className="intel-radar__pulse-dot" aria-hidden="true" />
              {scanning || status.scanning
                ? fr
                  ? 'Scan en cours'
                  : 'Scanning'
                : status.paused
                  ? fr
                    ? 'En pause'
                    : 'Paused'
                  : fr
                    ? `Actif · ${status.intervalMinutes} min`
                    : `Live · ${status.intervalMinutes}m`}
            </span>
          </div>
          <p className="intel-radar__sub">
            {status.lastScanAt
              ? fr
                ? `Dernier scan ${f.relativeTime(status.lastScanAt, now)} · ${counts.activeSources} sources actives · ${counts.unread} non lus`
                : `Last scanned ${f.relativeTime(status.lastScanAt, now)} · ${counts.activeSources} active sources · ${counts.unread} unread`
              : fr
                ? `${counts.activeSources} sources configurées (AI, papers, builders, lancements, GTM)`
                : `${counts.activeSources} curated sources ready (AI, papers, builders, launches, GTM)`}
          </p>
        </div>

        <div className="intel-radar__controls">
          {!observer && (
            <>
              <button
                type="button"
                className="intel-btn intel-btn--primary"
                disabled={scanning || status.scanning}
                onClick={() => void handleScanNow()}
                data-intel-scan-btn
              >
                {scanning || status.scanning ? (
                  <LoaderCircle size={14} className="spin" aria-hidden="true" />
                ) : (
                  <RefreshCw size={14} aria-hidden="true" />
                )}
                {scanning || status.scanning ? (fr ? 'Scan…' : 'Scanning…') : fr ? 'Scanner' : 'Scan now'}
              </button>
              <button
                type="button"
                className="intel-btn"
                onClick={() => void handleTogglePause()}
                title={status.paused ? (fr ? 'Reprendre le scan auto' : 'Resume background scan') : (fr ? 'Mettre en pause' : 'Pause background scan')}
              >
                {status.paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
              </button>
            </>
          )}
          <button
            type="button"
            className="intel-btn"
            onClick={() => setDrawerOpen(true)}
            data-intel-manage-sources
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            {observer
              ? fr
                ? `Sources (${counts.activeSources} actives)`
                : `Sources (${counts.activeSources} active)`
              : fr
                ? `Gérer les sources (${counts.activeSources} actives)`
                : `Manage Sources (${counts.activeSources} active)`}
          </button>
        </div>
      </header>

      {error && (
        <p className="intel-notice intel-notice--error" role="alert">
          <TriangleAlert size={14} aria-hidden="true" />
          {error}
        </p>
      )}
      {scanNotice && (
        <p className="intel-notice intel-notice--ok" role="status">
          {scanNotice}
        </p>
      )}

      {breaking.length > 0 && (
        <div className="intel-breaking" data-intel-breaking-strip>
          <div className="intel-breaking__head">
            <span className="intel-breaking__label">
              <Flame size={14} aria-hidden="true" />
              {fr ? `Signaux majeurs (${breaking.length})` : `High-Signal Breaking (${breaking.length})`}
            </span>
          </div>
          <ul className="intel-breaking__list">
            {breaking.slice(0, 3).map(item => {
              const href = safeUrl(item.url);
              return (
                <li key={item.id} className="intel-breaking__item">
                  {href ? (
                    <a href={href} target="_blank" rel="noreferrer noopener" className="intel-breaking__link">
                      {item.title}
                    </a>
                  ) : (
                    <span className="intel-breaking__link">{item.title}</span>
                  )}
                  <span className="intel-breaking__meta">
                    {item.sourceName}
                    {item.signalScore ? ` · ${item.signalScore} pts` : ''}
                  </span>
                  <p className="intel-breaking__takeaway">{item.insight.launchPlaybookTakeaway}</p>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="intel-tabs" role="tablist" aria-label={fr ? 'Filtres du radar' : 'Radar categories'}>
        {RADAR_TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`intel-tab${activeTab === tab.id ? ' is-active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
          >
            {fr ? tab.fr : tab.en}
            <span className="intel-tab__count">{countForTab(tab.id)}</span>
          </button>
        ))}
      </div>

      {visibleItems.length === 0 ? (
        <div className="intel-empty">
          <p style={{ margin: 0 }}>
            {counts.total === 0
              ? fr
                ? 'Aucun signal scanné pour l’instant. Lance un scan pour récupérer les dernières sorties AI, papers, Show HN, Product Hunt et playbooks GTM.'
                : 'No radar signals yet. Trigger a scan to pull fresh AI papers, builder threads, product launches, and founder GTM playbooks.'
              : fr
                ? 'Aucun élément dans cette catégorie pour le moment.'
                : 'No items in this category yet.'}
          </p>
          {!observer && counts.total === 0 && (
            <button type="button" className="intel-btn intel-btn--primary" disabled={scanning} onClick={() => void handleScanNow()}>
              <RefreshCw size={14} aria-hidden="true" />
              {fr ? 'Lancer le premier scan' : 'Run first scan'}
            </button>
          )}
        </div>
      ) : (
        <div className="intel-feed">
          {visibleItems.slice(0, 24).map(item => {
            const href = safeUrl(item.url);
            const busy = busyItems[item.id] ?? null;
            const catMeta = INTEL_CATEGORY_META[item.category];
            return (
              <article
                key={item.id}
                className={`intel-card${item.importance === 'breaking' ? ' is-breaking' : ''}${item.readAt ? ' is-read' : ''}`}
                data-intel-item={item.id}
              >
                <div className="intel-card__meta">
                  <span className="intel-badge intel-badge--source">{item.sourceName}</span>
                  <span className="intel-badge">{fr ? catMeta.shortFr : catMeta.shortEn}</span>
                  {item.importance === 'breaking' && (
                    <span className="intel-badge intel-badge--breaking">
                      <Flame size={12} aria-hidden="true" />
                      {fr ? 'Breaking' : 'Breaking'}
                    </span>
                  )}
                  {item.importance === 'high' && (
                    <span className="intel-badge intel-badge--high">
                      {fr ? 'Signal fort' : 'High signal'}
                    </span>
                  )}
                  {item.signalScore !== null && item.signalScore > 0 && (
                    <span className="intel-badge intel-badge--signal">{item.signalScore} pts</span>
                  )}
                  <time dateTime={item.publishedAt ?? item.discoveredAt}>
                    {f.relativeTime(item.publishedAt ?? item.discoveredAt, now)}
                  </time>
                </div>

                <h3 className="intel-card__headline">
                  {href ? (
                    <a href={href} target="_blank" rel="noreferrer noopener">
                      {item.title}
                      <ExternalLink size={13} aria-hidden="true" />
                    </a>
                  ) : (
                    item.title
                  )}
                </h3>

                {item.summary && <p className="intel-card__summary">{item.summary}</p>}

                <div className="intel-takeaway">
                  <p className="intel-takeaway__title">
                    <Sparkles size={13} aria-hidden="true" />
                    {fr ? 'Insight actionnable' : 'Actionable Takeaway'}
                  </p>
                  <p className="intel-takeaway__row">
                    <span className="intel-takeaway__label">{fr ? 'Pourquoi ça compte :' : 'Why it matters:'}</span>
                    {item.insight.whyItMatters}
                  </p>
                  <p className="intel-takeaway__row">
                    <span className="intel-takeaway__label">{fr ? 'Playbook lancement :' : 'Launch playbook:'}</span>
                    {item.insight.launchPlaybookTakeaway}
                  </p>
                  <p className="intel-takeaway__row">
                    <span className="intel-takeaway__label">{fr ? 'Action concrète :' : 'Concrete step:'}</span>
                    {item.insight.concreteAction}
                  </p>
                </div>

                {!observer && (
                  <div className="intel-card__actions">
                    <button
                      type="button"
                      className="intel-btn"
                      onClick={() => handleQuoteInChat(item)}
                    >
                      <MessageSquareQuote size={14} aria-hidden="true" />
                      {fr ? 'Demander à un agent' : 'Ask agent'}
                    </button>

                    {item.savedLibraryId ? (
                      <Link to={paths.library(item.savedLibraryId)} className="intel-btn intel-btn--active">
                        <BookmarkCheck size={14} aria-hidden="true" />
                        {fr ? 'Dans la Bibliothèque' : 'Saved in Library'}
                      </Link>
                    ) : (
                      <button
                        type="button"
                        className="intel-btn"
                        disabled={busy === 'library'}
                        onClick={() => void handleSaveLibrary(item)}
                      >
                        {busy === 'library' ? (
                          <LoaderCircle size={14} className="spin" aria-hidden="true" />
                        ) : (
                          <BookPlus size={14} aria-hidden="true" />
                        )}
                        {fr ? 'Sauver en Bibliothèque' : 'Save to Library'}
                      </button>
                    )}

                    <button
                      type="button"
                      className={`intel-btn${item.readAt ? ' intel-btn--active' : ''}`}
                      disabled={busy === 'read'}
                      aria-pressed={Boolean(item.readAt)}
                      onClick={() => void handleMarkRead(item)}
                      title={fr ? 'Alimente aussi le bloc d’apprentissage du soir (30 min)' : 'Also feeds the Evening 30-Min Learning Block'}
                    >
                      {busy === 'read' ? (
                        <LoaderCircle size={14} className="spin" aria-hidden="true" />
                      ) : (
                        <Check size={14} aria-hidden="true" />
                      )}
                      {item.readAt ? (fr ? 'Lu · Bloc du soir' : 'Read · Evening block') : fr ? 'Marquer lu' : 'Mark read'}
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <IntelSourcesDrawer
        open={drawerOpen}
        sources={sources}
        status={status}
        scanning={scanning || status.scanning}
        onClose={() => setDrawerOpen(false)}
        onScanNow={handleScanNow}
        onTogglePause={handleTogglePause}
        onChanged={reload}
      />
    </section>
  );
}
