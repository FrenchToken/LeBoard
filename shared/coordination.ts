import type { AgentMessage } from './contracts';
import type { CompanionProvider } from './companion';

/** Native analysis workers. Their tools can use supplied board context and the team mailbox. */
export interface CoordinationAgent {
  id:string;
  conversationId:string;
  parentActorId:string;
  name:string;
  provider:CompanionProvider;
  nativeId:string|null;
  sessionId:string|null;
  task:string;
  status:'pending'|'running'|'idle'|'failed'|'interrupted'|'external';
  createdAt:string;
  updatedAt:string;
  reply:string;
  error:string|null;
  activeRunId:string|null;
  capability:'analysis';
}
export interface CoordinationAction {
  id:string;
  conversationId:string;
  turnId:string;
  actorId:string;
  kind:'launch'|'message';
  targetId:string;
  targetName:string;
  messageId:string;
  createdAt:string;
}
export interface CoordinationSnapshot {
  conversationId:string;
  agents:CoordinationAgent[];
  actions:CoordinationAction[];
  messages:AgentMessage[];
  actors:{id:string;name:string;provider:CompanionProvider;nativeId:string|null;kind:'assistant'|'worker'}[];
  capability:'analysis';
}
