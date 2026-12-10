import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { NEWS_TOPICS, type NewsItem, type NewsSection, type NewsSourceView, type NewsStory, type NewsText, type NewsTopic } from '../shared/news';
import type { RoutineStageModel } from '../shared/workflow-details';
import type { RawNewsItem } from './news-collect';
import { learningProfile } from './news-brief';
import { renderPipelinePrompt } from './routine-prompts';

/*
 * The model steps of the morning brief v3 (#276), on text the code collector already fetched. No step browses.
 * 1. Item cards: the small reader model (Haiku) reads a few raw items per call and says what each is, in two lines,
 *    with a section guess and an importance for him. A failed batch falls back to a plain card made by code.
 * 2. Long explanations: one bounded strong-model call per headline, each request under 16,000 characters.
 */

/** Raw items per card call, and the text each one shows. About 8 × 1,300 + 1,800 ≈ 12,000 characters. */
export const CARD_BATCH = 8;
export const CARD_TEXT = 1_100;
/** At most this many raw items reach the card step; the weakest leave first. */
export const CARD_ITEMS_MAX = 120;
/** Item cards are a light reading task: the reader model runs at this effort or lower, whatever its stage setting. */
export const CARD_EFFORT = 'low';
export const CARD_CALL_MS = 4 * 60_000;
export const EXPLAIN_CALL_MS = 6 * 60_000;
/** Each explanation request aims below this, under the 16,000-character strong-model limit. */
export const EXPLAIN_TARGET = 14_500;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const TOPIC = z.enum(NEWS_TOPICS as [NewsTopic, ...NewsTopic[]]);
export const CardSchema = z.object({ cards: z.array(z.object({
  id: z.string().min(1).max(20), what: z.string().trim().min(1).max(160), summary: z.string().trim().min(1).max(420),
  section: z.enum(['models', 'uses', 'papers', 'clinical', 'other']), importance: z.number().int().min(1).max(5), topics: z.array(TOPIC).min(1).max(3),
}).strict()).max(CARD_BATCH * 2) }).strict();
export const ExplainSchema = z.object({ explanation: z.object({ en: z.string().trim().min(300).max(2800), fr: z.string().trim().min(300).max(3200) }).strict() }).strict();

const clip = (value: string, size: number) => { const flat = value.trim(); return flat.length > size ? flat.slice(0, size - 1).trimEnd() + '…' : flat; };
const flat = (value: string) => value.replace(/\s+/g, ' ').trim();

/** The card model: the configured reader model, at CARD_EFFORT or lower. */
export function cardSelection(readers: RoutineStageModel): RoutineStageModel {
  const at = EFFORTS.indexOf(readers.effort), cap = EFFORTS.indexOf(CARD_EFFORT);
  return { ...readers, effort: at >= 0 && at <= cap ? readers.effort : CARD_EFFORT };
}

/** Before the cards: the strongest raw items, by source kind, signal and the source's own order. */
export function shortlist(items: RawNewsItem[], sources: NewsSourceView[], max = CARD_ITEMS_MAX): RawNewsItem[] {
  if (items.length <= max) return items;
  const kinds = new Map(sources.map(s => [s.id, s.kind])), weight = { primary: 3, analysis: 2, community: 1 } as const;
  const position = new Map<string, number>(), seen = new Map<string, number>();
  for (const item of items) { const n = seen.get(item.sourceId) ?? 0; position.set(item.id, n); seen.set(item.sourceId, n + 1); }
  const score = (item: RawNewsItem) => weight[kinds.get(item.sourceId) ?? 'community'] + Math.log10((item.signal ?? 0) + 1) - 0.5 * position.get(item.id)!;
  return [...items].sort((a, b) => score(b) - score(a)).slice(0, max);
}

export function cardBatches(items: RawNewsItem[], size = CARD_BATCH): RawNewsItem[][] {
  const batches: RawNewsItem[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  return batches;
}
/** The card request: short ids (r1, r2…) so the model never copies a URL or a hash. */
export function cardPrompt(batch: RawNewsItem[], sources: NewsSourceView[], date: string, profile: string): string {
  const names = new Map(sources.map(s => [s.id, s.name]));
  const items = batch.map((item, i) => `### r${i + 1} | ${names.get(item.sourceId) ?? item.sourceId} | ${item.publishedAt?.slice(0, 10) ?? 'undated'} | ${flat(item.title)}\n${clip(item.text, CARD_TEXT) || '(no text)'}`).join('\n\n');
  return renderPipelinePrompt('news-cards', { date, profile: profile || 'not given.', topics: NEWS_TOPICS.join(', '), items });
}
const KIND_OF = (sources: NewsSourceView[], id: string) => sources.find(s => s.id === id)?.kind ?? 'community';
/** The model's cards for one batch, mapped back to the raw items. An item the model skipped gets a plain card. */
export function cardsToItems(batch: RawNewsItem[], value: unknown, sources: NewsSourceView[], observedAt: string): { items: NewsItem[]; fallbacks: number } {
  const cards = new Map(CardSchema.parse(value).cards.map(c => [c.id, c]));
  let fallbacks = 0;
  const items = batch.map((raw, i) => {
    const card = cards.get(`r${i + 1}`);
    if (!card) { fallbacks++; return fallbackItem(raw, sources, observedAt); }
    return toItem(raw, sources, observedAt, { note: clip(card.summary, 420), what: clip(card.what, 160), importance: card.importance, section: card.section, topics: card.topics });
  });
  return { items, fallbacks };
}
function toItem(raw: RawNewsItem, sources: NewsSourceView[], observedAt: string, card: { note: string; what?: string; importance: number; section?: NewsSection | 'other'; topics: NewsTopic[] }): NewsItem {
  return { id: raw.id, url: raw.url, title: raw.title, sourceId: raw.sourceId, publishedAt: raw.publishedAt, observedAt, kind: KIND_OF(sources, raw.sourceId), scope: raw.scope,
    topics: card.topics, note: card.note, claims: [], caveats: [], ...(card.section ? { section: card.section } : {}), ...(card.what ? { what: card.what } : {}), importance: card.importance };
}
/** Without a model card: the first sentences of the fetched text, importance 2, section by the plain rule later. */
export function fallbackItem(raw: RawNewsItem, sources: NewsSourceView[], observedAt: string): NewsItem {
  return toItem(raw, sources, observedAt, { note: clip(flat(raw.text) || raw.title, 280), importance: 2, topics: ['research'] });
}

/* ───────────── The reader profile ───────────── */

/**
 * Who the explanations are for: his learning goals and weakest skills (competences.md), and his main project, the
 * local Board project named in the news preferences, else the one updated last. Bounded: it enters every request.
 */
export function readerProfile(db: DatabaseSync, learningRoot: string | null, mainProject?: string | null): string {
  let project = '';
  try {
    const rows = db.prepare('SELECT id,slug,title,body,updated_at,created_at FROM work_projects ORDER BY COALESCE(updated_at,created_at) DESC').all() as { id: string; slug: string; title: string; body: string | null; updated_at: string | null; created_at: string }[];
    const chosen = (mainProject ? rows.find(r => r.id === mainProject || r.slug === mainProject) : undefined) ?? rows[0];
    if (chosen) project = `Main project: ${clip(flat(chosen.title), 120)}${chosen.body ? ` — ${clip(flat(chosen.body.replace(/[#*_`>]/g, ' ')), 600)}` : ''}.`;
  } catch { /* No local projects yet. */ }
  return clip([learningProfile(learningRoot), project].filter(Boolean).join(' '), 1_300);
}

/* ───────────── Long explanations ───────────── */

/** One explanation request, built under EXPLAIN_TARGET by trimming the source text only. */
export function explainPrompt(input: { story: NewsStory; item: NewsItem; text: string; source: string; profile: string }, target = EXPLAIN_TARGET): string {
  const render = (text: string) => renderPipelinePrompt('news-explain', {
    profile: input.profile || 'not given.', headline: flat(input.story.headline.en), whatChanged: flat(input.story.whatChanged.en),
    source: input.source, date: input.item.publishedAt?.slice(0, 10) ?? 'undated', title: flat(input.item.title), text: text || '(no text: use the entry only)',
  });
  const empty = render('').length, room = Math.max(0, target - empty - 40);
  return render(clip(input.text.replace(/https?:\/\/\S+/g, ''), room));
}
/** An explanation with a URL is dropped: the Board alone supplies verified links. */
export function validExplanation(value: unknown): NewsText | null {
  const parsed = ExplainSchema.safeParse(value);
  if (!parsed.success || /https?:\/\//i.test(parsed.data.explanation.en + parsed.data.explanation.fr)) return null;
  return parsed.data.explanation;
}
