/* Artifacts section: agent HTML pages. Titles, projects, tags and session IDs are shown as written. */
const count = new Intl.NumberFormat('en-GB');
const p = (n: number, one: string, many: string) => `${count.format(n)} ${n === 1 ? one : many}`;

export const pagesEn = {
  outline: { parts: 'Parts', contents: 'Contents', question: 'Question', open: 'Open', answered: 'Answered', fresh: 'New' },
  nav: 'Artifacts',
  paletteKeywords: 'artifacts pages html explainer status decision page agent',
  loading: 'Loading…',
  failed: 'Could not read the artifacts.',
  missing: 'This artifact does not exist.',
  versionMissing: 'This version is not available.',
  version: (n: number) => `v${n}`,
  versions: (n: number) => p(n, 'version', 'versions'),
  openPage: 'Open the page alone',
  questions: 'Questions on this page',
  openInClaude: 'Open in Claude Desktop',
  openRaw: 'Open in a new tab',
  frame: (title: string) => `Artifact: ${title}`,
  purpose: { explain: 'Explanation', teach: 'Lesson', decide: 'Decision', consolidate: 'Consolidated', status: 'Status' } as Record<string, string>,
  untagged: 'Untagged',
  // #450: a page read before: what is new since his last read, and a link to the first new section.
  newSince: (day: string | null) => (day ? `New since you read it on ${day}` : 'New since your last read'),
  newSections: (n: number, day: string | null) => `${p(n, 'section', 'sections')} new since ${day ? `you read it on ${day}` : 'your last read'}`,
  resume: 'Resume here',
  unavailable: 'The content server is not ready. Reload in a moment.',
};
