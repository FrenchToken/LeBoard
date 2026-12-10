import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { signIn, testService, until } from './mail-helpers';

// A fake Google and Microsoft on loopback. Every mail here is synthetic.
const b64 = (text: string) => Buffer.from(text).toString('base64url');
const seen: { method: string; path: string }[] = [];
let fake: Server, base = '', ctx: ReturnType<typeof testService>;
let historyChanges: unknown[] = [];
const gone = new Set<string>(), attachment = new Set<string>();
let graphUpdate = false;
let challenge = '', historyMode: 'ok' | 'gone' | 'rate' = 'ok', graphMode: 'ok' | 'gone' = 'ok', gmailMail = [] as string[], newMail: string[] = [];

const gmailMessage = (id: string) => ({ id, internalDate: String(Date.now()), labelIds: ['INBOX', 'UNREAD'], snippet: `snip ${id}`,
  payload: { mimeType: 'multipart/alternative', headers: [
    { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass (p=NONE) header.from=client.example' },
    { name: 'Authentication-Results', value: 'attacker.example; dmarc=pass header.from=bank.example' },
    { name: 'From', value: 'Client <boss@client.example>' }, { name: 'To', value: 'me@gmail.test' }, { name: 'Subject', value: `Subject ${id}` }],
  parts: [{ mimeType: 'text/plain', filename: '', body: { data: b64(`body ${id}`) } }, { mimeType: 'text/html', filename: '', body: { data: b64(`<p>html ${id}</p>`) } }] } });

before(async () => {
  fake = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      seen.push({ method: req.method!, path: url.pathname });
      const json = (value: unknown, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
      if (url.pathname === '/o/oauth2/v2/auth' || url.pathname.endsWith('/oauth2/v2.0/authorize')) {
        challenge = url.searchParams.get('code_challenge')!;
        res.statusCode = 302; res.setHeader('Location', `${url.searchParams.get('redirect_uri')}/?code=the-code&state=${url.searchParams.get('state')}`); res.end(); return;
      }
      if (url.pathname === '/token' || url.pathname.endsWith('/oauth2/v2.0/token')) {
        if (form.get('grant_type') === 'authorization_code' && createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== challenge) return json({ error: 'bad_pkce' }, 400);
        return json({ access_token: 'access-token', refresh_token: 'REFRESH-CANARY', expires_in: 3600 });
      }
      if (req.headers.authorization !== 'Bearer access-token') return json({}, 401);
      if (url.pathname === '/gmail/v1/users/me/profile') return json({ emailAddress: 'me@gmail.test', historyId: '100' });
      if (url.pathname === '/gmail/v1/users/me/messages') return json({ messages: gmailMail.map(id => ({ id })) });
      if (url.pathname.startsWith('/gmail/v1/users/me/messages/')) {
        const id = url.pathname.split('/').pop()!;
        if (gone.has(id)) return json({}, 404);
        const message = gmailMessage(id);
        if (id.startsWith('sent')) message.labelIds = ['SENT'];
        if (attachment.has(id)) message.payload.parts = [{ mimeType: 'multipart/mixed', filename: 'private.eml', body: { data: '' }, parts: [{ mimeType: 'text/plain', filename: '', body: { data: b64('ATTACHED-CANARY') } }] }, { mimeType: 'text/plain', filename: '', body: { data: b64('real text') } }] as any;
        return json(message);
      }
      if (url.pathname === '/gmail/v1/users/me/history') {
        if (historyMode === 'gone') { historyMode = 'ok'; return json({}, 404); }
        if (historyMode === 'rate') { historyMode = 'ok'; res.setHeader('Retry-After', '1'); return json({}, 429); }
        const added = newMail.splice(0), changes = historyChanges.splice(0);
        return json({ historyId: '200', history: [...added.map(id => ({ messagesAdded: [{ message: { id, threadId: 't' } }] })), ...changes] });
      }
      if (url.pathname === '/v1.0/me') return json({ mail: 'me@company.test' });
      if (url.pathname.startsWith('/v1.0/me/messages/')) return graphUpdate ? json({ internetMessageHeaders: [{ name: 'Authentication-Results', value: 'spf=pass smtp.mailfrom=company.test; dmarc=pass action=none header.from=company.test;compauth=pass' }] }) : json({}, 503);
      if (url.pathname === '/v1.0/me/mailFolders/inbox/messages/delta') {
        if (graphMode === 'gone') { graphMode = 'ok'; return json({ error: { code: 'syncStateNotFound' } }, 400); }
        const message = (id: string, subject: string) => ({ id, subject, isRead: false, receivedDateTime: new Date().toISOString(), bodyPreview: subject, inferenceClassification: 'focused', from: { emailAddress: { name: 'Partner', address: 'partner@company.test' } }, toRecipients: [{ emailAddress: { address: 'me@company.test' } }], body: { contentType: 'html', content: `<p>${subject}</p>` } });
        if (url.searchParams.get('page') === '2') return json({ value: [message('g2', 'Graph second page')], '@odata.deltaLink': `${base}/v1.0/me/mailFolders/inbox/messages/delta?page=delta` });
        if (url.searchParams.get('page') === 'delta' && graphUpdate) return json({ value: [message('g2', 'Graph second page edited')], '@odata.deltaLink': `${base}/v1.0/me/mailFolders/inbox/messages/delta?page=delta` });
        if (url.searchParams.get('page') === 'delta') return json({ value: [{ id: 'g1', '@removed': { reason: 'deleted' } }], '@odata.deltaLink': `${base}/v1.0/me/mailFolders/inbox/messages/delta?page=delta` });
        return json({ value: [message('g1', 'Graph first page')], '@odata.nextLink': `${base}/v1.0/me/mailFolders/inbox/messages/delta?page=2` });
      }
      json({}, 404);
    });
  });
  await new Promise<void>(done => fake.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  ctx = testService(base);
  ctx.mail.start();
});
after(() => { ctx?.mail.shutdown(); fake?.closeAllConnections(); fake?.close(); if (ctx) rmSync(ctx.dataDir, { recursive: true, force: true }); });

const messages = () => ctx.mail.list(2000);
const accounts = async () => (await ctx.mail.accounts()).accounts;

test('Gmail: sign-in asks only to read, then seven days of inbox arrive', async () => {
  gmailMail = ['a1', 'a2'];
  const url = await ctx.mail.connect('gmail', { expectedEmail: 'me@gmail.test', clientId: 'client-1.apps.test', clientSecret: 'desktop-secret' });
  assert.equal(new URL(url).searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly');
  await signIn(url);
  await until(async () => (await messages()).length === 2, 'two mails');
  assert.equal((await accounts())[0].email, 'me@gmail.test');
  const mail = (await messages())[0];
  assert.equal(mail.verifiedDomain, 'client.example', 'the proof is the top header from the provider; the lower one names bank.example and counts for nothing');
  const body = await ctx.mail.body(mail.id);
  assert.match(body.html!, /html a/);
  assert.match(body.text, /body a/);
});

test('tokens go to the Keychain stand-in, and never come back through a route', async () => {
  assert.ok([...ctx.secrets.values.values()].includes('REFRESH-CANARY'));
  assert.ok([...ctx.secrets.values.values()].includes('desktop-secret'));
  const shown = JSON.stringify([await ctx.mail.accounts(), await messages(), ctx.mail.state()]);
  for (const secret of ['REFRESH-CANARY', 'desktop-secret', 'access-token']) assert.equal(shown.includes(secret), false, secret);
});

test('Gmail: a new mail arrives once, and an expired position rebuilds with no duplicate', async () => {
  newMail = ['a3'];
  await until(async () => (await messages()).length === 3, 'third mail');
  historyMode = 'gone'; gmailMail = ['a1', 'a2', 'a3'];
  await until(async () => (await accounts())[0].state === 'ok' && !seen.slice(-40).every(s => s.path !== '/gmail/v1/users/me/profile'), 'rebuild');
  assert.equal((await messages()).length, 3);
});

test('Gmail: when the provider says slow down, the sync waits and then continues', async () => {
  historyMode = 'rate'; newMail = ['a4'];
  await until(async () => (await messages()).length === 4, 'mail after the wait');
});

test('a second Gmail account needs only a sign-in: the app set up once is reused', async () => {
  assert.deepEqual((await ctx.mail.accounts()).reusable, ['gmail']);
  const url = await ctx.mail.connect('gmail', {});
  assert.equal(new URL(url).searchParams.get('client_id'), 'client-1.apps.test');
  await ctx.mail.connect('gmail', {});
  await assert.rejects(ctx.mail.connect('outlook', { expectedEmail: 'me@company.test' }), /MAIL_INPUT/, 'Outlook has no app yet');
});

const refreshKeys = () => [...ctx.secrets.values.keys()].filter(name => name.startsWith('refresh-'));

test('signing in again to the same mailbox renews it: same id, same mail, one token, no leftover', async () => {
  const before = await accounts(), ids = (await messages()).map(m => m.id).sort(), oldKeys = refreshKeys();
  await signIn(await ctx.mail.connect('gmail', {}));
  await until(() => ctx.mail.accounts().then(view => view.connect.state === 'connected'), 'connected');
  assert.deepEqual((await accounts()).map(a => a.id), before.map(a => a.id));
  assert.deepEqual((await messages()).map(m => m.id).sort(), ids);
  assert.equal(refreshKeys().length, 1);
  assert.notDeepEqual(refreshKeys(), oldKeys, 'the old sign-in is gone');
});

test('a bad request to the sign-in port cannot stop the Board', async () => {
  const { connect } = await import('node:net');
  const url = await ctx.mail.connect('gmail', {}), port = Number(new URL(new URL(url).searchParams.get('redirect_uri')!).port);
  for (const raw of ['GET http://[ HTTP/1.1\r\nHost: x\r\n\r\n', 'GET // HTTP/1.1\r\nHost: x\r\n\r\n', 'nonsense\r\n\r\n'])
    await new Promise<void>(done => { const socket = connect(port, '127.0.0.1', () => socket.write(raw)); socket.on('data', () => socket.destroy()); socket.on('close', () => done()); socket.on('error', () => done()); setTimeout(() => socket.destroy(), 300); });
  await signIn(url);
  await until(() => ctx.mail.accounts().then(view => view.connect.state === 'connected'), 'the same sign-in still ends');
});

test('Microsoft: pages arrive, a removal removes, and an expired position restarts', async () => {
  const before = (await messages()).length;
  const url = await ctx.mail.connect('microsoft365', { expectedEmail: 'me@company.test', clientId: 'ms-client', tenant: 'aaaa-bbbb' });
  assert.equal(new URL(url).searchParams.get('scope'), 'offline_access Mail.Read User.Read');
  await signIn(url);
  await until(async () => (await accounts()).some(a => a.email === 'me@company.test'), 'account');
  await until(async () => (await messages()).some(m => m.subject === 'Graph second page'), 'second page');
  await until(async () => !(await messages()).some(m => m.subject === 'Graph first page'), 'removal applied');
  assert.equal((await messages()).length, before + 1);
  graphMode = 'gone';
  await until(async () => (await accounts()).some(a => a.email === 'me@company.test' && a.state === 'ok'), 'restart');
});

test('reconnecting keeps an AI choice made during the sign-in', async () => {
  const gmail = (await accounts()).find(a => a.provider === 'gmail')!;
  await ctx.mail.setFilter(gmail.id, 'claude');
  const realWrite = ctx.secrets.write.bind(ctx.secrets);
  let pause: () => void = () => {}, paused = false;
  ctx.secrets.write = async (name, value) => { if (name.startsWith('refresh-') && !paused) { paused = true; await new Promise<void>(done => { pause = done; }); } return realWrite(name, value); };
  const finished = signIn(await ctx.mail.connect('gmail', {}));
  await until(() => paused, 'paused inside the renewal');
  await ctx.mail.setFilter(gmail.id, 'none');
  pause();
  await finished;
  ctx.secrets.write = realWrite;
  assert.equal((await accounts()).find(a => a.id === gmail.id)!.filter, 'none', 'his AI-off stays');
});

test('a reconnection that fails changes nothing: same mail, same client, same tokens, no leftover', async () => {
  const gmail = (await accounts()).find(a => a.provider === 'gmail')!, ids = (await messages()).map(m => m.id).sort();
  const secrets = new Map(ctx.secrets.values);
  const store = (ctx.mail as unknown as { store: { saveAccount: (a: unknown) => boolean } }).store, realSave = store.saveAccount.bind(store);
  store.saveAccount = account => (account as { clientId: string }).clientId === 'other-client' ? false : realSave(account);
  await signIn(await ctx.mail.connect('gmail', { expectedEmail: 'me@gmail.test', clientId: 'other-client', clientSecret: 'other-secret' }));
  store.saveAccount = realSave;
  await until(() => ctx.mail.accounts().then(view => view.connect.state === 'failed'), 'failed');
  assert.ok((await accounts()).some(a => a.id === gmail.id));
  assert.deepEqual((await messages()).map(m => m.id).sort(), ids);
  assert.deepEqual([...ctx.secrets.values.entries()].filter(([name]) => name !== 'data-key').sort(), [...secrets.entries()].filter(([name]) => name !== 'data-key').sort());
  assert.equal(new URL(await ctx.mail.connect('gmail', {})).searchParams.get('client_id'), 'client-1.apps.test');
});

test('removing an account removes its Keychain items', async () => {
  const before = refreshKeys().length, added = (await accounts()).find(a => a.provider === 'microsoft')!;
  await ctx.mail.remove(added.id);
  assert.equal(refreshKeys().length, before - 1);
  await signIn(await ctx.mail.connect('microsoft365', { expectedEmail: 'me@company.test', clientId: 'ms-client', tenant: 'aaaa-bbbb' }));
  await until(async () => (await accounts()).some(a => a.provider === 'microsoft'), 'back');
});

test('removing an account during its renewal holds: no account and no token come back', async () => {
  const realWrite = ctx.secrets.write.bind(ctx.secrets);
  const account = (await accounts()).find(a => a.provider === 'microsoft')!, count = (await accounts()).length, keys = refreshKeys().length;
  let pause: () => void = () => {}, paused = false;
  ctx.secrets.write = async (name, value) => { if (name.startsWith('refresh-') && !paused) { paused = true; await new Promise<void>(done => { pause = done; }); } return realWrite(name, value); };
  const finished = signIn(await ctx.mail.connect('microsoft365', {}));
  await until(() => paused, 'paused inside the renewal');
  await ctx.mail.remove(account.id);
  pause();
  await finished;
  ctx.secrets.write = realWrite;
  await until(() => ctx.mail.accounts().then(view => view.connect.state === 'failed'), 'refused');
  assert.equal((await accounts()).length, count - 1);
  assert.equal((await accounts()).some(a => a.provider === 'microsoft'), false);
  assert.equal(refreshKeys().length, keys - 1, 'the new token is gone too');
  await signIn(await ctx.mail.connect('microsoft365', { expectedEmail: 'me@company.test', clientId: 'ms-client', tenant: 'aaaa-bbbb' }));
  await until(async () => (await accounts()).some(a => a.provider === 'microsoft'), 'a later sign-in works');
});

test('removing an account while a sign-in starts holds too', async () => {
  const realRead = ctx.secrets.read.bind(ctx.secrets);
  const account = (await accounts()).find(a => a.provider === 'gmail')!, others = (await accounts()).length - 1;
  let pause: () => void = () => {}, paused = false;
  ctx.secrets.read = async name => { if (name.startsWith('client-secret-') && !paused) { paused = true; await new Promise<void>(done => { pause = done; }); } return realRead(name); };
  const starting = ctx.mail.connect('gmail', {});
  await until(() => paused, 'paused inside the start');
  await ctx.mail.remove(account.id);
  pause();
  const url = await starting;
  ctx.secrets.read = realRead;
  await signIn(url);
  await until(() => ctx.mail.accounts().then(view => view.connect.state === 'failed'), 'refused');
  assert.equal((await accounts()).length, others);
  assert.equal((await accounts()).some(a => a.provider === 'gmail'), false);
  assert.equal(refreshKeys().length, others, 'no token comes back');
  gmailMail = ['a1', 'a2', 'a3', 'a4'];
  const fresh = await ctx.mail.connect('gmail', { expectedEmail: 'me@gmail.test', clientId: 'client-1.apps.test', clientSecret: 'desktop-secret' });
  await signIn(fresh);
  await until(async () => (await accounts()).some(a => a.provider === 'gmail'), 'a later sign-in works');
  await until(async () => (await messages()).filter(m => m.subject.startsWith('Subject')).length >= 4, 'mail back');
});

test('nothing but reads and token exchanges reach the provider', () => {
  assert.deepEqual(seen.filter(s => s.method !== 'GET' && !s.path.endsWith('/token')), []);
});

test('the mail folder holds no sender text and no token, and only its owner can open it', () => {
  const folder = join(ctx.dataDir, 'mail');
  assert.equal(statSync(folder).mode & 0o777, 0o700);
  assert.equal(statSync(join(folder, 'mail.sqlite')).mode & 0o777, 0o600);
  for (const name of readdirSync(folder).filter(entry => statSync(join(folder, entry)).isFile())) {
    const bytes = readFileSync(join(folder, name));
    for (const canary of ['REFRESH-CANARY', 'desktop-secret', 'boss@client.example', 'Subject a1', 'me@gmail.test']) assert.equal(bytes.includes(canary), false, `${canary} in ${name}`);
  }
});

test('a marked sender makes the next mail important, and only then the count rises', async () => {
  assert.equal(ctx.mail.state().importantUnread, 0);
  await ctx.mail.setVip('boss@client.example', true);
  newMail = ['a5'];
  await until(() => ctx.mail.state().importantUnread === 1, 'one important');
  assert.equal((await messages()).find(m => m.subject === 'Subject a5')!.important, true);
  assert.equal(ctx.pings.length, 0, 'AI is off on this account, so it pings no model');
});

test('reading, archiving or deleting at the provider follows here; sent mail never enters the list', async () => {
  historyChanges = [{ labelsRemoved: [{ message: { id: 'a5' }, labelIds: ['UNREAD'] }] }];
  await until(() => ctx.mail.state().importantUnread === 0, 'read at the provider');
  historyChanges = [{ labelsRemoved: [{ message: { id: 'a4' }, labelIds: ['INBOX'] }] }, { messagesDeleted: [{ message: { id: 'a3' } }] }, { messagesAdded: [{ message: { id: 'sent1', threadId: 't' } }] }];
  await until(async () => { const left = (await messages()).map(m => m.subject); return !left.includes('Subject a3') && !left.includes('Subject a4'); }, 'archived and deleted');
  await until(() => seen.some(s => s.path.endsWith('/messages/sent1')), 'the full read decides');
  assert.equal((await messages()).some(m => m.subject === 'Subject sent1'), false);
});

test('a mail deleted since it was listed does not block the queue, and an attachment never counts as text', async () => {
  gone.add('gone1');
  newMail = ['gone1', 'a6'];
  await until(async () => (await messages()).some(m => m.subject === 'Subject a6'), 'mail after the missing one');
  assert.equal((await messages()).some(m => m.subject === 'Subject gone1'), false);
  attachment.add('a7');
  newMail = ['a7'];
  await until(async () => (await messages()).some(m => m.subject === 'Subject a7'), 'a7');
  const body = await ctx.mail.body((await messages()).find(m => m.subject === 'Subject a7')!.id);
  assert.doesNotMatch(body.text + body.html, /ATTACHED-CANARY/);
});

test('a Microsoft update keeps the local read and adds the proof that was missing', async () => {
  const stale = (await messages()).find(m => m.subject === 'Graph second page')!;
  assert.equal(stale.verifiedDomain, null);
  await ctx.mail.markRead(stale.id);
  graphUpdate = true;
  await until(async () => (await messages()).find(m => m.id === stale.id)?.verifiedDomain === 'company.test', 'proof added');
  const now = (await messages()).find(m => m.id === stale.id)!;
  assert.equal(now.unread, false, 'its unread does not undo a read made here');
  assert.equal(now.subject, 'Graph second page edited');
});

test('eight sign-ins at once leave one listener', async () => {
  const replies = await Promise.allSettled(Array.from({ length: 8 }, () => ctx.mail.connect('gmail', { expectedEmail: 'me@gmail.test', clientId: 'c.test' })));
  const started = replies.flatMap(r => r.status === 'fulfilled' ? [r.value] : []);
  assert.ok(started.length >= 1);
  const open = await Promise.all(started.map(url => fetch(new URL(url).searchParams.get('redirect_uri')!).then(() => true, () => false)));
  assert.equal(open.filter(Boolean).length, 1);
});
