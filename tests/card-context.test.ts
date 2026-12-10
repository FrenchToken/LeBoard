import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { REF_UNRESOLVED } from '../shared/card-context';

// #384, narrowed by #597: only an unknown ref is refused; the context layout is not checked. Synthetic cards and objects only.
const two = (a = 'yes', b = 'no') => [{ id: a, label: a }, { id: b, label: b }];
const card = (parts: unknown[], extra: Record<string, unknown> = {}) => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Sample',
  ask: 'Two sample questions.', comesFrom: 'Goal: a sample.', standsNow: 'Part: a sample spec.', accepts: { text: true }, parts, ...extra });
const entry = (when?: string) => ({ type: 'figure', html: '<div class="v-box">Sample entry</div>', ...(when ? { when } : {}) });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'card-context-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  const app = createApi(service);
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'X-Master-Board-Input-Version': '2' };
  const identity = { provider: 'claude', parentSessionId: randomUUID(), toolUseId: 'synthetic-call' };
  return { root, service,
    publish: (id: string, html: string) => app.request('http://127.0.0.1:47831/artifact-api/publish', { method: 'POST', headers,
      body: JSON.stringify({ source: { provider: 'claude', sessionId: 'synthetic-worker', path: null }, input: { id, title: id, html, project: 'atlas', origin: 'work', reason: 'question', purpose: 'decide', needs: 'decide', topics: ['sandbox'], answers: 'Which rows stay?' } }) }),
    ask: (document: unknown) => app.request('http://127.0.0.1:47831/input-api/ask', { method: 'POST', headers, body: JSON.stringify({ identity, input: { requestId: randomUUID(), document } }) }),
    close: () => { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

test('the ask route refuses an unknown ref; a loose card context, an undrawn option and a wall of text post with no warning', async () => {
  const f = fixture();
  try {
    assert.equal((await f.publish('sample-entry-page', '<!doctype html><section data-mb-step="words"><p>Words.</p></section>')).status, 200);
    const files = join(f.root, 'files'); mkdirSync(files);
    writeFileSync(join(files, 'rules.md'), 'one\ntwo\nthree\n'); writeFileSync(join(files, 'concepts.csv'), 'concept,state\nA,seen\nB,never\n');
    const project = f.service.store.workProjects.create('Sample project', 'Synthetic.');
    const text = f.service.store.workProjects.addLink(project.id, { kind: 'file', ref: join(files, 'rules.md') }, 'owner');
    const csv = f.service.store.workProjects.addLink(project.id, { kind: 'file', ref: join(files, 'concepts.csv') }, 'owner');
    const expect = async (document: unknown, code: string | null, why?: RegExp) => {
      const response = await f.ask(document), body = await response.text();
      if (code === REF_UNRESOLVED) { assert.equal(response.status, 400, body); const json = JSON.parse(body); assert.equal(json.code, code, body); if (why) assert.match(json.error, why); }
      else { assert.notEqual(response.status, 400, body); assert.doesNotMatch(body, /QUESTION_|"warnings"/, body); }
      return body;
    };
    const parts = (context: unknown[]) => card([{ id: 'entry', ask: 'Words?', options: two(), context }, { id: 'b', ask: 'B?' }]);
    await expect(card([{ id: 'a', ask: 'A?' }, { id: 'b', ask: 'B?' }], { context: [{ type: 'text', md: 'Three numbered paragraphs about the wiki.' }] }), null);
    await expect(parts([entry(), entry('entry=yes')]), null);
    await expect(parts([entry(), entry('entry=yes'), entry('entry=no')]), null);
    // Refs: each kind resolves against the Board's own objects, and an unknown one is refused by name.
    await expect(parts([{ type: 'ref', kind: 'page-step', ref: 'sample-entry-page', range: 'words' }, { type: 'ref', kind: 'file-range', ref: `${project.id}/${text.linkId}`, range: '2-3' },
      { type: 'ref', kind: 'table-row', ref: `${project.id}/${csv.linkId}`, range: '2' }, { type: 'ref', kind: 'project', ref: project.id }]), null);
    await expect(parts([{ type: 'ref', kind: 'page-step', ref: 'sample-gone' }]), REF_UNRESOLVED, /part "entry" context\[0\]: ref page-step "sample-gone" names no Board page/);
    await expect(parts([{ type: 'ref', kind: 'page-step', ref: 'sample-entry-page', range: 'idea' }]), REF_UNRESOLVED, /names no step "idea" on that page/);
    // #395: a ref may pin a version. Version 2 adds the step "idea"; version 1 does not have it; version 3 does not exist.
    assert.equal((await f.publish('sample-entry-page', '<!doctype html><section data-mb-step="words"><p>Words.</p></section><section data-mb-step="idea"><p>Idea.</p></section>')).status, 200);
    await expect(parts([{ type: 'ref', kind: 'page-step', ref: 'sample-entry-page@1', range: 'words' }]), null);
    await expect(parts([{ type: 'ref', kind: 'page-step', ref: 'sample-entry-page@2', range: 'idea' }]), null);
    await expect(parts([{ type: 'ref', kind: 'page-step', ref: 'sample-entry-page', range: 'idea' }]), null);
    await expect(parts([{ type: 'ref', kind: 'page-step', ref: 'sample-entry-page@1', range: 'idea' }]), REF_UNRESOLVED, /names no step "idea" on version 1 of that page/);
    await expect(parts([{ type: 'ref', kind: 'page-step', ref: 'sample-entry-page@3' }]), REF_UNRESOLVED, /ref page-step "sample-entry-page@3" names version 3 of that page, which does not exist/);
    await expect(parts([{ type: 'ref', kind: 'page-step', ref: 'sample-gone@1' }]), REF_UNRESOLVED, /names no Board page/);
    await expect(parts([{ type: 'ref', kind: 'table-row', ref: `${project.id}/${csv.linkId}`, range: '9' }]), REF_UNRESOLVED, /names record 9; the table has 2/);
    await expect(parts([{ type: 'ref', kind: 'file-range', ref: `${project.id}/${randomUUID()}` }]), REF_UNRESOLVED, /names no file linked to that project/);
    await expect(parts([{ type: 'ref', kind: 'document', ref: 'sample-missing-notes' }]), REF_UNRESOLVED, /names no Library document/);
    await expect(parts([{ type: 'ref', kind: 'project', ref: 'sample-missing-project' }]), REF_UNRESOLVED, /names no project/);
    await expect(parts([{ type: 'ref', kind: 'ticket', ref: '#99999' }]), REF_UNRESOLVED, /names no Work ticket/);
    // A wall of text passes with no warning.
    await expect(parts([{ type: 'text', md: 'A sample sentence about the wiki. '.repeat(15) }]), null);
  } finally { f.close(); }
});
