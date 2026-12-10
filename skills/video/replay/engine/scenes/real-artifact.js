/* real-artifact: literal JSON/rows or a bundled screenshot. Focus marks, never rewrites, evidence. */
(function (S) {
  S["real-artifact"] = function (cfg) {
    if (cfg.draw) return S.drawScene("real-artifact", cfg);
    const s = S.scene("real-artifact", cfg), x = 200, y = 130, w = 1520;
    S.node(s.group, "path", { d: `M${x} ${y} H${x + w - 55} L${x + w} ${y + 55} V780 H${x}Z M${x + w - 55} ${y} V${y + 55} H${x + w}`,
      fill: "var(--surface)", stroke: "var(--line)", "stroke-width": 2 });
    S.label(s.group, x + 45, y + 70, cfg.title, 32, "ti");
    const focus = S.node(s.group, "rect", { fill: "var(--hi-bg)", stroke: "var(--accent)", "stroke-width": 2, rx: 4 });
    let regions;
    if (cfg.image) {
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(cfg.image)) throw new Error("real-artifact: bundle a PNG/JPEG/WebP data URL");
      S.node(s.group, "image", { x: x + 45, y: y + 105, width: w - 90, height: 475, href: cfg.image, preserveAspectRatio: "xMidYMid meet" });
      s.group.appendChild(focus); focus.setAttribute("fill", "none");
      regions = cfg.regions;
      if (!regions?.length) throw new Error("real-artifact: screenshot needs focus regions in world units");
    } else {
      const lines = cfg.lines || (cfg.rows && cfg.rows.map(row => row.join("    ")));
      if (!lines?.length || lines.length > 11) throw new Error("real-artifact: provide a readable excerpt of 1–11 lines");
      lines.forEach((line, i) => S.label(s.group, x + 55, y + 135 + i * 43, line, cfg.fontSize || 30, "mo"));
      regions = (cfg.focus || [0]).map(i => {
        if (!Number.isInteger(i) || i < 0 || i >= lines.length) throw new Error("real-artifact: focus line outside excerpt");
        return [x + 40, y + 101 + i * 43, w - 80, 43];
      });
    }
    s.render = (t, R) => {
      const i = Math.round(S.clamp(s.progress(t, R), 0, regions.length - 1));
      const [x, y, width, height] = regions[i];
      S.attrs(focus, { x, y, width, height });
    };
    return s;
  };
})(window.ReplayScenes);
