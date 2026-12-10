import test from 'node:test';
import assert from 'node:assert/strict';
import { CompanionPages, CompanionPageSchema } from '../server/companion-page';
import { CompanionContexts, type CompanionSources } from '../server/companion-context';
import type { ArtifactDetail } from '../shared/artifacts';

const revision = 'a'.repeat(64);
function fixture() {
  const detail: ArtifactDetail = {
    artifact: { id: 'doc', title: 'Displayed lesson', kind: 'course', summary: 'A saved note.', revision, creator: null, links: [], courseId: 'course', courseIds: ['course'], format: 'document', conceptIds: [], registeredAt: '2026-10-25T00:00:00Z', externalUrl: null, stored: true, questionCount: 1, readAt: null, pinned: false, position: null, warnings: [] },
    contentUrl: null, contentBase: 'http://127.0.0.1:47832/bundles/doc/' + revision + '/',
    questions: [{ id: 'q', title: 'Predict', prompt: 'What remains?', purpose: 'practice', intent: 'understanding', taskId: 'task', revealPolicy: 'review-only', revision: 'fingerprint' }],
    drafts: [{ questionId: 'q', revision, version: 1, text: 'PRIVATE_DRAFT', savedAt: '2026-10-25T00:00:00Z' }], attempts: [],
    document: { schema: 'master-board.document/1', lang: 'en', blocks: [
      { type: 'text', id: 'normal', markdown: 'VISIBLE_NARRATIVE' },
      { type: 'question', id: 'input', questionId: 'q' },
      { type: 'text', id: 'worked', markdown: 'WORKED_EXPLANATION', requiresFeedbackFor: 'q' },
    ] },
  };
  let reads = 0;
  const source: CompanionSources = {
    snapshot: async () => { throw Error('Unrelated workspace must not be read'); },
    session: async () => null, question: () => { throw Error('No Inbox read'); }, thread: () => null,
    artifact: (id, requested) => { reads++; assert.equal(id, 'doc'); if (requested) assert.equal(requested, revision); return detail; },
  };
  return { detail, source, reads: () => reads };
}

test('native page context uses the exact displayed revision and omits drafts and locked worked content', async () => {
  const f = fixture(), pages = new CompanionPages(f.source);
  const ref = CompanionPageSchema.parse({ kind: 'courses', courseId: 'course', artifactId: 'doc', revision, questionId: 'q', query: '' });
  const result = await pages.capture(ref);
  assert.equal(result.mismatch, null);
  assert.match(result.path, /\/cours\/course\/doc/);
  assert.match(result.text, /VISIBLE_NARRATIVE/);
  assert.match(result.text, /What remains/);
  assert.doesNotMatch(result.text, /PRIVATE_DRAFT|WORKED_EXPLANATION/);
  const subject = await new CompanionContexts(f.source).capture({ kind: 'artifact', id: 'doc', revision });
  assert.match(subject.text, /VISIBLE_NARRATIVE/);
  assert.doesNotMatch(subject.text, /PRIVATE_DRAFT|WORKED_EXPLANATION/);
});

test('a native page that has not loaded does not substitute the latest document for a displayed revision', async () => {
  const f = fixture(), pages = new CompanionPages(f.source);
  const result = await pages.capture({ kind: 'library', artifactId: 'doc', revision: null, questionId: null, query: '' });
  assert.equal(result.mismatch, 'not-loaded');
  assert.equal(f.reads(), 0);
  assert.doesNotMatch(result.text, /VISIBLE_NARRATIVE/);
});

test('worked context opens only for a completed review of the current question scenario', async () => {
  const f = fixture(), pages = new CompanionPages(f.source);
  const ref = { kind: 'library' as const, artifactId: 'doc', revision, questionId: 'q', query: '' };
  f.detail.attempts.push({ id: 'attempt', artifactId: 'doc', revision, questionId: 'q', questionRevision: 'older-scenario', taskId: 'task', text: 'An old response', assistance: 'unknown', createdAt: '2026-10-25T00:00:00Z', recorded: null,
    reviews: [{ id: 'review', attemptId: 'attempt', provider: 'claude', nativeId: null, conversationId: 'conversation', turnId: 'turn', status: 'completed', feedback: 'Feedback', result: 'ungraded', basis: 'Fixture', createdAt: '2026-10-25T00:00:00Z', finishedAt: '2026-10-25T00:00:01Z', error: null }] });
  assert.doesNotMatch((await pages.capture(ref)).text, /WORKED_EXPLANATION/);
  f.detail.attempts[0].questionRevision = 'fingerprint';
  assert.match((await pages.capture(ref)).text, /WORKED_EXPLANATION/);
  assert.doesNotMatch((await pages.capture(ref)).text, /PRIVATE_DRAFT/);
});
