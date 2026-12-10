import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { Bench } from '../chat-bench/server';
import type { ArtifactManifest } from '../../shared/artifacts';
import { modelShapeLabel, defaultModelSteps, exampleValue, MODEL_SPECS, modelExplorerReply, modelStepHides, modelTensors, ordinal, shapeText, type ModelStep } from '../../shared/model-explorer';
import { personalAgentPrompt } from '../../server/personal-agent-native';
import { initialModelCamera, modelScene, projectPoint, sceneMatrix } from '../../src/lib/modelScene';
import { checkScorePlays, playScoreStep } from './model-explorer-score';

/*
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/model-explorer.ts --no-write --shots output/playwright/model-explorer
 * --api-only checks the real Hono routes in process, without a browser or bound port.
 * --capture-before captures the same synthetic lesson before its model block is added.
 * All writes are in the guarded temporary home or --shots directory. No real Board, jobs, credentials or native process.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use scripts/chat-bench/run.ts.');
const shotsAt = process.argv.indexOf('--shots'), shots = shotsAt < 0 ? null : process.argv[shotsAt + 1];
if (shotsAt >= 0 && (!shots || shots.startsWith('--'))) throw Error('--shots needs a directory.');
if (shots) mkdirSync(shots, { recursive: true });
const apiOnly = process.argv.includes('--api-only'), baseline = process.argv.includes('--capture-before');
const bench = new Bench(home); bench.rolesOn = true;
const dist = resolve(process.env.CHAT_BENCH_DIST!);
await bench.start(dist);
const tutor = bench.chat('tutor', 'Synthetic model Tutor', 2);
const directory = join(home, 'Regie/learning/tutor'); mkdirSync(directory, { recursive: true });
writeFileSync(join(directory, '.session-id'), tutor.nativeId); writeFileSync(join(directory, '.started'), '');
await bench.listen(dist, apiOnly);
const roles = bench.service.personalAgents, controls = roles as any;
controls.options.autoPump = false; controls.options.prepareInput = undefined; controls.options.wakeFilter = undefined;
controls.options.assertUnowned = async () => {}; controls.options.releaseDesktop = undefined;
let calls = 0, prompt = '';
controls.driver = async (input: Parameters<typeof personalAgentPrompt>[0]) => { calls++; prompt = personalAgentPrompt(input); return { nativeId: input.nativeId, text: 'Synthetic reply: a query position compares with each key position.' }; };

const example = resolve('public/model-explorer-example');
const manifest: ArtifactManifest = JSON.parse(readFileSync(join(example, 'artifact.json'), 'utf8'));
const bundle = join(home, 'model-lesson'); mkdirSync(bundle);
const lessonDocument = JSON.parse(readFileSync(join(example, 'document.json'), 'utf8'));
if (baseline) lessonDocument.blocks = lessonDocument.blocks.filter((block: { type: string }) => block.type !== 'model3d');
writeFileSync(join(bundle, 'document.json'), JSON.stringify(lessonDocument));
const artifact = bench.service.artifacts.register(manifest, bundle).artifact;
// Authored prediction steps, with no real lesson content or learner responses.
const predictionLessons = (['tiny-gpt', 'llama-3.1-8b'] as const).map(model => {
  const tiny = model === 'tiny-gpt', prefix = tiny ? 'tiny' : 'llama';
  const steps: ModelStep[] = [
    { id: 'intro', title: 'Follow the stream', text: 'Select a block to inspect it.', target: 'residual', view: 'model' },
    { id: tiny ? 'tiny-q' : 'llama-k', title: tiny ? 'Predict Wq' : 'Predict Wk', text: 'Project the stream into attention heads.', target: tiny ? 'q' : 'k', view: 'layer', prediction: tiny ? 'Predict the shape of Wq.' : 'Predict the shape of Wk.' },
    { id: `${prefix}-scores`, title: 'Predict the scores', text: 'Compare query positions with key positions.', target: 'scores', view: 'head', head: tiny ? 0 : 5, prediction: tiny ? 'Predict the score matrix shape.' : 'Which key/value head does query head 6 use?' },
    { id: `${prefix}-logits`, title: 'Predict the output', text: 'Map the hidden stream to the vocabulary.', target: 'logits', view: 'model', prediction: 'Predict the vocabulary output weight shape.' },
  ];
  const lessonBundle = join(home, `${prefix}-predictions`); mkdirSync(lessonBundle);
  writeFileSync(join(lessonBundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
    { type: 'model3d', id: 'network', title: 'Synthetic shape predictions', model, layout: 'lesson', steps },
  ] }));
  const lesson = bench.service.artifacts.register({ ...manifest, id: `model-explorer-${prefix}-predictions`, title: 'Synthetic shape predictions' }, lessonBundle).artifact;
  return { id: lesson.id, model, steps };
});
const visibilitySteps: ModelStep[] = [
  { id: 'intro', title: 'Inspect a block', text: 'Select a field to reveal.', target: 'scores', view: 'head' },
  { id: 'llama-scores', title: 'Predict a shared head', text: 'Compare query positions with key positions.', target: 'scores', view: 'head', head: 5, prediction: 'Which key/value head does query head 6 use?', hides: ['kvHead'] },
  { id: 'value', title: 'Predict a score', text: 'Compare token 4 with token 2.', target: 'scores', view: 'head', prediction: 'Predict this score value.', hides: ['value'] },
  { id: 'cache', title: 'Predict cache memory', text: 'Compare grouped heads with separate heads.', target: 'k', view: 'layer', prediction: 'Predict the cache saving.', hides: ['value'] },
  { id: 'shape', title: 'Predict a key shape', text: 'Inspect the key matrix.', target: 'k', view: 'head', prediction: 'Predict the key shape.', hides: ['shape'] },
  { id: 'all', title: 'Reserve all fields', text: 'Inspect the selected block.', target: 'scores', view: 'head', head: 5, prediction: 'Predict this block.', hides: ['shape', 'kvHead', 'value'] },
  { id: 'without-prediction', title: 'Reveal a block', text: 'Select Show me why to reveal the block.', target: 'scores', view: 'head', head: 5, hides: ['shape', 'kvHead', 'value'] },
  { id: 'visible', title: 'Keep the fields visible', text: 'Inspect the selected block.', target: 'scores', view: 'head', head: 5, prediction: 'Explain the displayed block.', hides: [] },
];
const visibilityBundle = join(home, 'declared-visibility'); mkdirSync(visibilityBundle);
writeFileSync(join(visibilityBundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
  { type: 'model3d', id: 'network', title: 'Synthetic field visibility', model: 'llama-3.1-8b', layout: 'lesson', steps: visibilitySteps },
] }));
const visibilityLesson = bench.service.artifacts.register({ ...manifest, id: 'model-explorer-field-visibility', title: 'Synthetic field visibility' }, visibilityBundle).artifact;
const post = (path: string, body: unknown) => bench.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: bench.base, 'X-Master-Board-Action': 'local' }, body: JSON.stringify(body) });
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };
const waitForScene = async (page: Page) => {
  await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  await page.waitForFunction(() => {
    const scene = document.querySelector<HTMLElement>('.m3d-scene');
    return scene?.dataset.labelsReady === 'true' && scene.dataset.renderedPlay === scene.dataset.play;
  });
};
const checkPositionLabels = async (page: Page) => {
  // Values and HTML data attributes can contain zero. Only positions a person reads are counted from one.
  const positions = await page.evaluate(`(() => {
    const explorer = document.querySelector('.m3d');
    return {
      text: explorer.innerText,
      labels: [...explorer.querySelectorAll('[aria-label]')].map(node => node.getAttribute('aria-label')),
      headers: [...explorer.querySelectorAll('th')].map(node => node.textContent.trim()),
      inputs: [...explorer.querySelectorAll('input[type="number"]')].map(node => ({ value: Number(node.value), min: Number(node.min), max: Number(node.max) })),
      menus: [...explorer.querySelectorAll('[role="listbox"][aria-label="Layer"], [role="listbox"][aria-label="Query head"]')].flatMap(menu => [...menu.querySelectorAll('[role="option"]')].map((node, value) => ({ value, text: Number(node.textContent) })))
    };
  })()`) as { text: string; labels: string[]; headers: string[]; inputs: { value: number; min: number; max: number }[]; menus: { value: number; text: number }[] };
  for (const text of [positions.text, ...positions.labels, ...positions.headers]) {
    assert.doesNotMatch(text, /\b(?:token|row|column|layer|head|step)\s+0\b|\[\d+,\s*\d+\]|Indices start at zero/i);
  }
  assert.ok(positions.headers.every(text => text !== '0'));
  for (const input of positions.inputs) assert.ok(input.min === 1 && Number.isInteger(input.value) && input.value >= 1 && input.value <= input.max);
  assert.ok(positions.menus.length > 0, 'position menus contain options');
  for (const option of positions.menus) assert.equal(option.text, ordinal(option.value), 'menu labels change; option values stay zero-based');
};
const goToStep = async (page: Page, id: string, authoredSteps?: ModelStep[]) => {
  const explorer = page.locator('.m3d'), layout = explorer.locator('.m3d-layout');
  const steps = authoredSteps ?? defaultModelSteps(MODEL_SPECS[await selectedModel(page)]);
  const next = steps.findIndex(step => step.id === id);
  assert.ok(next >= 0, `step ${id} exists`);
  for (let attempts = 0; attempts < steps.length; attempts++) {
    const currentId = await layout.getAttribute('data-step');
    if (currentId === id) {
      await waitForScene(page);
      await checkPositionLabels(page);
      return;
    }
    const index = steps.findIndex(step => step.id === currentId);
    assert.ok(index >= 0);
    await explorer.getByRole('button', { name: index < next ? 'Next' : 'Previous', exact: true }).click();
  }
  assert.equal(await layout.getAttribute('data-step'), id);
  await waitForScene(page); await checkPositionLabels(page);
};
const checkDefaultPositions = async (page: Page) => {
  const explorer = page.locator('.m3d');
  const model = await selectedModel(page);
  for (const step of defaultModelSteps(MODEL_SPECS[model])) {
    await goToStep(page, step.id);
    if (step.prediction) {
      await explorer.getByRole('button', { name: 'Show me why', exact: true }).click(); await waitForScene(page);
      await checkPositionLabels(page);
    }
  }
};
const checkSlicePositions = async (page: Page, spec: typeof MODEL_SPECS['tiny-gpt']) => {
  const explorer = page.locator('.m3d'), row = explorer.getByLabel('First row', { exact: true }), col = explorer.getByLabel('First column', { exact: true });
  assert.equal(await row.inputValue(), '1'); assert.equal(await col.inputValue(), '1');
  assert.deepEqual(await explorer.locator('thead th').allTextContents(), ['Query / key', 'token 1', 'token 2', 'token 3', 'token 4']);
  await row.fill('4'); await col.fill('2');
  assert.equal(await explorer.locator('tbody th').first().innerText(), 'token 4');
  assert.equal(await explorer.locator('thead th').nth(1).innerText(), 'token 2');
  assert.equal(await explorer.locator('tbody tr').first().locator('td').first().innerText(), exampleValue(spec, 'scores', 3, 1, 0)!.toFixed(2));
  await col.fill('8');
  assert.deepEqual(await explorer.locator('thead th').allTextContents(), ['Query / key', 'token 8', 'token 9', 'token 10', 'token 11']);
  for (const input of [row, col]) {
    await input.fill('999999'); assert.equal(await input.inputValue(), '11');
    await input.fill('-1'); assert.equal(await input.inputValue(), '1');
    await input.fill('1.5'); assert.equal(await input.inputValue(), '1');
    await input.fill('0'); assert.equal(await input.inputValue(), '1');
  }
  await checkPositionLabels(page);
};
const checkShapes = async (page: Page) => {
  const labels = await page.locator('.m3d-labels [data-label]').evaluateAll(nodes => nodes.map(node => ({ shape: node.getAttribute('data-shape'), text: node.querySelector('strong')?.textContent })));
  assert.ok(labels.length > 0);
  for (const label of labels) { assert.match(label.shape ?? '', /^(?:\? × \?|\d[\d,]* × \d[\d,]*)$/); assert.equal(label.text, label.shape); }
};
const checkLabelLayout = async (page: Page) => {
  await waitForScene(page);
  const bounds = await page.locator('.m3d').evaluate(element => {
    const canvas = element.querySelector('canvas')!.getBoundingClientRect();
    return { canvas: { left: canvas.left, top: canvas.top, right: canvas.right, bottom: canvas.bottom },
      labels: [...element.querySelectorAll<HTMLElement>('[data-label]')].filter(label => !label.hidden).map(label => {
        const rect = label.getBoundingClientRect();
        return { id: label.dataset.label, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height, contentWidth: label.scrollWidth, innerWidth: label.clientWidth, contentHeight: label.scrollHeight, innerHeight: label.clientHeight };
      }) };
  });
  assert.ok(bounds.labels.length > 0);
  for (const [index, label] of bounds.labels.entries()) {
    assert.ok(label.width > 0 && label.height > 0, `${label.id} is visible`);
    assert.ok(label.left >= bounds.canvas.left && label.top >= bounds.canvas.top && label.right <= bounds.canvas.right && label.bottom <= bounds.canvas.bottom, `${label.id} stays fully inside the canvas`);
    assert.ok(label.contentWidth <= label.innerWidth && label.contentHeight <= label.innerHeight, `${label.id} text is not clipped`);
    for (const other of bounds.labels.slice(index + 1)) assert.ok(label.right <= other.left || other.right <= label.left || label.bottom <= other.top || other.bottom <= label.top, `${label.id} and ${other.id} labels do not overlap`);
  }
};
const checkPredictionLessons = async (page: Page, name: string) => {
  for (const lesson of predictionLessons) {
    await page.goto(`${bench.base}/bibliotheque/${lesson.id}`);
    const explorer = page.locator('.m3d'); await explorer.waitFor();
    const spec = MODEL_SPECS[lesson.model];
    for (const step of lesson.steps.filter(step => step.prediction)) {
      await goToStep(page, step.id, lesson.steps);
      const targetShape = modelTensors(spec, step.view).find(tensor => tensor.kind === step.target)!.shape;
      const blocks = modelScene(spec, step.view, 0, step.target);
      const target = explorer.locator(`[data-label="${step.target}"]`);
      if (step.id === 'llama-scores') assert.match(await explorer.locator('.m3d-inspector > .m3d-meta').innerText(), /Layer 1 · Query head 6 · KV head \?/);
      assert.equal(await target.locator('strong').innerText(), '? × ?', `${step.id}: target shape is reserved`);
      for (const block of blocks) {
        // The same rule as the product: the target's shape and its transpose are hidden.
        const expected = modelShapeLabel(block.shape, targetShape);
        assert.equal(await explorer.locator(`[data-label="${block.id}"]`).getAttribute('data-shape'), expected, `${step.id}: ${block.id}`);
      }
      await checkShapes(page); await checkLabelLayout(page);
      await explorer.locator('canvas').scrollIntoViewIfNeeded(); await shot(page, `after-${step.id}-hidden-${name}`);
      await explorer.getByRole('button', { name: 'Play step', exact: true }).click(); await waitForScene(page);
      assert.equal(await target.locator('strong').innerText(), '? × ?', 'playback does not reveal a prediction');
      assert.equal(await explorer.locator('.m3d-inspector h4 span').count(), 0);
      if (step.target === 'scores') {
        // Observe both plays while the target and every matching peer remain reserved.
        await page.emulateMedia({ reducedMotion: name === 'light-1440' ? 'no-preference' : 'reduce' });
        for (const mode of ['cell', 'row'] as const) {
          const frames = await playScoreStep(page, mode);
          assert.ok(frames.length > 0);
          assert.ok(frames.every(frame => frame.gridCount === 0 && frame.filled === 0 && frame.values.length === 0 && !frame.inspectorShape), `${step.id}: ${mode} keeps the counted grid and values hidden`);
          assert.ok(frames.every(frame => !frame.skipVisible), 'hidden scores have no skip control');
          for (const frame of frames) for (const block of blocks) {
            assert.equal(frame.shapes[block.id], modelShapeLabel(block.shape, targetShape), `${step.id}: ${mode} preserves hidden peers on every frame`);
          }
          if (shots) writeFileSync(join(shots, `hidden-${step.id}-${mode}-${name}.json`), JSON.stringify(frames, null, 2));
          await shot(page, `after-${step.id}-hidden-${mode}-${name}`);
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
      }
      await explorer.getByRole('button', { name: 'Show me why', exact: true }).click(); await waitForScene(page);
      if (step.id === 'llama-scores') assert.match(await explorer.locator('.m3d-inspector > .m3d-meta').innerText(), /Layer 1 · Query head 6 · KV head 2/);
      await checkPositionLabels(page);
      assert.equal(await target.locator('strong').innerText(), shapeText(targetShape));
      for (const block of blocks) assert.equal(await explorer.locator(`[data-label="${block.id}"]`).getAttribute('data-shape'), shapeText(block.shape));
      await checkLabelLayout(page); await shot(page, `after-${step.id}-revealed-${name}`);
      // Returning to a step reserves its answer again, even if its local draft remains.
      await goToStep(page, 'intro', lesson.steps); await goToStep(page, step.id, lesson.steps);
      assert.equal(await target.locator('strong').innerText(), '? × ?');
      const prediction = explorer.getByPlaceholder('Write your prediction.', { exact: true });
      await prediction.fill('   ');
      assert.equal(await explorer.getByRole('button', { name: 'Submit prediction', exact: true }).isDisabled(), true);
      await prediction.fill('Synthetic prediction: rows follow the input channels.');
      assert.equal(await target.locator('strong').innerText(), '? × ?', 'typing is a draft, not a submission');
      await explorer.getByRole('button', { name: 'Submit prediction', exact: true }).click(); await waitForScene(page);
      assert.equal(await target.locator('strong').innerText(), shapeText(targetShape));
      if (step.id === 'llama-scores') assert.match(await explorer.locator('.m3d-inspector > .m3d-meta').innerText(), /KV head 2/);
      await goToStep(page, 'intro', lesson.steps); await goToStep(page, step.id, lesson.steps);
      assert.equal(await target.locator('strong').innerText(), '? × ?', 'a saved draft does not reveal a revisited step');
      if (step.view === 'layer') {
        await selectExplorer(page, 'Tensor', 'norm'); await waitForScene(page);
        assert.equal(await target.locator('strong').innerText(), '? × ?', 'selection does not change the reserved target');
        await selectExplorer(page, 'View', 'head'); await waitForScene(page);
        await selectExplorer(page, 'View', 'layer'); await waitForScene(page);
        assert.equal(await target.locator('strong').innerText(), '? × ?', 'switching views does not reveal the target');
      }
      await checkLabelLayout(page);
    }
  }
};
const checkDeclaredVisibility = async (page: Page, name: string) => {
  await page.goto(`${bench.base}/bibliotheque/${visibilityLesson.id}`);
  const explorer = page.locator('.m3d'); await explorer.waitFor();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const step of visibilitySteps.slice(1)) {
    await goToStep(page, step.id, visibilitySteps);
    const hides = modelStepHides(step), shapeHidden = hides.includes('shape'), valuesHidden = shapeHidden || hides.includes('value');
    const panel = explorer.locator('.m3d-inspector > .m3d-meta');
    const headText = `Query head ${ordinal(step.head ?? 0)} · KV head ${hides.includes('kvHead') ? '?' : ordinal(Math.floor((step.head ?? 0) / 4))}`;
    assert.ok((await panel.innerText()).includes(headText));
    assert.equal(await explorer.locator('.m3d-inspector h4 span').count(), shapeHidden ? 0 : 1);
    assert.equal(await explorer.locator('.m3d-slice').count(), valuesHidden ? 0 : 1);
    if (!step.prediction) {
      assert.equal(await explorer.locator('.m3d-prediction').count(), 0);
      assert.equal(await explorer.getByText('Select “Show me why” to inspect the values.', { exact: true }).count(), 1);
    }
    if (step.id === 'cache') assert.doesNotMatch(await explorer.locator('.m3d-explanation').innerText(), /MiB/);
    await explorer.getByRole('button', { name: 'Play step', exact: true }).click(); await waitForScene(page);
    assert.ok((await panel.innerText()).includes(headText), 'Play step preserves reserved fields');
    if (step.target === 'scores') {
      const frames = await playScoreStep(page, 'row');
      assert.ok(frames.every(frame => frame.gridCount === (valuesHidden ? 0 : 121)));
      assert.ok((await panel.innerText()).includes(headText), 'Fill row preserves reserved fields');
    }
    if (hides.length) {
      await explorer.locator('.m3d-inspector').scrollIntoViewIfNeeded(); await shot(page, `after-declared-${step.id}-hidden-${name}`);
      // Test both reveal paths, and a declaration with no prediction form.
      if (step.prediction && step.id !== 'llama-scores') {
        await explorer.getByPlaceholder('Write your prediction.', { exact: true }).fill('Synthetic prediction.');
        await explorer.getByRole('button', { name: 'Submit prediction', exact: true }).click();
      } else await explorer.getByRole('button', { name: 'Show me why', exact: true }).click();
      await waitForScene(page); await checkPositionLabels(page);
      assert.equal(await explorer.locator('.m3d-inspector h4 span').count(), 1);
      assert.equal(await explorer.locator('.m3d-slice').count(), 1);
      if (step.id === 'cache') assert.match(await explorer.locator('.m3d-explanation').innerText(), /MiB/);
      assert.ok((await panel.innerText()).includes(`KV head ${ordinal(Math.floor((step.head ?? 0) / 4))}`));
      await shot(page, `after-declared-${step.id}-revealed-${name}`);
      await goToStep(page, 'intro', visibilitySteps); await goToStep(page, step.id, visibilitySteps);
      assert.ok((await panel.innerText()).includes(headText), 'returning to a step reserves its fields again');
      assert.equal(await explorer.locator('.m3d-slice').count(), valuesHidden ? 0 : 1);
    }
  }
};
let browser: Browser | undefined;
try {
  const input = { requestId: randomUUID(), text: 'Explain this selected score matrix.', model3d: { lessonId: artifact.id, step: 'scores', block: 'scores', model: 'llama-3.1-8b', layer: 31, head: 31 } };
  const response = await post('/api/personal-agents/tutor/messages', input);
  assert.equal(response.status, 202);
  const receipt = await response.json();
  assert.deepEqual(receipt.payload.model3d, input.model3d);
  assert.equal((await (await post('/api/personal-agents/tutor/messages', input)).json()).id, receipt.id);
  await roles.pump('tutor'); assert.equal(calls, 1); assert.match(prompt, /"block":"scores"/);
  assert.equal(modelExplorerReply(roles.snapshot('tutor'), receipt.id).state, 'completed');
  assert.equal(modelExplorerReply(roles.snapshot('tutor'), randomUUID()).state, 'waiting');
  assert.equal((await post('/api/personal-agents/tutor/messages', { ...input, requestId: randomUUID(), model3d: { ...input.model3d, head: 32 } })).status, 400);
  assert.equal(calls, 1);
  console.log('pass: native model document, validated Tutor metadata, idempotent send and correlated reply through Hono.');
  if (apiOnly) process.exitCode = 0;
  else {
    browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
    for (const width of [1440,390]) for (const theme of ['light','dark'] as const) {
      const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme, reducedMotion: 'reduce', locale: 'en-US' });
      await context.addInitScript(({ theme }) => { if (window !== window.top) return; localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); }, { theme });
      const external: string[] = [], errors: string[] = [];
      await context.route('**/*', route => { const url = new URL(route.request().url()); if (!['127.0.0.1','localhost'].includes(url.hostname)) { external.push(url.href); return route.abort(); } return route.continue(); });
      const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${bench.base}/bibliotheque/${artifact.id}`);
      await page.locator('.ndoc__article').waitFor();
      const name = `${theme}-${width}`;
      if (baseline) { await shot(page, `before-${name}`); await context.close(); continue; }
      const explorer = page.locator('.m3d'); await explorer.waitFor();
      await selectExplorer(page, 'Model', 'llama-3.1-8b');
      const canvas = explorer.locator('canvas');
      await page.waitForFunction(() => document.querySelector('.m3d canvas')?.getAttribute('data-instances') === '34');
      assert.equal(await explorer.locator('.m3d-fallback').count(), 0, 'WebGL2 must render; a fallback is not a performance pass');
      assert.equal(await explorer.locator('[data-label^="layer-"]').count(), 32);
      await checkShapes(page); await checkLabelLayout(page);
      if (width >= 1200) {
        const initialHeight = await canvas.evaluate(node => node.clientHeight);
        await explorer.locator('.m3d-lesson').evaluate(node => { node.style.minHeight = `${node.parentElement!.querySelector<HTMLElement>('.m3d-workspace')!.offsetHeight + 240}px`; });
        await page.waitForFunction(height => document.querySelector('canvas.m3d-canvas')!.clientHeight >= height + 200, initialHeight);
        await checkLabelLayout(page); await shot(page, `after-expanded-canvas-${name}`);
        await explorer.locator('.m3d-lesson').evaluate(node => { node.style.minHeight = ''; });
        await waitForScene(page);
      }
      const lessonBounds = await explorer.locator('.m3d-lesson').boundingBox(), sceneBounds = await canvas.boundingBox();
      assert.ok(lessonBounds && sceneBounds);
      if (width >= 1200) assert.ok(sceneBounds.x >= lessonBounds.x + lessonBounds.width, 'the scene occupies the right pane beside the step text');
      else assert.ok(sceneBounds.y >= lessonBounds.y + lessonBounds.height, 'the scene stacks below the step text');
      await canvas.scrollIntoViewIfNeeded(); await shot(page, `after-stack-${name}`);
      await canvas.focus(); await canvas.press('ArrowRight');
      await page.waitForFunction(() => Number(document.querySelector('.m3d canvas')?.getAttribute('data-yaw')) > -.45);
      await canvas.press('='); await page.waitForFunction(() => Number(document.querySelector('.m3d canvas')?.getAttribute('data-zoom')) > 1);
      await canvas.press(']'); assert.equal(await explorer.getByRole('combobox', { name: 'Layer', exact: true }).innerText(), '2');
      await canvas.press('Home');
      const rect = await canvas.boundingBox(); assert.ok(rect);
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2); await page.mouse.down();
      await page.mouse.move(rect.x + rect.width / 2 + 60, rect.y + rect.height / 2 + 15, { steps: 8 }); await page.mouse.up();
      await page.waitForFunction(() => Number(document.querySelector('.m3d canvas')?.getAttribute('data-yaw')) > -.1);
      await page.mouse.wheel(0,-100);
      await page.waitForFunction(() => Number(document.querySelector('.m3d canvas')?.getAttribute('data-zoom')) > 1);
      await explorer.getByRole('button', { name: 'Reset view', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('.m3d canvas')?.getAttribute('data-yaw') === '-0.45');
      // Picking and drawing share one matrix in the renderer (src/lib/modelScene.ts draw/pick). Check the wiring:
      // a click on the stack selects a layer block, and the Layer control follows that block.
      const target = MODEL_SPECS['llama-3.1-8b'], bounds = await canvas.boundingBox(); assert.ok(bounds);
      await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await page.waitForFunction(() => /^layer-\d+$/.test(document.querySelector('.m3d canvas')?.getAttribute('data-selected') ?? ''));
      const picked = Number((await canvas.getAttribute('data-selected'))!.slice(6));
      assert.ok(picked >= 0 && picked < target.layers);
      assert.equal(await explorer.getByRole('combobox', { name: 'Layer', exact: true }).innerText(), String(picked + 1), 'the Layer control follows the clicked block');
      await goToStep(page, 'embedding');
      assert.equal(await canvas.getAttribute('data-selected'), 'embedding');
      assert.equal(await explorer.locator('[data-label="embedding"]').getAttribute('data-shape'), shapeText([target.vocab, target.hidden]));
      assert.equal(await explorer.locator('[data-product="token-row"]').evaluate(node => node.getAttribute('points')?.trim().split(/\s+/).length), 4, 'the token row is projected onto the embedding block');
      await checkShapes(page); await canvas.scrollIntoViewIfNeeded(); await shot(page, `after-embedding-${name}`);
      await goToStep(page, 'queries');
      await explorer.getByRole('button', { name: 'Show me why', exact: true }).click();
      await checkLabelLayout(page);
      await goToStep(page, 'scores');
      assert.equal(await explorer.getByRole('combobox', { name: 'View', exact: true }).innerText(), 'One head');
      await explorer.getByRole('button', { name: 'Show me why', exact: true }).click();
      assert.ok(await explorer.getByText('Masked', { exact: true }).count() > 0);
      assert.match(await explorer.locator('.m3d-inspector h4').innerText(), /11 × 11/);
      await checkShapes(page); await checkLabelLayout(page);
      assert.equal(await explorer.locator('[data-label="k"]').getAttribute('data-shape'), shapeText([target.headDim, target.example.tokens]));
      await checkScorePlays(page, target, name, shots);
      assert.equal(await explorer.locator('.m3d-flow polyline').first().evaluate(node => getComputedStyle(node).animationName), 'none');
      await checkSlicePositions(page, target);
      await explorer.locator('.m3d-inspector').scrollIntoViewIfNeeded(); await shot(page, `after-scores-${name}`);
      await canvas.scrollIntoViewIfNeeded(); await shot(page, `after-play-${name}`);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await explorer.getByLabel('Ask the Tutor about this block', { exact: true }).fill('Explain this score matrix in the current lesson.');
      await explorer.getByRole('button', { name: 'Ask Tutor', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('.m3d-ask')?.textContent?.includes('Your question is saved.'));
      await roles.pump('tutor');
      await explorer.getByText('Synthetic reply: a query position compares with each key position.', { exact: true }).waitFor({ timeout: 10000 });
      assert.match(prompt, /"lessonId":"model-explorer-example"/); assert.match(prompt, /"step":"scores"/);
      await shot(page, `after-answer-${name}`);
      await goToStep(page, 'cache');
      await explorer.getByRole('button', { name: 'Show me why', exact: true }).click();
      assert.match(await explorer.locator('.m3d-explanation').innerText(), /125 MiB instead of 500 MiB/);
      await explorer.locator('.m3d-explanation').scrollIntoViewIfNeeded(); await shot(page, `after-cache-${name}`);
      await goToStep(page, 'logits');
      assert.equal(await canvas.getAttribute('data-selected'), 'logits');
      assert.equal(await explorer.locator('[data-label="logits"]').getAttribute('data-shape'), shapeText([target.hidden, target.vocab]));
      await checkShapes(page); await checkLabelLayout(page); await canvas.scrollIntoViewIfNeeded(); await shot(page, `after-logits-${name}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'page must not scroll horizontally');
      assert.equal(await explorer.evaluate(element => [...element.querySelectorAll('*')].filter(el => el.textContent?.trim() && Number.parseFloat(getComputedStyle(el).fontSize) < 13).length), 0, 'explorer text is at least 13 px');
      await selectExplorer(page, 'View', 'model');
      await canvas.scrollIntoViewIfNeeded();
      const beforeOffline = await canvas.getAttribute('data-yaw');
      await context.setOffline(true); await canvas.focus(); await canvas.press('ArrowLeft');
      await page.waitForFunction(before => document.querySelector('.m3d canvas')?.getAttribute('data-yaw') !== before, beforeOffline);
      await context.setOffline(false);
      if (width === 1440 && theme === 'light') {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const framesBefore = Number(await canvas.getAttribute('data-frames'));
        // A string, not a function: tsx would wrap a named inner function with a __name helper the page does not have.
        const intervals = await page.evaluate(`new Promise(resolve => {
          const node = document.querySelector('.m3d canvas'); const times = []; let previous = 0, count = 0;
          const tick = at => { if (previous && count > 20) times.push(at - previous); previous = at; node.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); if (++count < 141) requestAnimationFrame(tick); else resolve(times); };
          requestAnimationFrame(tick);
        })`) as number[];
        const mean = intervals.reduce((a,b) => a+b,0) / intervals.length, p95 = [...intervals].sort((a,b) => a-b)[Math.floor(intervals.length * .95)];
        const drawnFrames = Number(await canvas.getAttribute('data-frames')) - framesBefore;
        assert.ok(drawnFrames >= 120, 'frame timing includes actual WebGL draws');
        assert.equal(await explorer.locator('[data-label^="layer-"]').count(), 32);
        assert.equal(await canvas.getAttribute('data-instances'), '34');
        assert.equal(await explorer.locator('.m3d-fallback').count(), 0);
        const measurement = { layers: MODEL_SPECS['llama-3.1-8b'].layers, instances: 34, drawnFrames, meanMs: mean, p95Ms: p95, fps: 1000 / mean };
        console.log(`frame measurement: ${JSON.stringify(measurement)}`);
        if (shots) writeFileSync(join(shots, 'frames.json'), JSON.stringify(measurement, null, 2));
        assert.ok(mean <= 1000 / 60 * 1.05 && p95 <= 1000 / 60 * 1.2, '60 fps target: mean frame interval ≤17.5 ms, p95 ≤20 ms');
      }
      await checkDefaultPositions(page);
      await selectExplorer(page, 'Model', 'tiny-gpt');
      await page.waitForFunction(() => document.querySelector('.m3d')?.getAttribute('data-model') === 'tiny-gpt');
      const tinySteps: string[] = [];
      for (const step of defaultModelSteps(MODEL_SPECS['tiny-gpt'])) {
        await goToStep(page, step.id);
        if (step.id === 'scores') {
          await explorer.getByRole('button', { name: 'Show me why', exact: true }).click(); await waitForScene(page);
          await checkScorePlays(page, MODEL_SPECS['tiny-gpt'], name, shots);
        }
        await checkLabelLayout(page);
        tinySteps.push((await explorer.locator('.m3d-layout').getAttribute('data-step'))!);
        assert.doesNotMatch(await explorer.locator('.m3d-lesson').innerText(), /query heads share each key\/value head|Predict the cache saving/);
      }
      await checkDefaultPositions(page);
      assert.ok(!tinySteps.includes('cache')); await checkShapes(page);
      await checkPredictionLessons(page, name);
      await checkDeclaredVisibility(page, name);
      assert.deepEqual(errors, []); assert.deepEqual(external, []);
      await context.close(); console.log(`pass: 32 layers + endpoints, prediction masking and reset, labels inside canvas without overlap, right pane, score playback, reduced motion, keyboard, drag, wheel, causal slice, Tutor reply, offline controls, ${name}.`);
    }
  }
} finally { await browser?.close(); await bench.stop(); }

async function selectExplorer(page: Page, name: string, value: string) {
  const labels: Record<string, string> = { 'llama-3.1-8b': 'Llama 3.1 8B', 'tiny-gpt': 'Tiny GPT', model: 'Whole model', layer: 'One layer', head: 'One head', norm: MODEL_SPECS[await selectedModel(page)].norm };
  const explorer = page.locator('.m3d');
  await explorer.getByRole('combobox', { name, exact: true }).click();
  await explorer.getByRole('option', { name: labels[value], exact: true }).click();
  assert.equal(await explorer.getByRole('combobox', { name, exact: true }).innerText(), labels[value]);
}

async function selectedModel(page: Page): Promise<keyof typeof MODEL_SPECS> {
  const explorer = page.locator('.m3d');
  const id = await explorer.getAttribute('data-model') as keyof typeof MODEL_SPECS;
  assert.ok(id && MODEL_SPECS[id], `known model: ${id}`);
  const control = explorer.getByRole('combobox', { name: 'Model', exact: true });
  const label = await control.count() ? await control.innerText() : await explorer.locator('.m3d-header > p').innerText();
  assert.equal(label, MODEL_SPECS[id].name, 'the model name agrees with the rendered scene');
  return id;
}
