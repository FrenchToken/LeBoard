import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, open, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { NativeChatCommand } from '../shared/native-chat';

/*
 * What the chat's composer offers: the files of the conversation's own folder (@), its commands (/) and pasted images.
 * Names only are read for the files, and the first bytes for a command's description. Nothing here starts a model.
 */

const exec = promisify(execFile);
const FILE_LIMIT = 20_000;
const SKIPPED = new Set(['node_modules', 'dist', 'build', 'target', 'vendor', '__pycache__', 'venv', 'coverage']);

async function walkFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  let level = [root];
  for (let depth = 0; depth < 8 && level.length && files.length < FILE_LIMIT; depth += 1) {
    const next: string[] = [];
    for (const directory of level) {
      for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
        if (entry.name.startsWith('.') || SKIPPED.has(entry.name)) continue;
        if (entry.isDirectory()) next.push(join(directory, entry.name));
        else if (entry.isFile() && files.length < FILE_LIMIT) files.push(relative(root, join(directory, entry.name)).split(sep).join('/'));
      }
    }
    level = next;
  }
  return files;
}

async function readFiles(directory: string): Promise<string[]> {
  try {
    const { stdout } = await exec('git', ['-C', directory, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], { timeout: 4000, maxBuffer: 64 * 1024 * 1024 });
    const files = stdout.split('\0').filter(Boolean);
    if (files.length) return files.slice(0, FILE_LIMIT);
  } catch { /* Not a repository, or no git here: the folder itself is read. */ }
  return walkFiles(directory);
}

const cache = new Map<string, { at: number; files: Promise<string[]> }>();
export function listProjectFiles(directory: string): Promise<string[]> {
  const held = cache.get(directory);
  if (held && Date.now() - held.at < 15_000) return held.files;
  const files = readFiles(directory);
  cache.set(directory, { at: Date.now(), files });
  return files;
}

/** The best matches first: the file's own name beats its folders; a shorter path beats a longer one. */
export function matchFiles(files: string[], query: string, limit = 12): string[] {
  const q = query.toLowerCase();
  const scored: { file: string; score: number }[] = [];
  for (const file of files) {
    const path = file.toLowerCase(), name = basename(path);
    let score = -1;
    if (!q) score = (path.match(/\//g) ?? []).length;
    else if (name.startsWith(q)) score = 0;
    else if (name.includes(q)) score = 1;
    else if (path.includes(q)) score = 2;
    else {
      let at = 0;
      for (const char of path) if (char === q[at]) at += 1;
      if (at === q.length) score = 3;
    }
    if (score >= 0) scored.push({ file, score });
  }
  return scored.sort((a, b) => a.score - b.score || a.file.length - b.file.length || a.file.localeCompare(b.file)).slice(0, limit).map(entry => entry.file);
}

async function firstBytes(path: string): Promise<string> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(2048);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally { await handle.close(); }
}

/** The file's own `description:`, else its first line of text. */
export function commandDescription(text: string): string {
  const front = /^---\n([\s\S]*?)\n---/.exec(text);
  const said = front && /^description:\s*(.+)$/m.exec(front[1]);
  const line = said?.[1] ?? text.slice(front ? front[0].length : 0).split('\n').map(row => row.trim()).find(Boolean) ?? '';
  return line.replace(/^["']|["']$/g, '').slice(0, 140);
}

async function commandFiles(root: string, prefix = '', depth = 0): Promise<{ name: string; path: string }[]> {
  const found: { name: string; path: string }[] = [];
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isFile() && entry.name.endsWith('.md')) found.push({ name: `${prefix}${entry.name.slice(0, -3)}`, path: join(root, entry.name) });
    else if (entry.isDirectory() && depth < 2) found.push(...await commandFiles(join(root, entry.name), `${prefix}${entry.name}:`, depth + 1));
  }
  return found;
}

async function skillFiles(root: string): Promise<{ name: string; path: string }[]> {
  const found: { name: string; path: string }[] = [];
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink())) found.push({ name: entry.name, path: join(root, entry.name, 'SKILL.md') });
  }
  return found;
}

/** Claude Code's own commands and skills for this folder: the project's first, then yours. */
export async function listCommands(home: string, directory: string): Promise<NativeChatCommand[]> {
  const groups = await Promise.all([
    commandFiles(join(directory, '.claude/commands')), skillFiles(join(directory, '.claude/skills')),
    commandFiles(join(home, '.claude/commands')), skillFiles(join(home, '.claude/skills')),
  ]);
  const seen = new Set<string>(['compact']);
  const commands: NativeChatCommand[] = [{ name: 'compact', description: '' }];
  for (const { name, path } of groups.flat()) {
    if (seen.has(name) || commands.length >= 200) continue;
    const text = await firstBytes(path).catch(() => null);
    if (text === null) continue;
    seen.add(name);
    commands.push({ name, description: commandDescription(text) });
  }
  return commands;
}

/* ───────────── File paths ───────────── */

/** "src/app.ts:12:3" as its file and place. */
export function splitFilePath(text: string): { file: string; line: number | null; column: number | null } {
  const match = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(text.trim())!;
  return { file: match[1], line: match[2] ? Number(match[2]) : null, column: match[3] ? Number(match[3]) : null };
}

/**
 * The file a chat names, if it is a real file inside the conversation's own folder, after following links. Text written
 * by an agent reaches here at your click: `../../.ssh/id_rsa`, or a link out of the folder, opens nothing.
 */
export async function resolveChatFile(directory: string, home: string, text: string): Promise<string | null> {
  const { file } = splitFilePath(text);
  const named = file.startsWith('~/') ? join(home, file.slice(2)) : resolve(directory, file);
  const [full, root] = await Promise.all([realpath(named).catch(() => null), realpath(directory).catch(() => null)]);
  if (!full || !root || (full !== root && !full.startsWith(root + sep))) return null;
  return await stat(full).then(info => (info.isFile() ? full : null), () => null);
}

const EDITORS: { app: string; scheme: string }[] = [{ app: 'Cursor.app', scheme: 'cursor' }, { app: 'Visual Studio Code.app', scheme: 'vscode' }, { app: 'Zed.app', scheme: 'zed' }];

/**
 * Opens it for reading or editing. Never a plain `open` on the file: that would run a script or start an app.
 * Your code editor at the line when one is installed, else your default text editor.
 */
export async function openInEditor(target: string, home: string) {
  const { file, line, column } = splitFilePath(target);
  for (const editor of EDITORS) {
    for (const root of ['/Applications', join(home, 'Applications')]) {
      if (await access(join(root, editor.app)).then(() => true, () => false)) {
        await exec('/usr/bin/open', [`${editor.scheme}://file${encodeURI(file)}${line ? `:${line}${column ? `:${column}` : ''}` : ''}`], { timeout: 8000 });
        return;
      }
    }
  }
  await exec('/usr/bin/open', ['-t', file], { timeout: 8000 });
}

/* ───────────── Pasted images ───────────── */

export const ATTACHMENT_BYTES_MAX = 10 * 1024 * 1024;
/** The JSON body that carries the largest image as base64. */
export const ATTACHMENT_BODY_MAX = Math.ceil(ATTACHMENT_BYTES_MAX * 4 / 3) + 4096;
const IMAGE_TYPES: Record<string, { extension: string; signature: (bytes: Buffer) => boolean }> = {
  'image/png': { extension: 'png', signature: bytes => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/jpeg': { extension: 'jpg', signature: bytes => bytes[0] === 0xff && bytes[1] === 0xd8 },
  'image/gif': { extension: 'gif', signature: bytes => bytes.subarray(0, 3).toString('latin1') === 'GIF' },
  'image/webp': { extension: 'webp', signature: bytes => bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP' },
};
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface AttachmentFile { id: string; path: string; mediaType: string }

/** The same image blocks for pasted images and the assistant's page capture. */
export async function nativeImageContent(files: { path: string; mediaType: string }[]) {
  return Promise.all(files.map(async file => ({ type: 'image' as const, source: {
    type: 'base64' as const, media_type: file.mediaType as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp',
    data: (await readFile(file.path)).toString('base64'),
  } })));
}

/** Images waiting for the message they belong to, private to this user. They go when the turn ends, or a day later. */
export class NativeAttachments {
  constructor(private directory: string) {}

  /** The stored image, or the reason it is refused. The bytes must be what they claim to be. */
  async save(mediaType: string, base64: string): Promise<{ id: string; mediaType: string; size: number } | { refused: string }> {
    const type = IMAGE_TYPES[mediaType];
    if (!type) return { refused: 'NATIVE_ATTACHMENT_TYPE' };
    const bytes = Buffer.from(base64, 'base64');
    if (!bytes.length || bytes.length > ATTACHMENT_BYTES_MAX || !type.signature(bytes)) return { refused: 'NATIVE_ATTACHMENT_INVALID' };
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.sweep();
    const id = randomUUID();
    await writeFile(join(this.directory, `${id}.${type.extension}`), bytes, { mode: 0o600 });
    return { id, mediaType, size: bytes.length };
  }

  /** Each stored image by its ID. Null when one is missing: the message must not go without it. */
  async resolve(ids: string[]): Promise<AttachmentFile[] | null> {
    const files: AttachmentFile[] = [];
    for (const id of ids) {
      if (!ID.test(id)) return null;
      let found: AttachmentFile | null = null;
      for (const [mediaType, type] of Object.entries(IMAGE_TYPES)) {
        const path = join(this.directory, `${id}.${type.extension}`);
        if (await stat(path).then(info => info.isFile(), () => false)) found = { id, path, mediaType };
      }
      if (!found) return null;
      files.push(found);
    }
    return files;
  }

  async remove(files: AttachmentFile[]) { await Promise.all(files.map(file => rm(file.path, { force: true }))); }

  private async sweep() {
    for (const name of await readdir(this.directory).catch(() => [])) {
      const path = join(this.directory, name);
      const info = await stat(path).catch(() => null);
      if (info && Date.now() - info.mtimeMs > 24 * 3600_000) await rm(path, { force: true }).catch(() => undefined);
    }
  }
}
