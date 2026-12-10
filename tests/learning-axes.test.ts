import test from 'node:test';
import assert from 'node:assert/strict';
import type { LearningSkill } from '../shared/personal';
import axesFile from '../shared/learning-axes.json';
import { areaPath, axisAngle, axisPoints, learningAxes, projectAxes, radarLayout, ringRadius, tickSpoke, type AxisConfig } from '../src/lib/learningAxes';

Object.assign(learningAxes, axesFile);

/* Synthetic skills only: IDs from the display configuration, invented levels. */

const skill = (id: string, level: number | null, assessment: LearningSkill['assessment']): LearningSkill =>
  ({ id, label: `Synthetic ${id}`, category: id.split(':')[0], level, assessment, sourceId: 's'.repeat(24), evidenceIds: [], note: null });

const configured = () => [...learningAxes.axes.flatMap(axis => axis.skills), ...learningAxes.pendingSplit];
const everyConfigured = (level: number | null, assessment: LearningSkill['assessment'] = 'estimated') => configured().map(id => skill(id, level, assessment));
const axisOf = (view: ReturnType<typeof projectAxes>, id: string) => view.axes.find(axis => axis.id === id)!;

test('the display configuration holds only version, axis IDs, order, labels and skill IDs', () => {
  assert.deepEqual(Object.keys(axesFile).sort(), ['axes', 'pendingSplit', 'version']);
  assert.deepEqual(learningAxes.axes.map(axis => axis.id),
    ['harness', 'systems-design', 'ml-systems', 'hardware-economics', 'architectures', 'post-training', 'evals', 'code']);
  for (const axis of axesFile.axes) {
    assert.deepEqual(Object.keys(axis).sort(), ['id', 'label', 'skills']);
    assert.deepEqual(Object.keys(axis.label).sort(), ['en', 'fr']);
    assert.ok(axis.label.fr && axis.label.en);
  }
  const ids = configured();
  assert.equal(ids.length, 28);
  assert.equal(new Set(ids).size, ids.length, 'a skill belongs to one place only');
  assert.deepEqual(learningAxes.pendingSplit, ['post-training:context-memory']);
  assert.deepEqual(learningAxes.axes.find(axis => axis.id === 'hardware-economics')?.skills, []);
});

test('axes group the API skills in configuration order and keep the API objects unchanged', () => {
  const input = [
    skill('agents:observability', 2, 'estimated'), skill('core:agent-loop', 2, 'assessed'), skill('agents:sandboxing', 1, 'estimated'),
    skill('post-training:context-memory', 1, 'estimated'), skill('core:debugging', null, 'unassessed'),
  ];
  const before = structuredClone(input);
  const view = projectAxes(input);
  const harness = view.axes[0];
  assert.equal(harness.id, 'harness');
  assert.equal(harness.number, 1);
  assert.deepEqual(harness.skills.map(item => item.id), ['core:agent-loop', 'agents:sandboxing', 'agents:observability']);
  // The same objects as the API: levels, statuses, names, notes and sources identical.
  for (const item of [...view.axes.flatMap(axis => axis.skills), ...view.pending, ...view.unsorted]) assert.ok(input.includes(item));
  assert.deepEqual(input, before, 'the projection never edits the API values');
  assert.equal(axisOf(view, 'code').unknown[0].assessment, 'unassessed');
  // Waiting to be split: listed apart, on no axis.
  assert.deepEqual(view.pending.map(item => item.id), ['post-training:context-memory']);
  assert.ok(view.axes.every(axis => axis.skills.every(item => item.id !== 'post-training:context-memory')));
  assert.deepEqual(view.placeOf.get('post-training:context-memory'), { kind: 'pending' });
});

test('an axis value is the mean of its known levels only: an unknown level is left out, never counted as zero', () => {
  const view = projectAxes([
    skill('core:agent-loop', 2, 'estimated'), skill('agents:prompts-tools', 2, 'estimated'), skill('agents:multi-agent', 1, 'estimated'),
    skill('agents:sandboxing', null, 'unassessed'), skill('agents:observability', 3, 'unassessed'),
    skill('core:python-pytorch', 2, 'estimated'), skill('core:debugging', null, 'estimated'), skill('systems:rust', 0, 'estimated'),
  ]);
  const harness = axisOf(view, 'harness');
  // An unassessed status hides a written number too: it is not a known level.
  assert.deepEqual(harness.known.map(item => item.id), ['core:agent-loop', 'agents:prompts-tools', 'agents:multi-agent']);
  assert.deepEqual(harness.unknown.map(item => item.id), ['agents:sandboxing', 'agents:observability']);
  assert.equal(harness.value, 5 / 3);
  // A known 0 counts; an unknown does not: (2 + 0) / 2, not (2 + 0 + 0) / 3.
  const code = axisOf(view, 'code');
  assert.equal(code.value, 1);
  assert.deepEqual(code.unknown.map(item => item.id), ['core:debugging']);
});

test('an axis with no known level has no value: not a zero', () => {
  const view = projectAxes([
    ...everyConfigured(1).filter(item => !item.id.startsWith('systems:') && item.id !== 'core:python-pytorch' && item.id !== 'core:debugging'),
    skill('systems:inference', null, 'unassessed'), skill('systems:distributed-training', null, 'unassessed'), skill('systems:gpu-kernels', null, 'unassessed'),
  ]);
  // No skill defined.
  const empty = axisOf(view, 'hardware-economics');
  assert.deepEqual([empty.skills, empty.known, empty.unknown, empty.configured, empty.missing, empty.value, empty.estimated], [[], [], [], [], [], null, false]);
  // Every skill unknown.
  const ml = axisOf(view, 'ml-systems');
  assert.deepEqual([ml.skills.length, ml.known.length, ml.value], [3, 0, null]);
  // Every skill missing from the API: also no value, and the configured IDs are kept.
  const code = axisOf(view, 'code');
  assert.deepEqual([code.skills.length, code.configured.length, code.missing.length, code.value], [0, 3, 3, null]);
  assert.equal(axisOf(projectAxes([]), 'harness').value, null);
});

test('the estimated flag: per axis when one known level is estimated, for the radar when none is assessed', () => {
  const mixed = projectAxes([
    skill('core:agent-loop', 3, 'assessed'), skill('agents:prompts-tools', 1, 'estimated'),
    skill('core:evals', 2, 'assessed'), skill('core:failure-analysis', null, 'unassessed'),
    skill('core:python-pytorch', 1, 'estimated'),
  ]);
  assert.equal(axisOf(mixed, 'harness').estimated, true, 'one estimated level makes the axis an estimate');
  assert.equal(axisOf(mixed, 'harness').value, 2);
  assert.equal(axisOf(mixed, 'evals').estimated, false, 'an unknown level is not an estimate');
  assert.equal(axisOf(mixed, 'code').estimated, true);
  assert.equal(mixed.allEstimated, false, 'one assessed level keeps the area solid');

  const estimates = projectAxes(everyConfigured(2, 'estimated'));
  assert.ok(estimates.axes.every(axis => axis.value === null || axis.estimated));
  assert.equal(estimates.allEstimated, true);
  assert.equal(projectAxes(everyConfigured(2, 'assessed')).allEstimated, false);
  assert.equal(projectAxes(everyConfigured(null, 'unassessed')).allEstimated, false, 'no value at all is not an estimated shape');
});

test('axis values use the API levels exactly: no rounding, no clamping, the API objects untouched', () => {
  const input = [
    skill('systems:inference', 1, 'estimated'), skill('systems:distributed-training', 0, 'estimated'), skill('systems:gpu-kernels', 0, 'estimated'),
    skill('post-training:transformer', 2.5, 'assessed'), skill('research:literature', 1, 'assessed'),
    skill('core:system-design', 7, 'estimated'),
  ];
  const before = structuredClone(input);
  const view = projectAxes(input);
  assert.equal(axisOf(view, 'ml-systems').value, 1 / 3);
  assert.equal(axisOf(view, 'architectures').value, 1.75);
  // A level outside the scale is shown as written; only its drawing is clamped.
  assert.equal(axisOf(view, 'systems-design').value, 7);
  assert.deepEqual(input, before);
  for (const axis of view.axes) for (const item of axis.known) assert.equal(item, input.find(entry => entry.id === item.id));
  const { frame } = radarLayout(640, 4);
  assert.equal(ringRadius(frame, 7), frame.R);
});

test('waiting to be split and to sort never feed an axis value', () => {
  const view = projectAxes([
    skill('core:agent-loop', 1, 'estimated'),
    skill('post-training:context-memory', 4, 'assessed'),
    skill('agents:unconfigured', 4, 'assessed'),
  ]);
  assert.equal(axisOf(view, 'harness').value, 1);
  assert.equal(axisOf(view, 'post-training').value, null);
  assert.deepEqual(view.unsorted.map(item => item.id), ['agents:unconfigured']);
  assert.equal(view.allEstimated, true, 'the assessed skills outside the axes do not change the shape');
});

test('one point per axis with a value, on its spoke at the value; the area joins the neighbours of an axis without one', () => {
  const view = projectAxes(everyConfigured(2).map(item => (item.id === 'core:agent-loop' ? { ...item, level: 4 } : item)));
  for (const width of [343, 640]) {
    const { frame } = radarLayout(width, 4);
    const points = axisPoints(view.axes, frame);
    // Hardware and economics has no skill: seven points, none for it, and no point at the centre.
    assert.deepEqual(points.map(point => point.axisId), ['harness', 'systems-design', 'ml-systems', 'architectures', 'post-training', 'evals', 'code']);
    for (const point of points) {
      const a = axisAngle(point.index, view.axes.length);
      const r = ringRadius(frame, point.value);
      assert.ok(Math.abs(point.x - (frame.cx + r * Math.cos(a))) < 1e-9 && Math.abs(point.y - (frame.cy + r * Math.sin(a))) < 1e-9);
      assert.ok(Math.hypot(point.x - frame.cx, point.y - frame.cy) >= frame.r0);
    }
    assert.equal(points[0].value, (4 + 2 * 4) / 5);
    const path = areaPath(points)!;
    const vertices = path.match(/[ML] [\d.-]+ [\d.-]+/g)!;
    assert.equal(vertices.length, 7);
    assert.ok(path.endsWith('Z'));
    // ML systems (spoke 3) is joined directly to architectures (spoke 5).
    const ml = points.findIndex(point => point.axisId === 'ml-systems');
    assert.equal(points[ml + 1].axisId, 'architectures');
  }
});

test('two axis values draw a line, one draws no shape', () => {
  const { frame } = radarLayout(640, 4);
  const two = axisPoints(projectAxes([skill('core:agent-loop', 2, 'estimated'), skill('core:evals', 1, 'estimated')]).axes, frame);
  assert.equal(two.length, 2);
  assert.ok(!areaPath(two)!.endsWith('Z'));
  assert.equal(areaPath(axisPoints(projectAxes([skill('core:agent-loop', 2, 'estimated')]).axes, frame)), null);
  assert.equal(areaPath([]), null);
});

test('the level numbers go in the sector the area reaches least into, never across its outline', () => {
  const { frame } = radarLayout(640, 4);
  // Level 3 everywhere but Code and debugging (spoke 7) at 0: the two sectors beside it tie, and the first clockwise wins.
  const dip = projectAxes(everyConfigured(3).map(item => (['core:python-pytorch', 'core:debugging', 'systems:rust'].includes(item.id) ? { ...item, level: 0 } : item)));
  assert.equal(tickSpoke(axisPoints(dip.axes, frame), frame, 8), 6.5);
  // Even levels: the outline cuts inside only across Hardware and economics (spoke 3, no value). The tie goes clockwise from the top.
  assert.equal(tickSpoke(axisPoints(projectAxes(everyConfigured(2)).axes, frame), frame, 8), 2.5);
  // No area at all: the first sector from the top.
  assert.equal(tickSpoke([], frame, 8), 0.5);
});

test('a new unconfigured skill and a configured ID missing from the API are both listed to sort', () => {
  const input = everyConfigured(1).filter(item => item.id !== 'core:evals');
  input.push(skill('systems:hardware-economics', null, 'unassessed'));
  const view = projectAxes(input);
  assert.deepEqual(view.unsorted.map(item => item.id), ['systems:hardware-economics']);
  assert.deepEqual(view.placeOf.get('systems:hardware-economics'), { kind: 'unsorted' });
  assert.deepEqual(view.missing, [{ id: 'core:evals', place: { kind: 'axis', axisId: 'evals' } }]);
  // The axis still knows what it should hold: four returned, one missing, five configured.
  const evals = axisOf(view, 'evals');
  assert.deepEqual([evals.skills.length, evals.missing, evals.configured.length, evals.value], [4, ['core:evals'], 5, 1]);
  // Nothing is lost: every API skill has exactly one place.
  const shown = [...view.axes.flatMap(axis => axis.skills), ...view.pending, ...view.unsorted].map(item => item.id).sort();
  assert.deepEqual(shown, input.map(item => item.id).sort());
  // A missing pending-split ID is reported too.
  const noPending = projectAxes(everyConfigured(1).filter(item => item.id !== 'post-training:context-memory'));
  assert.deepEqual(noPending.missing, [{ id: 'post-training:context-memory', place: { kind: 'pending' } }]);
});

test('an ID configured twice feeds one axis only, its first place', () => {
  const config: AxisConfig = { version: 1, pendingSplit: ['a:x'], axes: [{ id: 'one', label: { fr: 'Un', en: 'One' }, skills: ['a:x', 'a:y'] }, { id: 'two', label: { fr: 'Deux', en: 'Two' }, skills: ['a:y'] }] };
  const view = projectAxes([skill('a:x', 1, 'estimated'), skill('a:y', 2, 'estimated')], config);
  assert.deepEqual(view.axes.map(axis => axis.skills.map(item => item.id)), [['a:x', 'a:y'], []]);
  assert.deepEqual(view.axes.map(axis => axis.value), [1.5, null]);
  assert.deepEqual(view.pending, []);
  assert.deepEqual(view.missing, []);
});
