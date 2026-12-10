import { modelTensors, ordinal, type ModelSpec, type ModelView, type TensorKind } from '../../shared/model-explorer';

export interface SceneBlock { id: string; label: string; shape: [number, number]; layer: number; kind: TensorKind; center: [number, number, number]; size: [number, number, number] }
export interface ModelCamera { yaw: number; pitch: number; zoom: number; focus: [number, number, number] }
export const initialModelCamera = (): ModelCamera => ({ yaw: -.45, pitch: .2, zoom: 1, focus: [0,0,0] });

export type ScorePlay = 'cell' | 'row';
export const SCORE_PHASE_MS = { hold: 600, travel: 800, fill: 600 } as const;
const SCORE_CELL_MS = SCORE_PHASE_MS.hold + SCORE_PHASE_MS.travel + SCORE_PHASE_MS.fill;
const SCORE_ROW_PHASE_MS = { hold: 0, travel: 300, fill: 200 } as const;
const SCORE_ROW_CELL_MS = SCORE_ROW_PHASE_MS.travel + SCORE_ROW_PHASE_MS.fill;

/** Teach the first product in full, then land each remaining causal product in 500 ms. */
export function scorePlayback(elapsed: number, mode: ScorePlay, row = 3, col = 1, reducedMotion = false) {
  const duration = SCORE_CELL_MS + (mode === 'row' ? row * SCORE_ROW_CELL_MS : 0);
  const time = reducedMotion ? duration : Math.max(0, Math.min(elapsed, duration));
  const complete = time === duration;
  const column = mode === 'row' ? Math.min(row, time < SCORE_CELL_MS ? 0 : 1 + Math.floor((time - SCORE_CELL_MS) / SCORE_ROW_CELL_MS)) : col;
  const fast = mode === 'row' && column > 0;
  const phases = fast ? SCORE_ROW_PHASE_MS : SCORE_PHASE_MS;
  const local = complete ? phases.hold + phases.travel + phases.fill : fast ? (time - SCORE_CELL_MS) % SCORE_ROW_CELL_MS : time;
  const phase = complete ? 'complete' : local < phases.hold ? 'hold' : local < phases.hold + phases.travel ? 'travel' : 'fill';
  const filled = mode === 'row' ? Array.from({ length: column + (local >= phases.hold + phases.travel ? 1 : 0) }, (_, col) => col)
    : local >= phases.hold + phases.travel ? [col] : [];
  return { phase, column, filled, progress: time / duration, travel: Math.max(0, Math.min(1, (local - phases.hold) / phases.travel)) };
}

export function sceneSelectionStyle(block: SceneBlock, selected: string): 'none' | 'outline' | 'fill' {
  return block.id !== selected ? 'none' : block.kind === 'scores' ? 'outline' : 'fill';
}

export interface SceneLabel { id: string; left: number; top: number; width: number; height: number; below?: boolean }
export interface LabelBox { id: string; left: number; top: number; width: number; height: number }

/** Place measured labels near their blocks. A shelf layout handles crowded or edge-on views. */
export function layoutSceneLabels(labels: SceneLabel[], width: number, height: number): { boxes: LabelBox[]; minHeight: number } {
  const margin = 8, gap = 6;
  if (!labels.length) return { boxes: [], minHeight: 0 };
  const ordered = [...labels].sort((a, b) => a.top - b.top || a.left - b.left);
  const widest = Math.max(...labels.map(label => label.width));
  const columns = Math.max(1, Math.floor((width - margin * 2 + gap) / (widest + gap)));
  const rowHeights = Array.from({ length: Math.ceil(labels.length / columns) }, (_, row) => Math.max(...ordered.slice(row * columns, (row + 1) * columns).map(label => label.height)));
  const minHeight = margin * 2 + rowHeights.reduce((sum, value) => sum + value, 0) + gap * (rowHeights.length - 1);
  const boxes: LabelBox[] = [];
  for (const label of ordered) {
    const maxX = Math.max(margin, width - margin - label.width), maxY = Math.max(margin, height - margin - label.height);
    const x = Math.max(margin, Math.min(maxX, label.left - label.width / 2));
    const y = Math.max(margin, Math.min(maxY, label.top + (label.below ? gap : -label.height - gap)));
    const xs = [x, margin, maxX, ...boxes.flatMap(box => [box.left - gap - label.width, box.left + box.width + gap])];
    const ys = [y, margin, maxY, ...boxes.flatMap(box => [box.top - gap - label.height, box.top + box.height + gap])];
    let nearest: LabelBox | undefined, distance = Infinity;
    for (const left of xs) for (const top of ys) {
      if (left < margin || left > maxX || top < margin || top > maxY) continue;
      const cost = (left - x) ** 2 + (top - y) ** 2;
      if (cost >= distance || boxes.some(box => left < box.left + box.width + gap && left + label.width + gap > box.left && top < box.top + box.height + gap && top + label.height + gap > box.top)) continue;
      nearest = { id: label.id, left, top, width: label.width, height: label.height }; distance = cost;
    }
    if (!nearest) break;
    boxes.push(nearest);
  }
  if (boxes.length === labels.length && height >= minHeight) return { boxes, minHeight };
  const rowGap = rowHeights.length > 1 ? Math.max(gap, (height - margin * 2 - rowHeights.reduce((sum, value) => sum + value, 0)) / (rowHeights.length - 1)) : 0;
  let top = margin;
  return { minHeight, boxes: ordered.map((label, index) => {
    const row = Math.floor(index / columns), col = index % columns;
    if (index && col === 0) top += rowHeights[row - 1] + rowGap;
    return { id: label.id, left: margin + (col + .5) * (width - margin * 2) / columns - label.width / 2, top, width: label.width, height: label.height };
  }) };
}

export function modelScene(spec: ModelSpec, view: ModelView, layer: number, selected?: TensorKind): SceneBlock[] {
  if (view === 'model') return [
    { id: 'embedding', label: 'Token embedding', shape: [spec.vocab, spec.hidden], layer: 0, kind: 'embedding', center: [0, -(spec.layers + 1) / 2 * .7, 0], size: [4.6, .28, 2.8] },
    ...Array.from({ length: spec.layers }, (_, i): SceneBlock => ({
      id: `layer-${i}`, label: `Layer ${ordinal(i)}`, shape: [spec.example.tokens, spec.hidden], layer: i, kind: 'residual',
      center: [0, (i - (spec.layers - 1) / 2) * .7, 0], size: [4, .24, 2.4],
    })),
    { id: 'logits', label: 'Vocabulary output', shape: [spec.hidden, spec.vocab], layer: spec.layers - 1, kind: 'logits', center: [0, (spec.layers + 1) / 2 * .7, 0], size: [4.6, .28, 2.8] },
  ];
  const kinds: TensorKind[] = view === 'head' ? ['q', 'k', 'v', 'scores']
    : ['norm', 'q', 'k', 'v', 'output', 'mlp-up', 'mlp-gate', 'mlp-down', 'residual'];
  const isolated = selected === 'embedding' || selected === 'logits';
  const tensors = modelTensors(spec, view).filter(tensor => isolated ? tensor.kind === selected : kinds.includes(tensor.kind));
  const scale = 2.3 / Math.max(...tensors.flatMap(tensor => tensor.shape));
  const product = view === 'head' && selected === 'scores';
  const productCenters: Record<string, [number, number, number]> = { q: [-1.65, 1.6, 0], k: [1.65, 1.6, 0], scores: [1.65, -1.6, 0], v: [-1.65, -1.6, 0] };
  return tensors.map((tensor, i): SceneBlock => {
    const shape: [number, number] = product && tensor.kind === 'k' ? [tensor.shape[1], tensor.shape[0]] : tensor.shape;
    // Keep the score matrix legible beside the long, narrow head matrices.
    const displayScale = product ? (tensor.kind === 'scores' ? 3.1 : 2.3) / Math.max(...shape) : scale;
    return {
      id: tensor.kind, label: product && tensor.kind === 'k' ? 'Transposed key (Kᵀ)' : tensor.name, shape, layer, kind: tensor.kind,
      center: product ? productCenters[tensor.kind] : [isolated ? 0 : (i % 3 - 1) * 3.1, (Math.floor((tensors.length - 1) / 3) / 2 - Math.floor(i / 3)) * 3.1, 0],
      // One linear scale for both matrix axes. Thickness only makes a flat matrix visible in 3D.
      size: [shape[1] * displayScale, shape[0] * displayScale, .09],
    };
  });
}

export type Matrix = Float32Array;
/** A step lights only its input/output edges. Q and K converge on scores; they are never a serial Q→K path. */
export function modelConnections(blocks: SceneBlock[], selected: string): [string, string][] {
  const ids = new Set(blocks.map(block => block.id));
  if (selected.startsWith('layer-') || selected === 'logits' && ids.has('layer-0')) {
    const at = blocks.findIndex(block => block.id === selected);
    return at > 0 ? [[blocks[at - 1].id, selected]] : [];
  }
  if (selected === 'embedding' && ids.has('layer-0')) return [['embedding', 'layer-0']];
  const pairs: [string, string][] = ids.has('scores') ? [['q','scores'], ['k','scores'], ['scores','v']]
    : [['norm','q'], ['norm','k'], ['norm','v'], ['mlp-up','mlp-down'], ['mlp-gate','mlp-down']];
  return pairs.filter(([from, to]) => ids.has(from) && ids.has(to) && (selected === from || selected === to));
}

export function multiply(a: Matrix, b: Matrix): Matrix {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) out[col * 4 + row] += a[k * 4 + row] * b[col * 4 + k];
  return out;
}

export function sceneMatrix(blocks: SceneBlock[], camera: ModelCamera, aspect: number): Matrix {
  const radius = Math.max(3, ...blocks.map(b => Math.hypot(...b.center) + Math.hypot(...b.size) / 2));
  const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw), cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
  const yaw = new Float32Array([cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1]);
  const pitch = new Float32Array([1, 0, 0, 0, 0, cp, sp, 0, 0, -sp, cp, 0, 0, 0, 0, 1]);
  const rotation = multiply(pitch, yaw);
  // Fit the projected faces to the canvas, with room for their labels.
  let extentX = .1, extentY = .1;
  for (const block of blocks) for (const x of [-.5, .5]) for (const y of [-.5, .5]) for (const z of [-.5, .5]) {
    const point = projectPoint([block.center[0] + x * block.size[0], block.center[1] + y * block.size[1], block.center[2] + z * block.size[2]], rotation);
    extentX = Math.max(extentX, Math.abs(point[0])); extentY = Math.max(extentY, Math.abs(point[1]));
  }
  const vertical = Math.max(extentY, extentX / aspect) * 1.18 / camera.zoom, horizontal = vertical * aspect;
  const projection = new Float32Array([1 / horizontal, 0, 0, 0, 0, 1 / vertical, 0, 0, 0, 0, -1 / (radius * 8), 0, 0, 0, 0, 1]);
  const translation = new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,-camera.focus[0],-camera.focus[1],-camera.focus[2],1]);
  return multiply(projection, multiply(rotation, translation));
}

export function projectPoint(point: readonly number[], matrix: Matrix): [number, number, number] {
  return [0, 1, 2].map(row => matrix[row] * point[0] + matrix[4 + row] * point[1] + matrix[8 + row] * point[2] + matrix[12 + row]) as [number, number, number];
}

/** A face region in row/column coordinates, projected with the same matrix as WebGL. */
export function projectRegion(block: SceneBlock, matrix: Matrix, row = 0, col = 0, rows = block.shape[0], cols = block.shape[1]): [number, number][] {
  return [[row, col], [row, col + cols], [row + rows, col + cols], [row + rows, col]].map(([r, c]) => {
    const [x, y] = projectPoint([block.center[0] + (c / block.shape[1] - .5) * block.size[0], block.center[1] + (.5 - r / block.shape[0]) * block.size[1], block.center[2] + block.size[2] / 2], matrix);
    return [(x + 1) * 50, (1 - y) * 50];
  });
}

/** Subdivide a projected face without recalculating the camera matrix for every cell. */
export function faceRegion(face: [number, number][], shape: readonly number[], row: number, col: number, rows = 1, cols = 1): [number, number][] {
  return [[row, col], [row, col + cols], [row + rows, col + cols], [row + rows, col]].map(([r, c]) => [0, 1].map(axis =>
    face[0][axis] + (face[1][axis] - face[0][axis]) * c / shape[1] + (face[3][axis] - face[0][axis]) * r / shape[0]) as [number, number]);
}

/** Hit-test the visible triangles, not overlapping bounding rectangles. Coordinates are in clip space. */
export function pickBlock(blocks: SceneBlock[], matrix: Matrix, x: number, y: number): SceneBlock | null {
  let hit: SceneBlock | null = null, nearest = Infinity;
  for (const block of blocks) for (let at = 0; at < CUBE.length; at += 18) {
    const vertices = [0, 6, 12].map(offset => projectPoint(block.center.map((c, i) => c + CUBE[at + offset + i] * block.size[i]), matrix));
    const [a, b, c] = vertices;
    const denominator = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(denominator) < 1e-12) continue;
    const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / denominator;
    const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / denominator;
    if (u < 0 || v < 0 || u + v > 1) continue;
    const depth = u * a[2] + v * b[2] + (1 - u - v) * c[2];
    if (depth < nearest) { nearest = depth; hit = block; }
  }
  return hit;
}

// One cube shared by every instance. Vertex position followed by face normal.
const CUBE = (() => {
  const result: number[] = [];
  const faces = [
    [[-.5,-.5,.5],[.5,-.5,.5],[.5,.5,.5],[-.5,.5,.5],[0,0,1]],
    [[.5,-.5,-.5],[-.5,-.5,-.5],[-.5,.5,-.5],[.5,.5,-.5],[0,0,-1]],
    [[.5,-.5,.5],[.5,-.5,-.5],[.5,.5,-.5],[.5,.5,.5],[1,0,0]],
    [[-.5,-.5,-.5],[-.5,-.5,.5],[-.5,.5,.5],[-.5,.5,-.5],[-1,0,0]],
    [[-.5,.5,.5],[.5,.5,.5],[.5,.5,-.5],[-.5,.5,-.5],[0,1,0]],
    [[-.5,-.5,-.5],[.5,-.5,-.5],[.5,-.5,.5],[-.5,-.5,.5],[0,-1,0]],
  ];
  for (const face of faces) for (const index of [0,1,2,0,2,3]) result.push(...face[index], ...face[4]);
  return new Float32Array(result);
})();

// GLSL ES 3.00 reserves the word `active`: the per-instance flag is named isSelected.
const VERTEX = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 center;
layout(location=3) in vec3 size;
layout(location=4) in float isSelected;
uniform mat4 matrix;
out float selected;
out float shade;
void main(){ gl_Position=matrix*vec4(center+position*size,1.0); selected=isSelected; shade=0.82+0.18*max(0.0,dot(normal,normalize(vec3(0.3,0.7,1.0)))); }`;
const FRAGMENT = `#version 300 es
precision mediump float;
in float selected;
in float shade;
uniform vec3 neutral;
uniform vec3 accent;
out vec4 color;
void main(){ color=vec4(mix(neutral,accent,selected)*shade,1.0); }`;

/** On-demand drawing; no idle animation loop, dependencies, network, or React state per frame. */
export function createModelRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, preserveDrawingBuffer: false });
  if (!gl) throw Error('WebGL is unavailable. Use the view and tensor controls below.');
  const shaders: WebGLShader[] = [], buffers: WebGLBuffer[] = [];
  let program: WebGLProgram | null = null, vao: WebGLVertexArrayObject | null = null;
  const dispose = () => { buffers.forEach(b => gl.deleteBuffer(b)); shaders.forEach(s => gl.deleteShader(s)); if (vao) gl.deleteVertexArray(vao); if (program) gl.deleteProgram(program); };
  try {
    const shader = (type: number, source: string) => {
      const shader = gl.createShader(type)!; shaders.push(shader); gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error('The model view could not load. Use the tensor controls below.');
      return shader;
    };
    program = gl.createProgram()!;
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX)); gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT)); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error('The model view could not load. Use the tensor controls below.');
    vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const buffer = () => { const b = gl.createBuffer()!; buffers.push(b); gl.bindBuffer(gl.ARRAY_BUFFER, b); return b; };
    buffer(); gl.bufferData(gl.ARRAY_BUFFER, CUBE, gl.STATIC_DRAW);
    for (const [location, offset] of [[0,0],[1,12]]) { gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 24, offset); }
    const instanceBuffer = buffer();
    for (const [location, count, offset] of [[2,3,0],[3,3,12],[4,1,24]]) { gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, count, gl.FLOAT, false, 28, offset); gl.vertexAttribDivisor(location, 1); }
    const matrixLocation = gl.getUniformLocation(program, 'matrix'), neutral = gl.getUniformLocation(program, 'neutral'), accent = gl.getUniformLocation(program, 'accent');
    let blocks: SceneBlock[] = [], active = '', matrix: Matrix = new Float32Array(16), drawnFrames = 0;
    return {
      setScene(next: SceneBlock[], selected: string) { blocks = next; active = selected; },
      draw(camera: ModelCamera, dark: boolean) {
        const ratio = Math.min(window.devicePixelRatio || 1, 2), width = Math.max(1, Math.round(canvas.clientWidth * ratio)), height = Math.max(1, Math.round(canvas.clientHeight * ratio));
        if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
        matrix = sceneMatrix(blocks, camera, width / height);
        gl.viewport(0, 0, width, height); gl.clearColor(0,0,0,0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST);
        gl.useProgram(program); gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(blocks.flatMap(b => [...b.center, ...b.size, sceneSelectionStyle(b, active) === 'fill' ? 1 : 0])), gl.DYNAMIC_DRAW);
        gl.uniformMatrix4fv(matrixLocation, false, matrix); gl.uniform3fv(neutral, dark ? [.53,.52,.49] : [.68,.66,.62]); gl.uniform3fv(accent, dark ? [.50,.65,.92] : [.23,.40,.69]);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, CUBE.length / 6, blocks.length);
        canvas.dataset.instances = String(blocks.length);
        canvas.dataset.frames = String(++drawnFrames);
        return blocks.map(block => {
          const [x,y] = projectPoint([block.center[0], block.center[1] + block.size[1] / 2, block.center[2] + block.size[2] / 2], matrix);
          const center = projectPoint(block.center, matrix);
          const row = Math.min(3, block.shape[0] - 1), col = Math.min(1, block.shape[1] - 1);
          const region = block.kind === 'q' || block.kind === 'embedding' ? projectRegion(block, matrix, row, 0, 1)
            : block.kind === 'k' ? projectRegion(block, matrix, 0, col, block.shape[0], 1) : projectRegion(block, matrix, row, col, 1, 1);
          return { id: block.id, left: (x + 1) * 50, top: (1 - y) * 50, flowX: (center[0] + 1) * 50, flowY: (1 - center[1]) * 50, region,
            face: projectRegion(block, matrix) };
        });
      },
      pick(x: number, y: number) { const rect = canvas.getBoundingClientRect(); return pickBlock(blocks, matrix, (x - rect.left) / rect.width * 2 - 1, 1 - (y - rect.top) / rect.height * 2); },
      dispose,
    };
  } catch (error) { dispose(); throw error; }
}
