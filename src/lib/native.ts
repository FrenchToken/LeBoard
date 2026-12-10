import { useSyncExternalStore } from 'react';
import type { AgentSession } from '../../shared/contracts';
import type { NativeActionReceipt, NativeSessionActions } from '../../shared/native-actions';
import type { Messages } from '../i18n/en';
import { systemText } from '../i18n/system';
import { api, isAbort, toFailure, type ApiFailure } from '../api';
import { requestId } from './uuid';

/*
 * Opening or forking the exact native conversation. The server owns every
 * decision (ownership, terminal, launch); the board only asks, with one
 * request identity per attempt, and says plainly what it does not know.
 */

export type NativeAction = 'open' | 'fork';

/** `lost`: no answer at all; `uncertain`: the server could not confirm. Both retry with the same identity. */
export type NativePhase = 'sending' | 'answered' | 'uncertain' | 'lost' | 'refused';

export interface NativeAttempt {
  key: string; sessionId: string; action: NativeAction; requestId: string;
  phase: NativePhase; receipt: NativeActionReceipt | null; failure: ApiFailure | null;
}

/** Without the server's word, nothing is offered: no permission is made up here. */
export const MISSING_ACTIONS = 'NATIVE_ACTIONS_MISSING';
const UNREPORTED: NativeSessionActions = {
  open: { kind: 'unavailable', enabled: false, reason: MISSING_ACTIONS },
  fork: { enabled: false, reason: MISSING_ACTIONS },
};
export const nativeActionsOf = (session: AgentSession): NativeSessionActions => session.nativeActions ?? UNREPORTED;

/** Codes whose outcome is still open: a retry must carry the same request. */
const SAME_IDENTITY = new Set(['NATIVE_LAUNCH_UNCERTAIN', 'NATIVE_ACTION_PENDING']);

/*
 * Attempts live outside the cards: a card can move between sections (or
 * unmount) after a refresh, and its retry must still reuse the same identity.
 */
const attempts = new Map<string, NativeAttempt>();
const listeners = new Set<() => void>();

function put(attempt: NativeAttempt) {
  attempts.set(attempt.key, attempt);
  listeners.forEach(listener => listener());
}

export function clearNativeAttempt(key: string) {
  if (attempts.get(key)?.phase === 'sending') return;
  if (attempts.delete(key)) listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useNativeAttempt(sessionId: string, action: NativeAction): NativeAttempt | undefined {
  const key = `${action}:${sessionId}`;
  return useSyncExternalStore(subscribe, () => attempts.get(key));
}

export async function runNativeAction(sessionId: string, action: NativeAction): Promise<NativeAttempt> {
  const key = `${action}:${sessionId}`;
  const previous = attempts.get(key);
  if (previous?.phase === 'sending') return previous;
  // Same identity while the previous outcome is unknown; a fresh one after a clear answer.
  const id = previous && (previous.phase === 'uncertain' || previous.phase === 'lost') ? previous.requestId : requestId();
  const base = { key, sessionId, action, requestId: id };
  put({ ...base, phase: 'sending', receipt: null, failure: null });
  let next: NativeAttempt;
  try {
    const receipt = await (action === 'open' ? api.openNative(sessionId, id) : api.forkNative(sessionId, id));
    const open = receipt.outcome === 'uncertain' || SAME_IDENTITY.has(receipt.code);
    next = { ...base, phase: open ? 'uncertain' : receipt.outcome === 'refused' ? 'refused' : 'answered', receipt, failure: null };
  } catch (error) {
    const failure = toFailure(error);
    const unknown = isAbort(error) || failure.status === 0 || failure.status >= 500;
    next = { ...base, phase: SAME_IDENTITY.has(failure.code) ? 'uncertain' : unknown ? 'lost' : 'refused', receipt: null, failure };
  }
  put(next);
  return next;
}

/** A known code in the interface language; an unknown code stays readable and visible as such. */
export function nativeReason(code: string | null | undefined, t: Messages): string | null {
  if (!code) return null;
  const known = t.native.codes[code];
  if (known) return known;
  if (/^[A-Z][A-Z0-9_]+$/.test(code)) return t.native.unknownCode(code);
  return systemText(code, t.locale);
}

/**
 * A native conversation named by its provider and bare native ID (as a document's author or a
 * reviewer is recorded): the board session holding it, by its exact board ID (`provider:id`),
 * then by native ID or alias for that provider only. `boardId` is the exact ID to link to either way.
 */
export function resolveNative(sessions: Map<string, AgentSession>, all: AgentSession[], provider: 'claude' | 'codex' | 'gemini', nativeId: string): { session: AgentSession | null; boardId: string } {
  const boardId = nativeId.startsWith(`${provider}:`) ? nativeId : `${provider}:${nativeId}`;
  const direct = sessions.get(boardId);
  if (direct) return { session: direct, boardId: direct.id };
  const bare = boardId.slice(provider.length + 1);
  const found = all.find(session => session.provider === provider
    && (session.nativeId === bare || session.identity?.nativeId === bare || (session.identity?.aliases ?? []).some(alias => alias === bare || alias === boardId))) ?? null;
  return { session: found, boardId: found?.id ?? boardId };
}

/** The board session that holds a native ID, when the workspace still knows it. */
export function sessionByNativeId(sessions: AgentSession[], nativeId: string): AgentSession | null {
  return sessions.find(session => session.nativeId === nativeId || (session.identity?.aliases ?? []).includes(nativeId)) ?? null;
}
