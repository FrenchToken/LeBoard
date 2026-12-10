import type { PersonalAgentSnapshot } from '../shared/personal-agents';

/** Fields read by personalAgents.ts, RoleConversation and MainAgents. Historical replies live in native history. */
export function shellAgent(agent:PersonalAgentSnapshot):PersonalAgentSnapshot{
  return {...agent,
    runs:agent.runs.map(run=>({...run,reply:''})),
    lastRun:agent.lastRun?{...agent.lastRun,reply:''}:null,
    // Keep every human receipt, including completed sends: uncertain-send reconciliation needs its exact key.
    events:agent.events.filter(event=>event.type==='human-message').map(event=>
      ['queued','running','uncertain'].includes(event.state)?event:{...event,payload:{requestId:event.payload.requestId}}),
    // Native segment navigation reads /history. No browser consumer reads the role registry's session list.
    sessions:undefined,
  };
}
