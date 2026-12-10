import type { QuestionBlock, QuestionDocument, QuestionPart } from './attention';
import { refTarget, type RefTarget } from './card-ref';

/*
 * #384, narrowed by #597: the one context check left is a broken reference. QUESTION_REF_UNRESOLVED: a `ref` names an
 * object the Board does not have (checked by the server's resolver). The form rules (one context per part, a figure state
 * per option, a warning on long text) were removed: the Board checks no form on a card.
 */
export const REF_UNRESOLVED = 'QUESTION_REF_UNRESOLVED';

type Doc = Pick<QuestionDocument, 'context' | 'parts'>;

/** Every `ref` block of the card, with where it is. */
export function refsOf(doc: Doc | null | undefined): { where: string; target: RefTarget; ref: string }[] {
  const list = (where: string, blocks: QuestionBlock[] | undefined) => (blocks ?? []).flatMap((block, i) => {
    if (block.type !== 'ref') return [];
    const target = refTarget(block);
    return 'error' in target ? [] : [{ where: `${where}[${i}]`, target, ref: `${block.kind} "${block.ref}"${block.range ? ` (${block.range})` : ''}` }];
  });
  return [...list('context', doc?.context), ...(doc?.parts ?? []).flatMap((part: QuestionPart) => list(`part "${part.id}" context`, part.context))];
}

/** The refusal for references the resolver did not find, or null. */
export function refUnresolved(missing: { where: string; ref: string; why: string }[]): string | null {
  if (!missing.length) return null;
  return `${REF_UNRESOLVED}: ${missing.map(m => `${m.where}: ref ${m.ref} ${m.why}`).join('; ')}. Fix: name an object the Board has (its id, step, section, file link or record), or drop the ref.`;
}
