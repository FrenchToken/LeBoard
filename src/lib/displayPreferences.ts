import { DISPLAY_KEYS, DisplaySnapshotSchema, DisplayValuesSchema, isDisplayKey, type DisplayValues } from '../../shared/display-preferences';
import { registerPendingWrites } from './pendingWrites';
import { isObserver } from './uiTelemetry';

interface StorageCache { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
type Read = () => Promise<unknown>;
type Write = (values: DisplayValues, initialize: boolean) => Promise<unknown>;

/** The server owns saved choices. This cache also works when the browser blocks localStorage. */
export function createDisplayPreferences(storage: () => StorageCache, read: Read, write: Write, observer: () => boolean) {
  const memory = new Map<string, string | null>();
  let pending: DisplayValues = {}, ready = false;
  let loading: Promise<void> | null = null, saving: Promise<boolean> | null = null;
  const localRead = (key: string): string | null => {
    if (memory.has(key)) return memory.get(key) ?? null;
    try { return storage().getItem(key); } catch { return null; }
  };
  const cache = (key: string, value: string | null) => {
    memory.set(key, value);
    if (observer()) return;
    try { if (value === null) storage().removeItem(key); else storage().setItem(key, value); } catch { /* Memory remains available. */ }
  };
  const hydrate = (): Promise<void> => loading ??= (async () => {
    // Capture the old browser choices before any server result replaces them.
    const legacy: DisplayValues = {};
    for (const key of DISPLAY_KEYS) {
      const value = localRead(key);
      if (value !== null && DisplayValuesSchema.safeParse({ [key]: value }).success) Object.assign(legacy, { [key]: value });
    }
    let snapshot = DisplaySnapshotSchema.parse(await read());
    if (snapshot.values === null && !observer()) snapshot = DisplaySnapshotSchema.parse(await write(legacy, true));
    if (snapshot.values !== null) {
      for (const key of DISPLAY_KEYS) cache(key, Object.hasOwn(pending, key) ? pending[key] ?? null : snapshot.values[key] ?? null);
    }
    ready = true;
  })().finally(() => { loading = null; });
  const flush = (): Promise<boolean> => saving ??= (async () => {
    try {
      if (observer()) { pending = {}; return true; }
      if (!Object.keys(pending).length) return true;
      if (!ready) await hydrate();
      while (Object.keys(pending).length) {
        const batch = { ...pending };
        DisplaySnapshotSchema.parse(await write(batch, false));
        for (const key of DISPLAY_KEYS) if (pending[key] === batch[key]) delete pending[key];
      }
      return true;
    } catch { return false; /* Keep failed writes pending. Navigation offers Retry. */ }
  })().finally(() => { saving = null; });
  const update = (key: string, value: string | null) => {
    if (!isDisplayKey(key)) {
      try { if (value === null) storage().removeItem(key); else storage().setItem(key, value); } catch { /* Optional cache. */ }
      return;
    }
    if (observer() || !DisplayValuesSchema.safeParse({ [key]: value }).success || localRead(key) === value) return;
    cache(key, value);
    Object.assign(pending, { [key]: value });
    // Coalesce changes made by one control. An explicit navigation flushes immediately.
    queueMicrotask(() => { void flush(); });
  };
  return {
    getItem: localRead, setItem: (key: string, value: string) => update(key, value), removeItem: (key: string) => update(key, null),
    hydrate, flush, dirty: () => Object.keys(pending).length > 0,
    receiveStorage: (key: string | null, value: string | null) => {
      if (key === null) memory.clear();
      else if (isDisplayKey(key)) memory.set(key, value);
    },
  };
}

async function request(method: 'GET' | 'POST', values?: DisplayValues, initialize = false) {
  const response = await fetch('/api/display-preferences', {
    method, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(5000),
    ...(method === 'POST' ? { keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' }, body: JSON.stringify({ values, initialize }) } : {}),
  });
  if (!response.ok) throw new Error('Display preferences could not be saved.');
  return response.json();
}
export const displayPreferences = createDisplayPreferences(() => localStorage, () => request('GET'), (values, initialize) => request('POST', values, initialize), isObserver);
registerPendingWrites(displayPreferences);
if (typeof window !== 'undefined') window.addEventListener('storage', event => {
  try { if (event.storageArea && event.storageArea !== localStorage) return; } catch { return; }
  displayPreferences.receiveStorage(event.key, event.newValue);
});
