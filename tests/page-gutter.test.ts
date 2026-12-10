import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { withPageLinks } from '../server/artifact-content';
import { PAGE_GUTTER, PAGE_GUTTER_CSS } from '../shared/page-gutter';

// #310: the project page's header and the page it frames share one side gutter.
test('every framed page gets the Board gutter variable, in its head', () => {
  const html = withPageLinks('<!doctype html><html><head><title>x</title></head><body></body></html>', 'light');
  assert.ok(html.includes(PAGE_GUTTER_CSS));
  assert.ok(html.indexOf(PAGE_GUTTER_CSS) < html.indexOf('<title>'), 'before the page own styles, so the page can override it');
  assert.match(PAGE_GUTTER_CSS, /--board-gutter:24px\}@media \(max-width:600px\)\{:root\{--board-gutter:16px\}\}/);
});

test('the project page header uses the same gutter values as framed pages', () => {
  const css = readFileSync(new URL('../src/styles/project-home.css', import.meta.url), 'utf8');
  assert.ok(css.includes(`.ph{container-name:ph-page;--board-gutter:${PAGE_GUTTER.wide}px}`));
  assert.ok(css.includes(`@container ph-page (max-width:${PAGE_GUTTER.narrowAt}px){.ph__in{--board-gutter:${PAGE_GUTTER.narrow}px}}`));
  assert.ok(css.includes('.ph .ph__in.doc{padding-left:var(--board-gutter);padding-right:var(--board-gutter)}'));
});
