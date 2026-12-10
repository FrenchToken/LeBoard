import { useSyncExternalStore } from 'react';

export type UiSoundKind = 'tap' | 'tick' | 'open' | 'close' | 'send' | 'pop';

const STORAGE_KEY = 'mb.uiSound';
const MIN_GAP_MS = 38;

const listeners = new Set<() => void>();
let audioCtx: AudioContext | null = null;
let noiseBuffer: AudioBuffer | null = null;
let lastPlayedAt = 0;
let installed = false;

function readStoredPreference(): boolean {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    return raw !== 'off';
  } catch {
    return true;
  }
}

let enabledCache: boolean | null = null;

export function isSoundEnabled(): boolean {
  if (enabledCache === null) enabledCache = readStoredPreference();
  return enabledCache;
}

export function setSoundEnabled(next: boolean): void {
  enabledCache = next;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, next ? 'on' : 'off');
  } catch {
    // Private browsing or unavailable storage: keep in-memory state.
  }
  for (const listener of listeners) listener();
  if (next) playSound('pop', { force: true });
}

export function subscribeSound(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useUiSound(): [boolean, (next: boolean) => void] {
  const enabled = useSyncExternalStore(subscribeSound, isSoundEnabled, () => true);
  return [enabled, setSoundEnabled];
}

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    try {
      audioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => undefined);
  }
  return audioCtx;
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.025));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    const env = Math.pow(1 - i / length, 2.6);
    data[i] = (Math.random() * 2 - 1) * env;
  }
  noiseBuffer = buffer;
  return buffer;
}

function jitter(): number {
  return 0.975 + Math.random() * 0.05;
}

function tone(
  ctx: AudioContext,
  type: OscillatorType,
  fromHz: number,
  toHz: number,
  startAt: number,
  duration: number,
  peakGain: number,
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(fromHz, startAt);
  if (toHz !== fromHz) osc.frequency.exponentialRampToValueAtTime(Math.max(40, toHz), startAt + duration);
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.linearRampToValueAtTime(peakGain, startAt + Math.min(0.004, duration * 0.25));
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + duration + 0.01);
}

function clickTransient(ctx: AudioContext, startAt: number, centerHz: number, q: number, peakGain: number, duration = 0.016): void {
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(centerHz, startAt);
  filter.Q.setValueAtTime(q, startAt);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(peakGain, startAt);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
  src.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);
  src.start(startAt);
  src.stop(startAt + duration + 0.005);
}

/** Play a subtle, tactile Web Audio micro-sound. Safe no-op when muted or audio is unavailable. */
export function playSound(kind: UiSoundKind, options?: { force?: boolean }): boolean {
  if (!options?.force && !isSoundEnabled()) return false;
  const nowMs = Date.now();
  if (!options?.force && nowMs - lastPlayedAt < MIN_GAP_MS) return false;
  const ctx = getContext();
  if (!ctx) return false;
  lastPlayedAt = nowMs;
  const t = ctx.currentTime + 0.001;
  const j = jitter();
  try {
    switch (kind) {
      case 'tap':
        clickTransient(ctx, t, 2400 * j, 2.2, 0.085, 0.014);
        tone(ctx, 'triangle', 760 * j, 310 * j, t, 0.022, 0.045);
        break;
      case 'tick':
        clickTransient(ctx, t, 3600 * j, 3.0, 0.06, 0.009);
        tone(ctx, 'sine', 1320 * j, 740 * j, t, 0.014, 0.032);
        break;
      case 'pop':
        tone(ctx, 'sine', 370 * j, 740 * j, t, 0.048, 0.062);
        tone(ctx, 'triangle', 740 * j, 1080 * j, t + 0.014, 0.036, 0.025);
        break;
      case 'open':
        tone(ctx, 'sine', 460 * j, 720 * j, t, 0.065, 0.048);
        tone(ctx, 'sine', 920 * j, 1180 * j, t + 0.015, 0.055, 0.022);
        break;
      case 'close':
        tone(ctx, 'sine', 600 * j, 380 * j, t, 0.045, 0.04);
        break;
      case 'send':
        tone(ctx, 'sine', 523.25 * j, 523.25 * j, t, 0.065, 0.055);
        tone(ctx, 'triangle', 783.99 * j, 800 * j, t + 0.048, 0.095, 0.062);
        break;
    }
    return true;
  } catch {
    return false;
  }
}

/** Decide which tactile sound fits an interactive element, or null to stay quiet. */
export function soundForElement(element: Element | null): UiSoundKind | null {
  if (!element) return null;
  const explicit = element.closest<HTMLElement>('[data-sound]');
  if (explicit) {
    const value = explicit.dataset.sound;
    if (value === 'none') return null;
    if (value === 'tap' || value === 'tick' || value === 'open' || value === 'close' || value === 'send' || value === 'pop') return value;
  }
  const disabled = element.closest(':disabled, [aria-disabled="true"]');
  if (disabled) return null;
  if (element.closest('.tile__character, .agent-character')) return 'pop';
  if (element.closest('.sidebar__search, .shell-display')) return 'open';
  if (element.closest('.team-composer__send')) return 'send';
  if (element.closest('.ltree__twist, .other-group__head, .team-segment, .system-segmented > button, [role="tab"], [role="radio"], .ltree-view-btn, .ltree-kind-pill')) return 'tick';
  if (element.closest('.nav__item, .nav__more, .btn, .ltree__row, .ltree-card, .ltree-subcard, .alibrary__title, .agent-row__open, .pinned-card, .icon-btn, .sys-chip, .ltree-crumb')) return 'tap';
  return null;
}

/** Install a single delegated click listener so Board controls respond with tactile audio. */
export function installUiSoundListeners(): () => void {
  if (installed || typeof document === 'undefined') return () => undefined;
  installed = true;
  const onClick = (event: MouseEvent) => {
    if (!isSoundEnabled()) return;
    const target = event.target instanceof Element ? event.target : null;
    const kind = soundForElement(target);
    if (!kind) return;
    // Cold AudioContext creation initializes macOS CoreAudio synchronously (~180ms).
    // Yield past the click's first frame paint so navigation and tree clicks stay instant.
    if (!audioCtx) {
      window.requestAnimationFrame(() => { window.setTimeout(() => { playSound(kind); }, 0); });
      return;
    }
    playSound(kind);
  };
  document.addEventListener('click', onClick, true);
  return () => {
    installed = false;
    document.removeEventListener('click', onClick, true);
  };
}

/** Test-only reset for cached preference. */
export function _resetSoundCacheForTest(): void {
  enabledCache = null;
  lastPlayedAt = 0;
}
