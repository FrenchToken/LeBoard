import { NOTE_CONTEXT, NOTE_EXACT_MAX } from '../../shared/page-notes';
import { indexText, selectorOf } from './textAnchor';
import type { textareaSelection } from './textareaSelection';

/** Map the rendered prose back to the unchanged note, including hidden checklist markers and blank lines. */
export function noteReadingSelection(root: HTMLElement, host: HTMLElement, text: string, range: Range): ReturnType<typeof textareaSelection> {
  const selected = selectorOf(root, range);
  if (selected?.start === undefined || selected.end === undefined) return null;
  const index = indexText(root);
  const offset = (at: number) => {
    const node = index.nodes[index.node[at]];
    const span = node?.parentElement?.closest<HTMLElement>('[data-note-offset]');
    if (!span || !root.contains(span)) return NaN;
    return Number(span.dataset.noteOffset) + index.off[at];
  };
  const start = offset(selected.start), end = offset(selected.end - 1) + 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const fold = (value: string) => value.replace(/\s+/g, ' ');
  const exact = fold(text.slice(start, end));
  if (!exact || exact.length > NOTE_EXACT_MAX) return null;
  const box = range.getBoundingClientRect(), frame = host.getBoundingClientRect();
  return {
    selector: { exact, prefix: fold(text.slice(Math.max(0, start - 2 * NOTE_CONTEXT), start)).slice(-NOTE_CONTEXT),
      suffix: fold(text.slice(end, end + 2 * NOTE_CONTEXT)).slice(0, NOTE_CONTEXT) },
    rect: { top: box.top - frame.top + host.scrollTop, bottom: box.bottom - frame.top + host.scrollTop,
      left: Math.max(0, Math.min(box.left - frame.left, frame.width - 140)), right: box.right - frame.left },
  };
}
