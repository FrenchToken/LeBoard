import type { T3EngineDownReason } from './t3-chat';

/**
 * Provider-neutral agent orchestration engine contract (#729).
 * La Régie layers its product surfaces (Inbox, Artifacts, Comments, Learn, Hey Clicky, Rooms)
 * on top of a headless agent engine (currently T3 Code via Effect RPC protocol v2).
 */
export type AgentEngineBackend = 't3-headless' | 'vendored-t3';

export const MASTER_BOARD_TOP_LAYERS = [
  'inbox',
  'artifacts',
  'comments',
  'learn',
  'hey-clicky',
  'rooms',
] as const;

export type MasterBoardTopLayer = (typeof MASTER_BOARD_TOP_LAYERS)[number];

export interface AgentEngineStatusView {
  backend: AgentEngineBackend;
  connected: boolean;
  canOperate: boolean;
  reason: T3EngineDownReason | null;
  message: string | null;
  /** Loopback URL of the headless engine; null for observer reads. */
  baseUrl: string | null;
  serverVersion: string | null;
  protocolVersion: number | null;
  providerCount: number;
  projectCount: number;
  threadCount: number;
  layersOnTop: readonly MasterBoardTopLayer[];
}
