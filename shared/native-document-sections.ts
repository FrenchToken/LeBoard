import type { DocumentBlock } from './native-documents';

/*
 * Sections of a native document, for the board_document tool (#314) and the reader.
 * A section starts at a heading block and ends before the next heading of the same or a higher level.
 * Its "own text" is the run of blocks between the heading and the next heading of any level.
 */

/** Who last changed a section, and when. `by` is the agent's Board id (`provider:nativeId`); `owner` is a change made on the Board. */
export interface SectionEdit { by: { provider: 'claude' | 'codex' | 'gemini'; sessionId: string } | null; owner: boolean; at: string;
  /** #566: he kept this section on Learn without changing its text. Any later edit by an agent clears it. */
  validatedBy?: 'owner' }

type Block = Pick<DocumentBlock, 'type' | 'id'> & { level?: number; requiresFeedbackFor?: unknown };

const levelOf = (block: Block) => (block.type === 'heading' ? (block.level === 3 ? 3 : 2) : null);

/** The whole section a heading opens: [start, end). Null when no heading has this id. */
export function sectionRange(blocks: readonly Block[], headingId: string): { start: number; end: number; level: 2 | 3 } | null {
  const start = blocks.findIndex(block => block.type === 'heading' && block.id === headingId);
  if (start < 0) return null;
  const level = levelOf(blocks[start]) as 2 | 3;
  let end = start + 1;
  while (end < blocks.length && !(blocks[end].type === 'heading' && (levelOf(blocks[end]) ?? 9) <= level)) end++;
  return { start, end, level };
}

/** The heading's own blocks, up to the next heading of any level: [start, end), heading excluded. */
export function ownRun(blocks: readonly Block[], headingId: string): { start: number; end: number } | null {
  const at = blocks.findIndex(block => block.type === 'heading' && block.id === headingId);
  if (at < 0) return null;
  let end = at + 1;
  while (end < blocks.length && blocks[end].type !== 'heading') end++;
  return { start: at + 1, end };
}

/** A text section: its own blocks are plain text, none hidden behind feedback. The owner can edit it on the Board. */
export function isTextSection(blocks: readonly Block[], headingId: string): boolean {
  const run = ownRun(blocks, headingId);
  return run !== null && blocks.slice(run.start, run.end).every(block => block.type === 'text' && block.requiresFeedbackFor === undefined);
}

/** The level-2 sections with a fingerprint of their content: a changed fingerprint is a changed section. */
export function sectionPrints(blocks: readonly DocumentBlock[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const block of blocks) {
    if (block.type !== 'heading' || block.level === 3) continue;
    const range = sectionRange(blocks, block.id)!;
    out.set(block.id, JSON.stringify(blocks.slice(range.start, range.end)));
  }
  return out;
}
