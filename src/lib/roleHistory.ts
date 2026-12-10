import type { TranscriptMessage } from '../../shared/contracts';
import type { NativeDestination, NativeProvider, NativeSessionIntegration } from '../../shared/native-chat';
import type { PersonalAgentSnapshot, PersonalRole } from '../../shared/personal-agents';

/*
 * A main role is one always-on chat. Its whole saved history is read as one, older records included; each message
 * still carries the native record it came from (`segment`), as technical provenance only: it scopes "seen" and keeps
 * a reader's activity runs apart, and is never a conversation to choose. Nothing here merges model context or native
 * files. Pure, so the rules (the chat's key and address, what counts as "seen", what opening may do) can be tested
 * without a page.
 */

/**
 * What keys a role's one chat (its history, its cache and its reader), the same on its page and in the side panel:
 * the role and the native conversation the server binds it to now (`sessionId`, e.g. `claude:<nativeId>`). Day after
 * day it stays the same key. An explicit rebind to another conversation is a new key: what was shown of the previous
 * one is never displayed again, nor merged with the new history as a pending page (`historyScope: 'current'`).
 */
export const roleHistoryKey = (role: PersonalRole, sessionId: string) => `role-history:${role}:${sessionId}`;

/**
 * A role page's own address for any address that reached it: an old `?segment=` (a link to one of its earlier
 * conversations) is dropped, every other parameter and the hash (`#reply`) are kept. Applying it twice changes nothing,
 * so a replace with it can never loop.
 */
export function canonicalRoleLocation(href: string): string {
  const url = new URL(href, 'http://local.invalid');
  url.searchParams.delete('segment');
  return `${url.pathname}${url.search}${url.hash}`;
}

/** One native conversation of the role, as the aggregate history tags each of its messages (the shared contract). */
export type RoleHistorySegment = NonNullable<TranscriptMessage['segment']>;

/** The segment a message comes from; null for a single-conversation read (no tag) or a malformed one. */
export function segmentOf(message: TranscriptMessage | null | undefined): RoleHistorySegment | null {
  const segment = message?.segment;
  return segment && typeof segment.nativeId === 'string' && segment.nativeId && (segment.provider === 'claude' || segment.provider === 'codex') ? segment : null;
}

/**
 * One native conversation's identity: provider and native ID together (a sessionId may be spelled differently by two
 * reads). Two providers with the same UUID stay two conversations.
 */
export const nativeIdentity = (provider: NativeProvider, nativeId: string) => `${provider}:${nativeId}`;
export const segmentIdentity = (segment: RoleHistorySegment) => nativeIdentity(segment.provider, segment.nativeId);

/** The identity of the conversation a message comes from; '' when it carries no segment. */
export const segmentKey = (message: TranscriptMessage | null | undefined) => {
  const segment = segmentOf(message);
  return segment ? segmentIdentity(segment) : '';
};

/** `provider:UUID` read back from a board session ID; null for anything else. */
export function identityOfSession(sessionId: string): string | null {
  const match = /^(claude|codex):(.+)$/.exec(sessionId);
  return match ? nativeIdentity(match[1] as NativeProvider, match[2]) : null;
}

/**
 * Where a segment begins: `next` is tagged and `previous` (the message just before it, or null at the start of what
 * is held) belongs to another native conversation, or to none. Null when `next` continues the same one.
 */
export function segmentStart(previous: TranscriptMessage | null, next: TranscriptMessage): { segment: RoleHistorySegment; previous: RoleHistorySegment | null } | null {
  const segment = segmentOf(next);
  if (!segment) return null;
  const before = segmentOf(previous);
  if (before && segmentIdentity(before) === segmentIdentity(segment)) return null;
  return { segment, previous: before };
}


/* ───────────── Seen ───────────── */

const normalized = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * The role's latest reply is on screen: a reply of the role in that reply's own native conversation carries its text
 * (whole, or its stored start when the message was cut). The same words in another conversation (another native ID,
 * or the same ID under another provider) never count.
 * `untagged`: the identity (`provider:nativeId`) of messages without a segment tag (an exact read of one conversation), or null.
 */
export function replyShownInSegment(messages: TranscriptMessage[], reply: { provider: NativeProvider; nativeId: string; text: string }, untagged: string | null): boolean {
  const wanted = normalized(reply.text);
  if (!wanted || !reply.nativeId) return false;
  const own = nativeIdentity(reply.provider, reply.nativeId);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'assistant' || message.activity) continue;
    const from = segmentKey(message) || untagged;
    if (from !== own) continue;
    const shown = normalized(message.text);
    if (shown === wanted || (message.contentTruncated && shown.length >= 40 && wanted.startsWith(shown))) return true;
  }
  return false;
}

/* ───────────── Opening the native conversation ───────────── */

/**
 * A managed role whose own turn is running (or due for a retry), or unconfirmed. Running: no second native writer
 * is started (showing an owner that is already open stays possible). Unconfirmed: the server alone says whether the
 * process is gone and opening is allowed; the board never blanket-refuses it.
 */
export function roleTurnBusy(agent: PersonalAgentSnapshot): 'running' | 'uncertain' | null {
  if (agent.mode !== 'managed') return null;
  if (agent.status === 'uncertain' || agent.runs.some(run => run.status === 'uncertain')) return 'uncertain';
  if (agent.status === 'running' || agent.retry || agent.lastRun?.status === 'running' || agent.lastRun?.status === 'retrying') return 'running';
  return null;
}

/** What is known about the native integration of the role's current conversation. */
export type RoleOpenSource =
  | { state: 'ready'; snapshot: NativeSessionIntegration }
  | { state: 'checking' }
  /** The server has no native integration route (404): said, never hidden. */
  | { state: 'unsupported' }
  | { state: 'unreadable' };

/** Why a destination is off. `server`: the destination's own `reason` code (may be null). */
export type RoleOpenBlock = 'checking' | 'unsupported' | 'unreadable' | 'role-running' | 'server';

export interface RoleOpenChoice {
  target: NativeDestination;
  kind: 'show' | 'open' | 'handoff' | null;
  enabled: boolean;
  block: RoleOpenBlock | null;
  /** The server's code when it turned this destination off. */
  reason: string | null;
  when: 'now' | 'after-turn';
  /** Opening it pauses the role's automation (manual mode); its queue (and any unconfirmed run) stays as it is. */
  handsOver: boolean;
  /** The role's last turn is unconfirmed: opening neither confirms, retries, replays nor stops it. */
  unconfirmed: boolean;
}

/** The provider's app first, then iTerm2: the order the role's open menu lists them. */
export const ROLE_TARGETS: readonly NativeDestination[] = ['desktop', 'iterm'];

/**
 * Each place the role's current conversation can be opened, from the server's snapshot and the role's own state.
 * `nativeTurn`: a board-owned native turn runs in it (a handoff then waits for it, never interrupts it).
 */
export function roleOpenChoices(agent: PersonalAgentSnapshot, source: RoleOpenSource, nativeTurn: boolean): RoleOpenChoice[] {
  const busy = roleTurnBusy(agent);
  return ROLE_TARGETS.map(target => {
    const base = { target, when: 'now' as const, unconfirmed: busy === 'uncertain' };
    if (source.state !== 'ready') return { ...base, kind: null, enabled: false, block: source.state, reason: null, handsOver: false };
    const place = source.snapshot.destinations[target];
    const handsOver = agent.mode === 'managed' && place.kind !== 'show';
    // A running role turn: never a second writer. Bringing forward a window that already holds it is not one.
    if (busy === 'running' && place.kind !== 'show') return { ...base, kind: place.kind, enabled: false, block: 'role-running', reason: null, handsOver };
    if (!place.enabled) return { ...base, kind: place.kind, enabled: false, block: 'server', reason: place.reason, handsOver };
    const when = place.kind === 'handoff' && nativeTurn && busy === null ? 'after-turn' as const : 'now' as const;
    return { ...base, kind: place.kind, enabled: true, block: null, reason: null, when, handsOver };
  });
}

/** The provider the native conversation is labelled with: the snapshot's own when it says one. */
export const roleProvider = (snapshot: NativeSessionIntegration | null | undefined): NativeProvider => snapshot?.provider ?? 'claude';
