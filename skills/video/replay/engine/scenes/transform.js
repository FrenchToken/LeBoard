/* transform: apply successive 2x2 matrices to ONE vector and its grid; formula follows motion. */
(function (S) {
  S.transform = function (cfg) {
    if (cfg.draw) return S.drawScene("transform", cfg);
    const s = S.scene("transform", cfg), origin = [700, 570], unit = cfg.unit || 95;
    const matrices = cfg.matrices;
    if (!matrices.length || matrices.some(m => m.length !== 4 || m.some(v => !Number.isFinite(v))))
      throw new Error("transform: matrices are [a,b,c,d], row major");
    const point = ([x, y]) => [origin[0] + x * unit, origin[1] - y * unit];
    const line = (a, b, attrs = {}) => S.node(s.group, "line", {
      x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: "var(--line)", "stroke-width": 1.5, ...attrs
    });
    const grid = [];
    for (let i = -2; i <= 2; i++) {
      grid.push({ n: line(point([i, -2]), point([i, 2])), a: [i, -2], b: [i, 2] });
      grid.push({ n: line(point([-2, i]), point([2, i])), a: [-2, i], b: [2, i] });
    }
    line([150, origin[1]], [1240, origin[1]], { stroke: "var(--muted)" });
    line([origin[0], 800], [origin[0], 80], { stroke: "var(--muted)" });
    S.label(s.group, 1245, origin[1] + 35, "x", 28);
    S.label(s.group, origin[0] + 20, 95, "y", 28);
    S.label(s.group, origin[0] + unit, origin[1] + 35, "1", 26, "mu");
    const v = cfg.vector, ghost = point(v);
    line(origin, ghost, { stroke: "var(--muted)", "stroke-dasharray": "8 8" });
    const arrow = S.node(s.group, "path", { fill: "none", stroke: "var(--accent)", "stroke-width": 4 });
    const tip = S.node(s.group, "path", { fill: "var(--accent)" });
    const value = S.label(s.group, 1310, 350, "", 42, "f-accent");
    const formula = S.label(s.group, 1310, 430, "", 32);
    S.label(s.group, 1310, 250, cfg.label || "One vector", 38, "ti");
    S.label(s.group, 1310, 520, `Start (${v.join(", ")})`, 28, "mu");
    s.render = (t, R) => {
      const p = S.clamp(s.progress(t, R), 0, matrices.length - 1);
      const m = [0, 1, 2, 3].map(k => S.sample(matrices.map(v => v[k]), p));
      const apply = ([x, y]) => [m[0] * x + m[1] * y, m[2] * x + m[3] * y];
      grid.forEach(({ n, a, b }) => {
        const [x1, y1] = point(apply(a)), [x2, y2] = point(apply(b));
        S.attrs(n, { x1, y1, x2, y2 });
      });
      const out = apply(v), end = point(out), a = Math.atan2(end[1] - origin[1], end[0] - origin[0]);
      arrow.setAttribute("d", `M${origin} L${end}`);
      const wing = d => [end[0] - 22 * Math.cos(a + d), end[1] - 22 * Math.sin(a + d)];
      tip.setAttribute("d", `M${end} L${wing(.45)} L${wing(-.45)}Z`);
      value.textContent = `(${out.map(n => Number(n.toFixed(2))).join(", ")})`;
      formula.textContent = cfg.formulas?.[Math.round(p)] || "";
      formula.style.opacity = Math.abs(p - Math.round(p)) < .001 ? 1 : 0;
    };
    return s;
  };
})(window.ReplayScenes);
