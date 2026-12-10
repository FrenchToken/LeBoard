import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import tiny from '../shared/model-specs/tiny-gpt.json';
import llama from '../shared/model-specs/llama-3.1-8b.json';
import { defaultModelSteps, exampleValue, kvMemory, MODEL_SPECS, modelExplorerReply, modelScore, modelShapeLabel, modelStepHides, modelTensors, ordinal, shapeText, type ModelExplorerContext, type ModelStep, type ModelStepHide } from '../shared/model-explorer';
import { faceRegion, initialModelCamera, layoutSceneLabels, modelConnections, modelScene, pickBlock, projectPoint, projectRegion, sceneMatrix, sceneSelectionStyle, scorePlayback, type LabelBox } from '../src/lib/modelScene';
import { nativeDocumentExcerpt, validateNativeDocument } from '../server/native-documents';
import { ModelExplorerContextSchema, ModelStepSchema } from '../server/model-explorer';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { personalAgentPrompt } from '../server/personal-agent-native';
import { BLOCK_TYPES, nativeDocumentOf } from '../src/lib/nativeDocument';
import type { ArtifactDetail } from '../shared/artifacts';
import { ModelScene } from '../src/components/ModelScene';

test('ordinal converts only displayed positions; score and context indices stay zero-based', () => {
  assert.deepEqual([0, 1, 3, 10, 31, 128255].map(ordinal), [1, 2, 4, 11, 32, 128256]);
  const score = modelScore(tiny, 0);
  assert.deepEqual([score.row, score.col], [3, 1]);
  assert.equal(ordinal(score.row), 4); assert.equal(ordinal(score.col), 2);
  const context: ModelExplorerContext = { lessonId: 'example', step: 'scores', block: 'scores', model: 'tiny-gpt', layer: 0, head: 0 };
  assert.deepEqual(ModelExplorerContextSchema.parse(context), context);
  const layers = modelScene(tiny, 'model', 0).filter(block => block.id.startsWith('layer-'));
  assert.deepEqual(layers.map(block => [block.id, block.layer, block.label]), [['layer-0', 0, 'Layer 1'], ['layer-1', 1, 'Layer 2'], ['layer-2', 2, 'Layer 3']]);
});

test('steps declare hidden fields; legacy predictions reserve answers and reveal clears every reservation', () => {
  const step: ModelStep = { id: 'llama-scores', title: 'Inspect a head', text: 'Compare tokens.', target: 'scores', view: 'head', head: 5, prediction: 'Which key/value head does query head 6 use?' };
  assert.deepEqual(modelStepHides(step), ['shape', 'kvHead', 'value']);
  assert.deepEqual(modelStepHides({ ...step, prediction: undefined }), []);
  for (const hides of [[], ['shape'], ['kvHead'], ['value'], ['shape', 'value'], ['shape', 'kvHead'], ['kvHead', 'value'], ['shape', 'kvHead', 'value']] as ModelStepHide[][]) {
    const declared = { ...step, hides };
    const original = JSON.stringify(declared);
    assert.deepEqual(modelStepHides(declared), hides);
    assert.deepEqual(modelStepHides(declared, true), []);
    assert.deepEqual(modelStepHides({ ...declared, prediction: undefined }), hides, 'a declaration also works without a prediction');
    assert.equal(JSON.stringify(declared), original, 'reading visibility does not change authored steps or their indices');
    assert.deepEqual(ModelStepSchema.parse(declared), declared);
  }
  assert.equal(ordinal(Math.floor(step.head! / kvMemory(llama).queriesPerKV)), 2);
  for (const hides of [['unknown'], 'kvHead', null, [1]]) assert.equal(ModelStepSchema.safeParse({ ...step, hides }).success, false);
  for (const spec of [tiny, llama]) for (const step of defaultModelSteps(spec)) {
    assert.deepEqual(modelStepHides(step), step.prediction ? ['shape', 'value'] : []);
  }
});

test('bundled model configurations are internally consistent and keep the specified architectures', () => {
  for (const spec of Object.values(MODEL_SPECS)) {
    assert.equal(spec.queryHeads * spec.headDim, spec.hidden);
    assert.equal(spec.queryHeads % spec.kvHeads, 0);
    assert.ok(spec.example.tokens <= spec.context);
    assert.equal(defaultModelSteps(spec).length, new Set(defaultModelSteps(spec).map(step => step.id)).size);
  }
  assert.deepEqual([tiny.vocab, tiny.hidden, tiny.queryHeads, tiny.layers, tiny.example.tokens], [3,48,3,3,11]);
  assert.deepEqual([llama.layers, llama.queryHeads, llama.kvHeads, llama.hidden, llama.headDim], [32,32,8,4096,128]);
});

test('recompute KV memory at 1,000 tokens directly from the checked-in Llama JSON', () => {
  const tokens = 1000;
  const grouped = 2 * llama.layers * tokens * llama.kvHeads * llama.headDim * llama.example.bytesPerValue;
  const full = 2 * llama.layers * tokens * llama.queryHeads * llama.headDim * llama.example.bytesPerValue;
  assert.equal(grouped, 131_072_000); assert.equal(full, 524_288_000);
  assert.equal((full - grouped) / 2 ** 20, 375);
  assert.deepEqual(kvMemory(llama, tokens), { grouped, full, saved: full - grouped, percent: 75, queriesPerKV: 4 });
  assert.equal(kvMemory(tiny).saved, 0);
  for (const invalid of [0,-1,1.5,NaN,Infinity,llama.context + 1]) assert.throws(() => kvMemory(llama, invalid));
});

test('default lessons show both endpoints and reserve KV sharing for grouped-query models', () => {
  for (const spec of [tiny, llama]) {
    const steps = defaultModelSteps(spec);
    assert.equal(steps.find(step => step.id === 'embedding')?.target, 'embedding');
    assert.equal(steps.at(-1)?.target, 'logits');
  }
  assert.equal(defaultModelSteps(tiny).some(step => step.id === 'cache'), false);
  const cache = defaultModelSteps(llama).find(step => step.id === 'cache')!;
  assert.match(cache.text, /4 query heads share/);
  assert.match(cache.prediction!, /1,000 tokens/);
  assert.equal(kvMemory(llama, 1000).percent, 75);
});

test('tensor shapes use row-vector multiplication; query, KV, feed-forward and vocabulary dimensions differ', () => {
  const shape = (kind: string, view: 'layer' | 'head' = 'layer') => modelTensors(llama, view).find(t => t.kind === kind)!.shape;
  assert.deepEqual(shape('q'), [4096,4096]); assert.deepEqual(shape('k'), [4096,1024]); assert.deepEqual(shape('v'), [4096,1024]);
  assert.deepEqual(shape('mlp-up'), [4096,14336]); assert.deepEqual(shape('mlp-down'), [14336,4096]);
  assert.deepEqual(shape('embedding'), [128256,4096]); assert.deepEqual(shape('logits'), [4096,128256]);
  assert.deepEqual(shape('q', 'head'), [11,128]); assert.deepEqual(shape('scores', 'head'), [11,11]);
  assert.equal(modelTensors(tiny, 'layer').some(t => t.kind === 'mlp-gate'), false);
});

test('prediction labels mask the target and every matching peer, then show all shapes after reveal', () => {
  for (const { spec, target, view, hidden } of [
    { spec: tiny, target: 'q', view: 'layer', hidden: ['q', 'k', 'v', 'output'] },
    // Wv matches Wk in Llama too. Wq has a different shape and stays visible.
    { spec: llama, target: 'k', view: 'layer', hidden: ['k', 'v'] },
    { spec: tiny, target: 'scores', view: 'head', hidden: ['scores'] },
    // The embedding (3 × 48) is the transpose of the output matrix (48 × 3): showing it would give the answer away.
    { spec: tiny, target: 'logits', view: 'model', hidden: ['embedding', 'logits'] },
  ] as const) {
    const blocks = modelScene(spec, view, 0, target);
    const hiddenShape = modelTensors(spec, view).find(tensor => tensor.kind === target)!.shape;
    assert.deepEqual(blocks.filter(block => modelShapeLabel(block.shape, hiddenShape) === '? × ?').map(block => block.id), hidden);
    for (const revealed of [false, true]) {
      const markup = renderToStaticMarkup(createElement(ModelScene, { blocks, selected: target, onSelect: () => {}, play: 0, scene: view, hiddenShape: revealed ? undefined : hiddenShape }));
      const labels = new Map([...markup.matchAll(/data-label="([^"]+)" data-block="[^"]+" data-shape="([^"]+)"[^>]*>([^<]*)<strong>([^<]*)<\/strong>/g)].map(match => [match[1], { shape: match[2], text: match[4] }]));
      assert.equal(labels.size, blocks.length);
      for (const block of blocks) {
        const expected = !revealed && (hidden as readonly string[]).includes(block.id) ? '? × ?' : shapeText(block.shape);
        assert.deepEqual(labels.get(block.id), { shape: expected, text: expected }, `${spec.id}: ${block.id}`);
      }
    }
  }
  assert.equal(modelShapeLabel([11, 3], [11, 3]), '? × ?');
  assert.equal(modelShapeLabel([3, 11], [11, 3]), '? × ?', 'a transpose gives the answer away (Sol review, PR 100)');
  assert.equal(modelShapeLabel([11, 3]), '11 × 3', 'steps without a prediction show their shapes');
});

const assertLabelBounds = (boxes: LabelBox[], width: number, height: number) => {
  for (const [index, box] of boxes.entries()) {
    assert.ok(box.left >= 0 && box.top >= 0 && box.left + box.width <= width && box.top + box.height <= height, `${box.id} stays inside ${width} × ${height}`);
    for (const other of boxes.slice(index + 1)) assert.ok(box.left + box.width <= other.left || other.left + other.width <= box.left || box.top + box.height <= other.top || other.top + other.height <= box.top, `${box.id} and ${other.id} do not overlap`);
  }
};

test('measured labels stay inside wide and narrow canvases, including crowded and off-canvas anchors', () => {
  for (const width of [180, 240, 390, 740, 1440]) for (const view of ['model', 'layer', 'head'] as const) for (const spec of [tiny, llama]) {
    const blocks = modelScene(spec, view, 0, view === 'model' ? 'residual' : view === 'head' ? 'scores' : 'q').filter(block => !block.id.startsWith('layer-') || block.layer === 0);
    for (const yaw of [-.45, Math.PI / 2, 2]) for (const zoom of [.45, 1, 4]) {
      const matrix = sceneMatrix(blocks, { ...initialModelCamera(), yaw, zoom }, width / 500);
      const labels = blocks.map((block, i) => {
        const anchor = projectPoint(block.center, matrix);
        return { id: block.id, left: (anchor[0] + 1) * width / 2, top: (1 - anchor[1]) * 250, width: Math.min(150, (width - 22) / 2), height: 40 + i % 3 * 18 };
      });
      const height = Math.max(500, layoutSceneLabels(labels, width, 500).minHeight);
      const { boxes } = layoutSceneLabels(labels, width, height);
      assert.equal(boxes.length, labels.length);
      assertLabelBounds(boxes, width, height);
    }
  }
  const crowded = Array.from({ length: 9 }, (_, i) => ({ id: String(i), left: 130, top: 100, width: 112, height: 58 }));
  const { minHeight } = layoutSceneLabels(crowded, 260, 100);
  assert.ok(minHeight > 100, 'the viewport grows when wrapped labels need more room');
  assertLabelBounds(layoutSceneLabels(crowded, 260, minHeight).boxes, 260, minHeight);
  assert.deepEqual(layoutSceneLabels([], 390, 400), { boxes: [], minHeight: 0 });
});

test('default framing uses the available canvas while keeping all block faces inside it', () => {
  for (const spec of [tiny, llama]) for (const view of ['model', 'layer', 'head'] as const) for (const aspect of [.5, 1.4, 2.5]) {
    const blocks = modelScene(spec, view, 0), matrix = sceneMatrix(blocks, initialModelCamera(), aspect);
    const corners = blocks.flatMap(block => [-.5, .5].flatMap(x => [-.5, .5].flatMap(y => [-.5, .5].map(z => projectPoint([block.center[0] + x * block.size[0], block.center[1] + y * block.size[1], block.center[2] + z * block.size[2]], matrix)))));
    const occupied = Math.max(...corners.flatMap(point => point.slice(0, 2).map(Math.abs)));
    assert.ok(occupied >= .8 && occupied <= .9, 'faces fill at least 80% of one axis and leave label room');
  }
});

test('causal score values equal Q times transposed K over the head scale and never expose future positions', () => {
  for (const spec of [tiny, llama]) for (let head = 0; head < spec.queryHeads; head++) {
    let expected = 0;
    for (let c = 0; c < spec.headDim; c++) expected += exampleValue(spec, 'q', 3, c, head)! * exampleValue(spec, 'k', 1, c, head)!;
    assert.ok(Math.abs(exampleValue(spec, 'scores', 3, 1, head)! - expected / Math.sqrt(spec.headDim)) < 1e-12);
    for (let row = 0; row < spec.example.tokens; row++) for (let col = 0; col < spec.example.tokens; col++)
      assert.equal(exampleValue(spec, 'scores', row, col, head) === null, col > row);
  }
});

test('the score grid has 121 cells, 55 empty future positions, and the inspector values for every head', () => {
  assert.equal(modelScore(tiny, 0).value.toFixed(2), '-0.43', 'the original worked score stays the same');
  for (const spec of [tiny, llama]) for (let head = 0; head < spec.queryHeads; head++) {
    const score = modelScore(spec, head);
    assert.deepEqual([score.row, score.col, score.channels], [3, 1, spec.headDim]);
    assert.equal(score.cells.length, 121);
    assert.equal(score.cells.filter(cell => cell.value === null).length, 55);
    assert.equal(new Set(score.cells.map(cell => `${cell.row}:${cell.col}`)).size, 121);
    for (const cell of score.cells) {
      assert.equal(cell.value, exampleValue(spec, 'scores', cell.row, cell.col, head));
      assert.equal(cell.value === null, cell.col > cell.row);
    }
    assert.equal(score.value, score.cells.find(cell => cell.row === 3 && cell.col === 1)!.value);
  }
});

test('one score holds for 600 ms, travels for 800 ms and fills for 600 ms before completion', () => {
  for (const [time, phase, filled] of [
    [0, 'hold', []], [599, 'hold', []], [600, 'travel', []], [1000, 'travel', []],
    [1399, 'travel', []], [1400, 'fill', [1]], [1800, 'fill', [1]], [1999, 'fill', [1]], [2000, 'complete', [1]],
  ] as const) {
    const state = scorePlayback(time, 'cell');
    assert.equal(state.phase, phase, `at ${time} ms`); assert.deepEqual(state.filled, filled);
  }
  assert.equal(scorePlayback(600, 'cell').travel, 0);
  assert.equal(scorePlayback(1000, 'cell').travel, .5);
  assert.equal(scorePlayback(1400, 'cell').travel, 1);
  assert.equal(scorePlayback(2000, 'cell').progress, 1);
  assert.deepEqual(scorePlayback(-1, 'cell'), scorePlayback(0, 'cell'));
  assert.deepEqual(scorePlayback(10_000, 'cell'), scorePlayback(2000, 'cell'));
});

test('Fill row takes 2 s for the first cell and 0.5 s for each remaining causal cell', () => {
  for (let row = 0; row < tiny.example.tokens; row++) {
    const duration = 2000 + row * 500;
    for (let col = 0; col <= row; col++) {
      const start = col === 0 ? 0 : 2000 + (col - 1) * 500;
      const travelStart = start + (col === 0 ? 600 : 0), fillStart = start + (col === 0 ? 1400 : 300);
      const initial = scorePlayback(start, 'row', row);
      assert.equal(initial.column, col); assert.equal(initial.phase, col === 0 ? 'hold' : 'travel');
      assert.deepEqual(initial.filled, Array.from({ length: col }, (_, i) => i));
      assert.equal(scorePlayback(travelStart, 'row', row).travel, 0);
      assert.equal(scorePlayback((travelStart + fillStart) / 2, 'row', row).travel, .5);
      for (const time of [travelStart, (travelStart + fillStart) / 2, fillStart - 1]) {
        const travel = scorePlayback(time, 'row', row);
        assert.equal(travel.phase, 'travel'); assert.equal(travel.column, col);
        assert.deepEqual(travel.filled, initial.filled);
      }
      const fill = scorePlayback(fillStart, 'row', row);
      assert.equal(fill.column, col); assert.equal(fill.phase, 'fill');
      assert.deepEqual(fill.filled, Array.from({ length: col + 1 }, (_, i) => i));
      assert.equal(fill.travel, 1);
    }
    assert.notEqual(scorePlayback(duration - 1, 'row', row).phase, 'complete');
    const complete = scorePlayback(duration, 'row', row);
    assert.equal(complete.phase, 'complete'); assert.equal(complete.progress, 1);
    assert.equal(complete.column, row);
    assert.deepEqual(complete.filled, Array.from({ length: row + 1 }, (_, i) => i));
    assert.deepEqual(scorePlayback(duration + 10_000, 'row', row), complete);
    for (let elapsed = 0; elapsed <= duration; elapsed += 16) {
      const state = scorePlayback(elapsed, 'row', row);
      assert.ok(state.column <= row && state.filled.every(col => col <= state.column && col <= row));
      if (elapsed >= 2000) assert.notEqual(state.phase, 'hold');
    }
  }
  assert.deepEqual(scorePlayback(0, 'row').filled, [], 'replaying clears the row');
  assert.deepEqual(scorePlayback(-1, 'row'), scorePlayback(0, 'row'));
});

test('reduced motion finishes both plays without intermediate phases, including changes mid-play', () => {
  for (const row of [0, 3, 10]) for (const mode of ['cell', 'row'] as const) for (const elapsed of [0, 700, 1500, 2300, 3500, 6500]) {
    const col = Math.min(1, row), complete = scorePlayback(elapsed, mode, row, col, true);
    assert.equal(complete.phase, 'complete'); assert.equal(complete.progress, 1);
    assert.deepEqual(complete.filled, mode === 'row' ? Array.from({ length: row + 1 }, (_, i) => i) : [col]);
  }
});

test('grouped query heads share the same displayed keys and values; full weight slices do not depend on the selected head', () => {
  for (const kind of ['k','v'] as const) {
    for (let head = 1; head < llama.queryHeads / llama.kvHeads; head++) assert.equal(exampleValue(llama, kind, 0, 0, head), exampleValue(llama, kind, 0, 0, 0));
    assert.notEqual(exampleValue(llama, kind, 0, 0, 4), exampleValue(llama, kind, 0, 0, 0));
    assert.equal(exampleValue(llama, kind, 0, 0, 31, 'layer'), exampleValue(llama, kind, 0, 0, 0, 'layer'));
  }
});

test('scene keeps every layer and tensor aspect ratio; hit testing follows camera rotation and zoom', () => {
  const layers = modelScene(llama, 'model', 0);
  assert.equal(layers.filter(block => block.id.startsWith('layer-')).length, llama.layers);
  assert.equal(layers.length, llama.layers + 2); assert.equal(new Set(layers.map(b => b.id)).size, layers.length);
  for (const view of ['layer','head'] as const) for (const spec of [tiny,llama]) {
    for (const node of modelScene(spec, view, 0)) {
      const tensor = modelTensors(spec, view).find(t => t.kind === node.kind)!;
      assert.ok(Math.abs(node.size[0] / node.size[1] - tensor.shape[1] / tensor.shape[0]) < 1e-10);
    }
  }
  for (const node of layers) {
    const matrix = sceneMatrix(layers, initialModelCamera(), 1.5);
    const [x,y] = projectPoint(node.center, matrix);
    assert.equal(pickBlock(layers, matrix, x, y)?.id, node.id);
  }
  const nodes = modelScene(llama, 'head', 0);
  const camera = { ...initialModelCamera(), yaw: .6, pitch: -.4, zoom: 1.3 }, matrix = sceneMatrix(nodes, camera, .8);
  for (const node of nodes) { const [x,y] = projectPoint(node.center, matrix); assert.equal(pickBlock(nodes, matrix, x,y)?.id, node.id); }
  assert.equal(pickBlock(nodes, matrix, 100,100), null);
});

test('a score step joins query and key inputs; grouped projections are parallel operations', () => {
  assert.deepEqual(modelConnections(modelScene(llama, 'head', 0), 'scores'), [['q','scores'],['k','scores'],['scores','v']]);
  assert.deepEqual(modelConnections(modelScene(llama, 'layer', 0), 'q'), [['norm','q']]);
  assert.deepEqual(modelConnections(modelScene(llama, 'model', 0), 'layer-2'), [['layer-1','layer-2']]);
  assert.deepEqual(modelConnections(modelScene(llama, 'model', 0), 'layer-0'), [['embedding','layer-0']]);
  assert.deepEqual(modelConnections(modelScene(llama, 'model', 0), 'embedding'), [['embedding','layer-0']]);
  assert.deepEqual(modelConnections(modelScene(llama, 'model', 0), 'logits'), [['layer-31','logits']]);
});

test('embedding and vocabulary blocks bracket the stack and retain shapes from each model specification', () => {
  for (const spec of [tiny, llama]) {
    const blocks = modelScene(spec, 'model', 0);
    const embedding = blocks.find(block => block.id === 'embedding')!, logits = blocks.find(block => block.id === 'logits')!;
    assert.deepEqual(embedding.shape, [spec.vocab, spec.hidden]);
    assert.deepEqual(logits.shape, [spec.hidden, spec.vocab]);
    assert.equal(embedding.layer, 0); assert.equal(logits.layer, spec.layers - 1);
    for (const block of blocks.filter(block => block.id.startsWith('layer-'))) {
      assert.ok(embedding.center[1] < block.center[1] && block.center[1] < logits.center[1]);
      assert.deepEqual(block.shape, [spec.example.tokens, spec.hidden]);
    }
    assert.ok(blocks.find(block => block.id === 'layer-0')!.center[1] < blocks.find(block => block.id === 'layer-1')!.center[1]);
    for (const target of ['embedding', 'logits'] as const) for (const view of ['model', 'layer', 'head'] as const) {
      assert.deepEqual(modelScene(spec, view, 0, target).find(block => block.kind === target)!.shape, target === 'embedding' ? embedding.shape : logits.shape);
    }
  }
});

test('the score product transposes K and projects a query row, key column and single causal score cell', () => {
  for (const spec of [tiny, llama]) {
    const blocks = modelScene(spec, 'head', 0, 'scores');
    const query = blocks.find(block => block.id === 'q')!, key = blocks.find(block => block.id === 'k')!, scores = blocks.find(block => block.id === 'scores')!;
    assert.deepEqual(query.shape, [spec.example.tokens, spec.headDim]);
    assert.deepEqual(key.shape, [spec.headDim, spec.example.tokens]);
    assert.deepEqual(scores.shape, [spec.example.tokens, spec.example.tokens]);
    assert.match(key.label, /Kᵀ/);
    assert.deepEqual(modelScene(spec, 'head', 0, 'k').find(block => block.id === 'k')!.shape, [spec.example.tokens, spec.headDim]);
    for (const block of blocks) assert.ok(Math.abs(block.size[0] / block.size[1] - block.shape[1] / block.shape[0]) < 1e-10);
    for (const yaw of [-.45, .6]) {
      const matrix = sceneMatrix(blocks, { ...initialModelCamera(), yaw }, 1.5);
      for (const block of [query, key, scores]) {
        const face = projectRegion(block, matrix), cell = projectRegion(block, matrix, 3, 1, 1, 1);
        const centroid = cell.reduce((sum, point) => [sum[0] + point[0] / 4, sum[1] + point[1] / 4], [0,0]);
        const expected = projectPoint([block.center[0] + (1.5 / block.shape[1] - .5) * block.size[0], block.center[1] + (.5 - 3.5 / block.shape[0]) * block.size[1], block.center[2] + block.size[2] / 2], matrix);
        assert.ok(Math.abs(centroid[0] - (expected[0] + 1) * 50) < 1e-6);
        assert.ok(Math.abs(centroid[1] - (1 - expected[1]) * 50) < 1e-6);
        const faceWidth = Math.hypot(face[1][0] - face[0][0], face[1][1] - face[0][1]);
        const cellWidth = Math.hypot(cell[1][0] - cell[0][0], cell[1][1] - cell[0][1]);
        assert.ok(Math.abs(cellWidth / faceWidth - 1 / block.shape[1]) < 1e-10);
      }
      assert.equal(projectRegion(query, matrix, 3, 0, 1).length, 4);
      assert.equal(projectRegion(key, matrix, 0, 1, key.shape[0], 1).length, 4);
    }
    assert.notEqual(exampleValue(spec, 'scores', 3, 1, 0), null);
  }
});

test('the scene exposes shape labels on its blocks and separate product inputs with one result cell', () => {
  for (const target of ['embedding', 'logits', 'scores'] as const) {
    const scene = target === 'scores' ? 'head' : 'model';
    const blocks = modelScene(llama, scene, 0, target);
    const markup = renderToStaticMarkup(createElement(ModelScene, { blocks, selected: target, onSelect: () => {}, play: 0, scene,
      score: target === 'scores' ? modelScore(llama, 0) : undefined }));
    const shape = target === 'embedding' ? '128,256 × 4,096' : target === 'logits' ? '4,096 × 128,256' : '11 × 11';
    assert.ok(markup.includes(`data-label="${target}" data-block="${target}" data-shape="${shape}" data-selected="true"`));
    assert.ok(markup.includes(`<strong>${shape}</strong>`));
    if (target === 'embedding') assert.match(markup, /data-product="token-row"/);
    if (target === 'scores') {
      assert.match(markup, /data-shape="128 × 11"/);
      assert.match(markup, /data-product="q-source"/); assert.match(markup, /data-product="k-source"/);
      assert.equal(markup.match(/data-product="cell"/g)?.length, 1);
      assert.match(markup, /data-filled="false"/);
    }
  }
});

test('the grid follows the score face under rotation, zoom and a narrow or wide camera', () => {
  for (const spec of [tiny, llama]) for (const aspect of [.5, 1.5]) for (const yaw of [-.45, .6]) {
    const blocks = modelScene(spec, 'head', 0, 'scores'), scores = blocks.find(block => block.id === 'scores')!;
    const matrix = sceneMatrix(blocks, { ...initialModelCamera(), yaw, zoom: 1.2 }, aspect);
    const face = projectRegion(scores, matrix);
    assert.equal(sceneSelectionStyle(scores, 'scores'), 'outline');
    assert.equal(sceneSelectionStyle(scores, 'q'), 'none');
    assert.equal(sceneSelectionStyle(blocks.find(block => block.id === 'q')!, 'q'), 'fill');
    for (const cell of modelScore(spec, 0).cells) {
      const actual = faceRegion(face, scores.shape, cell.row, cell.col);
      const expected = projectRegion(scores, matrix, cell.row, cell.col, 1, 1);
      for (let i = 0; i < 4; i++) for (let axis = 0; axis < 2; axis++) assert.ok(Math.abs(actual[i][axis] - expected[i][axis]) < 1e-6);
    }
  }
});

test('the scene renders an outlined causal grid and reserves all grid counts and values before reveal during both plays', () => {
  for (const spec of [tiny, llama]) for (const mode of ['cell', 'row'] as const) for (const play of [0, 1, 2]) {
    const blocks = modelScene(spec, 'head', 0, 'scores'), score = modelScore(spec, 0);
    const props = { blocks, selected: 'scores', onSelect: () => {}, play, playMode: mode, scene: 'head', score };
    const markup = renderToStaticMarkup(createElement(ModelScene, props));
    assert.equal(markup.match(/data-score-cell=/g)?.length, 121);
    assert.equal(markup.match(/data-masked="true" data-empty="true" data-filled="false"/g)?.length, 55);
    assert.match(markup, /data-product="selected-block" data-selection-style="outline"/);
    assert.match(markup, /future tokens: masked/);
    assert.match(markup, /Score \[token 4, token 2\]/);
    assert.doesNotMatch(markup, /Indices start at zero/);
    if (mode === 'row') {
      assert.match(markup, /aria-label="Filled scores in row 4"/);
      assert.equal(markup.match(/data-score-value=/g)?.length, 4);
      for (const cell of score.cells.filter(cell => cell.row === 3 && cell.col <= 3)) assert.ok(markup.includes(`[token 4, token ${ordinal(cell.col)}] = ${cell.value!.toFixed(2)}`));
      assert.ok(markup.includes('data-row="0" data-col="0"'), 'machine-readable cell coordinates remain zero-based');
    }
    const hidden = renderToStaticMarkup(createElement(ModelScene, { ...props, hiddenShape: [11, 11] }));
    assert.match(hidden, /data-label="scores" data-block="scores" data-shape="\? × \?"/);
    assert.doesNotMatch(hidden, /data-score-cell=|data-score-value=|data-product="cell"|Score \[|11 × 11/);
    // A matching shape or its transpose stays hidden when a prediction targets an input instead.
    for (const hiddenShape of [[11, spec.headDim], [spec.headDim, 11]]) {
      const hiddenInput = renderToStaticMarkup(createElement(ModelScene, { ...props, hiddenShape }));
      assert.match(hiddenInput, /data-label="q" data-block="q" data-shape="\? × \?"/);
      assert.match(hiddenInput, /data-label="k" data-block="k" data-shape="\? × \?"/);
      assert.doesNotMatch(hiddenInput, /data-score-cell=|data-score-value=|data-product="cell"/);
    }
  }
});

test('native model blocks validate authored steps, preserve feedback gates, and are readable by the client', () => {
  const block = { type: 'model3d', id: 'model', title: 'Explore the network', model: 'llama-3.1-8b', layout: 'lesson', steps: defaultModelSteps(llama) };
  const doc = { schema: 'master-board.document/1', lang: 'en', blocks: [block] };
  const validated = validateNativeDocument(doc, new Set(), new Set());
  assert.equal(BLOCK_TYPES.has('model3d'), true);
  assert.equal(nativeDocumentOf({ document: validated } as ArtifactDetail), validated);
  assert.match(nativeDocumentExcerpt(validated)!, /Compare token positions/);
  const locked = validateNativeDocument({ ...doc, blocks: [{ ...block, requiresFeedbackFor: 'q' }] }, new Set(), new Set(['q']));
  assert.equal(nativeDocumentExcerpt(locked), '');
  assert.match(nativeDocumentExcerpt(locked, 20000, new Set(['q']))!, /Explore the network/);
  const invalid = (changes: object) => assert.throws(() => validateNativeDocument({ ...doc, blocks: [{ ...block, ...changes }] }, new Set(), new Set()));
  invalid({ model: 'remote-model' }); invalid({ steps: [] }); invalid({ steps: [block.steps[0],block.steps[0]] });
  invalid({ steps: [{ ...block.steps[0], layer: 32 }] }); invalid({ steps: [{ ...block.steps[0], head: 32 }] });
  invalid({ steps: [{ ...block.steps[0], target: 'unknown' }] }); invalid({ url: 'https://example.invalid' });
  const hiddenStep = { ...block.steps[0], head: 5, hides: ['kvHead', 'value'] };
  const declared = validateNativeDocument({ ...doc, blocks: [{ ...block, steps: [hiddenStep] }] }, new Set(), new Set());
  const modelBlock = declared.blocks[0]; assert.equal(modelBlock.type, 'model3d');
  if (modelBlock.type === 'model3d') assert.deepEqual(modelBlock.steps, [hiddenStep]);
  invalid({ steps: [{ ...block.steps[0], hides: ['unknown'] }] });
  invalid({ steps: [{ ...block.steps[0], hides: 'kvHead' }] });
});

test('a Tutor question retains bounded model context, deduplicates retries and returns only its matching reply', async () => {
  const store = new BoardStore(':memory:'); let prompt = '', calls = 0;
  const roles = new PersonalAgentRuntime(store.db, [{ role: 'tutor', directory: '/synthetic' }, { role: 'coach', directory: '/synthetic' }], async input => {
    calls++; prompt = personalAgentPrompt(input); return { nativeId: input.nativeId, text: 'A synthetic explanation.' };
  }, { enabled: true, autoPump: false });
  try {
    const model3d: ModelExplorerContext = { lessonId: 'Lesson.1', step: 'scores', block: 'scores', model: 'llama-3.1-8b', layer: 31, head: 31 };
    const input = { requestId: randomUUID(), text: 'Why is the matrix square?', model3d };
    const receipt = roles.humanMessage('tutor', input);
    assert.deepEqual(receipt.payload.model3d, model3d); assert.equal(roles.humanMessage('tutor', input).id, receipt.id);
    assert.equal(modelExplorerReply(roles.snapshot('tutor'), receipt.id).state, 'waiting');
    await roles.pump('tutor');
    assert.equal(calls, 1); assert.match(prompt, /"lessonId":"Lesson.1"/);
    assert.deepEqual(modelExplorerReply(roles.snapshot('tutor'), receipt.id), { state: 'completed', text: 'A synthetic explanation.' });
    assert.equal(modelExplorerReply(roles.snapshot('tutor'), 'unrelated-event').state, 'waiting');
    assert.throws(() => roles.humanMessage('coach', { ...input, requestId: randomUUID() }), /PERSONAL_INVALID_EVENT/);
    assert.throws(() => roles.humanMessage('tutor', { ...input, model3d: { ...model3d, head: 32 } }));
    assert.throws(() => roles.humanMessage('tutor', { ...input, model3d: { ...model3d, layer: -1 } }));
    assert.throws(() => roles.humanMessage('tutor', { ...input, text: 'Different' }), /PERSONAL_EVENT_CONFLICT/);
    assert.equal(ModelExplorerContextSchema.safeParse({ ...model3d, privateDraft: 'not allowed' }).success, false);
    const running = roles.snapshot('tutor'); running.runs[0].status = 'running';
    assert.equal(modelExplorerReply(running, receipt.id).state, 'running');
    running.runs[0].status = 'uncertain'; assert.equal(modelExplorerReply(running, receipt.id).state, 'unavailable');
  } finally { await roles.shutdown(); store.close(); }
});

test('the real Hono message route accepts model metadata only for the Tutor, without starting a job', async () => {
  const store = new BoardStore(':memory:'); let calls = 0;
  const roles = new PersonalAgentRuntime(store.db, [{ role: 'tutor', directory: '/synthetic' }, { role: 'coach', directory: '/synthetic' }], async input => {
    calls++; return { nativeId: input.nativeId, text: 'Synthetic route reply.' };
  }, { enabled: true, autoPump: false });
  const service = new BoardService({ home: '/unused', dataDir: '/unused', port: 47831, config: { sessionRoots: [] }, demo: true }, store);
  Object.assign(service, { personalAgents: roles });
  const app = createApi(service);
  const headers = { Origin: 'http://127.0.0.1:5176', 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' };
  const input = { requestId: randomUUID(), text: 'Explain this selected block.', model3d: { lessonId: 'lesson', step: 'scores', block: 'scores', model: 'llama-3.1-8b', layer: 0, head: 0 } };
  const post = (role: string, body: unknown) => app.request(`/api/personal-agents/${role}/messages`, { method: 'POST', headers, body: JSON.stringify(body) });
  try {
    const response = await post('tutor', input); assert.equal(response.status, 202);
    const receipt = await response.json(); assert.deepEqual(receipt.payload.model3d, input.model3d);
    assert.equal((await (await post('tutor', input)).json()).id, receipt.id); assert.equal(calls, 0);
    assert.equal((await post('coach', { ...input, requestId: randomUUID() })).status, 400);
    assert.equal((await post('tutor', { ...input, model3d: { ...input.model3d, head: 32 } })).status, 400);
    const rejected = await app.request('/api/personal-agents/tutor/messages', { method: 'POST', headers: { ...headers, Origin: 'https://example.invalid' }, body: JSON.stringify(input) });
    assert.equal(rejected.status, 403); assert.equal(calls, 0);
    await roles.pump('tutor'); assert.equal(calls, 1);
    assert.equal(modelExplorerReply(roles.snapshot('tutor'), receipt.id).text, 'Synthetic route reply.');
  } finally { await roles.shutdown(); store.close(); }
});

test('a hidden shape also hides its transpose', async () => {
  const { modelShapeLabel } = await import('../shared/model-explorer');
  assert.equal(modelShapeLabel([128, 11], [11, 128]), '? × ?', 'Kᵀ gives K away');
  assert.equal(modelShapeLabel([11, 128], [11, 128]), '? × ?');
  assert.equal(modelShapeLabel([11, 11], [11, 128]), '11 × 11');
  assert.equal(modelShapeLabel([128, 11]), '128 × 11', 'nothing hidden after reveal');
});
