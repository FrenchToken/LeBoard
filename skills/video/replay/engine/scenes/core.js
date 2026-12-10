/* Small SVG scene helpers. Load before a scene module; no external assets or libraries. */
(function () {
  "use strict";
  const S = window.ReplayScenes = {};
  S.node = function (parent, tag, attrs = {}, text) {
    const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    S.attrs(n, attrs);
    if (text != null) n.textContent = text;
    parent.appendChild(n);
    return n;
  };
  S.attrs = (n, attrs) => Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v));
  S.label = (parent, x, y, text, size = 32, cls = "") =>
    S.node(parent, "text", { x, y, "font-size": size, class: cls }, text);
  S.clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  S.lerp = (a, b, p) => a + (b - a) * p;
  S.sample = (values, p) => {
    p = S.clamp(p, 0, values.length - 1);
    const i = Math.floor(p);
    return S.lerp(values[i], values[Math.min(i + 1, values.length - 1)], p - i);
  };
  S.scene = function (type, cfg) {
    if (!cfg.id || document.getElementById(cfg.id)) throw new Error(type + ": supply a unique id");
    const parent = cfg.parent || document.querySelector("#world #cam");
    if (!parent) throw new Error(type + ": missing #world #cam");
    // class "a" makes the group an engine element: show, hide, dim, focus and glow control it by its id.
    // It starts visible ("on"); pass on: false to keep it hidden until show(id).
    const group = S.node(parent, "g", { id: cfg.id, "data-scene": type, class: cfg.on === false ? "a" : "a on" });
    const key = cfg.id + ":progress";
    return { group, key, progress: (t, R) => R.val(key, t, 0),
      to: (R, t, value, seconds = 1.2) => R.ramp(key, t, value, seconds) };
  };
  // A scene owns time; a native drawing owns geometry. The returned painter must
  // derive every visible state from its arguments, including when seeking backwards:
  // paint(progress, t, R), where t is the global time and R the engine (R.val reads other tracks).
  S.drawScene = function (type, cfg) {
    const s = S.scene(type, cfg);
    const paint = cfg.draw(s.group, S);
    if (typeof paint !== "function") throw new Error(type + ": draw must return paint(progress, t, R)");
    s.render = (t, R) => paint(s.progress(t, R), t, R);
    return s;
  };
  // Native silhouettes, deliberately slightly uneven for a growing whiteboard path.
  S.machine = function (parent, kind, x, y) {
    const g = S.node(parent, "g", { transform: `translate(${x},${y})`,
      fill: "var(--surface)", stroke: "var(--ink)", "stroke-width": 2.5, "stroke-linejoin": "round" });
    if (kind === "store") {
      S.node(g, "path", { d: "M-95 -65 V65 C-95 97 95 97 95 65 V-65" });
      S.node(g, "ellipse", { cx: 0, cy: -65, rx: 95, ry: 26 });
      S.node(g, "path", { d: "M-95 10 C-95 42 95 42 95 10", fill: "none" });
    } else if (kind === "pod") {
      S.node(g, "path", { d: "M-112 -70 Q0 -76 112 -70 Q140 0 112 70 Q0 76 -112 70 Q-140 0 -112 -70Z" });
      S.node(g, "circle", { cx: 0, cy: 0, r: 34, fill: "var(--surface-2)" });
    } else if (kind === "file") {
      S.node(g, "path", { d: "M-72 -90 L40 -88 L72 -55 L70 90 L-73 88Z M40 -88 V-55 H72" });
      S.node(g, "path", { d: "M-45 -25 H43 M-45 0 H43 M-45 25 H24", fill: "none" });
    } else {
      S.node(g, "path", { d: "M-120 -78 L119 -80 L122 63 L-122 65Z" });
      S.node(g, "path", { d: kind === "laptop" ? "M-122 65 L-148 88 L150 86 L122 63" : "M-97 -48 H94 M-97 -25 H94 M-97 36 H-52" });
    }
    return g;
  };
})();
