import { NOTE_CONTEXT, foldPieces, foldText, resolveQuote, type NoteSelector, type PageNote } from './page-notes';

/*
 * Raw sources (#157). The Tutor saves each source he gave with ingest.py in the learning repository
 * (`knowledge/sources/<id>/`): meta.json, one file per version (`versions/<sha256>.<ext>`, local only, never in git),
 * claims.json (quoted claims and dated notes) and annotations.json (his highlights the Tutor entered for him). The Board
 * reads them, never writes them; a new source goes through ingest.py. They are the bottom layer of the wiki: a concept
 * page cites a passage with `/sources/<id>#q=<exact>[&p=<prefix>]` or `#claim=<claimId>`, and the reader opens there.
 *
 * Text: the reader shows the version's text as blocks (headings, paragraphs, list items, quotes, code). The DOM text of
 * those blocks, folded like every note anchor (shared/page-notes.ts), is what anchors resolve against. Quotes written
 * on the raw file (claims, annotations, citation links) are normalized the same way first: line markers (`# `, `- `,
 * `> `) and inline marks (`**`, links) removed, whitespace folded.
 */

export const AUTHORITIES = ['primary', 'official', 'press', 'blog', 'social'] as const;
export type SourceAuthority = typeof AUTHORITIES[number];
/** The weight word shown in the reader's header: heavier first. */
export const AUTHORITY_WORD: Record<SourceAuthority, string> = { primary: 'Primary research', official: 'Official docs', press: 'Press', blog: 'Blog', social: 'Social' };
/** ingest.py's kinds. */
export const SOURCE_KINDS = ['video', 'post', 'gist', 'paper', 'page', 'note'] as const;
export type SourceKind = typeof SOURCE_KINDS[number];
export const SOURCE_ID = /^[a-z0-9][a-z0-9-]{0,159}$/;

export interface SourceSummary {
  id: string;
  title: string;
  author: string | null;
  kind: string;
  /** The original address (the resolved one when ingest.py followed a short link). */
  url: string | null;
  /** When the source was published (`published`, else ingest's `date`). */
  published: string | null;
  /** When it was captured (`added`). */
  captured: string | null;
  authority: SourceAuthority | null;
  use: string | null;
  versions: number;
  current: string | null;
  claims: number;
  /** His highlights and comments on it, imported ones included. */
  notes: number;
  /** Artifacts pages and documents that link one of its passages. */
  citedBy: number;
  /** Topics of the Tutor's page for it and of the pages that cite it. None: it waits in "To file". */
  topics: string[];
  /** Its title, author or address matches the private-word rule. Masked until he reveals private text; never for an observer. */
  private: boolean;
}

export interface SourceVersion { sha256: string; added: string | null; supersedes: string | null; current: boolean }

export interface SourceInline { text: string; strong?: boolean; code?: boolean; href?: string }
export interface SourceBlock { kind: 'heading' | 'paragraph' | 'item' | 'quote' | 'code'; level?: number; parts: SourceInline[] }

export interface SourceClaim {
  claimId: string;
  quote: string;
  /** The quote as an anchor on the reader's text. */
  selector: NoteSelector;
  locator: string | null;
  kind: string | null;
  speaker: string | null;
  statedAt: string | null;
  /** Written on this version: false when the claim quotes an earlier one. */
  current: boolean;
  /** Its passage is in the version shown. */
  found: boolean;
}

/** A dated remark of the Tutor in claims.json, on this source or connecting it with others. Not a claim. */
export interface SourceRemark {
  noteId: string;
  kind: string;
  text: string;
  status: string;
  at: string | null;
  /** The source whose claims.json holds it. */
  from: string;
  /** The other sources it connects, with their titles. */
  sources: { id: string; title: string | null }[];
  claimIds: string[];
  /**
   * It touches a private source (by its title, author or address; for an observer, also by its text) or its own words
   * match the private-word rule. An observer never receives it; the reader masks it until he reveals private text.
   */
  private?: boolean;
}

export interface SourceCitation { store: 'page' | 'artifact'; id: string; title: string; url: string; passages: number; topics: string[] }

/** Two sources his comment connects. `out`: a note on this source links the other; `in`: a note on the other links this one. */
/** `private`: as on a remark, for either end of the connection and its words. */
export interface SourceConnection { direction: 'out' | 'in'; sourceId: string; title: string | null; why: string | null; noteId: string; excerpt: string; private?: boolean }

export interface SourceDetail {
  source: SourceSummary;
  versions: SourceVersion[];
  /** The version's file type; null when the version file is missing on this Mac. */
  format: 'markdown' | 'html' | 'text' | 'pdf' | null;
  blocks: SourceBlock[] | null;
  /** Private text hidden from an observer: no title, no text, no claims. */
  masked: boolean;
  claims: SourceClaim[];
  remarks: SourceRemark[];
  citedBy: SourceCitation[];
  connections: SourceConnection[];
  /** Root notes and whether their passage is in the version shown. */
  anchors: Record<string, 'here' | 'changed' | 'page'>;
  /** The Tutor's Artifacts page for this source, when registered. */
  tutorPage: { id: string; url: string } | null;
}

export interface SourcesSnapshot { sources: SourceSummary[]; root: string | null; problems: string[] }

export interface SourceCaptureReceipt { id: string; title: string; existing: boolean; added: string[]; tutorEvent: string | null }

/* ───────────── Text ───────────── */

const FENCE = /^\s*```/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;

/** `**strong**`, `__strong__`, `` `code` ``, images dropped, `[text](https://…)` kept as a link. Everything else is text. */
export function inlineParts(text: string): SourceInline[] {
  const parts: SourceInline[] = [];
  const pattern = /!\[[^\]]*\]\([^)\s]*\)|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|\*\*(.+?)\*\*|__(.+?)__|`([^`]+)`/g;
  let at = 0;
  const plain = (value: string) => { if (value) parts.push({ text: value }); };
  for (const match of text.matchAll(pattern)) {
    plain(text.slice(at, match.index));
    at = match.index + match[0].length;
    if (match[1] !== undefined) parts.push({ text: match[1], href: match[2] });
    else if (match[3] !== undefined || match[4] !== undefined) parts.push({ text: match[3] ?? match[4], strong: true });
    else if (match[5] !== undefined) parts.push({ text: match[5], code: true });
  }
  plain(text.slice(at));
  return parts.length ? parts : [{ text: '' }];
}

/** A Markdown or plain text version as reading blocks. Code keeps its lines; prose keeps its words. */
export function sourceBlocks(raw: string): SourceBlock[] {
  const blocks: SourceBlock[] = [];
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  let paragraph: string[] = [], quote: string[] = [], code: string[] | null = null, item: SourceBlock | null = null, itemText = '';
  const flushItem = () => { if (item) { item.parts = inlineParts(itemText.trim()); blocks.push(item); item = null; itemText = ''; } };
  const flush = () => {
    flushItem();
    if (paragraph.length) { blocks.push({ kind: 'paragraph', parts: inlineParts(paragraph.join('\n').trim()) }); paragraph = []; }
    if (quote.length) { blocks.push({ kind: 'quote', parts: inlineParts(quote.join('\n').trim()) }); quote = []; }
  };
  for (const line of lines) {
    if (code) {
      if (FENCE.test(line)) { blocks.push({ kind: 'code', parts: [{ text: code.join('\n') }] }); code = null; }
      else code.push(line);
      continue;
    }
    if (FENCE.test(line)) { flush(); code = []; continue; }
    if (!line.trim()) { flush(); continue; }
    const heading = HEADING.exec(line);
    if (heading) { flush(); blocks.push({ kind: 'heading', level: heading[1].length, parts: inlineParts(heading[2].replace(/\s#+\s*$/, '').trim()) }); continue; }
    const listed = ITEM.exec(line);
    if (listed) { flush(); item = { kind: 'item', parts: [] }; itemText = listed[1]; continue; }
    if (item && /^\s+\S/.test(line)) { itemText += `\n${line.trim()}`; continue; }
    const quoted = QUOTE.exec(line);
    if (quoted) { flushItem(); if (paragraph.length) { blocks.push({ kind: 'paragraph', parts: inlineParts(paragraph.join('\n').trim()) }); paragraph = []; } quote.push(quoted[1]); continue; }
    flushItem();
    if (quote.length) { blocks.push({ kind: 'quote', parts: inlineParts(quote.join('\n').trim()) }); quote = []; }
    paragraph.push(line);
  }
  if (code) blocks.push({ kind: 'code', parts: [{ text: (code as string[]).join('\n') }] });
  flush();
  return blocks.filter(block => block.parts.some(part => part.text.trim()));
}

/** The folded text the reader's DOM gives for these blocks: one space between blocks, whitespace runs folded. */
export function blocksText(blocks: SourceBlock[]): string {
  return foldPieces(blocks.flatMap((block, index) => block.parts.map(part => ({ text: part.text, block: index })))).text;
}

/** A piece of the raw file as it reads in the reader: line markers and inline marks removed. Not folded. */
function readable(raw: string): string {
  return raw.replace(/\r\n?/g, '\n')
    .replace(/^\s*```.*$/gm, ' ')
    .replace(/^(#{1,6})\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/!\[[^\]]*\]\([^)\s]*\)/g, '')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*|__/g, '');
}

/** A quote written on the raw file (a claim, an annotation, a citation link), as an exact on the reader's text. */
export const normalizeQuote = (raw: string) => foldText(readable(raw));

/** Context before or after a quote: folded but not trimmed, so it still touches the quote; at most NOTE_CONTEXT characters. */
export function normalizeContext(raw: string | null | undefined, side: 'prefix' | 'suffix'): string | undefined {
  if (!raw) return undefined;
  const folded = readable(raw).replace(/\s+/g, ' ');
  const value = side === 'prefix' ? folded.slice(-NOTE_CONTEXT) : folded.slice(0, NOTE_CONTEXT);
  return value || undefined;
}

export function normalizeSelector(raw: { exact: string; prefix?: string | null; suffix?: string | null }): NoteSelector {
  const selector: NoteSelector = { exact: normalizeQuote(raw.exact) };
  const prefix = normalizeContext(raw.prefix, 'prefix'), suffix = normalizeContext(raw.suffix, 'suffix');
  if (prefix) selector.prefix = prefix;
  if (suffix) selector.suffix = suffix;
  return selector;
}

/** Where each root note's passage is in this text. A note on the whole source has no passage. */
export function anchorStates(text: string, notes: PageNote[]): Record<string, 'here' | 'changed' | 'page'> {
  const states: Record<string, 'here' | 'changed' | 'page'> = {};
  for (const note of notes) {
    if (note.replyTo) continue;
    const selector = note.anchor?.selector;
    states[note.id] = !selector ? 'page' : resolveQuote(text, selector) ? 'here' : 'changed';
  }
  return states;
}

/* ───────────── Citation links ───────────── */

export interface SourceTarget { q?: string; p?: string; claim?: string; note?: string }

/** `/sources/<id>#q=<exact>&p=<prefix>`, `/sources/<id>#claim=<claimId>`. */
export function sourcePath(id: string, target: SourceTarget = {}): string {
  const hash = new URLSearchParams();
  if (target.claim) hash.set('claim', target.claim);
  else if (target.q) { hash.set('q', target.q); if (target.p) hash.set('p', target.p); }
  const fragment = target.note ? `note-${target.note}` : hash.toString().replace(/\+/g, '%20');
  return `/sources/${encodeURIComponent(id)}${fragment ? `#${fragment}` : ''}`;
}

/**
 * The passage a citation link asks for. `+` is a space (form encoding, Python's urlencode); a literal plus is always
 * `%2B`, from encodeURIComponent and from Python's quote alike.
 */
export function sourceTarget(hash: string): SourceTarget {
  const raw = hash.replace(/^#/, '');
  if (!raw) return {};
  const note = /^note-([0-9a-f-]{36})$/.exec(raw);
  if (note) return { note: note[1] };
  const target: SourceTarget = {};
  for (const pair of raw.split('&')) {
    const at = pair.indexOf('='), key = at < 0 ? pair : pair.slice(0, at);
    let value = at < 0 ? '' : pair.slice(at + 1).replace(/\+/g, ' ');
    try { value = decodeURIComponent(value); } catch { /* A broken escape stays as written. */ }
    if (key === 'q' || key === 'p' || key === 'claim') target[key] = value;
  }
  return target;
}

/** Every source a text links: `/sources/<id>` with or without the Board's origin, each with how many times. */
export function sourceLinksIn(text: string): Map<string, number> {
  const found = new Map<string, number>();
  for (const match of text.matchAll(/(?:^|[^\w/.-])(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)?\/sources\/([a-z0-9][a-z0-9-]{0,159})(?![a-z0-9-])/g)) {
    found.set(match[1], (found.get(match[1]) ?? 0) + 1);
  }
  return found;
}
