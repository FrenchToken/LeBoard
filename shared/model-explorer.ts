import tiny from './model-specs/tiny-gpt.json';
import llama from './model-specs/llama-3.1-8b.json';
import type { PersonalAgentSnapshot } from './personal-agents';

export const MODEL_IDS = ['tiny-gpt', 'llama-3.1-8b'] as const;
export type ModelId = typeof MODEL_IDS[number];
export const MODEL_VIEWS = ['model', 'layer', 'head'] as const;
export type ModelView = typeof MODEL_VIEWS[number];
export const TENSOR_KINDS = ['embedding', 'norm', 'q', 'k', 'v', 'scores', 'output', 'mlp-up', 'mlp-gate', 'mlp-down', 'residual', 'logits'] as const;
export type TensorKind = typeof TENSOR_KINDS[number];
export interface ModelSpec {
  id: string; name: string; architecture: string; layers: number; queryHeads: number; kvHeads: number;
  hidden: number; headDim: number; intermediate: number; vocab: number; context: number; norm: string; mlp: string;
  example: { tokens: number; cacheTokens: number; bytesPerValue: number; sliceSize: number; seed: number; period: number; divisor: number };
  source: string; sourceUrl: string;
}
export const MODEL_SPECS: Readonly<Record<ModelId, ModelSpec>> = { 'tiny-gpt': tiny, 'llama-3.1-8b': llama };

/** Convert an array index only where a person reads a position. Data stays zero-based. */
export const ordinal = (index: number) => index + 1;

export const MODEL_STEP_HIDES = ['shape', 'kvHead', 'value'] as const;
export type ModelStepHide = typeof MODEL_STEP_HIDES[number];
export interface ModelStep {
  id: string; title: string; text: string; target: TensorKind; view: ModelView;
  layer?: number; head?: number; prediction?: string;
  hides?: ModelStepHide[];
}
/** Explicit fields replace the defaults. Legacy predictions reserve every answer-bearing field. */
export function modelStepHides(step: ModelStep, revealed = false): readonly ModelStepHide[] {
  return revealed ? [] : step.hides ?? (step.prediction ? MODEL_STEP_HIDES : []);
}
/** Indices are zero-based; visible labels are one-based. No answers or drafts travel in this context. */
export interface ModelExplorerContext {
  lessonId: string; step: string; block: TensorKind; model: ModelId; layer: number; head: number;
}
export interface ModelTensor { kind: TensorKind; name: string; shape: [number, number]; operation: string }
export const shapeText = (shape: readonly number[]) => shape.map(n => n.toLocaleString('en-US')).join(' × ');

/** Mask every matching shape, including peers that would give the prediction away. */
/** A label never gives away a hidden answer: the same shape, or its transpose (K 11 × 128 and Kᵀ 128 × 11), reads "? × ?". */
export function modelShapeLabel(shape: readonly number[], hiddenShape?: readonly number[]): string {
  if (!hiddenShape || hiddenShape.length !== shape.length) return shapeText(shape);
  const same = shape.every((size, i) => size === hiddenShape[i]);
  const transposed = shape.length === 2 && shape[0] === hiddenShape[1] && shape[1] === hiddenShape[0];
  return same || transposed ? '? × ?' : shapeText(shape);
}

/** Row-vector convention: X[T, C] × W[C, out]. All dimensions come from the bundled spec. */
export function modelTensors(spec: ModelSpec, view: ModelView): ModelTensor[] {
  const T = spec.example.tokens, C = spec.hidden, D = spec.headDim, F = spec.intermediate;
  const head = view === 'head', Q = head ? D : spec.queryHeads * D, KV = head ? D : spec.kvHeads * D;
  return [
    { kind: 'embedding', name: 'Token embedding', shape: [spec.vocab, C], operation: 'A token ID selects a row of the embedding table.' },
    { kind: 'norm', name: spec.norm, shape: [T, C], operation: `Normalize each token across its hidden channels. The learned scale has shape ${shapeText([C])}.` },
    { kind: 'q', name: head ? 'Query (Q)' : 'Query weights (Wq)', shape: head ? [T, D] : [C, Q], operation: `X[${shapeText([T, C])}] × Wq[${shapeText([C, Q])}] → Q[${shapeText([T, Q])}].` },
    { kind: 'k', name: head ? 'Key (K)' : 'Key weights (Wk)', shape: head ? [T, D] : [C, KV], operation: `X[${shapeText([T, C])}] × Wk[${shapeText([C, KV])}] → K[${shapeText([T, KV])}].` },
    { kind: 'v', name: head ? 'Value (V)' : 'Value weights (Wv)', shape: head ? [T, D] : [C, KV], operation: `X[${shapeText([T, C])}] × Wv[${shapeText([C, KV])}] → V[${shapeText([T, KV])}].` },
    { kind: 'scores', name: 'Attention scores', shape: [T, T], operation: `Q[${shapeText([T, D])}] × Kᵀ[${shapeText([D, T])}] / √${D}. Each row asks about every key token. Future columns are masked.` },
    { kind: 'output', name: 'Attention output weights', shape: [C, C], operation: `Joined heads[${shapeText([T, C])}] × Wo[${shapeText([C, C])}] → [${shapeText([T, C])}].` },
    { kind: 'mlp-up', name: 'Feed-forward up weights', shape: [C, F], operation: `X[${shapeText([T, C])}] × Wup[${shapeText([C, F])}] → [${shapeText([T, F])}].` },
    ...(spec.architecture === 'llama' ? [{ kind: 'mlp-gate' as const, name: 'Feed-forward gate weights', shape: [C, F] as [number, number], operation: `${spec.mlp} multiplies a gated branch by the up branch, element by element.` }] : []),
    { kind: 'mlp-down', name: 'Feed-forward down weights', shape: [F, C], operation: `Hidden branch[${shapeText([T, F])}] × Wdown[${shapeText([F, C])}] → [${shapeText([T, C])}].` },
    { kind: 'residual', name: 'Residual stream', shape: [T, C], operation: `Add the attention result to its input, then the feed-forward result to its input. Both sums keep shape ${shapeText([T, C])}.` },
    { kind: 'logits', name: 'Vocabulary output weights', shape: [C, spec.vocab], operation: `Final hidden states[${shapeText([T, C])}] × W[${shapeText([C, spec.vocab])}] → logits[${shapeText([T, spec.vocab])}].` },
  ];
}

export function defaultModelSteps(spec: ModelSpec): ModelStep[] {
  return [
    { id: 'stack', title: 'Follow the layer stack', target: 'residual', view: 'model', text: `An embedding turns token IDs into rows of ${spec.hidden.toLocaleString('en-US')} channels. The stream passes through ${spec.layers} layers, then reaches the vocabulary output.` },
    { id: 'embedding', title: 'Look up a token', target: 'embedding', view: 'model', text: `A token ID selects one row of the ${shapeText([spec.vocab, spec.hidden])} embedding table. That row enters the first layer.` },
    { id: 'queries', title: 'Make queries, keys and values', target: 'q', view: 'layer', text: `Each layer projects the same stream into queries, keys and values. A query head has ${spec.headDim} channels.`, prediction: 'Predict the shape of the query weight matrix.', hides: ['shape', 'value'] },
    { id: 'scores', title: 'Compare token positions', target: 'scores', view: 'head', text: 'Each query compares with each key. The row is a query position. The column is a key position.', prediction: 'Predict the score matrix shape. Why does the causal mask hide future columns?', hides: ['shape', 'value'] },
    { id: 'values', title: 'Mix values', target: 'v', view: 'head', text: 'Apply a softmax to the unmasked scores. Its row weights mix the value rows. Join the query heads, then project the result.' },
    { id: 'feed-forward', title: 'Transform each token', target: 'mlp-up', view: 'layer', text: `The ${spec.mlp} feed-forward network expands the channels, then projects them back. Residual additions preserve the stream shape.` },
    ...(spec.kvHeads < spec.queryHeads ? [{ id: 'cache', title: 'Keep keys and values', target: 'k' as const, view: 'layer' as const, text: `The key/value cache keeps past keys and values during decoding. ${spec.queryHeads / spec.kvHeads} query heads share each key/value head.`, prediction: `Predict the cache saving at ${spec.example.cacheTokens.toLocaleString('en-US')} tokens compared with one key/value head per query head.`, hides: ['shape', 'value'] as ModelStepHide[] }] : []),
    { id: 'logits', title: 'Project to the vocabulary', target: 'logits', view: 'model', layer: spec.layers - 1, text: `The ${shapeText([spec.hidden, spec.vocab])} output matrix maps each final hidden row to vocabulary scores, called logits.` },
  ];
}

export function kvMemory(spec: ModelSpec, tokens = spec.example.cacheTokens) {
  if (!Number.isInteger(tokens) || tokens < 1 || tokens > spec.context) throw Error('Token count exceeds the model context.');
  const perHead = 2 * spec.layers * tokens * spec.headDim * spec.example.bytesPerValue;
  const grouped = perHead * spec.kvHeads, full = perHead * spec.queryHeads;
  return { grouped, full, saved: full - grouped, percent: (1 - grouped / full) * 100, queriesPerKV: spec.queryHeads / spec.kvHeads };
}

/** Small, deterministic teaching values, never claimed to be pretrained model weights or a forward pass. */
export function exampleValue(spec: ModelSpec, kind: TensorKind, row: number, col: number, head: number, view: ModelView = 'head'): number | null {
  const sample = (r: number, c: number, salt: number) => ((spec.example.seed + r * spec.example.seed + c + salt) % spec.example.period - Math.floor(spec.example.period / 2)) / spec.example.divisor;
  const kvHead = Math.floor(head / (spec.queryHeads / spec.kvHeads));
  if (kind !== 'scores') {
    const channelHead = view !== 'head' ? 0 : kind === 'k' || kind === 'v' ? kvHead : head;
    return sample(row, col, channelHead + TENSOR_KINDS.indexOf(kind));
  }
  if (col > row) return null;
  let dot = 0;
  for (let channel = 0; channel < spec.headDim; channel++) dot += sample(row, channel, head + TENSOR_KINDS.indexOf('q')) * sample(col, channel, kvHead + TENSOR_KINDS.indexOf('k'));
  return dot / Math.sqrt(spec.headDim);
}

export interface ModelScoreCell { row: number; col: number; value: number | null }
export interface ModelScore {
  row: number; col: number; value: number; channels: number; cells: ModelScoreCell[];
}

/** The scene and row play use the same causal values as the inspector. */
export function modelScore(spec: ModelSpec, head: number): ModelScore {
  const tokens = spec.example.tokens, row = Math.min(3, tokens - 1), col = Math.min(1, row);
  const cells = Array.from({ length: tokens * tokens }, (_, index) => {
    const row = Math.floor(index / tokens), col = index % tokens;
    return { row, col, value: exampleValue(spec, 'scores', row, col, head) };
  });
  return { row, col, value: cells[row * tokens + col].value!, channels: spec.headDim, cells };
}

export type ExplorerReply = { state: 'waiting' | 'running' | 'completed' | 'unavailable'; text: string };
/** Never show the Tutor's latest answer unless this exact event belongs to that run. */
export function modelExplorerReply(snapshot: PersonalAgentSnapshot, eventId: string): ExplorerReply {
  const event = snapshot.events.find(event => event.id === eventId);
  const run = snapshot.runs.find(run => run.id === event?.runId && run.eventIds.includes(eventId));
  if (run?.status === 'completed') return { state: 'completed', text: run.reply };
  if (run?.status === 'running' || run?.status === 'retrying') return { state: 'running', text: 'The Tutor is preparing your reply.' };
  if (run || snapshot.status === 'disabled' || snapshot.status === 'unavailable' || snapshot.status === 'uncertain') return { state: 'unavailable', text: 'The Tutor could not finish. Open the Tutor chat to continue.' };
  if (snapshot.status === 'manual' || snapshot.status === 'held') return { state: 'waiting', text: 'Your question is saved. The Tutor is waiting for its conversation.' };
  return { state: 'waiting', text: 'Your question is saved. Waiting for the Tutor.' };
}
