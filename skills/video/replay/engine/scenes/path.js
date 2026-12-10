/* path: one identified object travels; visited machines remain on the growing board. */
(function (S) {
  S.path = function (cfg) {
    if (cfg.draw) return S.drawScene("path", cfg);
    if (!cfg.stops || cfg.stops.length < 2) throw new Error("path: need at least two stops");
    const s = S.scene("path", cfg), stops = cfg.stops;
    const points = stops.map((v, i) => v.at || [280 + i * 1360 / (stops.length - 1), 390]);
    const wires = points.slice(1).map((p, i) => S.node(s.group, "path", {
      d: `M${points[i][0]} ${points[i][1]} Q${(points[i][0] + p[0]) / 2} ${p[1] - 24} ${p[0]} ${p[1]}`,
      fill: "none", stroke: "var(--line)", "stroke-width": 3, "stroke-dasharray": "7 9"
    }));
    const machines = stops.map((v, i) => {
      const g = S.node(s.group, "g");
      S.machine(g, v.kind, ...points[i]);
      S.label(g, points[i][0], points[i][1] + 150, v.label, 38).setAttribute("text-anchor", "middle");
      S.label(g, points[i][0], points[i][1] + 198, v.detail || "", 28, "mu").setAttribute("text-anchor", "middle");
      return g;
    });
    const token = S.node(s.group, "g");
    S.node(token, "path", { d: "M-27 -18 H27 V18 H-27Z M-27 -18 L0 3 L27 -18",
      fill: "var(--accent)", stroke: "var(--surface)", "stroke-width": 2 });
    S.label(token, 0, -40, cfg.object, 30, "f-accent").setAttribute("text-anchor", "middle");
    s.render = (t, R) => {
      const p = S.clamp(s.progress(t, R), 0, stops.length - 1), i = Math.floor(p), f = p - i;
      const next = points[Math.min(i + 1, points.length - 1)];
      machines.forEach((g, j) => g.style.opacity = j <= Math.ceil(p) ? 1 : 0);
      wires.forEach((g, j) => g.style.opacity = j < Math.ceil(p) ? 1 : 0);
      token.setAttribute("transform", `translate(${S.lerp(points[i][0], next[0], f)},${S.lerp(points[i][1], next[1], f) - 120 - 40 * Math.sin(Math.PI * f)})`);
    };
    return s;
  };
})(window.ReplayScenes);
