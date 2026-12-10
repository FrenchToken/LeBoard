import { PAGE_ORIGINS, PAGE_PURPOSES } from '../shared/pages';
import type { ArtifactStore } from './artifacts';

/*
 * The register CLI applies the agent-page contract (29/10) to the document
 * registry. A new document declares project, purpose and origin; a document
 * already registered keeps registering without them (ingest.py, older
 * pages). The creator is the calling session, never an argument: the
 * document's known creator stays, else the caller's own session id.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class RegistrationError extends Error {}

export function callerOf(env: Record<string, string | undefined>): { provider: 'claude' | 'codex'; nativeId: string } | null {
  if (env.CLAUDE_CODE_SESSION_ID && UUID.test(env.CLAUDE_CODE_SESSION_ID)) return { provider: 'claude', nativeId: env.CLAUDE_CODE_SESSION_ID };
  if (env.CODEX_THREAD_ID && UUID.test(env.CODEX_THREAD_ID)) return { provider: 'codex', nativeId: env.CODEX_THREAD_ID };
  return null;
}

export function prepareRegistration(store: ArtifactStore, manifest: Record<string, unknown>, env: Record<string, string | undefined>): Record<string, unknown> {
  const id = String(manifest.id ?? '');
  const existing = store.db.prepare('SELECT 1 FROM artifacts WHERE id=?').get(id) !== undefined;
  if (!existing) {
    const origin = (manifest.origin as { kind?: unknown } | undefined)?.kind;
    const missing = [
      !(typeof manifest.project === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(manifest.project) && (!store.runtime.config.projects || manifest.project === 'none' || store.runtime.config.projects.some(project => project.id === manifest.project))) && 'project must be a configured project ID',
      !PAGE_PURPOSES.includes(manifest.purpose as never) && `purpose must be one of: ${PAGE_PURPOSES.join(', ')}`,
      !PAGE_ORIGINS.includes(origin as never) && `origin.kind must be one of: ${PAGE_ORIGINS.join(', ')}`,
    ].filter(Boolean);
    if (missing.length) throw new RegistrationError(`A new document declares project, purpose and origin. ${missing.join('. ')}.`);
  }
  if (manifest.creator) return manifest;
  const known = existing ? store.summary(id).creator : null;
  return { ...manifest, creator: known ?? callerOf(env) };
}
