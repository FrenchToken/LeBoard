import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import type { MailSecrets } from '../server/mail-secrets';
import { MailService, type MailOptions } from '../server/mail';
import type { ProviderHosts } from '../server/mail-provider';

/** Stands in for the Keychain, so a test never writes to the real one. */
export class MemorySecrets implements MailSecrets {
  values = new Map<string, string>();
  async read(name: string) { return this.values.get(name) ?? null; }
  async write(name: string, value: string) { this.values.set(name, value); return true; }
  async remove(name: string) { this.values.delete(name); }
}

export const fakeHosts = (base: string): ProviderHosts => ({ googleAuth: base, googleToken: base, gmail: base, microsoftLogin: base, graph: base });

export function testService(base: string, options: Partial<MailOptions> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'mail-test-')), secrets = new MemorySecrets(), pings: { key: string; note: string }[] = [];
  const mail = new MailService({ dataDir, secrets, hosts: fakeHosts(base), pollSeconds: 0.1, ping: (key, note) => pings.push({ key, note }),
    // No test may start the real Claude CLI: a missing command stands in unless the test passes its fake.
    claude: join(dataDir, 'no-claude'), ...options });
  return { mail, dataDir, secrets, pings };
}

export async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(done => setTimeout(done, 50)); }
  assert.fail(`timed out: ${what}`);
}

/** Follows the fake provider's sign-in page back to the one-time listener. */
export async function signIn(url: string) {
  const first = await fetch(url, { redirect: 'manual' });
  await fetch(first.headers.get('location')!);
}

/**
 * A fake `claude` CLI for the mail filter. `auth status` answers a subscription login. A `-p` run records its arguments,
 * environment names, folder and stdin, then prints the stream-json lines the test set: extra events, then one result.
 */
export function fakeClaudeMail(folder: string) {
  const command = join(folder, 'fake-claude'), log = join(folder, 'claude-calls.jsonl'), replyFile = join(folder, 'claude-reply.json');
  writeFileSync(replyFile, JSON.stringify({ text: '' }));
  writeFileSync(command, `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2);
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })); process.exit(0); }
const model = args[args.indexOf('--model') + 1];
let stdin = ''; process.stdin.on('data', b => { stdin += b; }); process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, env: Object.keys(process.env), cwd: process.cwd(), stdin }) + '\\n');
  const reply = JSON.parse(fs.readFileSync(${JSON.stringify(replyFile)}, 'utf8')), out = o => console.log(JSON.stringify(o));
  setTimeout(() => {
    out({ type: 'system', subtype: 'init', session_id: 'mail-test' });
    for (const event of reply.events ?? []) out(event);
    out({ type: 'result', is_error: false, session_id: 'mail-test', result: reply.text, modelUsage: { [model]: { outputTokens: 5 } } });
  }, reply.delay ?? 0);
});
`);
  chmodSync(command, 0o755);
  const calls = (): { args: string[]; env: string[]; cwd: string; stdin: string }[] =>
    existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  const reply = (text: string, options: { events?: unknown[]; delay?: number } = {}) => writeFileSync(replyFile, JSON.stringify({ text, ...options }));
  return { command, log, calls, reply };
}
