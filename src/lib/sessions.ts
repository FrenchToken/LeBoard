import type { AgentSession, Provider, Ticket } from '../../shared/contracts';
import type { Messages } from '../i18n/en';
import { keywords } from './text';
import { toDate } from './format';
import { agentName } from './agents';

export const providerName = (provider: Provider, t: Messages) => t.providers[provider];

export const speakerName = (provider: Provider, t: Messages) => t.speakers[provider];

export const stateLabel = (session: AgentSession, t: Messages) => t.sessionState.state[session.state] ?? t.sessionState.state.unknown;

export const observationLabel = (session: AgentSession, t: Messages) => t.sessionState.observation[session.observation] ?? t.sessionState.observation.unknown;

export const observationHint = (session: AgentSession, t: Messages) => t.sessionState.observationHint[session.observation] ?? t.sessionState.observationHint.unknown;

export const sourceLabel = (session: AgentSession, t: Messages) => t.sessionState.source[session.source] ?? t.sessionState.source.claude;

export const isWaiting = (session: AgentSession) => session.state === 'waiting';
export const isWorking = (session: AgentSession) => session.state === 'working';

export function byActivity(a: AgentSession, b: AgentSession): number {
  return (toDate(b.lastActivityAt)?.getTime() ?? 0) - (toDate(a.lastActivityAt)?.getTime() ?? 0);
}

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Provider-native recovery command, copied for the user to run in their own terminal. */
export function nativeResumeCommand(session: AgentSession): string | null {
  // A task-only subagent has no conversation of its own: its ID is not a resumable session.
  if (session.spawnedBy?.address === 'task-only') return null;
  // Quoting does not stop a leading dash from being read as an option.
  if (!session.nativeId || session.nativeId.startsWith('-')) return null;
  const prefix = session.directory ? `cd ${shellQuote(session.directory)} && ` : '';
  const id = shellQuote(session.nativeId);
  if (session.provider === 'claude') return `${prefix}claude --resume ${id}`;
  if (session.provider === 'codex') return `${prefix}codex resume ${id}`;
  return null;
}

/** Sessions whose title or branch shares words with a ticket. A suggestion only; nothing is linked. */
export function relatedSessions(ticket: Ticket, sessions: AgentSession[], exclude: Set<string>, limit = 3): AgentSession[] {
  const words = keywords(ticket.title);
  const numberPattern = ticket.number ? new RegExp(`(^|[^0-9])#?${ticket.number}([^0-9]|$)`) : null;
  return sessions
    .filter(session => !exclude.has(session.id))
    .map(session => {
      const text = `${agentName(session)} ${session.title} ${session.branch ?? ''}`;
      const found = keywords(text);
      let score = 0;
      for (const word of words) if (found.has(word)) score += 1;
      if (numberPattern?.test(text)) score += 2;
      return { session, score };
    })
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score || byActivity(a.session, b.session))
    .slice(0, limit)
    .map(entry => entry.session);
}
