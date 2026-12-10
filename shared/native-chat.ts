import type { FromNote } from './page-notes';
export type NativeProvider = 'claude' | 'codex';
export type NativeDestination = 'desktop' | 'iterm';
/** Reserved: Claude's future qualified hook can offer `after-tool`. */
export type NativeChatDelivery = 'steer' | 'queue' | 'after-tool';
export interface NativePin {
  id: string; provider: NativeProvider; nativeId: string; desktopId: string | null;
  title: string; directory: string | null;
}
export interface NativePinsSnapshot {
  observedAt: string;
  pins: NativePin[];
  sources: { provider: NativeProvider; available: boolean; count: number; reason: string | null }[];
}
export interface NativePinsReceipt {
  requestId: string; imported: string[]; alreadyPinned: string[]; skippedArchived: string[];
  sources: NativePinsSnapshot['sources']; at: string;
}
export interface NativeChatQuestion {
  id: string; header: string; question: string; multiSelect: boolean;
  options: { label: string; description: string }[];
}
export interface NativeChatPrompt {
  id: string; turnId: string; kind: 'approval' | 'question' | 'form' | 'url';
  title: string; detail: string; toolName: string | null;
  command?: string;
  questions: NativeChatQuestion[];
  schema: Record<string, unknown> | null; url: string | null;
  decisions: ('allow' | 'deny' | 'cancel')[];
  allowForSession?: boolean;
  createdAt: string;
}
export interface NativeChatActivity {
  id: string; kind: 'tool' | 'status'; title: string; detail: string;
  status: 'running' | 'completed' | 'failed';
  files?: string[];
}
export interface NativeChatTurn {
  /** A room wake is agent mail, never a new human instruction or approval. */
  origin?: 'room';
  id: string; requestId: string; sessionId: string; nativeId: string; provider: NativeProvider;
  status: 'starting' | 'running' | 'needs-input' | 'stopping' | 'completed' | 'interrupted' | 'failed' | 'uncertain';
  text: string; reply: string; activity: NativeChatActivity[];
  startedAt: string; finishedAt: string | null; error: string | null;
  /** How many images came with the message. */
  images?: number;
  /** Your send closed the idle Claude Desktop process that held this thread before the turn started. */
  closedInClaude?: boolean;
  fromNote?: FromNote;
  /** Additional user messages in this turn. An unknown acknowledgement never becomes a queued send. */
  steers?: { id: string; text: string; createdAt: string; status: 'accepted' | 'uncertain'; images?: number }[];
}
/**
 * A message waiting, in order. Its `id` becomes the turn's request, so it can run only once.
 * `sending`: you sent it, so it goes by itself and shows in the thread. Otherwise it waits for the reply to end, or for you.
 */
export interface NativeChatQueued { id: string; text: string; images: string[]; sending?: boolean; canSendNow?: boolean; fromNote?: FromNote; turnId?: string }
export interface NativeChatCommand { name: string; description: string }
export interface NativeChatAttachment { id: string; mediaType: string; size: number }
export interface NativeChatOpenReceipt {
  requestId: string; target: NativeDestination; outcome: 'shown' | 'opened' | 'queued' | 'refused' | 'uncertain';
  code: string; at: string;
}
export interface NativeSessionIntegration {
  sessionId: string; provider: NativeProvider | null; nativeId: string | null;
  owner: 'board' | 'desktop' | 'terminal' | 'background' | 'none' | 'unknown';
  activated: boolean; canActivate: boolean; canSend: boolean; canStop: boolean; reason: string | null;
  historyRevision: string | null;
  settings: { model: string | null; effort: string | null; permissions: string | null } | null;
  title: { mode: 'native' | 'board-only'; enabled: boolean; reason: string | null };
  destinations: Record<NativeDestination, { enabled: boolean; kind: 'show' | 'open' | 'handoff'; reason: string | null }>;
  turn: NativeChatTurn | null; prompts: NativeChatPrompt[];
  handoff: NativeChatOpenReceipt | null;
  /** The next messages. They run by themselves after a reply that completed. `queueHold`: why they wait, for the thread or for you. */
  queue: NativeChatQueued[]; queueHold: string | null;
  /** Always returned by current servers. Absent on older servers: use Queue. */
  delivery?: NativeChatDelivery;
  /**
   * #321: messages the Board handed to the chat Claude Desktop holds open (its inbox), newest last. Their state is read from
   * the session transcript itself, never from a separate flag: `delivered` (sent, not in the transcript yet), `working` (the
   * transcript has your message and the turn has not ended), `replied` (the turn ended at `replyAt`).
   */
  deliveries?: NativeChatDeliveryState[];
  /**
   * #335: the message waits for Claude Desktop to finish its turn (queueHold NATIVE_TURN_RUNNING and kin); the Board then
   * takes the conversation over. The time it stops waiting, as an ISO date; null when it does not wait for Desktop.
   */
  holdUntil?: string | null;
  /** #335: "Send to Desktop" can hand a message to the chat Claude Desktop holds open, instead of running it here. */
  canSendToDesktop?: boolean;
}
export interface NativeChatDeliveryState {
  requestId: string; text: string; deliveredAt: string;
  state: 'delivered' | 'working' | 'replied'; replyAt: string | null;
}
/** What one message runs with, when you chose: the conversation's own settings otherwise. `attachments`: stored image IDs. */
/** `intervention` selects the Board note route in the client. It is removed before native dispatch. */
/** `delivery`: `queue` waits for the reply that runs; `desktop` hands the message to the chat Claude Desktop holds open (its inbox) instead of taking the conversation over (#335). */
export interface NativeChatSendOptions { intervention?: true; model?: string; effort?: string; attachments?: string[]; delivery?: 'queue' | 'desktop'; fromNote?: FromNote }
export interface NativeChatSendInput extends NativeChatSendOptions { requestId: string; text: string; expectedHistoryRevision: string }
export interface NativeChatQueueInput extends NativeChatSendOptions { requestId: string; text: string }
/** The Board holds your message on disk. What happens to it next is in the snapshot. */
export interface NativeChatSendReceipt { requestId: string; delivery?: NativeChatDelivery; outcome?: 'accepted' | 'uncertain'; turnId?: string }
export interface NativeChatAnswerInput {
  requestId: string; turnId: string; promptId: string;
  decision?: 'allow' | 'deny' | 'cancel'; answers?: Record<string, string[]>; content?: Record<string, unknown>;
  scope?: 'session';
}
export interface NativeChatOpenInput { requestId: string; target: NativeDestination; when: 'now' | 'after-turn' | 'stop' }
