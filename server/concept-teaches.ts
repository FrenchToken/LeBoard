/*
 * #409 (F2), part B: what a page, a page region and a document heading teach. Only `teaches` can later make a concept
 * « seen »; `topics` and `conceptIds` keep meaning « touches ». The ids are Library tree topics of kind `topic`; an alias
 * resolves to its topic. Checked when an agent publishes a page (board_publish_artifact) or a native document
 * (board_document publish and section); a stored page or document keeps loading.
 * - TEACHES_CONCEPT_UNKNOWN: an id is not a topic of the tree (unknown, or a group).
 * - TEACHES_OUTSIDE_STEP: `data-mb-teaches` on an element that is not a `data-mb-step` region.
 * - TEACHES_TOO_MANY: more than TEACHES_CAP places that teach (regions, or headings; teaching as a whole counts as one).
 */
export const TEACHES_UNKNOWN = 'TEACHES_CONCEPT_UNKNOWN';
export const TEACHES_TOO_MANY = 'TEACHES_TOO_MANY';
/**
 * The Tutor's page rule (#409): at most 6 places that teach on one page or document. A reader takes in a few parts at a
 * time, and the Board can measure only a few regions often enough to know he read them (server/page-regions-script.ts).
 */
export const TEACHES_CAP = 6;
export const TEACHES_OUTSIDE_STEP = 'TEACHES_OUTSIDE_STEP';

export interface TeachesTopic { id: string; kind: 'topic' | 'group' }
export interface TeachesRefusal { code: string; error: string }
/** One place that declares what it teaches: `where` names it for the refusal (« teaches », « region "score" »). */
export interface TeachesPlace { where: string; ids: readonly string[] }

export interface TeachesContext {
  resolve: (id: string) => TeachesTopic | null;
  /** The revision of the tree read: the check and the recorded topics use the same one. */
  revision: string | null;
  loaded: boolean;
  /** Topic ids (kind topic) of the tree read, for corrected values that pass when followed. */
  topics: string[];
}
/** One tree read: what the check and the recorded topics both use. */
export function teachesTree(view: { revision: string | null; tree: { topics: { id: string; kind: 'topic' | 'group' }[] } | null; aliases: Record<string, string> }): TeachesContext {
  const topics = new Map((view.tree?.topics ?? []).map(topic => [topic.id, topic]));
  return { revision: view.revision, loaded: view.tree !== null,
    resolve: id => { const topic = topics.get(id) ?? topics.get(view.aliases[id] ?? ''); return topic ? { id: topic.id, kind: topic.kind } : null; },
    topics: [...topics.values()].filter(topic => topic.kind === 'topic').map(topic => topic.id) };
}
const READ = 'board_library({action: "read", target: "tree"})';
const json = (value: unknown) => JSON.stringify(value).replaceAll('","', '", "');
/** A place's corrected value, written the way that place takes it. */
const shown = (where: string, ids: string[]) => where === 'teaches' ? json(ids) : where.startsWith('region ') ? `data-mb-teaches="${ids.join(' ')}"` : `"teaches": ${json(ids)}`;

/** `kept`: ids the stored version already held; they stay valid as they were (a republish after a tree change). */
export function teachesProblem(places: readonly TeachesPlace[], outside: readonly string[], ctx: TeachesContext, kept: ReadonlySet<string> = new Set()): TeachesRefusal | null {
  if (outside.length) return { code: TEACHES_OUTSIDE_STEP, error: [
    `${TEACHES_OUTSIDE_STEP}: data-mb-teaches sits on ${[...new Set(outside)].map(tag => `<${tag}>`).join(', ')} without data-mb-step. A region teaches only when it is a step region, so that reaching it can mark what it teaches as seen.`,
    'Fix: move data-mb-teaches onto the data-mb-step region that teaches it, or remove it there and give the whole page teaches in the publish call.'].join('\n') };
  const why = (id: string) => {
    if (kept.has(id)) return null;
    const topic = ctx.resolve(id);
    return !topic ? `"${id}" is not in the Library tree` : topic.kind === 'group' ? `"${id}" is a group, not a concept` : null;
  };
  const wrong = places.flatMap(place => { const bad = [...new Set(place.ids)].filter(id => why(id)); return bad.length ? [{ place, bad }] : []; });
  if (!wrong.length) return null;
  const head = `${TEACHES_UNKNOWN}: ${wrong.flatMap(({ place, bad }) => bad.map(id => `${place.where}: ${why(id)}`)).join('; ')}.`;
  if (!ctx.loaded) return { code: TEACHES_UNKNOWN, error: [head,
    'Fix: the Board has no Library tree yet (the Tutor imports it). Until then, publish without teaches, data-mb-teaches and heading teaches.'].join('\n') };
  // One corrected value per wrong place: its good ids kept, each wrong id replaced by a tree topic it does not name yet.
  const fix = (place: TeachesPlace) => {
    const good = [...new Set(place.ids)].filter(id => !why(id)), used = new Set(good.map(id => ctx.resolve(id)?.id ?? id));
    const spare = ctx.topics.filter(topic => !used.has(topic));
    return [...new Set(place.ids)].map(id => why(id) ? spare.shift() ?? null : id).filter((id): id is string => id !== null);
  };
  const fixed = new Map(wrong.map(({ place }) => [place, fix(place)]));
  // A proposed correction must leave the whole publish valid: the corrected places are checked before they are shown.
  const valid = [...fixed.values()].every(ids => ids.length) && !teachesProblem(places.map(place => fixed.has(place) ? { where: place.where, ids: fixed.get(place)! } : place), [], ctx, kept);
  const shownExamples = valid ? wrong.map(({ place }) => `Example: ${place.where}: ${shown(place.where, fixed.get(place)!)}`) : [];
  return { code: TEACHES_UNKNOWN, error: [head,
    `Fix: in ${wrong.map(({ place }) => place.where).join(', ')}, replace each wrong id with a topic id (or an alias) of the Library tree; read them with ${READ}. Change only ${wrong.length > 1 ? 'these places' : 'this place'}. A concept the tree lacks is added by the Tutor first.`,
    ...shownExamples].join('\n') };
}

/**
 * More than TEACHES_CAP places that teach: refused, every time it is written (a republish of a stored page too).
 * `places` in page order; `whole`: the page also teaches as a whole, which counts as one. The example merges the last
 * places into the last one the cap allows; `accepts` checks that merged set the way the publish would, before it is shown.
 */
export function tooManyProblem(places: readonly TeachesPlace[], whole: boolean, accepts: (merged: TeachesPlace[]) => boolean, noun: 'page' | 'document'): TeachesRefusal | null {
  const teaching = places.filter(place => place.ids.length), count = teaching.length + (whole ? 1 : 0);
  if (count <= TEACHES_CAP) return null;
  const slots = TEACHES_CAP - (whole ? 1 : 0), into = teaching[slots - 1], dropped = teaching.slice(slots);
  const merged: TeachesPlace = { where: into.where, ids: [...new Set(teaching.slice(slots - 1).flatMap(place => place.ids))] };
  const attribute = into.where.startsWith('region ') ? 'data-mb-teaches' : 'teaches';
  const example = accepts([...teaching.slice(0, slots - 1), merged])
    ? [`Example: ${merged.where}: ${shown(merged.where, [...merged.ids])}; remove ${attribute} from ${dropped.map(place => place.where).join(', ')}.`] : [];
  return { code: TEACHES_TOO_MANY, error: [
    `${TEACHES_TOO_MANY}: this ${noun} declares ${count} places that teach: ${teaching.map(place => place.where).join(', ')}${whole ? ', and the whole page (it counts as one)' : ''}. The cap is ${TEACHES_CAP} per ${noun}.`,
    `Fix: merge ${noun === 'page' ? 'regions' : 'sections'} that teach close concepts into one (their content and their ${attribute}), or split the ${noun} into several steps, one ${noun} each.`,
    ...example].join('\n') };
}

/** The teaches of a native document's heading blocks, as places for teachesProblem. Blocks that are not headings are skipped. */
export function headingTeaches(blocks: unknown): TeachesPlace[] {
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap(block => {
    const b = block as { type?: unknown; id?: unknown; teaches?: unknown } | null;
    return b && b.type === 'heading' && Array.isArray(b.teaches) ? [{ where: `heading "${String(b.id)}"`, ids: b.teaches.map(String) }] : [];
  });
}

/** The topic each teaches id named when a version was published, and the tree revision used. */
export type TeachesTopicMap = Record<string, { topic: string | null; tree: string | null }>;

/**
 * #409: the one function every path that writes a page version or a document revision calls. An id the previous
 * version held keeps its entry, whatever the tree became; a new id gets the topic of the tree read now. Without a tree
 * (a bare store in a test), only the carried entries are kept. Undefined when nothing is taught.
 */
export function carryTopics(ids: readonly string[], previous: TeachesTopicMap | null | undefined, tree: Pick<TeachesContext, 'resolve' | 'revision'> | null): TeachesTopicMap | undefined {
  const entries = [...new Set(ids)].flatMap(id => {
    const kept = previous?.[id];
    if (kept) return [[id, kept] as const];
    return tree ? [[id, { topic: tree.resolve(id)?.id ?? null, tree: tree.revision }] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

type Heading = { type: string; teaches?: string[]; teachesTopics?: TeachesTopicMap };
/** Every entry the headings of a document carry, by id. */
export const documentTopics = (blocks: readonly { type: string }[] | undefined): TeachesTopicMap =>
  Object.assign({}, ...(blocks ?? []).flatMap(block => block.type === 'heading' && (block as Heading).teachesTopics ? [(block as Heading).teachesTopics!] : []));
/**
 * Sets each heading's teachesTopics from the previous revision (carryTopics). What a caller sent in that field is
 * replaced: only the Board writes it. Called by board_document publish and section, and by the owner's text edit.
 */
export function stampHeadings<T extends { blocks: readonly { type: string }[] }>(document: T, previous: { blocks: readonly { type: string }[] } | null | undefined, tree: Pick<TeachesContext, 'resolve' | 'revision'> | null): T {
  const before = documentTopics(previous?.blocks);
  return { ...document, blocks: document.blocks.map(block => {
    if (block.type !== 'heading') return block;
    const { teachesTopics: _sent, ...heading } = block as Heading;
    const topics = heading.teaches?.length ? carryTopics(heading.teaches, before, tree) : undefined;
    return topics ? { ...heading, teachesTopics: topics } : heading;
  }) };
}

export const TEACHES_STEP_DUPLICATE = 'TEACHES_STEP_DUPLICATE';
export const PAGE_REGION_IN_PATH = 'PAGE_REGION_IN_PATH';
/** A region that teaches has a unique data-mb-step id. */
export function duplicateStepProblem(duplicates: readonly string[]): TeachesRefusal | null {
  if (!duplicates.length) return null;
  return { code: TEACHES_STEP_DUPLICATE, error: [
    `${TEACHES_STEP_DUPLICATE}: ${duplicates.map(step => `data-mb-step="${step}"`).join(', ')} appears on more than one element, and one of them declares data-mb-teaches. Reaching one of them could not say which part he read.`,
    `Fix: give each region its own data-mb-step id, for example data-mb-step="${duplicates[0]}" and data-mb-step="${duplicates[0]}-2", and keep data-mb-teaches on the one that teaches.`].join('\n') };
}
/**
 * A republish that removes, or makes ambiguous, a region a programme step refs is refused: a publish never breaks a
 * programme in silence. `steps`: the data-mb-step ids of the new HTML, exactly as written.
 */
export function pathRegionProblem(refs: readonly { pathId: string; stepId: string; step: string }[], steps: readonly string[]): TeachesRefusal | null {
  const broken = refs.filter(ref => steps.filter(id => id === ref.step).length !== 1);
  if (!broken.length) return null;
  return { code: PAGE_REGION_IN_PATH, error: [
    `${PAGE_REGION_IN_PATH}: ${broken.map(ref => `path "${ref.pathId}", step "${ref.stepId}" refs region "${ref.step}", which this version ${steps.includes(ref.step) ? 'holds more than once' : 'removes'}`).join('; ')}.`,
    `Fix: keep exactly one data-mb-step="${broken[0].step}" region (the id is case-sensitive), or ask the Tutor to import path "${broken[0].pathId}" without this ref first (board_library import-path).`].join('\n') };
}
/** Every id a page version's teaches names. */
export const pageTeachesIds = (teaches: { page: string[]; steps: Record<string, string[]> } | undefined) => [...new Set([...(teaches?.page ?? []), ...Object.values(teaches?.steps ?? {}).flat()])];
