import type { RoutineStageFallback } from './workflow-details';
import type { SkillReceipt } from './skill-stage';
import type { IntelCategory } from './intel-radar';
/** Local morning intelligence, above the native Codex and Claude runtimes. */
export type NewsText = { en: string; fr: string };
export type NewsGroup = 'papers' | 'engineering' | 'releases' | 'clinical' | 'analysis' | 'community' | 'personal';
/** The five fixed sections of the morning brief (#266), in page order. */
export type NewsSection = 'models' | 'uses' | 'papers' | 'clinical' | 'try';
export const NEWS_SECTIONS: NewsSection[] = ['models', 'uses', 'papers', 'clinical', 'try'];
/** At most this many entries per section, and 12 in all. */
export const NEWS_SECTION_CAPS: Record<NewsSection, number> = { models: 4, uses: 4, papers: 3, clinical: 2, try: 1 };
export const NEWS_BRIEF_MAX = 12;
/** Headlines (#276): the developments that truly matter that day, in rank order. No minimum: a quiet day has few. */
export const NEWS_HEADLINES_MAX = 8;
/**
 * How the Board's own collector reads a source (#276): by code, never by a browsing model. `feed` is RSS or Atom;
 * `html-dated` splits a changelog page on its date headings; `html-links` follows new article links of a listing page.
 */
export type NewsCollectKind = 'feed' | 'github-releases' | 'hf-models' | 'hn' | 'hn-show' | 'reddit' | 'arxiv' | 'hf-papers' | 'lobsters' | 'github-trending' | 'html-dated' | 'html-links';
export interface NewsCollectSpec {
  kind: NewsCollectKind;
  /** The address the collector requests; defaults to the feed or the page. GitHub: owner/repo. Hugging Face: author. Reddit: subreddit. */
  target?: string;
  /** Items kept per edition, after the window and the filters. */
  max?: number;
  /** Hacker News points or Reddit score below which an item is left out. */
  minScore?: number;
  /** html-links: the path prefix of article links, e.g. /news/. */
  match?: string;
  /** Window in hours when the source publishes in batches (arXiv). Default: since the last edition, or 36 h. */
  windowHours?: number;
  /** Keep only titles matching the AI keyword rule (Hacker News, general tech feeds). */
  aiOnly?: boolean;
}
/** A course topic or skill an entry touches. Filled by a local match at publication; the Tutor's own answer wins. */
export interface NewsLearnLink { kind: 'topic' | 'skill'; id: string; label: string }
/** The Tutor's answer for one entry (board_brief_link): a course, concept or skill, or explicitly none. */
export type NewsTutorLink = { kind: 'course' | 'concept' | 'skill'; id: string; label: string; at: string } | { kind: 'none'; at: string };
export type NewsOutcome = 'running' | 'complete' | 'partial' | 'failed' | 'interrupted';
export type NewsSourceState = 'read' | 'empty' | 'partial' | 'failed' | 'not-qualified' | 'paywalled' | 'suspended';
/** #523: a suspended source is not fetched and does not count against the edition status. `by`: who suspended it. */
export interface NewsSuspension { reason: string; since: string; by: 'board' | 'agent' | 'owner' }
export type NewsTopic = 'agents' | 'coding' | 'evaluation' | 'inference' | 'training' | 'research' | 'chips' | 'economics' | 'security';
export const NEWS_TOPICS: NewsTopic[] = ['agents','coding','evaluation','inference','training','research','chips','economics','security'];
export interface NewsSourceView {
  id: string; name: string; group: NewsGroup; url: string; feedUrl: string | null;
  kind: 'primary' | 'analysis' | 'community'; access: 'public' | 'mixed' | 'personal'; note: string;
  /** #276: how the collector reads it. Absent: derived from the feed or page address. */
  collect?: NewsCollectSpec;
  /** #523: set while the source is suspended; absent when it is active. */
  suspended?: NewsSuspension;
  /** Optional radar pillar mapping for the upgraded anti-FOMO Intelligence Radar. */
  intelCategory?: IntelCategory;
}
export interface NewsCoverage {
  sourceId: string; state: NewsSourceState; checkedAt: string | null; items: number; note: string | null;
  reason?: string | null; httpStatus?: number | null; runId?: string | null;
  /** #523: the collector's error code of a failed fetch (HTTP_404, NOT_A_FEED, TIMEOUT...); absent on older editions. */
  error?: string | null;
}
export interface NewsClaim { text: string; basis: 'stated-by-source' | 'reader-inference' }
export interface NewsItem {
  id: string; url: string; title: string; sourceId: string; publishedAt: string | null; observedAt: string;
  kind: 'primary' | 'analysis' | 'community'; scope: 'full' | 'abstract' | 'excerpt' | 'headline';
  topics: NewsTopic[]; note: string; claims: NewsClaim[]; caveats: string[];
  /** The reader's candidate section; absent on older notes and personal packets. */
  section?: NewsSection | 'other';
  /** #276, from the item card: what the thing is, in a few words, and its importance for him, 1 to 5. */
  what?: string; importance?: number;
}
export interface NewsStory {
  id: string; headline: NewsText; whatChanged: NewsText; whyItMatters: NewsText; nextStep: NewsText;
  itemIds: string[]; depth: 'skim' | 'read' | 'deep'; topics: NewsTopic[]; readingMinutes: number;
  priority?: 'act' | 'know' | 'watch'; takeaway?: NewsText;
  /** Sectioned brief (#266). A story without a section is an older edition. */
  section?: NewsSection;
  /** Papers only: works when X, breaks when Y, costs Z. */
  tradeoff?: NewsText;
  /** Stable field the Tutor can fill; pre-filled by a local match against the Library tree and the skill registry. */
  learnLinks?: NewsLearnLink[];
  /**
   * #276, headlines only: the long personal explanation (what it is, how it works, why it matters to him, how to try
   * it), written from the fetched text of its item.
   */
  explanation?: NewsText;
}
/** #276: the Coach's or the Tutor's triage of one headline (board_brief_link, action note). */
export interface NewsRoleNote { importance: 'high' | 'medium' | 'low'; integrate: string; at: string }
export interface NewsBrief {
  lede: NewsText; stories: NewsStory[]; alsoNoted: string[]; coverageNote?: NewsText;
  /** #276: the day's headlines, story ids in rank order. Their stories are not repeated in the sections. */
  headlines?: string[];
}
export interface NewsAgentRun {
  id: string; role: 'reader' | 'coordinator' | 'weekly'; group: NewsGroup | null;
  provider: 'codex' | 'claude'; model: string; effort: string;
  nativeSessionId: string | null; startedAt: string; finishedAt: string | null;
  outcome: NewsOutcome; error: string | null; items: number; inputTokens: number | null; outputTokens: number | null;
  reused?: boolean;
  /** The reader batch (#266): a few sources of one group, e.g. `releases-2`; a retry adds `-r`, `-r1`, `-r2`. */
  batch?: string;
  fallback?: RoutineStageFallback;
  openedUrls?:string[];openedUrlsTruncated?:boolean;
  /** #611: skill injected from disk (voix) and its sha256, or skill not loaded. */
  skill?: SkillReceipt;
}
export interface NewsEdition {
  id: string; date: string; status: NewsOutcome; scheduledAt: string; startedAt: string; finishedAt: string | null;
  trigger: 'schedule' | 'catch-up' | 'manual'; attempt: number; sourcesVersion?:number; stageSettingsVersion?:number; runs: NewsAgentRun[];
  coverage: NewsCoverage[]; items: NewsItem[]; brief: NewsBrief | null; error: string | null;
  /** The Tutor's answers by story id. They never change the brief itself. */
  tutorLinks?: Record<string, NewsTutorLink>;
  /** The one `morning-brief-items` event sent to the Tutor after publication. */
  tutorEvent?: { state: 'queued' | 'skipped' | 'failed'; eventId: string | null; items: number; reason?: string };
  /** Size of the prepared summary the coordinator received, in characters. */
  preparedChars?: number;
  /** #276: the Coach's and the Tutor's notes, by story id. They never change the brief itself. */
  roleNotes?: Record<string, { coach?: NewsRoleNote; tutor?: NewsRoleNote }>;
  /** #276: the `morning-brief-items` event sent to the Coach. */
  coachEvent?: { state: 'queued' | 'skipped' | 'failed'; eventId: string | null; items: number; reason?: string };
  /** #276: what the code collector fetched, and the size of each strong-model request. */
  collection?: { since: string; at: string; sources: number; read: number; empty: number; failed: number; raw: number; cards: number;
    cardFallbacks: number; explainChars: number[] };
}
export type NewsInteractionKind = 'expanded' | 'opened' | 'saved' | 'unsaved' | 'done' | 'undone' | 'more' | 'less' | 'not-now';
export interface NewsInteraction { id: string; editionId: string; targetId: string; kind: NewsInteractionKind; at: string }
export interface NewsReadingState { targetId: string; saved: boolean; done: boolean; feedback: 'more' | 'less' | 'not-now' | null; openedAt: string | null }
export interface NewsTopicPreference { topic: NewsTopic; weight: number }
export interface NewsPreferences {
  enabled: boolean; includeConversations: boolean; readingMinutes: number;
  topics: NewsTopicPreference[]; targetTime: '08:30'; timezone: string;
  /** #276: the local project (id or slug) the long explanations tie each headline to. Unset: the latest updated one. */
  mainProject?: string | null;
}
export interface NewsTraceSignals {
  from: string; to: string; sessions: number; requests: number; topics: { topic: NewsTopic; count: number }[];
  excluded: number; truncated: boolean; enabled: boolean;
}
export interface NewsAdjustment { topic: NewsTopic; before: number; after: number; reason: NewsText; evidence: { more: number; less: number; saved: number; done: number; requests: number } }
export interface NewsWeeklyReview {
  id: string; weekOf: string; createdAt: string; summary: NewsText; changes: NewsAdjustment[];
  traces: NewsTraceSignals; run: NewsAgentRun; revertedAt: string | null;
  /** #418: how the review was started (since round 3 of PR 440); absent on older reviews. Only `schedule` takes the weekly slot. */
  trigger?: 'schedule' | 'catch-up' | 'manual';
}
export interface NewsSchedule {
  dailyAutomationId: string | null; personalAutomationId: string | null; weeklyAutomationId: string | null;
  installedAt: string | null; collectionTime: string; targetTime: string; weeklyTime: string;
}
export interface NewsSnapshot {
  now: string; today: string; demo: boolean; edition: NewsEdition | null; lastGood: NewsEdition | null;
  archive: { id: string; date: string; status: NewsOutcome; finishedAt: string | null; stories: number }[];
  sources: NewsSourceView[]; reading: NewsReadingState[]; saved: { story: NewsStory; editionId: string; date: string; items: NewsItem[] }[];
  preferences: NewsPreferences; weekly: NewsWeeklyReview | null; schedule: NewsSchedule;
  catchUpDue: boolean; running: boolean;
  sourceHistory?: { date: string; states: { sourceId: string; state: NewsSourceState }[] }[];
}
export interface NewsRunReceipt { editionId: string | null; accepted: boolean; reason: 'started' | 'running' | 'complete' | 'disabled' | 'cooldown' }
