import type { ArtifactDetail, ArtifactSummary } from '../../shared/artifacts';
import { api } from '../api';
import { documentOutline, type DocumentOutline } from './nativeDocument';

/*
 * Documents read for a tree or a concept page, not for reading: shared by
 * every reader of the same key, never aborted by one of them, forgotten when
 * a read fails so the next one tries again.
 */

/* ───────────── One document's outline, read once per revision ───────────── */

/*
 * A tree and « Reprendre » need the sections of documents that are not open.
 * Each is read from the document itself (its headings and question blocks),
 * once per revision and per number of your attempts on it (an answer can
 * open worked material, and with it a section).
 */
const outlines = new Map<string, Promise<DocumentOutline>>();

export function readOutline(key: string): Promise<DocumentOutline> {
  const cached = outlines.get(key);
  if (cached) return cached;
  const [id, revision] = JSON.parse(key) as [string, string, number];
  const read = api.artifact(id, revision).then(documentOutline);
  outlines.set(key, read);
  read.catch(() => outlines.delete(key));
  return read;
}

export const outlineKey = (artifact: Pick<ArtifactSummary, 'id' | 'revision'>, attempts: number) => JSON.stringify([artifact.id, artifact.revision, attempts]);

/* ───────────── Whole documents, for what a concept page gathers ───────────── */

/** A document read this recently is reused: your newest answer shows after at most this long, or at once on Read again. */
const FRESH_MS = 30_000;
const details = new Map<string, { at: number; read: Promise<ArtifactDetail> }>();

function readDetail(id: string, revision: string, force: boolean): Promise<ArtifactDetail> {
  const key = `${id}\n${revision}`;
  const cached = details.get(key);
  if (cached && !force && Date.now() - cached.at < FRESH_MS) return cached.read;
  const read = api.artifact(id, revision);
  details.set(key, { at: Date.now(), read });
  read.catch(() => { if (details.get(key)?.read === read) details.delete(key); });
  return read;
}

export interface DetailsRead { details: ArtifactDetail[]; failed: string[] }

/** Several documents at their listed revisions; one that cannot be read is named, never dropped silently. */
export async function readDetails(refs: Pick<ArtifactSummary, 'id' | 'revision'>[], force = false): Promise<DetailsRead> {
  const results = await Promise.allSettled(refs.map(ref => readDetail(ref.id, ref.revision, force)));
  const out: DetailsRead = { details: [], failed: [] };
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') out.details.push(result.value);
    else out.failed.push(refs[index].id);
  });
  return out;
}
