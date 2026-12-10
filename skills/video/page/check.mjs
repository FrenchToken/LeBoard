#!/usr/bin/env node
// Check a written explainer page (output `page` of the video skill).
//
// Usage: node check.mjs WORK
//
// Loads WORK/page/out/index.html at 1280 x 900 and 390 x 844, light and dark. Fails on a console
// error, a horizontal scroll, text under 14 px (HTML and SVG, as rendered), article paragraphs
// under 17 px, and a timeline figure whose end looks like its start. Writes one screenshot per
// figure at its end state to WORK/page/shots/, and the content-check sets: WORK/page/check/full
// (page.txt + the desktop light shots) and WORK/page/check/cut (the same without the section
// marked data-decisive and its figures).

import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const work = process.argv[2];
if (!work) { console.error("usage: node check.mjs WORK"); process.exit(64); }
const page = path.resolve(work, "page/out/index.html");
if (!fs.existsSync(page)) { console.error(`missing ${page}: run video page-build WORK first`); process.exit(66); }
const shots = path.resolve(work, "page/shots");
fs.rmSync(shots, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });

const runs = [
  { name: "desktop-light", viewport: { width: 1280, height: 900 }, scheme: "light" },
  { name: "desktop-dark", viewport: { width: 1280, height: 900 }, scheme: "dark" },
  { name: "phone-light", viewport: { width: 390, height: 844 }, scheme: "light" },
  { name: "phone-dark", viewport: { width: 390, height: 844 }, scheme: "dark" },
];
const fails = [];
const warns = [];
const browser = await chromium.launch();

// smallest rendered text: HTML font size, SVG font size times the SVG's scale on screen
const MEASURE = () => {
  const out = [];
  const hidden = (el) => {
    // text inside a closed <details> (except its summary) is not on screen
    const det = el.closest("details");
    if (det && !det.open && !el.closest("summary")) return true;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) < 0.05) return true;
    }
    return false;
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const s = t.textContent.trim();
    if (!s) continue;
    const el = t.parentElement;
    if (!el || seen.has(el) || el.closest("script,style,noscript,title")) continue;
    seen.add(el);
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || hidden(el)) continue;
    let px = parseFloat(getComputedStyle(el).fontSize);
    if (el instanceof SVGElement) {
      const m = el.getScreenCTM();
      if (m) px *= Math.hypot(m.a, m.b);
    }
    out.push({ px: Math.round(px * 10) / 10, text: s.slice(0, 40), tag: el.tagName.toLowerCase(), para: !!el.closest("article p, article li") && !(el instanceof SVGElement) });
  }
  return out;
};

for (const run of runs) {
  const ctx = await browser.newContext({ viewport: run.viewport, colorScheme: run.scheme, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e.message || e)));
  p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await p.goto("file://" + page);
  await p.evaluate(() => document.fonts && document.fonts.ready);
  await p.waitForTimeout(300);
  for (const e of errors) fails.push(`${run.name}: console error: ${e}`);

  const sw = await p.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  if (sw[0] > sw[1] + 1) fails.push(`${run.name}: horizontal scroll (${sw[0]} px wide in a ${sw[1]} px window)`);

  const figs = await p.evaluate(() => (window.__figs || []).map((f) => ({ id: f.id, duration: f.duration, predict: !!f.predict, answer: f.predict ? f.predict.answer : null })));
  if (!figs.length) fails.push(`${run.name}: no figure registered with Fig.create`);
  for (const f of figs) {
    const loc = p.locator(`#${f.id}`);
    await loc.scrollIntoViewIfNeeded();
    if (f.duration) {
      await p.evaluate((id) => window.__figs.find((x) => x.id === id).seek(0), f.id);
      const a = await loc.locator("svg").screenshot();
      if (f.predict) await p.evaluate(([id, i]) => window.__figs.find((x) => x.id === id).answer(i), [f.id, f.answer]);
      await p.evaluate((id) => { const x = window.__figs.find((y) => y.id === id); x.seek(x.duration); }, f.id);
      const b = await loc.locator("svg").screenshot();
      if (a.equals(b)) fails.push(`${run.name}: figure ${f.id} looks the same at its start and its end`);
    } else if (f.predict) {
      await p.evaluate(([id, i]) => window.__figs.find((x) => x.id === id).answer(i), [f.id, f.answer]);
    }
    await loc.screenshot({ path: path.join(shots, `${run.name}-${f.id}.png`) });
  }

  const sizes = await p.evaluate(MEASURE);
  const tiny = sizes.filter((x) => x.px < 14);
  for (const x of tiny.slice(0, 8)) fails.push(`${run.name}: text under 14 px (${x.px} px, <${x.tag}>): "${x.text}"`);
  if (tiny.length > 8) fails.push(`${run.name}: ${tiny.length - 8} more text items under 14 px`);
  const small = sizes.filter((x) => x.para && x.px < 17);
  for (const x of small.slice(0, 4)) fails.push(`${run.name}: article text under 17 px (${x.px} px): "${x.text}"`);
  const min = sizes.reduce((m, x) => Math.min(m, x.px), 99);
  console.log(`${run.name}: ${figs.length} figures, ${sizes.length} text items, smallest ${min} px`);

  if (run.name === "desktop-light") {
    // content-check sets: what a reader sees, as text and figure images
    const full = path.resolve(work, "page/check/full");
    const cut = path.resolve(work, "page/check/cut");
    for (const d of [full, cut]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
    const text = await p.evaluate(() => document.querySelector("article")?.innerText || document.body.innerText);
    fs.writeFileSync(path.join(full, "page.txt"), text);
    const decisive = await p.evaluate(() => {
      const s = document.querySelector("[data-decisive]");
      if (!s) return null;
      const figIds = Array.from(s.querySelectorAll(".fig")).map((x) => x.id);
      const clone = (document.querySelector("article") || document.body).cloneNode(true);
      clone.querySelector("[data-decisive]")?.remove();
      const holder = document.createElement("div");
      holder.style.cssText = "position:absolute;left:-99999px;width:1200px";
      holder.appendChild(clone); document.body.appendChild(holder);
      const t = clone.innerText; holder.remove();
      return { figIds, text: t };
    });
    if (!decisive) warns.push("no section marked data-decisive: check/cut equals check/full");
    fs.writeFileSync(path.join(cut, "page.txt"), decisive ? decisive.text : text);
    let n = 0, m = 0;
    for (const f of figs) {
      const src = path.join(shots, `${run.name}-${f.id}.png`);
      fs.copyFileSync(src, path.join(full, `fig-${String(++n).padStart(2, "0")}-${f.id}.png`));
      if (!decisive || !decisive.figIds.includes(f.id)) fs.copyFileSync(src, path.join(cut, `fig-${String(++m).padStart(2, "0")}-${f.id}.png`));
    }
  }
  await ctx.close();
}
await browser.close();

for (const w of warns) console.log(`warn: ${w}`);
if (fails.length) {
  for (const f of fails) console.log(`FAIL ${f}`);
  console.log(`page-check: ${fails.length} failures. Screenshots: ${shots}`);
  process.exit(1);
}
console.log(`page-check: ok. Look at every screenshot in ${shots}; content-check sets in ${path.resolve(work, "page/check")}`);
