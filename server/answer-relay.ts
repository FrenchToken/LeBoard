import { stat } from 'node:fs/promises';
import { boundedRows } from './native-catalog';
import { mainTranscript } from './native-inputs';

/*
 * Did an answer reach its asking Claude chat? The chat's own record says it, in two ways only:
 * - `board`: the Board's own message is a user turn of the chat (not just a queue entry it never ran);
 * - `peer`: another Claude session relayed it with SendMessage. Claude Code writes that as a user turn with
 *   `origin.kind: "peer"`, or, when it arrives during a turn, as a `queued_command` attachment.
 * - `human`: he pasted it himself (Copy answer): his own user turn carries his WHOLE answer (`whole`), at least 8
 *   characters or his whole message, so a short "1" or a shared first line elsewhere never counts. A human turn names
 *   no card: the caller must still refuse it when another answer to this chat could be the same paste.
 * A relay counts only when it names the question and carries his exact words. Nothing here writes anywhere.
 */
export type AnswerSeen = { via: 'board' | 'peer' | 'human'; at: string; receiptId: string };
export type AnswerLookup = { found: AnswerSeen } | { found: null } | { unknown: string };

const WINDOW = 8 * 1024 * 1024;
const PEER = '<cross-session-message';
/** Context injected in the user role: never his own words. */
const INJECTED = /^\s*(?:<task-notification>|<system-reminder>|<cross-session-message|Another Claude session sent a message|\[Request interrupted|<command-|<local-command-|Caveat:)/i;

/** The words of one transcript row, as Claude Code stored them. */
function words(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(part => typeof part?.text === 'string' ? part.text : '').join('\n');
  return '';
}
/** The question as a relay names it: its full id, or the first eight hex digits of its id. */
export function namesQuestion(text: string, questionId: string): boolean {
  if (text.includes(questionId)) return true;
  const short = /([a-f0-9]{8})-[a-f0-9]{4}-/i.exec(questionId)?.[1];
  return Boolean(short && new RegExp(`(^|[^a-f0-9])${short}([^a-f0-9]|$)`, 'i').test(text));
}
/** The line the Board puts in its own message: one answer revision, never mistaken for another. */
export const boardMarker = (questionId: string, revision: number) => `Question: ${questionId} (revision ${revision})`;

/**
 * Looks for the answer in the asking chat after `after`. `quote`: his exact words that a relay must carry, beside the
 * question it names. `whole`: his whole answer, the only thing his own paste is recognized by; absent, a paste never counts.
 * `requireWhole`: a batch receipt must carry the complete frozen packet, including its comments, on every path.
 * Unknown: the chat cannot be read, or its readable part starts after `after`, so "not there" is not proven.
 */
export async function findAnswerInChat(home: string, target: string, input: { questionId: string; revision: number; quote: string; whole?: string; requireWhole?: boolean; after: string }): Promise<AnswerLookup> {
  if (!target.startsWith('claude:')) return { unknown: 'ANSWER_CHAT_NOT_CLAUDE' };
  const main = await mainTranscript(home, target).catch(() => null);
  if (!main || main.child) return { unknown: 'ANSWER_CHAT_UNREADABLE' };
  let rows: any[];
  try { rows = await boundedRows(main.path, true, WINDOW); } catch { return { unknown: 'ANSWER_CHAT_UNREADABLE' }; }
  const after = Date.parse(input.after), marker = boardMarker(input.questionId, input.revision), quote = input.quote.trim(), whole = input.whole?.trim() ?? '';
  for (const row of rows) {
    if (typeof row?.timestamp !== 'string' || !(Date.parse(row.timestamp) >= after) || row.isSidechain) continue;
    // A compaction summary retells the chat, answers included. It is never a new answer.
    if (row.isCompactSummary || row.isVisibleInTranscriptOnly) continue;
    const receiptId = typeof row.uuid === 'string' ? row.uuid : typeof row.attachment?.source_uuid === 'string' ? row.attachment.source_uuid : row.timestamp;
    if (row.type === 'user') {
      const text = row.origin?.kind === 'peer' && typeof row.origin.body === 'string' ? row.origin.body : words(row.message?.content);
      if (input.requireWhole && (!whole || !text.includes(whole))) continue;
      if (row.origin?.kind === 'peer' || text.includes(PEER)) {
        if (quote && text.includes(quote) && namesQuestion(text, input.questionId)) return { found: { via: 'peer', at: row.timestamp, receiptId } };
      } else if (text.includes(marker)) return { found: { via: 'board', at: row.timestamp, receiptId } };
      else if (whole && !row.isMeta && !INJECTED.test(text) && text.includes(whole) && (whole.length >= 8 || text.trim() === whole)) return { found: { via: 'human', at: row.timestamp, receiptId } };
    } else if (row.type === 'attachment' && row.attachment?.type === 'queued_command') {
      const text = words(row.attachment.prompt);
      if (input.requireWhole && (!whole || !text.includes(whole))) continue;
      if (text.includes(PEER) && quote && text.includes(quote) && namesQuestion(text, input.questionId)) return { found: { via: 'peer', at: row.timestamp, receiptId } };
    }
  }
  // Every row after the answer was read only if the readable tail starts before it.
  if ((await stat(main.path).then(s => s.size, () => 0)) > WINDOW) {
    const first = rows.find(row => typeof row?.timestamp === 'string' && Number.isFinite(Date.parse(row.timestamp)));
    if (!first || Date.parse(first.timestamp) > after) return { unknown: 'ANSWER_CHAT_TOO_LONG' };
  }
  return { found: null };
}
