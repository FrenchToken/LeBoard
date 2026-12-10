/** C8 storage primitives. Domain validation and projections belong to steps 3–5. */
export type KnowledgeEntityKind = 'theme-tree' | 'tree-topic' | 'path' | 'learning-layer' | 'addition' | 'figure-observation' | 'done-event';
export interface KnowledgeEntity { kind: KnowledgeEntityKind; id: string }
export interface KnowledgeActor {
  role: 'agent' | 'tutor' | 'coach'; agentName: string;
  provider: 'claude' | 'codex' | 'gemini'; nativeSessionId: string;
}
export interface KnowledgeFileImport { path: string; sha256: string; pointer: string }
export type KnowledgeChangeSource =
  | {kind: 'artifact'; artifactId: string; sha256: string; locator: {kind: 'timestamp' | 'page' | 'section'; value: string}}
  | ({kind: 'file'} & KnowledgeFileImport);
export type KnowledgeOp = 'create' | 'update' | 'correct' | 'retract' | 'done';
export interface KnowledgeWrite {
  requestId: string; entity: KnowledgeEntity; op: KnowledgeOp; expectedRevision: string | null;
  reason: string; value?: Record<string, unknown>; import?: KnowledgeFileImport;
  source?: Extract<KnowledgeChangeSource, {kind: 'artifact'}>;
}
export interface KnowledgeChangeEvent {
  eventId: string; requestId: string; at: string; actor: KnowledgeActor; entity: KnowledgeEntity;
  op: KnowledgeOp; revisionBefore: string | null; revisionAfter: string; reason: string;
  source?: KnowledgeChangeSource;
}
export interface KnowledgeWriteResult { entity: KnowledgeEntity; revision: string; event: KnowledgeChangeEvent }
export interface KnowledgeAcceptedRevision {
  entity: KnowledgeEntity; revision: string; state: 'active' | 'retracted'; acceptedAt: string;
  /** Private stored content. Never included in the change-log API. */
  value: Record<string, unknown> | null;
}
export interface KnowledgeChangeQuery {
  entity?: KnowledgeEntity; actor?: Partial<KnowledgeActor>;
  from?: string; to?: string; after?: number; limit?: number;
}
export interface KnowledgeFileDiagnostic {
  code: 'KNOWLEDGE_FILE_CHANGED' | 'KNOWLEDGE_FILE_UNAVAILABLE' | 'KNOWLEDGE_EXPORT_STALE';
  entity: KnowledgeEntity; path: string; pointer: string;
  acceptedRevision: string; importedRevision: string; acceptedSha256: string; observedSha256: string | null;
}
export interface KnowledgeChangePage {
  events: KnowledgeChangeEvent[]; nextAfter: number; hasMore: boolean;
  current?: Omit<KnowledgeAcceptedRevision, 'value'> | null;
  /** Current import/export diagnostics, scoped by entity independently from event time filters. */
  diagnostics: KnowledgeFileDiagnostic[];
}
/** Local UI projection. The write-side entity schema stays unchanged. */
export interface KnowledgeActivityEvent {
  eventId: string; at: string;
  actor: Pick<KnowledgeActor, 'role' | 'agentName' | 'provider'>;
  entity: {kind: KnowledgeEntityKind | 'artifact'; id: string};
  op: KnowledgeOp; revisionAfter: string; reason: string;
  target: string | null;
}
export interface KnowledgeActivityQuery { limit?: number; before?: number }
export interface KnowledgeActivityPage {
  events: KnowledgeActivityEvent[]; nextBefore: number | null; hasMore: boolean;
}
