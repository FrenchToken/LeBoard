import { execFile } from 'node:child_process';
import { openSync, readSync, closeSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { PROJECT_PREVIEW_MAX, type ProjectFilePreview, type ProjectPreviewKind } from '../shared/work-projects';
import { WorkProjectError, type WorkProjectsStore } from './work-projects';

export class TenantPathError extends Error {
  readonly code = 'TENANT_PATH_FORBIDDEN' as const;
  readonly status = 403 as const;
  constructor(message = 'Access to paths outside this workspace is forbidden.') {
    super(message);
    this.name = 'TenantPathError';
  }
}

/*
 * #286: a project's files open on the Board. The Board reads a file only to show it to Owner, and only a path the
 * project links: a link id, or a path whose real path (symbolic links resolved) is exactly a linked file's real path.
 * Anything else is PROJECT_FILE_NOT_LINKED. "Reveal in Finder" runs `open -R` on that same real path; it never opens
 * the file itself (a plain `open` would run a script or start an app).
 */

export const FileTargetSchema = z.union([
  z.object({ linkId: z.string().uuid() }).strict(),
  z.object({ path: z.string().min(1).max(2000) }).strict(),
]);
export type FileTarget = z.infer<typeof FileTargetSchema>;

const realpath = (path: string) => { try { return realpathSync(path); } catch { return null; } };

function isWithinRoot(rootReal: string, targetReal: string): boolean {
  const rel = relative(rootReal, targetReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Strictly verifies that `candidatePath` resolves (after symlink dereferencing) inside `allowedRoot`.
 * Rejects relative paths, NUL/newline injection, outside paths, and symlink escapes with 403 TENANT_PATH_FORBIDDEN.
 */
export function assertPathInsideRoot(candidatePath: string, allowedRoot: string): string {
  if (!candidatePath || !candidatePath.startsWith('/') || /[\0\r\n]/.test(candidatePath)) {
    throw new TenantPathError();
  }
  const rootReal = realpath(allowedRoot);
  if (!rootReal) throw new TenantPathError();

  // First check exact target realpath if it exists on disk.
  const targetReal = realpath(candidatePath);
  if (targetReal) {
    if (!isWithinRoot(rootReal, targetReal)) throw new TenantPathError();
    return targetReal;
  }

  // If the target does not exist yet, walk up to the deepest existing ancestor and verify both
  // the resolved ancestor and the lexically resolved path remain strictly inside rootReal.
  const lexical = resolve(candidatePath);
  let probe = dirname(lexical);
  let ancestorReal: string | null = null;
  for (let depth = 0; depth < 64; depth++) {
    ancestorReal = realpath(probe);
    if (ancestorReal) break;
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (!ancestorReal || !isWithinRoot(rootReal, ancestorReal)) {
    throw new TenantPathError();
  }
  const remainder = relative(probe, lexical);
  const reconstructed = resolve(ancestorReal, remainder);
  if (!isWithinRoot(rootReal, reconstructed)) {
    throw new TenantPathError();
  }
  return reconstructed;
}

/** The linked file's id, its stored path and its real path, or a refusal. */
export function linkedFile(
  store: WorkProjectsStore,
  projectRef: string,
  target: FileTarget,
  options?: { allowedRoot?: string },
): { linkId: string; path: string; real: string } {
  const project = store.find(projectRef);
  if (!project) throw new WorkProjectError('PROJECT_NOT_FOUND', 404);
  const files = store.links(project.id).filter(link => link.kind === 'file');
  const notLinked = () => new WorkProjectError('PROJECT_FILE_NOT_LINKED', 404);
  if ('linkId' in target) {
    const link = files.find(item => item.linkId === target.linkId);
    if (!link) throw notLinked();
    if (options?.allowedRoot) {
      const checked = assertPathInsideRoot(link.ref, options.allowedRoot);
      const real = realpath(checked);
      if (!real) throw new WorkProjectError('PROJECT_FILE_MISSING', 404);
      if (!isWithinRoot(realpathSync(options.allowedRoot), real)) throw new TenantPathError();
      return { linkId: link.linkId, path: link.ref, real };
    }
    const real = realpath(link.ref);
    if (!real) throw new WorkProjectError('PROJECT_FILE_MISSING', 404);
    return { linkId: link.linkId, path: link.ref, real };
  }
  if (!target.path.startsWith('/') || /[\0\r\n]/.test(target.path)) {
    if (options?.allowedRoot) throw new TenantPathError();
    throw notLinked();
  }
  if (options?.allowedRoot) {
    assertPathInsideRoot(target.path, options.allowedRoot);
  }
  const asked = realpath(target.path);
  if (!asked) throw notLinked();
  for (const link of files) {
    if (realpath(link.ref) === asked) {
      if (options?.allowedRoot) assertPathInsideRoot(asked, options.allowedRoot);
      return { linkId: link.linkId, path: link.ref, real: asked };
    }
  }
  throw notLinked();
}

const MARKDOWN = new Set(['.md', '.markdown', '.mdx']);
const IMAGES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
export const FOLDER_ENTRIES_MAX = 50;

/** No NUL byte in the first 8 KiB, and the bytes are valid UTF-8: the file is text. */
function looksText(path: string, bytes: number): boolean {
  const size = Math.min(bytes, 8192);
  if (!size) return true;
  const buffer = Buffer.alloc(size);
  const fd = openSync(path, 'r');
  try { readSync(fd, buffer, 0, size, 0); } finally { closeSync(fd); }
  if (buffer.includes(0)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes > size ? buffer.subarray(0, lastWhole(buffer)) : buffer); return true; } catch { return false; }
}
/** The end of the last whole UTF-8 character in a cut buffer. */
function lastWhole(buffer: Buffer): number {
  let end = buffer.length;
  for (let back = 1; back <= 3 && end - back >= 0; back++) {
    const byte = buffer[end - back];
    if ((byte & 0xc0) === 0x80) continue;
    const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return need > back ? end - back : end;
  }
  return end;
}

/** How the Board draws one linked file or folder. A file over 5 MB is not read. */
export function previewFile(file: { linkId: string; real: string }): ProjectFilePreview {
  const stat = statSync(file.real);
  const base = { linkId: file.linkId, name: basename(file.real), path: file.real, bytes: stat.size, mediaType: null as string | null };
  if (stat.isDirectory()) {
    const all = readdirSync(file.real, { withFileTypes: true }).filter(entry => !entry.name.startsWith('.'));
    const entries = all.map(entry => ({ name: entry.name, folder: entry.isDirectory() }))
      .sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name)).slice(0, FOLDER_ENTRIES_MAX);
    return { ...base, bytes: 0, kind: 'folder', entries, total: all.length };
  }
  const extension = extname(file.real).toLowerCase();
  if (!stat.isFile()) return { ...base, kind: 'other' };
  if (stat.size > PROJECT_PREVIEW_MAX) return { ...base, kind: 'too-large' };
  const image = IMAGES[extension];
  if (image) return { ...base, kind: 'image', mediaType: image, data: readFileSync(file.real).toString('base64') };
  if (extension === '.pdf') return { ...base, kind: 'pdf', mediaType: 'application/pdf', data: readFileSync(file.real).toString('base64') };
  if (!looksText(file.real, stat.size)) return { ...base, kind: 'other' };
  const kind: ProjectPreviewKind = MARKDOWN.has(extension) ? 'markdown' : 'text';
  return { ...base, kind, mediaType: kind === 'markdown' ? 'text/markdown' : 'text/plain', text: readFileSync(file.real, 'utf8') };
}

const exec = promisify(execFile);
/** Shows the path selected in a Finder window. Never opens the file. */
export async function revealInFinder(path: string): Promise<void> {
  await exec('/usr/bin/open', ['-R', path], { timeout: 7000 });
}
