import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { chromium } from 'playwright-core';
import { BoardStore } from '../../server/store';
import { BoardService } from '../../server/service';
import { CalendarService } from '../../server/calendar';
import { MailService, MAIL_PING } from '../../server/mail';
import { createApi } from '../../server/app';
import { clientBuildId } from '../../server/client-build';
import { demoLearning } from '../../server/personal';
import { MemorySecrets, fakeHosts, signIn, until } from '../../tests/mail-helpers';
import { findChromium } from '../chat-bench/cdp';

/* Real components and APIs, fake providers/model, temporary homes only. Never the live Board or its mail. */
const out = resolve(process.argv[2] ?? '../proof'), beforeDist = process.argv[3] ? resolve(process.argv[3]) : null;
mkdirSync(out, { recursive: true });
const providerCalls: string[] = [], profiles = new Map<string, { email: string; google: boolean; challenge?: string }>();
const codes = new Map<string, { email: string; google: boolean; challenge: string }>();
const arrivals: string[] = [];
const provider = createServer((req, res) => {
  const url = new URL(req.url!, 'http://test'), chunks: Buffer[] = [];
  req.on('data', c => chunks.push(c)); req.on('end', () => {
    providerCalls.push(`${req.method} ${url.pathname}`);
    const send = (x: unknown, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(x)); };
    if (url.pathname.endsWith('/auth') || url.pathname.endsWith('/authorize')) {
      const code = randomUUID(), google = url.pathname.endsWith('/auth');
      codes.set(code, { email: google ? 'work@example.test' : 'personal@example.test', google, challenge: url.searchParams.get('code_challenge')! });
      res.statusCode = 302; res.setHeader('Location', `${url.searchParams.get('redirect_uri')}/?code=${code}&state=${url.searchParams.get('state')}`); res.end(); return;
    }
    if (url.pathname.endsWith('/token')) {
      const form = new URLSearchParams(Buffer.concat(chunks).toString()), code = codes.get(form.get('code')!);
      if (!code || createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== code.challenge) return send({}, 400);
      const access = randomUUID(), refresh = randomUUID(); profiles.set(access, code); profiles.set(refresh, code);
      return send({ access_token: access, refresh_token: refresh, expires_in: 3600 });
    }
    const profile = profiles.get((req.headers.authorization ?? '').replace('Bearer ', ''));
    if (!profile) return send({}, 401);
    if (url.pathname === '/oauth2/v3/userinfo') return send({ email: profile.email, sub: 'google-person', email_verified: true });
    if (url.pathname === '/v1.0/me') return send({ id: 'microsoft-person', mail: profile.email });
    if (url.pathname.endsWith('/users/me/profile')) return send({ emailAddress: profile.email, historyId: '100' });
    if (url.pathname === '/calendar/v3/users/me/calendarList') return send({ items: [{ id: 'work', summary: 'Work calendar', backgroundColor: '#4285f4' }] });
    if (url.pathname === '/v1.0/me/calendars') return send({ value: [{ id: 'personal', name: 'Personal calendar', hexColor: '#0078d4' }] });
    if (url.pathname.endsWith('/calendarView')) return send({ value: [{ id: 'm-event', subject: 'Personal appointment', iCalUId: 'ms-uid', start: { dateTime: '2026-11-06T15:00:00', timeZone: 'UTC' }, end: { dateTime: '2026-11-06T16:00:00', timeZone: 'UTC' } }] });
    if (url.pathname === '/calendar/v3/calendars/work/events') return send({ items: url.searchParams.has('syncToken') ? [] : [{ id: 'g-event', summary: 'Project meeting', iCalUID: 'google-uid', start: { dateTime: '2026-11-06T14:00:00+01:00' }, end: { dateTime: '2026-11-06T15:00:00+01:00' } }], nextSyncToken: 'sync-one' });
    if (url.pathname.endsWith('/users/me/messages')) return send({ messages: [] });
    if (url.pathname.endsWith('/history')) return send({ historyId: '101', history: arrivals.splice(0).map(id => ({ messagesAdded: [{ message: { id } }] })) });
    if (url.pathname.includes('/users/me/messages/')) {
      const id = url.pathname.split('/').pop()!;
      return send({ id, internalDate: String(Date.now()), labelIds: ['INBOX', 'UNREAD'], payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: "zephyr <zephyr@example.test>" }, { name: 'To', value: profile.email }, { name: 'Subject', value: id === 'synthetic-urgent' ? "Please confirm the zephyr today" : 'Another urgent synthetic request' }], body: { data: Buffer.from("Please confirm the changed zephyr time today.").toString('base64url') } } });
    }
    if (url.pathname.endsWith('/messages/delta')) return send({ value: [], '@odata.deltaLink': `${providerBase}/v1.0/me/mailFolders/inbox/messages/delta?cursor=one` });
    return send({}, 404);
  });
});
await new Promise<void>(r => provider.listen(0, '127.0.0.1', r));
const providerBase = `http://127.0.0.1:${(provider.address() as { port: number }).port}`;

async function appFor(dist: string) {
  const home = mkdtempSync(join(tmpdir(), 'calendar-mail-e2e-')), store = new BoardStore(join(home, 'board.sqlite'));
  const runtime = { home, dataDir: home, port: 0, demo: true, config: { sessionRoots: [] } };
  const service = new BoardService(runtime, store), calendarRuntime = { ...runtime, demo: false }, secrets = new MemorySecrets();
  const learning = { ...demoLearning(), today: [], trial: null };
  (service as any).calendar = new CalendarService(calendarRuntime, store.db, { learning: async () => learning, routines: async () => [], setTodayAction: async () => {} }, async () => {}, () => new Date('2026-11-06T10:00:00Z'), { secrets, hosts: fakeHosts(providerBase) });
  const fakeClaude = join(home, 'fake-claude');
  writeFileSync(fakeClaude, `#!${process.execPath}\nconst fs=require('node:fs'),a=process.argv.slice(2);if(a[0]==='auth'){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai'}));process.exit(0);}fs.readFileSync(0,'utf8');const m=a[a.indexOf('--model')+1];console.log(JSON.stringify({type:'result',is_error:false,result:JSON.stringify({importance:'high',needsReply:true,deadline:null,summary:'A synthetic zephyr needs confirmation.',draft:null}),modelUsage:{[m]:{outputTokens:5}}}));\n`); chmodSync(fakeClaude, 0o755);
  const notifications = new Map<string, string>();
  (service as any).mail = new MailService({ dataDir: home, secrets: new MemorySecrets(), hosts: fakeHosts(providerBase), claude: fakeClaude, pollSeconds: 0.1, ping: (key, note) => notifications.set(key, note) });
  service.mail.start();
  const api = createApi(service, { buildId: clientBuildId(dist) });
  api.use('*', serveStatic({ root: dist })); api.get('*', serveStatic({ path: join(dist, 'index.html') }));
  const server = serve({ fetch: api.fetch, hostname: '127.0.0.1', port: 0 });
  await new Promise<void>(r => server.once('listening', r));
  runtime.port = (server.address() as { port: number }).port; calendarRuntime.port = runtime.port;
  const base = `http://127.0.0.1:${runtime.port}`;
  assert.notEqual(runtime.port, 47831);
  return { service, base, notifications,
    async close() { service.mail.shutdown(); await service.calendar.shutdown(); await new Promise<void>(r => server.close(() => r())); store.close(); rmSync(home, { recursive: true, force: true }); } };
}

const browser = await chromium.launch({ executablePath: findChromium(), headless: true });
const results: string[] = [], errors: string[] = [], files: string[] = [];
async function capture(page: any, name: string) {
  const file = join(out, `${name}.jpg`); await page.screenshot({ path: file, type: 'jpeg', quality: 82 }); files.push(file);
}
async function context(theme: 'light' | 'dark', width: number) {
  const c = await browser.newContext({ viewport: { width, height: 960 }, colorScheme: theme, locale: 'en-US', timezoneId: 'Europe/Paris' });
  await c.addInitScript(t => { if (window !== window.top) return; localStorage.setItem('master-board.theme', t); }, theme);
  await c.route('**/*', route => { const u = new URL(route.request().url()); return ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && u.port !== '47831' ? route.continue() : route.abort(); });
  return c;
}
let before: Awaited<ReturnType<typeof appFor>> | null = null, after: Awaited<ReturnType<typeof appFor>> | null = null;
try {
  if (beforeDist) {
    before = await appFor(beforeDist);
    for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
      const c = await context(theme, width), page = await c.newPage();
      await page.goto(`${before.base}/calendrier?date=2026-11-06`); await page.waitForSelector('.cal__grid');
      if (width === 390) await page.click('.cal__filters');
      await capture(page, `before-calendar-${theme}-${width}`);
      await page.goto(`${before.base}/inbox?tab=mail`); await page.waitForSelector('.mailaccounts');
      await capture(page, `before-mail-${theme}-${width}`); await c.close();
    }
    await before.close(); before = null;
  }
  after = await appFor(resolve(process.env.CHAT_BENCH_DIST ?? 'dist'));
  // One real UI/API sign-in flow against the local fake provider. It never opens Google or Microsoft.
  const c = await context('light', 1440), page = await c.newPage(); page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${after.base}/calendrier?date=2026-11-06`); await page.waitForSelector('.cal-acct__add');
  await page.click('.cal-acct__add'); await page.fill('.cal-connect input[name="expectedEmail"]', 'work@example.test'); await page.fill('.cal-connect input[name="clientId"]', 'calendar-client');
  const popupPromise = c.waitForEvent('page'); await page.click('.cal-connect button[type="submit"]'); const popup = await popupPromise;
  await page.waitForSelector('.cal-acct', { timeout: 15_000 }); await popup.close();
  results.push('Google sign-in: real UI -> guarded API -> PKCE callback -> verified account -> calendar discovery');
  await signIn(await after.service.calendar.providers.connect('outlook', { expectedEmail: 'personal@example.test', clientId: 'microsoft-client' }));
  await until(() => after!.service.calendar.providers.view().accounts.length === 2 && !after!.service.calendar.providers.view().refreshing, 'Microsoft calendar');
  const settings = after.service.calendar.store.settings();
  after.service.calendar.settings({ expectedVersion: settings.version, calendars: settings.calendars.filter(x => ['google', 'microsoft'].includes(x.source)).map(x => ({ id: x.id, enabled: true, agentAccess: 'busy' })) });
  await after.service.calendar.providers.sync({ from: '2026-11-02T00:00:00Z', to: '2026-11-09T00:00:00Z' }, true);
  await page.reload(); await page.waitForSelector('.fc-event');
  assert.equal(await page.locator('.fc-event', { hasText: 'Project meeting' }).count(), 1);
  assert.equal(await page.locator('.fc-event', { hasText: 'Personal appointment' }).count(), 1);
  const privateView = JSON.stringify(await after.service.calendar.agentSnapshot({ from: '2026-11-02T00:00:00Z', to: '2026-11-09T00:00:00Z' }));
  assert.doesNotMatch(privateView, /work@example|personal@example|Project meeting|Personal appointment/);
  results.push('Both provider appointments render once; busy-only agent projection hides their titles and accounts');
  // Mail uses the real service and a fake no-tools Claude process, never a live mailbox or actual Coach.
  await signIn(await after.service.mail.connect('gmail', { expectedEmail: 'work@example.test', clientId: 'mail-client' }));
  await until(async () => (await after!.service.mail.accounts()).accounts.length === 1, 'Gmail account');
  await signIn(await after.service.mail.connect('outlook', { expectedEmail: 'personal@example.test', clientId: 'mail-ms-client' }));
  await until(async () => (await after!.service.mail.accounts()).accounts.length === 2, 'Outlook account');
  const mailAccount = (await after.service.mail.accounts()).accounts.find(x => x.provider === 'gmail')!;
  await after.service.mail.setFilter(mailAccount.id, 'claude'); arrivals.push('synthetic-urgent');
  await until(() => after!.notifications.size === 1, 'fixed-content Coach queue adapter notification');
  assert.equal([...after.notifications.values()][0], MAIL_PING);
  arrivals.push('synthetic-held');
  await until(async () => (await after!.service.mail.accounts()).accounts.some(a => a.heldAlerts === 1), 'visible allowance-held mail');
  assert.equal(after.notifications.size, 1, 'the existing unknown-sender limit holds');
  results.push('Synthetic provider mail -> real isolated-filter protocol -> one fixed-content notification; no real Coach/model invoked');
  await c.close();
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    const ctx = await context(theme, width), p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message));
    await p.goto(`${after.base}/calendrier?date=2026-11-06`); await p.waitForSelector('.cal__grid');
    if (width === 390) await p.click('.cal__filters');
    await p.waitForSelector('.cal-acct');
    await capture(p, `after-calendar-${theme}-${width}`);
    await p.click('.cal-acct__add'); await p.waitForSelector('.cal-connect');
    await p.fill('.cal-connect input[name="expectedEmail"]', 'other@example.test');
    await capture(p, `after-connect-${theme}-${width}`);
    // Reusable client: the provider deliberately returns the other identity.
    const popPromise = ctx.waitForEvent('page'); await p.click('.cal-connect button[type="submit"]'); const pop = await popPromise;
    await p.waitForSelector('.cal-connect__error', { timeout: 15_000 });
    assert.match(await p.locator('.cal-connect__error').innerText(), /other@example.test/);
    assert.doesNotMatch(await p.locator('.cal-connect__error').innerText(), /work@example.test/);
    await pop.close(); await capture(p, `after-mismatch-${theme}-${width}`);
    await p.goto(`${after.base}/inbox?tab=mail`); await p.waitForSelector('.mailbox__manage'); await p.click('.mailbox__manage'); await p.waitForSelector('.mailaccounts');
    assert.equal(await p.locator('input[name="expectedEmail"]').count(), 1);
    assert.match(await p.locator('.mailaccounts').innerText(), /held|limit/i, 'allowance-held alerts remain visible');
    await capture(p, `after-mail-${theme}-${width}`);
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    assert.equal(overflow, false, `mail width ${width}`);
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  assert.ok(providerCalls.every(x => x.startsWith('GET ') || x.endsWith('/token')));
  writeFileSync(join(out, 'result.json'), JSON.stringify({ passed: true, syntheticOnly: true, actualProviderConsent: false, actualCoachReceipt: false, results, screenshots: files, providerRequests: providerCalls.length, pageErrors: errors }, null, 2));
  console.log(JSON.stringify({ passed: true, results, screenshots: files.length, pageErrors: errors }));
} catch (error) {
  writeFileSync(join(out, 'failure.json'), JSON.stringify({ error: String(error), results, pageErrors: errors }, null, 2)); throw error;
} finally {
  await browser.close(); if (before) await before.close(); if (after) await after.close(); provider.closeAllConnections(); await new Promise<void>(r => provider.close(() => r()));
}
