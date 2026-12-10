export type CompanionProvider = 'codex' | 'claude';
import type { ModelExecution, ModelSelectionInput, ModelSettings, ModelId, ModelEffort } from './model-settings';
import type { CompanionPageContext, CompanionPageRef } from './companion-page';
import type { PageCapture } from './page-sight';
export type { CompanionPageContext, CompanionPageRef } from './companion-page';
export type CompanionContextRef = { kind: 'question' | 'session' | 'ticket' | 'thread'; id: string }
  | { kind: 'artifact'; id: string; questionId?: string; revision?: string }
  | { kind: 'course'; id: string }
  | { kind: 'story'; id: string; editionId: string; editionAttempt?: number }
  | { kind: 'topic'; id: string; editionId: string; editionVersion?: string };
export type CompanionSubjectRef = CompanionContextRef;

/** Only visible board content. A receipt belongs to one send, not the current page later on. */
export interface CompanionContext {
  ref: CompanionContextRef;
  title: string;
  url: string;
  capturedAt: string;
  revision: string;
  reused: boolean;
  updatedSincePreview: boolean;
  sourceSessionId: string | null;
  sourceProvider: CompanionProvider | null;
  questionRevision: number | null;
  messageCount: number;
  truncated: boolean;
  text: string;
}

export interface CompanionSegment {
  id: string;
  provider: CompanionProvider;
  nativeId: string | null;
  startedAt: string;
  seed: { kind: 'empty' } | { kind: 'chat-copy'; fromSegmentId: string; messages: number; truncated: boolean };
}

export type CompanionTurnStatus = 'preparing' | 'running' | 'completed' | 'failed' | 'interrupted';
export interface CompanionTurn {
  id: string;
  requestId: string;
  conversationId: string;
  segmentId: string;
  provider: CompanionProvider;
  nativeId: string | null;
  text: string;
  context: CompanionContext | null;
  /** Optional for history written before page awareness was added. */
  page?: CompanionPageContext | null;
  capture?: PageCapture;
  reply: string;
  status: CompanionTurnStatus;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
  /** Absent on historical turns whose model was not recorded. */
  execution?:ModelExecution;
  /** An automatic follow-up is visibly an agent result, never a new human instruction. */
  origin?: { kind:'agent-result'; messageId:string; agentId:string; agentName:string };
}

export interface CompanionConversation {
  id: string;
  title: string;
  provider: CompanionProvider;
  nativeId: string | null;
  source: CompanionContextRef | null;
  segments: CompanionSegment[];
  createdAt: string;
  updatedAt: string;
  activeTurnId: string | null;
  /** Saved choices for this conversation, including the other provider when switching back. */
  modelSettings?:Partial<Record<CompanionProvider,ModelSettings>>;
}

export interface CompanionDetail {
  conversation: CompanionConversation;
  turns: CompanionTurn[];
  hasMore: boolean;
  before: string | null;
}

export interface CompanionSnapshot {
  conversations: CompanionConversation[];
  providers: { provider: CompanionProvider; available: boolean; reason: string | null; model:ModelId; effort:ModelEffort|null; models:ModelId[]; efforts:ModelEffort[] }[];
}

export interface CompanionCreateInput extends ModelSelectionInput {
  requestId: string;
  provider: CompanionProvider;
  text: string;
  context: CompanionContextRef | null;
  expectedContextRevision?: string | null;
  page?: CompanionPageRef | null;
  expectedPageRevision?: string | null;
  capture?: PageCapture;
}

export interface CompanionSendInput extends ModelSelectionInput {
  requestId: string;
  provider: CompanionProvider;
  text: string;
  context: CompanionContextRef | null;
  expectedSegmentId: string;
  expectedContextRevision?: string | null;
  page?: CompanionPageRef | null;
  expectedPageRevision?: string | null;
  capture?: PageCapture;
}

export interface CompanionTurnUpdate {
  turn: Omit<CompanionTurn, 'reply' | 'context' | 'page' | 'capture'> & { context: Omit<CompanionContext, 'text'> | null; page?: Omit<CompanionPageContext, 'text'> | null; capture?: Omit<PageCapture, 'image'> };
  delta: string;
  from: number;
  length: number;
  reset: boolean;
}
