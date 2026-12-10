import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "..");

function cachedHeadlessShells(): string[] {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), "Library/Caches/ms-playwright");
  if (!existsSync(cache)) return [];
  return readdirSync(cache)
    .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))
    .flatMap((name) =>
      ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64", "chrome-headless-shell-linux64"].map((sub) =>
        join(cache, name, sub, "chrome-headless-shell"),
      ),
    )
    .filter((p) => existsSync(p));
}

async function launchChromium() {
  const { chromium } = await import("playwright-core");
  const tries = [process.env.CHAT_BENCH_CHROMIUM, undefined, ...cachedHeadlessShells()];
  let last: unknown;
  for (const executablePath of tries) {
    try {
      return await chromium.launch({ executablePath, args: ["--no-first-run", "--no-default-browser-check"] });
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

function relativeLuminance(r: number, g: number, b: number): number {
  const toLin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function parseRgb(str: string): [number, number, number] {
  const m = str.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (!m) throw new Error(`Cannot parse color: ${str}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function contrastRatio(fg: string, bg: string): number {
  const [r1, g1, b1] = parseRgb(fg);
  const [r2, g2, b2] = parseRgb(bg);
  const l1 = relativeLuminance(r1, g1, b1);
  const l2 = relativeLuminance(r2, g2, b2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

const MIME: Record<string, string> = {
  ".js": "application/javascript; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

test("Live Visual Studio v2 browser gate: host CSP, opaque sandbox origin, handshake, keyboard/voice sync, contrast & teardown", async () => {
  // Match La Régie server/index.ts installed host CSP verbatim
  const HOST_CSP =
    "frame-src http://127.0.0.1:47832 blob:; img-src 'self' data: http://127.0.0.1:47832; media-src 'self' blob: http://127.0.0.1:47832; object-src 'none'; base-uri 'self'";

  let releaseVisualResponse!: () => void;
  const visualGate = new Promise<void>((r) => {
    releaseVisualResponse = r;
  });

  const server = createServer(async (req, res) => {
    const urlPath = (req.url || "/").split("?")[0]!;

    if (urlPath === "/api/leclicky/visual" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        requestId: string;
        generation: number;
      };
      await visualGate;
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(
        JSON.stringify({
          version: 1,
          requestId: body.requestId,
          generation: body.generation,
          artifact: {
            kind: "sandbox",
            spec: {
              title: "Gradient Step Explorer",
              description: "Explore how learning rate scales the weight step.",
              controls: [
                { id: "lr", kind: "range", label: "Learning Rate", min: 0.1, max: 1.0, step: 0.1, initial: 0.3 },
                { id: "decay", kind: "toggle", label: "Weight Decay", initial: false },
              ],
              marks: [
                { id: "m1", kind: "point", label: "Current", x: { control: "lr", scale: 0.8, offset: 0.1 }, y: { control: "lr", scale: -0.5, offset: 0.9 } },
                { id: "m2", kind: "bar", x: 0.75, y: 0.2, w: 0.14, h: { control: "decay", scale: 0.4, offset: 0.2 } },
              ],
              steps: [
                { caption: "Stable descent with small lr", highlightIds: ["m1"] },
                { caption: "Regularized update with decay", highlightIds: ["m2"] },
              ],
            },
          },
        }),
      );
      return;
    }

    if (urlPath === "/" || urlPath === "/index.html") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": HOST_CSP,
      });
      res.end(`<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <title>LeClicky Visual Studio v2 Browser Gate</title>
  <script type="importmap">
  {
    "imports": {
      "@leclicky/core/visual": "/vendor/core/dist/visual.js",
      "@leclicky/core/overlay/geometry": "/vendor/core/dist/overlay/geometry.js",
      "@leclicky/core/overlay/policy": "/vendor/core/dist/overlay/policy.js",
      "@leclicky/core/overlay/tween": "/vendor/core/dist/overlay/tween.js",
      "@leclicky/core/openai-events": "/vendor/core/dist/providers/openai/events.js"
    }
  }
  </script>
</head>
<body style="margin:0;padding:24px;font-family:system-ui,sans-serif;">
  <main id="app">Host page</main>
  <script type="module">
    import { WebWhiteboard, VisualDirector } from "/vendor/web/dist/index.js";
    const wb = new WebWhiteboard();
    const published = [];
    const director = new VisualDirector({
      whiteboard: wb,
      visualEndpoint: "/api/leclicky/visual",
      getSessionState: () => ({ sessionSeq: 1, turnToken: 1, connected: true }),
      publishSilentVisualContext: (key, text) => {
        published.push({ key, text });
        return true;
      },
      coalesceMs: 10,
    });
    window.__TEST__ = { wb, director, published };
  </script>
</body>
</html>`);
      return;
    }

    if (urlPath.startsWith("/vendor/")) {
      const rel = urlPath.replace(/^\/vendor\//, "");
      const filePath = resolve(REPO_ROOT, "vendor/leclicky", rel);
      if (filePath.startsWith(resolve(REPO_ROOT, "vendor/leclicky")) && existsSync(filePath)) {
        res.writeHead(200, { "Content-Type": MIME[extname(filePath)] ?? "application/octet-stream" });
        res.end(readFileSync(filePath));
        return;
      }
    }

    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const browser = await launchChromium();
  const pageErrors: string[] = [];
  const cspViolations: string[] = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error" && /Content Security Policy/i.test(msg.text())) {
        cspViolations.push(msg.text());
      }
    });

    await page.goto(baseUrl, { waitUntil: "networkidle" });

    // 1. Dispatch requestVisual -> pending card with title & firstFact is visible IMMEDIATELY before fetch resolves
    const pendingAck = await page.evaluate(() => {
      const t = (window as unknown as { __TEST__: { director: { requestVisual: (b: unknown) => unknown } } }).__TEST__;
      return t.director.requestVisual({
        title: "Gradient Step Explorer",
        firstFact: "Larger learning rates scale every parameter update linearly.",
        goal: "Interactive learning rate simulator",
        prefer: "sandbox",
      });
    });
    assert.deepEqual(pendingAck, { ok: true, status: "pending", blockId: "wb_1", generation: 1 });

    const pendingState = await page.evaluate(() => {
      const card = document.querySelector('[data-wb-block="wb_1"]') as HTMLElement | null;
      const rect = card?.getBoundingClientRect();
      return {
        text: card?.textContent ?? "",
        width: rect?.width ?? 0,
        height: rect?.height ?? 0,
      };
    });
    assert.match(pendingState.text, /Gradient Step Explorer/);
    assert.match(pendingState.text, /Larger learning rates scale every parameter update linearly/);
    assert.ok(pendingState.width > 100 && pendingState.height > 40, "pending card must have non-zero visible box");

    // 2. Release server response -> replaces same blockId in-place with live sandbox iframe
    releaseVisualResponse();
    await page.waitForSelector('[data-wb-block="wb_1"] iframe.oc-sandbox-frame', { timeout: 5000 });

    // Wait for bridge handshake to complete (snapshot becomes sandbox)
    await page.waitForFunction(
      () => {
        const t = (window as unknown as { __TEST__: { wb: { getSnapshot: (id: string) => { manifest?: { kind?: string } } | null } } }).__TEST__;
        return t.wb.getSnapshot("wb_1")?.manifest?.kind === "sandbox";
      },
      undefined,
      { timeout: 5000 },
    );

    // 3. Verify sandbox attributes, opaque origin, and CSP enforcement inside the real frame
    const frameAttrs = await page.evaluate(() => {
      const iframe = document.querySelector('[data-wb-block="wb_1"] iframe.oc-sandbox-frame') as HTMLIFrameElement;
      const rect = iframe.getBoundingClientRect();
      return {
        sandbox: iframe.getAttribute("sandbox"),
        referrerPolicy: iframe.getAttribute("referrerpolicy"),
        width: rect.width,
        height: rect.height,
      };
    });
    assert.equal(frameAttrs.sandbox, "allow-scripts");
    assert.equal(frameAttrs.referrerPolicy, "no-referrer");
    assert.ok(frameAttrs.width > 150, `iframe width ${frameAttrs.width} should be visible`);
    assert.ok(frameAttrs.height >= 160 && frameAttrs.height <= 560, `iframe height ${frameAttrs.height} within 160..560`);

    const sandboxFrame = page.frames().find((f) => f !== page.mainFrame());
    assert.ok(sandboxFrame, "sandbox iframe must exist in browser frames");

    const isolation = await sandboxFrame.evaluate(() => {
      let parentBlocked = false;
      try {
        void window.parent.document.title;
      } catch {
        parentBlocked = true;
      }
      const metaCsp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? "";
      return {
        origin: window.origin,
        parentBlocked,
        metaCsp,
        text: document.body.textContent ?? "",
      };
    });
    assert.equal(isolation.origin, "null", "sandbox must execute under opaque null origin");
    assert.equal(isolation.parentBlocked, true, "sandbox must not access parent DOM");
    assert.match(isolation.metaCsp, /default-src 'none'/);
    assert.match(isolation.text, /Learning Rate/);

    // 4. Keyboard control inside iframe updates parent snapshot & silent context
    const rangeInput = sandboxFrame.locator('input[type="range"]').first();
    await rangeInput.focus();
    await page.keyboard.press("ArrowRight");

    await page.waitForFunction(
      () => {
        const t = (window as unknown as { __TEST__: { wb: { getSnapshot: (id: string) => { manifest?: { kind?: string; values?: Record<string, unknown> } } | null } } }).__TEST__;
        const snap = t.wb.getSnapshot("wb_1");
        return snap?.manifest?.kind === "sandbox" && Number(snap.manifest.values?.lr) === 0.4;
      },
      undefined,
      { timeout: 3000 },
    );

    // 5. Voice/parent command updates iframe control value live
    const cmdRes = await page.evaluate(async () => {
      const t = (window as unknown as { __TEST__: { wb: { apply: (c: unknown, id?: string) => Promise<unknown> } } }).__TEST__;
      return t.wb.apply({ kind: "sandbox", command: { op: "setState", id: "lr", value: 0.8 } }, "wb_1");
    });
    assert.equal((cmdRes as { ok: boolean }).ok, true);
    assert.equal(await rangeInput.inputValue(), "0.8");

    // 6. Computed text contrast >= 4.5:1 in BOTH light and dark themes
    const measureContrast = async () =>
      sandboxFrame.evaluate(() => {
        const bg = getComputedStyle(document.body).backgroundColor;
        const label = document.querySelector("label") || document.body;
        const fg = getComputedStyle(label).color;
        return { fg, bg };
      });

    const lightColors = await measureContrast();
    const lightRatio = contrastRatio(lightColors.fg, lightColors.bg);
    assert.ok(lightRatio >= 4.5, `Light theme contrast ${lightRatio.toFixed(2)} < 4.5 (${lightColors.fg} on ${lightColors.bg})`);

    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
    });
    await page.waitForTimeout(120);

    const darkColors = await measureContrast();
    const darkRatio = contrastRatio(darkColors.fg, darkColors.bg);
    assert.ok(darkRatio >= 4.5, `Dark theme contrast ${darkRatio.toFixed(2)} < 4.5 (${darkColors.fg} on ${darkColors.bg})`);

    // 7. Triggering a real CSP violation inside the sandbox immediately retires the iframe to static description fallback
    const fetchBlocked = await sandboxFrame.evaluate(async () => {
      try {
        await fetch("http://127.0.0.1:47831/api/leclicky/models");
        return false;
      } catch {
        return true;
      }
    });
    assert.equal(fetchBlocked, true, "sandbox CSP default-src 'none' must block network fetch");
    await page.waitForFunction(
      () => document.querySelectorAll('[data-wb-block="wb_1"] iframe.oc-sandbox-frame').length === 0,
      undefined,
      { timeout: 3000 },
    );
    const fallbackText = await page.evaluate(() => document.querySelector('[data-wb-block="wb_1"]')?.textContent ?? "");
    assert.match(fallbackText, /Explore how learning rate scales the weight step/);

    // 8. Teardown cleans up cleanly with zero errors
    await page.evaluate(() => {
      const t = (window as unknown as { __TEST__: { director: { destroy: () => void }; wb: { destroy: () => void } } }).__TEST__;
      t.director.destroy();
      t.wb.destroy();
    });
    const remainingFrames = await page.evaluate(() => document.querySelectorAll("iframe.oc-sandbox-frame").length);
    assert.equal(remainingFrames, 0);
    const publishedCount = await page.evaluate(() => (window as unknown as { __TEST__: { published: unknown[] } }).__TEST__.published.length); assert.ok(publishedCount >= 2, "expected coalesced silent visual context updates"); assert.deepEqual(pageErrors, []);
    // Note: eval() intentionally triggered a CSP violation inside the sandbox to prove CSP enforcement;
    // zero parent-page CSP violations should prevent the sandbox from loading.
    const hostLoadBlocks = cspViolations.filter((v) => /frame-src|srcdoc/i.test(v));
    assert.deepEqual(hostLoadBlocks, [], `Host CSP blocked sandbox srcdoc: ${hostLoadBlocks.join("; ")}`);
  } finally {
    await browser.close();
    server.close();
  }
});
