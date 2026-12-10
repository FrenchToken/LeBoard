import type { InputRequest, QuestionAnswerDelivery } from '../../shared/attention';
import type { PersonalAgentSnapshot, PersonalRole } from '../../shared/personal-agents';
import { RAW_ID } from '../../shared/work-areas';
import { answerRoutes } from './attention';
import { roleSessionId } from './personalAgents';

export type AskerProvider = 'claude' | 'codex' | 'gemini' | 'other';

export function askerProviderOf(sessionId: string, asker?: { provider?: string } | null): AskerProvider {
  const p = asker?.provider?.toLowerCase();
  if (p === 'claude' || p === 'codex' || p === 'gemini') return p;
  if (sessionId.startsWith('claude:')) return 'claude';
  if (sessionId.startsWith('codex:')) return 'codex';
  if (sessionId.startsWith('gemini:')) return 'gemini';
  return 'other';
}

const PROVIDER_DISPLAY: Record<AskerProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  other: 'Agent',
};

const ROLE_DISPLAY_EN: Record<string, string> = {
  coach: 'Coach',
  tutor: 'Tutor',
  editor: 'Editor',
  newsroom: 'Newsroom',
  manager: 'Manager',
};

/**
 * Formats a clean human-readable sender label for an Inbox card or list row.
 * Never leaks raw `provider:<uuid>` session IDs (e.g. `gemini:97a66201-...` -> `Tutor · Gemini` or `Gemini`).
 */
export function formatAskerBadge(
  request: Pick<InputRequest, 'asker'>,
  asker: { provider?: string } | null,
  resolvedName: string | null,
  roleLabel?: string | null,
): { label: string; role: string | null; provider: AskerProvider; providerLabel: string } {
  const provider = askerProviderOf(request.asker.sessionId, asker);
  const providerLabel = PROVIDER_DISPLAY[provider];
  const rawRole = request.asker.role ?? null;
  const role = roleLabel ?? (rawRole ? ROLE_DISPLAY_EN[rawRole] ?? rawRole : null);
  const cleaned = resolvedName?.trim() ?? '';
  const looksRawId = !cleaned || RAW_ID.test(cleaned);

  if (role) {
    const label = provider !== 'other' ? `${role} · ${providerLabel}` : role;
    return { label, role, provider, providerLabel };
  }
  if (!looksRawId) {
    return { label: cleaned, role: null, provider, providerLabel };
  }
  return { label: providerLabel, role: null, provider, providerLabel };
}

/*
 * The line under a question card: where an answer goes before you send it,
 * then how far it got. Only the board's receipts move it forward: a saved
 * answer is not a read one, and a finished wakeup is not a read either
 * (docs/api.md, "Role wakeups after question answers").
 */

/**
 * The Coach or the Tutor, when it asked this card from its exact native
 * identity. Never from a displayed name: another chat called "Coach" is not it.
 */
export function authorRole(request: InputRequest, agents: readonly PersonalAgentSnapshot[] | null): PersonalRole | null {
  const delivered = request.answer?.roleDelivery?.role;
  if (delivered) return delivered;
  return agents?.find(agent => roleSessionId(agent) === request.asker.sessionId)?.role ?? null;
}

/** Native acceptance is separate from the requesting tool's collection receipt. */
export function chatDeliveryOf(answer: InputRequest['answer']): QuestionAnswerDelivery | null {
  return answer?.delivery ?? null;
}

export type Destination =
  | 'wakes' | 'waits' | 'checks' | 'sendsToChat' | 'bridge' | 'viaParent'
  | 'read' | 'queued' | 'running' | 'done' | 'uncertain' | 'notRead'
  | 'chatSending' | 'chatQueued' | 'chatWaits' | 'chatDelivered' | 'chatBlocked' | 'chatUncertain'
  | 'chatOpenInDesktop' | 'chatRelayed' | 'chatUnavailable' | 'chatIdentity' | 'chatWaitExpired' | 'chatPasteAmbiguous' | 'chatWaitsDesktop';

const CHAT_DESTINATION: Record<QuestionAnswerDelivery['state'], Destination> = {
  pending: 'chatSending',
  sending: 'chatSending',
  queued: 'chatQueued',
  delivered: 'chatDelivered',
  blocked: 'chatBlocked',
  uncertain: 'chatUncertain',
};

/** A role that takes its wakeup now; paused, off or unconfirmed ones keep it queued. */
export const roleTakesWakeup = (agent: PersonalAgentSnapshot | null) => agent?.status === 'idle' || agent?.status === 'running';

/**
 * What the line says, or null when the card already says it another way
 * (closed without an answer, or answered only in its native app).
 * `wakes` is offered only where the server wakes the role: a board question
 * answered through the tool route by a role that is running.
 * Any other agent's board question on the tool route is also sent to its chat.
 */
export function destinationOf(request: InputRequest, role: PersonalRole | null, roleAwake: boolean): Destination | null {
  const answer = request.answer;
  if (answer) {
    // Collected stays the only read receipt, whatever the chat send says.
    if (answer.collected) return 'read';
    const delivery = answer.roleDelivery;
    // A newer turn took over the delivery: for the reader it is still on its way.
    if (delivery) return delivery.state === 'completed' ? 'done' : delivery.state === 'superseded' || delivery.state === 'filtered' ? 'queued' : delivery.state;
    // The Coach and the Tutor keep their own receipts; the chat send is for other agents.
    const chat = role ? null : chatDeliveryOf(answer);
    // Claude Desktop holds the asking chat: not delivered, said plainly, with Retry and Copy.
    if (chat?.state === 'blocked' && chat.code === 'ANSWER_OPEN_IN_DESKTOP') return 'chatOpenInDesktop';
    // #425: the asking chat can no longer be read or found (its history is gone): opening it cannot help.
    if (chat?.state === 'blocked' && chat.code === 'ANSWER_CHAT_UNREADABLE') return 'chatUnavailable';
    // Two chats claim the card, or the asker's identity moved: the Board sends to neither (#425, Sol review).
    if (chat?.state === 'blocked' && chat.code === 'ANSWER_IDENTITY_CHANGED') return 'chatIdentity';
    // A paste of his answer is in the chat, but it cannot be tied to this card (the same words answer another card there).
    if (chat?.state === 'blocked' && chat.code === 'ANSWER_CHAT_AMBIGUOUS') return 'chatPasteAmbiguous';
    // An agent relayed it by hand, and the Board found it in the asking chat.
    if (chat?.state === 'delivered' && chat.relay) return 'chatRelayed';
    // #425: the Board stopped waiting for a busy Desktop chat. Nothing sends it by itself now; it may still go with the
    // chat's next message, and a proof then turns this card to Sent.
    if (chat?.state === 'queued' && chat.code === 'NATIVE_DESKTOP_WAIT_EXPIRED') return 'chatWaitExpired';
    // Claude Desktop is finishing a turn there: main waits at most 10 minutes (DESKTOP_FINISH_WAIT_MS), then stops waiting.
    if (chat?.state === 'queued' && (chat.code === 'NATIVE_TURN_RUNNING' || chat.code === 'NATIVE_PROMPT_PENDING' || chat.code === 'NATIVE_BACKGROUND_WORK')) return 'chatWaitsDesktop';
    // Queued with a reason: nothing has started, and something holds its chat.
    if (chat) return chat.state === 'queued' && chat.code ? 'chatWaits' : CHAT_DESTINATION[chat.state];
    return 'notRead';
  }
  if (request.closed) return null;
  const route = answerRoutes(request)[0];
  if (!route) return null;
  if (route.kind === 'via-parent') return 'viaParent';
  if (route.kind === 'bridge') return 'bridge';
  if (route.kind === 'tool-response' && request.origin === 'board-tool') return role ? (roleAwake ? 'wakes' : 'waits') : 'sendsToChat';
  return 'checks';
}

/**
 * #425: one delivery state for everything on the card that speaks of the answer (the line, the receipt's summary, the
 * part buttons). « Sent » needs a proof: a delivered send, a relay found in the chat, or a finished role turn.
 */
export type Delivery = 'saved' | 'queued' | 'sent' | 'read' | 'not-delivered';
export const NOT_DELIVERED: ReadonlySet<Destination> = new Set(['chatOpenInDesktop', 'chatBlocked', 'chatUnavailable', 'chatIdentity', 'chatWaitExpired', 'chatPasteAmbiguous']);
export function deliveryOf(key: Destination | null): Delivery | null {
  if (key === null) return null;
  if (key === 'read') return 'read';
  if (key === 'chatDelivered' || key === 'chatRelayed') return 'sent';
  if (key === 'chatQueued' || key === 'chatWaits' || key === 'chatWaitsDesktop' || key === 'queued') return 'queued';
  if (NOT_DELIVERED.has(key)) return 'not-delivered';
  if (key === 'chatSending' || key === 'running' || key === 'done' || key === 'uncertain' || key === 'chatUncertain' || key === 'notRead') return 'saved';
  return null;
}
