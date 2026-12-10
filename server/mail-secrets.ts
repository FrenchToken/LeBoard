import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

export interface MailSecrets {
  /** Null means the item does not exist. An unavailable Keychain throws, so nobody mistakes a lock for an empty slot. */
  read(name: string): Promise<string | null>;
  write(name: string, value: string): Promise<boolean>;
  remove(name: string): Promise<void>;
}

const SERVICE = 'local.masterboard.mail-tokens';
const SECURITY = '/usr/bin/security';
const NOT_FOUND = 44;
const WAIT_MS = 10_000;

/*
 * Tokens and the data key live in the login Keychain, never in SQLite, a file, a log or a page. A value goes in through
 * stdin, because arguments show in `ps`. A failed read stops the caller: there is no file fallback.
 */
export class KeychainSecrets implements MailSecrets {
  /** `tool`: a stand-in for tests. A locked Keychain can make `security` wait for a person for ever, so each call has a limit. */
  constructor(private service = SERVICE, private tool = SECURITY, private waitMs = WAIT_MS) {}

  async read(name: string): Promise<string | null> {
    try {
      const { stdout } = await promisify(execFile)(this.tool, ['find-generic-password', '-s', this.service, '-a', name, '-w'], { timeout: this.waitMs });
      return Buffer.from(stdout.trim(), 'base64url').toString();
    } catch (error) {
      if ((error as { code?: unknown }).code === NOT_FOUND) return null;
      throw new Error('MAIL_KEYCHAIN_UNAVAILABLE');
    }
  }

  async write(name: string, value: string): Promise<boolean> {
    // Without a default keychain, `security -i` opens a system dialog for every attempted write.
    // This happens in isolated test homes. Fail closed before asking macOS to create an item.
    try {
      await promisify(execFile)(this.tool, ['default-keychain', '-d', 'user'], { timeout: this.waitMs });
    } catch {
      return false;
    }
    const encoded = Buffer.from(value).toString('base64url');
    await new Promise<void>(done => {
      const child = spawn(this.tool, ['-i'], { stdio: ['pipe', 'ignore', 'ignore'], timeout: this.waitMs });
      child.once('close', () => done());
      child.once('error', () => done());
      child.stdin.on('error', () => {});
      child.stdin.end(`add-generic-password -U -s ${this.service} -a ${name} -w ${encoded}\n`);
    });
    // `security -i` exits 0 even when a command failed, so only a read proves the write.
    return await this.read(name).catch(() => null) === value;
  }

  async remove(name: string): Promise<void> {
    await promisify(execFile)(this.tool, ['delete-generic-password', '-s', this.service, '-a', name], { timeout: this.waitMs }).catch(() => {});
  }
}

/**
 * The AES key for the mail file. It comes from the Keychain or nothing starts. A new key is made only before any mail
 * exists: replacing the key of an existing file would lose all of it, so a lock or a missing item stops here.
 */
export async function dataKey(secrets: MailSecrets, fileExists: boolean): Promise<Buffer | null> {
  let saved: string | null;
  try { saved = await secrets.read('data-key'); } catch { return null; }
  if (saved) { const key = Buffer.from(saved, 'base64url'); return key.length === 32 ? key : null; }
  if (fileExists) return null;
  const fresh = randomBytes(32);
  return await secrets.write('data-key', fresh.toString('base64url')) ? fresh : null;
}

/** Secret names: a safe word for `security -i`, whatever the account id. */
export const refreshName = (id: string) => `refresh-${id}`;
export const clientSecretName = (id: string) => `client-secret-${id}`;
