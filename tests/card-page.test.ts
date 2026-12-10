import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CatalogueEntry } from '../shared/catalogue';
import type { InputRequest, QuestionDocument } from '../shared/attention';
import { cardPage, libraryToCheck, pageLinks, pageToCheck } from '../shared/card-page';
import { I18nProvider } from '../src/i18n';
import { Markdown } from '../src/components/Markdown';
import { setReferencePages } from '../src/lib/references';

/* #367 follow-up: a card's page is a reference it makes on purpose, and it loads. Synthetic cards only. */
const board = 'http://127.0.0.1:47831';
const doc = (extra: Partial<QuestionDocument>): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other',
  title: 'A sample decision', ask: 'Which sample rule should apply?', accepts: { text: true }, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], ...extra });
const card = (document: QuestionDocument | null, text = 'A sample question', context: string | null = null) => ({ text, context, document } as Pick<InputRequest, 'text' | 'context' | 'document'>);
// The shape of the three Tutor cards: one context text block that lists Library entries as full Board URLs.
const tutor = doc({ comesFrom: 'Goal: a sample spec.', standsNow: 'Part: section 7 of the sample spec.',
  context: [{ type: 'text', md: `**Sample notes that exist:**\n- ${board}/artifacts/sample-note-one\n- ${board}/artifacts/sample-note-two` }] });

test('a link the context only mentions is not stated; the stated page comes from the card\'s own lines', () => {
  const links = pageLinks(card(tutor));
  assert.equal(links.stated, null, 'a link in the context text is not the card\'s page');
  assert.deepEqual(links.mentioned, { store: 'page', id: 'sample-note-one', version: null, step: null });
  assert.equal(pageLinks(card(doc({ standsNow: `Mock-up: ${board}/artifacts/sample-mock` }))).stated?.id, 'sample-mock');
  assert.equal(pageLinks(card(doc({ comesFrom: `Lesson 2: ${board}/artifacts/sample-course#score` }))).stated?.step, 'score');
  assert.equal(pageLinks(card(doc({ why: `See /artifacts/sample-why` }))).stated?.id, 'sample-why');
  assert.equal(pageLinks(card(doc({ ticket: { mode: 'design', subject: 's', goal: 'g', answerUse: 'u', page: `${board}/bibliotheque/sample-doc#part` } }))).stated?.store, 'artifact');
  assert.equal(pageLinks(card(null, 'Keep it?', `/artifacts/sample-plain#step-1`)).stated?.id, 'sample-plain', 'a plain question links its page in its text');
  // A card built on a page names it in its context: parts with steps, or a ui or system decision.
  const steps = doc({ options: undefined, comesFrom: 'Goal.', standsNow: 'Part.', parts: [{ id: 'rail', step: 'rail', ask: 'Rail?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }, { id: 'phone', ask: 'Phone?' }],
    context: [{ type: 'text', md: `[Mock-up](${board}/artifacts/sample-deck)` }] });
  assert.equal(pageLinks(card(steps)).stated?.id, 'sample-deck');
  assert.equal(pageLinks(card({ ...tutor, subject: 'ui' })).stated?.id, 'sample-note-one');
  // Recall chips and content blocks are never the card's page.
  assert.deepEqual(pageLinks(card(doc({ content: [{ type: 'text', text: `${board}/artifacts/sample-content` }] }))), { stated: null, mentioned: null });
});

test('the card\'s page must load: a stated page that fails is named, a mentioned link stays a link', () => {
  const tutorLinks = pageLinks(card(tutor));
  assert.equal(pageToCheck(tutorLinks)?.id, 'sample-note-one');
  assert.deepEqual(cardPage(tutorLinks, 'loading'), { page: null, checking: true, dead: null }, 'a mentioned link never flashes « Loading page… »');
  assert.deepEqual(cardPage(tutorLinks, 'missing'), { page: null, checking: false, dead: null }, 'a Library entry linked as /artifacts/<id> is not the page, and not a dead page');
  assert.equal(cardPage(tutorLinks, 'found').page?.id, 'sample-note-one', 'a Board page the context links and that loads is the page (#111)');
  const stated = pageLinks(card(doc({ standsNow: `Mock-up: ${board}/artifacts/sample-gone`, context: [{ type: 'text', md: 'One sample sentence.' }] })));
  assert.equal(cardPage(stated, 'loading').page?.id, 'sample-gone', 'a stated page keeps its page shape while it loads');
  assert.deepEqual(cardPage(stated, 'missing'), { page: null, checking: false, dead: stated.stated }, 'a stated page that fails falls back, and is named once');
  assert.deepEqual(cardPage(stated, 'found'), { page: stated.stated, checking: false, dead: null });
  assert.deepEqual(cardPage(pageLinks(card(doc({}))), 'missing'), { page: null, checking: false, dead: null });
  // A stated /artifacts/<id> that the page store lacks may be a Library entry: the pane shows it there.
  assert.equal(libraryToCheck(stated, 'missing'), 'sample-gone');
  assert.equal(libraryToCheck(stated, 'loading'), null);
  assert.equal(libraryToCheck(tutorLinks, 'missing'), null, 'a mentioned link is never looked up as a Library entry');
  assert.deepEqual(cardPage(stated, 'missing', 'found').page, { store: 'artifact', id: 'sample-gone', query: '', step: null });
  assert.deepEqual(cardPage(stated, 'missing', 'loading'), { page: null, checking: true, dead: null }, 'the pane shows the context until the Library check ends');
});

test('a full Board address in Markdown reads as the page title, like its path', () => {
  (globalThis as { location?: unknown }).location = new URL(`${board}/inbox`);
  try {
    setReferencePages([{ url: '/artifacts/sample-note-one', title: 'Sample note one', store: 'artifact', private: false, space: 'learning' }] as unknown as CatalogueEntry[]);
    const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(Markdown, { text: `- ${board}/artifacts/sample-note-one\n- ${board}/artifacts/sample-unknown\n- https://example.com/artifacts/sample-note-one` })));
    assert.match(html, /<a class="md-ref"[^>]*href="\/artifacts\/sample-note-one"[^>]*>[\s\S]*Sample note one/, 'a known page is a chip with its title');
    assert.match(html, /http:\/\/127\.0\.0\.1:47831\/artifacts\/sample-unknown/, 'an unknown page stays its address');
    assert.match(html, /href="https:\/\/example\.com\/artifacts\/sample-note-one"/, 'another site is never read as a Board page');
  } finally { delete (globalThis as { location?: unknown }).location; }
});
