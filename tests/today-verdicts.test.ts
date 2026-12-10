import test from 'node:test';
import assert from 'node:assert/strict';
import { BoardStore } from '../server/store';
import { TodayVerdicts } from '../server/today-verdicts';
import { personalAgentPrompt } from '../server/personal-agent-native';

test('his word on the plan: a disagreement tells the Coach once, an agreement asks nothing, a changed mind tells it again', () => {
  const store = new BoardStore(':memory:'); const told: { key: string; payload: Record<string, unknown> }[] = []; let woken = 0;
  try {
    const verdicts = new TodayVerdicts(store.db, event => told.push(event), () => woken++, () => '2026-11-02T09:00:00.000Z');
    const item = { day: '2026-11-02', itemId: 'plan-1', title: 'Send the intro messages' };
    verdicts.set({ ...item, verdict: 'agree' });
    assert.equal(told.length, 0);
    assert.equal(verdicts.list('2026-11-02')[0].verdict, 'agree');
    verdicts.set({ ...item, verdict: 'disagree', note: 'Not today' });
    assert.deepEqual(told[0].payload, { kind: 'plan-verdict', day: item.day, itemId: item.itemId, title: item.title, verdict: 'disagree', note: 'Not today' });
    assert.equal(verdicts.list('2026-11-02').length, 1, 'one verdict per item');
    verdicts.set({ ...item, verdict: 'agree' });
    assert.equal(told.length, 2, 'he changed his mind');
    verdicts.set({ ...item, verdict: 'disagree', note: 'Not today' });
    assert.equal(told.length, 3, 'the same disagreement again, after the Coach handled the first: it hears it again');
    assert.equal(new Set(told.map(event => event.key)).size, 3, 'each change is its own event');
    verdicts.set({ ...item, verdict: 'disagree', note: 'Not today' });
    assert.equal(told.length, 3, 'a second click changes nothing');
    assert.equal(woken, 3);
    assert.equal(verdicts.list('2026-11-03').length, 0);
    assert.throws(() => verdicts.set({ ...item, day: 'tomorrow', verdict: 'agree' }));
  } finally { store.close(); }
});

test('if the Coach cannot be told, nothing is saved, so the page never claims it was', () => {
  const store = new BoardStore(':memory:');
  try {
    const verdicts = new TodayVerdicts(store.db, () => { throw new Error('queue down'); });
    assert.throws(() => verdicts.set({ day: '2026-11-02', itemId: 'plan-1', title: 'A', verdict: 'disagree' }), /queue down/);
    assert.equal(verdicts.list('2026-11-02').length, 0);
  } finally { store.close(); }
});

test('the verdict and the Coach event are one transaction: a failed save leaves no event, and a retry makes one', () => {
  const store = new BoardStore(':memory:');
  try {
    store.db.exec('CREATE TABLE sent(key TEXT)');
    let woken = 0;
    const verdicts = new TodayVerdicts(store.db, event => { store.db.prepare('INSERT INTO sent VALUES(?)').run(event.key); }, () => woken++);
    const item = { day: '2026-11-02', itemId: 'plan-1', title: 'A', verdict: 'disagree' as const };
    store.db.exec("CREATE TRIGGER refuse BEFORE INSERT ON today_verdicts BEGIN SELECT RAISE(ABORT,'disk full'); END");
    assert.throws(() => verdicts.set(item), /disk full/);
    assert.equal((store.db.prepare('SELECT count(*) n FROM sent').get() as { n: number }).n, 0);
    assert.equal(woken, 0);
    store.db.exec('DROP TRIGGER refuse');
    verdicts.set(item);
    assert.equal((store.db.prepare('SELECT count(*) n FROM sent').get() as { n: number }).n, 1);
    assert.equal(verdicts.list(item.day).length, 1);
    assert.equal(woken, 1);
  } finally { store.close(); }
});

test('a woken Coach knows a verdict holds his word, and has no question to fetch', () => {
  const prompt = personalAgentPrompt({ role: 'coach', events: [{ id: 'e1', type: 'decision-answer', source: 'today-plan', payload: { kind: 'plan-verdict', verdict: 'disagree', note: 'Not today' } }] } as never);
  assert.match(prompt, /kind plan-verdict/);
  assert.match(prompt, /Not today/);
});
