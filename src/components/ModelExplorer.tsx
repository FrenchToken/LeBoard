import { Select } from './Select';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Model3DBlock } from '../../shared/native-documents';
import { defaultModelSteps, exampleValue, kvMemory, MODEL_IDS, MODEL_SPECS, modelExplorerReply, modelScore, modelStepHides, modelTensors, ordinal, shapeText, type ExplorerReply, type ModelExplorerContext, type ModelId, type ModelSpec, type ModelView, type TensorKind } from '../../shared/model-explorer';
import { modelScene, type SceneBlock, type ScorePlay } from '../lib/modelScene';
import { ModelScene } from './ModelScene';
import { Markdown } from './Markdown';
import { api } from '../api';
import { Link } from '../router';
import '../styles/model-explorer.css';

export function ModelExplorer({ block, lessonId }: { block: Model3DBlock; lessonId: string }) {
  const [model, setModel] = useState<ModelId>(block.model);
  return <section className="m3d" aria-label={block.title} lang="en" data-model={model}>
    <header className="m3d-header"><h3>{block.title}</h3>
      {block.steps ? <p>{MODEL_SPECS[model].name}</p> : <label>Model <Select aria-label="Model" value={model} onChange={event => setModel(event.target.value as ModelId)}>{MODEL_IDS.map(id => <option value={id} key={id}>{MODEL_SPECS[id].name}</option>)}</Select></label>}
    </header>
    <Explorer key={`${model}:${lessonId}`} block={block} lessonId={lessonId} model={model} />
  </section>;
}

function Explorer({ block, lessonId, model }: { block: Model3DBlock; lessonId: string; model: ModelId }) {
  const spec = MODEL_SPECS[model], id = useId();
  const steps = useMemo(() => block.steps ?? defaultModelSteps(spec), [block.steps, spec]);
  const [index, setIndex] = useState(0), [view, setView] = useState<ModelView>(block.view ?? steps[0].view);
  const [layer, setLayer] = useState(steps[0].layer ?? 0), [head, setHead] = useState(steps[0].head ?? 0);
  const [kind, setKind] = useState<TensorKind>(steps[0].target), [play, setPlay] = useState(0);
  const [playMode, setPlayMode] = useState<ScorePlay>('cell');
  const [rowPlaying, setRowPlaying] = useState(false), [skipToEnd, setSkipToEnd] = useState(0);
  const [revealed, setRevealed] = useState(false), [predictions, setPredictions] = useState<Record<string, string>>({});
  const step = steps[index];
  const hides = modelStepHides(step, revealed), showShape = !hides.includes('shape');
  // A counted slice or score grid would also disclose a reserved shape.
  const showValues = showShape && !hides.includes('value');
  // Use the lesson target and its view, never the currently selected block or view.
  const hiddenShape = useMemo(() => showShape ? undefined : modelTensors(spec, step.view).find(tensor => tensor.kind === step.target)?.shape, [showShape, spec, step]);
  const tensors = useMemo(() => modelTensors(spec, view), [spec, view]);
  const selected = tensors.find(tensor => tensor.kind === kind) ?? tensors[0];
  const blocks = useMemo(() => modelScene(spec, view, layer, kind), [spec, view, layer, kind]);
  const selectedId = view === 'model' && kind !== 'embedding' && kind !== 'logits' ? `layer-${layer}` : kind;
  const score = useMemo(() => {
    if (view !== 'head' || kind !== 'scores') return undefined;
    return modelScore(spec, head);
  }, [spec, view, kind, head]);
  const cache = kvMemory(spec);
  const changeStep = (next: number) => {
    const step = steps[next]; if (!step) return;
    setIndex(next); setRevealed(false); setKind(step.target); setView(step.view); setLayer(step.layer ?? 0); setHead(step.head ?? 0); setPlayMode('cell'); setPlay(value => value + 1);
  };
  const select = (selected: SceneBlock) => { setLayer(selected.layer); setKind(selected.kind); };
  const reveal = () => { setRevealed(true); setPlayMode('cell'); setPlay(value => value + 1); };
  const playStep = (mode: ScorePlay) => { setPlayMode(mode); setPlay(value => value + 1); };
  const context: ModelExplorerContext = { lessonId, step: step.id, block: kind, model, layer, head };
  const mib = (bytes: number) => (bytes / 2 ** 20).toLocaleString('en-US', { maximumFractionDigits: 3 });

  return <div className={`m3d-layout m3d-layout--${block.layout ?? 'lesson'}`} data-step={step.id} onKeyDown={event => {
    if ((event.target as HTMLElement).matches('input,textarea,select,button')) return;
    if (event.key === 'PageDown') { changeStep(index + 1); event.preventDefault(); }
    if (event.key === 'PageUp') { changeStep(index - 1); event.preventDefault(); }
  }}>
    <div className="m3d-lesson">
      <p className="m3d-meta">Step {ordinal(index)} of {steps.length}</p><h4>{step.title}</h4><p>{step.text}</p>
      {step.prediction && <form className="m3d-prediction" onSubmit={event => { event.preventDefault(); if (predictions[step.id]?.trim()) reveal(); }}><label htmlFor={`${id}-prediction`}>{step.prediction} <span>(optional)</span></label>
        <textarea id={`${id}-prediction`} value={predictions[step.id] ?? ''} onChange={event => setPredictions(values => ({ ...values, [step.id]: event.target.value }))} placeholder="Write your prediction." />
        <div className="m3d-step-controls"><button type="submit" disabled={!predictions[step.id]?.trim()}>Submit prediction</button>
          <button type="button" onClick={reveal}>Show me why</button></div>
        <p className="m3d-meta">Your prediction stays in this view. It is not graded.</p>
      </form>}
      <nav className="m3d-step-controls" aria-label="Lesson steps"><button type="button" disabled={index === 0} onClick={() => changeStep(index - 1)}>Previous</button>
        <button type="button" onClick={() => playStep('cell')}>Play step</button>
        {score && <button type="button" onClick={() => playStep('row')}>Fill row {ordinal(score.row)}</button>}
        {rowPlaying && score && showValues && <button type="button" onClick={() => setSkipToEnd(value => value + 1)}>Skip to end</button>}
        {!step.prediction && hides.length > 0 && <button type="button" onClick={reveal}>Show me why</button>}
        <button type="button" disabled={index === steps.length - 1} onClick={() => changeStep(index + 1)}>Next</button></nav>
      {showShape && <div className="m3d-explanation" role="status"><p>{selected.operation}</p>
        {step.id === 'cache' && showValues && <>
          <p>Key/value (KV) cache: {spec.kvHeads} KV heads serve {spec.queryHeads} query heads. Each KV head serves {cache.queriesPerKV} queries.</p>
          <p>At {spec.example.cacheTokens.toLocaleString('en-US')} tokens: {mib(cache.grouped)} MiB instead of {mib(cache.full)} MiB. Saving: {mib(cache.saved)} MiB ({cache.percent.toLocaleString('en-US')}%).</p>
          <p className="m3d-meta">Keys + values × layers × tokens × heads × channels × {spec.example.bytesPerValue} bytes. MiB means bytes divided by 2²⁰. Allocation overhead is excluded.</p>
        </>}
      </div>}
      <details className="m3d-spec"><summary>Model dimensions and source</summary>
        <dl>{Object.entries({ Layers: spec.layers, 'Query heads': spec.queryHeads, 'KV heads': spec.kvHeads, 'Hidden channels': spec.hidden, 'Head channels': spec.headDim, 'Feed-forward channels': spec.intermediate, Vocabulary: spec.vocab, Context: spec.context, 'Example tokens (T)': spec.example.tokens }).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value.toLocaleString('en-US')}</dd></div>)}</dl>
        <p>{spec.source}</p><a href={spec.sourceUrl} target="_blank" rel="noreferrer">Configuration reference</a>
      </details>
    </div>
    <div className="m3d-workspace">
      <div className="m3d-selectors">
        <label>View <Select aria-label="View" value={view} onChange={event => {
          const next = event.target.value as ModelView; setView(next);
          if (next === 'head' && !['q','k','v','scores'].includes(kind) || next === 'layer' && kind === 'scores') setKind('q');
        }}><option value="model">Whole model</option><option value="layer">One layer</option><option value="head">One head</option></Select></label>
        <label>Layer <Select aria-label="Layer" value={layer} onChange={event => setLayer(Number(event.target.value))}>{Array.from({ length: spec.layers }, (_, i) => <option key={i} value={i}>{ordinal(i)}</option>)}</Select></label>
        <label>Query head <Select aria-label="Query head" value={head} onChange={event => setHead(Number(event.target.value))}>{Array.from({ length: spec.queryHeads }, (_, i) => <option key={i} value={i}>{ordinal(i)}</option>)}</Select></label>
      </div>
      <ModelScene blocks={blocks} selected={selectedId} onSelect={select} play={play} playMode={playMode} skipToEnd={skipToEnd} onRowPlayChange={setRowPlaying} scene={view} hiddenShape={hiddenShape} score={showValues ? score : undefined} />
      <p className="m3d-meta">{view === 'model' ? `Schematic stack: ${spec.layers} layers. Tokens enter below and vocabulary scores leave above. Select a layer to inspect its tensors.` : 'Shapes show rows × columns. Matrices keep their aspect ratio; display scales can differ. Thickness is illustrative.'}</p>
      <p className="m3d-meta">Drag to rotate. Scroll or pinch to zoom. Arrow keys rotate; + and − zoom; [ and ] select. Page Up and Down change steps.</p>
      <label className="m3d-tensor-select">Tensor <Select aria-label="Tensor" value={kind} onChange={event => {
        const next = event.target.value as TensorKind; setKind(next);
        if (next === 'embedding' || next === 'logits') setView('model');
        else if (next === 'scores') setView('head');
        else if (view === 'model' || view === 'head' && !['q','k','v'].includes(next)) setView('layer');
      }}>{tensors.map(tensor => <option key={tensor.kind} value={tensor.kind}>{tensor.name}</option>)}</Select></label>
      <div className="m3d-inspector"><h4>{selected.name} {showShape && <span>{shapeText(selected.shape)}</span>}</h4>
        <p className="m3d-meta">Layer {ordinal(layer)} · Query head {ordinal(head)} · KV head {hides.includes('kvHead') ? '?' : ordinal(Math.floor(head / cache.queriesPerKV))}</p>
        {showShape && <p>{selected.operation}</p>}
        {showValues ? <TensorSlice key={`${model}:${kind}:${view}`} spec={spec} kind={kind} shape={selected.shape} head={head} view={view} /> : <p>{step.prediction ? 'Make a prediction, or select “Show me why” to inspect the values.' : 'Select “Show me why” to inspect the values.'}</p>}
      </div>
      <TutorBox context={context} label={`${selected.name}, layer ${ordinal(layer)}, head ${ordinal(head)}`} />
    </div>
  </div>;
}

function TensorSlice({ spec, kind, shape, head, view }: { spec: ModelSpec; kind: TensorKind; shape: [number, number]; head: number; view: ModelView }) {
  const [row, setRow] = useState(0), [col, setCol] = useState(0);
  const size = spec.example.sliceSize, rows = Math.min(size, shape[0] - row), cols = Math.min(size, shape[1] - col);
  return <div className="m3d-slice">
    <p className="m3d-meta">Illustrative values. No model weights are loaded.</p>
    <div className="m3d-slice-controls"><label>First row <input type="number" min={1} max={shape[0]} step={1} value={ordinal(row)} onChange={event => setRow(Math.max(0, Math.min(shape[0] - 1, Math.trunc(Number(event.target.value) || 1) - 1)))} /></label>
      <label>First column <input type="number" min={1} max={shape[1]} step={1} value={ordinal(col)} onChange={event => setCol(Math.max(0, Math.min(shape[1] - 1, Math.trunc(Number(event.target.value) || 1) - 1)))} /></label></div>
    <div className="m3d-table-wrap"><table><caption>{kind === 'scores' ? 'Scores before softmax. Future key positions are masked.' : `A slice of ${shapeText(shape)}.`}</caption>
      <thead><tr><th scope="col">{kind === 'scores' ? 'Query / key' : 'Row / column'}</th>{Array.from({ length: cols }, (_, i) => <th scope="col" key={i}>{kind === 'scores' ? 'token' : 'column'} {ordinal(col + i)}</th>)}</tr></thead>
      <tbody>{Array.from({ length: rows }, (_, i) => <tr key={i}><th scope="row">{kind === 'scores' ? 'token' : 'row'} {ordinal(row + i)}</th>{Array.from({ length: cols }, (_, j) => {
        const value = exampleValue(spec, kind, row + i, col + j, head, view);
        return <td key={j} className={value === null ? 'is-masked' : undefined}>{value === null ? 'Masked' : value.toFixed(2)}</td>;
      })}</tr>)}</tbody></table></div>
  </div>;
}

function TutorBox({ context, label }: { context: ModelExplorerContext; label: string }) {
  const id = useId(), [text, setText] = useState(''), [busy, setBusy] = useState(false);
  const [eventId, setEventId] = useState(''), [check, setCheck] = useState(0), [failed, setFailed] = useState(false);
  const [reply, setReply] = useState<ExplorerReply | null>(null);
  const submission = useRef<{ requestId: string; text: string; model3d: ModelExplorerContext; label: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!eventId) return;
    const abort = new AbortController(); let timer: ReturnType<typeof setTimeout>, count = 0;
    const poll = async () => {
      try {
        const state = modelExplorerReply(await api.personalAgentSnapshot('tutor', abort.signal), eventId);
        if (abort.signal.aborted) return;
        setReply(state);
        if ((state.state === 'waiting' || state.state === 'running') && ++count < 120) timer = setTimeout(poll, 2000);
      } catch { if (!abort.signal.aborted) setReply({ state: 'waiting', text: 'Your question is saved. Check the reply again or open the Tutor chat.' }); }
    };
    void poll(); return () => { abort.abort(); clearTimeout(timer); };
  }, [eventId, check]);
  const send = async () => {
    if (busy || !text.trim()) return;
    submission.current ??= { requestId: crypto.randomUUID(), text: text.trim(), model3d: { ...context }, label };
    setBusy(true); setFailed(false);
    try {
      const input = submission.current;
      const receipt = await api.personalAgentMessage('tutor', { requestId: input.requestId, text: input.text, model3d: input.model3d });
      if (alive.current) { setEventId(receipt.id); setReply({ state: 'waiting', text: 'Your question is saved. Waiting for the Tutor.' }); }
    } catch { if (alive.current) { setFailed(true); setReply({ state: 'unavailable', text: 'Delivery could not be confirmed. Retry this question, or open the Tutor chat.' }); } }
    finally { if (alive.current) setBusy(false); }
  };
  return <form className="m3d-ask" onSubmit={event => { event.preventDefault(); void send(); }}>
    <label htmlFor={`${id}-ask`}>Ask the Tutor about this block</label>
    <p className="m3d-meta">{submission.current?.label ?? label}</p>
    <textarea id={`${id}-ask`} value={text} maxLength={16000} disabled={Boolean(submission.current)} onChange={event => setText(event.target.value)} placeholder="What would you like to understand?" />
    <div className="m3d-step-controls">
      {!eventId && <button type="submit" disabled={busy || !text.trim()}>{busy ? 'Sending…' : failed ? 'Retry question' : 'Ask Tutor'}</button>}
      {eventId && reply?.state !== 'completed' && <button type="button" onClick={() => setCheck(value => value + 1)}>Check reply</button>}
      {eventId && (reply?.state === 'completed' || reply?.state === 'unavailable') && <button type="button" onClick={() => { submission.current = null; setEventId(''); setText(''); setReply(null); }}>New question</button>}
      <Link to="/roles/tutor">Open Tutor chat</Link>
    </div>
    {reply && <div className="m3d-reply" aria-live="polite">{reply.state === 'completed' ? <Markdown text={reply.text} /> : <p>{reply.text}</p>}</div>}
  </form>;
}
