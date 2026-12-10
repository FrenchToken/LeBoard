import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { modelScore, ordinal, type ModelSpec } from '../../shared/model-explorer';

export interface PlaybackFrame {
  phase: string; progress: number; column: number; q: string; k: string; filled: number; columns: number[];
  futureFilled: number; gridCount: number; values: string[]; shapes: Record<string, string>; inspectorShape: boolean;
  products: { row: number; col: number; value: string }[];
  drawnFrames: number; elapsed: number; caption: string; skipVisible: boolean;
}

export async function playScoreStep(page: Page, mode: 'cell' | 'row' = 'cell', capture?: { directory: string; name: string }): Promise<PlaybackFrame[]> {
  // A string prevents tsx from inserting callback-local __name helpers into the page.
  const recording = page.evaluate(`new Promise(resolve => {
    const scene = document.querySelector('.m3d-scene'), began = performance.now(), frames = [], nextPlay = String(Number(scene.dataset.play) + 1);
    const tick = () => {
      if (scene.dataset.renderedPlay === nextPlay) frames.push({
        phase: scene.dataset.phase, progress: Number(scene.dataset.progress || 0), column: Number(scene.dataset.scoreColumn),
        q: scene.querySelector('[data-product="q"]')?.getAttribute('points') || '', k: scene.querySelector('[data-product="k"]')?.getAttribute('points') || '',
        filled: scene.querySelectorAll('[data-score-cell][data-filled="true"]').length,
        columns: [...scene.querySelectorAll('[data-score-cell][data-filled="true"]')].map(node => Number(node.dataset.col)),
        products: [...scene.querySelectorAll('[data-score-cell][data-filled="true"]')].map(node => ({ row: Number(node.dataset.row), col: Number(node.dataset.col), value: node.dataset.value })),
        futureFilled: scene.querySelectorAll('[data-masked="true"][data-filled="true"]').length,
        gridCount: scene.querySelectorAll('[data-score-cell]').length,
        values: [...scene.querySelectorAll('[data-score-value]:not([hidden])')].map(node => node.textContent.trim()),
        shapes: Object.fromEntries([...scene.querySelectorAll('[data-label]')].map(node => [node.dataset.label, node.dataset.shape])),
        inspectorShape: !!document.querySelector('.m3d-inspector h4 span'),
        skipVisible: [...document.querySelectorAll('.m3d-step-controls button')].some(button => button.textContent === 'Skip to end'),
        caption: scene.querySelector('.m3d-product-caption [role="status"]')?.textContent || '',
        drawnFrames: Number(scene.querySelector('canvas').dataset.frames), elapsed: performance.now() - began
      });
      if ((scene.dataset.play === nextPlay && scene.dataset.renderedPlay === nextPlay && scene.dataset.phase === 'complete') || performance.now() - began > 10000) resolve(frames);
      else requestAnimationFrame(tick);
    };
    [...document.querySelectorAll('.m3d-step-controls button')].find(button => ${JSON.stringify(mode)} === 'row' ? button.textContent.startsWith('Fill row ') : button.textContent === 'Play step').click();
    requestAnimationFrame(tick);
  })`) as Promise<PlaybackFrame[]>;
  if (capture) {
    // Capture the full first product, then one short travel. Later cells have no hold.
    const phases: [number, string][] = ['hold', 'travel', 'fill'].map(phase => [mode === 'row' ? 0 : 1, phase]);
    if (mode === 'row') phases.push([1, 'travel']);
    for (const [column, phase] of phases) {
      await page.waitForFunction(({ phase, column, mode }) => {
        const scene = document.querySelector<HTMLElement>('.m3d-scene');
        return scene?.dataset.phase === phase && scene.dataset.playMode === mode && Number(scene.dataset.scoreColumn) === column;
      }, { phase, column, mode }, { timeout: 10000 });
      await page.locator(mode === 'row' ? '.m3d' : '.m3d-scene').screenshot({ path: join(capture.directory, `${capture.name}-${mode}-${column}-${phase}.png`) });
    }
  }
  const frames = await recording;
  if (capture) {
    writeFileSync(join(capture.directory, `${capture.name}-${mode}-frames.json`), JSON.stringify(frames, null, 2));
    await page.locator('.m3d-scene').screenshot({ path: join(capture.directory, `${capture.name}-${mode}-complete.png`) });
  }
  return frames;
}

export async function checkScoreGrid(page: Page) {
  const explorer = page.locator('.m3d');
  const cells = await explorer.locator('[data-score-cell]').evaluateAll(nodes => nodes.map(node => ({
    row: Number(node.getAttribute('data-row')), col: Number(node.getAttribute('data-col')), masked: node.getAttribute('data-masked'),
    empty: node.getAttribute('data-empty'), filled: node.getAttribute('data-filled'), fill: getComputedStyle(node).fill,
    points: node.getAttribute('points')?.trim().split(/\s+/).length,
  })));
  assert.equal(cells.length, 121); assert.equal(new Set(cells.map(cell => `${cell.row}:${cell.col}`)).size, 121);
  assert.equal(cells.filter(cell => cell.masked === 'true').length, 55);
  assert.equal(cells.filter(cell => cell.row === 3 && cell.masked === 'true').length, 7, 'displayed row 4 masks seven future tokens');
  for (const cell of cells) {
    assert.equal(cell.points, 4); assert.equal(cell.masked === 'true', cell.col > cell.row);
    if (cell.col > cell.row) {
      assert.equal(cell.empty, 'true'); assert.equal(cell.filled, 'false');
      assert.match(cell.fill, /url\(/, 'future cells use hatching');
    }
  }
  assert.equal(await explorer.locator('.m3d-scene').getAttribute('data-selection-style'), 'outline');
  assert.equal(await explorer.locator('[data-product="selected-block"]').evaluate(node => getComputedStyle(node).fill), 'none');
  assert.match(await explorer.locator('.m3d-product-caption').innerText(), /future tokens: masked/);
}

export async function checkScorePlays(page: Page, spec: ModelSpec, name: string, shots: string | null) {
  const explorer = page.locator('.m3d'), score = modelScore(spec, 0);
  const skip = explorer.getByRole('button', { name: 'Skip to end', exact: true });
  const expectedValues = score.cells.filter(cell => cell.row === score.row && cell.col <= score.row).map(cell => `[token ${ordinal(score.row)}, token ${ordinal(cell.col)}] = ${cell.value!.toFixed(2)}`);
  assert.equal(await explorer.getByRole('button', { name: 'Fill row 4', exact: true }).count(), 1);
  assert.equal(await skip.count(), 0, 'Skip to end is absent before a row starts');
  await checkScoreGrid(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const mode of ['cell', 'row'] as const) {
    const frames = await playScoreStep(page, mode);
    assert.ok(frames.length > 0 && frames.every(frame => frame.phase === 'complete'), `${mode}: reduced motion has no intermediate phases`);
    // The property is "no intermediate phase" (above). A cold first render can take 200+ ms; a 2 s play cannot hide under 500 ms.
    assert.ok(frames.at(-1)!.elapsed < 500, `${mode}: reduced motion completes at once`);
    assert.equal(frames.at(-1)!.progress, 1);
    assert.deepEqual(frames.at(-1)!.columns, mode === 'cell' ? [1] : [0,1,2,3]);
    assert.ok(frames.every(frame => !frame.skipVisible), 'reduced motion never offers an intermediate skip control');
    assert.equal(await skip.count(), 0);
    await checkScoreGrid(page);
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // Skip during the slow first cell and a later short cell. The next play must still run in full.
  for (const [column, phase] of [[0, 'hold'], [1, 'travel']] as const) {
    const recording = playScoreStep(page, 'row');
    await page.waitForFunction(({ column, phase }) => {
      const scene = document.querySelector<HTMLElement>('.m3d-scene');
      return Number(scene?.dataset.scoreColumn) === column && scene?.dataset.phase === phase;
    }, { column, phase });
    await skip.scrollIntoViewIfNeeded();
    const began = await page.evaluate('performance.now()') as number;
    await skip.click();
    const frames = await recording, complete = frames.at(-1)!;
    const elapsed = (await page.evaluate('performance.now()') as number) - began;
    assert.equal(complete.phase, 'complete'); assert.equal(complete.progress, 1);
    assert.deepEqual(complete.columns, [0,1,2,3]); assert.deepEqual(complete.values, expectedValues);
    assert.ok(frames.every(frame => frame.futureFilled === 0));
    assert.ok(elapsed < 500, `Skip to end completes at once (${elapsed} ms)`);
    assert.equal(await skip.count(), 0, 'Skip to end disappears after completion');
    await checkScoreGrid(page);
    if (shots) await explorer.screenshot({ path: join(shots, `skipped-${spec.id}-${column}-${phase}-${name}.png`) });
  }
  for (const mode of ['cell', 'row'] as const) {
    const frames = await playScoreStep(page, mode);
    const phases = frames.map(frame => frame.phase).filter((phase, i, all) => !i || phase !== all[i - 1]);
    assert.deepEqual(phases, mode === 'cell' ? ['hold','travel','fill','complete'] : ['hold','travel','fill', ...Array.from({ length: score.row }, () => ['travel','fill']).flat(), 'complete']);
    const moving = frames.filter(frame => frame.phase === 'travel');
    assert.ok(new Set(moving.map(frame => frame.q)).size > 1 && new Set(moving.map(frame => frame.k)).size > 1, 'query rows and key columns travel');
    const complete = frames.at(-1)!;
    assert.equal(complete.phase, 'complete'); assert.equal(complete.progress, 1);
    const duration = 2000 + (mode === 'row' ? score.row * 500 : 0);
    assert.ok(complete.elapsed >= duration - 100 && complete.elapsed <= duration + 400, `${mode}: watchable phase timing (${complete.elapsed} ms)`);
    assert.equal(await skip.count(), 0, 'natural completion clears the skip control');
    if (mode === 'row') {
      const starts = Array.from({ length: score.row + 1 }, (_, column) => frames.find(frame => frame.column === column)!.elapsed);
      for (let column = 1; column <= score.row; column++) assert.ok(Math.abs(starts[column] - starts[column - 1] - (column === 1 ? 2000 : 500)) < 100, `column ${ordinal(column)} uses its own duration`);
      assert.ok(frames.some(frame => frame.skipVisible), 'Skip to end is available while the row runs');
      assert.ok(frames.every(frame => frame.column === 0 || frame.phase !== 'hold'), 'later cells have no hold');
    } else assert.ok(frames.every(frame => !frame.skipVisible), 'single-cell plays have no skip control');
    assert.ok(frames.every(frame => frame.futureFilled === 0), 'future columns stay empty in every phase');
    for (const frame of frames) {
      assert.doesNotMatch(frame.caption, /\b(?:row|column|token) 0\b|\[\d+,\s*\d+\]/, 'every playback phase uses one-based positions');
      const row = ordinal(score.row), col = ordinal(frame.column);
      if (frame.phase === 'hold') assert.equal(frame.caption, `Hold row ${row} of Q and column ${col} of Kᵀ.`);
      if (frame.phase === 'travel') assert.ok(frame.caption.includes(`score [token ${row}, token ${col}]`));
      if (frame.phase === 'fill') assert.ok(frame.caption.includes(`Score [token ${row}, token ${col}]`));
    }
    const fills = frames.map(frame => frame.columns.join(',')).filter((columns, i, all) => !i || columns !== all[i - 1]);
    assert.deepEqual(fills, mode === 'cell' ? ['', '1'] : ['', '0', '0,1', '0,1,2', '0,1,2,3']);
    for (const frame of frames) for (const product of frame.products) {
      assert.equal(product.row, score.row);
      assert.equal(product.value, score.cells.find(cell => cell.row === product.row && cell.col === product.col)!.value!.toFixed(2));
    }
    if (mode === 'row') for (const frame of frames) assert.deepEqual(frame.values, frame.columns.map(column => expectedValues[column]), 'values appear only as their cells fill');
    if (name === 'light-1440') {
      const intervals = frames.slice(21).map((frame, i) => frame.elapsed - frames[i + 20].elapsed);
      const mean = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
      const p95 = [...intervals].sort((a,b) => a-b)[Math.floor(intervals.length * .95)];
      const drawnFrames = complete.drawnFrames - frames[0].drawnFrames;
      const measurement = { model: spec.id, mode, drawnFrames, meanMs: mean, p95Ms: p95, fps: 1000 / mean };
      console.log(`score frame measurement: ${JSON.stringify(measurement)}`);
      if (shots) writeFileSync(join(shots, `score-fps-${spec.id}-${mode}.json`), JSON.stringify(measurement, null, 2));
      assert.ok(drawnFrames >= (mode === 'cell' ? 90 : 180), 'score frame timing includes WebGL draws');
      assert.ok(mean <= 1000 / 60 * 1.05 && p95 <= 1000 / 60 * 1.2, 'score grid keeps the 60 fps target');
    }
    if (mode === 'cell') {
      assert.ok((await explorer.locator('.m3d-product-caption [role="status"]').innerText()).includes(`Score [token 4, token 2] = ${score.value.toFixed(2)}`));
    } else {
      assert.deepEqual(complete.values, expectedValues, 'each filled cell shows its exampleValue');
      assert.equal(await explorer.getByRole('list', { name: 'Filled scores in row 4', exact: true }).count(), 1);
    }
    if (shots) {
      writeFileSync(join(shots, `playback-${spec.id}-${mode}-${name}.json`), JSON.stringify(frames, null, 2));
      // Screenshot work runs in a separate replay, outside the frame timing measurement.
      await playScoreStep(page, mode, { directory: shots, name: `phases-${spec.id}-${name}` });
    }
    await checkScoreGrid(page);
  }
  const changingMotion = playScoreStep(page, 'row');
  await page.waitForFunction(() => document.querySelector<HTMLElement>('.m3d-scene')?.dataset.phase === 'travel');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const changed = (await changingMotion).at(-1)!;
  assert.equal(changed.phase, 'complete'); assert.deepEqual(changed.columns, [0,1,2,3]);
  assert.equal(await skip.count(), 0, 'a reduced-motion change clears the skip control');
  // A new single-cell play clears the row result.
  const replay = (await playScoreStep(page)).at(-1)!;
  assert.equal(await explorer.locator('.m3d-scene').getAttribute('data-play-mode'), 'cell');
  assert.deepEqual(replay.columns, [1]);
}
