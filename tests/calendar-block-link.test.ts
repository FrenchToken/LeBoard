import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../src/i18n';
import { BlockNotes, BlockOpen } from '../src/components/CalendarBlockLink';
import { BOARD_ORIGINS, blockTarget, boardPath, noteParts, whereTarget } from '../src/lib/calendarItem';
import { parseRoute } from '../src/router';
import { calendarFr } from '../src/i18n/calendar.fr';

// #446: invented notes only; no real calendar content.
const origins = [...BOARD_ORIGINS];
const known = (path: string) => parseRoute(path).view !== 'missing';
const where = (notes: string | null) => whereTarget(notes, origins, known);
const render = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, null, node));

test('#446: the « OÙ : » line names a Board path, a full Board URL or a ticket', () => {
  assert.deepEqual(where('Step one\nOÙ : /projects/demo-project\nStep two'), { kind: 'path', path: '/projects/demo-project' });
  assert.deepEqual(where('OÙ : http://127.0.0.1:47831/inbox/demo-card?x=1#part-2'), { kind: 'path', path: '/inbox/demo-card?x=1#part-2' });
  assert.deepEqual(where('OÙ: http://localhost:47831/artifacts/demo-page'), { kind: 'path', path: '/artifacts/demo-page' });
  // The French no-break space before the colon, a decomposed accent, a list mark, quotes and trailing words.
  assert.deepEqual(where('- OÙ : « /projects/demo » (tâche 3)'), { kind: 'path', path: '/projects/demo' });
  assert.deepEqual(where('Où : /tickets/github:demo.'), { kind: 'path', path: '/tickets/github:demo' });
  assert.deepEqual(where('OÙ : #443'), { kind: 'ticket', number: 443, repository: null, text: '#443' });
  assert.deepEqual(where('OÙ : demo-owner/demo-repo#12'), { kind: 'ticket', number: 12, repository: 'demo-owner/demo-repo', text: 'demo-owner/demo-repo#12' });
  assert.deepEqual(where('OÙ : https://github.com/demo-owner/demo-repo/issues/7'), { kind: 'ticket', number: 7, repository: 'demo-owner/demo-repo', text: 'demo-owner/demo-repo#7' });
});

test('#446: anything else is outside the Board: shown as text, never a Board path', () => {
  assert.deepEqual(where('OÙ : https://example.com/projects/demo'), { kind: 'outside', text: 'https://example.com/projects/demo' });
  assert.deepEqual(where('OÙ : http://127.0.0.1:9999/projects/demo'), { kind: 'outside', text: 'http://127.0.0.1:9999/projects/demo' }, 'another port is not the Board');
  assert.deepEqual(where('OÙ : //example.com/x'), { kind: 'outside', text: '//example.com/x' });
  assert.deepEqual(where('OÙ : /no-such-page/a/b'), { kind: 'outside', text: '/no-such-page/a/b' }, 'a path the Board does not know');
  assert.deepEqual(where('OÙ : javascript:alert(1)'), { kind: 'outside', text: 'javascript:alert(1)' });
  // Round 3: a backslash leaves the Board in a browser (`/\x` reads as `//x`).
  assert.equal(where('OÙ : /\\evil.com')?.kind, 'outside');
  assert.equal(where('OÙ : http://127.0.0.1:47831/\\evil.com')?.kind, 'outside');
  assert.equal(boardPath('/\\evil.com', origins, known), null);
  assert.equal(boardPath('/projects/demo\\x', origins, known), null);
  assert.deepEqual(where('OÙ : at the desk'), { kind: 'outside', text: 'at the desk' });
  assert.equal(where('Step one\nNo where line here'), null);
  assert.equal(where('Je ne sais pas ou : ici'), null, 'only at the start of a line');
  assert.equal(where(null), null);
  assert.equal(boardPath('/today', origins, known), '/today');
});

test('#446: the block falls back to its own Board link, and reads a GitHub issue link as a ticket', () => {
  assert.deepEqual(blockTarget({ detail: null, link: '/projects/demo' }, origins, known), { kind: 'path', path: '/projects/demo' });
  assert.deepEqual(blockTarget({ detail: 'OÙ : /inbox/demo', link: '/projects/demo' }, origins, known), { kind: 'path', path: '/inbox/demo' }, 'the « OÙ » line wins');
  assert.equal(blockTarget({ detail: null, link: "https://zephyr/demo" }, origins, known), null);
  assert.equal(blockTarget({ detail: undefined, link: null }, origins, known), null);
  assert.equal(blockTarget({ detail: null, link: 'https://github.com/demo-owner/demo-repo/issues/5' }, origins, known)?.kind, 'ticket');
});

test('#446: notes keep their text; only Board addresses become links', () => {
  const parts = noteParts('1. Read\nOÙ : http://127.0.0.1:47831/projects/demo, then https://example.com/x and /inbox/demo.', origins, known);
  assert.deepEqual(parts.filter(part => part.path).map(part => [part.text, part.path]),
    [['http://127.0.0.1:47831/projects/demo', '/projects/demo'], ['/inbox/demo', '/inbox/demo']]);
  assert.equal(parts.map(part => part.text).join(''), '1. Read\nOÙ : http://127.0.0.1:47831/projects/demo, then https://example.com/x and /inbox/demo.');
});

test('#446: the panel shows « Ouvrir » for a Board link, the quiet line without one, and outside text unlinked', () => {
  // The test renders in English (the default locale here); the French words are checked against the French messages.
  assert.deepEqual([calendarFr.block.open, calendarFr.block.none], ['Ouvrir', 'Aucun lien vers le Board']);
  const go = render(createElement(BlockOpen, { event: { detail: 'OÙ : /projects/demo-project', link: null } }));
  assert.match(go, /<a class="btn btn--primary btn--sm" href="\/projects\/demo-project">Open/);
  assert.match(go, /data-block-target="\/projects\/demo-project"/);
  const none = render(createElement(BlockOpen, { event: { detail: 'Just steps', link: null } }));
  assert.match(none, /No link to the Board/);
  assert.doesNotMatch(none, /<a |<button/);
  const outside = render(createElement(BlockOpen, { event: { detail: 'OÙ : https://example.com/demo', link: null } }));
  assert.match(outside, /No link to the Board/);
  assert.doesNotMatch(outside, /href=/, 'an outside address is text, never a link');
  // Before the Work tickets are read, a ticket reference waits with a disabled button.
  const ticket = render(createElement(BlockOpen, { event: { detail: 'OÙ : #443', link: null } }));
  assert.match(ticket, /<button type="button" class="btn btn--primary btn--sm" disabled="">Open/);
  for (const detail of ['OÙ : /\\evil.com', 'OÙ : http://127.0.0.1:47831/\\evil.com']) {
    const html = render(createElement(BlockOpen, { event: { detail, link: null } }));
    assert.match(html, /No link to the Board/); assert.doesNotMatch(html, /href=/);
  }
  const notes = render(createElement(BlockNotes, { notes: 'Step one\nOÙ : /projects/demo\nSee https://example.com/x' }));
  assert.match(notes, /<h3 class="cal-panel__label">Notes<\/h3>/);
  assert.match(notes, /<a class="cal-panel__inline" href="\/projects\/demo">\/projects\/demo<\/a>/);
  assert.doesNotMatch(notes, /href="https:/);
  assert.equal(render(createElement(BlockNotes, { notes: '  ' })), '');
});
