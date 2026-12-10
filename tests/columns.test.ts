import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COLUMN_SIZES, CONTENT_MIN, columnBounds, createColumnStore, initializeColumns, columnStore } from '../src/lib/columns';

function storage() {
  const data = new Map<string, string>();
  return { data, getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
}

test('each column clamps widths, rejects invalid saved values, and resets its default', () => {
  const disk = storage();
  disk.data.set('master-board:width:notes', 'bad');
  const store = createColumnStore(() => disk);
  for (const column of Object.keys(COLUMN_SIZES) as (keyof typeof COLUMN_SIZES)[]) {
    const size = COLUMN_SIZES[column];
    assert.equal(store.width(column), size.default);
    store.setWidth(column, 1);
    assert.equal(store.width(column), size.min);
    store.setWidth(column, 50_000);
    assert.equal(store.width(column), size.max);
    store.setWidth(column, NaN);
    assert.equal(store.width(column), size.max);
    store.resetWidth(column);
    assert.equal(store.width(column), size.default);
    assert.equal(createColumnStore(() => disk).width(column), size.default);
  }
});

test('dragging well below minimum folds without losing the last width', () => {
  const disk = storage();
  const store = createColumnStore(() => disk);
  store.setWidth('artifacts', 416);
  store.dragWidth('artifacts', COLUMN_SIZES.artifacts.min - 20);
  assert.equal(store.folded('artifacts'), false);
  assert.equal(store.width('artifacts'), COLUMN_SIZES.artifacts.min);
  store.setWidth('artifacts', 416);
  store.dragWidth('artifacts', COLUMN_SIZES.artifacts.min - 60);
  assert.equal(store.folded('artifacts'), true);
  assert.equal(store.width('artifacts'), 416);
  store.setFolded('artifacts', false);
  assert.equal(store.width('artifacts'), 416);
  assert.equal(createColumnStore(() => disk).width('artifacts'), 416);
});

test('container resize clamps applied width and preserves the page and saved preference', () => {
  const store = createColumnStore(() => storage());
  store.setWidth('notes', 500);
  assert.deepEqual(columnBounds('notes', store.width('notes'), 700), { width: 700 - CONTENT_MIN, min: 240, max: 700 - CONTENT_MIN, forced: false });
  assert.equal(columnBounds('notes', store.width('notes'), 1100).width, 500);
  assert.equal(columnBounds('notes', store.width('notes'), 500).forced, true);
  assert.equal(store.width('notes'), 500);
});

test('read or write storage failure keeps fold and width choices in this tab', () => {
  const store = createColumnStore(() => { throw new Error('Storage blocked'); });
  store.setWidth('sidebar', 320);
  store.setFolded('sidebar', true);
  assert.equal(store.width('sidebar'), 320);
  assert.equal(store.folded('sidebar'), true);
  store.receiveStorage({ key: 'master-board:width:sidebar', newValue: '240' });
  store.receiveStorage({ key: 'master-board:fold:sidebar', newValue: 'open' });
  assert.equal(store.width('sidebar'), 320);
  assert.equal(store.folded('sidebar'), true);
  store.resetWidth('sidebar');
  assert.equal(store.width('sidebar'), COLUMN_SIZES.sidebar.default);
});

test('cross-tab width, fold, key removal and clear notify one shared store', () => {
  const disk = storage();
  const store = createColumnStore(() => disk);
  let calls = 0;
  const stop = store.subscribe(() => { calls += 1; });
  store.receiveStorage({ key: 'master-board:width:agents', newValue: '400' });
  store.receiveStorage({ key: 'master-board:fold:agents', newValue: 'folded' });
  assert.equal(store.width('agents'), 400);
  assert.equal(store.folded('agents'), true);
  assert.equal(calls, 2);
  store.receiveStorage({ key: 'unrelated', newValue: '1' });
  assert.equal(calls, 2);
  store.receiveStorage({ key: 'master-board:width:agents', newValue: null });
  assert.equal(store.width('agents'), COLUMN_SIZES.agents.default);
  store.receiveStorage({ key: null, newValue: null });
  assert.equal(store.folded('agents'), false);
  stop();
});

test('a failed write keeps an already readable choice in this tab', () => {
  const disk = storage();
  const store = createColumnStore(() => ({ getItem: disk.getItem, setItem: () => { throw new Error('Quota full'); } }));
  store.setWidth('notes', 460);
  store.setFolded('notes', true);
  store.receiveStorage({ key: null, newValue: null });
  assert.equal(store.width('notes'), 460);
  assert.equal(store.folded('notes'), true);
});

test('saved CSS widths apply synchronously and only localStorage events update the browser store', () => {
  const disk = storage();
  disk.data.set('master-board:width:sidebar', '318');
  disk.data.set('master-board:width:notes', '388');
  const styles = new Map<string, string>();
  const browser = new EventTarget();
  const descriptors = new Map(['window', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.defineProperties(globalThis, {
    window: { value: browser, configurable: true },
    document: { value: { documentElement: { style: { setProperty: (key: string, value: string) => styles.set(key, value) } } }, configurable: true },
    localStorage: { value: disk, configurable: true },
  });
  const stop = initializeColumns();
  try {
    assert.equal(styles.get('--column-sidebar-w'), '318px');
    assert.equal(styles.get('--column-notes-w'), '388px');
    const change = (area: unknown, value: string) => browser.dispatchEvent(Object.assign(new Event('storage'), { storageArea: area, key: 'master-board:width:notes', newValue: value }));
    change(storage(), '420');
    assert.equal(columnStore.width('notes'), 388, 'sessionStorage does not change localStorage choices');
    change(disk, '420');
    assert.equal(styles.get('--column-notes-w'), '420px');
    assert.equal(columnStore.width('notes'), 420);
  } finally {
    stop();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
