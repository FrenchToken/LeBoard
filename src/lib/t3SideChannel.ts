import type {
  T3ModelSelection,
  T3ProjectSummary,
  T3ProviderCatalog,
  T3ThreadPref,
  T3ThreadSummary,
} from '../../shared/t3-chat';
const ASSISTANT = 'assistant' as const;
export const CLICKY_RECIPIENT = 'clicky' as const;
export const NEW_AGENT_RECIPIENT = 'new-agent' as const;
export const NEW_AGENT_DRAFT_ID = '__new-agent__' as const;
export type SideChannelRecipient = 'assistant' | 'clicky' | 'new-agent' | string;

export function isClickyRecipient(recipient: SideChannelRecipient | null | undefined): boolean {
  return recipient === CLICKY_RECIPIENT;
}

export function isNewAgentRecipient(recipient: SideChannelRecipient | null | undefined): boolean {
  return recipient === NEW_AGENT_RECIPIENT;
}

export const T3_RECIPIENT_PREFIX = 't3:';
export const GROUP_RECIPIENT_PREFIX = 'group:';

export function t3RecipientId(threadId: string): string {
  return `${T3_RECIPIENT_PREFIX}${threadId}`;
}

export function groupRecipientId(roomId: string): string {
  return `${GROUP_RECIPIENT_PREFIX}${roomId}`;
}

export function parseGroupRecipient(recipient: SideChannelRecipient | null | undefined): string | null {
  if (!recipient || !recipient.startsWith(GROUP_RECIPIENT_PREFIX)) return null;
  const id = recipient.slice(GROUP_RECIPIENT_PREFIX.length).trim();
  return id || null;
}

export function isGroupRecipient(recipient: SideChannelRecipient | null | undefined): boolean {
  return parseGroupRecipient(recipient) !== null;
}

export function parseT3Recipient(recipient: SideChannelRecipient | null | undefined): string | null {
  if (!recipient || !recipient.startsWith(T3_RECIPIENT_PREFIX)) return null;
  const id = recipient.slice(T3_RECIPIENT_PREFIX.length).trim();
  return id || null;
}

export function isT3Recipient(recipient: SideChannelRecipient | null | undefined): boolean {
  return parseT3Recipient(recipient) !== null;
}

export interface SideChannelThreadItem {
  thread: T3ThreadSummary;
  pref: T3ThreadPref | null;
  effectiveTitle: string;
  isPinned: boolean;
  isProjectMode: boolean;
}

export type SideChannelTarget =
  | { kind: 'clicky' }
  | { kind: 'new-agent' }
  | { kind: 'assistant' }
  | { kind: 'group'; roomId: string }
  | { kind: 't3'; threadId: string; migratedFromLegacy: boolean }
  | { kind: 'loading' }
  | { kind: 't3-offline' };

function stamp(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function toSideChannelItem(
  thread: T3ThreadSummary,
  prefs: Record<string, T3ThreadPref>,
): SideChannelThreadItem | null {
  const pref = prefs[thread.id] ?? null;
  if (thread.archived || pref?.archived) return null;
  const customTitle = pref?.customTitle?.trim() || null;
  const effectiveTitle = customTitle || thread.title?.trim() || thread.id;
  const isProjectMode = Boolean(pref?.projectMode);
  const isPinned = Boolean(pref?.pinned || isProjectMode);
  return { thread, pref, effectiveTitle, isPinned, isProjectMode };
}

function comparePinned(a: SideChannelThreadItem, b: SideChannelThreadItem): number {
  if (a.isProjectMode !== b.isProjectMode) return a.isProjectMode ? -1 : 1;
  const pinDiff = stamp(b.pref?.pinnedAt) - stamp(a.pref?.pinnedAt);
  if (pinDiff !== 0) return pinDiff;
  return stamp(b.thread.updatedAt) - stamp(a.thread.updatedAt) || a.thread.id.localeCompare(b.thread.id);
}

function compareRecent(a: SideChannelThreadItem, b: SideChannelThreadItem): number {
  if (a.thread.waitingForApproval !== b.thread.waitingForApproval) return a.thread.waitingForApproval ? -1 : 1;
  if (a.thread.working !== b.thread.working) return a.thread.working ? -1 : 1;
  return stamp(b.thread.updatedAt) - stamp(a.thread.updatedAt) || a.thread.id.localeCompare(b.thread.id);
}

/**
 * Resolves which conversation the right-hand side channel should display.
 * - Explicit `'clicky'` shows Hey Clicky (voice + screen assistant).
 * - Explicit `'new-agent'` shows the instant 1-click New Agent chat (or offline if disconnected).
 * - Explicit `'assistant'` keeps the local Quick chat fallback.
 * - Explicit `'t3:<id>'` displays that exact agent thread.
 * - Unset (`null`) defaults to the instant 1-click New Agent chat when connected so creating and
 *   talking to a live agent takes zero extra clicks.
 * - Legacy `'role:*'` recipients auto-migrate to the matching pinned agent thread.
 */
export function resolveSideChannelTarget(args: {
  recipient: SideChannelRecipient | null;
  overviewStatus: 'loading' | 'failed' | 'ready';
  connected: boolean;
  threads: readonly T3ThreadSummary[];
  prefs: Record<string, T3ThreadPref>;
}): SideChannelTarget {
  const { recipient, overviewStatus, connected, threads, prefs } = args;
  if (recipient === CLICKY_RECIPIENT) return { kind: 'clicky' };
  if (recipient === ASSISTANT) return { kind: 'assistant' };
  if (recipient === NEW_AGENT_RECIPIENT) {
    if (overviewStatus === 'loading') return { kind: 'loading' };
    if (overviewStatus === 'failed' || !connected) return { kind: 't3-offline' };
    return { kind: 'new-agent' };
  }

  const explicitGroup = parseGroupRecipient(recipient);
  if (explicitGroup) return { kind: 'group', roomId: explicitGroup };

  const explicitT3 = parseT3Recipient(recipient);
  if (explicitT3) {
    if (overviewStatus === 'ready' && !connected && threads.length === 0) return { kind: 't3-offline' };
    return { kind: 't3', threadId: explicitT3, migratedFromLegacy: false };
  }

  if (overviewStatus === 'loading') return { kind: 'loading' };
  if (!connected && threads.length === 0) return { kind: 't3-offline' };

  // Default experience when no agent has been chosen yet: land directly on ready-to-type New Agent.
  if (!recipient && connected) return { kind: 'new-agent' };

  const items: SideChannelThreadItem[] = [];
  for (const thread of threads) {
    const item = toSideChannelItem(thread, prefs);
    if (item) items.push(item);
  }
  if (items.length === 0) return connected ? { kind: 'new-agent' } : { kind: 't3-offline' };

  const pinned = items.filter(item => item.isPinned).sort(comparePinned);
  const pool = pinned.length > 0 ? pinned : [...items].sort(compareRecent);

  // Seamless legacy migration: map role:coach -> pinned "coach", role:tutor -> pinned "tutor".
  const roleHint =
    recipient === 'role:coach' ? 'coach' : recipient === 'role:tutor' ? 'tutor' : recipient === 'role:editor' ? 'editor' : null;
  if (roleHint) {
    const exactMatch =
      pool.find(item => item.effectiveTitle.trim().toLowerCase() === roleHint) ??
      pool.find(item => item.effectiveTitle.toLowerCase().includes(roleHint)) ??
      items.find(item => item.effectiveTitle.trim().toLowerCase() === roleHint);
    if (exactMatch) return { kind: 't3', threadId: exactMatch.thread.id, migratedFromLegacy: true };
  }

  return { kind: 't3', threadId: pool[0]!.thread.id, migratedFromLegacy: true };
}

/** Picks a smart default workspace project for instant 1-click new-agent creation (prefers pinned, then active). */
export function pickDefaultNewAgentProject(projects: readonly T3ProjectSummary[]): T3ProjectSummary | null {
  const active = projects.filter(p => !p.archived);
  if (active.length === 0) return null;
  const pinned = active.find(p => Boolean(p.pinnedAt));
  return pinned ?? active[0] ?? null;
}

const PROVIDER_PRIORITY = ['claude', 'gemini', 'codex'];

/**
 * Picks a smart live default model from `/api/t3/overview` for instant 1-click new-agent creation:
 * respects the selected project's default if enabled, else chooses the default model of the top
 * available provider (Claude -> Gemini -> Codex -> any enabled).
 */
export function pickDefaultNewAgentModel(
  providers: readonly T3ProviderCatalog[],
  project?: T3ProjectSummary | null,
): T3ModelSelection | null {
  const enabled = providers.filter(p => p.enabled && p.models.length > 0);
  if (enabled.length === 0) return null;

  const projectDefault = project?.defaultModelSelection;
  if (projectDefault?.model) {
    const matchedProv = enabled.find(
      p =>
        (projectDefault.instanceId && p.id === projectDefault.instanceId) ||
        p.provider === projectDefault.provider ||
        p.id === projectDefault.provider,
    );
    if (matchedProv) {
      const matchedModel = matchedProv.models.find(
        m => m.slug === projectDefault.model || m.aliases?.includes(projectDefault.model),
      );
      if (matchedModel) {
        return {
          provider: matchedProv.provider,
          instanceId: matchedProv.id,
          model: matchedModel.slug,
        };
      }
    }
  }

  const ordered = [...enabled].sort((a, b) => {
    const ia = PROVIDER_PRIORITY.indexOf(a.provider.toLowerCase());
    const ib = PROVIDER_PRIORITY.indexOf(b.provider.toLowerCase());
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  const chosenProv = ordered[0]!;
  const chosenModel = chosenProv.models.find(m => m.isDefault) ?? chosenProv.models[0]!;
  return {
    provider: chosenProv.provider,
    instanceId: chosenProv.id,
    model: chosenModel.slug,
  };
}

export interface SideChannelLists {
  pinned: SideChannelThreadItem[];
  recent: SideChannelThreadItem[];
  matches: SideChannelThreadItem[];
  byId: Map<string, SideChannelThreadItem>;
}

/**
 * Builds the pinned, recent, and search-filtered thread lists for the side-channel switcher,
 * keeping exact parity with the main Agents rail's pinned agents while allowing the user
 * to search or pin any T3 thread.
 */
export function buildSideChannelLists(args: {
  threads: readonly T3ThreadSummary[];
  prefs: Record<string, T3ThreadPref>;
  query?: string;
  recentLimit?: number;
  searchLimit?: number;
}): SideChannelLists {
  const { threads, prefs, query = '', recentLimit = 12, searchLimit = 40 } = args;
  const items: SideChannelThreadItem[] = [];
  const byId = new Map<string, SideChannelThreadItem>();
  for (const thread of threads) {
    const item = toSideChannelItem(thread, prefs);
    if (!item) continue;
    items.push(item);
    byId.set(thread.id, item);
  }

  const pinned = items.filter(item => item.isPinned).sort(comparePinned);
  const recent = items
    .filter(item => !item.isPinned)
    .sort(compareRecent)
    .slice(0, recentLimit);

  const q = query.trim().toLowerCase();
  if (!q) return { pinned, recent, matches: [], byId };

  const matched = items.filter(item => {
    const hay = [
      item.effectiveTitle,
      item.thread.title ?? '',
      item.thread.projectName ?? '',
      item.thread.model ?? '',
      item.thread.provider ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });

  matched.sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    if (a.isPinned && b.isPinned) return comparePinned(a, b);
    return compareRecent(a, b);
  });

  return { pinned, recent, matches: matched.slice(0, searchLimit), byId };
}



const MAX_QUOTE_CHARS = 1200;

/** Formats highlighted text from an agent message as a clean Markdown blockquote for the composer. */
export function formatQuotedSnippet(rawText: string, sourceLabel?: string | null): string {
  const normalized = rawText
    .replace(/\r\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
  if (!normalized) return '';
  const clipped =
    normalized.length > MAX_QUOTE_CHARS
      ? `${normalized.slice(0, MAX_QUOTE_CHARS).trimEnd()}…`
      : normalized;
  const quotedLines = clipped
    .split('\n')
    .map(line => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
  const header = sourceLabel?.trim() ? `> *${sourceLabel.trim()}*\n` : '';
  return `${header}${quotedLines}\n\n`;
}

const BOARD_INTERNAL_PREFIXES = [
  '/bibliotheque',
  '/library',
  '/artifacts',
  '/cours',
  '/courses',
  '/apprendre',
  '/apprentissage',
  '/learn',
  '/tickets',
  '/work',
  '/work-board',
  '/notes',
  '/calendrier',
  '/calendar',
  '/matin',
  '/reprise',
  '/workflows',
  '/inbox',
  '/echanges',
  '/exchanges',
  '/fils',
  '/usage',
  '/today',
  '/pages',
  '/sources',
];

const LOCAL_BOARD_HOSTS = new Set(['127.0.0.1', 'localhost']);

/**
 * If `href` points to an internal La Régie page (relative path or same-origin/local Board URL),
 * returns its normalized path + search + hash so clicking it in an agent chat opens the page in
 * La Régie's main stage while keeping the agent docked in the right side channel.
 * Returns `null` for external websites, `/agents` routes, anchors, or non-http protocols.
 */
export function parseBoardInternalPath(href: string, currentOrigin?: string): string | null {
  const raw = href.trim();
  if (!raw || raw.startsWith('#') || raw.startsWith('mailto:') || raw.startsWith('javascript:')) return null;

  let pathname: string;
  let search = '';
  let hash = '';

  if (raw.startsWith('/')) {
    try {
      const parsed = new URL(raw, 'http://board.local');
      pathname = parsed.pathname;
      search = parsed.search;
      hash = parsed.hash;
    } catch {
      return null;
    }
  } else {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      const sameOrigin = Boolean(currentOrigin && parsed.origin === currentOrigin);
      const isLocalBoard =
        LOCAL_BOARD_HOSTS.has(parsed.hostname) &&
        (parsed.port === '47831' || (currentOrigin ? parsed.origin === currentOrigin : false));
      if (!sameOrigin && !isLocalBoard) return null;
      pathname = parsed.pathname;
      search = parsed.search;
      hash = parsed.hash;
    } catch {
      return null;
    }
  }

  const matched =
    pathname === '/' ||
    BOARD_INTERNAL_PREFIXES.some(
      prefix => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );
  if (!matched) return null;
  return `${pathname}${search}${hash}`;
}

/** Normalizes a user-typed URL for the side-channel mini web preview (allows http/https only). */
export function normalizePreviewUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(trimmed)
    ? trimmed
    : /^(localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(\/|$)/u.test(trimmed)
      ? `http://${trimmed}`
      : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Picks the best T3 thread in the right side channel when the user clicks "Ask in side channel"
 * on a selection from `sourceThreadId`:
 * - Keeps the currently active side-channel T3 thread if it differs from `sourceThreadId`.
 * - Otherwise picks the first pinned T3 thread that differs from `sourceThreadId`.
 * - Falls back to `sourceThreadId` itself if no other pinned thread is available.
 */
export function pickSideChannelForQuote(args: {
  sourceThreadId: string;
  activeRecipient: SideChannelRecipient | null;
  threads: readonly T3ThreadSummary[];
  prefs: Record<string, T3ThreadPref>;
}): string {
  const { sourceThreadId, activeRecipient, threads, prefs } = args;
  const activeT3 = parseT3Recipient(activeRecipient);
  if (activeT3 && activeT3 !== sourceThreadId) return activeT3;

  const lists = buildSideChannelLists({ threads, prefs });
  const otherPinned = lists.pinned.find(item => item.thread.id !== sourceThreadId);
  if (otherPinned) return otherPinned.thread.id;
  return sourceThreadId;
}

export type T3AttachmentKind = 'page' | 'artifact' | 'ticket' | 'selection' | 'file';

export interface T3TicketCreatorAgent {
  label: string;
  threadId?: string;
  sessionId?: string;
  role?: string;
  provider?: string;
  model?: string;
  runMode?: 'direct' | 'subagent';
}

export interface T3TicketRecommendedAgent {
  label: string;
  reason?: string;
  provider?: string;
  model?: string;
  role?: string;
  threadId?: string;
}

export type TicketDispatchMode = 'creator' | 'recommended' | 'supervisor' | 'new-agent';

export interface SupervisorSubagentOption {
  id: string;
  label: string;
  shortLabel: string;
  provider?: string;
  model?: string;
  role?: string;
}

export const SUPERVISOR_SUBAGENT_OPTIONS: readonly SupervisorSubagentOption[] = [
  { id: 'claude-opus', label: 'Claude Opus', shortLabel: 'Claude Opus', provider: 'claude', model: 'claude-opus-5-5' },
  { id: 'gemini-neon', label: 'Gemini 4 Neon', shortLabel: 'Gemini 4 Neon', provider: 'gemini', model: 'gemini-4-neon' },
  { id: 'codex', label: 'Codex', shortLabel: 'Codex', provider: 'codex', model: 'gpt-6.2-sol' },
  { id: 'tutor', label: 'Tutor', shortLabel: 'Tutor', role: 'tutor' },
  { id: 'coach', label: 'Coach', shortLabel: 'Coach', role: 'coach' },
] as const;

export interface T3ComposerAttachment {
  id: string;
  kind: T3AttachmentKind;
  label: string;
  path?: string;
  summary?: string;
  content?: string;
  truncated?: boolean;
  meta?: string;
  pageId?: string;
  pageVersion?: number;
  domId?: string;
  selector?: string;
  sectionHeading?: string;
  ticketId?: string;
  ticketNumber?: number | null;
  number?: number | null;
  title?: string;
  project?: string | null;
  ticketStatus?: string | null;
  status?: string | null;
  repository?: string | null;
  url?: string | null;
  creatorAgent?: T3TicketCreatorAgent | null;
  recommendedAgent?: T3TicketRecommendedAgent | null;
  quotedText?: string;
  excerpt?: string;
  sourceLabel?: string;
}

export type T3MentionCategory = 'all' | 'page' | 'artifact' | 'ticket';

export interface T3MentionTrigger {
  category: T3MentionCategory;
  query: string;
  start: number;
  end: number;
}

export interface T3MentionCandidate {
  id: string;
  kind: 'page' | 'artifact' | 'ticket';
  label: string;
  subtitle?: string;
  searchText: string;
  attachment: T3ComposerAttachment;
}

/**
 * Detects an active `@` context mention right before `cursor` (e.g. `@`, `@page`, `@artifact bench`,
 * `@ticket 728`, or `@hero`). Ignores email addresses like `a@b.com`.
 */
export function parseT3MentionQuery(text: string, cursor: number): T3MentionTrigger | null {
  const pos = Math.max(0, Math.min(cursor, text.length));
  const before = text.slice(0, pos);
  const atIndex = before.lastIndexOf('@');
  if (atIndex === -1) return null;
  if (atIndex > 0 && !/\s/u.test(before[atIndex - 1]!)) return null;
  const raw = before.slice(atIndex + 1);
  if (/[\r\n]/u.test(raw) || raw.length > 80) return null;
  const lower = raw.toLowerCase();

  // Explicit category prefixes: `@page`, `@artifact`, `@ticket` (with optional space + search term).
  const prefixMatch = /^(pages?|artifacts?|tickets?)(?:\s+(.*))?$/iu.exec(raw);
  if (prefixMatch) {
    const head = prefixMatch[1]!.toLowerCase();
    const rest = (prefixMatch[2] ?? '').trim();
    const category: T3MentionCategory = head.startsWith('page')
      ? 'page'
      : head.startsWith('artifact')
        ? 'artifact'
        : 'ticket';
    return { category, query: rest, start: atIndex, end: pos };
  }

  // Partial category typing like `@tic` or `@art` still matches both category & general items.
  if (lower.includes('  ')) return null;
  return { category: 'all', query: raw.trim(), start: atIndex, end: pos };
}

/** Removes the `@...` mention token after selecting an item, keeping clean spacing. */
export function applyT3MentionSelection(
  text: string,
  trigger: Pick<T3MentionTrigger, 'start' | 'end'>,
): { nextText: string; nextCursor: number } {
  const before = text.slice(0, trigger.start);
  const after = text.slice(trigger.end);
  const needsSpace = before.length > 0 && after.length > 0 && !/\s$/u.test(before) && !/^\s/u.test(after);
  const trimmedAfter = before.endsWith(' ') && after.startsWith(' ') ? after.slice(1) : after;
  const nextText = `${before}${needsSpace ? ' ' : ''}${trimmedAfter}`;
  const nextCursor = before.length + (needsSpace ? 1 : 0);
  return { nextText, nextCursor };
}

/** Filters and ranks `@page` / `@artifact` / `@ticket` autocomplete candidates. */
export function filterT3MentionItems(
  candidates: readonly T3MentionCandidate[],
  trigger: T3MentionTrigger,
  limit = 10,
): T3MentionCandidate[] {
  const q = trigger.query.trim().toLowerCase();
  const pool =
    trigger.category === 'all'
      ? candidates
      : candidates.filter(item => item.kind === trigger.category);
  if (!q) return pool.slice(0, limit);
  const scored: { item: T3MentionCandidate; score: number }[] = [];
  for (const item of pool) {
    const labelLower = item.label.toLowerCase();
    const kindMatch = item.kind.startsWith(q);
    if (labelLower.startsWith(q)) {
      scored.push({ item, score: 3 });
    } else if (kindMatch) {
      scored.push({ item, score: 2.5 });
    } else if (labelLower.includes(q)) {
      scored.push({ item, score: 2 });
    } else if (item.searchText.toLowerCase().includes(q)) {
      scored.push({ item, score: 1 });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label));
  return scored.slice(0, limit).map(entry => entry.item);
}

/** Builds a concise, surgical block-edit draft for the user's currently active agent (no sub-agent delegation). */
export function buildSurgicalBlockDraft(args: {
  pageId?: string;
  pageTitle?: string;
  pageVersion?: number;
  domId?: string | null;
  sectionHeading?: string | null;
  tag?: string | null;
  excerpt?: string | null;
  instruction?: string | null;
}): string {
  const headerParts: string[] = [];
  if (args.pageId) {
    const v = typeof args.pageVersion === 'number' ? ` v${args.pageVersion}` : '';
    headerParts.push(`pageId="${args.pageId}"${v}`);
  }
  if (args.domId) headerParts.push(`domId="${args.domId}"`);
  if (args.sectionHeading) headerParts.push(`section="${args.sectionHeading.trim()}"`);
  if (!args.domId && !args.sectionHeading && args.tag) headerParts.push(`<${args.tag}>`);
  const scope = headerParts.length > 0 ? headerParts.join(' · ') : (args.pageTitle ?? 'page ouverte');
  const lines: string[] = [`[Bloc ciblé · ${scope}]`];
  const cleanExcerpt = args.excerpt?.replace(/\s+/gu, ' ').trim().slice(0, 220);
  if (cleanExcerpt) lines.push(`> ${cleanExcerpt}`);
  if (args.pageId) {
    const targetArg = args.domId
      ? `, domId: "${args.domId}"`
      : args.sectionHeading
        ? `, heading: "${args.sectionHeading.trim()}"`
        : '';
    lines.push(
      `Modifie directement ce bloc en place avec \`board_document(action: "patch_block", id: "${args.pageId}"${targetArg}, newHtml: "...")\` (n'émets que le fragment modifié, zéro reload, et fais-le toi-même sans lancer de sous-agent).`,
    );
  }
  const instr = args.instruction?.trim();
  if (instr) lines.push('', instr);
  return lines.join('\n');
}

const MAX_FILE_EXCERPT_CHARS = 12_000;
const MAX_TOTAL_ATTACH_CHARS = 28_000;

/** Formats attached Board pages, artifacts, files, and optional Plan mode cleanly into the dispatched message. */
export function composeT3MessagePayload(
  userText: string,
  attachments: readonly T3ComposerAttachment[],
  planMode: boolean,
): string {
  const blocks: string[] = [];
  if (planMode) {
    blocks.push('[Plan mode: propose a clear step-by-step plan and wait for confirmation before editing files.]');
  }
  if (attachments.length > 0) {
    let remaining = MAX_TOTAL_ATTACH_CHARS;
    const parts: string[] = [];
    for (const item of attachments) {
      if (item.kind === 'page') {
        if (item.pageId) {
          const v = typeof item.pageVersion === 'number' ? ` v${item.pageVersion}` : '';
          const targetBits: string[] = [];
          if (item.domId) targetBits.push(`domId="${item.domId}"`);
          if (item.selector) targetBits.push(`selector="${item.selector}"`);
          if (item.sectionHeading) targetBits.push(`section="${item.sectionHeading}"`);
          const targetSuffix = targetBits.length > 0 ? ` · ${targetBits.join(' · ')}` : '';
          const excerpt = item.summary?.trim() ? `\n> ${item.summary.trim().slice(0, 260)}` : '';
          const targetArg = item.domId
            ? `, domId: "${item.domId}"`
            : item.selector
              ? `, selector: "${item.selector}"`
              : item.sectionHeading
                ? `, heading: "${item.sectionHeading}"`
                : '';
          parts.push(
            `[Board page: ${item.label}${item.path ? ` (${item.path})` : ''} · pageId="${item.pageId}"${v}${targetSuffix}]${excerpt}\n` +
              `To edit this page live without reloading, call \`board_document(action: "patch_block", id: "${item.pageId}"${targetArg}, newHtml: "...")\` with only the modified block fragment. Handle the edit directly yourself (do not delegate to a sub-agent unless asked).`,
          );
        } else {
          parts.push(`[Board page: ${item.label}${item.path ? ` (${item.path})` : ''}]`);
        }
      } else if (item.kind === 'artifact') {
        const header = `[Board artifact: ${item.label}${item.path ? ` (${item.path})` : ''}]`;
        const summary = item.summary?.trim() ? `\n${item.summary.trim().slice(0, 600)}` : '';
        parts.push(`${header}${summary}`);
      } else if (item.kind === 'ticket') {
        const num = typeof item.number === 'number' ? item.number : typeof item.ticketNumber === 'number' ? item.ticketNumber : null;
        const ref = num !== null ? `#${num}` : item.ticketId ?? '';
        const status = item.status ?? item.ticketStatus ?? null;
        const metaBits = [
          ref || null,
          status ? `status=${status}` : null,
          item.project ? `project=${item.project}` : null,
          item.repository ? `repo=${item.repository}` : null,
        ].filter(Boolean);
        const metaSuffix = metaBits.length > 0 ? ` · ${metaBits.join(' · ')}` : '';
        const header = `[Board ticket: ${item.label}${metaSuffix}${item.path ? ` (${item.path})` : ''}]`;
        const extraLines: string[] = [];
        if (item.url?.trim()) extraLines.push(`URL: ${item.url.trim()}`);
        if (item.summary?.trim()) extraLines.push(item.summary.trim().slice(0, 1200));
        if (item.quotedText?.trim()) {
          const quoteBody = item.quotedText
            .replace(/\r\n/gu, '\n')
            .trim()
            .slice(0, 1200)
            .split('\n')
            .map(line => (line.trim() ? `> ${line}` : '>'))
            .join('\n');
          extraLines.push(`Quoted passage:\n${quoteBody}`);
        }
        parts.push(extraLines.length > 0 ? `${header}\n${extraLines.join('\n')}` : header);
      } else if (item.kind === 'selection') {
        const source = item.sourceLabel?.trim() || item.label;
        const header = `[Selected text from ${source}${item.path ? ` (${item.path})` : ''}]`;
        const quote = (item.excerpt ?? item.summary ?? '').trim().slice(0, 1200);
        const body = quote
          ? `\n${quote
              .split('\n')
              .map(line => `> ${line}`)
              .join('\n')}`
          : '';
        parts.push(`${header}${body}`);
      } else {
        const header = `[File: ${item.label}${item.meta ? ` · ${item.meta}` : ''}]`;
        if (item.content && remaining > 0) {
          const slice = item.content.slice(0, Math.min(MAX_FILE_EXCERPT_CHARS, remaining));
          remaining -= slice.length;
          const note = item.truncated || slice.length < item.content.length ? '\n…(truncated)' : '';
          parts.push(`${header}\n\`\`\`\n${slice}${note}\n\`\`\``);
        } else {
          parts.push(header);
        }
      }
    }
    blocks.push(`<attached_context>\n${parts.join('\n\n')}\n</attached_context>`);
  }
  const trimmed = userText.trim();
  if (trimmed) blocks.push(trimmed);
  return blocks.join('\n\n');
}
