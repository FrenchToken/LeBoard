/*
 * #335: what the Board does with a message for a conversation that Claude Desktop (or another app) holds open.
 * Like T3 Code, the Board takes the conversation and runs the turn itself, streaming it live:
 *
 *   free            nobody holds it                       → run here now
 *   take-over       Desktop holds it and is idle          → end Desktop's process (native-release), then run here
 *   finishing       Desktop is in the middle of a turn    → wait, shown "Finishing in Desktop…", then take over
 *   expired         Desktop stayed busy past the limit    → stop waiting; the message stays first in line ("Send now")
 *   refused         anything else holds it (a terminal…)  → the old reasons, unchanged
 *
 * One writer only: the Board starts its turn only after Desktop's process is proven gone (`freeDesktopThread`), and the
 * running turn stops at once when another writer appears (NATIVE_EXTERNAL_WRITER). The Desktop inbox stays as an
 * explicit "Send to Desktop" choice; a normal send never goes there.
 */

/** How long a message waits for Desktop to finish its turn before the Board stops waiting (and says so). */
export const DESKTOP_FINISH_WAIT_MS = 10 * 60_000;

/** The holds that only mean "Desktop is finishing something": the Board waits for them, then takes over. */
export const DESKTOP_FINISHING: ReadonlySet<string> = new Set(['NATIVE_TURN_RUNNING', 'NATIVE_PROMPT_PENDING', 'NATIVE_BACKGROUND_WORK']);
/** Desktop did not finish within DESKTOP_FINISH_WAIT_MS: the message waits for you. */
export const DESKTOP_WAIT_EXPIRED = 'NATIVE_DESKTOP_WAIT_EXPIRED';

export type TakeoverPhase = 'free' | 'take-over' | 'finishing' | 'expired' | 'refused';

export interface TakeoverInput {
  /** Who holds the conversation now, as the ownership read says. */
  owner: 'none' | 'board' | 'desktop' | 'terminal' | 'background' | 'unknown' | string;
  /** The state Desktop's presence file gives (idle, busy, waiting, shell), or null when unknown. */
  desktopStatus?: string | null;
  /** Why the last start attempt was held, or null for a first attempt. */
  hold?: string | null;
  /** When the message started to wait for Desktop to finish (ms), or null. */
  waitingSince?: number | null;
  now: number;
  limitMs?: number;
}

/** The one decision for a message to a held conversation. Pure: the caller reads the world and acts on the answer. */
export function takeoverPhase(input: TakeoverInput): TakeoverPhase {
  const limit = input.limitMs ?? DESKTOP_FINISH_WAIT_MS;
  const finishing = (input.hold !== null && input.hold !== undefined && DESKTOP_FINISHING.has(input.hold))
    || (input.owner === 'desktop' && input.desktopStatus !== undefined && input.desktopStatus !== null && input.desktopStatus !== 'idle');
  if (finishing) {
    const since = input.waitingSince ?? input.now;
    return input.now - since >= limit ? 'expired' : 'finishing';
  }
  if (input.owner === 'none' || input.owner === 'board') return 'free';
  if (input.owner === 'desktop') return 'take-over';
  return 'refused';
}

/** When a message that waits for Desktop to finish stops waiting, or null when it does not wait for Desktop. */
export function finishDeadline(hold: string | null | undefined, since: number | null | undefined, limitMs = DESKTOP_FINISH_WAIT_MS): number | null {
  return hold && DESKTOP_FINISHING.has(hold) && typeof since === 'number' ? since + limitMs : null;
}
