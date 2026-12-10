import test from 'node:test';
import assert from 'node:assert/strict';
import { refTarget, FILE_LINES } from '../shared/card-ref';
import { QuestionSchema } from '../server/attention';

// #384: one test per `ref` kind. Synthetic ids only.
const ok = (block: Parameters<typeof refTarget>[0]) => { const t = refTarget(block); assert.ok(!('error' in t), JSON.stringify(t)); return t; };
const no = (block: Parameters<typeof refTarget>[0], why: RegExp) => { const t = refTarget(block); assert.ok('error' in t, JSON.stringify(t)); assert.match((t as { error: string }).error, why); };

test('page-step: a Board page id or its address, and an optional step', () => {
  assert.deepEqual(ok({ kind: 'page-step', ref: 'sample-page', range: 'landing' }), { kind: 'page-step', page: 'sample-page', step: 'landing' });
  assert.deepEqual(ok({ kind: 'page-step', ref: 'http://127.0.0.1:47831/artifacts/sample-page?v=2#x' }), { kind: 'page-step', page: 'sample-page', step: null });
  no({ kind: 'page-step', ref: 'Not A Page' }, /Board page id/);
  no({ kind: 'page-step', ref: 'sample-page', range: '1 bad' }, /step id/);
});

test('#395: page-step: "<id>@<version>" pins a version; without @ nothing changes', () => {
  assert.deepEqual(ok({ kind: 'page-step', ref: 'sample-page@1', range: 'landing' }), { kind: 'page-step', page: 'sample-page', step: 'landing', version: 1 });
  assert.deepEqual(ok({ kind: 'page-step', ref: '/artifacts/sample-page@12' }), { kind: 'page-step', page: 'sample-page', step: null, version: 12 });
  assert.equal('version' in ok({ kind: 'page-step', ref: 'sample-page' }), false, 'no pin: no version field, the newest shows');
  no({ kind: 'page-step', ref: 'sample-page@0' }, /pinned version is a whole number from 1/);
  no({ kind: 'page-step', ref: 'sample-page@v2' }, /pinned version is a whole number from 1/);
  no({ kind: 'page-step', ref: 'sample-page@' }, /pinned version is a whole number from 1/);
  no({ kind: 'page-step', ref: 'sample-page@1@2' }, /pin a version: "sample-page@2"/);
});

test('document: a Library document id or its address, and an optional heading', () => {
  assert.deepEqual(ok({ kind: 'document', ref: '/bibliotheque/sample-notes', range: 'words' }), { kind: 'document', document: 'sample-notes', section: 'words' });
  no({ kind: 'document', ref: 'Sample Notes' }, /Library document id/);
});

test('file-range: a project file link and lines, 80 at most', () => {
  assert.deepEqual(ok({ kind: 'file-range', ref: 'p1/l1', range: '12-30' }), { kind: 'file-range', project: 'p1', link: 'l1', from: 12, to: 30 });
  assert.deepEqual(ok({ kind: 'file-range', ref: 'p1/l1' }), { kind: 'file-range', project: 'p1', link: 'l1', from: 1, to: FILE_LINES });
  assert.deepEqual(ok({ kind: 'file-range', ref: 'p1/l1', range: '7' }), { kind: 'file-range', project: 'p1', link: 'l1', from: 7, to: 7 });
  no({ kind: 'file-range', ref: 'p1' }, /<project id>\/<file link id>/);
  no({ kind: 'file-range', ref: 'p1/l1', range: '30-12' }, /ends after it starts/);
  no({ kind: 'file-range', ref: 'p1/l1', range: '1-200' }, /at most 80 lines/);
});

test('table-row: a CSV file link and a record number', () => {
  assert.deepEqual(ok({ kind: 'table-row', ref: 'p1/l2', range: '3' }), { kind: 'table-row', project: 'p1', link: 'l2', row: 3 });
  no({ kind: 'table-row', ref: 'p1/l2' }, /record number/);
  no({ kind: 'table-row', ref: 'p1/l2', range: '0' }, /record number/);
});

test('project: a project id or slug', () => {
  assert.deepEqual(ok({ kind: 'project', ref: 'sample-project' }), { kind: 'project', project: 'sample-project' });
  no({ kind: 'project', ref: 'two words' }, /project id or slug/);
});

test('ticket: a Work ticket id, #n or owner/repo#n', () => {
  assert.deepEqual(ok({ kind: 'ticket', ref: '#384' }), { kind: 'ticket', ticket: '#384', number: 384, repository: null });
  assert.deepEqual(ok({ kind: 'ticket', ref: 'example/sample#61' }), { kind: 'ticket', ticket: 'example/sample#61', number: 61, repository: 'example/sample' });
  assert.deepEqual(ok({ kind: 'ticket', ref: 'github:I_side61' }), { kind: 'ticket', ticket: 'github:I_side61', number: null, repository: null });
  no({ kind: 'ticket', ref: 'the ticket' }, /Work ticket id/);
});

test('the card schema takes a ref block in a card or a part context, and names a broken one', () => {
  const card = (context: unknown) => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Sample', ask: 'Two sample questions.',
    comesFrom: 'Goal.', standsNow: 'Part.', accepts: { text: true }, parts: [{ id: 'one', ask: 'One?', context }, { id: 'two', ask: 'Two?' }] });
  assert.ok(QuestionSchema.safeParse(card([{ type: 'ref', kind: 'page-step', ref: 'sample-page', range: 'landing', caption: 'The landing today.' }])).success);
  const broken = QuestionSchema.safeParse(card([{ type: 'ref', kind: 'table-row', ref: 'p1/l2' }]));
  assert.equal(broken.success, false); assert.match(JSON.stringify(broken.error?.issues), /ref table-row \\"p1\/l2\\": range is the record number/);
  assert.equal(QuestionSchema.safeParse(card([{ type: 'ref', kind: 'video', ref: 'x' }])).success, false, 'an unknown kind is refused');
});
