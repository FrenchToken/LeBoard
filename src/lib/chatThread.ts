/* Pure helpers of the shared chat thread (#220); `components/chat/Thread.tsx` renders with them. */

export type ToolState = 'ok' | 'failed' | 'running';

/** A native status string to one of three states. A failure anywhere wins; work without an end is running. */
export function toolStateOf(statuses: readonly (string | null | undefined)[], running = false): ToolState {
  if (statuses.some(status => status && /(fail|error|cancel|abort|kill|denied|reject|timed? ?out)/i.test(status))) return 'failed';
  if (running || statuses.some(status => status && /(running|in.?progress|pending|started|queued)/i.test(status))) return 'running';
  return 'ok';
}

/** "..." to "…" in labels and placeholders; the text an agent wrote is never rewritten. */
export const ellipsis = (text: string) => text.replace(/\.\.\.(?=\s|$)/g, '…');
