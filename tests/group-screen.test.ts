import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDecisions, lastRoomSeq, mergeRoomMessages, parseDecisions, roomConclusionTargets, roomMemberState, roomMentionsIn, roomRowSummary,
} from '../src/lib/rooms';

const member = (patch: Partial<Parameters<typeof roomMemberState>[0]> = {}) => ({
  joinState: 'ready' as const, joinError: null, turn: 'idle' as const, turnError: null, conclusion: null, ...patch,
});

test('a poll page merges by seq: new messages append, a repeated seq is replaced, order follows seq', () => {
  const shown = [{ seq: 1, t: 'a' }, { seq: 2, t: 'b' }];
  assert.deepEqual(mergeRoomMessages(shown, [{ seq: 3, t: 'c' }, { seq: 2, t: 'b2' }]).map(m => `${m.seq}${m.t}`), ['1a', '2b2', '3c']);
  assert.equal(mergeRoomMessages(shown, []), shown);
  assert.equal(lastRoomSeq([]), 0);
  assert.equal(lastRoomSeq([{ seq: 4 }, { seq: 9 }, { seq: 7 }]), 9);
});

test('mentions: @all and @everyone and member handles count; an e-mail or an unknown handle does not', () => {
  assert.deepEqual(roomMentionsIn('@sol what is the weak point of option 2?', ['sol', 'claude']), ['sol']);
  assert.deepEqual(roomMentionsIn('@all final check', ['sol']), ['all']);
  assert.deepEqual(roomMentionsIn('ping @Everyone', []), ['everyone']);
  assert.deepEqual(roomMentionsIn('Note for later: the review step needs an owner.', ['sol']), []);
  assert.deepEqual(roomMentionsIn('mail ops@sol.example and @nobody', ['sol']), []);
});

test('decisions are one plain list: dashes are display only, empty lines drop', () => {
  assert.deepEqual(parseDecisions('– Ship option 1 on Monday\n\n- Review starts two weeks earlier\n  Plain line  '), ['Ship option 1 on Monday', 'Review starts two weeks earlier', 'Plain line']);
  assert.equal(formatDecisions(['Ship option 1 on Monday', 'Review starts two weeks earlier']), '– Ship option 1 on Monday\n– Review starts two weeks earlier');
  assert.deepEqual(parseDecisions(formatDecisions(['A - B'])), ['A - B']);
});

test('member chip: join state first, then the turn; after close the conclusion state', () => {
  assert.equal(roomMemberState(member({ joinState: 'preparing' }), false).label, 'Off');
  const failed = roomMemberState(member({ joinState: 'failed', joinError: 'ROOM_FORK_UNAVAILABLE' }), false);
  assert.equal(failed.label, 'Failed'); assert.match(failed.detail!, /ROOM_FORK_UNAVAILABLE/);
  assert.equal(roomMemberState(member({ turn: 'thinking' }), false).label, 'Working');
  assert.equal(roomMemberState(member({ turn: 'needs-input' }), false).label, 'Waiting for you');
  assert.match(roomMemberState(member({ turn: 'failed', turnError: 'the provider did not answer' }), false).detail!, /did not answer/);
  assert.equal(roomMemberState(member(), false).label, 'Ready');
  assert.equal(roomMemberState(member({ conclusion: 'sent' }), true).label, 'Finished');
  assert.equal(roomMemberState(member({ conclusion: 'not-delivered' }), true).label, 'Failed');
  assert.equal(roomMemberState(member({ conclusion: 'pending' }), true).label, 'Finished');
});

test('group row: what moves now, else how many agents; closed says so', () => {
  const m = (joinState: string, turn: string) => ({ joinState, turn });
  assert.equal(roomRowSummary({ status: 'open', members: [m('ready', 'thinking'), m('ready', 'thinking')] }), 'Group · 2 working');
  assert.equal(roomRowSummary({ status: 'open', members: [m('ready', 'failed'), m('ready', 'needs-input')] }), 'Group · 1 failed, 1 waiting for you');
  assert.equal(roomRowSummary({ status: 'open', members: [m('preparing', 'idle'), m('ready', 'idle')] }), 'Group · 1 preparing');
  assert.equal(roomRowSummary({ status: 'open', members: [m('ready', 'idle')] }), 'Group · 1 agent');
  assert.equal(roomRowSummary({ status: 'closed', members: [] }), 'Group · closed');
});

test('close goes once to each main session of the ready members', () => {
  const targets = roomConclusionTargets([
    { sessionId: 'f1', joinState: 'ready', mainSessionId: 'claude:a' },
    { sessionId: 'f2', joinState: 'ready', mainSessionId: 'claude:a' },
    { sessionId: 'f3', joinState: 'failed', mainSessionId: 'codex:b' },
    { sessionId: 'f4', joinState: 'ready', mainSessionId: 'codex:c' },
    { sessionId: 'f5', joinState: 'ready', mainSessionId: null },
  ]);
  assert.deepEqual(targets.map(t => t.sessionId), ['f1', 'f4']);
});
