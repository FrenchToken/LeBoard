import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PageStore } from '../server/page-store';
import { kitBundle, kitNames } from '../shared/page-kits';
// @ts-expect-error plain ESM script without types
import { bundle as cliBundle } from '../scripts/board-kit.mjs';

/** figure@1 is released: its bundle must never change. A fix is figure@2. */
const FIGURE_1 = '07e395fd720f834b699ac2c4cff1442cf147ec866ff188eac83091f5fd784be1';
/** figure@2 is released too: pages pin these bytes. A fix is figure@3. */
const FIGURE_2 = '8a6e6c9149febc9aa07193deb79d5582dc49d5a9c27d393310e3744530b6e7ea';
/** figure@3 is released too. The reading kit is an opt-in new version. */
const FIGURE_3 = '821083d4d31144d853c03564e723da0273df290b2a28d38d4919f077cbfc41bb';

const page = (html: string) => ({ title: 'Sandbox capacity wait', html, project: 'atlas', purpose: 'explain', origin: 'work' } as const);
const marker = '<script data-board-kit="figure@1"></script>';
const source = { provider: 'claude', sessionId: 's1', path: null } as const;

test('figure@1 is frozen, and the CLI bundles it exactly as the Board does', () => {
  const kit = kitBundle('figure@1')!;
  assert.equal(kit.sha256, FIGURE_1, 'figure@1 changed: release the change as figure@2 instead');
  assert.equal(cliBundle('figure@1').html, kit.html);
  assert.match(kit.html, /window\.Fig = \{ create \}/);
  assert.match(kit.html, /window\.Fig\.charts = /);
  assert.deepEqual(kitNames(`<p>x</p>${marker}${marker}<script data-board-kit="other@2"></script>`), ['figure@1', 'other@2']);
});

test('figure@2 is frozen, and the CLI bundles it exactly as the Board does', () => {
  const kit = kitBundle('figure@2')!;
  assert.equal(kit.sha256, FIGURE_2, 'figure@2 changed: release the change as figure@3 instead');
  assert.equal(cliBundle('figure@2').html, kit.html);
  assert.doesNotMatch(kit.html, /window\.Check/);
});

test('figure@3 bundles as the Board and the CLI do, and a page that names it is served with it', () => {
  const kit = kitBundle('figure@3')!;
  assert.equal(kit.sha256, FIGURE_3, 'figure@3 changed: release the change as figure@4 instead');
  assert.equal(cliBundle('figure@3').html, kit.html);
  assert.notEqual(kit.sha256, FIGURE_2);
  assert.match(kit.html, /window\.Fig = \{ create \}/);
  assert.match(kit.html, /window\.Fig\.charts = /);
  assert.match(kit.html, /window\.Check = check/);
  assert.match(kit.html, /\.fig-wrong \{/);
  // Only figure.js and figure.css differ from figure@2.
  const part = (name: string, file: string) => readFileSync(new URL(`../shared/kits/${name}/${file}`, import.meta.url), 'utf8');
  for (const file of ['tokens.css', 'charts.js']) assert.equal(part('figure@3', file), part('figure@2', file));
  const dir = mkdtempSync(join(tmpdir(), 'page-kits-'));
  try {
    const store = new PageStore(dir);
    const receipt = store.publish(page('<!doctype html><body><script data-board-kit="figure@3"></script></body>'), source);
    assert.match(store.served(receipt.id, receipt.version), /window\.Check = check/);
    assert.equal(store.get(receipt.id).versions[0].kits?.[0].sha256, kit.sha256);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('figure@4 is opt-in, matches the CLI, and serves its pinned reading components', () => {
  const kit = kitBundle('figure@4')!;
  assert.equal(cliBundle('figure@4').html, kit.html);
  const parts = [...kit.html.matchAll(/data-board-kit-part="figure@4\/([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(parts, ['tokens.css', 'figure.css', 'reading.css', 'figure.js', 'charts.js', 'reading.js']);
  assert.match(kit.html, /Object\.assign\(window\.Fig, \{ highlight, code, ranked, rankVerdict \}\)/);
  const dir = mkdtempSync(join(tmpdir(), 'page-kits-reading-'));
  try {
    const store = new PageStore(dir);
    const receipt = store.publish(page('<!doctype html><script data-board-kit="figure@4"></script><pre class="code" data-lang="python">print(1)</pre>'), source);
    assert.equal(store.get(receipt.id).versions[0].kits?.[0].sha256, kit.sha256);
    assert.match(store.served(receipt.id, receipt.version), /figure@4\/reading\.js/);
    assert.match(store.served(receipt.id, receipt.version), /print\(1\)/);
    const old = store.publish({ ...page(marker), id: 'old-kit-page' }, source);
    assert.doesNotMatch(store.served(old.id, old.version), /reading\.js|rankVerdict/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Astra acceptance: an old revision keeps its pinned kit after a new kit is installed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'page-kits-'));
  try {
    const v1 = { name: 'figure@1', sha256: 'a'.repeat(64), html: '<script>window.kit="one"</script>' };
    const store = new PageStore(dir, name => name === 'figure@1' ? v1 : null);
    const receipt = store.publish(page(`<!doctype html><body>${marker}<p>fig</p></body>`), source);
    assert.match(store.served(receipt.id, receipt.version), /window\.kit="one"/);
    // A new install changes what figure@1 would bundle today: the old revision must not move.
    const later = new PageStore(dir, name => name === 'figure@1' ? { ...v1, sha256: 'b'.repeat(64), html: '<script>window.kit="two"</script>' } : null);
    const served = later.served(receipt.id, receipt.version);
    assert.match(served, /window\.kit="one"/);
    assert.doesNotMatch(served, /two/);
    assert.equal(later.get(receipt.id).versions[0].kits?.[0].sha256, 'a'.repeat(64));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an unknown kit is refused at publish, and a page without a marker is served unchanged', () => {
  const dir = mkdtempSync(join(tmpdir(), 'page-kits-'));
  try {
    const store = new PageStore(dir);
    assert.throws(() => store.publish(page('<script data-board-kit="figure@9"></script>'), source), /PAGE_KIT_UNKNOWN/);
    const plain = '<!doctype html><p>No figures.</p>';
    const receipt = store.publish(page(plain), source);
    assert.equal(store.served(receipt.id, receipt.version), plain);
    assert.equal(store.get(receipt.id).versions[0].kits, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
