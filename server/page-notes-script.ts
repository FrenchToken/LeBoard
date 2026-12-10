/*
 * The script the Board adds to every Artifacts page for notes
 * (shared/page-notes.ts). It runs on the sandboxed content origin and talks to
 * the Board only through postMessage:
 *   page → Board  master-board:selection   {selection: {exact, prefix, suffix, start, end} | null, figure: FigureAnchor | null, rect}
 *   Board → page  master-board:notes       {notes: [{id, selector | figure, tone, active}]}
 *   page → Board  master-board:note-tops   {tops: {id: top}, missing: [id]}
 *   page → Board  master-board:note-click  {id}
 *   page → Board  master-board:note-chip   {id, action}  (#491: a click on the « Change it now » chip after a passage)
 *   page → Board  master-board:interacted  {} once, at his first click or key in the page (an Inbox card opened by itself counts as opened then)
 * #538: text inside a figure (HTML text or SVG text) is its own target: the report's figure carries `part` {text, prefix, suffix, start}
 * (the label in the figure's own folded text) and `state` (the figure's `data-mb-state`). The Board sends the same figure back with a part:
 * the label is highlighted in place (a <mark> for HTML text, a <rect> behind the <text> for SVG text; never an attribute of the page's own
 * elements). A note made at another state is hidden (note-tops `hidden: {id: state}`); a label the figure no longer has is `missing`.
 * #483: a click on a figure, image, canvas, video or slide of 48 px or more (not on a control inside it, a table cell or an icon), or a text selection
 * inside one, reports that figure as the anchor (shared/page-notes.ts FigureAnchor). A noted figure gets an outline.
 * Plain strings, not Function#toString: the server's compiler may rename helpers.
 */

import { PAGE_OUTLINE_SCRIPT } from './page-outline-script';

/** Pure parts, also run by the tests: folded text from text pieces, and quote resolution. */
export const PAGE_NOTES_CORE = String.raw`
function boardResolve(text, sel) {
  if (!sel || !sel.exact) return null;
  var best = -1, score = -1, i = text.indexOf(sel.exact);
  while (i >= 0) {
    var s = 0;
    if (sel.prefix && text.slice(Math.max(0, i - sel.prefix.length), i) === sel.prefix) s += 2;
    if (sel.suffix && text.slice(i + sel.exact.length, i + sel.exact.length + sel.suffix.length) === sel.suffix) s += 2;
    if (typeof sel.start === 'number') s += 1 / (1 + Math.abs(i - sel.start));
    if (s > score) { score = s; best = i; }
    i = text.indexOf(sel.exact, i + 1);
  }
  return best < 0 ? null : [best, best + sel.exact.length];
}
function boardHash(text) {
  var h = 5381;
  for (var i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
function boardFigureMatch(list, anchor) {
  if (!anchor) return -1;
  var i;
  if (anchor.id) for (i = 0; i < list.length; i++) if (list[i].id === anchor.id) return i;
  if (list[anchor.index] && list[anchor.index].hash === anchor.hash) return anchor.index;
  for (i = 0; i < list.length; i++) if (list[i].hash === anchor.hash) return i;
  return -1;
}
// #483 PR 3: a click opens the bar on a real figure or picture only: never on a plain table (its cells are read as text) and
// never on an icon or a bullet smaller than 48 px on a side. A selection of text is not a click and is not limited.
var BOARD_FIGURE_MIN = 48;
function boardClickable(tag, width, height) {
  if (tag === 'table') return false;
  return Math.min(width, height) >= BOARD_FIGURE_MIN;
}
// #538: a note made at a state shows only while the figure shows that state. No state on the note or the figure: always shown.
function boardStateShown(noteState, current) {
  return noteState == null || noteState === (current == null ? null : current);
}
function boardFold(pieces) {
  var text = '', node = [], off = [], space = true, block = null;
  for (var p = 0; p < pieces.length; p++) {
    var t = pieces[p].text;
    if (pieces[p].block !== block && !space) { text += ' '; node.push(p); off.push(0); space = true; }
    block = pieces[p].block;
    for (var i = 0; i < t.length; i++) {
      if (/\s/.test(t[i])) { if (!space) { text += ' '; node.push(p); off.push(i); space = true; } }
      else { text += t[i]; node.push(p); off.push(i); space = false; }
    }
  }
  return { text: text, node: node, off: off };
}
`;

const PAGE_NOTES_DOM = String.raw`
(function () {
  var BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BODY|BR|CAPTION|DD|DETAILS|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEAD|HEADER|HR|HTML|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|TABLE|TBODY|TD|TFOOT|TH|THEAD|TITLE|TR|UL)$/;
  var SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/;
  var CTX = 32, notes = [];
  function index() {
    var pieces = [], nodes = [];
    var walk = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT, { acceptNode: function (n) {
      for (var e = n.parentElement; e; e = e.parentElement) if (SKIP.test(e.tagName) || e.hasAttribute('data-mb-ui')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    } });
    for (var n = walk.nextNode(); n; n = walk.nextNode()) {
      var b = null;
      for (var e = n.parentElement; e; e = e.parentElement) if (BLOCK.test(e.tagName)) { b = e; break; }
      pieces.push({ text: n.data, block: b }); nodes.push(n);
    }
    var folded = boardFold(pieces); folded.nodes = nodes; return folded;
  }
  function textPoint(container, offset, end) {
    if (container.nodeType === 3) return [container, offset];
    var root = document.documentElement, walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), r = document.createRange();
    if (end) { r.setStart(root, 0); r.setEnd(container, offset); } else { r.setStart(container, offset); r.setEnd(root, root.childNodes.length); }
    var last = null;
    for (var n = walk.nextNode(); n; n = walk.nextNode()) {
      if (r.intersectsNode(n)) { if (!end) return [n, 0]; last = n; } else if (last) break;
    }
    return last ? [last, last.data.length] : null;
  }
  var SVGNS = 'http://www.w3.org/2000/svg';
  function svgTextOf(node) {
    for (var e = node.parentElement; e; e = e.parentElement) if (e.namespaceURI === SVGNS && e.localName === 'text') return e;
    return null;
  }
  // #538: the folded text of one figure. Each SVG <text> is a block of its own, so two labels never run together.
  function figIndex(fig) {
    var pieces = [], nodes = [];
    var walk = document.createTreeWalker(fig, NodeFilter.SHOW_TEXT, { acceptNode: function (n) {
      for (var e = n.parentElement; e; e = e.parentElement) { if (SKIP.test(e.tagName) || e.hasAttribute('data-mb-ui')) return NodeFilter.FILTER_REJECT; if (e === fig) break; }
      return NodeFilter.FILTER_ACCEPT;
    } });
    for (var n = walk.nextNode(); n; n = walk.nextNode()) {
      var b = svgTextOf(n);
      if (!b) for (var e = n.parentElement; e; e = e.parentElement) if (BLOCK.test(e.tagName)) { b = e; break; }
      pieces.push({ text: n.data, block: b }); nodes.push(n);
    }
    var folded = boardFold(pieces); folded.nodes = nodes; return folded;
  }
  function figureState(el) {
    var v = el.getAttribute('data-mb-state');
    if (v === null) { var d = el.querySelector('[data-mb-state]'); v = d ? d.getAttribute('data-mb-state') : null; }
    return v === null ? null : v.slice(0, 80);
  }
  // The part of a selection that lies in the figure, or null (the whole figure is then the target, as before).
  function figurePart(fig, range) {
    var fx = figIndex(fig), a = textPoint(range.startContainer, range.startOffset, false), b = textPoint(range.endContainer, range.endOffset, true);
    if (!a || !b) return null;
    var s = foldedAt(fx, a[0], a[1]), e = foldedAt(fx, b[0], b[1]);
    if (s < 0 || e < 0) return null;
    while (s < e && fx.text[s] === ' ') s++;
    while (e > s && fx.text[e - 1] === ' ') e--;
    if (e <= s || e - s > 2000) return null;
    return { text: fx.text.slice(s, e), prefix: fx.text.slice(Math.max(0, s - CTX), s), suffix: fx.text.slice(e, e + CTX), start: s };
  }
  function foldedAt(ix, node, offset) {
    var k = ix.nodes.indexOf(node); if (k < 0) return -1;
    for (var i = 0; i < ix.node.length; i++) if (ix.node[i] > k || (ix.node[i] === k && ix.off[i] >= offset)) return i;
    return ix.text.length;
  }
  var FIG = 'figure,.fig,[data-mb-figure],table,svg,img,canvas,video,.slide,[data-mb-slide]';
  var CONTROL = 'a[href],button,input,select,textarea,label,summary,[role=button],[role=slider],[data-mb-choice],[contenteditable=true]';
  function figureOf(node) {
    var el = node && (node.nodeType === 1 ? node : node.parentElement), top = null;
    for (; el; el = el.parentElement) if (el.matches && el.matches(FIG) && !el.hasAttribute('data-mb-ui')) top = el;
    return top;
  }
  function inDrawing(node) {
    var el = node && (node.nodeType === 1 ? node : node.parentElement), d = el && el.closest('figure, svg, .fig');
    return d ? figureOf(d) : null;
  }
  // The page's top-level figures, in order, each with its stable id and digest.
  function figures() {
    var all = document.querySelectorAll(FIG), out = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.hasAttribute('data-mb-ui') || figureOf(el) !== el) continue;
      var r = el.getBoundingClientRect(); if (!r.width && !r.height) continue;
      var text = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 500);
      var src = el.getAttribute('src') || (el.querySelector && el.querySelector('img') ? el.querySelector('img').getAttribute('src') : '') || '';
      var cap = el.querySelector && el.querySelector('figcaption,caption');
      var label = (cap && cap.textContent) || el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title') || '';
      label = label.replace(/\s+/g, ' ').trim().slice(0, 200) || null;
      out.push({ el: el, id: el.getAttribute('data-mb-step') || el.id || null, hash: boardHash(el.tagName + '|' + text + '|' + src.slice(0, 300)), tag: el.tagName.toLowerCase(), label: label });
    }
    return out;
  }
  function figureAnchor(el) {
    var list = figures();
    for (var i = 0; i < list.length; i++) if (list[i].el === el) return { id: list[i].id, index: i, hash: list[i].hash, tag: list[i].tag.slice(0, 32), label: list[i].label };
    return null;
  }
  function boxOf(el) {
    var r = el.getBoundingClientRect();
    return { top: r.top + scrollY, bottom: r.bottom + scrollY, left: r.left + scrollX, right: r.right + scrollX };
  }
  var downTarget = null;
  function report() {
    var sel = getSelection(), out = null, rect = null, figure = null, clicked = downTarget, pickedNode = null, pickedVia = 'click';
    downTarget = null;
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      pickedVia = 'selection';
      // Text in a table or a slide stays a text quote, as before; text inside a drawing (figure, svg) anchors the figure.
      var range = sel.getRangeAt(0), fig = inDrawing(range.startContainer) || inDrawing(range.endContainer);
      if (fig) {
        pickedNode = fig;
        figure = figureAnchor(fig);
        if (figure) {
          var part = figurePart(fig, range);
          if (part) {
            figure.part = part; figure.state = figureState(fig);
            var pr = range.getBoundingClientRect();
            rect = { top: pr.top + scrollY, bottom: pr.bottom + scrollY, left: pr.left + scrollX, right: pr.right + scrollX };
          } else rect = boxOf(fig);
        }
      }
      else {
        var ix = index(), a = textPoint(range.startContainer, range.startOffset, false), b = textPoint(range.endContainer, range.endOffset, true);
        if (a && b) {
          var s = foldedAt(ix, a[0], a[1]), e = foldedAt(ix, b[0], b[1]);
          while (s < e && ix.text[s] === ' ') s++;
          while (e > s && ix.text[e - 1] === ' ') e--;
          if (e > s && e - s <= 2000) {
            pickedNode = range.commonAncestorContainer;
            out = { exact: ix.text.slice(s, e), prefix: ix.text.slice(Math.max(0, s - CTX), s), suffix: ix.text.slice(e, e + CTX), start: s, end: e };
            var r = range.getBoundingClientRect();
            rect = { top: r.top + scrollY, bottom: r.bottom + scrollY, left: r.left + scrollX, right: r.right + scrollX };
          }
        }
      }
    } else if (clicked && clicked.nodeType === 1 && !clicked.closest(CONTROL)) {
      var hit = figureOf(clicked), box = hit && hit.getBoundingClientRect();
      if (hit && boardClickable(hit.tagName.toLowerCase(), box.width, box.height)) { pickedNode = hit; figure = figureAnchor(hit); if (figure) rect = boxOf(hit); }
    }
    var elCtx = (out || figure) && typeof window.__mbClickyCapture === 'function'
      ? window.__mbClickyCapture(pickedNode, out ? out.exact : (figure && figure.part ? figure.part.text : null), figure, pickedVia)
      : null;
    parent.postMessage({ type: 'master-board:selection', selection: out, figure: figure, rect: rect, element: elCtx }, '*');
  }
  var pending = 0;
  function later() { clearTimeout(pending); pending = setTimeout(report, 120); }
  addEventListener('mouseup', function (e) { downTarget = e.target; later(); }); addEventListener('keyup', function () { downTarget = null; later(); });
  // #538: a phone has no mouseup after a long press selects a word: the selection change itself is heard (after the handles settle).
  if (matchMedia('(pointer: coarse)').matches) {
    var settle = 0, lastSel = '';
    // A redraw of the highlights changes the live range and fires selectionchange again: the same selection (text and place) is not reported twice.
    // A collapsed selection forgets it, so the same words selected again later open the bar again.
    document.addEventListener('selectionchange', function () {
      clearTimeout(settle);
      settle = setTimeout(function () {
        var g = getSelection();
        if (!g || !g.rangeCount || g.isCollapsed) { lastSel = ''; return; }
        var r = g.getRangeAt(0).getBoundingClientRect(), key = g.toString() + '|' + Math.round(r.left + scrollX) + ',' + Math.round(r.top + scrollY);
        if (key === lastSel) return;
        lastSel = key; downTarget = null; report();
      }, 450);
    });
  }
  // #491: the quiet chip of a « Change it now » thread, in the page, right after its passage or figure (one block line, fixed height).
  function addChip(note, anchor, figure) {
    var c = note.chip; if (!c || typeof c.text !== 'string') return;
    var chip = document.createElement('div');
    chip.setAttribute('data-mb-ui', ''); chip.setAttribute('data-board-chip', note.id);
    chip.className = 'board-chip board-chip--' + String(c.state || '').replace(/[^a-z]/g, '') + (c.action ? ' board-chip--action' : '');
    if (c.action) { chip.setAttribute('data-action', c.action); chip.setAttribute('role', 'button'); chip.setAttribute('tabindex', '0'); }
    chip.textContent = c.text.slice(0, 300);
    if (figure) { if (anchor.parentNode) anchor.parentNode.insertBefore(chip, anchor.nextSibling); return; }
    var block = anchor.parentElement;
    while (block && !BLOCK.test(block.tagName)) block = block.parentElement;
    if (!block || block === document.body) { anchor.parentNode.insertBefore(chip, anchor.nextSibling); return; }
    block.appendChild(chip);
  }
  function unwrap() {
    var chips = document.querySelectorAll('[data-board-chip]');
    for (var q = 0; q < chips.length; q++) chips[q].parentNode.removeChild(chips[q]);
    var rects = document.querySelectorAll('[data-board-rect]');
    for (var z = 0; z < rects.length; z++) rects[z].parentNode.removeChild(rects[z]);
    hidden = {}; partFigure = {};
    var outlined = document.querySelectorAll('[data-board-note-figure]');
    for (var j = 0; j < outlined.length; j++) { outlined[j].removeAttribute('data-board-note-figure'); outlined[j].classList.remove('board-note-figure', 'board-note-figure--active'); }
    var marks = document.querySelectorAll('mark[data-board-note]');
    for (var i = 0; i < marks.length; i++) {
      var m = marks[i], p = m.parentNode;
      while (m.firstChild) p.insertBefore(m.firstChild, m);
      p.removeChild(m); p.normalize();
    }
  }
  var hidden = {}, partFigure = {};
  function wrapPart(note, el) {
    var part = note.figure.part;
    partFigure[note.id] = el;
    var cur = figureState(el);
    if (!boardStateShown(note.figure.state, cur)) { hidden[note.id] = note.figure.state; return true; }
    var fx = figIndex(el), at = boardResolve(fx.text, { exact: part.text, prefix: part.prefix, suffix: part.suffix, start: part.start });
    if (!at) return false;
    var spans = {}, texts = [], last = null;
    for (var i = at[0]; i < at[1]; i++) {
      var k = fx.node[i], o = fx.off[i];
      if (!spans[k]) spans[k] = [o, o + 1]; else spans[k][1] = o + 1;
    }
    Object.keys(spans).forEach(function (k) {
      var n = fx.nodes[k], svgText = svgTextOf(n);
      if (svgText) { if (texts.indexOf(svgText) < 0) texts.push(svgText); return; }
      var range = document.createRange();
      range.setStart(n, spans[k][0]); range.setEnd(n, Math.min(n.data.length, spans[k][1]));
      if (!range.toString().trim()) return;
      var mark = document.createElement('mark');
      mark.setAttribute('data-board-note', note.id);
      mark.className = 'board-note board-note--' + (note.tone || 'owner') + (note.active ? ' board-note--active' : '');
      try { range.surroundContents(mark); last = mark; } catch (error) { /* A range across elements is skipped. */ }
    });
    // SVG text: a rectangle behind the <text> element's box, inserted just before it, in the text's own coordinates.
    texts.forEach(function (t) {
      var box; try { box = t.getBBox(); } catch (error) { return; }
      if (!box || !box.width || !box.height || !t.parentNode) return;
      var r = document.createElementNS(SVGNS, 'rect');
      r.setAttribute('data-mb-ui', ''); r.setAttribute('data-board-rect', note.id);
      r.setAttribute('x', box.x - 2); r.setAttribute('y', box.y - 1); r.setAttribute('width', box.width + 4); r.setAttribute('height', box.height + 2); r.setAttribute('rx', 2);
      var tr = t.getAttribute('transform'); if (tr) r.setAttribute('transform', tr);
      r.setAttribute('class', 'board-note-rect board-note-rect--' + (note.tone || 'owner') + (note.active ? ' board-note-rect--active' : ''));
      t.parentNode.insertBefore(r, t); last = r;
    });
    if (!last) return false;
    addChip(note, el, true);
    return true;
  }
  function wrapFigure(note) {
    var list = figures(), k = boardFigureMatch(list, note.figure);
    if (k < 0) return false;
    if (note.figure.part) return wrapPart(note, list[k].el);
    var el = list[k].el, ids = (el.getAttribute('data-board-note-figure') || '').split(' ').filter(Boolean);
    ids.push(note.id); el.setAttribute('data-board-note-figure', ids.join(' '));
    el.classList.add('board-note-figure'); if (note.active) el.classList.add('board-note-figure--active');
    addChip(note, el, true);
    return true;
  }
  function wrap(note) {
    if (note.figure) return wrapFigure(note);
    var ix = index(), at = boardResolve(ix.text, note.selector);
    if (!at) return false;
    var spans = {}, lastMark = null;
    for (var i = at[0]; i < at[1]; i++) {
      var k = ix.node[i], o = ix.off[i];
      if (!spans[k]) spans[k] = [o, o + 1]; else spans[k][1] = o + 1;
    }
    Object.keys(spans).forEach(function (k) {
      var n = ix.nodes[k], range = document.createRange();
      range.setStart(n, spans[k][0]); range.setEnd(n, Math.min(n.data.length, spans[k][1]));
      if (!range.toString().trim()) return;
      var mark = document.createElement('mark');
      mark.setAttribute('data-board-note', note.id);
      mark.className = 'board-note board-note--' + (note.tone || 'owner') + (note.active ? ' board-note--active' : '');
      try { range.surroundContents(mark); lastMark = mark; } catch (error) { /* A range across elements is skipped. */ }
    });
    if (lastMark) addChip(note, lastMark, false);
    return true;
  }
  function tops() {
    var out = {}, ends = {}, lefts = {}, missing = [];
    notes.forEach(function (n) {
      var m = null;
      if (n.figure && n.figure.part) {
        var pe = partFigure[n.id];
        m = hidden[n.id] !== undefined ? pe : document.querySelector('[data-board-note="' + n.id + '"],[data-board-rect="' + n.id + '"]');
      } else {
        m = n.figure ? Array.prototype.find.call(document.querySelectorAll('[data-board-note-figure]'), function (el) { return el.getAttribute('data-board-note-figure').split(' ').indexOf(n.id) >= 0; })
          : document.querySelector('mark[data-board-note="' + n.id + '"]');
      }
      if (m) {
        var r = m.getBoundingClientRect();
        out[n.id] = r.top + scrollY;
        ends[n.id] = r.bottom + scrollY;
        lefts[n.id] = r.left + scrollX;
      } else missing.push(n.id);
    });
    parent.postMessage({ type: 'master-board:note-tops', tops: out, ends: ends, lefts: lefts, missing: missing, hidden: hidden }, '*');
  }
  function stateKey() { return figures().map(function (f) { return figureState(f.el); }).join('\u0001'); }
  var lastKey = '';
  function draw() { unwrap(); notes.forEach(wrap); lastKey = stateKey(); tops(); }
  // #538: a figure with steps or a slider tells its state in data-mb-state; a note made at another state hides until it returns.
  new MutationObserver(function () {
    if (!notes.some(function (n) { return n.figure && n.figure.part; })) return;
    var k = stateKey(); if (k !== lastKey) draw();
  }).observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ['data-mb-state'] });
  addEventListener('message', function (e) {
    if (e.source !== parent || !e.data || e.data.type !== 'master-board:notes' || !Array.isArray(e.data.notes)) return;
    notes = e.data.notes.filter(function (n) { return n && typeof n.id === 'string' && (n.selector && typeof n.selector.exact === 'string' || n.figure && typeof n.figure.hash === 'string'); });
    draw();
  });
  function chipClick(e) {
    var chip = e.target instanceof Element && e.target.closest('[data-board-chip]');
    if (!chip || !chip.getAttribute('data-action')) return false;
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return false;
    e.preventDefault();
    parent.postMessage({ type: 'master-board:note-chip', id: chip.getAttribute('data-board-chip'), action: chip.getAttribute('data-action') }, '*');
    return true;
  }
  addEventListener('keydown', chipClick);
  addEventListener('click', function (e) {
    if (chipClick(e)) return;
    var m = e.target instanceof Element && e.target.closest('mark[data-board-note]');
    if (m) parent.postMessage({ type: 'master-board:note-click', id: m.getAttribute('data-board-note') }, '*');
    // #538: a click on an SVG label that has a highlight behind it opens that note.
    var svgText = !m && e.target instanceof Element && e.target.closest('text'), behind = svgText && svgText.previousElementSibling;
    if (behind && behind.hasAttribute('data-board-rect') && !window.getSelection().toString()) { m = behind; parent.postMessage({ type: 'master-board:note-click', id: behind.getAttribute('data-board-rect') }, '*'); }
    // A citation of a raw source (/sources/<id>#q=…) opens the Board's reader at that passage, not inside the frame (#157).
    var a = !m && e.target instanceof Element && e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var u = null;
    try { u = new URL(a.getAttribute('href'), location.href); } catch (x) { return; }
    if (!/^\/sources\/[a-z0-9][a-z0-9-]{0,159}$/.test(u.pathname) || (u.origin !== location.origin && !/^(127\.0\.0\.1|localhost)$/.test(u.hostname))) return;
    e.preventDefault();
    parent.postMessage({ type: 'master-board:open-source', path: u.pathname + u.hash }, '*');
  });
  var told = false;
  function interacted(e) { if (told || !e.isTrusted) return; told = true; parent.postMessage({ type: 'master-board:interacted' }, '*'); }
  addEventListener('pointerdown', interacted, true); addEventListener('keydown', interacted, true);
  addEventListener('load', function () { new ResizeObserver(tops).observe(document.documentElement); });
})();
`;

const PAGE_NOTES_STYLE = `.board-chip{display:block;box-sizing:border-box;height:24px;margin:2px 0 8px;padding-left:8px;border-left:2px solid rgba(128,128,128,.55);font:14px/24px system-ui,sans-serif;color:inherit;opacity:.78;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-indent:0;font-style:normal;font-weight:400}`
  + `.board-chip--action{cursor:pointer;opacity:1;text-decoration:underline;text-underline-offset:2px}.board-chip--action:focus-visible{outline:2px solid rgba(124,138,255,.9);outline-offset:2px}`
  + `.board-note-figure{outline:1.5px dashed rgba(124,138,255,.55);outline-offset:4px}.board-note-figure--active{outline:2px solid rgba(124,138,255,.88);outline-offset:4px}`
  + `rect.board-note-rect{fill:rgba(124,138,255,.12);stroke:rgba(124,138,255,.48);stroke-width:1;pointer-events:none}rect.board-note-rect--agent{fill:rgba(99,145,255,.10);stroke:rgba(99,145,255,.42);stroke-width:1}rect.board-note-rect--active{fill:rgba(124,138,255,.22);stroke:rgba(124,138,255,.88);stroke-width:1.5}`
  + `mark.board-note{color:inherit;border-radius:2px;cursor:pointer;padding:0 1px;background:rgba(124,138,255,.08);border-bottom:1.5px solid rgba(124,138,255,.48);transition:background .15s ease,border-color .15s ease}`
  + `mark.board-note:hover{background:rgba(124,138,255,.15);border-bottom-color:rgba(124,138,255,.78)}`
  + `mark.board-note--agent{background:rgba(99,145,255,.07);border-bottom:1.5px solid rgba(99,145,255,.42)}`
  + `mark.board-note--agent:hover{background:rgba(99,145,255,.14);border-bottom-color:rgba(99,145,255,.72)}`
  + `mark.board-note--active{background:rgba(124,138,255,.18);border-bottom:2px solid rgba(124,138,255,.88)}`
  + `mark.board-note--agent.board-note--active{background:rgba(99,145,255,.18);border-bottom:2px solid rgba(99,145,255,.88)}`;

/** Live card previews never call a Board API or write an answer. */
export const PAGE_LIVE_PARTS = String.raw`
(function () {
  var steps = {}, pending = 0;
  function tagged(name, value) {
    var elements = document.querySelectorAll('[' + name + ']');
    for (var i = 0; i < elements.length; i++) if (elements[i].getAttribute(name) === value) return elements[i];
    return null;
  }
  function find(partId, step) {
    var element = tagged('data-mb-step', partId) || document.getElementById(step || partId);
    return element && element.getClientRects().length ? element : null;
  }
  function report(partId) {
    var request = steps[partId];
    var element = find(partId, request.step);
    var top = element ? element.getBoundingClientRect().top + window.scrollY : null;
    parent.postMessage({ type: 'master-board:step-top', partId: partId, top: top, serial: request.serial }, '*');
  }
  function refresh() {
    if (pending) return;
    pending = requestAnimationFrame(function () { pending = 0; Object.keys(steps).forEach(report); });
  }
  addEventListener('message', function (event) {
    if (event.source !== parent || !event.data) return;
    var data = event.data;
    if (typeof data.partId !== 'string' || !/^[A-Za-z][\w-]{0,79}$/.test(data.partId)) return;
    if (data.type === 'master-board:choice' && typeof data.optionId === 'string' && data.optionId.length <= 80) {
      if (window.masterBoard && typeof window.masterBoard.apply === 'function') {
        try { window.masterBoard.apply({ part: data.partId, option: data.optionId }); } catch (error) { /* A page cannot break the reader. */ }
      } else {
        var control = tagged('data-mb-choice', data.partId + '=' + data.optionId);
        if (control && typeof control.click === 'function') control.click();
      }
      refresh();
    } else if (data.type === 'master-board:step-top') {
      steps[data.partId] = { step: typeof data.step === 'string' ? data.step : data.partId, serial: data.serial };
      // A request with a serial waits for its answer to scroll the reader. Answer now: a frame out of view gets no animation frames.
      if (data.serial !== undefined) report(data.partId); else refresh();
    } else if (data.type === 'master-board:scroll-to') {
      // The Board sizes this frame to its content, so the page never scrolls itself: it gives the step's box,
      // and the Board scrolls its reader to put that box in the middle of the free screen.
      var box = find(data.partId, typeof data.step === 'string' ? data.step : data.partId);
      var rect = box ? box.getBoundingClientRect() : null;
      // The Inbox page pane outlines the region the current part changes (#221).
      if (data.outline === true) {
        if (!document.getElementById('mb-focus-style')) {
          var style = document.createElement('style'); style.id = 'mb-focus-style';
          style.textContent = '[data-mb-focus]{outline:2px solid #3b6cf6!important;outline-offset:4px!important}';
          (document.head || document.documentElement).appendChild(style);
        }
        Array.prototype.forEach.call(document.querySelectorAll('[data-mb-focus]'), function (node) { node.removeAttribute('data-mb-focus'); });
        if (box) box.setAttribute('data-mb-focus', '');
      }
      // #398: the heading that introduces the region (the closest h1-h4 before it, at most 200 px above, with no other
      // region between), and the text lines above the region, so the Board can show that heading on arrival and never
      // stop the view in the middle of a line.
      var intro = null, lines = [], prev = null;
      if (box && rect) {
        var regionTop = rect.top + window.scrollY, best = null;
        Array.prototype.forEach.call(document.querySelectorAll('h1,h2,h3,h4'), function (heading) {
          if (box.contains(heading) || !(heading.compareDocumentPosition(box) & 4)) return;
          var hr = heading.getBoundingClientRect(); if (!hr.height) return;
          var bottom = hr.bottom + window.scrollY;
          if (bottom > regionTop + 1 || regionTop - bottom > 200) return;
          if (!best || bottom > best.bottom) best = { top: hr.top + window.scrollY, bottom: bottom, node: heading };
        });
        if (best && !Array.prototype.some.call(document.querySelectorAll('[data-mb-step]'), function (other) {
          if (other === box || other.contains(box) || box.contains(other)) return false;
          var or = other.getBoundingClientRect(), ot = or.top + window.scrollY;
          return or.height > 0 && ot >= best.bottom - 1 && ot < regionTop - 1;
        })) intro = best.top;
        // #398 (sixth Sol pass): the bottom of the block just before the region (or its heading), so the Board never
        // shows a slice of the previous section in the clearance above the part.
        var anchorNode = intro !== null && best ? best.node : box, prevNode = anchorNode.previousElementSibling, upNode = anchorNode;
        while ((!prevNode || !prevNode.getClientRects().length) && upNode.parentElement && upNode.parentElement !== document.body) {
          if (prevNode) { prevNode = prevNode.previousElementSibling; continue; }
          upNode = upNode.parentElement; prevNode = upNode.previousElementSibling;
        }
        if (prevNode && prevNode.getClientRects().length) prev = Math.round(prevNode.getBoundingClientRect().bottom + window.scrollY);
        var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), node, range = document.createRange();
        while ((node = walker.nextNode()) && lines.length < 400) {
          if (!node.textContent || !node.textContent.trim()) continue;
          range.selectNodeContents(node);
          Array.prototype.forEach.call(range.getClientRects(), function (line) {
            var t = line.top + window.scrollY, b = line.bottom + window.scrollY;
            if (line.height > 0 && b > regionTop - 1600 && t < regionTop && lines.length < 400) lines.push([Math.round(t), Math.round(b)]);
          });
        }
      }
      parent.postMessage({ type: 'master-board:step-box', partId: data.partId, top: rect ? rect.top + window.scrollY : null,
        height: rect ? rect.height : null, left: rect ? (rect.left || 0) + (window.scrollX || 0) : null, width: rect ? rect.width || 0 : null,
        intro: intro, prev: prev, lines: lines, serial: data.serial }, '*');
    }
  });
  // His own click on one of the page's answer controls, data-mb-choice="part=option", is told to the Board, so the card
  // records the same answer. A click the Board makes itself (control.click() above) is not trusted and is never echoed.
  addEventListener('click', function (event) {
    if (!event.isTrusted || parent === window) return;
    var target = event.target, control = target && target.closest ? target.closest('[data-mb-choice]') : null;
    var value = control ? control.getAttribute('data-mb-choice') : null, cut = value ? value.indexOf('=') : -1;
    if (cut < 1) return;
    parent.postMessage({ type: 'master-board:page-choice', partId: value.slice(0, cut), optionId: value.slice(cut + 1) }, '*');
  }, true);
  addEventListener('scroll', refresh, true);
  addEventListener('resize', refresh);
  addEventListener('load', function () { new ResizeObserver(refresh).observe(document.documentElement); refresh(); });
})();
`;

/** Folding stays inside the page, so authored styles and anchored comments keep working. */
export const PAGE_STEP_STATE = String.raw`
(function () {
  var states = {};
  var hiddenForInbox = [];
  addEventListener('message', function (event) {
    if (event.source !== parent || !event.data || event.data.type !== 'master-board:inbox-focus') return;
    hiddenForInbox.forEach(function (item) { item[0].style.cssText = item[1]; }); hiddenForInbox = [];
    function remember(node) { if (!hiddenForInbox.some(function(item) { return item[0] === node; })) hiddenForInbox.push([node, node.style.cssText]); }
    function hide(node) { remember(node); node.style.display = 'none'; }
    var id = event.data.step;
    var node = typeof id === 'string' ? document.getElementById(id) : null;
    if (!node && typeof id === 'string') node = Array.from(document.querySelectorAll('[data-mb-step]')).find(function (n) { return n.getAttribute('data-mb-step') === id; });
    if (node) {
      remember(node); node.style.position = 'relative'; node.style.top = 'auto'; node.style.left = 'auto'; node.style.right = 'auto';
      var current = node;
      while (current && current.parentElement && current !== document.body) {
        Array.from(current.parentElement.children).forEach(function (sibling) { if (sibling !== current && sibling instanceof HTMLElement && !/^(STYLE|SCRIPT|LINK)$/.test(sibling.tagName)) hide(sibling); });
        current = current.parentElement;
        if(current && current !== document.body) {remember(current); current.style.height='auto'; current.style.minHeight='0';}
      }
    }
    document.querySelectorAll('[data-mb-choice]').forEach(hide);
    dispatchEvent(new Event('resize'));
  });
  addEventListener('message', function (event) {
    if (event.source !== parent || !event.data || event.data.type !== 'master-board:step-state') return;
    var data = event.data;
    (data.steps || []).forEach(function (step) {
      var node = document.getElementById(step.id);
      if (!node || !/^(SECTION|H[1-3]|DETAILS)$/.test(node.tagName)) return;
      // A parent section already owns its nested headings and details.
      var ancestor = node.parentElement;
      while (ancestor) { if (ancestor.hasAttribute('data-mb-fold') && ancestor !== node.parentElement && !ancestor.open) return; ancestor = ancestor.parentElement; }
      if (!data.inbox && step.state !== 'new') return;
      var key = JSON.stringify([step, data.inbox, data.show, data.answered, data.earlier, data.fresh]);
      if (states[step.id] === key) return; states[step.id] = key;
      var wrapper = node.parentElement;
      if (!wrapper || !wrapper.hasAttribute('data-mb-fold')) {
        var trailing = [], cursor = node.nextSibling;
        if (/^H[1-3]$/.test(node.tagName)) while (cursor) {
          if (cursor.nodeType === 1 && (/^H[1-3]$/.test(cursor.tagName) && Number(cursor.tagName[1]) <= Number(node.tagName[1]) || cursor.tagName === 'SECTION')) break;
          trailing.push(cursor); cursor = cursor.nextSibling;
        }
        wrapper = document.createElement('details'); wrapper.setAttribute('data-mb-fold', '');
        var summary = document.createElement('summary'); summary.setAttribute('data-mb-ui', '');
        wrapper.appendChild(summary); node.parentNode.insertBefore(wrapper, node); wrapper.appendChild(node); trailing.forEach(function (child) { wrapper.appendChild(child); });
        wrapper.addEventListener('toggle', function () { dispatchEvent(new Event('resize')); });
      }
      wrapper.dataset.mbState = step.state; node.dataset.mbState = step.state;
      var nestedOpen = (data.steps || []).some(function (other) { var child = document.getElementById(other.id); return other.state === 'open' && child && child !== node && wrapper.contains(child); });
      wrapper.open = !data.inbox || step.state === 'open' || step.state === 'new' || nestedOpen;
      var summary = wrapper.firstElementChild;
      // #450: outside the Inbox, a section added or changed since his last read says only that, with the date he read it.
      summary.textContent = !data.inbox && step.state === 'new' ? data.fresh
        : step.title + ' · ' + (step.state === 'new' ? '★ ' + data.fresh : step.state === 'answered' ? data.answered : data.earlier) + (step.date ? ' · ' + step.date.slice(0,10) : '') + ' · ' + data.show;
      summary.hidden = step.state === 'open' || !data.inbox && step.state !== 'new';
      var changed = step.state === 'new' && typeof step.changedChild === 'number' ? (/^H[1-3]$/.test(node.tagName) ? wrapper.children[step.changedChild + 1] : node.children[step.changedChild]) : null;
      wrapper.querySelectorAll('[data-mb-new-block]').forEach(function (old) { old.removeAttribute('data-mb-new-block'); });
      if (changed) changed.setAttribute('data-mb-new-block', '');
      summary.onclick = function (event) {
        if (step.state !== 'new') return;
        event.preventDefault(); wrapper.open = true;
        var box = (changed || node).getBoundingClientRect();
        parent.postMessage({ type: 'master-board:explanation-top', top: box.top + scrollY }, '*');
      };
    });
    dispatchEvent(new Event('resize'));
  });
  // #450 « Reprendre ici »: the Board asks where the first section new since his last read starts; the page answers
  // with its top (the « Nouveau » line above it), and the Board scrolls there.
  addEventListener('message', function (event) {
    if (event.source !== parent || !event.data || event.data.type !== 'master-board:resume' || typeof event.data.id !== 'string') return;
    var node = document.getElementById(event.data.id);
    if (!node) return;
    var wrapper = node.parentElement && node.parentElement.hasAttribute('data-mb-fold') ? node.parentElement : node;
    parent.postMessage({ type: 'master-board:resume-top', id: event.data.id, serial: event.data.serial, top: Math.max(0, wrapper.getBoundingClientRect().top + scrollY) }, '*');
  });
})();
`;
const PAGE_STEP_STYLE = `[data-mb-fold]{border:0!important;padding:0!important;margin-block:0!important}[data-mb-fold]:has(>section),[data-mb-fold]:has(>.wide){max-width:none}[data-mb-fold]>summary{box-sizing:border-box;padding:14px 0;border-block:1px solid #8885;font:14px/1.5 system-ui;cursor:pointer;list-style:none}:where([data-mb-fold]>summary,[data-mb-fold]>section){max-width:var(--measure);margin-inline:auto}:where([data-mb-fold]>section:has(.wide)){max-width:none}:where([data-mb-fold]>section:has(.wide)>:not(.wide):not(:has(.wide)),[data-mb-fold]:has(>.wide)>:not(.wide):not(:has(.wide))){max-width:var(--measure);margin-inline:auto}[data-mb-fold]>summary[hidden]{display:none}[data-mb-state=new]>summary{color:#3b82c4}[data-mb-new-block]{border-left:3px solid #3b82c4;padding-left:16px}@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}`;

const PAGE_CLICKY_HIGHLIGHT = `(function () {
  var clearTimer = 0;
  var inkLayer = null;
  var inkSeq = 0;
  var MAX_MARKS = 7;
  var INK_COLORS = {
    green: { stroke: '#10b981', glow: 'rgba(16,185,129,.22)', fill: 'rgba(16,185,129,.09)' },
    blue:  { stroke: '#2563eb', glow: 'rgba(37,99,235,.22)',  fill: 'rgba(37,99,235,.08)' },
    amber: { stroke: '#d97706', glow: 'rgba(217,119,6,.22)',  fill: 'rgba(217,119,6,.09)' },
    coral: { stroke: '#e11d48', glow: 'rgba(225,29,72,.20)',  fill: 'rgba(225,29,72,.08)' }
  };
  function fold(s) {
    try {
      return String(s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase();
    } catch (_) {
      return String(s || '').toLowerCase();
    }
  }
  function norm(s) { return fold(s).replace(/\\s+/g, ' ').trim(); }
  function tokens(s) { return norm(s).split(/[^a-z0-9@._-]+/i).filter(function (w) { return w.length >= 2; }); }
  function ensureInkLayer() {
    if (inkLayer && inkLayer.isConnected) return inkLayer;
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('data-mb-clicky-ink', '');
    svg.setAttribute('data-mb-ui', '');
    svg.setAttribute('aria-hidden', 'true');
    document.body.appendChild(svg);
    inkLayer = svg;
    return svg;
  }
  function clearMark() {
    if (clearTimer) { clearTimeout(clearTimer); clearTimer = 0; }
    document.querySelectorAll('[data-mb-clicky-mark]').forEach(function (el) { el.removeAttribute('data-mb-clicky-mark'); });
    document.querySelectorAll('[data-mb-clicky-pill]').forEach(function (el) { el.remove(); });
    if (inkLayer) {
      inkLayer.innerHTML = '';
      inkLayer.style.transition = '';
      inkLayer.style.opacity = '1';
    }
  }
  var IFRAME_STOPWORDS = {
    le:1, la:1, les:1, un:1, une:1, des:1, du:1, de:1, au:1, aux:1, et:1, ou:1, en:1, dans:1,
    sur:1, pour:1, par:1, avec:1, sans:1, sous:1, vers:1, chez:1, plus:1, moins:1, tres:1,
    ce:1, cet:1, cette:1, ces:1, son:1, sa:1, ses:1, mon:1, ma:1, mes:1, ton:1, ta:1, tes:1,
    qui:1, que:1, quoi:1, dont:1, mais:1, donc:1, comme:1, tout:1, tous:1, toute:1, toutes:1,
    est:1, sont:1, etre:1, avoir:1, fait:1, faire:1, peut:1, pas:1, ne:1, ni:1, si:1,
    the:1, and:1, for:1, with:1, from:1, that:1, this:1, these:1, those:1, into:1, over:1,
    are:1, was:1, were:1, been:1, have:1, has:1, had:1, not:1, but:1, can:1, will:1,
    of:1, in:1, to:1, on:1, at:1, by:1, is:1, an:1, or:1, as:1, it:1, be:1, do:1, so:1
  };
  function isWeakQuote(needle) {
    if (!needle || needle.length < 2) return true;
    var words = needle.split(/[^a-z0-9]+/).filter(Boolean);
    if (!words.length) return true;
    for (var i = 0; i < words.length; i++) {
      if (words[i].length >= 2 && !IFRAME_STOPWORDS[words[i]]) return false;
    }
    return true;
  }
  function isWordBoundaryMatch(str, idx, needle) {
    if (needle.length >= 6 && needle.indexOf(' ') !== -1) return true;
    var before = idx > 0 ? str.charAt(idx - 1) : ' ';
    var after = idx + needle.length < str.length ? str.charAt(idx + needle.length) : ' ';
    var first = needle.charAt(0);
    var last = needle.charAt(needle.length - 1);
    var startOk = !/[a-z0-9]/.test(first) || !/[a-z0-9]/.test(before);
    var endOk = !/[a-z0-9]/.test(last) || !/[a-z0-9]/.test(after);
    return startOk && endOk;
  }
  function mergeLineRects(rects) {
    var out = [];
    for (var i = 0; i < rects.length; i++) {
      var r = rects[i];
      if (!r || r.width < 2 || r.height < 4) continue;
      var box = {
        left: r.left + window.scrollX,
        top: r.top + window.scrollY,
        right: r.right + window.scrollX,
        bottom: r.bottom + window.scrollY
      };
      var prev = out.length ? out[out.length - 1] : null;
      if (prev && Math.abs(prev.top - box.top) < 10 && box.left <= prev.right + 16 && box.left >= prev.left - 8) {
        prev.left = Math.min(prev.left, box.left);
        prev.top = Math.min(prev.top, box.top);
        prev.right = Math.max(prev.right, box.right);
        prev.bottom = Math.max(prev.bottom, box.bottom);
      } else {
        out.push(box);
      }
    }
    return out;
  }
  function findTextRangeRects(quote, visTop, visBottom) {
    var needle = norm(quote);
    if (isWeakQuote(needle)) return null;
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
    var normChars = [];
    var mapNodes = [];
    var mapOffsets = [];
    var lastWasSpace = true;
    var node;
    while ((node = walker.nextNode())) {
      var parentEl = node.parentElement;
      if (!parentEl || parentEl.closest('script, style, noscript, nav, svg, [data-mb-ui]')) continue;
      var raw = node.nodeValue || '';
      if (!raw) continue;
      for (var i = 0; i < raw.length; i++) {
        var ch = raw[i];
        if (/\\s/.test(ch)) {
          if (!lastWasSpace) {
            normChars.push(' ');
            mapNodes.push(node);
            mapOffsets.push(i);
            lastWasSpace = true;
          }
          continue;
        }
        var f = fold(ch);
        for (var j = 0; j < f.length; j++) {
          normChars.push(f[j]);
          mapNodes.push(node);
          mapOffsets.push(i);
        }
        lastWasSpace = false;
      }
      var disp = '';
      try { disp = getComputedStyle(parentEl).display; } catch (_) {}
      if (disp !== 'inline' && !lastWasSpace) {
        normChars.push(' ');
        mapNodes.push(node);
        mapOffsets.push(raw.length);
        lastWasSpace = true;
      }
    }
    var full = normChars.join('');
    var matches = [];
    var pos = 0;
    while (pos < full.length) {
      var idx = full.indexOf(needle, pos);
      if (idx === -1) break;
      if (isWordBoundaryMatch(full, idx, needle)) {
        matches.push(idx);
      }
      pos = idx + 1;
      if (matches.length >= 24) break;
    }
    if (!matches.length) return null;
    var bestRange = null;
    var bestScore = Infinity;
    var vpMid = visTop + (visBottom - visTop) * 0.42;
    for (var m = 0; m < matches.length; m++) {
      var sIdx = matches[m];
      var eIdx = Math.min(mapNodes.length - 1, sIdx + needle.length - 1);
      var sNode = mapNodes[sIdx];
      var eNode = mapNodes[eIdx];
      if (!sNode || !eNode) continue;
      var r = document.createRange();
      try {
        r.setStart(sNode, Math.min(mapOffsets[sIdx], (sNode.nodeValue || '').length));
        r.setEnd(eNode, Math.min(mapOffsets[eIdx] + 1, (eNode.nodeValue || '').length));
      } catch (_) { continue; }
      var clientRects = r.getClientRects();
      if (!clientRects || !clientRects.length) continue;
      var firstRect = clientRects[0];
      if (firstRect.width < 2 || firstRect.height < 4) continue;
      var docTop = firstRect.top + window.scrollY;
      var docBottom = firstRect.bottom + window.scrollY;
      var inVp = docBottom > visTop + 8 && docTop < visBottom - 8;
      var score = (inVp ? 0 : 100000) + Math.abs(((docTop + docBottom) / 2) - vpMid);
      if (score < bestScore) {
        bestScore = score;
        bestRange = { rects: mergeLineRects(clientRects), text: r.toString().replace(/\\s+/g, ' ').trim(), docTop: docTop, docBottom: docBottom };
      }
    }
    return bestRange;
  }
  function findSvgTextRect(quote, visTop, visBottom) {
    var needle = norm(quote);
    if (isWeakQuote(needle)) return null;
    var texts = document.querySelectorAll('svg text');
    var best = null;
    var bestScore = Infinity;
    var vpMid = visTop + (visBottom - visTop) * 0.42;
    for (var i = 0; i < texts.length; i++) {
      var t = texts[i];
      if (t.closest('[data-mb-ui]')) continue;
      var content = norm(t.textContent || '');
      if (!content) continue;
      var idx = content.indexOf(needle);
      if (idx === -1 || !isWordBoundaryMatch(content, idx, needle)) continue;
      var r = t.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      var docTop = r.top + window.scrollY;
      var docBottom = r.bottom + window.scrollY;
      var inVp = docBottom > visTop + 8 && docTop < visBottom - 8;
      var score = (inVp ? 0 : 100000) + Math.abs(((docTop + docBottom) / 2) - vpMid);
      if (score < bestScore) {
        bestScore = score;
        best = {
          rects: [{ left: r.left + window.scrollX, top: docTop, right: r.right + window.scrollX, bottom: docBottom }],
          text: (t.textContent || '').trim(),
          docTop: docTop,
          docBottom: docBottom
        };
      }
    }
    return best;
  }
  function findBest(quote, visTop, visBottom, allowTokenMatch) {
    var needle = norm(quote);
    if (isWeakQuote(needle)) return null;
    var candidates = document.querySelectorAll('p, li, tr, td, th, h1, h2, h3, h4, blockquote, pre, code, [data-mb-step], article, section, div');
    var best = null;
    var vpMid = visTop + (visBottom - visTop) * 0.42;
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      if (el.closest('script, style, noscript, nav, [data-mb-ui]')) continue;
      var txt = norm(el.textContent || '');
      if (!txt || txt.length > 2600) continue;
      var idx = txt.indexOf(needle);
      if (idx === -1 || !isWordBoundaryMatch(txt, idx, needle)) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 12 || r.height < 10) continue;
      var docTop = r.top + window.scrollY;
      var docBottom = r.bottom + window.scrollY;
      var inVp = docBottom > visTop + 8 && docTop < visBottom - 8;
      var score = (inVp ? 0 : 100000) + txt.length + (el.tagName === 'DIV' || el.tagName === 'SECTION' ? 200 : 0) + Math.abs(((docTop + docBottom) / 2) - vpMid) * 0.15;
      if (!best || score < best.score) best = { el: el, score: score, text: txt };
    }
    if (best || !allowTokenMatch) return best ? best.el : null;
    var want = tokens(quote).filter(function (w) {
      return w.length >= 3 && !IFRAME_STOPWORDS[w];
    });
    if (want.length < 2) return null;
    var bestFuzzy = null;
    for (var j = 0; j < candidates.length; j++) {
      var el2 = candidates[j];
      if (el2.closest('script, style, noscript, nav, [data-mb-ui]')) continue;
      var txt2 = norm(el2.textContent || '');
      if (!txt2 || txt2.length > 900) continue;
      var hits = 0;
      for (var k = 0; k < want.length; k++) {
        var tok = want[k];
        var p = txt2.indexOf(tok);
        var matchedWord = false;
        while (p !== -1) {
          var prevCh = p > 0 ? txt2.charAt(p - 1) : ' ';
          var nextCh = p + tok.length < txt2.length ? txt2.charAt(p + tok.length) : ' ';
          if (!/[a-z0-9]/.test(prevCh) && !/[a-z0-9]/.test(nextCh)) { matchedWord = true; break; }
          p = txt2.indexOf(tok, p + 1);
        }
        if (matchedWord) hits++;
      }
      var ratio = hits / want.length;
      if (ratio < 0.85) continue;
      var r2 = el2.getBoundingClientRect();
      if (r2.width < 12 || r2.height < 10) continue;
      var dTop2 = r2.top + window.scrollY;
      var dBot2 = r2.bottom + window.scrollY;
      var inVp2 = dBot2 > visTop + 8 && dTop2 < visBottom - 8;
      var fscore = ratio * 1000 + (inVp2 ? 550 : -180) - txt2.length * 0.35 - (el2.tagName === 'DIV' || el2.tagName === 'SECTION' ? 120 : 0);
      if (!bestFuzzy || fscore > bestFuzzy.score) bestFuzzy = { el: el2, score: fscore };
    }
    return bestFuzzy ? bestFuzzy.el : null;
  }
  function makeHandUnderline(b, seed) {
    var x1 = b.left - 2, x2 = b.right + 2;
    var y = b.bottom + 2.5;
    var midX = (x1 + x2) / 2;
    var dip = (seed % 2 === 0 ? -1.8 : 1.4);
    return 'M ' + x1.toFixed(1) + ' ' + (y + 0.8).toFixed(1) + ' Q ' + midX.toFixed(1) + ' ' + (y + dip).toFixed(1) + ' ' + x2.toFixed(1) + ' ' + (y - 0.5).toFixed(1);
  }
  function makeHandBox(b, seed) {
    var px = 6, py = 3.5;
    var x = b.left - px, y = b.top - py;
    var w = (b.right - b.left) + px * 2, h = (b.bottom - b.top) + py * 2;
    var r = Math.min(11, h * 0.42, w * 0.25);
    var wob = seed % 2 === 0 ? 1.1 : -1.1;
    return [
      'M', (x + r).toFixed(1), (y + wob * 0.5).toFixed(1),
      'Q', (x + w * 0.5).toFixed(1), (y - wob).toFixed(1), (x + w - r).toFixed(1), (y + 0.4).toFixed(1),
      'Q', (x + w + 1.2).toFixed(1), (y + 0.5).toFixed(1), (x + w + 0.6).toFixed(1), (y + r).toFixed(1),
      'L', (x + w - 0.4).toFixed(1), (y + h - r).toFixed(1),
      'Q', (x + w - 0.2).toFixed(1), (y + h + 1.2).toFixed(1), (x + w - r).toFixed(1), (y + h + 0.5).toFixed(1),
      'Q', (x + w * 0.48).toFixed(1), (y + h + wob).toFixed(1), (x + r).toFixed(1), (y + h - 0.4).toFixed(1),
      'Q', (x - 1.2).toFixed(1), (y + h - 0.6).toFixed(1), (x - 0.5).toFixed(1), (y + h - r).toFixed(1),
      'L', (x + 0.4).toFixed(1), (y + r).toFixed(1),
      'Q', (x + 0.6).toFixed(1), (y - 0.8).toFixed(1), (x + r + 3).toFixed(1), (y + 0.2).toFixed(1)
    ].join(' ');
  }
  function makeHandCircle(b) {
    var cx = (b.left + b.right) / 2;
    var cy = (b.top + b.bottom) / 2;
    var rx = Math.max(18, (b.right - b.left) / 2 + 10);
    var ry = Math.max(12, (b.bottom - b.top) / 2 + 6);
    var pts = [];
    var steps = 28;
    for (var i = 0; i <= steps + 2; i++) {
      var a = (i / steps) * Math.PI * 2 - Math.PI * 0.65;
      var w = 1 + 0.035 * Math.sin(a * 3);
      var px = cx + Math.cos(a) * rx * w;
      var py = cy + Math.sin(a) * ry * w;
      pts.push((i === 0 ? 'M ' : 'L ') + px.toFixed(1) + ' ' + py.toFixed(1));
    }
    return pts.join(' ');
  }
  function appendInkMark(rects, style, colorName, label) {
    var svg = ensureInkLayer();
    svg.style.transition = '';
    svg.style.opacity = '1';
    var pal = INK_COLORS[colorName] || INK_COLORS.green;
    while (svg.children.length >= MAX_MARKS) {
      svg.removeChild(svg.firstChild);
    }
    var g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('data-mb-ink-group', String(++inkSeq));
    var kind = style === 'box' || style === 'circle' || style === 'underline' ? style : (rects.length === 1 && (rects[0].right - rects[0].left) < 190 ? 'box' : 'underline');
    for (var i = 0; i < rects.length; i++) {
      var b = rects[i];
      var d = kind === 'box' ? makeHandBox(b, inkSeq + i) : (kind === 'circle' ? makeHandCircle(b) : makeHandUnderline(b, inkSeq + i));
      if (kind === 'box' || kind === 'circle') {
        var fillEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        fillEl.setAttribute('d', d);
        fillEl.setAttribute('fill', pal.fill);
        fillEl.setAttribute('stroke', 'none');
        fillEl.setAttribute('class', 'mb-ink-fill');
        g.appendChild(fillEl);
      }
      var glow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      glow.setAttribute('d', d);
      glow.setAttribute('fill', 'none');
      glow.setAttribute('stroke', pal.glow);
      glow.setAttribute('stroke-width', kind === 'underline' ? '7.5' : '6.5');
      glow.setAttribute('stroke-linecap', 'round');
      glow.setAttribute('stroke-linejoin', 'round');
      g.appendChild(glow);

      var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', pal.stroke);
      p.setAttribute('stroke-width', kind === 'underline' ? '3.1' : '2.7');
      p.setAttribute('stroke-linecap', 'round');
      p.setAttribute('stroke-linejoin', 'round');
      p.setAttribute('class', 'mb-ink-stroke');
      g.appendChild(p);
      (function (pathEl, glowEl) {
        try {
          var len = Math.ceil(pathEl.getTotalLength() || 240);
          pathEl.style.strokeDasharray = String(len);
          pathEl.style.strokeDashoffset = String(len);
          glowEl.style.strokeDasharray = String(len);
          glowEl.style.strokeDashoffset = String(len);
          requestAnimationFrame(function () {
            pathEl.style.transition = 'stroke-dashoffset 0.34s cubic-bezier(0.22, 1, 0.36, 1)';
            glowEl.style.transition = 'stroke-dashoffset 0.34s cubic-bezier(0.22, 1, 0.36, 1)';
            pathEl.style.strokeDashoffset = '0';
            glowEl.style.strokeDashoffset = '0';
          });
        } catch (_) {}
      })(p, glow);
    }
    svg.appendChild(g);
    if (label && rects.length) {
      var first = rects[0];
      var pill = document.createElement('div');
      pill.setAttribute('data-mb-clicky-pill', '');
      pill.setAttribute('data-mb-ui', '');
      pill.textContent = label;
      pill.style.top = Math.max(4, Math.round(first.top) - 26) + 'px';
      pill.style.left = Math.max(8, Math.round(first.left)) + 'px';
      pill.style.background = pal.stroke;
      document.body.appendChild(pill);
    }
  }
  function fadeAndClearMark(durationMs) {
    var ms = typeof durationMs === 'number' && durationMs >= 0 ? durationMs : 260;
    if (clearTimer) { clearTimeout(clearTimer); clearTimer = 0; }
    if (inkLayer) {
      inkLayer.style.transition = 'opacity ' + ms + 'ms ease';
      inkLayer.style.opacity = '0';
    }
    var pills = document.querySelectorAll('[data-mb-clicky-pill]');
    for (var i = 0; i < pills.length; i++) {
      pills[i].style.transition = 'opacity ' + ms + 'ms ease';
      pills[i].style.opacity = '0';
    }
    clearTimer = setTimeout(clearMark, ms + 20);
  }
  document.addEventListener('pointerdown', function (e) {
    if (!inkLayer || !inkLayer.children.length) return;
    if (e.target && e.target.closest && e.target.closest('[data-mb-ui]')) return;
    fadeAndClearMark(180);
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!inkLayer || !inkLayer.children.length) return;
    fadeAndClearMark(160);
  }, true);
  addEventListener('message', function (event) {
    if (event.source !== parent || !event.data) return;
    if (event.data.type === 'master-board:clicky-clear') { clearMark(); return; }
    if (event.data.type === 'master-board:clicky-fade') { fadeAndClearMark(event.data.ms); return; }
    if (event.data.type !== 'master-board:clicky-highlight') return;
    var quote = typeof event.data.quote === 'string' ? event.data.quote.trim() : '';
    var label = typeof event.data.label === 'string' ? event.data.label.trim().slice(0, 44) : '';
    var style = typeof event.data.style === 'string' ? event.data.style : '';
    var color = typeof event.data.color === 'string' ? event.data.color : 'green';
    var keepPrevious = event.data.keepPrevious === true;
    var token = typeof event.data.token === 'string' ? event.data.token : '';
    var visTop = typeof event.data.viewportTop === 'number' && isFinite(event.data.viewportTop) ? event.data.viewportTop : window.scrollY;
    var visBottom = typeof event.data.viewportBottom === 'number' && isFinite(event.data.viewportBottom) && event.data.viewportBottom > visTop ? event.data.viewportBottom : (visTop + (window.innerHeight || 800));
    if (!keepPrevious) clearMark();

    var found = findTextRangeRects(quote, visTop, visBottom) || findSvgTextRect(quote, visTop, visBottom);
    if (found && found.rects.length) {
      appendInkMark(found.rects, style, color, label && norm(found.text).indexOf(norm(label)) === -1 ? label : '');
      if (clearTimer) clearTimeout(clearTimer);
      clearTimer = setTimeout(function () { fadeAndClearMark(280); }, 9500);
      var first = found.rects[0];
      var isVisible = found.docTop >= visTop + 40 && found.docBottom <= visBottom - 40;
      parent.postMessage({
        type: 'master-board:clicky-rect',
        ok: true,
        token: token,
        left: Math.max(0, Math.round(first.left)),
        width: Math.max(12, Math.round(first.right - first.left)),
        top: Math.max(0, Math.round(first.top)),
        height: Math.round(first.bottom - first.top),
        alreadyVisible: isVisible,
        matchedText: found.text.slice(0, 140)
      }, '*');
      return;
    }

    var target = findBest(quote, visTop, visBottom, false);
    if (!target) {
      parent.postMessage({ type: 'master-board:clicky-rect', ok: false, token: token }, '*');
      return;
    }
    var rect = target.getBoundingClientRect();
    var box = { left: rect.left + window.scrollX, top: rect.top + window.scrollY, right: rect.right + window.scrollX, bottom: rect.bottom + window.scrollY };
    appendInkMark([box], style || 'underline', color, label && norm(target.textContent || '').indexOf(norm(label)) === -1 ? label : '');
    if (clearTimer) clearTimeout(clearTimer);
    clearTimer = setTimeout(function () { fadeAndClearMark(280); }, 9500);
    parent.postMessage({
      type: 'master-board:clicky-rect',
      ok: true,
      token: token,
      left: Math.max(0, Math.round(box.left)),
      width: Math.max(12, Math.round(rect.width)),
      top: Math.max(0, Math.round(box.top)),
      height: Math.round(rect.height),
      alreadyVisible: box.top >= visTop + 40 && box.bottom <= visBottom - 40,
      matchedText: String(target.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 140)
    }, '*');
  });

  // Deterministic semantic block handles + ClickyElementContext capture + UserDraw rect inspect + live DOM patch engine.
  var SEMANTIC_SEL = 'figure, .fig, [data-mb-figure], .stage-shell, .tldr, table, svg, pre, blockquote, section, article, aside, p, ul, ol, h1, h2, h3';
  var elCounter = 0;
  function ensureElId(el) {
    if (!el || el.nodeType !== 1) return '';
    var existing = el.getAttribute('data-mb-el');
    if (existing) return existing;
    elCounter += 1;
    var id = 'mb-el-' + elCounter;
    el.setAttribute('data-mb-el', id);
    return id;
  }
  function semanticUnitFor(node) {
    var el = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!el || !el.closest) return null;
    var rich = el.closest('figure, .fig, [data-mb-figure], .stage-shell, .tldr, table, svg, pre, blockquote');
    if (rich && !rich.closest('[data-mb-ui]')) return rich;
    var blk = el.closest('p, li, ul, ol, h1, h2, h3, section, article, aside');
    if (blk && !blk.closest('[data-mb-ui]')) {
      if (blk.tagName === 'LI' && blk.parentElement) return blk.parentElement;
      return blk;
    }
    return el;
  }
  function nearestHeading(el) {
    var cur = el;
    while (cur && cur !== document.body) {
      var prev = cur.previousElementSibling;
      while (prev) {
        if (/^H[1-3]$/.test(prev.tagName)) return String(prev.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 200);
        var innerH = prev.querySelector && prev.querySelector('h1,h2,h3');
        if (innerH) return String(innerH.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 200);
        prev = prev.previousElementSibling;
      }
      cur = cur.parentElement;
    }
    var h1 = document.querySelector('h1');
    return h1 ? String(h1.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 200) : null;
  }
  function cleanSnippet(el) {
    try {
      var clone = el.cloneNode(true);
      if (clone.querySelectorAll) {
        clone.querySelectorAll('script, [data-mb-ui], [data-mb-clicky-pill]').forEach(function (n) { n.remove(); });
        clone.querySelectorAll('[data-mb-el]').forEach(function (n) { n.removeAttribute('data-mb-el'); });
      }
      if (clone.removeAttribute) {
        clone.removeAttribute('data-mb-el');
        clone.removeAttribute('data-mb-clicky-mark');
      }
      return String(clone.outerHTML || '').slice(0, 4000);
    } catch (e) {
      return String(el.outerHTML || '').slice(0, 4000);
    }
  }
  function captureContext(node, selectedText, figure, via) {
    var unit = semanticUnitFor(node);
    if (!unit) return null;
    var targetId = ensureElId(unit);
    var st = unit.getAttribute('data-mb-state');
    if (st === null && unit.querySelector) {
      var stEl = unit.querySelector('[data-mb-state]');
      if (stEl) st = stEl.getAttribute('data-mb-state');
    }
    return {
      targetId: targetId,
      tag: unit.tagName.toLowerCase(),
      domId: unit.getAttribute('data-mb-step') || unit.id || null,
      sectionHeading: nearestHeading(unit),
      text: String(unit.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 700),
      selectedText: selectedText ? String(selectedText).slice(0, 600) : null,
      htmlSnippet: cleanSnippet(unit),
      state: st ? String(st).slice(0, 120) : null,
      figure: figure || null,
      via: via || 'click',
      capturedAt: Date.now()
    };
  }
  window.__mbClickyCapture = captureContext;

  // Inspect bounding rect (from UserDraw freehand circle) -> return exact intersecting semantic element
  addEventListener('message', function (event) {
    if (event.source !== parent || !event.data || event.data.type !== 'master-board:clicky-inspect-rect') return;
    var token = typeof event.data.token === 'string' ? event.data.token : '';
    var bx = Number(event.data.left) || 0, by = Number(event.data.top) || 0;
    var bw = Math.max(8, Number(event.data.width) || 0), bh = Math.max(8, Number(event.data.height) || 0);
    var br = bx + bw, bb = by + bh;
    var candidates = document.querySelectorAll(SEMANTIC_SEL);
    var best = null;
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      if (el.closest('script, style, noscript, nav, [data-mb-ui]')) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 12 || r.height < 10) continue;
      var ix = Math.max(0, Math.min(br, r.right) - Math.max(bx, r.left));
      var iy = Math.max(0, Math.min(bb, r.bottom) - Math.max(by, r.top));
      var inter = ix * iy;
      if (inter <= 0) continue;
      var area = r.width * r.height;
      // Prefer tighter semantic elements with high intersection ratio
      var score = (inter / Math.max(1, bw * bh)) * 1000 + (inter / Math.max(1, area)) * 600 - Math.log10(area + 10) * 80;
      if (/^(FIGURE|TABLE|SVG|PRE|BLOCKQUOTE|P)$/.test(el.tagName) || el.classList.contains('stage-shell') || el.classList.contains('tldr')) score += 180;
      if (!best || score > best.score) best = { el: el, score: score };
    }
    if (!best) {
      parent.postMessage({ type: 'master-board:clicky-inspected', token: token, ok: false, element: null }, '*');
      return;
    }
    clearMark();
    best.el.setAttribute('data-mb-clicky-mark', '');
    clearTimer = setTimeout(clearMark, 9000);
    var ctx = captureContext(best.el, null, null, 'circle');
    parent.postMessage({ type: 'master-board:clicky-inspected', token: token, ok: true, element: ctx }, '*');
  });

  // Live DOM Patch Preview / Toggle / Revert (lossless detached-node swap)
  var activePatches = new Map();
  function resolvePatchTarget(msg) {
    if (msg.targetId) {
      var byEl = document.querySelector('[data-mb-el="' + CSS.escape(String(msg.targetId)) + '"]');
      if (byEl) return byEl;
    }
    if (msg.domId) {
      var byId = document.getElementById(String(msg.domId)) || document.querySelector('[data-mb-step="' + CSS.escape(String(msg.domId)) + '"]');
      if (byId) return byId;
    }
    if (msg.quote) {
      var found = findBest(String(msg.quote), window.scrollY, window.scrollY + window.innerHeight, true);
      if (found) return semanticUnitFor(found) || found;
    }
    return null;
  }
  function buildPatchWrapper(patchId, html, summary) {
    var wrap = document.createElement('div');
    wrap.setAttribute('data-mb-clicky-patch', patchId);
    wrap.setAttribute('data-mb-clicky-view', 'after');
    var badge = document.createElement('div');
    badge.setAttribute('data-mb-clicky-patch-badge', '');
    badge.setAttribute('data-mb-ui', '');
    badge.textContent = 'Preview Clicky live · ' + (summary || 'Nouveau bloc interactif');
    wrap.appendChild(badge);
    var body = document.createElement('div');
    body.setAttribute('data-mb-clicky-patch-body', '');
    body.innerHTML = html;
    wrap.appendChild(body);
    return { wrap: wrap, body: body };
  }
  function runInlineScripts(container) {
    var scripts = Array.from(container.querySelectorAll('script'));
    for (var i = 0; i < scripts.length; i++) {
      var oldS = scripts[i];
      var newS = document.createElement('script');
      for (var a = 0; a < oldS.attributes.length; a++) {
        newS.setAttribute(oldS.attributes[a].name, oldS.attributes[a].value);
      }
      newS.textContent = oldS.textContent;
      oldS.parentNode && oldS.parentNode.replaceChild(newS, oldS);
    }
  }
  addEventListener('message', function (event) {
    if (event.source !== parent || !event.data) return;
    var msg = event.data;
    if (msg.type === 'master-board:clicky-patch-preview') {
      var patchId = String(msg.patchId || '');
      var html = String(msg.html || '').trim();
      var mode = msg.mode === 'insert_after' ? 'insert_after' : (msg.mode === 'replace_figure' ? 'replace_figure' : 'replace_element');
      if (!patchId || !html) {
        parent.postMessage({ type: 'master-board:clicky-patch-state', patchId: patchId, ok: false, error: 'patch vide' }, '*');
        return;
      }
      // If an earlier preview for the same patchId exists, revert it first
      var existing = activePatches.get(patchId);
      if (existing) {
        if (existing.mode === 'insert_after') existing.wrapper.remove();
        else if (existing.wrapper.parentNode) existing.wrapper.parentNode.replaceChild(existing.originalNode, existing.wrapper);
        activePatches.delete(patchId);
      }
      var target = resolvePatchTarget(msg);
      if (!target || !target.parentNode) {
        parent.postMessage({ type: 'master-board:clicky-patch-state', patchId: patchId, ok: false, error: 'Bloc cible introuvable dans le DOM' }, '*');
        return;
      }
      var targetId = ensureElId(target);
      var domId = target.getAttribute('data-mb-step') || target.id || null;
      var originalHtml = cleanSnippet(target);
      var originalText = String(target.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 1200);
      var built = buildPatchWrapper(patchId, html, msg.summary);
      if (mode === 'insert_after') {
        target.after(built.wrap);
      } else {
        target.parentNode.replaceChild(built.wrap, target);
      }
      runInlineScripts(built.body);
      try { window.getSelection() && window.getSelection().removeAllRanges(); } catch (e) {}
      parent.postMessage({ type: "master-board:selection", text: null, element: null }, "*");
      activePatches.set(patchId, {
        mode: mode,
        originalNode: target,
        wrapper: built.wrap,
        view: 'after'
      });
      try { built.wrap.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
      dispatchEvent(new Event('resize'));
      parent.postMessage({
        type: 'master-board:clicky-patch-state',
        patchId: patchId,
        ok: true,
        view: 'after',
        targetId: targetId,
        domId: domId,
        originalHtml: originalHtml,
        originalText: originalText
      }, '*');
      return;
    }
    if (msg.type === 'master-board:clicky-patch-toggle') {
      var rec = activePatches.get(String(msg.patchId || ''));
      if (!rec) return;
      var want = msg.view === 'before' ? 'before' : 'after';
      if (rec.view === want) return;
      if (rec.mode === 'insert_after') {
        rec.wrapper.style.display = want === 'before' ? 'none' : '';
      } else {
        if (want === 'before' && rec.wrapper.parentNode) {
          rec.wrapper.parentNode.replaceChild(rec.originalNode, rec.wrapper);
        } else if (want === 'after' && rec.originalNode.parentNode) {
          rec.originalNode.parentNode.replaceChild(rec.wrapper, rec.originalNode);
        }
      }
      rec.view = want;
      dispatchEvent(new Event('resize'));
      return;
    }
    if (msg.type === 'master-board:clicky-patch-revert') {
      var rec2 = activePatches.get(String(msg.patchId || ''));
      if (!rec2) return;
      if (rec2.mode === 'insert_after') {
        rec2.wrapper.remove();
      } else if (rec2.view === 'after' && rec2.wrapper.parentNode) {
        rec2.wrapper.parentNode.replaceChild(rec2.originalNode, rec2.wrapper);
      }
      activePatches.delete(String(msg.patchId || ''));
      dispatchEvent(new Event('resize'));
      return;
    }
    if (msg.type === 'master-board:apply-committed-patch') {
      var patchId = String(msg.patchId || '');
      var mode = String(msg.mode || 'replace');
      var html = String(msg.patchHtml || '');
      var target = null;
      if (msg.domId) {
        var did = String(msg.domId);
        target = document.querySelector('[data-mb-step="' + CSS.escape(did) + '"]')
          || document.getElementById(did)
          || document.querySelector('[data-mb-block="' + CSS.escape(did) + '"]');
      }
      if (!target && msg.selector) {
        try { target = document.querySelector(String(msg.selector)); } catch (e) {}
      }
      if (!target && msg.heading) {
        var hNeedle = String(msg.heading).replace(/\s+/g, ' ').trim().toLowerCase();
        var hs = document.querySelectorAll('h1,h2,h3,h4');
        for (var hi = 0; hi < hs.length; hi++) {
          var hEl = hs[hi];
          if (hEl.id === String(msg.heading) || String(hEl.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase() === hNeedle) {
            target = hEl.closest('section,article') || hEl;
            break;
          }
        }
      }
      if (!target) {
        target = resolvePatchTarget({ domId: msg.domId, quote: msg.originalText || '' });
      }
      if (!target || !target.parentNode) {
        parent.postMessage({ type: 'master-board:committed-patch-result', patchId: patchId, ok: false }, '*');
        return;
      }
      // If a preview wrapper for this node is currently open, drop it cleanly so we don't duplicate.
      activePatches.forEach(function(rec, key) {
        if (rec.wrapper && rec.wrapper.parentNode && (rec.wrapper === target || rec.wrapper.contains(target) || rec.originalNode === target)) {
          if (rec.view === 'after' && rec.mode !== 'insert_after') {
            rec.wrapper.parentNode.replaceChild(rec.originalNode, rec.wrapper);
          } else if (rec.mode === 'insert_after') {
            rec.wrapper.remove();
          }
          activePatches.delete(key);
        }
      });
      if (mode === 'remove') {
        target.remove();
        dispatchEvent(new Event('resize'));
        parent.postMessage({ type: 'master-board:committed-patch-result', patchId: patchId, ok: true }, '*');
        return;
      }
      var tpl = document.createElement('template');
      tpl.innerHTML = html;
      var inserted = Array.prototype.slice.call(tpl.content.childNodes);
      var firstEl = null;
      for (var ii = 0; ii < inserted.length; ii++) {
        if (inserted[ii].nodeType === 1) { firstEl = inserted[ii]; break; }
      }
      var holder = document.createElement('div');
      holder.appendChild(tpl.content);
      var nodes = Array.prototype.slice.call(holder.childNodes);
      if (mode === 'insert_after') {
        var refAfter = target.nextSibling;
        for (var ai = 0; ai < nodes.length; ai++) target.parentNode.insertBefore(nodes[ai], refAfter);
      } else if (mode === 'insert_before') {
        for (var bi = 0; bi < nodes.length; bi++) target.parentNode.insertBefore(nodes[bi], target);
      } else {
        for (var ri = 0; ri < nodes.length; ri++) target.parentNode.insertBefore(nodes[ri], target);
        target.remove();
      }
      // Execute any inline <script> inside the newly inserted nodes cleanly
      for (var ni = 0; ni < nodes.length; ni++) {
        var nd = nodes[ni];
        if (nd.nodeType !== 1) continue;
        if (nd.tagName === 'SCRIPT') {
          var sc = document.createElement('script');
          if (nd.type) sc.type = nd.type;
          sc.textContent = nd.textContent || '';
          nd.parentNode && nd.parentNode.replaceChild(sc, nd);
        } else {
          runInlineScripts(nd);
        }
      }
      if (firstEl && firstEl.setAttribute) {
        firstEl.setAttribute('data-mb-live-patched', '1');
        setTimeout(function() { try { firstEl.removeAttribute('data-mb-live-patched'); } catch (e) {} }, 1800);
      }
      dispatchEvent(new Event('resize'));
      parent.postMessage({ type: 'master-board:committed-patch-result', patchId: patchId, ok: true }, '*');
      return;
    }
  });

  // Notify parent when Owner clicks interactive controls inside the sandboxed iframe
  var clickyInteractTimer = null;
  document.addEventListener('click', function (ev) {
    try {
      var tgt = ev.target;
      if (tgt && tgt.closest && tgt.closest('[data-mb-ui]')) return;
      if (clickyInteractTimer) clearTimeout(clickyInteractTimer);
      clickyInteractTimer = setTimeout(function () {
        clickyInteractTimer = null;
        parent.postMessage({ type: 'master-board:clicky-interaction' }, '*');
      }, 220);
    } catch (_) {}
  }, true);

  // Live visual capture + active state extraction inside sandboxed iframe.pages-frame
  function clickyTraceRRect(ctx, x, y, w, h, r) {
    var rad = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    if (rad <= 0.5) { ctx.rect(x, y, w, h); return; }
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }
  function clickyCopySvgStyles(srcEl, dstEl) {
    try {
      var cs = getComputedStyle(srcEl);
      var props = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'fill-opacity', 'stroke-opacity', 'opacity', 'visibility', 'display', 'font-size', 'font-weight', 'font-family', 'text-anchor', 'dominant-baseline'];
      var css = '';
      for (var i = 0; i < props.length; i++) {
        var v = cs.getPropertyValue(props[i]);
        if (v) css += props[i] + ':' + v + ';';
      }
      if (css) dstEl.setAttribute('style', css);
    } catch (_) {}
    var sCh = srcEl.children || [];
    var dCh = dstEl.children || [];
    var len = Math.min(sCh.length, dCh.length);
    for (var j = 0; j < len; j++) clickyCopySvgStyles(sCh[j], dCh[j]);
  }
  function clickyRasterizeSvg(svgEl, w, h) {
    return new Promise(function (resolve) {
      try {
        var clone = svgEl.cloneNode(true);
        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        clone.setAttribute('width', String(Math.max(1, Math.round(w))));
        clone.setAttribute('height', String(Math.max(1, Math.round(h))));
        if (!clone.getAttribute('viewBox')) {
          clone.setAttribute('viewBox', '0 0 ' + Math.max(1, Math.round(w)) + ' ' + Math.max(1, Math.round(h)));
        }
        clickyCopySvgStyles(svgEl, clone);
        var imgs = clone.querySelectorAll ? clone.querySelectorAll('image') : [];
        for (var i = 0; i < imgs.length; i++) {
          var href = imgs[i].getAttribute('href') || imgs[i].getAttribute('xlink:href') || '';
          if (href && href.indexOf('data:') !== 0) imgs[i].remove();
        }
        var xml = new XMLSerializer().serializeToString(clone);
        var url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
        var img = new Image();
        var done = false;
        var timer = setTimeout(function () { if (!done) { done = true; resolve(null); } }, 320);
        img.onload = function () { if (!done) { done = true; clearTimeout(timer); resolve(img); } };
        img.onerror = function () { if (!done) { done = true; clearTimeout(timer); resolve(null); } };
        img.src = url;
      } catch (_) { resolve(null); }
    });
  }
  function clickyCompactImgDataUrl(im) {
    try {
      var src = im.getAttribute('src') || im.src || '';
      if (!src) return '';
      if (src.indexOf('/') === 0) return src;
      if (src.indexOf('data:image/') === 0 && src.length <= 48000) return src;
      var nw = im.naturalWidth || 300;
      var nh = im.naturalHeight || 220;
      var sc = Math.min(1, 420 / Math.max(nw, nh));
      var cw = Math.max(90, Math.round(nw * sc));
      var ch = Math.max(70, Math.round(nh * sc));
      var c = document.createElement('canvas');
      c.width = cw; c.height = ch;
      var x = c.getContext('2d');
      if (!x) return src.length <= 240000 ? src : '';
      x.drawImage(im, 0, 0, cw, ch);
      var out = c.toDataURL('image/jpeg', 0.84);
      return out && out.length <= 90000 ? out : '';
    } catch (_) { return ''; }
  }
  function clickyExtractSliceState(vTop, srcH, maxPageImages) {
    var sy = window.scrollY || 0;
    var activeControls = [];
    var seenCtrl = {};
    var ctrlSel = 'button[aria-pressed="true"], button[aria-selected="true"], [role="tab"][aria-selected="true"], button.active, button.is-active, button.on, button.selected, [data-active="true"], [aria-current="true"], [aria-current="step"]';
    var ctrls = document.querySelectorAll(ctrlSel);
    for (var ci = 0; ci < ctrls.length; ci++) {
      var btn = ctrls[ci];
      if (btn.closest && btn.closest('[data-mb-ui]')) continue;
      var br = btn.getBoundingClientRect();
      var by = br.top + sy - vTop;
      if (br.width <= 0 || br.height <= 0 || by + br.height < -100 || by > srcH + 140) continue;
      var bt = String(btn.innerText || btn.textContent || '').replace(/\\s+/g, ' ').trim();
      if (bt && !seenCtrl[bt]) {
        seenCtrl[bt] = 1;
        activeControls.push(bt.slice(0, 64));
        if (activeControls.length >= 10) break;
      }
    }
    var lines = [];
    var seenLine = {};
    function pushBlock(el) {
      if (!el || (el.closest && el.closest('[data-mb-ui]'))) return;
      var tag = el.tagName;
      if ((tag === 'DIV' || tag === 'SPAN') && el.querySelector && el.querySelector('div, section, article, table, figure')) return;
      var er = el.getBoundingClientRect();
      var ey = er.top + sy - vTop;
      if (er.height <= 0 || ey + er.height < -40 || ey > srcH + 40) return;
      var et = String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!et || et.length < 3 || et.length > 340 || seenLine[et]) return;
      seenLine[et] = 1;
      lines.push(et.slice(0, 280));
    }
    // Prioritize live interactive readouts / captions FIRST so active states (#5 Leurre, etc.) are never truncated
    var prioritySel = '[id*="readout"], [id*="caption"], [id*="status"], [id*="desc"], [id*="detail"], [role="status"], [aria-live], .readout, .caption, .callout, [data-mb-state], output';
    var pBlocks = document.querySelectorAll(prioritySel);
    for (var pi = 0; pi < pBlocks.length && lines.length < 6; pi++) pushBlock(pBlocks[pi]);
    var txtSel = 'h1, h2, h3, h4, p, figcaption, li, .note, .detail, .summary, div[id], span[id]';
    var blocks = document.querySelectorAll(txtSel);
    for (var bi = 0; bi < blocks.length && lines.length < 18; bi++) pushBlock(blocks[bi]);
    var visibleImages = [];
    var pageImages = [];
    var seenImg = {};
    var allImgs = document.querySelectorAll('img');
    for (var ii = 0; ii < allImgs.length; ii++) {
      var im = allImgs[ii];
      if (im.closest && im.closest('[data-mb-ui]')) continue;
      if (!im.complete || im.naturalWidth < 60 || im.naturalHeight < 50) continue;
      var ir = im.getBoundingClientRect();
      var iy = ir.top + sy - vTop;
      if (iy + ir.height < -160 || iy > srcH + 160) continue;
      var alt = String(im.alt || 'image').replace(/\\s+/g, ' ').trim().slice(0, 120);
      if (visibleImages.length < 4) {
        visibleImages.push({ alt: alt, w: Math.round(im.naturalWidth || ir.width), h: Math.round(im.naturalHeight || ir.height) });
      }
      if (pageImages.length < maxPageImages && im.naturalWidth >= 90 && im.naturalHeight >= 70) {
        var compactSrc = clickyCompactImgDataUrl(im);
        if (compactSrc && !seenImg[compactSrc]) {
          seenImg[compactSrc] = 1;
          pageImages.push({ src: compactSrc, alt: alt || undefined });
        }
      }
    }
    return { activeControls: activeControls, visibleText: lines.join('\\n').slice(0, 1800), visibleImages: visibleImages, pageImages: pageImages };
  }
  function clickyEncodeJpeg(canvas, maxBytes) {
    var quals = [0.76, 0.64, 0.54, 0.44, 0.35];
    for (var qi = 0; qi < quals.length; qi++) {
      try {
        var d = canvas.toDataURL('image/jpeg', quals[qi]);
        if (d.length <= maxBytes) return d;
      } catch (_) { return null; }
    }
    try {
      var sm = document.createElement('canvas');
      sm.width = Math.max(200, Math.round(canvas.width * 0.76));
      sm.height = Math.max(140, Math.round(canvas.height * 0.76));
      var sctx = sm.getContext('2d');
      if (sctx) {
        sctx.drawImage(canvas, 0, 0, sm.width, sm.height);
        var d2 = sm.toDataURL('image/jpeg', 0.46);
        if (d2.length <= maxBytes) return d2;
        return sm.toDataURL('image/jpeg', 0.34);
      }
    } catch (_) {}
    return null;
  }
  function clickyHandleCapture(data) {
    var reqId = String(data.reqId || '');
    var vTop = Math.max(0, Number(data.viewTop) || 0);
    var docW = document.documentElement.clientWidth || window.innerWidth || 900;
    var srcW = Math.max(240, Math.min(Number(data.viewWidth) || docW, docW));
    var srcH = Math.max(160, Number(data.viewHeight) || window.innerHeight || 720);
    var maxWidth = Math.max(320, Math.min(1024, Number(data.maxWidth) || 820));
    var maxBytes = Math.max(16000, Math.min(54000, Number(data.maxBytes) || 48000));
    var maxPageImages = Math.max(0, Math.min(4, Number(data.maxPageImages) || 2));
    var state = clickyExtractSliceState(vTop, srcH, maxPageImages);
    var scale = Math.min(1, maxWidth / Math.max(srcW, srcH));
    var outW = Math.max(240, Math.round(srcW * scale));
    var outH = Math.max(160, Math.round(srcH * scale));
    var canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    var ctx = canvas.getContext('2d');
    if (!ctx) {
      parent.postMessage({ type: 'master-board:clicky-capture-result', reqId: reqId, ok: false }, '*');
      return;
    }
    var rootBg = getComputedStyle(document.documentElement).backgroundColor;
    var bodyBg = document.body ? getComputedStyle(document.body).backgroundColor : '';
    var isDark = document.documentElement.dataset && document.documentElement.dataset.theme === 'dark';
    var bgFill = (bodyBg && bodyBg !== 'rgba(0, 0, 0, 0)' && bodyBg !== 'transparent') ? bodyBg : ((rootBg && rootBg !== 'rgba(0, 0, 0, 0)' && rootBg !== 'transparent') ? rootBg : (isDark ? '#121417' : '#f7f6f2'));
    ctx.fillStyle = bgFill;
    ctx.fillRect(0, 0, outW, outH);
    ctx.save();
    ctx.scale(scale, scale);
    var sx = window.scrollX || 0;
    var sy = window.scrollY || 0;
    var imageCount = 0;
    var svgCount = 0;
    var fpAcc = 'v:' + Math.round(vTop) + '|c:' + state.activeControls.join(',');
    var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, LINK: 1, META: 1, TEMPLATE: 1, HEAD: 1, OPTION: 1 };
    function paintText(node, parentOpacity) {
      var raw = (node.nodeValue || '').replace(/\\s+/g, ' ').trim();
      if (!raw) return;
      var pe = node.parentElement;
      if (!pe || (pe.closest && pe.closest('[data-mb-ui]'))) return;
      var cs = getComputedStyle(pe);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      var op = parentOpacity * (parseFloat(cs.opacity) || 1);
      if (op <= 0.02) return;
      var range = document.createRange();
      range.selectNodeContents(node);
      var rects = range.getClientRects();
      if (!rects || !rects.length) return;
      var firstR = rects[0];
      var lastR = rects[rects.length - 1];
      var topY = firstR.top + sy - vTop;
      var botY = lastR.bottom + sy - vTop;
      if (botY < -20 || topY > srcH + 20) return;
      var fontSize = Math.max(9, Math.min(48, parseFloat(cs.fontSize) || 14));
      var fontWeight = cs.fontWeight || '400';
      var fontFamily = cs.fontFamily || '-apple-system, BlinkMacSystemFont, sans-serif';
      var lineH = parseFloat(cs.lineHeight) || fontSize * 1.32;
      ctx.save();
      ctx.globalAlpha = op;
      ctx.fillStyle = cs.color || (isDark ? '#eef0f3' : '#1c1917');
      ctx.font = fontWeight + ' ' + fontSize + 'px ' + fontFamily;
      ctx.textBaseline = 'top';
      if (rects.length === 1) {
        ctx.fillText(raw.slice(0, 220), firstR.left + sx, topY + Math.max(0, (firstR.height - fontSize) / 2), Math.max(firstR.width + 6, 40));
      } else {
        var pr = pe.getBoundingClientRect();
        var maxW = Math.max(80, pr.width - 4);
        var words = raw.split(' ');
        var line = '';
        var curY = topY;
        var curX = firstR.left + sx;
        var lineCount = 0;
        for (var wi = 0; wi < words.length; wi++) {
          var test = line ? (line + ' ' + words[wi]) : words[wi];
          if (line && ctx.measureText(test).width > maxW) {
            ctx.fillText(line, curX, curY);
            curX = pr.left + sx;
            curY += lineH;
            line = words[wi];
            lineCount++;
            if (curY > srcH + 20 || lineCount > 12) break;
          } else {
            line = test;
          }
        }
        if (line && curY <= srcH + 20 && lineCount <= 12) ctx.fillText(line, curX, curY);
      }
      ctx.restore();
    }
    function paintNode(node, parentOpacity) {
      if (!node) return Promise.resolve();
      if (node.nodeType === 3) { paintText(node, parentOpacity); return Promise.resolve(); }
      if (node.nodeType !== 1) return Promise.resolve();
      var el = node;
      if (SKIP_TAGS[el.tagName] || el.hasAttribute('data-mb-ui')) return Promise.resolve();
      var cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return Promise.resolve();
      var op = parentOpacity * (parseFloat(cs.opacity) || 1);
      if (op <= 0.02) return Promise.resolve();
      var r = el.getBoundingClientRect();
      var gx = r.left + sx;
      var gy = r.top + sy - vTop;
      var isBody = (el === document.body);
      if (!isBody) {
        if (r.width <= 0 || r.height <= 0) return Promise.resolve();
        if (gy + r.height < -60 || gy > srcH + 60 || gx + r.width < -40 || gx > srcW + 40) return Promise.resolve();
      }
      var rad = parseFloat(cs.borderTopLeftRadius) || 0;
      var bg = cs.backgroundColor;
      var bw = parseFloat(cs.borderTopWidth) || 0;
      var bc = cs.borderTopColor;
      if (!isBody && ((bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') || (bw > 0 && bc && bc !== 'rgba(0, 0, 0, 0)'))) {
        ctx.save();
        ctx.globalAlpha = op;
        clickyTraceRRect(ctx, gx, gy, r.width, r.height, rad);
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') { ctx.fillStyle = bg; ctx.fill(); }
        if (bw > 0 && bc && bc !== 'rgba(0, 0, 0, 0)' && bc !== 'transparent') { ctx.lineWidth = Math.min(bw, 4); ctx.strokeStyle = bc; ctx.stroke(); }
        ctx.restore();
      }
      if (el.tagName === 'IMG' && el.complete && el.naturalWidth > 0 && el.naturalHeight > 0) {
        try {
          ctx.save();
          ctx.globalAlpha = op;
          if (rad > 0.5) { clickyTraceRRect(ctx, gx, gy, r.width, r.height, rad); ctx.clip(); }
          var fit = cs.objectFit || 'fill';
          if (fit === 'cover') {
            var irat = el.naturalWidth / el.naturalHeight;
            var brat = r.width / r.height;
            var sw = el.naturalWidth, sh = el.naturalHeight, sx0 = 0, sy0 = 0;
            if (irat > brat) { sw = sh * brat; sx0 = (el.naturalWidth - sw) / 2; }
            else { sh = sw / brat; sy0 = (el.naturalHeight - sh) / 2; }
            ctx.drawImage(el, sx0, sy0, sw, sh, gx, gy, r.width, r.height);
          } else if (fit === 'contain') {
            var sc = Math.min(r.width / el.naturalWidth, r.height / el.naturalHeight);
            var dw = el.naturalWidth * sc, dh = el.naturalHeight * sc;
            ctx.drawImage(el, gx + (r.width - dw) / 2, gy + (r.height - dh) / 2, dw, dh);
          } else {
            ctx.drawImage(el, gx, gy, r.width, r.height);
          }
          ctx.restore();
          imageCount++;
          fpAcc += '|img:' + Math.round(gx) + ',' + Math.round(gy) + ',' + el.naturalWidth + 'x' + el.naturalHeight;
        } catch (_) {}
        return Promise.resolve();
      }
      if (el.tagName === 'CANVAS' && el.width > 0 && el.height > 0) {
        try {
          ctx.save();
          ctx.globalAlpha = op;
          ctx.drawImage(el, gx, gy, r.width, r.height);
          ctx.restore();
          imageCount++;
          fpAcc += '|cv:' + Math.round(gx) + ',' + Math.round(gy) + ',' + el.width + 'x' + el.height;
        } catch (_) {}
        return Promise.resolve();
      }
      if (el.tagName && el.tagName.toLowerCase() === 'svg') {
        if (r.width < 18 || r.height < 18) return Promise.resolve();
        return clickyRasterizeSvg(el, r.width, r.height).then(function (svgImg) {
          if (svgImg) {
            try {
              ctx.save();
              ctx.globalAlpha = op;
              ctx.drawImage(svgImg, gx, gy, r.width, r.height);
              ctx.restore();
              svgCount++;
              fpAcc += '|svg:' + Math.round(gx) + ',' + Math.round(gy) + ',' + Math.round(r.width) + 'x' + Math.round(r.height);
            } catch (_) {}
          }
        });
      }
      var clip = !isBody && (cs.overflow === 'hidden' || cs.overflowY === 'auto' || cs.overflowY === 'scroll') && r.width > 0 && r.height > 0;
      if (clip) { ctx.save(); clickyTraceRRect(ctx, gx, gy, r.width, r.height, rad); ctx.clip(); }
      var ch = Array.prototype.slice.call(el.childNodes || []);
      var chain = Promise.resolve();
      for (var k = 0; k < ch.length; k++) {
        (function (child) { chain = chain.then(function () { return paintNode(child, op); }); })(ch[k]);
      }
      return chain.then(function () { if (clip) ctx.restore(); });
    }
    paintNode(document.body, 1).then(function () {
      ctx.restore();
      var dataUrl = clickyEncodeJpeg(canvas, maxBytes);
      var fpStr = fpAcc + '|t:' + state.visibleText.slice(0, 140);
      var hash = 2166136261;
      for (var hi = 0; hi < fpStr.length; hi++) {
        hash ^= fpStr.charCodeAt(hi);
        hash = Math.imul(hash, 16777619);
      }
      parent.postMessage({
        type: 'master-board:clicky-capture-result',
        reqId: reqId,
        ok: !!dataUrl,
        dataUrl: dataUrl || '',
        width: outW,
        height: outH,
        bytes: dataUrl ? dataUrl.length : 0,
        fingerprint: (hash >>> 0).toString(36),
        imageCount: imageCount,
        svgCount: svgCount,
        activeControls: state.activeControls,
        visibleText: state.visibleText,
        visibleImages: state.visibleImages,
        pageImages: state.pageImages
      }, '*');
    }).catch(function () {
      parent.postMessage({ type: 'master-board:clicky-capture-result', reqId: reqId, ok: false }, '*');
    });
  }
  addEventListener('message', function (event) {
    if (event.source !== parent || !event.data) return;
    if (event.data.type === 'master-board:clicky-capture') {
      clickyHandleCapture(event.data);
      return;
    }
    if (event.data.type === 'master-board:clicky-interact') {
      var reqId = String(event.data.reqId || '');
      var rawLabel = String(event.data.label || '').trim();
      var want = norm(rawLabel);
      if (!want) {
        parent.postMessage({ type: 'master-board:clicky-interact-result', reqId: reqId, ok: false }, '*');
        return;
      }
      var cands = document.querySelectorAll('button, [role="tab"], [role="button"], label, input[type="button"], input[type="submit"]');
      var best = null;
      var bestScore = 0;
      var tokens = want.split(' ').filter(function (w) { return w.length >= 2; });
      for (var ci = 0; ci < cands.length; ci++) {
        var el = cands[ci];
        if (el.closest && el.closest('[data-mb-ui]')) continue;
        var r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        var txt = norm((el.innerText || el.textContent || el.getAttribute('aria-label') || ''));
        if (!txt) continue;
        var sc = 0;
        if (txt === want) sc = 100;
        else if (txt.indexOf(want) !== -1) sc = 80 - Math.min(30, txt.length - want.length);
        else if (want.indexOf(txt) !== -1 && txt.length >= 3) sc = 65;
        else if (tokens.length) {
          var hits = 0;
          for (var ti = 0; ti < tokens.length; ti++) { if (txt.indexOf(tokens[ti]) !== -1) hits++; }
          if (hits > 0) sc = Math.round((hits / tokens.length) * 55);
        }
        if (sc > bestScore) { bestScore = sc; best = el; }
      }
      if (!best || bestScore < 28) {
        parent.postMessage({ type: 'master-board:clicky-interact-result', reqId: reqId, ok: false }, '*');
        return;
      }
      try {
        var br = best.getBoundingClientRect();
        var tap = document.createElement('div');
        tap.setAttribute('data-mb-clicky-tap', '');
        tap.setAttribute('data-mb-ui', '');
        tap.style.left = Math.round(br.left + window.scrollX - 4) + 'px';
        tap.style.top = Math.round(br.top + window.scrollY - 4) + 'px';
        tap.style.width = Math.round(br.width + 8) + 'px';
        tap.style.height = Math.round(br.height + 8) + 'px';
        document.body.appendChild(tap);
        setTimeout(function () { try { tap.remove(); } catch (_) {} }, 950);
        best.click();
        var clickedLabel = String(best.innerText || best.textContent || rawLabel).replace(/\\s+/g, ' ').trim().slice(0, 80);
        var topDoc = Math.max(0, Math.round(br.top + window.scrollY));
        setTimeout(function () {
          var st = clickyExtractSliceState(Math.max(0, topDoc - 220), 760, 2);
          parent.postMessage({
            type: 'master-board:clicky-interact-result',
            reqId: reqId,
            ok: true,
            clickedLabel: clickedLabel,
            top: topDoc,
            activeControls: st.activeControls,
            visibleText: st.visibleText
          }, '*');
        }, 120);
      } catch (_) {
        parent.postMessage({ type: 'master-board:clicky-interact-result', reqId: reqId, ok: false }, '*');
      }
      return;
    }
  });
})();`;
const PAGE_CLICKY_STYLE = `[data-mb-clicky-ink]{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none;z-index:9998}[data-mb-clicky-ink] .mb-ink-fill{animation:mbInkFade .28s ease-out both}@keyframes mbInkFade{from{opacity:0}to{opacity:1}}[data-mb-clicky-mark]{position:relative;outline:2px solid #3b82f6!important;outline-offset:4px!important;border-radius:8px!important;background:rgba(59,130,246,.11)!important;box-shadow:0 0 0 6px rgba(59,130,246,.12)!important;transition:outline-color .2s ease,background .2s ease,box-shadow .2s ease}[data-mb-clicky-pill]{position:absolute;z-index:9999;pointer-events:none;padding:3px 9px;border-radius:999px;background:#1d4ed8;color:#fff;font:600 11.5px/1.3 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;box-shadow:0 4px 12px rgba(15,23,42,.35);white-space:nowrap;max-width:280px;overflow:hidden;text-overflow:ellipsis}[data-mb-clicky-patch]{position:relative;margin:14px 0;padding:14px;border-radius:12px;border:2px solid #10b981;background:rgba(16,185,129,.05);box-shadow:0 0 0 6px rgba(16,185,129,.1);animation:mbClickyPatchIn .26s ease-out}[data-mb-clicky-patch-badge]{display:inline-flex;align-items:center;gap:6px;margin-bottom:10px;padding:3px 10px;border-radius:999px;background:#059669;color:#fff;font:600 11px/1.3 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;letter-spacing:.01em}@keyframes mbClickyPatchIn{from{opacity:.4;transform:translateY(4px)}to{opacity:1;transform:none}}[data-mb-clicky-tap]{position:absolute;z-index:9999;pointer-events:none;border-radius:10px;border:2.5px solid #10b981;box-shadow:0 0 0 6px rgba(16,185,129,.22);animation:mbClickyTap .9s cubic-bezier(.22,1,.36,1) forwards}@keyframes mbClickyTap{0%{opacity:0;transform:scale(.92)}22%{opacity:1;transform:scale(1.03)}100%{opacity:0;transform:scale(1.1)}}[data-mb-live-patched]{outline:2px solid #10b981!important;outline-offset:4px!important;box-shadow:0 0 0 6px rgba(16,185,129,.14)!important;transition:outline-color .5s ease,box-shadow .5s ease}`;

export const PAGE_NOTES = `<script>${PAGE_NOTES_CORE}${PAGE_NOTES_DOM}${PAGE_LIVE_PARTS}${PAGE_STEP_STATE}${PAGE_OUTLINE_SCRIPT}${PAGE_CLICKY_HIGHLIGHT}</script><style>${PAGE_NOTES_STYLE}${PAGE_STEP_STYLE}${PAGE_CLICKY_STYLE}</style>`;
