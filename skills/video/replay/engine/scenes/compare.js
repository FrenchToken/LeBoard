/* compare: one drawing function, one shared base, one changed numeric parameter. */
(function (S) {
  S.compare = function (cfg) {
    if (typeof cfg.draw !== "function") throw new Error("compare: supply draw(group, values, side)");
    const { key, value } = cfg.change;
    if (!Number.isFinite(cfg.base[key]) || !Number.isFinite(value)) throw new Error("compare: change one numeric parameter");
    const s = S.scene("compare", cfg);
    S.node(s.group, "path", { d: "M960 145 V780", stroke: "var(--line)", "stroke-width": 1.5 });
    const views = [0, 1].map(i => {
      const g = S.node(s.group, "g", { transform: `translate(${120 + i * 960},150)` });
      S.label(g, 0, 0, cfg.labels[i], 40, "ti");
      return cfg.draw(g, { ...cfg.base }, i);
    });
    if (views.some(v => typeof v !== "function")) throw new Error("compare: draw must return update(values)");
    s.render = (t, R) => {
      const p = S.clamp(s.progress(t, R), 0, 1);
      views[0]({ ...cfg.base });
      views[1]({ ...cfg.base, [key]: S.lerp(cfg.base[key], value, p) });
    };
    return s;
  };
})(window.ReplayScenes);
