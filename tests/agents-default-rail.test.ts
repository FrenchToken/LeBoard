import { test } from "node:test";
import assert from "node:assert/strict";
import { pickDefaultAgentId } from "../src/lib/defaultAgentSelection";
import type { AgentsTeam } from "../shared/agents-team";
import type { AgentSession } from "../shared/contracts";

function makeTeam(states: Array<{ id: string; sessionId: string; state: "ready" | "working" | "waiting" }>): AgentsTeam {
  return {
    observedAt: "2026-11-30T22:00:00Z",
    family: "default",
    directory: {
      entries: states.map((s) => ({ id: s.id, name: s.id, sessionId: s.sessionId })),
    },
    nodes: states.map((s) => ({
      sessionId: s.sessionId,
      mainId: s.id,
      name: s.id,
      presence: { state: s.state, observedAt: "2026-11-30T22:00:00Z" },
      familyCardIds: [],
    })),
  } as unknown as AgentsTeam;
}

test("pickDefaultAgentId prefers savedId when still present", () => {
  const team = makeTeam([
    { id: "coach", sessionId: "s-coach", state: "working" },
    { id: "tutor", sessionId: "s-tutor", state: "ready" },
  ]);
  assert.equal(pickDefaultAgentId({ team, sessions: [], savedId: "s-tutor" }), "s-tutor");
});

test("pickDefaultAgentId prioritizes waiting/working main agent over idle first main agent", () => {
  const team = makeTeam([
    { id: "coach", sessionId: "s-coach", state: "ready" },
    { id: "tutor", sessionId: "s-tutor", state: "waiting" },
  ]);
  assert.equal(pickDefaultAgentId({ team, sessions: [], savedId: "stale-id" }), "s-tutor");
});

test("pickDefaultAgentId falls back to first main agent then first session", () => {
  const team = makeTeam([
    { id: "coach", sessionId: "s-coach", state: "ready" },
    { id: "tutor", sessionId: "s-tutor", state: "ready" },
  ]);
  assert.equal(pickDefaultAgentId({ team, sessions: [] }), "s-coach");

  const sessions = [{ id: "sess-1" } as AgentSession];
  assert.equal(pickDefaultAgentId({ team: null, sessions }), "sess-1");
  assert.equal(pickDefaultAgentId({ team: null, sessions: [] }), null);
});
