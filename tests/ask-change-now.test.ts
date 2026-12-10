import { useSyntheticProjects, syntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { catalogueKey } from '../shared/catalogue';
import { isOpenFeedback, type FeedbackSnapshot, type PageNote } from '../shared/page-notes';

/* #491: « Change it now ». Synthetic data only. */
const maker = randomUUID(), stranger = randomUUID();
const origin = 'http://127.0.0.1:47831';
const as = (id: string) => ({ provider: 'claude' as const, sessionId: id });

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'ask-change-')), db = new BoardStore(join(home, 'board.sqlite'));
  const service = new BoardService({ home, dataDir: join(home, 'data'), demo: true, port: 47831,
    config: { defaultsProfile: 'legacy', sessionRoots: [], projects: syntheticProjects, personal: { learningRoot: join(home, 'learning'), memoryRoot: join(home, 'memory'), agentsEnabled: false, liveRoles: [] } } } as never, db);
  const sent: { target: string; text: string; id: string }[] = [];
  (service as unknown as { sendQuestionAnswer: unknown }).sendQuestionAnswer = async (target: string, text: string, id: string) => { sent.push({ target, text, id }); return { state: 'queued', code: null }; };
  const app = createApi(service);
  const post = (path: string, body: unknown) => app.request(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Master-Board-Action': 'local' }, body: JSON.stringify(body) });
  const publish = (html: string, id = 'change-page') => service.pages.publish({ id, title: 'Sample page', project: 'atlas', purpose: 'explain', origin: 'work', html } as never, { provider: 'claude', sessionId: maker, path: null });
  return { service, app, db, sent, post, publish, close() { db.close(); rmSync(home, { recursive: true, force: true }); } };
}
const done = async (f: ReturnType<typeof fixture>) => { await f.service.nativeChat.shutdown(); await f.service.workflowRepair.shutdown(); f.close(); };
const ask = (extra = {}) => ({ requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Show a real example here.', askAgent: true, change: { requested: true },
  anchor: { selector: { exact: 'A cache stores keys.' } }, ...extra });

test('1: Change it now keeps the old passage, and wakes the page agent once with the two calls to make', async () => {
  const f = fixture();
  try {
    const page = f.publish('<p>A cache stores keys.</p><figure id="fig-a"><svg width="80" height="80"><rect width="10" height="10"/></svg><script>x()</script></figure>');
    const note = await (await f.post(`/api/pages/${page.id}/notes`, ask())).json() as PageNote;
    assert.equal(note.change?.state, 'requested'); assert.equal(note.change?.fromVersion, 1); assert.equal(note.change?.oldText, 'A cache stores keys.');
    assert.equal(f.sent.length, 1); assert.equal(f.sent[0].target, `claude:${maker}`);
    assert.match(f.sent[0].text, /asks you to CHANGE/); assert.match(f.sent[0].text, /A cache stores keys\./); assert.match(f.sent[0].text, /Show a real example/);
    assert.match(f.sent[0].text, /action "working"/); assert.match(f.sent[0].text, /action "settle"/); assert.match(f.sent[0].text, /change-page/);
    const fig = await (await f.post(`/api/pages/${page.id}/notes`, ask({ anchor: { figure: { id: 'fig-a', index: 0, hash: 'x', tag: 'figure', label: null } } }))).json() as PageNote;
    assert.match(fig.change?.oldHtml ?? '', /<rect/); assert.ok(!/script|x\(\)/.test(fig.change?.oldHtml ?? ''), 'scripts are removed');
    // Words are required, and a plain comment has no change.
    assert.equal((await f.post(`/api/pages/${page.id}/notes`, ask({ text: '' }))).status, 400);
  } finally { await done(f); }
});

test('4: settle changed needs a newer existing version, by the page agent only; working is claimed once', async () => {
  const f = fixture();
  try {
    const page = f.publish('<p>A cache stores keys.</p>');
    const note = await (await f.post(`/api/pages/${page.id}/notes`, ask())).json() as PageNote;
    const settle = (version: number) => ({ action: 'settle', noteId: note.id, settle: { outcome: 'changed', toVersion: version } });
    await assert.rejects(f.service.agentPageNotes(as(stranger), { action: 'working', noteId: note.id }), /CHANGE_NOT_YOURS/);
    await assert.rejects(f.service.agentPageNotes(as(stranger), settle(2)), /CHANGE_NOT_YOURS/);
    const working = await f.service.agentPageNotes(as(maker), { action: 'working', noteId: note.id }) as PageNote;
    assert.equal(working.change?.state, 'working');
    await f.service.agentPageNotes(as(maker), { action: 'working', noteId: note.id });
    await assert.rejects(f.service.agentPageNotes(as(maker), settle(1)), /CHANGE_VERSION_NOT_NEWER/, 'same version');
    await assert.rejects(f.service.agentPageNotes(as(maker), settle(5)), /CHANGE_VERSION_NOT_FOUND/, 'no such version');
    f.publish('<p>A stepped figure shows a real prompt.</p>');
    const changed = await f.service.agentPageNotes(as(maker), { ...settle(2), settle: { outcome: 'changed', toVersion: 2, newQuote: { exact: 'A stepped figure shows a real prompt.' } } }) as PageNote;
    assert.equal(changed.change?.state, 'changed'); assert.equal(changed.change?.toVersion, 2);
    assert.equal(changed.change?.newAnchor?.selector?.exact, 'A stepped figure shows a real prompt.');
    await assert.rejects(f.service.agentPageNotes(as(maker), { action: 'settle', noteId: note.id, settle: { outcome: 'declined', reason: 'No.' } }), /CHANGE_ALREADY_SETTLED/);
  } finally { await done(f); }
});

test('5: GET /api/page-feedback lists a made change as fixed with both versions, never open', async () => {
  const f = fixture();
  try {
    const page = f.publish('<p>A cache stores keys.</p>');
    const note = await (await f.post(`/api/pages/${page.id}/notes`, ask())).json() as PageNote;
    f.publish('<p>New.</p>');
    await f.service.agentPageNotes(as(maker), { action: 'settle', noteId: note.id, settle: { outcome: 'changed', toVersion: 2 } });
    const list = await (await f.app.request(`${origin}/api/page-feedback`)).json() as FeedbackSnapshot;
    const item = list.items.find(i => i.note.id === note.id)!;
    assert.equal(item.state, 'fixed'); assert.deepEqual(item.fixed, { fromVersion: 1, toVersion: 2 });
    assert.equal(isOpenFeedback(item.note), false);
    assert.equal(list.kinds.reduce((n, k) => n + k.open, 0), 0, 'not counted open');
    const read = await f.service.agentPageNotes(as(maker), { action: 'feedback' }) as { feedback: { state: string }[] };
    assert.deepEqual(read.feedback.map(i => i.state), ['fixed'], 'an agent reads it as a lesson');
  } finally { await done(f); }
});

test('6: settle declined shows the reason and the note becomes an open feedback', async () => {
  const f = fixture();
  try {
    const page = f.publish('<p>A cache stores keys.</p>');
    const note = await (await f.post(`/api/pages/${page.id}/notes`, ask())).json() as PageNote;
    await assert.rejects(f.service.agentPageNotes(as(maker), { action: 'settle', noteId: note.id, settle: { outcome: 'declined' } }));
    const declined = await f.service.agentPageNotes(as(maker), { action: 'settle', noteId: note.id, settle: { outcome: 'declined', reason: 'No tool to draw it.' } }) as PageNote;
    assert.equal(declined.change?.state, 'declined'); assert.equal(declined.change?.reason, 'No tool to draw it.');
    assert.equal(isOpenFeedback(declined), true);
    const list = await (await f.app.request(`${origin}/api/page-feedback`)).json() as FeedbackSnapshot;
    assert.equal(list.items.find(i => i.note.id === note.id)?.state, 'open');
    assert.equal(list.kinds.reduce((n, k) => n + k.open, 0), 1);
  } finally { await done(f); }
});

test('8: an observer gets the state of the change, never his words or the old passage; a private page hides it from a stranger agent', async () => {
  const f = fixture();
  try {
    const page = f.publish('<p>A cache stores keys.</p>');
    f.service.catalogueFacts.merge(catalogueKey('page', page.id), { space: 'private', source: 'publish' } as never);
    const note = await (await f.post(`/api/pages/${page.id}/notes`, ask({ text: 'Secret words.' }))).json() as PageNote;
    await f.service.agentPageNotes(as(maker), { action: 'working', noteId: note.id });
    const seen = await (await f.app.request(`${origin}/api/pages/${page.id}/notes?observer=1`)).json() as { notes: PageNote[] };
    assert.equal(seen.notes[0].change?.state, 'working'); assert.equal(seen.notes[0].text, ''); assert.equal(seen.notes[0].change?.oldText, null);
    assert.ok(!JSON.stringify(seen).includes('Secret words') && !JSON.stringify(seen).includes('A cache stores'));
    const strange = await f.service.agentPageNotes(as(stranger), { action: 'read', pageId: page.id }) as { notes: PageNote[] };
    assert.ok(!JSON.stringify(strange).includes('Secret words'));
    assert.ok(JSON.stringify(await f.service.agentPageNotes(as(maker), { action: 'read', pageId: page.id })).includes('Secret words'));
  } finally { await done(f); }
});

test('3: a claim stuck for 30 minutes can be taken by another handler, and keeps the first time', async () => {
  const { PageNotes } = await import('../server/page-notes');
  const { DatabaseSync } = await import('node:sqlite');
  let at = Date.parse('2026-11-19T10:00:00Z');
  const notes = new PageNotes(new DatabaseSync(':memory:'), () => new Date(at).toISOString());
  const a = { kind: 'agent' as const, provider: 'claude' as const, sessionId: `claude:${maker}`, name: 'A' }, b = { ...a, sessionId: `claude:${stranger}`, name: 'B' };
  const note = notes.create('p', ask({ pageVersion: 1 }), { kind: 'owner' });
  notes.startChange(note.id, a);
  at += 10 * 60_000;
  assert.throws(() => notes.startChange(note.id, b), /CHANGE_ALREADY_CLAIMED/, 'fresh claim');
  at += 25 * 60_000;
  const taken = notes.startChange(note.id, b);
  assert.equal(taken.change?.workingBy, b.sessionId); assert.equal(taken.change?.workingAt, '2026-11-19T10:00:00.000Z', 'the first time stays');
});
