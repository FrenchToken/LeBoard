import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  NEWS_BRIEF_MAX, NEWS_SECTIONS, NEWS_SECTION_CAPS,
  type NewsCoverage, type NewsEdition, type NewsGroup, type NewsItem, type NewsLearnLink, type NewsSection, type NewsSourceView, type NewsTopicPreference,
} from '../shared/news';
import { PREPARED_SUMMARY_LIMIT } from './scheduled-reader-policy';

/*
 * The deterministic middle of the morning brief (#266, #276). Item cards come in; this file removes what the
 * last 7 editions already showed, ranks the cards per section and trims them into a prepared summary that is under the
 * strong-model limit by construction. Nothing here calls a model.
 */

/** The prepared summary aims below this, leaving room under the 16,000-character refusal. */
export const PREPARED_TARGET = 15_000;
/** Candidate cards per section in the prepared summary, before the size trim. "try" draws from every section. */
const CANDIDATES: Record<Exclude<NewsSection, 'try'>, number> = { models: 8, uses: 10, papers: 7, clinical: 5 };
const HISTORY_DAYS = 7;

/* ───────────── Sections ───────────── */

const MODEL = /\b(benchmark|leaderboard|open[- ]weights?|weights|model card|system card|(gpt|claude|gemini|llama|mistral|qwen|deepseek|grok|gemma|phi|olmo|kimi)[- ]?\d|new model|frontier model|swe-bench|terminal-bench|arena)\b/i;
const CLINICAL = /\b(health|medical|medicine|clinical|clinician|patient|hospital|diagnos\w*|radiolog\w*|healthbench|biomedical|ehr|drug)\b/i;
const PAPER_HOST = /(^|\.)arxiv\.org$|^huggingface\.co$|(^|\.)openreview\.net$|(^|\.)emergentmind\.com$/;
/** The reader's candidate wins; otherwise a plain rule on the text and the source group. */
export function itemSection(item: Pick<NewsItem, 'section' | 'title' | 'note' | 'url'>, group: NewsGroup | undefined): Exclude<NewsSection, 'try'> {
  if (item.section && item.section !== 'other' && item.section !== 'try') return item.section;
  const text = `${item.title} ${item.note}`;
  let host = ''; try { host = new URL(item.url).hostname; } catch { /* Validated earlier. */ }
  if (group === 'clinical' || CLINICAL.test(text)) return 'clinical';
  if (PAPER_HOST.test(host) && (host !== 'huggingface.co' || new URL(item.url).pathname.startsWith('/papers'))) return 'papers';
  if (MODEL.test(text)) return 'models';
  if (group === 'releases' || group === 'engineering' || group === 'community') return 'uses';
  return group === 'papers' ? 'papers' : 'uses';
}

/* ───────────── 7-day history and repeats ───────────── */

export interface ShownItem { url: string; title: string; date: string }
const STOP = new Set('the a an and or of for to in on with from by at is are was be as its it this that new now how why what your you our into via using use over more than about can will just'.split(' '));
const words = (value: string) => value.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/[\s-]+/).filter(w => w.length >= 3 && !STOP.has(w));
/** A repeat key: same host and path, with arXiv versions and abs/pdf forms merged. */
export function repeatKey(url: string): string {
  try {
    const u = new URL(url), host = u.hostname.replace(/^www\./, '');
    const arxiv = host === 'arxiv.org' && u.pathname.match(/^\/(?:abs|pdf|html)\/([\d.]+)/);
    if (arxiv) return `arxiv:${arxiv[1]}`;
    return `${host}${u.pathname.replace(/\/$/, '')}${u.search}`;
  } catch { return url; }
}
export function titleSimilarity(a: string, b: string): number {
  const x = new Set(words(a)), y = new Set(words(b));
  if (x.size < 3 || y.size < 3) return 0;
  let shared = 0; for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared);
}
/** What the last 7 editions showed (stories and also-noted), from the edition rows. */
export function shownHistory(db: DatabaseSync, date: string, days = HISTORY_DAYS): ShownItem[] {
  const cutoff = new Date(Date.parse(date + 'T12:00:00Z') - days * 86400_000).toISOString().slice(0, 10);
  const rows = db.prepare("SELECT payload FROM news_editions WHERE date>=? AND date<? AND json_type(payload,'$.brief')='object' ORDER BY date DESC").all(cutoff, date) as { payload: string }[];
  return rows.flatMap(row => {
    const edition = JSON.parse(row.payload) as NewsEdition;
    const shown = new Set([...(edition.brief?.stories ?? []).flatMap(s => s.itemIds), ...(edition.brief?.alsoNoted ?? [])]);
    return edition.items.filter(i => shown.has(i.id)).map(i => ({ url: i.url, title: i.title, date: edition.date }));
  });
}
/**
 * Same link, or a title that shares 60% of its words. A changelog or release-notes listing keeps one URL every day,
 * so for a listing URL only the title (its newest entry) can make a repeat.
 */
export function isRepeat(item: Pick<NewsItem, 'url' | 'title'>, history: ShownItem[], listings: Set<string> = new Set()): boolean {
  const key = repeatKey(item.url), listing = listings.has(key);
  return history.some(h => (!listing && repeatKey(h.url) === key) || titleSimilarity(h.title, item.title) >= 0.6 || (listing && repeatKey(h.url) === key && h.title === item.title));
}
export const listingKeys = (sources: NewsSourceView[]) => new Set(sources.flatMap(s => [s.url, s.feedUrl].filter((u): u is string => !!u).map(repeatKey)));
/** Drops repeats of the last 7 days, and repeats inside today's own cards (the better-ranked card stays). */
export function dropRepeats(items: NewsItem[], history: ShownItem[], listings: Set<string> = new Set()): { kept: NewsItem[]; repeats: number } {
  const kept: NewsItem[] = []; let repeats = 0;
  for (const item of items) {
    if (isRepeat(item, history, listings) || isRepeat(item, kept.map(k => ({ url: k.url, title: k.title, date: '' })), listings)) { repeats++; continue; }
    kept.push(item);
  }
  return { kept, repeats };
}

/* ───────────── Ranking and the prepared summary ───────────── */

const KIND = { primary: 3, analysis: 2, community: 1 } as const;
const SCOPE = { full: 2, abstract: 1.5, excerpt: 1, headline: 0.5 } as const;
export function itemScore(item: NewsItem, date: string, weights: NewsTopicPreference[]): number {
  const day = Date.parse(date + 'T12:00:00Z');
  const age = item.publishedAt ? (day - Date.parse(item.publishedAt)) / 86400_000 : null;
  const fresh = age === null ? 0 : age <= 2 ? 2 : age <= 7 ? 1 : -2;
  const weight = Math.max(1, ...item.topics.map(t => weights.find(w => w.topic === t)?.weight ?? 1));
  // #276: the item card's importance for him (1 to 5) weighs most; an older note without it counts as 2.
  return KIND[item.kind] + SCOPE[item.scope] + fresh + weight + 1.5 * (item.importance ?? 2);
}
export interface PreparedCard { id: string; section: Exclude<NewsSection, 'try'>; date: string | null; source: string; title: string; summary: string; score: number; importance?: number }
const clip = (value: string, size: number) => { const flat = value.replace(/\s+/g, ' ').trim(); return flat.length > size ? flat.slice(0, size - 1).trimEnd() + '…' : flat; };
export function cardLine(card: PreparedCard): string {
  return `- ${card.id} | ${card.date ?? 'undated'} | ${card.source} | ★${card.importance ?? '?'} | ${card.title} — ${card.summary}`;
}
export interface PreparedSummary { cards: PreparedCard[]; text: string; repeats: number; dropped: number }
/**
 * Ranks the cards per section, keeps the best few of each, and renders them. `render` wraps the cards in the full
 * coordinator prompt; the lowest-ranked card leaves until the whole prompt is under the target.
 */
export function prepareSummary(input: { items: NewsItem[]; sources: NewsSourceView[]; history: ShownItem[]; date: string; weights: NewsTopicPreference[];
  render: (cards: string) => string; target?: number; limit?: number }): PreparedSummary {
  const target = input.target ?? PREPARED_TARGET, limit = input.limit ?? PREPARED_SUMMARY_LIMIT, groups = new Map(input.sources.map(s => [s.id, s]));
  const scored = input.items.map(item => ({ item, score: itemScore(item, input.date, input.weights) })).sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
  const { kept, repeats } = dropRepeats(scored.map(s => s.item), input.history, listingKeys(input.sources));
  const score = new Map(scored.map(s => [s.item.id, s.score]));
  let cards: PreparedCard[] = [];
  for (const section of NEWS_SECTIONS) {
    if (section === 'try') continue;
    cards.push(...kept.filter(item => itemSection(item, groups.get(item.sourceId)?.group) === section).slice(0, CANDIDATES[section]).map(item => ({
      id: item.id, section, date: item.publishedAt?.slice(0, 10) ?? null, source: clip(groups.get(item.sourceId)?.name ?? item.sourceId, 40),
      title: clip(item.title, 110), summary: clip(item.note, 200), score: score.get(item.id)!, importance: item.importance,
    })));
  }
  const draw = (list: PreparedCard[]) => input.render(NEWS_SECTIONS.filter(s => s !== 'try').map(section => {
    const rows = list.filter(c => c.section === section);
    return `## ${section}\n${rows.length ? rows.map(cardLine).join('\n') : '(no candidate)'}`;
  }).join('\n'));
  let text = draw(cards), dropped = 0;
  while (text.length >= target && cards.length) {
    // The largest section gives up its weakest card first, so no section empties before the others.
    const counts = new Map<string, number>(); for (const c of cards) counts.set(c.section, (counts.get(c.section) ?? 0) + 1);
    const largest = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const weakest = cards.filter(c => c.section === largest).sort((a, b) => a.score - b.score)[0];
    cards = cards.filter(c => c !== weakest); dropped++; text = draw(cards);
  }
  if (text.length >= limit) throw new Error('ROUTINE_PREPARED_SUMMARY_TOO_LARGE');
  return { cards, text, repeats, dropped };
}
/** Failed or partial sources, by name only: the coordinator needs to know a gap exists, not its diagnostics. */
export function coverageLine(coverage: NewsCoverage[], sources: NewsSourceView[]): string {
  const names = (states: string[]) => coverage.filter(c => states.includes(c.state)).map(c => sources.find(s => s.id === c.sourceId)?.name ?? c.sourceId);
  const failed = names(['failed']), partial = names(['partial', 'paywalled']);
  return [failed.length ? `Not read: ${clip(failed.join(', '), 400)}.` : 'Every source was read.', partial.length ? `Partly read: ${clip(partial.join(', '), 300)}.` : ''].filter(Boolean).join(' ');
}
export function sectionCapsLine(): string {
  return NEWS_SECTIONS.map(s => `${s} ≤ ${NEWS_SECTION_CAPS[s]}`).join(', ') + `; ${NEWS_BRIEF_MAX} entries in all`;
}

/* ───────────── Links to his courses and skills ───────────── */

export interface LearnCatalog { topics: { id: string; label: string; terms: string[] }[]; skills: { id: string; label: string }[] }
const SKILL_TERMS: Record<string, string[]> = {
  'core:evals': ['eval', 'evals', 'evaluation', 'benchmark', 'leaderboard', 'swe-bench', 'terminal-bench', 'pass@k', 'healthbench'],
  'core:agent-loop': ['agent loop', 'tool call', 'tool use', 'harness', 'agentic', 'coding agent', 'claude code', 'codex'],
  'core:failure-analysis': ['failure analysis', 'failure mode', 'error analysis', 'trajectories'],
  'agents:sandboxing': ['sandbox', 'isolation', 'container'],
  'agents:multi-agent': ['multi-agent', 'subagent', 'sub-agent', 'orchestrat'],
  'agents:observability': ['observability', 'tracing', 'telemetry', 'monitoring'],
  'agents:prompts-tools': ['prompt', 'mcp', 'tool definition', 'skills'],
  'agents:rl-environments': ['rl environment', 'environments for rl', 'gym', 'reinforcement learning environment'],
  'post-training:rl-fundamentals': ['reinforcement learning', 'rlhf', 'rlvr', 'grpo', 'ppo', 'policy gradient'],
  'post-training:rewards-graders': ['reward model', 'grader', 'verifier', 'reward hacking', 'rubric'],
  'post-training:synthetic-data': ['synthetic data'],
  'post-training:fine-tuning': ['fine-tun', 'lora', 'sft', 'distillation'],
  'post-training:context-memory': ['long context', 'context window', 'compaction', 'agent memory'],
  'post-training:agent-alignment': ['alignment', 'misalign', 'deception', 'scheming', 'sabotage'],
  'systems:inference': ['inference', 'serving', 'kv cache', 'latency', 'throughput', 'vllm', 'speculative decoding', 'quantiz'],
  'systems:gpu-kernels': ['kernel', 'cuda', 'triton'],
  'systems:distributed-training': ['distributed training', 'fsdp', 'parallelism', 'torchtitan'],
  'research:statistics': ['confidence interval', 'statistical significance', 'variance'],
  'core:python-pytorch': ['pytorch'],
};
const has = (text: string, term: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'iu').test(text);
const GENERIC = new Set(['agent', 'agents', 'model', 'models', 'training', 'learning', 'work', 'keeps', 'what', 'when', 'which', 'their', 'them', 'they', 'from', 'one', 'two', 'per']);
/** Up to two links: the best course topic and the best skill. A topic needs two distinctive words or a whole alias. */
export function learnLinksFor(item: Pick<NewsItem, 'title' | 'note'>, catalog: LearnCatalog): NewsLearnLink[] {
  const text = `${item.title} ${item.note}`, tokens = new Set(words(text));
  let topic: { link: NewsLearnLink; score: number } | null = null;
  for (const t of catalog.topics) {
    const score = t.terms.reduce((sum, term) => sum + (term.includes(' ') ? (has(text, term) ? 2 : 0) : tokens.has(term) ? 1 : 0), 0);
    if (score >= 2 && (!topic || score > topic.score)) topic = { link: { kind: 'topic', id: t.id, label: t.label }, score };
  }
  let skill: { link: NewsLearnLink; score: number } | null = null;
  for (const s of catalog.skills) {
    const score = (SKILL_TERMS[s.id] ?? []).filter(term => has(text, term)).length;
    if (score >= 1 && (!skill || score > skill.score)) skill = { link: { kind: 'skill', id: s.id, label: s.label }, score };
  }
  return [topic?.link, skill?.link].filter((l): l is NewsLearnLink => !!l);
}
const shortLabel = (title: string) => clip(title.split(/:\s/)[0], 60);
/** The accepted Library tree (C8 rows) and the skill registry. Either may be missing: the links stay empty then. */
export function loadLearnCatalog(db: DatabaseSync, learningRoot: string | null): LearnCatalog {
  const catalog: LearnCatalog = { topics: [], skills: [] };
  try {
    const root = db.prepare("SELECT payload FROM knowledge_entities WHERE kind='theme-tree' AND id='library'").get() as { payload: string } | undefined;
    const accepted = root ? JSON.parse(root.payload) : null;
    if (accepted?.state === 'active') for (const id of accepted.value.topicIds as string[]) {
      const row = db.prepare("SELECT payload FROM knowledge_entities WHERE kind='tree-topic' AND id=?").get(id) as { payload: string } | undefined;
      const topic = row ? JSON.parse(row.payload) : null;
      if (topic?.state !== 'active' || topic.value.kind !== 'topic') continue;
      // Distinctive words of the short title, plus whole phrases: the title without its article, the id, the aliases.
      const label = shortLabel(topic.value.title), phrase = label.toLowerCase().replace(/^(the|a|an)\s+/, '');
      const terms = [...new Set([...words(label).filter(w => !GENERIC.has(w) && w.length >= 4),
        ...[phrase, topic.value.id, ...(topic.value.aliases as string[]).filter(a => !/^ms-e|^rappels/.test(a))].map((a: string) => a.replace(/-/g, ' ').toLowerCase()).filter((a: string) => a.includes(' '))])];
      catalog.topics.push({ id: topic.value.id, label: shortLabel(topic.value.title), terms });
    }
  } catch { /* No Library yet. */ }
  if (learningRoot) {
    try {
      for (const line of readFileSync(join(learningRoot, 'competences.md'), 'utf8').split('\n')) {
        if (!line.trim().startsWith('|')) continue;
        const cells = line.split('|').slice(1, -1).map(v => v.trim()), id = cells[0]?.match(/`([a-z][\w-]*:[a-z][\w-]*)`/)?.[1];
        if (id && !catalog.skills.some(s => s.id === id)) catalog.skills.push({ id, label: clip((cells[1] ?? id).replace(/\*\*/g, '').split(/[:(;,]/)[0], 50) });
      }
    } catch { /* No skill registry. */ }
  }
  return catalog;
}
/** A short reader profile for the coordinator: the registry's own title and its weakest skills. */
export function learningProfile(learningRoot: string | null): string {
  if (!learningRoot) return '';
  try {
    const text = readFileSync(join(learningRoot, 'competences.md'), 'utf8');
    const title = text.match(/^#\s+(.+)$/m)?.[1] ?? '';
    const weak = text.split('\n').flatMap(line => {
      const cells = line.split('|').slice(1, -1).map(v => v.trim()), id = cells[0]?.match(/`([a-z][\w-]*:[a-z][\w-]*)`/)?.[1], level = cells[2]?.match(/^([0-4])\b/)?.[1];
      return id && level !== undefined && Number(level) <= 1 ? [id] : [];
    }).slice(0, 6);
    return clip([title && `Learning goals: ${title}.`, weak.length ? `Weakest skills: ${weak.join(', ')}.` : ''].filter(Boolean).join(' '), 500);
  } catch { return ''; }
}

/** What board_brief_link returns: each entry with the Board's guess and the Tutor's current answer. */
export function briefLinkView(edition: NewsEdition) {
  const items = new Map(edition.items.map(i => [i.id, i]));
  return { date: edition.date, editionId: edition.id, entries: (edition.brief?.stories ?? []).map(story => {
    const item = items.get(story.itemIds[0]);
    return { itemId: story.id, section: story.section ?? null, date: item?.publishedAt?.slice(0, 10) ?? null, url: item?.url ?? null, title: item?.title ?? null,
      whatChanged: story.whatChanged.en, learnLinks: story.learnLinks ?? [], tutorLink: edition.tutorLinks?.[story.id] ?? null,
      headlineRank: (edition.brief?.headlines ?? []).indexOf(story.id) + 1 || null, notes: edition.roleNotes?.[story.id] ?? {} };
  }) };
}
