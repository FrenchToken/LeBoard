import type { SessionState } from '../shared/contracts';

export interface SessionObservation {
  sessionId: string;
  connectionAvailable: boolean;
  reportedState: SessionState | null;
  stateObservedAt: string | null;
  provenance: 'verified-live' | 'stored-snapshot' | 'local-history';
}

/** The conservative release default stays in place until the evidence rule is qualified. */
export function resolveObservedState(_observation: SessionObservation): SessionState {
  // TODO(owner): implement the rule for current evidence versus a stored observation,
  // then write the reconnect/late-observation regression in the real adapter tests.
  // Keep this default until the contribution and its evidence are reviewed together.
  return 'unknown';
}
