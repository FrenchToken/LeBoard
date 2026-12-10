import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PageStore } from '../server/page-store';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { sameTopic, titleWords, REASON_REQUIRED } from '../server/page-policy';
import { inDefaultList } from '../shared/pages';
import { publishArtifactTool } from '../scripts/page-publish.mjs';

// Artifacts rules (Owner, 02/11): only pages he asked for, his resources, questions that need context, or courses.
const claude = { provider: 'claude' as const, sessionId: '22222222-2222-4222-8222-222222222222', path: null };
const cli = { provider: 'cli' as const, sessionId: null, path: null };
const meta = { topics: ['sandbox'], project: 'atlas' as const, purpose: 'explain' as const, origin: 'work' as const };
const page = (body: string) => `<!doctype html><html><head><title>T</title></head><body>${body}</body></html>`;
const cards = new Set(['card-1']);
const context = { cardExists: (id: string) => cards.has(id) };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'page-policy-'));
  return { root, pages: new PageStore(root), close() { rmSync(root, { recursive: true, force: true }); } };
}

test('a new page needs a reason; the refusal lists the four reasons, one per line', () => {
  const f = fixture();
  try {
    assert.throws(() => f.pages.publishChecked({ ...meta, title: 'Cache epoch', html: page('x') }, claude, context), (error: Error & { code?: string }) => {
      assert.equal(error.code, 'PAGE_REASON_REQUIRED');
      const lines = error.message.split('\n');
      assert.deepEqual(lines.slice(1).map(line => line.split(':')[0]), ['asked', 'resource', 'question', 'course']);
      return true;
    });
    assert.throws(() => f.pages.publishChecked({ ...meta, title: 'Cache epoch', html: page('x'), reason: 'status' as never }, claude, context),
      (error: { issues?: { message: string }[] }) => /^reason must be one of:\nasked: .*\nresource: .*\nquestion: .*\ncourse: /.test(error.issues?.[0]?.message ?? ''));
    assert.equal(f.pages.list().length, 0, 'a refusal writes nothing');
    const receipt = f.pages.publishChecked({ ...meta, title: 'Cache epoch', html: page('x'), reason: 'asked' }, claude, context);
    assert.equal(f.pages.get(receipt.id).reason, 'asked');
    assert.equal(REASON_REQUIRED.split('\n').length, 5);
  } finally { f.close(); }
});

test('an update keeps its reason; an old page without a reason still takes new versions', () => {
  const f = fixture();
  try {
    const { id } = f.pages.publishChecked({ ...meta, title: 'Worker wake-up', html: page('1'), reason: 'asked' }, claude, context);
    assert.equal(f.pages.publishChecked({ ...meta, id, title: 'Worker wake-up', html: page('2'), reason: 'asked' }, claude, context).version, 2);
    assert.equal(f.pages.publishChecked({ ...meta, id, title: 'Worker wake-up', html: page('3') }, claude, context).version, 3);
    assert.throws(() => f.pages.publishChecked({ ...meta, id, title: 'Worker wake-up', html: page('4'), reason: 'question' }, claude, context), /published with reason asked/);
    // An old page, stored before 02/11 without a reason.
    const old = f.pages.publish({ ...meta, title: 'Old explainer', html: page('old') }, claude);
    assert.equal(f.pages.get(old.id).reason, null);
    assert.equal(f.pages.publishChecked({ ...meta, id: old.id, title: 'Old explainer', html: page('old 2') }, claude, context).version, 2);
    assert.equal(f.pages.get(old.id).reason, null);
    // The same file path updates the old page too.
    const file = { ...claude, path: join(f.root, 'kept.html') };
    writeFileSync(file.path, page('k'));
    const kept = f.pages.publish({ ...meta, title: 'Kept by path', html: page('k1') }, file);
    assert.equal(f.pages.publishChecked({ ...meta, title: 'Kept by path', html: page('k2') }, file, context).id, kept.id);
    // A new id is a new page: it needs a reason.
    assert.throws(() => f.pages.publishChecked({ ...meta, id: 'brand-new', title: 'Brand new', html: page('n') }, claude, context), /reason is required/);
  } finally { f.close(); }
});

test('resource means origin external; course means purpose consolidate', () => {
  const f = fixture();
  try {
    assert.throws(() => f.pages.publishChecked({ ...meta, title: 'A lecture', html: page('l'), reason: 'resource' }, claude, context), /set origin external/);
    assert.equal(f.pages.publishChecked({ ...meta, origin: 'external', title: 'A lecture', html: page('l'), reason: 'resource' }, claude, context).version, 1);
    assert.throws(() => f.pages.publishChecked({ ...meta, purpose: 'teach', title: 'Roofline course', html: page('c'), reason: 'course' }, claude, context), /set purpose consolidate/);
    assert.equal(f.pages.publishChecked({ ...meta, purpose: 'consolidate', title: 'Roofline course', html: page('c'), reason: 'course' }, claude, context).version, 1);
  } finally { f.close(); }
});

test('a question page names an existing card, or comes from the run that posts the card', () => {
  const f = fixture();
  try {
    assert.throws(() => f.pages.publishChecked({ ...meta, title: 'Lease release', html: page('q'), reason: 'question', card: 'no-such-card' }, claude, context), /card no-such-card does not exist/);
    assert.throws(() => f.pages.publishChecked({ ...meta, title: 'Lease release', html: page('q'), reason: 'question' }, cli, context), /reason question needs a card/);
    const named = f.pages.publishChecked({ ...meta, title: 'Lease release', html: page('q'), reason: 'question', card: 'card-1' }, cli, context);
    assert.equal(named.warnings, undefined);
    const inRun = f.pages.publishChecked({ ...meta, title: 'Child commit order', html: page('r'), reason: 'question' }, claude, context);
    assert.match(inRun.warnings!.join(' '), /Link this page from a card in this run/);
  } finally { f.close(); }
});

test('a new status page is refused; an old status page stays readable, updatable and out of the default list', () => {
  const f = fixture();
  try {
    assert.throws(() => f.pages.publishChecked({ ...meta, purpose: 'status', title: 'Morning status', html: page('s'), reason: 'asked' }, claude, context),
      (error: Error & { code?: string }) => error.code === 'PAGE_STATUS_REFUSED' && error.message === 'Status goes in the ticket (board_work) or a card, not in Artifacts. A project\'s Home page is not a status page: publish it with purpose explain, reason asked, origin work, then set it with board_project action home.');
    const old = f.pages.publish({ ...meta, purpose: 'status', title: 'Old checkpoint', html: page('s') }, claude);
    assert.equal(f.pages.get(old.id).purpose, 'status');
    assert.equal(f.pages.publishChecked({ ...meta, purpose: 'status', id: old.id, title: 'Old checkpoint', html: page('s2') }, claude, context).version, 2);
    const explain = f.pages.publishChecked({ ...meta, title: 'Explained', html: page('e'), reason: 'asked' }, claude, context);
    assert.throws(() => f.pages.publishChecked({ ...meta, purpose: 'status', id: explain.id, title: 'Explained', html: page('e2') }, claude, context), /Status goes in the ticket/);
    assert.deepEqual(f.pages.list().filter(inDefaultList).map(p => p.id), [explain.id]);
  } finally { f.close(); }
});

test('a status page from before 29/10 (kind status, no purpose) is hidden by default and still takes a new version', () => {
  const f = fixture();
  try {
    const dir = join(f.root, 'pages');
    mkdirSync(join(dir, 'blobs'), { recursive: true });
    const html = page('old status'), sha = createHash('sha256').update(html).digest('hex');
    writeFileSync(join(dir, 'blobs', `${sha}.html`), html);
    writeFileSync(join(dir, 'index.json'), JSON.stringify({ schema: 1, pages: [{ id: 'old-kind-status', title: 'Old kind status', project: 'atlas', kind: 'status', tags: [],
      summary: null, createdAt: '2026-10-20T00:00:00.000Z', versions: [{ version: 1, sha256: sha, bytes: html.length, publishedAt: '2026-10-20T00:00:00.000Z', source: { provider: 'import', sessionId: null, path: null }, note: null }] }] }));
    assert.deepEqual(f.pages.list().filter(inDefaultList), []);
    assert.equal(f.pages.publishChecked({ ...meta, purpose: 'status', id: 'old-kind-status', title: 'Old kind status', html: page('v2') }, claude, context).version, 2);
    assert.deepEqual(f.pages.list().filter(inDefaultList), []);
  } finally { f.close(); }
});

test('one topic, one page: a new page on the same ticket and topic names the page to update', () => {
  const f = fixture();
  try {
    const ticket = { ref: 'atlas_app#946', title: 'Sandbox v2' };
    const first = f.pages.publishChecked({ ...meta, title: 'Sandbox node sizes', html: page('1'), reason: 'asked', ticket, topics: ['agent-sandbox'] }, claude, context);
    assert.throws(() => f.pages.publishChecked({ ...meta, title: 'Sandbox node sizes v2', html: page('2'), reason: 'asked', ticket }, claude, context),
      (error: Error & { code?: string }) => error.code === 'PAGE_SAME_TOPIC' && error.message.startsWith(`Update ${first.id} instead (one topic, one page)`));
    assert.throws(() => f.pages.publishChecked({ ...meta, title: 'Image pull path', html: page('3'), reason: 'question', ticket, topics: ['agent-sandbox'] }, claude, context), /Update sandbox-node-sizes instead/);
    // Another topic on the same ticket, another ticket, or an explicit newTopic is accepted.
    assert.equal(f.pages.publishChecked({ ...meta, title: 'Route deletion', html: page('4'), reason: 'asked', ticket }, claude, context).version, 1);
    assert.equal(f.pages.publishChecked({ ...meta, title: 'Sandbox node sizes', html: page('5'), reason: 'asked', ticket: { ref: 'atlas_app#1001', title: 'Other' } }, claude, context).version, 1);
    assert.equal(f.pages.publishChecked({ ...meta, title: 'Sandbox node sizes again', html: page('6'), reason: 'asked', ticket, newTopic: true }, claude, context).version, 1);
    // Updating the first page by id is never refused.
    assert.equal(f.pages.publishChecked({ ...meta, id: first.id, title: 'Sandbox node sizes', html: page('7'), reason: 'asked', ticket }, claude, context).version, 2);
  } finally { f.close(); }
});

test('topic overlap: a shared topic, two shared title words, or every word of the shorter title', () => {
  assert.deepEqual([...titleWords('How the worker wakes up, step 3')], ['worker', 'wakes', 'step']);
  assert.equal(sameTopic({ title: 'Sandbox sizes', topics: [] }, { title: 'Sandbox sizes v2', topics: [] }), true);
  assert.equal(sameTopic({ title: 'Lease release order', topics: [] }, { title: 'Why the lease release fails', topics: [] }), true);
  assert.equal(sameTopic({ title: 'Sandbox route', topics: [] }, { title: 'Sandbox sizes', topics: [] }), false);
  assert.equal(sameTopic({ title: 'A', topics: ['agent-sandbox'] }, { title: 'B', topics: ['agent-sandbox'] }), true);
});

test('board_publish_artifact requires reason and says a small question is a card and a status is not a page', () => {
  const schema = publishArtifactTool.inputSchema as any;
  assert.ok(schema.required.includes('reason'));
  assert.deepEqual(schema.properties.reason.enum, ['asked', 'resource', 'question', 'course']);
  assert.ok('card' in schema.properties && 'newTopic' in schema.properties);
  assert.match(publishArtifactTool.description, /A small question is a card/);
  assert.match(publishArtifactTool.description, /purpose status is refused/);
});

test('#395: a page may replace its own draft on one ticket; any other twin still refuses', () => {
  const f = fixture();
  try {
    const ticket = { ref: 'atlas_app#946', title: 'Sandbox v2' };
    const draft = f.pages.publishChecked({ ...meta, title: 'Sandbox node sizes draft', html: page('draft'), reason: 'asked', ticket, topics: ['agent-sandbox'] }, claude, context);
    const other = f.pages.publishChecked({ ...meta, title: 'Image pull path', html: page('other'), reason: 'asked', ticket: { ref: 'atlas_app#1001', title: 'Other' }, topics: ['agent-sandbox'] }, claude, context);
    // Without replaces: the finished page is a twin of the draft, as before.
    assert.throws(() => f.pages.publishChecked({ ...meta, title: 'Sandbox node sizes', html: page('final'), reason: 'asked', ticket, topics: ['agent-sandbox'] }, claude, context),
      (error: Error & { code?: string }) => error.code === 'PAGE_SAME_TOPIC' && error.message.startsWith(`Update ${draft.id} instead`));
    // replaces naming a page of another ticket unlocks nothing.
    assert.throws(() => f.pages.publishChecked({ ...meta, title: 'Sandbox node sizes', html: page('final'), reason: 'asked', ticket, topics: ['agent-sandbox'], replaces: other.id }, claude, context),
      (error: Error & { code?: string }) => error.code === 'PAGE_SAME_TOPIC' && error.message.startsWith(`Update ${draft.id} instead`));
    // replaces naming the draft: accepted.
    const final = f.pages.publishChecked({ ...meta, title: 'Sandbox node sizes', html: page('final'), reason: 'asked', ticket, topics: ['agent-sandbox'], replaces: draft.id }, claude, context);
    assert.equal(final.version, 1); assert.notEqual(final.id, draft.id);
    // A second, different twin on the same ticket is still refused, even when it replaces the draft.
    assert.throws(() => f.pages.publishChecked({ ...meta, title: 'Sandbox node sizes v3', html: page('third'), reason: 'asked', ticket, topics: ['agent-sandbox'], replaces: draft.id }, claude, context),
      (error: Error & { code?: string }) => error.code === 'PAGE_SAME_TOPIC' && error.message.startsWith(`Update ${final.id} instead`));
  } finally { f.close(); }
});

test('#395: the publish route hands replaces to the policy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'page-policy-route-')), store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [] } } as never, store);
  const app = createApi(service);
  try {
    const token = 'a'.repeat(64);
    writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const publish = (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/artifact-api/publish', { method: 'POST', headers,
      body: JSON.stringify({ source: { provider: 'claude', sessionId: 'synthetic-worker', path: null }, input: { project: 'atlas', origin: 'work', purpose: 'explain', reason: 'asked',
        topics: ['sandbox'], ticket: { ref: 'atlas_app#946', title: 'Sandbox v2' }, ...input } }) });
    const draft = await publish({ id: 'sizes-draft', title: 'Sandbox node sizes draft', html: page('draft') });
    assert.equal(draft.status, 200, await draft.clone().text());
    const twin = await publish({ id: 'sizes', title: 'Sandbox node sizes', html: page('final') });
    assert.equal(twin.status, 409); assert.equal((await twin.json()).code, 'PAGE_SAME_TOPIC');
    const final = await publish({ id: 'sizes', title: 'Sandbox node sizes', html: page('final'), replaces: 'sizes-draft' });
    assert.equal(final.status, 200, await final.clone().text());
  } finally { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
