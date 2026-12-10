interface WorkBriefFacts {
  status: string;
  topics: unknown[] | number;
  error?: string | null;
  sessions?: { readState: string }[];
}

/** Coverage warnings do not break a published recall. Reader and synthesis failures do. */
export function workBriefJobOutcome(edition: WorkBriefFacts): string {
  if (!['complete', 'partial'].includes(edition.status)) return edition.status;
  if (edition.error || edition.sessions?.some(session => session.readState === 'failed')) return 'failed';
  const topics = typeof edition.topics === 'number' ? edition.topics : edition.topics.length;
  return edition.status === 'partial' && topics > 0 ? 'complete' : edition.status;
}
