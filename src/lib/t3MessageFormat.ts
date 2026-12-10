// Pure helpers for presenting T3 Code thread messages cleanly (Claude Code Desktop style).
// Turns raw T3 delegated-task notifications and harness XML wrappers into calm disclosures
// instead of giant user bubbles.

export type T3DelegatedStatus = 'completed' | 'failed' | 'running' | 'cancelled' | 'info';

export type ParsedT3UserMessage =
  | {
      kind: 'delegated-task';
      title: string;
      status: T3DelegatedStatus;
      summary: string;
      body: string;
    }
  | {
      kind: 'system-event';
      title: string;
      body: string;
    }
  | {
      kind: 'prompt';
      text: string;
    };

const DELEGATED_RE = /^Delegated task\s+(?:node:)?[^\s(]+(?:\s*\(([^)]+)\))?(?:\s*\[([^\]]+)\])?\.?\s*([\s\S]*)$/i;
const USER_REQUEST_RE = /<user_request>([\s\S]*?)<\/user_request>/i;
const T3_CONTEXT_BLOCK_RE = /<t3_context\b[^>]*>[\s\S]*?<\/t3_context>/gi;
const T3_INSTRUCTIONS_BLOCK_RE = /<t3_code_instructions\b[^>]*>[\s\S]*?<\/t3_code_instructions>/gi;
const RUNTIME_INFO_BLOCK_RE = /<runtime_info\b[^>]*>[\s\S]*?<\/runtime_info>/gi;
const PR_LINKING_BLOCK_RE = /<pull_request_linking\b[^>]*>[\s\S]*?<\/pull_request_linking>/gi;
const ATTACHED_IMAGE_LINE_RE = /^\[Attached image "[^"]+" is saved at:[^\]]+\]\s*$/gim;

function normalizeDelegatedStatus(raw?: string): T3DelegatedStatus {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'completed' || s === 'done' || s === 'succeeded' || s === 'ok') return 'completed';
  if (s === 'failed' || s === 'error' || s === 'errored') return 'failed';
  if (s === 'running' || s === 'working' || s === 'in_progress') return 'running';
  if (s === 'cancelled' || s === 'canceled' || s === 'interrupted') return 'cancelled';
  return 'info';
}

export function cleanHarnessUserText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const reqMatch = USER_REQUEST_RE.exec(trimmed);
  let text = reqMatch ? reqMatch[1]!.trim() : trimmed;
  text = text
    .replace(T3_INSTRUCTIONS_BLOCK_RE, '')
    .replace(T3_CONTEXT_BLOCK_RE, '')
    .replace(RUNTIME_INFO_BLOCK_RE, '')
    .replace(PR_LINKING_BLOCK_RE, '')
    .replace(ATTACHED_IMAGE_LINE_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text || trimmed;
}

export function parseT3UserMessage(raw: string): ParsedT3UserMessage {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: 'prompt', text: '' };

  const delegated = DELEGATED_RE.exec(trimmed);
  if (delegated) {
    const title = (delegated[1] ?? '').trim() || 'Sub-agent task';
    const status = normalizeDelegatedStatus(delegated[2]);
    const rest = (delegated[3] ?? '').trim();
    const firstSentence = rest.split(/\r?\n/)[0]?.trim() ?? '';
    const summary =
      firstSentence && !/^Use task_status with taskId/i.test(firstSentence)
        ? firstSentence.slice(0, 140)
        : '';
    return {
      kind: 'delegated-task',
      title,
      status,
      summary,
      body: rest || trimmed,
    };
  }

  if (/^<SYSTEM_MESSAGE>/i.test(trimmed) || /^The following is a <SYSTEM_MESSAGE>/i.test(trimmed)) {
    const body = trimmed
      .replace(/^The following is a <SYSTEM_MESSAGE>[\s\S]*?<SYSTEM_MESSAGE>/i, '')
      .replace(/<\/?SYSTEM_MESSAGE>/gi, '')
      .trim();
    const firstLine = body.split(/\r?\n/).find(Boolean)?.trim() ?? 'System update';
    return {
      kind: 'system-event',
      title: firstLine.slice(0, 120),
      body: body || trimmed,
    };
  }

  return { kind: 'prompt', text: cleanHarnessUserText(trimmed) };
}

export function shouldCollapsePrompt(text: string): boolean {
  if (text.length > 900) return true;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      lines++;
      if (lines > 14) return true;
    }
  }
  return false;
}
