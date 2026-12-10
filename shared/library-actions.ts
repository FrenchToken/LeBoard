import type { CatalogueEntry } from './catalogue';

export const LIBRARY_ACTIONS = ['archive', 'restore', 'keep', 'asked', 'pushed'] as const;
export type LibraryAction = typeof LIBRARY_ACTIONS[number];
export interface LibraryActionResult { entries: CatalogueEntry[]; undoId: string }
