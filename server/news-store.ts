import { boardTimezone } from '../shared/board-settings';
import { NewsSourceRegistry, privateSourceText, readNewsSourceAllow } from './news-source-registry';
import { repeatKey } from './news-brief';
import { DatabaseSync } from 'node:sqlite';
import type { TodayJobResult } from '../shared/today';
import {
  NEWS_TOPICS,
  type NewsEdition, type NewsRoleNote, type NewsInteraction, type NewsInteractionKind, type NewsPreferences,
  type NewsReadingState, type NewsRunReceipt, type NewsSchedule, type NewsSnapshot,
  type NewsSourceView, type NewsTopic, type NewsWeeklyReview,
} from '../shared/news';
export type NewsTutorLinkInput = { kind: 'course' | 'concept' | 'skill'; id: string; label: string } | 'none';

type InteractionInput = Pick<NewsInteraction, 'id' | 'editionId' | 'targetId' | 'kind'>;
type TopicEvidence = { topic: NewsTopic; more: number; less: number; saved: number; done: number };
type PayloadRow = { payload: string };
type InteractionRow = { id: string; edition_id: string; target_id: string; kind: NewsInteractionKind; at: string };
const INTERACTIONS = new Set<NewsInteractionKind>(['expanded', 'opened', 'saved', 'unsaved', 'done', 'undone', 'more', 'less', 'not-now']);
const OUTCOMES = new Set(['running', 'complete', 'partial', 'failed', 'interrupted']);
const TOPICS = new Set<string>(NEWS_TOPICS);
const RETRY_DELAY_MS = 15 * 60_000;
const MAX_ATTEMPTS = 3;
const paris = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: boardTimezone(), year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export class NewsStoreError extends Error {
  constructor(readonly code: 'invalid' | 'not-found' | 'conflict', message: string) {
    super(message);
    this.name = 'NewsStoreError';
  }
}

function invalid(message: string): never { throw new NewsStoreError('invalid', message); }
function conflict(message: string): never { throw new NewsStoreError('conflict', message); }
function identifier(value: string, field: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512) invalid(`Invalid ${field}.`);
}
function timestamp(value: string): number {
  const result = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(result)) invalid('Invalid timestamp.');
  return result;
}
function dateKey(value: string) {
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) invalid('Invalid edition date.');
}
function parts(now: string) {
  return Object.fromEntries(paris().formatToParts(timestamp(now)).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
}
function parisDate(now: string): string {
  const p = parts(now);
  return `${p.year}-${p.month}-${p.day}`;
}
function scheduledAt(date: string): string {
  const nominal = `${date}T08:30:00.000Z`;
  const p = parts(nominal);
  const localAsUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
  return new Date(timestamp(nominal) - (localAsUtc - timestamp(nominal))).toISOString();
}
function good(edition: NewsEdition | null): boolean {
  return !!edition && (edition.status === 'complete' || edition.status === 'partial') && edition.brief !== null;
}
function same(left: unknown, right: unknown): boolean {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, canonical(child)]))
      : value;
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}
function integer(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) invalid(`Invalid ${name}.`);
}
function interaction(row: InteractionRow): NewsInteraction {
  return { id: row.id, editionId: row.edition_id, targetId: row.target_id, kind: row.kind, at: row.at };
}

export class NewsStore {
  readonly sources: NewsSourceRegistry;
  /** `dataDir`: the data folder that holds the local news-source allow-list. */
  constructor(readonly db: DatabaseSync, private readonly defaultsEnabled = true, dataDir: string | null = null) {
    const existing = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='news_settings'").get());
    this.defaultsEnabled ||= existing;
    db.exec(`
      CREATE TABLE IF NOT EXISTS news_settings (name TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS news_editions (
        id TEXT PRIMARY KEY, date TEXT NOT NULL UNIQUE, payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS news_edition_attempts (
        edition_id TEXT NOT NULL, attempt INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (edition_id, attempt)
      );
      CREATE TABLE IF NOT EXISTS news_interactions (
        id TEXT PRIMARY KEY, edition_id TEXT NOT NULL, target_id TEXT NOT NULL,
        kind TEXT NOT NULL, at TEXT NOT NULL, at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS news_interactions_time ON news_interactions(at_ms);
      CREATE TABLE IF NOT EXISTS news_weekly_reviews (
        id TEXT PRIMARY KEY, week_of TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, payload TEXT NOT NULL
      );
    `);
    // Save the initial choice once. A fresh install stays disabled after its first restart.
    db.prepare("INSERT OR IGNORE INTO news_settings(name,payload) VALUES('preferences',?)").run(JSON.stringify(this.preferences()));
    this.sources=new NewsSourceRegistry(db, privateSourceText, readNewsSourceAllow(dataDir));
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private setting<T>(name: string, fallback: T): T {
    const row = this.db.prepare('SELECT payload FROM news_settings WHERE name=?').get(name) as PayloadRow | undefined;
    return row ? JSON.parse(row.payload) as T : fallback;
  }
  private writeSetting(name: string, value: unknown): void {
    this.db.prepare('INSERT INTO news_settings(name,payload) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET payload=excluded.payload').run(name, JSON.stringify(value));
  }

  preferences(): NewsPreferences {
    return { ...this.setting<NewsPreferences>('preferences', {
      enabled: this.defaultsEnabled, includeConversations: true, readingMinutes: 20,
      topics: NEWS_TOPICS.map(topic => ({ topic, weight: 1 })), targetTime: '08:30', timezone: boardTimezone(),
    }), timezone: boardTimezone() };
  }

  updatePreferences(changes: { enabled?: boolean; includeConversations?: boolean; readingMinutes?: number; mainProject?: string | null }): NewsPreferences {
    if (changes.mainProject !== undefined && changes.mainProject !== null && (typeof changes.mainProject !== 'string' || !/^[\w:.-]{1,120}$/.test(changes.mainProject))) invalid('Invalid main project.');
    if (changes.enabled !== undefined && typeof changes.enabled !== 'boolean') invalid('Invalid enabled preference.');
    if (changes.includeConversations !== undefined && typeof changes.includeConversations !== 'boolean') invalid('Invalid conversation preference.');
    if (changes.readingMinutes !== undefined && (!Number.isInteger(changes.readingMinutes) || changes.readingMinutes < 1 || changes.readingMinutes > 120)) invalid('Reading time must be between 1 and 120 minutes.');
    return this.transaction(() => {
      const value = this.preferences();
      if (changes.enabled !== undefined) value.enabled = changes.enabled;
      if (changes.includeConversations !== undefined) value.includeConversations = changes.includeConversations;
      if (changes.readingMinutes !== undefined) value.readingMinutes = changes.readingMinutes;
      if (changes.mainProject !== undefined) value.mainProject = changes.mainProject;
      this.writeSetting('preferences', value);
      return value;
    });
  }

  schedule(): NewsSchedule {
    return this.setting<NewsSchedule>('schedule', {
      dailyAutomationId: null, personalAutomationId: null, weeklyAutomationId: null, installedAt: null,
      collectionTime: '07:45', targetTime: '08:30', weeklyTime: 'Sunday 18:00',
    });
  }

  setSchedule(changes: Partial<NewsSchedule>): void {
    const allowed = new Set(Object.keys(this.schedule()));
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined) continue;
      if (!allowed.has(key) || (value !== null && typeof value !== 'string')) invalid('Invalid schedule field.');
      if (value === null && ['collectionTime', 'targetTime', 'weeklyTime'].includes(key)) invalid('Schedule times cannot be empty.');
    }
    if (changes.installedAt !== undefined && changes.installedAt !== null) timestamp(changes.installedAt);
    for (const clock of [changes.collectionTime, changes.targetTime]) {
      if (clock !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock)) invalid('Invalid schedule time.');
    }
    const supplied = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
    this.transaction(() => this.writeSetting('schedule', { ...this.schedule(), ...supplied }));
  }

  edition(date: string): NewsEdition | null {
    dateKey(date);
    const row = this.db.prepare('SELECT payload FROM news_editions WHERE date=?').get(date) as PayloadRow | undefined;
    return row ? JSON.parse(row.payload) as NewsEdition : null;
  }

  private editionById(id: string): NewsEdition | null {
    const row = this.db.prepare('SELECT payload FROM news_editions WHERE id=?').get(id) as PayloadRow | undefined;
    return row ? JSON.parse(row.payload) as NewsEdition : null;
  }
  /** Exact displayed attempt for assistant context. Never substitutes another edition. */
  contextEdition(id:string,attempt?:number):NewsEdition|null {
    if(attempt===undefined)return this.editionById(id);
    const row=this.db.prepare('SELECT payload FROM news_edition_attempts WHERE edition_id=? AND attempt=?').get(id,attempt) as PayloadRow|undefined;
    return row?JSON.parse(row.payload):null;
  }
  editionForTarget(id:string,targetId:string):NewsEdition|null {
    const current=this.editionById(id);
    if(current&&(current.items.some(i=>i.id===targetId)||current.brief?.stories.some(s=>s.id===targetId)))return current;
    const row=this.db.prepare(`SELECT payload FROM news_edition_attempts WHERE edition_id=? AND
      (EXISTS(SELECT 1 FROM json_each(payload,'$.brief.stories') WHERE json_extract(value,'$.id')=?)
       OR EXISTS(SELECT 1 FROM json_each(payload,'$.items') WHERE json_extract(value,'$.id')=?))
      ORDER BY attempt DESC LIMIT 1`).get(id,targetId,targetId) as PayloadRow|undefined;
    return row?JSON.parse(row.payload):null;
  }

  private writeEdition(edition: NewsEdition): void {
    const value = JSON.stringify(edition);
    this.db.prepare('INSERT INTO news_editions(id,date,payload) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(edition.id, edition.date, value);
    this.db.prepare('INSERT INTO news_edition_attempts(edition_id,attempt,payload) VALUES(?,?,?) ON CONFLICT(edition_id,attempt) DO UPDATE SET payload=excluded.payload').run(edition.id, edition.attempt, value);
  }

  private validateEdition(edition: NewsEdition): void {
    dateKey(edition.date);
    identifier(edition.id, 'edition ID');
    if (!OUTCOMES.has(edition.status) || !Number.isInteger(edition.attempt) || edition.attempt < 1 || edition.attempt > MAX_ATTEMPTS) invalid('Invalid edition state.');
    timestamp(edition.startedAt); timestamp(edition.scheduledAt);
    if (edition.finishedAt !== null) timestamp(edition.finishedAt);
    if (edition.status === 'complete' && edition.brief === null) invalid('A complete edition requires a briefing.');
    const ids = new Set<string>();
    for (const target of [...edition.items, ...(edition.brief?.stories ?? [])]) {
      identifier(target.id, 'target ID');
      if (ids.has(target.id)) invalid('Edition target IDs must be unique.');
      ids.add(target.id);
      if (target.topics.some(topic => !TOPICS.has(topic))) invalid('Unknown news topic.');
    }
    for (const story of edition.brief?.stories ?? []) {
      if (story.itemIds.some(id => !edition.items.some(item => item.id === id))) invalid('A story references an unknown item.');
    }
  }
  saveEdition(edition: NewsEdition): void {
    this.validateEdition(edition);
    this.transaction(() => {
      const previous = this.edition(edition.date), byId = this.editionById(edition.id);
      if (byId && byId.date !== edition.date) conflict('An edition ID cannot change dates.');
      if (previous && (previous.id !== edition.id || previous.attempt !== edition.attempt || previous.startedAt !== edition.startedAt)) conflict('This edition attempt is no longer current.');
      if (good(previous) && !good(edition)) conflict('A completed briefing cannot be replaced by an unfinished attempt.');
      this.writeEdition(edition);
    });
  }
  /** Publish an explicitly requested editorial revision atomically; retain the previous edition until ready. */
  reviseCompleted(edition:NewsEdition,expectedFinishedAt:string):void {
    this.validateEdition(edition);
    this.transaction(()=>{
      const previous=this.edition(edition.date);
      if(!good(previous)||!good(edition)||previous!.id!==edition.id||previous!.finishedAt!==expectedFinishedAt||edition.attempt!==previous!.attempt+1)conflict('The published edition changed during revision.');
      this.writeEdition(edition);
    });
  }

  /**
   * The Tutor's answers (board_brief_link, #266), stored on the published edition. They never touch the brief or its
   * status. An answer names a story of that edition; "none" is a real answer too.
   */
  setTutorLinks(date: string, links: { itemId: string; link: NewsTutorLinkInput }[], now: string): NewsEdition {
    dateKey(date); timestamp(now);
    return this.transaction(() => {
      const edition = this.edition(date);
      if (!edition || !good(edition)) throw new NewsStoreError('not-found', 'NEWS_BRIEF_NOT_PUBLISHED');
      const stories = new Set(edition.brief!.stories.map(s => s.id));
      for (const { itemId } of links) if (!stories.has(itemId)) invalid('NEWS_BRIEF_ITEM_UNKNOWN');
      const at = new Date(timestamp(now)).toISOString();
      edition.tutorLinks = { ...edition.tutorLinks };
      for (const { itemId, link } of links) edition.tutorLinks[itemId] = link === 'none' ? { kind: 'none', at } : { kind: link.kind, id: link.id, label: link.label, at };
      this.writeEdition(edition);
      return edition;
    });
  }
  /**
   * The Coach's or the Tutor's triage (board_brief_link action note, #276), stored on the published edition by story
   * id. A second note from the same role replaces its first. It never touches the brief or its status.
   */
  setRoleNotes(date: string, role: 'coach' | 'tutor', notes: { itemId: string; importance: NewsRoleNote['importance']; integrate: string }[], now: string): NewsEdition {
    dateKey(date); timestamp(now);
    return this.transaction(() => {
      const edition = this.edition(date);
      if (!edition || !good(edition)) throw new NewsStoreError('not-found', 'NEWS_BRIEF_NOT_PUBLISHED');
      const stories = new Set(edition.brief!.stories.map(s => s.id));
      for (const { itemId } of notes) if (!stories.has(itemId)) invalid('NEWS_BRIEF_ITEM_UNKNOWN');
      const at = new Date(timestamp(now)).toISOString();
      edition.roleNotes = { ...edition.roleNotes };
      for (const { itemId, importance, integrate } of notes) edition.roleNotes[itemId] = { ...edition.roleNotes[itemId], [role]: { importance, integrate: integrate.trim(), at } };
      this.writeEdition(edition);
      return edition;
    });
  }
  /** Items the Tutor already linked in the 7 days up to and including this date, as `repeat key|title`. */
  linkedUrls(date: string): string[] {
    dateKey(date);
    const cutoff = new Date(Date.parse(date + 'T12:00:00Z') - 7 * 86400_000).toISOString().slice(0, 10);
    return (this.db.prepare("SELECT payload FROM news_editions WHERE date>=? AND date<=? AND json_type(payload,'$.tutorLinks')='object'").all(cutoff, date) as PayloadRow[])
      .flatMap(row => {
        const edition = JSON.parse(row.payload) as NewsEdition, items = new Map(edition.items.map(i => [i.id, i]));
        return (edition.brief?.stories ?? []).filter(s => edition.tutorLinks?.[s.id]).flatMap(s => { const item = items.get(s.itemIds[0]); return item ? [`${repeatKey(item.url)}|${item.title}`] : []; });
      });
  }

  private retryAllowed(edition: NewsEdition | null, now: string): boolean {
    return !edition || (!good(edition) && edition.status !== 'running' && edition.attempt < MAX_ATTEMPTS
      && timestamp(now) - timestamp(edition.finishedAt ?? edition.startedAt) >= RETRY_DELAY_MS);
  }

  /**
   * `startFailure` (#418): the code of a worker that could not even be spawned. The attempt is then written already
   * failed, in this one transaction: never a `running` edition that a stop before a second write would leave behind.
   */
  begin(date: string, trigger: 'schedule' | 'catch-up' | 'manual', now: string, capture?:()=>Pick<NewsEdition,'stageSettingsVersion'|'sourcesVersion'>, startFailure?: string): { edition: NewsEdition | null; receipt: NewsRunReceipt } {
    dateKey(date); timestamp(now);
    if (!['schedule', 'catch-up', 'manual'].includes(trigger)) invalid('Invalid briefing trigger.');
    return this.transaction(() => {
      const previous = this.edition(date);
      const reject = (reason: NewsRunReceipt['reason']) => ({ edition: previous, receipt: { editionId: previous?.id ?? null, accepted: false, reason } });
      if (!this.preferences().enabled) return reject('disabled');
      if (good(previous)) return reject('complete');
      if (previous?.status === 'running') return reject('running');
      if (!this.retryAllowed(previous, now)) return reject('cooldown');
      const edition: NewsEdition = {
        id: previous?.id ?? `news:${date}`, date, status: 'running', scheduledAt: scheduledAt(date),
        startedAt: new Date(timestamp(now)).toISOString(), finishedAt: null, trigger, attempt: (previous?.attempt ?? 0) + 1,
        runs: [], coverage: [], items: [], brief: null, error: null,
        ...capture?.(),
      };
      if (startFailure) { edition.status = 'failed'; edition.finishedAt = edition.startedAt; edition.error = startFailure; }
      this.writeEdition(edition);
      return { edition, receipt: { editionId: edition.id, accepted: true, reason: 'started' } };
    });
  }

  interact(input: InteractionInput, now: string): NewsInteraction {
    identifier(input.id, 'interaction ID'); identifier(input.editionId, 'edition ID'); identifier(input.targetId, 'target ID');
    if (!INTERACTIONS.has(input.kind)) invalid('Invalid news interaction.');
    const at = new Date(timestamp(now)).toISOString();
    return this.transaction(() => {
      const previous = this.db.prepare('SELECT * FROM news_interactions WHERE id=?').get(input.id) as InteractionRow | undefined;
      if (previous) {
        if (previous.edition_id !== input.editionId || previous.target_id !== input.targetId || previous.kind !== input.kind) conflict('This interaction ID was used for another action.');
        return interaction(previous);
      }
      const edition = this.editionForTarget(input.editionId,input.targetId);
      if (!edition) throw new NewsStoreError('not-found', 'Unknown briefing.');
      const story = edition.brief?.stories.some(story => story.id === input.targetId);
      const item = input.kind === 'opened' && edition.items.some(item => item.id === input.targetId);
      if (!story && !item) throw new NewsStoreError('not-found', 'This action requires a briefing story; source links only accept opened events.');
      const event: NewsInteraction = { ...input, at };
      this.db.prepare('INSERT INTO news_interactions(id,edition_id,target_id,kind,at,at_ms) VALUES(?,?,?,?,?,?)').run(event.id, event.editionId, event.targetId, event.kind, event.at, timestamp(event.at));
      return event;
    });
  }

  private interactions(before?: string): NewsInteraction[] {
    const rows = (before === undefined
      ? this.db.prepare('SELECT * FROM news_interactions ORDER BY at_ms,rowid').all()
      : this.db.prepare('SELECT * FROM news_interactions WHERE at_ms<? ORDER BY at_ms,rowid').all(timestamp(before))) as InteractionRow[];
    return rows.map(interaction);
  }

  reading(): NewsReadingState[] {
    const states = new Map<string, NewsReadingState>();
    for (const event of this.interactions()) {
      const state = states.get(event.targetId) ?? { targetId: event.targetId, saved: false, done: false, feedback: null, openedAt: null };
      if (event.kind === 'saved' || event.kind === 'unsaved') state.saved = event.kind === 'saved';
      if (event.kind === 'done' || event.kind === 'undone') state.done = event.kind === 'done';
      if (event.kind === 'more' || event.kind === 'less' || event.kind === 'not-now') state.feedback = event.kind;
      if (event.kind === 'opened') state.openedAt = event.at;
      states.set(event.targetId, state);
    }
    return [...states.values()].sort((a, b) => a.targetId.localeCompare(b.targetId));
  }

  feedback(from: string, to: string): TopicEvidence[] {
    if (timestamp(from) >= timestamp(to)) invalid('Invalid feedback period.');
    const latest = new Map<string, NewsInteraction>();
    for (const event of this.interactions(to)) {
      const family = ['saved', 'unsaved'].includes(event.kind) ? 'saved'
        : ['done', 'undone'].includes(event.kind) ? 'done'
          : ['more', 'less', 'not-now'].includes(event.kind) ? 'feedback' : null;
      if (family) latest.set(`${event.targetId}\0${family}`, event);
    }
    const evidence = new Map<NewsTopic, TopicEvidence>(NEWS_TOPICS.map(topic => [topic, { topic, more: 0, less: 0, saved: 0, done: 0 }]));
    const editions = new Map<string, NewsEdition | null>();
    for (const event of latest.values()) {
      if (timestamp(event.at) < timestamp(from) || !['more', 'less', 'saved', 'done'].includes(event.kind)) continue;
      const key=`${event.editionId}:${event.targetId}`;
      if (!editions.has(key)) editions.set(key, this.editionForTarget(event.editionId,event.targetId));
      const edition = editions.get(key);
      const target = edition?.items.find(item => item.id === event.targetId) ?? edition?.brief?.stories.find(story => story.id === event.targetId);
      for (const topic of new Set(target?.topics ?? [])) evidence.get(topic)![event.kind as 'more' | 'less' | 'saved' | 'done']++;
    }
    return [...evidence.values()];
  }

  latestWeekly(): NewsWeeklyReview | null {
    const row = this.db.prepare('SELECT payload FROM news_weekly_reviews ORDER BY week_of DESC,created_at DESC LIMIT 1').get() as PayloadRow | undefined;
    return row ? JSON.parse(row.payload) as NewsWeeklyReview : null;
  }

  /** `day`: the day of the slot the review was admitted for (#418); its week is checked, not the day it was written. */
  applyWeekly(review: NewsWeeklyReview, day: string = parisDate(review.createdAt)): void {
    identifier(review.id, 'weekly review ID'); dateKey(review.weekOf); timestamp(review.createdAt); dateKey(day);
    const weekStart = timestamp(`${review.weekOf}T00:00:00Z`);
    const reviewDay = timestamp(`${day}T00:00:00Z`);
    if (new Date(weekStart).getUTCDay() !== 1 || reviewDay < weekStart || reviewDay >= weekStart + 7 * 86_400_000) invalid('weekOf must be the Monday of the review week in Paris.');
    if (review.revertedAt !== null) invalid('A new weekly review cannot already be reverted.');
    const traces = review.traces;
    if (timestamp(traces.from) >= timestamp(traces.to) || timestamp(traces.to) > timestamp(review.createdAt)) invalid('Invalid weekly evidence period.');
    integer(traces.sessions, 'session count'); integer(traces.requests, 'request count'); integer(traces.excluded, 'excluded count');
    const traceCounts = new Map<NewsTopic, number>();
    for (const entry of traces.topics) {
      if (!TOPICS.has(entry.topic) || traceCounts.has(entry.topic)) invalid('Invalid trace topic.');
      integer(entry.count, 'topic request count');
      if (entry.count > traces.requests) invalid('Topic evidence exceeds the number of requests.');
      traceCounts.set(entry.topic, entry.count);
    }
    if (!traces.enabled && (traces.requests > 0 || traces.sessions > 0 || [...traceCounts.values()].some(Boolean))) invalid('Disabled conversation reading cannot provide trace evidence.');
    this.transaction(() => {
      const prior = this.db.prepare('SELECT payload FROM news_weekly_reviews WHERE id=? OR week_of=?').all(review.id, review.weekOf) as PayloadRow[];
      if (prior.length) {
        if (prior.length === 1 && same(JSON.parse(prior[0].payload), review)) return;
        conflict('This week already has a preference review.');
      }
      const latest = this.latestWeekly();
      if (latest && latest.weekOf >= review.weekOf) conflict('A newer weekly review already exists.');
      const prefs = this.preferences();
      const actual = new Map(this.feedback(traces.from, traces.to).map(entry => [entry.topic, entry]));
      const seen = new Set<NewsTopic>();
      for (const change of review.changes) {
        if (!TOPICS.has(change.topic) || seen.has(change.topic)) invalid('A review may adjust each known topic once.');
        seen.add(change.topic);
        const current = prefs.topics.find(entry => entry.topic === change.topic)!;
        if (current.weight !== change.before) conflict('The topic preference changed before this review was applied.');
        if (!Number.isFinite(change.after) || change.after < 0.5 || change.after > 2
          || change.after < change.before * 0.75 - 1e-9 || change.after > change.before * 1.25 + 1e-9) invalid('A topic change must stay within 0.5–2 and 25% of its previous weight.');
        for (const key of ['more', 'less', 'saved', 'done', 'requests'] as const) integer(change.evidence[key], `${key} evidence`);
        for (const key of ['more', 'less', 'saved', 'done'] as const) {
          if (change.evidence[key] > actual.get(change.topic)![key]) invalid('Review evidence exceeds recorded feedback.');
        }
        if (change.evidence.requests > (traceCounts.get(change.topic) ?? 0)
          || (!prefs.includeConversations && change.evidence.requests > 0)) invalid('Review evidence exceeds authorized conversation signals.');
        const positive = change.evidence.more + change.evidence.saved + change.evidence.done + change.evidence.requests;
        if (change.after > change.before && !positive) invalid('Increasing a topic needs positive evidence.');
        if (change.after < change.before && !change.evidence.less) invalid('Decreasing a topic needs explicit negative feedback.');
        current.weight = change.after;
      }
      this.db.prepare('INSERT INTO news_weekly_reviews(id,week_of,created_at,payload) VALUES(?,?,?,?)').run(review.id, review.weekOf, review.createdAt, JSON.stringify(review));
      this.writeSetting('preferences', prefs);
    });
  }

  revertWeekly(id: string, now: string): NewsWeeklyReview {
    identifier(id, 'weekly review ID'); timestamp(now);
    return this.transaction(() => {
      const row = this.db.prepare('SELECT payload FROM news_weekly_reviews WHERE id=?').get(id) as PayloadRow | undefined;
      if (!row) throw new NewsStoreError('not-found', 'Unknown weekly review.');
      const review = JSON.parse(row.payload) as NewsWeeklyReview;
      if (review.revertedAt !== null) return review;
      if (timestamp(now) < timestamp(review.createdAt)) invalid('A reversal cannot precede the review.');
      const prefs = this.preferences();
      for (const change of review.changes) {
        const current = prefs.topics.find(entry => entry.topic === change.topic)!;
        if (current.weight !== change.after) conflict('A later preference change prevents this reversal.');
        current.weight = change.before;
      }
      review.revertedAt = new Date(timestamp(now)).toISOString();
      this.writeSetting('preferences', prefs);
      this.db.prepare('UPDATE news_weekly_reviews SET payload=? WHERE id=?').run(JSON.stringify(review), id);
      return review;
    });
  }

  /** Small result rows only. A visit neither recovers a worker nor starts a job. */
  resultsSince(since: string, through: string): TodayJobResult[] {
    return this.db.prepare(`SELECT json_extract(payload,'$.id') AS id, json_extract(payload,'$.date') AS date,
      json_extract(payload,'$.finishedAt') AS at, json_extract(payload,'$.status') AS status,
      coalesce(json_array_length(payload,'$.brief.stories'),0) AS count, json_extract(payload,'$.attempt') AS attempt
      FROM (SELECT payload FROM news_editions UNION SELECT payload FROM news_edition_attempts)
      WHERE json_extract(payload,'$.finishedAt')>? AND json_extract(payload,'$.finishedAt')<=?
      AND json_extract(payload,'$.status') IN ('complete','partial','failed','interrupted')
      ORDER BY at DESC LIMIT 8`).all(since, through) as unknown as TodayJobResult[];
  }
  snapshot(sources: NewsSourceView[], now: string, demo = false): NewsSnapshot {
    const today = parisDate(now), edition = this.edition(today), preferences = this.preferences();
    const archive = (this.db.prepare('SELECT payload FROM news_editions WHERE date<=? ORDER BY date DESC LIMIT 30').all(today) as PayloadRow[]).map(row => JSON.parse(row.payload) as NewsEdition);
    const lastGoodRow = this.db.prepare("SELECT payload FROM news_editions WHERE date<=? AND json_extract(payload,'$.status') IN ('complete','partial') AND json_type(payload,'$.brief')='object' ORDER BY date DESC LIMIT 1").get(today) as PayloadRow | undefined;
    const reading = this.reading(), wantedIds = new Set(reading.filter(state => state.saved).map(state => state.targetId));
    const savedEditions = wantedIds.size ? (this.db.prepare(`
      SELECT edition.payload FROM (SELECT payload FROM news_editions UNION ALL SELECT payload FROM news_edition_attempts) edition
      WHERE json_extract(edition.payload,'$.date')<=? AND EXISTS (
        SELECT 1 FROM json_each(edition.payload, '$.brief.stories') story
        JOIN json_each(?) wanted ON wanted.value=json_extract(story.value, '$.id')
      ) ORDER BY json_extract(edition.payload,'$.date') DESC,json_extract(edition.payload,'$.attempt') DESC
    `).all(today, JSON.stringify([...wantedIds])) as PayloadRow[]).map(row => JSON.parse(row.payload) as NewsEdition) : [];
    const saved: NewsSnapshot['saved'] = [], savedIds = new Set<string>();
    for (const past of savedEditions) for (const story of past.brief?.stories ?? []) {
      if (savedIds.has(story.id) || !wantedIds.has(story.id)) continue;
      savedIds.add(story.id);
      saved.push({ story, editionId: past.id, date: past.date, items: past.items.filter(item => story.itemIds.includes(item.id)) });
    }
    const clock = parts(now);
    const afterTarget = Number(clock.hour) * 60 + Number(clock.minute) >= 8 * 60 + 30;
    return {
      now: new Date(timestamp(now)).toISOString(), today, demo, edition,
      lastGood: lastGoodRow ? JSON.parse(lastGoodRow.payload) as NewsEdition : null,
      archive: archive.map(entry => ({ id: entry.id, date: entry.date, status: entry.status, finishedAt: entry.finishedAt, stories: entry.brief?.stories.length ?? 0 })),
      sources, reading, saved, preferences, weekly: this.latestWeekly(), schedule: this.schedule(),
      sourceHistory:this.sourceHistory(today),
      catchUpDue: preferences.enabled && afterTarget && this.retryAllowed(edition, now), running: edition?.status === 'running',
    };
  }
  sourceHistory(through:string):NonNullable<NewsSnapshot['sourceHistory']>{
    dateKey(through);
    return (this.db.prepare('SELECT payload FROM news_editions WHERE date<=? ORDER BY date DESC LIMIT 7').all(through) as PayloadRow[])
      .map(row=>JSON.parse(row.payload) as NewsEdition).map(entry=>({date:entry.date,states:entry.coverage.map(({sourceId,state})=>({sourceId,state}))}));
  }
}
