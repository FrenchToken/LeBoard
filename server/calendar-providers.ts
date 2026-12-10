import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { CalendarDefinition, CalendarEvent, CalendarProviderAccountView, CalendarProviderAccountsView, CalendarProviderConnectInput, CalendarProviderKind, CalendarProviderSnapshot } from '../shared/calendar';
import { CalendarStore } from './calendar-store';
import { withoutDomainBump } from './store';
import { CalendarError, CalendarRangeSchema, calendarHash, overlaps } from './calendar-validation';
import { graphCalendarEvent, googleCalendarEvent, type ProviderEventSource } from './calendar-provider-events';
import { MailProvider, ProviderError, REAL_HOSTS, pkceChallenge, pkceRandom, type Endpoint, type ProviderAccount, type ProviderHosts } from './mail-provider';
import { KeychainSecrets, clientSecretName, refreshName, type MailSecrets } from './mail-secrets';

interface Account extends ProviderAccount {
  id: string; email: string; subject: string; state: CalendarProviderAccountView['state']; lastSyncedAt: string | null;
  from: string | null; to: string | null; error: string | null;
}
interface Cache { from: string; to: string; syncedAt: string; syncToken: string | null; events: Record<string, CalendarEvent> }
interface Range { from: string; to: string }
interface Pending {
  account: Account; expectedEmail: string; verifier: string; state: string; secret: string | null;
  redirect: string; listener: Server; timer: NodeJS.Timeout; removed: Set<string>; generation: number;
}
export interface CalendarProviderOptions { secrets?: MailSecrets; hosts?: ProviderHosts; pollSeconds?: number }
const ACCOUNTS = 'provider-accounts', CACHE_PREFIX = 'provider-cache:', MAX_PAGES = 50, MAX_EVENTS = 20_000;
const sourceOf = (account: Account) => account.provider === 'gmail' ? 'google' as const : 'microsoft' as const;
const prefixOf = (account: Account) => `${sourceOf(account)}:${account.id}:`;
const emailValid = (email: string) => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

/** Direct read-only calendars. Tokens use a separate Keychain service, never the Board database. */
export class CalendarProviders {
  private readonly secrets: MailSecrets;
  private readonly provider: MailProvider;
  private readonly pollMs: number;
  private timer: NodeJS.Timeout | null = null;
  private active: Promise<void> | null = null;
  private closed = false;
  private starting = false;
  private pending: Pending | null = null;
  private attempts = new Set<Set<string>>();
  private connectState: CalendarProviderAccountsView['connect'] = { state: 'idle' };
  private lastAttempt = 0;
  private wanted: Range | null = null;
  private attemptedRange = '';
  private attemptedSettings = 0;
  private forcePending = false;
  private connectGeneration = 0;
  private waiting = new Map<string, number>();

  constructor(readonly store: CalendarStore, readonly demo = false, options: CalendarProviderOptions = {}) {
    this.secrets = options.secrets ?? new KeychainSecrets('local.masterboard.calendar-tokens');
    this.provider = new MailProvider(options.hosts ?? REAL_HOSTS, this.secrets);
    this.pollMs = (options.pollSeconds ?? 60) * 1000;
  }
  private accounts(): Account[] { return JSON.parse(this.store.meta(ACCOUNTS) ?? '[]'); }
  private saveAccounts(accounts: Account[], silent = false) {
    const write = () => this.store.setMeta(ACCOUNTS, JSON.stringify(accounts));
    if (silent) withoutDomainBump(this.store.db, write); else write();
  }
  private current(account: Account) { return !this.closed && this.accounts().some(a => a.id === account.id && a.credential === account.credential); }
  private update(account: Account, values: Partial<Account>, silent = false) {
    if (!this.current(account)) return;
    this.saveAccounts(this.accounts().map(a => a.id === account.id ? { ...a, ...values } : a), silent);
  }
  private cache(id: string): Cache | null { return JSON.parse(this.store.meta(CACHE_PREFIX + id) ?? 'null'); }
  private defaultRange(): Range {
    const time = this.store.clock().getTime();
    return { from: new Date(time - 7 * 86_400_000).toISOString(), to: new Date(time + 60 * 86_400_000).toISOString() };
  }
  snapshot(): CalendarProviderSnapshot {
    return { accounts: this.accounts().map(a => ({ id: a.id, kind: a.provider === 'gmail' ? 'google' as const : a.tenant === 'consumers' ? 'outlook' as const : 'microsoft365' as const, email: a.email, provider: sourceOf(a), state: a.state,
      lastSyncedAt: a.lastSyncedAt, from: a.from, to: a.to, error: a.error })), refreshing: this.active !== null };
  }
  view(): CalendarProviderAccountsView {
    const accounts = this.accounts();
    return { ...this.snapshot(), connect: this.connectState, reusable: (['google', 'outlook', 'microsoft365'] as const).filter(kind => this.reusable(accounts, kind)) };
  }
  events(): CalendarEvent[] {
    return this.store.settings().calendars.filter(c => c.source === 'google' || c.source === 'microsoft').flatMap(c => Object.values(this.cache(c.id)?.events ?? {}));
  }
  refresh() { return this.sync(this.wanted ?? this.defaultRange(), true); }
  start() {
    if (this.timer || this.demo || this.closed) return;
    this.timer = setInterval(() => { void this.sync(this.wanted ?? this.defaultRange()); }, this.pollMs).unref();
    if (this.accounts().length) void this.sync(this.defaultRange());
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  async shutdown() {
    this.closed = true;
    this.stop();
    this.cancelConnect();
    await this.active;
  }
  private reusable(accounts: Account[], kind: CalendarProviderKind) {
    return accounts.find(a => kind === 'google' ? a.provider === 'gmail' : a.provider === 'microsoft' && (kind === 'outlook') === (a.tenant === 'consumers'));
  }
  private async drop(credential: string) {
    this.provider.forget(credential);
    await this.secrets.remove(refreshName(credential));
    await this.secrets.remove(clientSecretName(credential));
  }
  async remove(id: string) {
    if (this.demo) throw new CalendarError('CALENDAR_DEMO_READ_ONLY', 403);
    const account = this.accounts().find(a => a.id === id);
    if (!account) return;
    for (const removed of this.attempts) removed.add(account.email);
    this.saveAccounts(this.accounts().filter(a => a.id !== id));
    const prefix = prefixOf(account);
    for (const calendar of this.store.settings().calendars.filter(c => c.id.startsWith(prefix))) {
      this.store.deleteMeta(CACHE_PREFIX + calendar.id);
      this.store.deleteMeta(`provider-native:${calendar.id}`);
    }
    this.store.discover([], prefix);
    this.waiting.delete(id);
    await this.drop(account.credential);
  }

  /** All readers share one fetch. A newer requested window is queued, not lost behind an in-flight one. */
  sync(raw: Range, force = false): Promise<void> {
    const range = CalendarRangeSchema.parse(raw);
    if (this.closed || this.demo || !this.accounts().length) return Promise.resolve();
    this.wanted = range;
    if (this.active) { this.forcePending ||= force; return this.active; }
    const key = JSON.stringify(range);
    const settingsVersion = this.store.settings().version;
    if (!force && key === this.attemptedRange && settingsVersion === this.attemptedSettings && Date.now() - this.lastAttempt < this.pollMs) return Promise.resolve();
    this.lastAttempt = Date.now(); this.attemptedRange = key; this.attemptedSettings = settingsVersion;
    this.active = (async () => {
      for (const account of this.accounts()) {
        if (this.closed) return;
        if ((this.waiting.get(account.id) ?? 0) > Date.now()) continue;
        await this.syncAccount(account, range);
      }
    })().finally(() => {
      this.active = null;
      const forced = this.forcePending; this.forcePending = false;
      if (!this.closed && this.wanted && (forced || JSON.stringify(this.wanted) !== key)) void this.sync(this.wanted, true);
    });
    return this.active;
  }
  private assertCurrent(account: Account, calendarId?: string) {
    if (!this.current(account) || (calendarId && !this.store.settings().calendars.some(c => c.id === calendarId && c.enabled))) throw new CalendarError('CALENDAR_PROVIDER_SUPERSEDED', 409);
  }
  private async syncAccount(account: Account, range: Range) {
    this.update(account, { state: 'syncing' });
    try {
      const calendars: Omit<CalendarDefinition, 'enabled' | 'agentAccess'>[] = [], seen = new Set<string>();
      let page: string | undefined;
      for (let n = 0; n < MAX_PAGES; n++) {
        this.assertCurrent(account);
        const reply = await this.provider.get(account.provider === 'gmail' ? { kind: 'googleCalendars', pageToken: page } : { kind: 'graphCalendars', next: page }, account);
        const list = account.provider === 'gmail' ? reply.items : reply.value;
        if (!Array.isArray(list)) throw new CalendarError('CALENDAR_PROVIDER_DATA_INVALID', 503);
        for (const raw of list) {
          if (typeof raw.id !== 'string' || !raw.id) throw new CalendarError('CALENDAR_PROVIDER_DATA_INVALID', 503);
          if (raw.deleted || seen.has(raw.id)) continue;
          seen.add(raw.id);
          const id = prefixOf(account) + calendarHash(raw.id).slice(0, 24);
          const color = raw.backgroundColor ?? raw.hexColor;
          calendars.push({ id, source: sourceOf(account), title: String(raw.summary ?? raw.name ?? 'Calendar').slice(0, 1000), account: account.email,
            color: typeof color === 'string' && /^#[\da-f]{6}$/i.test(color) ? color : account.provider === 'gmail' ? '#4285f4' : '#0078d4' });
          if (calendars.length + this.store.settings().calendars.filter(c => !c.id.startsWith(prefixOf(account))).length > 500) throw new CalendarError('CALENDAR_PROVIDER_CALENDAR_LIMIT', 503);
          if (this.store.meta(`provider-native:${id}`) !== raw.id) withoutDomainBump(this.store.db, () => this.store.setMeta(`provider-native:${id}`, raw.id));
        }
        const next = account.provider === 'gmail' ? reply.nextPageToken : reply['@odata.nextLink'];
        if (!next) { page = undefined; break; }
        if (typeof next !== 'string' || next === page || n === MAX_PAGES - 1) throw new CalendarError('CALENDAR_PROVIDER_PAGE_LIMIT', 503);
        page = next;
      }
      this.assertCurrent(account);
      this.store.discover(calendars, prefixOf(account));
      let eventsChanged = false;
      for (const calendar of calendars) {
        if (!this.store.settings().calendars.some(c => c.id === calendar.id && c.enabled)) continue;
        const nativeId = this.store.meta(`provider-native:${calendar.id}`)!;
        const prev = this.cache(calendar.id);
        const cache = await this.readCalendar(account, calendar.id, nativeId, range);
        this.assertCurrent(account, calendar.id);
        const prevStrip = prev ? Object.fromEntries(Object.entries(prev.events).map(([k, e]) => [k, { ...e, provenance: { ...e.provenance, observedAt: '' } }])) : null;
        const nextStrip = Object.fromEntries(Object.entries(cache.events).map(([k, e]) => [k, { ...e, provenance: { ...e.provenance, observedAt: '' } }]));
        const same = prevStrip !== null && JSON.stringify(prevStrip) === JSON.stringify(nextStrip);
        const write = () => this.store.setMeta(CACHE_PREFIX + calendar.id, JSON.stringify(cache));
        if (same) withoutDomainBump(this.store.db, write);
        else { eventsChanged = true; write(); }
      }
      const sameAccountState = account.state === 'connected' && account.error === null;
      this.update(account, { state: 'connected', lastSyncedAt: this.store.clock().toISOString(), ...range, error: null }, !eventsChanged && sameAccountState);
    } catch (error) {
      if (!this.current(account)) return;
      if (error instanceof CalendarError && error.code === 'CALENDAR_PROVIDER_SUPERSEDED') { this.update(account, { state: 'connected' }); return; }
      const auth = error instanceof ProviderError && error.kind === 'auth-required';
      if (error instanceof ProviderError && error.kind === 'rate-limited') this.waiting.set(account.id, Date.now() + Math.max(1, error.seconds) * 1000);
      this.update(account, { state: auth ? 'sign-in-needed' : 'stale', error: auth ? 'CALENDAR_PROVIDER_SIGN_IN_REQUIRED' : error instanceof CalendarError ? error.code : 'CALENDAR_PROVIDER_READ_FAILED' });
    }
  }
  private async readCalendar(account: Account, id: string, nativeId: string, range: Range, reset = false): Promise<Cache> {
    const previous = this.cache(id), incremental = account.provider === 'gmail' && !reset && previous?.from === range.from && previous.to === range.to && previous.syncToken;
    const items = new Map<string, CalendarEvent>(incremental ? Object.entries(previous.events) : []);
    const source: ProviderEventSource = { source: sourceOf(account), accountId: account.id, calendarId: id, observedAt: this.store.clock().toISOString() };
    let page: string | undefined, token: string | null = null;
    try {
      for (let n = 0; n < MAX_PAGES; n++) {
        this.assertCurrent(account, id);
        const endpoint: Endpoint = account.provider === 'gmail'
          ? { kind: 'googleEvents', calendarId: nativeId, ...range, pageToken: page, syncToken: incremental || undefined }
          : { kind: 'graphCalendarView', calendarId: nativeId, ...range, next: page };
        const reply = await this.provider.get(endpoint, account), rows = account.provider === 'gmail' ? reply.items : reply.value;
        if (!Array.isArray(rows)) throw new CalendarError('CALENDAR_PROVIDER_DATA_INVALID', 503);
        for (const raw of rows) {
          this.assertCurrent(account, id);
          let original: Record<string, any> | undefined;
          if (account.provider === 'microsoft' && raw.isAllDay && !raw.isCancelled) {
            if (typeof raw.originalStartTimeZone !== 'string' || !raw.originalStartTimeZone) throw new CalendarError('CALENDAR_PROVIDER_TIME_INVALID', 503);
            original = await this.provider.get({ kind: 'graphCalendarEvent', calendarId: nativeId, id: raw.id, timeZone: raw.originalStartTimeZone }, account);
          }
          const parsed = account.provider === 'gmail' ? googleCalendarEvent(raw, source) : graphCalendarEvent(raw, source, original);
          if (parsed && overlaps(parsed, range.from, range.to)) items.set(raw.id, parsed); else items.delete(raw.id);
          if (items.size > MAX_EVENTS) throw new CalendarError('CALENDAR_PROVIDER_EVENT_LIMIT', 503);
        }
        const next = account.provider === 'gmail' ? reply.nextPageToken : reply['@odata.nextLink'];
        if (!next) { token = typeof reply.nextSyncToken === 'string' ? reply.nextSyncToken : null; break; }
        if (typeof next !== 'string' || next === page || n === MAX_PAGES - 1) throw new CalendarError('CALENDAR_PROVIDER_PAGE_LIMIT', 503);
        page = next;
      }
      return { ...range, syncedAt: this.store.clock().toISOString(), syncToken: token, events: Object.fromEntries(items) };
    } catch (error) {
      if (incremental && error instanceof ProviderError && error.kind === 'resync') return this.readCalendar(account, id, nativeId, range, true);
      throw error;
    }
  }

  private cancelConnect() {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    this.attempts.delete(this.pending.removed);
    this.pending.listener.close(); this.pending.listener.closeAllConnections(); this.pending = null;
  }
  async connect(kind: CalendarProviderKind, input: CalendarProviderConnectInput): Promise<string> {
    if (this.demo || this.closed) throw new CalendarError('CALENDAR_DEMO_READ_ONLY', 403);
    if (this.starting) throw new CalendarError('CALENDAR_PROVIDER_CONNECT_BUSY', 409);
    const expectedEmail = input.expectedEmail.trim().toLowerCase();
    if (!emailValid(expectedEmail)) throw new CalendarError('CALENDAR_PROVIDER_ADDRESS_REQUIRED', 400);
    this.starting = true;
    const removed = new Set<string>(); this.attempts.add(removed); let started = false;
    try {
      const reusable = this.reusable(this.accounts().filter(a => a.email === expectedEmail), kind) ?? this.reusable(this.accounts(), kind), clientId = input.clientId?.trim() || reusable?.clientId;
      const tenant = kind === 'google' ? null : kind === 'outlook' ? 'consumers' : input.tenant?.trim() || reusable?.tenant || null;
      if (!clientId || !/^[A-Za-z0-9._-]{1,200}$/.test(clientId) || kind === 'microsoft365' && !/^[0-9a-fA-F-]{1,64}$/.test(tenant ?? '')) throw new CalendarError('CALENDAR_PROVIDER_APP_REQUIRED', 400);
      const secret = input.clientSecret?.trim() || (clientId === reusable?.clientId ? await this.secrets.read(clientSecretName(reusable.credential)) : null);
      this.cancelConnect();
      const generation = ++this.connectGeneration;
      const account: Account = { id: randomUUID(), provider: kind === 'google' ? 'gmail' : 'microsoft', email: '', subject: '', clientId, tenant,
        credential: randomUUID(), state: 'connected', lastSyncedAt: null, from: null, to: null, error: null };
      const verifier = pkceRandom(), state = pkceRandom();
      const listener = createServer((request, response) => {
        let query: URLSearchParams;
        try { query = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams; } catch { response.writeHead(400); response.end(); return; }
        void this.callback(query).then(result => {
          response.writeHead(result.status, { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'", Connection: 'close' });
          response.end(`<!doctype html><title>Calendar sign-in</title><p>${result.text}</p>`);
        }, () => { response.writeHead(500); response.end('Sign-in failed. Return to the Board.'); });
      });
      await new Promise<void>((done, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', done); });
      const port = (listener.address() as { port: number }).port;
      const redirect = `http://${kind === 'google' ? '127.0.0.1' : 'localhost'}:${port}`;
      const timer = setTimeout(() => { if (this.pending?.state === state) { this.cancelConnect(); this.connectState = { state: 'failed', code: 'CALENDAR_PROVIDER_SIGN_IN_EXPIRED' }; } }, 600_000).unref();
      this.pending = { account, expectedEmail, verifier, state, secret, redirect, listener, timer, removed, generation }; started = true;
      this.connectState = { state: 'waiting' };
      const hosts = this.provider.hosts, url = new URL(kind === 'google' ? `${hosts.googleAuth}/o/oauth2/v2/auth` : `${hosts.microsoftLogin}/${tenant}/oauth2/v2.0/authorize`);
      const values = { client_id: clientId, redirect_uri: redirect, response_type: 'code', state, code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256', login_hint: expectedEmail,
        ...(kind === 'google' ? { scope: 'openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly', access_type: 'offline', prompt: 'consent' } : { scope: 'offline_access User.Read Calendars.ReadBasic', prompt: 'select_account' }) };
      for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
      return url.toString();
    } finally { this.starting = false; if (!started) this.attempts.delete(removed); }
  }
  private async callback(query: URLSearchParams): Promise<{ status: number; text: string }> {
    const pending = this.pending;
    if (!pending || pending.state !== query.get('state')) return { status: 400, text: 'This sign-in does not match. Nothing changed.' };
    clearTimeout(pending.timer); this.pending = null;
    const finish = () => { this.attempts.delete(pending.removed); setTimeout(() => { pending.listener.close(); pending.listener.closeAllConnections(); }, 200).unref(); };
    const { account } = pending;
    try {
      const code = query.get('code');
      if (!code) throw new CalendarError('CALENDAR_PROVIDER_SIGN_IN_REFUSED', 400);
      await this.provider.exchange(account, code, pending.verifier, pending.redirect, pending.secret);
      if (pending.secret && !await this.secrets.write(clientSecretName(account.credential), pending.secret)) throw new CalendarError('CALENDAR_PROVIDER_KEYCHAIN_UNAVAILABLE', 503);
      const profile = await this.provider.get(account.provider === 'gmail' ? { kind: 'googleIdentity' } : { kind: 'graphMe' }, account);
      account.email = String(profile.email ?? profile.mail ?? profile.userPrincipalName ?? '').trim().toLowerCase();
      account.subject = String(account.provider === 'gmail' ? profile.sub ?? '' : profile.id ?? '');
      if (account.email !== pending.expectedEmail || account.provider === 'gmail' && profile.email_verified !== true) throw new CalendarError('CALENDAR_IDENTITY_MISMATCH', 403);
      if (!account.subject) throw new CalendarError('CALENDAR_IDENTITY_MISMATCH', 403);
      if (this.closed || pending.generation !== this.connectGeneration || pending.removed.has(account.email)) throw new CalendarError('CALENDAR_PROVIDER_SUPERSEDED', 409);
      const same = this.accounts().find(a => a.provider === account.provider && a.email === account.email);
      if (same && same.subject !== account.subject) throw new CalendarError('CALENDAR_IDENTITY_MISMATCH', 403);
      const saved = same ? { ...same, clientId: account.clientId, tenant: account.tenant, credential: account.credential, subject: account.subject, state: 'connected' as const, error: null } : account;
      this.saveAccounts([...this.accounts().filter(a => a.id !== same?.id), saved]);
      if (same) { this.waiting.delete(same.id); await this.drop(same.credential).catch(() => {}); }
      this.connectState = { state: 'connected' };
      finish(); void this.sync(this.wanted ?? this.defaultRange(), true);
      return { status: 200, text: 'Connected. Return to the Board and choose your calendars.' };
    } catch (error) {
      await this.drop(account.credential);
      if (pending.generation === this.connectGeneration) this.connectState = { state: 'failed', code: error instanceof CalendarError ? error.code : 'CALENDAR_PROVIDER_SIGN_IN_FAILED' };
      finish(); return { status: 200, text: 'Sign-in did not finish. Nothing changed. Return to the Board.' };
    }
  }
}
