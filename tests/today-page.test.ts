import { useSyntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent } from '../shared/calendar';
import type { AgentSession } from '../shared/contracts';
import type { TodayAction } from '../shared/personal';
import type { WorkAgent, WorkTicket } from '../shared/work';
import type { RepairIncident } from '../shared/workflow-repair';
import { LEGACY_SHOW_PRIVATE_KEY, SHOW_PRIVATE_KEY, brokenRows, coachPlan, doneToday, isPrivateAction, isPrivateProposal, privateRow, revealPrivate, storedReveal, storeReveal, emptyPlanReason, estimateMinutes, formatMinutes, projectOfPath, projectRows, titleWithoutTime, totalMinutes } from '../src/lib/todayPage';
import './private-patterns';

const DAY = '2026-11-03';
const action = (over: Partial<TodayAction>): TodayAction => ({ id: 'a', title: 'Synthetic action', detail: null, date: DAY, due: null, state: 'open', link: null, source: 'Synthetic Coach', sourceId: 's', revision: 'r', ...over });
const event = (over: Partial<CalendarEvent>): CalendarEvent => ({
  id: 'board:1', calendarId: 'board', source: 'board', title: 'Synthetic event', createdBy: 'coach', start: `${DAY}T15:00:00+01:00`, end: `${DAY}T15:30:00+01:00`, allDay: false,
  due: null, type: null, state: 'planned', sourceState: null, provenance: { sourceId: 's', label: 'x', observedAt: `${DAY}T08:00:00Z`, conversationId: null, messageId: null, commandId: null },
  link: null, revision: 'r', editableBy: [], editableFields: [], reminders: [], externalLink: null, ...over,
});

test('the Coach writes its times in words; the page reads them and the title loses them', () => {
  assert.equal(estimateMinutes('Write your 3 Qwen numbers in chat (5 min)'), 5);
  assert.equal(estimateMinutes('Sort the Acme sample cases: label 6 of them, then compare (1 h of yours)'), 60);
  assert.equal(estimateMinutes('Practise one drill (1 h 30)'), 90);
  assert.equal(estimateMinutes('Send one message: a synthetic contact, 5 min'), 5);
  assert.equal(estimateMinutes('Label 6 cases (6 of them)'), null, 'a number without a unit is not a time');
  assert.equal(estimateMinutes('Read the page', 'Short one (15 min). Stay 2 h after.'), 15);
  assert.equal(titleWithoutTime('Write your 3 Qwen numbers in chat (5 min)'), 'Write your 3 Qwen numbers in chat');
  assert.equal(titleWithoutTime('Send one message: a synthetic contact, 5 min'), 'Send one message: a synthetic contact');
  assert.equal(titleWithoutTime('Label 6 cases (6 of them)'), 'Label 6 cases (6 of them)');
  assert.equal(formatMinutes(5), '5 min'); assert.equal(formatMinutes(60), '1 h'); assert.equal(formatMinutes(75), '1 h 15');
});

test("3/11: the plan shows today's open Coach actions from today.json, not only the Coach's calendar items", () => {
  // The real shape of that morning: three open items dated today, one done, one for yesterday, one dropped.
  const actions = [
    action({ id: 'numbers', title: 'Write your 3 numbers in chat (5 min)', link: 'https://example.com/model' }),
    action({ id: 'done', title: 'Already done (5 min)', state: 'done' }),
    action({ id: 'post', title: 'Publish post 1 (10 min)', link: null, linkIgnored: 'UNSAFE_LINK' }),
    action({ id: 'yesterday', title: 'Old one', date: '2026-11-02' }),
    action({ id: 'dropped', title: 'Dropped one', state: 'dropped' }),
    action({ id: 'session', title: 'Label 6 real cases (1 h of yours)' }),
  ];
  // The calendar lists the same dated actions as `coach:<id>`, and one Board item the Coach created.
  const events = [event({ id: 'coach:numbers', calendarId: 'coach', source: 'coach' }), event({ id: 'board:call', title: 'Synthetic call (30 min)', start: `${DAY}T09:00:00+01:00`, end: `${DAY}T09:30:00+01:00` }),
    event({ id: 'board:mine', title: 'His own item', createdBy: undefined }), event({ id: 'board:tomorrow', start: '2026-11-04T09:00:00+01:00' })];
  const plan = coachPlan(actions, events, DAY);
  assert.deepEqual(plan.map(entry => entry.key), ['board:call', 'coach:numbers', 'coach:post', 'coach:session']);
  assert.deepEqual(plan.map(entry => entry.minutes), [30, 5, 10, 60]);
  assert.equal(plan[1].title, 'Write your 3 numbers in chat');
  assert.equal(totalMinutes(plan.slice(1)), 75);
  assert.equal(formatMinutes(totalMinutes(plan.slice(1))!), '1 h 15');
  assert.deepEqual(doneToday(actions, DAY).map(item => item.id), ['done']);
  // Without the file, the Coach's calendar items still show.
  assert.deepEqual(coachPlan(null, events, DAY).map(entry => entry.key), ['board:call']);
  // A timed action belongs to the Paris day of its slot.
  assert.equal(coachPlan([action({ id: 'late', date: '2026-11-02', start: `${DAY}T08:00:00+01:00`, end: `${DAY}T08:20:00+01:00` })], [], DAY)[0].minutes, 20);
});

test('an empty plan says who failed: an open Coach repair, or nothing asked', () => {
  const incident = (over: Partial<RepairIncident>): RepairIncident => ({ id: 'i', jobKey: 'k', workflowId: 'coach', workflowTitle: 'Coach', stepIds: [], reason: 'Coach journal updated: expected within 12 h.', openedAt: DAY, updatedAt: DAY, state: 'with-manager', attempts: [], diagnosis: null, cardId: null, closedAt: null, ...over });
  assert.equal(emptyPlanReason([incident({})]), 'coach-broken');
  for (const state of ['blocked', 'queued', 'failed']) assert.equal(emptyPlanReason([incident({ handoff: { at: DAY, state, code: null } })]), 'coach-broken');
  assert.equal(emptyPlanReason([incident({ handoff: { at: DAY, state: 'delivered', code: null } })]), 'coach-with-manager');
  assert.equal(emptyPlanReason([incident({ closedAt: DAY, state: 'fixed' })]), 'nothing');
  assert.equal(emptyPlanReason([incident({ workflowId: 'reader' })]), 'nothing');
  const rows = brokenRows([incident({}), incident({ id: 'j', workflowId: 'reader', workflowTitle: 'Reader', state: 'needs-owner', cardId: 'card', reason: 'The last run exited with code 1. Last log line: /tmp/regie-home/someone/bin/x.sh: line 13' }), incident({ id: 'k', closedAt: DAY })]);
  assert.deepEqual(rows.map(row => [row.title, row.owner]), [['Coach', 'waiting-manager'], ['Reader', 'you']]);
  assert.equal(brokenRows([incident({ handoff: { at: DAY, state: 'queued', code: null } })])[0].owner, 'waiting-manager');
  assert.equal(brokenRows([incident({ handoff: { at: DAY, state: 'delivered', code: null } })])[0].owner, 'manager');
  assert.equal(rows[1].reason, 'The last run exited with code 1.');
});

test('projects: one row each, from folders and repositories; career keeps counts and loses its words', () => {
  const session = (id: string, root: string, state: AgentSession['state'] = 'idle', at = `${DAY}T10:00:00Z`) => ({ id, state, lastActivityAt: at, directory: root, project: { id: root, name: root, root, source: 'cwd' } } as unknown as AgentSession);
  assert.equal(projectOfPath('/tmp/regie-home/x/projects/mono-atlas/backend'), 'atlas');
  assert.equal(projectOfPath('/tmp/regie-home/x/.codex/worktrees/fix/backend'), 'atlas');
  assert.equal(projectOfPath('/tmp/regie-home/x/projects/master-board/.worktrees/today-v2'), 'master-board');
  assert.equal(projectOfPath('/tmp/regie-home/x/projects/learning'), 'learning');
  assert.equal(projectOfPath("/tmp/regie-home/x/projects/zephyr/notes"), 'career');
  assert.equal(projectOfPath('/tmp/regie-home/x/Library/Application Support/Master Board/data/reader-3'), null);
  const agent = (over: Partial<WorkAgent>) => ({ sessionId: 'claude:w', name: 'Worker', status: 'working', since: `${DAY}T09:00:00Z`, reason: null, waitingOn: null, ...over } as WorkAgent);
  const ticket = (id: string, repository: string, agents: WorkAgent[], title = 'Synthetic ticket') => ({ ticket: { id, title, number: 1, repository, url: null, status: 'In progress', projects: [], aliases: [] }, agents } as unknown as WorkTicket);
  const work = { tickets: [
    ticket('t1', 'synthetic/atlas_app', [agent({ sessionId: 'claude:a' }), agent({ sessionId: 'claude:b', name: 'Reviewer', status: 'waiting-agent', waitingOn: { sessionId: 'claude:a', name: 'Implementer', provider: 'claude', role: 'implementer' } })]),
    ticket('t2', 'synthetic/atlas_app', [agent({ sessionId: 'claude:c', status: 'blocked', reason: "Prepare the Acme zephyr" })]),
    ticket('t3', 'synthetic/atlas_app', []),
  ] };
  const rows = projectRows(work, [
    session('claude:a', '/tmp/regie-home/x/projects/mono-atlas', 'working', `${DAY}T11:00:00Z`),
    session('claude:m', '/tmp/regie-home/x/projects/master-board', 'working'), session('claude:m2', '/tmp/regie-home/x/projects/master-board'),
    session('claude:p', "/tmp/regie-home/x/projects/zephyr", 'working'),
    { ...session('claude:r', '/tmp/regie-home/x/Library/Application Support/Master Board/data/reader-1', 'working') },
  ]);
  assert.deepEqual(rows.map(row => row.key), ['atlas', 'master-board', 'career']);
  const atlas = rows[0];
  assert.equal(atlas.tickets, 2); assert.equal(atlas.working, 1);
  // Words stay on a non-zephyr row; the page's gate masks the row that names the private topic.
  assert.deepEqual(atlas.blocked, [{ name: 'Reviewer', on: 'Implementer' }, { name: 'Worker', on: "Prepare the Acme zephyr" }]);
  assert.equal(atlas.lastChange, `${DAY}T11:00:00Z`);
  assert.equal(rows[1].working, 1);
  assert.equal(rows[2].private, true); assert.equal(rows[2].working, 1);
});

test('Sol, 3/11: one gate, privateRow, checks every string a row can show', () => {
  // Each field kind Sol named, alone in an otherwise neutral row.
  const cases: Record<string, unknown[]> = {
    title: ["Prepare the Acme zephyr", null],
    detail: ['Read the page', "Ask the zephyr first."],
    note: ['Write the numbers', null, "I have an Acme zephyr."],
    link: ['Read the page', null, "https://zephyr/acme-role"],
    reason: ['Reader', "The Acme zephyr failed."],
    summary: [{ en: "zephyr.", fr: "zephyr envoyée." }],
    question: [{ title: "Send the zephyr to the zephyr?", ask: 'Send it?' }],
    options: [{ title: 'Which one?', options: [{ id: 'a', label: "zephyr" }, { id: 'b', label: 'Later' }] }],
  };
  for (const [kind, fields] of Object.entries(cases)) assert.equal(privateRow(fields), true, kind);
  assert.equal(privateRow(['Write the three memory numbers', 'https://example.com/model', { en: 'Done.' }, null, undefined]), false);
  // Object keys never count, only values.
  assert.equal(privateRow([{ zorbax: 'none' }]), false);
  // The plan flags a row by its title, detail or link; the page adds its saved note to the same gate.
  const plan = coachPlan([action({ id: 'm', title: "Prepare the Acme zephyr (30 min)" }), action({ id: 'l', title: 'Read the page (5 min)', link: "https://zephyr/acme-role" }),
    action({ id: 'd', title: 'Send one message (5 min)', detail: "To a zephyr at Acme." }), action({ id: 'p', title: 'Write the numbers (5 min)' })], [], DAY);
  assert.deepEqual(plan.map(entry => entry.private), [true, true, true, false]);
  assert.deepEqual(plan.map(entry => entry.minutes), [30, 5, 5, 5], 'the time stays: it names nothing');
  // Masked by default, shown after his click, never for an observer.
  assert.equal(revealPrivate(false, false), false);
  assert.equal(revealPrivate(true, false), true);
  assert.equal(revealPrivate(true, true), false);
  assert.equal(isPrivateAction('Write the three memory numbers'), false);
  assert.equal(isPrivateProposal({ title: "Acme zephyr call", detail: null, link: null }), true);
  assert.equal(isPrivateProposal({ title: 'Synthetic call', detail: null, link: null, proposal: { kind: 'change', target: { title: "zephyr at Globex" } } as never }), true);
  assert.equal(isPrivateProposal({ title: 'Synthetic dentist slot', detail: null, link: null }), false);
});

test('3/11, #478: "Show private" is remembered per browser; nothing stored shows his own; Hide stores 0; an observer never reads or writes it', () => {
  const map = new Map<string, string>();
  const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), removeItem: (key: string) => void map.delete(key) };
  assert.equal(storedReveal(storage, false), true, '#478: nothing stored: his own view shows private items');
  assert.equal(storedReveal(storage, true), false, 'an observer is masked with nothing stored');
  storeReveal(storage, false, false);
  assert.equal(map.get(SHOW_PRIVATE_KEY), '0', 'Hide is stored');
  assert.equal(storedReveal(storage, false), false, 'his stored Hide wins');
  storeReveal(storage, true, false);
  assert.equal(map.get(SHOW_PRIVATE_KEY), '1');
  assert.equal(storedReveal(storage, false), true);
  assert.equal(storedReveal(storage, true), false, 'an observer never reads it, even with Show stored');
  storeReveal(storage, false, true);
  assert.equal(map.get(SHOW_PRIVATE_KEY), '1', 'an observer never writes it');
  assert.equal(revealPrivate(true, true), false, 'an observer is never revealed');
  const broken = { getItem: () => { throw Error('blocked'); }, setItem: () => { throw Error('blocked'); }, removeItem: () => { throw Error('blocked'); } };
  assert.equal(storedReveal(broken, false), false, 'storage that throws reads as masked');
  assert.doesNotThrow(() => storeReveal(broken, true, false));
  assert.equal(storedReveal(null, false), false);
  // Today's old key is read once, moved to the Board-wide key, then removed; an observer never moves it.
  assert.equal(SHOW_PRIVATE_KEY, 'mb.showPrivate');
  map.clear(); map.set(LEGACY_SHOW_PRIVATE_KEY, '1');
  assert.equal(storedReveal(storage, true), false);
  assert.equal(map.get(LEGACY_SHOW_PRIVATE_KEY), '1', 'an observer leaves it');
  assert.equal(storedReveal(storage, false), true);
  assert.deepEqual([...map.entries()], [[SHOW_PRIVATE_KEY, '1']]);
  map.clear(); map.set(LEGACY_SHOW_PRIVATE_KEY, '0');
  assert.equal(storedReveal(storage, false), false, 'an old Hide stays Hide');
  assert.deepEqual([...map.entries()], [[SHOW_PRIVATE_KEY, '0']]);
  map.clear(); map.set(LEGACY_SHOW_PRIVATE_KEY, '1');
  storeReveal(storage, false, false);
  assert.deepEqual([...map.entries()], [[SHOW_PRIVATE_KEY, '0']], 'Hide clears the old key and stores 0');
});

test('3/11: the narrowed rule keeps his plan readable and still masks the private topic', () => {
  assert.equal(privateRow(['Write your 3 Qwen numbers in chat (5 min)', 'https://models.example.org/acme-model-7b']), false, 'a model name is not the private topic');
  assert.equal(privateRow(['Sort the Acme sample cases', 'Done before: the Coach loads the sample set and prepares 6 cases.']), false, '"Coach" is not the private topic');
  assert.equal(privateRow(['Publish post 1', 'sample-notes/drafts/2026-01-03.md']), false, 'a drafts folder alone is not the private topic');
  assert.equal(privateRow(["zephyr Acme: Sample ML role"]), true);
  assert.equal(privateRow(['Read the page', null, "https://zephyr/acme.example/role"]), true);
  assert.equal(privateRow(['Our sample outreach plan']), false, 'personal topics belong in the local file');
});
