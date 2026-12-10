import { isOpenFeedback, NOTE_TEXT_MAX, type FeedbackItem, type PageNote } from '../../shared/page-notes';

export function selectionShortcut(key: string, typing: boolean, modified: boolean, repeated: boolean) {
  if (typing || modified || repeated) return null;
  switch (key.toLowerCase()) {
    case 'h': return 'highlight';
    case 'a': return 'ask';
    case 'c': return 'comment';
    case 'f': return 'feedback';
    case 'escape': return 'dismiss';
    default: return null;
  }
}

export function pendingAskTurn(root: PageNote, replies: readonly PageNote[]): PageNote | null {
  const last = replies.at(-1) ?? root;
  return last.author.kind === 'owner' ? last : null;
}

export function passageEditRequest(instruction: string, question: string, answer: string): string {
  const lead = `${instruction}\n\n${question.slice(0, 4000)}\n\n`;
  return (lead + answer).slice(0, NOTE_TEXT_MAX);
}

export function feedbackStatus(item: FeedbackItem): 'open' | 'reviewed' {
  return (item.state ? item.state === 'open' : isOpenFeedback(item.note)) ? 'open' : 'reviewed';
}

const searchable = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

export function matchesFeedback(item: FeedbackItem, query: string, labels: readonly string[] = []): boolean {
  const { note, page } = item;
  const haystack = searchable([page.title, note.text, note.anchor?.selector?.exact, note.anchor?.figure?.label,
    note.anchor?.figure?.part?.text, note.feedback?.settle?.text, note.change?.oldText, ...labels].join(' '));
  return searchable(query).trim().split(/\s+/).every(word => haystack.includes(word));
}
