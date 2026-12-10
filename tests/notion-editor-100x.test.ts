import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { NativeDocumentError, NativeDocumentTool } from '../server/native-document-tool';
import { detectSlashTrigger } from '../shared/library-fs';
import { buildSuggestedBlockMarkdown, loadRich, markdownKit, serializeRich } from '../src/lib/richMarkdown';
import { getSchema, Node as TipTapNode } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import type { NativeDocument } from '../shared/native-documents';

test('richMarkdown lossless round-trip for Notion highlight and text color marks without HTML', () => {
  const cases = [
    'Default ==highlight== and =={blue}blue highlight== and =={green}green==.',
    'Colors ::{amber}amber::, ::{blue}blue::, ::{green}green::, ::{red}red::, ::{purple}purple::, ::{gray}muted::.',
    'Nested **=={red}important==** and =={purple}::{blue}layered::== stays editable.',
    'Untouched paragraph with **bold**, *italic*, ~~strike~~, and `code`.',
  ];

  for (const md of cases) {
    const loaded = loadRich(md);
    assert.equal(loaded.ok, true, `Expected loadRich to accept: ${md}`);
    if (!loaded.ok) continue;
    // Plan-preserved serialization is byte-for-byte identical
    assert.equal(serializeRich(loaded.plan, loaded.doc.content ?? []), md);
    // Fresh serialization (after an edit) contains zero raw HTML and reloads cleanly
    const fresh = serializeRich({ blocks: [], trail: '', crlf: false }, loaded.doc.content ?? []);
    assert.equal(/<(?:span|mark|font)\b/i.test(fresh), false, `Must never emit raw HTML: ${fresh}`);
    const reloaded = loadRich(fresh);
    assert.equal(reloaded.ok, true, `Reload must succeed on fresh output: ${fresh}`);
  }
});

test('detectSlashTrigger recognizes unified /, /ia, /image, /page, /agent, [[ and ignores URLs', () => {
  // General `/` menu & partial filtering
  assert.deepEqual(detectSlashTrigger('/', 1), { mode: 'menu', from: 0, to: 1, query: '' });
  assert.deepEqual(detectSlashTrigger('Intro /h2', 9), { mode: 'menu', from: 6, to: 9, query: 'h2' });

  // `/ia` and aliases (`/ask`, `/write_ia`)
  assert.deepEqual(detectSlashTrigger('/ia', 3), { mode: 'ia', from: 0, to: 3, query: '', command: 'ia' });
  assert.deepEqual(detectSlashTrigger('Texte /ia résume en 3 points', 28), {
    mode: 'ia',
    from: 6,
    to: 28,
    query: 'résume en 3 points',
    command: 'ia',
  });
  assert.deepEqual(detectSlashTrigger('/write_ia ajoute un exemple', 27), {
    mode: 'ia',
    from: 0,
    to: 27,
    query: 'ajoute un exemple',
    command: 'write_ia',
  });

  // `/image` and `/image_ia`
  assert.deepEqual(detectSlashTrigger('/image schéma RAG', 17), {
    mode: 'image',
    from: 0,
    to: 17,
    query: 'schéma RAG',
    command: 'image',
  });
  assert.deepEqual(detectSlashTrigger('/image_ia', 9), {
    mode: 'image',
    from: 0,
    to: 9,
    query: '',
    command: 'image_ia',
  });

  // `/agent` and direct role shortcuts (`/coach`, `/tuteur`, `/t3`)
  assert.deepEqual(detectSlashTrigger('/agent vérifie les chiffres', 27), {
    mode: 'agent',
    from: 0,
    to: 27,
    query: 'vérifie les chiffres',
    command: 'agent',
  });
  assert.deepEqual(detectSlashTrigger('/tuteur crée un quiz', 20), {
    mode: 'agent',
    from: 0,
    to: 20,
    query: 'crée un quiz',
    command: 'tuteur',
  });

  // Preserved `/page` and `[[`
  assert.deepEqual(detectSlashTrigger('/page Architecture', 18), {
    mode: 'page',
    from: 0,
    to: 18,
    query: 'Architecture',
  });
  assert.deepEqual(detectSlashTrigger('Voir [[rag', 10), {
    mode: 'link',
    from: 5,
    to: 10,
    query: 'rag',
  });

  // Never trigger inside URLs or file paths
  assert.equal(detectSlashTrigger('https://example.com/ia', 22), null);
  assert.equal(detectSlashTrigger('src/lib/image', 13), null);
});

test('NativeDocumentTool.insertImageBlock inserts a native ImageBlock after target block with revision & SVG safety guards', () => {
  const root = mkdtempSync(join(tmpdir(), 'notion-insert-img-'));
  const db = new BoardStore(':memory:');
  const store = new ArtifactStore(db.db, {
    home: root,
    dataDir: root,
    port: 47831,
    demo: true,
    config: { sessionRoots: [] },
  } as never);
  const tool = new NativeDocumentTool(store);
  const source = { provider: 'cli' as const, sessionId: null };

  try {
    const published = tool.handle(
      {
        action: 'publish',
        title: 'Test Notion Doc',
        project: 'none',
        topics: ['test'],
        document: {
          schema: 'master-board.document/1',
          lang: 'fr',
          blocks: [
            { type: 'heading', id: 'intro', level: 2, text: 'Introduction' },
            { type: 'text', id: 'p1', markdown: 'Premier paragraphe avec ==surlignage==.' },
            { type: 'text', id: 'p2', markdown: 'Deuxième paragraphe.' },
          ],
        },
      },
      source,
    ) as { id: string; revision: string };

    const safeSvg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"><rect width="800" height="400" fill="#111827"/><text x="40" y="80" fill="#f8fafc">RAG Pipeline</text></svg>',
      'utf8',
    );

    // 1. Insert right after `p1`
    const inserted = tool.insertImageBlock(
      published.id,
      {
        expectedRevision: published.revision,
        afterBlockId: 'p1',
        filename: 'rag-schema.svg',
        bytes: safeSvg,
        alt: 'Schéma RAG',
        caption: 'Pipeline complet',
        width: 800,
        height: 400,
      },
      source,
    );
    assert.equal(inserted.changed, true);
    assert.notEqual(inserted.revision, published.revision);
    assert.match(inserted.src, /^assets\/rag-schema-[a-f0-9]+\.svg$/);

    // Verify block ordering: intro -> p1 -> new image -> p2, and p1/p2 stay editable!
    const currentDoc = JSON.parse(
      store.content(published.id, inserted.revision, 'document.json').bytes.toString('utf8'),
    ) as NativeDocument;
    assert.equal(currentDoc.blocks.length, 4);
    assert.equal(currentDoc.blocks[1].id, 'p1');
    assert.equal(currentDoc.blocks[2].type, 'image');
    assert.equal(currentDoc.blocks[2].id, inserted.blockId);
    assert.equal(currentDoc.blocks[3].id, 'p2');
    assert.equal(loadRich((currentDoc.blocks[1] as { markdown: string }).markdown).ok, true);

    // 2. Stale expectedRevision is refused (409)
    assert.throws(
      () =>
        tool.insertImageBlock(
          published.id,
          {
            expectedRevision: published.revision,
            afterBlockId: 'p1',
            filename: 'stale.svg',
            bytes: safeSvg,
            alt: 'Stale',
          },
          source,
        ),
      (err: unknown) => err instanceof NativeDocumentError && err.status === 409,
    );

    // 3. SVG containing <script> is refused
    const badSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
    assert.throws(
      () =>
        tool.insertImageBlock(
          published.id,
          {
            expectedRevision: inserted.revision,
            afterBlockId: 'p1',
            filename: 'xss.svg',
            bytes: badSvg,
            alt: 'XSS',
          },
          source,
        ),
      (err: unknown) => err instanceof NativeDocumentError && err.code === 'DOCUMENT_ASSET',
    );
    // 4. Owner draft exists on current revision: insertImageBlock flushes draft cleanly instead of falsely returning 409
    tool.ownerText(published.id, {
      expectedRevision: inserted.revision,
      blocks: [
        { type: 'heading', id: 'intro', level: 2, text: 'Introduction' },
        { type: 'text', id: 'p1', markdown: 'Premier paragraphe avec ==surlignage== et ajout en cours.' },
        currentDoc.blocks[2],
        { type: 'text', id: 'p2', markdown: 'Deuxième paragraphe.' },
      ],
    });
    const insertedWithDraft = tool.insertImageBlock(
      published.id,
      {
        expectedRevision: inserted.revision,
        afterBlockId: 'p2',
        filename: 'after-draft.svg',
        bytes: safeSvg,
        alt: 'After draft',
      },
      source,
    );
    assert.equal(insertedWithDraft.changed, true);
    const docAfterDraft = JSON.parse(
      store.content(published.id, insertedWithDraft.revision, 'document.json').bytes.toString('utf8'),
    ) as NativeDocument;
    assert.equal(docAfterDraft.blocks.length, 5);
    assert.ok((docAfterDraft.blocks[1] as { markdown: string }).markdown.includes('ajout en cours'));
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('buildSuggestedBlockMarkdown replaces only the exact selected occurrence while preserving paragraph breaks and bold/color marks', () => {
  const original = '**Premier** paragraphe pour tester la mise en forme ==Notion==.\n\nDeuxième paragraphe pour tester le menu slash.';
  const loaded = loadRich(original);
  assert.equal(loaded.ok, true);
  if (!loaded.ok) return;

  const FlowDoc = TipTapNode.create({ name: 'doc', topNode: true, content: 'docText+' });
  const DocText = TipTapNode.create({
    name: 'docText',
    content: 'block+',
    addAttributes: () => ({ blockId: { default: null } }),
  });
  const schema = getSchema([...markdownKit({ document: false }), FlowDoc, DocText]);
  const doc = schema.nodeFromJSON({
    type: 'doc',
    content: [{ type: 'docText', attrs: { blockId: 'body-1' }, content: loaded.doc.content }],
  });
  const state = EditorState.create({ doc });

  // Locate the SECOND occurrence of "tester" (in paragraph 2)
  let secondFrom = -1;
  let seen = 0;
  doc.descendants((node, pos) => {
    if (node.isText && node.text) {
      let idx = node.text.indexOf('tester');
      while (idx >= 0) {
        seen += 1;
        if (seen === 2) secondFrom = pos + idx;
        idx = node.text.indexOf('tester', idx + 1);
      }
    }
  });
  assert.ok(secondFrom > 0, 'Expected to find second occurrence of "tester"');

  const updated = buildSuggestedBlockMarkdown(state, secondFrom, secondFrom + 'tester'.length, 'Vérifié');
  assert.equal(
    updated,
    '**Premier** paragraphe pour tester la mise en forme ==Notion==.\n\nDeuxième paragraphe pour Vérifié le menu slash.',
  );

  // Also test deletion of only the second occurrence
  const deleted = buildSuggestedBlockMarkdown(state, secondFrom, secondFrom + 'tester '.length, '');
  assert.equal(
    deleted,
    '**Premier** paragraphe pour tester la mise en forme ==Notion==.\n\nDeuxième paragraphe pour le menu slash.',
  );
});
