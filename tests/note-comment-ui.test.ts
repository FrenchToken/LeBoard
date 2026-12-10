import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OutboxContents, outboxReason } from '../src/components/NoteOutbox';
import type { NoteOutboxSnapshot } from '../shared/note-outbox';
import type { PageNote } from '../shared/page-notes';
import { VideoComments } from '../src/components/VideoComments';
import { NotesMargin, type PageNotesState } from '../src/components/PageNotes';
import { I18nProvider } from '../src/i18n';

const note: PageNote = { id: '00000000-0000-4000-8000-000000000001', pageId: 'synthetic', store: 'artifact', pageVersion: 1, revision: 'a'.repeat(64),
  kind: 'comment', text: 'Explain the synthetic moment.', anchor: { video: { blockId: 'video', src: 'video.mp4', time: 72 } }, author: { kind: 'owner' }, createdAt: '2026-11-05T10:00:00Z',
  replyTo: null, status: 'open', askAgent: false, askedAt: null, delivery: null, versions: [], links: [] };

test('outbox previews show the timestamp, written words, version and destination; queued does not say delivered', () => {
  const data: NoteOutboxSnapshot = { count: 1, pages: 1, byPage: [], items: [{ note, title: 'Synthetic video', url: '/bibliotheque/synthetic', destination: 'claude:synthetic', destinationName: 'Synthetic writer', reason: null, state: 'kept', batchId: null }],
    receipts: [{ id: 'r', batchId: 'b', count: 2, to: 'claude:synthetic', state: 'queued', code: null, at: null }, { id: 'r2', batchId: 'b', count: 1, to: null, state: 'blocked', code: 'NOTE_OWNER_NOT_FOUND', at: null }] };
  const html = renderToStaticMarkup(createElement(OutboxContents, { data, busy: false, onRetry: () => {} }));
  for (const text of ['Video at 1:12', note.text, 'Revision aaaaaaaaaaaa', 'Synthetic writer', 'Queued in the agent', 'Retry failed delivery']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /Delivered to|NOTE_OWNER_NOT_FOUND|claude:synthetic/);
  assert.match(outboxReason('NATIVE_BUSY'), /busy/); assert.match(outboxReason('NOTE_SEND_UNCONFIRMED'), /not confirmed/);
});

test('timed corrections render below their own video revision with a timeline mark and author thread', () => {
  const correction: PageNote = { ...note, id: '00000000-0000-4000-8000-000000000002', kind: 'evolution', text: 'A synthetic correction.', author: { kind: 'agent', provider: 'claude', sessionId: 'claude:synthetic', name: 'Synthetic writer' },
    anchor: { video: { blockId: 'video', src: 'video.mp4', time: 72, correctionRound: 2 } } };
  const old = { ...note, id: '00000000-0000-4000-8000-000000000003', revision: 'b'.repeat(64), text: 'Old video comment.' };
  const state = { place: { store: 'artifact', id: 'synthetic', revision: note.revision }, roots: [note, correction, old], notes: [note, correction, old], active: note.id,
    setActive: () => {}, reload: () => {} } as unknown as PageNotesState;
  const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(VideoComments, { state, blockId: 'video', duration: 90, onSeek: () => {}, draft: null, onClose: () => {} })));
  assert.ok(html.includes('Correction (round 2) at 1:12')); assert.ok(html.includes('Explain the synthetic moment.'));
  assert.equal((html.match(/class="video-comments__mark"/g) ?? []).length, 2);
  assert.doesNotMatch(html, /Old video comment/);
});


test('an older video comment stays visible in the margin after text highlight positions have loaded', () => {
  const state={place:{store:'artifact',id:'synthetic',revision:'b'.repeat(64)},roots:[note],notes:[note],active:null,setActive:()=>{},reload:()=>{},
    reported:true,tops:{},ends:{},hidden:{},missing:[],draft:null,resolvedCount:0,error:null,showResolved:false} as unknown as PageNotesState;
  const html=renderToStaticMarkup(createElement(I18nProvider,null,createElement(NotesMargin,{state,stacked:true})));
  assert.ok(html.includes(note.text));assert.ok(html.includes('Open original video'));assert.ok(html.includes(`revision=${note.revision}`));
});
