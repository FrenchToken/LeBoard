import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { coachLastRun, launchDailySchedule, nextDailySchedule, projectToday, projectTrial, type PersonalFile } from '../server/personal-today';
import { PersonalProjection, nextScheduled } from '../server/personal';

const now = new Date('2026-10-24T15:00:00Z');
const file = (text: string, id = 'source'): PersonalFile => ({ text, source: { id, label: id, path: `/synthetic/${id}`, available: true, modifiedAt: now.toISOString(), readAt: now.toISOString(), warning: null } });
const missing = (): PersonalFile => ({ ...file(''), source: { ...file('').source, available: false, warning: 'SOURCE_MISSING' } });
const config = file(JSON.stringify({ start_hour: 19, slots: {
  '2026-10-22': { n: 1, title: 'Write Python', dir: '/synthetic', file: 'test.py', check: 'python3 test.py' },
  '2026-10-23': { n: 2, title: 'Write one assertion' },
  '2026-10-24': { n: 3, title: 'Trace a lifecycle' },
  '2026-10-25': { n: 4, title: 'Future exercise', to_prepare: true },
  '2026-10-26': { n: 5, title: 'Future regression', to_prepare: true },
} }));
const jsonl = (rows: unknown[]) => file(rows.map(row => JSON.stringify(row)).join('\n'));
const row = (date = '2026-10-22', slot = 1, at = '2026-10-22T19:00:00+02:00') => ({ date, slot, at });
const plist = '<plist><dict><key>StartCalendarInterval</key><array><dict><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict><dict><key>Hour</key><integer>18</integer><key>Minute</key><integer>30</integer></dict></array></dict></plist>';

test('ten reminders do not become a personal attempt or an inferred decline', () => {
  const trial = projectTrial(config, missing(), missing(), jsonl(Array.from({ length: 10 }, () => row())), now)!;
  assert.equal(trial.attempts, 0); assert.equal(trial.slots[0].reminders, 10);
  assert.equal(trial.slots[0].state, 'no-attempt-recorded');
  assert.equal(trial.slots[2].state, 'prepared'); assert.equal(trial.slots[3].state, 'to-prepare');
  assert.equal(trial.required, 3); assert.equal(trial.requiredPython, 1); assert.equal(trial.total, 5);
});

test('declarations, failed checks, repeated checks and explicit declines retain distinct meanings', () => {
  const answers = jsonl([{ ...row(), answer: 'start' }, { ...row('2026-10-23', 2, '2026-10-23T19:00:00+02:00'), answer: 'no' },
    { ...row('2026-10-24', 3, '2026-10-24T16:00:00+02:00'), answer: '20:30' }]);
  const checks = jsonl([{ ...row(), check_exit: 1, check_last_line: 'One assertion failed' },
    { ...row('2026-10-22', 1, '2026-10-22T19:05:00+02:00'), check_exit: 1, check_last_line: 'Still failing' }]);
  const trial = projectTrial(config, answers, checks, missing(), now)!;
  assert.equal(trial.attempts, 1); assert.equal(trial.slots[0].state, 'result-recorded'); assert.equal(trial.slots[0].result?.exit, 1);
  assert.equal(trial.slots[0].declared?.answer, 'start'); assert.equal(trial.slots[0].result?.lastLine, 'Still failing');
  assert.equal(trial.slots[1].state, 'declined'); assert.equal(trial.slots[2].state, 'postponed'); assert.equal(trial.slots[2].declared?.to, '20:30');
  const started = projectTrial(config, jsonl([{ ...row(), answer: 'start' }]), missing(), missing(), now)!;
  assert.equal(started.slots[0].state, 'started'); assert.equal(started.attempts, 0);
});

test('an interrupted done write and corrupt sources never fabricate completed work', () => {
  const trial = projectTrial(config, jsonl([{ ...row(), answer: 'done' }]), missing(), missing(), now)!;
  assert.equal(trial.slots[0].state, 'unknown'); assert.equal(trial.attempts, 0);
  const bad = file('{broken');
  const broken = projectTrial(config, missing(), bad, missing(), now)!;
  assert.equal(bad.source.warning, 'INVALID_JSONL'); assert.ok(broken.slots.every(slot => slot.state === 'unknown'));
  const unreadable = { ...missing(), source: { ...missing().source, warning: 'SOURCE_UNAVAILABLE' } };
  assert.equal(projectTrial(config, unreadable, missing(), missing(), now)!.slots[0].state, 'unknown');
});

test('both scheduled times and daylight saving are preserved; stderr and skipped runs are not receipts', () => {
  const times = launchDailySchedule(plist);
  assert.deepEqual(times, ['09:00', '18:30']);
  assert.equal(nextDailySchedule(times, now, nextScheduled), '2026-10-24T16:30:00.000Z');
  assert.equal(nextDailySchedule(times, new Date('2026-10-24T17:00:00Z'), nextScheduled), '2026-10-25T08:00:00.000Z');
  assert.deepEqual(launchDailySchedule(plist.replace('<key>Hour</key><integer>9</integer>', '')), []);
  assert.deepEqual(launchDailySchedule(plist.replace('<key>Hour</key>', '<key>Weekday</key>')), []);
  const log = 'at=2026-10-24T09:10:00+02:00 mode=morning exit=0 session=10000000-0000-4000-8000-000000000001 cost=1 turns=4\nat=2026-10-24T10:00:00+02:00 skipped=run-in-progress\nlaunchd error: example\n';
  assert.equal(coachLastRun(log)?.mode, 'morning'); assert.equal(coachLastRun(log)?.exit, 0);
  assert.equal(coachLastRun(log + 'at=2026-10-24T18:35:00+02:00 mode=evening exit=1\n')?.exit, 1);
  assert.equal(coachLastRun('stderr only'), null);
});

test('dated actions keep their dates and provenance and drop executable or local links, not the action', () => {
  const action = { id: 'application', title: 'Prepare an application', detail: null, date: '2026-10-24', due: '2026-10-28T14:00:00+01:00', state: 'open', link: 'https://example.com/event', source: 'Dated source' };
  const input = file(JSON.stringify({ v: 1, updatedAt: now.toISOString(), items: [action] }), 'coach-actions');
  const projected = projectToday(input);
  assert.equal(projected[0].sourceId, 'coach-actions'); assert.equal(projected[0].date, '2026-10-24'); assert.equal(projected[0].due, action.due);
  // 3/11: one `file://` draft link emptied the whole plan. A bad link now drops only that link.
  const bad = file(JSON.stringify({ v: 1, updatedAt: now.toISOString(), items: [
    action, { ...action, id: 'script', link: 'javascript:alert(1)' }, { ...action, id: 'draft', link: 'file:///synthetic/drafts/post.md' },
    { ...action, id: 'secret', link: 'https://user:pass@example.com/x' }] }));
  const [kept, script, draft, secret] = projectToday(bad);
  assert.equal(bad.source.warning, null);
  assert.equal(kept.link, action.link); assert.equal(kept.linkIgnored, undefined);
  for (const dropped of [script, draft, secret]) { assert.equal(dropped.link, null); assert.equal(dropped.linkIgnored, 'UNSAFE_LINK'); assert.equal(dropped.state, 'open'); }
  // A file that is not the schema still says so, and shows nothing.
  const broken = file(JSON.stringify({ v: 1, updatedAt: now.toISOString(), items: [{ ...action, state: 'later' }] }));
  assert.deepEqual(projectToday(broken), []); assert.equal(broken.source.warning, 'INVALID_TODAY');
});

test('dated actions carry an optional time slot; a bad slot is dropped for that item only', () => {
  const action = { id: 'slot', title: 'Synthetic slot', detail: 'Line one.\nLine two.', date: '2026-10-30', due: null, state: 'open', link: '/today', source: 'Synthetic source',
    start: '2026-10-30T10:00:00+01:00', end: '2026-10-30T10:30:00+01:00' };
  const doc = (items: unknown[]) => file(JSON.stringify({ v: 1, updatedAt: now.toISOString(), items }), 'coach-actions');
  const [timed] = projectToday(doc([action]));
  assert.equal(timed.start, action.start); assert.equal(timed.end, action.end); assert.equal(timed.detail, action.detail); assert.equal(timed.link, '/today');
  const [legacy] = projectToday(doc([{ ...action, start: undefined, end: undefined }]));
  assert.equal(legacy.start, null); assert.equal(legacy.end, null);
  assert.equal(projectToday(doc([{ ...action, end: null }]))[0].end, null);
  assert.equal(timed.timeIgnored, undefined);
  // An end without a start, or an end before the start: that item shows all day and says why; the file stays valid.
  const mixed = doc([action, { ...action, id: 'backwards', end: '2026-10-30T09:59:00+01:00' }, { ...action, id: 'no-start', start: null }]);
  const [kept, backwards, noStart] = projectToday(mixed);
  assert.equal(mixed.source.warning, null);
  assert.equal(kept.start, action.start); assert.equal(kept.timeIgnored, undefined);
  assert.deepEqual([backwards.id, backwards.start, backwards.end, backwards.timeIgnored], ['backwards', null, null, 'END_BEFORE_START']);
  assert.deepEqual([noStart.id, noStart.start, noStart.end, noStart.timeIgnored], ['no-start', null, null, 'END_WITHOUT_START']);
  const noOffset = doc([{ ...action, start: '2026-10-30T10:00:00' }]);
  assert.deepEqual(projectToday(noOffset), []);
});

test('learning and workflow APIs share real Coach receipts and explicit unavailable sources', async () => {
  const home = await mkdtemp(join(tmpdir(), 'today-projection-')), root = join(home, 'Regie', 'learning'), db = new DatabaseSync(':memory:');
  try {
    await Promise.all(['trial', 'coach/journal', 'sessions/coach'].map(dir => mkdir(join(root, dir), { recursive: true })));
    await mkdir(join(home, 'Library/LaunchAgents'), { recursive: true }); await mkdir(join(home, 'Library/Logs'), { recursive: true });
    await writeFile(join(root, 'trial/slots.json'), config.text);
    await writeFile(join(root, 'parcours.toml'), 'objectif="Zorblax sample goal"\nobjectif_detail="Steps before 3 March"');
    await writeFile(join(home, 'Library/LaunchAgents/org.laregie.coach.plist'), plist.replace('<dict>', '<dict><key>Label</key><string>org.laregie.coach</string>'));
    await writeFile(join(home, 'Library/Logs/coach.log'), 'at=2026-10-24T09:10:00+02:00 mode=morning exit=1\nnoise\n');
    const checkpoint = { v: 1, id: 'coach-request', at: now.toISOString(), skill: 'core:python', status: 'awaiting_attempt', next: 'Write the assertion.' };
    await writeFile(join(root, 'sessions/coach/request.md'), '```learning-slice\n' + JSON.stringify(checkpoint) + '\n```\n');
    const projection = new PersonalProjection({ home, dataDir: home, config: { sessionRoots: [] }, demo: false, port: 0 }, db);
    const learning = await projection.learning(), workflows = await projection.workflows();
    assert.match(learning.goal!.title, /Zorblax/); assert.equal(learning.checkpoints[0].id, 'coach-request');
    assert.deepEqual(learning.coach?.schedule, ['09:00', '18:30']); assert.equal(learning.coach?.lastRun?.exit, 1);
    assert.equal(learning.trial?.attempts, 0); assert.deepEqual(learning.today, []);
    assert.ok(learning.sources.some(source => source.label === 'Coach dated actions' && source.warning === 'SOURCE_MISSING'));
    const coach = workflows.workflows.find(workflow => workflow.id === 'launchd-org.laregie.coach')!;
    assert.match(coach.schedule!, /09:00, 18:30/); assert.equal(coach.lastRun.outcome, 'failed');
  } finally { db.close(); await rm(home, { recursive: true, force: true }); }
});
