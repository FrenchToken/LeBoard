// Groups (#194 + WhatsApp T3 Groups with Altitude · Depth · Range).
// The code keeps the word `rooms`; the interface says "Group" / "Groupe".
export type RoomSender = { kind: 'owner' } | { kind: 'session'; sessionId: string } | { kind: 'board' };
export type RoomWakeState = 'pending' | 'sending' | 'queued' | 'read' | 'done' | 'unreachable' | 'uncertain' | 'cancelled';
export type RoomProvider = 'claude' | 'codex' | 'gemini' | 'other';

/**
 * Shared group charter grounded in Felix Rieseberg's Altitude · Depth · Range framework:
 * - altitude: the real outcome aimed at, above the literal task
 * - depth: raw source material, files, commands, and expert methods to work from
 * - judge: outside verification (tests, browser, metrics, counter-example) — never self-grading
 * - range: cross-disciplinary lenses or operating rules for the crew
 */
export interface RoomCharter {
  altitude: string | null;
  depth: string | null;
  judge: string | null;
  range: string | null;
}

export interface RoomMember {
  sessionId: string;
  mainSessionId: string | null;
  joinMode: 'fork' | 'direct';
  joinState: 'preparing' | 'ready' | 'failed';
  joinError: string | null;
  provider: RoomProvider;
  cursorSeq: number;
  name: string;
  handle: string;
  /** Optional cross-disciplinary role / lens in the group (e.g. "Architect", "Skeptic", "Outside Judge"). */
  role: string | null;
  /** Optional model slug for T3 members (e.g. "claude-opus-4-6", "gpt-5.4"). */
  model: string | null;
  joinedAt: string;
  wake: RoomWakeState | null;
  /** `not-delivered`: the last message never reached the member's session; `turnError` says why, and Retry sends it again. */
  turn: 'idle' | 'thinking' | 'needs-input' | 'failed' | 'not-delivered';
  turnError: string | null;
  /** Live streaming reply text while a T3 member is actively answering. Filled by GET /api/rooms/:id only; null elsewhere. */
  streamingText: string | null;
  chatPath: string | null;
  conclusion: 'pending' | 'sent' | 'not-delivered' | null;
  /** The exact prompt of this member's most recent sent turn. Filled by GET /api/rooms/:id only; null elsewhere. */
  lastPrompt: string | null;
  /** Place in the speaking order (0 first). Round mode wakes members in this order. */
  position: number;
  /** A muted member is skipped by the round and by mentions. */
  muted: boolean;
  /** When this member last posted a chat message in the group, or null. */
  lastReplyAt: string | null;
}
export type RoomTurnMode = 'free' | 'round';
/** An agent raised its hand: the group waits for Owner's answer. */
export interface RoomNeedsYou { sessionId: string; question: string; messageId: string; cardId: string | null; at: string }
export interface RoomMessage {
  seq: number;
  id: string;
  roomId: string;
  from: RoomSender;
  kind: 'chat' | 'notice';
  text: string;
  mentions: string[];
  createdAt: string;
  requestId: string;
  wakes: { sessionId: string; state: RoomWakeState }[];
  /** This message is an agent's hand-raise question (needs you). */
  needsYou?: boolean;
  /** WhatsApp-style reply reference to an earlier message sequence number in this group. */
  replyToSeq?: number | null;
}
export interface RoomSummary {
  id: string;
  title: string;
  goal: string | null;
  charter: RoomCharter;
  decisions: string[];
  decisionsRevision: number;
  status: 'open' | 'closing' | 'closed';
  closedAt: string | null;
  conclusion: string | null;
  pausedReason: string | null;
  members: RoomMember[];
  /** 'free': only a mention wakes an agent. 'round': each agent answers once, in member order. */
  turnMode: RoomTurnMode;
  /** Agent messages since the last human message; the group pauses at `agentPostLimit`. */
  agentPosts: number;
  agentPostLimit: number;
  /** Round mode: the member whose turn it is now, or null when no round runs. */
  speakingSessionId: string | null;
  /** Round mode: who speaks after the current member, or who starts the next round. Null in free mode. */
  nextSessionId: string | null;
  needsYou: RoomNeedsYou | null;
  /** Compact WhatsApp-style rail preview of the latest chat message. */
  lastMessagePreview?: string | null;
  lastMessageAt?: string | null;
  messageCount?: number;
}
export interface RoomDetail extends RoomSummary {
  messages: RoomMessage[];
  hasMore: boolean;
}
export interface RoomForks { fork(sessionId: string, title: string): Promise<{ sessionId: string }> }
export type RoomJoin = 'fork' | 'direct';
export interface RoomCreateMemberInput {
  sessionId: string;
  join: RoomJoin;
  role?: string | null;
  name?: string | null;
  provider?: RoomProvider | null;
  model?: string | null;
}
export interface RoomCreateInput {
  firstMessage?: string;
  title: string;
  goal?: string | null;
  charter?: Partial<RoomCharter> | null;
  mode?: RoomTurnMode;
  members: RoomCreateMemberInput[];
  requestId: string;
}
export interface RoomPostInput { text: string; requestId: string; replyToSeq?: number | null }
export const ROOM_PAUSED_BY_YOU = 'paused-by-you';
export const ROOM_NEEDS_YOU_PREFIX = 'needs-you:';
export interface RoomDecisionsInput { decisions: string[]; revision: number }
export interface RoomGoalInput { goal: string | null }
export interface RoomCharterInput {
  altitude?: string | null;
  depth?: string | null;
  judge?: string | null;
  range?: string | null;
}
export interface RoomCloseInput { conclusion: string; requestId: string }
export interface RoomSpawnMemberInput {
  projectId: string;
  title: string;
  role?: string | null;
  provider?: string | null;
  model?: string | null;
  instanceId?: string | null;
  runtimeMode?: 'approval-required' | 'full-access';
  orientation?: string | null;
}
