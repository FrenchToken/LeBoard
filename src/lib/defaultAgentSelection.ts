import type { AgentsTeam } from "../../shared/agents-team";
import type { AgentSession } from "../../shared/contracts";

const STORAGE_KEY = "agents-last-selected";

export function readSavedAgentId(): string | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

export function writeSavedAgentId(id: string): void {
  if (!id || id === "rooms") return;
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Storage unavailable (private mode / SSR).
  }
}

export function pickDefaultAgentId(input: {
  team: AgentsTeam | null | undefined;
  sessions: readonly AgentSession[];
  savedId?: string | null;
}): string | null {
  const { team, sessions, savedId } = input;
  const sessionIds = new Set(sessions.map((s) => s.id));
  const nodeIds = new Set((team?.nodes ?? []).map((n) => n.sessionId));

  if (savedId && (nodeIds.has(savedId) || sessionIds.has(savedId))) {
    return savedId;
  }

  if (team) {
    const mains = team.directory.entries.flatMap((entry) => {
      const node = team.nodes.find((n) => n.mainId === entry.id);
      return node ? [node] : [];
    });
    const urgent = mains.find(
      (n) => n.presence.state === "waiting" || n.presence.state === "working",
    );
    if (urgent) return urgent.sessionId;
    if (mains[0]) return mains[0].sessionId;
    if (team.nodes[0]) return team.nodes[0].sessionId;
  }

  return sessions[0]?.id ?? null;
}
