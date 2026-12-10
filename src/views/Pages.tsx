import type { ReactNode } from 'react';
import { ArtifactReader, type PageChrome } from './ArtifactReader';

export type { PageChrome };

/** Compatibility for the original page address; the navigation shells share ArtifactReader. */
export function PagesView({ id, version, strip }: { id: string; version: number | null; strip: (chrome: PageChrome | null) => ReactNode }) {
  return <ArtifactReader target={{ store: 'page', id, version, step: null }} strip={strip} />;
}
