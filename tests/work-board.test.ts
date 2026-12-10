import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkBoardStore } from '../server/work-board';
import { NotesStore } from '../server/notes';
import { WorkStore } from '../server/work-store';
import { AttentionStore, QuestionSchema } from '../server/attention';
import { TodayService } from '../server/today';
import { createApi } from '../server/app';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import type { Ticket } from '../shared/contracts';
import type { WorkActor, WorkSnapshot } from '../shared/work';
import { chipColours, nextTicketSlot, TICKET_HUES } from '../shared/ticket-hue';
import { currentPostpone, dueWords, etaWords, isLate, lateDays, noteGesture, parisDateTime, requestGroup, todayRequests, type BoardRequest } from '../shared/work-board';
import type { CalendarSnapshot } from '../shared/calendar';
import './private-patterns';

const NOW = '2026-11-06T17:00:00.000Z';
const session = `claude:${randomUUID()}`;
const actor: WorkActor = { kind: 'agent', sessionId: session, ref: 'Synthetic native declaration' };
const ticket = (number = 23, over: Partial<Ticket> = {}): Ticket => ({ id: `issue:${number}`, title: 'Synthetic upload', number,
  externalId: null, body: '', status: 'To do', source: 'github', repository: 'example/board', url: null, labels: [], assignees: [],
  updatedAt: NOW, threadIds: ['thread-one'], issueState: 'open', ...over });
function fixture(t: test.TestContext) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const time = { now: NOW }, sent: { role: string; row: BoardRequest }[] = [];
  const board = new WorkBoardStore(db, () => new Date(time.now), role => role === 'coach' ? { id: session, name: 'Coach' } : null,
    (role, row) => { sent.push({ role, row }); });
  const notes = new NotesStore(db, () => new Date(time.now), note => { board.syncNote(note); });
  const work = new WorkStore(db, () => time.now), attention = new AttentionStore(db);
  const workView = { sessions: [{ sessionId: session, name: 'Synthetic worker' }] } as WorkSnapshot;
  const sources = { work: workView, tickets: [ticket()], cards: attention.list(), assignments: work.list() };
  const snapshot = () => board.snapshot({ ...sources, cards: attention.list(), assignments: work.list() });
  const create = (over = {}) => board.write({ action: 'create', requestId: randomUUID(), title: 'Call the synthetic agency', ...over }, notes);
  const start = (over = {}) => work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket().id, ...over }, actor, ticket()).assignment;
  return { db, time, board, notes, work, attention, sources, snapshot, create, start, sent };
}
test('ticket slots use modulo, take the next free slot, and wrap when all ten are occupied', () => {
  assert.equal(nextTicketSlot(73, []), 3);
  assert.equal(nextTicketSlot(73, [3, 4]), 5);
  assert.equal(nextTicketSlot(19, [9, 0]), 1);
  assert.equal(nextTicketSlot(73, Array.from({ length: 10 }, (_, i) => i)), 3);
});
test('the first ten open tickets get ten distinct persisted slots',t=>{
  const f=fixture(t);f.sources.tickets=Array.from({length:10},(_,i)=>ticket(23+i*10));
  for(const ticket of f.sources.tickets)f.create({ticket:ticket.id});
  assert.equal(new Set(f.snapshot().rows.map(row=>row.ticket!.slot)).size,10);
});
test('colours persist across reloads and projections; closing frees a slot and uses grey', t => {
  const f = fixture(t); f.sources.tickets = [ticket(23), ticket(33)];
  f.create({ ticket: 'issue:23' }); f.create({ ticket: 'issue:33' });
  const first = f.snapshot();
  assert.deepEqual(first.rows.map(row => [row.ticket!.id,row.ticket!.slot]).sort(), [['issue:23',3],['issue:33',4]]);
  const next = new WorkBoardStore(f.db).snapshot({ ...f.sources, assignments: [], cards: [] });
  assert.deepEqual(next.rows.map(row => [row.id,row.ticket!.slot]), first.rows.map(row => [row.id,row.ticket!.slot]));
  f.sources.tickets = [ticket(23, { issueState: 'closed' }), ticket(33), ticket(43)];
  f.create({ ticket: 'issue:43' });
  assert.deepEqual(f.snapshot().rows.map(row => [row.ticket!.id,row.ticket!.slot]).sort(), [['issue:23',null],['issue:33',4],['issue:43',3]]);
  const due = f.create({ due: '2026-11-06', ticket: 'issue:43' });
  assert.equal(todayRequests(f.snapshot().rows, NOW).due.find(row => row.id === due.id)!.ticket!.slot, 3);
});
// Independent WCAG luminance calculation, using the rendered CSS colours as input.
function luminance(css: string) {
  let rgb: number[];
  if (css.startsWith('#')) rgb = [1, 3, 5].map(i => parseInt(css.slice(i, i + 2), 16) / 255);
  else {
    const [h, percent, light] = css.match(/[\d.]+/g)!.map(Number), s = percent / 100, l = light / 100;
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
    const base = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    rgb = base.map(v => v + m);
  }
  const linear = rgb.map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
}
test('every filled chip, including closed grey, meets 4.5:1 contrast in both themes', () => {
  for (const dark of [false, true]) for (const slot of [null, ...TICKET_HUES.map((_, i) => i)]) {
    const colours = chipColours(slot, dark), a = luminance(colours.color), b = luminance(colours.background);
    assert.ok((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5, `${slot}, dark=${dark}`);
  }
});
test('Paris dates, grouping and late days cross midnight and DST correctly', t => {
  const f = fixture(t), row = f.create({ due: '2026-11-06' });
  assert.equal(dueWords(row.due, NOW), 'Today');
  assert.equal(dueWords('2026-11-06T21:15:00Z', NOW), 'Today 22:15');
  assert.equal(dueWords('2026-11-07', NOW), 'Tomorrow');
  assert.equal(dueWords('2026-11-10', NOW), 'Tue');
  assert.equal(dueWords('2026-11-16', NOW), 'Mon 16 Nov');
  assert.equal(dueWords('2026-11-02', NOW), 'Due Mon 2 Nov · 4 days late');
  assert.equal(dueWords('2026-11-05', NOW), 'Due Thu 5 Nov · 1 day late');
  assert.equal(dueWords(null, NOW), 'No date');
  assert.equal(dueWords('2026-11-07', '2026-11-06T23:30:00Z'), 'Today');
  assert.equal(lateDays('2026-10-24', '2026-10-26T00:30:00+01:00'), 2);
  assert.equal(isLate('2026-11-06T16:59:00Z', NOW), true);
  assert.equal(dueWords('2026-11-06T16:59:00Z', NOW), 'Today 17:59 · 1 min late');
  assert.equal(requestGroup(row, NOW), 'Today');
  assert.equal(requestGroup({ ...row, due: '2026-11-12' }, NOW), 'This week');
  assert.equal(requestGroup({ ...row, due: '2026-11-13' }, NOW), 'Later');
  assert.equal(requestGroup({ ...row, due: null }, NOW), 'Later');
  assert.equal(parisDateTime('2026-11-06T22:15'), '2026-11-06T21:15:00.000Z');
  assert.equal(parisDateTime('2026-07-06T22:15'), '2026-07-06T20:15:00.000Z');
  assert.equal(parisDateTime('2026-03-29T02:30'), null);
});
test('tick records the time, moves to Done, survives reload, and untick restores the date', t => {
  const f = fixture(t), row = f.create({ due: '2026-11-06' });
  const input = { action: 'update', requestId: randomUUID(), id: row.id, expectedRevision: row.revision, state: 'done' };
  const done = f.board.write(input, f.notes);
  assert.equal(done.doneAt, NOW); assert.equal(requestGroup(done, NOW), 'Done');
  assert.deepEqual(f.board.write(input, f.notes), done, 'a retry is idempotent');
  assert.equal(new WorkBoardStore(f.db).list()[0].doneAt, NOW);
  f.time.now = '2026-11-06T17:02:00Z';
  const again = f.board.write({ ...input, requestId: randomUUID(), expectedRevision: done.revision, state: 'todo' }, f.notes);
  assert.equal(again.doneAt, null); assert.equal(again.due, '2026-11-06');
  assert.equal(requestGroup(again, NOW), 'Today');
  assert.throws(() => f.board.write({ ...input, requestId: randomUUID() }, f.notes), /WORK_BOARD_STALE/);
});
test('title and deadline edits persist; invalid dates and extra state fields are refused', t => {
  const f = fixture(t), row = f.create();
  const edited = f.board.write({ action: 'update', requestId: randomUUID(), id: row.id, expectedRevision: 1, title: 'Call tomorrow', due: '2026-11-07' }, f.notes);
  assert.equal(edited.title, 'Call tomorrow'); assert.equal(f.snapshot().rows[0].due, '2026-11-07');
  assert.throws(() => f.create({ due: '2026-02-30' }));
  assert.throws(() => f.create({ kind: 'agent' }));
});
test('UI writes cannot change agent state, including assigned note requests', t => {
  const f = fixture(t), a = f.start();
  assert.throws(() => f.board.write({ action: 'update', requestId: randomUUID(), id: `assignment:${a.id}`, expectedRevision: 1, state: 'done' }, f.notes), /WORK_BOARD_OWNER/);
  f.notes.create({ requestId: randomUUID(), text: '- [ ] Review the synthetic plan : coach' });
  const row = f.snapshot().rows.find(row => row.noteLine)!;
  assert.equal(row.kind, 'agent'); assert.equal(f.sent.length, 1);
  assert.throws(() => f.board.write({ action: 'update', requestId: randomUUID(), id: row.id, expectedRevision: 1, state: 'done' }, f.notes), /WORK_BOARD_OWNER/);
  assert.throws(() => f.board.assertAgentOwner(row.id, `claude:${randomUUID()}`), /WORK_BOARD_OWNER/);
  assert.doesNotThrow(() => f.board.assertAgentOwner(row.id, session));
});
test('only explicit owner declarations change an agent state; done needs proof', t => {
  const f = fixture(t), a = f.start();
  assert.equal(f.snapshot().rows[0].state, 'in-progress');
  f.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: a.id, expectedRevision: 1, result: { summary: 'Synthetic result' } }, actor);
  assert.equal(f.snapshot().rows[0].state, 'todo', 'a claim without proof is not done');
  const b = f.start();
  assert.throws(() => f.work.mutate({ action: 'declare', requestId: randomUUID(), assignmentId: b.id, expectedRevision: 1, state: 'working' }, { ...actor, sessionId: `claude:${randomUUID()}` }), /WORK_OWNER/);
  f.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: b.id, expectedRevision: 1, result: { summary: 'Synthetic checked change', prs: ['https://github.com/example/board/pull/12'] } }, actor);
  assert.equal(f.snapshot().rows.find(row => row.id === `assignment:${b.id}`)!.state, 'done');
});
test('ETA is optional, shown when declared, preserved on later declarations, and owner-only', t => {
  const f = fixture(t), a = f.start(); let row = f.snapshot().rows[0];
  assert.equal(etaWords(row, NOW), 'no ETA given');
  f.work.mutate({ action: 'declare', requestId: randomUUID(), assignmentId: a.id, expectedRevision: 1, state: 'working', eta: '2026-11-06T18:00:00Z' }, actor);
  row = f.snapshot().rows[0]; assert.equal(etaWords(row, NOW), 'Synthetic worker says: today 19:00');
  f.work.mutate({ action: 'declare', requestId: randomUUID(), assignmentId: a.id, expectedRevision: 2, state: 'working' }, actor);
  assert.equal(f.snapshot().rows[0].eta, row.eta);
  assert.throws(() => f.work.mutate({ action: 'declare', requestId: randomUUID(), assignmentId: a.id, expectedRevision: 3, state: 'working', eta: NOW }, { kind: 'human', sessionId: null, ref: 'UI' }), /WORK_OWNER/);
  assert.throws(() => f.start({ eta: 'tomorrow' }));
});
test('human deadlines on agent rows persist without changing owner state or ETA', t => {
  const f=fixture(t);f.start({eta:'2026-11-07T12:00:00Z'});
  const row=f.snapshot().rows[0];
  f.board.write({action:'update',requestId:randomUUID(),id:row.id,expectedRevision:row.revision,due:'2026-11-06'},f.notes,f.snapshot().rows);
  const next=f.snapshot().rows[0];assert.equal(next.state,row.state);assert.equal(next.eta,row.eta);assert.equal(next.due,'2026-11-06');
  assert.equal(todayRequests(f.snapshot().rows,NOW).due[0].id,row.id);
  assert.throws(()=>f.board.write({action:'update',requestId:randomUUID(),id:row.id,expectedRevision:next.revision,state:'done'},f.notes,f.snapshot().rows),/WORK_BOARD_OWNER/);
});
test('notes keep their lines, auto-create due-today requests, deduplicate, and link plain lines', t => {
  const f = fixture(t);
  let note = f.notes.create({ requestId: randomUUID(), text: 'Call the synthetic agency\n- [ ] Read the synthetic plan' });
  assert.equal(f.snapshot().rows.length, 1); assert.equal(f.snapshot().rows[0].due, '2026-11-06');
  const row = f.board.write({ action: 'note-line', requestId: randomUUID(), noteId: note.id, expectedRevision: note.revision, line: 0 }, f.notes);
  assert.equal(row.title, 'Call the synthetic agency'); assert.equal(f.notes.snapshot().notes[0].text, note.text);
  f.board.write({ action: 'note-line', requestId: randomUUID(), noteId: note.id, expectedRevision: note.revision, line: 0 }, f.notes);
  assert.equal(f.snapshot().rows.length, 2);
  note = f.notes.update(note.id, { expectedRevision: note.revision, text: `Heading\n${note.text}` });
  assert.equal(f.snapshot().rows.length, 2);
  assert.equal(f.snapshot().rows.find(row => row.title === 'Read the synthetic plan')!.noteLine!.line, 2);
  note = f.notes.update(note.id, { expectedRevision: note.revision, text: note.text.replace('Read the synthetic plan', 'Read the checked plan') });
  assert.equal(f.snapshot().rows.length, 2);
  assert.ok(f.snapshot().rows.some(row => row.title === 'Read the checked plan'));
  assert.deepEqual(noteGesture('- [ ] Review the plan : coach'), { title: 'Review the plan', agent: 'coach' });
  assert.equal(noteGesture('- [x] Review the plan'), null);
});
test('adding : coach after a note save transfers the request once and the owner can declare proof', t => {
  const f = fixture(t);
  let note = f.notes.create({ requestId: randomUUID(), text: '- [ ] Read the plan' });
  note = f.notes.update(note.id, { expectedRevision: note.revision, text: '- [ ] Read the plan : coach' });
  const row = f.snapshot().rows[0]; assert.equal(row.kind, 'agent'); assert.equal(f.sent.length, 1);
  f.notes.update(note.id, { expectedRevision: note.revision, text: '\n- [ ] Read the plan : coach' });
  assert.equal(f.sent.length, 1);
  const target = f.board.tickets()[0], a = f.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: target.id }, actor, target).assignment;
  f.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: a.id, expectedRevision: 1, result: { summary: 'Checked the plan', prs: ['https://github.com/example/board/pull/3'] } }, actor);
  assert.equal(f.snapshot().rows.length, 1); assert.equal(f.snapshot().rows[0].state, 'done');
});
test('Today puts recent late requests above Today and folds requests from seven days ago', t => {
  const f = fixture(t); f.create({ due: '2026-11-06', title: 'Today' }); f.create({ due: '2026-11-05', title: 'Recent late' });
  f.create({ due: '2026-10-30', title: 'Old late' });
  const done = f.create({ due: '2026-10-29', title: 'Completed' });
  f.board.write({ action: 'update', requestId: randomUUID(), id: done.id, expectedRevision: 1, state: 'done' }, f.notes);
  const view = todayRequests(f.snapshot().rows, NOW);
  assert.deepEqual(view.due.map(row => row.title), ['Today']);
  assert.deepEqual(view.late.map(row => row.title), ['Recent late']);
  assert.deepEqual(view.older.map(row => row.title), ['Old late']);
  assert.deepEqual(view.done.map(row => row.title), ['Completed']);
});
test('the four-zone Today service includes the same due, late and completed records', async t => {
  const f = fixture(t), row = f.create({ due: '2026-11-06', ticket: 'issue:23' });
  const today = new TodayService(f.db, { requests: () => [], calendar: async () => ({ events: [] }) as unknown as CalendarSnapshot,
    catalogue: async () => ({ entries: [], paths: [] }), moves: () => [], comments: () => [], news: () => [], recall: () => [], workBoard: async () => f.snapshot() }, () => new Date(NOW));
  assert.equal((await today.snapshot()).workBoard!.due[0].id, row.id);
  assert.equal((await today.snapshot()).workBoard!.due[0].ticket!.slot, f.snapshot().rows[0].ticket!.slot);
});
test('post-its use explicit board_work notes and leave when read or after 24 hours', t => {
  const f = fixture(t), a = f.start({ note: 'Synthetic result ready' });
  const note = f.snapshot().notes[0]; assert.equal(note.text, 'Synthetic result ready');
  f.board.readNote(note.id); assert.equal(f.snapshot().notes.length, 0);
  f.work.mutate({ action: 'declare', requestId: randomUUID(), assignmentId: a.id, expectedRevision: 1, state: 'working', note: 'Another checked result' }, actor);
  assert.equal(f.snapshot().notes.length, 1);
  f.time.now = '2026-11-07T17:00:00Z'; assert.equal(f.snapshot().notes.length, 0);
});
test('agent requests can finish with an artifact proof and unsafe proof links are refused',t=>{
  const f=fixture(t),a=f.start();
  assert.throws(()=>f.work.mutate({action:'end',requestId:randomUUID(),assignmentId:a.id,expectedRevision:1,result:{summary:'Checked result',proof:['javascript:alert(1)']}},actor));
  f.work.mutate({action:'end',requestId:randomUUID(),assignmentId:a.id,expectedRevision:1,result:{summary:'Checked result',proof:['/artifacts/synthetic-checked-result']}},actor);
  assert.equal(f.snapshot().rows[0].state,'done');assert.deepEqual(f.snapshot().rows[0].proof,['/artifacts/synthetic-checked-result']);
});
test('filters, groups and counts share the same rows', t => {
  const f = fixture(t); f.create({ due: '2026-11-06', domain: 'Home', thread: 'move' }); f.create({ domain: 'Work' }); f.start();
  const domain = f.board.snapshot({ ...f.sources, assignments: f.work.list() }, { domain: 'Home', group: 'state', thread: 'move' });
  assert.equal(domain.rows.length, 1); assert.equal(domain.counts.todo, 1);
  assert.deepEqual(domain.groups.map(group => group.name), ['To do', 'In progress', 'Done']);
  const agent = f.board.snapshot({ ...f.sources, assignments: f.work.list() }, { agent: session }); assert.equal(agent.rows.length, 1);
});
test('private titles, private tickets, private owners and private note content stay out of rows and notes', t => {
  const f = fixture(t); f.create({ title: "Private zephyr preparation" });
  f.create({ title: 'Neutral title', ticket: 'issue:23' }); f.start({ note: 'A neutral note' });
  f.notes.create({ requestId: randomUUID(), text: "zephyr plan\n- [ ] Send the neutral file" });
  const view = f.board.snapshot({ ...f.sources, assignments: f.work.list(), privateTickets: new Set(['issue:23']) });
  assert.deepEqual(view.rows, []); assert.deepEqual(view.notes, []);
  const owner = f.board.snapshot({ ...f.sources, assignments: f.work.list(), privateSessions: new Set([session]) });
  assert.ok(!owner.rows.some(row => row.owner)); assert.deepEqual(owner.notes, []);
  f.create({title:'Neutral threaded request',thread:'protected-thread'});
  const threaded=f.board.snapshot({...f.sources,threads:[{id:'protected-thread',title:"zephyr synthetic thread"}]});
  assert.ok(!threaded.rows.some(row=>row.thread==='protected-thread'));
  assert.ok(!JSON.stringify(threaded.filters).includes("zephyr"));
});
test('open cards supply requests without copying their answers or inventing completion', t => {
  const f = fixture(t);
  const card = f.attention.ask({ sessionId: session, parent: session.split(':')[1], toolUseId: randomUUID(), attribution: 'connection' },
    { requestId: randomUUID(), question: 'Check the synthetic limit' } as never);
  const view = f.snapshot(); assert.equal(view.rows[0].id, `card:${card.id}`); assert.equal(view.rows[0].state, 'todo');
  f.attention.answer(card.id, { requestId: randomUUID(), revision: card.revision, contentHash: card.contentHash, route: 'tool-response', text: 'Synthetic answer' });
  assert.equal(f.snapshot().rows.length, 0);
});
test('API rejects observer writes and forged agent ticks, and returns filtered rows', async t => {
  const f = fixture(t); const a = f.start();
  const service = { runtime: { port: 43123 }, artifacts: { privateReviewConversation: () => false }, notes: f.notes, workBoard: f.board,
    workBoardSnapshot: async (filters = {}) => f.board.snapshot({ ...f.sources, assignments: f.work.list() }, filters), payloads: { invalidate() {} } } as unknown as BoardService;
  const api = createApi(service), headers = { origin: 'http://127.0.0.1:43123', 'content-type': 'application/json', 'x-master-board-action': 'local' };
  const post = (body: unknown, cookie = '', query = '') => api.request(`http://127.0.0.1:43123/api/work-board/todos${query}`, { method: 'POST', headers: { ...headers, cookie }, body: JSON.stringify(body) });
  const body = { action: 'create', requestId: randomUUID(), title: 'Synthetic task' };
  assert.equal((await post(body, 'mb_observer=1')).status, 403);
  assert.equal((await post(body, '', '?observer=1')).status, 403);
  assert.equal((await post({ action: 'update', requestId: randomUUID(), id: `assignment:${a.id}`, expectedRevision: 1, state: 'done' })).status, 403);
  assert.equal((await post(body)).status, 200);
  const filtered = await api.request('http://127.0.0.1:43123/api/work-board?domain=Personal');
  assert.equal((await filtered.json()).rows.length, 1);
});
test('real service joins note gestures, durable Coach admission, the work board and Today without starting a job', async t=>{
  const home=mkdtempSync(join(tmpdir(),'work-board-service-')),store=new BoardStore(':memory:');
  const service=new BoardService({home,dataDir:home,demo:true,port:43123,config:{sessionRoots:[]}},store);
  t.after(async()=>{await service.personalAgents.shutdown();store.close();rmSync(home,{recursive:true,force:true});});
  const note=service.notes.create({requestId:randomUUID(),text:'- [ ] Check the synthetic plan\n- [ ] Review the synthetic plan : coach'});
  const local=service.workBoard.list();assert.equal(local.length,2);assert.equal(local[1].owner!.name,'Coach');
  assert.equal(service.personalAgents.snapshot('coach').events.filter(event=>event.source==='work-board').length,1);
  assert.equal(service.personalAgents.snapshot('coach').runs.length,0);
  assert.equal(service.notes.snapshot().notes[0].text,note.text);
  const board=await service.workBoardSnapshot();assert.equal(board.rows.filter(row=>row.noteLine?.noteId===note.id).length,2);
  const today=await service.today.snapshot();assert.ok(today.workBoard!.due.some(row=>row.id===local[0].id));
});

// Review regressions (PR #146): private page links on cards, private tickets the source omits, twin note lines, the visit bound.
const reviewAt = '2026-11-06T17:00:00.000Z';
function reviewFixture(t: test.TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const board = new WorkBoardStore(db, () => new Date(reviewAt));
  const notes = new NotesStore(db, () => new Date(reviewAt), note => { board.syncNote(note); });
  const sources = { work: { sessions: [] } as never, tickets: [], cards: [], assignments: [] };
  return { db, board, notes, sources };
}

test('a private linked card remains hidden when its title has no privacy keyword', t => {
  const f = reviewFixture(t), attention = new AttentionStore(f.db);
  attention.ask({ sessionId: `claude:${randomUUID()}`, parent: randomUUID(), toolUseId: randomUUID(), attribution: 'connection' },
    { requestId: randomUUID(), question: 'Synthetic neutral task', context: 'Source: /artifacts/private-synthetic-page' } as never);
  const view = f.board.snapshot({ ...f.sources, cards: attention.list(), privatePages: new Set(['private-synthetic-page']) });
  assert.equal(view.rows.length, 0);
});

test('a private ticket reference stays hidden when the ticket source omits it', t => {
  const f = reviewFixture(t);
  f.board.write({ action: 'create', requestId: randomUUID(), title: 'Synthetic restricted request', ticket: 'private-ticket' }, f.notes);
  const view = f.board.snapshot({ ...f.sources, privateTickets: new Set(['private-ticket']) });
  assert.equal(view.rows.length, 0);
});

test('linking two identical plain lines creates two requests and retains each line link', t => {
  const f = reviewFixture(t), note = f.notes.create({ requestId: randomUUID(), text: 'Duplicate synthetic line\nDuplicate synthetic line' });
  for (const line of [0, 1]) f.board.write({ action: 'note-line', requestId: randomUUID(), noteId: note.id, expectedRevision: note.revision, line }, f.notes);
  assert.deepEqual(f.board.list().map(row => row.noteLine!.line).sort(), [0, 1]);
});

test('a failed work board keeps the visit bound until recovery', async t => {
  const f = reviewFixture(t);
  let failed = true;
  const today = new TodayService(f.db, { requests: () => [], calendar: async () => ({ events: [] } as never),
    catalogue: async () => ({ entries: [], paths: [] }), moves: () => [], comments: () => [], news: () => [], recall: () => [],
    workBoard: async () => { if (failed) throw Error('Synthetic failure'); return f.board.snapshot(f.sources); } }, () => new Date(reviewAt));
  const broken = await today.snapshot();
  assert.equal(broken.visitThrough, null);
  assert.deepEqual(broken.unavailable, ['work-board']);
  assert.throws(() => today.visit(broken.generatedAt), /TODAY_VISIT_UNKNOWN_BOUND/);
  failed = false;
  const recovered = await today.snapshot();
  assert.equal(today.visit(recovered.visitThrough!).visitedAt, reviewAt);
});
test('an exact private page reference stays hidden regardless of its length', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const attention = new AttentionStore(db), board = new WorkBoardStore(db);
  const document = QuestionSchema.parse({ schema: 'board.question/1', format: 'open', purpose: 'decision',
    title: 'Synthetic neutral decision', ask: 'Keep the synthetic setting?', accepts: { text: true },
    ticket: { mode: 'design', subject: 'Synthetic setting', page: 'p1', goal: 'Check a synthetic setting.',
      answerUse: 'Save the chosen setting.', competence: 'core:system-design' } });
  const card = attention.ask({ sessionId: `claude:${randomUUID()}`, parent: randomUUID(), toolUseId: randomUUID(), attribution: 'connection' },
    { requestId: randomUUID(), document });
  const view = board.snapshot({ work: { sessions: [] } as never, tickets: [], assignments: [], cards: [card], privatePages: new Set(['p1']) });
  assert.equal(view.rows.length, 0);
});

// 15/11: a to-do due today at a time is Today, and the owner's own private to-dos reach his page (masked there).
test('a to-do due today at a time is Today at 18:00 Paris, late only after its time', async () => {
  const { setBoardSettings, boardSettings } = await import('../shared/board-settings');
  const { todoDateGroup } = await import('../shared/work-board');
  const before = boardSettings();
  setBoardSettings({ ...before, timezone: 'Europe/Paris' });
  try {
    const due = '2026-11-15T23:59:00+01:00', at = '2026-11-15T17:00:00.000Z'; // 18:00 in Paris
    const row = { id: 'todo:timed', kind: 'todo', state: 'todo', due } as BoardRequest;
    assert.equal(todoDateGroup(row, at), 'today');
    assert.equal(todoDateGroup({ ...row, due: '2026-11-15' }, at), 'today');
    assert.equal(todoDateGroup({ ...row, due: '2026-11-16T00:30:00+01:00' }, at), 'upcoming');
    assert.equal(todoDateGroup({ ...row, due: '2026-11-14T23:30:00+01:00' }, at), 'today', 'late stays in Today');
    assert.equal(todoDateGroup({ ...row, due: null }, at), 'anytime');
    assert.equal(todoDateGroup({ ...row, state: 'done' }, at), 'done');
    assert.equal(isLate(due, at), false);
    assert.equal(isLate(due, '2026-11-15T23:00:00.000Z'), true, 'after 23:59 Paris it is late');
    assert.equal(requestGroup(row, at), 'Today');
    assert.deepEqual(todayRequests([row], at).due.map(r => r.id), ['todo:timed']);
  } finally { setBoardSettings(before); }
});
test('the owner view keeps his own private to-dos; observers and agent rows keep the drop', t => {
  const f = fixture(t);
  const own = f.create({ title: "Send the zephyr synthetic file", due: '2026-11-06T23:59:00+01:00' });
  const asked = f.create({ title: "Prepare the zephyr synthetic file", assignee: 'coach' });
  f.notes.create({ requestId: randomUUID(), text: "zephyr plan\n- [ ] Send the neutral file" });
  const sources = { ...f.sources, assignments: f.work.list(), cards: f.attention.list() };
  assert.deepEqual(f.board.snapshot(sources).rows.map(row => row.id), []);
  const mine = f.board.snapshot({ ...sources, ownerView: true, privateNotes: new Set(f.notes.snapshot().notes.map(note => note.id)) });
  assert.deepEqual(mine.rows.map(row => row.id), [own.id], 'an agent row and a private note line stay out');
  assert.ok(!mine.rows.some(row => row.id === asked.id));
  assert.deepEqual(mine.groups.find(group => group.name === 'Today')!.ids, [own.id]);
});
test('GET /api/work-board asks for the owner view, never for an observer', async () => {
  const calls: boolean[] = [];
  const service = { runtime: { port: 43123 }, workBoardSnapshot: async (_: unknown, owner = false) => { calls.push(owner); return { rows: [] }; } } as unknown as BoardService;
  const api = createApi(service);
  await api.request('http://127.0.0.1:43123/api/work-board');
  await api.request('http://127.0.0.1:43123/api/work-board', { headers: { cookie: 'mb_observer=1' } });
  await api.request('http://127.0.0.1:43123/api/work-board?observer=1');
  assert.deepEqual(calls, [true, false, false]);
});

test('#287 obsolete: the row leaves list, snapshot rows and every count, keeps one record, and restores as it was', t => {
  const f = fixture(t);
  const late = f.create({ title: 'Compare two candidate models', due: '2026-11-03', projectId: 'board:sample' });
  const today = f.create({ title: 'Write the weekly summary', due: '2026-11-06', projectId: 'board:sample' });
  assert.equal(f.snapshot().counts.late, 1);
  const by = `claude:${randomUUID()}`;
  const marked = f.board.markObsolete(late.id, { reason: 'The model was chosen.', by, name: 'Research agent' });
  assert.deepEqual(marked.obsolete, { reason: 'The model was chosen.', by, name: 'Research agent', at: NOW });
  assert.equal(marked.revision, late.revision + 1);
  assert.deepEqual(f.board.list().map(row => row.id), [today.id], 'list has live rows only');
  assert.deepEqual(f.board.obsoleteRows().map(row => row.id), [late.id]);
  const snap = f.snapshot();
  assert.equal(snap.rows.some(row => row.id === late.id), false);
  assert.deepEqual([snap.counts.late, snap.counts.todo, snap.counts.yoursToday], [0, 1, 1]);
  const lists = todayRequests(snap.rows, NOW);
  assert.equal([...lists.late, ...lists.older, ...lists.due].some(row => row.id === late.id), false, 'not in Today');
  // A second call keeps the first record; a tick on the hidden row is refused.
  f.time.now = '2026-11-07T09:00:00.000Z';
  assert.equal(f.board.markObsolete(late.id, { reason: 'Other words.', by, name: 'Research agent' }).obsolete!.reason, 'The model was chosen.');
  f.time.now = NOW;
  assert.throws(() => f.board.write({ action: 'update', requestId: randomUUID(), id: late.id, expectedRevision: marked.revision, state: 'done' }, f.notes), { code: 'WORK_BOARD_TODO_OBSOLETE' });
  // His Restore checks the revision he saw.
  assert.throws(() => f.board.write({ action: 'restore', requestId: randomUUID(), id: late.id, expectedRevision: late.revision }, f.notes), { code: 'WORK_BOARD_STALE' });
  const restored = f.board.write({ action: 'restore', requestId: randomUUID(), id: late.id, expectedRevision: marked.revision }, f.notes);
  assert.equal(restored.obsolete, undefined);
  assert.deepEqual([restored.title, restored.due, restored.state, restored.revision], [late.title, late.due, 'todo', marked.revision + 1]);
  assert.equal(f.snapshot().counts.late, 1, 'late again after Restore');
  // The agents' restore on a live row returns it unchanged.
  assert.equal(f.board.restoreObsolete(late.id).revision, restored.revision);
});

test('#287 obsolete: a done row, an agent request and an unknown id are refused; a note edit never doubles an obsolete row', t => {
  const f = fixture(t);
  const done = f.create({ title: 'Book the room' });
  const ticked = f.board.write({ action: 'update', requestId: randomUUID(), id: done.id, expectedRevision: done.revision, state: 'done' }, f.notes);
  const record = { reason: 'No longer needed.', by: session, name: 'Agent' };
  assert.throws(() => f.board.markObsolete(ticked.id, record), { code: 'WORK_BOARD_TODO_DONE' });
  const assigned = f.create({ title: 'Review the plan', assignee: 'coach' });
  assert.throws(() => f.board.markObsolete(assigned.id, record), { code: 'WORK_BOARD_OWNER' });
  assert.throws(() => f.board.markObsolete('todo:missing', record), { code: 'WORK_BOARD_NOT_FOUND' });
  assert.throws(() => f.board.write({ action: 'restore', requestId: randomUUID(), id: 'todo:missing', expectedRevision: 1 }, f.notes), { code: 'WORK_BOARD_NOT_FOUND' });

  let note = f.notes.create({ requestId: randomUUID(), text: '- [ ] Read the plan' });
  const fromNote = f.board.list().find(row => row.noteLine?.noteId === note.id)!;
  f.board.markObsolete(fromNote.id, record);
  note = f.notes.update(note.id, { expectedRevision: note.revision, text: `Heading\n${note.text}` });
  assert.equal(f.board.all().filter(row => row.noteLine?.noteId === note.id).length, 1, 'the note line keeps its one row');
  assert.ok(f.board.obsoleteRows().some(row => row.id === fromNote.id), 'and it stays obsolete');
});

test('#336 postpone: a new date with an optional reason, kept as history; Undo puts the old date back', t => {
  const f = fixture(t);
  const late = f.create({ title: 'Send the synthetic invoice', due: '2026-11-03', projectId: 'board:sample' });
  assert.equal(f.snapshot().counts.late, 1);
  const write = (input: Record<string, unknown>) => f.board.write({ requestId: randomUUID(), ...input }, f.notes);
  const moved = write({ action: 'postpone', id: late.id, expectedRevision: late.revision, to: '2026-11-13', reason: '  Waiting for the figures  ' });
  assert.equal(moved.due, '2026-11-13');
  assert.deepEqual(moved.postponed, [{ from: '2026-11-03', to: '2026-11-13', reason: 'Waiting for the figures', at: NOW, by: 'owner' }]);
  assert.equal(f.snapshot().counts.late, 0, 'out of Late');
  assert.equal(currentPostpone(moved)?.reason, 'Waiting for the figures');
  // A second postpone without a reason adds a line; an empty reason is no reason.
  const again = write({ action: 'postpone', id: late.id, expectedRevision: moved.revision, to: '2026-11-14', reason: '   ' });
  assert.deepEqual(again.postponed!.map(entry => [entry.from, entry.to, entry.reason]), [['2026-11-03', '2026-11-13', 'Waiting for the figures'], ['2026-11-13', '2026-11-14', null]]);
  // The stored row is what the To-dos API returns.
  assert.deepEqual(f.snapshot().rows.find(row => row.id === late.id)!.postponed, again.postponed);
  // Undo: back to the last date, the history line removed.
  const undone = write({ action: 'unpostpone', id: late.id, expectedRevision: again.revision });
  assert.equal(undone.due, '2026-11-13');
  assert.equal(undone.postponed!.length, 1);
  // A plain date change makes the postpone history: Undo of it is now refused, and the row says nothing.
  const edited = write({ action: 'update', id: late.id, expectedRevision: undone.revision, due: '2026-11-20' });
  assert.equal(currentPostpone(edited), null);
  assert.throws(() => write({ action: 'unpostpone', id: late.id, expectedRevision: edited.revision }), { code: 'WORK_BOARD_STALE' });
  // A stale revision, a reason over 300 characters, a ticked to-do and an agent request are refused.
  assert.throws(() => write({ action: 'postpone', id: late.id, expectedRevision: late.revision, to: '2026-11-21' }), { code: 'WORK_BOARD_STALE' });
  assert.throws(() => write({ action: 'postpone', id: late.id, expectedRevision: edited.revision, to: '2026-11-21', reason: 'x'.repeat(301) }));
  const ticked = write({ action: 'update', id: late.id, expectedRevision: edited.revision, state: 'done' });
  assert.throws(() => write({ action: 'postpone', id: late.id, expectedRevision: ticked.revision, to: '2026-11-21' }), { code: 'WORK_BOARD_TODO_DONE' });
  const assigned = f.create({ title: 'Review the plan', assignee: 'coach' });
  assert.throws(() => write({ action: 'postpone', id: assigned.id, expectedRevision: assigned.revision, to: '2026-11-21' }), { code: 'WORK_BOARD_OWNER' });
});

test('#336 close and delete: the row leaves every open list; Restore (Undo) brings it back as it was', t => {
  const f = fixture(t);
  const late = f.create({ title: 'Compare two sample quotes', due: '2026-11-03', projectId: 'board:sample' });
  const keep = f.create({ title: 'Write the weekly summary', due: '2026-11-06', projectId: 'board:sample' });
  const write = (input: Record<string, unknown>) => f.board.write({ requestId: randomUUID(), ...input }, f.notes);
  const closed = write({ action: 'close', id: late.id, expectedRevision: late.revision, reason: 'The supplier was chosen.' });
  assert.deepEqual(closed.closed, { reason: 'The supplier was chosen.', at: NOW, by: 'owner' });
  assert.equal(closed.state, 'todo', 'not ticked');
  assert.deepEqual(f.board.list().map(row => row.id), [keep.id]);
  assert.deepEqual(f.board.closedRows().map(row => row.id), [late.id]);
  assert.deepEqual(f.board.obsoleteRows(), []);
  const snap = f.snapshot();
  assert.equal(snap.rows.some(row => row.id === late.id), false);
  assert.deepEqual(snap.closed!.map(row => [row.id, row.closed!.reason]), [[late.id, 'The supplier was chosen.']]);
  assert.equal(snap.counts.late, 0);
  // A tick, a postpone and an agent's obsolete mark never reach a closed row.
  assert.throws(() => write({ action: 'update', id: late.id, expectedRevision: closed.revision, state: 'done' }), { code: 'WORK_BOARD_TODO_CLOSED' });
  assert.throws(() => write({ action: 'postpone', id: late.id, expectedRevision: closed.revision, to: '2026-11-09' }), { code: 'WORK_BOARD_TODO_CLOSED' });
  assert.throws(() => f.board.markObsolete(late.id, { reason: 'x', by: session, name: 'Agent' }), { code: 'WORK_BOARD_TODO_CLOSED' });
  assert.equal(f.board.restoreObsolete(late.id).closed?.reason, 'The supplier was chosen.', 'an agent restore leaves his close');
  const restored = write({ action: 'restore', id: late.id, expectedRevision: closed.revision });
  assert.equal(restored.closed, undefined);
  assert.deepEqual([restored.title, restored.due, restored.state], [late.title, late.due, 'todo']);
  assert.equal(f.snapshot().counts.late, 1, 'late again');
  // No reason is fine.
  assert.equal(write({ action: 'close', id: keep.id, expectedRevision: keep.revision }).closed!.reason, null);

  // Delete: hidden from every list, closed ones included; Undo is Restore.
  const deleted = write({ action: 'delete', id: late.id, expectedRevision: restored.revision });
  assert.equal(f.board.list().some(row => row.id === late.id), false);
  assert.equal(f.board.closedRows().some(row => row.id === late.id), false);
  assert.equal(f.snapshot().closed!.some(row => row.id === late.id), false);
  assert.throws(() => write({ action: 'update', id: late.id, expectedRevision: deleted.revision, title: 'x' }), { code: 'WORK_BOARD_NOT_FOUND' });
  const back = write({ action: 'restore', id: late.id, expectedRevision: deleted.revision });
  assert.equal(back.deleted, undefined);
  assert.ok(f.board.list().some(row => row.id === late.id));
});
