import type { WorkSession, WorkTerm, WorkTopic, WorkTopicTerm } from '../shared/work-brief';

const aliases: Record<string, string> = { 'context compaction': 'compaction', 'compaction du contexte': 'compaction' };
const normalized = (term: string) => term.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

/** Merge reader terms, never reread transcripts. Weights express salience, not message frequency. */
export function mergeWorkTerms(notes: { sessionId: string; terms?: WorkTerm[] }[]): WorkTopicTerm[] {
  const terms = new Map<string, WorkTopicTerm>();
  for (const note of notes) for (const term of note.terms ?? []) {
    const name = normalized(term.term), canonical = term.kind === 'concept' ? aliases[name] ?? name : name;
    const key = `${term.kind}:${canonical}`, prior = terms.get(key);
    if (prior) {
      prior.weight = Math.max(prior.weight, term.weight);
      if (!prior.sessionIds.includes(note.sessionId)) prior.sessionIds.push(note.sessionId);
    } else terms.set(key, { ...term, term: canonical, sessionIds: [note.sessionId] });
  }
  // Strongest first; among equal weights, the word that more conversations share.
  return [...terms.values()].sort((a, b) => b.weight - a.weight || b.sessionIds.length - a.sessionIds.length || a.term.localeCompare(b.term));
}

export function workTopicTerms(topics: WorkTopic[], sessions: WorkSession[]): WorkTopic[] {
  return topics.map(topic => ({ ...topic, terms: mergeWorkTerms(sessions.filter(session => topic.sessionIds.includes(session.id))
    .map(session => ({ sessionId: session.id, terms: session.terms }))) }));
}
