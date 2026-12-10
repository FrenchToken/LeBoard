import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { createApi } from "../server/app";
import { startArtifactContent } from "../server/artifact-content";
import { BoardService } from "../server/service";
import { BoardStore } from "../server/store";
import type { QuestionDocument } from "../shared/attention";
import { ticketDocument } from "./ticket-question.mjs";

/*
 * `npm run card:capture -- --card <card.json> [--page <page.html>] [--page-id <id>] [--out <dir>] [--theme light|dark|both] [--size 1280x900] [--click-peek]`
 *
 * Lot 4 benchmark helper (for Skills editor + Tutor 8-case suite):
 * Boots an isolated, completely empty Board on a temporary folder (:memory: SQLite, random loopback port),
 * posts the card through the real /input-api/ask route (recording status, refusal code/error, and soft warnings),
 * opens the card in real Chromium in the requested theme(s), and saves PNG screenshot(s).
 * Prints a single JSON summary object to stdout.
 */

const repo = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const usage = "Usage: npm run card:capture -- --card <card.json> [--page <page.html>] [--page-id <id>] [--out <dir>] [--theme light|dark|both] [--size WxH] [--click-peek]";
const flag = (name: string) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1] ?? null; };
const cardPath = flag("--card");
if (!cardPath) { console.error(usage); process.exit(2); }
const pagePath = flag("--page");
const pageIdArg = flag("--page-id");
const themeArg = (flag("--theme") ?? "both") as "light" | "dark" | "both";
if (!["light", "dark", "both"].includes(themeArg)) { console.error(`Invalid --theme ${themeArg}. ${usage}`); process.exit(2); }
const themes: Array<"light" | "dark"> = themeArg === "both" ? ["light", "dark"] : [themeArg];
const sizeMatch = (flag("--size") ?? "1280x900").match(/^(\d+)x(\d+)$/);
if (!sizeMatch) { console.error(`Invalid --size. ${usage}`); process.exit(2); }
const viewport = { width: Number(sizeMatch[1]), height: Number(sizeMatch[2]) };
const clickPeek = args.includes("--click-peek");

const distDir = resolve(repo, "dist");
if (!existsSync(join(distDir, "index.html"))) {
  console.error("Missing dist/index.html — run npm run build first.");
  process.exit(2);
}

const outDir = flag("--out") ? resolve(flag("--out")!) : mkdtempSync(join(tmpdir(), "board-card-capture-"));
mkdirSync(outDir, { recursive: true });

function cachedChromiumExecutable(): string | undefined {
  const cacheDir = join(homedir(), "Library", "Caches", "ms-playwright");
  if (!existsSync(cacheDir)) return undefined;
  const shells = readdirSync(cacheDir).filter(d => /^chromium_headless_shell-\d+$/.test(d)).sort().reverse();
  for (const dir of shells) {
    for (const sub of ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64"]) {
      const candidate = join(cacheDir, dir, sub, "chrome-headless-shell");
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

const home = mkdtempSync(join(tmpdir(), "board-empty-bench-"));
const store = new BoardStore(":memory:");
const runtime = {
  home,
  dataDir: home,
  port: 0,
  demo: false,
  config: { sessionRoots: [], personal: { learningRoot: join(home, "learning"), memoryRoot: join(home, "memory"), agentsEnabled: false, reader: { enabled: false } } },
};
process.env.MASTER_BOARD_COLD_READER = "off";
const service = new BoardService(runtime as never, store);
service.inputDelivery.stop();
service.workDelivery.stop();
const token = randomBytes(32).toString("hex");
writeFileSync(service.inputCredential.file, JSON.stringify({ url: "http://127.0.0.1:0", token }));

const app = createApi(service);
const artifactContent = await startArtifactContent(service.artifacts, service.pages);
app.use("*", async (c, next) => {
  c.header("Content-Security-Policy", `frame-src ${service.artifacts.contentOrigin} blob:; img-src 'self' data: ${service.artifacts.contentOrigin}; media-src 'self' blob: ${service.artifacts.contentOrigin}; object-src 'none'; base-uri 'self'`);
  await next();
});
app.use("*", serveStatic({ root: distDir }));
app.get("*", serveStatic({ path: join(distDir, "index.html") }));

let server: ReturnType<typeof serve> | null = null;
let browser: Browser | null = null;
try {
  const port = await new Promise<number>(resolvePort => {
    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, info => resolvePort(info.port));
  });
  const base = `http://127.0.0.1:${port}`;
  const session = randomUUID();
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", "X-Master-Board-Input-Version": "2" };

  let publishedPageId: string | null = null;
  if (pagePath) {
    const html = readFileSync(resolve(pagePath), "utf8");
    publishedPageId = pageIdArg ?? basename(pagePath).replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9._-]+/g, "-");
    const pub = await app.request(`${base}/artifact-api/publish`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        source: { provider: "claude", sessionId: session, path: null },
        input: { id: publishedPageId, title: publishedPageId, html, project: "bench", origin: "work", reason: "question", purpose: "decide", topics: ["bench"], answers: "Benchmark capture" },
      }),
    });
    if (!pub.ok) {
      console.log(JSON.stringify({ ok: false, stage: "publish", status: pub.status, body: await pub.text() }, null, 2));
      process.exit(1);
    }
  }

  const rawText = readFileSync(resolve(cardPath), "utf8").replaceAll("http://127.0.0.1:47831", base);
  const raw = JSON.parse(rawText) as Record<string, unknown>;
  const requestId = typeof raw.requestId === "string" ? raw.requestId : randomUUID();
  const inputPayload = raw.document || raw.ticket
    ? { requestId, ...raw }
    : { requestId, document: raw };

  const askRes = await app.request(`${base}/input-api/ask`, {
    method: "POST",
    headers,
    body: JSON.stringify({ identity: { provider: "claude", parentSessionId: session, toolUseId: "card-capture" }, input: inputPayload }),
  });
  const askBodyText = await askRes.text();
  let askJson: Record<string, unknown> = {};
  try { askJson = JSON.parse(askBodyText); } catch { askJson = { raw: askBodyText }; }

  if (!askRes.ok) {
    console.log(JSON.stringify({
      ok: false,
      status: askRes.status,
      code: askJson.code ?? null,
      error: askJson.error ?? askBodyText,
      warnings: [],
      screenshots: {},
    }, null, 2));
    process.exit(1);
  }

  let questionId = typeof askJson.questionId === "string" ? askJson.questionId : `input:${requestId}`;
  try {
    service.attention.get(questionId);
  } catch {
    const caller = { sessionId: `claude:${session}`, parent: session, toolUseId: "card-capture", attribution: "confirmed-transcript" as const };
    const doc = (inputPayload as { document?: QuestionDocument; ticket?: unknown }).document
      ?? (ticketDocument((inputPayload as { ticket: unknown }).ticket) as QuestionDocument);
    const stored = service.attention.ask(caller as never, { requestId, document: doc });
    questionId = stored.id;
  }

  const executablePath = cachedChromiumExecutable();
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const screenshots: Record<string, string> = {};
  const clientErrors: string[] = [];

  for (const theme of themes) {
    const context = await browser.newContext({ viewport, colorScheme: theme });
    await context.addInitScript(t => {
      try {
        localStorage.setItem("master-board.locale", "fr");
        localStorage.setItem("master-board.theme", t);
      } catch { /* ignore */ }
    }, theme);
    const page = await context.newPage();
    page.on("pageerror", err => clientErrors.push(`[${theme}] ${err.message}`));
    await page.goto(`${base}/inbox/${encodeURIComponent(questionId)}`, { waitUntil: "networkidle" });
    await page.locator(`.inbox-document[data-question="${questionId}"], .inbox-question, main`).first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(800);
    if (clickPeek) {
      const chip = page.locator(".sp-chip").first();
      if (await chip.count()) {
        await chip.click();
        await page.locator(".sp-drawer, [role=\"dialog\"]").first().waitFor({ timeout: 8_000 }).catch(() => {});
        await page.waitForTimeout(500);
      }
    }
    const shotPath = join(outDir, `${theme}.png`);
    await page.screenshot({ path: shotPath, fullPage: true });
    screenshots[theme] = shotPath;
    await context.close();
  }

  console.log(JSON.stringify({
    ok: true,
    status: askRes.status,
    questionId,
    publishedPageId,
    warnings: Array.isArray(askJson.warnings) ? askJson.warnings : [],
    clientErrors,
    screenshots,
  }, null, 2));
} finally {
  if (browser) await browser.close().catch(() => {});
  await (artifactContent as { close?: () => Promise<void> }).close?.().catch(() => {});
  if (server) server.close();
  service.github?.stop?.();
  service.channel?.stop?.();
  store.close();
  rmSync(home, { recursive: true, force: true });
}
