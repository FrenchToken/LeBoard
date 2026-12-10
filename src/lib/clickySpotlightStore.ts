import { useSyncExternalStore } from 'react';
import type { GuideConnectionState } from '@leclicky/web';
import type { ClickyVoiceModel } from '../../shared/leclicky';
import { clearClickyDrawings, getLeClickyGuide } from './leclickyBridge';

export interface ClickyChatActionChip {
  id: string;
  tool: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'error' | 'client';
  kind?: 'server' | 'client';
  args?: Record<string, unknown>;
  summary?: string;
  route?: string;
  url?: string;
  durationMs?: number;
  error?: string;
}

export interface ClickyChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  via: 'text' | 'voice' | 'caption';
  at: string;
  provider?: string;
  model?: string;
  ttftMs?: number | null;
  totalMs?: number;
  sources?: Array<{ label: string; href: string }>;
  actionNote?: string;
  streaming?: boolean;
  statusLabel?: string;
  failed?: boolean;
  retryPrompt?: string;
  actions?: ClickyChatActionChip[];
}

export interface ClickySpotlightSnapshot {
  /** Whether the sleek bottom-center Spotlight pill is visible (false at rest = zero chrome). */
  open: boolean;
  voiceState: GuideConnectionState;
  voiceModel: ClickyVoiceModel;
  caption: string;
  captionTone: 'normal' | 'error';
  micLevel: number;
  /** Unified persisted transcript shared by the Hey Clicky chat and the voice Spotlight. */
  messages: ClickyChatMessage[];
}

export const CLICKY_CHAT_STORAGE_KEY = 'master-board:clicky:chat:v1';
export const CLICKY_VOICE_MODEL_STORAGE_KEY = 'master-board:clicky:voice-model:v1';
export const MAX_CLICKY_MESSAGES = 60;
const MAX_PERSISTED_CHARS_PER_MSG = 12_000;
const MAX_PERSISTED_ARGS_CHARS = 600;

let msgSeq = 0;

function getStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Storage disabled or blocked
  }
  return null;
}

function isVoiceModel(value: unknown): value is ClickyVoiceModel {
  return value === 'gpt-realtime-2.1' || value === 'gpt-realtime-2.1-mini';
}

function readStoredVoiceModel(): ClickyVoiceModel {
  const storage = getStorage();
  if (!storage) return 'gpt-realtime-2.1';
  try {
    const raw = storage.getItem(CLICKY_VOICE_MODEL_STORAGE_KEY);
    return isVoiceModel(raw) ? raw : 'gpt-realtime-2.1';
  } catch {
    return 'gpt-realtime-2.1';
  }
}

function writeStoredVoiceModel(model: ClickyVoiceModel): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(CLICKY_VOICE_MODEL_STORAGE_KEY, model);
  } catch {
    // Ignore quota errors
  }
}

function sanitizeArgsForStorage(args?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!args || typeof args !== 'object') return undefined;
  try {
    const serialized = JSON.stringify(args);
    if (serialized.length <= MAX_PERSISTED_ARGS_CHARS) return args;
    return { _preview: `${serialized.slice(0, MAX_PERSISTED_ARGS_CHARS)}…` };
  } catch {
    return undefined;
  }
}

function sanitizeActionForStorage(act: ClickyChatActionChip): ClickyChatActionChip {
  const route = act.route || act.url;
  return {
    id: act.id,
    tool: act.tool,
    label: act.label.slice(0, 140),
    status: act.status === 'running' || act.status === 'pending' ? 'done' : act.status,
    ...(act.kind ? { kind: act.kind } : {}),
    ...(act.args ? { args: sanitizeArgsForStorage(act.args) } : {}),
    ...(act.summary ? { summary: act.summary.slice(0, 280) } : {}),
    ...(route ? { route, url: route } : {}),
    ...(typeof act.durationMs === 'number' ? { durationMs: act.durationMs } : {}),
    ...(act.error ? { error: act.error.slice(0, 220) } : {}),
  };
}

function sanitizeMessageForStorage(msg: ClickyChatMessage): ClickyChatMessage | null {
  if (msg.streaming && !msg.text.trim() && !(msg.actions && msg.actions.length > 0)) return null;
  const actions = msg.actions?.length ? msg.actions.slice(0, 12).map(sanitizeActionForStorage) : undefined;
  return {
    id: msg.id,
    role: msg.role,
    text: msg.text.slice(0, MAX_PERSISTED_CHARS_PER_MSG),
    via: msg.via,
    at: msg.at,
    ...(msg.provider ? { provider: msg.provider } : {}),
    ...(msg.model ? { model: msg.model } : {}),
    ...(typeof msg.ttftMs === 'number' ? { ttftMs: msg.ttftMs } : {}),
    ...(typeof msg.totalMs === 'number' ? { totalMs: msg.totalMs } : {}),
    ...(msg.sources?.length ? { sources: msg.sources.slice(0, 8) } : {}),
    ...(msg.actionNote ? { actionNote: msg.actionNote.slice(0, 200) } : {}),
    ...(msg.failed ? { failed: true } : {}),
    ...(msg.retryPrompt ? { retryPrompt: msg.retryPrompt.slice(0, 2000) } : {}),
    ...(actions ? { actions } : {}),
  };
}

function readStoredMessages(): ClickyChatMessage[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(CLICKY_CHAT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: ClickyChatMessage[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<ClickyChatMessage>;
      if ((rec.role !== 'user' && rec.role !== 'assistant') || typeof rec.id !== 'string' || typeof rec.text !== 'string') {
        continue;
      }
      out.push({
        id: rec.id,
        role: rec.role,
        text: rec.text,
        via: rec.via === 'voice' || rec.via === 'caption' ? rec.via : 'text',
        at: typeof rec.at === 'string' ? rec.at : new Date().toISOString(),
        ...(typeof rec.provider === 'string' ? { provider: rec.provider } : {}),
        ...(typeof rec.model === 'string' ? { model: rec.model } : {}),
        ...(typeof rec.ttftMs === 'number' ? { ttftMs: rec.ttftMs } : {}),
        ...(typeof rec.totalMs === 'number' ? { totalMs: rec.totalMs } : {}),
        ...(Array.isArray(rec.sources) ? { sources: rec.sources } : {}),
        ...(typeof rec.actionNote === 'string' ? { actionNote: rec.actionNote } : {}),
        ...(rec.failed ? { failed: true } : {}),
        ...(typeof rec.retryPrompt === 'string' ? { retryPrompt: rec.retryPrompt } : {}),
        ...(Array.isArray(rec.actions) ? { actions: rec.actions } : {}),
      });
    }
    return out.slice(-MAX_CLICKY_MESSAGES);
  } catch {
    return [];
  }
}

function writeStoredMessages(messages: ClickyChatMessage[]): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const clean = messages
      .slice(-MAX_CLICKY_MESSAGES)
      .map(sanitizeMessageForStorage)
      .filter((m): m is ClickyChatMessage => m !== null);
    if (clean.length === 0) {
      storage.removeItem(CLICKY_CHAT_STORAGE_KEY);
    } else {
      storage.setItem(CLICKY_CHAT_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // Fallback: keep only last 20 messages if localStorage quota is tight
    try {
      const compact = messages
        .slice(-20)
        .map(sanitizeMessageForStorage)
        .filter((m): m is ClickyChatMessage => m !== null);
      storage.setItem(CLICKY_CHAT_STORAGE_KEY, JSON.stringify(compact));
    } catch {
      // Ignore storage failure
    }
  }
}

let state: ClickySpotlightSnapshot = {
  open: false,
  voiceState: 'disconnected',
  voiceModel: readStoredVoiceModel(),
  caption: '',
  captionTone: 'normal',
  micLevel: 0,
  messages: readStoredMessages(),
};

let captionTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

function patch(next: Partial<ClickySpotlightSnapshot>, persistMessages = false): void {
  state = { ...state, ...next };
  if (persistMessages) {
    writeStoredMessages(state.messages);
  }
  emit();
}

export const clickySpotlightStore = {
  getSnapshot(): ClickySpotlightSnapshot {
    return state;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  reloadFromStorage(): void {
    patch({
      messages: readStoredMessages(),
      voiceModel: readStoredVoiceModel(),
    });
  },
  getVoiceModel(): ClickyVoiceModel {
    return state.voiceModel;
  },
  setVoiceModel(voiceModel: ClickyVoiceModel): void {
    if (!isVoiceModel(voiceModel) || state.voiceModel === voiceModel) return;
    writeStoredVoiceModel(voiceModel);
    patch({ voiceModel });
  },
  setVoiceState(voiceState: GuideConnectionState): void {
    const live = voiceState !== 'disconnected' && voiceState !== 'error';
    patch({
      voiceState,
      ...(live ? { open: true } : {}),
      ...(voiceState === 'disconnected' ? { micLevel: 0 } : {}),
    });
  },
  setMicLevel(micLevel: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(micLevel) ? micLevel : 0));
    if (Math.abs(clamped - state.micLevel) < 0.04) return;
    patch({ micLevel: clamped });
  },
  setCaption(text: string, tone: 'normal' | 'error' = 'normal', durationMs = 4200): void {
    if (captionTimer) {
      clearTimeout(captionTimer);
      captionTimer = null;
    }
    patch({ caption: text, captionTone: tone });
    if (text && durationMs > 0) {
      captionTimer = setTimeout(() => {
        captionTimer = null;
        if (state.caption === text) patch({ caption: '' });
      }, durationMs);
    }
  },
  pushMessage(input: Omit<ClickyChatMessage, 'id' | 'at'> & { id?: string; at?: string }): ClickyChatMessage {
    const clean = input.streaming ? input.text : input.text.trim();
    const nowIso = input.at ?? new Date().toISOString();
    const last = state.messages.at(-1);
    // Avoid duplicating back-to-back identical voice/caption updates within 3 seconds.
    if (!input.streaming && last && last.role === input.role && last.text === clean && Date.parse(nowIso) - Date.parse(last.at) < 3000) {
      return last;
    }
    // If the latest message is an empty voice tool-only assistant placeholder (<15s old) and now a voice assistant caption arrives, enrich it in place so tools + spoken reply live in one turn.
    if (
      !input.streaming &&
      input.role === 'assistant' &&
      input.via === 'voice' &&
      last &&
      last.role === 'assistant' &&
      last.via === 'voice' &&
      !last.text.trim() &&
      (last.actions?.length ?? 0) > 0 &&
      Date.parse(nowIso) - Date.parse(last.at) < 15_000
    ) {
      const merged: ClickyChatMessage = {
        ...last,
        text: clean,
        at: nowIso,
      };
      const next = [...state.messages.slice(0, -1), merged];
      patch({ messages: next }, true);
      return merged;
    }
    msgSeq += 1;
    const entry: ClickyChatMessage = {
      id: input.id ?? `clicky-msg-${Date.now()}-${msgSeq}`,
      role: input.role,
      text: clean,
      via: input.via,
      at: nowIso,
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(typeof input.ttftMs === 'number' ? { ttftMs: input.ttftMs } : {}),
      ...(typeof input.totalMs === 'number' ? { totalMs: input.totalMs } : {}),
      ...(input.sources?.length ? { sources: input.sources } : {}),
      ...(input.actionNote ? { actionNote: input.actionNote } : {}),
      ...(input.streaming ? { streaming: true } : {}),
      ...(input.statusLabel ? { statusLabel: input.statusLabel } : {}),
      ...(input.failed ? { failed: true } : {}),
      ...(input.retryPrompt ? { retryPrompt: input.retryPrompt } : {}),
      ...(input.actions?.length ? { actions: input.actions } : {}),
    };
    const next = [...state.messages, entry];
    const bounded = next.length > MAX_CLICKY_MESSAGES ? next.slice(-MAX_CLICKY_MESSAGES) : next;
    patch({ messages: bounded }, !input.streaming);
    return entry;
  },
  updateMessage(id: string, updater: (msg: ClickyChatMessage) => ClickyChatMessage): void {
    let changed = false;
    let shouldPersist = false;
    const next = state.messages.map((msg) => {
      if (msg.id !== id) return msg;
      changed = true;
      const updated = updater(msg);
      if (!updated.streaming) shouldPersist = true;
      return updated;
    });
    if (changed) patch({ messages: next }, shouldPersist);
  },
  /** Mirrors a live voice tool execution into the unified chat transcript (creating or updating the active voice turn). */
  recordVoiceTool(chip: ClickyChatActionChip): string {
    const nowIso = new Date().toISOString();
    const last = state.messages.at(-1);
    const canAttachToLast =
      last &&
      last.role === 'assistant' &&
      last.via === 'voice' &&
      (Date.now() - Date.parse(last.at) < 15_000 || (last.actions ?? []).some((a) => a.id === chip.id));

    if (canAttachToLast && last) {
      this.updateMessage(last.id, (msg) => {
        const prev = msg.actions ?? [];
        const idx = prev.findIndex((a) => a.id === chip.id);
        const nextActions = idx === -1 ? [...prev, chip] : prev.map((a, i) => (i === idx ? { ...a, ...chip } : a));
        return { ...msg, actions: nextActions };
      });
      return last.id;
    }

    const created = this.pushMessage({
      role: 'assistant',
      text: '',
      via: 'voice',
      at: nowIso,
      actions: [chip],
    });
    return created.id;
  },
  clearMessages(): void {
    patch({ messages: [] }, true);
  },
  summon(opts?: { startVoice?: boolean }): void {
    patch({ open: true });
    if (opts?.startVoice) {
      getLeClickyGuide()?.startVoice();
    }
  },
  /** Global `⌥Space` action: summons Spotlight & starts live voice, interrupts if speaking, or dismisses if already listening/idle. */
  toggleVoiceShortcut(): void {
    const guide = getLeClickyGuide();
    if (!guide) {
      patch({ open: !state.open });
      return;
    }
    const st = guide.getState();
    if (!state.open && (st === 'disconnected' || st === 'error')) {
      patch({ open: true });
      guide.startVoice();
      return;
    }
    if (st === 'disconnected' || st === 'error') {
      guide.startVoice();
      return;
    }
    if (st === 'speaking' || st === 'thinking') {
      guide.guide.interrupt();
      this.setCaption('Interrompu — je t’écoute.', 'normal', 2200);
      return;
    }
    // Already listening/idle/connecting -> cleanly disconnect and return to zero chrome
    this.dismiss();
  },
  dismiss(): void {
    const guide = getLeClickyGuide();
    if (guide && guide.getState() !== 'disconnected') {
      guide.stopVoice();
    }
    clearClickyDrawings();
    if (captionTimer) {
      clearTimeout(captionTimer);
      captionTimer = null;
    }
    patch({ open: false, caption: '', micLevel: 0 });
  },
};

export function useClickySpotlight(): ClickySpotlightSnapshot {
  return useSyncExternalStore(
    clickySpotlightStore.subscribe,
    clickySpotlightStore.getSnapshot,
    clickySpotlightStore.getSnapshot,
  );
}
