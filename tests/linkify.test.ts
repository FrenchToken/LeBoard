import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteParts } from '../src/lib/linkify';

// The NOW note's safe linkifier (#526): http and https only, shown as the host, never HTML.
const links = (text: string) => noteParts(text).filter((part): part is { url: string; host: string } => 'url' in part).map(part => [part.url, part.host]);

test('two addresses become two links with host labels; the words around them stay as written', () => {
  const text = 'mer 18/11, 18:15. Vidéo : https://www.youtube.com/watch?v=abc · Support : https://cs336.stanford.edu/lectures/?trace=lecture_12';
  assert.deepEqual(links(text), [['https://www.youtube.com/watch?v=abc', 'youtube.com'], ['https://cs336.stanford.edu/lectures/?trace=lecture_12', 'cs336.stanford.edu']]);
  assert.equal(noteParts(text).map(part => ('url' in part ? part.url : part.text)).join(''), text, 'nothing is lost or reordered');
});

test('a trailing dot, comma or closing bracket is not part of the address', () => {
  assert.deepEqual(links('see https://example.com/a.'), [['https://example.com/a', 'example.com']]);
  assert.deepEqual(links('(see https://example.com/a)'), [['https://example.com/a', 'example.com']]);
  assert.deepEqual(links('[https://example.com/a], then'), [['https://example.com/a', 'example.com']]);
  assert.deepEqual(links('https://example.com/wiki/Thing_(a)'), [['https://example.com/wiki/Thing_(a)', 'example.com']], 'a bracket the address opened stays');
});

test('only http and https; anything else stays text, and no HTML is made', () => {
  for (const text of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,<b>x</b>', 'ftp://example.com/x', 'file:///etc/passwd', '<a href="https://x.com">x</a> and <script>1</script>']) {
    const parts = noteParts(text);
    if (!/https:\/\/x\.com/.test(text)) assert.deepEqual(parts, [{ text }], text);
    assert.ok(parts.every(part => 'url' in part ? /^https?:\/\//i.test(part.url) : typeof part.text === 'string'));
  }
  assert.deepEqual(noteParts('no address at all'), [{ text: 'no address at all' }]);
  assert.deepEqual(noteParts(''), [{ text: '' }]);
});
