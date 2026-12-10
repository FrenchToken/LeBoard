/** What the tab badge needs: two numbers. It is the one mail route an unattended program can read. */
export interface MailState { ready: boolean; accounts: number; total: number; importantUnread: number }

export type MailProviderKind = 'gmail' | 'outlook' | 'microsoft365';

/** One row of the list. The body comes only when he opens the mail. */
export interface MailListItem {
  id: string; account: string; receivedAt: number; important: boolean; unread: boolean;
  from: string; address: string; to: string; subject: string; snippet: string;
  verifiedDomain: string | null; summary: string | null; rank: 'high' | 'normal' | 'low' | null;
  needsReply: boolean; deadline: string | null; filterFailed: boolean; openUrl: string | null;
  alertHeld?: boolean;
}
export interface MailBody { id: string; text: string; html: string | null; draft: string | null }

export interface MailAccountView {
  id: string; provider: 'gmail' | 'microsoft'; email: string; state: string;
  kind?: MailProviderKind;
  /** `claude` when Haiku reads new mail. An account left on Codex before 15/11 shows `none`, with state `ai-retired`. */
  syncedAt: number | null; pending: number; filter: 'none' | 'claude'; capped: boolean;
  pendingTriage?: number;
  failedTriage?: number;
  queuedAlerts?: number;
  heldAlerts?: number;
}
export type MailConnectState = { state: 'idle' | 'waiting' | 'connected' } | { state: 'failed'; code: string };
export interface MailAccountsView {
  accounts: MailAccountView[]; connect: MailConnectState; vip: string[]; style: string;
  /** Providers whose app is already set up: the next account needs only a sign-in. */
  reusable: MailProviderKind[];
  triage?: { provider: 'claude'; model: 'claude-haiku-5-5'; effort: 'medium'; pollSeconds: number; alertLimitPerDay: number };
}
