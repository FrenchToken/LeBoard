import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { auditHtmlPage, auditInboxCard, auditNativeDocument, extractLinkedPageRefs } from '../server/content-quality';
import { VOTE_WORD_MAX } from '../shared/output-votes';
import { feedbackReviewRatingItem } from '../server/feedback-review';
import { linkRef } from '../server/work-projects';
import type { NativeDocument } from '../shared/native-documents';

const ORIGIN = 'http://127.0.0.1:47831';
const parent = '3cd6dc0b-2ab0-45d8-91b5-649bda9c3938';

function makeBoard() {
  const home = mkdtempSync(join(tmpdir(), 'w6-quality-'));
  mkdirSync(join(home, 'master-board'), { recursive: true });
  const db = new BoardStore(':memory:');
  const service = new BoardService({
    home,
    dataDir: home,
    port: 47831,
    config: {
      sessionRoots: [],
      projects: [{ id: 'master-board', label: 'La Régie' }],
      personal: { learningRoot: join(home, 'master-board'), memoryRoot: join(home, 'memory'), agentsEnabled: false, liveRoles: [] },
    } as never,
    demo: false,
  }, db);
  const app = createApi(service);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: ORIGIN, token }));
  return {
    home, db, service, app, token,
    close: () => { db.close(); rmSync(home, { recursive: true, force: true }); },
  };
}

test('W6 quality gate flags dense jargon wall with 0 visuals, 0 citations, and 0 examples (Sample regression)', () => {
  const denseBody = Array.from({ length: 120 }, (_, i) =>
    `<p>Section ${i}: EO/IR LWIR PTQ QAD W8A8 RegCache GeoTIFF B04/B03/B02/B08 DINOv2-B pipeline calibration details without links or diagrams.</p>`,
  ).join('\n');
  const html = `<article><h1>Blueprint v3</h1>${denseBody}</article>`;
  const audit = auditHtmlPage(html, { purpose: 'decide' });
  assert.ok(audit.textChars > 10000);
  assert.equal(audit.visualCount, 0);
  assert.equal(audit.citationCount, 0);
  assert.equal(audit.hasExamples, false);
  const codes = audit.warnings.map((w) => w.code);
  assert.ok(codes.includes('QUALITY_NO_VISUALS'));
  assert.ok(codes.includes('QUALITY_NO_CITATIONS'));
  assert.ok(codes.includes('QUALITY_NO_EXAMPLES'));
  assert.ok(codes.includes('QUALITY_UNEXPLAINED_JARGON'));

  // Bare wrapper card linking that dense page gets flagged too
  const cardWarnings = auditInboxCard(
    { title: 'Blueprint v3', prompt: 'La page attend ta décision. Tu donnes ton go ?', actions: [{ id: 'go', label: 'Go' }] },
    [{ ref: '/artifacts/sample-blueprint', audit }],
  );
  const cardCodes = cardWarnings.map((w) => w.code);
  assert.ok(cardCodes.includes('QUALITY_LINKED_PAGE_NO_VISUALS'));
  assert.ok(cardCodes.includes('QUALITY_LINKED_PAGE_NO_CITATIONS'));
  assert.ok(cardCodes.includes('QUALITY_CARD_BARE_WRAPPER'));
});

test('W6 quality gate passes clean visual + cited + example-rich HTML and native documents with 0 warnings', () => {
  const richHtml = `<article><h1>Clean explainer</h1>
    <p>For example, here is how calibration works on one real frame. See <a href="https://arxiv.org/abs/2304.07193">DINOv2 paper</a>.</p>
    <svg viewBox="0 0 100 40"><rect width="100" height="40"/></svg>
    ${'<p>Detailed walkthrough text. </p>'.repeat(260)}
  </article>`;
  const htmlAudit = auditHtmlPage(richHtml);
  assert.equal(htmlAudit.visualCount, 1);
  assert.equal(htmlAudit.citationCount, 1);
  assert.equal(htmlAudit.hasExamples, true);
  assert.equal(htmlAudit.warnings.length, 0);

  const doc: NativeDocument = {
    schema: 'master-board.document/1',
    lang: 'fr',
    lead: 'Par exemple, comment fonctionne la quantification.',
    blocks: [
      { type: 'heading', id: 'intro', level: 2, text: 'Principe' },
      { type: 'text', id: 'p1', markdown: `Par exemple sur une image satellite, voir [DINOv2](https://arxiv.org/abs/2304.07193).\n\n${'Explication détaillée. '.repeat(260)}` },
      { type: 'interactive', id: 'fig-1', title: 'Diagramme', entry: 'figures/demo.html', minHeight: 240, maxHeight: 600, fallback: { text: 'Diagramme statique' } },
    ],
  };
  const docAudit = auditNativeDocument(doc);
  assert.equal(docAudit.visualCount, 1);
  assert.equal(docAudit.citationCount, 1);
  assert.equal(docAudit.hasExamples, true);
  assert.equal(docAudit.warnings.length, 0);
});

test('W6 OutputVotes accepts long-form multi-paragraph tailored feedback up to 4,000 chars', () => {
  assert.equal(VOTE_WORD_MAX, 4000);
  const b = makeBoard();
  try {
    const detailed = [
      'J\'aurais préféré beaucoup plus d\'exemples concrets et un schéma visuel pour comprendre EO/IR et PTQ.',
      '',
      'Aussi, mets des citations cliquables directement sous chaque chiffre (avec URL réelle).',
    ].join('\n');
    const res = b.service.outputVotes.record({
      kind: 'decision-page',
      id: 'page:sample-v3',
      version: '3',
      vote: 'down',
      word: detailed,
    });
    assert.equal(res.vote?.word, detailed);
    assert.ok(res.vote!.word.includes('\n\n'), 'preserves paragraph breaks');
  } finally {
    b.close();
  }
});

test('W6 board_document accepts local Board project slug directly & links it to Library + emits quality warnings', async () => {
  const b = makeBoard();
  try {
    const createdProj = b.service.store.workProjects.create('Presence Example Project');
    const denseText = Array.from({ length: 160 }, (_, i) => `Paragraph ${i}: unlinked technical prose about tokenization behavior.`).join(' ');

    const res = await b.app.request(`${ORIGIN}/artifact-api/document`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${b.token}` },
      body: JSON.stringify({
        source: { provider: 'claude', sessionId: parent },
        input: {
          action: 'publish',
          title: 'Article 1 · Example Project',
          project: createdProj.slug,
          topics: ['models'],
          document: {
            schema: 'master-board.document/1',
            lang: 'fr',
            blocks: [
              { type: 'heading', id: 'sec-1', level: 2, text: 'Analyse' },
              { type: 'text', id: 'txt-1', markdown: denseText },
            ],
          },
        },
      }),
    });
    if (res.status !== 200) throw new Error("Got " + res.status + ": " + await res.text());
    const json = await res.json();
    assert.equal(json.localProject?.slug, createdProj.slug);
    assert.equal(json.quality?.visualCount, 0);
    assert.equal(json.quality?.citationCount, 0);
    assert.ok(Array.isArray(json.warnings) && json.warnings.some((w: string) => w.startsWith('QUALITY_NO_VISUALS:')));
    assert.ok(json.warnings.some((w: string) => w.startsWith('QUALITY_NO_CITATIONS:')));

    // Verify local project map indexes `artifact:<id>` for the W5 Library tree!
    const map = b.service.store.workProjects.pageProjects();
    const linked = map.get(`artifact:${json.id}`) ?? [];
    assert.equal(linked.length, 1);
    assert.equal(linked[0].slug, createdProj.slug);
  } finally {
    b.close();
  }
});

test('W6 extractLinkedPageRefs extracts artifacts, pages, and native documents cleanly', () => {
  const refs = extractLinkedPageRefs({
    prompt: 'Review http://127.0.0.1:47831/pages/sample-blueprint/3 and /bibliotheque/article-1#intro',
  });
  assert.deepEqual(
    refs.map((r) => `${r.store}:${r.id}`),
    ['page:sample-blueprint', 'artifact:article-1'],
  );
});

test('W6 board-figure.js handles master-board.theme/1 live postMessage in both copies', () => {
  for (const rel of ['public/native-document-tools/board-figure.js', 'public/native-document-example/figure/board-figure.js']) {
    const code = readFileSync(join(process.cwd(), rel), 'utf8');
    assert.match(code, /master-board\.theme\/1/);
    assert.match(code, /onTheme:/);
  }
});

test('W6 Astra P2 #1: board_document with mixed-case/underscore id + localProject succeeds and links cleanly', async () => {
  const b = makeBoard();
  try {
    const proj = b.service.store.workProjects.create('Sample Research Project');
    assert.equal(linkRef('page', 'artifact:Report_v2.final'), 'artifact:Report_v2.final');

    const res = await b.app.request(`${ORIGIN}/artifact-api/document`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${b.token}` },
      body: JSON.stringify({
        source: { provider: 'claude', sessionId: parent },
        input: {
          action: 'publish',
          id: 'Report_v2',
          title: 'Mixed Case Report',
          localProject: proj.slug,
          document: {
            schema: 'master-board.document/1',
            lang: 'en',
            blocks: [
              { type: 'heading', id: 's1', level: 2, text: 'Summary' },
              { type: 'text', id: 't1', markdown: 'Short note.' },
            ],
          },
        },
      }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    const json = await res.json();
    assert.equal(json.id, 'Report_v2');
    assert.equal(json.localProject?.slug, proj.slug);
    const linked = b.service.store.workProjects.pageProjects().get('artifact:Report_v2') ?? [];
    assert.equal(linked.length, 1);
    assert.equal(linked[0].slug, proj.slug);
  } finally {
    b.close();
  }
});

test('W6 Astra P2 #2: replacing a native document without project preserves its prior configured project', async () => {
  const b = makeBoard();
  try {
    const first = await b.app.request(`${ORIGIN}/artifact-api/document`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${b.token}` },
      body: JSON.stringify({
        source: { provider: 'claude', sessionId: parent },
        input: {
          action: 'publish',
          id: 'keep-project-doc',
          title: 'Keep Project Doc',
          project: 'master-board',
          document: {
            schema: 'master-board.document/1',
            lang: 'en',
            blocks: [
              { type: 'heading', id: 'h1', level: 2, text: 'V1' },
              { type: 'text', id: 'p1', markdown: 'Initial body.' },
            ],
          },
        },
      }),
    });
    assert.equal(first.status, 200, await first.clone().text());
    const firstJson = await first.json();
    assert.equal(b.service.artifacts.detail('keep-project-doc').artifact.project, 'master-board');

    const second = await b.app.request(`${ORIGIN}/artifact-api/document`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${b.token}` },
      body: JSON.stringify({
        source: { provider: 'claude', sessionId: parent },
        input: {
          action: 'publish',
          id: 'keep-project-doc',
          title: 'Keep Project Doc',
          expectedRevision: firstJson.revision,
          document: {
            schema: 'master-board.document/1',
            lang: 'en',
            blocks: [
              { type: 'heading', id: 'h1', level: 2, text: 'V2' },
              { type: 'text', id: 'p1', markdown: 'Updated body.' },
            ],
          },
        },
      }),
    });
    assert.equal(second.status, 200, await second.clone().text());
    assert.equal(b.service.artifacts.detail('keep-project-doc').artifact.project, 'master-board');
  } finally {
    b.close();
  }
});

test('W6 Astra P2 #3 & #5: DocumentFigure freezes initialTheme and OutputVote flushes NoteDictation before persist', () => {
  const fig = readFileSync(join(process.cwd(), 'src/components/DocumentFigure.tsx'), 'utf8');
  assert.match(fig, /initialTheme:\s*themeRef\.current/);
  assert.match(fig, /figureAddress\(entry,\s*load\.initialTheme,\s*lang,\s*load\.token\)/);
  assert.doesNotMatch(fig, /\},\s*\[granted,\s*theme,\s*lang\]\)/);

  const dict = readFileSync(join(process.cwd(), 'src/components/NoteDictation.tsx'), 'utf8');
  assert.match(dict, /flushRef\?:/);
  assert.match(dict, /endWaitersRef/);
  const vote = readFileSync(join(process.cwd(), 'src/components/OutputVote.tsx'), 'utf8');
  assert.match(vote, /flushDictationRef\.current\(\)/);
});

test('W6 Astra P2 #4: feedbackReviewRatingItem preserves multi-paragraph notes beyond 40 chars up to VOTE_WORD_MAX', () => {
  const longNote = 'Paragraph one explains the missing worked example.\n\nParagraph two asks for clickable citations under each metric.';
  assert.ok(longNote.length > 100);
  const item = feedbackReviewRatingItem({
    noteId: 'vote:1',
    at: '2026-11-30T20:00:00.000Z',
    vote: 'down',
    word: longNote,
    outputKind: 'decision-page',
    id: 'page:sample',
    version: '1',
    title: 'Sample page',
    url: '/artifacts/sample',
  });
  assert.equal(item.word, longNote);
});

test('W6 Astra P2 #6: malformed percent-encoding in one ref does not suppress valid refs or warnings', () => {
  const refs = extractLinkedPageRefs({
    prompt: 'Broken /artifacts/100% and valid /artifacts/dense-doc',
  });
  assert.deepEqual(
    refs.map((r) => `${r.store}:${r.id}`),
    ['page:100%', 'page:dense-doc'],
  );
});

test('W6 Astra P2 #7: legacy question cards with worked examples are audited on question+context, not as 0-char wrappers', () => {
  const denseBody = Array.from({ length: 120 }, (_, i) =>
    `<p>Section ${i}: technical calibration walkthrough without links or figures.</p>`,
  ).join('\n');
  const audit = auditHtmlPage(`<article><h1>Dense</h1>${denseBody}</article>`, { purpose: 'decide' });

  const detailedLegacy = auditInboxCard(
    {
      question: 'Par exemple, si on passe de FP16 à INT8 sur une frame 512x512, la latence chute de 42ms à 14ms mais le rappel perd 1.2%. Est-ce que tu valides ce compromis pour le prototype v1 ? Voir /artifacts/dense-doc',
      context: 'Le document complet détaille les mesures sur trois jeux de validation.',
    },
    [{ ref: '/artifacts/dense-doc', audit }],
  );
  assert.ok(!detailedLegacy.some((w) => w.code === 'QUALITY_CARD_BARE_WRAPPER'));

  const bareLegacy = auditInboxCard(
    { question: 'Tu valides /artifacts/dense-doc ?', context: undefined },
    [{ ref: '/artifacts/dense-doc', audit }],
  );
  assert.ok(bareLegacy.some((w) => w.code === 'QUALITY_CARD_BARE_WRAPPER'));
});
