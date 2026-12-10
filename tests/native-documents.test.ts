import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { ArtifactStore, questionRevision } from '../server/artifacts';
import { nativeDocumentExcerpt, validateNativeDocument } from '../server/native-documents';
import { artifactTicketText } from '../server/ticket-references';
import type { ArtifactManifest } from '../shared/artifacts';
import type { NativeDocument } from '../shared/native-documents';
import { answersCurrent } from '../src/lib/artifacts';

const question = { id: 'q', title: 'Prediction', prompt: 'What survives the restart?', purpose: 'practice' as const, intent: 'understanding' as const, taskId: 'restart', revealPolicy: 'review-only' as const, reference: 'The saved file.' };
const manifest: ArtifactManifest = { schema: 'master-board.artifact/1', id: 'native-fixture', title: 'A native document', kind: 'explanation', summary: 'Fixture', entry: 'index.html', creator: null, links: [], conceptIds: [], questions: [question] };
const document: NativeDocument = { schema: 'master-board.document/1', lang: 'en', blocks: [
  { type: 'heading', id: 'intro', level: 2, text: 'One saved file' },
  { type: 'text', id: 'explanation', markdown: 'A saved file and a draft in RAM.\n\n```js\nconst saved = true;\n```' },
  { type: 'question', id: 'prediction', questionId: 'q' },
] };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'native-document-'));
  const bundle = join(root, 'bundle'); mkdirSync(bundle);
  writeFileSync(join(bundle, 'index.html'), '<h1>Original document</h1>');
  const db = new BoardStore(':memory:');
  const store = new ArtifactStore(db.db, { home: root, dataDir: root, demo: true, port: 47831, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning') } } });
  store.contentOrigin = 'http://127.0.0.1:47832';
  return { root, bundle, db, store, close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('aside blocks accept the text Markdown subset, optional anchors and forward block references',()=>{
 const aside={type:'aside' as const,id:'history-note',markdown:'A **historical** note with `code` and a [source](https://example.test).',anchor:'intro'};
 const input={...document,blocks:[aside,...document.blocks,{type:'aside' as const,id:'unanchored-note',markdown:'Good to know.'}]};
 const validated=validateNativeDocument(input,new Set(),new Set(['q']));
 assert.deepEqual(validated.blocks[0],aside);assert.equal(validated.blocks.at(-1)!.type,'aside');
});

test('an aside anchor must name a block in the same document',()=>{
 assert.throws(()=>validateNativeDocument({...document,blocks:[...document.blocks,{type:'aside',id:'missing-anchor-note',markdown:'A critique.',anchor:'absent'}]},new Set(),new Set(['q'])),/unknown block anchor: absent/);
});

test('aside Markdown is nonempty and capped at 600 characters',()=>{
 const input=(markdown:string)=>({...document,blocks:[{type:'aside',id:'bounded-note',markdown}]});
 assert.equal(validateNativeDocument(input('x'.repeat(600)),new Set(),new Set()).blocks.length,1);
 for(const markdown of ['', '   ', 'x'.repeat(601)])assert.throws(()=>validateNativeDocument(input(markdown),new Set(),new Set()));
});

test('asides reject headings, images and HTML using the same prose validation as text blocks',()=>{
 for(const markdown of ['## Forbidden heading','![image](image.png)','<h2>Forbidden heading</h2>'])
  assert.throws(()=>validateNativeDocument({...document,blocks:[{type:'aside',id:'invalid-note',markdown}]},new Set(['image.png']),new Set()),/Use native heading and image blocks/);
});

test('aside content joins public excerpts and indexing while feedback-gated notes stay hidden',()=>{
 const input:NativeDocument={...document,blocks:[{type:'aside',id:'public-note',markdown:'PUBLIC_ASIDE'},
  {type:'aside',id:'worked-note',markdown:'PRIVATE_ASIDE',requiresFeedbackFor:'q'}]};
 validateNativeDocument(input,new Set(),new Set(['q']));
 assert.match(nativeDocumentExcerpt(input)!,/PUBLIC_ASIDE/);assert.doesNotMatch(nativeDocumentExcerpt(input)!,/PRIVATE_ASIDE/);
 assert.match(nativeDocumentExcerpt(input,2000,new Set(['q']))!,/PRIVATE_ASIDE/);
 const fields=JSON.stringify(artifactTicketText(manifest,input));assert.match(fields,/PUBLIC_ASIDE/);assert.doesNotMatch(fields,/PRIVATE_ASIDE/);
});

test('adding an aside preserves the question identity, fingerprint, draft and attempt',()=>{
 const f=fixture();try{
  writeFileSync(join(f.bundle,'document.json'),JSON.stringify(document));
  const native={...manifest,document:'document.json'},before=f.store.register(native,f.bundle).artifact;
  const originalQuestion=f.store.detail(before.id).questions[0];
  const draft=f.store.saveDraft(before.id,{questionId:'q',revision:before.revision,text:'My retained answer',expectedVersion:0,requestId:randomUUID()});
  const attempt=f.store.submit(before.id,{questionId:'q',revision:before.revision,text:draft.text,draftVersion:draft.version,assistance:'none',requestId:randomUUID()});
  writeFileSync(join(f.bundle,'document.json'),JSON.stringify({...document,blocks:[...document.blocks,{type:'aside',id:'critique',markdown:'A short critique.',anchor:'explanation'}]}));
  const after=f.store.register(native,f.bundle,before.revision).artifact,detail=f.store.detail(after.id);
  assert.notEqual(after.revision,before.revision);assert.deepEqual(detail.questions,[originalQuestion]);assert.equal(after.questionCount,1);
  assert.equal(detail.drafts[0].text,draft.text);assert.equal(detail.attempts[0].id,attempt.id);
  assert.equal(detail.attempts[0].questionRevision,questionRevision(question));
  assert.equal(answersCurrent(detail.attempts[0],{bundleRevision:after.revision,fingerprint:originalQuestion.revision!}),true);
 }finally{f.close();}
});

test('native documents retain unchanged-question drafts, legacy feedback and immutable source versions', () => {
  const f = fixture();
  try {
    const old = f.store.register(manifest, f.bundle).artifact;
    const draft = f.store.saveDraft(old.id, { questionId: 'q', revision: old.revision, text: 'My response', expectedVersion: 0, requestId: randomUUID() });
    const attempt = f.store.submit(old.id, { questionId: 'q', revision: old.revision, text: draft.text, draftVersion: draft.version, assistance: 'unknown', requestId: randomUUID() });
    const { questionRevision: _fingerprint, ...legacy } = attempt;
    f.db.db.prepare('UPDATE artifact_attempts SET payload=? WHERE id=?').run(JSON.stringify(legacy), attempt.id);
    writeFileSync(join(f.bundle, 'document.json'), JSON.stringify(document));
    const next = f.store.register({ ...manifest, document: 'document.json' }, f.bundle).artifact;
    const detail = f.store.detail(next.id);
    assert.equal(detail.document?.blocks[0].type, 'heading');
    assert.equal(next.format, 'document');
    assert.ok(detail.contentBase?.includes(next.revision));
    assert.equal(detail.drafts[0].text, draft.text);
    assert.equal(detail.drafts[0].savedAt, draft.savedAt);
    assert.equal(detail.attempts[0].revision, old.revision);
    assert.equal(detail.attempts[0].questionRevision, questionRevision(question));
    assert.equal(answersCurrent(detail.attempts[0], { bundleRevision: next.revision, fingerprint: questionRevision(question) }), true);
    assert.equal(detail.revisions?.length, 2);
    assert.match(f.store.content(old.id, old.revision, 'index.html').bytes.toString(), /Original document/);
    f.store.register({ ...manifest, document: 'document.json' }, f.bundle);
    assert.equal(f.store.detail(next.id).drafts[0].version, draft.version);
  } finally { f.close(); }
});

test('a revised question keeps older responses but cannot inherit its old draft', () => {
  const f = fixture();
  try {
    const old = f.store.register(manifest, f.bundle).artifact;
    f.store.saveDraft(old.id, { questionId: 'q', revision: old.revision, text: 'Older scenario', expectedVersion: 0, requestId: randomUUID() });
    writeFileSync(join(f.bundle, 'document.json'), JSON.stringify(document));
    const next = f.store.register({ ...manifest, document: 'document.json', questions: [{ ...question, prompt: 'What if the saved file is deleted?' }] }, f.bundle).artifact;
    assert.equal(f.store.detail(next.id).drafts.length, 0);
    assert.equal(f.store.detail(old.id, old.revision).drafts[0].text, 'Older scenario');
  } finally { f.close(); }
});

test('native-only documents register without an HTML wrapper and course membership uses canonical sources', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.bundle, 'document.json'), JSON.stringify(document));
    const { entry: _entry, ...native } = manifest;
    const a = f.store.register({ ...native, document: 'document.json', kind: 'course' }, f.bundle).artifact;
    assert.equal(a.stored, true); assert.equal(f.store.detail(a.id).contentUrl, null);
    f.store.putCourse({ schema: 'master-board.course/1', id: 'files', title: 'Files', goal: 'Follow a saved file', summary: 'Fixture', concepts: [], sections: [], artifactIds: [a.id], consolidation: null }, null);
    assert.deepEqual(f.store.summary(a.id).courseIds, ['files']);
    assert.equal(f.store.course('files').artifacts[0].id, a.id);
  } finally { f.close(); }
});

test('native validation rejects missing media, remote paths, unknown questions and incomplete conversion reports', () => {
  const files = new Set(['image.png', 'video.mp4', 'captions.vtt', 'figure.html', 'index.html']);
  const questions = new Set(['q']);
  assert.throws(() => validateNativeDocument({ ...document, blocks: [{ type: 'image', id: 'image', src: '../private.png', width: 100, height: 100, alt: 'No' }] }, files, questions));
  assert.throws(() => validateNativeDocument({ ...document, blocks: [{ type: 'image', id: 'image', src: 'https://example.com/image.png', width: 100, height: 100, alt: 'No' }] }, files, questions));
  assert.throws(() => validateNativeDocument({ ...document, blocks: [{ type: 'image', id: 'image', src: 'missing.png', width: 100, height: 100, alt: 'No' }] }, files, questions));
  assert.throws(() => validateNativeDocument({ ...document, blocks: [{ type: 'question', id: 'question', questionId: 'unknown' }] }, files, questions));
  assert.throws(() => validateNativeDocument({ ...document, source: { entry: 'index.html', convertedAt: new Date().toISOString(), converter: 'test', coverage: { sourceChars: 10, placedChars: 8 } } }, files, questions));
  assert.throws(() => validateNativeDocument({ ...document, blocks: [...document.blocks, document.blocks[0]] }, files, questions));
  const video = { type: 'video', id: 'video', src: 'video.mp4', width: 1920, height: 1080, mime: 'video/mp4', duration: 10, captions: [{ src: 'captions.vtt', lang: 'en', label: 'English', default: true }], scenes: [{ id: 'one', title: 'First', start: 0, end: 5 }] };
  assert.equal(validateNativeDocument({ ...document, blocks: [video] }, files, questions).blocks.length, 1);
  assert.throws(() => validateNativeDocument({ ...document, blocks: [{ ...video, scenes: [{ id: 'one', title: 'Past the end', start: 12 }] }] }, files, questions));
});
