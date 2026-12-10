import { readFileSync, realpathSync, statSync } from 'node:fs';
import { sep } from 'node:path';
import type { ReviewSourceRef, ReviewSourceTurn } from '../shared/attention';
import {
  resolveArtifactSourceTurns,
  resolveConversationSourceTurns,
  resolveFileSourceTurns,
  type ReviewArtifactDetail,
  type ReviewConversationMessage,
} from '../shared/review-card';

export * from '../shared/review-card';

/** A review card's sourceRef that the Board cannot read: the card is refused (400), never shown with an agent summary. */
export const REVIEW_SOURCE_UNRESOLVED = 'REVIEW_SOURCE_UNRESOLVED';
/** A file source larger than this is refused: the drawer shows lines, not a whole data file. */
export const REVIEW_FILE_MAX_BYTES = 256 * 1024;

export interface ReviewSourceDeps {
  /** The conversation's messages (the session reader). May throw when the session is unknown or private. */
  sessionDetail: (sessionId: string) => Promise<{ messages: readonly ReviewConversationMessage[] } | null> | { messages: readonly ReviewConversationMessage[] } | null;
  /** The artifact's detail (server/artifacts.ts detail). May throw when the artifact is unknown. */
  artifactDetail: (id: string) => ReviewArtifactDetail | null;
  /** True for an artifact that is a private review conversation: never copied into a card. */
  isPrivateArtifact?: (id: string) => boolean;
  /** Folders a `file` sourceRef may read from. Each is resolved through symbolic links before the check. */
  allowedRoots: readonly string[];
}

export type ReviewSourceResolution =
  | { ok: true; turns: ReviewSourceTurn[] }
  | { ok: false; code: typeof REVIEW_SOURCE_UNRESOLVED; error: string };

const unresolved = (why: string): ReviewSourceResolution =>
  ({ ok: false, code: REVIEW_SOURCE_UNRESOLVED, error: `${REVIEW_SOURCE_UNRESOLVED}: ${why}` });

function realRoots(roots: readonly string[]): string[] {
  const out: string[] = [];
  for (const root of roots) {
    if (!root) continue;
    try { out.push(realpathSync(root)); } catch { /* A root that does not exist allows nothing. */ }
  }
  return out;
}

/** The real path of `path` when it lies inside one of the real roots, else null. Symbolic links are followed first. */
export function pathInsideRoots(path: string, roots: readonly string[]): string | null {
  let real: string;
  try { real = realpathSync(path); } catch { return null; }
  return realRoots(roots).some(root => real === root || real.startsWith(root.endsWith(sep) ? root : root + sep)) ? real : null;
}

/** Reads a review card's sourceRef from its real source. The turns it returns replace any `sourceTurns` the agent sent. */
export async function resolveReviewSource(ref: ReviewSourceRef, deps: ReviewSourceDeps): Promise<ReviewSourceResolution> {
  if (ref.kind === 'conversation') {
    let detail: { messages: readonly ReviewConversationMessage[] } | null;
    try { detail = await deps.sessionDetail(ref.sessionId); } catch { return unresolved(`conversation "${ref.sessionId}" cannot be read.`); }
    if (!detail) return unresolved(`conversation "${ref.sessionId}" was not found.`);
    const turns = resolveConversationSourceTurns(ref, detail.messages);
    return turns.length ? { ok: true, turns } : unresolved(`message "${ref.messageId}" is not in conversation "${ref.sessionId}".`);
  }
  if (ref.kind === 'artifact') {
    if (deps.isPrivateArtifact?.(ref.id)) return unresolved(`artifact "${ref.id}" is private.`);
    let detail: ReviewArtifactDetail | null;
    try { detail = deps.artifactDetail(ref.id); } catch { return unresolved(`artifact "${ref.id}" was not found.`); }
    const turns = resolveArtifactSourceTurns(ref, detail);
    return turns.length ? { ok: true, turns } : unresolved(`artifact "${ref.id}"${ref.sectionId ? ` section "${ref.sectionId}"` : ''} has no readable text.`);
  }
  if (ref.kind === 'file') {
    const real = pathInsideRoots(ref.path, deps.allowedRoots);
    if (!real) return unresolved(`file "${ref.path}" does not exist or is outside the folders the Board may read.`);
    let size: number, isFile: boolean;
    try { const stat = statSync(real); size = stat.size; isFile = stat.isFile(); } catch { return unresolved(`file "${ref.path}" cannot be read.`); }
    if (!isFile) return unresolved(`"${ref.path}" is not a regular file.`);
    if (size > REVIEW_FILE_MAX_BYTES) return unresolved(`file "${ref.path}" is larger than ${REVIEW_FILE_MAX_BYTES / 1024} KB; point to a smaller file.`);
    const turns = resolveFileSourceTurns(ref, () => { try { return readFileSync(real, 'utf8'); } catch { return null; } });
    return turns.length ? { ok: true, turns } : unresolved(`file "${ref.path}" has no text in the given lines.`);
  }
  return unresolved('unknown sourceRef kind.');
}
