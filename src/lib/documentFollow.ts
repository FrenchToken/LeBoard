/**
 * Request-order & authority controller for `DocumentReader` (`Artifacts.tsx`).
 *
 * Distinguishes request order and intent (`latest` follow vs. pinned background poll) from revision content hashes:
 * - Calling `requestFollow(requested, revision)` invalidates every in-flight fetch started before the transition.
 * - A stale poll that resolves after `requestFollow()` is rejected and can NEVER re-pin `shown` to an older revision.
 * - A fresh `latest` fetch (`revisionParam === null`) is marked `authoritative: true` with a monotonic `seq`, so
 *   `WritingSession.observe()` accepts its result immediately even when a collaborator's Undo restored an earlier hash (e.g. R1).
 */
export interface DocumentFetchContext {
  seq: number;
  revisionParam: string | null;
  authoritative: boolean;
}

export interface DocumentSnapshotMeta {
  seq: number;
  authoritative: boolean;
}

export class DocumentFollowController {
  shown: string | null;
  private nextSeq = 0;
  private minAcceptSeq = 1;
  private hasFollowed = false;
  lastCommitted: DocumentSnapshotMeta | null = null;

  constructor(requested: string | null) {
    this.shown = requested;
  }

  /**
   * Seeds `shown` from an initial warm-cache / joined-prefetch display when `useResource` painted cached data
   * without invoking the loader. Never re-seeds once an explicit `requestFollow()` or loader fetch has started.
   */
  seedDisplayed(revision: string): void {
    if (!this.shown && !this.hasFollowed && this.nextSeq === 0) {
      this.shown = revision;
    }
  }

  /** Called right when a fetch starts; captures request sequence and whether it targets `latest`. */
  beginFetch(requested: string | null): DocumentFetchContext {
    const seq = ++this.nextSeq;
    const revisionParam = requested ?? this.shown;
    const authoritative = requested === null && this.shown === null;
    return { seq, revisionParam, authoritative };
  }

  /** Called when `follow(revision)` fires (e.g. after save promotion or SSE patch); invalidates all earlier in-flight fetches. */
  requestFollow(requested: string | null, revision: string | null): number {
    this.hasFollowed = true;
    if (!requested) this.shown = revision;
    this.minAcceptSeq = this.nextSeq + 1;
    return this.minAcceptSeq;
  }

  /**
   * Commits a completed fetch response. Returns `false` if the request started before a newer `follow()` transition
   * so the caller discards it instead of re-pinning `shown` to a superseded revision.
   */
  commitResponse(ctx: DocumentFetchContext, returnedRevision: string): boolean {
    if (ctx.seq < this.minAcceptSeq) return false;
    if (!this.shown) this.shown = returnedRevision;
    this.lastCommitted = { seq: ctx.seq, authoritative: ctx.authoritative };
    return true;
  }
}
