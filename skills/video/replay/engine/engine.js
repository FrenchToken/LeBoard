/* Replay engine 1 (regie-video, skills/video/replay/engine). Plain JavaScript, no build step,
 * no library. inject.py inlines it in place of the page tag that loads engine.js (script src).
 *
 * A page = an SVG world + one script:
 *   const R = Replay.create({ steps, modes, rows, swaps, counters, panel, renderExtra, drill });
 *   R.show("w-api", R.cue("api"));  ...more ops, tied to cues...
 *   R.start();
 * Every visual value is a pure function of t, so capture.mjs can seek any frame (window.__seek).
 * The op list and the state-panel format are in README.md next to this file.
 */
(function () {
  "use strict";
  if (/[?&]capture\b/.test(location.search)) document.documentElement.classList.add("capture");

  const NS = "http://www.w3.org/2000/svg";
  const $ = (id) => document.getElementById(id);
  const clamp01 = (p) => Math.max(0, Math.min(1, p));
  const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
  function mix(a, b, p) {
    if (typeof a === "number" && typeof b === "number") return a + (b - a) * p;
    if (Array.isArray(a) && Array.isArray(b) && typeof b[0] === "number") return b.map((x, i) => a[i] + (x - a[i]) * p);
    return p >= 1 ? b : a;
  }
  // a point on the bezier curve through the control points P, at u in [0, 1]
  function bez(P, u) {
    let Q = P.map((p) => p.slice());
    while (Q.length > 1) {
      const R = [];
      for (let i = 0; i < Q.length - 1; i++) R.push([Q[i][0] + (Q[i + 1][0] - Q[i][0]) * u, Q[i][1] + (Q[i + 1][1] - Q[i][1]) * u]);
      Q = R;
    }
    return Q[0];
  }
  // a point on the polyline through P, at u in [0, 1] of its length: an orthogonal route keeps its corners
  function poly(P, u) {
    const L = []; let total = 0;
    for (let i = 0; i < P.length - 1; i++) { const l = Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]); L.push(l); total += l; }
    let s = u * total;
    for (let i = 0; i < L.length; i++) {
      if (s <= L[i] || i === L.length - 1) { const f = L[i] ? Math.min(1, s / L[i]) : 1; return [P[i][0] + (P[i + 1][0] - P[i][0]) * f, P[i][1] + (P[i + 1][1] - P[i][1]) * f]; }
      s -= L[i];
    }
    return P[P.length - 1].slice();
  }
  function el(tag, attrs, text) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  }
  const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // panel text: escaped, then <ok> <bad> <mut> <warn> <new> become tone spans and <code> <b> <i> stay
  const md = (s) => esc(s)
    .replace(/&lt;(\/?)(ok|bad|mut|warn|new)&gt;/g, (m, sl, c) => (sl ? "</span>" : '<span class="t-' + c + '">'))
    .replace(/&lt;(\/?)(code|b|i)&gt;/g, "<$1$2>");
  const list = (x) => (Array.isArray(x) ? x : [x]);
  const fail = (msg) => { throw new Error("Replay: " + msg); };

  function create(cfg) {
    cfg = cfg || {};
    const timingNode = $("timing");
    const TIMING = cfg.timing || JSON.parse(timingNode ? timingNode.textContent : "null");
    if (!TIMING || !TIMING.beats) fail("no timing: the page needs the script element #timing with the timing placeholder (see README.md)");
    const CAPTURE = document.documentElement.classList.contains("capture");
    const CUES = TIMING.cues || {};
    const BEATS = TIMING.beats;
    const STEPS = cfg.steps || fail("config.steps is missing");
    if (STEPS.length !== BEATS.length) fail(STEPS.length + " steps but " + BEATS.length + " beats in narration.json: one step per beat");
    const MODES = cfg.modes || { old: { label: "Old code", color: "var(--bad)" }, fix: { label: "With the fix", color: "var(--ok)" } };
    const MODE0 = cfg.initialMode || Object.keys(MODES)[0];
    // a dimmed element keeps 28 % of its opacity: lint.mjs then counts it as background, not as text to read
    const DIM = cfg.dimLevel == null ? 0.72 : cfg.dimLevel;

    const world = $(cfg.world || "world") || fail('no <svg id="world">');
    const camG = world.querySelector("#cam") || fail('the world needs a <g id="cam"> around everything the camera moves');
    const vb = world.viewBox.baseVal;
    const VIEW = [vb.x, vb.y, vb.width, vb.height];
    if (VIEW[2] !== 1920 || VIEW[3] !== 856) console.warn("Replay: the capture stage expects a world viewBox of 0 0 1920 856");

    // ---------- rooms: the world drawn once as rooms (by default a 3 x 3 grid of 640 x 285 units); the camera
    //            visits one room per beat at 3x zoom, so 6-unit text renders at 18 px ----------
    const GRID = cfg.roomGrid || [3, 3];
    const ROOMS = { all: VIEW.slice() };
    function room(id, spec) {
      if (ROOMS[id]) fail("room " + id + " is declared twice");
      let box;
      if (spec.length === 4) box = spec.slice();
      else { const w = VIEW[2] / GRID[0], h = VIEW[3] / GRID[1], span = spec[2] || 1; box = [VIEW[0] + spec[0] * w, VIEW[1] + spec[1] * h, w * span, h * span]; }
      if (Math.abs(box[2] / box[3] - VIEW[2] / VIEW[3]) > 0.02 * (VIEW[2] / VIEW[3])) console.warn("Replay: room " + id + " does not have the stage aspect 1920:856");
      ROOMS[id] = box;
      // <g data-room="id"> is drawn in the room's own units (0..width, 0..height): place it at the room's corner
      world.querySelectorAll('[data-room="' + id + '"]').forEach((n) => {
        const base = n.getAttribute("transform") || "";
        n.setAttribute("transform", "translate(" + box[0] + "," + box[1] + ")" + (base ? " " + base : ""));
      });
      return box;
    }
    Object.entries(cfg.rooms || {}).forEach(([id, spec]) => room(id, spec));
    const needRoom = (id) => ROOMS[id] || fail("no room " + id + " (declare it in config.rooms)");
    // a point given in a room's own units, in world units (for trips between rooms)
    const at = (id, p) => { const b = needRoom(id); return [b[0] + p[0], b[1] + p[1]]; };

    // ---------- cues ----------
    const cue = (name, dt = 0) => { if (!(name in CUES)) fail("missing cue {" + name + "} in narration.json"); return CUES[name] + dt; };
    const beat = (id) => BEATS.find((b) => b.id === id) || fail("missing beat " + id);
    const bstart = (id, dt = 0) => beat(id).start + dt;
    const bend = (id, dt = 0) => beat(id).end + dt;

    // ---------- timeline: a track is a list of {t, v, d}; its value at t eases from one entry to the next ----------
    const TR = {};
    let sorted = true;
    function put(k, t, v, d = 0) {
      if (typeof t !== "number" || !isFinite(t)) fail("op on " + k + " at t = " + t);
      (TR[k] = TR[k] || []).push({ t, v, d });
      sorted = false;
    }
    function sortAll() { Object.values(TR).forEach((L) => L.sort((a, b) => a.t - b.t)); sorted = true; }
    function val(k, t, init) {
      const L = TR[k]; let v = init; if (!L) return v;
      if (!sorted) sortAll();
      for (const o of L) { if (o.t > t) break; const p = o.d > 0 ? Math.min(1, (t - o.t) / o.d) : 1; v = mix(v, o.v, ease(p)); }
      return v;
    }
    function posAt(id, t, init) {
      const L = TR["fly:" + id]; let p = init; if (!L) return p;
      if (!sorted) sortAll();
      for (const o of L) { if (o.t > t) break; const u = o.d > 0 ? Math.min(1, (t - o.t) / o.d) : 1; const P = o.v.length === 1 ? [p, o.v[0]] : o.v; p = o.v.polyline ? poly(P, ease(u)) : bez(P, ease(u)); }
      return p;
    }

    // ---------- world elements: class "a" = animatable ("on" = visible at t = 0), "tok" = a moving token ----------
    const NODES = {};
    world.querySelectorAll(".a[id], .tok[id]").forEach((n) => { NODES[n.id] = n; });
    const ALL = Object.values(NODES);
    const INIT = new Map(ALL.map((n) => [n, n.classList.contains("on") ? 1 : 0]));
    const HL = new Map(ALL.map((n) => [n, n.querySelector(":scope > .hl")]));
    const TOKENS = ALL.filter((n) => n.classList.contains("tok"));
    const DIMMABLE = ALL.filter((n) => !n.classList.contains("tok") && !n.classList.contains("nodim"));
    const OPV = new Map();
    function need(id, op) {
      if (NODES[id]) return NODES[id];
      return fail(op + "(" + id + "): " + ($(id) ? 'add class "a" to #' + id + " in the world" : "no element #" + id));
    }
    const node = (id, op) => $(id) || fail(op + "(" + id + "): no element #" + id);

    const show = (id, t, d = 0.5) => { need(id, "show"); put("op:" + id, t, 1, d); };
    const hide = (id, t, d = 0.4) => { need(id, "hide"); put("op:" + id, t, 0, d); };
    function pulse(id, t) {
      const n = need(id, "pulse");
      if (!HL.get(n)) fail("pulse(" + id + "): add a child <rect class=\"hl\"> to #" + id);
      put("hl:" + id, t, 1, 0.15); put("hl:" + id, t + 0.45, 0, 1.3);
    }
    const cam = (t, box, d = 1.1) => put("cam", t, box, d);
    const camTo = (id, t, d = 1.1) => put("cam", t, needRoom(id).slice(), d);
    const state = (k, t, v) => put(k, t, v, 0);
    const ramp = (k, t, v, d = 0.8) => put(k, t, v, d);
    const mode = (t, name) => { if (!MODES[name]) fail("mode " + name + " is not in config.modes"); put("mode", t, name, 0); };
    // fly: a bezier through the points; { polyline: true } follows them with straight segments
    const fly = (id, t, d, pts, opts = {}) => { need(id, "fly"); const P = pts.slice(); if (opts.polyline) P.polyline = true; put("fly:" + id, t, P, d); };
    function born(id, t, at) { need(id, "born"); put("fly:" + id, t - 0.01, [at], 0); put("op:" + id, t, 1, 0.3); put("sc:" + id, t, 1, 0.45); }
    // a token appears at `from`, travels to `to` (through `via`: one point or a list), then fades; returns its arrival time.
    // A bezier cuts the corners of an orthogonal route: { polyline: true } follows `via` with straight segments.
    function trip(id, t, from, to, d = 1.1, via = null, opts = {}) {
      born(id, t, from);
      const mid = via ? (Array.isArray(via[0]) ? via : [via]) : [];
      fly(id, t + 0.1, d, [from, ...mid, to], opts);
      hide(id, t + 0.1 + d, 0.3);
      return t + 0.1 + d;
    }

    // dim / focus: lower the contrast of what the voice is not naming. Tokens and class "nodim" never dim.
    const dim = (ids, t, d = 0.4) => list(ids).forEach((id) => { need(id, "dim"); put("dim:" + id, t, 1, d); });
    const undim = (ids, t, d = 0.4) => list(ids).forEach((id) => { need(id, "undim"); put("dim:" + id, t, 0, d); });
    function focus(ids, t, d = 0.4) {
      const keep = new Set();
      list(ids).forEach((id) => {
        const n = need(id, "focus"); keep.add(id);
        for (let p = n.parentElement; p && p !== world; p = p.parentElement) if (p.id && NODES[p.id]) keep.add(p.id);
        n.querySelectorAll(".a[id]").forEach((c) => keep.add(c.id));
      });
      DIMMABLE.forEach((n) => put("dim:" + n.id, t, keep.has(n.id) ? 0 : 1, d));
    }
    const unfocus = (t, d = 0.4) => DIMMABLE.forEach((n) => put("dim:" + n.id, t, 0, d));
    // becomes: the part is covered by its stand-in (the chip becomes swtpm); the part stays underneath
    const becomes = (part, standIn, t, d = 0.5) => { need(part, "becomes"); show(standIn, t, d); };

    // ---------- glow: an element with class "glow" (a blurred copy drawn by the page) fades in and out;
    //            any other animatable element gets a drop shadow ----------
    const GLOWS = new Map();
    world.querySelectorAll(".glow[id]").forEach((n) => GLOWS.set(n.id, { n, own: true, init: n.classList.contains("on") ? 1 : 0, max: parseFloat(n.dataset.glow || "0.85") }));
    function glow(id, t, level = 1, d = 0.5) {
      if (!GLOWS.has(id)) GLOWS.set(id, { n: need(id, "glow"), own: false, init: 0, color: NODES[id].dataset.glowColor || "var(--hi-stroke)" });
      put("glow:" + id, t, level, d);
    }

    // ---------- flow: a dashed line runs while something flows, then fades ----------
    const FLOWS = new Map();
    function flow(id, t0, t1, speed = 80) { need(id, "flow"); FLOWS.set(id, speed); show(id, t0, 0.3); hide(id, t1, 0.8); }

    // ---------- move: a gradual translation (a lid slides off) ----------
    const MOVES = new Map();
    function move(id, t, to, d = 0.8) {
      if (!MOVES.has(id)) { const n = node(id, "move"); MOVES.set(id, { n, base: n.getAttribute("transform") || "" }); }
      put("mv:" + id, t, to, d);
    }

    // ---------- text cells, classes, paint ----------
    const TEXTS = new Map();
    function regText(id, op) {
      let r = TEXTS.get(id);
      if (!r) { const n = node(id, op); r = { n, text: n.textContent, cls: n.getAttribute("class") || "" }; TEXTS.set(id, r); }
      return r;
    }
    const text = (id, t, s, c) => { regText(id, "text"); put("tx:" + id, t, String(s), 0); if (c != null) put("cl:" + id, t, c, 0); };
    const cls = (id, t, c) => { regText(id, "cls"); put("cl:" + id, t, c, 0); };
    const PAINTS = new Map();
    function paint(id, t, value, prop = "fill") {
      const k = id + "|" + prop;
      if (!PAINTS.has(k)) { const n = node(id, "paint"); PAINTS.set(k, { n, prop, init: n.style.getPropertyValue(prop) }); }
      put("pt:" + k, t, value, 0);
    }

    // ---------- counters: a number that jumps (d = 0) or counts (d > 0) ----------
    const COUNTERS = new Map();
    function regCounter(id, conf) {
      const n = node(id, "count"); conf = conf || {};
      const c = { n, init: conf.init != null ? conf.init : (parseFloat(n.textContent) || 0), fmt: conf.fmt || String, dec: conf.decimals || 0 };
      COUNTERS.set(id, c); return c;
    }
    Object.entries(cfg.counters || {}).forEach(([id, conf]) => regCounter(id, conf));
    const count = (id, t, n, d = 0) => { if (!COUNTERS.has(id)) regCounter(id); put("n:" + id, t, n, d); };

    // ---------- swaps: a state key shows exactly one of several elements ----------
    const SWAPS = Object.entries(cfg.swaps || {}).map(([key, s]) => ({
      key, init: s.init, map: Object.entries(s.map).map(([v, id]) => [v, node(id, "swap " + key)]),
    }));

    // ---------- row lists in the world: a folder tree, a table, a list; rows appear and the rows below shift ----------
    const ICON = { dir: "M0 -12 h6 l2 2.5 h8 v10.5 h-16 z", file: "M2 -14 h8 l4 4 v12 h-12 z" };
    function drawRow(spec, rw) {
      const g = el("g", { class: "row" });
      if (spec.draw) { spec.draw(rw, g, el); return g; }
      const icon = ICON[rw.kind];
      if (icon) g.appendChild(el("path", { d: icon, class: "ico", style: "stroke:" + (spec.icon || "var(--muted)") }));
      const isNote = rw.kind === "note";
      const x = icon ? 22 : 0;
      const nm = el("text", { x, y: 0, class: isNote ? "mu it nm" : "mo nm " + (rw.cls || "") + (rw.mut ? " mu" : "") + (rw.bold ? " b" : "") }, rw.text);
      nm.style.fontSize = (rw.fs || (isNote ? 16 : spec.fs || 17)) + "px";
      g.appendChild(nm);
      if (rw.note) {
        const nx = x + rw.text.length * (spec.cw || 10.3) + (spec.gap == null ? 10 : spec.gap);
        // inline style: the page CSS rule .note (15 px) must not resize a note drawn in world units
        g.appendChild(el("text", { x: nx, y: 0, style: "font-size:" + (rw.noteFs || spec.noteFs || 15) + "px", class: (rw.noteCls ? "b " + rw.noteCls : "mu it") + " note" }, rw.note));
      }
      return g;
    }
    const LISTS = {};
    for (const [key, spec] of Object.entries(cfg.rows || {})) {
      const g = node(spec.g, "rows " + key);
      const nodes = {};
      spec.rows.forEach((rw) => { const n = drawRow(spec, rw); g.appendChild(n); nodes[rw.id] = n; });
      LISTS[key] = { spec, nodes };
    }
    const needRow = (k, id, op) => (LISTS[k] && LISTS[k].nodes[id]) || fail(op + "(" + k + ", " + id + "): no such row in config.rows");
    const row = (k, id, t, p = 1, d = 0.55) => { needRow(k, id, "row"); put("row:" + k + "." + id, t, p, d); };
    const ghostRow = (k, id, t, on = 1) => { needRow(k, id, "ghost"); put("ghost:" + k + "." + id, t, on ? 1 : 0, 0); };
    // ghost(id, t, on=1): the element becomes a dashed, muted but legible outline (class "ghosted", engine.css),
    // not the 28 % contrast of dim; ghost(list, rowId, t, on=1) is the row form above
    const GHOSTED = new Map();
    function ghost(a, b, c, d) {
      if (typeof b !== "number") return ghostRow(a, b, c, d);
      if (!GHOSTED.has(a)) GHOSTED.set(a, node(a, "ghost"));
      put("gh:" + a, b, c == null || c ? 1 : 0, 0);
    }
    const rowInit = (k, id) => LISTS[k].spec.rows.find((r) => r.id === id).init || 0;

    // restart: the named things return to their t = 0 value (elements, rows "list.row", texts, counters, swaps, glows, moves, ghosts)
    function restart(t, names, d = 0.5) {
      list(names).forEach((name) => {
        const dot = name.indexOf(".");
        if (dot > 0 && LISTS[name.slice(0, dot)]) {
          const k = name.slice(0, dot), id = name.slice(dot + 1);
          row(k, id, t, rowInit(k, id), d); put("ghost:" + name, t + d, 0, 0);
        } else if (NODES[name]) { put("op:" + name, t, INIT.get(NODES[name]), d); if (GHOSTED.has(name)) put("gh:" + name, t, 0, 0); }
        else if (TEXTS.has(name)) { const r = TEXTS.get(name); put("tx:" + name, t, r.text, 0); put("cl:" + name, t, r.cls, 0); }
        else if (COUNTERS.has(name)) put("n:" + name, t, COUNTERS.get(name).init, d);
        else if (SWAPS.some((s) => s.key === name)) put(name, t, SWAPS.find((s) => s.key === name).init, 0);
        else if (GLOWS.has(name)) put("glow:" + name, t, GLOWS.get(name).init, d);
        else if (MOVES.has(name)) put("mv:" + name, t, [0, 0], d);
        else if (GHOSTED.has(name)) put("gh:" + name, t, 0, 0);
        else fail("restart: " + name + " is not an element, a row, a text, a counter, a swap, a glow, a move or a ghost");
      });
    }

    // ---------- readers for renderExtra and panel(t) ----------
    const op = (id, t) => val("op:" + id, t, NODES[id] ? INIT.get(NODES[id]) : 0);
    const shown = (id, t) => op(id, t) > 0.5;
    const rowShown = (k, id, t) => val("row:" + k + "." + id, t, rowInit(k, id)) > 0.5;
    const rowsShown = (k, t) => LISTS[k].spec.rows.reduce((a, rw) => a + val("row:" + k + "." + rw.id, t, rw.init || 0), 0);
    const textAt = (id, t) => val("tx:" + id, t, TEXTS.has(id) ? TEXTS.get(id).text : "");
    // the rows of a world list that are shown at t, as panel lines (indent, tone from cls, note in muted)
    function treeLines(k, t, fmt) {
      const out = [];
      LISTS[k].spec.rows.forEach((rw) => {
        if (val("row:" + k + "." + rw.id, t, rw.init || 0) <= 0.5) return;
        const gh = !!val("ghost:" + k + "." + rw.id, t, 0);
        if (fmt) { out.push(fmt(rw, gh)); return; }
        const c = rw.cls || "";
        const tone = /bad/.test(c) ? "bad" : /ok/.test(c) ? "ok" : /new/.test(c) ? "new" : rw.mut ? "mut" : "";
        const name = tone ? "<" + tone + ">" + rw.text + "</" + tone + ">" : rw.text;
        const note = gh && rw.ghostNote ? rw.ghostNote : rw.note;
        out.push("  ".repeat(rw.d || 0) + name + (note ? "<mut> (" + note + ")</mut>" : ""));
      });
      return out;
    }

    // ---------- render one instant ----------
    function render(t) {
      const cv = val("cam", t, VIEW);
      const s = VIEW[2] / cv[2];
      camG.setAttribute("transform", `scale(${s}) translate(${-cv[0]},${-cv[1]})`);
      for (const n of ALL) {
        let o = val("op:" + n.id, t, INIT.get(n));
        if (TR["dim:" + n.id]) o *= 1 - DIM * clamp01(val("dim:" + n.id, t, 0));
        OPV.set(n.id, o);
        n.style.opacity = o.toFixed(3);
        n.style.visibility = o < 0.005 ? "hidden" : "visible";
        const hl = HL.get(n);
        if (hl) hl.style.opacity = val("hl:" + n.id, t, 0).toFixed(3);
      }
      for (const n of TOKENS) {
        const p = posAt(n.id, t, [0, 0]); const sc = val("sc:" + n.id, t, 0.4);
        n.setAttribute("transform", `translate(${p[0].toFixed(1)},${p[1].toFixed(1)}) scale(${sc.toFixed(3)})`);
      }
      for (const [id, m] of MOVES) {
        const p = val("mv:" + id, t, [0, 0]);
        m.n.setAttribute("transform", `translate(${p[0].toFixed(1)},${p[1].toFixed(1)})` + (m.base ? " " + m.base : ""));
      }
      for (const [id, n] of GHOSTED) n.classList.toggle("ghosted", val("gh:" + id, t, 0) > 0.5);
      for (const [id, g] of GLOWS) {
        const v = clamp01(val("glow:" + id, t, g.init));
        if (g.own) g.n.style.opacity = (g.max * v).toFixed(3);
        else g.n.style.filter = v > 0.01 ? `drop-shadow(0 0 ${(16 * v).toFixed(1)}px color-mix(in srgb, ${g.color} ${Math.round(90 * v)}%, transparent))` : "";
      }
      for (const [id, speed] of FLOWS) NODES[id].style.strokeDashoffset = (-t * speed).toFixed(1);
      for (const [k, L] of Object.entries(LISTS)) {
        const sp = L.spec; let acc = 0;
        sp.rows.forEach((rw) => {
          const p = val("row:" + k + "." + rw.id, t, rw.init || 0);
          const n = L.nodes[rw.id];
          const y = sp.y0 + acc * sp.lh; acc += p;
          n.setAttribute("transform", `translate(${sp.x + (rw.d || 0) * (sp.indent || 26) * (sp.scale || 1)},${y.toFixed(1)})` + (sp.scale ? ` scale(${sp.scale})` : ""));
          n.style.opacity = clamp01(p * 1.4 - 0.4).toFixed(3);
          n.style.visibility = p < 0.02 ? "hidden" : "visible";
          const gh = !!val("ghost:" + k + "." + rw.id, t, 0);
          n.classList.toggle("ghost", gh);
          const nt = n.querySelector(".note"); if (nt && rw.ghostNote) nt.textContent = gh ? rw.ghostNote : rw.note;
        });
        // an element shown only while the list is empty, for example "(empty)"
        if (sp.empty) $(sp.empty).style.opacity = (clamp01(1 - acc) * (OPV.has(sp.empty) ? OPV.get(sp.empty) : 1)).toFixed(3);
      }
      for (const sw of SWAPS) { const v = val(sw.key, t, sw.init); for (const [name, n] of sw.map) n.style.display = v === name ? "" : "none"; }
      for (const [id, r] of TEXTS) {
        // rewritten every frame, so the raster never depends on the previous seek
        if (TR["tx:" + id]) r.n.textContent = val("tx:" + id, t, r.text);
        if (TR["cl:" + id]) r.n.setAttribute("class", val("cl:" + id, t, r.cls));
      }
      for (const [id, c] of COUNTERS) { const v = val("n:" + id, t, c.init); c.n.textContent = c.fmt(c.dec ? v.toFixed(c.dec) : Math.round(v)); }
      for (const [k, p] of PAINTS) p.n.style.setProperty(p.prop, val("pt:" + k, t, p.init));
      if (cfg.renderExtra) cfg.renderExtra(t, R);
    }

    // ---------- captions and beats ----------
    function beatIndex(t) { let i = 0; BEATS.forEach((bt, j) => { if (t >= bt.start - 0.001) i = j; }); return i; }
    function caption(t) {
      const L = TIMING.captions || [];
      for (let i = L.length - 1; i >= 0; i--) {
        if (t >= L[i].start) return (i === L.length - 1 || t <= L[i].end + 0.6 || (L[i + 1] && t < L[i + 1].start && L[i + 1].start - L[i].end < 0.5)) ? L[i].text : "";
      }
      return "";
    }
    const modeOf = (t) => MODES[val("mode", t, MODE0)];

    // ---------- the video stage ----------
    function buildStage() {
      if ($("stage")) return;
      const st = document.createElement("div");
      st.id = "stage"; st.setAttribute("aria-hidden", "true");
      st.innerHTML = '<div class="top"><span class="pill" id="v-pill"></span><span class="chap" id="v-chap"></span><span class="basis" id="v-basis"></span></div>' +
        '<div class="worldslot" id="worldslot"></div><div class="cap"><span id="v-cap"></span></div>';
      document.body.appendChild(st);
    }
    function renderStage(t) {
      const i = beatIndex(t);
      $("v-chap").textContent = BEATS[i].chapter;
      $("v-basis").textContent = STEPS[i].vbasis || "";
      const m = modeOf(t); const pill = $("v-pill");
      pill.textContent = m.label; pill.style.color = m.color;
      $("v-cap").textContent = caption(t);
    }

    // ---------- the state panel ----------
    const endT = (i) => Math.max(BEATS[i].start, BEATS[i].end - 0.05);
    const keyOf = (b) => b.key || b.title;
    function blocksAt(i) {
      if (cfg.panel) return cfg.panel(endT(i), R, i) || [];
      let acc = [];
      for (let j = 0; j <= i; j++) {
        // each step's blocks replace the previous step's blocks with the same key; the rest carries forward
        (STEPS[j].state || []).forEach((b) => {
          const at = acc.findIndex((x) => keyOf(x) === keyOf(b));
          if (b.remove) { if (at >= 0) acc.splice(at, 1); } else if (at >= 0) acc[at] = b; else acc.push(b);
        });
      }
      return acc;
    }
    const mark = (on, html) => (on ? '<span class="chg">' + html + "</span>" : html);
    function blockHtml(b, pb) {
      const kind = b.kind || "tree";
      const head = b.title ? "<h3" + (b.color ? ' style="color:' + b.color + '"' : "") + ">" + md(b.title) + "</h3>" : "";
      let body;
      if (kind === "tree" || kind === "list") {
        const lines = b.lines || b.items || [];
        const prev = pb ? new Set(pb.lines || pb.items || []) : null;
        if (!lines.length) body = '<pre class="tree"><span class="t-mut">' + esc(b.empty || "(empty)") + "</span></pre>";
        else if (kind === "tree") body = '<pre class="tree">' + lines.map((l) => mark(prev && !prev.has(l), md(l))).join("\n") + "</pre>";
        else body = '<ul class="plist">' + lines.map((l) => "<li" + (prev && !prev.has(l) ? ' class="chg"' : "") + ">" + md(l) + "</li>").join("") + "</ul>";
      } else if (kind === "table") {
        const cols = b.columns || [], rows = b.rows || [], kc = b.rowKey || 0;
        const prow = pb ? new Map((pb.rows || []).map((r) => [String(r[kc]), r])) : null;
        const tr = rows.map((r) => {
          const pr = prow && prow.get(String(r[kc])); const fresh = prow && !pr;
          return "<tr" + (fresh ? ' class="chg"' : "") + ">" + r.map((c, j) => "<td" + (pr && String(pr[j]) !== String(c) ? ' class="chg"' : "") + ">" + md(c) + "</td>").join("") + "</tr>";
        });
        body = '<div class="tablewrap"><table class="ptable"><thead><tr>' + cols.map((c) => "<th>" + md(c) + "</th>").join("") + "</tr></thead><tbody>" +
          (tr.length ? tr.join("") : '<tr><td class="t-mut" colspan="' + Math.max(1, cols.length) + '">' + esc(b.empty || "(no rows)") + "</td></tr>") + "</tbody></table></div>";
      } else if (kind === "kv") {
        const items = Array.isArray(b.items) ? b.items : Object.entries(b.items || {});
        const pm = pb ? new Map(Array.isArray(pb.items) ? pb.items : Object.entries(pb.items || {})) : null;
        body = items.length ? '<dl class="pkv">' + items.map(([k, v]) => "<dt>" + md(k) + "</dt><dd" + (pm && (!pm.has(k) || String(pm.get(k)) !== String(v)) ? ' class="chg"' : "") + ">" + md(v) + "</dd>").join("") + "</dl>"
          : '<pre class="tree"><span class="t-mut">' + esc(b.empty || "(empty)") + "</span></pre>";
      } else if (kind === "verdict") {
        body = '<div class="verdict' + (b.tone ? " tone-" + b.tone : "") + (pb && pb.text !== b.text ? " chg" : "") + '">' + md(b.text) + "</div>";
      } else fail("state block kind " + kind + " (use tree, list, table, kv or verdict)");
      return '<div class="blk">' + head + body + (b.note ? '<p class="note">' + md(b.note) + "</p>" : "") + "</div>";
    }

    // ---------- the page: stepper, voice, captions ----------
    let current = 0, anim = null, playing = false, clockStart = 0, useClock = false, loop = null, audio = null;
    function fillPanel(i) {
      const st = STEPS[i];
      $("s-title").textContent = st.title; $("s-path").textContent = st.path || ""; $("s-text").textContent = st.text || ""; $("s-basis").textContent = st.basis || "";
      const m = modeOf(endT(i)); const pill = $("s-mode"); pill.textContent = m.label; pill.style.color = m.color;
      const cur = blocksAt(i), prev = i > 0 ? blocksAt(i - 1) : null;
      const pmap = new Map((prev || []).map((b) => [keyOf(b), b]));
      $("s-state").innerHTML = cur.map((b) => blockHtml(b, prev ? pmap.get(keyOf(b)) || { kind: b.kind } : null)).join("") +
        (cur.length && cfg.panelNote !== false ? '<p class="note">Highlighted lines changed in this step.</p>' : "");
      Array.from($("dots").children).forEach((bt, j) => { if (j === i) bt.setAttribute("aria-current", "step"); else bt.removeAttribute("aria-current"); });
      $("prev").disabled = i === 0; $("next").disabled = i === STEPS.length - 1;
    }
    function goto(i, animate) {
      i = Math.max(0, Math.min(STEPS.length - 1, i));
      if (anim) cancelAnimationFrame(anim), anim = null;
      current = i; fillPanel(i); $("capline").textContent = "";
      const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!animate || reduce) { render(endT(i)); return; }
      const t0 = BEATS[i].start, t1 = endT(i), span = Math.min(cfg.stepAnim || 3.2, t1 - t0), s0 = performance.now(), k = (t1 - t0) / span;
      const step = (now) => { const t = Math.min(t1, t0 + ((now - s0) / 1000) * k); render(t); anim = t < t1 ? requestAnimationFrame(step) : null; };
      anim = requestAnimationFrame(step);
    }
    function tick() {
      if (!playing) return;
      const t = useClock ? (performance.now() - clockStart) / 1000 : audio.currentTime;
      render(t);
      const i = beatIndex(t); if (i !== current) { current = i; fillPanel(i); }
      $("capline").textContent = caption(t);
      if (t >= TIMING.total - 0.05 || (!useClock && audio.ended)) { stopPlay(); goto(STEPS.length - 1, false); return; }
      loop = requestAnimationFrame(tick);
    }
    function startPlay() {
      if (anim) cancelAnimationFrame(anim), anim = null;
      playing = true; $("play").textContent = "Pause";
      audio.currentTime = 0; current = 0; fillPanel(0);
      const p = audio.play();
      const go = () => { loop = requestAnimationFrame(tick); };
      // if the audio cannot play, the clock drives the replay without voice
      if (p && p.then) p.then(() => { useClock = false; go(); }, () => { useClock = true; clockStart = performance.now(); go(); });
      else { useClock = false; go(); }
    }
    function stopPlay() {
      if (!playing) return;
      playing = false; $("play").textContent = "Play with voice";
      try { audio.pause(); } catch (e) { /* ignore */ }
      if (loop) cancelAnimationFrame(loop), loop = null;
      $("capline").textContent = "";
    }
    function buildPage() {
      const host = $("replay") || fail('the page needs <div id="replay"></div> where the stepper goes');
      host.innerHTML =
        '<div class="mapbox"><div class="mapscroll" id="mapslot"></div><div class="capline" id="capline" aria-live="off"></div></div>' +
        '<div class="controls"><button id="play" type="button" class="primary">Play with voice</button>' +
        '<button id="prev" type="button" aria-label="Previous step">← Back</button><button id="next" type="button" aria-label="Next step">Next →</button>' +
        '<div class="dots" id="dots" role="group" aria-label="Steps"></div></div>' +
        '<div class="replaygrid"><article class="stepcard" aria-live="polite"><span class="mode" id="s-mode"></span><h3 id="s-title"></h3>' +
        '<div class="path" id="s-path"></div><p id="s-text"></p><div class="basis" id="s-basis"></div></article>' +
        '<div class="state" id="s-state" aria-label="State after this step"></div></div>';
      $("mapslot").appendChild(world);
      audio = $("voice");
      if (!audio) { audio = document.createElement("audio"); audio.id = "voice"; audio.src = "narration.mp3"; audio.preload = "auto"; document.body.appendChild(audio); }
      STEPS.forEach((st, i) => {
        const bt = document.createElement("button");
        bt.type = "button"; bt.textContent = String(i + 1);
        bt.setAttribute("aria-label", "Step " + (i + 1) + ": " + st.title);
        bt.addEventListener("click", () => { stopPlay(); goto(i, false); });
        $("dots").appendChild(bt);
      });
      $("prev").addEventListener("click", () => { stopPlay(); goto(current - 1, false); });
      $("next").addEventListener("click", () => { stopPlay(); goto(current + 1, true); });
      document.addEventListener("keydown", (ev) => {
        if (ev.target && (ev.target.tagName === "TEXTAREA" || ev.target.tagName === "INPUT")) return;
        if (ev.key === "ArrowRight") { stopPlay(); goto(current + 1, true); }
        if (ev.key === "ArrowLeft") { stopPlay(); goto(current - 1, false); }
      });
      $("play").addEventListener("click", () => { if (playing) { stopPlay(); goto(current, false); } else startPlay(); });
      goto(0, false);
      if (cfg.drill) wireDrill(cfg.drill);
    }
    // the drill: <textarea data-q="Q1 short name"> boxes, a #copy button, a #copystatus line, a hidden #fallback textarea
    function wireDrill(key) {
      const boxes = Array.from(document.querySelectorAll("textarea[data-q]"));
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(key) || "{}") || {}; } catch (e) { saved = {}; }
      boxes.forEach((n) => {
        if (saved[n.id]) n.value = saved[n.id];
        n.addEventListener("input", () => { saved[n.id] = n.value; try { localStorage.setItem(key, JSON.stringify(saved)); } catch (e) { /* draft not kept */ } });
      });
      const copy = $("copy"); if (!copy) return;
      copy.addEventListener("click", () => {
        const txt = boxes.map((n) => n.dataset.q + ":\n" + (n.value.trim() || "(no answer)")).join("\n\n");
        const status = $("copystatus"), fb = $("fallback");
        const fallback = () => { fb.hidden = false; fb.value = txt; fb.focus(); fb.select(); status.textContent = "Copy is blocked here. The text is selected below: copy it yourself."; };
        try { navigator.clipboard.writeText(txt).then(() => { status.textContent = "Copied. Paste it in the chat."; }, fallback); } catch (e) { fallback(); }
      });
    }

    // ---------- start: the capture contract, or the page ----------
    function start() {
      sortAll();
      window.__duration = TIMING.total;
      window.__beats = BEATS.map((bt) => ({ id: bt.id, start: bt.start, end: bt.end }));
      window.__seek = function (t) { render(t); if (CAPTURE) renderStage(t); return true; };
      window.__ready = document.fonts ? document.fonts.ready.then(() => true) : Promise.resolve(true);
      if (CAPTURE) {
        buildStage();
        $("worldslot").appendChild(world);
        world.setAttribute("width", String(VIEW[2])); world.setAttribute("height", String(VIEW[3]));
        window.__seek(0);
      } else buildPage();
      return R;
    }

    const R = {
      // timing
      cue, bstart, bend, beats: BEATS, timing: TIMING, VIEW, capture: CAPTURE, rooms: ROOMS,
      // ops
      put, state, ramp, mode, show, hide, pulse, fly, born, trip, cam, camTo, room, at, row, ghost, text, cls, paint, count, move,
      glow, flow, dim, undim, focus, unfocus, becomes, restart,
      // readers and helpers
      val, op, shown, rowShown, rowsShown, textAt, treeLines, el, md, esc,
      add: (parentId, tag, attrs, txt) => node(parentId, "add").appendChild(el(tag, attrs, txt)),
      render, start,
    };
    return R;
  }

  window.Replay = { create, version: 1 };
})();
