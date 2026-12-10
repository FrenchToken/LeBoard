import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { boardTools } from '../scripts/board-tools.mjs';
// @ts-expect-error JS module without .d.ts
import { toolRoute } from '../scripts/tool-routes.mjs';
import { INPUT_TOOL_NAMES } from '../scripts/install-input-tools.mjs';
import type { ArtifactManifest } from '../shared/artifacts';
import type { LibraryPath, LibraryTree } from '../shared/library';
import { shouldHandleTreeRowKey } from '../src/lib/libraryFolders';

const ORIGIN = 'http://127.0.0.1:47899';
const OWNER_HEADERS = {
  'Content-Type': 'application/json',
  Origin: ORIGIN,
  'X-Master-Board-Action': 'local',
};
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function makeFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mb-600-')));
  const learning = join(root, 'learning');
  mkdirSync(join(learning, 'tutor/library/paths'), { recursive: true });
  mkdirSync(join(learning, 'courses'), { recursive: true });
  writeFileSync(join(learning, 'competences.md'), '# Synthetic competences\n');
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService(
    {
      home: root,
      dataDir: root,
      port: 47899,
      demo: false,
      config: { sessionRoots: [], personal: { agentsEnabled: false, learningRoot: learning } },
    } as never,
    store,
  );
  service.inputDelivery.stop();
  service.workDelivery.stop();
  let token = ((service.inputCredential as unknown as { token: Buffer | null }).token)?.toString('hex');
  if (!token) {
    token = randomBytes(32).toString('hex');
    writeFileSync(service.inputCredential.file, JSON.stringify({ url: ORIGIN, token }));
  }
  const app = createApi(service);

  const transcripts = join(root, '.claude/projects/synthetic-600');
  mkdirSync(transcripts, { recursive: true });
  const rows = new Map<string, string[]>();
  const callDeleteTool = (sessionId: string, input: Record<string, unknown>, extraQuery = '') => {
    const toolUseId = `toolu_${randomUUID().replaceAll('-', '')}`;
    const filePath = join(transcripts, `${sessionId}.jsonl`);
    const list = rows.get(filePath) ?? [];
    list.push(JSON.stringify({
      type: 'assistant',
      uuid: `u-${toolUseId}`,
      sessionId,
      timestamp: new Date().toISOString(),
      message: { content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__master_board__board_delete', input }] },
    }));
    rows.set(filePath, list);
    writeFileSync(filePath, list.join('\n') + '\n');
    return app.request(`${ORIGIN}/input-api/delete${extraQuery}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: sessionId, toolUseId }, input }),
    });
  };

  const registerDoc = (id: string, title: string, summary = 'Synthetic summary for #600.') => {
    const bundle = join(root, 'bundles', id);
    mkdirSync(bundle, { recursive: true });
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({
      schema: 'master-board.document/1',
      lang: 'en',
      lead: summary,
      blocks: [
        { id: 'h1', type: 'heading', level: 2, text: title },
        { id: 'p1', type: 'text', markdown: `UniqueSearchToken600Doc ${id}` },
      ],
    }));
    const manifest: ArtifactManifest = {
      schema: 'master-board.artifact/1',
      id,
      title,
      kind: 'explanation',
      summary,
      document: 'document.json',
      creator: null,
      links: [],
      conceptIds: [],
      questions: [],
    };
    service.artifacts.register(manifest, bundle);
    return { id, bundle };
  };

  const publishPage = (id: string, title: string) => {
    const html = `<!doctype html><html><body><h1>${title}</h1><p>UniqueSearchToken600Page ${id}</p></body></html>`;
    return service.pages.publish(
      { id, title, html, project: 'master-board', purpose: 'explain', origin: 'work', summary: `Summary of ${title}` },
      { provider: 'claude', sessionId: 'claude:10000000-0000-4000-8000-000000000001', path: null },
    );
  };

  const importTree = (tree: LibraryTree) => {
    const text = JSON.stringify(tree, null, 2) + '\n';
    writeFileSync(join(learning, 'tutor/library/tree.json'), text);
    return service.library.write(
      { role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' },
      { command: 'import-tree', requestId: randomUUID(), expectedRevision: service.library.tree().revision, reason: 'Synthetic tree for #600.', sha256: sha256(text) },
    );
  };

  const importPath = (pathDoc: LibraryPath) => {
    const text = JSON.stringify(pathDoc, null, 2) + '\n';
    writeFileSync(join(learning, `tutor/library/paths/${pathDoc.id}.json`), text);
    return service.library.write(
      { role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' },
      { command: 'import-path', requestId: randomUUID(), id: pathDoc.id, expectedRevision: null, reason: 'Synthetic path for #600.', sha256: sha256(text) },
    );
  };

  const close = async () => {
    service.workflowSettings?.stop?.();
    service.github?.stop?.();
    service.channel?.stop?.();
    await Promise.all([
      service.personalAgents?.shutdown?.(),
      service.personalAgentInputs?.shutdown?.(),
      service.personalReaderJobs?.shutdown?.(),
      service.nightBlockRoutine?.shutdown?.(),
    ]);
    store.close();
    rmSync(root, { recursive: true, force: true });
  };

  return { root, learning, store, service, app, callDeleteTool, registerDoc, publishPage, importTree, importPath, close };
}

test('#600: board_delete is registered in boardTools, INPUT_TOOL_NAMES, and toolRoute', () => {
  const tools = boardTools({ managed: true });
  const tool = tools.find((t: { name: string }) => t.name === 'board_delete');
  assert.ok(tool, 'board_delete defined in boardTools');
  assert.ok(INPUT_TOOL_NAMES.includes('board_delete'), 'board_delete in INPUT_TOOL_NAMES');
  assert.deepEqual(tool.inputSchema.required, ['action', 'kind', 'id']);
  const props = (tool.inputSchema as { properties: Record<string, { enum?: string[] }> }).properties;
  assert.deepEqual(props.action.enum, ['delete', 'restore']);
  assert.deepEqual(props.kind.enum, ['page', 'document', 'card', 'task']);
  assert.deepEqual(toolRoute('board_delete'), { action: 'delete', confirmed: true, plain: true });
});

test('#600: owner deletes and restores an HTML page (hidden from lists & search, kept on disk, logged, restorable)', async () => {
  const f = makeFixture();
  try {
    const published = f.publishPage('sample-guide', 'Sample Guide 600');
    const blobsBefore = readdirSync(join(f.root, 'pages', 'blobs'));
    assert.equal(blobsBefore.length, 1);

    // Visible in /api/pages, /api/catalogue, and /api/catalogue/search before delete.
    const listBefore = await (await f.app.request(`${ORIGIN}/api/pages`)).json() as any;
    assert.ok(listBefore.pages.some((p: any) => p.id === published.id));
    const searchBeforeRes = await f.app.request(`${ORIGIN}/api/catalogue/search?q=UniqueSearchToken600Page`);
    assert.equal(searchBeforeRes.status, 200);
    const searchBefore = await searchBeforeRes.json() as any;
    assert.ok(searchBefore.results.some((r: any) => r.key === `page:${published.id}`), JSON.stringify(searchBefore));

    // Owner deletes the page.
    const delRes = await f.app.request(`${ORIGIN}/api/pages/${published.id}/delete`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ reason: 'Outdated draft' }),
    });
    assert.equal(delRes.status, 200);
    const delBody = await delRes.json() as any;
    assert.equal(delBody.deletedBy, 'owner');
    assert.equal(delBody.reason, 'Outdated draft');

    // Hidden from /api/pages, /api/catalogue, and /api/catalogue/search.
    const listAfter = await (await f.app.request(`${ORIGIN}/api/pages`)).json() as any;
    assert.ok(!listAfter.pages.some((p: any) => p.id === published.id), 'hidden from /api/pages');
    const catAfter = await (await f.app.request(`${ORIGIN}/api/catalogue`)).json() as any;
    assert.ok(!catAfter.entries.some((e: any) => e.key === `page:${published.id}`), 'hidden from /api/catalogue');
    const searchAfter = await (await f.app.request(`${ORIGIN}/api/catalogue/search?q=UniqueSearchToken600Page`)).json() as any;
    assert.ok(!searchAfter.results.some((r: any) => r.key === `page:${published.id}`), 'hidden from /api/catalogue/search');

    // Direct GET returns 404 PAGE_DELETED (clear removed state).
    const getDeleted = await f.app.request(`${ORIGIN}/api/pages/${published.id}`);
    assert.equal(getDeleted.status, 404);
    const getDeletedBody = await getDeleted.json() as any;
    assert.equal(getDeletedBody.code, 'PAGE_DELETED');
    assert.equal(getDeletedBody.deleted.by, 'owner');

    // Listed in Library › Deleted.
    const deletedView = await (await f.app.request(`${ORIGIN}/api/library/deleted`)).json() as any;
    assert.equal(deletedView.items.length, 1);
    assert.equal(deletedView.items[0].kind, 'page');
    assert.equal(deletedView.items[0].id, published.id);
    assert.equal(deletedView.items[0].reason, 'Outdated draft');

    // Nothing erased from disk.
    assert.deepEqual(readdirSync(join(f.root, 'pages', 'blobs')), blobsBefore, 'page blobs untouched on disk');
    assert.ok(existsSync(join(f.root, 'pages', 'index.json')), 'index.json untouched');

    // Deletion log records who, when, and why.
    const log = f.store.deletionLog({ kind: 'page', objectId: published.id });
    assert.equal(log.length, 1);
    assert.equal(log[0].action, 'delete');
    assert.equal(log[0].actor, 'owner');
    assert.equal(log[0].reason, 'Outdated draft');

    // Owner restores the page.
    const resRes = await f.app.request(`${ORIGIN}/api/pages/${published.id}/restore`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({}),
    });
    assert.equal(resRes.status, 200);
    const listRestored = await (await f.app.request(`${ORIGIN}/api/pages`)).json() as any;
    assert.ok(listRestored.pages.some((p: any) => p.id === published.id), 'restored in /api/pages');
    const deletedAfterRestore = await (await f.app.request(`${ORIGIN}/api/library/deleted`)).json() as any;
    assert.equal(deletedAfterRestore.items.length, 0);
    assert.equal(f.store.deletionLog({ kind: 'page', objectId: published.id }).length, 2);
  } finally {
    await f.close();
  }
});

test('#600: owner deletes and restores a native document; Learn topic home & path step report deletedIds without crashing', async () => {
  const f = makeFixture();
  try {
    const doc = f.registerDoc('doc-state-600', 'State Machines 600');
    const pg = f.publishPage('page-step-600', 'Page Step 600');

    // Build a Learn tree with topic home -> doc-state-600 and path -> doc-state-600 & page-step-600.
    f.importTree({
      schema: 'board.library-tree/1',
      writtenBy: 'tutor',
      builtAt: '2026-11-26',
      axes: [{ id: 'systems', label: { en: 'Systems', fr: 'Systèmes' }, competences: ['core:state'] }],
      topics: [
        { id: 'state-topic', kind: 'topic', title: 'State machines', axis: 'systems', parent: null, homeArtifactId: doc.id, homeKind: 'savoir', aliases: [], learning: null },
      ],
    });
    f.importPath({
      schema: 'board.path/1',
      id: 'path-600',
      title: 'Systems Path',
      steps: [
        { id: 'step-doc', title: 'Read State Machines', estMinutes: 10, kind: 'read', refs: [{ artifactId: doc.id }] },
        { id: 'step-page', title: 'Read Page Step', estMinutes: 5, kind: 'read', refs: [{ pageId: pg.id }] },
      ],
      next: 'step-doc',
    });

    // Delete the native document.
    const delRes = await f.app.request(`${ORIGIN}/api/artifacts/${doc.id}/delete`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ reason: 'Replaced by new chapter' }),
    });
    assert.equal(delRes.status, 200);

    // Hidden from /api/artifacts, /api/catalogue, and /api/catalogue/search.
    const listAfter = await (await f.app.request(`${ORIGIN}/api/artifacts`)).json() as any;
    assert.ok(!listAfter.artifacts.some((a: any) => a.id === doc.id));
    const searchAfter = await (await f.app.request(`${ORIGIN}/api/catalogue/search?q=UniqueSearchToken600Doc`)).json() as any;
    assert.ok(!searchAfter.results.some((r: any) => r.key === `artifact:${doc.id}`));

    // GET /api/artifacts/:id returns 404 ARTIFACT_DELETED.
    const detailRes = await f.app.request(`${ORIGIN}/api/artifacts/${doc.id}`);
    assert.equal(detailRes.status, 404);
    assert.equal((await detailRes.json() as any).code, 'ARTIFACT_DELETED');

    // Learn tree & path return cleanly with deletedIds containing doc.id (never crash).
    const treeView = await (await f.app.request(`${ORIGIN}/api/library/tree`)).json() as any;
    assert.ok(treeView.deletedIds.includes(doc.id), 'tree reports deleted topic home id');
    const pathView = await (await f.app.request(`${ORIGIN}/api/library/paths/path-600`)).json() as any;
    assert.ok(pathView.deletedIds.includes(doc.id), 'path reports deleted step ref id');

    // Bundle stays untouched on disk.
    assert.ok(existsSync(join(doc.bundle, 'document.json')), 'document bundle untouched on disk');

    // Restore brings it back and clears deletedIds.
    const resRes = await f.app.request(`${ORIGIN}/api/artifacts/${doc.id}/restore`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({}),
    });
    assert.equal(resRes.status, 200);
    const treeRestored = await (await f.app.request(`${ORIGIN}/api/library/tree`)).json() as any;
    assert.ok(!(treeRestored.deletedIds ?? []).includes(doc.id));
    const pathRestored = await (await f.app.request(`${ORIGIN}/api/library/paths/path-600`)).json() as any;
    assert.ok(!(pathRestored.deletedIds ?? []).includes(doc.id));
  } finally {
    await f.close();
  }
});

test('#600: board_delete MCP tool lets any agent delete and restore pages, documents, another agent\'s card, and tasks', async () => {
  const f = makeFixture();
  try {
    const agentA = randomUUID();
    const agentB = randomUUID();
    const pg = f.publishPage('agent-page-600', 'Agent Page 600');
    const doc = f.registerDoc('agent-doc-600', 'Agent Doc 600');
    const card = f.service.attention.ask(
      { sessionId: `claude:${agentA}`, parent: agentA, toolUseId: 'ask-600', attribution: 'connection' },
      { requestId: randomUUID(), question: 'Should we keep this legacy endpoint?' },
    );
    const todo = f.service.workBoard.write(
      { action: 'create', requestId: randomUUID(), title: 'Clean up old fixture' },
      f.service.notes,
    );
    const localTask = f.store.createTask('Local task for agent delete', 'Details');

    // 1. Agent B deletes Agent A's card via board_delete -> succeeds and closes card for Agent A's mailbox.
    const delCard = await f.callDeleteTool(agentB, {
      action: 'delete',
      kind: 'card',
      id: card.id,
      reason: 'Duplicate question already resolved',
    });
    assert.equal(delCard.status, 200, await delCard.clone().text());
    const storedCard = f.service.attention.get(card.id)!;
    assert.equal(storedCard.answer, null, 'deleting card is never an answer');
    assert.equal(storedCard.closed?.by, 'agent-deleted');
    assert.ok(storedCard.disposition?.deletedAt);
    const mailA = f.service.attention.mailbox({ sessionId: `claude:${agentA}`, parent: agentA, toolUseId: 'mail-a', attribution: 'connection' });
    assert.equal(mailA.unread.length, 0);
    assert.equal(mailA.closed?.length, 1, 'Agent A receives closure in board_mailbox');
    assert.equal(mailA.closed![0].questionId, card.id);
    assert.equal(mailA.closed![0].closedBy, 'agent-deleted');

    // Agent B restores Agent A's card via board_delete.
    const resCard = await f.callDeleteTool(agentB, { action: 'restore', kind: 'card', id: card.id });
    assert.equal(resCard.status, 200);
    const reopened = f.service.attention.get(card.id)!;
    assert.equal(reopened.closed, null);
    assert.equal(reopened.disposition?.deletedAt, null);

    // 2. Agent B deletes & restores a page via board_delete (including page: prefix normalization).
    const delPage = await f.callDeleteTool(agentB, { action: 'delete', kind: 'page', id: `page:${pg.id}`, reason: 'Superseded' });
    assert.equal(delPage.status, 200);
    assert.ok(f.service.pages.isDeleted(pg.id));
    const resPage = await f.callDeleteTool(agentB, { action: 'restore', kind: 'page', id: pg.id });
    assert.equal(resPage.status, 200);
    assert.ok(!f.service.pages.isDeleted(pg.id));

    // 3. Agent B deletes & restores a document via board_delete.
    const delDoc = await f.callDeleteTool(agentB, { action: 'delete', kind: 'document', id: doc.id, reason: 'Obsolete notes' });
    assert.equal(delDoc.status, 200);
    assert.ok(f.service.artifacts.isDeleted(doc.id));
    const resDoc = await f.callDeleteTool(agentB, { action: 'restore', kind: 'document', id: doc.id });
    assert.equal(resDoc.status, 200);
    assert.ok(!f.service.artifacts.isDeleted(doc.id));

    // 4. Agent B deletes & restores both todo:* and local:* tasks via board_delete.
    const delTodo = await f.callDeleteTool(agentB, { action: 'delete', kind: 'task', id: todo.id, reason: 'No longer needed' });
    assert.equal(delTodo.status, 200);
    assert.ok(!f.service.workBoard.list().some(t => t.id === todo.id));
    const resTodo = await f.callDeleteTool(agentB, { action: 'restore', kind: 'task', id: todo.id });
    assert.equal(resTodo.status, 200);
    assert.ok(f.service.workBoard.list().some(t => t.id === todo.id));

    const delLocal = await f.callDeleteTool(agentB, { action: 'delete', kind: 'task', id: localTask.id, reason: 'Done elsewhere' });
    assert.equal(delLocal.status, 200);
    assert.ok(!f.store.tasks().some(t => t.id === localTask.id));
    const resLocal = await f.callDeleteTool(agentB, { action: 'restore', kind: 'task', id: localTask.id });
    assert.equal(resLocal.status, 200);
    assert.ok(f.store.tasks().some(t => t.id === localTask.id));

    // Unified deletion log captured all delete + restore events with actor, timestamp, and reason.
    const fullLog = f.store.deletionLog();
    assert.ok(fullLog.length >= 10, `expected >= 10 log entries, got ${fullLog.length}`);
    const cardDeleteEntry = fullLog.find(e => e.kind === 'card' && e.objectId === card.id && e.action === 'delete');
    assert.ok(cardDeleteEntry);
    assert.equal(cardDeleteEntry!.reason, 'Duplicate question already resolved');
    assert.ok(cardDeleteEntry!.actor.length > 0);
    assert.ok(cardDeleteEntry!.at.length > 0);
  } finally {
    await f.close();
  }
});

test('#600: observer mode refuses all delete/restore endpoints and hides private items from /api/library/deleted', async () => {
  const f = makeFixture();
  try {
    const pg = f.publishPage('obs-page-600', 'Public Page 600');
    const doc = f.registerDoc('obs-doc-600', 'Public Doc 600');
    const agent = randomUUID();

    for (const url of [
      `${ORIGIN}/api/pages/${pg.id}/delete?observer=1`,
      `${ORIGIN}/api/pages/${pg.id}/restore?observer=1`,
      `${ORIGIN}/api/artifacts/${doc.id}/delete?observer=1`,
      `${ORIGIN}/api/artifacts/${doc.id}/restore?observer=1`,
    ]) {
      const res = await f.app.request(url, { method: 'POST', headers: OWNER_HEADERS, body: '{}' });
      assert.equal(res.status, 403, `observer refused on ${url}`);
    }
    const toolObs = await f.callDeleteTool(agent, { action: 'delete', kind: 'page', id: pg.id }, '?observer=1');
    assert.equal(toolObs.status, 403, 'observer refused on /input-api/delete');

    // Delete page as owner, verify observer can read /api/library/deleted (200) and private ones are excluded.
    f.service.pages.deletePage(pg.id, 'owner', null);
    const privPg = f.publishPage('priv-page-600', 'Private Page 600');
    f.service.catalogueFacts.merge(`page:${privPg.id}`, { space: 'private', private: true, source: 'owner' });
    f.service.pages.deletePage(privPg.id, 'owner', null);

    const obsList = await f.app.request(`${ORIGIN}/api/library/deleted?observer=1`);
    assert.equal(obsList.status, 200);
    const obsBody = await obsList.json() as any;
    assert.ok(obsBody.items.some((i: any) => i.id === pg.id), 'public deleted item visible');
    assert.ok(!obsBody.items.some((i: any) => i.id === privPg.id), 'private deleted item hidden from observer');
  } finally {
    await f.close();
  }
});

test('#600 review: a deleted page or document takes no new version until restored', async () => {
  const f = makeFixture();
  try {
    const published = f.publishPage('deleted-guide', 'Deleted Guide 600');
    f.service.pages.deletePage(published.id, 'owner', null);
    assert.throws(() => f.publishPage('deleted-guide', 'Deleted Guide 600 v2'), /PAGE_DELETED/);
    const doc = f.registerDoc('deleted-doc-600', 'Deleted Doc 600');
    f.service.artifacts.deleteArtifact(doc.id, 'owner', null);
    assert.throws(() => f.registerDoc('deleted-doc-600', 'Deleted Doc 600 v2'), /ARTIFACT_DELETED/);
  } finally { await f.close(); }
});

test('#612: Library tree row keyboard handler ignores events targeting a focused child × button', () => {
  const row = {} as EventTarget;
  const deleteBtn = {} as EventTarget;
  assert.equal(
    shouldHandleTreeRowKey({ target: row, currentTarget: row, metaKey: false, ctrlKey: false, altKey: false }),
    true,
    'Enter/arrows on the row itself are handled by the tree',
  );
  assert.equal(
    shouldHandleTreeRowKey({ target: deleteBtn, currentTarget: row, metaKey: false, ctrlKey: false, altKey: false }),
    false,
    'Enter on the focused child × button is ignored so native button activation deletes',
  );
  assert.equal(
    shouldHandleTreeRowKey({ target: row, currentTarget: row, metaKey: true, ctrlKey: false, altKey: false }),
    false,
    'modifier shortcuts pass through',
  );
});
