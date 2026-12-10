/*
 * #443 « Nouveau »: everything that arrives on the Board, in one list behind two entries (the bell at the top right of
 * every page, and the Inbox tab after his cards). Both read this snapshot and write the same seen marks.
 *
 * It replaces three signals: the Inbox « Activité » chip (#376, its seen marks carry over), the Library « N new » and
 * Today « Since your last visit ». It informs: it adds to no count of things he owes, except that a row which needs his
 * input carries the small « pour toi » mark.
 */

/**
 * - `ticket`: an agent started a ticket (board_work start). `task`: an agent recorded a task.
 * - `task-done`: an agent finished its own task, with the result. `delivery`: a ticket handed to him to validate.
 * - `page` / `page-updated`: a page published, or a new version of a page he had read. `document`: a native document.
 * - `card`: a card that waits for his answer.
 */
export type NouveauKind = 'ticket' | 'task' | 'task-done' | 'delivery' | 'page' | 'page-updated' | 'document' | 'card'
  /** What Today « Since your last visit » showed: an agent's reply to his page note, the morning brief, the work recall, a merged PR. */
  | 'reply' | 'brief' | 'recall' | 'merged'
  /** #445: a trusted source says how to work and our way differs: one line, once, with « Ignorer » and « En faire un ticket ». */
  | 'practice';

/**
 * #508 / #722 how much an item matters to him, computed on the server (never guessed from a title).
 * - `you`: his task, a delivery to validate, a card, a practice line, a failed job, an agent's reply to his page note or question,
 *   and any pushed artifact (HTML page, updated page, or native document) that does not already have an open card standing for it.
 * - `read`: reserved for non-bell reading rows when explicitly separated.
 * - `activity`: everything else: a ticket an agent filed, a task an agent added for itself or closed, a page whose open card already stands for it,
 *   a merged PR, a job that ran fine. It never counts in the bell.
 */
export type NouveauRelevance = 'you' | 'read' | 'activity';

export type NouveauAction = 'validate' | 'answer' | 'your-task' | 'job-failed' | 'practice';

export interface NouveauItem {
  /** What a seen mark names. A task keeps the #376 id (`added:<row>`) so his earlier marks still hold. */
  id: string;
  kind: NouveauKind;
  /** When it arrived. */
  at: string;
  title: string;
  /** Where a click opens it, on the Board. */
  url: string;
  /** The project it belongs to; null: no project. A private project's label never leaves the server. */
  project: { key: string; label: string } | null;
  /** It waits for his input (a card, a delivery to validate, a task recorded for him): the small « pour toi » mark. */
  forYou: boolean;
  /** A private project, a private page or private words: the lists show it as « Projet privé », without its title. */
  private: boolean;
  /** The agent that made it, when known. */
  agent: string | null;
  /**
   * What he has to do, when the row is « pour toi »: validate a delivery, answer a card (or a page's open card), his own
   * task, a failed job. Null for a row that only informs.
   */
  action: NouveauAction | null;
  /** #508: `you` counts in the bell; `read` shows; `activity` folds under « Agent activity ». */
  relevance: NouveauRelevance;
  /** #508, pages and documents: what the publisher said he must do with it. A `you` page with `read` is « To read ». */
  needs?: 'nothing' | 'read' | 'answer' | 'decide';
  /**
   * #508 B, kind `delivery`: who validates. `owner`: a row for him, with `look` (one line on what to look at). `agent`: agent
   * activity from the start; `state` says if it waits for the agent (`unvalidated`: no verdict after 24 h, so it is for him once), passed (« Validated by an agent ») or came back (« Returned by an agent »).
   */
  validation?: { by: 'owner' | 'agent'; state: 'pending' | 'validated' | 'returned' | 'unvalidated'; look?: string };
  /** The morning brief and the work recall: how the run ended (a failed one is « pour toi ») and how many stories or topics. */
  status?: 'complete' | 'partial' | 'failed' | 'interrupted';
  count?: number;
  /** #445, kind `practice`: the line the row says. Every text is the stored row's, quoted exactly. */
  practice?: { id: string; quote: string; source: string; publisher: string | null; weDo: string | null; ourRule: string | null; match: 'differs' | 'none' };
  /** When he saw it (a click, « Vu », « Tout marquer vu », or reading the thing itself); null: unseen. */
  seenAt: string | null;
}

/**
 * GET /api/nouveau. `items`: the open « À toi d'agir » rows first (seen or not: « Vu » only greys them; they leave when
 * the action is done), then the other unseen rows, newest first, at most NOUVEAU_MAX_ROWS. `seen`: the last ones he saw.
 */
export interface NouveauSnapshot {
  items: NouveauItem[];
  seen: NouveauItem[];
  /** The bell's one number (#508): unseen rows for him (`relevance` `you`). Agent activity never counts. */
  unseen: number;
  /** #508: every unseen row, activity included. */
  unseenAll: number;
  /** Unseen items that need his input. */
  forYou: number;
  /** His last « Tout marquer vu », or null. */
  through: string | null;
  generatedAt: string;
}

/** POST /api/practice/:id/decide: « Ignorer » is `declined`; « En faire un ticket » asks all or part, with his words. */
export type PracticeDecideInput = { decision: 'declined' } | { decision: 'adopted' | 'partly'; words: string };

/** POST /api/nouveau/seen: one or more rows, or everything up to now. */
export type NouveauSeenInput = { ids: string[] } | { all: true };

/** Before his first « Tout marquer vu », the list looks this far back. */
export const NOUVEAU_FIRST_DAYS = 7;
/** How many seen items come back, for the folded « Déjà vus ». */
export const NOUVEAU_SEEN_SHOWN = 30;
/** The GET carries at most this many unseen rows; `unseen` and `forYou` count them all. */
export const NOUVEAU_MAX_ROWS = 300;
/** What a row says in place of a private page's title. */
export const PRIVATE_PAGE_WORDS = 'une page privée';
/** The `/api/live` named event: the list changed. Its data is a fingerprint, never a title. */
export const NOUVEAU_EVENT = 'nouveau';
