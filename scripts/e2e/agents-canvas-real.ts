import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { projectAgentCanvas, conversationIdentity, type CanvasModel, type CanvasView } from '../../src/lib/agentCanvas';
import { CANVAS_STORAGE_KEY } from '../../src/lib/agentCanvasLayout';
import { isCareerText } from '../../shared/private-text';
import type { AgentSession } from '../../shared/contracts';
import { assertCanvasBench, loadCanvasSnapshots, startCanvasReplay } from '../chat-bench/canvas-server';

// Private snapshots stay outside the repository. All mutations affect only replay memory.
// CANVAS_DATA_DIR=/private/snapshots node --import tsx scripts/chat-bench/run.ts \
//   --script scripts/e2e/agents-canvas-real.ts --shots /private/tree-shots --no-write
assertCanvasBench();
const arg = (flag: string) => { const at = process.argv.indexOf(flag); return at >= 0 ? process.argv[at + 1] : undefined; };
if (!process.env.CANVAS_DATA_DIR) throw Error('Set CANVAS_DATA_DIR to the private snapshot folder.');
const data = loadCanvasSnapshots(process.env.CANVAS_DATA_DIR);
const replay = await startCanvasReplay(data, process.env.CHAT_BENCH_DIST ?? 'dist');
if (process.argv.includes('--serve')) { console.error(`Read-only tree replay: ${replay.base}/agents?view=canvas&observer=1`); await new Promise(() => undefined); }
const shots = arg('--shots');
if (!shots) { await replay.stop(); throw Error('Set --shots to a private directory outside the repository.'); }
const output = resolve(shots), repo = resolve(import.meta.dirname, '../..');
if (output === repo || output.startsWith(`${repo}/`)) { await replay.stop(); throw Error('Keep real-data screenshots outside the repository.'); }
mkdirSync(output, { recursive: true });
const options = { now: Date.parse(data.work.observedAt), mainAgents: data.mainAgents, personalAgents: data.personalAgents };
const models = Object.fromEntries((['agent', 'ticket', 'project'] as const).map(view => [view, projectAgentCanvas(data.workspace, data.work, { ...options, view })])) as Record<CanvasView, CanvasModel>;
const model = models.agent;
const manager = model.nodes.find(n => n.kind === 'agent' && n.label.trim().toLowerCase() === 'atlas manager');
assert.ok(manager, 'The snapshot contains the Atlas manager.');
assert.equal(manager.groupId, 'atlas'); assert.equal(manager.parentId, null); assert.equal(manager.isLead, true);
assert.ok(manager.origin, 'A cross-group launch remains provenance.');
assert.equal([...model.conversations.values()].reduce((n, c) => n + c.members.length, 0), data.workspace.sessions.length);
for (const root of model.boundRoots) {
  const node = model.nodes.find(n => n.conversationId === root);
  if (node) { assert.equal(node.parentId, null); assert.equal(node.isLead, true); }
}
for (const link of model.lineage) {
  const child = model.conversations.get(link.target)!;
  const references = child.members.flatMap(s => [s.spawnedBy?.parentSessionId, s.spawnedBy?.parentNativeId, s.desktopConversation?.parent?.sessionId,
    s.nativeActions?.forkedFrom?.nativeId, s.nativeActions?.continuedFrom?.sessionId, s.nativeActions?.continuedFrom?.nativeId]);
  assert.ok(references.some(id => id && model.conversationOf.get(id) === link.source), 'Each native relationship has explicit source evidence.');
}
const recall = [...model.jobs.values()].find(j => j.workflow === 'work-recall');
assert.ok(recall);
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
const pageErrors: string[] = [], captures = new Set<string>();
let reachedSources = 0;
const SCENES = ['agent-1440', 'ticket-1440', 'project-1440', 'agent-390', 'ticket-390', 'project-390',
  'agent-selected-1440', 'agent-selected-390', 'readers-folded', 'readers-expanded', 'path-hover'];
const attr = (name: string, value: string) => `[${name}=${JSON.stringify(value)}]`;
const ready = (page: Page) => page.locator('[data-canvas-ready="true"]').waitFor({ timeout: 20_000 });
const address = (view: CanvasView, days = 1) => `${replay.base}/agents?view=canvas&map=${view}&days=${days}&observer=1`;
const screen = async (page: Page, theme: string, scene: string) => { const name = `${theme}-${scene}.png`; await page.screenshot({ path: join(output, name) }); captures.add(name); };
const closeInspector = async (page: Page) => { const close = page.getByRole('button', { name: 'Close details', exact: true }); if (await close.count()) await close.click(); };
// Canvas panning is not DOM scrolling. Move the actual React Flow camera until the whole card is inside the map.
const focusNode = async (page: Page, id: string) => {
  const target = page.locator(`.react-flow__node${attr('data-id', id)}`);
  await target.waitFor();
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const node = await target.boundingBox(), map = await page.locator('.acanvas__map').boundingBox();
    assert.ok(node && map);
    const gap = 12;
    if (node.x >= map.x + gap && node.x + node.width <= map.x + map.width - gap
      && node.y >= map.y + gap && node.y + node.height <= map.y + map.height - gap) return;
    const dx = map.x + map.width / 2 - node.x - node.width / 2;
    const dy = map.y + map.height / 2 - node.y - node.height / 2;
    // React Flow's default wheel pan speed is 0.5. Re-read geometry after every move, including text reflow.
    const wheelPoint = await page.evaluate(() => {
      const r = document.querySelector('.acanvas__map')!.getBoundingClientRect();
      for (const fx of [.02, .98, .25, .5, .75]) for (const fy of [.5, .25, .75]) {
        const x = r.left + r.width * fx, y = r.top + r.height * fy, hit = document.elementFromPoint(x, y);
        if (hit?.closest('.react-flow') && !hit.closest('button,.nopan,.nowheel,.react-flow__controls,.react-flow__minimap')) return { x, y };
      }
      return null;
    });
    assert.ok(wheelPoint, 'An uncovered canvas point is available for panning.');
    await page.mouse.move(wheelPoint.x, wheelPoint.y);
    await page.mouse.wheel(-dx * 2, -dy * 2);
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  }
  throw Error('The canvas could not frame the requested node.');
};
const clickNode = async (page: Page, id: string) => { await focusNode(page, id); await page.locator(attr('data-canvas-node', id)).click(); };
const readable = async (page: Page) => {
  await page.waitForFunction(() => {
    const zoom = Number(document.querySelector<HTMLElement>('[data-canvas-zoom]')?.dataset.canvasZoom ?? 0);
    return [...document.querySelectorAll<HTMLElement>('.tree-name,.tree-meta,.tree-more,.tree-ticket-ref')]
      .filter(e => e.textContent?.trim()).every(e => parseFloat(getComputedStyle(e).fontSize) * zoom >= 13.95);
  });
  assert.doesNotMatch(await page.locator('.agents-canvas').innerText(), /\bunknown\b/i);
  assert.equal(await page.locator('[data-kind="project"]').filter({ hasText: /reader-\d+/i }).count(), 0);
  assert.equal(await page.locator('[data-kind="agent"]').evaluateAll(nodes => nodes.every(node => {
    const style = getComputedStyle(node); return parseFloat(style.borderWidth) === 0 && (style.backgroundColor === 'transparent' || style.backgroundColor === 'rgba(0, 0, 0, 0)');
  })), true, 'Agents have text and dots, without boxes.');
};
const visibleTreeEdges = async (page: Page, forest: CanvasModel) => {
  const handle = await page.waitForFunction(tree => {
    const map = document.querySelector('.acanvas__map')!.getBoundingClientRect();
    const sources = new Set(tree.map(e => e.source));
    const parents = [...document.querySelectorAll<HTMLElement>('[data-canvas-node]')].filter(node => {
      const r = node.getBoundingClientRect(); return sources.has(node.dataset.canvasNode!) && r.left >= map.left && r.right + 14 <= map.right && r.top >= map.top && r.bottom <= map.bottom;
    }).map(node => node.dataset.canvasNode!);
    const byId = new Map(tree.map(e => [e.id, e.source]));
    const paths = [...document.querySelectorAll<SVGPathElement>('.react-flow__edge .react-flow__edge-path')].filter(path => {
      const id = path.closest('.react-flow__edge')?.getAttribute('data-id') ?? '';
      if (!byId.has(id)) return false;
      const style = getComputedStyle(path), length = path.getTotalLength(), matrix = path.getScreenCTM();
      if (!matrix || length <= 0 || parseFloat(style.strokeWidth) <= 0 || style.stroke === 'none' || style.stroke === 'transparent'
        || style.opacity === '0' || style.strokeOpacity === '0' || style.visibility === 'hidden' || style.display === 'none') return false;
      for (let i = 0; i <= 40; i += 1) { const p = path.getPointAtLength(length * i / 40).matrixTransform(matrix);
        if (p.x >= map.left && p.x <= map.right && p.y >= map.top && p.y <= map.bottom) return true; }
      return false;
    });
    const connected = new Set(paths.map(p => byId.get(p.closest('.react-flow__edge')!.getAttribute('data-id')!)));
    return parents.length > 0 && paths.length >= parents.length && parents.every(id => connected.has(id)) ? { parents: parents.length, paths: paths.length } : false;
  }, forest.edges.filter(e => e.kind === 'tree').map(({ id, source }) => ({ id, source })), { timeout: 10_000 });
  const counts = await handle.jsonValue();
  assert.ok(counts && counts.paths >= counts.parents, 'Each visible parent has a rendered curve with non-zero stroke width and length.');
};
const checkManager = async (page: Page) => {
  const node = page.locator(attr('data-conversation-id', manager.conversationId!)).first();
  assert.equal(await node.getAttribute('data-is-lead'), 'true');
  assert.match(await node.locator('[data-launch-origin]').getAttribute('data-launch-origin') ?? '', /^launched from La Régie/);
};
const openAgent = async (page: Page) => {
  await clickNode(page, manager.id);
  await page.locator('[data-canvas-inspector] .agent-workspace').waitFor();
  assert.ok(await page.getByRole('link', { name: 'Open chat', exact: true }).count());
  assert.equal(decodeURIComponent(new URL(page.url()).pathname.split('/').at(-1)!), manager.sessionId);
};
const runControls = async (page: Page) => {
  const waiting = manager;
  await page.locator('[data-fit-view]').click();
  await page.waitForFunction(() => { const zoom = Number(document.querySelector<HTMLElement>('[data-canvas-zoom]')?.dataset.canvasZoom); return zoom >= .6 - .001 && zoom <= 1.001; });
  // A real drag, reload and pan/zoom restore. Auto placements persist separately from explicit pins.
  await page.getByRole('button', { name: 'Reset layout', exact: true }).click(); await ready(page);
  await focusNode(page, waiting.id);
  const draggable = page.locator(attr('data-canvas-node', waiting.id)).locator('.tree-name');
  const box = await draggable.boundingBox(); assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 62, box.y + box.height / 2 + 46, { steps: 10 }); await page.mouse.up();
  const mapBox = await page.locator('.acanvas__map').boundingBox(); assert.ok(mapBox);
  const beforePan = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '{}').viewport ?? { x: 0, y: 8, zoom: 1 }, CANVAS_STORAGE_KEY);
  await page.mouse.move(mapBox.x + 100, mapBox.y + 100); await page.mouse.wheel(0, 100);
  await page.waitForFunction(({ key, before }) => {
    const v = JSON.parse(localStorage.getItem(key) ?? '{}').viewport;
    return v && (Math.abs(v.x - before.x) > .5 || Math.abs(v.y - before.y) > .5 || Math.abs(v.zoom - before.zoom) > .001);
  }, { key: CANVAS_STORAGE_KEY, before: beforePan });
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), CANVAS_STORAGE_KEY);
  assert.ok(saved.pins[waiting.id], 'The drag saved a pin.');
  assert.ok(Object.keys(saved.positions).length > Object.keys(saved.pins).length, 'Automatic placements are saved alongside pins.');
  const pin = saved.pins[waiting.id];
  const view = saved.viewport;
  await page.reload(); await ready(page);
  const reloaded = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), CANVAS_STORAGE_KEY);
  assert.deepEqual(reloaded.pins[waiting.id], pin);
  assert.deepEqual(reloaded.positions, saved.positions, 'Reload preserves every automatic placement and pin.');
  assert.deepEqual(reloaded.viewport, view);
  const actualPosition = await page.locator(`.react-flow__node${attr('data-id', waiting.id)}`).evaluate(e => {
    const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec((e as HTMLElement).style.transform);
    return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
  });
  assert.deepEqual(actualPosition, pin, 'The rendered card reloads at its pinned position.');
  await page.waitForFunction(view => {
    const transform = (document.querySelector('.react-flow__viewport') as HTMLElement)?.style.transform ?? '';
    const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\) scale\(([-\d.]+)\)/.exec(transform);
    return match && Math.abs(Number(match[1]) - view.x) < .01 && Math.abs(Number(match[2]) - view.y) < .01 && Math.abs(Number(match[3]) - view.zoom) < .001;
  }, view);
  const positions = () => page.locator('.react-flow__node').evaluateAll(elements => Object.fromEntries(elements.map(e => [e.getAttribute('data-id'), (e as HTMLElement).style.transform])));
  const more = page.locator(`[data-expand=${JSON.stringify(manager.id)}]`);
  if (await more.count()) {
    await focusNode(page, `more:${manager.id}`); await more.click();
    await page.locator(`[data-canvas-node=${JSON.stringify(`more:${manager.id}`)}]`).waitFor({ state: 'detached' }); await ready(page);
  }
  const before = await positions();
  const parent = model.conversations.get(waiting.conversationId!)!.session;
  const synthetic: AgentSession = { ...parent, id: 'canvas-synthetic-child', nativeId: 'canvas-synthetic-child', title: 'Synthetic layout check',
    nativeName: 'Synthetic layout check', nativeTitle: null, desktopConversation: undefined, identity: undefined, worker: undefined, preferences: undefined, nativeActions: undefined,
    state: 'working', kind: 'background', archived: null, lastActivityAt: data.work.observedAt, lastInteractionAt: null,
    registration: null, spawnedBy: { parentSessionId: parent.id, parentNativeId: parent.nativeId!, childRef: 'canvas-synthetic-child', address: 'conversation', relation: 'spawn', source: 'Synthetic e2e input' } };
  replay.addSession(synthetic);
  // The regular workspace refresh reads only the in-memory replay. No test-only production endpoint exists.
  await page.locator(attr('data-canvas-node', conversationIdentity(synthetic))).waitFor({ timeout: 25_000 });
  await ready(page);
  const after = await positions();
  for (const [id, position] of Object.entries(before)) assert.equal(after[id], position, 'Adding a child leaves every existing node in place.');
  await page.reload(); await ready(page);
  const afterReload = await positions();
  for (const [id, position] of Object.entries(after)) assert.equal(afterReload[id], position, 'Reload preserves every existing and newly added position.');

};
try {
  for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'system'); } catch {} });
    const page = await context.newPage(); page.on('pageerror', e => pageErrors.push(e.message));
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      for (const view of ['agent', 'ticket', 'project'] as const) {
        await page.goto(address(view)); await ready(page); await readable(page);
        assert.ok(await page.getByText('Real data snapshot · read-only', { exact: true }).count());
        assert.equal(await page.getByText('Demo · synthetic data', { exact: true }).count(), 0);
        assert.equal(await page.getByRole('button', { name: `By ${view}`, exact: true }).getAttribute('aria-pressed'), 'true');
        const root = models[view].nodes.find(n => !n.parentId && models[view].edges.some(e => e.source === n.id))!;
        if (width === 390) await focusNode(page, root.id);
        await visibleTreeEdges(page, models[view]);
        if (view === 'agent') await checkManager(page);
        if (view === 'agent' && width === 1440) for (const node of model.nodes.filter(n => n.needsYou && n.kind === 'agent')) {
          const box = await page.locator(attr('data-canvas-node', node.id)).boundingBox(), map = await page.locator('.acanvas__map').boundingBox();
          assert.ok(box && map && box.x >= map.x && box.x + box.width <= map.x + map.width && box.y >= map.y && box.y + box.height <= map.y + map.height,
            'The first screen shows every waiting agent and its ticket reference.');
        }
        for (const ticket of models[view].nodes.filter(n => n.kind === 'ticket' && isCareerText(n.label))) {
          assert.equal(await page.locator(`${attr('data-canvas-node', ticket.id)} .tree-meta`).innerText(), 'Private ticket');
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await screen(page, theme, `${view}-${width}`);
      }
    }
    // Every grouping is a real control, and a wider window cannot lose an eligible source.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(address('agent')); await ready(page);
    await page.getByRole('button', { name: 'By ticket', exact: true }).click(); await ready(page);
    await page.waitForURL(url => url.searchParams.get('map') === 'ticket');
    await page.getByRole('button', { name: 'By project', exact: true }).click(); await ready(page);
    await page.waitForURL(url => url.searchParams.get('map') === 'project');
    await page.getByRole('button', { name: '7 days', exact: true }).click(); await ready(page);
    assert.ok(projectAgentCanvas(data.workspace, data.work, { ...options, view: 'project', days: 7 }).stats.active >= model.stats.active);
    await page.goto(address('agent')); await ready(page);
    const childEdge: CanvasModel['edges'][number] | undefined = model.edges.find(e => e.source === manager.id);
    assert.ok(childEdge);
    await focusNode(page, childEdge.target); await page.locator(attr('data-canvas-node', childEdge.target)).hover();
    await page.locator('.ac-edge.is-path').first().waitFor(); await screen(page, theme, 'path-hover');
    await openAgent(page); await screen(page, theme, 'agent-selected-1440'); await closeInspector(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await openAgent(page); await screen(page, theme, 'agent-selected-390'); await closeInspector(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(address('agent')); await ready(page);
    const job: CanvasModel['nodes'][number] | undefined = model.nodes.find(n => n.jobId === recall.id); assert.ok(job);
    await focusNode(page, job.id); await screen(page, theme, 'readers-folded');
    await clickNode(page, job.id); await page.locator('[data-expanded-job]').waitFor();
    assert.equal(await page.locator('[data-expanded-job] [data-source-session]').count(), recall.members.length);
    await screen(page, theme, 'readers-expanded');
    if (theme === 'light') for (const s of recall.members) {
      if (!await page.locator('[data-expanded-job]').count()) { await closeInspector(page); await clickNode(page, job.id); }
      await page.locator(`[data-expanded-job] ${attr('data-source-session', s.id)}`).click();
      await page.locator('[data-canvas-inspector] .agent-workspace').waitFor();
      await page.waitForURL(url => decodeURIComponent(url.pathname.split('/').at(-1)!) === s.id);
      reachedSources += 1;
    }
    await context.close();
  }
  for (const theme of ['light', 'dark']) for (const scene of SCENES) { const name = `${theme}-${scene}.png`; assert.ok(captures.has(name) && existsSync(join(output, name)), `Missing screenshot: ${name}`); }
  assert.equal(captures.size, 22, 'Both complete screenshot sets belong to this run.');
  const controls = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  try {
    const page = await controls.newPage(); page.on('pageerror', e => pageErrors.push(e.message));
    await page.goto(address('agent')); await ready(page); await runControls(page);
  } finally { replay.reset(); await controls.close(); }
  // Sol review, PR 144: masking reaches the screen-reader label at once, without a reload. The switch never shows to an
  // observer (a cookie), so this step uses a fresh context on the replay without observer mode (a throwaway local server).
  const owner = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  try {
    const page = await owner.newPage(); page.on('pageerror', e => pageErrors.push(e.message));
    await page.goto(address('agent', 7).replace('&observer=1', '')); await ready(page);
    const privateLabel = /^Private (agent|conversation)$/;
    const labels = async () => page.locator('.react-flow__node[aria-label]').evaluateAll(nodes => nodes.map(n => [n.getAttribute('data-id'), n.getAttribute('aria-label')] as const));
    const maskedIds = (await labels()).filter(([, l]) => l && privateLabel.test(l)).map(([id]) => id);
    assert.ok(maskedIds.length > 0, 'the real 7-day snapshot holds at least one private node');
    await page.getByRole('button', { name: 'Reveal private text' }).click();
    await page.waitForFunction(ids => ids.some(id => !/^Private (agent|conversation)$/.test(document.querySelector(`.react-flow__node[data-id="${CSS.escape(id!)}"]`)?.getAttribute('aria-label') ?? '')), maskedIds);
    await page.getByRole('button', { name: 'Mask private text' }).click();
    await page.waitForFunction(ids => ids.every(id => /^Private (agent|conversation)$/.test(document.querySelector(`.react-flow__node[data-id="${CSS.escape(id!)}"]`)?.getAttribute('aria-label') ?? '')), maskedIds);
  } finally { await owner.close(); }
  assert.deepEqual(pageErrors, []);
  const report = { design: 'Approved text tree', screenshotsWritten: captures.size, sourceSessions: model.totalSessions,
    conversations: model.conversations.size, explicitLineage: model.lineage.length, stats: model.stats, reachedSources,
    views: Object.fromEntries(Object.entries(models).map(([view, m]) => [view, { nodes: m.nodes.length, edges: m.edges.length }])),
    groups: model.groups.map(g => ({ ...g, label: isCareerText(g.label) ? 'Private project' : g.label })),
    nativeOpen: 'Not executed. The replay refuses native operations.', chatHistory: 'Not in the snapshots.', screenshots: output };
  writeFileSync(join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ result: 'pass', captures: captures.size, sourcesReached: reachedSources, pageErrors: pageErrors.length }));
} finally { await browser.close(); await replay.stop(); }
