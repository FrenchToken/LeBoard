/*
 * Adapted from T3 Code, apps/web/src/components/chat/markdownStreamBlocks.ts (github.com/pingdotgg/t3code).
 * Copyright (c) 2026 T3 Tools Inc. Released under the MIT License; the full notice is in docs/licenses/t3code.txt.
 * Changes: the rules follow this Board's own Markdown parser (src/components/Markdown.tsx), not remark: its fences close
 * on a line that starts with the opening marker, it has no setext headings, no heading ids, no footnotes and no HTML.
 */

// What the Board's parser lets span a blank line. After a blank line these continue the previous block: a list item,
// or indented content of one.
const CONTINUATION = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;
// The same opening as `FENCE` in Markdown.tsx.
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/**
 * #471: cuts clean Markdown (comments removed, line ends and tabs normalised, as `Markdown` does before parsing) at the
 * blank lines that close every open block. Each piece renders exactly as it does inside the whole text, so a streamed
 * reply re-renders only its last piece: the pieces before it keep the same text.
 * Returns the text whole when it cannot cut safely.
 */
export function splitMarkdownBlocks(text: string): string[] {
  if (!text || text.includes('\r') || text.includes('<!--')) return [text];
  const blocks: string[] = [];
  let blockStart = 0, lineStart = 0;
  let fence: string | null = null;
  let afterBlank = false;
  for (const line of text.split('\n')) {
    if (fence !== null) {
      // Markdown.tsx closes a fence on the first line that starts with its marker.
      if (line.trim().startsWith(fence)) fence = null;
    } else if (!line.trim()) {
      afterBlank = true;
    } else {
      if (afterBlank && lineStart > blockStart && !CONTINUATION.test(line)) {
        blocks.push(text.slice(blockStart, lineStart));
        blockStart = lineStart;
      }
      afterBlank = false;
      fence = FENCE.exec(line)?.[1] ?? null;
    }
    lineStart += line.length + 1;
  }
  blocks.push(text.slice(blockStart));
  return blocks;
}
