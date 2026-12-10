import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { ARTIFACT_CONTENT_ADDRESS, startArtifactContent } from '../server/artifact-content';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'artifact-origin-'));
  const bundle = join(root, 'bundle');
  mkdirSync(bundle);
  writeFileSync(join(bundle, 'index.html'), '<h1>Interactive document</h1><button>Try a step</button>');
  writeFileSync(join(bundle, 'clip.mp4'), 'synthetic-video-bytes');
  writeFileSync(join(bundle, 'captions.vtt'), 'WEBVTT\n\n00:00.000 --> 00:01.000\nSynthetic caption\n');
  const db = new BoardStore(':memory:');
  const store = new ArtifactStore(db.db, { home: root, dataDir: root, port: 47831, demo: true, config: { sessionRoots: [] } });
  store.register({ schema: 'master-board.artifact/1', id: 'origin-fixture', title: 'Fixture', kind: 'demo', summary: '', entry: 'index.html', creator: null, links: [], conceptIds: [], questions: [] }, bundle);
  return { root, store, close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('an open tab can keep the same artifact URL and frame policy after a server restart', async () => {
  const f = fixture();
  let server: Awaited<ReturnType<typeof startArtifactContent>> | undefined;
  try {
    server = await startArtifactContent(f.store);
    const original = f.store.detail('origin-fixture').contentUrl!;
    const allowedOrigin = new URL(original).origin;
    const saved = JSON.parse(readFileSync(join(f.root, ARTIFACT_CONTENT_ADDRESS), 'utf8'));
    assert.equal(saved.port, Number(new URL(original).port));
    const before = await fetch(original);
    const policy = before.headers.get('Content-Security-Policy');
    assert.match(await before.text(), /Interactive document/);
    await server.close(); server = undefined;

    server = await startArtifactContent(f.store);
    assert.equal(f.store.detail('origin-fixture').contentUrl, original);
    assert.equal(f.store.contentOrigin, allowedOrigin);
    const after = await fetch(original);
    assert.equal(after.status, 200);
    assert.equal(after.headers.get('Content-Security-Policy'), policy);
    assert.match(policy!, /sandbox allow-scripts; frame-ancestors http:\/\/127\.0\.0\.1:47831/);
    assert.doesNotMatch(policy!, /allow-same-origin/);
    assert.match(await after.text(), /Interactive document/);

    const video = await fetch(original.replace('index.html', 'clip.mp4'), { headers: { Range: 'bytes=2-6' } });
    assert.equal(video.status, 206);
    assert.equal(await video.text(), 'nthet');
    assert.equal((await fetch(original.replace('index.html', 'missing.html'))).status, 404);
    const captions=original.replace('index.html','captions.vtt');
    const reader=await fetch(captions,{headers:{Origin:'http://127.0.0.1:47831'}});
    assert.equal(reader.headers.get('Access-Control-Allow-Origin'),'http://127.0.0.1:47831');
    assert.match(await reader.text(),/Synthetic caption/);
    for(const origin of ['null','https://unrelated.example']){
      const denied=await fetch(captions,{headers:{Origin:origin}});
      assert.equal(denied.headers.get('Access-Control-Allow-Origin'),null);
      await denied.arrayBuffer();
    }
  } finally { await server?.close(); f.close(); }
});

test('a second content server cannot silently replace a saved origin or its active owner', async () => {
  const f = fixture();
  let server: Awaited<ReturnType<typeof startArtifactContent>> | undefined;
  try {
    server = await startArtifactContent(f.store);
    const original = f.store.detail('origin-fixture').contentUrl!;
    const saved = readFileSync(join(f.root, ARTIFACT_CONTENT_ADDRESS), 'utf8');
    await assert.rejects(startArtifactContent(f.store), /could not bind its saved port/);
    assert.equal(readFileSync(join(f.root, ARTIFACT_CONTENT_ADDRESS), 'utf8'), saved);
    assert.equal((await fetch(original)).status, 200);
  } finally { await server?.close(); f.close(); }
});

test('an invalid saved content port is rejected without changing its configuration', async () => {
  const f = fixture();
  try {
    const path = join(f.root, ARTIFACT_CONTENT_ADDRESS);
    for (const port of [0, -1, 65536, '8080', 47831]) {
      const saved = JSON.stringify({ schema: 1, port });
      writeFileSync(path, saved);
      await assert.rejects(async () => startArtifactContent(f.store), /Invalid saved artifact content address/);
      assert.equal(readFileSync(path, 'utf8'), saved);
    }
  } finally { f.close(); }
});
