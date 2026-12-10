import { catalogueKey, isLocalOnlyPage, type CatalogueFact } from '../shared/catalogue';
import type { LocalProjectRef } from '../shared/work-projects';
import type { PageSummary } from '../shared/pages';

/*
 * The mirror to claude.ai Artifacts copies pages outside this Mac. A local-only page (private space, private
 * local project, or published with localOnly) is never listed, exported or recorded. The server decides it,
 * so no client can list such a page for mirroring.
 */
export interface PageMirrorSources {
  facts: (key: string) => CatalogueFact | null;
  localProjects: () => Map<string, LocalProjectRef[]>;
  declared: (id: string) => boolean;
}

export function pageMirror(sources: PageMirrorSources) {
  const localOnlyWith = (projects: Map<string, LocalProjectRef[]>) => (page: { id: string; project: string }) =>
    isLocalOnlyPage({ project: page.project, localOnly: sources.declared(page.id) }, sources.facts(catalogueKey('page', page.id)), projects.get(`page:${page.id}`));
  /** Each page with `localOnly`, and `desktopStale` when a local-only page already has a copy. */
  function decorate<T extends PageSummary>(pages: T[]): T[] {
    const localOnly = localOnlyWith(sources.localProjects());
    return pages.map(page => {
      const local = localOnly(page);
      return { ...page, localOnly: local, ...(local && page.desktop ? { desktopStale: 'local-only' as const } : {}) };
    });
  }
  return {
    decorate,
    isLocalOnly: (page: { id: string; project: string }) => localOnlyWith(sources.localProjects())(page),
    /** Pages the mirror may copy: not local-only, with no copy or an older one. */
    list: (pages: PageSummary[]) => decorate(pages).filter(page => !page.localOnly && (!page.desktop || page.desktop.version < page.latest.version))
      .map(page => ({ id: page.id, title: page.title, version: page.latest.version, desktopUrl: page.desktop?.url ?? null })),
  };
}
