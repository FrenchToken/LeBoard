import { NOTE_CONTEXT, NOTE_EXACT_MAX, type NoteSelector } from '../../shared/page-notes';
import type { FrameRect } from '../components/PageFrame';

/*
 * A selection in a plain textarea (the Notes editor), for the shared selection bar. A textarea has no text nodes: the
 * passage comes from its value, and its place from a hidden copy laid out like it, with a marker at each end.
 */

const MIRRORED = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'letterSpacing', 'lineHeight', 'textTransform',
  'textIndent', 'wordSpacing', 'wordBreak', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'] as const;
/** The bar holds one button: its left edge stays this far from the host's right edge. */
const BAR_ROOM = 140;
const fold = (text: string) => text.replace(/\s+/g, ' ');

/** The selected passage and its box in `host` (scroll included), or null when nothing, only spaces or too much is selected. */
export function textareaSelection(area: HTMLTextAreaElement, host: HTMLElement): { selector: NoteSelector; rect: FrameRect } | null {
  const value = area.value;
  let start = area.selectionStart, end = area.selectionEnd;
  while (start < end && /\s/.test(value[start])) start += 1;
  while (end > start && /\s/.test(value[end - 1])) end -= 1;
  const exact = fold(value.slice(start, end));
  if (!exact || exact.length > NOTE_EXACT_MAX) return null;
  const selector: NoteSelector = { exact, prefix: fold(value.slice(Math.max(0, start - 2 * NOTE_CONTEXT), start)).slice(-NOTE_CONTEXT),
    suffix: fold(value.slice(end, end + 2 * NOTE_CONTEXT)).slice(0, NOTE_CONTEXT) };
  const style = getComputedStyle(area);
  const mirror = document.createElement('div');
  for (const key of MIRRORED) mirror.style[key] = style[key];
  Object.assign(mirror.style, { position: 'absolute', top: '0', left: '-100000px', visibility: 'hidden', boxSizing: 'border-box',
    width: `${area.clientWidth}px`, border: '0', whiteSpace: 'pre-wrap', overflowWrap: 'break-word' });
  const first = document.createElement('span'), last = document.createElement('span');
  mirror.append(value.slice(0, start), first, value.slice(start, end), last, value.slice(end));
  document.body.append(mirror);
  const line = parseFloat(style.lineHeight) || 1.2 * parseFloat(style.fontSize), padTop = parseFloat(style.paddingTop) || 0;
  // A marker sits inside its line box: its line is the row its top falls in.
  const row = (mark: HTMLElement) => Math.max(0, Math.floor((mark.offsetTop - padTop + 1) / line));
  const firstRow = row(first), lastRow = row(last);
  const left = firstRow === lastRow ? first.offsetLeft : parseFloat(style.paddingLeft) || 0;
  mirror.remove();
  const box = area.getBoundingClientRect(), frame = host.getBoundingClientRect();
  // A passage scrolled out of the textarea keeps its bar on the textarea's visible edge.
  const visible = (y: number) => Math.min(Math.max(y - area.scrollTop, 0), box.height);
  const dy = box.top - frame.top + host.scrollTop, dx = box.left - frame.left;
  return { selector, rect: {
    top: dy + visible(padTop + firstRow * line), bottom: dy + visible(padTop + (lastRow + 1) * line),
    left: Math.max(0, Math.min(dx + left, frame.width - BAR_ROOM)), right: dx + box.width,
  } };
}
