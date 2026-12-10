// Real T3 Code transport for La Régie agent groups.
// Dispatches group turns straight into live T3 Code threads (Claude, Codex, Gemini/Antigravity),
// streams replies in real time, tracks approval waits, and prevents capturing stale pre-send replies.

import type { T3MessageRow, T3NoticeRow, T3ThreadView, T3Timeline } from '../shared/t3-chat';
import type { RoomDelivery, RoomTransport, RoomTurn } from './rooms';

export const T3_ROOM_SESSION_PREFIX = 't3:';
export const T3_WAKE_TIMEOUT_MS = 10 * 60_000;

export function isT3RoomSessionId(sessionId: string): boolean {
  return sessionId.startsWith(T3_ROOM_SESSION_PREFIX) && sessionId.length > T3_ROOM_SESSION_PREFIX.length;
}

export function t3ThreadIdFromRoomSession(sessionId: string): string {
  return isT3RoomSessionId(sessionId) ? sessionId.slice(T3_ROOM_SESSION_PREFIX.length) : sessionId;
}

export interface T3RoomHub {
  snapshot(threadId: string): Promise<T3ThreadView>;
  subscribe(threadId: string, listener: (view: T3ThreadView) => void, onEnd?: () => void): () => void;
  sendMessage(
    threadId: string,
    input: { text: string; dispatchMode?: 'start_immediately' | 'queue_after_active' | 'steer_active' },
  ): Promise<{ ok: true; threadId: string; messageId: string }>;
  stopThread(threadId: string): Promise<{ ok: true; threadId: string }>;
}

interface TrackedT3Wake {
  wakeId: string;
  sessionId: string;
  threadId: string;
  sentAtMs: number;
  baselineMessageIds: Set<string>;
  baselineNoticeIds: Set<string>;
  baselineRowCount: number;
  sentUserMessageId: string | null;
  sawOurUserMessage: boolean;
  sawActiveRunAfterSend: boolean;
  wakeStatus: 'queued' | 'done' | 'unreachable' | 'uncertain';
  turn: RoomTurn;
  errorCode: string | null;
  unsubscribe: (() => void) | null;
}

function collectExistingMessageIds(timeline: T3Timeline | null): { messages: Set<string>; notices: Set<string>; rowCount: number } {
  const messages = new Set<string>();
  const notices = new Set<string>();
  if (!timeline) return { messages, notices, rowCount: 0 };
  for (const row of timeline.rows) {
    if (row.kind === 'message') messages.add(row.id);
    else if (row.kind === 'notice') notices.add(row.id);
  }
  return { messages, notices, rowCount: timeline.rows.length };
}

/**
 * Inspects a live T3 timeline strictly AFTER our dispatched user message (or strictly after baseline rows
 * when the engine hasn't echoed the exact client messageId yet).
 * Known-bad control invariant: assistant messages that existed before this wake are NEVER captured.
 */
function inspectPostSendRows(
  wake: TrackedT3Wake,
  timeline: T3Timeline,
): {
  foundUserMessage: boolean;
  assistantMessages: T3MessageRow[];
  errorNotice: T3NoticeRow | null;
} {
  let startIdx = -1;
  if (wake.sentUserMessageId) {
    startIdx = timeline.rows.findIndex(row => row.kind === 'message' && row.id === wake.sentUserMessageId);
  }
  let foundUserMessage = startIdx >= 0;
  let sliceStart = foundUserMessage ? startIdx + 1 : wake.baselineRowCount;

  // Fallback: if T3 normalized the user message ID on the wire, detect any brand-new user message after baseline.
  if (!foundUserMessage) {
    for (let i = 0; i < timeline.rows.length; i++) {
      const row = timeline.rows[i]!;
      if (row.kind === 'message' && row.role === 'user' && !wake.baselineMessageIds.has(row.id)) {
        foundUserMessage = true;
        sliceStart = i + 1;
        break;
      }
    }
  }

  const assistantMessages: T3MessageRow[] = [];
  let errorNotice: T3NoticeRow | null = null;
  for (let i = Math.max(0, sliceStart); i < timeline.rows.length; i++) {
    const row = timeline.rows[i]!;
    if (row.kind === 'message' && row.role === 'assistant' && !wake.baselineMessageIds.has(row.id)) {
      assistantMessages.push(row);
    } else if (row.kind === 'notice' && row.level === 'error' && !wake.baselineNoticeIds.has(row.id)) {
      errorNotice = row;
    }
  }
  return { foundUserMessage, assistantMessages, errorNotice };
}

function joinAssistantReply(messages: readonly T3MessageRow[]): string {
  const parts = messages.map(m => m.text.trim()).filter(Boolean);
  if (parts.length === 0) return '';
  return parts[parts.length - 1]!;
}

export interface T3RoomTransportOptions {
  getHub: () => T3RoomHub | null;
  onUpdate?: () => void;
  clock?: () => number;
  timeoutMs?: number;
  demo?: boolean;
}

/**
 * RoomTransport for `t3:<threadId>` group members.
 * Uses T3ThreadHub's live RPC + event stream so any Claude, Codex, or Gemini T3 thread
 * receives incremental group context and streams its reply straight back into the WhatsApp group.
 */
export class T3RoomTransport implements RoomTransport {
  private wakes = new Map<string, TrackedT3Wake>();
  private clock: () => number;
  private timeoutMs: number;
  private getHub: () => T3RoomHub | null;
  private onUpdate: () => void;
  private demo: boolean;

  constructor(options: T3RoomTransportOptions) {
    this.getHub = options.getHub;
    this.onUpdate = options.onUpdate ?? (() => undefined);
    this.clock = options.clock ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? T3_WAKE_TIMEOUT_MS;
    this.demo = options.demo ?? false;
  }

  async wake(sessionId: string, text: string, requestId: string): Promise<'queued' | 'delivered' | 'unreachable' | 'uncertain'> {
    const existing = this.wakes.get(requestId);
    if (existing) {
      return existing.wakeStatus === 'done' ? 'queued' : existing.wakeStatus;
    }
    if (this.demo || !isT3RoomSessionId(sessionId)) return 'unreachable';
    const hub = this.getHub();
    if (!hub) return 'unreachable';

    const threadId = t3ThreadIdFromRoomSession(sessionId);
    let baseline: T3ThreadView;
    try {
      baseline = await hub.snapshot(threadId);
    } catch {
      return 'unreachable';
    }
    if (baseline.engine.state !== 'connected' || !baseline.timeline) {
      const errCode = baseline.engine.state === 'not-connected' ? `T3_${baseline.engine.reason.toUpperCase().replace(/-/g, '_')}` : 'T3_THREAD_NOT_FOUND';
      this.recordImmediateFailure(requestId, sessionId, threadId, 'unreachable', errCode);
      return 'unreachable';
    }

    const base = collectExistingMessageIds(baseline.timeline);
    const tracked: TrackedT3Wake = {
      wakeId: requestId,
      sessionId,
      threadId,
      sentAtMs: this.clock(),
      baselineMessageIds: base.messages,
      baselineNoticeIds: base.notices,
      baselineRowCount: base.rowCount,
      sentUserMessageId: null,
      sawOurUserMessage: false,
      sawActiveRunAfterSend: false,
      wakeStatus: 'queued',
      turn: { status: 'starting', reply: '', error: null },
      errorCode: null,
      unsubscribe: null,
    };
    this.wakes.set(requestId, tracked);

    // Subscribe BEFORE dispatching so fast replies can never be missed.
    tracked.unsubscribe = hub.subscribe(
      threadId,
      view => this.handleView(tracked, view),
      () => this.handleStreamEnd(tracked),
    );

    const dispatchMode = baseline.timeline.working ? 'queue_after_active' : 'start_immediately';
    try {
      const sent = await hub.sendMessage(threadId, { text, dispatchMode });
      tracked.sentUserMessageId = sent.messageId;
    } catch (error) {
      this.cleanupSub(tracked);
      const msg = error instanceof Error ? error.message : String(error);
      const code = msg.includes('READ_ONLY') || msg.includes('read-only')
        ? 'T3_READ_ONLY_TOKEN'
        : msg.includes('AUTH')
          ? 'T3_AUTH_REFUSED'
          : 'T3_SEND_FAILED';
      tracked.wakeStatus = 'unreachable';
      tracked.errorCode = code;
      tracked.turn = { status: 'failed', reply: '', error: code };
      return 'unreachable';
    }

    // Re-check latest snapshot once messageId is known in case events arrived synchronously during sendMessage.
    void hub.snapshot(threadId).then(view => this.handleView(tracked, view)).catch(() => undefined);
    return 'queued';
  }

  status(_sessionId: string, requestId: string): 'queued' | 'done' | 'unreachable' | 'uncertain' | 'missing' {
    const tracked = this.wakes.get(requestId);
    if (!tracked) return 'missing';
    if (tracked.wakeStatus === 'queued' && this.clock() - tracked.sentAtMs >= this.timeoutMs) {
      this.cleanupSub(tracked);
      tracked.wakeStatus = 'done';
      tracked.errorCode = 'T3_TURN_TIMEOUT';
      tracked.turn = { status: 'failed', reply: tracked.turn.reply, error: 'T3_TURN_TIMEOUT' };
    }
    return tracked.wakeStatus;
  }

  withdraw(_sessionId: string, requestId: string): void {
    const tracked = this.wakes.get(requestId);
    if (!tracked) return;
    this.cleanupSub(tracked);
    if (tracked.wakeStatus === 'queued') {
      tracked.wakeStatus = 'done';
      tracked.turn = { status: 'interrupted', reply: tracked.turn.reply, error: 'ROOM_WITHDRAWN' };
    }
  }

  turn(_sessionId: string, requestId: string): RoomTurn | null {
    return this.wakes.get(requestId)?.turn ?? null;
  }

  async stop(sessionId: string, requestId: string): Promise<boolean> {
    const tracked = this.wakes.get(requestId);
    const hub = this.getHub();
    if (!hub || !isT3RoomSessionId(sessionId)) return false;
    const threadId = t3ThreadIdFromRoomSession(sessionId);
    if (tracked) {
      this.cleanupSub(tracked);
      tracked.wakeStatus = 'done';
      tracked.turn = { status: 'interrupted', reply: tracked.turn.reply, error: 'NATIVE_INTERRUPTED' };
    }
    try {
      await hub.stopThread(threadId);
      this.onUpdate();
      return true;
    } catch {
      return false;
    }
  }

  error(_sessionId: string, requestId: string): string | null {
    return this.wakes.get(requestId)?.errorCode ?? null;
  }

  delivery(_sessionId: string, requestId: string): RoomDelivery {
    const tracked = this.wakes.get(requestId);
    if (!tracked || tracked.wakeStatus === 'unreachable') {
      return { delivered: false, code: tracked?.errorCode ?? 'T3_UNREACHABLE', via: 'board' };
    }
    return { delivered: true, code: null, via: 'board' };
  }

  dispose(): void {
    for (const tracked of this.wakes.values()) this.cleanupSub(tracked);
    this.wakes.clear();
  }

  private recordImmediateFailure(
    wakeId: string,
    sessionId: string,
    threadId: string,
    status: 'unreachable' | 'uncertain',
    code: string,
  ) {
    this.wakes.set(wakeId, {
      wakeId,
      sessionId,
      threadId,
      sentAtMs: this.clock(),
      baselineMessageIds: new Set(),
      baselineNoticeIds: new Set(),
      baselineRowCount: 0,
      sentUserMessageId: null,
      sawOurUserMessage: false,
      sawActiveRunAfterSend: false,
      wakeStatus: status,
      turn: { status: 'failed', reply: '', error: code },
      errorCode: code,
      unsubscribe: null,
    });
  }

  private cleanupSub(tracked: TrackedT3Wake) {
    if (tracked.unsubscribe) {
      try { tracked.unsubscribe(); } catch { /* ignore */ }
      tracked.unsubscribe = null;
    }
  }

  private handleStreamEnd(tracked: TrackedT3Wake) {
    tracked.unsubscribe = null;
    if (tracked.wakeStatus !== 'queued') return;
    if (tracked.turn.reply.trim()) {
      tracked.wakeStatus = 'done';
      tracked.turn = { status: 'completed', reply: tracked.turn.reply.trim(), error: null };
    } else {
      tracked.wakeStatus = 'uncertain';
      tracked.errorCode = 'T3_STREAM_ENDED';
      tracked.turn = { status: 'uncertain', reply: '', error: 'T3_STREAM_ENDED' };
    }
    this.onUpdate();
  }

  private handleView(tracked: TrackedT3Wake, view: T3ThreadView) {
    if (tracked.wakeStatus !== 'queued') return;
    if (view.engine.state !== 'connected' || !view.timeline) {
      this.cleanupSub(tracked);
      tracked.wakeStatus = 'uncertain';
      tracked.errorCode = view.engine.state === 'not-connected' ? `T3_${view.engine.reason.toUpperCase().replace(/-/g, '_')}` : 'T3_THREAD_LOST';
      tracked.turn = { status: 'uncertain', reply: tracked.turn.reply, error: tracked.errorCode };
      this.onUpdate();
      return;
    }

    const timeline = view.timeline;
    const { foundUserMessage, assistantMessages, errorNotice } = inspectPostSendRows(tracked, timeline);
    if (foundUserMessage) tracked.sawOurUserMessage = true;
    if (tracked.sawOurUserMessage && timeline.working) tracked.sawActiveRunAfterSend = true;

    const latestReply = joinAssistantReply(assistantMessages);
    const anyStreaming = assistantMessages.some(m => m.streaming);

    if (timeline.waitingForApproval) {
      tracked.turn = { status: 'needs-input', reply: latestReply, error: null };
      this.onUpdate();
      return;
    }

    if (anyStreaming || (tracked.sawOurUserMessage && timeline.working)) {
      tracked.turn = { status: 'running', reply: latestReply, error: null };
      return;
    }

    // Settle only once our user message has been seen AND the run is no longer working.
    const readyToSettle =
      tracked.sawOurUserMessage &&
      !timeline.working &&
      !anyStreaming &&
      (assistantMessages.length > 0 || errorNotice !== null || tracked.sawActiveRunAfterSend);

    if (!readyToSettle) return;

    this.cleanupSub(tracked);
    tracked.wakeStatus = 'done';
    if (latestReply) {
      tracked.turn = { status: 'completed', reply: latestReply, error: null };
    } else if (errorNotice) {
      tracked.errorCode = errorNotice.text.slice(0, 160) || 'T3_TURN_FAILED';
      tracked.turn = { status: 'failed', reply: '', error: tracked.errorCode };
    } else {
      tracked.turn = { status: 'completed', reply: '', error: null };
    }
    this.onUpdate();
  }
}

/**
 * Routes `t3:<threadId>` room members to T3RoomTransport and keeps all legacy `claude:` / `codex:`
 * sessions on the existing native/Desktop inbox transport with zero behavior change.
 */
export function compositeRoomTransport(legacy: RoomTransport, t3: RoomTransport): RoomTransport {
  const pick = (sessionId: string) => (isT3RoomSessionId(sessionId) ? t3 : legacy);
  return {
    wake: (sessionId, text, requestId, envelope) => pick(sessionId).wake(sessionId, text, requestId, envelope),
    status: (sessionId, requestId) => pick(sessionId).status(sessionId, requestId),
    withdraw: (sessionId, requestId) => pick(sessionId).withdraw(sessionId, requestId),
    turn: (sessionId, requestId) => pick(sessionId).turn(sessionId, requestId),
    stop: (sessionId, requestId) => pick(sessionId).stop?.(sessionId, requestId) ?? false,
    error: (sessionId, requestId) => pick(sessionId).error?.(sessionId, requestId) ?? null,
    replied: (sessionId, requestId) => pick(sessionId).replied?.(sessionId, requestId),
    delivery: (sessionId, requestId) => pick(sessionId).delivery?.(sessionId, requestId) ?? { delivered: true, code: null, via: 'board' },
  };
}
