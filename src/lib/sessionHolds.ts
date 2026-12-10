import { useMemo } from 'react';
import type { AgentSession } from '../../shared/contracts';
import { useCoordinationOverview } from '../state/coordination';
import { assistantForSession, isBusy, workerForSession } from './coordination';

/*
 * Who else writes to a conversation, as the board knows it: a board-owned worker run (`hold`), the board assistant's
 * own conversation, or a main role written to only through its queue (`holdHere`). The chat's page and the side panel
 * read the same rules, so one conversation is held the same way in both.
 */
export function useSessionHolds(id: string, session: AgentSession | null | undefined, roleChat: boolean) {
  const overview = useCoordinationOverview(true);
  const conversations = overview.data?.conversations ?? [];
  const keys = [id, session?.id, session?.nativeId];
  const managed = workerForSession(conversations, keys);
  const managedRun = managed ? isBusy(managed.agent) : false;
  const assistantChat = managed ? null : assistantForSession(conversations, keys);
  const holds = useMemo(() => ({
    hold: managedRun ? 'COORDINATION_WORKER_BUSY' : null,
    holdHere: assistantChat ? 'NATIVE_ASSISTANT_CHAT' : roleChat ? 'NATIVE_PERSONAL_ROLE' : null,
  }), [managedRun, assistantChat, roleChat]);
  return { managed, managedRun, assistantChat, holds };
}
