import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { validateNativeDocument } from '../server/native-documents';

function fixture(source: string) {
  const root = mkdtempSync(join(tmpdir(), 'native-import-'));
  const question = { id: 'predict', title: 'Predict', prompt: 'What survives?', purpose: 'practice', intent: 'understanding', taskId: 'existing-task', context: 'An existing scenario', reference: 'Saved file', revealPolicy: 'review-only' };
  const manifest = { schema: 'master-board.artifact/1', id: 'fixture', title: 'Fixture', kind: 'explanation', summary: '', creator: null, links: [], conceptIds: [], questions: [question] };
  writeFileSync(join(root, 'source.html'), source);
  writeFileSync(join(root, 'artifact.json'), JSON.stringify(manifest));
  writeFileSync(join(root, 'diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 120"><text>Saved file</text></svg>');
  writeFileSync(join(root, 'note.txt'), 'Original local attachment');
  return { root, question, run() { return spawnSync('python3', [resolve('scripts/import-native-document.py'), '--source', join(root, 'source.html'), '--manifest', join(root, 'artifact.json'), '--output', join(root, 'out')], { encoding: 'utf8', timeout: 20_000 }); }, close() { rmSync(root, { recursive: true, force: true }); } };
}

test('HTML conversion preserves source prose, local media, anchors, code and unchanged question identity', () => {
  const source = `<html lang="en"><head><style>p{color:red}</style></head><body><h1>One document</h1><p class="lead">A saved file.</p><h2 id="storage">Storage</h2><p>See <a href="#storage">storage</a> and <a href="note.txt">the note</a>. x<sup>2</sup>, a<sub>1</sub>.</p><img src="diagram.svg" alt="A saved file"><pre>  first\n    second\n</pre><ul><li>Outer<ul><li>Nested</li></ul></li></ul><section><h3>Predict</h3><p>What survives?</p><textarea id="predict"></textarea></section><script>throw new Error('MUST_NOT_RUN')</script></body></html>`;
  const f = fixture(source);
  try {
    const result = f.run(); assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(readFileSync(join(f.root, 'out', 'artifact.json'), 'utf8'));
    assert.deepEqual(manifest.questions, [f.question]);
    assert.equal(manifest.title, 'One document');
    assert.equal(readFileSync(join(f.root, 'out', 'index.html'), 'utf8'), source);
    const doc = validateNativeDocument(JSON.parse(readFileSync(join(f.root, 'out', 'document.json'), 'utf8')), new Set(['document.json', 'index.html', 'diagram.svg', 'note.txt']), new Set(['predict']));
    assert.equal(doc.lead, 'A saved file.');
    assert.ok(doc.blocks.some(b => b.type === 'image' && b.width === 300 && b.height === 120));
    const text = doc.blocks.filter(b => b.type === 'text').map(b => b.markdown).join('\n');
    assert.match(text, /\]\(#s-storage\)/); assert.match(text, /\]\(asset:note.txt\)/);
    assert.match(text, /x\^\(2\)/); assert.match(text, /a\\_\(1\)/);
    assert.match(text, /  first\n    second/); assert.match(text, /- Outer\n  - Nested/);
    assert.doesNotMatch(text, /MUST_NOT_RUN|color:red/);
    assert.equal(doc.source?.coverage.sourceChars, doc.source?.coverage.placedChars);
  } finally { f.close(); }
});

test('conversion refuses unknown dynamic embeds and missing local media rather than dropping them', () => {
  for (const body of ['<iframe src="https://example.test"></iframe>', '<canvas></canvas>', '<img src="missing.svg" alt="missing">', '<figure class="fig" id="x">A figure</figure><script>Fig.create("x",{})</script>', '<div id="state">Initial</div><script>document.getElementById("state").textContent="Later state";</script>']) {
    const f = fixture('<h1>Fixture</h1>' + body);
    try { const result = f.run(); assert.notEqual(result.status, 0); assert.match(result.stderr, /adapter|Missing|No such file/); }
    finally { f.close(); }
  }
});

test('a changed source question does not inherit a reference or task identity from the previous scenario', () => {
  const f = fixture('<h1>Fixture</h1><section><h3>Predict</h3><p>What if the saved file is deleted?</p><textarea id="predict"></textarea></section>');
  try {
    const result = f.run(); assert.equal(result.status, 0, result.stderr);
    const question = JSON.parse(readFileSync(join(f.root, 'out', 'artifact.json'), 'utf8')).questions[0];
    assert.equal(question.reference, undefined); assert.notEqual(question.taskId, f.question.taskId);
  } finally { f.close(); }
});
