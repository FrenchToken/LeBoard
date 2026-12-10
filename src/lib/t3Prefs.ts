import { useEffect, useSyncExternalStore } from 'react';
import { api, isAbort } from '../api';
import { isObserver } from './uiTelemetry';
import type { T3ThreadPref, T3ThreadPrefPatch } from '../../shared/t3-chat';

const observerSafe = () => {
  try {
    return isObserver();
  } catch {
    return false;
  }
};

export function applyOptimisticT3Pref(
  prev: Record<string, T3ThreadPref>,
  patch: T3ThreadPrefPatch,
): Record<string, T3ThreadPref> {
  const existing = prev[patch.threadId];
  const now = new Date().toISOString();
  let pinned = patch.pinned ?? existing?.pinned ?? false;
  let projectMode = patch.projectMode ?? existing?.projectMode ?? false;
  let pinnedAt = existing?.pinnedAt ?? null;
  if (patch.projectMode === true) {
    projectMode = true;
    pinned = true;
    pinnedAt = pinnedAt ?? now;
  } else if (patch.pinned === false) {
    pinned = false;
    projectMode = false;
    pinnedAt = null;
  } else if (patch.pinned === true) {
    pinned = true;
    pinnedAt = pinnedAt ?? now;
  } else if (!pinned) {
    pinnedAt = null;
  }
  const next: T3ThreadPref = {
    threadId: patch.threadId,
    pinned,
    pinnedAt,
    projectMode,
    customTitle:
      patch.customTitle !== undefined
        ? patch.customTitle?.trim() || null
        : (existing?.customTitle ?? null),
    archived: patch.archived ?? existing?.archived ?? false,
    parentOverride:
      patch.parentOverride !== undefined
        ? patch.parentOverride?.trim() || null
        : (existing?.parentOverride ?? null),
    updatedAt: now,
  };
  return { ...prev, [patch.threadId]: next };
}

let prefsState: Record<string, T3ThreadPref> = {};
let loaded = false;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of [...listeners]) listener();
}

function setPrefs(next: Record<string, T3ThreadPref>) {
  prefsState = next;
  emit();
}

export function getT3PrefsSnapshot(): Record<string, T3ThreadPref> {
  return prefsState;
}

export function refreshT3Prefs(): Promise<void> {
  if (inflight) return inflight;
  inflight = api
    .t3Prefs()
    .then(
      res => {
        loaded = true;
        setPrefs(res.prefs ?? {});
      },
      error => {
        if (!isAbort(error)) {
          // Keep last known preferences on transient failure.
        }
      },
    )
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function applyLocalT3Pref(patch: T3ThreadPrefPatch): void {
  setPrefs(applyOptimisticT3Pref(prefsState, patch));
}

export async function patchT3Pref(patch: T3ThreadPrefPatch): Promise<void> {
  if (observerSafe()) return;
  setPrefs(applyOptimisticT3Pref(prefsState, patch));
  try {
    const res = await api.t3PatchPref(patch);
    loaded = true;
    setPrefs(res.prefs ?? {});
  } catch {
    await refreshT3Prefs();
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Shared reactive T3 thread preferences (pins, project mode, custom titles) synced between main Agents and the side channel. */
export function useT3Prefs(): Record<string, T3ThreadPref> {
  const prefs = useSyncExternalStore(subscribe, () => prefsState, () => prefsState);
  useEffect(() => {
    if (!loaded) void refreshT3Prefs();
  }, []);
  return prefs;
}
