import test from 'node:test';
import assert from 'node:assert/strict';
import { createStreams, type StreamDeps, type StreamEvent } from '../src/lib/sharedStream';

/** A browser with fake streams, channels and locks; each createStreams() call is one tab. */
function browser() {
  const sources: FakeSource[] = [];
  class FakeSource {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    readyState = 1;
    closed = false;
    private named = new Map<string, ((event: Event) => void)[]>();
    constructor(readonly url: string) { sources.push(this); }
    addEventListener(type: string, listener: (event: Event) => void) { this.named.set(type, [...(this.named.get(type) ?? []), listener]); }
    close() { this.closed = true; this.readyState = 2; }
    /** An HTTP error: the browser closes the stream for good. */
    fail() { this.readyState = 2; this.closed = true; this.onerror?.(); }
    emit(type: string, data: string) {
      const event = { data } as MessageEvent;
      if (type === 'message') this.onmessage?.(event); else for (const listener of this.named.get(type) ?? []) listener(event);
    }
  }
  const channels = new Map<string, Set<FakeChannel>>();
  class FakeChannel {
    onmessage: ((event: MessageEvent) => void) | null = null;
    constructor(readonly name: string) { channels.set(name, new Set([...(channels.get(name) ?? []), this])); }
    postMessage(data: unknown) {
      for (const other of channels.get(this.name) ?? []) if (other !== this) queueMicrotask(() => other.onmessage?.({ data } as MessageEvent));
    }
    close() { channels.get(this.name)?.delete(this); }
  }
  const held = new Map<string, boolean>(), waiting = new Map<string, (() => void)[]>();
  const locks = {
    request(name: string, options: { signal?: AbortSignal }, callback: () => Promise<void>) {
      return new Promise<void>((resolve, reject) => {
        const run = () => { held.set(name, true); void callback().then(() => { held.set(name, false); resolve(); waiting.get(name)?.shift()?.(); }); };
        if (!held.get(name)) { run(); return; }
        const queue = waiting.get(name) ?? []; waiting.set(name, queue); queue.push(run);
        // As in browsers: an abort removes a request still waiting, and does nothing to a granted one.
        options.signal?.addEventListener('abort', () => { const at = queue.indexOf(run); if (at < 0) return; queue.splice(at, 1); reject(new Error('AbortError')); });
      });
    },
  } as unknown as LockManager;
  const deps = { EventSource: FakeSource as unknown as typeof EventSource, BroadcastChannel: FakeChannel as unknown as typeof BroadcastChannel, locks } as StreamDeps;
  const open = () => sources.filter(source => !source.closed);
  return { tab: (lifecycle?: EventTarget) => createStreams({ ...deps, lifecycle }), open, settle: () => new Promise(done => setTimeout(done, 0)) };
}

test('three tabs share one server stream, and every tab receives each event', async () => {
  const b = browser(), seen: [string, StreamEvent][] = [];
  const stops = ['A', 'B', 'C'].map(name => b.tab()('/api/live', event => seen.push([name, event]), ['build']));
  await b.settle();
  assert.equal(b.open().length, 1, 'one connection for three tabs');
  b.open()[0].emit('message', 'changed'); b.open()[0].emit('build', 'abc123');
  await b.settle();
  for (const name of ['A', 'B', 'C']) {
    assert.deepEqual(seen.filter(([tab]) => tab === name).map(([, event]) => event), [{ type: 'message', data: 'changed' }, { type: 'build', data: 'abc123' }]);
  }
  stops.forEach(stop => stop());
});

test('a tab that joins later still receives the build id the server sent on connect', async () => {
  const b = browser(), late: StreamEvent[] = [];
  const stopA = b.tab()('/api/live', () => {}, ['build']);
  await b.settle();
  b.open()[0].emit('build', 'abc123');
  const stopB = b.tab()('/api/live', event => late.push(event), ['build']);
  await b.settle(); await b.settle();
  assert.deepEqual(late, [{ type: 'build', data: 'abc123' }]);
  stopA(); stopB();
});

test('when the leading tab closes, another tab opens the stream and keeps receiving', async () => {
  const b = browser(), seen: string[] = [];
  const stopA = b.tab()('/api/live', () => {});
  const stopB = b.tab()('/api/live', event => seen.push(event.data));
  await b.settle();
  const first = b.open()[0];
  stopA(); await b.settle();
  assert.equal(first.closed, true);
  assert.equal(b.open().length, 1, 'the second tab now holds the only stream');
  b.open()[0].emit('message', 'after');
  await b.settle();
  assert.deepEqual(seen, ['after']);
  stopB(); await b.settle();
  assert.equal(b.open().length, 0, 'the last tab closes the stream');
});

test('two URLs keep separate streams, and a tab without the browser APIs keeps its own stream', async () => {
  const b = browser();
  const tab = b.tab();
  const stops = [tab('/api/live', () => {}), tab('/api/companion/sight/events', () => {})];
  await b.settle();
  assert.deepEqual(b.open().map(source => (source as unknown as { url: string }).url).sort(), ['/api/companion/sight/events', '/api/live']);
  stops.forEach(stop => stop());
  let own = 0;
  class Plain { onmessage = null; constructor() { own++; } addEventListener() {} close() {} }
  const old = createStreams({ EventSource: Plain as unknown as typeof EventSource });
  old('/api/live', () => {}); old('/api/live', () => {});
  assert.equal(own, 1, 'one stream per URL in this tab, as before');
});

// Sol's review of PR 61: a frozen tab that waits in line must not get the stream, or the other tabs starve.
test('a frozen tab leaves the line and the lead; the next live tab takes the stream, and the frozen tab queues again on resume', async () => {
  const b = browser(), seen: string[] = [], frozenB = new EventTarget(), frozenA = new EventTarget();
  const stopA = b.tab(frozenA)('/api/live', () => {});
  const stopB = b.tab(frozenB)('/api/live', () => {});
  const stopC = b.tab()('/api/live', event => seen.push(event.data));
  await b.settle();
  frozenB.dispatchEvent(new Event('freeze'));
  stopA(); await b.settle(); await b.settle();
  assert.equal(b.open().length, 1, 'C opened the stream although B was next in line');
  b.open()[0].emit('message', 'to-c');
  await b.settle();
  assert.deepEqual(seen, ['to-c']);
  frozenB.dispatchEvent(new Event('resume')); await b.settle();
  assert.equal(b.open().length, 1, 'B queues again behind C, without a second stream');
  // A frozen leader gives up the stream at once.
  stopC(); await b.settle(); await b.settle();
  assert.equal(b.open().length, 1, 'B leads after C closes');
  frozenB.dispatchEvent(new Event('freeze')); await b.settle();
  assert.equal(b.open().length, 0, 'a frozen leader closes its stream');
  stopB(); void frozenA;
});

// Sol's review of PR 61, round 2: an HTTP error closes the leader's stream for good; the tabs must not starve.
test('when the leader\'s stream closes for good, another tab takes over at once and the leader retries later', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const b = browser(), seen: string[] = [];
  const stopA = b.tab()('/api/live', () => {});
  const stopB = b.tab()('/api/live', event => seen.push(event.data));
  await Promise.resolve(); await Promise.resolve();
  const first = b.open()[0];
  first.fail();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(b.open().length, 1, 'B opened a new stream without A closing');
  assert.notEqual(b.open()[0], first);
  b.open()[0].emit('message', 'after-error');
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.deepEqual(seen, ['after-error']);
  t.mock.timers.tick(3_000);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(b.open().length, 1, 'A queues again behind B; still one stream');
  stopA(); stopB();
});
