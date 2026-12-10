import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { boardJobDirectory } from './board-jobs';
import type { MailAccountsView, MailBody, MailConnectState, MailListItem, MailProviderKind, MailState } from '../shared/mail';
import { askPrompt, MAIL_TRIAGE, MailFilter, parseVerdict, stripLinks, triagePrompt } from './mail-filter';
import { addressOf, graphVerifiedDomain, isImportant, onList, parseGmail, parseGraph, type ParsedMail } from './mail-parse';
import { MailProvider, pkceChallenge, pkceRandom, ProviderError, REAL_HOSTS, type Endpoint, type ProviderHosts } from './mail-provider';
import { clientSecretName, dataKey, KeychainSecrets, refreshName, type MailSecrets } from './mail-secrets';
import { MailStore, type MailAccount, type MailFilterMode } from './mail-store';

/**
 * True when Claude Haiku may read this account's new mail. An account he turned on for Codex before 15/11 counts as off:
 * the Board no longer starts Codex, and it never moves his mail to another model without his own click.
 */
export const aiOn = (filter: MailFilterMode | undefined) => filter === 'claude';
/** A Codex account waits for him: the screen says AI stopped and offers Haiku, and nothing reads its mail until he allows it. */
const viewState = (account: MailAccount) => account.filter === 'codex' && account.state === 'ok' ? 'ai-retired' : account.state;

/** Fixed words: no number, sender, subject or account. A hostile mail can at most cause a Coach turn, three times a day, and puts no byte into it. */
export const MAIL_PING = 'An important mail waits in Inbox, Mail tab. Tell Owner to open it, on a Board card or in your next message. You cannot read it. Do not write this in a journal, a plan or a commit.';

/** The Gmail budget: full reads cost 60 units of 6,000 a minute. This stays far under it, and a long catch-up resumes. */
const READS_PER_CYCLE = 40, MAX_INBOX = 2000, FILTER_PER_CYCLE = 5, DAY = 86_400;
const CONNECT_MS = 600_000;

export class MailError extends Error {
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 | 502 | 503) { super(code); }
}

interface PendingConnect { account: MailAccount; expectedEmail: string; verifier: string; state: string; secret: string | null; redirect: string; listener: Server; timer: NodeJS.Timeout; removed: Set<string> }

export interface MailOptions {
  dataDir: string;
  /** Called with a fixed sentence when a mail on an AI account needs him. */
  ping: (key: string, note: string) => unknown | Promise<unknown>;
  secrets?: MailSecrets; hosts?: ProviderHosts; pollSeconds?: number;
  /** The Claude CLI. Tests pass a fake. */
  claude?: string;
}

const now = () => Math.floor(Date.now() / 1000);
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/*
 * All mail accounts in one place. Reads the providers' own APIs, read-only. Mail text stays in this module's sealed file
 * and reaches only his screen and, on accounts where he allowed it, a Claude Haiku run with no tools. There is no code here that
 * sends, forwards, deletes or archives mail. Agents get no route to it: the Coach gets one fixed sentence.
 */
export class MailService {
  private readonly folder: string;
  private readonly path: string;
  private readonly secrets: MailSecrets;
  private readonly provider: MailProvider;
  private readonly filter: MailFilter;
  private readonly poll: number;
  private store: MailStore | null = null;
  private opening: Promise<MailStore | null> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private connecting: PendingConnect | null = null;
  /** One set of removed addresses per sign-in, from its first step to its end. */
  private signIns = new Set<Set<string>>();
  private startingConnect = false;
  private connectState: MailConnectState = { state: 'idle' };
  private waitUntil = new Map<string, number>();
  private busy = new Set<string>();

  constructor(private options: MailOptions) {
    this.folder = join(options.dataDir, 'mail');
    this.path = join(this.folder, 'mail.sqlite');
    this.secrets = options.secrets ?? new KeychainSecrets();
    this.provider = new MailProvider(options.hosts ?? REAL_HOSTS, this.secrets);
    this.filter = new MailFilter(boardJobDirectory(options.dataDir, 'mail'), options.claude);
    this.poll = options.pollSeconds ?? 60;
  }

  /** The Keychain or nothing: without the key, no mail is read or written. */
  private async open(): Promise<MailStore | null> {
    if (this.store) return this.store;
    this.opening ??= (async () => {
      mkdirSync(join(this.folder, 'filter-empty'), { recursive: true, mode: 0o700 });
      const key = await dataKey(this.secrets, existsSync(this.path));
      if (key) this.store = new MailStore(this.path, key);
      return this.store;
    })().finally(() => { this.opening = null; });
    return this.opening;
  }

  private async need(): Promise<MailStore> {
    const store = await this.open();
    if (!store) throw new MailError('MAIL_KEYCHAIN_LOCKED', 503);
    return store;
  }

  /** Before his first account, nothing touches the Keychain. */
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    if (existsSync(this.path)) void this.open();
    const cycle = async () => {
      try { await this.cycle(); } catch { /* the next cycle tries again; an error can quote mail, so it is not logged */ }
      if (!this.stopped) { this.timer = setTimeout(cycle, this.poll * 1000); this.timer.unref(); }
    };
    void cycle();
  }

  shutdown() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.endConnect();
    this.store?.close();
    this.store = null;
  }

  private async cycle() {
    const store = this.store;
    if (!store) { if (existsSync(this.path)) await this.open(); return; }
    for (const account of store.accounts()) await this.syncOne(account);
    await this.flushAlerts(store);
    // Give each mailbox a turn before spending the rest of a batch on one busy account.
    const accounts = store.accounts();
    for (let round = 0; round < FILTER_PER_CYCLE; round++) for (const account of accounts) await this.filterSome(account, 1);
    await this.flushAlerts(store);
    store.purge(now() - 7 * DAY);
  }

  // ---- What the routes read

  state(): MailState {
    if (!existsSync(this.path)) return { ready: true, accounts: 0, total: 0, importantUnread: 0 };
    if (!this.store) { void this.open(); return { ready: false, accounts: 0, total: 0, importantUnread: 0 }; }
    return { ready: true, ...this.store.counts() };
  }

  async list(limit: number): Promise<MailListItem[]> {
    // An unused inbox has no mail. Do not create a key merely to show an empty list.
    try { statSync(this.path); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error; // A folder it cannot read is an error, never an empty inbox.
    }
    const store = await this.need(), accounts = store.accounts();
    return accounts.flatMap(account => store.listAccount(account.id, limit)).sort((a, b) => b.receivedAt - a.receivedAt).map(row => {
      const { content } = row, verdict = content.verdict, account = accounts.find(a => a.id === row.account);
      const gmail = account?.provider === 'gmail' && content.providerId ? `https://mail.google.com/mail/u/${encodeURIComponent(account.email)}/#all/${encodeURIComponent(content.providerId)}` : null;
      return { id: row.id, account: row.account, receivedAt: row.receivedAt, important: row.important, unread: row.unread,
        from: content.from, address: addressOf(content.from), to: content.to, subject: content.subject, snippet: content.snippet,
        verifiedDomain: content.verifiedDomain ?? null, summary: verdict?.summary ?? null, rank: verdict?.importance ?? null,
        needsReply: verdict?.needsReply ?? false, deadline: verdict?.deadline ?? null, filterFailed: content.filterFailed ?? false, alertHeld: content.alertHeld ?? false, openUrl: gmail ?? content.webLink ?? null };
    });
  }

  async body(id: string): Promise<MailBody> {
    const row = (await this.need()).row(id);
    if (!row) throw new MailError('MAIL_NOT_FOUND', 404);
    return { id: row.id, text: row.content.text, html: row.content.html, draft: row.content.verdict?.draft ?? null };
  }

  async markRead(id: string) { (await this.need()).setUnread(id, false); }

  async accounts(): Promise<MailAccountsView> {
    if (!existsSync(this.path)) return { accounts: [], connect: this.connectState, vip: [], style: '', reusable: [],
      triage: { ...MAIL_TRIAGE, pollSeconds: this.poll, alertLimitPerDay: 3 } };
    const store = await this.need(), settings = store.settings(), accounts = store.accounts();
    const reusable: MailProviderKind[] = (['gmail', 'outlook', 'microsoft365'] as const).filter(kind => this.reusableAccount(accounts, kind));
    return { accounts: accounts.map(a => ({ id: a.id, provider: a.provider, kind: a.provider === 'gmail' ? 'gmail' as const : a.tenant === 'consumers' ? 'outlook' as const : 'microsoft365' as const, email: a.email, state: viewState(a), syncedAt: a.syncedAt, pending: a.pending.length, filter: aiOn(a.filter) ? 'claude' as const : 'none' as const, capped: a.capped ?? false, ...store.triageCounts(a.id) })),
      connect: this.connectState, vip: settings.vip, style: settings.style ?? '', reusable,
      triage: { ...MAIL_TRIAGE, pollSeconds: this.poll, alertLimitPerDay: 3 } };
  }

  private reusableAccount(accounts: MailAccount[], kind: MailProviderKind) {
    return accounts.find(a => kind === 'gmail' ? a.provider === 'gmail' : a.provider === 'microsoft' && (kind === 'outlook') === (a.tenant === 'consumers'));
  }

  async setStyle(style: string) { const store = await this.need(); store.saveSettings({ ...store.settings(), style: style.slice(0, 600) }); }

  async setVip(entry: string, on: boolean) {
    const store = await this.need(), settings = store.settings(), value = entry.toLowerCase();
    const vip = settings.vip.filter(item => item !== value);
    if (on) vip.push(value);
    store.saveSettings({ ...settings, vip });
    return vip;
  }

  async setFilter(id: string, mode: MailFilterMode) {
    const store = await this.need(), account = store.account(id);
    if (account && account.filter !== mode) store.transaction(() => {
      if (mode !== 'none') store.finishExisting(id);
      store.cancelPendingAlerts(id);
      store.saveAccount({ ...account, filter: mode, filterEpoch: (account.filterEpoch ?? 0) + 1,
        ...(mode !== 'none' ? { triageSince: Date.now() } : {}) });
    });
  }

  async retryFilter(id: string) {
    const store = await this.need();
    if (!aiOn(store.account(id)?.filter)) throw new MailError('MAIL_AI_OFF', 403);
    store.retryFailed(id);
  }

  /** A tag on a mail: the mail, his question and one role sentence, with no history, no plan and no tools. The answer stays on his screen. */
  async ask(id: string, role: 'Coach' | 'Tutor', question: string) {
    const store = await this.need(), row = store.row(id);
    if (!row) throw new MailError('MAIL_NOT_FOUND', 404);
    if (!aiOn(store.account(row.account)?.filter)) throw new MailError('MAIL_AI_OFF', 403);
    if (!await this.filter.loggedIn()) throw new MailError('MAIL_ASK_FAILED', 502);
    const answer = await this.filter.ask(askPrompt(row.content, role, question));
    if (!answer) throw new MailError('MAIL_ASK_FAILED', 502);
    return stripLinks(answer);
  }

  async remove(id: string) {
    const store = await this.need(), account = store.account(id);
    store.removeAccount(id);
    this.waitUntil.delete(id);
    // A sign-in running now must not bring this mailbox back.
    if (account) for (const removed of this.signIns) removed.add(account.email.toLowerCase());
    if (account) await this.dropCredential(account.credential);
  }

  private async dropCredential(credential: string) {
    await this.secrets.remove(refreshName(credential));
    await this.secrets.remove(clientSecretName(credential));
    this.provider.forget(credential);
  }

  // ---- Alerts

  /** Unknown senders can raise one mark a day, all senders three, so a flood or one hostile sender cannot keep raising them. */
  private allowMark(store: MailStore, unknownSender: boolean) {
    const settings = store.settings(), today = localDay();
    if (settings.alertDay !== today) Object.assign(settings, { alertDay: today, alerts: 0, unknownAlerts: 0, pings: 0 });
    if (settings.alerts >= 3 || (unknownSender && settings.unknownAlerts >= 1)) { store.saveSettings(settings); return false; }
    settings.alerts += 1;
    if (unknownSender) settings.unknownAlerts += 1;
    store.saveSettings(settings);
    return true;
  }

  /** Only accounts where he allowed AI may ping the Coach: a no-AI account reaches no model, not even as a number. */
  private ping(store: MailStore, accountId: string, mailId: string) {
    if (!aiOn(store.account(accountId)?.filter)) return;
    const settings = store.settings();
    settings.pings += 1;
    store.saveSettings(settings);
    store.enqueueAlert(mailId, accountId);
  }

  /** Stable keys make recovery safe if the native event was accepted before this process stopped. */
  private async flushAlerts(store: MailStore) {
    for (const alert of store.pendingAlerts()) {
      if (this.store !== store) continue;
      // A Codex account's old alert never fires: AI is off there until he turns Haiku on, and that click clears it anyway.
      if (store.account(alert.account)?.filter === 'codex') { store.cancelAlert(alert.id); continue; }
      if (!aiOn(store.account(alert.account)?.filter)) continue;
      const row = store.row(alert.id);
      if (!row || !row.unread || !row.important || row.content.triageEligible === false) { store.cancelAlert(alert.id); continue; }
      const budget = store.settings(), day = localDay();
      if (budget.deliveryDay === day && budget.deliveredAlerts >= 3) break;
      try {
        await this.options.ping(`mail:${alert.id}`, MAIL_PING);
        if (this.store === store) store.transaction(() => {
          const latest = store.settings(), acceptedDay = localDay();
          store.saveSettings({ ...latest, deliveryDay: acceptedDay, deliveredAlerts: (latest.deliveryDay === acceptedDay ? latest.deliveredAlerts : 0) + 1 });
          store.alertQueued(alert.id);
        });
      } catch { /* Leave the same key pending; the role queue deduplicates it on recovery. */ }
    }
  }

  // ---- The filter

  /** Reads a few new mails per cycle on accounts where he allowed it. Older mail stays unread by any model. */
  private async filterSome(account: MailAccount, limit = FILTER_PER_CYCLE) {
    const store = this.store;
    if (!store) return;
    const selectedAccount = store.account(account.id);
    if (!selectedAccount || !aiOn(selectedAccount.filter)) return;
    const epoch = selectedAccount.filterEpoch ?? 0;
    const rows = store.unfiltered(account.id, selectedAccount.triageSince === undefined ? now() - 2 * DAY : 0, limit);
    if (!rows.length) return;
    if (!await this.filter.loggedIn()) {
      if (this.store !== store) return;
      const current = store.account(account.id);
      if (current?.filter === selectedAccount.filter && (current.filterEpoch ?? 0) === epoch) store.saveAccount({ ...current, state: 'filter-login-needed' });
      return;
    }
    for (const row of rows) {
      // He can turn AI off, or remove the account, while a read runs. No new read starts after that.
      if (this.store !== store) return;
      const before = store.account(account.id);
      if (before?.filter !== selectedAccount.filter || (before.filterEpoch ?? 0) !== epoch) return;
      const answer = await this.filter.ask(triagePrompt(row.content, store.settings().style, { receivedAt: new Date(row.receivedAt * 1000).toISOString(), now: new Date().toISOString() }));
      const current = this.store === store ? store.account(account.id) : null;
      if (!current || current.filter !== selectedAccount.filter || (current.filterEpoch ?? 0) !== epoch) return;
      const verdict = answer ? parseVerdict(answer) : null;
      if (!verdict) { store.update(row.id, row.important, { ...row.content, filterFailed: true }, true); continue; }
      store.transaction(() => {
        const content = { ...row.content, verdict, filterFailed: false };
        let important = row.important;
        // Sender rules retain their existing opt-in behaviour; the model cannot exceed the daily wake allowance.
        if (verdict.importance === 'high' && row.unread && content.triageEligible !== false && !store.hasAlert(row.id)) {
          if (this.allowMark(store, !onList(content, store.settings()))) { important = true; this.ping(store, account.id, row.id); }
          else content.alertHeld = true;
        }
        if (!store.update(row.id, important, content, true)) throw new MailError('MAIL_SAVE_FAILED', 503);
      });
      await this.flushAlerts(store);
    }
  }

  // ---- Sync

  private rowId(account: MailAccount, providerId: string) { return createHash('sha256').update(`${account.id}:${providerId}`).digest('hex').slice(0, 32); }

  /** Saves only sync progress, on the account as it is now. A removed account stays removed, and his AI choice or a new sign-in always wins over an older copy. */
  private persist(store: MailStore, { id, cursor, pending, syncedAt, state, capped, rebuilding }: MailAccount) {
    const current = store.account(id);
    if (current) store.saveAccount({ ...current, cursor, pending, syncedAt, state, capped, rebuilding });
  }

  /** False when the row could not be written: the caller keeps that mail in its queue. */
  private save(store: MailStore, parsed: ParsedMail, account: MailAccount): boolean {
    if (!store.account(account.id)) return true;
    const current = store.account(account.id)!;
    const eligible = aiOn(current.filter) && (parsed.receivedAtMs ?? parsed.receivedAt * 1000) >= (current.triageSince ?? (current.syncedAt ?? 0) * 1000);
    const content = { ...parsed.content, verifiedDomain: parsed.senderDomainVerified, bulk: parsed.bulk, providerId: parsed.providerId, webLink: parsed.webLink, triageEligible: eligible };
    const id = this.rowId(account, parsed.providerId), settings = store.settings(), known = store.row(id);
    // A known mail changed at the provider: its fields follow, its verdict stays, and no mark fires twice.
    // Reads made here never reach the provider, so its "unread" cannot undo them. Its "read" counts.
    if (known) {
      const next = { ...content, triageEligible: known.content.triageEligible, verdict: known.content.verdict, filterFailed: known.content.filterFailed, alertHeld: known.content.alertHeld, verifiedDomain: content.verifiedDomain ?? known.content.verifiedDomain };
      if (!store.update(id, known.important || isImportant(next, settings), next, Boolean(known.content.verdict || known.content.filterFailed || next.bulk || next.triageEligible === false))) return false;
      if (!parsed.unread) store.setUnread(id, false);
      return true;
    }
    const important = isImportant(content, settings);
    try {
      return store.transaction(() => {
        if (!store.put({ id, account: account.id, receivedAt: parsed.receivedAt, important, unread: parsed.unread, content }, content.bulk === true || !eligible)) throw new MailError('MAIL_SAVE_FAILED', 503);
        // Save the mark and its outbox entry together; a restart cannot strand a VIP alert.
        if (important && parsed.unread && eligible && !store.hasAlert(id) && this.allowMark(store, false)) this.ping(store, account.id, id);
        return true;
      });
    } catch { return false; }
  }

  private async syncOne(original: MailAccount) {
    const store = this.store;
    if (!store || this.busy.has(original.id) || (this.waitUntil.get(original.id) ?? 0) > Date.now()) return;
    this.busy.add(original.id);
    const account = { ...original };
    try {
      if (account.provider === 'gmail') await this.syncGmail(store, account); else await this.syncGraph(store, account);
      account.syncedAt = now();
    } catch (error) {
      const kind = error instanceof ProviderError ? error.kind : 'failed';
      if (kind === 'auth-required') account.state = 'sign-in-needed';
      else if (kind === 'rate-limited') { this.waitUntil.set(account.id, Date.now() + (error as ProviderError).seconds * 1000); account.state = 'waiting'; }
      else if (kind === 'resync') { account.cursor = null; account.state = 'partial'; }
      else account.state = 'failed';
    } finally { this.busy.delete(original.id); }
    if (this.store === store) this.persist(store, account);
  }

  private async syncGmail(store: MailStore, account: MailAccount) {
    if (account.cursor === null) {
      // The position comes first: a mail that lands during the listing also appears in the history, and a row id only exists once.
      const profile = await this.provider.get({ kind: 'gmailProfile' }, account);
      const history = profile.historyId === undefined ? null : String(profile.historyId);
      if (!history) throw new ProviderError('failed');
      let page: string | undefined, ids: string[] = [];
      do {
        const list = await this.provider.get({ kind: 'gmailList', pageToken: page }, account);
        ids.push(...(list.messages ?? []).map((m: { id: string }) => m.id));
        page = list.nextPageToken;
      } while (page && ids.length < MAX_INBOX);
      account.capped = Boolean(page);
      account.pending = ids.slice(0, MAX_INBOX);
      account.cursor = history;
      // After a rebuild, a row the provider no longer lists is gone, unless only part of the inbox was seen.
      if (!page) {
        const keep = new Set(ids.map(id => this.rowId(account, id)));
        for (const row of store.ids(account.id)) if (!keep.has(row)) store.delete(row);
      }
      if (!store.account(account.id)) return;
      this.persist(store, account);
    } else {
      let page: string | undefined, last = account.cursor;
      do {
        const list = await this.provider.get({ kind: 'gmailHistory', start: account.cursor, pageToken: page }, account);
        for (const record of list.history ?? []) {
          // An entry can hold only ids, and this read has no label filter: the full read below decides if it is inbox mail.
          for (const added of record.messagesAdded ?? []) { const id = added.message?.id; if (id && !account.pending.includes(id)) account.pending.push(id); }
          for (const gone of record.messagesDeleted ?? []) { const id = gone.message?.id; if (id) { store.delete(this.rowId(account, id)); account.pending = account.pending.filter(item => item !== id); } }
          for (const change of record.labelsRemoved ?? []) {
            const id = change.message?.id, labels: string[] = change.labelIds ?? [];
            if (!id) continue;
            // Out of the inbox at the provider: out of this list too. The mail at the provider does not change.
            if (labels.includes('INBOX')) store.delete(this.rowId(account, id));
            if (labels.includes('UNREAD')) store.setUnread(this.rowId(account, id), false);
          }
          for (const change of record.labelsAdded ?? []) {
            const id = change.message?.id, labels: string[] = change.labelIds ?? [];
            if (!id) continue;
            if (labels.includes('UNREAD')) store.setUnread(this.rowId(account, id), true);
            // An older mail moved back to the inbox.
            if (labels.includes('INBOX') && !store.has(this.rowId(account, id)) && !account.pending.includes(id)) account.pending.push(id);
          }
        }
        if (list.historyId !== undefined) last = String(list.historyId);
        page = list.nextPageToken;
      } while (page);
      account.cursor = last;
      if (!store.account(account.id)) return;
      this.persist(store, account);
    }
    let reads = 0;
    while (account.pending.length && reads < READS_PER_CYCLE) {
      const id = account.pending[0];
      if (!store.has(this.rowId(account, id))) {
        reads += 1;
        try {
          // A mail that cannot be written stays first in the queue for the next cycle.
          const message = await this.provider.get({ kind: 'gmailMessage', id }, account);
          const parsed = (message.labelIds ?? []).includes('INBOX') ? parseGmail(message) : null;
          if (parsed && !this.save(store, parsed, account)) throw new ProviderError('failed');
        } catch (error) { if (!(error instanceof ProviderError && error.kind === 'gone')) throw error; /* deleted since it was listed */ }
      }
      if (!store.account(account.id)) return;
      account.pending.shift();
    }
    account.state = account.pending.length ? 'partial' : 'ok';
  }

  private async syncGraph(store: MailStore, account: MailAccount) {
    let endpoint: Endpoint;
    if (account.cursor) endpoint = { kind: 'graphDeltaNext', url: account.cursor };
    else {
      account.rebuilding = [];
      endpoint = { kind: 'graphDeltaStart', sinceISO: new Date(Date.now() - 7 * DAY * 1000).toISOString().replace(/\.\d+Z$/, 'Z') };
    }
    for (let pages = 0; pages < 5; pages++) {
      const page = await this.provider.get(endpoint, account);
      for (const message of page.value ?? []) {
        if (typeof message.id !== 'string') continue;
        if (message['@removed'] !== undefined) { store.delete(this.rowId(account, message.id)); continue; }
        const parsed = parseGraph(message);
        if (!parsed) continue;
        if (!parsed.bulk) {
          try {
            const full = await this.provider.get({ kind: 'graphHeaders', id: message.id }, account);
            if (Array.isArray(full.internetMessageHeaders)) parsed.senderDomainVerified = graphVerifiedDomain(full.internetMessageHeaders, parsed.content.from);
          } catch { /* no proof this time; a later update can add it */ }
        }
        if (!this.save(store, parsed, account)) throw new ProviderError('failed');
        account.rebuilding?.push(this.rowId(account, message.id));
      }
      if (typeof page['@odata.nextLink'] === 'string') {
        account.cursor = page['@odata.nextLink']; account.state = 'partial';
        this.persist(store, account);
        endpoint = { kind: 'graphDeltaNext', url: page['@odata.nextLink'] };
        continue;
      }
      if (typeof page['@odata.deltaLink'] === 'string') {
        account.cursor = page['@odata.deltaLink']; account.state = 'ok';
        if (account.rebuilding) {
          const seen = new Set(account.rebuilding);
          for (const row of store.ids(account.id)) if (!seen.has(row)) store.delete(row);
          account.rebuilding = null;
        }
      }
      return;
    }
  }

  // ---- Connecting an account

  private endConnect() {
    if (!this.connecting) return;
    clearTimeout(this.connecting.timer);
    this.signIns.delete(this.connecting.removed);
    this.connecting.listener.close();
    this.connecting.listener.closeAllConnections();
    this.connecting = null;
  }

  /** Returns the sign-in page's address. He signs in himself, in his own browser. Sign-in is the only step when the provider's app is already set up. */
  async connect(kind: MailProviderKind, input: { expectedEmail?: string; clientId?: string; clientSecret?: string; tenant?: string }): Promise<string> {
    if (this.startingConnect) throw new MailError('MAIL_CONNECT_BUSY', 409);
    this.startingConnect = true;
    // Registered before the first wait: a removal from here on must hold.
    const removed = new Set<string>();
    this.signIns.add(removed);
    let started = false;
    try {
      const store = await this.need();
      const previous = this.reusableAccount(store.accounts(), kind);
      const expectedEmail = (input.expectedEmail ?? previous?.email ?? '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(expectedEmail) || expectedEmail.length > 254) throw new MailError('MAIL_EXPECTED_EMAIL_REQUIRED', 400);
      const clientId = input.clientId?.trim() || previous?.clientId;
      const tenant = kind === 'gmail' ? null : kind === 'outlook' ? 'consumers' : input.tenant?.trim() || previous?.tenant || null;
      if (!clientId || !/^[A-Za-z0-9._-]{1,200}$/.test(clientId) || (kind === 'microsoft365' && !/^[0-9a-fA-F-]{1,64}$/.test(tenant ?? ''))) throw new MailError('MAIL_INPUT', 400);
      const secret = input.clientSecret?.trim() || (clientId === previous?.clientId ? await this.secrets.read(clientSecretName(previous.credential)) : null);
      this.endConnect();
      const verifier = pkceRandom(), state = pkceRandom();
      const id = randomUUID();
      const account: MailAccount = { id, provider: kind === 'gmail' ? 'gmail' : 'microsoft', email: '', clientId, tenant, credential: id, cursor: null, pending: [], syncedAt: null, state: 'connecting', filter: 'none' };
      const listener = createServer((request, response) => {
        const reply = ({ status, text }: { status: number; text: string }) => {
          response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Cache-Control': 'no-store', Connection: 'close' });
          response.end(`<!doctype html><meta charset=utf-8><title>Mail</title><body style='font:17px -apple-system,sans-serif;margin:48px'>${text}`);
        };
        // Any local program can reach this port. A bad request gets a refusal: nothing it sends may stop the Board.
        let query: URLSearchParams;
        try { query = new URL(request.url ?? '/', 'http://x').searchParams; } catch { reply({ status: 400, text: 'This sign-in does not match. Nothing changed.' }); return; }
        void this.callback(query).then(reply, () => reply({ status: 500, text: 'Sign-in did not finish. Nothing changed. Go back to the Board.' }));
      });
      await new Promise<void>((done, fail) => { listener.once('error', fail); listener.listen(0, '127.0.0.1', done); });
      const { port } = listener.address() as { port: number };
      // Google wants the numeric loopback address; Microsoft registers http://localhost and accepts any port.
      const redirect = kind === 'gmail' ? `http://127.0.0.1:${port}` : `http://localhost:${port}`;
      const timer = setTimeout(() => {
        if (this.connecting?.state !== state) return;
        this.endConnect();
        this.connectState = { state: 'failed', code: 'MAIL_SIGN_IN_EXPIRED' };
      }, CONNECT_MS);
      timer.unref();
      this.connecting = { account, expectedEmail, verifier, state, secret, redirect, listener, timer, removed };
      started = true;
      this.connectState = { state: 'waiting' };
      const hosts = this.provider.hosts;
      const url = new URL(kind === 'gmail' ? `${hosts.googleAuth}/o/oauth2/v2/auth` : `${hosts.microsoftLogin}/${tenant}/oauth2/v2.0/authorize`);
      const query: Record<string, string> = { client_id: clientId, redirect_uri: redirect, response_type: 'code', state, code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256', login_hint: expectedEmail,
        ...(kind === 'gmail' ? { scope: 'https://www.googleapis.com/auth/gmail.readonly', access_type: 'offline', prompt: 'consent' } : { scope: 'offline_access Mail.Read User.Read', prompt: 'select_account' }) };
      for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
      return url.toString();
    } finally {
      this.startingConnect = false;
      if (!started) this.signIns.delete(removed);
    }
  }

  private async callback(query: URLSearchParams): Promise<{ status: number; text: string }> {
    const pending = this.connecting;
    if (!pending) return { status: 400, text: 'This sign-in has ended. Go back to the Board.' };
    if (query.get('state') !== pending.state) return { status: 400, text: 'This sign-in does not match. Nothing changed.' };
    clearTimeout(pending.timer);
    this.connecting = null;
    const finish = () => { this.signIns.delete(pending.removed); setTimeout(() => { pending.listener.close(); pending.listener.closeAllConnections(); }, 200).unref(); };
    const code = query.get('code');
    if (!code) {
      this.connectState = { state: 'failed', code: 'MAIL_SIGN_IN_REFUSED' };
      finish();
      return { status: 200, text: 'Sign-in was refused. Nothing changed. Go back to the Board.' };
    }
    const { account } = pending;
    try {
      const store = await this.need();
      await this.provider.exchange(account, code, pending.verifier, pending.redirect, pending.secret);
      if (pending.secret && !await this.secrets.write(clientSecretName(account.credential), pending.secret)) throw new ProviderError('failed');
      const me = await this.provider.get(account.provider === 'gmail' ? { kind: 'gmailProfile' } : { kind: 'graphMe' }, account);
      account.email = me.emailAddress ?? me.mail ?? me.userPrincipalName ?? '';
      if (account.email.toLowerCase() !== pending.expectedEmail) throw new MailError('MAIL_ACCOUNT_MISMATCH', 403);
      if (!account.email || pending.removed.has(account.email.toLowerCase())) throw new ProviderError('failed');
      // Signing in again to the same mailbox renews its sign-in. Its id, its mail and his AI choice stay. This one save, with no
      // wait before it, switches the client and the tokens together: a failure, a second sign-in or a running sync cannot mix them.
      const same = store.accounts().find(a => a.provider === account.provider && a.email.toLowerCase() === account.email.toLowerCase());
      const synced = same ? { ...same, clientId: account.clientId, tenant: account.tenant, credential: account.credential, state: same.state === 'sign-in-needed' ? 'partial' : same.state } : account;
      if (!store.saveAccount(synced)) throw new ProviderError('failed');
      if (same) { this.waitUntil.delete(same.id); await this.dropCredential(same.credential); }
      this.connectState = { state: 'connected' };
      finish();
      void this.syncOne(synced);
      return { status: 200, text: 'Connected. Go back to the Board.' };
    } catch (error) {
      await this.dropCredential(account.credential);
      this.connectState = { state: 'failed', code: error instanceof MailError ? error.code : 'MAIL_TOKEN_EXCHANGE' };
      finish();
      return { status: 200, text: 'Sign-in did not finish. Nothing changed. Go back to the Board.' };
    }
  }
}
