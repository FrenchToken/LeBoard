import { useSyncExternalStore } from 'react';
import type { CompanionProvider } from '../../shared/companion';
import type { ContinuationReceipt, ContinueInput } from '../../shared/continuation';
import { api, isAbort, toFailure } from '../api';
import { requestId } from '../lib/uuid';
import type { Failure } from './companion';

/*
 * Continuing a conversation into a new native one, in the mode you chose. A
 * native fork keeps provider history; a context copy starts fresh with a
 * labelled copy of recent visible messages. The server never swaps one for the
 * other, and neither does this module.
 *
 * Preparing a copy takes time. While it is prepared, or its outcome is not
 * confirmed, the same request is read again; a new request identity is created
 * only when you explicitly try again after a clear failure.
 */

export type ContinuationPhase = 'sending' | 'lost' | ContinuationReceipt['status'];

export interface ContinuationAttempt {
  sessionId: string;
  input: ContinueInput;
  phase: ContinuationPhase;
  receipt: ContinuationReceipt | null;
  failure: Failure | null;
}

export const isSettled = (phase: ContinuationPhase) => phase === 'ready' || phase === 'failed';

const failureOf = (error: unknown): Failure => {
  const known = toFailure(error);
  return { code: known.code, status: known.status, message: known.message, fromServer: known.fromServer };
};

/** One attempt per source chat; the latest stays readable until dismissed. */
class ContinuationStore {
  private attempts: Readonly<Record<string, ContinuationAttempt>> = {};
  private listeners = new Set<() => void>();
  private waiting = new Map<string, ((attempt: ContinuationAttempt) => void)[]>();

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getState = () => this.attempts;

  private put(attempt: ContinuationAttempt) {
    this.attempts = { ...this.attempts, [attempt.sessionId]: attempt };
    this.listeners.forEach(listener => listener());
    if (isSettled(attempt.phase)) {
      const resolve = this.waiting.get(attempt.input.requestId) ?? [];
      this.waiting.delete(attempt.input.requestId);
      resolve.forEach(done => done(attempt));
    }
  }

  /**
   * Starts a continuation, or returns the one already under way for this chat.
   * Resolves when it is ready or has failed. `questionId`: started from that
   * question, whose document the copy must carry even when it only exists in a
   * tool call; the server checks it belongs to this chat. It is part of the
   * request's identity: a retry sends it unchanged.
   */
  start(sessionId: string, provider: CompanionProvider, mode: ContinueInput['mode'], questionId?: string): Promise<ContinuationAttempt> {
    const current = this.attempts[sessionId];
    if (current && !isSettled(current.phase)) return this.settled(current);
    const input: ContinueInput = { requestId: requestId(), provider, mode, ...(questionId ? { questionId } : {}) };
    const attempt: ContinuationAttempt = { sessionId, input, phase: 'sending', receipt: null, failure: null };
    this.put(attempt);
    void this.send(attempt);
    return this.settled(attempt);
  }

  /** After an unanswered send: the same request, unchanged. */
  resend(sessionId: string) {
    const current = this.attempts[sessionId];
    if (!current || current.phase !== 'lost') return;
    const next = { ...current, phase: 'sending' as const, failure: null };
    this.put(next);
    void this.send(next);
  }

  dismiss(sessionId: string) {
    const current = this.attempts[sessionId];
    if (!current || !isSettled(current.phase)) return;
    const { [sessionId]: _gone, ...rest } = this.attempts;
    this.attempts = rest;
    this.listeners.forEach(listener => listener());
  }

  private settled(attempt: ContinuationAttempt): Promise<ContinuationAttempt> {
    return new Promise(resolve => {
      const list = this.waiting.get(attempt.input.requestId) ?? [];
      this.waiting.set(attempt.input.requestId, [...list, resolve]);
    });
  }

  private async send(attempt: ContinuationAttempt) {
    try {
      const receipt = await api.continueNative(attempt.sessionId, attempt.input);
      this.receive(attempt, receipt);
    } catch (error) {
      if (isAbort(error)) return;
      const failure = failureOf(error);
      const unknown = failure.status === 0 || failure.status >= 500;
      // No answer: it may have started. Read the same request; never send a new one.
      this.put({ ...attempt, phase: unknown ? 'lost' : 'failed', failure });
      if (unknown) this.watch(attempt, 0);
    }
  }

  private receive(attempt: ContinuationAttempt, receipt: ContinuationReceipt) {
    const next: ContinuationAttempt = { ...attempt, phase: receipt.status, receipt, failure: null };
    this.put(next);
    if (!isSettled(receipt.status)) this.watch(next, 0);
  }

  private watch(attempt: ContinuationAttempt, round: number) {
    const delay = Math.min(1500 + round * 500, 6000);
    window.setTimeout(async () => {
      const current = this.attempts[attempt.sessionId];
      if (!current || current.input.requestId !== attempt.input.requestId || isSettled(current.phase)) return;
      try {
        const receipt = await api.continuation(attempt.input.requestId);
        this.receive(current, receipt);
      } catch (error) {
        const failure = failureOf(error);
        // Unknown to the server after a lost send: it never arrived; the same request may be sent again.
        if (current.phase === 'lost' && failure.status === 404) { this.put({ ...current, failure }); return; }
        this.watch(current, round + 1);
      }
    }, delay);
  }
}

export const continuationStore = new ContinuationStore();

export function useContinuation(sessionId: string): ContinuationAttempt | undefined {
  return useSyncExternalStore(continuationStore.subscribe, () => continuationStore.getState()[sessionId]);
}
