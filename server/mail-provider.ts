import { createHash, randomBytes } from 'node:crypto';
import { clientSecretName, refreshName, type MailSecrets } from './mail-secrets';
import type { MailAccount } from './mail-store';

/*
 * The only code that talks to Google and Microsoft. Every request is one case of `Endpoint`, a read or a token exchange.
 * There is no case that sends, forwards, deletes or archives, and no way to pass a free address, so no caller can reach one.
 * Mail grants use gmail.readonly and Mail.Read. Separate calendar grants use read-only list/basic event scopes.
 */
export interface ProviderHosts { googleAuth: string; googleToken: string; gmail: string; microsoftLogin: string; graph: string; googleCalendar?: string }
export const REAL_HOSTS: ProviderHosts = { googleAuth: 'https://accounts.google.com', googleToken: 'https://oauth2.googleapis.com', gmail: 'https://gmail.googleapis.com', microsoftLogin: 'https://login.microsoftonline.com', graph: 'https://graph.microsoft.com', googleCalendar: 'https://www.googleapis.com' };
/** The same read-only token transport serves mail and calendar grants, with separate Keychain services. */
export type ProviderAccount = Pick<MailAccount, 'provider' | 'tenant' | 'clientId' | 'credential'>;

export type Endpoint =
  | { kind: 'gmailProfile' }
  | { kind: 'gmailList'; pageToken?: string }
  | { kind: 'gmailMessage'; id: string }
  | { kind: 'gmailHistory'; start: string; pageToken?: string }
  | { kind: 'graphMe' }
  | { kind: 'graphDeltaStart'; sinceISO: string }
  | { kind: 'graphDeltaNext'; url: string }
  | { kind: 'graphHeaders'; id: string }
  | { kind: 'googleIdentity' }
  | { kind: 'googleCalendars'; pageToken?: string }
  | { kind: 'googleEvents'; calendarId: string; from: string; to: string; pageToken?: string; syncToken?: string }
  | { kind: 'graphCalendars'; next?: string }
  | { kind: 'graphCalendarView'; calendarId: string; from: string; to: string; next?: string }
  | { kind: 'graphCalendarEvent'; calendarId: string; id: string; timeZone: string };

const GRAPH_SELECT = 'subject,from,toRecipients,replyTo,receivedDateTime,isRead,bodyPreview,body,internetMessageId,conversationId,inferenceClassification,webLink';

export function endpointUrl(endpoint: Endpoint, hosts: ProviderHosts): string | null {
  const gmail = `${hosts.gmail}/gmail/v1/users/me`, page = (token?: string) => token ? `&pageToken=${encodeURIComponent(token)}` : '';
  switch (endpoint.kind) {
    case 'googleIdentity': return `${hosts.googleCalendar ?? hosts.gmail}/oauth2/v3/userinfo`;
    case 'googleCalendars': return `${hosts.googleCalendar ?? hosts.gmail}/calendar/v3/users/me/calendarList?maxResults=250${page(endpoint.pageToken)}`;
    case 'googleEvents': {
      const query = new URLSearchParams({ maxResults: '1000', singleEvents: 'true', showDeleted: 'true' });
      if (endpoint.syncToken) query.set('syncToken', endpoint.syncToken);
      else { query.set('timeMin', endpoint.from); query.set('timeMax', endpoint.to); }
      if (endpoint.pageToken) query.set('pageToken', endpoint.pageToken);
      return `${hosts.googleCalendar ?? hosts.gmail}/calendar/v3/calendars/${encodeURIComponent(endpoint.calendarId)}/events?${query}`;
    }
    case 'graphCalendars': {
      const path = '/v1.0/me/calendars';
      if (!endpoint.next) return `${hosts.graph}${path}?$select=id,name,hexColor&$top=100`;
      try { const url = new URL(endpoint.next); return url.origin === new URL(hosts.graph).origin && url.pathname === path && !url.username && !url.password ? url.toString() : null; } catch { return null; }
    }
    case 'graphCalendarView': {
      const path = `/v1.0/me/calendars/${encodeURIComponent(endpoint.calendarId)}/calendarView`;
      if (!endpoint.next) return `${hosts.graph}${path}?${new URLSearchParams({ startDateTime: endpoint.from, endDateTime: endpoint.to, '$top': '1000', '$select': 'id,subject,start,end,isAllDay,isCancelled,iCalUId,originalStart,originalStartTimeZone,webLink' })}`;
      try { const url = new URL(endpoint.next); return url.origin === new URL(hosts.graph).origin && url.pathname === path && !url.username && !url.password ? url.toString() : null; } catch { return null; }
    }
    case 'graphCalendarEvent':
      return /^[A-Za-z0-9 ._/+\-:]{1,100}$/.test(endpoint.timeZone) ? `${hosts.graph}/v1.0/me/calendars/${encodeURIComponent(endpoint.calendarId)}/events/${encodeURIComponent(endpoint.id)}?$select=id,start,end,isAllDay` : null;
    case 'gmailProfile': return `${gmail}/profile`;
    case 'gmailList': return `${gmail}/messages?labelIds=INBOX&q=newer_than%3A7d&maxResults=100${page(endpoint.pageToken)}`;
    case 'gmailMessage': return `${gmail}/messages/${encodeURIComponent(endpoint.id)}?format=full`;
    case 'gmailHistory': return `${gmail}/history?historyTypes=messageAdded&historyTypes=messageDeleted&historyTypes=labelAdded&historyTypes=labelRemoved&startHistoryId=${encodeURIComponent(endpoint.start)}${page(endpoint.pageToken)}`;
    case 'graphMe': return `${hosts.graph}/v1.0/me?$select=id,mail,userPrincipalName`;
    case 'graphDeltaStart': return `${hosts.graph}/v1.0/me/mailFolders/inbox/messages/delta?$select=${GRAPH_SELECT}&$filter=receivedDateTime+ge+${endpoint.sinceISO}`;
    case 'graphHeaders': return `${hosts.graph}/v1.0/me/messages/${encodeURIComponent(endpoint.id)}?$select=internetMessageHeaders`;
    case 'graphDeltaNext': {
      // A page link comes from the provider's reply. It may only continue this same read.
      try {
        const url = new URL(endpoint.url);
        return endpoint.url.startsWith(`${hosts.graph}/v1.0/me/mailFolders/`) && url.pathname.endsWith('/messages/delta') ? endpoint.url : null;
      } catch { return null; }
    }
  }
}

export class ProviderError extends Error {
  constructor(readonly kind: 'auth-required' | 'rate-limited' | 'resync' | 'gone' | 'failed', readonly seconds = 0) { super(kind); }
}

export class MailProvider {
  private access = new Map<string, { token: string; until: number }>();
  private revoked = new Set<string>();
  constructor(readonly hosts: ProviderHosts, private secrets: MailSecrets) {}

  private assertActive(account: ProviderAccount) {
    if (this.revoked.has(account.credential)) throw new ProviderError('auth-required');
  }
  private async saveRefresh(account: ProviderAccount, token: string) {
    this.assertActive(account);
    const saved = await this.secrets.write(refreshName(account.credential), token);
    // A removal can finish while Keychain is writing. Remove that late write as well.
    if (this.revoked.has(account.credential)) {
      await this.secrets.remove(refreshName(account.credential));
      throw new ProviderError('auth-required');
    }
    if (!saved) throw new ProviderError('auth-required');
  }

  private tokenUrl(account: Pick<MailAccount, 'provider' | 'tenant'>) {
    return account.provider === 'gmail' ? `${this.hosts.googleToken}/token` : `${this.hosts.microsoftLogin}/${account.tenant ?? 'consumers'}/oauth2/v2.0/token`;
  }

  private async tokenRequest(account: Pick<MailAccount, 'provider' | 'tenant'>, values: Record<string, string>) {
    return fetch(this.tokenUrl(account), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values), redirect: 'error', signal: AbortSignal.timeout(30_000) });
  }

  /** Exchanges the sign-in code. The refresh token goes straight to the Keychain and is never returned. */
  async exchange(account: ProviderAccount, code: string, verifier: string, redirect: string, clientSecret: string | null) {
    const values: Record<string, string> = { grant_type: 'authorization_code', code, client_id: account.clientId, redirect_uri: redirect, code_verifier: verifier };
    if (clientSecret) values.client_secret = clientSecret;
    const response = await this.tokenRequest(account, values);
    const body = response.ok ? await response.json() as Record<string, any> : null;
    if (!body?.access_token || !body.refresh_token) throw new ProviderError('auth-required');
    await this.saveRefresh(account, body.refresh_token);
    this.assertActive(account);
    this.access.set(account.credential, { token: body.access_token, until: Date.now() + (Number(body.expires_in ?? 3000) - 60) * 1000 });
  }

  private async accessToken(account: ProviderAccount) {
    this.assertActive(account);
    const cached = this.access.get(account.credential);
    if (cached && cached.until > Date.now()) return cached.token;
    const refresh = await this.secrets.read(refreshName(account.credential));
    this.assertActive(account);
    if (!refresh) throw new ProviderError('auth-required');
    const values: Record<string, string> = { grant_type: 'refresh_token', refresh_token: refresh, client_id: account.clientId };
    const secret = await this.secrets.read(clientSecretName(account.credential));
    this.assertActive(account);
    if (secret) values.client_secret = secret;
    const response = await this.tokenRequest(account, values);
    if (!response.ok) throw new ProviderError(response.status === 400 || response.status === 401 ? 'auth-required' : 'failed');
    const body = await response.json() as Record<string, any>;
    this.assertActive(account);
    if (!body.access_token) throw new ProviderError('failed');
    // Microsoft replaces the refresh token on each use.
    if (body.refresh_token) await this.saveRefresh(account, body.refresh_token);
    this.assertActive(account);
    this.access.set(account.credential, { token: body.access_token, until: Date.now() + (Number(body.expires_in ?? 3000) - 60) * 1000 });
    return body.access_token as string;
  }

  forget(credential: string) { this.revoked.add(credential); this.access.delete(credential); }

  /** The one read path. Only GET, only an `Endpoint`. */
  async get(endpoint: Endpoint, account: ProviderAccount): Promise<Record<string, any>> {
    const url = endpointUrl(endpoint, this.hosts);
    if (!url) throw new ProviderError('failed');
    const headers: Record<string, string> = { Authorization: `Bearer ${await this.accessToken(account)}` };
    this.assertActive(account);
    if (account.provider !== 'gmail') headers.Prefer = endpoint.kind === 'graphCalendarEvent'
      ? `IdType="ImmutableId", outlook.timezone="${endpoint.timeZone}"`
      : endpoint.kind === 'graphCalendarView' || endpoint.kind === 'graphCalendars'
        ? 'IdType="ImmutableId", outlook.timezone="UTC"' : 'odata.maxpagesize=50, outlook.body-content-type="html"';
    const response = await fetch(url, { method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (response.status === 200) return await response.json() as Record<string, any>;
    if (response.status === 401) { this.access.delete(account.credential); throw new ProviderError('auth-required'); }
    if (response.status === 404 && endpoint.kind === 'gmailHistory') throw new ProviderError('resync');
    if (response.status === 404 && endpoint.kind === 'gmailMessage') throw new ProviderError('gone');
    if (response.status === 410) throw new ProviderError('resync');
    if (response.status === 429 || response.status === 503) throw new ProviderError('rate-limited', Number(response.headers.get('retry-after')) || 60);
    if (response.status === 403 && account.provider === 'gmail') throw new ProviderError('rate-limited', 60);
    if (account.provider !== 'gmail') {
      const code = await response.json().then((body: any) => body?.error?.code, () => null);
      if (code === 'syncStateNotFound') throw new ProviderError('resync');
    }
    throw new ProviderError('failed');
  }
}

/** Sign-in in his own browser: code flow with PKCE. */
export const pkceRandom = () => randomBytes(32).toString('base64url');
export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
