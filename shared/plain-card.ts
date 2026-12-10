/**
 * #610: what a card the Board writes itself may never contain. Each finding names its kind; an empty list is plain.
 * Used by the code that writes such cards (to leave out an agent's free text that is not plain) and by their tests.
 */
export type RawDataKind = 'file-path' | 'line-number' | 'utc-time' | 'raw-json' | 'third-person';

const RULES: [RawDataKind, RegExp][] = [
  ['file-path', /(?:^|[\s`'"(«])(?:~|\.{1,2})?\/?(?:[\w.-]+\/)*[\w-]+\.(?:ts|tsx|js|mjs|cjs|json|jsonl|md|py|sh|ya?ml|toml|sqlite|db|log|html|css)\b/i],
  ['file-path', /(?:^|\s)(?:~|\/Users|\/home|\/tmp|\.\.?)\/[\w.-]+/],
  ['line-number', /\b[\w-]+\.\w{1,5}:\d+\b|\b(?:line|ligne)\s+\d+\b/i],
  ['utc-time', /\bUTC\b|\bGMT\b|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}|\b\d{2}:\d{2}(?::\d{2})?Z\b/],
  ['raw-json', /[{[]\s*"[\w$-]+"\s*:/],
  ['third-person', /\bOwner\b/],
];

/** The raw data found in one text. */
export function rawDataIn(text: string): RawDataKind[] {
  // Product names spelled like files (Node.js, Next.js, D3.js) are words, not paths: a capital, then lowercase or digits, no folder.
  const words = text.replace(/(^|[^\w/.~-])[A-Z][a-z0-9]*\.js\b/g, '$1');
  return [...new Set(RULES.filter(([kind, re]) => re.test(kind === 'file-path' ? words : text)).map(([kind]) => kind))];
}

/** Every string of a card document, its code blocks included (a `json` code block is raw JSON by itself). */
export function rawDataInCard(document: unknown): RawDataKind[] {
  const found = new Set<RawDataKind>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') { for (const k of rawDataIn(v)) found.add(k); return; }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (o.type === 'code') found.add('raw-json');
      // Ids and schema names are not shown to him.
      for (const [key, value] of Object.entries(o)) if (!['id', 'schema', 'format', 'purpose', 'subject', 'activityContext', 'importance', 'learning', 'lang'].includes(key)) walk(value);
    }
  };
  walk(document);
  return [...found];
}
