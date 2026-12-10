import type { ApiFailure } from '../api';
import { failureText, type Messages } from '../i18n';
import { systemText } from '../i18n/system';

/*
 * The limits a terminal view's input and resize requests must respect, as the
 * server checks them, and the server's reason codes in words. Kept apart from
 * xterm so they can be tested alone.
 */

/**
 * A server reason as a dictionary key: `TERMINAL_NOT_SHARED` → `not-shared`;
 * other families keep their prefix: `NATIVE_ID_MISSING` → `native-id-missing`,
 * `REQUEST_CONFLICT` → `request-conflict`.
 */
export function reasonKey(reason: string): string {
  const code = reason.trim();
  return (/^TERMINAL_/i.test(code) ? code.slice('TERMINAL_'.length) : code).toLowerCase().replace(/_/g, '-');
}

const isCode = (reason: string) => /^[A-Z][A-Z0-9_]+$/.test(reason.trim());

/**
 * Words for a reason. A known code reads as its explanation; an unknown code
 * reads as a plain sentence with the code after it; any other text is the
 * server's own sentence.
 */
export function terminalReason(reason: string | null, t: Messages, app?: string): string | null {
  if (!reason) return null;
  const table = t.terminal.reasons;
  const key = reasonKey(reason);
  if (key === 'desktop-owned' && app) return t.terminal.desktopOwnedBy(app);
  if (Object.hasOwn(table, key)) return table[key];
  return isCode(reason) ? t.terminal.unknownReason(reason.trim()) : systemText(reason, t.locale);
}

/** A failed request: its code's explanation when known, otherwise the usual failure text. */
export function terminalFailure(failure: ApiFailure, t: Messages): string {
  return Object.hasOwn(t.terminal.reasons, reasonKey(failure.code)) ? t.terminal.reasons[reasonKey(failure.code)] : failureText(failure, t);
}

/** Keystrokes per batch, in UTF-16 units. The server accepts up to 8192; smaller batches keep a paste responsive. */
export const MAX_BATCH = 4096;
export const COLS = { min: 20, max: 400 } as const;
export const ROWS = { min: 6, max: 160 } as const;

/** The first batch of `text`: at most `max` units, never ending between the two halves of a surrogate pair. */
export function batchOf(text: string, max = MAX_BATCH): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** A proposed size within the server's resize bounds, in whole cells; null when nothing usable was measured. */
export function clampSize(cols: number, rows: number): { cols: number; rows: number } | null {
  if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) return null;
  return {
    cols: Math.min(COLS.max, Math.max(COLS.min, Math.floor(cols))),
    rows: Math.min(ROWS.max, Math.max(ROWS.min, Math.floor(rows))),
  };
}
