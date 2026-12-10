#!/usr/bin/env node
// Record the same UI scenario on the PR base and on the PR head.
//
// Usage:
//   node record.mjs --scenario scenario.json --out DIR \
//     --base-url http://localhost:5173 --head-url http://localhost:5174 \
//     [--base-sha SHA --head-sha SHA] [--side base|head|both] [--headed]
//
// Writes DIR/before.webm, DIR/after.webm and DIR/result.json. Each recording
// carries an on-screen label (Before/After + commit), captions from "caption"
// steps, a cursor that moves to each clicked element, and a "Simulated data"
// banner whenever the scenario mocks a network route.
// Product videos: --side head with a scenario "label": "" records one run with no
// Before/After label. Each step in result.json carries "t" (seconds since the recording
// started) and, for click/fill/hover, "box" (the element's box in page pixels), so a
// composition page can zoom on the element the voice names.
// "auth": "NAME" starts signed in with the session saved by login.mjs NAME URL;
// VIDEO_PROXY sends the browser through a proxy.
// Exit 2 when an "expect" step fails on the head run, or passes on the base
// run while the scenario says it must fail there (expect_base: "fail").

import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function args() {
  const out = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, "");
    out[key] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
  }
  return out;
}

const OVERLAY = ({ label, mocked, cursor }) => {
  const mount = () => {
    if (document.getElementById("__demo_label")) return;
    const style = document.createElement("style");
    style.textContent = `
      #__demo_label{position:fixed;left:16px;top:16px;z-index:2147483647;font:600 15px/1.2 -apple-system,Helvetica,Arial,sans-serif;
        color:#fff;background:rgba(18,20,24,.88);padding:7px 12px;border-radius:8px;pointer-events:none}
      #__demo_mock{position:fixed;right:16px;top:16px;z-index:2147483647;font:600 14px/1.2 -apple-system,Helvetica,Arial,sans-serif;
        color:#121418;background:#f2c94c;padding:7px 12px;border-radius:8px;pointer-events:none}
      #__demo_caption{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483647;max-width:80%;
        font:500 22px/1.3 -apple-system,Helvetica,Arial,sans-serif;color:#fff;background:rgba(18,20,24,.88);padding:10px 18px;
        border-radius:10px;pointer-events:none;opacity:0;transition:opacity .25s}
      #__demo_cursor{position:fixed;left:-40px;top:-40px;width:22px;height:22px;border-radius:50%;z-index:2147483647;
        background:rgba(242,201,76,.9);box-shadow:0 0 0 6px rgba(242,201,76,.25);pointer-events:none;
        transition:left .45s ease,top .45s ease,transform .15s}`;
    document.documentElement.appendChild(style);
    const el = (id, text) => { const d = document.createElement("div"); d.id = id; if (text) d.textContent = text; document.documentElement.appendChild(d); return d; };
    if (label) el("__demo_label", label);
    if (mocked) el("__demo_mock", "Simulated data");
    el("__demo_caption");
    if (cursor) el("__demo_cursor");
    window.__demoCaption = (text) => { const c = document.getElementById("__demo_caption"); c.textContent = text || ""; c.style.opacity = text ? 1 : 0; };
    window.__demoCursor = (x, y, press) => { const c = document.getElementById("__demo_cursor"); if (!c) return; c.style.left = `${x - 11}px`; c.style.top = `${y - 11}px`; c.style.transform = press ? "scale(.7)" : "scale(1)"; };
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
};

function locator(page, target) {
  if (typeof target === "string") return page.locator(target).first();
  // Visible matches only: a hidden duplicate earlier in the page must not win.
  if (target.role) return page.getByRole(target.role, { name: target.name, exact: target.exact ?? false }).filter({ visible: true }).first();
  if (target.text) return page.getByText(target.text, { exact: target.exact ?? false }).filter({ visible: true }).first();
  if (target.testid) return page.getByTestId(target.testid).first();
  throw new Error(`unsupported target ${JSON.stringify(target)}`);
}

async function moveTo(page, loc) {
  await loc.scrollIntoViewIfNeeded().catch(() => {}); // measure the box after the scroll, not before
  const box = await loc.boundingBox();
  if (!box) return null;
  await page.evaluate(([x, y]) => window.__demoCursor?.(x, y, false), [box.x + box.width / 2, box.y + box.height / 2]);
  await page.waitForTimeout(550);
  await page.evaluate(([x, y]) => window.__demoCursor?.(x, y, true), [box.x + box.width / 2, box.y + box.height / 2]);
  return box;
}

async function runSteps(page, baseUrl, steps, log, failureCaption, clock) {
  for (const [index, step] of steps.entries()) {
    const entry = { index, step, ok: true };
    if (clock) entry.t = Math.round((Date.now() - clock) / 10) / 100;
    const keepBox = (b) => { if (b) entry.box = { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }; };
    try {
      if (step.goto !== undefined) await page.goto(new URL(step.goto, baseUrl).toString(), { waitUntil: "networkidle" });
      else if (step.caption !== undefined) { await page.evaluate((t) => window.__demoCaption?.(t), step.caption); await page.waitForTimeout(step.hold ?? 1600); }
      else if (step.click !== undefined) { const loc = locator(page, step.click); await loc.waitFor({ timeout: step.timeout ?? 8000 }); keepBox(await moveTo(page, loc)); await loc.click(); }
      else if (step.fill !== undefined) { const loc = locator(page, step.fill); keepBox(await moveTo(page, loc)); await loc.pressSequentially(step.text, { delay: step.delay ?? 45 }); }
      else if (step.press !== undefined) await page.keyboard.press(step.press);
      else if (step.hover !== undefined) { const loc = locator(page, step.hover); keepBox(await moveTo(page, loc)); await loc.hover(); }
      else if (step.scroll !== undefined) await page.mouse.wheel(0, step.scroll);
      else if (step.waitFor !== undefined) await locator(page, step.waitFor).waitFor({ timeout: step.timeout ?? 15000 });
      else if (step.wait !== undefined) await page.waitForTimeout(step.wait);
      else if (step.expect !== undefined) await locator(page, step.expect).waitFor({ state: "visible", timeout: step.timeout ?? 5000 });
      else throw new Error(`unknown step ${JSON.stringify(step)}`);
      await page.waitForTimeout(step.after ?? 350);
    } catch (error) {
      entry.ok = false;
      entry.error = String(error.message || error).split("\n")[0];
      log.push(entry);
      if (failureCaption) {
        await page.evaluate((t) => window.__demoCaption?.(t), failureCaption).catch(() => {});
        await page.waitForTimeout(1800);
      }
      if (step.expect !== undefined) continue; // a failed expectation is a result, not a crash
      return false;
    }
    log.push(entry);
  }
  return true;
}

async function record(side, opts, scenario, browser) {
  const isBase = side === "base";
  const baseUrl = isBase ? opts["base-url"] : opts["head-url"];
  const sha = (isBase ? opts["base-sha"] : opts["head-sha"]) || "";
  const label = scenario.label !== undefined ? scenario.label : `${isBase ? "Before" : "After"}${sha ? ` · ${side} ${sha.slice(0, 7)}` : ""}`;
  const viewport = scenario.viewport || { width: 1440, height: 900 };
  const mocked = (scenario.mocks || []).length > 0;
  const tmp = fs.mkdtempSync(path.join(opts.out, `.rec-${side}-`));

  let storageState = scenario.storage_state ? path.resolve(path.dirname(opts.scenario), scenario.storage_state) : undefined;
  if (scenario.auth) {
    // A session saved by `video login NAME URL` (a person signed in by hand; no password in any file).
    storageState = path.join(process.env.PR_VIDEO_CACHE || path.join(os.homedir(), ".cache", "regie-video"), "auth", `${scenario.auth}.json`);
    if (!fs.existsSync(storageState)) throw new Error(`no saved session "${scenario.auth}": ask the user to run: video login ${scenario.auth} URL`);
  }
  if (scenario.login?.length) {
    const ctx = await browser.newContext({ viewport, storageState });
    const page = await ctx.newPage();
    const ok = await runSteps(page, baseUrl, scenario.login, []);
    if (!ok) throw new Error(`login steps failed on ${side}`);
    storageState = path.join(tmp, "state.json");
    await ctx.storageState({ path: storageState });
    await ctx.close();
  }

  const context = await browser.newContext({ viewport, storageState, recordVideo: { dir: tmp, size: viewport } });
  await context.addInitScript(OVERLAY, { label, mocked, cursor: scenario.cursor !== false });
  if ((scenario.hide || []).length) {
    // privacy: parts of the screen the video must not show (an account email, other projects)
    await context.addInitScript((css) => {
      const add = () => { const s = document.createElement("style"); s.textContent = css; document.documentElement.appendChild(s); };
      if (document.documentElement) add(); else document.addEventListener("DOMContentLoaded", add);
    }, scenario.hide.map((sel) => `${sel} { visibility: hidden !important; }`).join("\n"));
  }
  for (const mock of scenario.mocks || []) {
    await context.route(mock.url, (route) => route.fulfill({ status: mock.status ?? 200, contentType: "application/json", body: JSON.stringify(mock.json ?? {}) }));
  }
  const page = await context.newPage();
  const clock = Date.now();
  const log = [];
  const failureCaption = scenario.failure_caption || "This step is not possible in this version";
  const completed = await runSteps(page, baseUrl, scenario.steps, log, failureCaption, clock);
  await page.waitForTimeout(1200);
  const video = page.video();
  if (scenario.auth) {
    // apps that rotate their session on each use: keep the refreshed cookies for the next run
    const state = await context.storageState();
    if (state.cookies.length) fs.writeFileSync(storageState, JSON.stringify(state), { mode: 0o600 });
  }
  await context.close();
  const target = path.join(opts.out, isBase ? "before.webm" : "after.webm");
  await video.saveAs(target);
  fs.rmSync(tmp, { recursive: true, force: true });
  const expects = log.filter((e) => e.step.expect !== undefined);
  return { side, sha, url: baseUrl, completed, expects_ok: expects.every((e) => e.ok), steps: log, video: path.basename(target), mocked };
}

const opts = args();
if (!opts.scenario || !opts.out) {
  console.error("usage: node record.mjs --scenario FILE --out DIR --base-url URL --head-url URL [--base-sha SHA --head-sha SHA] [--side both|base|head]\n       product video: node record.mjs --scenario FILE --out DIR --head-url URL --side head");
  process.exit(64);
}
fs.mkdirSync(opts.out, { recursive: true });
const scenario = JSON.parse(fs.readFileSync(opts.scenario, "utf8"));
const sides = opts.side && opts.side !== "both" ? [opts.side] : ["base", "head"];
const proxy = process.env.VIDEO_PROXY ? { server: process.env.VIDEO_PROXY } : undefined; // your proxy URL
const browser = await chromium.launch({ headless: !opts.headed, slowMo: scenario.slow_mo ?? 120, proxy });
const results = {};
try {
  for (const side of sides) results[side] = await record(side, opts, scenario, browser);
} finally {
  await browser.close();
}
const expectBase = scenario.expect_base || "any";
const headOk = !results.head || (results.head.completed && results.head.expects_ok);
const baseWorked = results.base ? results.base.completed && results.base.expects_ok : true;
const baseOk = !results.base || expectBase === "any" || (expectBase === "fail" ? !baseWorked : baseWorked);
const summary = { scenario: scenario.name, expect_base: expectBase, head_ok: headOk, base_ok: baseOk, results };
fs.writeFileSync(path.join(opts.out, "result.json"), JSON.stringify(summary, null, 2));
for (const side of sides) {
  const r = results[side];
  console.log(`${side}: completed=${r.completed} expects_ok=${r.expects_ok} -> ${path.join(opts.out, r.video)}`);
}
process.exit(headOk && baseOk ? 0 : 2);
