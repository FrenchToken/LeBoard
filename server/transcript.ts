import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import type { SessionDetail, TranscriptMessage } from '../shared/contracts';
import { peerMessage } from './desktop-delivery';

type Provider = 'codex' | 'claude';
const BLOCK_BYTES = 64 * 1024;
const SCAN_BYTES = 12 * 1024 * 1024;
const RECORD_BYTES = 8 * 1024 * 1024;
const PAGE_MESSAGES = 40;
const PAGE_ITEMS = 240;
export class HistoryError extends Error {
  constructor(readonly code: 'INVALID_HISTORY_CURSOR' | 'HISTORY_CHANGED' | 'HISTORY_RECORD_LIMIT') {
    super(code === 'HISTORY_CHANGED' ? 'L’historique a changé. Recharge la conversation.' : code === 'INVALID_HISTORY_CURSOR' ? 'Cette position dans l’historique n’est plus valide.' : 'Le dernier enregistrement natif est trop volumineux. Ouvre la conversation native.');
  }
}
export function visibleText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content.filter(item => item && ['text', 'input_text', 'output_text'].includes(item.type) && typeof item.text === 'string').map(item => item.text).join('\n').trim();
}
function genuineUserText(text: string): string {
  return /^\s*(# AGENTS\.md instructions|<INSTRUCTIONS>|<system-reminder>|<environment_context>|<external_codex_apps_open_page>)/.test(text) ? '' : text;
}
const field = (text: string, name: string) => text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim();
/** Model role and human authorship are different: native provenance wins. */
export function projectTranscriptRow(provider: Provider, row: any, fallback: string, activities = true, child?: { parent: string; agent: string }): TranscriptMessage[] {
  const createdAt = typeof row.timestamp === 'string' && Number.isFinite(Date.parse(row.timestamp)) ? row.timestamp : null;
  const id = String(row.uuid ?? row.payload?.id ?? fallback);
  const message = (role: TranscriptMessage['role'], text: string): TranscriptMessage[] => text ? [{ id, role, text, createdAt }] : [];
  const event = (type: 'task' | 'tool' | 'system', title: string, text: string, extra = {}): TranscriptMessage[] => activities ? [{ id, role: 'system', text, createdAt, activity: { type, title, ...extra } }] : [];
  if (provider === 'claude') {
    if (child) {
      if (row.sessionId !== child.parent || row.agentId !== child.agent) return [];
    } else if (row.isSidechain) return [];
    if (row.type === 'user' && (row.origin?.kind === 'task-notification' || row.turnOrigin === 'task_notification')) {
      const text = visibleText(row.message?.content);
      const taskId = field(text, 'task-id'), status = field(text, 'status');
      return event('task', field(text, 'summary') ?? 'Task notification', field(text, 'result') ?? text, { ...(taskId ? { taskId } : {}), ...(status ? { status } : {}) });
    }
    // #321: a message Owner wrote on the Board and the Board handed to the chat Claude Desktop holds open. Claude Code saves it
    // as a peer row; the history shows it as his message, once, in its place. Discovery and caller proofs never see it as his.
    // Any other peer message is a marked line, never his: what answers it is the agent's reply to that peer (T3 Code keeps
    // the same order and the same split).
    if (activities && !child) {
      const peer = peerMessage(row);
      if (peer?.board) return message('user', peer.text);
      if (peer) return event('system', `Message from ${peer.from}`, peer.text, { peer: peer.from });
    }
    if (!['user', 'assistant'].includes(row.type) || row.isMeta) return [];
    // After a compaction Claude Code writes its summary as a user row that only the transcript file shows (Claude Desktop hides it). Owner did not write it: one folded row, opened on click to read the summary (Owner, 7/11).
    if (row.type === 'user' && (row.isCompactSummary || row.isVisibleInTranscriptOnly)) return event('system', 'Conversation compacted', visibleText(row.message?.content), { compaction: true });
    if (row.type === 'user') {
      // System-origin attachments and internal reminders are not human requests.
      if (row.promptSource === 'system') return [];
      // A child receives its assignment through the native user role. That is not proof Owner wrote it.
      if (child) {
        const input=genuineUserText(visibleText(row.message?.content));
        return input?event('system','Subagent input',input):[];
      }
      return message('user', genuineUserText(visibleText(row.message?.content)));
    }
    const text = visibleText(row.message?.content);
    const result = message('assistant', text);
    if (activities && Array.isArray(row.message?.content)) {
      for (const [i, block] of row.message.content.entries()) if (block?.type === 'tool_use') result.push({ id: `${id}:tool:${i}`, role: 'system', text: '', createdAt, activity: { type: 'tool', title: typeof block.name === 'string' ? block.name : 'Tool' } });
    }
    return result;
  }
  if (row.type !== 'response_item') return [];
  const payload = row.payload;
  if (['function_call', 'custom_tool_call'].includes(payload?.type)) return event('tool', typeof payload.name === 'string' ? payload.name : 'Tool', '');
  if (payload?.type !== 'message' || !['user', 'assistant'].includes(payload.role)) return [];
  if (payload.role === 'assistant' && payload.channel && !['final', 'commentary'].includes(payload.channel)) return [];
  const text = visibleText(payload.content);
  return message(payload.role, payload.role === 'user' ? genuineUserText(text) : text);
}
/** Small projection used by discovery. History pages use the bounded file reader below. */
export function nativeTranscript(provider: Provider, lines: any[]): TranscriptMessage[] {
  return lines.flatMap((row, index) => projectTranscriptRow(provider, row, `${row.timestamp ?? 'message'}-${index}`, false));
}

interface Cursor { v: 1; session: string; dev: number; ino: number; before: number; anchor: string }
async function anchorAt(handle: FileHandle, before: number): Promise<string> {
  const buffer = Buffer.alloc(Math.min(256, before));
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, before - buffer.length);
  if (bytesRead !== buffer.length) throw new HistoryError('HISTORY_CHANGED');
  return createHash('sha256').update(buffer).digest('hex');
}
function decodeCursor(encoded: string, session: string, dev: number, ino: number, size: number): Cursor {
  let c: Cursor;
  try { c = JSON.parse(Buffer.from(encoded, 'base64url').toString()); } catch { throw new HistoryError('INVALID_HISTORY_CURSOR'); }
  if (c?.v !== 1 || c.session !== session || !Number.isSafeInteger(c.before) || c.before < 0 || !/^[a-f0-9]{64}$/.test(c.anchor)) throw new HistoryError('INVALID_HISTORY_CURSOR');
  if (c.dev !== dev || c.ino !== ino || c.before > size) throw new HistoryError('HISTORY_CHANGED');
  return c;
}

/**
 * Backward line scan: byte cursors survive appends and Unicode boundaries. No
 * index of unrelated conversations, raw reasoning or complete trace is stored.
 */
export async function readTranscriptPage(path: string, provider: Provider, session: string, cursor?: string, child?: { parent: string; agent: string }): Promise<Pick<SessionDetail, 'messages' | 'truncated' | 'history'>> {
  const handle = await open(path, 'r');
  try {
    const stat = await handle.stat();
    const decoded = cursor ? decodeCursor(cursor, session, stat.dev, stat.ino, stat.size) : null;
    let position = decoded?.before ?? stat.size;
    if (decoded && decoded.anchor !== await anchorAt(handle, position)) throw new HistoryError('HISTORY_CHANGED');
    if (cursor && position > 0) {
      const byte = Buffer.alloc(1); await handle.read(byte, 0, 1, position - 1);
      if (byte[0] !== 10) throw new HistoryError('INVALID_HISTORY_CURSOR');
    }
    let carry = Buffer.alloc(0), scanned = 0, nextBefore = position;
    let discardIncomplete = !cursor, droppingLarge = false, limited = false, finished = false;
    const reversed: TranscriptMessage[][] = [];
    let itemCount = 0, messageCount = 0;
    while (position > 0 && !finished) {
      const start = Math.max(0, position - BLOCK_BYTES);
      const buffer = Buffer.alloc(position - start);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      if (bytesRead !== buffer.length) throw new HistoryError('HISTORY_CHANGED');
      scanned += bytesRead;
      const combined = Buffer.concat([buffer, carry]);
      let end = combined.length;
      // Ignore a half-written last record; a later latest-page read picks it up.
      if (discardIncomplete) {
        const newline = combined.lastIndexOf(10);
        if (newline < 0) {
          if (scanned >= SCAN_BYTES) throw new HistoryError('HISTORY_RECORD_LIMIT');
          position = start; continue;
        }
        end = newline + 1; discardIncomplete = false;
      }
      while (end > 0) {
        const terminalNewline = combined[end - 1] === 10;
        const searchFrom = end - (terminalNewline ? 2 : 1);
        const previous = searchFrom < 0 ? -1 : combined.lastIndexOf(10, searchFrom);
        if (previous < 0 && start > 0) break;
        const lineStart = previous + 1;
        const lineEnd = end - (terminalNewline ? 1 : 0);
        nextBefore = start + lineStart;
        if (droppingLarge || lineEnd - lineStart > RECORD_BYTES) {
          limited = true; droppingLarge = false;
          reversed.push([{ id: `record:${nextBefore}`, role: 'system', text: '', createdAt: null, contentTruncated: true, activity: { type: 'system', title: 'Large native record' } }]); itemCount++;
        } else if (lineEnd > lineStart) {
          try {
            const row = JSON.parse(combined.subarray(lineStart, lineEnd).toString('utf8'));
            const projected = projectTranscriptRow(provider, row, `record:${nextBefore}`, true, child);
            if (projected.length) { reversed.push(projected); itemCount += projected.length; messageCount += projected.filter(m => !m.activity).length; }
          } catch { /* A malformed native record cannot hide the preceding history. */ }
        }
        end = lineStart;
        if (messageCount >= PAGE_MESSAGES || itemCount >= PAGE_ITEMS || scanned >= SCAN_BYTES) { finished = true; break; }
      }
      carry = combined.subarray(0, end);
      if (carry.length > RECORD_BYTES) { carry = Buffer.alloc(0); droppingLarge = true; }
      position = start;
    }
    if (!finished && position === 0) nextBefore = 0;
    const hasMore = nextBefore > 0;
    const before = hasMore ? Buffer.from(JSON.stringify({ v: 1, session, dev: stat.dev, ino: stat.ino, before: nextBefore, anchor: await anchorAt(handle, nextBefore) } satisfies Cursor)).toString('base64url') : null;
    return { messages: reversed.reverse().flat(), truncated: hasMore || limited, history: { before, hasMore, limitation: limited ? 'large-record' : null } };
  } finally { await handle.close(); }
}
