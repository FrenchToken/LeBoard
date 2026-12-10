import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { NativeDocumentTool, NativeDocumentError } from '../server/native-document-tool';
import type { DocumentBlock } from '../shared/native-documents';
import { holds, newPassages, passagesOf, restorePassage } from '../shared/owner-words';
import { flowBlocks, flowContent, segmentsOf, textSignature, type FlowBlock } from '../src/lib/flowDocument';
import { WritingSession, SAVE_AFTER_MS } from '../src/lib/ownerWriting';

/* #608: he writes in a native document. The save path (draft, one revision per session, stale refusal) and his removed words. */

const tutor = 'aaaaaaaa-1111-4111-8111-111111111111';
const claude = { provider: 'claude' as const, sessionId: tutor };
const figure = '<!doctype html><html><body><p>k</p></body></html>';
const blocks = (): DocumentBlock[] => [
  { type: 'heading', id: 'tests', level: 2, text: '1. Property tests' },
  { type: 'text', id: 'tests-text', markdown: 'A property test checks a rule on many inputs.\n\n- one\n- two' },
  { type: 'interactive', id: 'k-figure', entry: 'figures/k.html', title: 'Inputs', minHeight: 160, maxHeight: 400, fallback: { text: 'Inputs.' } },
  { type: 'heading', id: 'diff', level: 2, text: '2. Differential tests' },
  { type: 'text', id: 'diff-text', markdown: 'Two programs, same input, same output. That is what the author thought.' },
] as DocumentBlock[];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'owner-text-608-'));
  const db = new BoardStore(':memory:');
  const store = new ArtifactStore(db.db, { home: root, dataDir: root, port: 47831, demo: true, config: { sessionRoots: [] } } as never);
  const tool = new NativeDocumentTool(store);
  const published = tool.handle({ action: 'publish', id: 'prop-tests', title: 'Property tests', project: 'learning', document: { schema: 'master-board.document/1', lang: 'en', blocks: blocks() },
    assets: [{ path: 'figures/k.html', text: figure }] }, claude) as { revision: string };
  const current = () => store.detail('prop-tests');
  return { tool, store, first: published.revision, current, close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}
const code = (fn: () => unknown, expected: string) => assert.throws(fn, (error: unknown) => error instanceof NativeDocumentError && error.code === expected);
const withText = (list: DocumentBlock[], id: string, markdown: string) => list.map(block => (block.id === id ? { ...block, markdown } : block)) as DocumentBlock[];

test('his text is a draft first, then one revision by him after the pause', () => {
  const f = fixture();
  try {
    const mine = withText(blocks(), 'diff-text', 'Two programs, same input, same output. That is what the author thought.\n\nÀ retenir : la règle doit tenir pour toute entrée.');
    const saved = f.tool.ownerText('prop-tests', { blocks: mine, expectedRevision: f.first });
    assert.ok(saved.draftVersion);
    assert.deepEqual([saved.base, saved.pending], [f.first, true]);
    assert.equal(f.current().artifact.revision, f.first, 'no revision while he writes');
    assert.equal(f.tool.ownerDraft('prop-tests')?.blocks.length, 5);
    assert.equal(f.tool.flushOwner('prop-tests'), null, 'the pause is not over');
    // A second save in the same session replaces the draft.
    const more = withText(mine, 'tests-text', 'A property test checks a rule on many inputs, chosen at random.\n\n- one\n- two');
    const second = f.tool.ownerText('prop-tests', { blocks: more, expectedRevision: f.first, draftVersion: saved.draftVersion });
    f.tool.ownerPauseMs = 0;
    const revision = f.tool.flushOwner('prop-tests');
    assert.ok(revision && revision !== f.first, 'one revision after the pause');
    assert.equal(f.store.detail('prop-tests').revisions?.length, 2, 'one revision for the whole session');
    const doc = f.current().document!;
    assert.match((doc.blocks[4] as { markdown: string }).markdown, /À retenir/);
    assert.match((doc.blocks[1] as { markdown: string }).markdown, /chosen at random/);
    const edits = f.tool.sectionEdits('prop-tests');
    assert.deepEqual([edits.diff.owner, edits.diff.by, edits.tests.owner], [true, null, true], 'the revision is his');
    // A save after the pause, still from the revision he started from, continues from his own revision.
    f.tool.ownerPauseMs = 30_000;
    const later = f.tool.ownerText('prop-tests', { blocks: withText(more, 'diff-text', 'Short.'), expectedRevision: f.first, draftVersion: second.draftVersion });
    assert.equal(later.base, revision);
  } finally { f.close(); }
});

test('an agent reads and writes over his latest words; an older base is refused', () => {
  const f = fixture();
  try {
    f.tool.ownerText('prop-tests', { blocks: withText(blocks(), 'diff-text', 'Mine now.'), expectedRevision: f.first });
    const read = f.tool.handle({ action: 'get', id: 'prop-tests' }, claude) as { revision: string; document: { blocks: { markdown?: string }[] } };
    assert.notEqual(read.revision, f.first, 'the get commits his draft first');
    assert.equal(read.document.blocks[4].markdown, 'Mine now.');
    // The agent publishes from what it read; his next save from the old base is stale.
    f.tool.handle({ action: 'section', id: 'prop-tests', sectionId: 'tests', expectedRevision: read.revision, blocks: [{ type: 'text', id: 'tests-text', markdown: 'Agent text.' }] }, claude);
    code(() => f.tool.ownerText('prop-tests', { blocks: blocks(), expectedRevision: read.revision }), 'DOCUMENT_STALE');
  } finally { f.close(); }
});

test('figures, questions and media stay as they are', () => {
  const f = fixture();
  try {
    const changed = blocks().map(block => (block.id === 'k-figure' ? { ...block, title: 'Changed' } : block));
    code(() => f.tool.ownerText('prop-tests', { blocks: changed, expectedRevision: f.first }), 'DOCUMENT_OWNER_BLOCKS');
    code(() => f.tool.ownerText('prop-tests', { blocks: blocks().filter(block => block.id !== 'k-figure'), expectedRevision: f.first }), 'DOCUMENT_OWNER_BLOCKS');
    code(() => f.tool.ownerText('prop-tests', { blocks: [...blocks(), { type: 'heading', id: 'new', level: 2, text: 'New' }], expectedRevision: f.first }), 'DOCUMENT_OWNER_BLOCKS');
    // A new text block between the figure and the next heading is fine.
    const between = blocks();
    between.splice(3, 0, { type: 'text', id: 'text-new1', markdown: 'After the figure.' } as DocumentBlock);
    f.tool.ownerText('prop-tests', { blocks: between, expectedRevision: f.first });
    f.tool.ownerPauseMs = 0;
    f.tool.flushOwner('prop-tests');
    assert.deepEqual(f.current().document!.blocks.map(block => block.id), ['tests', 'tests-text', 'k-figure', 'text-new1', 'diff', 'diff-text']);
  } finally { f.close(); }
});

test('an agent revision that drops his words shows them, and Restore puts them back as his', () => {
  const f = fixture();
  try {
    const sentence = 'À retenir : la règle doit tenir pour toute entrée.';
    f.tool.ownerText('prop-tests', { blocks: withText(blocks(), 'diff-text', `Two programs, same input, same output. That is what the author thought.\n\n${sentence}`), expectedRevision: f.first });
    const read = f.tool.handle({ action: 'get', id: 'prop-tests' }, claude) as { revision: string };
    assert.deepEqual(f.tool.removedWords('prop-tests'), [], 'nothing removed yet');
    // The Tutor republishes and leaves his sentence out.
    f.tool.handle({ action: 'publish', id: 'prop-tests', title: 'Property tests', project: 'learning', expectedRevision: read.revision, document: { schema: 'master-board.document/1', lang: 'en', blocks: blocks() }, assets: [{ path: 'figures/k.html', text: figure }] }, claude);
    const removed = f.tool.removedWords('prop-tests');
    assert.equal(removed.length, 1);
    assert.equal(removed[0].text, sentence);
    assert.equal(removed[0].removed?.by?.sessionId, `claude:${tutor}`);
    const done = f.tool.ownerWords('prop-tests', { wordsId: removed[0].id, action: 'restore' });
    assert.deepEqual(done.removedWords, []);
    const text = (f.current().document!.blocks[4] as { markdown: string }).markdown;
    assert.ok(text.endsWith(sentence), 'back after the passage it followed');
    assert.equal(f.tool.sectionEdits('prop-tests').diff.owner, true, 'the restore is a revision by him');
    // Words he deletes himself are forgotten, never shown as removed.
    const own = f.tool.ownerText('prop-tests', { blocks: withText(f.current().document!.blocks, 'diff-text', 'Two programs, same input, same output. That is what the author thought.'), expectedRevision: done.revision });
    f.tool.ownerPauseMs = 0;
    f.tool.flushOwner('prop-tests');
    assert.ok(own.saved);
    const again = f.tool.handle({ action: 'get', id: 'prop-tests' }, claude) as { revision: string };
    f.tool.handle({ action: 'section', id: 'prop-tests', sectionId: 'tests', expectedRevision: again.revision, blocks: [{ type: 'text', id: 'tests-text', markdown: 'Other.' }] }, claude);
    assert.deepEqual(f.tool.removedWords('prop-tests').map(words => words.text), []);
  } finally { f.close(); }
});

test('Dismiss forgets removed words', () => {
  const f = fixture();
  try {
    f.tool.ownerText('prop-tests', { blocks: withText(blocks(), 'tests-text', 'My own words.'), expectedRevision: f.first });
    const read = f.tool.handle({ action: 'get', id: 'prop-tests' }, claude) as { revision: string };
    f.tool.handle({ action: 'section', id: 'prop-tests', sectionId: 'tests', expectedRevision: read.revision, blocks: [{ type: 'text', id: 'tests-text', markdown: 'Agent words.' }] }, claude);
    const [words] = f.tool.removedWords('prop-tests');
    assert.equal(words.text, 'My own words.');
    f.tool.ownerWords('prop-tests', { wordsId: words.id, action: 'dismiss' });
    assert.deepEqual(f.tool.removedWords('prop-tests'), []);
  } finally { f.close(); }
});

test('passages: what he wrote, whether a document holds it, where Restore puts it', () => {
  assert.deepEqual(passagesOf('One.\n\n- a\n- b\n\nThree.'), ['One.', '- a\n- b', 'Three.']);
  const before = blocks();
  const after = withText(before, 'diff-text', 'Two programs, same input, same output. That is what the author thought.\n\nMine.');
  assert.deepEqual(newPassages(before, after).map(passage => [passage.text, passage.blockId, passage.after, passage.section]),
    [['Mine.', 'diff-text', 'Two programs, same input, same output. That is what the author thought.', 'diff']]);
  assert.ok(holds(after, 'Mine.') && !holds(before, 'Mine.'));
  assert.ok(holds(withText(before, 'diff-text', 'x\n  Mine.  '), 'Mine.'), 'spaces folded');
  // The block is gone: a new text block at the end of its section.
  const gone = before.filter(block => block.id !== 'diff-text');
  const back = restorePassage(gone, { text: 'Mine.', blockId: 'diff-text', after: null, section: 'tests' }, 'text-abc');
  assert.deepEqual(back.map(block => block.id), ['tests', 'tests-text', 'k-figure', 'text-abc', 'diff']);
});

test('a flow round trip keeps every untouched byte and the block ids', () => {
  const doc = blocks();
  const segments = segmentsOf(doc);
  assert.deepEqual(segments.map(segment => segment.key), ['flow:tests', 'island:k-figure', 'gap:k-figure', 'flow:diff']);
  const first = segments[0] as Extract<typeof segments[number], { kind: 'flow' }>;
  const content = flowContent(first.blocks);
  const ids = new Set(doc.map(block => block.id));
  const same = flowBlocks(content.doc, first.blocks, content.plans, ids);
  assert.equal(textSignature(same.blocks), textSignature(first.blocks), 'unchanged flow, unchanged blocks');
  // Enter at the end of the first paragraph: a new paragraph in the same block, the list untouched.
  const typed = structuredClone(content.doc);
  const text = typed.content![1];
  text.content!.splice(1, 0, { type: 'paragraph', content: [{ type: 'text', text: 'New line.' }] });
  const out = flowBlocks(typed, first.blocks, content.plans, ids);
  assert.equal((out.blocks[1] as { markdown: string }).markdown, 'A property test checks a rule on many inputs.\n\nNew line.\n\n- one\n- two');
  assert.equal(out.blocks[1].id, 'tests-text');
  // An emptied heading keeps its words.
  typed.content![0].content = [];
  assert.equal((flowBlocks(typed, first.blocks, content.plans, ids).blocks[0] as { text: string }).text, '1. Property tests');
  // He writes in the empty flow after the figure: a new text block, with a fresh id the editor keeps.
  const gap = flowContent([]);
  gap.doc.content![0].content = [{ type: 'paragraph', content: [{ type: 'text', text: 'Between the figure and the heading.' }] }];
  const written = flowBlocks(gap.doc, [], gap.plans, ids);
  assert.equal(written.blocks.length, 1);
  assert.equal((written.blocks[0] as FlowBlock & { markdown: string }).markdown, 'Between the figure and the heading.');
  assert.match(written.blocks[0].id, /^text-[a-z0-9]+$/);
  assert.equal(written.assigned.get(0), written.blocks[0].id);
});

/* ───────────── Review of PR #614 ───────────── */

test('a publish without id over his draft commits his draft first, and his words stay restorable', () => {
  const f = fixture();
  try {
    const doc = { schema: 'master-board.document/1', lang: 'en', blocks: blocks() };
    const assets = [{ path: 'figures/k.html', text: figure }];
    const made = f.tool.handle({ action: 'publish', title: 'Draft doc', project: 'learning', document: doc, assets }, claude) as { id: string; revision: string };
    assert.equal(made.id, 'draft-doc');
    const sentence = 'His sentence, not yet a revision.';
    f.tool.ownerText('draft-doc', { blocks: withText(blocks(), 'diff-text', `Two programs, same input, same output. That is what the author thought.\n\n${sentence}`), expectedRevision: made.revision });
    // The agent publishes by title, with the revision it read before he typed: his draft becomes his revision first, so it is stale.
    code(() => f.tool.handle({ action: 'publish', title: 'Draft doc', project: 'learning', expectedRevision: made.revision, document: doc, assets }, claude), 'DOCUMENT_STALE');
    assert.equal(f.tool.ownerDraft('draft-doc'), null);
    const read = f.tool.handle({ action: 'get', id: 'draft-doc' }, claude) as { revision: string };
    assert.ok(holds(f.store.detail('draft-doc').document!.blocks, sentence), 'his words are in the revision the agent reads');
    f.tool.handle({ action: 'publish', title: 'Draft doc', project: 'learning', expectedRevision: read.revision, document: doc, assets }, claude);
    const [words] = f.tool.removedWords('draft-doc');
    assert.equal(words?.text, sentence, 'the agent dropped them: they show with Restore');
    f.tool.ownerWords('draft-doc', { wordsId: words.id, action: 'restore' });
    assert.ok(holds(f.store.detail('draft-doc').document!.blocks, sentence));
  } finally { f.close(); }
});

test('the register CLI over his draft commits it first; a draft on a replaced revision keeps its words', () => {
  const f = fixture();
  try {
    const sentence = 'Written before the CLI ran.';
    f.tool.ownerText('prop-tests', { blocks: withText(blocks(), 'tests-text', sentence), expectedRevision: f.first });
    const bundle = mkdtempSync(join(tmpdir(), 'owner-text-608-cli-'));
    mkdirSync(join(bundle, 'figures'), { recursive: true });
    writeFileSync(join(bundle, 'figures/k.html'), figure);
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: blocks() }));
    const manifest = f.store.revision('prop-tests').manifest;
    f.store.register({ ...manifest }, bundle);
    rmSync(bundle, { recursive: true, force: true });
    assert.equal(f.tool.ownerDraft('prop-tests'), null);
    assert.deepEqual(f.tool.removedWords('prop-tests').map(words => words.text), [sentence], 'the CLI revision dropped his words: shown, not lost');
    // A draft left on a replaced revision (the server stopped in between): its words become removed words, never silently gone.
    const old = f.store.revision('prop-tests').revision;
    const later = 'A draft over an old revision.';
    f.tool.ownerText('prop-tests', { blocks: withText(f.current().document!.blocks, 'diff-text', later), expectedRevision: old });
    const draft = f.tool.ownerDraft('prop-tests')!;
    f.store.db.prepare('UPDATE native_document_owner_drafts SET payload=? WHERE artifact_id=?').run(JSON.stringify({ ...draft, base: f.first }), 'prop-tests');
    assert.equal(f.tool.flushOwner('prop-tests', true), null);
    const shown = f.tool.removedWords('prop-tests').find(words => words.text === later);
    assert.ok(shown, 'kept as his removed words');
    f.tool.ownerWords('prop-tests', { wordsId: shown!.id, action: 'restore' });
    assert.ok(holds(f.current().document!.blocks, later));
  } finally { f.close(); }
});

/** A writing session with hand-run timers and a fake save. */
function session(save: (list: DocumentBlock[], base: string, version: string | null) => Promise<{ base: string; draftVersion: string | null }>, storage?: { read: () => any; write: (words: any) => void }) {
  const timers = new Map<number, () => void>();
  let next = 0;
  const calls: { blocks: DocumentBlock[]; base: string }[] = [];
  let follows = 0;
  const writing = new WritingSession({
    save: (list, base, version) => { calls.push({ blocks: list, base }); return save(list, base, version); },
    storage,
    follow: () => { follows++; }, changed: () => {},
    setTimer: (fn, ms) => { const id = ++next; if (ms === SAVE_AFTER_MS) timers.set(id, fn); return id; },
    clearTimer: id => { timers.delete(id as number); },
  }, blocks(), 'r0', 'r0');
  const run = async () => { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } await new Promise(done => setImmediate(done)); };
  return { writing, calls, run, follows: () => follows, timers };
}
const R1 = 'a'.repeat(64);

test('a refused save keeps what he typed and puts it back into the new version', async () => {
  const stale = session(() => Promise.reject({ code: 'DOCUMENT_STALE' }));
  const { writing } = stale;
  const typed = 'Typed after the last good save.';
  writing.register('flow:diff', { blocks: () => [blocks()[3], { type: 'text', id: 'diff-text', markdown: `${(blocks()[4] as { markdown: string }).markdown}\n\n${typed}` }] as FlowBlock[] });
  writing.change();
  await stale.run();
  assert.equal(writing.status, 'stale');
  assert.equal(writing.locked, true, 'his editors lock while the notice shows');
  writing.change();
  assert.equal(writing.pending, false, 'no save while locked');
  writing.reload();
  assert.equal(stale.follows(), 1);
  // The same revision again (the reload is not back yet): nothing restarts, his words stay carried.
  writing.observe(blocks(), 'r0', 'r0');
  assert.equal(writing.frozen.epoch, 0);
  // The agent's version arrives: the editors restart with his words put back, and a save over it waits.
  writing.register('flow:diff', null);
  const agent = withText(blocks(), 'tests-text', 'The agent rewrote this.');
  writing.observe(agent, R1, R1);
  assert.equal(writing.frozen.epoch, 1);
  assert.equal(writing.status, 'idle');
  const shown = writing.frozen.segments.flatMap(segment => (segment.kind === 'flow' ? segment.blocks : [segment.block]));
  assert.ok(holds(shown, typed) && holds(shown, 'The agent rewrote this.'), 'his words and the agent change, together');
  assert.equal(writing.pending, true);
  stale.calls.length = 0;
  await stale.run();
  assert.equal(stale.calls.length, 1);
  assert.equal(stale.calls[0].base, R1, 'saved over the new revision');
  assert.ok(holds(stale.calls[0].blocks, typed));
});

test('editors restarting on another revision cancel the stale save and rebase live local edits onto the new revision', async () => {
  const s = session(async (_list, base) => ({ base, draftVersion: 'v' }));
  const typed = 'Old blocks, typed before the agent revision.';
  s.writing.register('flow:tests', { blocks: () => [blocks()[0], { type: 'text', id: 'tests-text', markdown: typed }] as FlowBlock[] });
  s.writing.change();
  assert.equal(s.writing.pending, true);
  s.writing.observe(withText(blocks(), 'diff-text', 'Agent revision.'), R1, R1);
  assert.equal(s.writing.frozen.epoch, 1);
  const shown = s.writing.frozen.segments.flatMap(segment => (segment.kind === 'flow' ? segment.blocks : [segment.block]));
  assert.ok(holds(shown, typed) && holds(shown, 'Agent revision.'), 'unsaved local typing is rebased beside the agent revision');
  assert.equal(s.writing.pending, true, 'a fresh save over the new revision waits');
  await s.run();
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].base, R1, 'never sends the old base revision');
  assert.ok(holds(s.calls[0].blocks, typed) && holds(s.calls[0].blocks, 'Agent revision.'), 'saves both edits over R1');

  // When there are no local changes, a remote restart cancels any waiting timer and sends nothing.
  const idle = session(async (_list, base) => ({ base, draftVersion: 'v' }));
  idle.writing.change();
  assert.equal(idle.writing.pending, true);
  idle.writing.observe(withText(blocks(), 'diff-text', 'Agent revision.'), R1, R1);
  assert.equal(idle.writing.frozen.epoch, 1);
  assert.equal(idle.writing.pending, false, 'the waiting save is cancelled');
  idle.writing.dispose();
  await idle.run();
  assert.equal(idle.calls.length, 0, 'nothing is sent when no local edits exist');
});
