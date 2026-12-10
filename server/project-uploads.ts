import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { WorkProjectError } from './work-projects';

/*
 * #275: the project page's add bar takes a file or a photo he picks. The bytes go to the Board's own data folder, one
 * folder per project, private to this user; the project links the file by its absolute path, so agents read it like
 * any linked file. The Board serves it back only to draw a photo or download the file from its own page.
 */

export const UPLOAD_BYTES_MAX = 10 * 1024 * 1024;
/** The JSON body that carries the largest file as base64. */
export const UPLOAD_BODY_MAX = Math.ceil(UPLOAD_BYTES_MAX * 4 / 3) + 8192;
const IMAGES: Record<string, (bytes: Buffer) => boolean> = {
  'image/png': bytes => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': bytes => bytes[0] === 0xff && bytes[1] === 0xd8,
  'image/gif': bytes => bytes.subarray(0, 3).toString('latin1') === 'GIF',
  'image/webp': bytes => bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP',
};
export const UploadSchema = z.object({
  kind: z.enum(['file', 'photo']),
  name: z.string().trim().min(1).max(180),
  mediaType: z.string().trim().max(120),
  data: z.string().min(1).max(UPLOAD_BODY_MAX),
  title: z.string().trim().max(180).optional(),
  requestId: z.string().uuid(),
}).strict();

/** One folder per project: `board:<uuid>` becomes `<uuid>`. */
export const projectUploadDir = (dataDir: string, projectId: string) => join(dataDir, 'project-files', projectId.replace(/^board:/, '').replace(/[^a-zA-Z0-9-]/g, '_'));
/** A stored name: the request id, then the file name without any path or odd character. */
export const uploadName = (requestId: string, name: string) =>
  `${requestId}-${name.replace(/^.*[\\/]/, '').replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '_').slice(0, 120) || 'file'}`;
export const UPLOAD_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[^/\\\0]+$/;
const MEDIA: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
/** An image type for a photo's name, or null: anything else downloads, never renders. */
export const imageType = (name: string) => MEDIA[name.split('.').pop()?.toLowerCase() ?? ''] ?? null;

export async function saveProjectUpload(dataDir: string, projectId: string, raw: unknown): Promise<{ path: string; title: string }> {
  const input = UploadSchema.parse(raw);
  const bytes = Buffer.from(input.data, 'base64');
  if (!bytes.length || bytes.length > UPLOAD_BYTES_MAX) throw new WorkProjectError('PROJECT_UPLOAD_SIZE', 400);
  // A photo must be the image its name and type say: it is the one kind the Board draws.
  if (input.kind === 'photo' && (!IMAGES[input.mediaType]?.(bytes) || imageType(input.name) !== input.mediaType)) throw new WorkProjectError('PROJECT_UPLOAD_NOT_IMAGE', 400);
  const folder = projectUploadDir(dataDir, projectId);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, uploadName(input.requestId, input.name));
  await writeFile(path, bytes, { mode: 0o600 });
  return { path, title: input.title?.trim() || input.name.replace(/^.*[\\/]/, '') };
}
