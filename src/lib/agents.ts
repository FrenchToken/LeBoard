import { agentDisplayText } from '../../shared/agents-team';
import { systemText } from '../i18n/system';
import { privateName } from './privateName';
import type { AgentMessage, AgentSession, Provider } from '../../shared/contracts';
import type { Messages } from '../i18n/en';
import { toDate } from './format';
import { RAW_ID, providerConversation, readableThreadTitle } from '../../shared/work-areas';

type Reach = NonNullable<AgentSession['reachability']>['status'];
type Delivery = NonNullable<AgentMessage['delivery']>['state'];
export type Tone = 'ok' | 'neutral' | 'warn' | 'danger' | 'muted';

/* Tones are presentation; labels and hints come from the dictionaries (`t.reach`, `t.delivery`). */
export const REACH_TONE: Record<Reach, Tone> = {
  reachable: 'ok', 'wake-unavailable': 'warn', 'do-not-disturb': 'muted', paused: 'warn', 'not-registered': 'muted',
};

export const DELIVERY_TONE: Record<Delivery, Tone> = {
  published: 'neutral', queued: 'ok', retrieved: 'neutral', replied: 'ok', uncertain: 'warn', 'wake-unavailable': 'warn', held: 'muted', paused: 'warn', refused: 'danger', failed: 'danger',
};

export const isRegistered = (session: AgentSession) => Boolean(session.registration);

/*
 * Three independent axes, never merged into one status:
 * - presence: a local process holds the session (proof named by `presence.source`);
 * - channel: the session is registered on the project exchanges;
 * - activity: only the provider's raw `nativeSignal`, never inferred.
 * An open process does not mean the model is generating.
 */
export const isOpen = (session: AgentSession) => session.presence?.status === 'open';
/** Seen open by an earlier read and not since. Absence is not proof of closing. */
export const isUnconfirmed = (session: AgentSession) => session.presence?.status === 'unconfirmed';
export const isBackground = (session: AgentSession) => session.kind === 'background' || session.presence?.surface === 'background';

export const PROVIDER_ORDER: Provider[] = ['claude', 'codex', 'other'];

/** The identifier to show and copy: the provider's own when known. */
export function displayId(session: AgentSession, t: Messages): { label: string; value: string; native: boolean } {
  if (session.nativeId) return { label: t.agentsLib.idLabel.native, value: session.nativeId, native: true };
  if (session.bridgeId) return { label: t.agentsLib.idLabel.bridge, value: session.bridgeId, native: false };
  return { label: t.agentsLib.idLabel.board, value: session.id, native: false };
}

/** The value used for stable ordering; independent of the interface language. */
const sortId = (session: AgentSession) => session.nativeId ?? session.bridgeId ?? session.id;

/**
 * Stable order for open sessions: newest process first, then ID. Signals and
 * activity dates are left out on purpose, so a poll never reshuffles the cards.
 */
export function byStart(a: AgentSession, b: AgentSession): number {
  const start = (session: AgentSession) => toDate(session.presence?.startedAt ?? null)?.getTime() ?? 0;
  return start(b) - start(a) || sortId(a).localeCompare(sortId(b));
}

export function byLastSeen(a: AgentSession, b: AgentSession): number {
  const seen = (session: AgentSession) => toDate(session.presence?.observedAt ?? null)?.getTime() ?? 0;
  return seen(b) - seen(a) || sortId(a).localeCompare(sortId(b));
}

/** Channel registration, as a plain fact next to presence: neither hides the other. */
export function channelLabel(session: AgentSession, t: Messages): { text: string; tone: Tone; hint: string } {
  const status = session.reachability?.status;
  if (!session.registration) return { text: t.reach['not-registered'].label, tone: 'muted', hint: t.reach['not-registered'].hint };
  if (!status || status === 'not-registered') return { text: t.agentsLib.registered, tone: 'neutral', hint: systemText(session.reachability?.reason, t.locale) ?? t.agentsLib.registeredHint };
  const reach = t.reach[status];
  return { text: t.agentsLib.registeredWith(reach.label), tone: REACH_TONE[status], hint: systemText(session.reachability?.reason, t.locale) ?? reach.hint };
}

/** The provider's own name and title come first; the board registration name only when the provider gives none. */
export const nativeAgentName = (session: AgentSession) => {
  const name = readable(session.nativeName?.trim() || session.nativeTitle?.trim() || session.title.trim() || session.registration?.name || '');
  // Never an id as a name (#152 review): a fallback title such as "Codex · <id>" reads as "Codex conversation".
  return name && !RAW_ID.test(name) ? name : providerConversation(session.provider);
};

/**
 * A chat opened by agora starts with its long preamble, which the provider then uses as the title; name it by its
 * conversation instead ("Agora · Construction calendrier"). Any other title loses its file paths (#209).
 */
function readable(name: string): string {
  return readableThreadTitle(name).title;
}

/** A name you gave this chat on the board; never written to the native conversation. */
export const titleOverride = (session: AgentSession): string | null => session.preferences?.titleOverride?.trim() || null;
export const isRenamed = (session: AgentSession) => titleOverride(session) !== null;

/**
 * The one name every surface shows for a live chat: your board name when you
 * gave one, the native name otherwise. Dated records keep the text they stored.
 */
/** The native name as shown: through the name gate (lib/privateName). Search and comparisons keep nativeAgentName. */
export const shownNativeName = (session: AgentSession) => privateName(nativeAgentName(session));
/** The name before the name gate: for privacy decisions and comparisons, never to render. */
export const rawAgentName = (session: AgentSession) => titleOverride(session) ?? nativeAgentName(session);
/** Every raw name a session carries (board name, native name, native title, registration): what a privacy decision reads. */
export const agentNamesRaw = (session: AgentSession | null | undefined): string[] => (session
  ? [rawAgentName(session), nativeAgentName(session), session.title, session.nativeTitle ?? '', session.registration?.name ?? ''].filter(Boolean) : []);
/** The name a session shows, through the name gate (lib/privateName). */
export const agentName = (session: AgentSession) => privateName(agentDisplayText(titleOverride(session) ?? nativeAgentName(session)));

/** Under a board name, the native one it stands for; under a native name, the provider title when it says something more. */
export function agentSubtitle(session: AgentSession): string | null {
  const name = agentName(session);
  if (isRenamed(session)) {
    const native = privateName(nativeAgentName(session));
    return native !== name ? native : null;
  }
  const raw = session.nativeTitle?.trim() || session.title.trim();
  const title = raw && !RAW_ID.test(raw) ? privateName(raw) : '';
  return title && title !== name ? title : null;
}

/** The board registration name, shown as a secondary alias when it differs. */
export function agentAlias(session: AgentSession): string | null {
  const alias = session.registration?.name?.trim();
  return alias && alias !== agentName(session) ? privateName(alias) : null;
}

/** A native signal older than this is shown as aging; it is never promoted or interpreted. */
export const SIGNAL_FRESH_MS = 2 * 60_000;

export function signalAge(session: AgentSession, now: number): 'fresh' | 'old' | null {
  const at = toDate(session.nativeSignal?.observedAt ?? null);
  if (!at) return null;
  return now - at.getTime() <= SIGNAL_FRESH_MS ? 'fresh' : 'old';
}

export function involves(message: AgentMessage, sessionId: string): boolean {
  return (message.from.kind === 'agent' && message.from.sessionId === sessionId)
    || (message.to.kind === 'agent' && message.to.sessionId === sessionId);
}
