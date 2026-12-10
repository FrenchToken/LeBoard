import type { WorkspaceSnapshot } from '../shared/contracts';

export const WORKSPACE_VIEW_TTL_MS = 1000;

/** Cache only render reads. Explicit refreshes and action-time snapshots always read their sources. */
export class WorkspaceView<T extends object = WorkspaceSnapshot> {
  private cached: { key: string; expires: number; value: T } | null = null;
  private deadlines = new WeakMap<object, { key: string; expires: number }>();
  private inflight: { key: string; promise: Promise<T> } | null = null;
  private generation = 0;
  constructor(private read: (refresh: boolean) => Promise<T>, private key: () => string, private now = () => Date.now(), private sourceDeadline: (value: T) => number = () => Infinity, private ttlMs = WORKSPACE_VIEW_TTL_MS) {}

  /** Downstream serialization must not start a new freshness window for an older object. */
  freshUntil = (value: object) => {
    const deadline = this.deadlines.get(value);
    return deadline?.key === this.key() ? deadline.expires : this.now();
  };

  invalidate() { this.generation++; this.cached = null; this.deadlines = new WeakMap(); this.inflight = null; }

  get(refresh = false): Promise<T> {
    const key = this.key();
    if (!refresh && this.cached?.key === key && this.cached.expires > this.now()) return Promise.resolve(this.cached.value);
    if (!refresh && this.inflight?.key === key) return this.inflight.promise;
    const generation = ++this.generation;
    const promise = this.read(refresh).then(value => {
      // Never cache a response under inputs that changed while it was being constructed.
      // If construction records an observation, the following read can populate the cache.
      if (generation === this.generation && this.key() === key) {
        const expires = Math.min(this.now() + this.ttlMs, this.sourceDeadline(value));
        this.deadlines.set(value, { key, expires });
        this.cached = { key, value, expires };
      }
      return value;
    }).finally(() => { if (this.inflight?.promise === promise) this.inflight = null; });
    this.inflight = { key, promise };
    return promise;
  }
}
