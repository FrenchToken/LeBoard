import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { QuestionSchema } from '../server/attention';
import { blocksOf, isPicture, pictureNoPart, pictureTitle, PICTURE_NO_PART } from '../shared/card-picture';
import type { QuestionContentBlock } from '../shared/decision-card';

// #367: synthetic cards only; no real data dir, no native session.
const bars = (part?: string): QuestionContentBlock => ({ type: 'bars', metric: 'Space on the sample disk', unit: 'GB', max: 100,
  rows: [{ label: 'Free', value: 20 }], evidence: { command: 'df -h /', date: '2026-11-17' }, ...(part ? { part } : {}) });
const text = (part?: string): QuestionContentBlock => ({ type: 'text', text: 'One sentence of context.', ...(part ? { part } : {}) });
const parts = [{ id: 'order', ask: 'Which sample runs first?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
  { id: 'space', ask: 'What can the sample cleaner remove?', options: [{ id: 'caches', label: 'Caches' }, { id: 'none', label: 'Nothing' }] }];
const card = (extra: Record<string, unknown>) => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Two sample questions',
  ask: 'Two sample questions.', comesFrom: 'Goal: a synthetic plan.', standsNow: 'Part: two open questions.', accepts: { text: true }, parts, ...extra });

test('a picture is every block but text, and the pane title is the figure\'s own', () => {
  assert.equal(isPicture(text()), false);
  assert.equal(isPicture(bars()), true);
  assert.equal(isPicture({ type: 'table', columns: ['a'], rows: [['1']] }), true);
  assert.equal(pictureTitle([bars()]), 'Space on the sample disk');
  assert.equal(pictureTitle([{ type: 'html', html: '<b>x</b>', caption: 'Sample screen' }]), 'Sample screen');
  assert.equal(pictureTitle([{ type: 'diagram', nodes: [{ id: 'a', label: 'A' }], edges: [] }]), null, 'no title of its own: the pane says « Aperçu »');
  assert.equal(pictureTitle([text()]), null);
});

test('each part shows only its own blocks; an unbound block on a card with parts stays on the first part', () => {
  assert.deepEqual(blocksOf([bars(), text()], undefined, null), [bars(), text()], 'a card without parts shows all its blocks');
  assert.deepEqual(blocksOf([bars('space')], parts, 'space'), [bars('space')]);
  assert.deepEqual(blocksOf([bars('space')], parts, 'order'), [], 'a picture never stays on screen for a part it does not belong to');
  assert.deepEqual(blocksOf([bars()], parts, 'order'), [bars()], 'a card stored before #367: its loose figure belongs to the first part');
  assert.deepEqual(blocksOf([bars()], parts, 'space'), [], 'and only to the first part');
  assert.deepEqual(blocksOf(undefined, parts, 'space'), []);
});

test('the schema accepts a part on a content block and refuses a part that does not exist', () => {
  assert.ok(QuestionSchema.safeParse(card({ content: [bars('space'), text('order')] })).success);
  const unknown = QuestionSchema.safeParse(card({ content: [bars('disk')] }));
  assert.equal(unknown.success, false); assert.match(JSON.stringify(unknown.error?.issues), /Content block part \\"disk\\" is not a part of this card/);
  const single = QuestionSchema.safeParse({ ...card({ content: [bars('space')] }), parts: undefined, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
  assert.equal(single.success, false); assert.match(JSON.stringify(single.error?.issues), /this card has no parts/);
  assert.ok(QuestionSchema.safeParse(card({ content: [bars()] })).success, 'a stored card without parts on its blocks still parses');
});

test('#597: pictureNoPart refuses only a block that names a part the card does not have', () => {
  assert.equal(pictureNoPart(card({ content: [bars('space')] }) as never), null);
  assert.equal(pictureNoPart({ content: [bars('disk')] } as never), null, 'a card without parts shows every block');
  assert.equal(pictureNoPart(card({ content: [bars()] }) as never), null, 'a block with no part shows with the first part');
  assert.equal(pictureNoPart(card({}) as never), null);
  const broken = pictureNoPart(card({ content: [bars(), bars('space'), text('disk')] }) as never)!;
  assert.match(broken, new RegExp(`^${PICTURE_NO_PART}: content\\[2\\] \\(text, part "disk"\\) names a part this card does not have`));
  assert.doesNotMatch(broken, /content\[[01]\]/);
  assert.match(broken, /Fix: name one of the card's parts \(order, space\), or drop part\./);
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'card-picture-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  const app = createApi(service);
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'X-Master-Board-Input-Version': '2' };
  const identity = { provider: 'claude', parentSessionId: randomUUID(), toolUseId: 'synthetic-call' };
  return { service,
    ask: (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/input-api/ask', { method: 'POST', headers, body: JSON.stringify({ identity, input: { requestId: randomUUID(), ...input } }) }),
    revise: (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/input-api/revise', { method: 'POST', headers, body: JSON.stringify({ identity, input }) }),
    close: () => { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

test('#597: the ask route refuses a block bound to an unknown part, and lets loose and bound ones through', async () => {
  const f = fixture();
  try {
    const expect = async (response: Response, code: string | null) => {
      const body = await response.text();
      if (code) { assert.equal(response.status, 400, body); assert.equal(JSON.parse(body).code, code); assert.match(JSON.parse(body).error, /names a part this card does not have/); }
      // Past every post check, the synthetic caller is refused later (UNCONFIRMED_CALLER, 403), never with a 400.
      else { assert.notEqual(response.status, 400, body); assert.doesNotMatch(body, new RegExp(PICTURE_NO_PART), body); }
    };
    await expect(await f.ask({ document: card({ content: [bars('disk')] }) }), PICTURE_NO_PART);
    await expect(await f.ask({ document: card({ content: [bars()] }) }), null);
    await expect(await f.ask({ document: card({ content: [bars('space')] }) }), null);
    await expect(await f.ask({ document: card({}) }), null);
    const asker = { sessionId: 'claude:synthetic-old-card', attribution: 'confirmed-transcript' } as any;
    const bound = f.service.attention.ask(asker, { requestId: randomUUID(), document: card({ content: [bars('space')] }) as never });
    await expect(await f.revise({ questionId: bound.id, revision: 1, document: card({ content: [bars()] }) }), null);
    await expect(await f.revise({ questionId: bound.id, revision: 1, document: card({ content: [bars('disk')] }) }), PICTURE_NO_PART);
  } finally { f.close(); }
});
