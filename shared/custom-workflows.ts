import type { Provider } from './contracts';

/**
 * Natural Workflows 2.0: typed schema for custom user/agent workflows, curated
 * templates, natural agent picker options, cadence presets, and French/English
 * natural-language prompt parsing.
 */

export type CustomWorkflowAgentId =
  | 'claude-opus'
  | 'claude-sonnet'
  | 'claude-haiku'
  | 'codex-luna'
  | 'gemini-neon'
  | 'role-tutor'
  | 'role-coach';

export type CustomWorkflowCadence =
  | 'manual'
  | 'every_30m'
  | 'every_45m'
  | 'hourly'
  | 'daily'
  | 'weekdays'
  | 'weekly';

export type CustomWorkflowCategory =
  | 'intelligence'
  | 'recall'
  | 'learning'
  | 'automation'
  | 'custom';

export type CustomWorkflowSourceKind =
  | 'hn'
  | 'ph'
  | 'hf'
  | 'arxiv'
  | 'reddit'
  | 'yc'
  | 'git'
  | 'chats'
  | 'youtube'
  | 'library'
  | 'rss'
  | 'url'
  | 'custom';

export type CustomWorkflowStatus =
  | 'idle'
  | 'ok'
  | 'running'
  | 'failed'
  | 'repairing'
  | 'paused';

export type CustomWorkflowRunStatus = 'running' | 'ok' | 'failed' | 'repairing';

export type CustomWorkflowRunTrigger = 'manual' | 'schedule' | 'repair';

export interface WorkflowAgentOption {
  id: CustomWorkflowAgentId;
  label: string;
  shortLabel: string;
  provider: Provider;
  t3Provider: 'claudeAgent' | 'codex' | 'antigravity' | null;
  model: string;
  role: 'tutor' | 'coach' | null;
  badge: string;
  description: {
    en: string;
    fr: string;
  };
}

export const WORKFLOW_AGENT_OPTIONS: readonly WorkflowAgentOption[] = [
  {
    id: 'claude-opus',
    label: 'Claude Opus 5.5',
    shortLabel: 'Opus 5.5',
    provider: 'claude',
    t3Provider: 'claudeAgent',
    model: 'claude-opus-5-5',
    role: null,
    badge: 'Deep reasoning',
    description: {
      en: 'Best for deep debugging, product strategy, and multi-file synthesis.',
      fr: 'Idéal pour le debug complexe, la stratégie produit et la synthèse.',
    },
  },
  {
    id: 'claude-sonnet',
    label: 'Claude Sonnet',
    shortLabel: 'Sonnet',
    provider: 'claude',
    t3Provider: 'claudeAgent',
    model: 'claude-sonnet-4-6',
    role: null,
    badge: 'Balanced',
    description: {
      en: 'Fast, crisp daily briefs, launch takeaways, and code automation.',
      fr: 'Rapide et précis pour les briefs quotidiens, veilles et automatisations.',
    },
  },
  {
    id: 'claude-haiku',
    label: 'Claude Haiku',
    shortLabel: 'Haiku',
    provider: 'claude',
    t3Provider: 'claudeAgent',
    model: 'claude-haiku-4-5',
    role: null,
    badge: 'Lightweight',
    description: {
      en: 'Low-cost background triage, feed filtering, and quick extraction.',
      fr: 'Tri léger en arrière-plan, filtrage de flux et extraction rapide.',
    },
  },
  {
    id: 'codex-luna',
    label: 'Codex / Luna 6',
    shortLabel: 'Luna 6',
    provider: 'codex',
    t3Provider: 'codex',
    model: 'gpt-6-luna',
    role: null,
    badge: 'Bulk & checks',
    description: {
      en: 'High-throughput scheduled scans, repo summaries, and automated checks.',
      fr: 'Scans planifiés à haut débit, résumés de dépôts et vérifications.',
    },
  },
  {
    id: 'gemini-neon',
    label: 'Gemini 4 Neon',
    shortLabel: 'Neon',
    provider: 'gemini',
    t3Provider: 'antigravity',
    model: 'gemini-4-neon',
    role: null,
    badge: 'Long context',
    description: {
      en: 'Wide-context synthesis across papers, videos, and multi-source feeds.',
      fr: 'Synthèse grand contexte sur papiers, vidéos et sources multiples.',
    },
  },
  {
    id: 'role-tutor',
    label: 'Board Tutor',
    shortLabel: 'Tutor',
    provider: 'other',
    t3Provider: null,
    model: 'role:tutor',
    role: 'tutor',
    badge: 'Learning role',
    description: {
      en: 'Builds evening retrieval quizzes and reinforces concepts you studied.',
      fr: 'Prépare les blocs de quiz du soir et renforce les concepts étudiés.',
    },
  },
  {
    id: 'role-coach',
    label: 'Board Coach',
    shortLabel: 'Coach',
    provider: 'other',
    t3Provider: null,
    model: 'role:coach',
    role: 'coach',
    badge: 'Planning role',
    description: {
      en: 'Reviews yesterday’s progress, priorities, and today’s focus plan.',
      fr: 'Fait le point sur le travail d’hier, les priorités et le plan du jour.',
    },
  },
] as const;

export function findWorkflowAgent(id: string | null | undefined): WorkflowAgentOption {
  return (
    WORKFLOW_AGENT_OPTIONS.find((opt) => opt.id === id) ??
    WORKFLOW_AGENT_OPTIONS[1] // Claude Sonnet default
  );
}

export interface CustomWorkflowSchedule {
  cadence: CustomWorkflowCadence;
  /** 24h local time string like "07:45" or "18:30" (used for daily/weekdays/weekly). */
  timeOfDay: string;
  /** 0 = Sunday .. 6 = Saturday (used for weekly). */
  dayOfWeek?: number;
  /** Human-readable schedule summary, e.g. "Every day at 08:00". */
  summary: string;
}

export interface CustomWorkflowSource {
  kind: CustomWorkflowSourceKind;
  label: string;
  value: string;
}

export interface CustomWorkflowRun {
  id: string;
  workflowId: string;
  status: CustomWorkflowRunStatus;
  trigger: CustomWorkflowRunTrigger;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  summary: string | null;
  outputPreview: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  logsTail: string | null;
  threadId: string | null;
  repairThreadId: string | null;
  repairAgentLabel: string | null;
  repairStatus: 'none' | 'dispatched' | 'quoted' | 'resolved' | 'cooldown';
}

export interface CustomWorkflow {
  id: string;
  slug: string;
  title: string;
  purpose: string;
  category: CustomWorkflowCategory;
  templateId: string | null;
  prompt: string;
  sources: CustomWorkflowSource[];
  schedule: CustomWorkflowSchedule;
  agentId: CustomWorkflowAgentId;
  agentLabel: string;
  provider: Provider;
  model: string;
  role: 'tutor' | 'coach' | null;
  enabled: boolean;
  autoRepairOnError: boolean;
  repairAgentId: CustomWorkflowAgentId;
  status: CustomWorkflowStatus;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastError: string | null;
  activeRepairThreadId: string | null;
  activeRepairAgentLabel: string | null;
  recentRuns: CustomWorkflowRun[];
  createdAt: string;
  updatedAt: string;
}

export interface CustomWorkflowTemplate {
  id: string;
  icon: 'radar' | 'zap' | 'history' | 'graduation-cap' | 'sparkles';
  category: CustomWorkflowCategory;
  title: { en: string; fr: string };
  purpose: { en: string; fr: string };
  cadenceLabel: { en: string; fr: string };
  schedule: CustomWorkflowSchedule;
  agentId: CustomWorkflowAgentId;
  repairAgentId: CustomWorkflowAgentId;
  autoRepairOnError: boolean;
  sources: CustomWorkflowSource[];
  prompt: { en: string; fr: string };
}

export const CUSTOM_WORKFLOW_TEMPLATES: readonly CustomWorkflowTemplate[] = [
  {
    id: 'anti-fomo-radar',
    icon: 'radar',
    category: 'intelligence',
    title: {
      en: 'Anti-FOMO Tech & Startup Radar',
      fr: 'Radar Anti-FOMO Tech & Startups',
    },
    purpose: {
      en: 'Synthesize HN, Product Hunt, Hugging Face papers & founder GTM into actionable launch insights.',
      fr: 'Synthétiser HN, Product Hunt, papiers HF et GTM fondateurs en insights produit actionnables.',
    },
    cadenceLabel: { en: 'Daily 07:45 + continuous', fr: 'Chaque jour 07:45 + continu' },
    schedule: { cadence: 'daily', timeOfDay: '07:45', summary: 'Every day at 07:45' },
    agentId: 'claude-sonnet',
    repairAgentId: 'claude-opus',
    autoRepairOnError: true,
    sources: [
      { kind: 'hn', label: 'Hacker News', value: 'hn:front_page' },
      { kind: 'ph', label: 'Product Hunt', value: 'ph:daily' },
      { kind: 'hf', label: 'HF Daily Papers', value: 'hf:daily_papers' },
      { kind: 'yc', label: 'YC & Founder GTM', value: 'yc:blog' },
    ],
    prompt: {
      en: 'Read the top items across Hacker News, Product Hunt, Hugging Face Daily Papers, and founder distribution blogs. Filter out hype and output 5 crisp, actionable product-launch takeaways with concrete next steps.',
      fr: 'Lis les signaux majeurs sur Hacker News, Product Hunt, Hugging Face Daily Papers et les blogs GTM fondateurs. Élimine le bruit et produis 5 insights actionnables orientés lancement produit avec une action concrète par point.',
    },
  },
  {
    id: 'breaking-ai-watch',
    icon: 'zap',
    category: 'intelligence',
    title: {
      en: 'Breaking AI & Launches Watch',
      fr: 'Veille IA & Lancements en Continu',
    },
    purpose: {
      en: 'Scan new model drops, viral Show HN launches, and high-signal AI papers every 45 minutes.',
      fr: 'Surveiller les sorties de modèles, lancements Show HN et papiers IA majeurs toutes les 45 min.',
    },
    cadenceLabel: { en: 'Every 45 min', fr: 'Toutes les 45 min' },
    schedule: { cadence: 'every_45m', timeOfDay: '08:00', summary: 'Every 45 minutes' },
    agentId: 'codex-luna',
    repairAgentId: 'claude-opus',
    autoRepairOnError: true,
    sources: [
      { kind: 'hf', label: 'HF Daily Papers', value: 'hf:daily_papers' },
      { kind: 'arxiv', label: 'arXiv cs.AI', value: 'arxiv:cs.AI' },
      { kind: 'hn', label: 'Show HN', value: 'hn:show_hn' },
      { kind: 'reddit', label: 'r/LocalLLaMA', value: 'reddit:LocalLLaMA' },
    ],
    prompt: {
      en: 'Scan for genuinely breaking AI releases, benchmark shifts, and standout product launches over the last hour. Surface only high-signal items with why it matters and one concrete test or takeaway.',
      fr: 'Détecte uniquement les sorties IA majeures, ruptures techniques et lancements remarquables de la dernière heure. Remonte seulement les signaux forts avec pourquoi ça compte et une piste concrète.',
    },
  },
  {
    id: 'yesterday-work-recall',
    icon: 'history',
    category: 'recall',
    title: {
      en: "Yesterday's Work & Conversations Recall",
      fr: "Reprise du Travail & Conversations d'Hier",
    },
    purpose: {
      en: 'Recap commits, PRs, tickets, and agent threads from yesterday so you resume in seconds.',
      fr: 'Résumer commits, PRs, tickets et sessions d’agents d’hier pour reprendre instantanément.',
    },
    cadenceLabel: { en: 'Daily 08:00', fr: 'Chaque jour 08:00' },
    schedule: { cadence: 'daily', timeOfDay: '08:00', summary: 'Every day at 08:00' },
    agentId: 'role-coach',
    repairAgentId: 'claude-sonnet',
    autoRepairOnError: true,
    sources: [
      { kind: 'git', label: 'Git commits & PRs', value: 'git:recent' },
      { kind: 'chats', label: 'Agent conversations', value: 'chats:last_24h' },
    ],
    prompt: {
      en: 'Summarize what shipped, what stalled, and which open threads or PRs from yesterday deserve first attention this morning, ordered by impact.',
      fr: 'Résume ce qui a avancé, ce qui a bloqué et les threads/PRs d’hier à reprendre en priorité ce matin, classés par impact.',
    },
  },
  {
    id: 'evening-learning-30m',
    icon: 'graduation-cap',
    category: 'learning',
    title: {
      en: '30-Min Evening Learning Quiz Block',
      fr: 'Bloc Quiz du Soir (30 min)',
    },
    purpose: {
      en: 'Turn today’s YouTube watches, agent chats, commits, and readings into a strict 30-min quiz.',
      fr: 'Transformer tes vidéos YouTube, chats d’agents, commits et lectures du jour en quiz structuré de 30 min.',
    },
    cadenceLabel: { en: 'Daily 18:30', fr: 'Chaque jour 18:30' },
    schedule: { cadence: 'daily', timeOfDay: '18:30', summary: 'Every day at 18:30' },
    agentId: 'role-tutor',
    repairAgentId: 'claude-sonnet',
    autoRepairOnError: true,
    sources: [
      { kind: 'youtube', label: 'YouTube history', value: 'youtube:last_24h' },
      { kind: 'chats', label: 'Agent chats', value: 'chats:last_24h' },
      { kind: 'git', label: 'Today’s work', value: 'git:last_24h' },
      { kind: 'library', label: 'Library readings', value: 'library:last_24h' },
    ],
    prompt: {
      en: 'Harvest the last 24h of YouTube videos, agent conversations, work commits, and readings. Generate a 4-stage, 30-minute retrieval and transfer quiz with sealed rubrics.',
      fr: 'Collecte les vidéos YouTube, conversations agents, commits et lectures des dernières 24h. Génère un bloc de 30 minutes en 4 étapes avec réponses modèles scellées.',
    },
  },
  {
    id: 'custom-agent-automation',
    icon: 'sparkles',
    category: 'automation',
    title: {
      en: 'Custom Agent Automation',
      fr: 'Automatisation Agent Libre',
    },
    purpose: {
      en: 'Run any recurring prompt, audit, or research check on your preferred model with auto-debug.',
      fr: 'Exécuter n’importe quel prompt récurrent, audit ou veille sur ton modèle préféré avec auto-debug.',
    },
    cadenceLabel: { en: 'Flexible schedule', fr: 'Fréquence libre' },
    schedule: { cadence: 'weekdays', timeOfDay: '09:00', summary: 'Weekdays at 09:00' },
    agentId: 'claude-opus',
    repairAgentId: 'claude-opus',
    autoRepairOnError: true,
    sources: [],
    prompt: {
      en: 'Inspect the target inputs, summarize key changes or blockers, and leave a concise actionable brief.',
      fr: 'Inspecte les sources cibles, résume les changements ou blocages majeurs et laisse un brief court et actionnable.',
    },
  },
] as const;

export interface ParsedNaturalWorkflowDraft {
  title: string;
  purpose: string;
  category: CustomWorkflowCategory;
  schedule: CustomWorkflowSchedule;
  agentId: CustomWorkflowAgentId;
  repairAgentId: CustomWorkflowAgentId;
  autoRepairOnError: boolean;
  sources: CustomWorkflowSource[];
  prompt: string;
  matchedHints: string[];
  confidence: 'high' | 'medium' | 'low';
}

export interface CustomWorkflowCreateInput {
  title: string;
  purpose?: string;
  category?: CustomWorkflowCategory;
  templateId?: string | null;
  prompt: string;
  sources?: CustomWorkflowSource[];
  schedule: {
    cadence: CustomWorkflowCadence;
    timeOfDay?: string;
    dayOfWeek?: number;
  };
  agentId: CustomWorkflowAgentId;
  enabled?: boolean;
  autoRepairOnError?: boolean;
  repairAgentId?: CustomWorkflowAgentId;
}

export interface CustomWorkflowUpdateInput {
  title?: string;
  purpose?: string;
  category?: CustomWorkflowCategory;
  prompt?: string;
  sources?: CustomWorkflowSource[];
  schedule?: {
    cadence: CustomWorkflowCadence;
    timeOfDay?: string;
    dayOfWeek?: number;
  };
  agentId?: CustomWorkflowAgentId;
  enabled?: boolean;
  autoRepairOnError?: boolean;
  repairAgentId?: CustomWorkflowAgentId;
}

export interface CustomWorkflowsListResponse {
  workflows: CustomWorkflow[];
  templates: readonly CustomWorkflowTemplate[];
  agents: readonly WorkflowAgentOption[];
  summary: {
    total: number;
    enabled: number;
    healthy: number;
    repairing: number;
    needsAttention: number;
  };
}

export interface CustomWorkflowRunResponse {
  workflow: CustomWorkflow;
  run: CustomWorkflowRun;
  repair?: CustomWorkflowRepairResponse | null;
}

export interface CustomWorkflowRepairResponse {
  ok: boolean;
  mode: 'dispatched' | 'quoted' | 'cooldown';
  workflowId: string;
  threadId: string | null;
  agentLabel: string;
  message: string;
  quotePayload: {
    title: string;
    summary: string;
    prompt: string;
    path: string;
  };
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** Normalizes HH:MM 24h clock strings safely. */
export function normalizeTimeOfDay(raw: string | undefined | null, fallback = '08:00'): string {
  if (!raw) return fallback;
  const m = /^(\d{1,2})(?:[:hH](\d{1,2}))?$/.exec(raw.trim());
  if (!m) return fallback;
  const hh = Math.max(0, Math.min(23, Number(m[1])));
  const mm = m[2] !== undefined ? Math.max(0, Math.min(59, Number(m[2]))) : 0;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function formatScheduleSummary(
  cadence: CustomWorkflowCadence,
  timeOfDay = '08:00',
  dayOfWeek = 1,
): string {
  const time = normalizeTimeOfDay(timeOfDay, '08:00');
  switch (cadence) {
    case 'manual':
      return 'On demand (manual)';
    case 'every_30m':
      return 'Every 30 minutes';
    case 'every_45m':
      return 'Every 45 minutes';
    case 'hourly':
      return 'Every hour';
    case 'weekdays':
      return `Weekdays at ${time}`;
    case 'weekly': {
      const day = WEEKDAY_NAMES[Math.max(0, Math.min(6, Math.trunc(dayOfWeek)))] ?? 'Monday';
      return `Every ${day} at ${time}`;
    }
    case 'daily':
    default:
      return `Every day at ${time}`;
  }
}

export function computeNextRunIso(
  schedule: Pick<CustomWorkflowSchedule, 'cadence' | 'timeOfDay' | 'dayOfWeek'>,
  now = new Date(),
): string | null {
  if (schedule.cadence === 'manual') return null;
  if (schedule.cadence === 'every_30m') return new Date(now.getTime() + 30 * 60_000).toISOString();
  if (schedule.cadence === 'every_45m') return new Date(now.getTime() + 45 * 60_000).toISOString();
  if (schedule.cadence === 'hourly') return new Date(now.getTime() + 60 * 60_000).toISOString();

  const [hh, mm] = normalizeTimeOfDay(schedule.timeOfDay, '08:00').split(':').map(Number);
  const next = new Date(now.getTime());
  next.setSeconds(0, 0);
  next.setHours(hh!, mm!, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  if (schedule.cadence === 'weekdays') {
    while (next.getDay() === 0 || next.getDay() === 6) {
      next.setDate(next.getDate() + 1);
    }
  } else if (schedule.cadence === 'weekly') {
    const targetDay = Math.max(0, Math.min(6, schedule.dayOfWeek ?? 1));
    while (next.getDay() !== targetDay) {
      next.setDate(next.getDate() + 1);
    }
  }
  return next.toISOString();
}

const SOURCE_RULES: ReadonlyArray<{
  pattern: RegExp;
  source: CustomWorkflowSource;
  hint: string;
}> = [
  {
    pattern: /\b(?:hn|hacker\s*news|show\s*hn)\b/i,
    source: { kind: 'hn', label: 'Hacker News', value: 'hn:front_page' },
    hint: 'Hacker News',
  },
  {
    pattern: /\b(?:product\s*hunt|ph)\b/i,
    source: { kind: 'ph', label: 'Product Hunt', value: 'ph:daily' },
    hint: 'Product Hunt',
  },
  {
    pattern: /\b(?:hugging\s*face|hf\b|papiers?\s*hf|hf\s*papers?)\b/i,
    source: { kind: 'hf', label: 'HF Daily Papers', value: 'hf:daily_papers' },
    hint: 'HF Papers',
  },
  {
    pattern: /\b(?:arxiv|papers?\s*ai|papiers?\s*ia|research\s*papers?)\b/i,
    source: { kind: 'arxiv', label: 'arXiv AI Papers', value: 'arxiv:cs.AI' },
    hint: 'arXiv',
  },
  {
    pattern: /\b(?:reddit|r\/[a-z0-9_]+)\b/i,
    source: { kind: 'reddit', label: 'Reddit Tech & AI', value: 'reddit:LocalLLaMA' },
    hint: 'Reddit',
  },
  {
    pattern: /\b(?:yc|y\s*combinator|indie\s*hackers|startups?|lancement\s*produit|product\s*launch)\b/i,
    source: { kind: 'yc', label: 'Startup & Launch Blogs', value: 'yc:blog' },
    hint: 'Startup Launches',
  },
  {
    pattern: /\b(?:youtube|vid[eé]os?)\b/i,
    source: { kind: 'youtube', label: 'YouTube History', value: 'youtube:last_24h' },
    hint: 'YouTube',
  },
  {
    pattern: /\b(?:commits?|github|prs?|pull\s*requests?|git|repos?)\b/i,
    source: { kind: 'git', label: 'Git Commits & PRs', value: 'git:recent' },
    hint: 'Git & PRs',
  },
  {
    pattern: /\b(?:conversations?|chats?|agents?|threads?|sessions?)\b/i,
    source: { kind: 'chats', label: 'Agent Conversations', value: 'chats:last_24h' },
    hint: 'Agent Chats',
  },
  {
    pattern: /\b(?:library|biblioth[eè]que|lectures?|readings?|articles?)\b/i,
    source: { kind: 'library', label: 'Board Library', value: 'library:last_24h' },
    hint: 'Library',
  },
];

const DAY_PATTERNS: ReadonlyArray<{ pattern: RegExp; dayOfWeek: number; label: string }> = [
  { pattern: /\b(?:lundi|monday)\b/i, dayOfWeek: 1, label: 'Monday' },
  { pattern: /\b(?:mardi|tuesday)\b/i, dayOfWeek: 2, label: 'Tuesday' },
  { pattern: /\b(?:mercredi|wednesday)\b/i, dayOfWeek: 3, label: 'Wednesday' },
  { pattern: /\b(?:jeudi|thursday)\b/i, dayOfWeek: 4, label: 'Thursday' },
  { pattern: /\b(?:vendredi|friday)\b/i, dayOfWeek: 5, label: 'Friday' },
  { pattern: /\b(?:samedi|saturday)\b/i, dayOfWeek: 6, label: 'Saturday' },
  { pattern: /\b(?:dimanche|sunday)\b/i, dayOfWeek: 0, label: 'Sunday' },
];

/**
 * Deterministically parses a natural French or English workflow description into a
 * ready-to-save workflow draft (cadence, time, agent, sources, category, title, prompt).
 * Runs identically in browser (instant feedback) and on server (`POST /api/custom-workflows/parse`).
 */
export function parseNaturalWorkflowPrompt(rawInput: string): ParsedNaturalWorkflowDraft {
  const text = rawInput.trim().replace(/\s+/g, ' ');
  const hints: string[] = [];

  // 1. Detect cadence & time of day
  let cadence: CustomWorkflowCadence = 'daily';
  let timeOfDay = '08:00';
  let dayOfWeek: number | undefined;

  const timeMatch =
    /(?:[àa]|at|vers)\s*(\d{1,2})\s*(?:h|:)\s*(\d{2})?\s*(am|pm)?\b/i.exec(text) ??
    /\b(\d{1,2})\s*(?:h|:)(\d{2})\s*(am|pm)?\b/i.exec(text) ??
    /\b(\d{1,2})()\s*(am|pm)\b/i.exec(text);

  if (timeMatch) {
    let hh = Number(timeMatch[1]);
    const mm = timeMatch[2] ? Number(timeMatch[2]) : 0;
    const meridiem = timeMatch[3]?.toLowerCase();
    if (meridiem === 'pm' && hh < 12) hh += 12;
    if (meridiem === 'am' && hh === 12) hh = 0;
    timeOfDay = normalizeTimeOfDay(`${hh}:${mm}`, '08:00');
    hints.push(`Time ${timeOfDay}`);
  } else if (/\b(?:soir|evening|tonight|nuit)\b/i.test(text)) {
    timeOfDay = '18:30';
    hints.push('Evening 18:30');
  } else if (/\b(?:matin|morning)\b/i.test(text)) {
    timeOfDay = '08:00';
    hints.push('Morning 08:00');
  }

  if (/\b(?:30\s*min|half\s*hour|demi[- ]heure)\b/i.test(text)) {
    cadence = 'every_30m';
    hints.push('Every 30m');
  } else if (/\b(?:45\s*min|continu|continuous|en\s*continu|live|real[- ]?time)\b/i.test(text)) {
    cadence = 'every_45m';
    hints.push('Every 45m');
  } else if (/\b(?:chaque\s*heure|toutes?\s*les\s*heures?|hourly|every\s*hour)\b/i.test(text)) {
    cadence = 'hourly';
    hints.push('Hourly');
  } else if (/\b(?:manuel|manual|on\s*demand|[àa]\s*la\s*demande)\b/i.test(text)) {
    cadence = 'manual';
    hints.push('Manual');
  } else if (/\b(?:semaine|weekdays?|jours?\s*ouvr[eé]s?|du\s*lundi\s*au\s*vendredi)\b/i.test(text)) {
    cadence = 'weekdays';
    hints.push('Weekdays');
  } else {
    const matchedDay = DAY_PATTERNS.find((d) => d.pattern.test(text));
    if (matchedDay || /\b(?:chaque\s*semaine|hebdo|weekly|every\s*week)\b/i.test(text)) {
      cadence = 'weekly';
      dayOfWeek = matchedDay?.dayOfWeek ?? 1;
      hints.push(`Weekly (${matchedDay?.label ?? 'Monday'})`);
    } else if (/\b(?:chaque\s*(?:matin|jour|soir)|tous\s*les\s*(?:matins?|jours?|soirs?)|daily|every\s*(?:day|morning|evening))\b/i.test(text)) {
      cadence = 'daily';
      hints.push('Daily');
    }
  }

  // 2. Detect sources (including explicit subreddits & URLs)
  const sources: CustomWorkflowSource[] = [];
  const seenValues = new Set<string>();
  const addSource = (src: CustomWorkflowSource, hintLabel?: string) => {
    const key = src.value.toLowerCase();
    if (seenValues.has(key)) return;
    seenValues.add(key);
    sources.push(src);
    if (hintLabel) hints.push(hintLabel);
  };

  // Capture explicit subreddit mentions like r/LocalLLaMA
  const subMatches = text.matchAll(/\br\/([a-z0-9_]{2,32})\b/gi);
  for (const m of subMatches) {
    const sub = m[1]!;
    addSource({ kind: 'reddit', label: `r/${sub}`, value: `reddit:${sub}` }, `r/${sub}`);
  }

  // Capture explicit http(s) URLs
  const urlMatches = text.matchAll(/https?:\/\/[^\s,;)>"']+/gi);
  for (const m of urlMatches) {
    const rawUrl = m[0]!;
    try {
      const parsed = new URL(rawUrl);
      const host = parsed.hostname.replace(/^www\./, '');
      addSource({ kind: 'url', label: host, value: parsed.href }, host);
    } catch {
      // ignore malformed url
    }
  }

  for (const rule of SOURCE_RULES) {
    if (rule.source.kind === 'reddit' && sources.some((s) => s.kind === 'reddit')) continue;
    if (rule.pattern.test(text)) {
      addSource(rule.source, rule.hint);
    }
  }

  // 3. Detect category
  let category: CustomWorkflowCategory = 'custom';
  if (/\b(?:quiz|learn|cours|apprendre|revision|r[eé]vision|tutor|tuteur|30\s*min.*question)\b/i.test(text)) {
    category = 'learning';
  } else if (/\b(?:hier|yesterday|reprise|recall|commits?|tickets?\s*d['’]hier|travail\s*d['’]hier)\b/i.test(text)) {
    category = 'recall';
  } else if (
    /\b(?:veille|radar|news|brief|hn|hacker\s*news|product\s*hunt|hf|arxiv|reddit|startup|lancement|launch|fomo|insights?)\b/i.test(text)
  ) {
    category = 'intelligence';
  } else if (text.length > 0) {
    category = 'automation';
  }

  // 4. Detect preferred agent
  let agentId: CustomWorkflowAgentId =
    category === 'learning'
      ? 'role-tutor'
      : category === 'recall'
        ? 'role-coach'
        : cadence === 'every_45m' || cadence === 'every_30m' || cadence === 'hourly'
          ? 'codex-luna'
          : 'claude-sonnet';

  if (/\b(?:opus|claude\s*opus)\b/i.test(text)) {
    agentId = 'claude-opus';
    hints.push('Claude Opus 5.5');
  } else if (/\b(?:sonnet|claude\s*sonnet)\b/i.test(text)) {
    agentId = 'claude-sonnet';
    hints.push('Claude Sonnet');
  } else if (/\b(?:haiku|claude\s*haiku)\b/i.test(text)) {
    agentId = 'claude-haiku';
    hints.push('Claude Haiku');
  } else if (/\b(?:codex|luna|gpt)\b/i.test(text)) {
    agentId = 'codex-luna';
    hints.push('Codex / Luna 6');
  } else if (/\b(?:gemini|neon)\b/i.test(text)) {
    agentId = 'gemini-neon';
    hints.push('Gemini 4 Neon');
  } else if (/\b(?:tutor|tuteur)\b/i.test(text)) {
    agentId = 'role-tutor';
    hints.push('Board Tutor');
  } else if (/\b(?:coach)\b/i.test(text)) {
    agentId = 'role-coach';
    hints.push('Board Coach');
  } else {
    hints.push(findWorkflowAgent(agentId).shortLabel);
  }

  const autoRepairOnError = !/\b(?:no\s*auto[- ]?(?:repair|debug)|sans\s*auto[- ]?(?:repair|debug))\b/i.test(text);
  const repairAgentId: CustomWorkflowAgentId = agentId === 'claude-opus' ? 'claude-opus' : 'claude-sonnet';

  // 5. Generate crisp title & purpose
  const title = deriveWorkflowTitle(text, category, sources);
  const purpose =
    text.length > 0
      ? text.length > 140
        ? `${text.slice(0, 137).trimEnd()}…`
        : text
      : 'Run a scheduled agent workflow and deliver concise actionable results.';

  const prompt =
    text.length > 0
      ? buildStructuredPrompt(text, sources, category)
      : 'Run this workflow and report concise actionable findings.';

  const schedule: CustomWorkflowSchedule = {
    cadence,
    timeOfDay,
    ...(dayOfWeek !== undefined ? { dayOfWeek } : {}),
    summary: formatScheduleSummary(cadence, timeOfDay, dayOfWeek),
  };

  const confidence: 'high' | 'medium' | 'low' =
    hints.length >= 3 ? 'high' : hints.length >= 1 ? 'medium' : 'low';

  return {
    title,
    purpose,
    category,
    schedule,
    agentId,
    repairAgentId,
    autoRepairOnError,
    sources,
    prompt,
    matchedHints: hints.slice(0, 6),
    confidence,
  };
}

function deriveWorkflowTitle(
  text: string,
  category: CustomWorkflowCategory,
  sources: CustomWorkflowSource[],
): string {
  if (!text) return 'New Custom Workflow';
  if (category === 'intelligence' && sources.length >= 2) {
    const labels = sources.slice(0, 3).map((s) => s.label);
    return `${labels.join(' & ')} Brief`;
  }
  if (category === 'learning') {
    return 'Evening Learning Quiz Workflow';
  }
  if (category === 'recall') {
    return "Yesterday's Work Recall";
  }
  // Strip common schedule lead-ins to extract a clean short title
  const stripped = text
    .replace(
      /^(?:chaque\s+(?:matin|soir|jour|semaine|heure|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)|tous\s+les\s+(?:matins?|soirs?|jours?)|toutes\s+les\s+\d+\s*min(?:utes?)?|every\s+(?:morning|evening|day|week|hour|weekday|\d+\s*min(?:utes?)?))\s*/i,
      '',
    )
    .replace(/^(?:[àa]|at|vers)\s*\d{1,2}(?:[:hH]\d{2})?\s*(?:am|pm)?\s*,?\s*/i, '')
    .replace(/^(?:avec|using|via|with)\s+(?:claude|opus|sonnet|haiku|codex|luna|gemini|neon|tutor|coach)[^\s,]*\s*,?\s*/i, '')
    .trim();

  const candidate = (stripped || text).replace(/[.!?]+$/, '').trim();
  const capped = candidate.length > 56 ? `${candidate.slice(0, 53).trimEnd()}…` : candidate;
  return capped.charAt(0).toUpperCase() + capped.slice(1);
}

function buildStructuredPrompt(
  text: string,
  sources: CustomWorkflowSource[],
  category: CustomWorkflowCategory,
): string {
  const lines: string[] = [text];
  if (sources.length > 0) {
    lines.push('', `Sources to inspect: ${sources.map((s) => s.label).join(', ')}.`);
  }
  if (category === 'intelligence') {
    lines.push('Output format: concise executive bullets with concrete product/launch takeaways and source links.');
  } else if (category === 'recall') {
    lines.push('Output format: shipped work, blockers, and top 3 threads/PRs to resume first.');
  } else if (category === 'learning') {
    lines.push('Output format: structured retrieval questions grounded in recent activity with hidden rubrics.');
  }
  return lines.join('\n');
}
