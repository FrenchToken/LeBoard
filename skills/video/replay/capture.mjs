// Deterministic capture: seek the page timeline with window.__seek(t), screenshot, pipe to ffmpeg.
// The page must define window.__ready (promise), window.__duration (s) and window.__seek(t),
// and switch to the full-screen stage when the URL has ?capture=1. __seek may return a promise
// (for example to wait for a recorded clip's frame); capture awaits it.
// VIDEO_W and VIDEO_H change the frame size (default 1920×1080; 1080×1920 for vertical).
// Usage: node capture.mjs frames <html> <outdir> <t1,t2,...> [light|dark]
//        node capture.mjs video  <html> <out.mp4> <audio.wav> [fps] [light|dark]
const { chromium } = await import(new URL("../../../node_modules/playwright-core/index.mjs", import.meta.url));
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
const [, , mode, html, out, arg4, arg5, arg6] = process.argv;
const scheme = (mode === "frames" ? arg5 : arg6) || process.env.VIDEO_SCHEME || "dark";
const browser = await chromium.launch();
const W = Number(process.env.VIDEO_W || 1920), H = Number(process.env.VIDEO_H || 1080);
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1, colorScheme: scheme });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
// video.mp4 and poster.jpg do not exist until the capture ends: their load errors are expected.
page.on("console", (m) => { if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text()); });
page.on("requestfailed", (r) => { if (!/(video\.mp4|poster\.jpg)$/.test(new URL(r.url()).pathname)) errors.push("failed: " + r.url()); });
await page.goto("file://" + html + "?capture=1", { waitUntil: "networkidle" });
// A page whose script failed has no __seek: show why, instead of failing on the first seek.
if (!(await page.evaluate(() => typeof window.__seek === "function"))) {
  console.error("the page did not start (no window.__seek). Page errors:\n" + (errors.join("\n") || "(none reported)"));
  await browser.close();
  process.exit(1);
}
await page.evaluate(() => window.__ready);
await page.evaluate(() => document.fonts.ready);
const duration = await page.evaluate(() => window.__duration);
if (mode === "frames") {
  mkdirSync(out, { recursive: true });
  const times = arg4.split(",").map(Number);
  for (const [i, t] of times.entries()) {
    await page.evaluate((x) => window.__seek(x), t);
    await page.screenshot({ path: `${out}/f${String(i).padStart(2, "0")}-${t.toFixed(2)}.png` });
  }
} else {
  const fps = Number(arg5 || 30);
  const n = Math.ceil(duration * fps);
  const ff = spawn("ffmpeg", ["-v", "error", "-y", "-f", "image2pipe", "-framerate", String(fps), "-c:v", "mjpeg", "-i", "-",
    "-i", arg4, "-c:v", "libx264", "-preset", "slow", "-crf", "21", "-pix_fmt", "yuv420p", "-r", String(fps),
    "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart", out], { stdio: ["pipe", "inherit", "inherit"] });
  for (let i = 0; i < n; i++) {
    await page.evaluate((x) => window.__seek(x), i / fps);
    const buf = await page.screenshot({ type: "jpeg", quality: 92 });
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once("drain", r));
    if (i % 300 === 0) console.log(`frame ${i}/${n}`);
  }
  ff.stdin.end();
  await new Promise((r) => ff.on("close", r));
}
console.log(errors.length ? "PAGE ERRORS:\n" + errors.join("\n") : "no page errors", "duration", duration);
await browser.close();
