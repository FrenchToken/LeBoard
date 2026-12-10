import type { NoteDelivery, NoteStore, PageNote } from './page-notes';

export interface NoteOutboxItem {
  note: PageNote;
  title: string;
  url: string;
  destination: string | null;
  destinationName?: string | null;
  reason: string | null;
  state: 'kept' | 'pending' | NoteDelivery['state'];
  batchId: string | null;
}
export interface NoteOutboxReceipt {
  id: string; batchId: string; to: string | null; count: number;
  state: 'pending' | NoteDelivery['state']; code: string | null; at: string | null;
}
export interface NoteOutboxSnapshot {
  items: NoteOutboxItem[];
  count: number;
  pages: number;
  byPage: { store: NoteStore; id: string; count: number }[];
  receipts: NoteOutboxReceipt[];
}
export interface NoteBatchResult { id: string; createdAt: string; receipts: NoteOutboxReceipt[] }
