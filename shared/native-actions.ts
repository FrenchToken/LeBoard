export type NativeOpenKind = 'focus-terminal' | 'show-codex' | 'attach-background' | 'resume-terminal' | 'check-presence' | 'unavailable';
export interface NativeSessionActions {
  open: { kind: NativeOpenKind; enabled: boolean; reason: string | null };
  fork: { enabled: boolean; reason: string | null };
  latestFork?: { requestId: string; openedAt: string; nativeId: string | null; viewClosed?:boolean };
  forkedFrom?: { provider: 'codex' | 'claude'; nativeId: string };
  continuedFrom?: { sessionId: string; provider: 'codex' | 'claude'; nativeId: string | null; mode: 'context-copy'; copied: { messages: number; truncated: boolean } };
}
export interface NativeActionReceipt {
  requestId: string;
  action: 'open' | 'fork';
  outcome: 'focused' | 'opened' | 'showed-codex' | 'refused' | 'uncertain' | 'simulated';
  code: string;
  provider: 'codex' | 'claude';
  nativeId: string | null;
  parentNativeId: string | null;
  terminal: 'iterm-tmux' | 'iterm' | 'codex' | null;
  at: string;
}
