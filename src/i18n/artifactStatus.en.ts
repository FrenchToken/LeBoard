/*
 * A page's « Current status » (ArtifactStatus), English: the block in Artifacts and the Library, and its folded line
 * in the Inbox card's page pane (#425). Receipts only: what GitHub or the author last confirmed.
 */
type State = 'open' | 'completed' | 'not-planned' | 'draft' | 'merged' | 'closed-unmerged' | 'live' | 'not-merged' | 'started' | 'owed' | 'not-started' | 'unknown';

export const artifactStatusEn = {
  title: 'Current status',
  refresh: 'Refresh status',
  readError: 'Status could not be read. Try again.',
  reading: 'Reading status…',
  newSince: 'New since your last visit:',
  updated: (at: string) => `Updated ${at}. `,
  checked: (at: string, age: string) => `Last successful GitHub check: ${at} (${age}).`,
  notConfirmed: 'GitHub has not confirmed a status yet.',
  minutesAgo: (n: number) => `${n} minutes ago`,
  neverConfirmed: 'never confirmed',
  githubDown: 'GitHub could not be read. Last confirmed values stay visible.',
  seenError: 'This visit could not be saved. The update may appear again.',
  lastConfirmed: (age: string) => `Last confirmed: ${age}.`,
  pullRequest: 'pull request', ticket: 'ticket',
  source: { github: 'From GitHub', deployment: 'Deployment receipt from the author', author: 'Reported by the author', unknown: 'Awaiting GitHub' },
  deployment: (at: string) => `Deployment evidence · ${at}`,
  codeChanged: (from: string, to: string) => `Code changed since this page was checked (${from} → ${to}).`,
  codeSame: 'Cited files match the checked revision.',
  codeUnknown: 'Cited files could not be compared.',
  comparisonDown: (age: string) => `Comparison unavailable. Last confirmed: ${age}.`,
  state: {
    open: 'Open', completed: 'Completed', 'not-planned': 'Not planned', draft: 'Draft', merged: 'Merged',
    'closed-unmerged': 'Closed without merge', live: 'Live', 'not-merged': 'Not merged', started: 'Started',
    owed: 'Owed', 'not-started': 'Not started', unknown: 'Unknown',
  } as Record<State, string>,
  /** The folded line: links by number, then counts when the pane is narrow. */
  line: {
    pr: (n: string) => `PR #${n}`, ticket: (n: string) => `#${n}`,
    count: (n: number, state: string) => `${n} ${state.toLowerCase()}`,
    codeChanged: 'Code changed since this page was checked', codeChangedShort: 'Code changed',
    githubDown: 'GitHub could not be read', githubDownShort: 'GitHub unread',
    updated: (at: string) => `Updated ${at}`,
    fresh: 'New',
    open: 'Show the full status', close: 'Close the status',
  },
};
export type ArtifactStatusMessages = typeof artifactStatusEn;
