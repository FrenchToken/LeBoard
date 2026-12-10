import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyHtmlElementPatch } from '../server/leclicky-patch';
import { createApi } from '../server/app';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { projectT3Timeline, reduceT3Stream, toolRowFromItem, type T3TurnItem } from '../server/t3-engine';
import type { T3ReasoningRow } from '../shared/t3-chat';
import type { PagePatchBroadcast } from '../shared/leclicky';
import { buildSurgicalBlockDraft, composeT3MessagePayload } from '../src/lib/t3SideChannel';

const SAMPLE_HTML = `<!doctype html>
<html>
  <head><title>Bench Page</title></head>
  <body>
    <main>
      <section id="hero" data-mb-block="hero-block">
        <h1>Original Title</h1>
        <p>Intro paragraph</p>
      </section>
      <section id="metrics" class="card-grid">
        <h2>Latency Benchmarks</h2>
        <p>Baseline: 420ms</p>
      </section>
    </main>
  </body>
</html>`;

test('applyHtmlElementPatch supports selector, heading, insert_before, remove, and rejects unbalanced scripts', () => {
  const bySelector = applyHtmlElementPatch(SAMPLE_HTML, {
    selector: '[data-mb-block="hero-block"]',
    patchHtml: '<section id="hero" data-mb-block="hero-block"><h1>Updated Title</h1></section>',
    mode: 'replace',
  });
  assert.equal(bySelector.ok, true);
  if (bySelector.ok) {
    assert.match(bySelector.html, /Updated Title/u);
    assert.match(bySelector.html, /Latency Benchmarks/u, 'sibling section remains untouched');
  }

  const byHeading = applyHtmlElementPatch(SAMPLE_HTML, {
    heading: 'Latency Benchmarks',
    patchHtml: '<section id="metrics" class="card-grid"><h2>Latency Benchmarks</h2><p>Optimized: 38ms</p></section>',
    mode: 'replace',
  });
  assert.equal(byHeading.ok, true);
  if (byHeading.ok) {
    assert.match(byHeading.html, /Optimized: 38ms/u);
    assert.match(byHeading.html, /Original Title/u);
  }

  const insertedBefore = applyHtmlElementPatch(SAMPLE_HTML, {
    domId: 'metrics',
    patchHtml: '<aside id="callout">Fast path active</aside>',
    mode: 'insert_before',
  });
  assert.equal(insertedBefore.ok, true);
  if (insertedBefore.ok) {
    assert.ok(insertedBefore.html.indexOf('callout') < insertedBefore.html.indexOf('id="metrics"'));
  }

  const removed = applyHtmlElementPatch(SAMPLE_HTML, {
    domId: 'metrics',
    patchHtml: '',
    mode: 'remove',
  });
  assert.equal(removed.ok, true);
  if (removed.ok) {
    assert.doesNotMatch(removed.html, /Latency Benchmarks/u);
    assert.match(removed.html, /Original Title/u);
  }

  const badScript = applyHtmlElementPatch(SAMPLE_HTML, {
    domId: 'hero',
    patchHtml: '<section id="hero"><script>console.log(1)</section>',
    mode: 'replace',
  });
  assert.equal(badScript.ok, false);

  const unknown = applyHtmlElementPatch(SAMPLE_HTML, {
    domId: 'does-not-exist',
    patchHtml: '<div id="x">nope</div>',
    mode: 'replace',
  });
  assert.equal(unknown.ok, false);
});

test('POST /api/pages/:id/patch-block and /artifact-api/document patch_block commit atomic v+1 and emit SSE broadcast', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-patch-block-'));
  const store = new BoardStore(':memory:');
  try {
    const service = new BoardService(
      { home: dir, dataDir: dir, demo: false, port: 47831, config: { sessionRoots: [] } },
      store,
    );
    const app = createApi(service);
    const toolToken = 'a'.repeat(64);
    fs.writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token: toolToken }));
    const toolHeaders = { 'content-type': 'application/json', authorization: `Bearer ${toolToken}` };
    const ownerHeaders = {
      'content-type': 'application/json',
      origin: 'http://127.0.0.1:47831',
      'x-master-board-action': 'local',
    };
    const events: PagePatchBroadcast[] = [];
    const unsubscribe = service.onPagePatch((ev) => events.push(ev));

    // 1) Publish an HTML artifact page v1
    const pub = service.pages.publish(
      {
        id: 'surgical-demo',
        title: 'Surgical Demo',
        html: SAMPLE_HTML,
        summary: 'Initial page',
        project: 'demo',
        purpose: 'explain',
        origin: 'work',
      },
      { provider: 'claude', sessionId: 'aaaaaaaa-1111-4111-8111-111111111111', path: null },
    );
    assert.equal(pub.version, 1);

    // 2) Patch one block via owner route POST /api/pages/:id/patch-block
    const res1 = await app.request('/api/pages/surgical-demo/patch-block', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        domId: 'metrics',
        newHtml: '<section id="metrics" class="card-grid"><h2>Latency Benchmarks</h2><p>Live: 19ms</p></section>',
        summary: 'Update latency number only',
      }),
    });
    assert.equal(res1.status, 200);
    const body1 = (await res1.json()) as { ok: boolean; version: number; matchedBy: string };
    assert.equal(body1.ok, true);
    assert.equal(body1.version, 2);
    assert.equal(body1.matchedBy, 'domId');
    assert.equal(events.length, 1);
    assert.equal(events[0]!.id, 'surgical-demo');
    assert.equal(events[0]!.version, 2);
    assert.equal(events[0]!.domId, 'metrics');

    // Verify v1 is still intact in versioned history (undo safety)
    assert.match(service.pages.html('surgical-demo', 1).toString('utf8'), /Baseline: 420ms/u);
    assert.match(service.pages.html('surgical-demo', 2).toString('utf8'), /Live: 19ms/u);

    // 3) Patch via MCP endpoint POST /artifact-api/document (action: 'patch_block') on the same HTML page -> v3
    const res2 = await app.request('http://127.0.0.1:47831/artifact-api/document', {
      method: 'POST',
      headers: toolHeaders,
      body: JSON.stringify({
        source: { provider: 'claude', sessionId: 'aaaaaaaa-1111-4111-8111-111111111111' },
        input: {
          action: 'patch_block',
          id: 'surgical-demo',
          selector: '#hero',
          newHtml: '<section id="hero" data-mb-block="hero-block"><h1>Patched by Agent</h1></section>',
          summary: 'Refine hero headline',
        },
      }),
    });
    assert.equal(res2.status, 200);
    const body2 = (await res2.json()) as { ok: boolean; kind: string; version: number };
    assert.equal(body2.ok, true);
    assert.equal(body2.kind, 'page');
    assert.equal(body2.version, 3);
    assert.equal(events.length, 2);
    assert.equal(events[1]!.selector, '#hero');
    assert.match(service.pages.html('surgical-demo', 3).toString('utf8'), /Patched by Agent/u);

    // 4) Native board document: publish + surgical patch_block
    const nativePub = service.nativeDocuments.publish(
      {
        action: 'publish',
        title: 'Native Patch Test',
        summary: 'Testing surgical patch_block on native doc',
        purpose: 'explain',
        origin: 'work',
        document: {
          schema: 'master-board.document/1',
          lang: 'en',
          lead: 'Lead summary',
          blocks: [
            { type: 'heading', id: 'arch', level: 2, text: 'Architecture' },
            { type: 'text', id: 'arch-text', markdown: 'Draft note' },
            { type: 'heading', id: 'results', level: 2, text: 'Results' },
            { type: 'text', id: 'results-text', markdown: 'Pending' },
          ],
        },
      },
      { provider: 'claude', sessionId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    );
    const patchDoc = await app.request('http://127.0.0.1:47831/artifact-api/document', {
      method: 'POST',
      headers: toolHeaders,
      body: JSON.stringify({
        source: { provider: 'claude', sessionId: 'aaaaaaaa-1111-4111-8111-111111111111' },
        input: {
          action: 'patch_block',
          id: nativePub.id,
          heading: 'Results',
          markdown: '10x faster surgical patch',
          summary: 'Fill results section',
        },
      }),
    });
    assert.equal(patchDoc.status, 200);
    const patchedDoc = (await patchDoc.json()) as { id: string; revision: string };
    assert.equal(patchedDoc.id, nativePub.id);
    assert.notEqual(patchedDoc.revision, nativePub.revision);
    assert.equal(events.length, 3);
    assert.equal(events[2]!.kind, 'document');

    unsubscribe();
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T3 engine surfaces live streaming reasoning and non-command dynamic_tool input/output', () => {
  const timeline = projectT3Timeline(
    reduceT3Stream('thr-reason', [
      {
        kind: 'snapshot',
        snapshotSequence: 1,
        projection: {
          thread: { id: 'thr-reason', title: 'Live thinking' },
          runs: [{ id: 'run-1', threadId: 'thr-reason', ordinal: 1, userMessageId: 'm-user', status: 'running', requestedAt: '2026-12-01T10:00:00Z', startedAt: '2026-12-01T10:00:00Z', completedAt: null }],
          messages: [{ id: 'm-user', threadId: 'thr-reason', nodeId: 'node-1', runId: 'run-1', role: 'user', text: 'Audit this', streaming: false, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z' }],
          turnItems: [
            {
              id: 'r-1',
              threadId: 'thr-reason',
              runId: 'run-1',
              ordinal: 1,
              title: null,
              type: 'reasoning',
              status: 'running',
              text: 'Checking the SSE route and DOM patching handler...',
              streaming: true,
              startedAt: '2026-12-01T10:00:01Z',
              updatedAt: '2026-12-01T10:00:01Z',
              completedAt: null,
            },
          ],
        },
      },
    ]),
  );
  const reasoning = timeline.rows.find((row): row is T3ReasoningRow => row.kind === 'reasoning');
  assert.ok(reasoning, 'streaming reasoning row is projected');
  assert.equal(reasoning.streaming, true);
  assert.match(reasoning.text, /SSE route/u);
  assert.equal(timeline.working, true);

  const searchTool = toolRowFromItem(
    {
      id: 'dyn-search',
      threadId: 'thr-reason',
      runId: 'run-1',
      ordinal: 2,
      title: null,
      type: 'dynamic_tool',
      status: 'completed',
      toolName: 'web_search',
      input: { query: 'Autodistill SAM 3 Grounding DINO' },
      output: { hits: 4, top: 'Autodistill supports SAM 2/3 distillation' },
      startedAt: '2026-12-01T10:00:02Z',
      updatedAt: '2026-12-01T10:00:03Z',
      completedAt: '2026-12-01T10:00:03Z',
    } as T3TurnItem,
    false,
  );
  assert.ok(searchTool);
  assert.match(searchTool.command ?? '', /Autodistill SAM 3/u);
  assert.match(searchTool.outputTail ?? '', /Autodistill supports SAM/u);
  assert.equal(searchTool.outputOmitted, false);
});

test('Surgical block draft & page attachment instruct the active agent to patch_block directly without sub-agents', () => {
  const draft = buildSurgicalBlockDraft({
    pageId: 'demo-page',
    pageVersion: 4,
    domId: 'chart-latency',
    excerpt: 'Latency comparison table',
    instruction: 'Passe la courbe en log-scale',
  });
  assert.match(draft, /board_document\(action: "patch_block", id: "demo-page", domId: "chart-latency"/u);
  assert.match(draft, /sans lancer de sous-agent/u);
  assert.match(draft, /log-scale/u);

  const payload = composeT3MessagePayload(
    'Change le titre',
    [
      {
        id: 'page:demo-page',
        kind: 'page',
        label: 'Demo Page',
        path: '/artifacts/demo-page',
        pageId: 'demo-page',
        pageVersion: 4,
        domId: 'hero',
      },
    ],
    false,
  );
  assert.match(payload, /board_document\(action: "patch_block", id: "demo-page", domId: "hero"/u);
  assert.match(payload, /do not delegate to a sub-agent/u);
});
