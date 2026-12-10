import { useEffect, useId, useRef, useState } from 'react';
import { createModelRenderer, faceRegion, initialModelCamera, layoutSceneLabels, modelConnections, sceneSelectionStyle, scorePlayback, type SceneBlock, type ScorePlay } from '../lib/modelScene';
import { modelShapeLabel, ordinal, type ModelScore } from '../../shared/model-explorer';

export function ModelScene({ blocks, selected, onSelect, play, playMode = 'cell', skipToEnd = 0, onRowPlayChange, scene, hiddenShape, score: scoreInput }: {
  blocks: SceneBlock[]; selected: string; onSelect: (block: SceneBlock) => void; play: number; playMode?: ScorePlay;
  skipToEnd?: number; onRowPlayChange?: (playing: boolean) => void; scene: string; hiddenShape?: readonly number[]; score?: ModelScore;
}) {
  // A counted grid would disclose a reserved shape, even without a numeric label.
  const score = hiddenShape ? undefined : scoreInput;
  const maskId = `score-mask-${useId()}`;
  const canvas = useRef<HTMLCanvasElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const labelLines = useRef<SVGSVGElement>(null);
  const flow = useRef<SVGSVGElement>(null);
  const renderer = useRef<ReturnType<typeof createModelRenderer> | null>(null);
  const camera = useRef(initialModelCamera());
  const frame = useRef(0), pointers = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef({ x: 0, y: 0, moved: false });
  const progress = useRef(0);
  const animation = useRef(0);
  const product = useRef<SVGSVGElement>(null);
  const grid = useRef<SVGSVGElement>(null);
  const gridGeometry = useRef<{ node: SVGSVGElement; face: string } | null>(null);
  const caption = useRef<HTMLSpanElement>(null);
  const rowValues = useRef<HTMLOListElement>(null);
  const playback = useRef<ReturnType<typeof scorePlayback> | null>(null);
  const finishPlayback = useRef<(() => void) | null>(null);
  const [error, setError] = useState('');
  const state = useRef({ blocks, selected, onSelect, score, play, playMode });
  state.current = { blocks, selected, onSelect, score, play, playMode };
  const draw = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const positions = renderer.current?.draw(camera.current, document.documentElement.dataset.theme === 'dark');
      const byId = new Map(positions?.map(position => [position.id, position]));
      const width = canvas.current?.clientWidth ?? 1, height = canvas.current?.clientHeight ?? 1;
      const visibleLabels = [...(labels.current?.querySelectorAll<HTMLElement>('[data-label]') ?? [])].filter(label => !label.hidden && byId.has(label.dataset.label!));
      const labelById = new Map(visibleLabels.map(label => [label.dataset.label!, label]));
      const columns = Math.min(3, Math.max(1, Math.floor((width - 10) / 116)));
      const maxWidth = `${Math.min(190, (width - 16 - (columns - 1) * 6) / columns)}px`;
      // Write widths, then measure all labels, then position them. No React work per frame.
      for (const label of visibleLabels) if (label.style.maxWidth !== maxWidth) label.style.maxWidth = maxWidth;
      const layout = layoutSceneLabels(visibleLabels.map(label => {
        const anchor = byId.get(label.dataset.label!)!;
        return { id: label.dataset.label!, left: anchor.left / 100 * width, top: anchor.top / 100 * height,
          width: label.offsetWidth, height: label.offsetHeight, below: label.dataset.below === 'true' };
      }), width, height);
      const minHeight = `${layout.minHeight}px`;
      if (viewport.current?.style.getPropertyValue('--m3d-label-height') !== minHeight) viewport.current?.style.setProperty('--m3d-label-height', minHeight);
      for (const box of layout.boxes) {
        const label = labelById.get(box.id)!;
        label.style.left = `${box.left}px`; label.style.top = `${box.top}px`;
        const anchor = byId.get(box.id)!;
        const endX = Math.max(box.left, Math.min(box.left + box.width, anchor.left / 100 * width));
        const endY = Math.max(box.top, Math.min(box.top + box.height, anchor.top / 100 * height));
        labelLines.current?.querySelector(`[data-label-edge="${box.id}"]`)?.setAttribute('points', `${anchor.left},${anchor.top} ${endX / width * 100},${endY / height * 100}`);
      }
      for (const [from, to] of modelConnections(state.current.blocks, state.current.selected)) {
        const start = byId.get(from), end = byId.get(to);
        if (start && end) flow.current?.querySelector(`[data-edge="${from}:${to}"]`)?.setAttribute('points', `${start.flowX},${start.flowY} ${end.flowX},${end.flowY}`);
      }
      const face = byId.get('scores')?.face;
      const pointText = (points: number[][]) => points.map(point => point.join(',')).join(' ');
      const current = state.current, productState = playback.current;
      if (current.selected === 'scores' && face) product.current?.querySelector('[data-product="selected-block"]')?.setAttribute('points', pointText(face));
      if (current.score && face) {
        const score = current.score, shape = current.blocks.find(block => block.id === 'scores')!.shape;
        const column = productState?.column ?? score.col;
        const cell = faceRegion(face, shape, score.row, column);
        const filled = new Set(productState?.filled ?? []);
        const faceKey = pointText(face);
        const movedGrid = gridGeometry.current?.node !== grid.current || gridGeometry.current?.face !== faceKey;
        for (const node of grid.current?.querySelectorAll<SVGPolygonElement>('[data-score-cell]') ?? []) {
          const row = Number(node.dataset.row), col = Number(node.dataset.col);
          const hasValue = node.dataset.masked === 'false' && row === score.row && filled.has(col);
          if (movedGrid) node.setAttribute('points', pointText(faceRegion(face, shape, row, col)));
          if (node.dataset.filled !== String(hasValue)) {
            node.dataset.filled = String(hasValue); node.dataset.empty = String(!hasValue);
          }
          if (hasValue) node.dataset.value = score.cells[row * shape[1] + col].value!.toFixed(2);
          else delete node.dataset.value;
        }
        if (grid.current) gridGeometry.current = { node: grid.current, face: faceKey };
        for (const kind of ['q', 'k']) {
          const block = current.blocks.find(block => block.id === kind), sourceFace = byId.get(kind)?.face;
          if (!block || !sourceFace) continue;
          const source = kind === 'q' ? faceRegion(sourceFace, block.shape, score.row, 0, 1, block.shape[1]) : faceRegion(sourceFace, block.shape, 0, column, block.shape[0], 1);
          const outline = product.current?.querySelector(`[data-product="${kind}-source"]`);
          outline?.setAttribute('points', pointText(source));
          outline?.setAttribute('opacity', productState?.phase === 'hold' || productState?.phase === 'travel' ? '1' : '0');
          const moving = source.map((point, i) => point.map((value, axis) => value + (cell[i][axis] - value) * (productState?.travel ?? 0)));
          const node = product.current?.querySelector(`[data-product="${kind}"]`);
          node?.setAttribute('points', pointText(moving)); node?.setAttribute('opacity', productState?.phase === 'travel' ? '1' : '0');
        }
        const node = product.current?.querySelector('[data-product="cell"]');
        node?.setAttribute('points', pointText(cell)); node?.setAttribute('opacity', filled.has(column) ? '1' : '0');
        node?.setAttribute('data-filled', String(filled.has(column)));
        const captionStep = `${current.playMode}:${productState?.phase}:${column}`;
        if (caption.current && caption.current.dataset.step !== captionStep) {
          caption.current.dataset.step = captionStep;
          const value = score.cells.find(cell => cell.row === score.row && cell.col === column)!.value!;
          caption.current.textContent = !productState ? `Score [token ${ordinal(score.row)}, token ${ordinal(column)}]. Play step: a query row meets a column of Kᵀ.`
            : productState.phase === 'hold' ? `Hold row ${ordinal(score.row)} of Q and column ${ordinal(column)} of Kᵀ.`
            : productState.phase === 'travel' ? `Move the query row and key column to score [token ${ordinal(score.row)}, token ${ordinal(column)}].`
            : productState.phase === 'complete' && current.playMode === 'row' ? `Row ${ordinal(score.row)} is filled. Each value uses Q × Kᵀ / √${score.channels}.`
            : `Score [token ${ordinal(score.row)}, token ${ordinal(column)}] = ${value.toFixed(2)} after scaling by √${score.channels}.`;
        }
        for (const node of rowValues.current?.querySelectorAll<HTMLElement>('[data-score-value]') ?? []) node.hidden = !filled.has(Number(node.dataset.col));
      }
      const embedding = byId.get('embedding');
      if (embedding && state.current.selected === 'embedding') product.current?.querySelector('[data-product="token-row"]')?.setAttribute('points', pointText(embedding.region));
      if (root.current) {
        root.current.dataset.progress = String(progress.current);
        root.current.dataset.phase = productState?.phase ?? (progress.current === 1 ? 'complete' : progress.current > 0 ? 'playing' : 'idle');
        root.current.dataset.renderedPlay = String(state.current.play);
        root.current.dataset.labelsReady = String(height >= layout.minHeight);
        if (current.score) root.current.dataset.scoreColumn = String(productState?.column ?? current.score.col);
        else delete root.current.dataset.scoreColumn;
      }
      if (canvas.current) { canvas.current.dataset.yaw = String(camera.current.yaw); canvas.current.dataset.zoom = String(camera.current.zoom); }
    });
  };
  const zoom = (factor: number) => { camera.current.zoom = Math.max(.45, Math.min(4, camera.current.zoom * factor)); draw(); };
  const reset = () => { camera.current = initialModelCamera(); draw(); };

  useEffect(() => {
    const node = canvas.current!;
    const lost = (event: Event) => { event.preventDefault(); setError('The 3D view paused. The tensor controls still work.'); };
    const restore = () => {
      renderer.current?.dispose();
      try { renderer.current = createModelRenderer(node); renderer.current.setScene(state.current.blocks, state.current.selected); setError(''); draw(); }
      catch { renderer.current = null; setError('The 3D view is unavailable. Use the tensor controls below.'); }
    };
    restore();
    const resize = new ResizeObserver(draw); resize.observe(node);
    document.fonts.addEventListener('loadingdone', draw);
    const theme = new MutationObserver(draw); theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const wheel = (event: WheelEvent) => { event.preventDefault(); zoom(Math.exp(-event.deltaY * .002)); };
    node.addEventListener('wheel', wheel, { passive: false });
    node.addEventListener('webglcontextlost', lost); node.addEventListener('webglcontextrestored', restore);
    return () => {
      cancelAnimationFrame(frame.current); frame.current = 0; cancelAnimationFrame(animation.current);
      resize.disconnect(); theme.disconnect(); node.removeEventListener('wheel', wheel);
      document.fonts.removeEventListener('loadingdone', draw);
      node.removeEventListener('webglcontextlost', lost); node.removeEventListener('webglcontextrestored', restore);
      renderer.current?.dispose(); renderer.current = null;
    };
  }, []);

  useEffect(() => { renderer.current?.setScene(blocks, selected); draw(); }, [blocks, selected]);
  useEffect(() => { camera.current = initialModelCamera(); draw(); }, [scene]);
  useEffect(() => {
    progress.current = 0;
    playback.current = null;
    finishPlayback.current = null;
    onRowPlayChange?.(false);
    if (!play) { draw(); return; }
    const target = initialModelCamera();
    // Keep peer blocks in frame when revealing or playing a step.
    // One bounded product per play. No idle loop or React update per frame.
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const isScore = scene === 'head' && selected === 'scores';
    const finish = () => {
      cancelAnimationFrame(animation.current); progress.current = 1;
      playback.current = isScore ? scorePlayback(0, playMode, score?.row, score?.col, true) : null;
      finishPlayback.current = null; onRowPlayChange?.(false);
      camera.current = target; draw();
    };
    finishPlayback.current = finish;
    if (motion.matches) { finish(); return; }
    onRowPlayChange?.(isScore && !!score && playMode === 'row');
    const from = { ...camera.current }, began = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - began) / 220), ease = 1 - (1 - t) ** 3;
      camera.current = { yaw: from.yaw + (target.yaw - from.yaw) * ease, pitch: from.pitch + (target.pitch - from.pitch) * ease, zoom: from.zoom + (target.zoom - from.zoom) * ease,
        focus: from.focus.map((value, i) => value + (target.focus[i] - value) * ease) as [number, number, number] };
      playback.current = isScore ? scorePlayback(now - began, playMode, score?.row, score?.col) : null;
      progress.current = playback.current?.progress ?? Math.min(1, (now - began) / 650);
      draw(); if (progress.current < 1) animation.current = requestAnimationFrame(tick);
      else { finishPlayback.current = null; onRowPlayChange?.(false); }
    };
    const changeMotion = () => { if (motion.matches) finish(); };
    motion.addEventListener('change', changeMotion);
    animation.current = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(animation.current); finishPlayback.current = null; motion.removeEventListener('change', changeMotion); };
  }, [play, blocks, selected, scene, score, hiddenShape, playMode, onRowPlayChange]);
  useEffect(() => { if (skipToEnd) finishPlayback.current?.(); }, [skipToEnd]);

  return <div className="m3d-scene" ref={root} data-phase="idle" data-play={play} data-play-mode={playMode}
    data-selection-style={blocks.find(block => block.id === selected) ? sceneSelectionStyle(blocks.find(block => block.id === selected)!, selected) : 'none'}>
    <div className="m3d-viewport" ref={viewport}>
    <canvas ref={canvas} className="m3d-canvas" tabIndex={0} role="group" aria-label="3D model. Arrow keys rotate. Plus and minus zoom. Bracket keys select. Home resets."
      data-selected={selected}
      onKeyDown={event => {
        const current = camera.current;
        const delta: Record<string, [number, number]> = { ArrowLeft: [-.1,0], ArrowRight: [.1,0], ArrowUp: [0,-.1], ArrowDown: [0,.1] };
        if (delta[event.key]) { current.yaw += delta[event.key][0]; current.pitch = Math.max(-1.3, Math.min(1.3, current.pitch + delta[event.key][1])); draw(); }
        else if (event.key === '+' || event.key === '=') zoom(1.15);
        else if (event.key === '-') zoom(1 / 1.15);
        else if (event.key === 'Home') reset();
        else if (event.key === '[' || event.key === ']') {
          const next = (blocks.findIndex(b => b.id === selected) + (event.key === ']' ? 1 : -1) + blocks.length) % blocks.length;
          if (blocks[next]) onSelect(blocks[next]);
        } else return;
        event.preventDefault(); event.stopPropagation();
      }}
      onPointerDown={event => { event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY }); start.current = { x: event.clientX, y: event.clientY, moved: pointers.current.size > 1 }; }}
      onPointerMove={event => {
        const previous = pointers.current.get(event.pointerId); if (!previous) return;
        const next = { x: event.clientX, y: event.clientY };
        if (Math.hypot(next.x - start.current.x, next.y - start.current.y) > 4) start.current.moved = true;
        const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1];
        if (other) { const before = Math.hypot(previous.x - other.x, previous.y - other.y), after = Math.hypot(next.x - other.x, next.y - other.y); if (before > 1) zoom(after / before); }
        else { camera.current.yaw += (next.x - previous.x) * .008; camera.current.pitch = Math.max(-1.3, Math.min(1.3, camera.current.pitch + (next.y - previous.y) * .008)); draw(); }
        pointers.current.set(event.pointerId, next);
      }}
      onPointerUp={event => {
        pointers.current.delete(event.pointerId);
        if (!start.current.moved) { const hit = renderer.current?.pick(event.clientX, event.clientY); if (hit) onSelect(hit); }
      }}
      onPointerCancel={event => { pointers.current.delete(event.pointerId); start.current.moved = true; }}
      onLostPointerCapture={event => pointers.current.delete(event.pointerId)} />
    <svg ref={labelLines} className="m3d-label-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{blocks.filter(block => !block.id.startsWith('layer-') || block.id === selected).map(block =>
      <polyline key={block.id} data-label-edge={block.id} vectorEffect="non-scaling-stroke" />)}</svg>
    <svg key={play} ref={flow} className={`m3d-flow${play ? ' is-playing' : ''}`} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{modelConnections(blocks, selected).map(([from,to]) => <polyline key={`${from}:${to}`} data-edge={`${from}:${to}`} vectorEffect="non-scaling-stroke" />)}</svg>
    {score && <svg ref={grid} className="m3d-score-grid" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <defs><pattern id={maskId} width="1.5" height="1.5" patternUnits="userSpaceOnUse">
        <rect width="1.5" height="1.5" className="m3d-mask-base" /><path d="M-.25,.25 L.25,-.25 M0,1.5 L1.5,0 M1.25,1.75 L1.75,1.25" className="m3d-mask-lines" />
      </pattern></defs>
      {score.cells.map(cell => <polygon key={`${cell.row}:${cell.col}`} data-score-cell={`${cell.row}:${cell.col}`} data-row={cell.row} data-col={cell.col}
        data-masked={cell.value === null} data-empty="true" data-filled="false" fill={cell.value === null ? `url(#${maskId})` : undefined} />)}
    </svg>}
    <svg ref={product} className="m3d-product" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {selected === 'scores' && <polygon data-product="selected-block" data-selection-style="outline" />}
      {selected === 'embedding' && <polygon data-product="token-row" />}
      {score && <>
        <polygon data-product="q-source" opacity="0" /><polygon data-product="k-source" opacity="0" />
        <polygon data-product="q" opacity="0" /><polygon data-product="k" opacity="0" />
        <polygon data-product="cell" data-filled="false" opacity="0" />
      </>}
    </svg>
    <div className="m3d-labels" ref={labels}>{blocks.map(block => {
      const shape = modelShapeLabel(block.shape, hiddenShape);
      return <span key={block.id} data-label={block.id} data-block={block.kind} data-shape={shape} data-selected={block.id === selected}
        data-below={scene === 'model' && (block.kind === 'embedding' || block.id.startsWith('layer-') && block.layer >= (blocks.length - 2) / 2)}
        hidden={block.id.startsWith('layer-') && block.id !== selected}>
        {block.label}<strong>{shape}</strong>
      </span>;
    })}</div>
    {error && <p className="m3d-fallback" role="status">{error}</p>}
    </div>
    <div className="m3d-camera" aria-label="Camera controls">
      <button type="button" onClick={() => { camera.current.yaw -= .2; draw(); }}>Rotate left</button>
      <button type="button" onClick={() => { camera.current.yaw += .2; draw(); }}>Rotate right</button>
      <button type="button" onClick={() => zoom(1.2)} aria-label="Zoom in">+</button>
      <button type="button" onClick={() => zoom(1 / 1.2)} aria-label="Zoom out">−</button>
      <button type="button" onClick={reset}>Reset view</button>
    </div>
    {score && <div className="m3d-product-caption">
      <p role="status"><span ref={caption}>Score [token {ordinal(score.row)}, token {ordinal(score.col)}]. Play step: a query row meets a column of Kᵀ.</span></p>
      <p className="m3d-meta">Hatched cells stay empty (future tokens: masked).</p>
      {playMode === 'row' && <ol ref={rowValues} className="m3d-score-values" aria-label={`Filled scores in row ${ordinal(score.row)}`}>
        {score.cells.filter(cell => cell.row === score.row && cell.value !== null).map(cell => <li key={cell.col} data-score-value data-col={cell.col} hidden>
          [token {ordinal(cell.row)}, token {ordinal(cell.col)}] = {cell.value!.toFixed(2)}
        </li>)}
      </ol>}
    </div>}
  </div>;
}
