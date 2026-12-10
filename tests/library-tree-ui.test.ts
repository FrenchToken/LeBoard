import test from 'node:test';
import assert from 'node:assert/strict';
import type { LibraryPath, LibraryTopic, LibraryTree } from '../shared/library';
import { evidenceDocuments, lastAttempt, resolveTopicId, topicEvidence, stepPosition, conceptChip, topicSources, topicSteps, topicTrail, topicsByAxis, treeAxisConfig } from '../src/lib/libraryTree';
import { projectAxes } from '../src/lib/learningAxes';

const topic = (id: string, axis: string, extra: Partial<LibraryTopic> = {}): LibraryTopic => ({
  id, kind: 'topic', title: id, axis, parent: null, homeArtifactId: `home-${id}`, homeKind: 'savoir', aliases: [], learning: null, ...extra,
});
const group = (id: string, axis: string, extra: Partial<LibraryTopic> = {}): LibraryTopic => ({
  ...topic(id, axis, extra), kind: 'group', homeArtifactId: null, homeKind: null,
});

const tree: LibraryTree = {
  schema: 'board.library-tree/1',
  axes: [{ id: 'harness', label: { en: 'Harness', fr: 'Harnais' }, competences: [] }, { id: 'systems', label: { en: 'Systems', fr: 'Systèmes' }, competences: [] }],
  topics: [
    topic('sandbox', 'harness', { aliases: ['old-sandbox'] }),
    group('kubernetes', 'systems'),
    topic('pod', 'systems', { parent: 'kubernetes', learning: { since: '2026-10-21', goals: ['g'], prerequisites: [] } }),
    group('storage', 'systems', { parent: 'kubernetes' }),
    topic('blob', 'systems', { parent: 'storage' }),
    topic('lost', 'unknown-axis'),
  ],
};

test('topics are grouped by axis, groups hold children, unknown axes are kept to sort', () => {
  const axes = topicsByAxis(tree);
  assert.deepEqual(axes.map(item => item.axis?.id ?? null), ['harness', 'systems', null]);
  assert.equal(axes[0].topicCount, 1);
  const systems = axes[1];
  assert.equal(systems.topicCount, 2);
  assert.equal(systems.nodes.length, 1);
  const k8s = systems.nodes[0];
  assert.equal(k8s.kind, 'group');
  if (k8s.kind !== 'group') return;
  assert.deepEqual(k8s.children.map(node => (node.kind === 'topic' ? node.topic.id : node.group.id)), ['pod', 'storage']);
  assert.equal(axes[2].nodes.length, 1);
});

test('an old concept ID opens its topic; an unknown ID opens nothing', () => {
  assert.equal(resolveTopicId({ tree, aliases: {} }, 'pod'), 'pod');
  assert.equal(resolveTopicId({ tree, aliases: { 'k8s-pod': 'pod' } }, 'k8s-pod'), 'pod');
  assert.equal(resolveTopicId({ tree, aliases: {} }, 'old-sandbox'), 'sandbox');
  assert.equal(resolveTopicId({ tree, aliases: { stale: 'gone' } }, 'stale'), null);
  assert.equal(resolveTopicId({ tree: null, aliases: {} }, 'pod'), null);
});

test('the breadcrumb lists the axis then each parent from the top', () => {
  const trail = topicTrail(tree, tree.topics.find(item => item.id === 'blob')!);
  assert.equal(trail.axis?.id, 'systems');
  assert.deepEqual(trail.parents.map(item => item.id), ['kubernetes', 'storage']);
});

const path: LibraryPath = {
  schema: 'board.path/1', id: 'p', title: 'Path', next: 'b',
  steps: [
    { id: 'a', title: 'A', estMinutes: 10, kind: 'read', refs: [{ artifactId: 'home-pod' }] },
    { id: 'b', title: 'B', estMinutes: 10, kind: 'verify', refs: [{ artifactId: 'other' }] },
    { id: 'c', title: 'C', estMinutes: 0, kind: 'build', refs: [{ artifactId: 'home-pod', questionId: 'q1' }] },
  ],
};

test('a step position gives its index, total and neighbours', () => {
  assert.deepEqual(stepPosition(path, 'b'), { index: 1, total: 3, previous: path.steps[0], next: path.steps[2] });
  assert.equal(stepPosition(path, 'a')?.previous, null);
  assert.equal(stepPosition(path, 'c')?.next, null);
  assert.equal(stepPosition(path, 'missing'), null);
});

test('a topic appears in the steps that reference its home, with done state', () => {
  const done = [{ pathId: 'p', stepId: 'a', done: true, at: '2026-10-29T10:00:00Z', revision: 'r1' }, { pathId: 'p', stepId: 'c', done: false, at: null, revision: null }];
  const steps = topicSteps(tree.topics.find(item => item.id === 'pod')!, { tree, aliases: {} }, [{ path, done }]);
  assert.deepEqual(steps.map(item => [item.step.id, item.index, item.total, item.done]), [['a', 0, 3, true], ['c', 2, 3, false]]);
});

test('#526: a step counts when its document or page names the topic, though the home is another page', () => {
  const pod = { ...tree.topics.find(item => item.id === 'pod')!, homeArtifactId: 'pod-html-page' };
  const view = { tree, aliases: { 'k8s-pod': 'pod' } };
  const course: LibraryPath = {
    schema: 'board.path/1', id: 'course', title: 'Course', next: null,
    steps: [
      { id: 'l1-verify', title: 'Check', estMinutes: 5, kind: 'verify', refs: [{ artifactId: 'doc-names-pod' }] },
      { id: 'l2', title: 'Alias', estMinutes: 5, kind: 'read', refs: [{ artifactId: 'doc-alias' }] },
      { id: 'l3', title: 'Page', estMinutes: 5, kind: 'read', refs: [{ pageId: 'page-teaches-pod' }] },
      { id: 'l4', title: 'Home', estMinutes: 5, kind: 'read', refs: [{ pageId: 'pod-html-page' }] },
      { id: 'l5', title: 'Other', estMinutes: 5, kind: 'read', refs: [{ artifactId: 'doc-other' }, { pageId: 'page-other' }] },
    ],
  };
  const page = (id: string, page: string[], topics: string[] = []) => ({ id, topics, latest: { teaches: { page, steps: {} } } }) as never;
  const sources = {
    artifacts: [{ id: 'doc-names-pod', conceptIds: ['pod'] }, { id: 'doc-alias', conceptIds: ['k8s-pod'] }, { id: 'doc-other', conceptIds: ['sandbox'] }],
    pages: [page('page-teaches-pod', ['pod']), page('page-other', ['sandbox'])],
  };
  assert.deepEqual(topicSteps(pod, view, [{ path: course, done: [] }], sources).map(item => item.step.id), ['l1-verify', 'l2', 'l3', 'l4']);
  // Without the sources only the home counts, as before.
  assert.deepEqual(topicSteps(pod, view, [{ path: course, done: [] }]).map(item => item.step.id), ['l4']);
});

test('sources name the topic or an alias, never the home itself', () => {
  const found = topicSources(tree.topics[0], [
    { id: 'home-sandbox', conceptIds: ['sandbox'] }, { id: 'x', conceptIds: ['old-sandbox'] }, { id: 'y', conceptIds: ['pod'] },
  ]);
  assert.deepEqual(found.map(item => item.id), ['x']);
});

test('#409 D: the chip comes from the server read model; « lecture non mesurée » is never « jamais vu »', () => {
  const state = (label: string, read: 'seen' | 'unmeasured' | 'never', earlier = false) => ({ read: { state: read, at: null }, earlier, result: { label } }) as never;
  assert.equal(conceptChip(state('never-tried', 'never')), 'never');
  assert.equal(conceptChip(state('never-tried', 'never', true)), 'earlier', 'an old record: lecture antérieure, no date');
  assert.equal(conceptChip(state('never-tried', 'unmeasured', true)), 'unmeasured');
  assert.equal(conceptChip(state('never-tried', 'seen')), 'seen');
  assert.deepEqual(['pending', 'not-graded', 'tried'].map(label => conceptChip(state(label, 'seen'))), ['pending', 'not-graded', 'tried'], 'an answer decides first');
  assert.equal(conceptChip(state('passed', 'never')), 'passed', 'help unknown: réussi, no « seul »');
  const helped = (help: string) => ({ read: { state: 'never', at: null }, earlier: false, result: { label: 'passed', help } }) as never;
  assert.equal(conceptChip(helped('none')), 'passed-alone', 'round 2: a pass without help keeps « seul »');
  assert.equal(conceptChip(helped('hint')), 'passed');
  assert.equal(conceptChip(state('unknown', 'never')), 'unknown', 'a shared home with no question map, nothing read');
  assert.equal(conceptChip(state('unknown', 'unmeasured')), 'unmeasured');
  assert.equal(conceptChip(null), 'unknown', 'not loaded');
  assert.equal(lastAttempt([{ createdAt: '2026-10-01' }, { createdAt: '2026-10-03' }, { createdAt: '2026-10-02' }])?.createdAt, '2026-10-03');
  assert.equal(lastAttempt([]), null);
});

test('the radar reads the tree axes; an axis without competence has no point', () => {
  const config = treeAxisConfig({ axes: [
    { id: 'harness', label: { en: 'Harness', fr: 'Harnais' }, competences: ['core:agent-loop'] },
    { id: 'hardware-economics', label: { en: 'Economics', fr: 'Économie' }, competences: [] },
  ] });
  const skill = { id: 'core:agent-loop', label: 'loop', category: 'core', level: 2, assessment: 'estimated' as const, sourceId: 's', evidenceIds: [], note: null };
  const view = projectAxes([skill], config);
  assert.deepEqual(view.axes.map(axis => [axis.id, axis.value, axis.estimated, axis.configured.length]), [['harness', 2, true, 1], ['hardware-economics', null, false, 0]]);
});

test('a passed memory question on a shared home never changes the FLOPs topic (Astra audit 29/10)', () => {
  const pass = { artifactId: 'cs336-2026-cours-02-video', questionId: 'q-memory', assistance: 'none' as const, reviews: [{ status: 'completed', result: 'pass' }], createdAt: '2026-10-29T10:00:00Z' } as unknown as import('../shared/artifacts').ArtifactAttempt;
  const flops = topic('matmul-flops', 'ml-systems', { homeArtifactId: 'cs336-2026-cours-02-video' });
  const memory = topic('training-memory', 'ml-systems', { homeArtifactId: 'cs336-2026-cours-02-video' });
  // Shared home, no map: no evidence for either topic.
  assert.equal(topicEvidence(flops, [pass], true), null);
  assert.equal(topicEvidence(memory, [pass], true), null);
  // Mapped: the answer counts for its own topic only.
  const mappedFlops = { ...flops, questionIds: ['cs336-2026-cours-02-video:q-flops'] };
  const mappedMemory = { ...memory, questionIds: ['cs336-2026-cours-02-video:q-memory'] };
  assert.deepEqual(topicEvidence(mappedFlops, [pass], true), []);
  assert.equal(topicEvidence(mappedMemory, [pass], true)!.length, 1, 'the label itself comes from the server now (tests/concept-state.test.ts, acceptance 2)');
  // A home with one topic keeps all its answers.
  assert.equal(topicEvidence(flops, [pass], false)!.length, 1);
  // A map can name a question on another document.
  const elsewhere = { ...memory, homeArtifactId: 'savoir-training-memory', questionIds: ['cs336-2026-cours-02-video:q-memory'] };
  assert.deepEqual(evidenceDocuments(elsewhere), ['savoir-training-memory', 'cs336-2026-cours-02-video']);
  assert.equal(topicEvidence(elsewhere, [pass], false)!.length, 1);
});

test('a sub-topic of a topic stays visible under its parent', () => {
  const parent = topic('parent', 'harness');
  const child = topic('child', 'harness', { parent: 'parent' });
  const [axis] = topicsByAxis({ ...tree, topics: [parent, child] }).filter(item => item.axis?.id === 'harness');
  assert.equal(axis.topicCount, 2);
  const node = axis.nodes[0];
  assert.equal(node.kind === 'topic' && node.children.length, 1);
});
