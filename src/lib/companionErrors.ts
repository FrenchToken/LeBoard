import type { ApiFailure } from '../api';
import { failureText, type Messages } from '../i18n';

/*
 * Assistant and continuation outcomes arrive as stable codes. Known ones are
 * said in words, with what to do; an unknown one gets a plain sentence, the
 * code kept as technical detail, never as the message itself.
 */

export interface Reason { text: string; detail: string | null }

export function companionReason(code: string | null | undefined, t: Messages, continuation = false): Reason | null {
  if (!code) return null;
  const known = t.companion.codes[code] ?? t.native.codes[code];
  if (known) return { text: known, detail: null };
  return { text: continuation || code.startsWith('NATIVE_CONTINUE_') ? t.companion.continue.errorGeneric : t.companion.errorGeneric, detail: code };
}

/** A failed request: the client's own failures (network, timeout) as before; a server code through the table above. */
export function companionFailure(failure: ApiFailure, t: Messages, continuation = false): Reason {
  if (!failure.fromServer) return { text: failureText(failure, t), detail: null };
  return companionReason(failure.code, t, continuation) ?? { text: continuation ? t.companion.continue.errorGeneric : t.companion.errorGeneric, detail: null };
}

/** One line for places that have room for a single sentence (notifications). */
export const reasonLine = (reason: Reason | null, t: Messages) => (reason ? (reason.detail ? `${reason.text} ${t.companion.technical(reason.detail)}` : reason.text) : '');

/** Codes whose remedy is to read the chat again; the draft is kept. */
export const RELOAD_CODES = new Set(['COMPANION_SEGMENT_CHANGED', 'COMPANION_REQUEST_CONFLICT', 'COMPANION_NATIVE_ID_CHANGED', 'COMPANION_TURN_NOT_FOUND', 'COMPANION_INVALID_CURSOR']);
/** Codes whose remedy is a fresh assistant chat: the native conversation is someone else's to release. */
export const FRESH_CHAT_CODES = new Set(['COMPANION_NATIVE_BUSY', 'COMPANION_OWNERSHIP_UNAVAILABLE', 'COMPANION_OTHER_SERVER', 'COMPANION_NATIVE_HISTORY_UNAVAILABLE', 'COMPANION_INVALID_NATIVE_ID', 'COMPANION_NOT_FOUND']);
/** Codes about what was attached: remove or reselect it. */
export const CONTEXT_CODES = new Set(['COMPANION_CONTEXT_NOT_FOUND', 'COMPANION_CONTEXT_UNAVAILABLE', 'COMPANION_INVALID_CONTEXT']);
