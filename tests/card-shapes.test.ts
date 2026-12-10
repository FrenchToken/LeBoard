import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { QuestionSchema } from '../server/attention';
import { DECISION_OPTIONS } from '../server/decision-card';
import { decisionFixture } from '../scripts/e2e/inbox-card-fixture';
import { boardTools } from '../scripts/board-tools.mjs';
import { ticketTool } from '../scripts/ticket-question.mjs';
import { CARD_STANDARD } from '../scripts/screen-rule.mjs';
import { markedOptions, sceneInPane, sceneRealSize, studyChosenInView, studyClick } from '../scripts/card-check/decide';

// #595: four card shapes the Board draws, one option-count rule for the study, and a bench that sees a study's click.

/** The decision fixture with `n` options, every lens and the agent's view covering each one. */
function study(n: number) {
  const doc = structuredClone(decisionFixture);
  const base = doc.options![0];
  doc.options = Array.from({ length: n }, (_, i) => ({ ...base, id: `o${i}`, label: i === n - 1 ? 'Keep today' : `Option ${i}` }));
  const ids = doc.options.map(o => o.id);
  for (const lens of doc.decision!.lenses) {
    const cell = lens.cells[0];
    lens.cells = ids.map(optionId => ({ ...structuredClone(cell), optionId }));
  }
  doc.decision!.agentView = { pick: ids[0], reason: 'Synthetic.', options: ids.map(optionId => ({ optionId, text: 'Synthetic.' })) };
  return doc;
}

test('#595 one rule: a study has 2 to 4 options in all, « Keep today » included', () => {
  assert.deepEqual([DECISION_OPTIONS.min, DECISION_OPTIONS.max], [2, 4]);
  for (const n of [2, 3, 4]) assert.ok(QuestionSchema.safeParse(study(n)).success, `${n} options are accepted`);
  const five = QuestionSchema.safeParse(study(5));
  assert.equal(five.success, false, '5 options are refused');
  assert.ok(JSON.stringify(five.error!.issues).includes('2 to 4 options in all, « Keep today » included'), 'the refusal states the rule');
  assert.ok(JSON.stringify(five.error!.issues).includes('at 1291 px'), 'and says why: what fits side by side');
  // The same rule, word for word, in the tool text and in docs/agent-pages.md.
  assert.match(CARD_STANDARD, /2 to 4 columns side by side, « Keep today » included/);
  const docs = readFileSync(new URL('../docs/agent-pages.md', import.meta.url), 'utf8');
  assert.match(docs, /It has 2 to 4 `options` in all,\n« Keep today » included/);
  assert.match(ticketTool.inputSchema.properties.decision.description, /2 to 4 options in all, « Keep today » included/);
});

test('#595 the ask tool text: four shapes with one example each, under 300 words, no form check code (#597)', () => {
  const human = boardTools({ managed: true }).find(tool => tool.name === 'board_ask_human')!.description as string;
  const words = human.trim().split(/\s+/).length;
  assert.ok(words < 300, `board_ask_human has ${words} words`);
  for (const shape of ['Fact:', 'Read to decide:', 'Screen:', 'Study, values to compare:']) assert.ok(human.includes(shape), `names the shape ${shape}`);
  const examples = [...CARD_STANDARD.matchAll(/: (\{.*?\})\. (?=[A-Z])/g)].map(m => m[1]);
  assert.equal(examples.length, 4, 'one tiny JSON example per shape');
  assert.match(human, /A project framing, a state of the art or a "why this project" is not a card: write it as a native document \(board_document, audit\), then ask one short verdict card\./);
  // #597: the form checks are gone; the tool texts name none of them.
  const removed = ['QUESTION_SUBJECT_MISSING', 'QUESTION_UI_WORDS_ONLY', 'QUESTION_SYSTEM_WORDS_ONLY', 'QUESTION_NOT_LIVE', 'QUESTION_PICTURE_FIDELITY', 'QUESTION_FACT_NO_CONSEQUENCE',
    'QUESTION_CONTEXT_PER_PART', 'QUESTION_OPTION_NOT_DRAWN', 'QUESTION_CONTEXT_WORDS_ONLY', 'QUESTION_CONCEPT_UNKNOWN', 'CARD_TOO_LONG'];
  for (const text of [human, ticketTool.description]) for (const code of removed) assert.ok(!text.includes(code), `the tool text still names ${code}`);
  assert.ok(ticketTool.description.startsWith(CARD_STANDARD), 'board_ask_ticket opens with the same four shapes');
});

test('#595 card:check sees the click on a study the Board draws (aria-pressed), as on OptionsCompare (is-checked)', () => {
  const labels = ['Open cards first', 'Pages of 50', 'Keep today'];
  const decision = [
    { text: 'Open cards first Loads the 14 open cards.', isChecked: false, pressed: 'false' },
    { text: 'Pages of 50 Loads the 50 newest cards.', isChecked: false, pressed: 'true' },
    { text: 'Keep today All 304 cards.', isChecked: false, pressed: 'false' },
  ];
  assert.deepEqual(markedOptions(decision, labels), ['Pages of 50']);
  assert.equal(studyClick('card=cursor', markedOptions(decision, labels), 'Pages of 50', ['a'], ['a']).level, 'pass');
  const compare = decision.map((item, i) => ({ ...item, pressed: null, isChecked: i === 2 }));
  assert.deepEqual(markedOptions(compare, labels), ['Keep today']);
  assert.deepEqual(markedOptions(decision.map(item => ({ ...item, pressed: 'false' })), labels), [], 'nothing marked before a click');
});

test('#595 card:check: the chosen column stays in view at the last row; a screen scene sits in the pane at real size', () => {
  assert.equal(studyChosenInView('card=a', { inView: true, covered: false, rows: 5, marked: 5 }).level, 'pass');
  assert.match(studyChosenInView('card=a', { inView: false, covered: false, rows: 5, marked: 5 }).detail, /leaves the window/);
  assert.equal(studyChosenInView('card=a', { inView: true, covered: false, rows: 5, marked: 4 }).level, 'fail');
  const pane = { top: 220, bottom: 1070 };
  assert.equal(sceneInPane('card', { inPane: true, top: 280 }, pane).level, 'pass');
  assert.match(sceneInPane('card', { inPane: false, top: 280 }, null).detail, /under the options, not in the right pane/);
  assert.match(sceneInPane('card', null, pane).detail, /no scene/);
  assert.equal(sceneRealSize('card', { scaled: [], documentWidth: 581, frameWidth: 581 }).level, 'pass');
  // 02-fe-send-button on 25/11: a 720 px SVG screen drawn in a 581 px pane is a thumbnail.
  const thumb = sceneRealSize('card', { scaled: [{ tag: 'img', natural: 720, drawn: 581 }], documentWidth: 581, frameWidth: 581 });
  assert.equal(thumb.level, 'fail'); assert.match(thumb.detail, /<img> 720 px wide drawn at 581 px \(81%\)/);
  assert.match(sceneRealSize('card', { scaled: [], documentWidth: 900, frameWidth: 581 }).detail, /its right part is cut/);
});
