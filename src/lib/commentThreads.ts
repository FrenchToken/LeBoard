/** Keys belong to the reader only when a text control does not own them. */
export function threadKey(key: string, typing: boolean, modified = false): 'close' | 'next' | 'previous' | 'open' | null {
  if (typing || modified) return null;
  return key === 'Escape' ? 'close' : key === 'ArrowDown' ? 'next' : key === 'ArrowUp' ? 'previous' : key === 'o' ? 'open' : null;
}
export const overSixLines = (height: number, lineHeight: number) => lineHeight > 0 && height > lineHeight * 6 + 1;
export const THREAD_CARD_HEIGHT = 268;

/** Split repository references without interpreting the surrounding reply as HTML. */
export function referenceParts(text: string): { text: string; reference: boolean }[] {
  const expression = /\b[\w.-]+@[0-9a-f…]{6,}(?:\s+[\w./-]+(?::\d+(?:-\d+)?)?)?|\b[\w.-]+#\d+/gi;
  const result: { text: string; reference: boolean }[] = [];
  let start = 0;
  for (const match of text.matchAll(expression)) {
    if (match.index > start) result.push({ text: text.slice(start, match.index), reference: false });
    result.push({ text: match[0], reference: true }); start = match.index + match[0].length;
  }
  if (start < text.length) result.push({ text: text.slice(start), reference: false });
  return result;
}
