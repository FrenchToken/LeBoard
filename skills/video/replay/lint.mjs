// Readability lint: seek the capture stage to one moment per beat and measure the text.
// Fails (exit 1) when text the viewer can see is smaller than MIN px on screen; warns when it is
// smaller than WARN px, when a frame shows more than MAX_ITEMS text items (too dense), or when a
// text item crosses the frame edge (partly cut).
// Sizes follow HyperFrames' habit of large video type (labels never small), adapted.
// Usage: node lint.mjs <out/index.html> <timing.json> [MIN=14] [WARN=18] [MAX_ITEMS=45]
const { chromium } = await import(new URL("../../../node_modules/playwright-core/index.mjs", import.meta.url));
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { rhythmWarnings } from "./rhythm.mjs";
const [, , html, timingPath, minA, warnA, maxA] = process.argv;
const MIN = Number(minA || 14), WARN = Number(warnA || 18), MAX_ITEMS = Number(maxA || 45);
const W = Number(process.env.VIDEO_W || 1920), H = Number(process.env.VIDEO_H || 1080);
const timing = JSON.parse(readFileSync(timingPath, "utf8")), beats = timing.beats;
let narration = {};
try { narration = JSON.parse(readFileSync(join(dirname(timingPath), "narration.json"), "utf8")); }
catch (e) { if (e.code !== "ENOENT") throw e; }
for (const warning of rhythmWarnings(timing, narration)) console.log("warn rhythm " + warning);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1, colorScheme: process.env.VIDEO_SCHEME || "dark" });
const errors = [];
page.on("pageerror", e => errors.push(String(e)));
await page.goto("file://" + html + "?capture=1", { waitUntil: "networkidle" });
await page.evaluate(() => window.__ready);
await page.evaluate(() => document.fonts.ready);
let fail = false;
for (const b of beats) {
  const t = b.start + 0.6 * (b.end - b.start);
  await page.evaluate((x) => window.__seek(x), t);
  const r = await page.evaluate(() => {
    const out = [];
    const visible = (el) => {
      let o = 1;
      for (let n = el; n && n.nodeType === 1; n = n.parentNode) {
        const cs = getComputedStyle(n);
        if (cs.display === "none" || cs.visibility === "hidden") return 0;
        o *= Number(cs.opacity);
        const op = n.getAttribute && n.getAttribute("opacity");
        if (op !== null && op !== undefined && op !== "") o *= Number(op);
      }
      return o;
    };
    const items = [];
    for (const el of document.querySelectorAll("#stage text, #stage tspan, #stage *")) {
      if (el.tagName === "tspan") continue;
      const own = Array.from(el.childNodes).filter((c) => c.nodeType === 3 && c.textContent.trim()).map((c) => c.textContent.trim()).join(" ");
      const isSvgText = el.tagName === "text";
      const txt = isSvgText ? el.textContent.trim() : own;
      if (!txt) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) continue;
      // The frame edge: an inner SVG clips its own text (the world); HTML text ends at the viewport.
      const edge = isSvgText && el.ownerSVGElement ? el.ownerSVGElement.getBoundingClientRect() : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      if (box.right <= edge.left || box.bottom <= edge.top || box.left >= edge.right || box.top >= edge.bottom) continue;
      if (visible(el) < 0.3) continue;
      const cut = box.left < edge.left - 0.5 || box.top < edge.top - 0.5 || box.right > edge.right + 0.5 || box.bottom > edge.bottom + 0.5;
      let px = parseFloat(getComputedStyle(el).fontSize);
      if (isSvgText && el.ownerSVGElement) { const m = el.getScreenCTM(); if (m) px *= Math.hypot(m.a, m.b); }
      items.push({ txt: txt.slice(0, 40), px: Math.round(px * 10) / 10, cut });
    }
    return items;
  });
  const small = r.filter((x) => x.px < MIN), warn = r.filter((x) => x.px >= MIN && x.px < WARN), cut = r.filter((x) => x.cut);
  const status = small.length ? "FAIL" : warn.length || cut.length || r.length > MAX_ITEMS ? "warn" : "ok";
  if (small.length) fail = true;
  console.log(`${status.padEnd(4)} ${b.id.padEnd(14)} t=${t.toFixed(1)}s  items=${r.length}${r.length > MAX_ITEMS ? " (dense)" : ""}  <${MIN}px=${small.length}  <${WARN}px=${warn.length}${cut.length ? `  cut=${cut.length}` : ""}`);
  for (const x of small.slice(0, 6)) console.log(`       too small ${x.px}px: ${x.txt}`);
  for (const x of cut.slice(0, 6)) console.log(`       cut at the frame edge: ${x.txt}`);
  const source = (narration.beats || []).find(x => x.id === b.id) || {};
  const reveal = b.reveal ?? source.reveal ?? ((b.kind ?? source.kind ?? "reveal") === "reveal");
  if (reveal && Number.isFinite(b.speech_end) && b.end - b.speech_end >= 1) {
    // A declared pause is insufficient if the drawing keeps changing during it.
    const held = [];
    for (const time of [b.end - 1, b.end - .5, b.end - .03]) {
      await page.evaluate(x => window.__seek(x), time);
      // generated ids (clip paths, masks) change on every render: compare the drawing without them
      held.push(await page.evaluate(() => document.querySelector("#world")?.outerHTML
        .replace(/\s(?:id|clip-path|mask|filter)="[^"]*"/g, "").replace(/url\(#[^)]*\)/g, "url()")));
    }
    if (held[0] && held.some(x => x !== held[0])) console.log(`warn rhythm ${b.id}: reveal picture changes during its hold`);
  }
}
if (errors.length) { fail = true; errors.forEach(e => console.error("FAIL page " + e)); }
await browser.close();
process.exit(fail ? 1 : 0);
