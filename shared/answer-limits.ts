/*
 * #491: the longest answer each box takes. The box and the server import the same number, so a paste is never cut
 * silently: the box says « N characters over the limit » and keeps Send off until it fits.
 */
export const ANSWER_LIMITS = {
  /** A free-text answer to a night-block item. */
  night: 8000,
  /** A card's free-text answer, or the text of one card part. */
  card: 8192,
  /** One « other » answer to a question in a chat. */
  chat: 8000,
  /** The one-line note at the end of a page. Longer text is cut at storage, so the box refuses it. */
  pageLine: 280,
  /** A saved draft of one card part. Larger than the answer limit, so a long paste is kept (and survives a reload); only Send is blocked. */
  draft: 65_536,
} as const;

/** The whole rendered answer of one card, in UTF-8 bytes. The server refuses more with ANSWER_TOO_LARGE. */
export const ANSWER_MAX_BYTES = 24_576;
export const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;
/** How many bytes a rendered answer is over the cap (0 when it fits). */
export const bytesOver = (rendered: string): number => Math.max(0, utf8Bytes(rendered) - ANSWER_MAX_BYTES);

/** The rendered form of a plain card's answer, as the server stores and sends it. Pass text and code trimmed. */
export const renderPlainAnswer = (a: { choiceLabel?: string | null; stepText?: string | null; text?: string; code?: string }): string =>
  [a.choiceLabel ? `Choice: ${a.choiceLabel}` : '', a.stepText ? `Step: ${a.stepText}` : '', a.text ?? '', a.code ? `Code response (not executed):\n${a.code}` : ''].filter(Boolean).join('\n\n');

/** The rendered form of a card with parts. */
export interface RenderedPart { id: string; ask: string; choice: string | null; label: string | null; text: string; skipped: boolean }
export const renderPartAnswers = (answers: RenderedPart[]): string => answers.map((a, i) => [
  `${i + 1}. [${a.id}] ${a.ask}`,
  a.skipped ? 'Skipped.' : a.choice ? `Choice: ${a.label} (option: ${a.choice})` : '', a.text,
].filter(Boolean).join('\n')).join('\n\n');

/** How many characters a text is over a limit (0 when it fits). Pass the text as the server counts it: trimmed where it trims. */
export const charsOver = (text: string | null | undefined, max: number): number => Math.max(0, (text ?? '').length - max);
