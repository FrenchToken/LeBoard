import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PersonalProjection } from '../server/personal';
import { FocusError } from '../server/focus';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import {
  ProjectsFileSchema, firstIssue, isMissed, nextFor, parisIso, projectView, slotTomorrow, viewProjects,
  type FocusProject, type FocusProjectView,
} from '../shared/projects';
import { FocusBandView, FocusHistory } from '../src/components/FocusBand';
import { I18nProvider } from '../src/i18n';
import { PrivacyProvider } from '../src/lib/privacy';
import { SHOW_PRIVATE_KEY } from '../src/lib/todayPage';
// #441: an observer receives a private row's id as an opaque one.
import { opaqueId } from '../server/observer-filter';
import { emptyPrivateWords, setPrivateWordsReader } from '../shared/private-text';

// The private words of these tests are their own: the Board ships none, so a test that masks a word says which word.
const SAMPLE_WORDS = { ...emptyPrivateWords(), words: ["zephyr"] };

/*
 * Focus (#156). Synthetic data only, in a temporary learning root: never the real ~/projects/learning, ~/.claude,
 * ~/.codex or the live Board data.
 */

// Saturday 7 November 2026, 17:53 in Paris.
const NOW = new Date('2026-11-07T17:53:00+01:00');
const step = (id: string, owner: string, state: 'open' | 'done' | 'dropped', start: string | null, end: string | null, extra: Record<string, unknown> = {}) =>
  ({ id, title: `Synthetic step ${id}`, owner, state, slot: start && end ? { start, end } : null, evidence: null, doneAt: state === 'done' ? '2026-11-07T12:00:00+01:00' : null, ...extra });
function document(over: Record<string, unknown> = {}) {
  return {
    v: 1, updatedAt: '2026-11-07T17:00:00+01:00', revision: 'coach-synthetic-1', futureDocumentField: 'keep me',
    projects: [
      { id: 'weekend-garden', title: 'Garden sensor: a small local model for soil readings', horizon: 'weekend', start: '2026-11-07', end: '2026-11-08',
        tags: ['learning', 'health'], status: 'active', why: 'A synthetic weekend project.', next: 'predict', futureProjectField: 1,
        steps: [
          step('collect', 'owner', 'done', '2026-11-07T10:00:00+01:00', '2026-11-07T10:30:00+01:00'),
          step('choose', 'Coach', 'done', null, null),
          step('baseline', 'agent', 'open', '2026-11-07T18:30:00+01:00', '2026-11-07T20:00:00+01:00'),
          step('predict', 'Owner', 'open', '2026-11-07T20:00:00+01:00', '2026-11-07T20:10:00+01:00', { futureStepField: true }),
          step('read', 'owner', 'open', '2026-11-08T10:00:00+01:00', '2026-11-08T11:00:00+01:00'),
          step('missed-agent', 'Tutor', 'open', '2026-11-07T09:00:00+01:00', '2026-11-07T09:30:00+01:00'),
        ] },
      { id: 'week-reading', title: 'Read two chapters', horizon: 'week', start: '2026-11-02', end: '2026-11-08', tags: ['learning'], status: 'active', why: '', next: null,
        steps: [step('chapter-1', 'owner', 'open', '2026-11-07T21:00:00+01:00', '2026-11-07T22:00:00+01:00')] },
      { id: 'past-weekend', title: 'Last weekend', horizon: 'weekend', start: '2026-10-31', end: '2026-11-01', tags: ['learning'], status: 'active', why: '', next: null,
        steps: [step('a', 'owner', 'done', null, null), step('b', 'owner', 'open', '2026-11-01T10:00:00+01:00', '2026-11-01T11:00:00+01:00'), step('c', 'owner', 'dropped', null, null)] },
    ],
    ...over,
  };
}

async function fixture(content: unknown = document()) {
  const root = await mkdtemp(join(tmpdir(), 'focus-')), coach = join(root, 'coach'), path = join(coach, 'projects.json'), db = new DatabaseSync(':memory:');
  await mkdir(coach);
  if (content !== null) await writeFile(path, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  const runtime = { home: root, dataDir: root, config: { sessionRoots: [], personal: { learningRoot: root } }, demo: false, port: 47831 };
  const projection = () => new PersonalProjection(runtime as never, db).focus;
  const raw = async () => JSON.parse(await readFile(path, 'utf8'));
  return { root, path, db, runtime, projection, raw, close: async () => { db.close(); await rm(root, { recursive: true, force: true }); } };
}

test('the schema accepts the Coach contract and names the first problem without quoting the file', () => {
  assert.equal(ProjectsFileSchema.safeParse(document()).success, true);
  const cases: [string, (d: any) => void, RegExp][] = [
    ['a slot without its offset', d => { d.projects[0].steps[2].slot.start = '2026-11-07T18:30:00'; }, /^projects\.0\.steps\.2\.slot\.start: an ISO time with its offset$/],
    ['a step id used twice', d => { d.projects[0].steps[1].id = 'collect'; }, /^projects\.0\.steps\.1\.id: a step id used once/],
    ['an end before the start', d => { d.projects[0].end = '2026-11-06'; }, /^projects\.0\.end:/],
    ['an unknown horizon', d => { d.projects[0].horizon = 'year'; }, /^projects\.0\.horizon:/],
    ['an unknown state', d => { d.projects[0].steps[0].state = 'missed'; }, /^projects\.0\.steps\.0\.state:/],
    ['a project id used twice', d => { d.projects[1].id = 'weekend-garden'; }, /^projects\.1\.id: a project id used once/],
    ['another version', d => { d.v = 2; }, /^v:/],
  ];
  for (const [name, change, issue] of cases) {
    const d = document(); change(d);
    const parsed = ProjectsFileSchema.safeParse(d);
    assert.equal(parsed.success, false, name);
    if (!parsed.success) { assert.match(firstIssue(parsed.error), issue, name); assert.doesNotMatch(firstIssue(parsed.error), /Synthetic|garden/i); }
  }
  // Optional fields the Coach may leave out.
  const lean = { v: 1, projects: [{ id: 'p', title: 'P', horizon: 'week', start: '2026-11-02', end: '2026-11-08', status: 'active', steps: [{ id: 's', title: 'S', owner: 'owner', state: 'open' }] }] };
  const parsed = ProjectsFileSchema.parse(lean);
  assert.deepEqual([parsed.projects[0].tags, parsed.projects[0].why, parsed.projects[0].next, parsed.projects[0].steps[0].slot], [[], '', null, null]);
});

test('missed is derived from an open step whose slot ended, never stored; done and dropped never miss', () => {
  const at = Date.parse('2026-11-07T12:00:00+01:00'), slot = { start: '2026-11-07T10:00:00+01:00', end: '2026-11-07T11:00:00+01:00' };
  assert.equal(isMissed({ state: 'open', slot }, at), true);
  assert.equal(isMissed({ state: 'done', slot }, at), false);
  assert.equal(isMissed({ state: 'dropped', slot }, at), false);
  assert.equal(isMissed({ state: 'open', slot: null }, at), false);
  assert.equal(isMissed({ state: 'open', slot }, Date.parse('2026-11-07T10:30:00+01:00')), false, 'during its slot it is not missed');
  const garden = ProjectsFileSchema.parse(document()).projects[0] as FocusProject;
  const view = projectView({ ...garden, private: false }, NOW);
  assert.deepEqual(view.steps.filter(s => s.missed).map(s => s.id), ['missed-agent'], 'an agent step can be missed too');
  assert.deepEqual(view.counts, { total: 6, done: 2, missed: 1, dropped: 0, open: 3, agent: 3 });
  assert.deepEqual(view.nextStep, { id: 'predict', late: false }, 'the Coach next, owner matched in any case');
  // Two hours later his step's slot has ended: it comes first, late, with no stored change.
  const later = projectView({ ...garden, private: false }, new Date('2026-11-07T20:30:00+01:00'));
  assert.deepEqual(later.nextStep, { id: 'predict', late: true });
  assert.equal(later.counts.missed, 3, 'his step and the agent baseline that ended at 20:00');
  assert.deepEqual(nextFor(later.steps.map(s => ({ ...s, state: s.id === 'predict' ? 'done' as const : s.state })), 'predict'), { id: 'read', late: false });
  const ordered = viewProjects(ProjectsFileSchema.parse(document()).projects.map(p => ({ ...p, private: p.private === true })), NOW);
  assert.deepEqual(ordered.map(p => [p.id, p.current]), [['weekend-garden', true], ['week-reading', true], ['past-weekend', false]], 'weekend before week, then past periods');
  // Two weekend projects: the Coach's order in the file decides, never the id.
  const two = document(); two.projects.splice(1, 0, { ...two.projects[0], id: 'a-weekend-second', title: 'Second weekend project' } as any);
  assert.deepEqual(viewProjects(ProjectsFileSchema.parse(two).projects.map(p => ({ ...p, private: false })), NOW).slice(0, 2).map(p => p.id), ['weekend-garden', 'a-weekend-second']);
});

test('a new slot keeps its clock time and length in Paris time, across the autumn change', () => {
  assert.equal(parisIso('2026-11-08', '20:00'), '2026-11-08T20:00:00+01:00');
  assert.equal(parisIso('2026-07-01', '09:30'), '2026-07-01T09:30:00+02:00');
  assert.deepEqual(slotTomorrow({ start: '2026-11-07T18:00:00+01:00', end: '2026-11-07T18:15:00+01:00' }, new Date('2026-11-08T13:30:00+01:00')),
    { start: '2026-11-09T18:00:00+01:00', end: '2026-11-09T18:15:00+01:00' }, 'a missed slot moves to tomorrow');
  assert.deepEqual(slotTomorrow({ start: '2026-11-08T10:00:00+01:00', end: '2026-11-08T11:00:00+01:00' }, NOW),
    { start: '2026-11-09T10:00:00+01:00', end: '2026-11-09T11:00:00+01:00' }, 'a later slot moves to the day after it');
  assert.deepEqual(slotTomorrow({ start: '2026-10-24T10:00:00+02:00', end: '2026-10-24T10:30:00+02:00' }, new Date('2026-10-24T12:00:00+02:00')),
    { start: '2026-10-25T10:00:00+01:00', end: '2026-10-25T10:30:00+01:00' });
});

test('the Coach write is read without a restart; an invalid or missing file is a quiet warning', async () => {
  const f = await fixture();
  try {
    const projection = f.projection(), first = await projection.snapshot(NOW);
    assert.equal(first.available, true); assert.match(first.revision!, /^[a-f0-9]{64}$/);
    assert.equal(first.coachRevision, 'coach-synthetic-1');
    assert.equal(first.projects[0].title, 'Garden sensor: a small local model for soil readings');
    const changed = document(); (changed.projects[0] as any).title = 'A renamed synthetic project';
    await writeFile(f.path, JSON.stringify(changed));
    assert.equal((await projection.snapshot(NOW)).projects[0].title, 'A renamed synthetic project', 'a changed file is read again at once');
    await writeFile(f.path, '{"v":1,"projects":[{"id":"x"}]}');
    const invalid = await projection.snapshot(NOW);
    assert.deepEqual([invalid.available, invalid.warning, invalid.projects.length], [false, 'PROJECTS_UNREADABLE', 0]);
    assert.match(invalid.warningDetail!, /^projects\.0\./);
    await writeFile(f.path, '{broken');
    assert.equal((await projection.snapshot(NOW)).warning, 'PROJECTS_UNREADABLE');
    await rm(f.path);
    assert.equal((await projection.snapshot(NOW)).warning, 'PROJECTS_MISSING');
    await writeFile(join(f.root, 'outside.json'), JSON.stringify(document())); await symlink(join(f.root, 'outside.json'), f.path);
    const linked = await projection.snapshot(NOW);
    assert.equal(linked.available, true, 'a link inside the learning root reads like the today file');
  } finally { await f.close(); }
});

test('his Done writes the step through the locked helper and keeps every other field', async () => {
  const f = await fixture();
  try {
    const projection = f.projection(), before = await projection.snapshot(NOW), saved = await readFile(f.path, 'utf8');
    const receipt = await projection.setStep('predict', { projectId: 'weekend-garden', action: 'done', expectedRevision: before.revision }, NOW);
    assert.equal(receipt.state, 'done'); assert.equal(receipt.doneAt, NOW.toISOString());
    const raw = await f.raw(), predict = raw.projects[0].steps[3];
    assert.deepEqual([predict.state, predict.doneAt, predict.futureStepField], ['done', NOW.toISOString(), true]);
    assert.deepEqual([raw.futureDocumentField, raw.projects[0].futureProjectField, raw.revision], ['keep me', 1, 'coach-synthetic-1']);
    assert.notEqual(raw.updatedAt, '2026-11-07T17:00:00+01:00');
    const after = await projection.snapshot(NOW);
    assert.equal(after.projects[0].steps[3].state, 'done');
    assert.deepEqual(after.projects[0].nextStep, { id: 'read', late: false }, 'the next step takes its place');
    // The same click again is a receipt, not a write.
    const again = await (await f.projection()).setStep('predict', { projectId: 'weekend-garden', action: 'done', expectedRevision: before.revision }, NOW);
    assert.equal(again.revision, receipt.revision);
    // His Undo reopens it.
    await projection.setStep('predict', { projectId: 'weekend-garden', action: 'reopen', expectedRevision: receipt.revision }, NOW);
    assert.deepEqual([(await f.raw()).projects[0].steps[3].state, (await f.raw()).projects[0].steps[3].doneAt], ['open', null]);
    assert.notEqual(await readFile(f.path, 'utf8'), saved);
  } finally { await f.close(); }
});

test('a stale Coach write cannot undo his Done, his Drop or his new slot; a real new plan wins', async () => {
  const f = await fixture();
  try {
    const projection = f.projection(), stale = await readFile(f.path, 'utf8');
    let revision = (await projection.snapshot(NOW)).revision!;
    revision = (await projection.setStep('predict', { projectId: 'weekend-garden', action: 'done', expectedRevision: revision }, NOW)).revision;
    revision = (await projection.setStep('chapter-1', { projectId: 'week-reading', action: 'drop', expectedRevision: revision }, NOW)).revision;
    const moved = await projection.setStep('read', { projectId: 'weekend-garden', action: 'reschedule-tomorrow', expectedRevision: revision }, NOW);
    assert.deepEqual(moved.slot, { start: '2026-11-09T10:00:00+01:00', end: '2026-11-09T11:00:00+01:00' });
    // The turn that read the file before his clicks writes its own change from that old copy.
    const written = JSON.parse(stale); written.projects[0].why = 'A change from the stale copy'; await writeFile(f.path, JSON.stringify(written));
    const seen = await f.projection().snapshot(NOW), garden = seen.projects[0];
    assert.equal(garden.steps.find(s => s.id === 'predict')!.state, 'done', 'his Done is what he sees');
    assert.equal(seen.projects[1].steps[0].state, 'dropped', 'his Drop too');
    assert.deepEqual(garden.steps.find(s => s.id === 'read')!.slot, moved.slot, 'and his new slot');
    assert.equal(garden.why, 'A change from the stale copy', 'the other change stays');
    const repaired = await f.raw();
    assert.deepEqual([repaired.projects[0].steps[3].state, repaired.projects[1].steps[0].state, repaired.projects[0].steps[4].slot],
      ['done', 'dropped', moved.slot], 'the file itself is repaired, so the Coach reads the truth');
    // The Coach plans the step at another time: that is a new plan, not a stale copy.
    const replanned = await f.raw(); replanned.projects[0].steps[4].slot = { start: '2026-11-10T09:00:00+01:00', end: '2026-11-10T10:00:00+01:00' };
    await writeFile(f.path, JSON.stringify(replanned));
    assert.equal((await f.projection().snapshot(NOW)).projects[0].steps.find(s => s.id === 'read')!.slot!.start, '2026-11-10T09:00:00+01:00');
    // Only he reopens: his Undo is not undone.
    const current = await f.projection().snapshot(NOW);
    await f.projection().setStep('predict', { projectId: 'weekend-garden', action: 'reopen', expectedRevision: current.revision }, NOW);
    assert.equal((await f.projection().snapshot(NOW)).projects[0].steps.find(s => s.id === 'predict')!.state, 'open');
  } finally { await f.close(); }
});

test('his latest Done wins over a stale dropped, and his latest Drop over a stale done or open', async () => {
  const f = await fixture();
  const state = async (id: string) => (await f.projection().snapshot(NOW)).projects[0].steps.find(s => s.id === id)!.state;
  const fileState = async (id: string) => (await f.raw()).projects[0].steps.find((s: { id: string }) => s.id === id).state;
  try {
    const act = async (id: string, action: 'done' | 'drop' | 'reopen') =>
      f.projection().setStep(id, { projectId: 'weekend-garden', action, expectedRevision: (await f.projection().snapshot(NOW)).revision }, NOW);
    // Drop, Undo, Done; then the Coach writes the copy it read just after his Drop.
    await act('predict', 'drop');
    const droppedCopy = await readFile(f.path, 'utf8');
    await act('predict', 'reopen');
    await act('predict', 'done');
    await writeFile(f.path, droppedCopy);
    assert.equal(await state('predict'), 'done', 'his confirmed Done is what he sees');
    assert.equal(await fileState('predict'), 'done', 'and what the file says again');
    assert.equal(typeof (await f.raw()).projects[0].steps[3].doneAt, 'string');
    // The mark is still there: the same stale copy written once more is repaired again.
    await writeFile(f.path, droppedCopy);
    assert.equal(await state('predict'), 'done');
    // The mirror: Done, Undo, Drop; then a stale copy with his earlier Done, then one with the step open.
    await act('read', 'done');
    const doneCopy = await readFile(f.path, 'utf8');
    await act('read', 'reopen');
    const openCopy = await readFile(f.path, 'utf8');
    await act('read', 'drop');
    await writeFile(f.path, doneCopy);
    assert.equal(await state('read'), 'dropped', 'his Drop survives a stale done');
    assert.equal(await fileState('read'), 'dropped');
    await writeFile(f.path, openCopy);
    assert.equal(await state('read'), 'dropped', 'his Drop survives a stale open');
    assert.deepEqual([await fileState('read'), (await f.raw()).projects[0].steps[4].doneAt], ['dropped', null]);
    // Only his Undo reverses it.
    await act('read', 'reopen');
    assert.equal(await state('read'), 'open');
  } finally { await f.close(); }
});

test('only his own steps, only from the displayed revision, only as one write at a time', async () => {
  const f = await fixture();
  try {
    const projection = f.projection(), revision = (await projection.snapshot(NOW)).revision!;
    await assert.rejects(projection.setStep('baseline', { projectId: 'weekend-garden', action: 'done', expectedRevision: revision }, NOW),
      (error: unknown) => error instanceof FocusError && error.code === 'FOCUS_STEP_NOT_YOURS');
    await assert.rejects(projection.setStep('unknown', { projectId: 'weekend-garden', action: 'done', expectedRevision: revision }, NOW), /FOCUS_STEP_NOT_FOUND/);
    await assert.rejects(projection.setStep('predict', { projectId: 'weekend-garden', action: 'set-slot', expectedRevision: revision }, NOW), /a slot only with set-slot/);
    await assert.rejects(projection.setStep('choose', { projectId: 'weekend-garden', action: 'reschedule-tomorrow', expectedRevision: revision }, NOW), /FOCUS_STEP_NOT_YOURS/);
    const edited = await f.raw(); edited.projects[0].title = 'A revised synthetic project'; await writeFile(f.path, JSON.stringify(edited));
    await assert.rejects(projection.setStep('predict', { projectId: 'weekend-garden', action: 'done', expectedRevision: revision }, NOW), /FOCUS_CONFLICT/);
    assert.equal((await f.raw()).projects[0].title, 'A revised synthetic project', 'a stale click never overwrites the Coach');
    const fresh = (await f.projection().snapshot(NOW)).revision!;
    const results = await Promise.allSettled([['predict', 'weekend-garden'], ['chapter-1', 'week-reading']].map(([id, projectId]) =>
      f.projection().setStep(id, { projectId, action: 'done', expectedRevision: fresh }, NOW)));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, 'the second click from the same revision is a conflict');
  } finally { await f.close(); }
});

test('the API reads for anyone local, refuses an observer write and never sends an observer private words', async () => {
  const content = document(); (content.projects[1] as any).private = true;
  (content.projects[0].steps[4] as any).title = "Review the zephyr partner notes";
  const f = await fixture(content), store = new BoardStore(':memory:'), service = new BoardService(f.runtime as never, store), app = createApi(service);
  setPrivateWordsReader(() => SAMPLE_WORDS);
  const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:47831', 'X-Master-Board-Action': 'local' };
  try {
    const snapshot = await (await app.request('/api/focus')).json() as any;
    assert.equal(snapshot.available, true);
    const body = JSON.stringify({ projectId: 'weekend-garden', action: 'done', expectedRevision: snapshot.revision });
    const observer = await app.request('/api/focus/steps/predict', { method: 'POST', headers: { ...headers, Cookie: 'mb_observer=1' }, body });
    assert.equal(observer.status, 403); assert.equal((await observer.json() as any).code, 'OBSERVER_READ_ONLY');
    assert.equal((await f.raw()).projects[0].steps[3].state, 'open', 'nothing was written');
    for (const denied of [{}, { ...headers, Origin: 'https://example.test' }]) assert.equal((await app.request('/api/focus/steps/predict', { method: 'POST', headers: denied, body })).status, 403);
    assert.equal((await app.request('/api/focus/steps/predict', { method: 'POST', headers, body: JSON.stringify({ projectId: 'weekend-garden', action: 'finish', expectedRevision: snapshot.revision }) })).status, 400);
    const ok = await app.request('/api/focus/steps/predict', { method: 'POST', headers, body });
    assert.equal(ok.status, 200); assert.equal((await ok.json() as any).state, 'done');
    assert.equal((await app.request('/api/focus/steps/baseline', { method: 'POST', headers, body })).status, 409);
    const seen = await (await app.request('/api/focus', { headers: { Cookie: 'mb_observer=1' } })).json() as any;
    const week = seen.projects.find((p: any) => p.id === opaqueId('week-reading')), read = seen.projects[0].steps.find((s: any) => s.id === opaqueId('read'));
    assert.deepEqual([week.private, week.title, week.why, week.tags, week.steps[0].title], [true, '', '', [], '']);
    assert.deepEqual([read.private, read.title], [true, '']);
    assert.equal(seen.projects[0].title, 'Garden sensor: a small local model for soil readings', 'what is not private still shows');
  } finally { await service.companion.shutdown(); await service.continuations.shutdown(); store.close(); await f.close(); }
});

// The page, rendered from props: the Board's one privacy choice, read from this browser's storage, never for an observer.
function render(projects: FocusProjectView[], options: { clicked?: boolean; observer?: boolean; compact?: boolean; expanded?: boolean } = {}): string {
  const stored = new Map<string, string>([[SHOW_PRIVATE_KEY, options.clicked ? '1' : '0']]);
  const g = globalThis as unknown as { window?: unknown; document?: unknown };
  const saved = { window: g.window, document: g.document };
  g.window = { localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v); }, removeItem: (k: string) => { stored.delete(k); } } };
  g.document = { cookie: options.observer ? 'mb_observer=1' : '' };
  const noop = () => undefined;
  try {
    return renderToStaticMarkup(createElement(I18nProvider, null, createElement(PrivacyProvider, null,
      createElement(FocusBandView, { projects, now: +NOW, compact: !!options.compact, expanded: !!options.expanded, canAct: true, onAct: noop, onExpand: noop, onCompact: noop, onHistory: noop }))));
  } finally { g.window = saved.window; g.document = saved.document; }
}
const views = (content = document()) => viewProjects(ProjectsFileSchema.parse(content).projects.map(p => ({ ...p, private: p.private === true })), NOW);

test('the band shows the period, the progress, his next step, and the other project as a quiet line', () => {
  const html = render(views());
  assert.match(html, /This weekend · Sat 7 – Sun 8 Nov/);
  assert.match(html, /Garden sensor: a small local model for soil readings/);
  assert.match(html, /learning · health/);
  assert.equal(html.match(/class="focus-seg/g)!.length, 6, 'one segment per step');
  assert.match(html, /focus-seg is-next/); assert.match(html, /focus-seg is-missed/); assert.match(html, /focus-seg is-agent/);
  assert.match(html, /<b>2<\/b> of 6 done/); assert.match(html, /<b>1<\/b> missed/); assert.match(html, /3 with an agent/);
  assert.match(html, /Next for you/); assert.match(html, /Synthetic step predict/); assert.match(html, /Today 20:00–20:10 · in 2 h 07/);
  assert.match(html, />Later</); assert.match(html, />Done</); assert.match(html, /All 6 steps/);
  assert.doesNotMatch(html, /focus-band__steps/, 'only the next step until he opens all of them');
  assert.match(html, /focus-also__row/); assert.match(html, /Read two chapters/); assert.match(html, /Next: Synthetic step chapter-1 · Today 21:00–22:00/);
  const all = render(views(), { expanded: true });
  assert.equal(all.match(/<li [^>]*class="focus-step/g)!.length, 6);
  assert.match(all, /Hide steps/); assert.match(all, />Tutor</); assert.match(all, />Missed</); assert.match(all, />Next</);
  const line = render(views(), { compact: true });
  assert.match(line, /focus-line/); assert.doesNotMatch(line, /focus-band__track|focus-also/);
  assert.match(line, />Garden sensor</); assert.match(line, /Next: Synthetic step predict · Today 20:00–20:10/); assert.match(line, />Full view</);
});

test('a missed step shows Missed with Tomorrow, Drop and Done, never silently open', () => {
  const content = document(); content.projects[0].steps[3].slot = { start: '2026-11-07T16:00:00+01:00', end: '2026-11-07T16:15:00+01:00' };
  const html = render(views(content));
  assert.match(html, /Missed · was Today 16:00–16:15/); assert.match(html, /Reschedule it, or drop it\./);
  assert.match(html, />Tomorrow</); assert.match(html, />Drop</); assert.match(html, />Done</); assert.doesNotMatch(html, />Later</);
});

test('a private project and a private step title are masked by default and for an observer, shown on his reveal', () => {
  const content = document(); (content.projects[0] as any).private = true;
  (content.projects[1].steps[0] as any).title = "Review the zephyr partner notes";
  setPrivateWordsReader(() => SAMPLE_WORDS);
  const hiddenHtml = render(views(content));
  assert.doesNotMatch(hiddenHtml, /Garden sensor|soil|Synthetic step predict|zephyr|learning · health/);
  assert.match(hiddenHtml, /Private project/); assert.match(hiddenHtml, /Private step/);
  const observer = render(views(content), { clicked: true, observer: true });
  assert.doesNotMatch(observer, /Garden sensor|Synthetic step predict|zephyr/);
  const shown = render(views(content), { clicked: true });
  assert.match(shown, /Garden sensor/); assert.match(shown, /Synthetic step predict/); assert.match(shown, /zephyr partner notes/);
  const expanded = render(views(content), { expanded: true });
  assert.doesNotMatch(expanded, /Synthetic step/, 'every step of a private project is masked');
});

test('the history lists every period with its done, missed and dropped counts', () => {
  const g = globalThis as unknown as { document?: unknown }, saved = g.document;
  g.document = { cookie: '' };
  try {
    const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(FocusHistory, { open: true, onClose: () => undefined, projects: views() })));
    assert.match(html, /Weeks and weekends/);
    assert.match(html, /This weekend · Sat 7 – Sun 8 Nov/); assert.match(html, /This week · Mon 2 – Sun 8 Nov/);
    assert.match(html, /Weekend · Sat 31 Oct – Sun 1 Nov/); assert.match(html, /1 done · 1 missed · 1 dropped/);
    assert.match(html, /2 done · 1 missed · 0 dropped · 3 open/);
    const order = ['weekend-garden', 'week-reading', 'past-weekend'].map(id => html.indexOf(`data-focus-project="${id}"`));
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'latest period first');
    assert.doesNotMatch(html, /appear here as they end/, 'a past period exists');
  } finally { g.document = saved; }
  const past = views().find(p => p.id === 'past-weekend')!;
  assert.deepEqual([past.counts.done, past.counts.missed, past.counts.dropped], [1, 1, 1]);
});
