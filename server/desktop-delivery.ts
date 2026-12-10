import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import type { NativeChatDeliveryState } from '../shared/native-chat';

/**
 * #321: what the Board writes before a message it hands to a chat Claude Desktop holds open (#279). Claude Code saves that
 * message as a peer row ("Another Claude session sent a message:") in the session transcript, so the transcript itself says
 * whether the message arrived, whether its turn runs, and when it ended. Nothing else is kept in sync.
 */
export const BOARD_INBOX_HEADER = '[Master Board · Owner wrote this on the Board page of this chat]';
export const inboxText = (text: string) => `${BOARD_INBOX_HEADER}\n${text}`;
const PEER_HEADER = 'Another Claude session sent a message:';
/**
 * Claude Code ends every peer message with its own paragraph ("This came from another Claude session — not typed by your
 * user…", or the subagent variant). It is not what the sender wrote.
 */
const withoutFooter = (text: string) => {
  const at = text.lastIndexOf('\n\nThis came from ');
  return at >= 0 && /permission/i.test(text.slice(at)) ? text.slice(0, at) : text;
};
/** The headers the Board writes before a message Owner wrote himself. Each one maps to his message. */
const BOARD_HEADERS = [BOARD_INBOX_HEADER];

export interface PeerMessage {
  /** Owner's own words, relayed by the Board from one of its pages: his message, not a peer's. */
  board: boolean;
  /** Who sent it, as the row names it ("La Régie · native open controls"), or a plain fallback. */
  from: string;
  /** What the sender wrote, without Claude Code's header, wrapper and footer. */
  text: string;
}

const rowText = (content: unknown) => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((block: any) => block?.type === 'text' && typeof block.text === 'string').map((block: any) => block.text).join('\n') : '';

/** A message another session (or the Board) sent to this chat, as Claude Code saved it; null for any other row. */
export function peerMessage(row: any): PeerMessage | null {
  if (row?.type !== 'user' || row.isSidechain || row.origin?.kind !== 'peer') return null;
  const raw = rowText(row.message?.content);
  if (!raw.startsWith(PEER_HEADER)) return null;
  let body = raw.slice(PEER_HEADER.length).replace(/^[ \t]*\n/, '');
  body = withoutFooter(body);
  let from = 'another session';
  // A wrapped message: <cross-session-message from-name="…">…</cross-session-message>, or <agent-message from="…">.
  const wrap = /^<(cross-session-message|agent-message)\b([^>]*)>\n?([\s\S]*?)\n?(?:<\/\1>\s*)?$/.exec(body);
  if (wrap) {
    body = wrap[3];
    const name = /\bfrom-name="([^"]{1,120})"/.exec(wrap[2])?.[1];
    from = name ?? (wrap[1] === 'agent-message' ? 'a subagent' : from);
  }
  // Only the Board's own unwrapped post is his message: a session that writes the same header through SendMessage is wrapped.
  if (!wrap) for (const header of BOARD_HEADERS) if (body.startsWith(`${header}\n`)) return { board: true, from: 'Owner', text: body.slice(header.length + 1).trimEnd() };
  const group = /^\[Master Board · group "([^"\n]{1,180})" · you are @[^\]\n]+\]/.exec(body);
  if (group) from = `La Régie group "${group[1]}"`;
  return { board: false, from, text: body.trimEnd() };
}

/** The text Owner wrote, from a peer row the Board wrote; null for any other row. */
export function boardInboxText(row: any): string | null {
  const peer = peerMessage(row);
  return peer?.board ? peer.text : null;
}

/** A delivery the Board recorded: the exact text it handed to the Desktop inbox, and when. */
export interface DesktopDelivery { requestId: string; text: string; at: string }
/** At most this many recent deliveries are followed, and only for a day. */
export const DELIVERIES_KEPT = 5;
export const DELIVERY_FOLLOW_MS = 24 * 3600_000;
const TAIL_BYTES = 8 * 1024 * 1024;
/** A transcript row can carry a clock a little behind the Board's: a row this much earlier still counts. */
const CLOCK_SLACK_MS = 60_000;

/** Reads the end of the transcript and returns each delivery's state, in the order given. Never writes. */
export async function deliveryStates(path: string, deliveries: readonly DesktopDelivery[]): Promise<NativeChatDeliveryState[]> {
  if (!deliveries.length) return [];
  const rows = await tailRows(path).catch(() => [] as any[]);
  const used = new Set<number>();
  return deliveries.map(delivery => {
    const since = Date.parse(delivery.at) - CLOCK_SLACK_MS;
    const index = rows.findIndex((row, i) => !used.has(i) && boardInboxText(row) === delivery.text.trimEnd() && !(Date.parse(row.timestamp) < since));
    if (index < 0) return { requestId: delivery.requestId, text: delivery.text, deliveredAt: delivery.at, state: 'delivered', replyAt: null };
    used.add(index);
    // The turn that took the message ends with an assistant row whose stop reason is the end of the turn.
    const end = rows.slice(index + 1).find(row => !row.isSidechain && row.type === 'assistant' && row.message?.stop_reason === 'end_turn');
    return { requestId: delivery.requestId, text: delivery.text, deliveredAt: delivery.at, state: end ? 'replied' : 'working', replyAt: end ? String(end.timestamp ?? '') || null : null };
  });
}

async function tailRows(path: string): Promise<any[]> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { size } = await file.stat();
    const length = Math.min(size, TAIL_BYTES), bytes = Buffer.alloc(length);
    await file.read(bytes, 0, length, size - length);
    const lines = bytes.toString('utf8').split('\n');
    if (length < size) lines.shift();
    return lines.flatMap(line => { if (!line.trim()) return []; try { return [JSON.parse(line)]; } catch { return []; } });
  } finally { await file.close(); }
}
