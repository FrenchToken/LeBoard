import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApi } from '../server/app';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { MailService, MAIL_PING } from '../server/mail';
import { KeychainSecrets, type MailSecrets } from '../server/mail-secrets';
import { MemorySecrets, fakeHosts } from './mail-helpers';

const MAIL_SOURCES = [...readdirSync('server').filter(name => name.startsWith('mail')).map(name => join('server', name)), 'shared/mail.ts', 'src/views/InboxMail.tsx', 'src/lib/mailBody.ts'];

test('no mail code can send, forward, delete or archive', () => {
  const forbidden = [/\/send\b/i, /sendMail/i, /messages\/send/i, /drafts\/send/i, /\/forward\b/i, /createForward/i, /\/trash\b/i, /batchDelete/i, /\/archive\b/i, /smtp/i, /Mail\.Send/i, /gmail\.send/i, /gmail\.compose/i, /gmail\.modify/i, /Mail\.ReadWrite/i];
  assert.ok(MAIL_SOURCES.length >= 7);
  for (const file of MAIL_SOURCES) for (const pattern of forbidden) assert.doesNotMatch(readFileSync(file, 'utf8'), pattern, file);
  const provider = readFileSync('server/mail-provider.ts', 'utf8');
  assert.equal(provider.match(/method: '[A-Z]+'/g)?.join(), "method: 'POST',method: 'GET'", 'one POST for the token exchange, one GET for all reads');
  assert.doesNotMatch(provider, /\bfetch\(\s*(input|endpoint\.url)/);
});

test('agents have no door to mail: no tool, no agent route, no doc', () => {
  for (const file of ['server/mcp.ts', 'server/mcp-tools.ts', 'docs/api.md', 'docs/agent-work.md']) if (existsSync(file)) assert.doesNotMatch(readFileSync(file, 'utf8'), /\/api\/mail|mail_read|mailList/, file);
  const app = readFileSync('server/app.ts', 'utf8');
  assert.doesNotMatch(app.slice(app.indexOf('LOCAL_PROGRAM_ROUTES'), app.indexOf('LOCAL_PROGRAM_ROUTES') + 1500), /mail/i, 'a local program without an Origin never reaches it');
});

test('the Coach sentence is fixed and carries no mail fact', () => {
  assert.doesNotMatch(MAIL_PING, /\d/);
  assert.match(MAIL_PING, /You cannot read it/);
});

function board() {
  const root = mkdtempSync(join(tmpdir(), 'mail-routes-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home: root, dataDir: root, demo: true, port: 47831, config: { sessionRoots: [] } }, store);
  const secrets = new MemorySecrets();
  (service as unknown as { mail: MailService }).mail = new MailService({ dataDir: root, secrets, hosts: fakeHosts('http://127.0.0.1:9'), ping: () => {} });
  return { api: createApi(service), root, store };
}
const BOARD = { host: '127.0.0.1:47831', origin: 'http://127.0.0.1:47831', 'x-master-board-action': 'local', 'content-type': 'application/json' };
const post = (api: ReturnType<typeof createApi>, path: string, headers: Record<string, string>, body: unknown = {}) =>
  api.request(`http://127.0.0.1:47831${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

test('mail routes answer only the Board page: no Origin, a foreign Origin or a GET gets nothing', async () => {
  const { api, root } = board();
  try {
    for (const path of ['/api/mail/list', '/api/mail/message', '/api/mail/accounts', '/api/mail/ask', '/api/mail/connect', '/api/mail/retry-filter']) {
      const { origin: _origin, ...noOrigin } = BOARD;
      assert.equal((await post(api, path, noOrigin)).status, 403, `${path} from a program`);
      assert.equal((await post(api, path, { ...BOARD, origin: 'http://evil.example' })).status, 403, `${path} from a page`);
      assert.equal((await post(api, path, { ...BOARD, host: 'evil.example' })).status, 403, `${path} with another name`);
      const { 'x-master-board-action': _action, ...noHeader } = BOARD;
      assert.equal((await post(api, path, noHeader)).status, 403, `${path} with no action header`);
    }
    for (const path of ['/api/mail/list', '/api/mail/message', '/api/mail/accounts']) {
      const reply = await api.request(`http://127.0.0.1:47831${path}`, { headers: { host: '127.0.0.1:47831' } });
      assert.ok(reply.status === 404 || !(await reply.clone().text()).includes('messages'), `${path} has no GET`);
    }
    const shown = await post(api, '/api/mail/accounts', BOARD);
    assert.equal(shown.status, 200);
    assert.equal(shown.headers.get('cache-control'), 'no-store', 'the browser keeps no copy on disk');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the open state route holds three counts and a flag, and an unused mail touches no Keychain', async () => {
  const { api, root } = board();
  try {
    const reply = await api.request('http://127.0.0.1:47831/api/mail/state', { headers: { host: '127.0.0.1:47831' } });
    assert.deepEqual(await reply.json(), { ready: true, accounts: 0, total: 0, importantUnread: 0 });
    assert.equal(existsSync(join(root, 'mail', 'mail.sqlite')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a locked Keychain stops everything: no file, no fallback', async () => {
  const locked: MailSecrets = { read: async () => null, write: async () => false, remove: async () => {} };
  const root = mkdtempSync(join(tmpdir(), 'mail-locked-'));
  const mail = new MailService({ dataDir: root, secrets: locked, hosts: fakeHosts('http://127.0.0.1:9'), ping: () => {} });
  try {
    await assert.rejects(mail.connect('gmail', { expectedEmail: 'me@gmail.test', clientId: 'c.test' }), /MAIL_KEYCHAIN_LOCKED/);
    assert.equal(existsSync(join(root, 'mail', 'mail.sqlite')), false);
  } finally { mail.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test('a locked Keychain never replaces the key of existing mail', async () => {
  const secrets = new MemorySecrets(), root = mkdtempSync(join(tmpdir(), 'mail-key-'));
  const service = () => new MailService({ dataDir: root, secrets, hosts: fakeHosts('http://127.0.0.1:9'), ping: () => {} });
  try {
    const first = service();
    await first.connect('gmail', { expectedEmail: 'me@gmail.test', clientId: 'c.test' });
    await first.setStyle('KEEP-ME');
    first.shutdown();
    const key = secrets.values.get('data-key')!;
    const realRead = secrets.read.bind(secrets);
    let writes = 0;
    const realWrite = secrets.write.bind(secrets);
    secrets.write = async (name, value) => { writes += 1; return realWrite(name, value); };
    secrets.read = async () => { throw new Error('MAIL_KEYCHAIN_UNAVAILABLE'); };
    const locked = service();
    await assert.rejects(locked.accounts(), /MAIL_KEYCHAIN_LOCKED/);
    locked.shutdown();
    assert.equal(writes, 0);
    assert.equal(secrets.values.get('data-key'), key);
    secrets.read = realRead;
    secrets.values.delete('data-key');
    const missing = service();
    await assert.rejects(missing.accounts(), /MAIL_KEYCHAIN_LOCKED/, 'a missing key with a file present stops too');
    missing.shutdown();
    assert.equal(writes, 0);
    secrets.values.set('data-key', key);
    const back = service();
    assert.equal((await back.accounts()).style, 'KEEP-ME', 'the same key opens it after recovery');
    back.shutdown();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a mail route error says fixed words, never its cause', async () => {
  const { api, root } = board();
  try {
    const reply = await post(api, '/api/mail/vip', BOARD, { entry: 'SECRET-CANARY@example.test', on: 'yes' });
    const text = await reply.text();
    assert.equal(reply.status, 500);
    assert.equal(text.includes('CANARY'), false);
    assert.deepEqual(JSON.parse(text), { error: 'MAIL_FAILED', code: 'MAIL_FAILED' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/** A `security` of our own: the same commands, in a file. The default run never touches the real Keychain, which can wait for a person. */
function standIn(root: string, body = `
  const { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
  const [, , ...args] = process.argv, store = process.env.STAND_IN_STORE;
  appendFileSync(store + '.args', JSON.stringify(args) + '\\n');
  if (args[0] === '-i') {
    const line = readFileSync(0, 'utf8').trim().split(' ');
    writeFileSync(store, line[line.indexOf('-w') + 1]);
  } else if (args[0] === 'find-generic-password') {
    if (!existsSync(store)) process.exit(44);
    process.stdout.write(readFileSync(store, 'utf8') + '\\n');
  } else if (args[0] === 'delete-generic-password') rmSync(store, { force: true });
`) {
  const tool = join(root, 'security');
  writeFileSync(tool, `#!${process.execPath}\n${body}`);
  chmodSync(tool, 0o755);
  return tool;
}

test('the Keychain code keeps an odd value, never on a command line, and removes it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-security-')), store = join(root, 'item');
  process.env.STAND_IN_STORE = store;
  const secrets = new KeychainSecrets('local.masterboard.mail-test', standIn(root)), value = 'M.C5 "quote" $HOME !*/=\\ back\nline';
  try {
    assert.equal(await secrets.write('refresh-test', value), true);
    assert.equal(await secrets.read('refresh-test'), value);
    assert.equal(await secrets.write('refresh-test', `${value}2`), true, 'writing again replaces it');
    assert.equal(await secrets.read('refresh-test'), `${value}2`);
    const args = readFileSync(`${store}.args`, 'utf8');
    assert.equal(args.includes(Buffer.from(value).toString('base64url')) || args.includes('quote'), false, 'the value goes through stdin');
    await secrets.remove('refresh-test');
    assert.equal(await secrets.read('refresh-test'), null, 'a missing item is null, not an error');
  } finally { delete process.env.STAND_IN_STORE; rmSync(root, { recursive: true, force: true }); }
});

test('a Keychain that waits for a person never holds the Board: each call has a limit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-security-'));
  const secrets = new KeychainSecrets('local.masterboard.mail-test', standIn(root, 'setInterval(() => undefined, 1000);'), 200);
  try {
    const started = Date.now();
    assert.equal(await secrets.write('refresh-test', 'value'), false);
    await assert.rejects(secrets.read('refresh-test'), /MAIL_KEYCHAIN_UNAVAILABLE/);
    await secrets.remove('refresh-test');
    assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// The real login Keychain, on request only: without a session or with a locked Keychain it waits for a person.
test('the real Keychain keeps an odd value, never on a command line, and removes it', { skip: process.platform !== 'darwin' || !process.env.MASTER_BOARD_REAL_KEYCHAIN }, async () => {
  const service = `local.masterboard.mail-test-${process.pid}`, secrets = new KeychainSecrets(service), value = 'M.C5 "quote" $HOME !*/=\\ back\nline';
  try {
    assert.equal(await secrets.write('refresh-test', value), true);
    assert.equal(await secrets.read('refresh-test'), value);
    assert.equal(await secrets.write('refresh-test', `${value}2`), true, 'writing again replaces it');
    assert.equal(await secrets.read('refresh-test'), `${value}2`);
  } finally { await secrets.remove('refresh-test'); }
  assert.equal(await secrets.read('refresh-test'), null, 'a missing item is null, not an error');
  assert.throws(() => execFileSync('/usr/bin/security', ['find-generic-password', '-s', service, '-a', 'refresh-test'], { stdio: 'ignore' }));
  assert.doesNotMatch(readFileSync('server/mail-secrets.ts', 'utf8'), /'-w',\s*(value|encoded)/, 'the value goes through stdin');
});

test('the page gives the browser and the click log nothing to keep', () => {
  const page = readFileSync('src/views/InboxMail.tsx', 'utf8');
  for (const store of ['sessionStorage', 'localStorage', 'indexedDB', 'document.cookie', 'srcDoc', 'usePublishPage', 'pageContext']) assert.equal(page.includes(store), false, store);
  assert.match(page, /className="view inbox-mail" data-track-ignore/, 'a row is a button: without this, its sender and subject reach the click log');
  assert.match(page, /sandbox=""/);
  assert.match(page, /mailDocument\(next\)/, 'the body passes through the code that removes every link target');
  assert.match(readFileSync('src/lib/mailBody.ts', 'utf8'), /const KEEP = new Set/, 'a fixed list of elements, not a list of bad ones');
  assert.doesNotMatch(readFileSync('src/lib/mailBody.ts', 'utf8').match(/const KEEP = new Set\(\[[^\]]*\]/)![0], /'(a|svg|math|template|form|area|set|animate|use)'/);
  assert.doesNotMatch(page, /<textarea[^>]*draft/i);
  assert.doesNotMatch(readFileSync('server/mail.ts', 'utf8'), /console\.(log|error|warn)/, 'an error can quote mail');
  assert.equal(existsSync('native/MailVault'), false);
});

test('without a default Keychain, a write fails closed and never opens the interactive prompt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-security-')), store = join(root, 'item');
  process.env.STAND_IN_STORE = store;
  const secrets = new KeychainSecrets('local.masterboard.mail-test', standIn(root, `
  const { appendFileSync } = require('node:fs');
  const [, , ...args] = process.argv;
  appendFileSync(process.env.STAND_IN_STORE + '.args', JSON.stringify(args) + '\\n');
  if (args[0] === 'default-keychain') process.exit(50);
`));
  try {
    assert.equal(await secrets.write('refresh-test', 'value'), false);
    const calls = readFileSync(`${store}.args`, 'utf8').trim().split('\n').map(line => JSON.parse(line)[0]);
    assert.deepEqual(calls, ['default-keychain'], 'no -i session is started');
  } finally { delete process.env.STAND_IN_STORE; rmSync(root, { recursive: true, force: true }); }
});

test('an unused inbox lists no mail and asks the Keychain nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-unused-'));
  let asked = 0;
  const secrets: MailSecrets = { read: async () => { asked++; return null; }, write: async () => { asked++; return true; }, remove: async () => { asked++; } };
  const mail = new MailService({ dataDir: root, secrets, hosts: fakeHosts('http://127.0.0.1:9'), ping: () => {} });
  try {
    assert.deepEqual(await mail.list(20), []);
    assert.equal(asked, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an inbox folder it cannot read is an error, not an empty list', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-locked-'));
  const mail = new MailService({ dataDir: root, secrets: new MemorySecrets(), hosts: fakeHosts('http://127.0.0.1:9'), ping: () => {} });
  const folder = (mail as unknown as { folder: string }).folder;
  try {
    mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, 'mail.sqlite'), '');
    chmodSync(folder, 0o000);
    await assert.rejects(mail.list(20));
  } finally { chmodSync(folder, 0o700); rmSync(root, { recursive: true, force: true }); }
});
