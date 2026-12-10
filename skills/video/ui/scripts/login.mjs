#!/usr/bin/env node
// Sign in once by hand, then let recordings reuse the session.
//
// Usage: node login.mjs NAME URL [--until REGEX]
//
// Opens a visible browser on URL. A person signs in (SSO, MFA). When the page URL
// matches --until, or when the person presses Enter in the terminal, the browser
// session (cookies and local storage) is saved to
// ~/.cache/regie-video/auth/NAME.json (or $PR_VIDEO_CACHE/auth/NAME.json) with mode 600. A scenario with
// "auth": "NAME" then starts its recording already signed in. No password is
// typed by a script or written to a file. VIDEO_PROXY (your proxy URL)
// sends the browser through a proxy.

import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const [name, url, ...rest] = process.argv.slice(2);
if (!name || !url || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
  console.error("usage: node login.mjs NAME URL [--until REGEX]   (NAME: lowercase letters, digits, hyphens)");
  process.exit(64);
}
const untilIdx = rest.indexOf("--until");
const until = untilIdx >= 0 ? new RegExp(rest[untilIdx + 1]) : null;

const dir = path.join(process.env.PR_VIDEO_CACHE || path.join(os.homedir(), ".cache", "regie-video"), "auth");
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
fs.chmodSync(dir, 0o700);
const file = path.join(dir, `${name}.json`);

const proxy = process.env.VIDEO_PROXY ? { server: process.env.VIDEO_PROXY } : undefined;
const browser = await chromium.launch({ headless: false, proxy });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
await page.goto(url);

console.log(`Sign in in the browser window. ${until ? `The session is saved when the URL matches ${until}, or ` : "Then "}press Enter here.`);
await new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin });
  rl.once("line", () => { rl.close(); resolve(); });
  if (until) {
    const check = () => { if (until.test(page.url())) { rl.close(); resolve(); } };
    page.on("framenavigated", check);
    check();
  }
});

// let the signed-in app store its own session (cookies set by redirects, local storage written after load)
await page.waitForTimeout(3000);
const state = await context.storageState();
fs.writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
fs.chmodSync(file, 0o600);
await browser.close();
console.log(`saved ${state.cookies.length} cookies for ${new URL(page.url()).host} to ${file} (mode 600). Use "auth": "${name}" in scenario.json. Delete the file to sign out.`);
