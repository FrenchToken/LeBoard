// Geometry and seek invariants without browser mocks of layout. Browser lint remains required.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

class Node {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.style = {}; this.children = []; this.textContent = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(n) { this.children = this.children.filter(x => x !== n); this.children.push(n); return n; }
}
function setup(type, cfg) {
  const root = new Node('g');
  const nodes = () => { const all = []; const walk = n => { all.push(n); n.children.forEach(walk); }; walk(root); return all; };
  const context = vm.createContext({ window: {}, document: {
    createElementNS: (_, tag) => new Node(tag), querySelector: () => root,
    getElementById: id => nodes().find(n => n.attrs.id === id)
  } });
  for (const file of ['core', type]) vm.runInContext(readFileSync(new URL(file + '.js', import.meta.url), 'utf8'), context);
  const scene = context.window.ReplayScenes[type]({ id: 'case', ...cfg });
  const render = progress => { scene.render(0, { val: () => progress }); return JSON.stringify(root); };
  return { root, nodes, render };
}

test('amount keeps a shared zero scale: doubling value doubles length and thickness', () => {
  const a = setup('amount', { devices: ['bar', 'slab', 'pile'].map(kind => ({ kind, label: kind, max: 20, values: [5, 10, 15], unit: 'units' })) });
  a.render(0);
  const fills = a.nodes().filter(n => n.tag === 'rect' && n.attrs.fill === 'var(--accent)');
  const first = fills.map(n => Number(n.attrs.width || n.attrs.height));
  assert.equal(Number(fills[0].attrs.width), 470 / 4);
  assert.equal(Number(fills[1].attrs.height), 350 / 4);
  a.render(1);
  assert.equal(Number(fills[0].attrs.width), first[0] * 2);
  assert.equal(Number(fills[1].attrs.height), 175);
  assert.equal(a.nodes().filter(n => n.tag === 'ellipse' && Number(n.style.opacity) === 1).length, 10);
  const end = a.render(2); a.render(0); assert.equal(a.render(2), end);
});

test('path grows the board and keeps one object identity across nonmonotonic seeks', () => {
  const a = setup('path', { object: 'order 17', stops: [{ label: 'Browser', kind: 'laptop' }, { label: 'Process', kind: 'pod' }, { label: 'Store', kind: 'store' }] });
  a.render(0);
  assert.equal(a.nodes().filter(n => n.style.opacity === 1).length, 1);
  const end = a.render(2);
  assert.equal(a.nodes().filter(n => n.style.opacity === 1).length, 5);
  assert.equal(a.nodes().filter(n => n.textContent === 'order 17').length, 1);
  a.render(.7); a.render(0); assert.equal(a.render(2), end);
});

test('loop advances the cycle only on a full return', () => {
  const a = setup('loop', { object: 'change', actors: [{ label: 'Planner' }, { label: 'Builder' }, { label: 'Reviewer' }] });
  a.render(2.9); assert.ok(a.nodes().some(n => n.textContent === 'Cycle 1'));
  const end = a.render(3); assert.ok(a.nodes().some(n => n.textContent === 'Cycle 2'));
  a.render(0); assert.equal(a.render(3), end);
});

test('transform applies absolute matrices to the original vector and restores the ghost', () => {
  const a = setup('transform', { vector: [1, 1], matrices: [[1, 0, 0, 1], [1, 1, 0, 1], [1, 1, 0, 2]], formulas: ['identity', 'shear', 'stretch'] });
  a.render(1); assert.ok(a.nodes().some(n => n.textContent === '(2, 1)'));
  const end = a.render(2); assert.ok(a.nodes().some(n => n.textContent === '(2, 2)'));
  const ghost = a.nodes().find(n => n.attrs['stroke-dasharray']); const original = JSON.stringify(ghost);
  a.render(.5); assert.equal(JSON.stringify(ghost), original);
  assert.equal(a.nodes().find(n => n.textContent === 'shear').style.opacity, 0);
  a.render(0); assert.equal(a.render(2), end);
});

test('zoom preserves nested containment and the strip names the selected level', () => {
  const a = setup('zoom-levels', { levels: ['Cluster', 'Node', 'Pod', 'Process', 'File'].map(label => ({ label })) });
  const boxes = a.nodes().filter(n => n.tag === 'rect');
  boxes.slice(1).forEach((b, i) => {
    const parent = boxes[i];
    for (const [pos, size] of [['x', 'width'], ['y', 'height']]) {
      assert.ok(+b.attrs[pos] > +parent.attrs[pos]);
      assert.ok(+b.attrs[pos] + +b.attrs[size] < +parent.attrs[pos] + +parent.attrs[size]);
    }
  });
  const end = a.render(4); assert.ok(a.nodes().some(n => n.textContent === 'File' && n.attrs.class === 'f-accent ti'));
  a.render(0); assert.equal(a.render(4), end);
});

test('comparison changes exactly one input on the right', () => {
  const states = [];
  const a = setup('compare', { labels: ['Before', 'After'], base: { copies: 4, bytes: 1024 }, change: { key: 'copies', value: 1 },
    draw: (_, values, side) => next => states[side] = next });
  a.render(1);
  assert.equal(states[0].copies, 4); assert.equal(states[1].copies, 1);
  assert.equal(states[0].bytes, states[1].bytes);
  a.render(0); assert.equal(states[1].copies, 4);
});

test('real artifact preserves literal evidence while moving the field marker', () => {
  const lines = ['{', '  "payload": "<script>literal</script>",', '  "hold_s": 1.2', '}'];
  const a = setup('real-artifact', { title: 'config.json', lines, focus: [1, 2] });
  a.render(0); const end = a.render(1);
  for (const line of lines) assert.ok(a.nodes().some(n => n.textContent === line));
  assert.equal(a.nodes().filter(n => n.tag === 'script').length, 0);
  a.render(0); assert.equal(a.render(1), end);
  assert.throws(() => setup('real-artifact', { title: 'bad', lines, focus: [12] }), /outside/);
  assert.throws(() => setup('real-artifact', { title: 'bad', image: 'https://example.com/picture.png' }), /bundle/);
});

test('a scene group is an engine element: class "a on" by default, "a" when on is false', () => {
  const device = { kind: 'bar', label: 'bar', max: 20, values: [5], unit: 'u' };
  const a = setup('amount', { devices: [device] });
  assert.deepEqual([a.root.children[0].attrs.id, a.root.children[0].attrs.class], ['case', 'a on']);
  const b = setup('amount', { on: false, devices: [device] });
  assert.equal(b.root.children[0].attrs.class, 'a');
});

test('amount places a device in its box and keeps its labels relative to it', () => {
  const a = setup('amount', { devices: [{ kind: 'bar', label: 'bar', max: 20, values: [5, 10], unit: 'u', x: 300, y: 500, w: 200, h: 100 }] });
  a.render(1);
  const g = a.root.children[0].children[0];
  assert.equal(g.attrs.transform, 'translate(300,0)');
  assert.deepEqual(g.children.filter(n => n.tag === 'text').map(n => Number(n.attrs.y)), [290, 365, 560, 620]);
  const fill = a.nodes().find(n => n.tag === 'rect' && n.attrs.fill === 'var(--accent)');
  assert.deepEqual([Number(fill.attrs.width), Number(fill.attrs.y), Number(fill.attrs.height)], [100, 400, 100]);
  assert.throws(() => setup('amount', { devices: [{ kind: 'bar', label: 'bar', max: 20, values: [5], unit: 'u', w: 0 }] }), /w and h positive/);
});

test('a native painter receives progress, the global time and the engine', () => {
  const seen = [];
  const a = setup('amount', { draw: () => (...args) => { seen.push(args); } });
  a.render(0.5);
  assert.equal(seen.length, 1);
  assert.deepEqual([seen[0][0], seen[0][1], typeof seen[0][2].val], [0.5, 0, 'function']);
});
