import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isJsonlSource,
  parseJsonlWindow,
  readSourcePeek,
  SOURCE_PEEK_FORBIDDEN,
  SOURCE_PEEK_NOT_FOUND,
  SourcePeekQuerySchema,
  sourcePeekLabel,
  sourcePeekQuery,
  type SourcePeekDeps,
  type SourcePeekSessionPage,
} from '../server/source-peek';
import type { ReviewArtifactDetail, ReviewConversationMessage } from '../shared/review-card';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { SourceLibrary, urlKey } from '../server/sources';
import { highlightQuoteParts, pageBlocks, resolvePeekPdf, SOURCE_PEEK_INVALID, type SourcePeekSourceDetail } from '../server/source-peek';
import { sourceBlocks } from '../shared/sources';

/* Synthetic data only: book reviews, cooking recipes, a made-up conversation about bread, bread pages and sources on example.org. */

const BOOKS = ['Le Jardin d’hiver', 'Mer de sel', 'La Carte du ciel', 'Petit traité du pain', 'Les Horloges', 'Nuit claire', 'Le Phare', 'Sept rivières',
  'L’Atelier bleu', 'Graines', 'Le Pont de bois', 'Contre-jour', 'Les Lampes', 'Vent du nord', 'Le Verger'];

function bookReviews(count = 20): string {
  const rows: string[] = [];
  for (let i = 1; i <= count; i++) {
    rows.push(JSON.stringify({ id: i, title: BOOKS[(i - 1) % BOOKS.length], stars: (i % 5) + 1, review: `Lecture ${i} : rythme régulier, fin attendue.`, tags: ['roman', i % 2 ? 'court' : 'long'] }));
  }
  return `${rows.join('\n')}\n`;
}

const tmpRoots: string[] = [];
function sandbox() {
  const base = mkdtempSync(join(tmpdir(), 'source-peek-'));
  tmpRoots.push(base);
  const root = join(base, 'allowed');
  const outside = join(base, 'outside');
  mkdirSync(root);
  mkdirSync(outside);
  return { base, root, outside };
}
test.after(() => { for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true }); });

const noSession: SourcePeekDeps['session'] = () => null;
const noArtifact: SourcePeekDeps['artifactDetail'] = () => null;
const fileDeps = (root: string): SourcePeekDeps => ({ allowedRoots: [root], session: noSession, artifactDetail: noArtifact });

/* parseJsonlWindow */

test('parseJsonlWindow reads a 20-line dataset and jumps to line 12', () => {
  const window = parseJsonlWindow(bookReviews(20), 12);
  assert.equal(window.totalLines, 20);
  assert.equal(window.focusLine, 12);
  assert.equal(window.startLine, 1);
  assert.equal(window.endLine, 20);
  assert.equal(window.truncated, false);
  assert.equal(window.rows.length, 20);
  const row = window.rows.find(r => r.line === 12)!;
  assert.deepEqual((row.data as { id: number }).id, 12);
  assert.equal((row.data as { title: string }).title, 'Contre-jour');
  assert.equal(row.parseError, undefined);
  // Raw keeps the exact line text; data is the structured value.
  assert.equal(row.raw, bookReviews(20).split('\n')[11]);
  assert.deepEqual(row.data, JSON.parse(row.raw));
});

test('parseJsonlWindow keeps a malformed line as raw text with its parse error', () => {
  const lines = bookReviews(20).split('\n');
  lines[6] = '{"id": 7, "title": "Les Horloges", "stars": 4,'; // line 7, cut short
  lines[9] = ''; // line 10, blank: skipped but numbers stay true
  const window = parseJsonlWindow(lines.join('\n'), 7);
  const bad = window.rows.find(r => r.line === 7)!;
  assert.ok(bad.parseError, 'the cut line has a parse error');
  assert.equal(bad.data, null);
  assert.equal(bad.raw, lines[6]);
  assert.equal(window.rows.some(r => r.line === 10), false);
  assert.equal((window.rows.find(r => r.line === 11)!.data as { id: number }).id, 11);
});

test('parseJsonlWindow keeps 80 rows at most around the focus on a large dataset', () => {
  const window = parseJsonlWindow(bookReviews(500), 250);
  assert.equal(window.totalLines, 500);
  assert.equal(window.rows.length, 80);
  assert.equal(window.startLine, 210);
  assert.equal(window.endLine, 289);
  assert.equal(window.truncated, true);
  const end = parseJsonlWindow(bookReviews(500), 499, 1000);
  assert.equal(end.rows.length, 80, 'the radius is capped at 40');
  assert.equal(end.endLine, 500);
  assert.equal(end.startLine, 421);
});

test('isJsonlSource detects by extension, by format, or by the first lines', () => {
  assert.equal(isJsonlSource({ path: '/x/reviews.jsonl', text: 'not json' }), true);
  assert.equal(isJsonlSource({ path: '/x/reviews.ndjson', text: '' }), true);
  assert.equal(isJsonlSource({ path: '/x/notes.txt', format: 'jsonl', text: '' }), true);
  assert.equal(isJsonlSource({ path: '/x/reviews.jsonl', format: 'text', text: bookReviews(3) }), false);
  assert.equal(isJsonlSource({ path: '/x/data.log', text: `\n${bookReviews(2)}` }), true);
  assert.equal(isJsonlSource({ path: '/x/recipe.md', text: '# Crêpes\n{"a":1}\nfarine, lait, œufs\n' }), false);
});

test('labels and query strings for citation chips', () => {
  assert.equal(sourcePeekLabel({ kind: 'file', path: '/x/recipe.md', line: 14 }), 'L14');
  assert.equal(sourcePeekLabel({ kind: 'file', path: '/x/recipe.md', line: 14, endLine: 20 }), 'L14–20');
  assert.equal(sourcePeekLabel({ kind: 'file', path: '/x/reviews.jsonl', line: 12 }), 'JSONL #12');
  assert.equal(sourcePeekLabel({ kind: 'file', path: '/x/recipe.md' }), 'Voir source');
  const query = sourcePeekQuery({ kind: 'file', path: '/x/a b.jsonl', line: 12 });
  const parsed = SourcePeekQuerySchema.parse(Object.fromEntries(new URLSearchParams(query)));
  assert.deepEqual(parsed, { kind: 'file', path: '/x/a b.jsonl', line: 12 });
  assert.deepEqual(SourcePeekQuerySchema.parse({ kind: 'conversation', sessionId: 's', messageId: 'm', before: '3' }), { kind: 'conversation', sessionId: 's', messageId: 'm', before: 3 });
  assert.equal(SourcePeekQuerySchema.safeParse({ kind: 'file' }).success, false);
  assert.equal(SourcePeekQuerySchema.safeParse({ kind: 'conversation', sessionId: 's', messageId: 'm', after: '99' }).success, false);
  assert.equal(SourcePeekQuerySchema.safeParse({ kind: 'shell', cmd: 'ls' }).success, false);
});

/* readSourcePeek: file */

test('readSourcePeek file: a recipe scrolled to its cited lines', async () => {
  const { root } = sandbox();
  const recipe = ['# Crêpes', '', '## Ingrédients', '- 250 g de farine', '- 4 œufs', '- 50 cl de lait', '', '## Étapes', '1. Mélanger la farine et les œufs.', '2. Ajouter le lait petit à petit.', '3. Laisser reposer une heure.'];
  const path = join(root, 'crepes.md');
  writeFileSync(path, `${recipe.join('\n')}\n`);
  const result = await readSourcePeek({ kind: 'file', path, line: 9, endLine: 10 }, fileDeps(root));
  assert.ok(result.ok);
  const peek = result.peek;
  assert.equal(peek.kind, 'file');
  if (peek.kind !== 'file') return;
  assert.equal(peek.name, 'crepes.md');
  assert.equal(peek.totalLines, 11);
  assert.equal(peek.startLine, 1);
  assert.equal(peek.endLine, 11);
  assert.equal(peek.focusStart, 9);
  assert.equal(peek.focusEnd, 10);
  assert.equal(peek.isJsonl, false);
  assert.equal(peek.jsonlRows, undefined);
  assert.equal(peek.truncated, false);
  assert.deepEqual(peek.lines[8], { line: 9, text: '1. Mélanger la farine et les œufs.' });
});

test('readSourcePeek file: a long text keeps 250 lines around the focus', async () => {
  const { root } = sandbox();
  const path = join(root, 'pasta-steps.txt');
  writeFileSync(path, Array.from({ length: 1000 }, (_, i) => `étape ${i + 1}: remuer les pâtes`).join('\n'));
  const result = await readSourcePeek({ kind: 'file', path, line: 600 }, fileDeps(root));
  assert.ok(result.ok && result.peek.kind === 'file');
  if (!result.ok || result.peek.kind !== 'file') return;
  assert.equal(result.peek.lines.length, 250);
  assert.equal(result.peek.startLine, 475);
  assert.equal(result.peek.endLine, 724);
  assert.equal(result.peek.truncated, true);
  assert.equal(result.peek.totalLines, 1000);
});

test('readSourcePeek file: a .jsonl dataset returns structured rows at the cited line', async () => {
  const { root } = sandbox();
  const path = join(root, 'book-reviews.jsonl');
  writeFileSync(path, bookReviews(15));
  const result = await readSourcePeek({ kind: 'file', path, line: 12 }, fileDeps(root));
  assert.ok(result.ok && result.peek.kind === 'file');
  if (!result.ok || result.peek.kind !== 'file') return;
  assert.equal(result.peek.isJsonl, true);
  assert.equal(result.peek.totalLines, 15);
  assert.equal(result.peek.jsonlRows!.length, 15);
  const row = result.peek.jsonlRows!.find(r => r.line === 12)!;
  assert.equal((row.data as { title: string }).title, 'Contre-jour');
  assert.equal(result.peek.lines[11].text, row.raw, 'raw mode shows the same line');
  const asText = await readSourcePeek({ kind: 'file', path, line: 12, format: 'text' }, fileDeps(root));
  assert.ok(asText.ok && asText.peek.kind === 'file' && asText.peek.isJsonl === false && !asText.peek.jsonlRows);
});

test('readSourcePeek file: a dataset over 1 MB is streamed and still windowed', async () => {
  const { root } = sandbox();
  const path = join(root, 'big-reviews.jsonl');
  writeFileSync(path, bookReviews(14_000));
  const result = await readSourcePeek({ kind: 'file', path, line: 9000 }, fileDeps(root));
  assert.ok(result.ok && result.peek.kind === 'file');
  if (!result.ok || result.peek.kind !== 'file') return;
  assert.equal(result.peek.totalLines, 14_000);
  assert.equal(result.peek.jsonlRows!.length, 80);
  assert.equal((result.peek.jsonlRows!.find(r => r.line === 9000)!.data as { id: number }).id, 9000);
  assert.equal(result.peek.lines.length, 250);
  assert.equal(result.peek.lines.find(l => l.line === 9000)!.text, result.peek.jsonlRows!.find(r => r.line === 9000)!.raw);
});

test('readSourcePeek file: traversal, symlinks out and relative paths are refused with 403', async () => {
  const { root, outside } = sandbox();
  const secret = join(outside, 'other-recipe.md');
  writeFileSync(secret, '# Soupe\n');
  const traversal = await readSourcePeek({ kind: 'file', path: join(root, '..', 'outside', 'other-recipe.md') }, fileDeps(root));
  assert.deepEqual(traversal.ok ? null : [traversal.code, traversal.status], [SOURCE_PEEK_FORBIDDEN, 403]);
  symlinkSync(secret, join(root, 'link.md'));
  const viaLink = await readSourcePeek({ kind: 'file', path: join(root, 'link.md') }, fileDeps(root));
  assert.deepEqual(viaLink.ok ? null : [viaLink.code, viaLink.status], [SOURCE_PEEK_FORBIDDEN, 403]);
  const missingOutside = await readSourcePeek({ kind: 'file', path: join(outside, 'nothing.md') }, fileDeps(root));
  assert.deepEqual(missingOutside.ok ? null : [missingOutside.code, missingOutside.status], [SOURCE_PEEK_FORBIDDEN, 403], 'a missing path outside never says 404');
  const relative = await readSourcePeek({ kind: 'file', path: 'crepes.md' }, fileDeps(root));
  assert.equal(relative.ok ? null : relative.status, 403);
});

test('readSourcePeek file: a missing file inside the roots is 404, a folder too', async () => {
  const { root } = sandbox();
  const missing = await readSourcePeek({ kind: 'file', path: join(root, 'gone.md') }, fileDeps(root));
  assert.deepEqual(missing.ok ? null : [missing.code, missing.status], [SOURCE_PEEK_NOT_FOUND, 404]);
  mkdirSync(join(root, 'folder'));
  const folder = await readSourcePeek({ kind: 'file', path: join(root, 'folder') }, fileDeps(root));
  assert.equal(folder.ok ? null : folder.status, 404);
});

/* readSourcePeek: conversation */

const conversation: ReviewConversationMessage[] = Array.from({ length: 30 }, (_, i) => ({
  id: `m${i + 1}`,
  role: i % 2 ? 'assistant' : 'user',
  text: i % 2 ? `Réponse ${i + 1} : ajoute un peu d’eau tiède à la pâte à pain.` : `Question ${i + 1} : combien de temps pour la levée ?`,
  createdAt: new Date(Date.UTC(2026, 0, 10, 9, i)).toISOString(),
}));

/** Pages of 10, newest first: the latest page is m21..m30, its cursor leads to m11..m20, then m1..m10. */
function pagedSession(messages = conversation): { session: SourcePeekDeps['session']; calls: (string | undefined)[] } {
  const calls: (string | undefined)[] = [];
  const session = (id: string, before?: string): SourcePeekSessionPage | null => {
    calls.push(before);
    if (id !== 'bread-chat') return null;
    const end = before ? Number(before) : messages.length;
    const start = Math.max(0, end - 10);
    return { messages: messages.slice(start, end), history: { before: start > 0 ? String(start) : null, hasMore: start > 0 } };
  };
  return { session, calls };
}

test('readSourcePeek conversation: default window of 6 around the cited message, found on an older page', async () => {
  const { session, calls } = pagedSession();
  const result = await readSourcePeek({ kind: 'conversation', sessionId: 'bread-chat', messageId: 'm15' }, { allowedRoots: [], session, artifactDetail: noArtifact });
  assert.ok(result.ok && result.peek.kind === 'conversation');
  if (!result.ok || result.peek.kind !== 'conversation') return;
  const peek = result.peek;
  assert.deepEqual(peek.turns.map(t => t.id), ['m9', 'm10', 'm11', 'm12', 'm13', 'm14', 'm15', 'm16', 'm17', 'm18', 'm19', 'm20', 'm21']);
  assert.equal(peek.turns[peek.focusIndex].id, 'm15');
  assert.equal(peek.turns[peek.focusIndex].highlight, 'focus');
  assert.equal(peek.turns.filter(t => t.highlight).length, 1);
  assert.equal(peek.turns[peek.focusIndex].speaker, 'Owner');
  assert.equal(peek.hasMoreBefore, true);
  assert.equal(peek.hasMoreAfter, true);
  assert.deepEqual(calls, [undefined, '20', '10']);
});

test('readSourcePeek conversation: before/after grow the window up to the ends', async () => {
  const { session } = pagedSession();
  const deps: SourcePeekDeps = { allowedRoots: [], session, artifactDetail: noArtifact };
  const small = await readSourcePeek({ kind: 'conversation', sessionId: 'bread-chat', messageId: 'm28', before: 1, after: 1 }, deps);
  assert.ok(small.ok && small.peek.kind === 'conversation');
  if (!small.ok || small.peek.kind !== 'conversation') return;
  assert.deepEqual(small.peek.turns.map(t => t.id), ['m27', 'm28', 'm29']);
  assert.equal(small.peek.hasMoreBefore, true);
  assert.equal(small.peek.hasMoreAfter, true);
  const wide = await readSourcePeek({ kind: 'conversation', sessionId: 'bread-chat', messageId: 'm28', before: 25, after: 25 }, deps);
  assert.ok(wide.ok && wide.peek.kind === 'conversation');
  if (!wide.ok || wide.peek.kind !== 'conversation') return;
  assert.equal(wide.peek.turns.length, 28, 'm3..m30: 25 before, the cited one, 2 after');
  assert.equal(wide.peek.turns[0].id, 'm3');
  assert.equal(wide.peek.hasMoreBefore, true);
  assert.equal(wide.peek.hasMoreAfter, false);
  const capped = await readSourcePeek({ kind: 'conversation', sessionId: 'bread-chat', messageId: 'm5', before: 99, after: 0 }, deps);
  assert.ok(capped.ok && capped.peek.kind === 'conversation');
  if (!capped.ok || capped.peek.kind !== 'conversation') return;
  assert.deepEqual(capped.peek.turns.map(t => t.id), ['m1', 'm2', 'm3', 'm4', 'm5']);
  assert.equal(capped.peek.hasMoreBefore, false);
  assert.equal(capped.peek.hasMoreAfter, true);
});

test('readSourcePeek conversation: an unknown session or message is 404', async () => {
  const { session } = pagedSession();
  const deps: SourcePeekDeps = { allowedRoots: [], session, artifactDetail: noArtifact };
  const noChat = await readSourcePeek({ kind: 'conversation', sessionId: 'other', messageId: 'm1' }, deps);
  assert.equal(noChat.ok ? null : noChat.status, 404);
  const noMessage = await readSourcePeek({ kind: 'conversation', sessionId: 'bread-chat', messageId: 'm999' }, deps);
  assert.equal(noMessage.ok ? null : noMessage.code, SOURCE_PEEK_NOT_FOUND);
  const throwing = await readSourcePeek({ kind: 'conversation', sessionId: 'x', messageId: 'm1' }, { ...deps, session: () => { throw new Error('private'); } });
  assert.equal(throwing.ok ? null : throwing.status, 404);
});

/* readSourcePeek: artifact */

const recipeBook: ReviewArtifactDetail = {
  artifact: { title: 'Carnet de recettes', summary: 'Trois recettes simples.' },
  document: {
    blocks: [
      { type: 'heading', id: 'soupe', level: 2, text: 'Soupe de légumes' },
      { type: 'text', id: 'b1', markdown: 'Couper les carottes et les poireaux.' },
      { type: 'heading', id: 'soupe-astuce', level: 3, text: 'Astuce' },
      { type: 'text', id: 'b2', markdown: 'Ajouter une pincée de cumin.' },
      { type: 'heading', id: 'tarte', level: 2, text: 'Tarte aux pommes' },
      { type: 'text', id: 'b3', markdown: 'Étaler la pâte, disposer les pommes.' },
      { type: 'image', id: 'img' },
    ],
  },
};

test('readSourcePeek artifact: every block, the cited section lit up to the next heading of its level', async () => {
  const deps: SourcePeekDeps = { allowedRoots: [], session: noSession, artifactDetail: id => (id === 'recipes' ? recipeBook : null) };
  const result = await readSourcePeek({ kind: 'artifact', id: 'recipes', sectionId: 'soupe' }, deps);
  assert.ok(result.ok && result.peek.kind === 'artifact');
  if (!result.ok || result.peek.kind !== 'artifact') return;
  assert.equal(result.peek.title, 'Carnet de recettes');
  assert.equal(result.peek.sectionId, 'soupe');
  assert.deepEqual(result.peek.blocks.map(b => [b.id, b.kind, !!b.highlight]), [
    ['soupe', 'heading', true], ['b1', 'text', true], ['soupe-astuce', 'heading', true], ['b2', 'text', true],
    ['tarte', 'heading', false], ['b3', 'text', false],
  ]);
  const whole = await readSourcePeek({ kind: 'artifact', id: 'recipes' }, deps);
  assert.ok(whole.ok && whole.peek.kind === 'artifact' && whole.peek.blocks.every(b => !b.highlight));
});

test('readSourcePeek artifact: a private review artifact and an unknown one are 404', async () => {
  const deps: SourcePeekDeps = {
    allowedRoots: [], session: noSession,
    artifactDetail: () => recipeBook,
    isPrivateArtifact: id => id === 'private-review',
  };
  const hidden = await readSourcePeek({ kind: 'artifact', id: 'private-review' }, deps);
  assert.deepEqual(hidden.ok ? null : [hidden.code, hidden.status], [SOURCE_PEEK_NOT_FOUND, 404]);
  const unknown = await readSourcePeek({ kind: 'artifact', id: 'nope' }, { ...deps, artifactDetail: () => { throw new Error('unknown'); } });
  assert.equal(unknown.ok ? null : unknown.status, 404);
});

/* ───────────── Lot 2D: every cited kind ───────────── */

const FAKE_PDF = '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n';
const SHA = 'a'.repeat(64), SHA_PDF = 'b'.repeat(64);

function recipesCsv(count = 200): string {
  const rows = ['id,plat,ingrédients,minutes'];
  for (let i = 1; i <= count; i++) rows.push(`${i},Plat ${i},"farine, sel et eau ${i}",${10 + (i % 50)}`);
  return `${rows.join('\n')}\n`;
}

test('highlightQuoteParts: exact, case-insensitive, whitespace-folded and typographic matches', () => {
  assert.deepEqual(highlightQuoteParts("Laisser zorbax la pâte une heure.", "zorbax la pâte"), [
    { text: 'Laisser ', hit: false }, { text: "zorbax la pâte", hit: true }, { text: ' une heure.', hit: false }]);
  assert.deepEqual(highlightQuoteParts("Laisser  zorbax\nla pâte", "zorbax la   pâte").filter(p => p.hit).map(p => p.text), ["zorbax\nla pâte"]);
  assert.deepEqual(highlightQuoteParts('l’eau tiède', "l'eau").filter(p => p.hit).map(p => p.text), ['l’eau']);
  assert.deepEqual(highlightQuoteParts('sel, sel et sel', 'sel').filter(p => p.hit).length, 3);
  assert.deepEqual(highlightQuoteParts('un (prix) [spécial]? *', '(prix) [spécial]? *').filter(p => p.hit).length, 1, 'regex characters are literal');
  assert.deepEqual(highlightQuoteParts('rien ici', 'absent'), [{ text: 'rien ici', hit: false }]);
  assert.deepEqual(highlightQuoteParts('rien ici', undefined), [{ text: 'rien ici', hit: false }]);
  assert.deepEqual(highlightQuoteParts('rien ici', '   '), [{ text: 'rien ici', hit: false }]);
});

test('readSourcePeek file: a CSV reads as a windowed table at the cited record, raw lines on demand', async () => {
  const { root } = sandbox();
  const path = join(root, 'recettes.csv');
  writeFileSync(path, recipesCsv(200));
  const result = await readSourcePeek({ kind: 'file', path, line: 101 }, fileDeps(root));
  assert.ok(result.ok && result.peek.kind === 'file');
  if (!result.ok || result.peek.kind !== 'file') return;
  const peek = result.peek;
  assert.equal(peek.isTable, true);
  assert.equal(peek.isJsonl, false);
  assert.deepEqual(peek.csvHeaders, ['id', 'plat', 'ingrédients', 'minutes']);
  assert.equal(peek.csvRows!.length, 80);
  assert.equal(peek.csvRows![0].line, 61);
  assert.equal(peek.csvRows![79].line, 140);
  const focus = peek.csvRows!.find(row => row.line === 101)!;
  assert.deepEqual(focus.cells, ['100', 'Plat 100', 'farine, sel et eau 100', '10'], 'a quoted cell keeps its comma');
  assert.equal(peek.focusStart, 101);
  assert.equal(peek.lines.find(l => l.line === 101)!.text, '100,Plat 100,"farine, sel et eau 100",10');
  assert.equal(sourcePeekLabel({ kind: 'file', path, line: 101 }), 'CSV #100');
  const head = await readSourcePeek({ kind: 'file', path }, fileDeps(root));
  assert.ok(head.ok && head.peek.kind === 'file' && head.peek.csvRows![0].line === 2, 'without a line the table starts after the header');
  const asText = await readSourcePeek({ kind: 'file', path, line: 101, format: 'text' }, fileDeps(root));
  assert.ok(asText.ok && asText.peek.kind === 'file' && !asText.peek.isTable && !asText.peek.csvRows);
});

test('readSourcePeek file: a TSV and a large streamed CSV keep the table and the focus row', async () => {
  const { root } = sandbox();
  const tsv = join(root, 'courses.tsv');
  writeFileSync(tsv, 'article\tquantité\nfarine\t1 kg\nlait\t50 cl\nœufs\t4\n');
  const small = await readSourcePeek({ kind: 'file', path: tsv, line: 3, quote: '50 cl' }, fileDeps(root));
  assert.ok(small.ok && small.peek.kind === 'file');
  if (!small.ok || small.peek.kind !== 'file') return;
  assert.deepEqual(small.peek.csvHeaders, ['article', 'quantité']);
  assert.deepEqual(small.peek.csvRows!.map(r => r.cells[0]), ['farine', 'lait', 'œufs']);
  assert.equal(small.peek.quote, '50 cl');
  assert.equal(sourcePeekLabel({ kind: 'file', path: tsv, line: 3 }), 'TSV #2');
  const big = join(root, 'big.csv');
  writeFileSync(big, recipesCsv(30_000));
  const streamed = await readSourcePeek({ kind: 'file', path: big, line: 20_001 }, fileDeps(root));
  assert.ok(streamed.ok && streamed.peek.kind === 'file');
  if (!streamed.ok || streamed.peek.kind !== 'file') return;
  assert.equal(streamed.peek.totalLines, 30_001);
  assert.deepEqual(streamed.peek.csvHeaders, ['id', 'plat', 'ingrédients', 'minutes']);
  assert.equal(streamed.peek.csvRows!.length, 80);
  assert.equal(streamed.peek.csvRows!.find(r => r.line === 20_001)!.cells[0], '20000');
});

test('readSourcePeek file: a quote without a line focuses the first line that holds it', async () => {
  const { root } = sandbox();
  const path = join(root, 'pain.md');
  writeFileSync(path, "# Pain\n\nMélanger.\nLaisser zorbax  la pâte deux heures.\nCuire.\n");
  const result = await readSourcePeek({ kind: 'file', path, quote: "zorbax la pâte" }, fileDeps(root));
  assert.ok(result.ok && result.peek.kind === 'file' && result.peek.focusStart === 4 && result.peek.quote === "zorbax la pâte");
});

test('readSourcePeek file: a local PDF opens at its page through the owner-only PDF route', async () => {
  const { root, outside } = sandbox();
  const path = join(root, 'guide-du-pain.pdf');
  writeFileSync(path, FAKE_PDF);
  const result = await readSourcePeek({ kind: 'file', path, page: 3, quote: 'levain' }, fileDeps(root));
  assert.ok(result.ok && result.peek.kind === 'pdf');
  if (!result.ok || result.peek.kind !== 'pdf') return;
  assert.equal(result.peek.title, 'guide-du-pain.pdf');
  assert.equal(result.peek.page, 3);
  assert.equal(result.peek.quote, 'levain');
  assert.ok(result.peek.pdfUrl.startsWith('/api/source-peek/pdf?path='));
  assert.equal(new URLSearchParams(result.peek.pdfUrl.split('?')[1]).get('path'), result.peek.path);
  assert.equal(sourcePeekLabel({ kind: 'file', path, page: 3 }), 'PDF p. 3');

  const ok = resolvePeekPdf({ path }, { allowedRoots: [root] });
  assert.ok(ok.ok && ok.filename === 'guide-du-pain.pdf');
  writeFileSync(join(outside, 'autre.pdf'), FAKE_PDF);
  const traversal = resolvePeekPdf({ path: join(root, '..', 'outside', 'autre.pdf') }, { allowedRoots: [root] });
  assert.deepEqual(traversal.ok ? null : [traversal.code, traversal.status], [SOURCE_PEEK_FORBIDDEN, 403]);
  symlinkSync(join(outside, 'autre.pdf'), join(root, 'lien.pdf'));
  const viaLink = resolvePeekPdf({ path: join(root, 'lien.pdf') }, { allowedRoots: [root] });
  assert.equal(viaLink.ok ? null : viaLink.status, 403);
  writeFileSync(join(root, 'notes.txt'), 'pas un pdf');
  const notPdf = resolvePeekPdf({ path: join(root, 'notes.txt') }, { allowedRoots: [root] });
  assert.deepEqual(notPdf.ok ? null : [notPdf.code, notPdf.status], [SOURCE_PEEK_INVALID, 400]);
  const missing = resolvePeekPdf({ path: join(root, 'absent.pdf') }, { allowedRoots: [root] });
  assert.equal(missing.ok ? null : missing.status, 404);
  const bySource = resolvePeekPdf({ sourceId: 'guide' }, { allowedRoots: [], sourcePdf: id => (id === 'guide' ? { path, title: 'Guide du pain / v2' } : null) });
  assert.ok(bySource.ok && bySource.filePath.endsWith('guide-du-pain.pdf') && bySource.filename === 'Guide du pain v2.pdf');
  const noSource = resolvePeekPdf({ sourceId: 'other' }, { allowedRoots: [], sourcePdf: () => null });
  assert.equal(noSource.ok ? null : noSource.status, 404);
});

const BREAD_PAGE = `<!doctype html><html><head><title>Pain au levain</title><style>p{color:red}</style></head><body>
<header><h1>Pain au levain</h1></header>
<section data-mb-step="levain"><h2>Le levain</h2><p>Nourrir le levain la veille avec farine et eau.</p><p>Il double en six heures.</p></section>
<section><h2 id="cuisson">Cuisson</h2><p>Cuire à 240 degrés, puis baisser à 220.</p></section>
<script>alert('never shown')</script></body></html>`;

test('readSourcePeek page: the data-mb-step section is lit, an id works too, the exact passage is focused', async () => {
  const deps: SourcePeekDeps = { allowedRoots: [], session: noSession, artifactDetail: noArtifact,
    page: (id, version) => (id === 'pain' ? { title: 'Pain au levain', version: version ?? 4, html: BREAD_PAGE } : null) };
  const result = await readSourcePeek({ kind: 'page', pageId: 'pain', section: 'levain', quote: 'double en  six heures' }, deps);
  assert.ok(result.ok && result.peek.kind === 'page');
  if (!result.ok || result.peek.kind !== 'page') return;
  const peek = result.peek;
  assert.equal(peek.version, 4);
  assert.equal(peek.openUrl, '/artifacts/pain#levain');
  assert.equal(peek.sectionFound, true);
  assert.equal(peek.quoteFound, true);
  assert.deepEqual(peek.blocks.filter(b => b.highlight).map(b => b.text), ['Le levain', 'Nourrir le levain la veille avec farine et eau.', 'Il double en six heures.']);
  assert.deepEqual(peek.blocks.filter(b => b.focus).map(b => b.text), ['Il double en six heures.']);
  assert.ok(peek.blocks.some(b => b.text === 'Pain au levain'), 'the page header is content here');
  assert.ok(!peek.blocks.some(b => b.text.includes('never shown') || b.text.includes('color')), 'scripts and styles are left out');
  const byId = await readSourcePeek({ kind: 'page', pageId: 'pain', version: 2, section: 'cuisson' }, deps);
  assert.ok(byId.ok && byId.peek.kind === 'page');
  if (!byId.ok || byId.peek.kind !== 'page') return;
  assert.equal(byId.peek.openUrl, '/artifacts/pain?v=2#cuisson');
  assert.deepEqual(byId.peek.blocks.filter(b => b.highlight).map(b => b.text), ['Cuisson']);
  const missingSection = pageBlocks(BREAD_PAGE, 'absent');
  assert.equal(missingSection.sectionFound, false);
  assert.ok(missingSection.blocks.every(b => !b.highlight));
  const unknown = await readSourcePeek({ kind: 'page', pageId: 'other' }, deps);
  assert.equal(unknown.ok ? null : unknown.status, 404);
  const throwing = await readSourcePeek({ kind: 'page', pageId: 'x' }, { ...deps, page: () => { throw new Error('PAGE_NOT_FOUND'); } });
  assert.equal(throwing.ok ? null : throwing.status, 404);
});

const ARTICLE = "# Faire son levain\n\nLe levain est un mélange de farine et d'eau.\n\n## zephyr\n\nNourrir le levain **chaque jour** avec la même quantité de farine.\n\n- Garder au frais entre deux pains.\n- Sortir la veille.\n";

const articleDetail = (format: SourcePeekSourceDetail['format'] = 'markdown'): SourcePeekSourceDetail => ({
  id: 'levain-article', title: 'Faire son levain', kind: 'post', author: 'Une boulangère', url: 'https://example.org/levain/',
  format, blocks: format === 'pdf' ? null : sourceBlocks(ARTICLE), claims: [{ claimId: 'levain-article/c1', quote: 'Garder au frais entre deux pains.' }],
});

test('readSourcePeek source: the exact passage of a captured article, by quote or by claim, and a PDF source', async () => {
  const deps: SourcePeekDeps = { allowedRoots: [], session: noSession, artifactDetail: noArtifact,
    sourceDetail: id => (id === 'levain-article' ? articleDetail() : null) };
  const result = await readSourcePeek({ kind: 'source', sourceId: 'levain-article', quote: 'Nourrir le levain chaque jour' }, deps);
  assert.ok(result.ok && result.peek.kind === 'source');
  if (!result.ok || result.peek.kind !== 'source') return;
  const peek = result.peek;
  assert.equal(peek.title, 'Faire son levain');
  assert.equal(peek.author, 'Une boulangère');
  assert.equal(peek.sourceKind, 'post');
  assert.equal(peek.available, true);
  assert.equal(peek.quoteFound, true);
  assert.ok(peek.openUrl.startsWith('/sources/levain-article#q='));
  assert.deepEqual(peek.blocks.filter(b => b.focus).map(b => b.text), ['Nourrir le levain chaque jour avec la même quantité de farine.'], 'inline marks are dropped');
  const claim = await readSourcePeek({ kind: 'source', sourceId: 'levain-article', claimId: 'levain-article/c1' }, deps);
  assert.ok(claim.ok && claim.peek.kind === 'source');
  if (!claim.ok || claim.peek.kind !== 'source') return;
  assert.equal(claim.peek.quote, 'Garder au frais entre deux pains.');
  assert.equal(claim.peek.openUrl, '/sources/levain-article#claim=levain-article%2Fc1');
  assert.deepEqual(claim.peek.blocks.filter(b => b.focus).map(b => b.kind), ['item']);
  const absent = await readSourcePeek({ kind: 'source', sourceId: 'levain-article', quote: 'une phrase qui n’y est pas' }, deps);
  assert.ok(absent.ok && absent.peek.kind === 'source' && absent.peek.quoteFound === false && absent.peek.blocks.every(b => !b.focus));
  const unknown = await readSourcePeek({ kind: 'source', sourceId: 'nope' }, deps);
  assert.equal(unknown.ok ? null : unknown.status, 404);

  const pdfDeps: SourcePeekDeps = { ...deps, sourceDetail: () => articleDetail('pdf'), sourcePdf: id => ({ path: `/x/${id}.pdf`, title: 'Faire son levain' }) };
  const pdf = await readSourcePeek({ kind: 'source', sourceId: 'levain-article', page: 7, quote: 'farine' }, pdfDeps);
  assert.ok(pdf.ok && pdf.peek.kind === 'pdf');
  if (!pdf.ok || pdf.peek.kind !== 'pdf') return;
  assert.equal(pdf.peek.pdfUrl, '/api/source-peek/pdf?sourceId=levain-article');
  assert.equal(pdf.peek.page, 7);
  assert.equal(pdf.peek.sourceUrl, 'https://example.org/levain/');
  assert.ok(pdf.peek.openUrl!.startsWith('/sources/levain-article'));
  const pdfMissing = await readSourcePeek({ kind: 'source', sourceId: 'levain-article' }, { ...pdfDeps, sourcePdf: () => null });
  assert.ok(pdfMissing.ok && pdfMissing.peek.kind === 'source' && pdfMissing.peek.available === false);
});

test('readSourcePeek web: an address already captured opens its source, another one stays a web peek, javascript: and file: are refused', async () => {
  const deps: SourcePeekDeps = { allowedRoots: [], session: noSession, artifactDetail: noArtifact,
    sourceDetail: id => (id === 'levain-article' ? articleDetail() : null),
    sourceByUrl: url => (urlKey(url) === urlKey('https://example.org/levain/') ? 'levain-article' : null) };
  const captured = await readSourcePeek({ kind: 'web', url: 'http://www.example.org/levain', quote: 'mélange de farine' }, deps);
  assert.ok(captured.ok && captured.peek.kind === 'source');
  if (!captured.ok || captured.peek.kind !== 'source') return;
  assert.equal(captured.peek.id, 'levain-article');
  assert.equal(captured.peek.quoteFound, true);
  const web = await readSourcePeek({ kind: 'web', url: 'https://example.net/brioche?x=1', title: 'Brioche', quote: 'beurre froid', page: 2 }, deps);
  assert.deepEqual(web.ok ? web.peek : null, { kind: 'web', url: 'https://example.net/brioche?x=1', host: 'example.net', captured: false, title: 'Brioche', quote: 'beurre froid', page: 2 });
  for (const url of ['javascript:alert(1)', 'file:///etc/hosts', 'data:text/html,hi', 'pas une adresse']) {
    const refused = await readSourcePeek({ kind: 'web', url }, deps);
    assert.deepEqual(refused.ok ? null : [refused.code, refused.status], [SOURCE_PEEK_INVALID, 400], url);
    assert.equal(SourcePeekQuerySchema.safeParse({ kind: 'web', url }).success, false, url);
  }
  assert.equal(sourcePeekLabel({ kind: 'web', url: 'https://www.example.net/a' }), 'example.net');
  assert.equal(sourcePeekLabel({ kind: 'web', url: 'https://example.net/a', quote: 'x' }, false), 'Cited passage');
  const query = sourcePeekQuery({ kind: 'source', sourceId: 'levain-article', quote: 'a & b', page: 3 });
  assert.deepEqual(SourcePeekQuerySchema.parse(Object.fromEntries(new URLSearchParams(query))), { kind: 'source', sourceId: 'levain-article', quote: 'a & b', page: 3 });
  assert.deepEqual(SourcePeekQuerySchema.parse({ kind: 'page', pageId: 'pain', version: '2', section: 'levain' }), { kind: 'page', pageId: 'pain', version: 2, section: 'levain' });
});

test('readSourcePeek artifact: an exact quote focuses its block', async () => {
  const deps: SourcePeekDeps = { allowedRoots: [], session: noSession, artifactDetail: id => (id === 'recipes' ? recipeBook : null) };
  const result = await readSourcePeek({ kind: 'artifact', id: 'recipes', quote: 'pincée de cumin' }, deps);
  assert.ok(result.ok && result.peek.kind === 'artifact');
  if (!result.ok || result.peek.kind !== 'artifact') return;
  assert.equal(result.peek.quote, 'pincée de cumin');
  assert.deepEqual(result.peek.blocks.filter(b => b.focus).map(b => b.id), ['b2']);
});

/** A learning folder with two captured sources: a web article (Markdown) and a paper kept as a PDF. */
function learningFixture(base: string) {
  const sources = join(base, 'learning', 'knowledge', 'sources');
  const article = join(sources, 'levain-article'), paper = join(sources, 'levain-paper');
  mkdirSync(join(article, 'versions'), { recursive: true });
  mkdirSync(join(paper, 'versions'), { recursive: true });
  writeFileSync(join(article, 'versions', `${SHA}.md`), ARTICLE);
  writeFileSync(join(article, 'meta.json'), JSON.stringify({ id: 'levain-article', title: 'Faire son levain', kind: 'post', url: 'https://example.org/levain/', current: SHA, versions: [{ sha256: SHA, file: `versions/${SHA}.md` }] }));
  writeFileSync(join(article, 'claims.json'), JSON.stringify({ claims: [{ claimId: 'levain-article/c1', quote: 'Garder au frais entre deux pains.' }], notes: [] }));
  writeFileSync(join(paper, 'versions', `${SHA_PDF}.pdf`), FAKE_PDF);
  writeFileSync(join(paper, 'meta.json'), JSON.stringify({ id: 'levain-paper', title: 'Étude du levain', kind: 'paper', url: 'https://example.org/levain.pdf', current: SHA_PDF, versions: [{ sha256: SHA_PDF, file: `versions/${SHA_PDF}.pdf` }] }));
  return join(base, 'learning');
}

test('SourceLibrary: findByUrl matches http/https, www and a trailing slash; pdfFilePath only for a PDF version', () => {
  const { base } = sandbox();
  const learning = learningFixture(base);
  const library = new SourceLibrary(() => learning);
  assert.equal(library.findByUrl('http://www.example.org/levain'), 'levain-article');
  assert.equal(library.findByUrl('https://EXAMPLE.org/levain/#part'), 'levain-article');
  assert.equal(library.findByUrl('https://example.org/levain?page=2'), null, 'the query counts');
  assert.equal(library.findByUrl('javascript:alert(1)'), null);
  assert.equal(library.pdfFilePath('levain-article'), null);
  assert.ok(library.pdfFilePath('levain-paper')?.path.endsWith(`${SHA_PDF}.pdf`));
  assert.equal(library.pdfFilePath('levain-paper', { observer: true, isPrivate: () => true }), null);
  assert.equal(library.pdfFilePath('../etc'), null);
});

test('GET /api/source-peek and /api/source-peek/pdf: owner reads, observer and outside paths refused', async () => {
  const home = mkdtempSync(join(tmpdir(), 'source-peek-app-'));
  tmpRoots.push(home);
  const learning = learningFixture(home);
  const store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, port: 47911, demo: false,
    config: { sessionRoots: [], personal: { agentsEnabled: false, learningRoot: learning } } } as never, store);
  service.inputDelivery.stop(); service.workDelivery.stop();
  const app = createApi(service), base = 'http://127.0.0.1:47911';
  const owner = { 'x-master-board-action': 'local', 'sec-fetch-site': 'same-origin' };
  try {
    const local = join(home, 'notes-pain.pdf');
    writeFileSync(local, FAKE_PDF);
    const pdf = await app.request(`${base}/api/source-peek/pdf?path=${encodeURIComponent(local)}`, { headers: owner });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.match(pdf.headers.get('content-disposition') ?? '', /^inline;/);
    assert.equal(pdf.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(pdf.headers.get('cache-control'), 'private, no-store');
    assert.equal(await pdf.text(), FAKE_PDF);
    const outside = mkdtempSync(join(tmpdir(), 'source-peek-outside-'));
    tmpRoots.push(outside);
    writeFileSync(join(outside, 'x.pdf'), FAKE_PDF);
    assert.equal((await app.request(`${base}/api/source-peek/pdf?path=${encodeURIComponent(join(outside, 'x.pdf'))}`, { headers: owner })).status, 403);
    assert.equal((await app.request(`${base}/api/source-peek/pdf?path=${encodeURIComponent(join(home, '..', 'x.pdf'))}`, { headers: owner })).status, 403);
    assert.equal((await app.request(`${base}/api/source-peek/pdf?path=${encodeURIComponent(local)}&observer=1`, { headers: owner })).status, 403);
    assert.equal((await app.request(`${base}/api/source-peek/pdf?path=${encodeURIComponent(local)}`)).status, 403, 'no action header: refused');
    const paper = await app.request(`${base}/api/source-peek/pdf?sourceId=levain-paper`, { headers: owner });
    assert.equal(paper.status, 200);
    assert.equal(await paper.text(), FAKE_PDF);
    assert.equal((await app.request(`${base}/api/source-peek/pdf?sourceId=levain-article`, { headers: owner })).status, 404);

    const web = await app.request(`${base}/api/source-peek?kind=web&url=${encodeURIComponent('https://www.example.org/levain')}&quote=${encodeURIComponent('chaque jour')}`, { headers: owner });
    assert.equal(web.status, 200);
    const peek = await web.json() as { kind: string; id: string; quoteFound: boolean };
    assert.deepEqual([peek.kind, peek.id, peek.quoteFound], ['source', 'levain-article', true]);
    const paperPeek = await (await app.request(`${base}/api/source-peek?kind=source&sourceId=levain-paper&page=4`, { headers: owner })).json() as { kind: string; page: number };
    assert.deepEqual([paperPeek.kind, paperPeek.page], ['pdf', 4]);
    assert.equal((await app.request(`${base}/api/source-peek?kind=web&url=${encodeURIComponent('javascript:alert(1)')}`, { headers: owner })).status, 400);
    assert.equal((await app.request(`${base}/api/source-peek?kind=source&sourceId=levain-article`, { headers: { cookie: 'mb_observer=1' } })).status, 403);
  } finally {
    service.github?.stop?.(); service.channel?.stop?.();
  }
});
