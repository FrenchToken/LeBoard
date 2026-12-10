import type { NoteSelector } from '../shared/page-notes';
import { foldText } from '../shared/page-notes';
import type { NativeDocument } from '../shared/native-documents';

const decode = (text: string) => text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, value: string) => {
  if (value[0] === '#') {
    const code = value[1].toLowerCase() === 'x' ? parseInt(value.slice(2), 16) : Number(value.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  }
  return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' } as Record<string, string>)[value.toLowerCase()] ?? entity;
});

/** Find the heading before the exact passage, on its immutable page version. */
export function commentSection(html: string, selector: NoteSelector | undefined, fallback: string): string {
  if (!selector) return fallback;
  const safe = html.replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  let text = '', heading = fallback;
  const headings: { at: number; text: string }[] = [];
  for (const token of safe.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>|<[^>]+>|[^<]+/gi)) {
    if (token[1]) {
      heading = foldText(decode(token[2].replace(/<[^>]+>/g, '')));
      headings.push({ at: text.length, text: heading });
      text += ` ${heading} `;
    } else if (token[0][0] === '<') {
      if (/^<\/?(?:p|div|br|li|section|article|pre|td|tr)\b/i.test(token[0])) text += ' ';
    } else text += decode(token[0]);
  }
  // Locate headings in the same folded text as the quote. Prefix/suffix distinguish repeated passages.
  const folded = foldText(text), exact = foldText(selector.exact);
  let at = folded.indexOf(exact), best = -1, score = -1;
  while (at >= 0) {
    const current = (selector.prefix && folded.slice(0, at).endsWith(selector.prefix) ? 2 : 0)
      + (selector.suffix && folded.slice(at + exact.length).startsWith(selector.suffix) ? 2 : 0)
      + (selector.start === undefined ? 0 : 1 / (1 + Math.abs(at - selector.start)));
    if (current > score) { score = current; best = at; }
    at = folded.indexOf(exact, at + 1);
  }
  if (best < 0) return fallback;
  heading = fallback;
  for (const item of headings) {
    const position = foldText(text.slice(0, item.at)).length;
    if (position > best) break;
    heading = item.text;
  }
  return heading || fallback;
}

/** Native text blocks use the reader's inline Markdown subset. Tool names keep their internal underscores. */
export function nativeCommentSection(document: NativeDocument, selector: NoteSelector | undefined, fallback: string): string {
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const prose = (text: string) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/(`+)([\s\S]*?)\1/g, '$2')
    .replace(/(\*\*|__|~~)([\s\S]*?)\1/g, '$2').replace(/(?<!\w)(\*|_)(\S(?:[^\n]*?\S)?)\1(?!\w)/g, '$2');
  const html = document.blocks.map(block => block.type === 'heading' ? `<h2>${escape(block.text)}</h2>`
    : 'markdown' in block ? `<p>${escape(prose(block.markdown))}</p>` : 'text' in block ? `<p>${escape(block.text)}</p>`
    : 'caption' in block && block.caption ? `<p>${escape(block.caption)}</p>` : '').join('');
  return commentSection(html, selector, fallback);
}
