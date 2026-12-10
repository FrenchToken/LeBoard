// Reactive store for live T3 composer context pills and "Talk-to-Agent-Anywhere" handoffs.
// Pure module (works in both browser and Node unit tests).

import { useSyncExternalStore } from 'react';
import type { T3ModelSelection, T3ProviderCatalog, T3ThreadSummary } from '../../shared/t3-chat';
import type { WorkTicket } from '../../shared/work';
import {
  composeT3MessagePayload,
  SUPERVISOR_SUBAGENT_OPTIONS,
  type SupervisorSubagentOption,
  type T3ComposerAttachment,
  type T3TicketCreatorAgent,
  type T3TicketRecommendedAgent,
  type TicketDispatchMode,
} from './t3SideChannel';

export type T3ContextItem = T3ComposerAttachment;
export {
  SUPERVISOR_SUBAGENT_OPTIONS,
  type SupervisorSubagentOption,
  type T3TicketCreatorAgent,
  type T3TicketRecommendedAgent,
  type TicketDispatchMode,
};

const EMPTY_ATTACHMENTS: readonly T3ComposerAttachment[] = [];

export interface T3NewThreadRequest {
  seq: number;
  attachments: readonly T3ComposerAttachment[];
  initialPrompt?: string;
}

const threadAttachments = new Map<string, readonly T3ComposerAttachment[]>();
let pendingContext: readonly T3ComposerAttachment[] = [];
let newThreadRequest: T3NewThreadRequest | null = null;
let requestSeq = 0;

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

export function subscribeT3ContextBus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getT3ThreadAttachments(threadId: string): readonly T3ComposerAttachment[] {
  return threadAttachments.get(threadId) ?? EMPTY_ATTACHMENTS;
}

export function addT3ThreadAttachment(threadId: string, item: T3ComposerAttachment): void {
  if (!threadId || !item?.id) return;
  const current = threadAttachments.get(threadId) ?? EMPTY_ATTACHMENTS;
  const idx = current.findIndex(existing => existing.id === item.id);
  if (idx >= 0) {
    const existing = current[idx]!;
    if (existing === item) return;
    const next = [...current];
    next[idx] = { ...existing, ...item };
    threadAttachments.set(threadId, next);
    emit();
    return;
  }
  threadAttachments.set(threadId, [...current, item]);
  emit();
}

export function addT3ThreadAttachments(threadId: string, items: readonly T3ComposerAttachment[]): void {
  if (!threadId || items.length === 0) return;
  const current = threadAttachments.get(threadId) ?? EMPTY_ATTACHMENTS;
  let next: T3ComposerAttachment[] | null = null;
  for (const item of items) {
    if (!item?.id) continue;
    const pool: readonly T3ComposerAttachment[] = next ?? current;
    const idx = pool.findIndex(existing => existing.id === item.id);
    if (idx >= 0) {
      if (pool[idx] === item) continue;
      if (!next) next = [...current];
      next[idx] = { ...pool[idx]!, ...item };
      continue;
    }
    if (!next) next = [...current];
    next.push(item);
  }
  if (next) {
    threadAttachments.set(threadId, next);
    emit();
  }
}

export function removeT3ThreadAttachment(threadId: string, attachmentId: string): void {
  const current = threadAttachments.get(threadId);
  if (!current || current.length === 0) return;
  const next = current.filter(item => item.id !== attachmentId);
  if (next.length === current.length) return;
  if (next.length === 0) threadAttachments.delete(threadId);
  else threadAttachments.set(threadId, next);
  emit();
}

export function clearT3ThreadAttachments(threadId: string): void {
  if (!threadAttachments.has(threadId)) return;
  threadAttachments.delete(threadId);
  emit();
}

/**
 * Queues a live context pill from anywhere in La Régie (Cmd+Shift+L, ticket/artifact/library
 * button, or text selection) so the active or next-mounted T3 composer claims it immediately.
 */
export function queuePendingT3Context(item: T3ComposerAttachment): void {
  if (!item?.id) return;
  if (pendingContext.some(existing => existing.id === item.id)) {
    // Move to end / refresh content so repeated clicks update the excerpt.
    pendingContext = [...pendingContext.filter(existing => existing.id !== item.id), item];
  } else {
    pendingContext = [...pendingContext, item];
  }
  emit();
}

export function peekPendingT3Context(): readonly T3ComposerAttachment[] {
  return pendingContext;
}

/** Moves any queued context pills into `threadId` so they appear as live removable pills in its composer. */
export function claimPendingT3Context(threadId: string): readonly T3ComposerAttachment[] {
  if (!threadId || pendingContext.length === 0) return EMPTY_ATTACHMENTS;
  const claimed = pendingContext;
  pendingContext = [];
  addT3ThreadAttachments(threadId, claimed);
  return claimed;
}

export function clearPendingT3Context(): void {
  if (pendingContext.length === 0) return;
  pendingContext = [];
  emit();
}

/** Requests opening the side-channel "New T3 thread" form pre-loaded with live context pills. */
export function requestSideNewThreadWithContext(
  attachments: readonly T3ComposerAttachment[],
  initialPrompt?: string,
): void {
  requestSeq += 1;
  newThreadRequest = {
    seq: requestSeq,
    attachments: [...attachments],
    ...(initialPrompt?.trim() ? { initialPrompt: initialPrompt.trim() } : {}),
  };
  emit();
}

export function getSideNewThreadRequest(): T3NewThreadRequest | null {
  return newThreadRequest;
}

export function consumeSideNewThreadRequest(seq: number): void {
  if (newThreadRequest?.seq === seq) {
    newThreadRequest = null;
    emit();
  }
}

/** Resets all bus state (for deterministic unit tests). */
export function resetT3ContextBus(): void {
  threadAttachments.clear();
  pendingContext = [];
  newThreadRequest = null;
  emit();
}

export function useT3ThreadAttachments(threadId: string): readonly T3ComposerAttachment[] {
  return useSyncExternalStore(
    subscribeT3ContextBus,
    () => getT3ThreadAttachments(threadId),
    () => EMPTY_ATTACHMENTS,
  );
}

export function usePendingT3Context(): readonly T3ComposerAttachment[] {
  return useSyncExternalStore(
    subscribeT3ContextBus,
    peekPendingT3Context,
    () => EMPTY_ATTACHMENTS,
  );
}

export function useSideNewThreadRequest(): T3NewThreadRequest | null {
  return useSyncExternalStore(
    subscribeT3ContextBus,
    getSideNewThreadRequest,
    () => null,
  );
}

/* ───────────────────────────────────────────────────────────────────────────
 * Structured Ticket Dispatch Extraction, Mode Defaults & Prompt Builder
 * ─────────────────────────────────────────────────────────────────────────── */

export interface TicketDispatchSessionHint {
  id: string;
  title?: string | null;
  nativeTitle?: string | null;
  provider?: string | null;
  model?: string | null;
}

export interface TicketDispatchInput {
  ticketId: string;
  number?: number | null;
  title: string;
  project?: string | null;
  status?: string | null;
  summary?: string | null;
  body?: string | null;
  url?: string | null;
  path?: string | null;
  repository?: string | null;
  quotedText?: string | null;
  creatorAgent?: T3TicketCreatorAgent | null;
  recommendedAgent?: T3TicketRecommendedAgent | null;
  /** Recorded ticket creator (e.g. WorkItemPage.creator). */
  pageCreator?: { name: string; runMode?: 'direct' | 'subagent' } | null;
  /** Recorded request creator (e.g. BoardRequest.createdBy). */
  createdBy?: { id?: string | null; name: string } | null;
  /** Explicit lead / assigned agent metadata on the ticket or spec. */
  lead?: string | null;
  assigned?: string | null;
  /** Optional live WorkTicket (agents / endedAgents / validation). */
  workTicket?: WorkTicket | null;
  /** Optional linked AgentSessions from workspace index. */
  linkedSessions?: readonly TicketDispatchSessionHint[] | null;
  /** Optional live T3 threads for enriching creator/recommended `threadId` + provider/model. */
  threads?: readonly T3ThreadSummary[] | null;
  /** Optional caller-supplied human owner names/handles to exclude from agent inference. */
  humanOwners?: readonly string[] | null;
}

const HUMAN_OWNER_RE = /^(me|moi|owner|human|humain|user|utilisateur|none|aucun|tbd|n\/a|-|—)$/iu;

function cleanFieldText(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s+/gu, ' ').trim();
}

function isHumanName(name: string, extraOwners?: readonly string[] | null): boolean {
  const clean = cleanFieldText(name);
  if (!clean) return true;
  if (HUMAN_OWNER_RE.test(clean)) return true;
  if (extraOwners && extraOwners.length > 0) {
    const normalized = clean.replace(/^@/u, '').toLowerCase();
    return extraOwners.some(owner => cleanFieldText(owner).replace(/^@/u, '').toLowerCase() === normalized);
  }
  return false;
}

export function inferAgentHints(raw: string | null | undefined): {
  provider?: string;
  model?: string;
  role?: string;
} {
  const lower = (raw ?? '').toLowerCase();
  if (!lower) return {};
  const out: { provider?: string; model?: string; role?: string } = {};

  if (/\b(claude|opus|sonnet|haiku|anthropic)\b/iu.test(lower)) {
    out.provider = 'claude';
    if (/\bopus\b/iu.test(lower)) out.model = 'claude-opus-5-5';
    else if (/\bsonnet\b/iu.test(lower)) out.model = 'claude-sonnet-5-5';
    else if (/\bhaiku\b/iu.test(lower)) out.model = 'claude-haiku-5-5';
  } else if (/\b(gemini|neon|flash|antigravity)\b/iu.test(lower)) {
    out.provider = 'gemini';
    if (/\bneon\b/iu.test(lower)) out.model = 'gemini-4-neon';
    else if (/\bflash\b/iu.test(lower)) out.model = 'gemini-4-flash';
  } else if (/\b(codex|gpt|sol|astra|luna|openai)\b/iu.test(lower)) {
    out.provider = 'codex';
    if (/\b6\.2\b|\bsol\b/iu.test(lower)) out.model = 'gpt-6.2-sol';
    else if (/\bastra\b/iu.test(lower)) out.model = 'gpt-6-astra';
    else if (/\bluna\b/iu.test(lower)) out.model = 'gpt-6-luna';
  }

  if (/\b(tutor|tuteur)\b/iu.test(lower)) out.role = 'tutor';
  else if (/\b(coach)\b/iu.test(lower)) out.role = 'coach';
  else if (/\b(reviewer|verifier|vérificateur)\b/iu.test(lower)) out.role = 'reviewer';
  else if (/\b(coordinator|supervisor|superviseur)\b/iu.test(lower)) out.role = 'coordinator';
  else if (/\b(implementer|builder)\b/iu.test(lower)) out.role = 'implementer';

  return out;
}

function matchLiveThread(
  threads: readonly T3ThreadSummary[] | null | undefined,
  opts: { threadId?: string; sessionId?: string; label?: string; role?: string },
): T3ThreadSummary | null {
  if (!threads || threads.length === 0) return null;
  const active = threads.filter(t => !t.archived);
  if (opts.threadId) {
    const byId = active.find(t => t.id === opts.threadId);
    if (byId) return byId;
  }
  if (opts.sessionId) {
    const bySession = active.find(t => t.id === opts.sessionId);
    if (bySession) return bySession;
  }
  const needle = cleanFieldText(opts.label).toLowerCase();
  if (needle && needle.length >= 2) {
    const exact = active.find(t => cleanFieldText(t.title).toLowerCase() === needle);
    if (exact) return exact;
    const partial = active.find(t => {
      const title = cleanFieldText(t.title).toLowerCase();
      return title.length >= 2 && (title.includes(needle) || needle.includes(title));
    });
    if (partial) return partial;
  }
  const roleNeedle = cleanFieldText(opts.role).toLowerCase();
  if (roleNeedle === 'tutor' || roleNeedle === 'coach') {
    const byRole = active.find(t => cleanFieldText(t.title).toLowerCase().includes(roleNeedle));
    if (byRole) return byRole;
  }
  return null;
}

function splitLabelAndReason(raw: string): { label: string; reason?: string } {
  const cleaned = raw
    .replace(/^[*_`[\]]+|[*_`[\]]+$/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!cleaned) return { label: '' };

  const dashMatch = /^(.+?)\s+(?:—|–|-|:)\s+(.+)$/u.exec(cleaned);
  if (dashMatch) {
    const label = dashMatch[1]!.replace(/^[*_`]+|[*_`]+$/gu, '').trim();
    const reason = dashMatch[2]!.trim();
    if (label) return { label, ...(reason ? { reason } : {}) };
  }

  const parenMatch = /^(.+?)\s*\(([^()]{3,160})\)\s*$/u.exec(cleaned);
  if (parenMatch) {
    const label = parenMatch[1]!.replace(/^[*_`]+|[*_`]+$/gu, '').trim();
    const reason = parenMatch[2]!.trim();
    if (label) return { label, ...(reason ? { reason } : {}) };
  }

  return { label: cleaned };
}

const SPEC_RECOMMENDED_PATTERNS: readonly RegExp[] = [
  /^\s*(?:[-*•]\s*)?(?:\*\*|__)?(?:recommended\s+agent|agent\s+conseill[ée]|agent\s+recommand[ée]|suggested\s+agent|best\s+agent)(?:\*\*|__)?\s*[:：]\s*(.+)$/imu,
  /^\s*(?:[-*•]\s*)?(?:\*\*|__)?(?:lead\s+agent|agent\s+lead|lead|assigned\s+agent|assigned\s+to|assigned|assign[ée]\s+[àa]|owner\s+agent)(?:\*\*|__)?\s*[:：]\s*(.+)$/imu,
];

function parseRecommendedFromSpec(
  specText: string | null | undefined,
  humanOwners?: readonly string[] | null,
): T3TicketRecommendedAgent | null {
  if (!specText?.trim()) return null;
  for (const pattern of SPEC_RECOMMENDED_PATTERNS) {
    const match = pattern.exec(specText);
    if (!match?.[1]) continue;
    const rawLine = match[1].trim().slice(0, 220);
    const { label, reason } = splitLabelAndReason(rawLine);
    if (!label || isHumanName(label, humanOwners)) continue;
    const hints = inferAgentHints(`${label} ${reason ?? ''}`);
    return {
      label,
      ...(reason ? { reason } : {}),
      ...(hints.provider ? { provider: hints.provider } : {}),
      ...(hints.model ? { model: hints.model } : {}),
      ...(hints.role ? { role: hints.role } : {}),
    };
  }
  return null;
}

/**
 * Extracts structured `creatorAgent` and `recommendedAgent` metadata from any combination of
 * ticket fields, WorkItemPage creator, WorkTicket agents, linked sessions, spec markdown, and
 * live T3 threads.
 */
export function extractTicketDispatchMetadata(input: TicketDispatchInput): {
  creatorAgent: T3TicketCreatorAgent | null;
  recommendedAgent: T3TicketRecommendedAgent | null;
} {
  let creator: T3TicketCreatorAgent | null = null;

  if (input.creatorAgent?.label?.trim()) {
    const hints = inferAgentHints(
      `${input.creatorAgent.label} ${input.creatorAgent.provider ?? ''} ${input.creatorAgent.model ?? ''}`,
    );
    creator = {
      ...input.creatorAgent,
      label: input.creatorAgent.label.trim(),
      provider: input.creatorAgent.provider ?? hints.provider,
      model: input.creatorAgent.model ?? hints.model,
      role: input.creatorAgent.role ?? hints.role,
    };
  } else if (input.pageCreator?.name?.trim() && !isHumanName(input.pageCreator.name, input.humanOwners)) {
    const label = input.pageCreator.name.trim();
    const hints = inferAgentHints(label);
    creator = {
      label,
      ...(input.pageCreator.runMode ? { runMode: input.pageCreator.runMode } : {}),
      ...hints,
    };
  } else if (input.createdBy?.name?.trim() && !isHumanName(input.createdBy.name, input.humanOwners)) {
    const label = input.createdBy.name.trim();
    const hints = inferAgentHints(label);
    creator = {
      label,
      ...(input.createdBy.id ? { sessionId: input.createdBy.id } : {}),
      ...hints,
    };
  } else if (input.workTicket) {
    const active = [...input.workTicket.agents, ...(input.workTicket.returned ?? [])];
    const ended = [...input.workTicket.endedAgents].sort((a, b) =>
      (b.assignment.endedAt ?? b.assignment.updatedAt ?? '').localeCompare(
        a.assignment.endedAt ?? a.assignment.updatedAt ?? '',
      ),
    );
    const chosen = active[0] ?? ended[0] ?? null;
    if (chosen && chosen.name?.trim() && !isHumanName(chosen.name, input.humanOwners)) {
      const hints = inferAgentHints(`${chosen.name} ${chosen.provider ?? ''} ${chosen.model ?? ''}`);
      creator = {
        label: chosen.name.trim(),
        sessionId: chosen.sessionId,
        role: chosen.role !== 'unknown' ? chosen.role : hints.role,
        provider: chosen.provider !== 'other' ? chosen.provider : hints.provider,
        model: chosen.model ?? hints.model,
        ...(chosen.assignment.creatorRunMode ? { runMode: chosen.assignment.creatorRunMode } : {}),
      };
    }
  } else if (input.linkedSessions && input.linkedSessions.length > 0) {
    const sess = input.linkedSessions[0]!;
    const label = cleanFieldText(sess.nativeTitle ?? sess.title ?? sess.id);
    if (label && !isHumanName(label, input.humanOwners)) {
      const hints = inferAgentHints(`${label} ${sess.provider ?? ''} ${sess.model ?? ''}`);
      creator = {
        label,
        sessionId: sess.id,
        provider: sess.provider && sess.provider !== 'other' ? sess.provider : hints.provider,
        model: sess.model ?? hints.model,
        role: hints.role,
      };
    }
  }

  if (creator) {
    const matched = matchLiveThread(input.threads, {
      threadId: creator.threadId,
      sessionId: creator.sessionId,
      label: creator.label,
      role: creator.role,
    });
    if (matched) {
      creator = {
        ...creator,
        threadId: creator.threadId ?? matched.id,
        provider: creator.provider ?? matched.provider ?? undefined,
        model: creator.model ?? matched.model ?? undefined,
      };
    }
  }

  let recommended: T3TicketRecommendedAgent | null = null;
  if (input.recommendedAgent?.label?.trim()) {
    const hints = inferAgentHints(
      `${input.recommendedAgent.label} ${input.recommendedAgent.provider ?? ''} ${input.recommendedAgent.model ?? ''} ${input.recommendedAgent.reason ?? ''}`,
    );
    recommended = {
      ...input.recommendedAgent,
      label: input.recommendedAgent.label.trim(),
      provider: input.recommendedAgent.provider ?? hints.provider,
      model: input.recommendedAgent.model ?? hints.model,
      role: input.recommendedAgent.role ?? hints.role,
    };
  } else {
    const directCandidate = cleanFieldText(input.lead) || cleanFieldText(input.assigned);
    if (directCandidate && !isHumanName(directCandidate, input.humanOwners)) {
      const { label, reason } = splitLabelAndReason(directCandidate);
      const hints = inferAgentHints(`${label} ${reason ?? ''}`);
      recommended = {
        label,
        ...(reason ? { reason } : {}),
        ...(hints.provider ? { provider: hints.provider } : {}),
        ...(hints.model ? { model: hints.model } : {}),
        ...(hints.role ? { role: hints.role } : {}),
      };
    }
  }

  if (!recommended) {
    recommended = parseRecommendedFromSpec(input.body ?? input.summary, input.humanOwners);
  }

  if (recommended) {
    const matched = matchLiveThread(input.threads, {
      threadId: recommended.threadId,
      label: recommended.label,
      role: recommended.role,
    });
    if (matched) {
      recommended = {
        ...recommended,
        threadId: recommended.threadId ?? matched.id,
        provider: recommended.provider ?? matched.provider ?? undefined,
        model: recommended.model ?? matched.model ?? undefined,
      };
    }
  }

  return { creatorAgent: creator, recommendedAgent: recommended };
}

/** Builds a normalized `T3ComposerAttachment` (`kind: 'ticket'`) carrying rich dispatch metadata. */
export function buildTicketDispatchAttachment(input: TicketDispatchInput): T3ComposerAttachment {
  const { creatorAgent, recommendedAgent } = extractTicketDispatchMetadata(input);
  const num = typeof input.number === 'number' ? input.number : null;
  const cleanTitle = cleanFieldText(input.title) || input.ticketId;
  const label = num !== null ? `#${num} ${cleanTitle}` : cleanTitle;
  const rawSummary = (input.summary ?? input.body ?? '').trim();
  const summary = rawSummary ? rawSummary.slice(0, 1200) : undefined;
  const quotedText = input.quotedText?.replace(/\r\n/gu, '\n').trim();

  return {
    id: `ticket:${input.ticketId}`,
    kind: 'ticket',
    label,
    ticketId: input.ticketId,
    ticketNumber: num,
    number: num,
    title: cleanTitle,
    project: input.project ?? null,
    ticketStatus: input.status ?? null,
    status: input.status ?? null,
    repository: input.repository ?? null,
    url: input.url ?? null,
    path: input.path ?? undefined,
    summary,
    ...(creatorAgent ? { creatorAgent } : {}),
    ...(recommendedAgent ? { recommendedAgent } : {}),
    ...(quotedText ? { quotedText: quotedText.slice(0, 1200) } : {}),
  };
}

/** Picks the smartest default dispatch mode for an attached ticket. */
export function defaultTicketDispatchMode(ticket: T3ComposerAttachment | null | undefined): TicketDispatchMode {
  if (ticket?.creatorAgent) return 'creator';
  if (ticket?.recommendedAgent) return 'recommended';
  return 'new-agent';
}

/** Resolves a `T3ModelSelection` from an agent hint (`provider`, `model`, or `label`) against live providers. */
export function resolveModelSelectionForAgent(
  agent: { provider?: string; model?: string; label?: string } | null | undefined,
  providers: readonly T3ProviderCatalog[],
): T3ModelSelection | undefined {
  if (!agent) return undefined;
  const enabled = providers.filter(p => p.enabled && p.models.length > 0);
  if (enabled.length === 0) return undefined;

  const hints = inferAgentHints(`${agent.label ?? ''} ${agent.provider ?? ''} ${agent.model ?? ''}`);
  const wantProvider = (agent.provider ?? hints.provider ?? '').toLowerCase();
  const wantModel = (agent.model ?? hints.model ?? '').toLowerCase();

  if (wantModel) {
    for (const prov of enabled) {
      const exact = prov.models.find(
        m =>
          m.slug.toLowerCase() === wantModel ||
          m.name.toLowerCase() === wantModel ||
          m.aliases?.some(alias => alias.toLowerCase() === wantModel),
      );
      if (exact) {
        return { provider: prov.provider, instanceId: prov.id, model: exact.slug };
      }
    }
    for (const prov of enabled) {
      const fuzzy = prov.models.find(
        m => m.slug.toLowerCase().includes(wantModel) || m.name.toLowerCase().includes(wantModel),
      );
      if (fuzzy) {
        return { provider: prov.provider, instanceId: prov.id, model: fuzzy.slug };
      }
    }
  }

  if (wantProvider) {
    const matchedProv = enabled.find(
      p => p.provider.toLowerCase() === wantProvider || p.id.toLowerCase().includes(wantProvider),
    );
    if (matchedProv) {
      const picked = matchedProv.models.find(m => m.isDefault) ?? matchedProv.models[0]!;
      return { provider: matchedProv.provider, instanceId: matchedProv.id, model: picked.slug };
    }
  }

  return undefined;
}

export interface BuildTicketDispatchPromptArgs {
  ticket: T3ComposerAttachment;
  mode: TicketDispatchMode;
  optionalNote?: string;
  supervisorSubagents?: readonly string[];
  extraAttachments?: readonly T3ComposerAttachment[];
  planMode?: boolean;
}

/**
 * Composes the exact message payload dispatched to an agent for any of the 4 ticket dispatch modes
 * (`creator`, `recommended`, `supervisor`, `new-agent`), supporting both instant 1-click launch
 * with an empty note and custom user instructions.
 */
export function buildTicketDispatchPrompt(args: BuildTicketDispatchPromptArgs): string {
  const { ticket, mode, optionalNote = '', supervisorSubagents = [], extraAttachments = [], planMode = false } = args;
  const num = typeof ticket.number === 'number' ? ticket.number : typeof ticket.ticketNumber === 'number' ? ticket.ticketNumber : null;
  const title = ticket.title?.trim() || ticket.label.replace(/^#\d+\s+/u, '').trim() || ticket.ticketId || 'ticket';
  const ref = num !== null ? `#${num}` : ticket.ticketId ? `ticket ${ticket.ticketId}` : 'this ticket';
  const trimmedNote = optionalNote.trim();

  let directive: string;
  if (mode === 'creator') {
    const creatorName = ticket.creatorAgent?.label?.trim();
    const who = creatorName ? ` as its creator agent (${creatorName})` : '';
    directive = trimmedNote
      ? `Continue ${ref} (${title})${who}.\n\nInstructions:\n${trimmedNote}`
      : `Take over and execute ${ref} (${title})${who}. Read the full ticket spec, implement and verify the change cleanly, and report status on the ticket.`;
  } else if (mode === 'recommended') {
    const rec = ticket.recommendedAgent;
    const recTag = rec?.label
      ? ` (recommended agent: ${rec.label}${rec.reason ? ` — ${rec.reason}` : ''})`
      : '';
    directive = trimmedNote
      ? `Handle ${ref} (${title})${recTag}.\n\nInstructions:\n${trimmedNote}`
      : `Handle ${ref} (${title})${recTag}. Inspect the ticket spec, implement and verify the change cleanly, and report your result.`;
  } else if (mode === 'supervisor') {
    const resolvedLabels = supervisorSubagents
      .map(id => {
        const preset = SUPERVISOR_SUBAGENT_OPTIONS.find(opt => opt.id === id || opt.label.toLowerCase() === id.toLowerCase());
        return preset ? preset.label : id.trim();
      })
      .filter(Boolean);
    const subList = resolvedLabels.length > 0 ? resolvedLabels.join(', ') : 'Claude Opus';
    const base = `Act as Supervisor for ${ref} (${title}). Orchestrate and delegate execution/verification to sub-agent(s): ${subList}. Break down the ticket cleanly, coordinate the sub-agent(s), verify their output, and deliver a complete result.`;
    directive = trimmedNote ? `${base}\n\nAdditional instructions:\n${trimmedNote}` : base;
  } else {
    directive = trimmedNote
      ? `Work on ${ref} (${title}).\n\nInstructions:\n${trimmedNote}`
      : `Work on ${ref} (${title}). Inspect the ticket spec and execute it end-to-end with verification.`;
  }

  const allAttachments = [ticket, ...extraAttachments.filter(att => att.id !== ticket.id)];
  return composeT3MessagePayload(directive, allAttachments, planMode);
}
