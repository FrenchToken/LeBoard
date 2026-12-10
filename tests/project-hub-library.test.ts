import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';

const ORIGIN = 'http://127.0.0.1:47831';
const browser = { Origin: ORIGIN, 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json' };
const basePage = {
  project: 'none',
  purpose: 'explain',
  origin: 'work',
  reason: 'asked',
  answers: 'How does the synthetic hub test organize pages?',
  html: '<!doctype html><html><body><h1>Synthetic hub page</h1></body></html>',
};

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'project-hub-library-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService(
    {
      home: root,
      dataDir: root,
      port: 47831,
      demo: true,
      config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning') } },
    },
    store,
  );
  let token = ((service.inputCredential as unknown as { token: Buffer | null }).token)?.toString('hex');
  if (!token) {
    token = randomBytes(32).toString('hex');
    writeFileSync(service.inputCredential.file, JSON.stringify({ url: ORIGIN, token }));
  }
  const app = createApi(service);
  const call = (method: string, path: string, body?: unknown) =>
    app.request(`${ORIGIN}${path}`, {
      method,
      headers: browser,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const json = async (response: Response | Promise<Response>, status = 200) => {
    const r = await response;
    const text = await r.text();
    assert.equal(r.status, status, text);
    return JSON.parse(text);
  };
  const publish = (input: Record<string, unknown>) =>
    app.request(`${ORIGIN}/artifact-api/publish`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ source: { provider: 'claude', sessionId: 'synthetic-writer', path: null }, input: { ...basePage, ...input } }),
    });
  return {
    store,
    service,
    call,
    json,
    publish,
    async close() {
      service.workflowSettings.stop();
      service.inputDelivery.stop();
      service.workDelivery.stop();
      service.channel.stop();
      await Promise.all([
        service.personalAgents.shutdown(),
        service.personalAgentInputs.shutdown(),
        service.personalReaderJobs.shutdown(),
        service.nightBlockRoutine.shutdown(),
      ]);
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('POST /api/catalogue/facts links page:<id> cleanly to a local project and removes stale links when moved', async () => {
  const f = fixture();
  try {
    const projectA = f.store.workProjects.create('Space Alpha');
    const projectB = f.store.workProjects.create('Space Beta');
    const published = await f.json(f.publish({ title: 'Alpha Launch Architecture' }));
    const key = `page:${published.id}`;

    // Organize page:<id> into projectA + Subsection
    const movedA = await f.json(
      f.call('POST', '/api/catalogue/facts', { key, localProject: projectA.id, folderPath: 'Specs' }),
    );
    assert.equal(movedA.entry.folderPath, 'Specs');
    assert.deepEqual(
      f.store.workProjects.links(projectA.id).map((l) => l.ref),
      [published.id],
    );
    assert.equal(f.store.workProjects.links(projectB.id).length, 0);

    // Move same page:<id> from projectA -> projectB: old link must be cleanly removed
    const movedB = await f.json(
      f.call('POST', '/api/catalogue/facts', { key, localProject: projectB.id, folderPath: 'Design' }),
    );
    assert.equal(movedB.entry.folderPath, 'Design');
    assert.equal(f.store.workProjects.links(projectA.id).length, 0);
    assert.deepEqual(
      f.store.workProjects.links(projectB.id).map((l) => l.ref),
      [published.id],
    );

    // Clear localProject: link must be removed
    await f.json(f.call('POST', '/api/catalogue/facts', { key, localProject: null, project: 'master-board' }));
    assert.equal(f.store.workProjects.links(projectB.id).length, 0);
  } finally {
    await f.close();
  }
});

test('POST /api/library/folders rename and delete stay strictly scoped to their project', async () => {
  const f = fixture();
  try {
    const projectA = f.store.workProjects.create('Workspace One');
    const projectB = f.store.workProjects.create('Workspace Two');
    const pageA = await f.json(f.publish({ title: 'Workspace One Spec' }));
    const pageB = await f.json(f.publish({ title: 'Workspace Two Spec' }));
    const pageSys = await f.json(f.publish({ title: 'System Board Spec', project: 'master-board' }));

    await f.json(f.call('POST', '/api/catalogue/facts', { key: `page:${pageA.id}`, localProject: projectA.id, folderPath: 'Architecture' }));
    await f.json(f.call('POST', '/api/catalogue/facts', { key: `page:${pageB.id}`, localProject: projectB.id, folderPath: 'Architecture' }));
    await f.json(f.call('POST', '/api/catalogue/facts', { key: `page:${pageSys.id}`, project: 'master-board', folderPath: 'Architecture' }));

    // Rename 'Architecture' ONLY in projectA
    const renamed = await f.json(
      f.call('POST', '/api/library/folders', { action: 'rename', project: `local:${projectA.id}`, oldPath: 'Architecture', newPath: 'Systems' }),
    );
    assert.equal(renamed.updatedEntries, 1);
    assert.equal(f.service.catalogueFacts.get(`page:${pageA.id}`)?.folderPath, 'Systems');
    assert.equal(f.service.catalogueFacts.get(`page:${pageB.id}`)?.folderPath, 'Architecture');
    assert.equal(f.service.catalogueFacts.get(`page:${pageSys.id}`)?.folderPath, 'Architecture');

    // Delete 'Architecture' ONLY in project:master-board
    const deleted = await f.json(
      f.call('POST', '/api/library/folders', { action: 'delete', project: 'project:master-board', path: 'Architecture' }),
    );
    assert.equal(deleted.updatedEntries, 1);
    assert.equal(f.service.catalogueFacts.get(`page:${pageSys.id}`)?.folderPath, null);
    assert.equal(f.service.catalogueFacts.get(`page:${pageB.id}`)?.folderPath, 'Architecture');
    assert.equal(f.service.catalogueFacts.get(`page:${pageA.id}`)?.folderPath, 'Systems');
  } finally {
    await f.close();
  }
});

test('native artifact documents link cleanly to local projects via POST /api/library/pages and /links', async () => {
  const f = fixture();
  try {
    const project = f.store.workProjects.create('Native Docs Hub');
    const created = await f.json(
      f.call('POST', '/api/library/pages', {
        title: 'Design System Notes',
        localProject: project.id,
        folderPath: 'Design',
      }),
      201,
    );
    assert.equal(created.key, `artifact:${created.id}`);
    assert.equal(created.folderPath, 'Design');

    const home = await f.json(f.call('GET', `/api/work/projects/${encodeURIComponent(project.id)}/home`));
    assert.ok(home.pages.some((p: { id: string }) => p.id === `artifact:${created.id}`));

    // Re-linking via /links with artifact:<id> is idempotent and valid
    await f.json(
      f.call('POST', `/api/work/projects/${encodeURIComponent(project.id)}/links`, {
        kind: 'page',
        ref: `artifact:${created.id}`,
        requestId: randomUUID(),
      }),
    );
    assert.equal(f.store.workProjects.links(project.id).length, 1);
  } finally {
    await f.close();
  }
});
