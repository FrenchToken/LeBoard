/*
 * #526: a safe linkifier for a plan's NOW note. Only `http:` and `https:` addresses become links, shown as their host name; every
 * other character stays text, and nothing is ever inserted as HTML (the caller renders each part as a React text node or an anchor).
 */
export type NotePart = { text: string } | { url: string; host: string };

const ADDRESS = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING = /[.,;:!?'"»”’]+$/;

/** An address cut at the characters that end a sentence or close a bracket the address did not open. */
function trimAddress(raw: string): string {
  let url = raw;
  for (;;) {
    const before = url;
    url = url.replace(TRAILING, '');
    for (const [close, open] of [[')', '('], [']', '['], ['}', '{']] as const) {
      while (url.endsWith(close) && (url.match(new RegExp(`\\${close}`, 'g'))?.length ?? 0) > (url.match(new RegExp(`\\${open}`, 'g'))?.length ?? 0)) url = url.slice(0, -1);
    }
    if (url === before) return url;
  }
}

export function noteParts(text: string): NotePart[] {
  const parts: NotePart[] = [];
  let last = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const start = match.index ?? 0;
    const address = trimAddress(match[0]);
    let host: string | null = null;
    try {
      const url = new URL(address);
      if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname) host = url.hostname.replace(/^www\./i, '');
    } catch { host = null; }
    if (!host) continue;
    if (start > last) parts.push({ text: text.slice(last, start) });
    parts.push({ url: address, host });
    last = start + address.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts.length ? parts : [{ text }];
}
