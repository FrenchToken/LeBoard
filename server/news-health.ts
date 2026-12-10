/*
 * Did the brief do its job? An edition says "partial" as soon as one source has a limit: a paid article, an unreadable RSS
 * feed, a personal feed not yet connected. That is honest coverage, and its note says so, but it is not a broken job: since
 * 4 personal feeds are not connected, no edition can ever say "complete", and the Board raised an alarm each day.
 */
const NOT_READABLE = new Set(['not-qualified', 'paywalled', 'suspended']);
const ENOUGH_READ = 2 / 3;

interface EditionFacts { status: string; brief?: { stories?: unknown[] } | null; coverage?: { state: string }[]; runs?: { outcome?: string | null }[] }

/** The edition's status for job health: "complete" when a brief went out, no reader crashed, and most sources that can be read were read. */
export function newsJobOutcome(edition: EditionFacts): string {
  if (edition.status !== 'partial' || !edition.brief?.stories?.length) return edition.status;
  // A reader that crashed is a broken job, even when the other readers covered enough sources.
  if (edition.runs?.some(run => run.outcome === 'failed' || run.outcome === 'interrupted')) return 'partial';
  const readable = (edition.coverage ?? []).filter(source => !NOT_READABLE.has(source.state));
  const read = readable.filter(source => source.state === 'read' || source.state === 'empty');
  return readable.length > 0 && read.length / readable.length >= ENOUGH_READ ? 'complete' : 'partial';
}
