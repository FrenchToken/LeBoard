import { useEffect, useReducer, useRef } from 'react';
import { ApiFailure, api } from '../api';
import type { DocumentBlock } from '../../shared/native-documents';
import type { Segment } from './flowDocument';
import { WritingSession, createWordsStore, pickTabId, type FlowSource, type KeptChange, type WordsStore, type WritingStatus } from './ownerWriting';

/* #608: the React side of his writing session (lib/ownerWriting holds the logic, tested without a DOM). */

export { SAVE_AFTER_MS } from './ownerWriting';
export type { FlowSource, KeptChange, WritingStatus } from './ownerWriting';

export interface OwnerWriting {
  epoch: number;
  segments: Segment[];
  status: WritingStatus;
  /** A refused save waits for him: his editors take no keys, his words are kept. */
  locked: boolean;
  /** His words kept in this browser that could not go back by themselves: each with « Restore » and ×. */
  offers: KeptChange[];
  restoreOffer: (index: number) => void;
  dropOffer: (index: number) => void;
  register: (key: string, source: FlowSource | null) => void;
  ids: Set<string>;
  change: () => void;
  flush: () => Promise<void>;
  reload: () => void;
}

let tabIdOnce: string | null = null;
/** This tab's id, chosen once per page load (lib/ownerWriting pickTabId: reused only on a reload of the same tab). */
function tabId(): string {
  if (tabIdOnce) return tabIdOnce;
  const mint = () => Math.random().toString(36).slice(2, 10);
  try {
    const navigation = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type;
    tabIdOnce = pickTabId(navigation, sessionStorage.getItem('master-board:tab-id'), mint);
    sessionStorage.setItem('master-board:tab-id', tabIdOnce);
  } catch { tabIdOnce = mint(); }
  return tabIdOnce;
}

/** The browser's store for this document and tab; nothing kept for an observer or a reading that cannot write. */
function wordsStore(artifactId: string, enabled: boolean): WordsStore {
  if (!enabled) return { read: () => null, write: () => {}, close: () => {} };
  try { return createWordsStore(localStorage, artifactId, tabId()); }
  catch { return { read: () => null, write: () => {}, close: () => {} }; }
}

export function useOwnerWriting({ artifactId, revision, base, draftVersion, ownerCommit, blocks, enabled, island, breaks, follow, snapshotMeta }: {
  artifactId: string; revision: string;
  /** The revision his text continues: the draft's base, else the revision read. */
  base: string;
  /** The draft shown (its version), or null. */
  draftVersion: string | null;
  /** When the revision shown is his own draft made a revision: what it came from. */
  ownerCommit?: { base: string; version: string | null } | null;
  blocks: DocumentBlock[]; enabled: boolean;
  island: (block: DocumentBlock) => boolean; breaks: (block: DocumentBlock) => boolean;
  follow: () => void;
  snapshotMeta?: { seq: number; authoritative: boolean } | null;
}): OwnerWriting {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const latest = useRef({ follow, island, breaks, enabled });
  latest.current = { follow, island, breaks, enabled };
  const session = useRef<WritingSession | null>(null);
  session.current ??= new WritingSession({
    save: async (list, from, version, keepalive) => {
      if (keepalive) {
        // Leaving the page: the request outlives it (the browser also keeps his words).
        await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/text`, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
          body: JSON.stringify({ blocks: list, expectedRevision: from, draftVersion: version }) });
        return { base: from, draftVersion: version };
      }
      try { return await api.artifactText(artifactId, { blocks: list, expectedRevision: from, draftVersion: version }); }
      catch (error) { throw error instanceof ApiFailure ? { code: error.code, status: error.status } : error; }
    },
    follow: () => latest.current.follow(),
    changed: redraw,
    storage: wordsStore(artifactId, enabled),
    island: block => latest.current.island(block),
    breaks: block => latest.current.breaks(block),
  }, blocks, revision, base, draftVersion, ownerCommit ?? null);
  const writing = session.current;
  writing.observe(blocks, revision, base, draftVersion, snapshotMeta);

  useEffect(() => {
    if (!enabled) return;
    // The page goes (a reload, a closed tab): his words are kept and sent, and the entry is marked closed.
    const leave = () => writing.leave();
    window.addEventListener('pagehide', leave);
    return () => { window.removeEventListener('pagehide', leave); writing.dispose(); };
  }, [enabled, writing]);

  // Stable functions: a flow registers once per mount.
  const actions = useRef<Pick<OwnerWriting, 'register' | 'change' | 'flush' | 'reload' | 'restoreOffer' | 'dropOffer'> | null>(null);
  actions.current ??= {
    restoreOffer: index => writing.restoreOffer(index),
    dropOffer: index => writing.dropOffer(index),
    register: (key, source) => writing.register(key, source),
    change: () => { if (latest.current.enabled) writing.change(); },
    flush: () => writing.save(),
    reload: () => writing.reload(),
  };
  return { epoch: writing.frozen.epoch, segments: writing.frozen.segments, status: writing.status, locked: writing.locked, offers: writing.offers, ids: writing.ids, ...actions.current };
}
