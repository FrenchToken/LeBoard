import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AttentionStore } from '../server/attention';
import { BoardStore } from '../server/store';
import type { QuestionDocument, QuestionPart } from '../shared/attention';
import { PART_STATES, centreScroll, deckAnswered, deckSendPlan, deckStates, partState, deckBehind, deckKey, deckMove, deckNext, deckReady, deckStart, partComplete, readDeckActive, receiptOf, saveDeckActive } from '../src/lib/questionDeck';
import { en } from '../src/i18n/en';
import { fr } from '../src/i18n/fr';

const parts: QuestionPart[] = ['edges', 'density', 'sidebar', 'today', 'lists', 'cards', 'motion', 'footer'].map(id => ({
  id, title: id, ask: `Which ${id}?`, step: id, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
}));

test('a part is answered by a choice, a written answer or a skip; Send waits for all of them', () => {
  assert.equal(partComplete(undefined), false);
  assert.equal(partComplete({}), false);
  assert.equal(partComplete({ text: '   ' }), false);
  assert.equal(partComplete({ choice: 'a' }), true);
  assert.equal(partComplete({ text: 'Keep it.' }), true);
  assert.equal(partComplete({ skip: true }), true);
  const draft: Record<string, { choice?: string; skip?: boolean }> = Object.fromEntries(parts.slice(0, 7).map(part => [part.id, { choice: 'a' }]));
  assert.equal(deckAnswered(parts, draft), 7);
  assert.equal(deckReady(parts, draft), false, 'one part left');
  draft.footer = { skip: true };
  assert.equal(deckReady(parts, draft), true, 'a skipped part counts');
  assert.equal(deckReady([], {}), false);
});

test('the deck opens where he left it, else on the first unanswered part', () => {
  assert.equal(deckStart(parts, {}, null), 0);
  assert.equal(deckStart(parts, { edges: { choice: 'a' }, density: { skip: true } }, null), 2);
  assert.equal(deckStart(parts, { edges: { choice: 'a' } }, 'motion'), 6, 'the stored part wins');
  assert.equal(deckStart(parts, {}, 'a-part-that-was-removed'), 0);
  const all = Object.fromEntries(parts.map(part => [part.id, { choice: 'a' }]));
  assert.equal(deckStart(parts, all, null), 0, 'all answered: the first part');
});

test('Next sends the card to the back and brings the next unanswered part; arrows move one place round the deck', () => {
  assert.equal(deckNext(parts, {}, 0), 1);
  assert.equal(deckNext(parts, { density: { choice: 'a' }, sidebar: { choice: 'b' } }, 0), 3, 'answered parts are passed');
  assert.equal(deckNext(parts, {}, 7), 0, 'from the last part, round to the first');
  const allButTwo = Object.fromEntries(parts.filter(part => part.id !== 'density').map(part => [part.id, { choice: 'a' }]));
  assert.equal(deckNext(parts, allButTwo, 5), 1, 'round the deck to the one left');
  const all = Object.fromEntries(parts.map(part => [part.id, { choice: 'a' }]));
  assert.equal(deckNext(parts, all, 4), 5, 'all answered: the following part');
  assert.equal(deckMove(8, 0, -1), 7);
  assert.equal(deckMove(8, 7, 1), 0);
  assert.equal(deckMove(8, 3, 1), 4);
  assert.equal(deckMove(0, 0, 1), 0);
});

test('at most three edges show behind the active card, nearest first', () => {
  assert.deepEqual(deckBehind(8, 0), [1, 2, 3]);
  assert.deepEqual(deckBehind(8, 6), [7, 0, 1]);
  assert.deepEqual(deckBehind(2, 1), [0]);
  assert.deepEqual(deckBehind(1, 0), []);
});

test('keys: arrows and J K move, Enter is Next except on an option not chosen yet or another button, typing is never a command', () => {
  const plain = { typing: false, option: null, button: false } as const;
  assert.equal(deckKey({ key: 'ArrowRight' }, plain), 'next');
  assert.equal(deckKey({ key: 'j' }, plain), 'next');
  assert.equal(deckKey({ key: 'J' }, plain), 'next');
  assert.equal(deckKey({ key: 'ArrowLeft' }, plain), 'previous');
  assert.equal(deckKey({ key: 'k' }, plain), 'previous');
  assert.equal(deckKey({ key: 'Enter' }, plain), 'advance');
  assert.equal(deckKey({ key: 'Enter' }, { typing: false, option: 'checked', button: true }), 'advance', 'Enter never clears the chosen option');
  assert.equal(deckKey({ key: 'Enter' }, { typing: false, option: 'unchecked', button: true }), null, 'the option button chooses itself');
  assert.equal(deckKey({ key: 'Enter' }, { typing: false, option: null, button: true }), null, 'Send, Skip and Back keep their own Enter');
  assert.equal(deckKey({ key: 'ArrowRight' }, { typing: false, option: null, button: true }), 'next');
  assert.equal(deckKey({ key: 'j' }, { typing: true, option: null, button: false }), null);
  assert.equal(deckKey({ key: 'Enter' }, { typing: true, option: null, button: false }), null);
  assert.equal(deckKey({ key: 'Enter', metaKey: true }, plain), null, '⌘↵ stays Send');
  assert.equal(deckKey({ key: 'Enter', shiftKey: true }, plain), null);
  assert.equal(deckKey({ key: 'ArrowRight', altKey: true }, plain), null);
  assert.equal(deckKey({ key: 'x' }, plain), null);
});

test('the active part is kept per card revision in this browser only, and a broken storage is harmless', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const card = { id: 'input:synthetic-deck', revision: 2 };
  assert.equal(readDeckActive(card, storage), null);
  saveDeckActive(card, 'motion', storage);
  assert.equal(readDeckActive(card, storage), 'motion');
  assert.equal(readDeckActive({ ...card, revision: 3 }, storage), null, 'a revised card starts again');
  const broken = { getItem: () => { throw Error('blocked'); }, setItem: () => { throw Error('blocked'); } };
  assert.equal(readDeckActive(card, broken), null);
  assert.doesNotThrow(() => saveDeckActive(card, 'motion', broken));
  assert.equal(readDeckActive(card, null), null);
});

test('the step goes to the middle of the free screen; a tall step starts at its top; a sheet shrinks the free screen', () => {
  // Frame top at 50 in the viewport, scrolled 0; a 240 px step at 4000 in the page; 900 px screen.
  assert.equal(centreScroll({ top: 4000, height: 240 }, 50, { top: 0, bottom: 900 }, 0), 4000 + 50 - 330);
  // Already scrolled: the result is an absolute scroll position, not a delta.
  assert.equal(centreScroll({ top: 4000, height: 240 }, 50 - 3000, { top: 0, bottom: 900 }, 3000), 3720);
  assert.equal(centreScroll({ top: 4000, height: 1200 }, 50, { top: 0, bottom: 900 }, 0), 4000 + 50 - 16);
  assert.equal(centreScroll({ top: 40, height: 100 }, 50, { top: 0, bottom: 900 }, 0), 0, 'never above the top');
  // Above a 470 px sheet on an 844 px phone: the free screen is 374 px tall.
  const target = centreScroll({ top: 2000, height: 240 }, 48, { top: 48, bottom: 374 }, 0);
  const stepTop = 48 + 2000 - target;
  assert.ok(stepTop >= 48 && stepTop + 240 <= 374, `${stepTop}`);
});

function answered() {
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  const caller = { sessionId: 'claude:synthetic-deck', parent: 'synthetic', toolUseId: 'toolu_synthetic_deck', attribution: 'confirmed-transcript' as const };
  const document: QuestionDocument = { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic deck', ask: 'Choose both.',
    comesFrom: 'A synthetic page.', standsNow: 'Two settings.', accepts: { text: true }, parts: parts.slice(0, 2),
    context: [{ type: 'text', md: '[Open the page](http://127.0.0.1:47831/artifacts/synthetic-deck-page)' }] };
  const q = store.ask(caller, { requestId: randomUUID(), document });
  const requestId = randomUUID();
  const saved = store.answer(q.id, { requestId, revision: q.revision, contentHash: q.contentHash, route: 'tool-response', parts: [{ id: 'edges', choice: 'a' }, { id: 'density', skip: true }] });
  return { db, store, caller, q, saved, requestId };
}

test('the receipt: not read yet, then received with its time, then what the agent did with its note', () => {
  const { db, store, caller, q, saved, requestId } = answered();
  try {
    assert.equal(receiptOf(null), null);
    assert.deepEqual(receiptOf(saved.answer), { state: 'not-read', receivedAt: null, settledAt: null, note: null });
    store.mailbox(caller as never);
    const read = store.get(q.id);
    const receipt = receiptOf(read.answer)!;
    assert.equal(receipt.state, 'read');
    assert.equal(receipt.receivedAt, read.answer!.collected!.at);
    assert.equal(receipt.note, null);
    const settled = store.settleAnswer(q.id, caller as never, { receiptId: requestId, state: 'applied', note: '  Square edges are in the next build.  ' });
    assert.deepEqual(receiptOf(settled.answer), { state: 'applied', receivedAt: read.answer!.collected!.at, settledAt: settled.answer!.outcome!.at, note: 'Square edges are in the next build.' });
    const empty = { ...settled.answer!, outcome: { state: 'needs-clarification' as const, at: settled.answer!.outcome!.at, note: '   ' } };
    assert.deepEqual(receiptOf(empty)?.note, null);
    assert.equal(receiptOf(empty)?.state, 'needs-clarification');
  } finally { db.close(); }
});

test('the receipt and deck words exist in both languages and say what the card shows', () => {
  for (const messages of [en, fr]) {
    const r = messages.attention.cardReceipt;
    assert.ok(r.receivedBy('Board manager', '15:13').includes('Board manager · 15:13'));
    assert.ok(r.applied('Applied note.').endsWith('Applied note.'));
    assert.ok(r.notNeeded(null) && r.clarify(null) && r.read && r.notRead);
    assert.equal(messages.attention.parts.position(3, 8, 'Inbox'), messages === en ? 'Part 3 of 8 · Inbox' : 'Partie 3 sur 8 · Inbox');
    assert.equal(messages.attention.parts.short(3, 5, 'Inbox'), '3/5 · Inbox');
    for (const state of PART_STATES) assert.ok(messages.attention.parts.state[state] && messages.attention.parts.stateHint[state]);
  }
  assert.equal(en.attention.cardReceipt.receivedBy('Board manager', '15:13'), 'Received by Board manager · 15:13');
  assert.equal(en.attention.cardReceipt.applied('Square edges.'), 'Applied: Square edges.');
  assert.equal(en.attention.cardReceipt.applied(null), 'Applied');
  assert.equal(en.attention.inbox.status.settled.applied, 'Applied');
  assert.equal(en.attention.inbox.status.collected, 'Read, not acted on yet');
});

test('each part is To answer, Draft, Skipped or Sent; a saved choice stays a Draft until Send', () => {
  assert.equal(partState(undefined), 'to-answer');
  assert.equal(partState({}), 'to-answer');
  assert.equal(partState({ text: '  ' }), 'to-answer', 'blank text is not an answer');
  assert.equal(partState({ choice: 'a' }), 'draft');
  assert.equal(partState({ text: 'Keep it.' }), 'draft');
  assert.equal(partState({ choice: 'a', skip: false }), 'draft');
  assert.equal(partState({ skip: true }), 'skipped');
  assert.equal(partState({ choice: 'a' }, { skipped: false }), 'sent', 'the answer wins over a leftover draft');
  assert.equal(partState(undefined, { skipped: true }), 'skipped');
  const five = parts.slice(0, 5);
  const draft = { edges: { choice: 'a' }, sidebar: { text: 'Names' }, today: { skip: true } };
  assert.deepEqual(deckStates(five, draft), ['draft', 'to-answer', 'draft', 'skipped', 'to-answer']);
  const answers = [{ id: 'edges', choice: 'a', label: 'A', text: '', skipped: false }, { id: 'density', choice: null, label: null, text: '', skipped: true }];
  assert.deepEqual(deckStates(five.slice(0, 3), {}, answers), ['sent', 'skipped', 'skipped'], 'a part missing from the answer counts as skipped');
});

test('the deck sends its drafts and skips every other part, and says so on Send', () => {
  const five = parts.slice(0, 5);
  const plan = deckSendPlan(five, { edges: { choice: 'a' }, sidebar: { choice: 'b' }, today: { skip: true }, lists: { text: '   ' } });
  assert.equal(plan.drafts, 2);
  assert.equal(plan.skips, 3);
  assert.equal(plan.ready, true);
  assert.deepEqual(plan.parts, [{ id: 'edges', choice: 'a' }, { id: 'density', skip: true }, { id: 'sidebar', choice: 'b' }, { id: 'today', skip: true }, { id: 'lists', skip: true }]);
  assert.equal(en.attention.parts.sendDeck(plan.drafts, plan.skips), 'Send 2 drafts · skip 3');
  assert.equal(en.attention.parts.sendDeck(5, 0), 'Send 5 drafts');
  assert.equal(en.attention.parts.sendDeck(1, 4), 'Send 1 draft · skip 4');
  assert.equal(en.attention.parts.chosen(2, 5), '2 of 5 chosen · not sent');
  assert.equal(deckSendPlan(five, {}).ready, false, 'nothing chosen: nothing to send');
  const allSkipped = deckSendPlan(five, Object.fromEntries(five.map(part => [part.id, { skip: true }])));
  assert.equal(allSkipped.ready, true, 'every part skipped on purpose can go');
  assert.equal(allSkipped.drafts, 0);
  assert.equal(deckSendPlan([], {}).ready, false);
});

test('#398 arrival: the region is centred, its heading shows, and the view never starts mid-line', async () => {
  const { arrivalScroll, centreScroll } = await import('../src/lib/questionDeck');
  const free = { top: 0, bottom: 500 };
  // No heading, no lines: the same as centreScroll.
  assert.equal(arrivalScroll({ top: 2000, height: 200 }, 1, 0, free, 0), centreScroll({ top: 2000, height: 200 }, 0, free, 0));
  // A heading 200 px above a 200 px region: centred (view from 1850), the heading would sit above the view; the view
  // starts 16 px above it, and the region stays whole.
  assert.equal(arrivalScroll({ top: 2000, height: 200, intro: 1800 }, 1, 0, free, 0), 1800 - 16);
  // A region taller than the pane starts under its heading, not at the region's own top.
  assert.equal(arrivalScroll({ top: 2000, height: 900, intro: 1930 }, 1, 0, free, 0), 1930 - 16);
  // A heading already in view: nothing moves (the region stays centred).
  assert.equal(arrivalScroll({ top: 2000, height: 200, intro: 1990 }, 1, 0, free, 0), centreScroll({ top: 2000, height: 200 }, 0, free, 0));
  // The view top falls inside a text line (1840–1867): it moves up to the line's top, the region still whole.
  const centred = centreScroll({ top: 2000, height: 200 }, 0, free, 0); // 1850
  assert.equal(arrivalScroll({ top: 2000, height: 200, lines: [[1840, 1867]] }, 1, 0, free, 0), 1840);
  // Third Sol pass: lines close together (a 15 px summary). The view starts on a line's top, never inside the one above.
  const tight: [number, number][] = [[1931, 1949], [1950, 1968], [1969, 1987]];
  const y = arrivalScroll({ top: 2000, height: 900, intro: null, lines: tight }, 1, 0, free, 0);
  assert.ok(!tight.some(([t, b]) => t < y - 0.5 && b > y + 0.5), `no line crosses the view's top (${y})`);
  assert.equal(y, 1969, 'the top of the line that was cut');
  assert.ok(centred > 1840 && centred < 1867);
});

test('#398 sixth pass: the block before a part never shows a slice in the clearance above it', async () => {
  const { arrivalScroll } = await import('../src/lib/questionDeck');
  const free = { top: 0, bottom: 500 };
  // A tall region at 2000, its heading inside it; the block before it ends at 1990 (within the 16 px clearance).
  assert.equal(arrivalScroll({ top: 2000, height: 900, prev: 1990 }, 1, 0, free, 0), 1990);
  // A block that ends well above the clearance changes nothing.
  assert.equal(arrivalScroll({ top: 2000, height: 900, prev: 1900 }, 1, 0, free, 0), 2000 - 16);
});
