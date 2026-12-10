/** A recorded night cause in plain words, lower case, for a sentence. An unknown code is never shown raw. */
export function nightCause(m: { nightCauses: Record<string, string>; nightCauseOther: string }, cause: string | null): string {
  return (cause && m.nightCauses[cause]) || m.nightCauseOther;
}
