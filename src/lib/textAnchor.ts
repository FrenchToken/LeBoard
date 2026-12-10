import { NOTE_CONTEXT, NOTE_EXACT_MAX, foldPieces, resolveQuote, type FoldedText, type NoteSelector } from '../../shared/page-notes';

/*
 * Text-quote anchors on a Library document, read in the Board itself (not in a frame). The same folded text and the
 * same resolution as the script on Artifacts pages (server/page-notes-script.ts, PAGE_NOTES_CORE), so a note's
 * passage means the same thing on both: whitespace folded, one space at a block boundary, exact text with its prefix
 * and suffix first, then the offsets. Highlights are painted with the CSS Custom Highlight API: React's text nodes
 * are never wrapped or changed.
 */

export type { FoldedText } from '../../shared/page-notes';
export { foldPieces, resolveQuote };

const BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BODY|BR|CAPTION|DD|DETAILS|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEAD|HEADER|HR|HTML|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|TABLE|TBODY|TD|TFOOT|TH|THEAD|TITLE|TR|UL)$/;

/**
 * What is not prose: media, figures, questions and their answer boxes, the Board's own labels in the text, controls,
 * and the hidden MathML copy of a formula. A note never sits there, and its text is not in the folded text.
 */
export const NOTE_SKIP = [
  'script', 'style', 'noscript', 'template', 'iframe', 'svg', 'figure', 'button', 'textarea', 'input', 'select', '.nmedia', '.nscenes', '.ndoc-block--question',
  '.nlocked', '.ndoc-added', '.ndoc-worked', '.anote', '.katex-mathml', '[data-note-skip]', '[contenteditable="true"]:not(.ndoc-flow__text)',
].join(', ');

export interface TextIndex extends FoldedText { nodes: Text[] }

const skipped = (node: Node, root: Element) => {
  const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
  const hit = element?.closest(NOTE_SKIP);
  return Boolean(hit && root.contains(hit));
};

/** The folded prose under `root`, with each character's text node and offset. */
export function indexText(root: Element): TextIndex {
  const pieces: { text: string; block: unknown }[] = [], nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: node => (skipped(node, root) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    let block: Element | null = null;
    for (let element = node.parentElement; element; element = element.parentElement) { if (BLOCK.test(element.tagName)) { block = element; break; } if (element === root) break; }
    pieces.push({ text: (node as Text).data, block: block ?? root });
    nodes.push(node as Text);
  }
  return { ...foldPieces(pieces), nodes };
}

/** A selection point on a text node of the index: the first one at or after it (start), or the last one before it (end). */
function textPoint(index: TextIndex, container: Node, offset: number, end: boolean): [number, number] | null {
  const at = index.nodes.indexOf(container as Text);
  if (container.nodeType === Node.TEXT_NODE && at >= 0) return [at, offset];
  const point = document.createRange();
  try { point.setStart(container, offset); } catch { return null; }
  let found: [number, number] | null = null;
  for (let k = 0; k < index.nodes.length; k += 1) {
    const node = index.nodes[k];
    // -1: the node is before the point; 1: after it.
    const where = point.comparePoint(node, end ? node.data.length : 0);
    if (!end && where >= 0) return [k, 0];
    if (end && where <= 0) found = [k, node.data.length];
  }
  return found;
}

function foldedAt(index: TextIndex, k: number, offset: number): number {
  for (let i = 0; i < index.node.length; i += 1) if (index.node[i] > k || (index.node[i] === k && index.off[i] >= offset)) return i;
  return index.text.length;
}

/** The selector of a selection inside `root`, or null when it is empty, outside, in a figure or a control, or too long. */
export function selectorOf(root: Element, range: Range): NoteSelector | null {
  if (range.collapsed || !root.contains(range.commonAncestorContainer)) return null;
  if (skipped(range.startContainer, root) || skipped(range.endContainer, root)) return null;
  const index = indexText(root);
  const a = textPoint(index, range.startContainer, range.startOffset, false), b = textPoint(index, range.endContainer, range.endOffset, true);
  if (!a || !b) return null;
  let s = foldedAt(index, a[0], a[1]), e = foldedAt(index, b[0], b[1]);
  while (s < e && index.text[s] === ' ') s += 1;
  while (e > s && index.text[e - 1] === ' ') e -= 1;
  if (e <= s || e - s > NOTE_EXACT_MAX) return null;
  return { exact: index.text.slice(s, e), prefix: index.text.slice(Math.max(0, s - NOTE_CONTEXT), s), suffix: index.text.slice(e, e + NOTE_CONTEXT), start: s, end: e };
}

/** The live range of a passage in `root`, or null when this version does not have it. */
export function rangeOf(index: TextIndex, selector: NoteSelector): Range | null {
  const at = resolveQuote(index.text, selector);
  if (!at) return null;
  const [s, e] = at;
  const first = index.nodes[index.node[s]], last = index.nodes[index.node[e - 1]];
  if (!first || !last) return null;
  const range = document.createRange();
  try {
    range.setStart(first, index.off[s]);
    range.setEnd(last, Math.min(last.data.length, index.off[e - 1] + 1));
  } catch { return null; }
  return range;
}
