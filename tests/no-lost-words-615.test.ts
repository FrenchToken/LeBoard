import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { NativeDocumentTool, NativeDocumentError, DOCUMENT_TEXT_BODY_MAX } from '../server/native-document-tool';
import type { DocumentBlock } from '../shared/native-documents';
import { holds, OWNER_TEXT_BODY_MAX } from '../shared/owner-words';
import { WritingSession, SAVE_AFTER_MS, RETRY_AFTER_MS, KEPT_FRESH_MS, ORPHAN_AFTER_MS, changeExcerpt, createWordsStore, mergeText, pickTabId, tooLarge, type KeptWords, type KeyValueStore } from '../src/lib/ownerWriting';
import type { FlowBlock } from '../src/lib/flowDocument';

/* #615: he never loses a word: two tabs, a reload after the « changed » notice, a long paste. */

const tutor = 'aaaaaaaa-1111-4111-8111-111111111111';
const claude = { provider: 'claude' as const, sessionId: tutor };
const BASE = 'Two programs, same input, same output.';
const blocks = (): DocumentBlock[] => [
  { type: 'heading', id: 'tests', level: 2, text: '1. Property tests' },
  { type: 'text', id: 'tests-text', markdown: 'A property test checks a rule on many inputs.' },
  { type: 'heading', id: 'diff', level: 2, text: '2. Differential tests' },
  { type: 'text', id: 'diff-text', markdown: BASE },
] as DocumentBlock[];
const withText = (list: DocumentBlock[], id: string, markdown: string) => list.map(block => (block.id === id ? { ...block, markdown } : block)) as DocumentBlock[];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'no-lost-words-615-'));
  const db = new BoardStore(':memory:');
  const store = new ArtifactStore(db.db, { home: root, dataDir: root, port: 47831, demo: true, config: { sessionRoots: [] } } as never);
  const tool = new NativeDocumentTool(store);
  const first = (tool.handle({ action: 'publish', id: 'doc', title: 'Doc', project: 'learning', document: { schema: 'master-board.document/1', lang: 'en', blocks: blocks() } }, claude) as { revision: string }).revision;
  return { tool, store, first, doc: () => store.detail('doc').document!.blocks, close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}
const stale = (fn: () => unknown) => assert.throws(fn, (error: unknown) => error instanceof NativeDocumentError && error.code === 'DOCUMENT_STALE');

/** A writing session on the real server path, with hand-run timers and a fake browser store. */
type Kept = { words: KeptWords | null };
const keptText = (kept: Kept) => [...(kept.words?.changes ?? []), ...(kept.words?.offers ?? [])].map(change => change.text ?? '').join('\n');
function tab(f: ReturnType<typeof fixture>, shown: DocumentBlock[], revision: string, draftVersion: string | null, kept: Kept) {
  const timers = new Map<number, () => void>();
  let next = 0, follows = 0;
  const writing = new WritingSession({
    save: async (list, base, version) => {
      try { const done = f.tool.ownerText('doc', { blocks: list, expectedRevision: base, draftVersion: version }); return { base: done.base, draftVersion: done.draftVersion }; }
      catch (error) { throw error instanceof NativeDocumentError ? { code: error.code } : error; }
    },
    follow: () => { follows++; }, changed: () => {},
    storage: { read: () => kept.words, write: words => { kept.words = words; } },
    setTimer: (fn, ms) => { const id = ++next; if (ms === SAVE_AFTER_MS) timers.set(id, fn); return id; },
    clearTimer: id => { timers.delete(id as number); },
  }, shown, revision, revision, draftVersion);
  // The document is one flow (no figure): its blocks, with his text in the second section.
  const type = (text: string) => writing.register('flow:tests', { blocks: () => withText(blocks(), 'diff-text', text) as FlowBlock[] });
  const run = async () => { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } await new Promise(done => setImmediate(done)); };
  return { writing, type, run, follows: () => follows };
}

test('two tabs: the second tab never writes over the first one\'s draft or revision', () => {
  const f = fixture();
  try {
    const a = f.tool.ownerText('doc', { blocks: withText(blocks(), 'diff-text', `${BASE}\n\nTab A.`), expectedRevision: f.first, draftVersion: null });
    // Tab B opened before A typed: it names no draft, so its save is stale.
    stale(() => f.tool.ownerText('doc', { blocks: withText(blocks(), 'diff-text', `${BASE}\n\nTab B.`), expectedRevision: f.first, draftVersion: null }));
    // A goes on; its draft becomes its revision; B is still refused there, A continues.
    const a2 = f.tool.ownerText('doc', { blocks: withText(blocks(), 'diff-text', `${BASE}\n\nTab A, longer.`), expectedRevision: f.first, draftVersion: a.draftVersion });
    f.tool.ownerPauseMs = 0;
    f.tool.flushOwner('doc');
    stale(() => f.tool.ownerText('doc', { blocks: withText(blocks(), 'diff-text', `${BASE}\n\nTab B.`), expectedRevision: f.first, draftVersion: null }));
    const a3 = f.tool.ownerText('doc', { blocks: withText(blocks(), 'diff-text', `${BASE}\n\nTab A, last.`), expectedRevision: f.first, draftVersion: a2.draftVersion });
    assert.notEqual(a3.base, f.first, 'A continues its own revision');
    // A reloaded tab reads the draft and its version, and continues it.
    const draft = f.tool.ownerDraft('doc')!;
    assert.ok(f.tool.ownerText('doc', { blocks: draft.blocks, expectedRevision: draft.base, draftVersion: draft.version }).saved);
  } finally { f.close(); }
});

test('two tabs in the browser: B\'s refused words go back into A\'s text, and both sentences are saved', async () => {
  const f = fixture();
  try {
    const keptA: Kept = { words: null }, keptB: Kept = { words: null };
    const A = tab(f, blocks(), f.first, null, keptA), B = tab(f, blocks(), f.first, null, keptB);
    A.type(`${BASE}\n\nSentence from tab A.`);
    A.writing.change();
    await A.run();
    assert.equal(A.writing.status, 'saved');
    B.type(`${BASE}\n\nSentence from tab B.`);
    B.writing.change();
    await B.run();
    assert.equal(B.writing.status, 'stale', 'B cannot overwrite A');
    assert.ok(keptText(keptB).includes('Sentence from tab B.'), 'B\'s words are in its browser');
    B.writing.reload();
    // The reload shows A's draft (same revision, other text, other draft version): B's words go back in, and save.
    const draft = f.tool.ownerDraft('doc')!;
    B.writing.register('flow:tests', null);
    B.writing.observe(draft.blocks, f.first, draft.base, draft.version ?? null);
    await B.run();
    assert.equal(B.writing.status, 'saved');
    const saved = f.tool.ownerDraft('doc')!.blocks;
    assert.ok(holds(saved, 'Sentence from tab A.') && holds(saved, 'Sentence from tab B.'), 'both sentences are there');
    assert.equal(keptB.words, null, 'confirmed: nothing left in the browser');
  } finally { f.close(); }
});

test('a reload after the notice: the words kept in the browser are offered with Restore, then saved', async () => {
  const f = fixture();
  try {
    const kept: Kept = { words: null };
    const first = tab(f, blocks(), f.first, null, kept);
    // An agent writes while he types: his save is refused, his words are kept in the browser.
    const read = f.tool.handle({ action: 'get', id: 'doc' }, claude) as { revision: string };
    f.tool.handle({ action: 'section', id: 'doc', sectionId: 'tests', expectedRevision: read.revision, blocks: [{ type: 'text', id: 'tests-text', markdown: 'Agent text.' }] }, claude);
    first.type(`${BASE}\n\nWritten as the agent published.`);
    first.writing.change();
    await first.run();
    assert.equal(first.writing.status, 'stale');
    first.writing.dispose();
    assert.ok(keptText(kept).includes('Written as the agent published.'), 'kept in the browser');
    // He reloads the page instead of « Read the new version »: a new session on the agent's revision. The document
    // moved on, so his words are offered, never put back by themselves.
    const revision = f.store.revision('doc').revision;
    const again = tab(f, f.doc(), revision, null, kept);
    const shown = () => again.writing.frozen.segments.flatMap(segment => (segment.kind === 'flow' ? segment.blocks : [segment.block]));
    assert.equal(again.writing.offers.length, 1);
    assert.ok(again.writing.offers[0].text?.includes('Written as the agent published.') && !holds(shown(), 'Written as the agent published.'));
    assert.equal(again.writing.pending, false);
    again.writing.restoreOffer(0);
    assert.ok(holds(shown(), 'Written as the agent published.') && holds(shown(), 'Agent text.'), 'Restore: his words back in place, with the agent change');
    assert.equal(again.writing.pending, true, 'and a save waits');
    await again.run();
    assert.equal(again.writing.status, 'saved');
    assert.ok(holds(f.tool.ownerDraft('doc')!.blocks, 'Written as the agent published.'));
    assert.equal(kept.words, null);
    // Words the document already holds are dropped from the browser on load.
    kept.words = { revision: 'old', draftVersion: null, changes: [{ id: 'tests-text', type: 'text', text: 'Agent text.', base: 'x', after: null, section: 'tests' }], offers: [], at: new Date().toISOString() };
    tab(f, f.doc(), revision, null, kept);
    assert.equal(kept.words, null);
  } finally { f.close(); }
});

test('a long paste: 69 KB saves; above the limit nothing is sent, he is told, and his text stays', async () => {
  assert.equal(DOCUMENT_TEXT_BODY_MAX, OWNER_TEXT_BODY_MAX);
  const { bodyCap } = await import('../server/app');
  assert.equal(bodyCap('/api/artifacts/doc/text'), 8 * 1024 * 1024, 'the text route takes the document limit');
  assert.equal(bodyCap('/api/artifacts/doc/words'), 65_536);
  const paste = 'Long pasted line of notes. '.repeat(2600);
  assert.ok(paste.length > 69_000 && !tooLarge(withText(blocks(), 'diff-text', paste), 'r', null));
  const f = fixture();
  try {
    const ok = f.tool.ownerText('doc', { blocks: withText(blocks(), 'diff-text', paste), expectedRevision: f.first, draftVersion: null });
    assert.ok(ok.saved, '69 KB saves on the server');
    const kept: Kept = { words: null };
    const huge = tab(f, f.doc(), f.first, ok.draftVersion, kept);
    let sent = 0;
    const original = f.tool.ownerText.bind(f.tool);
    f.tool.ownerText = ((id: string, raw: unknown) => { sent++; return original(id, raw); }) as typeof f.tool.ownerText;
    const big = 'x'.repeat(210_000);
    huge.type(big);
    huge.writing.change();
    await huge.run();
    assert.equal(huge.writing.status, 'tooLarge');
    assert.equal(sent, 0, 'nothing sent');
    assert.ok(keptText(kept).includes(big), 'kept in the browser');
    // He shortens it: it saves.
    huge.type(`${BASE}\n\nShorter now.`);
    huge.writing.change();
    await huge.run();
    assert.equal(huge.writing.status, 'saved');
    assert.equal(sent, 1);
  } finally { f.close(); }
});

/* ───────────── Review of PR #616 ───────────── */

/** A session whose saves are held until the test releases them. */
function held(kept: Kept, start = blocks(), revision = 'r0', draftVersion: string | null = null) {
  const calls: { blocks: DocumentBlock[]; keepalive: boolean }[] = [];
  const pending: { resolve: (value: { base: string; draftVersion: string | null }) => void; reject: (error: unknown) => void }[] = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let next = 0;
  const writing = new WritingSession({
    save: (list, base, version, keepalive) => { calls.push({ blocks: list, keepalive }); return keepalive ? Promise.resolve({ base, draftVersion: version }) : new Promise((resolve, reject) => pending.push({ resolve, reject })); },
    follow: () => {}, changed: () => {},
    storage: { read: () => kept.words, write: words => { kept.words = words; } },
    setTimer: (fn, ms) => { const id = ++next; timers.set(id, { fn, ms }); return id; },
    clearTimer: id => { timers.delete(id as number); },
  }, start, revision, revision, draftVersion);
  const type = (text: string) => writing.register('flow:tests', { blocks: () => withText(blocks(), 'diff-text', text) as FlowBlock[] });
  return { writing, calls, pending, timers, type };
}
const tick = () => new Promise(done => setImmediate(done));

test('a reload while a save runs keeps his newest words and still sends them', async () => {
  const kept: Kept = { words: null };
  const s = held(kept);
  s.type(`${BASE}\n\nFirst words.`);
  void s.writing.save();
  assert.equal(s.calls.length, 1, 'a save is running');
  s.type(`${BASE}\n\nFirst words.\n\nWords typed during the save.`);
  // The page goes away (pagehide → dispose) while the first save is still running.
  s.writing.dispose();
  assert.ok(keptText(kept).includes('Words typed during the save.'), 'kept in the browser at once');
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].keepalive, true, 'and sent with keepalive, without waiting');
  assert.ok(holds(s.calls[1].blocks, 'Words typed during the save.'));
});

test('an edited paragraph comes back once, in place of its old version', () => {
  // Same revision and draft: his edit replaces the paragraph.
  const kept: Kept = { words: { revision: 'r0', draftVersion: null, at: new Date().toISOString(), offers: [],
    changes: [{ id: 'diff-text', type: 'text', base: BASE, text: 'Two programs, same input, the same output, always.', after: 'diff', section: 'diff' }] } };
  const s = held(kept);
  const shown = s.writing.frozen.segments.flatMap(segment => (segment.kind === 'flow' ? segment.blocks : [segment.block]));
  const text = (shown.find(block => block.id === 'diff-text') as { markdown: string }).markdown;
  assert.equal(text, 'Two programs, same input, the same output, always.', 'replaced, never beside the old one');
  assert.equal(s.writing.pending, true);
  // Merged with what the document has: his edit replaces its passage, their new paragraph stays.
  assert.deepEqual(mergeText('P1.\n\nP2.', 'P1, edited.\n\nP2.', 'P1.\n\nP2.\n\nP3 from the agent.'), { text: 'P1, edited.\n\nP2.\n\nP3 from the agent.', conflict: false });
  assert.deepEqual(mergeText('P1.', 'P1.\n\nMine.', 'P1.\n\nTheirs.'), { text: 'P1.\n\nTheirs.\n\nMine.', conflict: false }, 'both added: both stay');
  assert.equal(mergeText('P1.', 'P1, mine.', 'P1, theirs.').conflict, true, 'the same passage changed on both sides: a conflict');
  // The « Restore » line shows what is new, even at the end of a long paragraph.
  const long = 'Deux programmes, la même entrée : les sorties doivent être égales. Le test compare le code à ce que l’auteur a pensé. Phrase de l’onglet A.';
  const excerpt = changeExcerpt({ id: 'x', type: 'text', base: long, text: `${long} Mots tapés pendant la publication.`, after: null, section: null });
  assert.ok(excerpt.startsWith('…') && excerpt.includes('Mots tapés pendant la publication.') && excerpt.length <= 160, excerpt);
});

test('words kept from a document that moved on are offered, never put back by themselves', () => {
  // He typed « Deleted elsewhere. » here; on another device the sentence was saved, then deleted. This browser kept it
  // with revision r0; the document is now r9 without it.
  const words: KeptWords = { revision: 'r0', draftVersion: null, at: new Date().toISOString(), offers: [],
    changes: [{ id: 'text-abc123', type: 'text', base: null, text: 'Deleted elsewhere.', after: 'diff-text', section: 'diff' }] };
  const kept: Kept = { words };
  const s = held(kept, blocks(), 'r9');
  const shown = s.writing.frozen.segments.flatMap(segment => (segment.kind === 'flow' ? segment.blocks : [segment.block]));
  assert.ok(!holds(shown, 'Deleted elsewhere.'), 'not put back');
  assert.equal(s.writing.pending, false, 'nothing saved');
  assert.deepEqual(s.writing.offers.map(change => change.text), ['Deleted elsewhere.'], 'offered with Restore');
  assert.equal(kept.words?.offers.length, 1, 'still kept until he chooses');
  s.writing.dropOffer(0);
  assert.equal(kept.words, null, '× forgets it');
  // The revision his own kept draft became after the pause is not « moved on »: his words go back by themselves.
  const own: Kept = { words: { ...words, revision: 'r0', draftVersion: 'v1' } };
  const mine = new WritingSession({ save: async (_l, base) => ({ base, draftVersion: null }), follow: () => {}, changed: () => {}, storage: { read: () => own.words, write: w => { own.words = w; } }, setTimer: () => 0, clearTimer: () => {} },
    blocks(), 'r1', 'r1', null, { base: 'r0', version: 'v1' });
  assert.equal(mine.offers.length, 0);
  assert.ok(holds(mine.frozen.segments.flatMap(segment => (segment.kind === 'flow' ? segment.blocks : [segment.block])), 'Deleted elsewhere.'));
  // Kept too long: offered even over the same revision.
  const old: Kept = { words: { ...words, revision: 'r0', at: new Date(Date.now() - KEPT_FRESH_MS - 1000).toISOString() } };
  assert.equal(held(old).writing.offers.length, 1);
});

test('a refused save is not retried forever: only no answer or a server failure retries', async () => {
  for (const [error, retries] of [[{ code: 'DOCUMENT_SCHEMA', status: 400 }, false], [{ code: 'NETWORK', status: 0 }, true], [{ code: 'INTERNAL', status: 503 }, true]] as const) {
    const s = held({ words: null });
    s.type(`${BASE}\n\nMore.`);
    void s.writing.save();
    s.pending[0].reject(error);
    await tick();
    assert.equal(s.writing.status, 'failed');
    assert.equal([...s.timers.values()].some(timer => timer.ms === RETRY_AFTER_MS), retries, `${error.code}: retry ${retries}`);
  }
});

/* ───────────── #615 follow-ups (Sol re-test) ───────────── */

test('a conflict found late keeps what he typed while the save ran, and sends nothing after it', async () => {
  const kept: Kept = { words: null };
  const s = held(kept);
  s.type(`${BASE}\n\nFirst words.`);
  void s.writing.save();
  // He goes on typing; the 2 s timer asks for another save while the first one runs.
  s.type(`${BASE}\n\nFirst words.\n\nTyped while the save ran.`);
  void s.writing.save();
  s.pending[0].reject({ code: 'DOCUMENT_STALE', status: 409 });
  await tick(); await tick();
  assert.equal(s.writing.status, 'stale');
  assert.ok(keptText(kept).includes('Typed while the save ran.'), 'the carried words hold his last key, not only what the refused save sent');
  assert.equal(s.calls.length, 1, 'the save that waited is dropped');
});

/** A Map with the localStorage calls the store uses. */
function memory(): KeyValueStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: key => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value); }, removeItem: key => { map.delete(key); },
    key: index => [...map.keys()][index] ?? null, get length() { return map.size; } };
}
const entry = (text: string, at = new Date().toISOString()): KeptWords => ({ revision: 'r0', draftVersion: null, at, offers: [],
  changes: [{ id: 'diff-text', type: 'text', base: BASE, text, after: 'diff', section: 'diff' }] });

test('a duplicated tab gets its own id: it never writes over the other tab\'s words', () => {
  let n = 0;
  const mint = () => `new${++n}`;
  assert.equal(pickTabId('reload', 'tabB', mint), 'tabB', 'a reload of the same tab keeps its id');
  assert.equal(pickTabId('navigate', 'tabB', mint), 'new1', 'a duplicated tab (sessionStorage copied) mints a new id');
  assert.equal(pickTabId('back_forward', 'tabB', mint), 'new2');
  assert.equal(pickTabId('reload', null, mint), 'new3');
  const storage = memory();
  const b = createWordsStore(storage, 'doc', 'tabB'), duplicate = createWordsStore(storage, 'doc', pickTabId('navigate', 'tabB', mint));
  b.write(entry(`${BASE}\n\nTab B words.`));
  duplicate.write(entry(`${BASE}\n\nDuplicate words.`));
  assert.equal(storage.map.size, 2, 'two entries');
  assert.ok(b.read()?.changes[0].text?.includes('Tab B words.'), 'tab B\'s recovery entry is intact');
});

test('a closed tab\'s words are offered at once in the next tab; an open tab\'s are left alone', () => {
  const storage = memory();
  let clock = Date.parse('2026-11-27T10:00:00Z');
  const now = () => clock;
  const closing = createWordsStore(storage, 'doc', 'tabA', now), open = createWordsStore(storage, 'doc', 'tabC', now);
  closing.write(entry(`${BASE}\n\nWords of the closed tab.`, new Date(clock).toISOString()));
  open.write(entry(`${BASE}\n\nWords of the open tab.`, new Date(clock).toISOString()));
  closing.close!();
  const next = createWordsStore(storage, 'doc', 'tabD', now).read();
  assert.deepEqual(next?.offers.map(change => change.text), [`${BASE}\n\nWords of the closed tab.`], 'offered at once, without waiting 2 minutes');
  assert.equal(next?.closed, undefined);
  assert.ok(storage.getItem('master-board:owner-words:doc:tabC'), 'the open tab keeps its entry');
  assert.equal(storage.getItem('master-board:owner-words:doc:tabA'), null, 'taken once');
  // A tab that crashed (no « closed » mark) is taken after 2 minutes.
  clock += ORPHAN_AFTER_MS + 1000;
  assert.ok(createWordsStore(storage, 'doc', 'tabE', now).read()?.offers.some(change => change.text?.includes('Words of the open tab.')));
  // The session marks its entry closed when the page goes.
  const own = memory(), store = createWordsStore(own, 'doc', 'tabF');
  const s = new WritingSession({ save: () => new Promise(() => {}), follow: () => {}, changed: () => {}, storage: store, setTimer: () => 0, clearTimer: () => {} }, blocks(), 'r0', 'r0');
  s.register('flow:tests', { blocks: () => withText(blocks(), 'diff-text', `${BASE}\n\nTyped, then the tab closed.`) as FlowBlock[] });
  s.leave();
  const left = JSON.parse(own.getItem('master-board:owner-words:doc:tabF')!) as KeptWords;
  assert.equal(left.closed, true);
  assert.ok(left.changes.some(change => change.text?.includes('Typed, then the tab closed.')));
});
