import { join } from 'node:path';
import { BoardStore } from './store';
import { ArtifactStore } from './artifacts';
import { KnowledgeChangeStore } from './knowledge-changes';
import { LibraryStore } from './library';
import type { PageStore } from './page-store';
import type { Runtime } from './config';
import { duplicateStepProblem, pageTeachesIds, pathRegionProblem, teachesProblem, teachesTree, tooManyProblem } from './concept-teaches';
import { pageSteps, pageTeaches } from './page-outline';

/*
 * #409 (F2), part B: the teaches and region checks of a page publish run inside PageStore.publish, so no caller can skip
 * them: the HTTP route, the MCP tool, the import script and the Board's own calls all write through the same store.
 * - TEACHES_STEP_DUPLICATE, TEACHES_CONCEPT_UNKNOWN, TEACHES_OUTSIDE_STEP, TEACHES_TOO_MANY: what the page declares it teaches.
 * - PAGE_REGION_IN_PATH: a republish never removes or repeats a region a programme step refs.
 * A PageStore with no guard (a bare store in a unit test) refuses any page that declares teaches (PAGE_TEACHES_UNCHECKED);
 * it cannot see the programmes, so it must never be used to republish real pages.
 */
export function installPageGuard(pages: PageStore, library: LibraryStore) {
  pages.teachesTree = () => teachesTree(library.tree());
  pages.teachesGuard = ({ html, teaches, target, prior, tree }) => {
    const regions = pageTeaches(html), kept = new Set(pageTeachesIds(prior?.teaches)), steps = pageSteps(html);
    // The regions in the page's own order (an object would put numeric ids first, in ascending order).
    const order = [...new Set(steps)].filter(step => Object.hasOwn(regions.steps, step));
    const whole = teaches ? [{ where: 'teaches', ids: teaches }] : [], places = order.map(step => ({ where: `region "${step}"`, ids: regions.steps[step] }));
    // The merge example changes only data-mb-teaches: the regions stay, so the path check gives the same answer for it.
    const path = target ? pathRegionProblem(library.pageRegionRefs(target), steps) : null;
    return duplicateStepProblem(regions.duplicates)
      ?? teachesProblem([...whole, ...places], regions.outside, tree, kept)
      ?? tooManyProblem(places, !!teaches?.length, merged => !teachesProblem([...whole, ...merged], [], tree, kept) && !path, 'page')
      ?? path;
  };
  return pages;
}

/** A guarded PageStore over the Board's own database, for a script that publishes pages (scripts/import-pages.ts). */
export function openGuardedPages(runtime: Runtime) {
  const store = new BoardStore(join(runtime.dataDir, 'board.sqlite'));
  const artifacts = new ArtifactStore(store.db, runtime);
  const library = new LibraryStore(new KnowledgeChangeStore(store.db, artifacts.learningRoot), artifacts);
  return { pages: installPageGuard(library.pages, library), close: () => store.close() };
}
