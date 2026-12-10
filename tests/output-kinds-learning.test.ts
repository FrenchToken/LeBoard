import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { NativeDocumentTool, NativeDocumentError } from '../server/native-document-tool';
import { PageStore, PageError } from '../server/page-store';
import { EDITOR_OUTPUT_KINDS, OUTPUT_KINDS, OUTPUT_KIND_UNKNOWN, documentOutputKind, outputKindOwner, pageOutputKind } from '../shared/page-notes';
import { publishArtifactTool } from '../scripts/page-publish.mjs';
import { documentTool } from '../scripts/document-tools.mjs';

/* #509 follow-up: video, practice-question and debrief output kinds. Synthetic data only. */
const claude = { provider: 'claude' as const, sessionId: '11111111-1111-4111-8111-111111111111', path: null };
const meta = { project: 'atlas' as const, purpose: 'explain' as const, origin: 'work' as const };
const html = (body: string) => `<!doctype html><html><head><title>T</title></head><body>${body}</body></html>`;
const WORDS = 'outputKind: what this page is, for routing his feedback: course-step, blog-post, source-page, video, practice-question, debrief, decision-page, audit, status or other. Declare it when the Board cannot tell from the tags (a debrief is a plain page).';

test('the three learning kinds exist, are editor kinds, and fall back to the Tutor', () => {
  for (const kind of ['video', 'practice-question', 'debrief'] as const) {
    assert.ok(OUTPUT_KINDS.includes(kind)); assert.ok(EDITOR_OUTPUT_KINDS.includes(kind));
    assert.equal(outputKindOwner(kind, true), 'editor'); assert.equal(outputKindOwner(kind, false), 'tutor');
  }
  assert.equal(outputKindOwner('blog-post'), 'board-manager'); assert.equal(outputKindOwner('other', true), 'board-manager');
});

test('a declared kind wins over the derived one; nothing declared changes nothing', () => {
  assert.equal(pageOutputKind({ reason: 'asked', purpose: 'explain', origin: 'work', outputKind: 'debrief' }), 'debrief');
  assert.equal(pageOutputKind({ reason: 'course', purpose: 'teach', outputKind: 'practice-question' }), 'practice-question');
  assert.equal(pageOutputKind({ reason: 'course', purpose: 'teach' }), 'course-step');
  assert.equal(pageOutputKind({ outputKind: 'not-a-kind' }), 'other');
  assert.equal(documentOutputKind('explanation', { outputKind: 'debrief' }), 'debrief');
  assert.equal(documentOutputKind('course'), 'course-step'); assert.equal(documentOutputKind('explanation'), 'blog-post'); assert.equal(documentOutputKind('demo'), 'other');
});

test('nothing is derived at read time: a document with video blocks keeps its manifest kind', () => {
  const v = { type: 'video' };
  assert.equal(documentOutputKind('explanation', { blocks: [v] } as unknown as { outputKind?: string }), 'blog-post');
  assert.equal(documentOutputKind('course', { blocks: [v] } as unknown as { outputKind?: string }), 'course-step');
});

test('a page declares its kind; a republish without it keeps it; a new one replaces it; an unknown one is refused and writes nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'kinds-')); const pages = new PageStore(root);
  try {
    const first = pages.publish({ id: 'one', title: 'A debrief', ...meta, topics: [], html: html('<p>One.</p>'), outputKind: 'debrief' } as never, claude);
    assert.equal(pages.get(first.id).outputKind, 'debrief');
    pages.publish({ id: 'one', title: 'A debrief', ...meta, topics: [], html: html('<p>Two.</p>') } as never, claude);
    assert.equal(pages.get('one').outputKind, 'debrief', 'omitted on republish keeps the last value');
    assert.equal(pageOutputKind(pages.get('one')), 'debrief');
    pages.publish({ id: 'one', title: 'A debrief', ...meta, topics: [], html: html('<p>Three.</p>'), outputKind: 'practice-question' } as never, claude);
    assert.equal(pages.get('one').outputKind, 'practice-question');
    const before = pages.list().length;
    assert.throws(() => pages.publish({ id: 'two', title: 'Other', ...meta, topics: [], html: html('<p>x</p>'), outputKind: 'quiz' } as never, claude),
      (error: unknown) => error instanceof PageError && error.code === 'OUTPUT_KIND_UNKNOWN' && error.message === OUTPUT_KIND_UNKNOWN);
    assert.equal(pages.list().length, before);
    pages.publish({ id: 'plain', title: 'Plain', ...meta, topics: [], html: html('<p>p</p>') } as never, claude);
    assert.equal(pages.get('plain').outputKind, undefined); assert.equal(pageOutputKind(pages.get('plain')), 'blog-post');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a document declares its kind; a republish keeps it; an unknown kind is refused', () => {
  const root = mkdtempSync(join(tmpdir(), 'kinds-doc-')); const db = new BoardStore(':memory:');
  try {
    const store = new ArtifactStore(db.db, { home: root, dataDir: root, port: 47831, demo: true, config: { sessionRoots: [] } } as never);
    const tool = new NativeDocumentTool(store);
    const document = { schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'heading', id: 'a', level: 2, text: 'A' }, { type: 'text', id: 'a-text', markdown: 'Body.' }] };
    const base = { action: 'publish', title: 'Sample debrief', project: 'learning', document };
    const first = tool.handle({ ...base, outputKind: 'debrief' }, { provider: 'claude', sessionId: 's' }) as { revision: string };
    assert.equal(store.detail('sample-debrief').document?.outputKind, 'debrief');
    const second = tool.handle({ ...base, expectedRevision: first.revision, document: { ...document, lead: 'Again.' } }, { provider: 'claude', sessionId: 's' }) as { revision: string };
    assert.equal(store.detail('sample-debrief').document?.outputKind, 'debrief', 'kept');
    tool.handle({ ...base, expectedRevision: second.revision, outputKind: 'video' }, { provider: 'claude', sessionId: 's' });
    assert.equal(store.detail('sample-debrief').document?.outputKind, 'video');
    assert.throws(() => tool.handle({ ...base, title: 'Other', outputKind: 'quiz' }, { provider: 'claude', sessionId: 's' }),
      (error: unknown) => error instanceof NativeDocumentError && error.code === 'OUTPUT_KIND_UNKNOWN' && error.message === OUTPUT_KIND_UNKNOWN);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('both tools carry the exact field words', () => {
  assert.equal((publishArtifactTool.inputSchema.properties as Record<string, { description: string }>).outputKind.description, WORDS);
  assert.equal((documentTool.inputSchema.properties as Record<string, { description: string }>).outputKind.description, WORDS);
});
