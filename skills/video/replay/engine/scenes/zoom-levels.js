/* zoom-levels: continuous camera movement through actual containment, with a fixed level strip. */
(function (S) {
  S["zoom-levels"] = function (cfg) {
    if (!cfg.levels?.length) throw new Error("zoom-levels: need named levels");
    // Each native level is drawn in the same local coordinates. Its child is
    // embedded inside the actual object; the camera follows that containment.
    if (cfg.levels.every(level => typeof level.draw === "function")) {
      const s = S.scene("zoom-levels", cfg), content = S.node(s.group, "g");
      const views = [], drawings = [], strip = [];
      let x = 0, y = 0, scale = 1;
      cfg.levels.forEach((level, i) => {
        views.push([x, y, 1600 * scale, 600 * scale]);
        const g = S.node(content, "g", { transform: `translate(${x},${y}) scale(${scale})` });
        level.draw(g); drawings.push(g);
        const label = S.label(s.group, 100 + i * 344, 62, level.label, 29);
        label.setAttribute("text-anchor", i === cfg.levels.length - 1 ? "end" : "start");
        strip.push(label);
        if (i < cfg.levels.length - 1) {
          if (!level.within || level.within.length !== 3) throw new Error("zoom-levels: draw needs child [x,y,scale]");
          x += level.within[0] * scale; y += level.within[1] * scale; scale *= level.within[2];
        }
      });
      // The camera changes scale logarithmically, so intermediate frames zoom
      // continuously instead of rushing through the deepest level.
      s.render = (t, R) => {
        const p = S.clamp(s.progress(t, R), 0, views.length - 1), i = Math.floor(p), f = p - i;
        const a = views[i], b = views[Math.min(i + 1, views.length - 1)];
        const width = Math.exp(S.lerp(Math.log(a[2]), Math.log(b[2]), f));
        const cx = S.lerp(a[0] + a[2] / 2, b[0] + b[2] / 2, f);
        const cy = S.lerp(a[1] + a[3] / 2, b[1] + b[3] / 2, f);
        const z = 1680 / width;
        content.setAttribute("transform", `translate(960,464) scale(${z}) translate(${-cx},${-cy})`);
        drawings.forEach((g, j) => {
          const visible = Math.abs(p - j) < .42;
          g.querySelectorAll("text").forEach(n => {
            const px = Number(n.getAttribute("font-size") || 0) * views[j][2] / 1600 * z;
            // Keep readable child labels: a guest VM should already contain a
            // recognizable process tree before the camera enters that tree.
            n.style.opacity = visible || (j > p && px >= 20) ? 1 : 0;
          });
          // Ancestor geometry is outside the viewport after a zoom, but its
          // label must never become giant text across the child's drawing.
          g.style.opacity = j < Math.floor(p) ? 0 : 1;
        });
        strip.forEach((n,j) => {
          n.setAttribute("class", j === Math.round(p) ? "f-accent ti" : "mu");
          n.style.textDecoration = j === Math.round(p) ? "underline" : "none";
        });
      };
      return s;
    }
    const s = S.scene("zoom-levels", cfg), content = S.node(s.group, "g");
    const boxes = [], labels = [], strip = [];
    let x = 0, y = 0, w = 1600, h = 600;
    cfg.levels.forEach((level, i) => {
      boxes.push([x, y, w, h]);
      S.node(content, "rect", { x, y, width: w, height: h, rx: w * .012,
        fill: i % 2 ? "var(--surface-2)" : "var(--surface)", stroke: "var(--muted)",
        "stroke-width": 1.5, "vector-effect": "non-scaling-stroke" });
      const g = S.node(content, "g");
      S.label(g, x + w * .04, y + h * .16, level.label, w * .029, "ti");
      S.label(g, x + w * .04, y + h * .25, level.detail || "", w * .019, "mu");
      labels.push(g);
      const tx = 110 + i * 1690 / Math.max(1, cfg.levels.length - 1);
      const txt = S.label(s.group, tx, 64, level.label, 28);
      txt.setAttribute("text-anchor", i === 0 ? "start" : i === cfg.levels.length - 1 ? "end" : "middle");
      strip.push(txt);
      x += w * .27; y += h * .35; w *= .54; h *= .54;
    });
    s.render = (t, R) => {
      const p = S.clamp(s.progress(t, R), 0, boxes.length - 1);
      const b = [0, 1, 2, 3].map(k => S.sample(boxes.map(v => v[k]), p));
      const scale = 1600 / b[2];
      content.setAttribute("transform", `translate(160,150) scale(${scale}) translate(${-b[0]},${-b[1]})`);
      labels.forEach((n, i) => n.style.opacity = i === Math.round(p) ? 1 : 0);
      strip.forEach((n, i) => {
        n.setAttribute("class", i === Math.round(p) ? "f-accent ti" : "mu");
        n.style.textDecoration = i === Math.round(p) ? "underline" : "none";
      });
    };
    return s;
  };
})(window.ReplayScenes);
