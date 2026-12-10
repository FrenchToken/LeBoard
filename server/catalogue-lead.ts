import type { AgentSession } from '../shared/contracts';
import type { MainAgentEntry } from '../shared/main-agents';
import type { LibraryCreator, LibraryLead } from '../shared/artifact-library';

/** Build the session and role indexes once for a catalogue read. */
export function leadResolver(sessions: Pick<AgentSession, 'id' | 'spawnedBy'>[], bindings: Pick<MainAgentEntry, 'sessionId' | 'label' | 'provider'>[]) {
  const byId = new Map(sessions.map(session => [session.id, session]));
  const roles = new Map(bindings.map(binding => [binding.sessionId, binding]));
  return (creator: LibraryCreator | null): LibraryLead | null => {
    if (!creator) return null;
    const seen = new Set<string>();
    let id: string | undefined = creator.sessionId;
    while (id && !seen.has(id)) {
      seen.add(id);
      const role = roles.get(id);
      if (role) return { provider: role.provider, sessionId: id, label: role.label };
      id = byId.get(id)?.spawnedBy?.parentSessionId;
    }
    return creator;
  };
}

/** The closest recorded role wins. Missing parents and cycles fall back to the creator. */
export function leadOf(creator: LibraryCreator | null, sessions: Pick<AgentSession, 'id' | 'spawnedBy'>[], bindings: Pick<MainAgentEntry, 'sessionId' | 'label' | 'provider'>[]): LibraryLead | null {
  return leadResolver(sessions, bindings)(creator);
}
