import { z } from 'zod';
import { NativeCoordinatesSchema } from './native-message';
import type { FilteredReaderMessage } from '../shared/personal-agents';
import type { FilteredReaderMessageV2 } from '../shared/reader-source';

const index = z.number().int().nonnegative();
const author = z.enum(['owner', 'assistant', 'injected']);
/** One message text, or one part of a longer message. The exporter (scripts/reader-export-batches.py) uses the same limits. */
export const READER_PART_CHARS = 24_000;
/** Threshold above which oversized messages are gracefully head+tail truncated before chunking instead of failing a batch. */
export const READER_SAFE_TRUNCATE_CHARS = 150_000;
/** A message over this is not read by the legacy pinned exporter: its batch stays deferred with READER_MESSAGE_TOO_LONG (17 Nov). */
export const READER_MESSAGE_MAX_CHARS = 200_000;
const text = z.string().min(1).max(READER_PART_CHARS);
/**
 * A message over READER_PART_CHARS arrives as ordered parts that keep its identity; joined, they give its exact text.
 * Each part but the last holds at least half its window, so a message under the bound has about 9 to 17 parts.
 * The schema allows 64, a generous bound for text full of characters outside the BMP.
 */
export const ReaderPartSchema = z.object({ index: z.number().int().min(1), count: z.number().int().min(2).max(64) }).strict()
  .refine(p => p.index <= p.count, 'READER_MESSAGE_PARTS_INVALID');
export const LegacyReaderSourceSchema = z.object({ provider: z.enum(['claude', 'codex']), sessionId: z.string().uuid(), messageIndex: index, at: z.string().datetime({ offset: true }) }).strict();
export const ReaderSourceV2Schema = NativeCoordinatesSchema.safeExtend({ messageIndex: index });
export const ReaderMessageV2Schema = ReaderSourceV2Schema.safeExtend({ author, text, role: z.enum(['user', 'assistant', 'system', 'tool']), part: ReaderPartSchema.optional() })
  .refine(m => m.author === 'injected' || m.author === 'owner' && m.role === 'user' || m.author === 'assistant' && m.role === 'assistant', 'READER_AUTHOR_UNCLASSIFIED');
export const ReaderMessageSchema = z.union([ReaderMessageV2Schema, LegacyReaderSourceSchema.extend({ author, text }).strict()]);
export const ReaderObservationSourceSchema = z.union([ReaderSourceV2Schema, LegacyReaderSourceSchema]);
export const isReaderV2 = (message: FilteredReaderMessage): message is FilteredReaderMessageV2 => ReaderMessageV2Schema.safeParse(message).success;

/** The display label of one part, for the model: `[message 12, part 2 of 3]`. */
export const readerPartLabel = (message: Pick<FilteredReaderMessage, 'messageIndex' | 'part'>) =>
  message.part ? `[message ${message.messageIndex}, part ${message.part.index} of ${message.part.count}]` : null;
/** The identity a part shares with the other parts of its message. */
const messageKey = (m: FilteredReaderMessage) => JSON.stringify([m.provider, m.sessionId, m.messageId ?? m.messageIndex]);
/** Whether `next` is the part that comes right after `part` in the same message. */
const follows = (part: FilteredReaderMessage | undefined, next: FilteredReaderMessage | undefined) => Boolean(part?.part && next?.part
  && messageKey(part) === messageKey(next) && part.part.count === next.part.count && part.part.index + 1 === next.part.index);
/**
 * The parts of one message are consecutive, in order, with one count, and never mixed with an undivided copy.
 * Only the first message of a batch may start after part 1, and only the last may stop before its last part:
 * the other parts are in the batches just before and after, in order.
 */
export function readerPartsProblem(messages: FilteredReaderMessage[]): string | null {
  const seen = new Set<string>();
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (follows(messages[i - 1], m)) continue;
    if (seen.has(messageKey(m))) return m.part ? 'READER_MESSAGE_PARTS_INVALID' : 'READER_DUPLICATE_SOURCE';
    seen.add(messageKey(m));
    if (m.part && m.part.index > 1 && i > 0) return 'READER_MESSAGE_PARTS_INVALID';
  }
  const unfinished = messages.findIndex((m, i) => m.part && m.part.index < m.part.count && !follows(m, messages[i + 1]));
  return unfinished >= 0 && unfinished < messages.length - 1 ? 'READER_MESSAGE_PARTS_INVALID' : null;
}
/** Each message of a batch once, its parts in this batch joined in order. `complete`: every part of it is in this batch. */
export function readerWholeMessages<M extends FilteredReaderMessage>(messages: M[]): { message: M; complete: boolean }[] {
  const groups: M[][] = [];
  for (const m of messages) if (follows(groups.at(-1)?.at(-1), m)) groups.at(-1)!.push(m); else groups.push([m]);
  return groups.map(parts => {
    const { part: first, ...message } = parts[0], last = parts.at(-1)!.part;
    // `part` is optional: the joined message is a whole message of the same type, without it.
    return { message: { ...message, text: parts.map(p => p.text).join('') } as unknown as M, complete: !first || first.index === 1 && last!.index === last!.count };
  });
}

/**
 * Gracefully truncates an oversized message (e.g. >150k chars) keeping both head (60%) and tail (40%)
 * separated by a clear omission marker so the Reader never fails a whole batch on a huge paste or log dump.
 */
export function truncateOversizedReaderText(
  rawText: string,
  maxChars = READER_SAFE_TRUNCATE_CHARS,
): { text: string; truncated: boolean; originalChars: number } {
  const originalChars = rawText.length;
  if (originalChars <= maxChars) return { text: rawText, truncated: false, originalChars };
  const safeMax = Math.max(256, maxChars);
  const droppedEstimate = originalChars - safeMax;
  const marker = `\n\n[... truncated ~${droppedEstimate.toLocaleString('en-US')} characters of oversized message (${originalChars.toLocaleString('en-US')} chars total) ...]\n\n`;
  const budget = Math.max(64, safeMax - marker.length);
  const headChars = Math.floor(budget * 0.6);
  const tailChars = Math.max(0, budget - headChars);
  const head = rawText.slice(0, headChars);
  const tail = tailChars > 0 ? rawText.slice(originalChars - tailChars) : '';
  const combined = `${head}${marker}${tail}`;
  return {
    text: combined.length <= safeMax ? combined : combined.slice(0, safeMax),
    truncated: true,
    originalChars,
  };
}

function splitReaderTextIntoParts(text: string, partChars = READER_PART_CHARS): string[] {
  if (text.length <= partChars) return [text];
  const parts: string[] = [];
  let offset = 0;
  const minCut = Math.floor(partChars / 2);
  while (offset < text.length) {
    const remaining = text.length - offset;
    if (remaining <= partChars) {
      parts.push(text.slice(offset));
      break;
    }
    const windowEnd = offset + partChars;
    const slice = text.slice(offset, windowEnd);
    let cut = slice.lastIndexOf('\n\n');
    if (cut >= minCut) {
      cut += 2;
    } else {
      const nl = slice.lastIndexOf('\n');
      cut = nl >= minCut ? nl + 1 : partChars;
    }
    parts.push(text.slice(offset, offset + cut));
    offset += cut;
  }
  return parts;
}

/**
 * Truncates (>maxChars) and splits (>partChars) an oversized Reader message into ordered parts
 * that conform to `ReaderMessageV2Schema` and `readerPartsProblem()`.
 */
export function chunkOversizedReaderMessage<M extends FilteredReaderMessage>(
  message: M,
  options?: { maxChars?: number; partChars?: number },
): { parts: M[]; truncated: boolean; chunked: boolean } {
  const maxChars = options?.maxChars ?? READER_SAFE_TRUNCATE_CHARS;
  const partChars = Math.min(READER_PART_CHARS, Math.max(1024, options?.partChars ?? READER_PART_CHARS));
  const bounded = truncateOversizedReaderText(message.text, maxChars);
  const chunks = splitReaderTextIntoParts(bounded.text, partChars);
  if (chunks.length === 1) {
    const { part: _drop, ...rest } = message as M & { part?: unknown };
    return {
      parts: [{ ...rest, text: chunks[0] } as M],
      truncated: bounded.truncated,
      chunked: false,
    };
  }
  // Schema caps part.count at 64.
  const cappedChunks = chunks.length > 64 ? chunks.slice(0, 64) : chunks;
  const count = cappedChunks.length;
  const parts = cappedChunks.map((chunkText, idx) => ({
    ...message,
    text: chunkText,
    part: { index: idx + 1, count },
  } as M));
  return { parts, truncated: bounded.truncated || chunks.length > 64, chunked: true };
}

/**
 * Normalizes a batch's messages so oversized (>24k or >150k char) messages are cleanly bounded and chunked
 * instead of tripping schema errors or wedging Reader with READER_MESSAGE_TOO_LONG.
 */
export function normalizeReaderBatchMessages<M extends FilteredReaderMessage>(
  messages: M[],
  options?: { maxChars?: number; partChars?: number },
): { messages: M[]; truncatedCount: number; chunkedCount: number } {
  const maxChars = options?.maxChars ?? READER_SAFE_TRUNCATE_CHARS;
  const partChars = Math.min(READER_PART_CHARS, Math.max(1024, options?.partChars ?? READER_PART_CHARS));
  const out: M[] = [];
  let truncatedCount = 0;
  let chunkedCount = 0;
  for (const m of messages) {
    if (typeof m.text === 'string' && (m.text.length > partChars || m.text.length > maxChars)) {
      const res = chunkOversizedReaderMessage(m, { maxChars, partChars });
      if (res.truncated) truncatedCount++;
      if (res.chunked) chunkedCount++;
      out.push(...res.parts);
    } else {
      out.push(m);
    }
  }
  return { messages: out, truncatedCount, chunkedCount };
}
