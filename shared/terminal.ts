/** A browser view of one existing native terminal. No second model writer. */
export interface TerminalCapability {
  available: boolean; mode: 'attach' | 'resume' | 'unavailable'; reason: string | null;
  provider: 'codex' | 'claude' | null; nativeId: string | null;
}
export interface TerminalView {
  id: string; sessionId: string; nativeId: string; provider: 'codex' | 'claude';
  eventsUrl: string; inputUrl: string; resizeUrl: string; cols: number; rows: number; createdAt: string;
}
export type TerminalEvent = { kind: 'output'; data: string } | { kind: 'ready'; cols: number; rows: number } | { kind: 'closed'; reason: string };
