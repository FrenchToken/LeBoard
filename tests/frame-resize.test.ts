import test from 'node:test';
import assert from 'node:assert/strict';

/** #272: a layout write in a ResizeObserver callback raised "ResizeObserver loop completed" on /inbox/:id. */
test('observeInFrame writes on the next frame, once per frame, and setStyle skips equal values', async t => {
  const keys = ['ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'addEventListener', 'removeEventListener'];
  const old = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => { for (const [key, d] of old) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); } });
  type Watch = { cb: () => void; targets: unknown[]; off: boolean };
  const frames: (() => void)[] = [], observers: Watch[] = [], listeners = new Set<() => void>();
  Object.assign(globalThis, {
    ResizeObserver: class { o: Watch; constructor(cb: () => void) { this.o = { cb, targets: [], off: false }; observers.push(this.o); } observe(target: unknown) { this.o.targets.push(target); } disconnect() { this.o.off = true; } },
    requestAnimationFrame: (cb: () => void) => frames.push(cb), cancelAnimationFrame: (id: number) => { frames[id - 1] = () => undefined; },
    addEventListener: (_: string, cb: () => void) => listeners.add(cb), removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
  });
  const { observeInFrame, setStyle } = await import('../src/lib/frameResize');
  let applied = 0;
  const stop = observeInFrame(['space', 'foot'] as never, () => { applied++; });
  assert.equal(applied, 1, 'the first layout is written at once');
  assert.deepEqual(observers[0].targets, ['space', 'foot']);
  observers[0].cb(); observers[0].cb(); [...listeners][0]();
  assert.equal(applied, 1, 'nothing is written inside the observer callback');
  assert.equal(frames.length, 1, 'one frame for several notifications');
  frames[0]();
  assert.equal(applied, 2);
  observers[0].cb(); stop();
  frames[1]();
  assert.equal(applied, 2, 'a pending frame is cancelled on cleanup');
  assert.equal(observers[0].off, true); assert.equal(listeners.size, 0);
  const writes: string[] = [], values = new Map<string, string>();
  const element = { style: { getPropertyValue: (name: string) => values.get(name) ?? '', setProperty: (name: string, value: string) => { writes.push(name); values.set(name, value); } } };
  setStyle(element as never, '--inbox-foot-h', '72px'); setStyle(element as never, '--inbox-foot-h', '72px'); setStyle(element as never, '--inbox-foot-h', '80px');
  assert.deepEqual(writes, ['--inbox-foot-h', '--inbox-foot-h'], 'an equal value is not written again');
});

/** #320: the chat reader sized the spacer under a reply inside the observer of the element that holds it. */
test('inNextFrame runs once per frame and can be cancelled; setPixels skips a move under 1 px', async t => {
  const keys = ['requestAnimationFrame', 'cancelAnimationFrame'];
  const old = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => { for (const [key, d] of old) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); } });
  const frames: (() => void)[] = [];
  Object.assign(globalThis, { requestAnimationFrame: (cb: () => void) => frames.push(cb), cancelAnimationFrame: (id: number) => { frames[id - 1] = () => undefined; } });
  const { inNextFrame, setPixels } = await import('../src/lib/frameResize');
  let runs = 0;
  const frame = inNextFrame(() => { runs++; });
  frame.schedule(); frame.schedule();
  assert.equal(runs, 0, 'nothing runs inside the caller');
  assert.equal(frames.length, 1, 'one frame for several calls');
  frames[0]();
  assert.equal(runs, 1);
  frame.schedule(); frame.cancel(); frames[1]();
  assert.equal(runs, 1, 'a cancelled frame does not run');
  frame.schedule(); frames[2]();
  assert.equal(runs, 2, 'a new call after a cancel schedules again');
  const writes: string[] = [], values = new Map<string, string>();
  const element = { style: { getPropertyValue: (name: string) => values.get(name) ?? '', setProperty: (name: string, value: string) => { writes.push(value); values.set(name, value); } } };
  setPixels(element as never, 'height', 120); setPixels(element as never, 'height', 120.6); setPixels(element as never, 'height', 119.2); setPixels(element as never, 'height', 122);
  assert.deepEqual(writes, ['120px', '122px'], 'a move under 1 px is not written');
});
