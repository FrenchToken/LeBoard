import test from 'node:test';
import assert from 'node:assert/strict';
import { LibraryTreeSchema } from '../server/library-schema';
import { isLearning, topicPrerequisites, type LibraryTopic, type LibraryTree } from '../shared/library';
import { projectAxes } from '../src/lib/learningAxes';
import { treeAxisConfig } from '../src/lib/libraryTree';
import { improveNext } from '../src/lib/learnOverview';
import { libraryFixture } from './library-fixture';
import { boardTools } from '../scripts/board-tools.mjs';

// #409 (F2), part P: prerequisites on the topic itself, outside the learning layer. Synthetic trees only.
const topic = (id: string, extra: Partial<LibraryTopic> = {}): LibraryTopic =>
  ({ id, kind: 'topic', title: id, axis: 'systems', parent: null, homeArtifactId: `home-${id}`, homeKind: 'savoir', aliases: [], learning: null, ...extra });
const tree = (topics: LibraryTopic[]): LibraryTree => ({ schema: 'board.library-tree/1', axes: [{ id: 'systems', label: { en: 'Systems', fr: 'Systèmes' }, competences: ['s:systems'] }], topics });
const learning = (prerequisites: string[] = []) => ({ since: '2026-11-01', goals: ['A goal.'], prerequisites });
const issues = (value: LibraryTree) => { const r = LibraryTreeSchema.safeParse(value); return r.success ? [] : r.error.issues.map(issue => issue.message); };
/** The corrected list the refusal gives for one field: « Example: <field>: [...] on the topic "<id>" ». */
const exampleFor = (message: string, field: 'prerequisites' | 'learning.prerequisites') => {
  const m = new RegExp(`Example: ${field.replace('.', '\\.')}: (\\[[^\\]]*\\]) on the topic`).exec(message);
  assert.ok(m, `the hint gives a corrected ${field}: ${message}`);
  return JSON.parse(m![1]) as string[];
};
test('#409 P: a topic names its prerequisites itself, with no learning layer; the one resolver unions both lists', () => {
  assert.deepEqual(issues(tree([topic('training-memory'), topic('memory-reduction', { prerequisites: ['training-memory'] })])), []);
  assert.deepEqual(topicPrerequisites({ prerequisites: ['a', 'b'], learning: learning(['b', 'c']) }), ['a', 'b', 'c']);
  assert.deepEqual(topicPrerequisites({ learning: learning(['c']) }), ['c'], 'an older tree: the learning layer still counts');
  assert.deepEqual(topicPrerequisites({ learning: null }), []);
});

test('#409 P: duplicate, self, group, unknown and cycles across both lists are refused; each hint names its field, and followed, passes', () => {
  const base = [topic('training-memory'), topic('matmul-flops'), { ...topic('econ'), kind: 'group' as const, homeArtifactId: null, homeKind: null }, topic('in-econ', { parent: 'econ' })];
  const own = (list: string[]) => topic('decode-step', { prerequisites: list });
  const old = (list: string[]) => topic('decode-step', { learning: learning(list) });
  const cases: [string, LibraryTopic, 'prerequisites' | 'learning.prerequisites', RegExp, (fixed: string[]) => LibraryTopic][] = [
    ['duplicate', own(['matmul-flops', 'matmul-flops']), 'prerequisites', /Topic "decode-step": prerequisites: "matmul-flops" is named twice/, own],
    ['self', own(['decode-step', 'matmul-flops']), 'prerequisites', /prerequisites: "decode-step" is the topic itself/, own],
    ['group', own(['econ']), 'prerequisites', /prerequisites: "econ" is a group/, own],
    ['unknown', own(['nowhere', 'matmul-flops']), 'prerequisites', /prerequisites: "nowhere" is not a topic of this tree/, own],
    ['unknown in the old field', old(['nowhere', 'matmul-flops']), 'learning.prerequisites', /Topic "decode-step": learning\.prerequisites: "nowhere" is not a topic of this tree/, old],
    ['duplicate in the old field', old(['matmul-flops', 'matmul-flops']), 'learning.prerequisites', /learning\.prerequisites: "matmul-flops" is named twice/, old],
  ];
  for (const [label, bad, field, pattern, apply] of cases) {
    const message = issues(tree([...base, bad])).find(m => pattern.test(m));
    assert.ok(message, `${label}: ${issues(tree([...base, bad])).join(' | ')}`);
    assert.doesNotMatch(message!, field === 'prerequisites' ? /Example: learning\.prerequisites/ : /Example: prerequisites:/, `${label}: the example corrects only the field that is wrong`);
    assert.deepEqual(issues(tree([...base, apply(exampleFor(message!, field))])), [], `${label}: the example passes`);
  }
  // A cycle through both lists: each step names the field that holds it.
  const cycle = issues(tree([topic('a', { prerequisites: ['b'] }), topic('b', { learning: learning(['a']) })]));
  assert.ok(cycle.some(m => /cycle: a → b → a \(a → b in prerequisites of "a"; b → a in learning\.prerequisites of "b"\)/.test(m)), cycle.join(' | '));
  // A cycle whose links are each held by both lists: the hint names both fields, and its example, applied alone, passes.
  const both = [topic('a', { prerequisites: ['b'], learning: learning(['b']) }), topic('b', { prerequisites: ['a'], learning: learning(['a']) })];
  const message = issues(tree(both)).find(m => /cycle/.test(m))!;
  assert.match(message, /a → b in prerequisites and learning\.prerequisites of "a"/);
  const fix = /Example: remove "([^"]+)" from ((?:prerequisites|learning\.prerequisites)(?: and learning\.prerequisites)?) of "([^"]+)"/.exec(message);
  assert.ok(fix, message);
  const [, gone, fields, from] = fix!;
  const fixed = both.map(t => t.id !== from ? t : { ...t, ...(fields.split(' and ').includes('prerequisites') ? { prerequisites: t.prerequisites!.filter(p => p !== gone) } : {}),
    ...(fields.includes('learning.prerequisites') ? { learning: { ...t.learning!, prerequisites: t.learning!.prerequisites.filter(p => p !== gone) } } : {}) });
  assert.deepEqual(issues(tree(fixed)), [], 'applying only the printed correction passes');
  // A group carries no prerequisites.
  assert.ok(issues(tree([{ ...topic('g'), kind: 'group', homeArtifactId: null, homeKind: null, prerequisites: ['x'] }, topic('x', { parent: 'g' })])).some(m => /A group has children only/.test(m)));
});

test('#409 P: the tree import stores topic-level prerequisites; the refusal reaches the Tutor with its example', () => {
  const f = libraryFixture();
  try {
    const base = (f as any).tree;
    const value = { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-11-18', axes: [{ id: 'systems', label: { en: 'Systems', fr: 'Systèmes' }, competences: ['core:state'] }], topics: [
      { id: 'retry', kind: 'topic', title: 'Retries', axis: 'systems', parent: null, homeArtifactId: 'lesson', homeKind: 'transitional', aliases: [], learning: null },
      { id: 'durable-state', kind: 'topic', title: 'Durable state', axis: 'systems', parent: null, homeArtifactId: 'savoir-state', homeKind: 'savoir', aliases: [], prerequisites: ['retry'], learning: null }] };
    base(value);
    assert.deepEqual(f.library.topic('durable-state')?.prerequisites, ['retry']);
    assert.equal(f.library.topic('durable-state')?.learning, null, 'no learning layer is created');
    // An older writer that omits the field (it edits a title) keeps the stored list; [] erases it on purpose.
    const { prerequisites: _omitted, ...withoutField } = value.topics[1] as typeof value.topics[1] & { prerequisites?: string[] };
    base({ ...value, topics: [value.topics[0], { ...withoutField, title: 'Durable state, renamed' }] });
    assert.deepEqual([f.library.topic('durable-state')?.title, f.library.topic('durable-state')?.prerequisites], ['Durable state, renamed', ['retry']], 'omitted: the list is kept');
    base({ ...value, topics: value.topics.map(t => t.id === 'durable-state' ? { ...t, prerequisites: [] } : t) });
    assert.deepEqual(f.library.topic('durable-state')?.prerequisites, [], '[] erases on purpose');
    // The same tree again with the field omitted: the stored [] stays, nothing changes.
    const revision = f.library.tree().revision;
    const again = base({ ...value, topics: [value.topics[0], withoutField] });
    assert.deepEqual(f.library.topic('durable-state')?.prerequisites, [], 'an omitted field keeps a stored []');
    assert.equal(again.result.changed, false, 'and the import changes nothing');
    assert.equal(f.library.tree().revision, revision);
    assert.throws(() => base({ ...value, topics: value.topics.map(t => t.id === 'durable-state' ? { ...t, prerequisites: ['nowhere'] } : t) }),
      (error: any) => /prerequisites: "nowhere" is not a topic of this tree.*Example: prerequisites: \[\] on the topic "durable-state"/.test((error.issues ?? []).map((issue: { message: string }) => issue.message).join(' ')));
  } finally { f.close(); }
});

test('#409 P: prerequisites alone never make « Tu apprends ce sujet », and never move a topic first in Learn', () => {
  const withPrerequisites = topic('c-prerequisites', { homeArtifactId: 'page-2', prerequisites: ['c-plain'] });
  assert.equal(isLearning(withPrerequisites), false, 'no learning layer: not « being learned »');
  assert.equal(isLearning(topic('c-learning', { learning: learning() })), true);
  // Two unread topics on one area: the one with prerequisites comes second in the tree and stays second.
  const t = { ...tree([topic('c-plain', { homeArtifactId: 'page-1' }), withPrerequisites]), axes: [{ id: 'systems', label: { en: 'Systems', fr: 'Systèmes' }, competences: ['s:systems'] }] };
  const axes = projectAxes([{ id: 's:systems', label: 's', category: 'core', level: 1, assessment: 'estimated', sourceId: 'r', evidenceIds: [], note: null }], treeAxisConfig(t)).axes;
  const documents = ['page-1', 'page-2'].map(id => ({ id, title: id, readAt: null, courseIds: ['c'], questions: 0 }));
  const [step] = improveNext({ axes, tree: t, documents: documents as never, attempts: [] });
  assert.equal(step.step?.topic.id, 'c-plain', 'the topic with prerequisites does not move first');
});

test('#409 P: board_library names the new field', () => {
  assert.match(boardTools().find(tool => tool.name === 'board_library')!.description, /Prerequisites of a topic go in its own `prerequisites`, no learning layer needed\./);
});
