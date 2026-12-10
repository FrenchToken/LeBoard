import type { CompanionProvider } from './companion';
import type { ModelEffort, ModelId } from './model-settings';

/**
 * Notes contract. Owner keeps free-form notes on the board, like a notes app.
 * A consolidation sends the notes written or changed since their last
 * consolidation, as his own message, to a new assistant conversation. The
 * assistant proposes calendar items through the existing calendar tools and
 * challenges ideas in its reply. A note stays editable after it is sent.
 */
export interface Note {
  id: string;
  /** Free text; the first line serves as its title. */
  text: string;
  createdAt: string;
  updatedAt: string;
  /** Increases on every edit; a mutation names the revision it was based on. */
  revision: number;
  /** The revision the assistant last received, or null if never sent. */
  consolidatedRevision: number | null;
  /** The last consolidation that sent this note. */
  consolidationId: string | null;
}

export interface NoteConsolidation {
  /** The request ID, reused as the assistant conversation's request ID. */
  id: string;
  /** Each note at the exact revision that was sent. */
  notes: { id: string; revision: number }[];
  provider: CompanionProvider;
  model: ModelId | null;
  /** Null until the assistant conversation exists. */
  conversationId: string | null;
  turnId: string | null;
  createdAt: string;
}

export interface NotesSnapshot {
  /** Most recently edited first. */
  notes: Note[];
  /** Newest first. */
  consolidations: NoteConsolidation[];
}

export interface NoteCreateInput { requestId: string; text: string }
export interface NoteUpdateInput { expectedRevision: number; text: string }
export interface NoteDeleteInput { expectedRevision: number }
export interface NoteConsolidateInput {
  requestId: string;
  /** The notes Owner sees as changed, with the revision displayed for each. */
  notes: { id: string; revision: number }[];
  provider: CompanionProvider;
  model?: ModelId;
  effort?: ModelEffort;
}
export interface NoteConsolidationReceipt { consolidation: NoteConsolidation; replayed: boolean }

/** A note is waiting when it has text the assistant has not received. */
export const noteChanged = (note: Note) => Boolean(note.text.trim()) && note.revision !== note.consolidatedRevision;

export const NOTE_TEXT_MAX = 12_000;
export const NOTES_PER_CONSOLIDATION_MAX = 40;
