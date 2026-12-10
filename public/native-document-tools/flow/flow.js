/*
 * Board flow figure. Draws a map (nodes, edges) and steps through ordered
 * state snapshots: highlighted nodes and edges, the step's caption, and the
 * state tables at that step. Play, Previous, Next and the step list drive it.
 *
 * Data: window.BOARD_FLOW_DATA, supplied as figure-data.js.
 *   {
 *     lang?: "en",                              content language (attribute only)
 *     map: {
 *       label?: string,                         accessible name of the map
 *       viewBox?: "x y w h",                    else computed from the nodes and labels
 *       nodes: [{ id, title, lines?: [string], x, y, w, h, color?: "#hex" | name }],
 *       edges: [{ id, d: "<SVG path data>", lx?, ly?, label? }]
 *     },
 *     steps: [{
 *       title?, path?, text?, ref?,             caption parts, plain text
 *       nodes?: [nodeId],                       highlighted
 *       down?: [nodeId],                        shown as failed
 *       edges?: [{ id, label?, token? }],       highlighted, with the step's own label/token
 *       stateTitle?: string,
 *       state?: [{ store?, name?, cols: [string], rows?: [[cell]], changed?: [row | [row, col]], empty?: string | null }]
 *     }],
 *     start?: number                            first step shown (0-based)
 *   }
 *
 * Every string is set as text, never as HTML. Path data and colours are
 * checked before use; whatever can't be drawn is counted and said, not hidden.
 * Steps are exploration only: nothing is sent to the board or saved.
 */
(function () {
  'use strict';
  var SVG = 'http://www.w3.org/2000/svg';
  var PLAY_MS = 3200;
  var PATH = /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s+-]{1,8000}$/;
  var HEX = /^#[0-9a-fA-F]{3,8}$/;
  var NAMED = /^[a-z][a-z0-9-]{0,23}$/;
  var WORDS = {
    en: {
      map: 'Map', previous: 'Previous', next: 'Next', play: 'Play', pause: 'Pause', replay: 'Replay',
      step: function (i, n) { return 'Step ' + i + ' of ' + n; }, stepsLabel: 'Steps', goTo: function (i, title) { return 'Step ' + i + (title ? ': ' + title : ''); },
      empty: 'Empty', noData: 'This figure has no data yet.', bad: 'This figure’s data can’t be read.',
      skipped: function (n) { return n + (n === 1 ? ' part of the map couldn’t be drawn.' : ' parts of the map couldn’t be drawn.'); },
      down: 'down', changed: 'changed', table: 'Table',
    },
    fr: {
      map: 'Carte', previous: 'Précédente', next: 'Suivante', play: 'Lire', pause: 'Pause', replay: 'Rejouer',
      step: function (i, n) { return 'Étape ' + i + ' sur ' + n; }, stepsLabel: 'Étapes', goTo: function (i, title) { return 'Étape ' + i + (title ? ' : ' + title : ''); },
      empty: 'Vide', noData: 'Cette figure n’a pas encore de données.', bad: 'Les données de cette figure ne peuvent pas être lues.',
      skipped: function (n) { return n + (n <= 1 ? ' élément de la carte n’a pas pu être dessiné.' : ' éléments de la carte n’ont pas pu être dessinés.'); },
      down: 'en panne', changed: 'modifié', table: 'Tableau',
    },
  };
  var board = window.BoardFigure || { lang: 'en', resize: function () {}, onMeasure: function () {} };
  // Scrolls only when the figure stays taller than its frame (above its declared maxHeight), not while the board resizes it.
  var settle = 0;
  board.onMeasure(function (height) {
    window.clearTimeout(settle);
    if (height <= window.innerHeight + 1) { document.documentElement.classList.remove('flow-clamped'); return; }
    settle = window.setTimeout(function () { document.documentElement.classList.toggle('flow-clamped', height > window.innerHeight + 1); }, 400);
  });
  var w = WORDS[String(board.lang).slice(0, 2)] || WORDS.en;
  var root = document.getElementById('flow');
  var data = window.BOARD_FLOW_DATA;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function svg(tag, attrs) {
    var node = document.createElementNS(SVG, tag);
    for (var key in attrs) if (Object.prototype.hasOwnProperty.call(attrs, key)) node.setAttribute(key, String(attrs[key]));
    return node;
  }
  var str = function (value) { return typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value); };
  var num = function (value) { return typeof value === 'number' && isFinite(value) ? value : null; };
  var list = function (value) { return Array.isArray(value) ? value : []; };

  function fail(text) {
    root.textContent = '';
    root.appendChild(el('p', 'flow__problem', text));
    board.resize();
  }

  if (!data) { fail(w.noData); return; }
  if (typeof data !== 'object' || !data.map || typeof data.map !== 'object') { fail(w.bad); return; }
  if (data.lang) root.lang = str(data.lang).slice(0, 35);

  /* ───────────── Map ───────────── */

  var skipped = 0;
  var nodes = list(data.map.nodes).filter(function (node) {
    var ok = node && typeof node.id === 'string' && num(node.x) !== null && num(node.y) !== null && num(node.w) > 0 && num(node.h) > 0;
    if (!ok) skipped += 1;
    return ok;
  });
  var edges = list(data.map.edges).filter(function (edge) {
    var ok = edge && typeof edge.id === 'string' && typeof edge.d === 'string' && PATH.test(edge.d);
    if (!ok) skipped += 1;
    return ok;
  });
  var steps = list(data.steps).filter(function (step) { return step && typeof step === 'object'; });

  function viewBox() {
    var given = str(data.map.viewBox).trim().split(/[\s,]+/).map(Number);
    if (given.length === 4 && given.every(isFinite) && given[2] > 0 && given[3] > 0) return given.join(' ');
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    nodes.forEach(function (node) {
      minX = Math.min(minX, node.x); minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x + node.w); maxY = Math.max(maxY, node.y + node.h);
    });
    edges.forEach(function (edge) {
      var lx = num(edge.lx), ly = num(edge.ly);
      if (lx === null || ly === null) return;
      minX = Math.min(minX, lx - 80); maxX = Math.max(maxX, lx + 80);
      minY = Math.min(minY, ly - 20); maxY = Math.max(maxY, ly + 26);
    });
    if (!isFinite(minX)) return '0 0 600 300';
    var pad = 16;
    return [minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2].join(' ');
  }

  var map = svg('svg', { class: 'flow__map', viewBox: viewBox(), role: 'img', 'aria-label': str(data.map.label) || w.map, preserveAspectRatio: 'xMidYMid meet' });
  var defs = svg('defs', {});
  ['', '-on'].forEach(function (suffix) {
    var marker = svg('marker', { id: 'flow-arrow' + suffix, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
    marker.appendChild(svg('path', { d: 'M0 0L10 5L0 10z', class: 'flow-arrow' + suffix }));
    defs.appendChild(marker);
  });
  map.appendChild(defs);

  var edgeViews = {};
  var edgeLayer = svg('g', { class: 'flow__edges' });
  edges.forEach(function (edge) {
    var group = svg('g', { class: 'flow-edge' });
    var path = svg('path', { d: edge.d, class: 'flow-edge__line', 'marker-end': 'url(#flow-arrow)' });
    group.appendChild(path);
    var lx = num(edge.lx), ly = num(edge.ly);
    var label = null, token = null;
    if (lx !== null && ly !== null) {
      label = svg('text', { x: lx, y: ly, class: 'flow-edge__label', 'text-anchor': 'middle' });
      label.textContent = str(edge.label);
      token = svg('text', { x: lx, y: ly + 16, class: 'flow-edge__token', 'text-anchor': 'middle' });
      group.appendChild(label);
      group.appendChild(token);
    }
    edgeLayer.appendChild(group);
    edgeViews[edge.id] = { group: group, path: path, label: label, token: token, base: str(edge.label) };
  });
  map.appendChild(edgeLayer);

  var nodeViews = {};
  var nodeLayer = svg('g', { class: 'flow__nodes' });
  nodes.forEach(function (node) {
    var group = svg('g', { class: 'flow-node' });
    var color = str(node.color);
    if (HEX.test(color)) group.style.setProperty('--node', color);
    else if (NAMED.test(color)) group.setAttribute('data-color', color);
    group.appendChild(svg('rect', { x: node.x, y: node.y, width: node.w, height: node.h, rx: 10, class: 'flow-node__box' }));
    var title = svg('text', { x: node.x + node.w / 2, y: node.y + 22, class: 'flow-node__title', 'text-anchor': 'middle' });
    title.textContent = str(node.title);
    group.appendChild(title);
    list(node.lines).slice(0, 4).forEach(function (line, index) {
      var text = svg('text', { x: node.x + node.w / 2, y: node.y + 42 + index * 16, class: 'flow-node__line', 'text-anchor': 'middle' });
      text.textContent = str(line);
      group.appendChild(text);
    });
    var mark = svg('text', { x: node.x + node.w - 8, y: node.y + 14, class: 'flow-node__down', 'text-anchor': 'end' });
    mark.textContent = w.down;
    group.appendChild(mark);
    nodeLayer.appendChild(group);
    nodeViews[node.id] = group;
  });
  map.appendChild(nodeLayer);

  /* ───────────── Layout ───────────── */

  root.textContent = '';
  var mapBox = el('div', 'flow__mapbox');
  mapBox.appendChild(map);
  root.appendChild(mapBox);
  if (skipped) root.appendChild(el('p', 'flow__problem', w.skipped(skipped)));

  var controls = null, playButton = null, counter = null, dots = [];
  if (steps.length > 1) {
    controls = el('div', 'flow__controls');
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', w.stepsLabel);
    var previous = el('button', 'flow__btn', w.previous); previous.type = 'button';
    playButton = el('button', 'flow__btn flow__btn--play', w.play); playButton.type = 'button';
    var next = el('button', 'flow__btn', w.next); next.type = 'button';
    counter = el('span', 'flow__count');
    previous.addEventListener('click', function () { stop(); show(current - 1); });
    next.addEventListener('click', function () { stop(); show(current + 1); });
    playButton.addEventListener('click', function () { playing ? stop() : play(); });
    controls.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowLeft') { event.preventDefault(); stop(); show(current - 1); }
      if (event.key === 'ArrowRight') { event.preventDefault(); stop(); show(current + 1); }
    });
    controls.appendChild(previous); controls.appendChild(playButton); controls.appendChild(next); controls.appendChild(counter);
    root.appendChild(controls);

    var dotList = el('ol', 'flow__dots');
    steps.forEach(function (step, index) {
      var item = el('li');
      var dot = el('button', 'flow__dot', index + 1);
      dot.type = 'button';
      dot.setAttribute('aria-label', w.goTo(index + 1, str(step.title)));
      dot.addEventListener('click', function () { stop(); show(index); });
      item.appendChild(dot);
      dotList.appendChild(item);
      dots.push(dot);
    });
    root.appendChild(dotList);
  }

  var caption = el('section', 'flow__step');
  caption.setAttribute('aria-live', 'polite');
  root.appendChild(caption);
  var stateBox = el('div', 'flow__state');
  root.appendChild(stateBox);

  /* ───────────── Steps ───────────── */

  var current = -1, playing = false, timer = 0;

  /*
   * Step text may carry simple Markdown: `code` and **bold** (with \` and \*
   * escapes). Built from text nodes and <code>/<strong> only, never HTML; any
   * other syntax, links included, stays literal text.
   */
  function closingRun(text, from, size) {
    for (var j = from; j < text.length; j += 1) {
      if (text[j] !== '`') continue;
      var end = j;
      while (end < text.length && text[end] === '`') end += 1;
      if (end - j === size) return j;
      j = end - 1;
    }
    return -1;
  }
  function closingBold(text, from) {
    for (var j = from; j < text.length; j += 1) {
      if (text[j] === '\\') { j += 1; continue; }
      if (text[j] === '`') {
        var run = j;
        while (run < text.length && text[run] === '`') run += 1;
        var close = closingRun(text, run, run - j);
        j = close < 0 ? run - 1 : close + (run - j) - 1;
        continue;
      }
      if (text[j] === '*' && text[j + 1] === '*' && j > from && text[j - 1] !== ' ') return j;
    }
    return -1;
  }
  function inline(text, parent, inBold) {
    var buffer = '';
    var flush = function () { if (buffer) { parent.appendChild(document.createTextNode(buffer)); buffer = ''; } };
    var i = 0;
    while (i < text.length) {
      var ch = text[i];
      if (ch === '\\' && (text[i + 1] === '`' || text[i + 1] === '*' || text[i + 1] === '\\')) { buffer += text[i + 1]; i += 2; continue; }
      if (ch === '`') {
        var end = i;
        while (end < text.length && text[end] === '`') end += 1;
        var size = end - i;
        var close = closingRun(text, end, size);
        if (close < 0) { buffer += text.slice(i, end); i = end; continue; }
        var content = text.slice(end, close).replace(/\n/g, ' ');
        if (/^ .*[^ ].* $/.test(content)) content = content.slice(1, -1);
        flush();
        parent.appendChild(el('code', 'flow-code', content));
        i = close + size;
        continue;
      }
      if (!inBold && ch === '*' && text[i + 1] === '*' && text[i + 2] && text[i + 2] !== ' ') {
        var stop = closingBold(text, i + 2);
        if (stop > i + 2) {
          flush();
          var strong = el('strong');
          inline(text.slice(i + 2, stop), strong, true);
          parent.appendChild(strong);
          i = stop + 2;
          continue;
        }
      }
      buffer += ch;
      i += 1;
    }
    flush();
    return parent;
  }
  function rich(tag, cls, text) { return inline(str(text), el(tag, cls), false); }

  /** Values that read as prose may wrap; identifiers, numbers and short values never break inside a word. */
  var PROSE = function (value) { return value.length > 40 || (value.length > 24 && /\s\S+\s/.test(value)); };

  /** A table that is still wider than its place scrolls sideways: then, and only then, it can be focused and scrolled by keyboard. */
  function markScrollers() {
    var scrollers = stateBox.querySelectorAll('.flow-table__scroll');
    for (var k = 0; k < scrollers.length; k += 1) {
      var box = scrollers[k];
      var wide = box.scrollWidth > box.clientWidth + 1;
      box.classList.toggle('is-scrollable', wide);
      if (wide) box.setAttribute('tabindex', '0'); else box.removeAttribute('tabindex');
    }
  }
  window.addEventListener('resize', function () { window.requestAnimationFrame(markScrollers); });

  function table(snapshot) {
    var wrap = el('div', 'flow-table');
    var heading = [str(snapshot.store), str(snapshot.name)].filter(Boolean).join(' · ');
    var cols = list(snapshot.cols).map(str);
    var rows = list(snapshot.rows).filter(Array.isArray);
    // Its share of the row follows its width: wide tables get a row of their own.
    var count = rows.reduce(function (most, row) { return Math.max(most, row.length); }, cols.length);
    wrap.style.setProperty('--cols', String(Math.max(1, count)));
    if (count >= 5) wrap.classList.add('flow-table--wide');
    var changedRows = {}, changedCells = {};
    list(snapshot.changed).forEach(function (mark) {
      if (typeof mark === 'number') changedRows[mark] = true;
      else if (Array.isArray(mark) && typeof mark[0] === 'number' && typeof mark[1] === 'number') changedCells[mark[0] + ':' + mark[1]] = true;
    });
    if (heading) wrap.appendChild(el('p', 'flow-table__title', heading));
    if (!rows.length) {
      wrap.appendChild(el('p', 'flow-table__empty', snapshot.empty ? str(snapshot.empty) : w.empty));
      return wrap;
    }
    var scroller = el('div', 'flow-table__scroll');
    scroller.setAttribute('role', 'region');
    scroller.setAttribute('aria-label', heading || w.table);
    var t = el('table');
    if (cols.length) {
      var head = el('thead'), tr = el('tr');
      cols.forEach(function (col) { var th = el('th', null, col); th.scope = 'col'; tr.appendChild(th); });
      head.appendChild(tr); t.appendChild(head);
    }
    var body = el('tbody');
    rows.forEach(function (row, r) {
      var tr = el('tr', changedRows[r] ? 'is-changed' : null);
      var width = Math.max(cols.length, row.length);
      for (var c = 0; c < width; c += 1) {
        var value = str(row[c]);
        var prose = PROSE(value);
        var td = el('td', prose ? 'is-prose' : null, prose ? null : value);
        // A capped block inside: table cells ignore max-width, their content doesn't.
        if (prose) td.appendChild(el('span', 'flow-prose', value));
        if (changedCells[r + ':' + c]) td.classList.add('is-changed');
        tr.appendChild(td);
      }
      if (changedRows[r]) { var mark = el('span', 'flow-sr', ' (' + w.changed + ')'); tr.lastChild && tr.lastChild.appendChild(mark); }
      body.appendChild(tr);
    });
    t.appendChild(body);
    scroller.appendChild(t);
    wrap.appendChild(scroller);
    return wrap;
  }

  function show(index) {
    if (!steps.length) { board.resize(); return; }
    current = Math.max(0, Math.min(steps.length - 1, index));
    var step = steps[current];
    var on = {}, down = {}, edgeOn = {};
    list(step.nodes).forEach(function (id) { on[str(id)] = true; });
    list(step.down).forEach(function (id) { down[str(id)] = true; });
    list(step.edges).forEach(function (edge) { if (edge && typeof edge.id === 'string') edgeOn[edge.id] = edge; });

    Object.keys(nodeViews).forEach(function (id) {
      nodeViews[id].classList.toggle('is-on', !!on[id]);
      nodeViews[id].classList.toggle('is-down', !!down[id]);
    });
    Object.keys(edgeViews).forEach(function (id) {
      var view = edgeViews[id], active = edgeOn[id];
      view.group.classList.toggle('is-on', !!active);
      view.path.setAttribute('marker-end', active ? 'url(#flow-arrow-on)' : 'url(#flow-arrow)');
      if (view.label) view.label.textContent = active && active.label ? str(active.label) : view.base;
      if (view.token) view.token.textContent = active && active.token ? str(active.token) : '';
    });

    caption.textContent = '';
    if (step.title) caption.appendChild(rich('h2', 'flow__title', step.title));
    if (step.path) caption.appendChild(el('p', 'flow__path', step.path));
    if (step.text) caption.appendChild(rich('p', 'flow__text', step.text));
    if (step.ref) caption.appendChild(rich('p', 'flow__ref', step.ref));

    stateBox.textContent = '';
    var snapshots = list(step.state).filter(function (item) { return item && typeof item === 'object'; });
    if (step.stateTitle) stateBox.appendChild(rich('p', 'flow__state-title', step.stateTitle));
    snapshots.forEach(function (snapshot) { stateBox.appendChild(table(snapshot)); });
    window.requestAnimationFrame(markScrollers);

    if (counter) counter.textContent = w.step(current + 1, steps.length);
    dots.forEach(function (dot, i) {
      dot.classList.toggle('is-current', i === current);
      dot.classList.toggle('is-done', i < current);
      if (i === current) dot.setAttribute('aria-current', 'step'); else dot.removeAttribute('aria-current');
    });
    if (controls) {
      controls.children[0].disabled = current === 0;
      controls.children[2].disabled = current === steps.length - 1;
      playButton.textContent = playing ? w.pause : current === steps.length - 1 ? w.replay : w.play;
      playButton.setAttribute('aria-pressed', playing ? 'true' : 'false');
    }
    board.resize();
  }

  function play() {
    if (current >= steps.length - 1) show(0);
    playing = true;
    show(current);
    timer = window.setInterval(function () {
      if (current >= steps.length - 1) { stop(); return; }
      show(current + 1);
      if (current >= steps.length - 1) stop();
    }, reduce ? PLAY_MS * 1.5 : PLAY_MS);
  }
  function stop() {
    if (!playing) return;
    playing = false;
    window.clearInterval(timer);
    show(current);
  }

  var start = num(data.start);
  show(start !== null ? start : 0);
})();
