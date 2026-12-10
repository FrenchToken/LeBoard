import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withPageLinks } from '../server/artifact-content';
import { PAGE_VIEW, viewHeightUnits } from '../server/page-view-script';

// #312: a page shown as a Board document (the project Audit tab) behaves as if it scrolled in the Board's view.
test('every framed page gets the document-mode script, which parses and waits for the Board', () => {
  const html = withPageLinks('<!doctype html><html><head><title>x</title></head><body></body></html>', 'light');
  assert.ok(html.includes(PAGE_VIEW));
  assert.ok(html.indexOf(PAGE_VIEW) < html.indexOf('<title>'), 'before the page own scripts, so its patches are in place first');
  const body = PAGE_VIEW.replace(/^<script>/, '').replace(/<\/script>$/, '');
  assert.doesNotThrow(() => new Function(body), 'the script is valid JavaScript');
  // Nothing changes until the Board sends master-board:view: the patches run only in activate().
  assert.match(body, /event\.data\.type !== 'master-board:view'/);
  assert.match(body, /if \(!on\) activate\(\)/);
  assert.ok(body.indexOf('EP.getBoundingClientRect = ') > body.indexOf('function activate()'));
});

test('in document mode 100vh is the visible height under the bar; elsewhere it is unchanged', () => {
  const page = '<style>.toc{max-height:100vh}.hero{min-height:calc(100dvh - 40px)}.x{height:2100vh;width:100vw}</style>';
  assert.equal(viewHeightUnits(page), '<style>.toc{max-height:var(--board-view-height,100vh)}.hero{min-height:calc(var(--board-view-height,100vh) - 40px)}.x{height:2100vh;width:100vw}</style>');
  const doc = '<!doctype html><html><head></head><body>' + page + '</body></html>';
  assert.ok(withPageLinks(doc, null, true).includes('max-height:var(--board-view-height,100vh)'));
  assert.ok(withPageLinks(doc, null, false).includes('.toc{max-height:100vh}'));
});
