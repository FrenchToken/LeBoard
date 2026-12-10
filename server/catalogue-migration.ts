import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { CatalogueFacts } from './catalogue-facts';
// Empty in git (#435): an installation's inventory tags are local. The public release ships sample tags here.
import classifications from './catalogue-migration-data.json';

const MIGRATION = 'artifact-library-2026-11-06';
type MigrationEntry = { id: string; project?: string | null; purpose?: string | null };
export type Tags = { prefixLength?: number; topics: string[]; project: string; purpose: string };

/** Public inventory tags from the approved classify.py. Never reads bodies or writes versions. */
export function backfillLibrary(db: DatabaseSync, pages: MigrationEntry[], artifacts: MigrationEntry[], tags: Record<string, Tags> = classifications as Record<string, Tags>): number {
  db.exec('CREATE TABLE IF NOT EXISTS catalogue_migrations (id TEXT PRIMARY KEY)');
  if (db.prepare('SELECT id FROM catalogue_migrations WHERE id=?').get(MIGRATION)) return 0;
  const facts = new CatalogueFacts(db);
  let written = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const entry of [...pages.map(page => ({ ...page, key: `page:${page.id}` })), ...artifacts.map(artifact => ({ ...artifact, key: `artifact:${artifact.id}` }))]) {
      if (entry.project === 'career' || facts.get(entry.key)?.project === 'career' || facts.get(entry.key)?.private || facts.get(entry.key)?.space === 'private') continue;
      // One inventory identifier is kept as a digest, without its private wording.
      const exact = tags[entry.key] ?? Object.entries(tags).find(([id, value]) => id.startsWith('sha256:')
        && id === `sha256:${createHash('sha256').update(entry.key.slice(0, value.prefixLength)).digest('hex')}`)?.[1];
      const matches = exact ? [] : Object.entries(tags).filter(([prefix]) => entry.key.startsWith(prefix));
      const values = exact ?? (matches.length === 1 ? matches[0][1] : null);
      const current = facts.get(entry.key);
      // A previous migration fact with topics is already filed, even without the marker.
      if (current?.topics && current.source === 'migration') continue;
      if (values) {
        // Filing never promotes a historical status into the visible library.
        const purpose = entry.purpose === 'status' ? 'status' : values.purpose === 'teach' && entry.purpose === 'consolidate' ? 'consolidate'
          : values.purpose === 'explain' && entry.purpose === 'decide' ? 'decide' : values.purpose;
        facts.merge(entry.key, { ...values, purpose, source: 'migration' }); written++;
      }
      else if (current?.space) {
        // Legacy hand filing has no effect after this conversion. Preserve privacy above.
        const space = current.space;
        facts.merge(entry.key, { project: space === 'learning' ? 'none' : entry.project ?? 'none',
          purpose: entry.purpose === 'status' ? 'status' : space === 'learning' ? 'teach' : 'explain', topics: space === 'harness' ? ['loop'] : [], source: 'migration' });
        written++;
      }
    }
    db.prepare('INSERT INTO catalogue_migrations VALUES (?)').run(MIGRATION);
    db.exec('COMMIT');
    return written;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export const catalogueSeedPath = (dataDir: string) => join(dataDir, 'seed', 'catalogue-tags.json');
/** The installation's own inventory tags, from `<dataDir>/seed/catalogue-tags.json`. Absent or invalid: none. */
export function localCatalogueTags(dataDir: string): Record<string, Tags> {
  try {
    const path = catalogueSeedPath(dataDir);
    if (!existsSync(path) || statSync(path).size > 2_000_000) return {};
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, Tags> : {};
  } catch { return {}; }
}

/** Configured tags preserve an existing installation's inventory classifications: local file, then project config. */
export function configuredCatalogueTags(projects: { id: string; catalogueTags?: Record<string, Omit<Tags, 'project'>> }[] = [], local: Record<string, Tags> = {}): Record<string, Tags> {
  return { ...classifications as Record<string, Tags>, ...local, ...Object.fromEntries(projects.flatMap(project => Object.entries(project.catalogueTags ?? {}).map(([key, tags]) => [key, { ...tags, project: project.id }])) ) };
}
