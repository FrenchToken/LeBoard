import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { NativeDocumentTool, NativeDocumentError } from '../server/native-document-tool';
import { documentTool } from '../scripts/document-tools.mjs';
import { boardTools } from '../scripts/board-tools.mjs';
import { INPUT_TOOL_NAMES } from '../scripts/install-input-tools.mjs';

const tutor = 'aaaaaaaa-1111-4111-8111-111111111111', other = 'bbbbbbbb-2222-4222-8222-222222222222';
const figure = '<!doctype html><html><body><input type="range" min="1" max="20" value="5"><script>document.querySelector("input").oninput=e=>document.title=e.target.value</script></body></html>';
const doc = (extra: object[] = []) => ({
  schema: 'master-board.document/1', lang: 'en', lead: 'What a sample eval measures.',
  blocks: [
    { type: 'heading', id: 'measure', level: 2, text: '1. What an eval measures' },
    { type: 'text', id: 'measure-text', markdown: 'An eval is a fixed set of tasks and a scoring rule.' },
    { type: 'heading', id: 'pass-at-k', level: 2, text: '2. pass@k' },
    { type: 'interactive', id: 'k-figure', entry: 'figures/k.html', title: 'pass@k against k', minHeight: 160, maxHeight: 400, fallback: { text: 'pass@k rises with k.' } },
    { type: 'heading', id: 'judges', level: 2, text: '3. Judges' },
    { type: 'text', id: 'judges-text', markdown: 'A judge model scores free text.' },
    { type: 'heading', id: 'contamination', level: 2, text: '4. Contamination' },
    { type: 'text', id: 'contamination-text', markdown: 'A task seen in training inflates the score.' },
    ...extra,
  ],
});
const claude = { provider: 'claude' as const, sessionId: tutor };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'native-document-tool-'));
  const db = new BoardStore(':memory:');
  const store = new ArtifactStore(db.db, { home: root, dataDir: root, port: 47831, demo: true, config: { sessionRoots: [] } } as never);
  const tool = new NativeDocumentTool(store);
  const publish = (extra: Record<string, unknown> = {}) => tool.handle({ action: 'publish', title: 'Wiki · Evals', project: 'learning', topics: ['evals'], document: doc(), assets: [{ path: 'figures/k.html', text: figure }], ...extra }, claude) as { id: string; revision: string; changed: boolean };
  return { root, store, tool, publish, close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}
const code = (fn: () => unknown, expected: string) => assert.throws(fn, (error: unknown) => error instanceof NativeDocumentError && error.code === expected);

test('publish registers a native document through the registry, with its creator and one record per section', () => {
  const f = fixture();
  try {
    const receipt = f.publish();
    assert.equal(receipt.id, 'wiki-evals');
    assert.equal(receipt.changed, true);
    const summary = f.store.summary('wiki-evals');
    assert.deepEqual([summary.format, summary.title, summary.project, summary.purpose, summary.creator?.nativeId], ['document', 'Wiki · Evals', 'learning', 'teach', tutor]);
    assert.equal(summary.boardDocument, true, 'marked as a board_document document');
    const imported = join(f.root, 'imported');
    mkdirSync(imported, { recursive: true });
    writeFileSync(join(imported, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'text', id: 'x', markdown: 'Imported.' }] }));
    f.store.register({ schema: 'master-board.artifact/1', id: 'imported-course', title: 'Imported', kind: 'course', summary: '', document: 'document.json', creator: null, links: [], conceptIds: [], questions: [] }, imported);
    assert.equal(f.store.summary('imported-course').boardDocument, undefined, 'a CLI-registered document is not marked');
    const detail = f.store.detail('wiki-evals');
    assert.equal(detail.document?.blocks.length, 8);
    const edits = f.tool.sectionEdits('wiki-evals');
    assert.deepEqual(Object.keys(edits).sort(), ['contamination', 'judges', 'measure', 'pass-at-k']);
    assert.deepEqual(edits.measure.by, { provider: 'claude', sessionId: `claude:${tutor}` });
    const read = f.tool.handle({ action: 'get', id: 'wiki-evals' }, claude) as { revision: string; sections: { id: string }[] };
    assert.equal(read.revision, receipt.revision);
    assert.equal(read.sections.length, 4);
  } finally { f.close(); }
});

test('the schema refuses bad documents, script outside interactive blocks and remote loads', () => {
  const f = fixture();
  try {
    code(() => f.publish({ document: { schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'text', id: 'x', markdown: '# A heading in text' }] }, assets: [] }), 'DOCUMENT_ASSET');
    code(() => f.publish({ document: { schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'paragraph', id: 'x', text: 'no' }] }, assets: [] }), 'DOCUMENT_SCHEMA');
    code(() => f.publish({ document: { ...doc(), blocks: [...doc().blocks, { type: 'text', id: 'raw', markdown: 'Run <script>alert(1)</script>' }] } }), 'DOCUMENT_ASSET');
    code(() => f.publish({ assets: [{ path: 'figures/k.html', text: figure }, { path: 'lib/app.js', text: 'alert(1)' }] }), 'DOCUMENT_ASSET');
    code(() => f.publish({ assets: [{ path: 'figures/k.html', text: figure }, { path: 'page.html', text: '<p>loose page</p>' }] }), 'DOCUMENT_ASSET');
    code(() => f.publish({ assets: [{ path: 'figures/k.html', text: '<script src="https://cdn.example.org/x.js"></script>' }] }), 'DOCUMENT_ASSET');
    code(() => f.publish({ assets: [] }), 'DOCUMENT_ASSET');
    code(() => f.publish({ document: { schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'question', id: 'q', questionId: 'q1' }] }, assets: [] }), 'DOCUMENT_SCHEMA');
    code(() => f.tool.handle({ action: 'publish', title: 'Bad project', project: 'BAD SLUG!', document: doc() }, claude), 'DOCUMENT_INPUT');
    assert.equal(f.store.list().length, 0, 'nothing registered');
  } finally { f.close(); }
});

test('a second publish needs the revision it read; a stale one is refused', () => {
  const f = fixture();
  try {
    const first = f.publish();
    code(() => f.publish(), 'DOCUMENT_EXISTS');
    code(() => f.publish({ expectedRevision: 'f'.repeat(64) }), 'DOCUMENT_STALE');
    const changed = doc(); (changed.blocks[5] as { markdown: string }).markdown = 'A judge model scores free text against a rubric.';
    const second = f.publish({ document: changed, expectedRevision: first.revision });
    assert.notEqual(second.revision, first.revision);
    code(() => f.publish({ expectedRevision: first.revision }), 'DOCUMENT_STALE');
  } finally { f.close(); }
});

test('section replaces one section only, records its caller, and refuses a stale revision', () => {
  const f = fixture();
  try {
    const first = f.publish();
    const before = f.tool.sectionEdits('wiki-evals');
    const updated = f.tool.handle({ action: 'section', id: 'wiki-evals', sectionId: 'judges', expectedRevision: first.revision,
      blocks: [{ type: 'text', id: 'judges-text', markdown: 'A judge model scores free text. Check it against human labels.' }] }, { provider: 'codex', sessionId: other }) as { revision: string; changed: boolean; section: string };
    assert.equal(updated.changed, true);
    assert.equal(updated.section, 'judges');
    const blocks = f.store.detail('wiki-evals').document!.blocks;
    assert.equal(blocks.length, 8);
    assert.equal((blocks[4] as { text: string }).text, '3. Judges', 'the heading stays when blocks do not start with it');
    assert.match((blocks[5] as { markdown: string }).markdown, /human labels/);
    assert.equal((blocks[7] as { markdown: string }).markdown, 'A task seen in training inflates the score.', 'other sections unchanged');
    assert.deepEqual(f.store.revision('wiki-evals').files.map(file => file.path), ['document.json', 'figures/k.html'], 'the figure is carried over');
    const edits = f.tool.sectionEdits('wiki-evals');
    assert.deepEqual(edits.judges.by, { provider: 'codex', sessionId: `codex:${other}` });
    assert.deepEqual(edits.measure, before.measure, 'an untouched section keeps its record');
    code(() => f.tool.handle({ action: 'section', id: 'wiki-evals', sectionId: 'judges', expectedRevision: first.revision, blocks: [{ type: 'text', id: 'judges-text', markdown: 'Late write.' }] }, claude), 'DOCUMENT_STALE');
    code(() => f.tool.handle({ action: 'section', id: 'wiki-evals', sectionId: 'missing', expectedRevision: updated.revision, blocks: [{ type: 'text', id: 'x', markdown: 'x' }] }, claude), 'DOCUMENT_SECTION_NOT_FOUND');
    code(() => f.tool.handle({ action: 'section', id: 'wiki-evals', sectionId: 'judges', expectedRevision: updated.revision, blocks: [{ type: 'heading', id: 'other', level: 2, text: 'Other' }] }, claude), 'DOCUMENT_SECTION_HEADING');
    code(() => f.tool.handle({ action: 'section', id: 'wiki-evals', sectionId: 'judges', expectedRevision: updated.revision, blocks: [{ type: 'text', id: 'measure-text', markdown: 'Duplicate id.' }] }, claude), 'DOCUMENT_SCHEMA');
    const renamed = f.tool.handle({ action: 'section', id: 'wiki-evals', sectionId: 'judges', expectedRevision: updated.revision,
      blocks: [{ type: 'heading', id: 'judges', level: 2, text: '3. Model judges' }, { type: 'text', id: 'judges-text', markdown: 'Renamed.' }] }, claude) as { revision: string };
    assert.equal((f.store.detail('wiki-evals').document!.blocks[4] as { text: string }).text, '3. Model judges');
    assert.notEqual(renamed.revision, updated.revision);
  } finally { f.close(); }
});

test('the owner edits a text section from the revision he read; a stale save returns the current text', () => {
  const f = fixture();
  try {
    const first = f.publish();
    const saved = f.tool.ownerSection('wiki-evals', 'measure', { markdown: 'An eval: fixed tasks, one scoring rule.\n\nSame tasks for every model.', expectedRevision: first.revision });
    assert.equal(saved.changed, true);
    assert.equal(saved.sectionEdits.measure.owner, true);
    assert.equal(saved.sectionEdits.measure.by, null);
    const blocks = f.store.detail('wiki-evals').document!.blocks;
    assert.equal((blocks[1] as { id: string; markdown: string }).id, 'measure-text');
    assert.match((blocks[1] as { markdown: string }).markdown, /Same tasks/);
    assert.throws(() => f.tool.ownerSection('wiki-evals', 'measure', { markdown: 'Late.', expectedRevision: first.revision }),
      (error: unknown) => error instanceof NativeDocumentError && error.code === 'DOCUMENT_STALE' && /Same tasks/.test(String(error.detail.theirs)) && error.detail.revision === saved.revision);
    code(() => f.tool.ownerSection('wiki-evals', 'pass-at-k', { markdown: 'Text over a figure.', expectedRevision: saved.revision }), 'DOCUMENT_SECTION_NOT_TEXT');
  } finally { f.close(); }
});

test('the MCP tool is listed, installed, and the helper sends the assets as bytes with the caller', async () => {
  assert.ok(boardTools().some(tool => tool.name === 'board_document'));
  assert.ok(INPUT_TOOL_NAMES.includes('board_document'));
  assert.match(documentTool.description, /board_publish_artifact only for a one-off interactive figure page or a decision mock-up/);
  const root = mkdtempSync(join(tmpdir(), 'native-document-helper-'));
  const received: any[] = [];
  const server = createServer((req, res) => {
    let body = ''; req.on('data', chunk => body += chunk);
    req.on('end', () => { received.push({ path: req.url, body: JSON.parse(body) }); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ id: 'wiki-evals', revision: 'a'.repeat(64), changed: true })); });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  const config = join(root, 'input-tool.json'), file = join(root, 'k.html');
  writeFileSync(config, JSON.stringify({ url: `http://127.0.0.1:${port}`, token: 'a'.repeat(64) }));
  writeFileSync(file, figure);
  const child = spawn(process.execPath, ['scripts/human-input.mjs', '--config', config], { env: { ...process.env, CLAUDE_CODE_SESSION_ID: tutor } });
  try {
    const replies: any[] = []; let buffer = '';
    child.stdout.on('data', chunk => { buffer += chunk; let i; while ((i = buffer.indexOf('\n')) >= 0) { replies.push(JSON.parse(buffer.slice(0, i))); buffer = buffer.slice(i + 1); } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'board_document', _meta: { 'claudecode/toolUseId': 'toolu_1' },
      arguments: { action: 'publish', title: 'Wiki · Evals', project: 'learning', document: doc(), assets: [{ path: 'figures/k.html', filePath: file }] } } }) + '\n');
    for (let i = 0; i < 100 && !replies.length; i++) await new Promise(r => setTimeout(r, 30));
    assert.equal(JSON.parse(replies[0].result.content[0].text).id, 'wiki-evals');
    assert.equal(received[0].path, '/artifact-api/document');
    assert.deepEqual(received[0].body.source, { provider: 'claude', sessionId: tutor });
    assert.equal(Buffer.from(received[0].body.input.assets[0].base64, 'base64').toString('utf8'), figure);
    assert.equal(received[0].body.input.assets[0].filePath, undefined);
  } finally { child.kill(); server.close(); rmSync(root, { recursive: true, force: true }); }
});
