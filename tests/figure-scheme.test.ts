import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withBoardTheme } from '../server/artifact-content';

// #589: a framed figure names the Board's color-scheme, so it never sits on the opaque white canvas of a mismatch.
test('a figure gets the Board color-scheme and the Board wins over the Mac in its media queries', () => {
  const figure = '<!doctype html><html><head><style>@media (prefers-color-scheme: dark){body{color:#eee}}@media (prefers-color-scheme: light){body{color:#111}}</style></head><body></body></html>';
  const dark = withBoardTheme(figure, 'dark');
  assert.match(dark.head, /color-scheme:dark/);
  assert.ok(dark.html.includes('@media (min-width: 0px){body{color:#eee}}') && dark.html.includes('@media (max-width: -1px){body{color:#111}}'));
  assert.match(withBoardTheme(figure, 'light').head, /color-scheme:light/);
});
