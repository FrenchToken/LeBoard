/* amount: zero-based, shared linear scale. Bar length, slab thickness, or count of equal units. */
(function (S) {
  S.amount = function (cfg) {
    if (cfg.draw) return S.drawScene("amount", cfg);
    const s = S.scene("amount", cfg);
    const drawings = cfg.devices.map((d, i) => {
      if (!Number.isFinite(d.max) || !(d.max > 0) || !d.values.length || d.values.some(v => !Number.isFinite(v) || v < 0 || v > d.max))
        throw new Error("amount: values must fit a positive capacity");
      if (!["bar", "slab", "pile"].includes(d.kind)) throw new Error("amount: unknown device");
      // Placement box: x = left edge, y = baseline, w = width, h = height above the baseline (defaults as before).
      const x = d.x ?? (110 + i * 600), y = d.y ?? 610, width = d.w ?? 470, height = d.h ?? 350;
      if (![x, y, width, height].every(Number.isFinite) || !(width > 0) || !(height > 0))
        throw new Error("amount: x, y, w, h must be finite, with w and h positive");
      const g = S.node(s.group, "g", { transform: `translate(${x},0)` });
      S.label(g, 0, y - height - 110, d.label, 38, "ti");
      const value = S.label(g, 0, y - height - 35, "", 44);
      S.node(g, "path", { d: `M0 ${y} H${width}`, stroke: "var(--line)", "stroke-width": 2 });
      S.label(g, 0, y + 60, "0", 26, "mu");
      S.label(g, 0, y + 120, `Capacity ${d.max} ${d.unit}`, 28, "mu");
      let fill, units;
      if (d.kind === "bar") {
        const thick = Math.min(125, height);
        S.node(g, "rect", { x: 0, y: y - thick, width, height: thick, fill: "var(--surface-2)" });
        fill = S.node(g, "rect", { x: 0, y: y - thick, height: thick, fill: "var(--accent)" });
      } else if (d.kind === "slab") {
        S.node(g, "rect", { x: 0, y: y - height, width, height, fill: "none", stroke: "var(--line)", "stroke-dasharray": "6 8" });
        fill = S.node(g, "rect", { x: 0, width, fill: "var(--accent)" });
      } else {
        const unit = d.unitValue ?? 1, count = Math.ceil(d.max / unit);
        if (!(unit > 0)) throw new Error("amount: unitValue must be positive");
        if (count > 100) throw new Error("amount: use unitValue to keep at most 100 pile units");
        const columns = Math.min(10, Math.max(5, Math.ceil(count / 10)));
        const dx = width / columns, dy = Math.min(36, height / Math.ceil(count / columns));
        units = Array.from({ length: count }, (_, j) => S.node(g, "ellipse", {
          cx: dx * (j % columns + .5), cy: y - dy * (.5 + Math.floor(j / columns)), rx: dx * .42, ry: dy * .42,
          fill: "var(--accent)", stroke: "var(--surface)", "stroke-width": 2
        }));
        S.label(g, 0, y + 170, `One disc = ${unit} ${d.unit}`, 26, "mu");
      }
      return { d, value, fill, units, width, height, y };
    });
    s.render = (t, R) => drawings.forEach(({ d, value, fill, units, width, height, y }) => {
      const n = S.sample(d.values, s.progress(t, R)), ratio = n / d.max;
      value.textContent = `${Number(n.toFixed(2))} ${d.unit}`;
      if (d.kind === "bar") fill.setAttribute("width", ratio * width);
      else if (d.kind === "slab") S.attrs(fill, { y: y - ratio * height, height: ratio * height });
      else units.forEach((u, j) => u.style.opacity = S.clamp(n / (d.unitValue ?? 1) - j, 0, 1));
    });
    return s;
  };
})(window.ReplayScenes);
