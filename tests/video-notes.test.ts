import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { timingOf } from '../server/video-notes';
import type { PageNote, VideoNoteAnchor } from '../shared/page-notes';
import type { ArtifactManifest } from '../shared/artifacts';

const maker = randomUUID();
const beats = [
  { id: 'intro', chapter: 'Start', start: 0, speech_end: 69, end: 72 },
  { id: 'hard-part', chapter: 'Deploy', start: 72, speech_end: 80, end: 85 },
  { id: 'result', chapter: 'Deploy', start: 85, speech_end: 89, end: 90 },
];
const vtt = 'WEBVTT\n\n00:00.000 --> 01:09.000\nBefore the change.\n\n01:12.000 --> 01:20.000\nThe hard part.\n\n01:25.000 --> 01:29.000\nAfter the change.\n';
// A small synthetic image; never a real screen capture.
const frame = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
function fixture(timing = true) {
  const home = mkdtempSync(join(tmpdir(), 'video-notes-')), bundle = join(home, 'bundle'); mkdirSync(bundle);
  writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
    { type: 'video', id: 'video', src: 'video.mp4', mime: 'video/mp4', width: 640, height: 360, duration: 90,
      captions: [{ src: 'captions.vtt', lang: 'en', label: 'English', default: true }], scenes: [{ id: 'deploy', title: 'Deploy scene', start: 70, end: 90 }] },
  ] }));
  writeFileSync(join(bundle, 'index.html'), `<html><body>${timing ? `<script id="timing" type="application/json">${JSON.stringify(beats)}</script>` : ''}</body></html>`);
  writeFileSync(join(bundle, 'video.mp4'), 'synthetic media bytes'); writeFileSync(join(bundle, 'captions.vtt'), vtt);
  const db = new BoardStore(join(home, 'board.sqlite'));
  const service = new BoardService({ home, dataDir: join(home, 'data'), demo: true, port: 47831,
    config: { sessionRoots: [], personal: { learningRoot: join(home, 'learning'), memoryRoot: join(home, 'memory'), agentsEnabled: false, liveRoles: [] } } } as never, db);
  const manifest: ArtifactManifest = { schema: 'master-board.artifact/1', id: 'synthetic-video', title: 'Synthetic video', kind: 'explanation', summary: 'Synthetic video context.',
    document: 'document.json', entry: 'index.html', creator: { provider: 'claude', nativeId: maker }, project: 'atlas', links: [], questions: [], conceptIds: [] };
  const artifact = service.artifacts.register(manifest, bundle).artifact;
  const sent: string[] = [];
  (service as any).sendQuestionAnswer = async (_to: string, text: string) => { sent.push(text); return { state: 'queued', code: null }; };
  const app = createApi(service);
  const input = (video: Partial<VideoNoteAnchor> = {}, patch = {}) => ({ requestId: randomUUID(), revision: artifact.revision, kind: 'comment', text: 'Explain this moment.',
    anchor: { video: { blockId: 'video', src: 'video.mp4', time: 72, frame, ...video } }, askAgent: true, ...patch });
  const post = (body: unknown, observer = false) => app.request(`/api/artifacts/${artifact.id}/notes${observer ? '?observer=1' : ''}`, { method: 'POST',
    headers: { Origin: 'http://127.0.0.1:47831', 'content-type': 'application/json', 'X-Master-Board-Action': 'local', ...(observer ? { cookie: 'mb_observer=1' } : {}) }, body: JSON.stringify(body) });
  return { service, artifact, manifest, bundle, sent, app, input, post, close() { db.close(); rmSync(home, { recursive: true, force: true }); } };
}

test('72 seconds uses the containing beat and neighbours from the requested revision, with a local still and link', async () => {
  const f = fixture();
  try {
    const raw = f.input({ beat: { ...beats[0], id: 'forged' }, captions: { before: [], current: [], after: [] } });
    const response = await f.post(raw); assert.equal(response.status, 200);
    const note = await response.json() as PageNote, video = note.anchor!.video!;
    assert.equal(video.beat?.id, 'hard-part'); assert.equal(video.beat?.chapter, 'Deploy');
    assert.deepEqual(video.captions, { before: [{ start: 0, end: 69, text: 'Before the change.' }], current: [{ start: 72, end: 80, text: 'The hard part.' }], after: [{ start: 85, end: 89, text: 'After the change.' }] });
    assert.equal(video.frame, frame); assert.equal(note.revision, f.artifact.revision);
    assert.match(f.sent[0], /At 72 seconds/); assert.ok(f.sent[0].includes(f.artifact.revision));
    assert.match(f.sent[0], /Still frame: http:\/\/127\.0\.0\.1:47831\/api\/page-notes\//);
    assert.match(f.sent[0], /Before the change/); assert.match(f.sent[0], /After the change/); assert.doesNotMatch(f.sent[0], /forged|base64/);
    const image = await f.app.request(`/api/page-notes/${note.id}/frame`); assert.equal(image.status, 200); assert.equal(image.headers.get('content-type'), 'image/png');
    assert.equal((await f.post(raw)).status, 200); assert.equal(f.sent.length, 1, 'retried saves never send twice');
  } finally { f.close(); }
});

test('speech silence belongs to its interval, exact boundaries select the following beat, gaps select no beat', async () => {
  const f = fixture();
  try {
    for (const [time, id] of [[71.999, 'intro'], [72, 'hard-part'], [84.999, 'hard-part'], [85, 'result'], [90, null]] as const) {
      const note = await f.service.addDocumentNote(f.artifact.id, f.input({ time, frame: null })); assert.equal(note.anchor?.video?.beat?.id ?? null, id);
    }
    assert.deepEqual(timingOf('<script id="timing">{"beats":' + JSON.stringify(beats) + '}</script>'), beats);
    assert.deepEqual(timingOf('<script id="timing">' + JSON.stringify([{ ...beats[0], end: 80 }, beats[1]]) + '</script>'), [], 'ambiguous overlapping data is not used');
    assert.deepEqual(timingOf('<script id="timing">alert(1)</script>'), []);
  } finally { f.close(); }
});

test('recordings without timing keep only the matching caption and a separately labelled scene; no frame is required', async () => {
  const f = fixture(false);
  try {
    const note = await f.service.addDocumentNote(f.artifact.id, f.input({ frame: null })), video = note.anchor!.video!;
    assert.equal(video.beat, null); assert.deepEqual(video.scene, { id: 'deploy', title: 'Deploy scene' });
    assert.deepEqual(video.captions, { before: [], current: [{ start: 72, end: 80, text: 'The hard part.' }], after: [] });
    assert.equal((await f.app.request(`/api/page-notes/${note.id}/frame`)).status, 404);
    assert.match(f.sent[0], /Still frame: unavailable/);
  } finally { f.close(); }
});

test('invalid times, cross-bundle sources and unknown revisions fail without saving; observer writes are refused', async () => {
  const f = fixture();
  try {
    for (const patch of [{ time: -1 }, { time: 91, duration: 9999 }, { src: '../elsewhere.mp4' }, { blockId: 'other' }]) assert.equal((await f.post(f.input(patch))).status, 400);
    assert.equal((await f.post(f.input({}, { revision: '0'.repeat(64) }))).status, 404);
    assert.equal((await f.post(f.input(), true)).status, 403);
    assert.equal(f.service.pageNotes.list(f.artifact.id, 'artifact').length, 0); assert.equal(f.sent.length, 0);
  } finally { f.close(); }
});

test('old video anchors remain immutable across revisions and corrections carry their own time and round', async () => {
  const f = fixture();
  try {
    const kept = await f.service.addDocumentNote(f.artifact.id, f.input({}, { askAgent: false }));
    writeFileSync(join(f.bundle, 'index.html'), '<script id="timing">' + JSON.stringify(beats.map(b => ({ ...b, id: `new-${b.id}` }))) + '</script>');
    const latest = f.service.artifacts.register(f.manifest, f.bundle).artifact;
    assert.notEqual(latest.revision, kept.revision);
    await f.service.sendPageNote(kept.id);
    assert.match(f.sent[0], /"id":"hard-part"/); assert.doesNotMatch(f.sent[0], /new-hard-part/); assert.doesNotMatch(f.sent[0], /the latest/, 'an old anchor is not labelled as the latest video');
    const correction = await f.service.agentPageNotes({ provider: 'claude', sessionId: maker }, { action: 'note', store: 'artifact', pageId: f.artifact.id,
      requestId: randomUUID(), revision: kept.revision, kind: 'evolution', text: 'A synthetic correction.', video: { blockId: 'video', src: 'video.mp4', time: 72, correctionRound: 2 } }) as PageNote;
    assert.equal(correction.revision, kept.revision); assert.equal(correction.anchor?.video?.correctionRound, 2);
    assert.deepEqual(f.service.pageNotes.get(kept.id).anchor, kept.anchor);
  } finally { f.close(); }
});
