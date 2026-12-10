import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { MailVerdict } from './mail-filter';

/** Everything a sender wrote or chose lives here, sealed with the data key. */
export interface MailContent {
  from: string; to: string; subject: string; snippet: string; text: string; html: string | null;
  verifiedDomain?: string | null; bulk?: boolean; providerId?: string;
  verdict?: MailVerdict | null; filterFailed?: boolean; webLink?: string | null;
  /** Trusted receive time and eligibility, never chosen by the model. */
  triageEligible?: boolean;
  alertHeld?: boolean;
}
export interface MailRow { id: string; account: string; receivedAt: number; important: boolean; unread: boolean; content: MailContent }

/** `claude` since 15/11. `codex` is an account he turned on earlier, on his ChatGPT login: kept as it is, but read by no model until he turns AI on again. */
export type MailFilterMode = 'none' | 'claude' | 'codex';
/** One connected mailbox. The address and the sync position are sealed too. */
export interface MailAccount {
  id: string; provider: 'gmail' | 'microsoft'; email: string;
  clientId: string; tenant: string | null;
  /** Names this sign-in's Keychain items. A renewal gets a new one, so one save switches client and tokens together. */
  credential: string;
  cursor: string | null;
  /** Message ids still to fetch after a resync, so a long catch-up survives a restart. */
  pending: string[];
  syncedAt: number | null;
  state: string;
  filter: MailFilterMode;
  triageSince?: number;
  filterEpoch?: number;
  /** True when the inbox held more than this code keeps. */
  capped?: boolean;
  /** Row ids seen during a Microsoft rebuild, to drop the rows that are gone once it ends. */
  rebuilding?: string[] | null;
}

export interface MailSettings {
  vip: string[]; style: string | null;
  /** Today's marks, so a flood of mail or one hostile sender cannot keep raising them. */
  alertDay: string | null; alerts: number; unknownAlerts: number; pings: number;
  deliveryDay: string | null; deliveredAlerts: number;
}
export const DEFAULT_SETTINGS: MailSettings = { vip: [], style: null, alertDay: null, alerts: 0, unknownAlerts: 0, pings: 0, deliveryDay: null, deliveredAlerts: 0 };

/*
 * SQLite holds only ciphertext and the columns that decide order and counts. A sealed box binds to its row id, so a blob
 * moved to another row fails to open. The file sits apart from board.sqlite, which agents and tools read.
 */
export class MailStore {
  readonly db: DatabaseSync;

  constructor(path: string, private key: Buffer) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
    try { if (lstatSync(path).isSymbolicLink()) throw new Error('MAIL_STORE_LINK'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    this.db = new DatabaseSync(path);
    chmodSync(path, 0o600);
    this.db.exec(`PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS mail(id TEXT PRIMARY KEY, account TEXT NOT NULL, received_at INTEGER NOT NULL,
        important INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 1, filtered INTEGER NOT NULL DEFAULT 0, sealed BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS mail_time ON mail(received_at DESC);
      CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, sealed BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS settings(id TEXT PRIMARY KEY, sealed BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS mail_alerts(id TEXT PRIMARY KEY, account TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending');`);
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  close() { this.db.close(); }

  private seal(value: unknown, id: string): Buffer {
    const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(Buffer.from(id));
    const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]);
  }

  private open<T>(blob: Uint8Array, id: string): T | null {
    try {
      const bytes = Buffer.from(blob), decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(id));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString()) as T;
    } catch { return null; }
  }

  private rows(where: string, ...params: (string | number)[]): MailRow[] {
    const out: MailRow[] = [];
    for (const row of this.db.prepare(`SELECT id,account,received_at,important,unread,sealed FROM mail ${where}`).all(...params) as any[]) {
      const content = this.open<MailContent>(row.sealed, row.id);
      if (content) out.push({ id: row.id, account: row.account, receivedAt: row.received_at, important: row.important === 1, unread: row.unread === 1, content });
    }
    return out;
  }

  /** False when the row could not be written: the caller keeps that mail in its queue. */
  put(row: MailRow, filtered: boolean): boolean {
    try {
      this.db.prepare('INSERT OR REPLACE INTO mail(id,account,received_at,important,unread,filtered,sealed) VALUES(?,?,?,?,?,?,?)')
        .run(row.id, row.account, row.receivedAt, row.important ? 1 : 0, row.unread ? 1 : 0, filtered ? 1 : 0, this.seal(row.content, row.id));
      return true;
    } catch { return false; }
  }

  /** Replaces the sealed content and the important mark, and keeps read state. */
  update(id: string, important: boolean, content: MailContent, filtered: boolean): boolean {
    try {
      this.db.prepare('UPDATE mail SET important=?, filtered=?, sealed=? WHERE id=?').run(important ? 1 : 0, filtered ? 1 : 0, this.seal(content, id), id);
      return true;
    } catch { return false; }
  }

  /** Each account gets its own window, so a busy mailbox cannot hide a quiet one. */
  listAccount(account: string, limit: number) { return this.rows('WHERE account=? ORDER BY received_at DESC LIMIT ?', account, limit); }
  row(id: string): MailRow | null { return this.rows('WHERE id=?', id)[0] ?? null; }
  has(id: string) { return this.db.prepare('SELECT 1 FROM mail WHERE id=?').get(id) !== undefined; }
  ids(account: string) { return (this.db.prepare('SELECT id FROM mail WHERE account=?').all(account) as { id: string }[]).map(row => row.id); }
  /** Rows the filter has not seen, newest first. */
  unfiltered(account: string, since: number, limit: number) { return this.rows('WHERE account=? AND filtered=0 AND received_at>=? ORDER BY received_at DESC LIMIT ?', account, since, limit); }
  triageCounts(account: string) {
    const rows = this.rows('WHERE account=?', account);
    const pending = this.db.prepare('SELECT COUNT(*) AS n FROM mail WHERE account=? AND filtered=0').get(account) as { n: number };
    const alerts = this.db.prepare("SELECT COUNT(*) AS n FROM mail_alerts WHERE account=? AND state='pending'").get(account) as { n: number };
    return { pendingTriage: pending.n, failedTriage: rows.filter(r => r.content.filterFailed).length, queuedAlerts: alerts.n,
      heldAlerts: rows.filter(r => r.unread && r.content.alertHeld).length };
  }
  /** Turning AI on is not consent to replay the historical inbox. */
  finishExisting(account: string) {
    for (const row of this.rows('WHERE account=?', account)) if (!this.update(row.id, row.important, { ...row.content, triageEligible: false, alertHeld: false }, true)) throw new Error('MAIL_SAVE_FAILED');
  }
  retryFailed(account: string) {
    for (const row of this.rows('WHERE account=?', account)) if (row.content.filterFailed) this.update(row.id, row.important, { ...row.content, filterFailed: false }, false);
  }
  enqueueAlert(id: string, account: string) { this.db.prepare('INSERT OR IGNORE INTO mail_alerts(id,account) VALUES(?,?)').run(id, account); }
  cancelPendingAlerts(account: string) { this.db.prepare("DELETE FROM mail_alerts WHERE account=? AND state='pending'").run(account); }
  hasAlert(id: string) { return this.db.prepare('SELECT 1 FROM mail_alerts WHERE id=?').get(id) !== undefined; }
  pendingAlerts() { return this.db.prepare("SELECT id,account FROM mail_alerts WHERE state='pending' ORDER BY rowid LIMIT 3").all() as { id: string; account: string }[]; }
  alertQueued(id: string) { this.db.prepare("UPDATE mail_alerts SET state='queued' WHERE id=?").run(id); }
  cancelAlert(id: string) { this.db.prepare("DELETE FROM mail_alerts WHERE id=? AND state='pending'").run(id); }
  delete(id: string) { this.transaction(() => { this.db.prepare('DELETE FROM mail WHERE id=?').run(id); this.db.prepare('DELETE FROM mail_alerts WHERE id=?').run(id); }); }
  setUnread(id: string, unread: boolean) { this.db.prepare('UPDATE mail SET unread=? WHERE id=?').run(unread ? 1 : 0, id); }
  /** Mail older than the window leaves here. It stays at the provider. */
  purge(before: number) {
    this.db.prepare('DELETE FROM mail WHERE received_at>0 AND received_at<?').run(before);
    this.db.exec('DELETE FROM mail_alerts WHERE id NOT IN (SELECT id FROM mail)');
  }

  counts() {
    const row = this.db.prepare('SELECT COUNT(*) total, COALESCE(SUM(important=1 AND unread=1),0) important FROM mail').get() as { total: number; important: number };
    const accounts = this.db.prepare('SELECT COUNT(*) n FROM accounts').get() as { n: number };
    return { accounts: accounts.n, total: row.total, importantUnread: row.important };
  }

  settings(): MailSettings {
    const row = this.db.prepare("SELECT sealed FROM settings WHERE id='main'").get() as { sealed: Uint8Array } | undefined;
    return { ...DEFAULT_SETTINGS, ...(row ? this.open<Partial<MailSettings>>(row.sealed, 'settings') : null) };
  }
  saveSettings(value: MailSettings) { this.db.prepare("INSERT OR REPLACE INTO settings(id,sealed) VALUES('main',?)").run(this.seal(value, 'settings')); }

  accounts(): MailAccount[] {
    const out: MailAccount[] = [];
    for (const row of this.db.prepare('SELECT id,sealed FROM accounts').all() as any[]) {
      const account = this.open<MailAccount>(row.sealed, row.id);
      if (account) out.push(account);
    }
    return out;
  }
  account(id: string) { return this.accounts().find(account => account.id === id) ?? null; }
  saveAccount(account: MailAccount): boolean {
    try { this.db.prepare('INSERT OR REPLACE INTO accounts(id,sealed) VALUES(?,?)').run(account.id, this.seal(account, account.id)); return true; } catch { return false; }
  }
  /** Removes the local copy only. Mail at the provider never changes. */
  removeAccount(id: string) {
    this.db.prepare('DELETE FROM accounts WHERE id=?').run(id);
    this.db.prepare('DELETE FROM mail WHERE account=?').run(id);
    this.db.prepare('DELETE FROM mail_alerts WHERE account=?').run(id);
  }
}
