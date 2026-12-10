import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CardFigure, sceneFrames } from '../src/components/CardFigure';
import { figureLayout, type CardDraw } from '../shared/question-preview';

const today: CardDraw = { nodes: [
  { id: 'worker', kind: 'agent', label: 'Worker', value: 'Idle' },
  { id: 'store', kind: 'database', label: 'Store', value: 'v1' },
], edges: [{ from: 'worker', to: 'store' }] };
const option: CardDraw = { nodes: [
  { id: 'worker', kind: 'agent', label: 'Worker', value: 'Running' },
  { id: 'queue', kind: 'queue', label: 'Queue' },
], edges: [{ from: 'queue', to: 'worker' }] };
const all = [today, option];
const render = (draw: CardDraw) => renderToStaticMarkup(createElement(CardFigure, { draw, today, all, label: 'Synthetic figure' }));

test('draw scenes retain shared node identities at their scene positions', () => {
  const before = render(today), after = render(option);
  const frames = sceneFrames(all, 'row');
  const start = frames.placed.get(today)!.at.worker, end = frames.placed.get(option)!.at.worker;
  assert.notDeepEqual(start, end, 'the fixture exercises an actual position change');
  for (const [html, at] of [[before, start], [after, end]] as const) {
    assert.equal((html.match(/data-node="worker"/g) ?? []).length, 1);
    assert.ok(html.includes(`data-node="worker" style="transform:translate(${at.x}px, ${at.y}px)`));
  }
  assert.equal(/viewBox="([^"]+)"/.exec(before)?.[1], /viewBox="([^"]+)"/.exec(after)?.[1], 'the viewport stays stable during the morph');
});

test('scene-only nodes stay mounted with an absent state for their fade', () => {
  const before = render(today), after = render(option);
  assert.match(before, /class="cfig-node is-absent" data-node="queue"/);
  assert.match(after, /class="cfig-node is-new" data-node="queue"/);
  assert.match(before, /class="cfig-node is-same" data-node="store"/);
  assert.match(after, /class="cfig-node is-absent" data-node="store"/);
});

test('the drawing exposes changed labels, values and statuses without requiring a browser', () => {
  const changed: CardDraw = { ...today, nodes: [{ ...today.nodes[0], label: 'Active worker', value: 'Running', status: 'blocked' }, today.nodes[1]] };
  const html = render(changed);
  assert.match(html, /class="cfig-node is-blocked" data-node="worker"/);
  assert.ok(html.includes('Active worker'));
  assert.ok(html.includes('Running'));
  assert.ok(!html.includes('aria-hidden="true" data-node="worker"'));
});

test('arrows keep their identity and follow their nodes between scenes', () => {
  const shared: CardDraw = { nodes: [...today.nodes, { id: 'log', kind: 'file', label: 'Log' }], edges: [...today.edges!, { from: 'worker', to: 'log', label: 'appends' }] };
  const moved: CardDraw = { nodes: [...option.nodes, { id: 'log', kind: 'file', label: 'Log' }], edges: [...option.edges!, { from: 'worker', to: 'log', label: 'appends' }] };
  const scenes = [shared, moved];
  const draw = (scene: CardDraw) => renderToStaticMarkup(createElement(CardFigure, { draw: scene, today: shared, all: scenes, label: 'Synthetic figure' }));
  const course = (html: string) => /data-edge="worker&gt;log"><path d="([^"]+)" style="d:path\(&quot;([^&]+)&quot;\)"/.exec(html);
  const before = course(draw(shared)), after = course(draw(moved));
  assert.ok(before && after, 'the shared arrow is drawn in both scenes');
  assert.equal(before[1], before[2], 'the CSS course matches the attribute, so the browser can interpolate it');
  assert.notEqual(before[1], after[1], 'the arrow follows the node that moved');
  // One arrow leaves and one comes: both stay mounted, so their opacity can fade.
  assert.match(draw(moved), /class="cfig-edge is-absent" data-edge="worker&gt;store">/);
  assert.match(draw(moved), /class="cfig-edge is-new" data-edge="queue&gt;worker">/);
});

test('an arrow that leaves keeps its label for the fade', () => {
  const labelled: CardDraw = { ...today, edges: [{ from: 'worker', to: 'store', label: 'writes' }] };
  const html = renderToStaticMarkup(createElement(CardFigure, { draw: option, today: labelled, all: [labelled, option], label: 'Synthetic figure' }));
  assert.match(html, /data-edge="worker&gt;store">.*?<text[^>]*>writes<\/text>/);
});

test('every scene is centred in one frame that keeps the same size, in both directions', () => {
  for (const direction of ['row', 'column'] as const) {
    const frames = sceneFrames(all, direction);
    for (const draw of all) {
      const placed = frames.placed.get(draw)!, own = figureLayout([draw], direction);
      for (const node of draw.nodes) {
        const spot = placed.at[node.id];
        assert.ok(spot.x >= 0 && spot.x + own.nodeWidth <= frames.width, `${direction}: ${node.id} lies inside the frame width`);
        assert.ok(spot.y >= 0 && spot.y + own.nodeHeight <= own.height, `${direction}: ${node.id} lies inside its own scene height`);
      }
      const xs = draw.nodes.map(node => placed.at[node.id].x);
      const left = Math.min(...xs), right = frames.width - Math.max(...xs) - own.nodeWidth;
      assert.ok(Math.abs(left - right) < 1, `${direction}: the scene is centred across the frame`);
    }
  }
});

test('a narrow card lays parts out top to bottom by level', () => {
  const layout = figureLayout([option], 'column');
  assert.equal(layout.direction, 'column');
  assert.ok(layout.at.queue.y < layout.at.worker.y, 'what feeds a part sits above it');
  assert.ok(layout.width < figureLayout([option], 'row').width, 'the column is narrower than the row');
});

test('a level wider than the card stacks its parts and routes skipped rows through the gutter', () => {
  const fan: CardDraw = { nodes: [{ id: 'worker', kind: 'agent', label: 'Worker' }, ...['a', 'b', 'c'].map(id => ({ id, kind: 'file' as const, label: `Report ${id}` }))],
    edges: ['a', 'b', 'c'].map(to => ({ from: 'worker', to })) };
  const wide = figureLayout([fan], 'column'), stacked = figureLayout([fan], 'column', 1);
  assert.equal(new Set(['a', 'b', 'c'].map(id => wide.at[id].y)).size, 1, 'with room, the level stays on one row');
  assert.equal(new Set(['a', 'b', 'c'].map(id => stacked.at[id].x)).size, 1, 'without room, its parts stack');
  assert.ok(stacked.gutter > 0 && stacked.width === 2 * 12 + stacked.gutter + stacked.nodeWidth, 'the frame is one part wide plus the gutter');
  const html = renderToStaticMarkup(createElement(CardFigure, { draw: fan, today: fan, all: [fan], label: 'Synthetic figure' }));
  assert.equal((html.match(/data-node="[abc]"/g) ?? []).length, 3);
});
