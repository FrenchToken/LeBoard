export interface RawTileMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string | null;
}

export interface CleanTileMessage {
  id: string;
  role: 'user' | 'assistant';
  kind: 'message' | 'compact' | 'alert';
  text: string;
  createdAt: string | null;
  repeat: number;
}

const COMPACT_RE = /^\s*(?:\/compact\b|compact\b.*keep what the next turn needs)/i;
const ALERT_RE = /(?:payment is past due|can't use your claude subscription|api key instead|a board job is broken|rate limit|authentication failed)/i;

function normalizeLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Cleans and deduplicates recent tile messages so main-agent cards highlight human-meaningful
 * conversation instead of raw `/compact` boilerplate or repeated identical alerts.
 */
export function prepareTileMessages(messages: readonly RawTileMessage[], fr: boolean, limit = 3): CleanTileMessage[] {
  const cleaned: CleanTileMessage[] = [];
  for (const item of messages) {
    const normalized = normalizeLine(item.text);
    if (!normalized) continue;
    const isCompact = COMPACT_RE.test(normalized);
    const kind: CleanTileMessage['kind'] = isCompact ? 'compact' : ALERT_RE.test(normalized) ? 'alert' : 'message';
    const text = isCompact ? (fr ? 'Contexte compacté' : 'Context compacted') : normalized;
    const prev = cleaned[cleaned.length - 1];
    if (prev && prev.role === item.role && prev.kind === kind && prev.text === text) {
      prev.repeat += 1;
      continue;
    }
    cleaned.push({
      id: item.id,
      role: item.role,
      kind,
      text,
      createdAt: item.createdAt,
      repeat: 1,
    });
    if (cleaned.length >= limit) break;
  }
  return cleaned;
}
