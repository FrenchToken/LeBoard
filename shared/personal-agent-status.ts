import type { PersonalAgentSnapshot } from './personal-agents';

/** Queue age is known. The time Desktop first took the conversation is not. */
export function personalAgentWaitText(agent: PersonalAgentSnapshot, locale: 'en' | 'fr', now = Date.now()): string | null {
  if (!agent.pendingCount) return null;
  const hold = agent.hold;
  const count = hold?.queuedCount ?? agent.pendingCount;
  const events = locale === 'fr' ? `${count} événement${count === 1 ? '' : 's'} en attente` : `${count} event${count === 1 ? '' : 's'} wait`;
  const oldest = hold?.oldestQueuedAt ?? agent.waitsForClaude?.since;
  if ((!hold && !agent.waitsForClaude) || !oldest) return events;
  const ms = Math.max(0, now - Date.parse(oldest));
  const age = ms >= 3600_000 ? `${Math.floor(ms / 3600_000)} h` : `${Math.floor(ms / 60_000)} min`;
  const owner = hold?.owner ?? 'desktop';
  if (owner === 'unknown') return locale === 'fr' ? `Vérification du propriétaire en attente · ${events}, le plus ancien : ${age}` : `Waiting to verify the conversation owner · ${events}, oldest ${age}`;
  const where = owner === 'desktop' ? 'Claude Desktop' : owner === 'terminal' ? (locale === 'fr' ? 'le terminal' : 'the terminal') : (locale === 'fr' ? 'une autre app' : 'another app');
  return locale === 'fr' ? `Retenu dans ${where} · ${events}, le plus ancien : ${age}` : `Held in ${where} · ${events}, oldest ${age}`;
}

/** Only error codes enter this function. Native diagnostics and message content are never displayed here. */
export function personalAgentErrorText(code: string | null, locale: 'en' | 'fr'): string {
  const texts: Record<string, [string, string]> = {
    PERSONAL_TURN_WITHDRAWN: ['The conversation is held in another app.', 'La conversation est retenue dans une autre app.'],
    NATIVE_OWNED_ELSEWHERE: ['The conversation is held in another app.', 'La conversation est retenue dans une autre app.'],
    PERSONAL_NATIVE_FAILED: ['Claude could not finish the turn.', 'Claude n’a pas pu finir le tour.'],
    PERSONAL_RUN_INTERRUPTED: ['The service stopped before the turn finished.', 'Le service s’est arrêté avant la fin du tour.'],
    PERSONAL_RUN_STOPPED: ['The turn was stopped.', 'Le tour a été arrêté.'],
    PERSONAL_TURN_BUDGET: ['The turn reached its limit.', 'Le tour a atteint sa limite.'],
    PERSONAL_PLAN_LIMIT: ['Claude reached its usage limit.', 'Claude a atteint sa limite d’utilisation.'],
  };
  const text = texts[code ?? ''] ?? ['The turn could not finish. Check the conversation.', 'Le tour n’a pas pu finir. Vérifie la conversation.'];
  return text[locale === 'fr' ? 1 : 0];
}
