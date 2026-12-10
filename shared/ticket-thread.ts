/*
 * #374: one thread per ticket. Agents write spec notes, progress lines and messages to one another; the Board itself
 * copies each card asked on the ticket and his answer; the end summaries close it. Entries are in time order.
 */
export type ThreadKind = 'spec' | 'question' | 'progress' | 'message' | 'end';
export type ThreadCommentKind = 'spec' | 'progress' | 'message';

export interface ThreadAgent { sessionId: string | null; name: string }

export interface ThreadQuestion {
  cardId: string;
  /** A private card is copied without its title, its question and its answer. */
  private: boolean;
  title: string | null;
  status: 'open' | 'answered' | 'closed';
  answer: { text: string | null; at: string; via: 'card' | 'chat' } | null;
}

export interface ThreadEntry {
  id: string;
  ticketId: string;
  kind: ThreadKind;
  at: string;
  author: ThreadAgent;
  /** Null only for a private question. */
  text: string | null;
  /** A message: the agent it is for, and when that agent read it in its mailbox. */
  to?: ThreadAgent & { readAt: string | null };
  question?: ThreadQuestion;
  end?: { prs: string[]; delivered: boolean };
  /** GitHub copy: `board` for a local task, an end (the status comment carries it) or a ticket not synced. */
  mirror: { state: 'board' | 'pending' | 'written' | 'failed'; commentId: number | null };
}

export interface TicketThreadView { ticketId: string; entries: ThreadEntry[] }

/** What the mailbox returns for a message written to you on a ticket thread. */
export interface ThreadMessage { entryId: string; ticketId: string; ticket: string; from: string; text: string; at: string; link: string }
