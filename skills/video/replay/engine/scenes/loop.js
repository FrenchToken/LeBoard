/* loop: the same actors, in the same places, receive one turn at a time. */
(function (S) {
  S.loop = function (cfg) {
    if (cfg.draw) return S.drawScene("loop", cfg);
    if (!cfg.actors || cfg.actors.length < 2) throw new Error("loop: need at least two actors");
    const s = S.scene("loop", cfg), cx = 960, cy = 430, radius = 280;
    S.node(s.group, "circle", { cx, cy, r: radius, fill: "none", stroke: "var(--line)", "stroke-width": 3 });
    const faces = cfg.actors.map((actor, i) => {
      const a = i * 2 * Math.PI / cfg.actors.length - Math.PI / 2;
      const x = cx + radius * Math.cos(a), y = cy + radius * Math.sin(a);
      const g = S.node(s.group, "g", { transform: `translate(${x},${y})` });
      const face = S.node(g, "circle", { r: 58, fill: "var(--surface)", stroke: "var(--ink)", "stroke-width": 2 });
      [-17, 17].forEach(ex => S.node(g, "circle", { cx: ex, cy: -8, r: 5, fill: "var(--ink)" }));
      S.node(g, "path", { d: "M-17 16 Q0 31 17 16", fill: "none", stroke: "var(--ink)", "stroke-width": 2 });
      S.label(g, 85, -6, actor.label, 36, "ti");
      S.label(g, 85, 36, actor.detail || "", 28, "mu");
      return face;
    });
    const token = S.node(s.group, "circle", { r: 14, fill: "var(--accent)" });
    const turn = S.label(s.group, cx, cy, "", 36, "ti"); turn.setAttribute("text-anchor", "middle");
    S.label(s.group, cx, cy + 50, cfg.object, 28, "mu").setAttribute("text-anchor", "middle");
    s.render = (t, R) => {
      const p = Math.max(0, s.progress(t, R)), a = p * 2 * Math.PI / faces.length - Math.PI / 2;
      S.attrs(token, { cx: cx + radius * Math.cos(a), cy: cy + radius * Math.sin(a) });
      faces.forEach((face, i) => face.setAttribute("stroke", i === Math.round(p) % faces.length ? "var(--accent)" : "var(--ink)"));
      turn.textContent = `Cycle ${Math.floor(p / faces.length) + 1}`;
    };
    return s;
  };
})(window.ReplayScenes);
