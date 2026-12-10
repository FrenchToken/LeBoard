import { emptyPrivateWords, setPrivateWordsReader } from '../shared/private-text';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { readable } from '../server/readable';
import { publicAddress } from '../server/source-capture';
import { importedNoteId } from '../server/page-notes';
import { blocksText, normalizeSelector, sourceBlocks, sourceLinksIn, sourcePath, sourceTarget, type SourceDetail, type SourcesSnapshot } from '../shared/sources';
import { resolveQuote, type NoteDelivery, type PageNote } from '../shared/page-notes';
import type { MainAgentEntry } from '../shared/main-agents';

/*
 * Raw sources (#157), on synthetic sources only: the real knowledge folder, its version files and his annotations are
 * never read or copied here. ingest.py runs against a temporary learning root with a stand-in Board CLI.
 */

const origin = 'http://127.0.0.1:47831';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const tutor = `claude:${randomUUID()}`;

interface Version { text: string; added?: string }
function writeSource(root: string, id: string, versions: Version[], extra: Record<string, unknown> = {}) {
  const dir = join(root, 'knowledge', 'sources', id);
  mkdirSync(join(dir, 'versions'), { recursive: true });
  const rows = versions.map((version, index) => {
    const hash = sha(version.text);
    writeFileSync(join(dir, 'versions', `${hash}.md`), version.text);
    return { sha256: hash, file: `versions/${hash}.md`, added: version.added ?? `2026-11-0${index + 1}T10:00:00+01:00`, supersedes: index ? sha(versions[index - 1].text) : null };
  });
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ id, key: `url:synthetic.invalid/${id}`, url: `https://synthetic.invalid/${id}`, kind: 'post', title: `Synthetic ${id}`,
    author: 'Synthetic Author', date: '2026-11-01', added: '2026-11-02', use: 'study', current: rows.at(-1)!.sha256, versions: rows, page_artifact: null, ...extra }));
  return { dir, shas: rows.map(row => row.sha256) };
}

function serviceFor(home: string, learning: string, db: BoardStore) {
  return new BoardService({ home, dataDir: join(home, 'data'), demo: true, port: 47831,
    config: { sessionRoots: [], personal: { learningRoot: learning, memoryRoot: join(home, 'memory'), agentsEnabled: false, liveRoles: [] } } } as never, db);
}

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'raw-sources-test-')), learning = join(home, 'learning');
  mkdirSync(join(learning, 'knowledge', 'sources'), { recursive: true });
  const db = new BoardStore(join(home, 'board.sqlite'));
  const service = serviceFor(home, learning, db);
  const native = service.native as unknown as { reference(id: string): Promise<unknown>; references(): Promise<unknown[]> };
  native.reference = async () => null;
  native.references = async () => [];
  const entries = [{ id: 'tutor', label: 'Tutor', sessionId: tutor, backing: { kind: 'role', role: 'tutor' }, provider: 'claude', order: 0, removable: false }] as unknown as MainAgentEntry[];
  service.mainAgents.snapshot = () => ({ version: 1, entries });
  const sent: { target: string; text: string }[] = [];
  (service as unknown as { sendQuestionAnswer(target: string, text: string): Promise<{ state: NoteDelivery['state']; code: string | null }> }).sendQuestionAnswer = async (target, text) => {
    sent.push({ target, text }); return { state: 'queued', code: null };
  };
  const app = createApi(service);
  const local = { 'Content-Type': 'application/json', Origin: origin, 'X-Master-Board-Action': 'local' };
  const post = (path: string, body: unknown, headers: Record<string, string> = local) => app.request(origin + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const get = async <T>(path: string, headers: Record<string, string> = {}) => {
    const response = await app.request(origin + path, { headers });
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
    return await response.json() as T;
  };
  return { home, learning, db, service, app, post, get, sent, close() { db.close(); rmSync(home, { recursive: true, force: true }); } };
}

const ARTICLE_V1 = '# Synthetic memory\n\nAgents keep **raw notes** at the bottom layer.\n\n## Dreaming\n\nAn offline pass rereads the transcripts and fixes stale notes.\n\n- The top layer stays small.\n- A wrong note spreads everywhere.\n';
const ARTICLE_V2 = ARTICLE_V1.replace('fixes stale notes', 'corrects old notes');

test('reading text: Markdown blocks, normalized quotes, citation links and readable pages', () => {
  const blocks = sourceBlocks(ARTICLE_V1);
  assert.deepEqual(blocks.map(block => block.kind), ['heading', 'paragraph', 'heading', 'paragraph', 'item', 'item']);
  const text = blocksText(blocks);
  assert.equal(text, 'Synthetic memory Agents keep raw notes at the bottom layer. Dreaming An offline pass rereads the transcripts and fixes stale notes. The top layer stays small. A wrong note spreads everywhere.');
  // An annotation written on the raw file: its prefix crosses a heading marker and blank lines.
  const selector = normalizeSelector({ exact: 'An offline pass rereads', prefix: 'layer.\n\n## Dreaming\n\n', suffix: ' the transcripts' });
  assert.deepEqual(selector, { exact: 'An offline pass rereads', prefix: 'layer. Dreaming ', suffix: ' the transcripts' });
  assert.ok(resolveQuote(text, selector));
  assert.ok(resolveQuote(text, normalizeSelector({ exact: 'keep **raw notes** at' })), 'inline marks are not in the reader text');
  const path = sourcePath('synthetic-a', { q: 'raw notes + more (layers)', p: 'keep ' });
  assert.equal(path, '/sources/synthetic-a#q=raw%20notes%20%2B%20more%20%28layers%29&p=keep%20');
  assert.deepEqual(sourceTarget(path.slice(path.indexOf('#'))), { q: 'raw notes + more (layers)', p: 'keep ' });
  assert.deepEqual(sourceTarget('#q=two+words'), { q: 'two words' }, 'a form-encoded space');
  assert.deepEqual(sourceTarget('#claim=c4'), { claim: 'c4' });
  assert.deepEqual([...sourceLinksIn('See [it](/sources/synthetic-a#q=x) and http://127.0.0.1:47831/sources/synthetic-a and /sources/synthetic-b, not https://example.com/sources/no').entries()],
    [['synthetic-a', 2], ['synthetic-b', 1]]);
  const page = readable('<html><head><title>Fallback</title><meta property="og:title" content="Synthetic &amp; readable"><meta name="author" content="Synthetic Writer">'
    + '<meta property="article:published_time" content="2026-10-30T08:00:00Z"></head><body><nav>Menu Home About</nav><article><h1>Synthetic heading</h1>'
    + '<p>First <strong>bold</strong> paragraph with a <a href="https://synthetic.invalid/x">link</a>.</p><ul><li>One</li><li>Two</li></ul><script>alert(1)</script></article><footer>Footer words</footer></body></html>');
  assert.equal(page.title, 'Synthetic & readable'); assert.equal(page.author, 'Synthetic Writer'); assert.equal(page.published, '2026-10-30');
  assert.deepEqual(sourceBlocks(page.markdown).map(block => [block.kind, block.parts.map(part => part.text).join('')]),
    [['heading', 'Synthetic heading'], ['paragraph', 'First bold paragraph with a link.'], ['item', 'One'], ['item', 'Two']]);
  assert.ok(!page.markdown.includes('Menu') && !page.markdown.includes('alert') && !page.markdown.includes('Footer'));
  assert.throws(() => publicAddress('http://127.0.0.1:8080/x'), /SOURCE_URL_NOT_PUBLIC/);
  assert.throws(() => publicAddress('http://192.168.1.4/x'), /SOURCE_URL_NOT_PUBLIC/);
  assert.throws(() => publicAddress('http://localhost/x'), /SOURCE_URL_NOT_PUBLIC/);
  assert.throws(() => publicAddress('file:///etc/hosts'), /SOURCE_URL_INVALID/);
  assert.equal(publicAddress('https://synthetic.example/a').hostname, 'synthetic.example');
});

test('listing and one source: current version text, claims on the version, the Tutor remarks and cited-by', async () => {
  const f = fixture();
  try {
    const a = writeSource(f.learning, 'synthetic-a', [{ text: ARTICLE_V1 }, { text: ARTICLE_V2 }], { authority: 'primary', published: '2026-10-31' });
    writeFileSync(join(a.dir, 'claims.json'), JSON.stringify({
      claims: [
        { claimId: 'c1', sourceId: 'synthetic-a', sha256: a.shas[1], quote: 'The top layer stays small.', locator: { kind: 'section', value: 'Dreaming' }, kind: 'observed', speaker: 'Synthetic Author', statedAt: '2026-10-31' },
        { claimId: 'c2', sourceId: 'synthetic-a', sha256: a.shas[0], quote: 'fixes stale notes', locator: { kind: 'section', value: 'Dreaming' }, kind: 'opinion' },
      ],
      notes: [{ noteId: 'n1', kind: 'good-to-know', text: 'A synthetic remark.', claimIds: ['c1'], sourceIds: ['synthetic-a'], links: [], author: 'tutor', at: '2026-11-02', status: 'open' }],
    }));
    writeSource(f.learning, 'synthetic-b', [{ text: 'A second synthetic source about memory layers.\n' }]);
    // Not sources: a transcript dump without meta.json, and a folder with a broken one.
    mkdirSync(join(f.learning, 'knowledge', 'sources', 'old-transcripts')); writeFileSync(join(f.learning, 'knowledge', 'sources', 'old-transcripts', 'transcript.txt'), 'x');
    mkdirSync(join(f.learning, 'knowledge', 'sources', 'broken')); writeFileSync(join(f.learning, 'knowledge', 'sources', 'broken', 'meta.json'), '{"id":"other"}');
    // A concept page (document) and an HTML page cite passages of synthetic-a.
    const bundle = join(f.home, 'bundle'); mkdirSync(bundle);
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
      { type: 'heading', id: 'h', level: 2, text: 'How an agent keeps memory' },
      { type: 'text', id: 't', markdown: `The top layer is small ([source](${sourcePath('synthetic-a', { claim: 'c1' })})); raw notes sit below ([source](${sourcePath('synthetic-a', { q: 'raw notes', p: 'keep ' })})).` },
    ] }));
    f.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'savoir-synthetic-memory', title: 'How an agent keeps memory', kind: 'explanation', summary: 'Synthetic concept page.',
      document: 'document.json', project: 'learning', purpose: 'teach', links: [], questions: [], conceptIds: ['alwayson'], creator: null } as never, bundle);
    f.service.pages.publish({ id: 'synthetic-cites', title: 'Synthetic explanation', project: 'learning', purpose: 'explain', origin: 'work', topics: ['judgment'],
      html: '<h1>Synthetic</h1><p>See <a href="/sources/synthetic-a#claim=c1">the claim</a>.</p>' } as never, { provider: 'claude', sessionId: randomUUID(), path: null });

    const list = await f.get<SourcesSnapshot>('/api/sources');
    assert.deepEqual(list.sources.map(source => source.id), ['synthetic-a', 'synthetic-b']);
    assert.deepEqual(list.problems, ['broken']);
    const listed = list.sources[0];
    assert.equal(listed.versions, 2); assert.equal(listed.claims, 2); assert.equal(listed.authority, 'primary'); assert.equal(listed.published, '2026-10-31');
    assert.equal(listed.citedBy, 2); assert.deepEqual([...listed.topics].sort(), ['alwayson', 'judgment']);
    assert.deepEqual(list.sources[1].topics, [], 'a source no page cites waits in To file');

    const detail = await f.get<SourceDetail>('/api/sources/synthetic-a');
    assert.equal(detail.format, 'markdown'); assert.equal(detail.masked, false);
    const text = blocksText(detail.blocks!);
    assert.ok(text.includes('corrects old notes') && !text.includes('fixes stale notes'), 'the current version is shown');
    assert.deepEqual(detail.versions.map(v => v.current), [false, true]);
    assert.deepEqual(detail.claims.map(c => [c.claimId, c.found, c.current]), [['c1', true, true], ['c2', false, false]]);
    assert.deepEqual(detail.remarks.map(r => [r.noteId, r.kind, r.from]), [['n1', 'good-to-know', 'synthetic-a']]);
    const cites = Object.fromEntries(detail.citedBy.map(cite => [cite.id, cite.passages]));
    assert.deepEqual(cites, { 'savoir-synthetic-memory': 2, 'synthetic-cites': 1 });
    assert.ok(detail.citedBy.every(cite => cite.url.length > 0));
    assert.equal((await f.app.request(`${origin}/api/sources/no-such-source`)).status, 404);
    assert.equal((await f.app.request(`${origin}/api/sources/..%2Fescape`)).status, 404);
    // The Board never writes the source folder.
    assert.deepEqual(readdirSync(a.dir).sort(), ['claims.json', 'meta.json', 'versions']);
  } finally { f.close(); }
});

test('notes on a source keep their version; a passage another version lost is "changed"; asking goes to the Tutor', async () => {
  const f = fixture();
  try {
    const v1 = 'Alpha passage stays here.\n\nBeta passage goes away.\n';
    const b = writeSource(f.learning, 'synthetic-b', [{ text: v1 }]);
    const note = async (exact: string, extra: Record<string, unknown> = {}) => {
      const response = await f.post('/api/sources/synthetic-b/notes', { requestId: randomUUID(), revision: b.shas[0], kind: 'highlight', text: '', anchor: { selector: { exact } }, ...extra });
      assert.equal(response.status, 200, await response.clone().text());
      return await response.json() as PageNote;
    };
    const kept = await note('Alpha passage stays'), lost = await note('Beta passage goes');
    assert.equal(kept.store, 'source'); assert.equal(kept.revision, b.shas[0]); assert.equal(kept.pageVersion, 1);
    const unknown = await f.post('/api/sources/synthetic-b/notes', { requestId: randomUUID(), revision: '0'.repeat(64), kind: 'highlight', text: '', anchor: { selector: { exact: 'Alpha' } } });
    assert.equal(unknown.status, 404, 'a version the source does not have');
    let detail = await f.get<SourceDetail>('/api/sources/synthetic-b');
    assert.deepEqual(detail.anchors, { [kept.id]: 'here', [lost.id]: 'here' });
    // ingest.py saves a new version that keeps one passage and drops the other.
    const v2 = 'Alpha passage stays here.\n\nGamma passage replaces it.\n';
    writeSource(f.learning, 'synthetic-b', [{ text: v1 }, { text: v2 }]);
    detail = await f.get<SourceDetail>('/api/sources/synthetic-b');
    assert.deepEqual(detail.anchors, { [kept.id]: 'here', [lost.id]: 'changed' });
    const notes = (await f.get<{ notes: PageNote[] }>('/api/sources/synthetic-b/notes')).notes;
    assert.deepEqual(notes.map(n => [n.id, n.revision, n.pageVersion]), [[kept.id, b.shas[0], 1], [lost.id, b.shas[0], 1]], 'a note keeps the version it was written on');
    // Ask the Tutor: the comment with its passage goes to the Tutor, who keeps the sources.
    const asked = await note('Gamma passage', { kind: 'comment', text: 'Why was the beta passage replaced?', askAgent: true, revision: sha(v2) });
    assert.equal(asked.pageVersion, 2);
    assert.equal(f.sent.length, 1); assert.equal(f.sent[0].target, tutor);
    assert.match(f.sent[0].text, /the raw source "Synthetic synthetic-b"/);
    assert.ok(f.sent[0].text.includes(`/sources/synthetic-b#note-${asked.id}`) && f.sent[0].text.includes('Passage: "Gamma passage"'));
    assert.equal(f.service.pageNotes.get(asked.id).delivery?.to, tutor);
  } finally { f.close(); }
});

test('his annotations import once as his notes; a later Board edit wins; connections show both ways', async () => {
  const f = fixture();
  try {
    const a = writeSource(f.learning, 'synthetic-a', [{ text: ARTICLE_V1 }]);
    const c = writeSource(f.learning, 'synthetic-c', [{ text: 'A synthetic talk about coordination between many agents.\n' }]);
    const annotations = (h2Text: string, target = a.shas[0]) => JSON.stringify({ schema: 'learning.annotations/1', sourceId: 'synthetic-a', annotations: [
      { id: 'h1', type: 'highlight', author: 'owner', enteredBy: 'tutor', enteredAt: '2026-11-07', via: 'synthetic chat',
        target: { sourceId: 'synthetic-a', sha256: target, selector: { type: 'TextQuoteSelector', exact: 'The top layer stays small.', prefix: 'notes.\n\n- ', suffix: '\n- A wrong' } } },
      { id: 'h2', type: 'highlight', author: 'owner', enteredBy: 'tutor', enteredAt: '2026-11-07',
        target: { sourceId: 'synthetic-a', sha256: target, selector: { type: 'TextQuoteSelector', exact: 'An offline pass rereads the transcripts', prefix: '## Dreaming\n\n' } },
        comment: { text: h2Text, original: 'synthetic words as he said them', links: [{ sourceId: 'synthetic-c', why: 'the same idea for coordination' }] } },
    ] });
    writeFileSync(join(a.dir, 'annotations.json'), annotations('Same pattern as the coordination talk.'));
    writeFileSync(join(c.dir, 'claims.json'), JSON.stringify({ claims: [], notes: [
      { noteId: 'trend-synthetic', kind: 'trend', text: 'Both sources move memory and coordination to the model.', claimIds: [], sourceIds: ['synthetic-a', 'synthetic-c'], links: [], author: 'tutor', at: '2026-11-07', status: 'open' },
    ] }));

    await f.get<SourceDetail>('/api/sources/synthetic-a');
    await f.get<SourcesSnapshot>('/api/sources');
    const detail = await f.get<SourceDetail>('/api/sources/synthetic-a');
    let notes = (await f.get<{ notes: PageNote[] }>('/api/sources/synthetic-a/notes')).notes;
    assert.equal(notes.length, 2, 'imported once, however many reads');
    const [h1, h2] = notes;
    assert.equal(h1.id, importedNoteId('synthetic-a', 'h1')); assert.equal(h2.id, importedNoteId('synthetic-a', 'h2'));
    assert.deepEqual(h1.author, { kind: 'owner' }); assert.equal(h1.kind, 'highlight'); assert.equal(h1.createdAt, '2026-11-07T00:00:00.000Z');
    assert.equal(h2.kind, 'comment'); assert.equal(h2.text, 'Same pattern as the coordination talk.');
    assert.equal(h2.imported?.original, 'synthetic words as he said them');
    assert.deepEqual(h2.imported?.links, [{ sourceId: 'synthetic-c', title: 'Synthetic synthetic-c', why: 'the same idea for coordination' }]);
    assert.deepEqual(detail.anchors, { [h1.id]: 'here', [h2.id]: 'here' }, 'raw selectors resolve on the reader text');
    assert.deepEqual(detail.connections.map(x => [x.direction, x.sourceId, x.why]), [['out', 'synthetic-c', 'the same idea for coordination']]);
    assert.deepEqual(detail.remarks.map(r => [r.noteId, r.from, r.sources.map(s => s.id)]), [['trend-synthetic', 'synthetic-c', ['synthetic-c']]]);
    const other = await f.get<SourceDetail>('/api/sources/synthetic-c');
    assert.deepEqual(other.connections.map(x => [x.direction, x.sourceId, x.noteId]), [['in', 'synthetic-a', h2.id]]);
    assert.deepEqual(other.remarks.map(r => r.noteId), ['trend-synthetic']);
    assert.equal((await f.get<SourcesSnapshot>('/api/sources')).sources.find(s => s.id === 'synthetic-a')!.notes, 2);

    // He edits h2 in the Board; then the Tutor rewrites the file (new words, re-pointed to a new version).
    assert.equal((await f.post(`/api/page-notes/${h2.id}`, { text: 'My Board words.' })).status, 200);
    writeSource(f.learning, 'synthetic-a', [{ text: ARTICLE_V1 }, { text: ARTICLE_V2 }]);
    writeFileSync(join(a.dir, 'annotations.json'), annotations('The Tutor rewrote this comment.', sha(ARTICLE_V2)));
    await f.get<SourceDetail>('/api/sources/synthetic-a');
    notes = (await f.get<{ notes: PageNote[] }>('/api/sources/synthetic-a/notes')).notes;
    assert.equal(notes.length, 2, 're-import updates, never duplicates');
    const edited = notes.find(n => n.id === h2.id)!;
    assert.equal(edited.text, 'My Board words.', 'his later Board edit wins');
    assert.equal(edited.revision, sha(ARTICLE_V2), 'the passage follows the re-pointed annotation'); assert.equal(edited.pageVersion, 2);
    assert.equal(notes.find(n => n.id === h1.id)!.revision, sha(ARTICLE_V2));
    // A new service (a restart) reads the same file: still two notes.
    const again = serviceFor(f.home, f.learning, f.db);
    await again.sources.detail('synthetic-a', false);
    assert.equal(again.pageNotes.list('synthetic-a', 'source').length, 2);
  } finally { f.close(); }
});

test('observer mode masks a source whose words name the private subject; capture is refused outside the Board page', async () => {
  const f = fixture();
  setPrivateWordsReader(() => ({ ...emptyPrivateWords(), words: ["zephyr"] })); // the Board ships no private words: this test names its own
  try {
    writeSource(f.learning, 'synthetic-open', [{ text: 'An open synthetic passage about caches.\n' }]);
    const hidden = writeSource(f.learning, 'synthetic-hidden', [{ text: "A zephyr synthetic passage.\n" }]);
    assert.equal((await f.post('/api/sources/synthetic-hidden/notes', { requestId: randomUUID(), revision: hidden.shas[0], kind: 'comment', text: 'A synthetic comment.', anchor: { selector: { exact: 'synthetic passage' } } })).status, 200);
    const observer = { Cookie: 'mb_observer=1' };
    const masked = await f.get<SourceDetail>('/api/sources/synthetic-hidden', observer);
    assert.equal(masked.masked, true); assert.equal(masked.blocks, null); assert.equal(masked.source.title, 'Private source'); assert.equal(masked.source.url, null);
    assert.deepEqual((await f.get<{ notes: PageNote[] }>('/api/sources/synthetic-hidden/notes', observer)).notes, []);
    const list = await f.get<SourcesSnapshot>('/api/sources', observer);
    assert.deepEqual(list.sources.map(s => s.id), ['synthetic-open'], 'an observer list leaves the private source out, its id too');
    assert.ok(!JSON.stringify(list).includes("zephyr") && !JSON.stringify(masked).includes("zephyr"));
    assert.equal((await f.get<SourceDetail>('/api/sources/synthetic-hidden')).masked, false, 'his own reading is not masked by the text');

    // Sol, PR 162: a private source linked to a public one must not leak through the public one's remarks, connections or links.
    const secretSource = writeSource(f.learning, 'synthetic-secret-a', [{ text: 'An ordinary synthetic passage about caches.\n' }], { title: "Synthetic zephyr notes" });
    const open = writeSource(f.learning, 'synthetic-public-b', [{ text: 'A public synthetic passage about memory layers.\n' }]);
    writeFileSync(join(secretSource.dir, 'claims.json'), JSON.stringify({ claims: [], notes: [
      { noteId: 'secret-remark', kind: 'trend', text: 'SECRET_REMARK about both sources.', claimIds: [], sourceIds: ['synthetic-secret-a', 'synthetic-public-b'], links: [], author: 'tutor', at: '2026-11-07', status: 'open' },
    ] }));
    writeFileSync(join(secretSource.dir, 'annotations.json'), JSON.stringify({ annotations: [
      { id: 's1', author: 'owner', enteredBy: 'tutor', target: { sha256: secretSource.shas[0], selector: { exact: 'ordinary synthetic passage' } },
        comment: { text: 'SECRET_COMMENT on caches.', original: 'SECRET_ORIGINAL', links: [{ sourceId: 'synthetic-public-b', why: 'SECRET_CONNECTION' }] } },
    ] }));
    writeFileSync(join(open.dir, 'annotations.json'), JSON.stringify({ annotations: [
      { id: 'b1', author: 'owner', enteredBy: 'tutor', target: { sha256: open.shas[0], selector: { exact: 'public synthetic passage' } },
        comment: { text: 'A public comment.', links: [{ sourceId: 'synthetic-secret-a', why: 'SECRET_OUTBOUND' }] } },
    ] }));
    await f.get<SourcesSnapshot>('/api/sources');
    const watched = {
      list: await f.get<SourcesSnapshot>('/api/sources', observer),
      detail: await f.get<SourceDetail>('/api/sources/synthetic-public-b', observer),
      notes: await f.get<{ notes: PageNote[] }>('/api/sources/synthetic-public-b/notes', observer),
      secret: await f.get<SourceDetail>('/api/sources/synthetic-secret-a', observer),
      secretNotes: await f.get<{ notes: PageNote[] }>('/api/sources/synthetic-secret-a/notes', observer),
    };
    const seen = JSON.stringify(watched), elsewhere = JSON.stringify({ list: watched.list, detail: watched.detail, notes: watched.notes });
    for (const marker of ['SECRET_', "zephyr"]) assert.ok(!seen.includes(marker), `an observer never receives ${marker}`);
    assert.ok(!elsewhere.includes('synthetic-secret-a'), 'nor the private source\'s id through the public one or the list');
    assert.equal(watched.detail.masked, false, 'the public source itself stays readable');
    assert.equal(watched.notes.notes.length, 1, 'his public comment stays, without its private link');
    assert.deepEqual(watched.notes.notes[0].imported?.links, []);
    // His own reading: the same items arrive marked private, and the reader masks them until he reveals private text.
    const own = await f.get<SourceDetail>('/api/sources/synthetic-public-b');
    assert.ok(own.remarks.length === 1 && own.remarks.every(remark => remark.private), 'a remark from a private source is marked');
    assert.ok(own.connections.length === 2 && own.connections.every(connection => connection.private), 'both connections to the private source are marked');
    assert.ok(own.connections.every(connection => connection.title === null), 'a private title never travels as a title');
    const ownNotes = (await f.get<{ notes: PageNote[] }>('/api/sources/synthetic-public-b/notes')).notes;
    assert.deepEqual(ownNotes[0].imported?.links.map(link => [link.sourceId, link.private, link.title]), [['synthetic-secret-a', true, null]]);

    // Capture refusals: no Origin, another Origin, no action header, the observer, an unknown field, a local address, no tool credential.
    const body = { url: 'https://synthetic.invalid/post' };
    const json = { 'Content-Type': 'application/json' };
    assert.equal((await f.post('/api/sources/capture', body, json)).status, 403);
    assert.equal((await f.post('/api/sources/capture', body, { ...json, Origin: 'https://synthetic.invalid', 'X-Master-Board-Action': 'local' })).status, 403);
    assert.equal((await f.post('/api/sources/capture', body, { ...json, Origin: origin })).status, 403, 'the Board action header is required');
    const observed = await f.post('/api/sources/capture', body, { ...json, Origin: origin, 'X-Master-Board-Action': 'local', Cookie: 'mb_observer=1' });
    assert.equal(observed.status, 403); assert.equal((await observed.json() as { code: string }).code, 'OBSERVER_READ_ONLY');
    assert.equal((await f.post('/api/sources/capture', { ...body, script: 'x' })).status, 400, 'strict input');
    const local = await f.post('/api/sources/capture', { url: 'http://127.0.0.1:47831/today' });
    assert.equal(local.status, 400); assert.equal((await local.json() as { code: string }).code, 'SOURCE_URL_NOT_PUBLIC');
    assert.equal((await f.post('/artifact-api/sources/capture', body, json)).status, 403, 'an agent needs the tool credential');
    assert.equal((await f.post('/artifact-api/sources/capture', body, { ...json, Authorization: `Bearer ${'a'.repeat(64)}` })).status, 403);
    assert.equal(readdirSync(join(f.learning, 'knowledge', 'sources')).length, 4, 'no refusal wrote anything');
  } finally { f.close(); }
});

const realIngest = join(homedir(), 'projects', 'learning', 'bin', 'ingest.py');
test('a pasted link is fetched, saved by ingest.py (its one write path), and the Tutor gets one event', {skip: process.env.REGIE_EXTERNAL_TESTS !== '1' || (!existsSync(realIngest) && 'ingest.py is not on this Mac')}, async () => {
  const f = fixture();
  try {
    // A temporary learning root: a copy of ingest.py and a stand-in for the Board CLI it calls. The real knowledge folder is never touched.
    mkdirSync(join(f.learning, 'bin'));
    copyFileSync(realIngest, join(f.learning, 'bin', 'ingest.py'));
    const calls = join(f.home, 'board-calls.log');
    writeFileSync(join(f.learning, 'bin', 'board-artifacts'), `#!/bin/sh
echo "$1" >> "${calls}"
case "$1" in
  --help) echo "register origin get tutor-event" ;;
  get) exit 1 ;;
  register) echo '{"artifact":{"revision":"${'1'.repeat(64)}"}}' ;;
  origin) echo '{"revision":"${'2'.repeat(64)}"}' ;;
  tutor-event) echo '{}' ;;
esac
`);
    chmodSync(join(f.learning, 'bin', 'board-artifacts'), 0o755);
    let fetched = 0;
    f.service.sourceFetch = (async () => {
      fetched += 1;
      return new Response('<html><head><title>Synthetic captured post</title><meta name="author" content="Synthetic Writer"></head>'
        + '<body><nav>Site menu</nav><article><h1>Synthetic captured post</h1><p>The captured paragraph explains layered agent memory in synthetic words.</p></article></body></html>',
      { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    }) as typeof fetch;
    const response = await f.post('/api/sources/capture', { url: 'https://synthetic.invalid/captured-post' });
    assert.equal(response.status, 200, await response.clone().text());
    const receipt = await response.json() as { id: string; existing: boolean; url: string; tutorEvent: string };
    assert.equal(fetched, 1); assert.equal(receipt.existing, false); assert.equal(receipt.tutorEvent, 'sent');
    assert.equal(receipt.url, `/sources/${receipt.id}`);
    const meta = JSON.parse(readFileSync(join(f.learning, 'knowledge', 'sources', receipt.id, 'meta.json'), 'utf8'));
    assert.equal(meta.title, 'Synthetic captured post'); assert.equal(meta.author, 'Synthetic Writer'); assert.equal(meta.versions.length, 1);
    const saved = readFileSync(join(f.learning, 'knowledge', 'sources', receipt.id, meta.versions[0].file), 'utf8');
    assert.ok(saved.includes('layered agent memory') && !saved.includes('Site menu'));
    const events = () => readFileSync(calls, 'utf8').split('\n').filter(line => line === 'tutor-event').length;
    assert.equal(events(), 1);
    const detail = await f.get<SourceDetail>(`/api/sources/${receipt.id}`);
    assert.ok(blocksText(detail.blocks!).includes('The captured paragraph explains layered agent memory'));
    // The same page again: nothing new is saved, and the Tutor is not told twice.
    const again = await (await f.post('/api/sources/capture', { url: 'https://synthetic.invalid/captured-post' })).json() as { id: string; existing: boolean };
    assert.equal(again.id, receipt.id); assert.equal(again.existing, true); assert.equal(events(), 1);
    assert.equal((await f.get<SourcesSnapshot>('/api/sources')).sources.length, 1);
  } finally { f.close(); }
});
