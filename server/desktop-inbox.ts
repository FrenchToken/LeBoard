import { lstat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { readClaudePresence, type ClaudePresence } from './claude-presence';
import type { RoomTransport } from './rooms';

/*
 * #279: a Claude conversation that Claude Desktop (or any live Claude Code process) holds open has a cross-session inbox:
 * a Unix socket that Claude Code binds for each session (`messagingSocketPath` in its presence file,
 * docs: code.claude.com/docs/en/cross-session-messaging, "The session's inbox socket"). A message written there starts a
 * turn when the session is idle, and is read between tool calls when it is busy. It arrives as a message from another
 * session, never as Owner's own words: it cannot approve anything. This is the same channel SendMessage uses.
 *
 * The Board writes one documented stream-json user line, without the optional auth line (macOS and Linux accept it).
 * It reads only the presence files Claude Code writes; it never reads a key file, a transcript or a token.
 */

/** What the Board knows of one live Claude process holding a conversation. */
export interface InboxPresence { pid: number; status: string; since: string | null; socket: string | null; surface: string | null }
export type InboxReader = () => Promise<Map<string, InboxPresence> | null>;
export type InboxWriter = (socket: string, line: string) => Promise<void>;
export type InboxPost = { ok: true; pid: number } | { ok: false; code: string };

const SOCKET = /^\/(?:[^/\0]+\/)*[^/\0]+\.sock$/;
const POST_TIMEOUT_MS = 5000;
/** Claude Code keeps at most about a million characters; a group envelope stays far below. */
export const INBOX_TEXT_LIMIT = 48_000;

/** A socket path the Board may write to: absolute, a `.sock` file, no `..`, short enough for a Unix socket. */
export function usableSocketPath(path: string | null | undefined): path is string {
  return typeof path === 'string' && SOCKET.test(path) && !path.split('/').includes('..') && Buffer.byteLength(path) < 104;
}

/** One line, then close. Resolves once the line is flushed and the session closed or kept the connection. */
export function writeInboxLine(socket: string, line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = createConnection({ path: socket });
    let flushed = false;
    const timer = setTimeout(() => { client.destroy(); flushed ? resolve() : reject(new Error('INBOX_TIMEOUT')); }, POST_TIMEOUT_MS);
    timer.unref();
    client.on('connect', () => client.end(`${line}\n`, () => { flushed = true; }));
    client.on('error', error => { clearTimeout(timer); reject(error); });
    client.on('close', () => { clearTimeout(timer); flushed ? resolve() : reject(new Error('INBOX_CLOSED')); });
  });
}

/** The socket must be a socket that this user owns: never a file, a link or another user's endpoint. */
async function ownSocket(path: string): Promise<boolean> {
  try { const info = await lstat(path); return info.isSocket() && (process.getuid === undefined || info.uid === process.getuid()); }
  catch { return false; }
}

export const readClaudeInboxes = (home: string): InboxReader => async () => {
  const presence = await readClaudePresence(home);
  if (!presence) return null;
  return new Map([...presence].map(([id, p]: [string, ClaudePresence]) => [id, { pid: p.pid, status: p.status, since: p.since, socket: p.socket ?? null, surface: p.surface }]));
};

/** The live Claude processes and their inboxes, read again at most every second. */
export class DesktopInbox {
  private cache: Map<string, InboxPresence> | null = null;
  private readAt = 0;
  private reading: Promise<void> | null = null;
  constructor(private read: InboxReader, private write: InboxWriter = writeInboxLine, private checkSocket: (path: string) => Promise<boolean> = ownSocket, private now = Date.now) {}
  async refresh(force = false): Promise<void> {
    if (!force && this.cache && this.now() - this.readAt < 1000) return;
    if (!this.reading) this.reading = this.read().then(found => { this.cache = found ?? new Map(); this.readAt = this.now(); }, () => { this.cache ??= new Map(); }).finally(() => { this.reading = null; });
    return this.reading;
  }
  /** The last observation, without reading. Null before the first read. */
  presence(sessionId: string): InboxPresence | null | undefined { return this.cache === null ? undefined : this.cache.get(sessionId) ?? null; }
  /** The live process holding this conversation now, read fresh. Null: no Claude process holds it. */
  async holder(sessionId: string): Promise<InboxPresence | null> { await this.refresh(true); return this.cache?.get(sessionId) ?? null; }
  /** Writes one message to the conversation's inbox. The receipt names the process that took it. */
  async post(sessionId: string, text: string): Promise<InboxPost> {
    if (!/^claude:[a-f0-9-]{36}$/i.test(sessionId)) return { ok: false, code: 'INBOX_NOT_CLAUDE' };
    const holder = await this.holder(sessionId);
    if (!holder) return { ok: false, code: 'INBOX_NO_PROCESS' };
    if (!usableSocketPath(holder.socket) || !await this.checkSocket(holder.socket)) return { ok: false, code: 'INBOX_UNAVAILABLE' };
    const line = JSON.stringify({ type: 'user', message: { role: 'user', content: text.slice(0, INBOX_TEXT_LIMIT) } });
    try { await this.write(holder.socket, line); return { ok: true, pid: holder.pid }; }
    catch { return { ok: false, code: 'INBOX_WRITE_FAILED' }; }
  }
}

/** A delivered message waits this long for its turn to start; then the member shows "Not delivered". */
export const INBOX_START_MS = 90_000;
/** A turn that never ends is released after this long, so the member can be woken again. */
export const INBOX_TURN_MAX_MS = 30 * 60_000;
/**
 * #301: a wake that went to the Board queue (no Desktop process held the chat at that moment, or it predates #279) and
 * that Claude Desktop now holds never leaves that queue: a group message never closes his open chat. After this long it
 * is withdrawn and shown "Not delivered", so its member's one live slot is free again and Retry goes to the inbox.
 */
export const DESKTOP_QUEUE_HOLD_MS = 10_000;
const DESKTOP_HOLDS: ReadonlySet<string> = new Set(['NATIVE_HELD_IN_CLAUDE', 'NATIVE_RELEASE_FAILED']);
interface DeliveryRow { request_id: string; session_id: string; pid: number | null; delivered_ms: number; state: 'delivered' | 'done' | 'failed'; error: string | null; seen_busy: number }

/**
 * Group delivery for a member that a live Claude process holds (#279). The inbox is tried first: the open Desktop chat
 * receives the message within seconds, as a message from the Board, and answers with board_room_post. A conversation
 * that no process holds goes on to `inner` (the Board runs one turn). A Desktop chat without an inbox is refused at once
 * with its reason: a queue that waits for a chat he keeps open would never send.
 *
 * Receipt: `delivered` once the process accepted the line. The turn counts as ended when the presence file says idle
 * after the delivery, or when the process is gone. No start within INBOX_START_MS: Not delivered, DESKTOP_DID_NOT_START.
 */
export function inboxRoomTransport(inner: RoomTransport, inbox: DesktopInbox, db: DatabaseSync, clock = Date.now,
  /** A Board background job's session (#278 tags): a group never wakes it, by inbox or by a Board turn. */
  boardJob: (sessionId: string) => Promise<boolean> = async () => false,
  /** #279's inbox delivery for group wakes. Off since #335: the Board takes the conversation over instead. */
  useInbox = false): RoomTransport & { close(): void } {
  db.exec('CREATE TABLE IF NOT EXISTS room_inbox_deliveries(request_id TEXT PRIMARY KEY,session_id TEXT NOT NULL,pid INTEGER,delivered_ms INTEGER NOT NULL,state TEXT NOT NULL,error TEXT,seen_busy INTEGER NOT NULL DEFAULT 0)');
  const row = (requestId: string) => db.prepare('SELECT * FROM room_inbox_deliveries WHERE request_id=?').get(requestId) as unknown as DeliveryRow | undefined;
  const save = (requestId: string, session: string, state: DeliveryRow['state'], error: string | null, pid: number | null = null) =>
    db.prepare('INSERT INTO room_inbox_deliveries(request_id,session_id,pid,delivered_ms,state,error) VALUES(?,?,?,?,?,?) ON CONFLICT(request_id) DO UPDATE SET state=excluded.state,error=excluded.error').run(requestId, session, pid, clock(), state, error);
  const settle = (requestId: string, state: 'done' | 'failed', error: string | null = null) => db.prepare("UPDATE room_inbox_deliveries SET state=?,error=? WHERE request_id=? AND state='delivered'").run(state, error, requestId);
  // Each 2 s tick of the group reads `status` synchronously: the presence is read ahead of it.
  // When each queued wake was first seen held by Claude Desktop (in memory: a restart starts the wait again).
  const heldSince = new Map<string, number>();
  const timer = setInterval(() => {
    try { if (db.prepare("SELECT 1 FROM room_inbox_deliveries WHERE state='delivered' LIMIT 1").get()) void inbox.refresh(); } catch { /* store closed */ }
  }, 1000);
  timer.unref();
  return {
    close: () => clearInterval(timer),
    wake: async (sessionId, text, requestId, envelope) => {
      const prior = row(requestId);
      if (prior) return prior.state === 'failed' ? 'unreachable' : 'delivered';
      if (await boardJob(sessionId).catch(() => true)) { save(requestId, sessionId, 'failed', 'BOARD_JOB_SESSION'); return 'unreachable'; }
      // #335: a member that Claude Desktop holds is taken over like any send from the Board: the Board runs its turn and
      // streams it (an idle Desktop process ends first; a busy one is waited for). The inbox is no longer the default path.
      if (!useInbox || !envelope || !sessionId.startsWith('claude:')) return inner.wake(sessionId, text, requestId);
      const holder = await inbox.holder(sessionId);
      if (!holder) return inner.wake(sessionId, text, requestId);
      const sent = await inbox.post(sessionId, envelope?.text ?? text);
      if (sent.ok) { save(requestId, sessionId, 'delivered', null, sent.pid); return 'delivered'; }
      // A live process with no usable inbox: Desktop holds the chat, and the Board cannot reach it.
      save(requestId, sessionId, 'failed', holder.surface === 'claude-desktop' && sent.code === 'INBOX_UNAVAILABLE' ? 'DESKTOP_NO_INBOX' : sent.code);
      return 'unreachable';
    },
    status: (sessionId, requestId) => {
      const delivery = row(requestId);
      if (!delivery) {
        const state = inner.status(sessionId, requestId);
        let hold: string | null = null;
        try { hold = state === 'queued' ? inner.error?.(sessionId, requestId) ?? null : null; } catch { hold = null; }
        if (!hold || !DESKTOP_HOLDS.has(hold)) { heldSince.delete(requestId); return state; }
        const since = heldSince.get(requestId) ?? clock(); heldSince.set(requestId, since);
        if (clock() - since < DESKTOP_QUEUE_HOLD_MS) return state;
        heldSince.delete(requestId);
        try { inner.withdraw(sessionId, requestId); } catch { /* already gone from the queue */ }
        save(requestId, sessionId, 'failed', 'DESKTOP_QUEUE_HELD');
        return 'unreachable';
      }
      if (delivery.state === 'done') return 'done';
      if (delivery.state === 'failed') return 'unreachable';
      const seen = inbox.presence(sessionId), age = clock() - delivery.delivered_ms;
      if (seen === undefined) return 'queued';
      if (!seen || delivery.pid !== null && seen.pid !== delivery.pid) { settle(requestId, 'done'); return 'done'; }
      // Busy (or waiting) after the delivery, then idle: the turn ran and ended. The presence file's time alone also moves
      // without a turn, so it settles only an old delivery, never a fresh one.
      if (seen.status !== 'idle') {
        // A chat that stays busy releases its member's slot after the longest turn, never later (#301).
        if (age > INBOX_TURN_MAX_MS) { settle(requestId, 'done'); return 'done'; }
        if (!delivery.seen_busy) db.prepare('UPDATE room_inbox_deliveries SET seen_busy=1 WHERE request_id=?').run(requestId);
        return 'queued';
      }
      if (delivery.seen_busy) { settle(requestId, 'done'); return 'done'; }
      const changed = seen.since !== null && Date.parse(seen.since) > delivery.delivered_ms;
      if (age > INBOX_START_MS) { if (changed) { settle(requestId, 'done'); return 'done'; } settle(requestId, 'failed', 'DESKTOP_DID_NOT_START'); return 'unreachable'; }
      if (age > INBOX_TURN_MAX_MS) { settle(requestId, 'done'); return 'done'; }
      return 'queued';
    },
    // The member answered in the group: its delivered turn did its work, whatever the presence file says next.
    replied: (sessionId, requestId) => { if (row(requestId)) settle(requestId, 'done'); else inner.replied?.(sessionId, requestId); },
    // An inbox message cannot be taken back. Its row stays as the receipt.
    withdraw: (sessionId, requestId) => { if (!row(requestId)) inner.withdraw(sessionId, requestId); },
    turn: (sessionId, requestId) => row(requestId) ? null : inner.turn(sessionId, requestId),
    // Group Stop never stops a turn in his open Desktop chat: the wake is cancelled, the chat is his.
    stop: (sessionId, requestId) => row(requestId) ? false : inner.stop?.(sessionId, requestId) ?? false,
    error: (sessionId, requestId) => row(requestId)?.error ?? inner.error?.(sessionId, requestId) ?? null,
    delivery: (sessionId, requestId) => {
      const delivery = row(requestId);
      if (delivery) return delivery.state === 'failed' ? { delivered: false, code: delivery.error ?? 'INBOX_WRITE_FAILED', via: 'inbox' } : { delivered: true, code: null, via: 'inbox' };
      return inner.delivery?.(sessionId, requestId) ?? { delivered: true, code: null, via: 'board' };
    },
  };
}
