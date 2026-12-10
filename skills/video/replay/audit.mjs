// Audit the page like a reader: desktop light and dark, phone dark.
// Fails on page errors or horizontal scroll. Writes screenshots for you to look at.
// Usage: node audit.mjs <index.html> <outdir>
const { chromium } = await import(new URL("../../../node_modules/playwright-core/index.mjs", import.meta.url));
import { mkdirSync } from "node:fs";
const [, , html, outDir] = process.argv;
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch();
let failed = false;
for (const [name, w, h, scheme] of [["desk-light", 1366, 900, "light"], ["desk-dark", 1366, 900, "dark"], ["phone-dark", 400, 860, "dark"]]) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, colorScheme: scheme });
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e)));
  // video.mp4 and poster.jpg do not exist until replay-video runs.
  page.on("console", (m) => { if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errs.push(m.text()); });
  page.on("requestfailed", (r) => { if (!/(video\.mp4|poster\.jpg)$/.test(new URL(r.url()).pathname)) errs.push("failed: " + r.url()); });
  await page.goto("file://" + html, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  // up to 4 steps forward; a short replay (2-3 steps) disables Next earlier
  for (let i = 0; i < 4 && (await page.$("#next:not([disabled])")); i++) await page.click("#next");
  await page.waitForTimeout(1500);
  const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  await page.screenshot({ path: `${outDir}/${name}.png`, fullPage: true });
  const ok = sw <= iw && errs.length === 0;
  failed ||= !ok;
  console.log(`${name}: scrollWidth ${sw}/${iw}`, errs.length ? errs : "no errors", ok ? "ok" : "FAIL");
  await page.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
