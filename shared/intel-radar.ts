/**
 * Shared types, curated anti-FOMO source catalog, and constants for the
 * Continuous Intelligence Radar & Expanded Morning Brief sources.
 */

export type IntelCategory =
  | 'ai-papers'
  | 'tech-builders'
  | 'launches-startups'
  | 'founder-gtm';

export type IntelRadarFilter = 'all' | 'breaking' | IntelCategory;

export type IntelSourceKind =
  | 'rss'
  | 'hf-daily-papers'
  | 'arxiv'
  | 'hn-frontpage'
  | 'hn-show'
  | 'reddit'
  | 'lobsters'
  | 'github-trending'
  | 'html-links';

export type IntelImportance = 'breaking' | 'high' | 'normal';

export type IntelSourceHealthStatus = 'never' | 'ok' | 'empty' | 'error';

export const INTEL_CATEGORIES: readonly IntelCategory[] = [
  'ai-papers',
  'tech-builders',
  'launches-startups',
  'founder-gtm',
] as const;

export const INTEL_CATEGORY_META: Record<
  IntelCategory,
  { en: string; fr: string; shortEn: string; shortFr: string; descriptionEn: string; descriptionFr: string }
> = {
  'ai-papers': {
    en: 'AI & Papers',
    fr: 'IA & Papers',
    shortEn: 'AI & Papers',
    shortFr: 'IA & Papers',
    descriptionEn: 'Frontier lab announcements, daily research papers, and deep technical blogs.',
    descriptionFr: 'Annonces des labos, papers du jour et blogs techniques de fond.',
  },
  'tech-builders': {
    en: 'Tech & Builders',
    fr: 'Tech & Builders',
    shortEn: 'Tech & Builders',
    shortFr: 'Tech & Builders',
    descriptionEn: 'Hacker News, builder communities, Lobste.rs, and open-source AI traction.',
    descriptionFr: 'Hacker News, communautés de builders, Lobste.rs et projets IA open source.',
  },
  'launches-startups': {
    en: 'Launches & Startups',
    fr: 'Lancements & Startups',
    shortEn: 'Launches',
    shortFr: 'Lancements',
    descriptionEn: 'Product launches, Launch HN, Product Hunt, YC, and startup release patterns.',
    descriptionFr: 'Sorties produits, Launch HN, Product Hunt, YC et tendances de lancement.',
  },
  'founder-gtm': {
    en: 'Founder GTM',
    fr: 'GTM & Croissance',
    shortEn: 'Founder GTM',
    shortFr: 'GTM',
    descriptionEn: 'Go-to-market playbooks, positioning, distribution, and founder essays.',
    descriptionFr: 'Playbooks go-to-market, positionnement, distribution et essais de fondateurs.',
  },
};

export interface IntelSource {
  id: string;
  name: string;
  category: IntelCategory;
  kind: IntelSourceKind;
  url: string;
  feedUrl: string | null;
  target: string | null;
  description: string;
  enabled: boolean;
  builtIn: boolean;
  aiOnly: boolean;
  minScore: number | null;
  maxItems: number;
  lastFetchedAt: string | null;
  lastStatus: IntelSourceHealthStatus;
  lastError: string | null;
  lastHttpStatus: number | null;
  lastItemCount: number;
  consecutiveErrors: number;
  createdAt: string;
}

export interface IntelActionableInsight {
  whyItMatters: string;
  launchPlaybookTakeaway: string;
  concreteAction: string;
  synthesizedBy: 'heuristic' | 'model';
}

export interface IntelItem {
  id: string;
  canonicalHash: string;
  sourceId: string;
  sourceName: string;
  category: IntelCategory;
  title: string;
  url: string;
  summary: string;
  publishedAt: string | null;
  discoveredAt: string;
  signalScore: number | null;
  commentCount: number | null;
  relevanceScore: number;
  importance: IntelImportance;
  tags: string[];
  insight: IntelActionableInsight;
  readAt: string | null;
  savedLibraryId: string | null;
  dismissedAt: string | null;
}

export interface IntelScanSummary {
  sourcesScanned: number;
  sourcesOk: number;
  sourcesEmpty: number;
  sourcesFailed: number;
  itemsDiscovered: number;
  itemsAdded: number;
  itemsUpdated: number;
  breakingFound: number;
}

export interface IntelRadarStatus {
  paused: boolean;
  intervalMinutes: number;
  scanning: boolean;
  lastScanAt: string | null;
  nextScanAt: string | null;
  lastScanDurationMs: number | null;
  lastScanSummary: IntelScanSummary | null;
}

export interface IntelRadarCounts {
  total: number;
  unread: number;
  breaking: number;
  high: number;
  byCategory: Record<IntelCategory, number>;
  activeSources: number;
  totalSources: number;
  failingSources: number;
}

export interface IntelRadarSnapshot {
  now: string;
  status: IntelRadarStatus;
  counts: IntelRadarCounts;
  breaking: IntelItem[];
  items: IntelItem[];
  sources: IntelSource[];
}

export interface IntelSourceSeed {
  id: string;
  name: string;
  category: IntelCategory;
  kind: IntelSourceKind;
  url: string;
  feedUrl: string | null;
  target?: string | null;
  description: string;
  aiOnly?: boolean;
  minScore?: number | null;
  maxItems?: number;
  enabledByDefault?: boolean;
}

export const DEFAULT_INTEL_SCAN_INTERVAL_MINUTES = 45;
export const INTEL_SOURCE_TIMEOUT_MS = 8_000;

/**
 * Curated, public, login-free intelligence source catalog across four pillars:
 * AI Papers & Research, Tech & Builders, Product Launches & Startups, and Founder GTM.
 */
export const BUILTIN_INTEL_SOURCES: readonly IntelSourceSeed[] = [
  // ───────────── 1. AI Papers & Research ─────────────
  {
    id: 'intel-hf-daily-papers',
    name: 'Hugging Face Daily Papers',
    category: 'ai-papers',
    kind: 'hf-daily-papers',
    url: 'https://huggingface.co/papers',
    feedUrl: 'https://huggingface.co/api/daily_papers',
    description: 'Community-upvoted daily AI research papers via public Hugging Face API.',
    maxItems: 12,
  },
  {
    id: 'intel-arxiv-cs-ai',
    name: 'arXiv cs.AI',
    category: 'ai-papers',
    kind: 'arxiv',
    url: 'https://arxiv.org/list/cs.AI/recent',
    feedUrl: 'https://rss.arxiv.org/rss/cs.AI',
    description: 'Daily Artificial Intelligence preprints on arXiv.',
    maxItems: 8,
  },
  {
    id: 'intel-arxiv-cs-cl',
    name: 'arXiv cs.CL',
    category: 'ai-papers',
    kind: 'arxiv',
    url: 'https://arxiv.org/list/cs.CL/recent',
    feedUrl: 'https://rss.arxiv.org/rss/cs.CL',
    description: 'Daily Computation and Language (LLM & NLP) preprints on arXiv.',
    maxItems: 8,
  },
  {
    id: 'intel-anthropic-news',
    name: 'Anthropic News & Research',
    category: 'ai-papers',
    kind: 'html-links',
    url: 'https://www.anthropic.com/news',
    feedUrl: null,
    target: '/news/',
    description: 'Official Anthropic model releases, safety research, and Claude updates.',
    maxItems: 5,
  },
  {
    id: 'intel-openai-news',
    name: 'OpenAI News',
    category: 'ai-papers',
    kind: 'rss',
    url: 'https://openai.com/news/',
    feedUrl: 'https://openai.com/news/rss.xml',
    description: 'Official OpenAI research, API, and product announcements.',
    maxItems: 6,
  },
  {
    id: 'intel-deepmind-blog',
    name: 'Google DeepMind Blog',
    category: 'ai-papers',
    kind: 'rss',
    url: 'https://deepmind.google/blog/',
    feedUrl: 'https://deepmind.google/blog/rss.xml',
    description: 'Official Google DeepMind model and research publications.',
    maxItems: 5,
  },
  {
    id: 'intel-simon-willison',
    name: "Simon Willison's Weblog",
    category: 'ai-papers',
    kind: 'rss',
    url: 'https://simonwillison.net/',
    feedUrl: 'https://simonwillison.net/atom/everything/',
    description: 'Pragmatic LLM engineering notes, tools, and fast release teardowns.',
    maxItems: 6,
  },
  {
    id: 'intel-lilian-weng',
    name: "Lil'Log (Lilian Weng)",
    category: 'ai-papers',
    kind: 'rss',
    url: 'https://lilianweng.github.io/',
    feedUrl: 'https://lilianweng.github.io/index.xml',
    description: 'Deep technical synthesis posts on agents, post-training, and evaluation.',
    maxItems: 4,
  },
  {
    id: 'intel-interconnects',
    name: 'Interconnects',
    category: 'ai-papers',
    kind: 'rss',
    url: 'https://www.interconnects.ai/',
    feedUrl: 'https://www.interconnects.ai/feed',
    description: 'Open-weights, RLHF, post-training, and frontier lab analysis.',
    maxItems: 4,
  },
  {
    id: 'intel-latent-space',
    name: 'Latent Space',
    category: 'ai-papers',
    kind: 'rss',
    url: 'https://www.latent.space/',
    feedUrl: 'https://www.latent.space/feed',
    description: 'AI engineering essays, benchmarks, and builder interviews.',
    maxItems: 4,
  },
  {
    id: 'intel-ahead-of-ai',
    name: 'Ahead of AI',
    category: 'ai-papers',
    kind: 'rss',
    url: 'https://magazine.sebastianraschka.com/',
    feedUrl: 'https://magazine.sebastianraschka.com/feed',
    description: 'Research breakdowns and practical LLM architecture deep dives.',
    maxItems: 4,
  },

  // ───────────── 2. Tech & Builders ─────────────
  {
    id: 'intel-hn-frontpage',
    name: 'Hacker News Top',
    category: 'tech-builders',
    kind: 'hn-frontpage',
    url: 'https://news.ycombinator.com/',
    feedUrl: 'https://hn.algolia.com/api/v1/search?tags=front_page',
    description: 'High-signal front page discussions via the official Algolia HN API.',
    minScore: 100,
    maxItems: 12,
  },
  {
    id: 'intel-hn-show',
    name: 'Show HN',
    category: 'tech-builders',
    kind: 'hn-show',
    url: 'https://news.ycombinator.com/show',
    feedUrl: 'https://hn.algolia.com/api/v1/search?tags=show_hn',
    description: 'New developer tools, side projects, and indie apps launched on HN.',
    minScore: 40,
    maxItems: 10,
  },
  {
    id: 'intel-reddit-localllama',
    name: 'Reddit: r/LocalLLaMA',
    category: 'tech-builders',
    kind: 'reddit',
    url: 'https://www.reddit.com/r/LocalLLaMA/',
    feedUrl: 'https://www.reddit.com/r/LocalLLaMA/hot.json?limit=20',
    target: 'LocalLLaMA',
    description: 'Open-weight models, local inference benchmarks, and quantization releases.',
    minScore: 50,
    maxItems: 8,
  },
  {
    id: 'intel-reddit-ml',
    name: 'Reddit: r/MachineLearning',
    category: 'tech-builders',
    kind: 'reddit',
    url: 'https://www.reddit.com/r/MachineLearning/',
    feedUrl: 'https://www.reddit.com/r/MachineLearning/hot.json?limit=20',
    target: 'MachineLearning',
    description: 'Research discussions, paper critiques, and training breakthroughs.',
    minScore: 40,
    maxItems: 6,
  },
  {
    id: 'intel-reddit-claudeai',
    name: 'Reddit: r/ClaudeAI',
    category: 'tech-builders',
    kind: 'reddit',
    url: 'https://www.reddit.com/r/ClaudeAI/',
    feedUrl: 'https://www.reddit.com/r/ClaudeAI/hot.json?limit=20',
    target: 'ClaudeAI',
    description: 'Real-world agent workflows, Claude Code tips, and user pain points.',
    minScore: 40,
    maxItems: 6,
  },
  {
    id: 'intel-reddit-sideproject',
    name: 'Reddit: r/SideProject',
    category: 'tech-builders',
    kind: 'reddit',
    url: 'https://www.reddit.com/r/SideProject/',
    feedUrl: 'https://www.reddit.com/r/SideProject/hot.json?limit=20',
    target: 'SideProject',
    description: 'Indie product launches, landing page teardowns, and early traction stories.',
    minScore: 25,
    maxItems: 6,
  },
  {
    id: 'intel-reddit-startups',
    name: 'Reddit: r/startups',
    category: 'tech-builders',
    kind: 'reddit',
    url: 'https://www.reddit.com/r/startups/',
    feedUrl: 'https://www.reddit.com/r/startups/hot.json?limit=20',
    target: 'startups',
    description: 'Founder lessons on distribution, pricing, fundraising, and early customers.',
    minScore: 25,
    maxItems: 6,
  },
  {
    id: 'intel-reddit-saas',
    name: 'Reddit: r/SaaS',
    category: 'tech-builders',
    kind: 'reddit',
    url: 'https://www.reddit.com/r/SaaS/',
    feedUrl: 'https://www.reddit.com/r/SaaS/hot.json?limit=20',
    target: 'SaaS',
    description: 'SaaS launch postmortems, acquisition channels, and churn/pricing experiments.',
    minScore: 25,
    maxItems: 6,
  },
  {
    id: 'intel-lobsters',
    name: 'Lobste.rs Hottest',
    category: 'tech-builders',
    kind: 'lobsters',
    url: 'https://lobste.rs/',
    feedUrl: 'https://lobste.rs/hottest.json',
    description: 'Curated systems, programming, and architecture links from practicing engineers.',
    minScore: 15,
    maxItems: 8,
  },
  {
    id: 'intel-github-ai-trending',
    name: 'GitHub Open-Source AI',
    category: 'tech-builders',
    kind: 'github-trending',
    url: 'https://github.com/trending',
    feedUrl: 'https://api.github.com/search/repositories',
    target: 'ai-oss',
    description: 'Fast-rising open-source AI, agent, and developer-tool repositories.',
    minScore: 200,
    maxItems: 8,
  },

  // ───────────── 3. Product Launches & Startups ─────────────
  {
    id: 'intel-product-hunt',
    name: 'Product Hunt Daily',
    category: 'launches-startups',
    kind: 'rss',
    url: 'https://www.producthunt.com/',
    feedUrl: 'https://www.producthunt.com/feed',
    description: 'Daily top product launches, positioning copy, and release framing.',
    maxItems: 10,
  },
  {
    id: 'intel-yc-blog',
    name: 'Y Combinator Blog',
    category: 'launches-startups',
    kind: 'rss',
    url: 'https://www.ycombinator.com/blog',
    feedUrl: 'https://www.ycombinator.com/blog/rss/',
    description: 'YC partner essays, batch launch highlights, and startup execution advice.',
    maxItems: 5,
  },
  {
    id: 'intel-indie-hackers',
    name: 'Indie Hackers',
    category: 'launches-startups',
    kind: 'rss',
    url: 'https://www.indiehackers.com/',
    feedUrl: 'https://www.indiehackers.com/feed.xml',
    description: 'Bootstrapped revenue stories, product launches, and solo-founder playbooks.',
    maxItems: 6,
  },
  {
    id: 'intel-techcrunch-ai',
    name: 'TechCrunch: AI',
    category: 'launches-startups',
    kind: 'rss',
    url: 'https://techcrunch.com/category/artificial-intelligence/',
    feedUrl: 'https://techcrunch.com/category/artificial-intelligence/feed/',
    description: 'AI product launches, seed/Series A rounds, and competitive landscape shifts.',
    maxItems: 6,
  },
  {
    id: 'intel-techcrunch-startups',
    name: 'TechCrunch: Startups',
    category: 'launches-startups',
    kind: 'rss',
    url: 'https://techcrunch.com/category/startups/',
    feedUrl: 'https://techcrunch.com/category/startups/feed/',
    description: 'New startup launches, market positioning, and funding announcements.',
    maxItems: 6,
  },
  {
    id: 'intel-launch-hn',
    name: 'Launch HN',
    category: 'launches-startups',
    kind: 'hn-show',
    url: 'https://news.ycombinator.com/launches',
    feedUrl: 'https://hn.algolia.com/api/v1/search?tags=show_hn',
    target: 'launch',
    description: 'Filtered Launch HN & high-traction Show HN startup product releases.',
    minScore: 30,
    maxItems: 8,
  },

  // ───────────── 4. Founder GTM & Distribution ─────────────
  {
    id: 'intel-first-round-review',
    name: 'First Round Review',
    category: 'founder-gtm',
    kind: 'rss',
    url: 'https://review.firstround.com/',
    feedUrl: 'https://review.firstround.com/feed.xml',
    description: 'Tactical founder playbooks on PMF, product launches, pricing, and GTM.',
    maxItems: 5,
  },
  {
    id: 'intel-lennys-newsletter',
    name: "Lenny's Newsletter",
    category: 'founder-gtm',
    kind: 'rss',
    url: 'https://www.lennysnewsletter.com/',
    feedUrl: 'https://www.lennysnewsletter.com/feed',
    description: 'Data-backed product growth, activation, retention, and GTM loops.',
    maxItems: 5,
  },
  {
    id: 'intel-every-to',
    name: 'Every.to',
    category: 'founder-gtm',
    kind: 'rss',
    url: 'https://every.to/',
    feedUrl: 'https://every.to/feeds.xml',
    description: 'AI-native product strategy, software shipping velocity, and distribution.',
    maxItems: 5,
  },
  {
    id: 'intel-paul-graham',
    name: 'Paul Graham Essays',
    category: 'founder-gtm',
    kind: 'html-links',
    url: 'https://paulgraham.com/articles.html',
    feedUrl: null,
    target: '/',
    description: 'Foundational startup essays on building, launching, and talking to users.',
    maxItems: 4,
  },
  {
    id: 'intel-bens-bites',
    name: "Ben's Bites",
    category: 'founder-gtm',
    kind: 'rss',
    url: 'https://www.bensbites.com/',
    feedUrl: 'https://www.bensbites.com/feed',
    description: 'Practical AI product launches, builder demos, and GTM angles.',
    maxItems: 5,
  },
  {
    id: 'intel-tldr-ai',
    name: 'TLDR AI',
    category: 'founder-gtm',
    kind: 'rss',
    url: 'https://tldr.tech/ai',
    feedUrl: 'https://tldr.tech/api/rss/ai',
    description: 'Concise daily digest of AI launches, tools, and startup moves.',
    maxItems: 6,
  },
] as const;

export function isIntelCategory(value: unknown): value is IntelCategory {
  return typeof value === 'string' && (INTEL_CATEGORIES as readonly string[]).includes(value);
}

export function intelCategoryLabel(category: IntelCategory, locale: 'en' | 'fr'): string {
  return locale === 'fr' ? INTEL_CATEGORY_META[category].fr : INTEL_CATEGORY_META[category].en;
}
