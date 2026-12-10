import type { QuestionContentBlock } from './decision-card';

/*
 * #367 (Owner, 17 Nov): « la question doit être à gauche et le changement de représentation à droite ». A card's
 * picture is what helps him answer the question on screen: an option `preview` scene, or a content block that is not
 * plain text (bars, diagram, inert html, table, code, samples, references). Text stays with the question, on the left.
 * On a card with parts, a picture belongs to one part: « la seconde question n'a rien à voir avec le disque, et on a
 * toujours le truc en bas ». So the Board shows a part's own blocks only while that part is on screen.
 */
export const PICTURE_NO_PART = 'QUESTION_PICTURE_NO_PART';

/** A block he looks at, not a sentence he reads: it goes in the right pane. */
export const isPicture = (block: QuestionContentBlock) => block.type !== 'text';

interface PartLike { id: string }

/**
 * The content blocks of the question on screen. A card without parts: all its blocks. A card with parts: the blocks
 * bound to that part. A block with no part on a card with parts (stored before #367) belongs to the first part only:
 * it never stays on screen for the other parts.
 */
export function blocksOf(content: readonly QuestionContentBlock[] | undefined, parts: readonly PartLike[] | undefined, partId: string | null): QuestionContentBlock[] {
  if (!content?.length) return [];
  if (!parts?.length) return [...content];
  if (!partId) return [];
  const first = parts[0]?.id;
  return content.filter(block => block.part ? block.part === partId : partId === first);
}

/** The figure's own title for the pane header: a bar chart's metric, an html figure's caption. Else null (« Aperçu »). */
export function pictureTitle(blocks: readonly QuestionContentBlock[]): string | null {
  const first = blocks.find(isPicture);
  if (first?.type === 'bars') return first.metric;
  if (first?.type === 'html') return first.caption;
  return null;
}

interface CardLike { parts?: readonly PartLike[] | null; content?: readonly QuestionContentBlock[] | null }

/**
 * The refusal for a new card with parts whose content block names a part the card does not have (it would never show), or null.
 * A block with no part shows with the first part (`blocksOf`). #597: only this broken reference is refused, no form rule.
 * Checked when an agent posts or revises a card, never on stored cards.
 */
export function pictureNoPart(doc: CardLike | null | undefined): string | null {
  if (!doc?.parts?.length || !doc.content?.length) return null;
  const ids = new Set(doc.parts.map(part => part.id));
  const loose = doc.content.flatMap((block, i) => !block.part || ids.has(block.part) ? [] : [`content[${i}] (${block.type}, part "${block.part}")`]);
  if (!loose.length) return null;
  return `${PICTURE_NO_PART}: ${loose.join(', ')} names a part this card does not have, so it would never show. `
    + `Fix: name one of the card's parts (${[...ids].join(', ')}), or drop part.`;
}
