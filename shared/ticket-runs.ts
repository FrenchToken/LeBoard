export const TICKET_RUN_TARGET_KINDS = ['t3-new', 't3-thread', 'role', 'room', 'session'] as const;
export type TicketRunTargetKind = typeof TICKET_RUN_TARGET_KINDS[number];

export const TICKET_RUN_EXECUTION_MODES = ['direct', 'subagent'] as const;
export type TicketRunExecutionMode = typeof TICKET_RUN_EXECUTION_MODES[number];

export const TICKET_RUN_STATUSES = ['scheduled', 'running', 'dispatched', 'failed', 'cancelled'] as const;
export type TicketRunStatus = typeof TICKET_RUN_STATUSES[number];

export interface TicketRunModelSelection {
  provider?: string;
  instanceId?: string;
  model: string;
  options?: Record<string, unknown>;
}

export interface TicketRunRecord {
  id: string;
  requestId: string;
  ticketId: string;
  ticketTitle: string;
  projectName: string | null;
  targetKind: TicketRunTargetKind;
  targetId: string | null;
  targetLabel: string;
  executionMode: TicketRunExecutionMode;
  modelSelection: TicketRunModelSelection | null;
  scheduledFor: string | null;
  status: TicketRunStatus;
  dispatchedUrl: string | null;
  dispatchedThreadId: string | null;
  error: string | null;
  createdAt: string;
  dispatchedAt: string | null;
  updatedAt: string;
}

export interface TicketRunInput {
  requestId?: string;
  targetKind: TicketRunTargetKind | 'creator';
  message?: string;
  targetId?: string | null;
  targetLabel?: string | null;
  executionMode?: TicketRunExecutionMode;
  modelSelection?: TicketRunModelSelection | null;
  /** ISO 8601 timestamp or local datetime string (`YYYY-MM-DDTHH:mm`). Null/omitted = run immediately. */
  scheduledFor?: string | null;
  /** Updated/refined spec text to save on local tasks and send to the agent. */
  spec?: string | null;
  /** Optional fallback title/project when running a ticket not yet in local snapshot. */
  ticketTitle?: string | null;
  projectName?: string | null;
  due?: string | null;
}

export interface TicketRunRoleTarget {
  role: 'coach' | 'tutor' | 'editor';
  label: string;
  status: string;
  enabled: boolean;
  url: string;
}

export interface TicketRunThreadTarget {
  id: string;
  title: string;
  projectId: string;
  projectName: string | null;
  provider: string;
  model: string | null;
  working: boolean;
  waitingForApproval: boolean;
  updatedAt: string;
  url: string;
}

export interface TicketRunRoomTarget {
  id: string;
  title: string;
  messageCount: number;
  members: string[];
  url: string;
}

export interface TicketRunProjectTarget {
  id: string;
  title: string;
}

export interface TicketRunProviderTarget {
  id: string;
  provider: string;
  label: string;
  enabled: boolean;
  models: { slug: string; name: string }[];
}

export interface TicketRunTargetsSnapshot {
  creator?: { name: string; runMode: TicketRunExecutionMode } | null;
  sessions?: { id: string; label: string }[];
  roles: TicketRunRoleTarget[];
  rooms: TicketRunRoomTarget[];
  t3Connected: boolean;
  t3CanOperate: boolean;
  t3Message: string | null;
  t3Projects: TicketRunProjectTarget[];
  t3Providers: TicketRunProviderTarget[];
  t3Threads: TicketRunThreadTarget[];
}

export interface ParsedAgentTag {
  raw: string;
  targetKind: TicketRunTargetKind;
  targetId?: string;
  executionMode?: TicketRunExecutionMode;
  label: string;
}

/**
 * Detects an explicit `@agent` tag typed in a ticket title or spec
 * (e.g. `@coach`, `@tutor`, `@editor`, `@new`, `@subagent`, `@sub-agent`, `@room:arch`).
 */
export function parseAgentTagFromText(text: string): ParsedAgentTag | null {
  if (!text) return null;
  const match = text.match(/(?:^|\s)(@(coach|tutor|tuteur|editor|skills-editor|new|agent|subagent|sub-agent|room:[^\s,;]+))(?=\s|$|[,;.!?])/i);
  if (!match) return null;
  const raw = match[1]!;
  const token = match[2]!.toLowerCase();
  if (token === 'coach') return { raw, targetKind: 'role', targetId: 'coach', label: 'Coach' };
  if (token === 'tutor' || token === 'tuteur') return { raw, targetKind: 'role', targetId: 'tutor', label: 'Tutor' };
  if (token === 'editor' || token === 'skills-editor') return { raw, targetKind: 'role', targetId: 'editor', label: 'Skills editor' };
  if (token === 'subagent' || token === 'sub-agent') {
    return { raw, targetKind: 't3-new', executionMode: 'subagent', label: 'New sub-agent' };
  }
  if (token === 'new' || token === 'agent') {
    return { raw, targetKind: 't3-new', executionMode: 'direct', label: 'New agent' };
  }
  if (token.startsWith('room:')) {
    const roomNeedle = token.slice('room:'.length).trim();
    if (roomNeedle) return { raw, targetKind: 'room', targetId: roomNeedle, label: `Room ${roomNeedle}` };
  }
  return null;
}

/** Structured starter spec template when a user wants to clarify a thin ticket before launching an agent. */
export function specTemplate(locale: 'fr' | 'en' = 'en'): string {
  if (locale === 'fr') {
    return [
      '## Objectif',
      '- ',
      '',
      '## Contexte / fichiers',
      '- ',
      '',
      '## Critères de fin (Done when)',
      '- ',
    ].join('\n');
  }
  return [
    '## Goal',
    '- ',
    '',
    '## Context / files',
    '- ',
    '',
    '## Done when',
    '- ',
  ].join('\n');
}

export interface TicketSpecPromptInput {
  ticketId: string;
  title: string;
  body: string;
  boardUrl: string;
  projectName?: string | null;
  status?: string | null;
  due?: string | null;
  githubUrl?: string | null;
  executionMode: TicketRunExecutionMode;
}

/**
 * Builds a crisp, unambiguous execution brief for any agent running a ticket.
 */
export function buildClearTicketSpecPrompt(input: TicketSpecPromptInput): string {
  const meta: string[] = [
    `- Ticket: \`${input.ticketId}\``,
    `- Board URL: ${input.boardUrl}`,
  ];
  if (input.projectName) meta.push(`- Project: ${input.projectName}`);
  if (input.status) meta.push(`- Current status: ${input.status}`);
  if (input.due) meta.push(`- Due date: ${input.due}`);
  if (input.githubUrl) meta.push(`- GitHub: ${input.githubUrl}`);

  const cleanBody = input.body.trim();
  const modeInstruction =
    input.executionMode === 'subagent'
      ? [
          '### Execution mode: Dedicated Sub-Agent',
          'Spawn a focused sub-agent from this conversation for this ticket. Include its ticket ID and the optional message. Post the child conversation link here and on the ticket, review its result against the acceptance criteria, and report the evidence here.',
        ].join('\n')
      : [
          '### Execution mode: Direct Run',
          'Start working on this ticket immediately following the spec above. Verify your changes locally against the real target and report concrete proof when finished.',
        ].join('\n');

  return [
    `# Ticket to execute: ${input.title.trim()}`,
    '',
    ...meta,
    '',
    '## Specification',
    cleanBody || '(No extra body provided — use the title and inspect the repository/board context carefully before changing code; ask a concise question if a key decision is missing.)',
    '',
    modeInstruction,
  ].join('\n');
}
