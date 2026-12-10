import { Lexer } from 'marked';
import type { DocumentBlock } from './native-documents';

/*
 * #608: the words he wrote in a native document, so the Board can show him when an agent's revision drops them.
 *
 * A passage is one top-level Markdown block (a paragraph, a list, a table) of a text block. When he saves, every
 * passage of his version that the version he started from did not have is his. A later agent revision that no longer
 * holds the passage (compared with spaces folded) has removed his words; « Restore » puts the passage back where it was:
 * after the passage it followed, in its text block, else at the end of its section, else at the end of the document.
 */

/** #615: the largest body of his text save: the document's own limit (8 MB, as an agent's publish). */
export const OWNER_TEXT_BODY_MAX = 8 * 1024 * 1024;
/** The longest text between two headings (the document schema's limit for one text block). */
export const TEXT_BLOCK_MAX_CHARS = 200_000;

export interface OwnerWords {
  id: string;
  /** The passage as he wrote it (Markdown). */
  text: string;
  /** The text block it was in, the passage it followed there (null: first), and its section's heading. */
  blockId: string;
  after: string | null;
  section: string | null;
  at: string;
  /** Set when an agent's revision no longer holds the passage. */
  removed?: { revision: string; by: { provider: 'claude' | 'codex' | 'gemini'; sessionId: string } | null; at: string };
}

export type PlacedPassage = Pick<OwnerWords, 'text' | 'blockId' | 'after' | 'section'>;

const fold = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The top-level Markdown blocks of a text, in order, without their trailing blank lines. */
export function passagesOf(markdown: string): string[] {
  let tokens;
  try { tokens = new Lexer({ gfm: true, breaks: false }).lex(markdown.replace(/\r\n?/g, '\n')); } catch { return markdown.trim() ? [markdown.trim()] : []; }
  return tokens.filter(token => token.type !== 'space').map(token => token.raw.replace(/\n+$/, '')).filter(raw => raw.trim());
}

/** Every passage of the document's text blocks, with where it sits. */
export function placedPassages(blocks: readonly DocumentBlock[]): PlacedPassage[] {
  const out: PlacedPassage[] = [];
  let section: string | null = null;
  for (const block of blocks) {
    if (block.type === 'heading') { section = block.id; continue; }
    if (block.type !== 'text') continue;
    let after: string | null = null;
    for (const text of passagesOf(block.markdown)) { out.push({ text, blockId: block.id, after, section }); after = text; }
  }
  return out;
}

/** The passages of `after` that `before` did not hold: the words he wrote in this save. */
export function newPassages(before: readonly DocumentBlock[], after: readonly DocumentBlock[]): PlacedPassage[] {
  const had = new Set(placedPassages(before).map(passage => fold(passage.text)));
  const seen = new Set<string>();
  return placedPassages(after).filter(passage => {
    const key = fold(passage.text);
    if (!key || had.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The document's text as one folded string: headings and text blocks. */
export function documentText(blocks: readonly DocumentBlock[]): string {
  return fold(blocks.flatMap(block => (block.type === 'text' ? [block.markdown] : block.type === 'heading' ? [block.text] : [])).join('\n\n'));
}

/** The document still holds the passage, with spaces folded. */
export function holds(blocks: readonly DocumentBlock[] | string, text: string): boolean {
  const all = typeof blocks === 'string' ? blocks : documentText(blocks);
  const wanted = fold(text);
  return wanted.length > 0 && all.includes(wanted);
}

/**
 * The blocks with the passage put back: after the passage it followed in its block, else first in its block when it
 * was first; when the block is gone, as a new text block at the end of its section's own text, else at the end.
 */
export function restorePassage(blocks: readonly DocumentBlock[], words: PlacedPassage, newId: string): DocumentBlock[] {
  const at = blocks.findIndex(block => block.type === 'text' && block.id === words.blockId);
  if (at >= 0) {
    const block = blocks[at] as Extract<DocumentBlock, { type: 'text' }>;
    const parts = passagesOf(block.markdown);
    const previous = words.after === null ? -1 : parts.findIndex(part => fold(part) === fold(words.after!));
    const index = words.after === null ? 0 : previous >= 0 ? previous + 1 : parts.length;
    parts.splice(index, 0, words.text);
    return blocks.map((item, i) => (i === at ? { ...block, markdown: parts.join('\n\n') } : item));
  }
  const fresh = { type: 'text', id: newId, markdown: words.text } as DocumentBlock;
  const heading = words.section ? blocks.findIndex(block => block.type === 'heading' && block.id === words.section) : -1;
  if (heading < 0) return [...blocks, fresh];
  let end = heading + 1;
  while (end < blocks.length && blocks[end].type !== 'heading') end++;
  return [...blocks.slice(0, end), fresh, ...blocks.slice(end)];
}

/** A block id not used in the document. */
export function freshBlockId(blocks: readonly Pick<DocumentBlock, 'id'>[], stem = 'text'): string {
  const ids = new Set(blocks.map(block => block.id));
  for (;;) {
    const id = `${stem}-${Math.random().toString(36).slice(2, 8)}`;
    if (!ids.has(id) && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) return id;
  }
}

/** The blocks he cannot type into: figures, questions, media, side notes, and text behind feedback. */
export function isIsland(block: DocumentBlock): boolean {
  if (block.type === 'heading') return false;
  if (block.type === 'text') return (block as { requiresFeedbackFor?: unknown }).requiresFeedbackFor !== undefined;
  return true;
}
