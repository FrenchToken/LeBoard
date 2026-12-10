import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { MailService, MAIL_PING } from '../server/mail';
import { MemorySecrets, fakeClaudeMail, fakeHosts, signIn, until } from './mail-helpers';

async function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), 'mail-recovery-')), secrets = new MemorySecrets();
  const messages = new Map<string, { at: number; subject: string }>([['old', { at: Date.now() - 60_000, subject: 'Historical mail' }]]);
  const incoming: string[] = [], removed: string[] = [], seen: string[] = [], attempts: string[] = [], accepted = new Map<string, string>();
  let failPing = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://local'); seen.push(url.pathname); req.resume();
    req.on('end', () => {
      const send = (v: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(v)); };
      if (url.pathname.endsWith('/auth')) { res.statusCode = 302; res.setHeader('Location', `${url.searchParams.get('redirect_uri')}/?code=test&state=${url.searchParams.get('state')}`); res.end(); return; }
      if (url.pathname === '/token') return send({ access_token: 'fake-access', refresh_token: 'fake-refresh', expires_in: 3600 });
      if (url.pathname.endsWith('/profile')) return send({ emailAddress: 'owner@example.test', historyId: '100' });
      if (url.pathname.endsWith('/users/me/messages')) return send({ messages: [{ id: 'old' }] });
      if (url.pathname.endsWith('/history')) return send({ historyId: '101', history: [...incoming.splice(0).map(id => ({ messagesAdded: [{ message: { id } }] })), ...removed.splice(0).map(id => ({ messagesDeleted: [{ message: { id } }] }))] });
      if (url.pathname.includes('/messages/')) {
        const id = url.pathname.split('/').pop()!, m = messages.get(id)!;
        return send({ id, internalDate: String(m.at), labelIds: ['INBOX', 'UNREAD'], payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Sender <sender@example.test>' }, { name: 'To', value: 'owner@example.test' }, { name: 'Subject', value: m.subject }], body: { data: Buffer.from(m.subject).toString('base64url') } } });
      }
      res.statusCode = 404; send({});
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const claude = fakeClaudeMail(dataDir);
  const reply = (importance: 'high' | 'normal' | 'low' | 'invalid', delay = 0) =>
    claude.reply(importance === 'invalid' ? 'not JSON' : JSON.stringify({ importance, needsReply: false, deadline: null, summary: 'Synthetic verdict', draft: null }), { delay });
  reply('normal');
  const options = { dataDir, secrets, hosts: fakeHosts(`http://127.0.0.1:${(server.address() as { port: number }).port}`), pollSeconds: 0.05, claude: claude.command,
    ping: (key: string, note: string) => { attempts.push(key); if (failPing > 0) { failPing--; throw Error('queue temporarily unavailable'); } accepted.set(key, note); } };
  let mail = new MailService(options); mail.start();
  const calls = claude.calls;
  const connect = async (expectedEmail = 'owner@example.test') => {
    await signIn(await mail.connect('gmail', { expectedEmail, clientId: 'test-client' }));
    await until(async () => (await mail.accounts()).connect.state !== 'waiting', 'OAuth result');
  };
  const row = async (subject: string) => (await mail.list(2000)).find(m => m.subject === subject);
  return { dataDir, secrets, seen, attempts, accepted, calls, connect, reply, row, get mail() { return mail; }, failNextPing(count = 1) { failPing += count; }, restorePing() { failPing = 0; },
    removeAtProviderAndRecoverQueue(id: string) { removed.push(id); failPing = 0; },
    async deliver(id: string, subject: string) { messages.set(id, { at: Date.now(), subject }); incoming.push(id); await until(async () => Boolean(await row(subject)), 'new mail arrival'); },
    async restartInAcknowledgementGap() {
      mail.shutdown(); const db = new DatabaseSync(join(dataDir, 'mail/mail.sqlite')); db.exec("UPDATE mail_alerts SET state='pending'"); db.close(); mail = new MailService(options); mail.start();
    },
    async close() { mail.shutdown(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); rmSync(dataDir, { recursive: true, force: true }); } };
}

test('wrong mailbox identity is refused before reading an inbox, and its temporary grant is removed', async () => {
  const f = await fixture();
  try {
    await f.connect('different@example.test');
    assert.deepEqual((await f.mail.accounts()).connect, { state: 'failed', code: 'MAIL_ACCOUNT_MISMATCH' });
    assert.equal(f.mail.state().accounts, 0);
    assert.equal(f.seen.some(path => path.includes('/messages')), false);
    assert.equal([...f.secrets.values.keys()].some(key => key.startsWith('refresh-')), false);
    assert.equal(f.calls().length, 0);
  } finally { await f.close(); }
});

test('only new mail reaches Haiku (medium effort); queue failure and restart recover the same idempotent Coach event', async () => {
  const f = await fixture();
  try {
    await f.connect(); await until(async () => Boolean(await f.row('Historical mail')), 'initial history');
    const account = (await f.mail.accounts()).accounts[0]; await f.mail.setFilter(account.id, 'claude');
    f.reply('high'); f.failNextPing(); await f.deliver('new', "Confirm the zephyr today");
    await until(() => f.accepted.size === 1, 'queue recovered');
    assert.equal(f.calls().length, 1); assert.equal((await f.row('Historical mail'))?.rank, null);
    assert.equal(f.attempts.length, 2); assert.equal(f.attempts[0], f.attempts[1]);
    assert.equal([...f.accepted.values()][0], MAIL_PING);
    const args = f.calls()[0].args; assert.equal(args[args.indexOf('--model') + 1], 'claude-haiku-5-5'); assert.equal(args[args.indexOf('--effort') + 1], 'medium');
    await f.restartInAcknowledgementGap();
    await until(() => f.attempts.length === 3, 'durable retry after restart');
    assert.equal(f.accepted.size, 1, 'the native queue key already exists'); assert.equal(f.calls().length, 1, 'no second classification');
    assert.equal((await f.mail.accounts()).accounts[0].queuedAlerts, 0);
  } finally { await f.close(); }
});

test('failed triage is visible and explicitly retryable; revoking consent discards an in-flight verdict', async () => {
  const f = await fixture();
  try {
    await f.connect(); const id = (await f.mail.accounts()).accounts[0].id; await f.mail.setFilter(id, 'claude');
    f.reply('invalid'); await f.deliver('bad', 'A failed classification');
    await until(async () => (await f.mail.accounts()).accounts[0].failedTriage === 1, 'failed status');
    f.reply('normal'); await f.mail.retryFilter(id);
    await until(async () => (await f.row('A failed classification'))?.rank === 'normal', 'explicit retry succeeded');
    assert.equal((await f.mail.accounts()).accounts[0].failedTriage, 0);
    f.reply('high', 400); await f.deliver('slow', 'Delayed response');
    await until(() => f.calls().length === 3, 'classification started');
    await f.mail.setFilter(id, 'none'); await new Promise(r => setTimeout(r, 550));
    assert.equal((await f.row('Delayed response'))?.rank, null); assert.equal(f.accepted.size, 0);
    await assert.rejects(f.mail.retryFilter(id), /MAIL_AI_OFF/);
    await f.mail.setFilter(id, 'claude'); await new Promise(r => setTimeout(r, 200));
    assert.equal(f.calls().length, 3, 're-enabling does not replay old messages');
  } finally { await f.close(); }
});

test('revoking AI cancels a pending alert; re-enabling AI cannot deliver that historical notification', async () => {
  const f = await fixture();
  try {
    await f.connect(); const id = (await f.mail.accounts()).accounts[0].id;
    await f.mail.setFilter(id, 'claude'); f.reply('high'); f.failNextPing(100);
    await f.deliver('pending', 'An alert held by a queue outage');
    await until(() => f.attempts.length > 0, 'alert saved before queue failure');
    assert.equal((await f.mail.accounts()).accounts[0].queuedAlerts, 1);
    await f.mail.setFilter(id, 'none');
    assert.equal((await f.mail.accounts()).accounts[0].queuedAlerts, 0);
    await f.mail.setFilter(id, 'claude'); f.restorePing();
    await new Promise(r => setTimeout(r, 150));
    assert.equal(f.accepted.size, 0); assert.equal(f.calls().length, 1);
  } finally { await f.close(); }
});

for (const action of ['deleted at provider', 'read locally']) test(`a mail ${action} before queue recovery produces no stale Coach event`, async () => {
  const f = await fixture();
  try {
    await f.connect(); const id = (await f.mail.accounts()).accounts[0].id;
    await f.mail.setFilter(id, 'claude'); f.reply('high'); f.failNextPing(100);
    await f.deliver('temporary', 'An unread important message');
    await until(() => f.attempts.length > 0, 'pending notification');
    if (action === 'deleted at provider') {
      f.removeAtProviderAndRecoverQueue('temporary');
      await until(async () => !await f.row('An unread important message'), 'provider removal');
    } else {
      await f.mail.markRead((await f.row('An unread important message'))!.id); f.restorePing();
    }
    await new Promise(r => setTimeout(r, 160));
    assert.equal(f.accepted.size, 0); assert.equal((await f.mail.accounts()).accounts[0].queuedAlerts, 0);
  } finally { await f.close(); }
});

test('an allowance-held urgent verdict stays visible across provider replay', async () => {
  const f = await fixture();
  try {
    await f.connect(); const id = (await f.mail.accounts()).accounts[0].id;
    await f.mail.setFilter(id, 'claude'); f.reply('high'); await f.deliver('first', 'First urgent unknown sender');
    await until(() => f.accepted.size === 1, 'first allowed alert');
    await f.deliver('held', 'Second urgent unknown sender');
    await until(async () => (await f.row('Second urgent unknown sender'))?.rank === 'high', 'held verdict');
    assert.equal((await f.row('Second urgent unknown sender'))?.alertHeld, true);
    assert.equal((await f.mail.accounts()).accounts[0].heldAlerts, 1);
    assert.equal(f.accepted.size, 1);
    await f.deliver('held', 'Second urgent unknown sender'); await new Promise(r => setTimeout(r, 180));
    assert.equal((await f.row('Second urgent unknown sender'))?.alertHeld, true);
    assert.equal(f.calls().length, 2);
  } finally { await f.close(); }
});

test('an account left on Codex before 15/11 reaches no model and wakes nobody until he turns Haiku on', async () => {
  const f = await fixture();
  try {
    await f.connect(); const id = (await f.mail.accounts()).accounts[0].id;
    // A stored choice from before 15/11. The route no longer accepts it; only an older mail file holds it.
    await f.mail.setFilter(id, 'codex'); f.reply('high');
    await f.deliver('legacy', 'Arrives while Codex is retired');
    await until(async () => (await f.mail.accounts()).accounts[0].state === 'ai-retired', 'retired state shown');
    await new Promise(r => setTimeout(r, 200));
    const view = (await f.mail.accounts()).accounts[0];
    assert.equal(view.filter, 'none', 'the screen offers to turn AI on'); assert.equal(f.calls().length, 0, 'no model ran');
    assert.equal(f.attempts.length, 0, 'no Coach wake');
    await assert.rejects(f.mail.retryFilter(id), /MAIL_AI_OFF/);
    await f.mail.setFilter(id, 'claude');
    assert.notEqual((await f.mail.accounts()).accounts[0].state, 'ai-retired');
    await f.deliver('after', 'Arrives after Haiku is on');
    await until(() => f.accepted.size === 1, 'Haiku verdict wakes the Coach once');
    assert.equal(f.calls().length, 1, 'only the new mail was read'); assert.equal((await f.row('Arrives while Codex is retired'))?.rank, null);
  } finally { await f.close(); }
});
