import test from 'node:test';
import assert from 'node:assert/strict';
import { CLICKY_RECIPIENT, isClickyRecipient, resolveSideChannelTarget } from '../src/lib/t3SideChannel';
import { clickySpotlightStore } from '../src/lib/clickySpotlightStore';

test('#728 CLICKY_RECIPIENT resolves to clicky side-channel target even when T3 is offline', () => {
  assert.equal(isClickyRecipient(CLICKY_RECIPIENT), true);
  assert.equal(isClickyRecipient('assistant'), false);
  assert.equal(isClickyRecipient('t3:abc'), false);

  const offline = resolveSideChannelTarget({
    recipient: CLICKY_RECIPIENT,
    overviewStatus: 'ready',
    connected: false,
    threads: [],
    prefs: {},
  });
  assert.deepEqual(offline, { kind: 'clicky' });

  const loading = resolveSideChannelTarget({
    recipient: CLICKY_RECIPIENT,
    overviewStatus: 'loading',
    connected: false,
    threads: [],
    prefs: {},
  });
  assert.deepEqual(loading, { kind: 'clicky' });
});

test('#728 clickySpotlightStore records unified text/voice chat messages, deduplicates rapid repeats, and clears cleanly', () => {
  clickySpotlightStore.clearMessages();
  assert.equal(clickySpotlightStore.getSnapshot().messages.length, 0);

  const now = '2026-12-05T19:00:00.000Z';
  const u1 = clickySpotlightStore.pushMessage({ role: 'user', text: 'Explique le graphe', via: 'text', at: now });
  const a1 = clickySpotlightStore.pushMessage({
    role: 'assistant',
    text: 'Voici la falaise entre score partiel et score strict.',
    via: 'voice',
    at: '2026-12-05T19:00:01.000Z',
  });
  // Duplicate caption within 3s is ignored.
  const dup = clickySpotlightStore.pushMessage({
    role: 'assistant',
    text: 'Voici la falaise entre score partiel et score strict.',
    via: 'voice',
    at: '2026-12-05T19:00:02.000Z',
  });
  assert.equal(dup.id, a1.id);
  assert.equal(clickySpotlightStore.getSnapshot().messages.length, 2);
  assert.equal(clickySpotlightStore.getSnapshot().messages[0].id, u1.id);

  clickySpotlightStore.clearMessages();
  assert.equal(clickySpotlightStore.getSnapshot().messages.length, 0);
});
