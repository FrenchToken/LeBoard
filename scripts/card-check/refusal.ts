import { stakesProblem } from '../../shared/question-stakes';
import { pictureNoPart } from '../../shared/card-picture';

/*
 * The refusals the Board gives a new card, in the order of `/input-api/ask` (server/app.ts), run on the card and its page
 * before the card is posted on the bench. They are the Board's own functions, so the message is the Board's own message.
 * #597: the Board checks no form on a card; it refuses only a broken one. Not run here: the Library concept check, the
 * practice rules (Tutor only) and the reference check, which need the live Library.
 */
type Pages = { exists: (id: string) => boolean; served: (id: string, version: number | null) => string | null };

/** The first refusal, or null. */
export function boardRefusal(input: { document: unknown }, pages: Pages): string | null {
  return stakesProblem(input as never, pages.exists) ?? pictureNoPart(input.document as never);
}
