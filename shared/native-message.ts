/** Durable message identity, shared by immediate calendar proposals and filtered Reader exports. */
export interface NativeMessageIdentity {
  provider: 'claude' | 'codex';
  sessionId: string;
  /** Claude JSONL uuid; Codex native ID, or the stable source-coordinate hash. */
  messageId: string;
}

export type NativeMessageLocation =
  | { messageIdKind: 'native'; sourcePosition: number | null }
  | { messageIdKind: 'source-position-hash'; sourcePosition: number };

/** Position means the JSONL record's absolute byte offset, never its position inside a batch. */
export type NativeMessageCoordinates = NativeMessageIdentity & { at: string } & (
  | { provider: 'claude'; messageIdKind: 'native'; sourcePosition: number | null }
  | ({ provider: 'codex' } & NativeMessageLocation)
);
