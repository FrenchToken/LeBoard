import { useEffect, useRef } from 'react';
import type { CoordinationSnapshot } from '../../shared/coordination';
import { api } from '../api';
import { isLive } from '../lib/coordination';
import { useResource, useVisibleInterval, type Resource } from '../lib/hooks';

/*
 * Reads of the assistant's team. Polled only while something can change on
 * its own (an assistant turn that may delegate, a worker run, a message not
 * answered yet) and only while a reader is mounted: unmounting aborts the read
 * and stops the timer. A quiet chat is read again when one of its turns ends.
 */

const LIVE_MS = 5_000;
const OVERVIEW_MS = 10_000;

/**
 * One chat's team. `settled` changes whenever a turn of that chat starts or
 * ends: the receipts of a finished turn are then read once more.
 */
export function useCoordination(conversationId: string | null, { enabled, assistantBusy, settled }: { enabled: boolean; assistantBusy: boolean; settled: string }): Resource<CoordinationSnapshot> {
  const resource = useResource(enabled && conversationId ? `coordination:${conversationId}` : null, (_key, signal) => api.coordination(conversationId!, signal));
  const { refresh } = resource;
  const last = useRef(settled);
  useEffect(() => {
    if (last.current === settled) return;
    last.current = settled;
    refresh();
  }, [settled, refresh]);
  useVisibleInterval(refresh, LIVE_MS, enabled && conversationId !== null && (assistantBusy || isLive(resource.data)));
  return resource;
}

/** Every chat's team, for names and statuses outside the assistant. Polled only while a worker can still change. */
export function useCoordinationOverview(enabled = true): Resource<{ conversations: CoordinationSnapshot[] }> {
  const resource = useResource(enabled ? 'coordination' : null, (_key, signal) => api.coordinationAll(signal));
  useVisibleInterval(resource.refresh, OVERVIEW_MS, enabled && (resource.data?.conversations.some(isLive) ?? false));
  return resource;
}
