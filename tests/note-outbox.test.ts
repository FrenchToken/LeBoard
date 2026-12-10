import { useSyntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BoardStore } from '../server/store';
import { PageNotes } from '../server/page-notes';
import { NoteOutbox } from '../server/note-outbox';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import type { NoteDelivery, PageNote } from '../shared/page-notes';
import type { NoteRoute } from '../server/note-routing';

const ownerA = `claude:${randomUUID()}`, ownerB = `claude:${randomUUID()}`;
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'note-outbox-')), path = join(home, 'test.sqlite');
  let db: BoardStore, notes: PageNotes, outbox: NoteOutbox;
  const sent: { to: string; text: string; id: string; at: string }[] = [];
  let send: (to: string) => Promise<{ state: NoteDelivery['state']; code: string | null }> = async () => ({ state: 'queued', code: null });
  let route: (note: PageNote) => NoteRoute = note => ({ to: note.pageId === 'three' ? ownerB : ownerA, via: 'creator', owner: null });
  let privatePage = false;
  let transportStatus: {state: NoteDelivery['state']; code:string|null}|null = null;
  const open = () => {
    db = new BoardStore(path); notes = new PageNotes(db.db);
    outbox = new NoteOutbox(db.db, notes, {
      resolve: async note => note.pageId === 'private' || privatePage ? null : { target: { store: note.store, id: note.pageId, title: `Synthetic ${note.pageId}`, url: `http://127.0.0.1:47831/bibliotheque/${note.pageId}`,
        latest: note.revision ?? String(note.pageVersion), creator: ownerA }, route: route(note) },
      status: () => transportStatus,
      send: async (to, text, id, at) => { sent.push({ to, text, id, at }); return send(to); },
    }, 'http://127.0.0.1:47831');
  }; open();
  const add = (pageId = 'one', patch: Record<string, unknown> = {}, artifact = false) => {
    const kept = patch.askAgent === false || patch.kind === 'highlight';
    const note = notes.create(pageId, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: `Synthetic words ${notes.list(pageId).length}`, askAgent: !kept, ...patch },
      { kind: 'owner' }, artifact ? { store: 'artifact', revision: 'a'.repeat(64) } : undefined);
    if (!kept && patch.askAgent === undefined) notes.setDelivery(note.id, { to: route(note).to ?? ownerA, state: 'blocked', code: 'NATIVE_BUSY' });
    return note;
  };
  return { home, sent, add, get notes() { return notes; }, get outbox() { return outbox; }, get db() { return db; },
    setSend(next: typeof send) { send = next; }, setRoute(next: typeof route) { route = next; }, setStatus(next: typeof transportStatus) { transportStatus = next; }, hide() { privatePage = true; },
    reopen() { db.close(); open(); }, close() { db.close(); rmSync(home, { recursive: true, force: true }); } };
}

test('seven kept comments on three entries form two messages, with exact version, anchor, words and times', async () => {
  const f = fixture();
  try {
    const notes = [f.add(), f.add(), f.add('two'), f.add('two'), ...Array.from({ length: 3 }, (_, i) => f.add('three', { text: `Synthetic video question ${i}`,
      anchor: { video: { blockId: 'video', src: 'video.mp4', time: 72, beat: { id: 'hard-part', chapter: 'Deploy', start: 72, speech_end: 80, end: 85 }, captions: { before: [], current: [{ start: 72, end: 80, text: 'Synthetic caption.' }], after: [] } } } }, true))];
    assert.equal((await f.outbox.snapshot()).count, 7); assert.equal((await f.outbox.snapshot()).pages, 3);
    const id = randomUUID(), result = await f.outbox.send(id);
    assert.equal(f.sent.length, 2); assert.deepEqual(f.sent.map(s => s.to), [ownerA, ownerB]);
    assert.match(f.sent[0].text, /4 comments on 2 pages/); assert.match(f.sent[1].text, /3 comments on 1 page/);
    for (const n of notes) { const text = f.sent.find(s => s.to === (n.pageId === 'three' ? ownerB : ownerA))!.text; assert.ok(text.includes(n.text)); assert.ok(text.includes(n.createdAt)); assert.ok(text.includes(n.id)); }
    assert.match(f.sent[1].text, /"hard-part"/); assert.match(f.sent[1].text, /Synthetic caption/); assert.ok(f.sent[1].text.includes('a'.repeat(64)));
    assert.equal((await f.outbox.snapshot()).count, 0); assert.ok(result.receipts.every(r => r.state === 'queued'));
    assert.ok(notes.every(n => f.notes.get(n.id).askAgent));
    await f.outbox.send(id); assert.equal(f.sent.length, 2);
    f.add(); await f.outbox.send(id); assert.equal(f.sent.length, 2, 'a repeated batch cannot collect a newer comment');
    assert.equal((await f.outbox.snapshot()).count, 1);
  } finally { f.close(); }
});

test('Send now, bare highlights, resolved threads, agent notes and private entries do not enter a batch', async () => {
  const f = fixture();
  try {
    const single = f.add('one', { askAgent: true }); f.notes.setDelivery(single.id, { to: ownerA, state: 'queued', code: null });
    const keptPrivate = f.add('one', { askAgent: false, text: 'Kept private note.' });
    const highlight = f.add('one', { kind: 'highlight', text: '', anchor: { selector: { exact: 'Synthetic passage' } } });
    const closed = f.add(); f.notes.setStatus(closed.id, { status: 'resolved' });
    f.add('one', { kind: 'reply', replyTo: closed.id, text: 'A kept reply on a closed thread.' });
    f.notes.create('one', { requestId: randomUUID(), pageVersion: 1, kind: 'good-to-know', text: 'Agent words.' }, { kind: 'agent', provider: 'claude', sessionId: ownerA, name: 'Synthetic writer' });
    f.add('private'); const kept = f.add('one', { kind: 'reply', replyTo: highlight.id, text: 'A human follow-up to a highlight.' });
    const snapshot = await f.outbox.snapshot(); assert.deepEqual(snapshot.items.map(i => i.note.id), [kept.id]);
    await f.outbox.send(randomUUID()); assert.equal(f.sent.length, 1); assert.match(f.sent[0].text, /A human follow-up/); assert.doesNotMatch(f.sent[0].text, /Agent words|private/);
    assert.equal(f.notes.get(single.id).batchId, null); assert.equal(f.notes.get(keptPrivate.id).batchId, null);
  } finally { f.close(); }
});

test('failed destination remains with its reason; retry sends only that destination and never a successful one', async () => {
  const f = fixture();
  try {
    f.add(); const failed = f.add('three');
    f.setSend(async to => to === ownerB ? { state: 'blocked', code: 'NATIVE_BUSY' } : { state: 'queued', code: null });
    const batch = await f.outbox.send(randomUUID());
    const snapshot = await f.outbox.snapshot(); assert.equal(snapshot.count, 1); assert.equal(snapshot.items[0].note.id, failed.id); assert.equal(snapshot.items[0].reason, 'NATIVE_BUSY');
    assert.throws(() => f.notes.askAgentLater(failed.id, { kind: 'owner' }), /NOTE_BATCH_PENDING/);
    f.setSend(async () => ({ state: 'delivered', code: null })); await f.outbox.retry(batch.id);
    assert.deepEqual(f.sent.map(s => s.to), [ownerA, ownerB, ownerB]); assert.deepEqual(f.sent[1], f.sent[2], 'retry retains destination, words, request id and sent time');
    assert.equal((await f.outbox.snapshot()).count, 0);
  } finally { f.close(); }
});

test('concurrent batches claim comments once; the same request returns one batch while admission is in flight', async () => {
  const f = fixture(); let release!: () => void;
  try {
    const note = f.add(), gate = new Promise<void>(done => release = done);
    f.setSend(async () => { await gate; return { state: 'queued', code: null }; });
    const id = randomUUID(), a = f.outbox.send(id), b = f.outbox.send(id), other = f.outbox.send(randomUUID());
    assert.equal(a, b);
    await new Promise(done => setTimeout(done, 30)); assert.equal(f.sent.length, 1);
    assert.throws(() => f.notes.askAgentLater(note.id, { kind: 'owner' }), /NOTE_BATCH_PENDING/);
    release(); await Promise.all([a, b, other]); assert.equal(f.sent.length, 1);
  } finally { release?.(); f.close(); }
});

test('unknown sends are never replayed by explicit retry or restart, and frozen words survive later edits', async () => {
  const f = fixture();
  try {
    const note = f.add(); f.setSend(async () => { throw Error('Synthetic connection loss'); });
    const batch = await f.outbox.send(randomUUID()); assert.equal(batch.receipts[0].state, 'uncertain');
    f.notes.edit(note.id, { text: 'Edited after Send.' }, { kind: 'owner' });
    f.reopen(); await f.outbox.resume(); await f.outbox.retry(batch.id); assert.equal(f.sent.length, 1);
    const pending = await f.outbox.snapshot(); assert.equal(pending.items[0].note.text, note.text); assert.equal(pending.items[0].state, 'uncertain');
  } finally { f.close(); }
});

for (const provider of ['claude', 'codex'] as const) test(`restart keeps a ${provider} destination pinned after interrupted admission`, async () => {
  const f = fixture();
  try {
    f.setRoute(() => ({ to: `${provider}:${ownerA.slice(7)}`, via: 'creator', owner: null }));
    const note = f.add(), id = randomUUID(); await f.outbox.send(id);
    const row = f.db.db.prepare('SELECT payload FROM note_batches WHERE id=?').get(id) as { payload: string };
    const batch = JSON.parse(row.payload); batch.destinations[0].state = 'sending';
    f.db.db.prepare('UPDATE note_batches SET payload=? WHERE id=?').run(JSON.stringify(batch), id);
    f.notes.edit(note.id, { text: 'Edited after the interrupted send.' }, { kind: 'owner' });
    f.add('two'); f.setRoute(() => ({ to: ownerB, via: 'owner', owner: 'atlas' })); f.reopen();
    await f.outbox.resume();
    if (provider === 'codex') { assert.equal(f.sent.length, 1); assert.equal((await f.outbox.snapshot()).items.find(i => i.note.id === note.id)?.state, 'uncertain'); }
    else { assert.equal(f.sent.length, 2); assert.deepEqual(f.sent[0], f.sent[1]); }
    assert.equal((await f.outbox.snapshot()).items.filter(i => i.batchId === null).length, 1, 'new comments belong to a later batch');
  } finally { f.close(); }
});

test('an unavailable owner can be assigned before explicit retry; privacy changes hide saved batch previews and packets', async () => {
  const f = fixture();
  try {
    f.add(); f.setRoute(() => ({ to: null, owner: 'atlas', code: 'NOTE_OWNER_NOT_FOUND' }));
    const batch = await f.outbox.send(randomUUID()); assert.equal(f.sent.length, 0); assert.equal((await f.outbox.snapshot()).items[0].reason, 'NOTE_OWNER_NOT_FOUND');
    f.setRoute(() => ({ to: ownerA, via: 'owner', owner: 'atlas' })); await f.outbox.retry(batch.id); assert.equal(f.sent.length, 1);
    const packet = await f.outbox.context(batch.id, batch.receipts[0].id); assert.equal(packet.comments.length, 1);
    f.hide(); assert.equal((await f.outbox.snapshot()).receipts.length, 0);
    await assert.rejects(f.outbox.context(batch.id, batch.receipts[0].id), /NOTE_BATCH_NOT_FOUND/);
  } finally { f.close(); }
});

test('large batches keep one bounded native message and expose every full comment in a frozen local packet', async () => {
  const f = fixture();
  try {
    for (let i = 0; i < 7; i++) f.add('one', { text: String(i).repeat(8000) });
    const batch = await f.outbox.send(randomUUID()); assert.equal(f.sent.length, 1); assert.ok(f.sent[0].text.length < 32_000);
    const packet = await f.outbox.context(batch.id, batch.receipts[0].id); assert.equal(packet.comments.length, 7); assert.ok(packet.comments.every(p => p.note.text.length === 8000));
  } finally { f.close(); }
});

test('outbox APIs reject observers and foreign writes; a stable send request never includes later notes', async () => {
  const home = mkdtempSync(join(tmpdir(), 'note-outbox-api-')), db = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, demo: true, port: 47831, config: { sessionRoots: [] } } as never, db);
  try {
    service.pages.publish({ id: 'synthetic', title: 'Synthetic public page', project: 'master-board', purpose: 'explain', origin: 'work', html: '<p>Synthetic prose.</p>' }, { provider: 'claude', sessionId: randomUUID(), path: null });
    const note = await service.addPageNote('synthetic', { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Synthetic blocked question.', askAgent: true }); service.pageNotes.setDelivery(note.id, { to: ownerA, state: 'blocked', code: 'NATIVE_BUSY' });
    const app = createApi(service), body = JSON.stringify({ requestId: randomUUID() });
    assert.equal((await app.request('/api/note-outbox')).status, 200);
    assert.equal((await app.request('/api/note-outbox/send', { method: 'POST', body })).status, 403);
    const headers = { Origin: 'http://127.0.0.1:47831', 'content-type': 'application/json', 'X-Master-Board-Action': 'local' };
    assert.equal((await app.request('/api/note-outbox/send?observer=1', { method: 'POST', headers: { ...headers, cookie: 'mb_observer=1' }, body })).status, 403);
    const sent = await app.request('/api/note-outbox/send', { method: 'POST', headers, body }); assert.equal(sent.status, 200);
    assert.ok(service.pageNotes.get(note.id).batchId);
    assert.deepEqual(await (await app.request('/api/note-outbox/send', { method: 'POST', headers, body })).json(), await sent.json());
  } finally { db.close(); rmSync(home, { recursive: true, force: true }); }
});


test('queued destinations become delivered only from a native receipt; later failures return to the outbox without replay', async () => {
  const f=fixture();
  try {
    const note=f.add(), batch=await f.outbox.send(randomUUID());
    f.setStatus({state:'uncertain',code:'NATIVE_EXTERNAL_WRITER'});
    const failed=await f.outbox.snapshot();assert.equal(failed.count,1);assert.equal(failed.items[0].note.id,note.id);assert.equal(failed.receipts[0].state,'uncertain');
    await f.outbox.retry(batch.id);assert.equal(f.sent.length,1);
    f.setStatus(null);f.add('three');const next=await f.outbox.send(randomUUID());
    f.setStatus({state:'delivered',code:null});
    const snapshot=await f.outbox.snapshot();assert.equal(snapshot.receipts.find(r=>r.batchId===next.id)?.state,'delivered');
    assert.equal(snapshot.receipts.find(r=>r.batchId===batch.id)?.state,'delivered','a later receipt reconciles an uncertain send without replay');
  } finally {f.close();}
});

test('retrying one failed destination leaves a different failed destination untouched', async () => {
  const f=fixture();
  try {
    f.add();f.add('three');f.setSend(async()=>({state:'blocked',code:'NATIVE_BUSY'}));
    const batch=await f.outbox.send(randomUUID());f.setSend(async()=>({state:'queued',code:null}));
    await f.outbox.retry(batch.id,batch.receipts[0].id);assert.equal(f.sent.length,3);
    const snapshot=await f.outbox.snapshot();assert.equal(snapshot.count,1);assert.equal(snapshot.items[0].destination,ownerB);
  } finally {f.close();}
});


test('the service excludes a privately filed page from counts, previews, destinations and bulk Send', async () => {
  const home=mkdtempSync(join(tmpdir(),'private-note-outbox-')),db=new BoardStore(':memory:');
  const service=new BoardService({home,dataDir:home,demo:true,port:47831,config:{sessionRoots:[]}} as never,db);
  try {
    service.pages.publish({id:'synthetic-private',title:'Synthetic personal page',project:'master-board',purpose:'explain',origin:'work',html:'<p>Synthetic prose.</p>'},{provider:'claude',sessionId:randomUUID(),path:null});
    service.catalogueFacts.merge('page:synthetic-private',{space:'private',source:'owner'});
    const note=await service.addPageNote('synthetic-private',{requestId:randomUUID(),pageVersion:1,kind:'comment',text:'A synthetic personal comment.'});
    const snapshot=await service.noteOutbox.snapshot();assert.equal(snapshot.count,0);assert.deepEqual(snapshot.byPage,[]);assert.deepEqual(snapshot.receipts,[]);
    const batch=await service.noteOutbox.send(randomUUID());assert.deepEqual(batch.receipts,[]);assert.equal(service.pageNotes.get(note.id).askAgent,false);
  } finally {db.close();rmSync(home,{recursive:true,force:true});}
});


test('a definite refusal cannot be retried into a page that became private after the first attempt', async () => {
  const f=fixture();
  try {
    f.add();f.setSend(async()=>({state:'blocked',code:'NATIVE_BUSY'}));
    const batch=await f.outbox.send(randomUUID());assert.equal(f.sent.length,1);
    f.hide();await f.outbox.retry(batch.id);assert.equal(f.sent.length,1);
    assert.equal((await f.outbox.snapshot()).count,0);
  } finally {f.close();}
});
