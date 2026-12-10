import type { DeliveryIncident } from '../../shared/attention';
import type { LearningSnapshot, TodayAction, TodayActionReceipt, TrialSlot, TrialSnapshot } from '../../shared/personal';
import { api } from '../api';
import { fetchAttentionRequests } from './attention';
import { useResource, useVisibleInterval } from './hooks';
import { isClosedStatus, parisDay } from './personal';

/*
 * Pure readings of today's plan. Nothing is inferred: a slot is an attempt
 * only when the server reports a recorded check result, and a past slot
 * without one reads "no attempt recorded", never "skipped".
 */

/** The next calendar day of a `YYYY-MM-DD` date. */
export function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** Today's slot, else the soonest slot still ahead; null once the trial is over. */
export function slotToShow(trial: TrialSnapshot | null | undefined, today: string | null): TrialSlot | null {
  if (!trial || !today) return null;
  const ahead = trial.slots.filter(slot => slot.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  return ahead[0] ?? null;
}

/** Slots from today on that have no recorded result yet. */
export function slotsLeft(trial: TrialSnapshot, today: string): number {
  return trial.slots.filter(slot => slot.date >= today && !slot.result).length;
}

export type SlotTone = 'ok' | 'warn' | 'active' | 'ready' | 'muted';

/** The one state line of a slot, with its tone. The server's state decides; times come from its records. */
export function slotStatus(slot: TrialSlot): { key: 'passed' | 'failed' | 'started' | 'postponed' | 'declined' | 'noAttempt' | 'toPrepare' | 'prepared' | 'unknown'; at: string | null; to: string | null; tone: SlotTone } {
  switch (slot.state) {
    // A result counts only while it is the latest record: a later start or postponement wins.
    case 'result-recorded':
      return slot.result
        ? { key: slot.result.exit === 0 ? 'passed' : 'failed', at: slot.result.at, to: null, tone: slot.result.exit === 0 ? 'ok' : 'warn' }
        : { key: 'unknown', at: null, to: null, tone: 'muted' };
    case 'started': return { key: 'started', at: slot.declared?.at ?? null, to: null, tone: 'active' };
    case 'postponed': return { key: 'postponed', at: slot.declared?.at ?? null, to: slot.declared?.to ?? null, tone: 'muted' };
    case 'declined': return { key: 'declined', at: slot.declared?.at ?? null, to: null, tone: 'muted' };
    case 'no-attempt-recorded': return { key: 'noAttempt', at: null, to: null, tone: 'muted' };
    case 'to-prepare': return { key: 'toPrepare', at: null, to: null, tone: 'warn' };
    case 'prepared': return { key: 'prepared', at: null, to: null, tone: 'ready' };
    // Unreadable trial records: say so, never a guessed state or result.
    default: return { key: 'unknown', at: null, to: null, tone: 'muted' };
  }
}

/** The Coach's own open request: from its journal folder only, never another session's checkpoint. */
export function coachRequest(snapshot: Pick<LearningSnapshot, 'checkpoints' | 'sources'>): LearningSnapshot['checkpoints'][number] | null {
  const coach = new Set(snapshot.sources.filter(source => /\/sessions\/coach\/[^/]+\.md$/.test(source.path)).map(source => source.id));
  return snapshot.checkpoints.find(checkpoint => coach.has(checkpoint.sourceId) && !isClosedStatus(checkpoint.status)) ?? null;
}

/** A declared session without its provider prefix, shortened. It is never a verified attribution. */
export const shortSession = (declared: string) => declared.replace(/^(claude|codex|gemini):/, '').slice(0, 8);

/** A home-relative path, as he types it in a terminal. */
export const homePath = (path: string) => path.replace(/^\/Users\/[^/]+\//, '~/');

/** Open dated actions: soonest deadline first, then the plan date. */
export function openActions(actions: TodayAction[] | undefined): TodayAction[] {
  const due = (action: TodayAction) => (action.due ? Date.parse(action.due) : Infinity);
  return (actions ?? []).filter(action => action.state === 'open')
    .sort((a, b) => due(a) - due(b) || a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
}

/** Dated actions marked done in their source: latest plan date first. Dropped ones stay hidden. */
export function doneActions(actions: TodayAction[] | undefined): TodayAction[] {
  return (actions ?? []).filter(action => action.state === 'done')
    .sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
}

/**
 * The snapshot's actions with the server's saved receipts applied, until a read
 * newer than the receipt replaces them. A receipt is a confirmed write, never a guess.
 */
export function withReceipts(actions: TodayAction[] | undefined, receipts: Record<string, TodayActionReceipt>): TodayAction[] {
  return (actions ?? []).map(action => {
    const receipt = receipts[action.id];
    return receipt ? { ...action, state: receipt.state, revision: receipt.revision } : action;
  });
}

/** The Paris day of a timestamp, relative to today: today, tomorrow, or another day. */
export function dayOf(iso: string, today: string | null): 'today' | 'tomorrow' | 'other' {
  const day = parisDay(iso);
  if (!day || !today) return 'other';
  return day === today ? 'today' : day === nextDay(today) ? 'tomorrow' : 'other';
}

const INCIDENTS_MS = 30_000;

/** Questions the board refused or could not verify. Read-only; they are never answerable. */
export function useDeliveryIncidents(): DeliveryIncident[] {
  const resource = useResource('today:incidents', () => fetchAttentionRequests().then(snapshot => snapshot.incidents ?? []));
  useVisibleInterval(resource.refresh, INCIDENTS_MS);
  return resource.data ?? [];
}
