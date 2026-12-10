/** Bounded references to the page displayed by the sending browser tab. Never DOM or form drafts. */
export interface CompanionListScope {
  /** First matching rows, in display order. Empty means the visible list is empty. Maximum 10. */
  ids: string[];
  total: number;
  /** Displayed filter labels/values only. Never answer or message drafts. */
  filters?: Record<string, string>;
}

export type CompanionPageRef =
  | { kind: 'today' }
  | { kind: 'learning'; skillId: string | null }
  | { kind: 'workflows'; workflowId: string | null }
  | { kind: 'library'; query: string; artifactId: string | null; revision: string | null; questionId: string | null; list?: CompanionListScope }
  | { kind: 'courses'; query: string; courseId: string | null; artifactId: string | null; revision: string | null; questionId: string | null; list?: CompanionListScope }
  | { kind: 'briefing'; requestedDate: string | null; editionId: string | null; editionAttempt?: number | null; panel: 'brief' | 'sources'; storyId: string | null }
  | { kind: 'workBrief'; panel: 'recall'; requestedDate: string | null; editionId: string | null; editionVersion?: string | null; topicId: string | null }
  | { kind: 'workBrief'; panel: 'today' }
  | { kind: 'inbox'; query: string; questionId: string | null; list?: CompanionListScope }
  | { kind: 'tickets'; project: string | null; ticketId: string | null; list?: CompanionListScope }
  | { kind: 'agents'; query: string; sessionId: string | null; list?: CompanionListScope }
  | { kind: 'threads'; threadId: string | null; list?: CompanionListScope }
  | { kind: 'exchanges'; query: string; list?: CompanionListScope }
  | { kind: 'usage'; flow: string | null; filters?: { provider?: string; model?: string; days?: number; metric?: string; grouping?: string; mode?: string } };

export interface CompanionPageContext {
  ref: CompanionPageRef;
  path: string;
  capturedAt: string;
  revision: string;
  reused: boolean;
  updatedSincePreview: boolean;
  items: number;
  truncated: boolean;
  mismatch: null | 'edition-replaced' | 'not-found' | 'not-loaded' | 'source-unavailable';
  text: string;
}
