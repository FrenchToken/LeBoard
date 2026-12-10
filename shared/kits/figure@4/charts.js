// Chart helpers (Board page kit, figure@4 look). They draw into an SVG <g> inside a Fig figure and
// take a progress p in [0, 1], so a figure's draw(s, f) can grow them with f.ramp(s.t, a, b).
// figure@4: soft fills, never outlined bars. accent = the one thing in focus (focus: true), role-a / role-b = two
// kinds of data as two soft fills, bad = past a limit. Axes are hairlines. Labels sit on the marks, in ink, never in
// a legend table. Same API as figure@1 to figure@3.
//
//   Fig.charts.bar(f.el("g-bars"), [{ label: "Kata", value: 0.6, unit: "GiB", focus: true }, ...],
//                  { x: 0, y: 0, width: 520, height: 200, p: f.ramp(s.t, 0, 1.5) });
//   Fig.charts.strip(g, [{ label: "pod A", value: 5.59 }, ...], { width, min, max, unit, p });
//   Fig.charts.gauge(g, { value: 11.2, max: 11.15, unit: "GiB", label: "node memory" }, { r: 70, p });
//   Fig.charts.radar(g, [{ axis: "Harness", value: 2 }, ...], { r: 110, max: 4, p });
//   Fig.charts.timeline(g, [{ lane: "Claim", from: 0, to: 600, label: "wait 600 s" }, ...],
//                       { width, max: 600, unit: "s", p });
(function () {
  if (!window.Fig) return;
  const NS = "http://www.w3.org/2000/svg";
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const num = (v) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString("en-US") : String(Math.round(v * 100) / 100));
  const color = (d) => (d.focus ? "var(--accent)" : d.role === "b" ? "var(--role-b-tint)" : "var(--role-a-tint)");
  const onFill = (d) => (d.focus ? "var(--paper)" : "var(--ink)"); // text drawn on a mark
  const paint = (g, svg) => { if (g && g.__last !== svg) { g.__last = svg; g.innerHTML = svg; } };
  const clamp = (p) => (p === undefined ? 1 : Math.max(0, Math.min(1, p)));

  /** Horizontal bars, one row each, value written at the bar's end. */
  function bar(g, data, o = {}) {
    const p = clamp(o.p), w = o.width || 520, row = o.row || 34, labelW = o.labelWidth || 130;
    const max = o.max || Math.max(...data.map((d) => d.value), 1e-9);
    let out = "";
    data.forEach((d, i) => {
      const y = (o.y || 0) + i * row, len = ((w - labelW - 70) * d.value * p) / max;
      out += `<text x="${(o.x || 0) + labelW - 10}" y="${y + row / 2 + 5}" text-anchor="end" font-size="15">${esc(d.label)}</text>`;
      out += `<rect x="${(o.x || 0) + labelW}" y="${y + 6}" width="${Math.max(len, 0)}" height="${row - 12}" rx="4" fill="${color(d)}"/>`;
      out += `<text x="${(o.x || 0) + labelW + len + 8}" y="${y + row / 2 + 5}" font-size="15" opacity="${p}">${num(d.value)}${d.unit ? " " + esc(d.unit) : ""}</text>`;
    });
    paint(g, out);
  }

  /** Dots on one axis: each value a dot, its label above it. */
  function strip(g, data, o = {}) {
    const p = clamp(o.p), w = o.width || 520, x0 = o.x || 20, y = (o.y || 0) + 60;
    const min = o.min ?? Math.min(...data.map((d) => d.value)), max = o.max ?? Math.max(...data.map((d) => d.value));
    const at = (v) => x0 + ((v - min) / Math.max(max - min, 1e-9)) * (w - 40);
    let out = `<line x1="${x0}" x2="${x0 + w - 40}" y1="${y}" y2="${y}" stroke="var(--line)" stroke-width="1"/>`;
    out += `<text x="${x0}" y="${y + 26}" font-size="14" fill="var(--muted)">${num(min)}${o.unit ? " " + esc(o.unit) : ""}</text>`;
    out += `<text x="${x0 + w - 40}" y="${y + 26}" font-size="14" text-anchor="end" fill="var(--muted)">${num(max)}${o.unit ? " " + esc(o.unit) : ""}</text>`;
    data.forEach((d, i) => {
      const x = at(min + (d.value - min) * p);
      out += `<circle cx="${x}" cy="${y}" r="7" fill="${d.focus ? "var(--accent)" : d.role === "b" ? "var(--role-b)" : "var(--role-a)"}"/>`;
      out += `<text x="${x}" y="${y - 16 - (i % 2) * 18}" font-size="14" text-anchor="middle">${esc(d.label)}</text>`;
    });
    paint(g, out);
  }

  /** A half-ring that fills to value/max; past max it turns to the "bad" colour. */
  function gauge(g, d, o = {}) {
    const p = clamp(o.p), r = o.r || 70, cx = (o.x || 0) + r + 10, cy = (o.y || 0) + r + 10;
    const frac = Math.min((d.value * p) / d.max, 1.0001), over = d.value * p > d.max;
    const pt = (f) => [cx - r * Math.cos(Math.PI * f), cy - r * Math.sin(Math.PI * f)];
    const [ex, ey] = pt(frac), [sx, sy] = pt(0), [fx, fy] = pt(1);
    let out = `<path d="M${sx} ${sy} A${r} ${r} 0 0 1 ${fx} ${fy}" fill="none" stroke="var(--soft-strong)" stroke-width="10" stroke-linecap="round"/>`;
    if (frac > 0.001) out += `<path d="M${sx} ${sy} A${r} ${r} 0 0 1 ${ex} ${ey}" fill="none" stroke="${over ? "var(--bad)" : d.focus ? "var(--accent)" : "var(--role-a)"}" stroke-width="10" stroke-linecap="round"/>`;
    // Value and label sit under the ring's ends, so a long value never crosses the arc.
    out += `<text x="${cx}" y="${cy + 30}" text-anchor="middle" font-size="20" font-weight="600">${num(d.value * p)} / ${num(d.max)}${d.unit ? " " + esc(d.unit) : ""}</text>`;
    if (d.label) out += `<text x="${cx}" y="${cy + 52}" text-anchor="middle" font-size="14" fill="var(--muted)">${esc(d.label)}</text>`;
    paint(g, out);
  }

  /** One point per axis, area filled under the line (FIFA card style). An axis without a value has no point. */
  function radar(g, data, o = {}) {
    const p = clamp(o.p), r = o.r || 110, max = o.max || 4, cx = (o.x || 0) + r + 70, cy = (o.y || 0) + r + 30, n = data.length;
    const pos = (i, v) => { const a = -Math.PI / 2 + (2 * Math.PI * i) / n; return [cx + Math.cos(a) * r * v, cy + Math.sin(a) * r * v]; };
    let out = "";
    for (let k = 1; k <= max; k++) out += `<polygon points="${data.map((_, i) => pos(i, k / max).join(",")).join(" ")}" fill="none" stroke="var(--line)" stroke-width="1"/>`;
    data.forEach((d, i) => {
      const [x, y] = pos(i, 1.18);
      out += `<text x="${x}" y="${y}" font-size="14" text-anchor="middle" dominant-baseline="middle">${esc(d.axis)}</text>`;
    });
    const known = data.map((d, i) => ({ d, i })).filter(({ d }) => typeof d.value === "number");
    if (known.length > 2) out += `<polygon points="${known.map(({ d, i }) => pos(i, (d.value * p) / max).join(",")).join(" ")}" fill="var(--accent-tint)" stroke="var(--accent)" stroke-width="1.5"/>`;
    known.forEach(({ d, i }) => { const [x, y] = pos(i, (d.value * p) / max); out += `<circle cx="${x}" cy="${y}" r="4.5" fill="${d.estimated ? "var(--paper)" : "var(--accent)"}" stroke="var(--accent)" stroke-width="1.5"/>`; });
    paint(g, out);
  }

  /** Lanes on one shared time axis; a span grows from its start as p goes 0 → 1. */
  function timeline(g, spans, o = {}) {
    const p = clamp(o.p), w = o.width || 560, labelW = o.labelWidth || 110, row = o.row || 40;
    const lanes = [...new Set(spans.map((s) => s.lane))], max = o.max || Math.max(...spans.map((s) => s.to));
    const x = (v) => (o.x || 0) + labelW + ((w - labelW - 20) * v) / max;
    let out = "";
    lanes.forEach((lane, i) => { out += `<text x="${(o.x || 0) + labelW - 10}" y="${(o.y || 0) + i * row + row / 2 + 5}" text-anchor="end" font-size="15">${esc(lane)}</text>`; });
    const axisY = (o.y || 0) + lanes.length * row + 6;
    out += `<line x1="${x(0)}" x2="${x(max)}" y1="${axisY}" y2="${axisY}" stroke="var(--line)" stroke-width="1"/>`;
    out += `<text x="${x(0)}" y="${axisY + 20}" font-size="14" fill="var(--muted)">0</text><text x="${x(max)}" y="${axisY + 20}" font-size="14" text-anchor="end" fill="var(--muted)">${num(max)}${o.unit ? " " + esc(o.unit) : ""}</text>`;
    spans.forEach((s) => {
      const i = lanes.indexOf(s.lane), y = (o.y || 0) + i * row + 8, end = s.from + (s.to - s.from) * p;
      out += `<rect x="${x(s.from)}" y="${y}" width="${Math.max(x(end) - x(s.from), 0)}" height="${row - 16}" rx="5" fill="${color(s)}"/>`;
      if (s.label && p > 0.6) out += `<text x="${x(s.from) + 8}" y="${y + row / 2 - 3}" font-size="14" fill="${onFill(s)}">${esc(s.label)}</text>`;
    });
    paint(g, out);
  }

  window.Fig.charts = { bar, strip, gauge, radar, timeline, NS };
})();
