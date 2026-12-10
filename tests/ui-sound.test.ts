import assert from 'node:assert/strict';
import { test } from 'node:test';
import { _resetSoundCacheForTest, isSoundEnabled, playSound, setSoundEnabled, subscribeSound } from '../src/lib/uiSound';

test('uiSound persists preference, notifies subscribers, and stays safe without AudioContext', () => {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => [...store.keys()][i] ?? null,
    removeItem: (k: string) => { store.delete(k); },
    setItem: (k: string, v: string) => { store.set(k, v); },
  };
  _resetSoundCacheForTest();
  assert.equal(isSoundEnabled(), true, 'sound defaults to enabled');

  let calls = 0;
  const unsub = subscribeSound(() => { calls += 1; });
  setSoundEnabled(false);
  assert.equal(isSoundEnabled(), false);
  assert.equal(store.get('mb.uiSound'), 'off');
  assert.equal(calls, 1);
  assert.equal(playSound('tap'), false, 'muted sound is a clean no-op');

  setSoundEnabled(true);
  assert.equal(isSoundEnabled(), true);
  assert.equal(store.get('mb.uiSound'), 'on');
  assert.equal(calls, 2);
  assert.equal(playSound('send'), false, 'safe no-op when AudioContext is absent in Node');
  unsub();
});
