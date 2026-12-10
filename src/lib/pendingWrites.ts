/*
 * Writes the page still holds: a note typed less than 600 ms ago, a note whose save failed, an artifact answer
 * draft. Leaving the page (any navigation, the Back button, a reload the Board starts itself) first saves them and
 * waits for the answer. If a save fails, the navigation does not happen: the page and the typed text stay, and one
 * line offers Retry, which saves again and then continues the same navigation.
 */

export interface PendingWriter {
  /** Text that exists only in this page now, and that leaving it would lose. Cheap and synchronous. */
  dirty: () => boolean;
  /** Saves now. True when nothing is left that leaving would lose. */
  flush: () => Promise<boolean>;
  /** The server has another version: only his choice can resolve it. Each choice resolves true once it is done. */
  conflict?: () => ConflictChoice | null;
}
export interface ConflictChoice { keepMine: () => Promise<boolean>; useTheirs: () => Promise<boolean> }

export const FLUSH_TIMEOUT_MS = 4000;
const writers = new Set<PendingWriter>();
const inflight = new Set<Promise<unknown>>();

export function registerPendingWrites(writer: PendingWriter): () => void {
  writers.add(writer);
  return () => { writers.delete(writer); };
}

/** A write started after its editor left (an unmount save). A flush that starts meanwhile awaits it. */
export function trackPendingWrite<T>(write: Promise<T>): Promise<T> {
  inflight.add(write);
  void write.then(() => inflight.delete(write), () => inflight.delete(write));
  return write;
}

export function hasPendingWrites(): boolean {
  return inflight.size > 0 || [...writers].some(writer => { try { return writer.dirty(); } catch { return true; } });
}

/** True only when every pending write saved within `timeoutMs`. A failure, a refusal or a timeout is false. */
export async function flushPendingWrites(timeoutMs = FLUSH_TIMEOUT_MS): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); });
  const all = (async () => {
    const results = await Promise.all([
      ...[...writers].map(writer => writer.flush().catch(() => false)),
      ...[...inflight].map(write => write.then(value => value !== false, () => false)),
    ]);
    return results.every(Boolean);
  })();
  try { return await Promise.race([all, timeout]); } finally { clearTimeout(timer); }
}

// The one notice: a navigation held back by an unsaved write, and how to retry it or resolve its conflict.
export interface HeldNavigation { retry: () => void; retrying: boolean; conflict: { keepMine: () => void; useTheirs: () => void } | null }
let held: HeldNavigation | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
export const heldNavigation = () => held;
export function onHeldNavigation(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

let attempt = 0;
/**
 * Runs `go` at once when nothing is pending (the usual case: navigation stays synchronous). Otherwise saves first;
 * `go` runs only if everything saved. A newer navigation replaces an older held one.
 */
export function leaveAfterSaving(go: () => void): void {
  const mine = ++attempt;
  if (!hasPendingWrites()) { if (held) { held = null; emit(); } go(); return; }
  if (held) { held = { ...held, retrying: true }; emit(); }
  void flushPendingWrites().then(saved => {
    if (mine !== attempt) return; // A newer navigation was asked meanwhile.
    if (saved) { held = null; emit(); go(); return; }
    const conflict = [...writers].map(writer => writer.conflict?.() ?? null).find(Boolean) ?? null;
    // Either choice, once done, continues the same navigation (or holds it again if something is still unsaved).
    const choose = (choice: () => Promise<boolean>) => () => {
      if (held) { held = { ...held, retrying: true }; emit(); }
      void choice().catch(() => false).then(() => leaveAfterSaving(go));
    };
    held = { retry: () => leaveAfterSaving(go), retrying: false, conflict: conflict ? { keepMine: choose(conflict.keepMine), useTheirs: choose(conflict.useTheirs) } : null };
    emit();
  });
}

// Closing the tab or typing another address while a write is unsaved: the browser asks first.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', event => { if (hasPendingWrites()) event.preventDefault(); });
}
