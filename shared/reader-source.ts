import type { NativeMessageCoordinates } from './native-message';
import type { FilteredReaderMessage } from './personal-agents';

/** Versioned contract only. Declaring it does not start or enable the Reader. */
export type ReaderSourceV2 = NativeMessageCoordinates & {
  /** A presentation aid within this batch, never part of a source or extraction key. */
  messageIndex: number;
};

/** Native role and human authorship are separate. Injected user-role messages cannot propose calendar items. */
export type FilteredReaderMessageV2 = ReaderSourceV2 & { text: string; part?: { index: number; count: number } } & (
  | { author: 'owner'; role: 'user' }
  | { author: 'assistant'; role: 'assistant' }
  | { author: 'injected'; role: 'user' | 'assistant' | 'system' | 'tool' }
);
export interface FilteredReaderBatchV2 {
  batchId: string;
  messages: FilteredReaderMessageV2[];
}
export interface ReaderBatchExportV2 {
  schema: 'master-board.reader-batch/2';
  filterRevision: string;
  batch: FilteredReaderBatchV2;
}

/** Legacy observations can still be displayed, but their batch index cannot authorize a calendar extraction. */
export type LegacyReaderSource = Omit<FilteredReaderMessage, 'author' | 'text'>;
