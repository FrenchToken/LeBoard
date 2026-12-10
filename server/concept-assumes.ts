import { z } from 'zod';
import { MAX_ASSUMES, type Assumes } from '../shared/concept-state';
import type { TeachesContext } from './concept-teaches';

/*
 * #497 phase 3: what a page or a native document assumes the reader already knows: `assumes: [{concept, degree}]`.
 * `concept` is a tree topic id (an alias or a group is refused), `degree` is 0 to 4 (the degrees of shared/concept-degree.ts).
 * The reader shows « Written for: <concept> · <degree> » under the title. It is a declaration of the author: it never
 * changes what he knows (the degree read does not look at it).
 */
export const ASSUMES_CONCEPT_UNKNOWN = 'ASSUMES_CONCEPT_UNKNOWN';
export const ASSUMES_INVALID = 'ASSUMES_INVALID';

export const AssumesSchema = z.array(z.object({ concept: z.string().trim().min(1).max(200), degree: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]) }).strict())
  .max(MAX_ASSUMES, `assumes: at most ${MAX_ASSUMES} concepts.`)
  .refine(list => new Set(list.map(item => item.concept)).size === list.length, 'assumes: name each concept once.');

/** The refusal for an `assumes` list, or null. Every concept must be a tree topic id (kind topic). */
export function assumesProblem(assumes: readonly Assumes[] | undefined, ctx: TeachesContext): { code: string; error: string } | null {
  if (!assumes?.length) return null;
  const known = new Set(ctx.topics);
  const bad = [...new Set(assumes.map(item => item.concept).filter(concept => !known.has(concept)))];
  if (!bad.length) return null;
  return { code: ASSUMES_CONCEPT_UNKNOWN, error: ctx.loaded
    ? `${ASSUMES_CONCEPT_UNKNOWN}: assumes: these are not tree topic ids: ${bad.join(', ')}. Fix: read the tree with board_library({action: "read", target: "tree"}) and name topics by their id (not an alias, not a group).`
    : `${ASSUMES_CONCEPT_UNKNOWN}: assumes: the Board has no Library tree yet (the Tutor imports it). Fix: publish without assumes until then.` };
}
