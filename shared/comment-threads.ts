import { ownerName } from './board-settings';
import type { FromNote, PageNote } from './page-notes';
import { noteThreadUrl } from './page-notes';

export interface ThreadChatPreview {
  fromNote: FromNote;
  title: string;
  section: string;
  pageVersion: number;
  revision: string;
  target: { sessionId: string; name: string };
  entries: PageNote[];
  /** Board-built context, followed by the editable continuation. */
  text: string;
}
export interface ThreadChatSend { requestId: string; expectedRevision: string; continuation: string }
export interface ThreadChatReceipt {
  fromNote: FromNote;
  turnId: string;
  at: string;
  sessionId: string;
  url: string;
}

/** Kept human comments stay private to the batch. Agent replies are always part of the discussion. */
export const sharedThreadEntries = (entries: PageNote[]) => entries.filter(entry =>
  entry.author.kind === 'agent' || Boolean(entry.batchId) || entry.askAgent);

export function threadChatText(context: Pick<ThreadChatPreview, 'title' | 'section' | 'pageVersion' | 'fromNote' | 'entries'>): string {
  return [
    `From your comment on ${context.title}`,
    `Section: ${context.section || context.title}`,
    `Page version: ${context.pageVersion}`,
    `Thread: [Back to the thread](${noteThreadUrl(context.fromNote)})`,
    `${context.entries.length} messages attached. Kept comments are excluded.`,
    ...context.entries.map(entry => `\n${entry.author.kind === 'owner' ? ownerName() : entry.author.name} · ${entry.createdAt}\n${entry.text || '(highlight)'}`),
    '\nContinue here: ',
  ].join('\n');
}
