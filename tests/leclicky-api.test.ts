import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import type { LeClickyRuntime } from "@leclicky/server";
import { bodyCap } from "../server/app";
import { extractStructuredHtml, parseClickyAskOutput, registerLeClickyApi } from "../server/leclicky-api";
import { PageNotes } from "../server/page-notes";
import type { BoardService } from "../server/service";
import type { T3ThreadHub } from "../server/t3-threads";

function makeFakeRuntime(): LeClickyRuntime {
  return {
    config: {} as LeClickyRuntime["config"],
    meta: {} as LeClickyRuntime["meta"],
    realtime: {
      isReady: () => true,
      mintSession: async () => ({
        clientSecret: "ek_test_ephemeral_token",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        model: "gpt-realtime-2.1",
        voice: "marin",
        callsUrl: "https://api.openai.com/v1/realtime/calls",
      }),
    },
    tts: {
      speak: async () => ({
        response: new Response(Buffer.from("ID3fake-mp3"), { status: 200, headers: { "content-type": "audio/mpeg" } }),
        cache: "miss" as const,
        model: "gpt-4o-mini-tts-2025-12-15",
        voice: "marin",
        lang: "fr" as const,
      }),
    },
    stt: {
      transcribe: async () => "bonjour",
    },
    models: {
      run: async (req) => ({
        provider: "antigravity",
        model: "gemini-4-neon-medium",
        text: [
          "**NVIDIA Jetson** est un module embarqué ARM + GPU conçu pour l’inférence IA edge.",
          "",
          "```clicky-draw",
          JSON.stringify({
            targetText: "NVIDIA Jetson",
            label: "Module IA embarqué",
            style: "callout",
            whiteboard: {
              title: "Architecture Jetson",
              steps: [{ title: "SoM Linux", detail: "CPU ARM + GPU CUDA basse consommation" }],
            },
          }),
          "```",
        ].join("\n"),
        durationMs: 42,
        usage: undefined,
      }),
      status: async () => ({
        defaultProvider: "antigravity",
        providers: [
          { id: "openai", ready: true, detail: "key: test" },
          { id: "antigravity", ready: true, detail: "agy ready" },
        ],
      }) as unknown as Awaited<ReturnType<LeClickyRuntime["models"]["status"]>>,
      ensureLocalWeights: async () => ({ ok: true } as unknown as Awaited<ReturnType<LeClickyRuntime["models"]["ensureLocalWeights"]>>),
      streamChat: undefined as unknown as LeClickyRuntime["models"]["streamChat"],
    },
  };
}

function makeHarness() {
  const pageNotes = new PageNotes(new DatabaseSync(":memory:"));
  const sentMessages: Array<{ threadId: string; text: string; dispatchMode?: string }> = [];
  const createdThreads: Array<{ projectId: string; prompt: string; title?: string }> = [];

  const service = {
    pageNotes,
    pages: {
      get: (id: string) => ({ id, title: "Dossier Edge Compute", latest: { version: 1 } }),
      html: () => Buffer.from("<p>SoM maison combinant NVIDIA Jetson et NPU.</p>"),
    },
    artifacts: {
      detail: () => ({ artifact: { title: "Doc" }, document: { blocks: [] } }),
    },
    knowledgeRecall: {
      recall: ({ query }: { query: string }) => ({
        query,
        reindexedAt: null,
        stats: { indexedItems: 1, indexedPassages: 1, graphNodes: 1, graphEdges: 0, byKind: {}, lastSyncedAt: null, elapsedMs: 1 },
        activeGoals: [],
        matchedConcepts: [],
        alerts: [],
        graphContext: [],
        hits: [
          {
            id: "wiki:jetson",
            kind: "wiki",
            title: "NVIDIA Jetson Edge AI",
            summary: "Plateforme embarquée GPU CUDA.",
            path: null,
            url: "/apprendre/savoir/jetson",
            seenByOwner: true,
            private: false,
            concepts: ["jetson"],
            tags: [],
            score: 1,
            lexicalScore: 1,
            graphScore: 0,
            goalBoost: 0,
            matchReason: ["lexical"],
            hopsFromSeed: 0,
            viaConcepts: [],
            temporal: { status: "valid", validFrom: null, validTo: null },
            passages: [{ text: "NVIDIA Jetson combine CPU ARM et GPU CUDA pour la vision temps réel.", heading: null }],
            updatedAt: null,
          },
        ],
      }),
    },
    requestsForPage: async () => ({
      requests: [
        {
          id: "req-1",
          kind: "decision",
          text: "Valider le plan de migration ?",
          askedAt: "2026-11-30T20:00:00Z",
          document: { title: "Migration DB" },
          disposition: null,
          answer: null,
          chatAnswer: null,
          conversationAnswer: null,
          closed: null,
        },
      ],
      sources: [],
      incidents: [],
    }),
    fsrs: {
      dueQueue: () => [
        {
          conceptId: "quantization",
          title: "PTQ vs QAT",
          stabilityDays: 3,
          difficulty: 5,
          retrievability: 0.72,
          reps: 2,
          lapses: 0,
          lastReviewedAt: null,
          dueAt: null,
          elapsedDays: 4,
          scheduledDays: 3,
          status: "due",
          urgency: 82,
          lastRating: 3,
        },
      ],
    },
  } as unknown as BoardService;

  const t3Hub = {
    overview: async () => ({
      engine: { state: "connected" },
      scopes: ["orchestration:read", "orchestration:operate"],
      canOperate: true,
      projects: [{ id: "proj-mb", title: "master-board" }],
      threads: [
        {
          id: "thread-1",
          title: "Perf & Architecture",
          projectId: "proj-mb",
          projectName: "master-board",
          provider: "antigravity",
          providerInstanceId: "antigravity",
          model: "gemini-4-neon-high",
          status: "working",
          working: true,
          waitingForApproval: false,
          activeRunId: "run-1",
          updatedAt: "2026-11-30T21:00:00Z",
          createdAt: "2026-11-30T20:00:00Z",
          archived: false,
        },
      ],
      providers: [],
    }),
    snapshot: async (threadId: string) => ({
      threadId,
      engine: { state: "connected" },
      timeline: {
        threadId,
        title: "Perf & Architecture",
        projectId: "proj-mb",
        projectName: "master-board",
        sequence: 10,
        working: false,
        waitingForApproval: false,
        rows: [
          { kind: "message", id: "m1", runId: null, role: "assistant", text: "Benchmarks terminés.", streaming: false, createdAt: null, updatedAt: null },
        ],
      },
    }),
    sendMessage: async (threadId: string, input: { text: string; dispatchMode?: string }) => {
      sentMessages.push({ threadId, text: input.text, dispatchMode: input.dispatchMode });
      return { ok: true, threadId, messageId: "msg-1" };
    },
    createThread: async (input: { projectId: string; prompt: string; title?: string }) => {
      createdThreads.push(input);
      return { ok: true, threadId: "thread-new-1" };
    },
  } as unknown as T3ThreadHub;

  const app = new Hono();
  const observerRead = (c: { req: { query: (k: string) => string | undefined } }) => c.req.query("observer") === "1";
  const ownerOnly = (c: { req: { query: (k: string) => string | undefined; header: (k: string) => string | undefined }; json: (b: unknown, s: number) => Response }) => {
    if (observerRead(c)) return c.json({ error: "Observer mode is read-only.", code: "OBSERVER_READ_ONLY" }, 403);
    if (c.req.header("x-master-board-action") !== "local") return c.json({ error: "Action autorisée seulement depuis le board local.", code: "INVALID_ORIGIN" }, 403);
    return null;
  };

  registerLeClickyApi(app, service, {
    getT3Hub: () => t3Hub,
    ownerOnly: ownerOnly as never,
    observerRead: observerRead as never,
    runtime: makeFakeRuntime(),
  });

  return { app, pageNotes, sentMessages, createdThreads };
}

test("parseClickyAskOutput strips clicky-draw fence and extracts draw + whiteboard hints", () => {
  const raw = [
    "Réponse concise.",
    "```clicky-draw",
    '{"targetText":"NVIDIA Jetson","label":"SoM Edge","style":"ring"}',
    "```",
  ].join("\n");
  const out = parseClickyAskOutput(raw);
  assert.equal(out.answer, "Réponse concise.");
  assert.deepEqual(out.draw, { targetText: "NVIDIA Jetson", label: "SoM Edge", style: "ring" });
  assert.equal(out.whiteboard, null);
});

test("bodyCap raises limit for /api/leclicky/run, /ask and /tool", () => {
  assert.ok(bodyCap("/api/leclicky/run") > 65_536);
  assert.ok(bodyCap("/api/leclicky/ask") > 65_536);
  assert.ok(bodyCap("/api/leclicky/tool") > 65_536);
});

test("GET /api/leclicky/models and POST /api/leclicky/session enforce observer + owner guards", async () => {
  const { app } = makeHarness();

  const obsModels = await app.request("http://127.0.0.1:47831/api/leclicky/models?observer=1");
  assert.equal(obsModels.status, 403);

  const okModels = await app.request("http://127.0.0.1:47831/api/leclicky/models");
  assert.equal(okModels.status, 200);

  const noHeader = await app.request("http://127.0.0.1:47831/api/leclicky/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ route: "/artifacts/edge" }),
  });
  assert.equal(noHeader.status, 403);

  const okSession = await app.request("http://127.0.0.1:47831/api/leclicky/session", {
    method: "POST",
    headers: { "content-type": "application/json", "x-master-board-action": "local" },
    body: JSON.stringify({ route: "/artifacts/edge", pageTitle: "Dossier Edge" }),
  });
  assert.equal(okSession.status, 200);
  const body = (await okSession.json()) as { client_secret: string; memoryBrief: string };
  assert.equal(body.client_secret, "ek_test_ephemeral_token");
  assert.match(body.memoryBrief, /Inbox en attente.*1/);
  assert.match(body.memoryBrief, /PTQ vs QAT/);
  assert.match(body.memoryBrief, /Perf & Architecture/);
});

test("POST /api/leclicky/ask answers inline, extracts draw/whiteboard, persists reply & clears PAGE_CREATOR_GONE", async () => {
  const { app, pageNotes } = makeHarness();

  // Seed a blocked Ask note mimicking PAGE_CREATOR_GONE
  const ask = pageNotes.create(
    "edge-page",
    {
      requestId: randomUUID(),
      kind: "ask",
      text: "cest quoi ca",
      pageVersion: 1,
      anchor: { selector: { exact: "NVIDIA Jetson" } },
      askAgent: true,
    },
    { kind: "owner" },
  );
  pageNotes.setDelivery(ask.id, { to: "", state: "blocked", code: "PAGE_CREATOR_GONE", owner: null });
  assert.equal(pageNotes.get(ask.id).delivery?.code, "PAGE_CREATOR_GONE");

  const res = await app.request("http://127.0.0.1:47831/api/leclicky/ask", {
    method: "POST",
    headers: { "content-type": "application/json", "x-master-board-action": "local" },
    body: JSON.stringify({
      question: "cest quoi ca",
      passage: "NVIDIA Jetson",
      pageId: "edge-page",
      store: "page",
      noteId: ask.id,
    }),
  });
  assert.equal(res.status, 200);
  const data = (await res.json()) as {
    ok: boolean;
    answer: string;
    draw: { targetText?: string; label?: string } | null;
    whiteboard: { title: string } | null;
    sources: Array<{ id: string }>;
    savedReply: { id: string; replyTo: string | null; author: { kind: string; name?: string } } | null;
  };
  assert.equal(data.ok, true);
  assert.match(data.answer, /NVIDIA Jetson/);
  assert.equal(data.draw?.targetText, "NVIDIA Jetson");
  assert.equal(data.whiteboard?.title, "Architecture Jetson");
  assert.equal(data.sources[0]?.id, "wiki:jetson");
  assert.equal(data.savedReply?.replyTo, ask.id);
  assert.equal(data.savedReply?.author.kind, "agent");

  // Root Ask note delivery is now cleared (no longer PAGE_CREATOR_GONE)
  const updatedRoot = pageNotes.get(ask.id);
  assert.equal(updatedRoot.delivery?.state, "delivered");
  assert.equal(updatedRoot.delivery?.code, null);
});

test("POST /api/leclicky/tool executes board_overview, board_recall, inbox_list, list_threads, read_thread, ask_thread, save_page_note", async () => {
  const { app, sentMessages, createdThreads, pageNotes } = makeHarness();
  const callTool = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await app.request("http://127.0.0.1:47831/api/leclicky/tool", {
      method: "POST",
      headers: { "content-type": "application/json", "x-master-board-action": "local" },
      body: JSON.stringify({ name, args }),
    });
    assert.equal(r.status, 200, `tool ${name} should return 200`);
    return (await r.json()) as Record<string, unknown>;
  };

  const overview = await callTool("board_overview");
  assert.equal(overview.inboxOwedCount, 1);
  assert.equal(overview.fsrsDueCount, 1);
  assert.equal(overview.t3Connected, true);

  const recall = await callTool("board_recall", { query: "Jetson" });
  assert.equal(recall.totalHits, 1);

  const inbox = await callTool("inbox_list");
  assert.equal(inbox.count, 1);
  assert.match(String(inbox.readOnlyRule), /jamais/i);

  const threads = await callTool("list_threads");
  assert.equal((threads.threads as unknown[]).length, 1);

  const read = await callTool("read_thread", { threadId: "thread-1" });
  assert.equal(read.title, "Perf & Architecture");

  const sent = await callTool("ask_thread", { threadId: "thread-1", message: "Peux-tu profiler la latence ?" });
  assert.equal(sent.action, "sent");
  assert.equal(sentMessages.length, 1);

  const created = await callTool("ask_thread", { projectId: "master-board", title: "Audit edge", message: "Analyse Jetson vs NPU" });
  assert.equal(created.action, "created");
  assert.equal(createdThreads.length, 1);

  const saved = await callTool("save_page_note", { pageId: "edge-page", text: "À revoir pour l’zephyr", quote: "NVIDIA Jetson" });
  assert.equal(saved.ok, true);
  assert.equal(pageNotes.list("edge-page").length, 1);
});

test("extractStructuredHtml preserves headings, table rows, bullets, and citation links while stripping scripts/styles", () => {
  const html = `
    <html>
      <head><style>.x{color:red}</style><script>alert(1)</script></head>
      <body>
        <h1>Distillation pas à pas</h1>
        <p>Compare <a href="https://example.org/paper">EuroSAT</a> et les baselines.</p>
        <table>
          <tr><th>Modèle</th><th>Latence</th></tr>
          <tr><td>INT8</td><td>4.2 ms</td></tr>
        </table>
        <ul><li>Étape 1 : vérifier zéro fuite</li></ul>
      </body>
    </html>
  `;
  const text = extractStructuredHtml(html);
  assert.match(text, /# Distillation pas à pas/);
  assert.match(text, /EuroSAT \(https:\/\/example\.org\/paper\)/);
  assert.match(text, /\| Modèle \| Latence \|/);
  assert.match(text, /\| INT8 \| 4\.2 ms \|/);
  assert.match(text, /- Étape 1 : vérifier zéro fuite/);
  assert.doesNotMatch(text, /alert\(1\)|color:red/);
});

test("GET /api/leclicky/context returns full structured HTML page content and enforces observer guard", async () => {
  const { app } = makeHarness();

  const obs = await app.request("http://127.0.0.1:47831/api/leclicky/context?route=%2Fartifacts%2Fedge-page&observer=1");
  assert.equal(obs.status, 403);

  const pageRes = await app.request("http://127.0.0.1:47831/api/leclicky/context?route=%2Fartifacts%2Fedge-page");
  assert.equal(pageRes.status, 200);
  const pageData = (await pageRes.json()) as {
    ok: boolean;
    kind: string;
    title: string;
    context: string;
    content: string;
  };
  assert.equal(pageData.ok, true);
  assert.equal(pageData.kind, "page");
  assert.equal(pageData.title, "Dossier Edge Compute");
  assert.match(pageData.context, /NVIDIA Jetson/);
  assert.equal(pageData.content, pageData.context);

  const bibRes = await app.request("http://127.0.0.1:47831/api/leclicky/context?route=%2Fbibliotheque%2Fedge-page");
  assert.equal(bibRes.status, 200);
  const bibData = (await bibRes.json()) as { ok: boolean; kind: string; context: string };
  assert.equal(bibData.ok, true);
  assert.equal(bibData.kind, "page");
  assert.match(bibData.context, /NVIDIA Jetson/);
});

test("POST /api/leclicky/visual enforces owner/action/observer gates, zero Board writes, and delegates to antigravity deep sandboxed", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const fakeVisualRuntime: LeClickyRuntime = {
    ...makeFakeRuntime(),
    models: {
      ...makeFakeRuntime().models,
      run: async (req) => {
        calls.push(req as unknown as Record<string, unknown>);
        return {
          provider: "antigravity",
          model: "gemini-4-neon-high",
          text: JSON.stringify({
            kind: "flow",
            spec: {
              title: "Backpropagation",
              nodes: [
                { id: "loss", label: "Loss" },
                { id: "grad", label: "Gradient" },
              ],
              edges: [{ from: "loss", to: "grad", label: "dL/dW" }],
              steps: [{ highlightNodes: ["loss"], caption: "Compute output error" }],
            },
          }),
          durationMs: 35,
          usage: undefined,
        };
      },
    },
  };

  const pageNotes = new PageNotes(new DatabaseSync(":memory:"));
  const app = new Hono();
  app.use("*", async (c, next) => {
    const cap = bodyCap(c.req.path);
    const len = Number(c.req.header("content-length") ?? "0");
    if (len > cap) return c.json({ error: "Payload too large" }, 413);
    await next();
  });
  registerLeClickyApi(
    app,
    { pageNotes } as unknown as BoardService,
    {
      getT3Hub: () => ({ overview: async () => ({ engine: { state: "disconnected" }, threads: [], canOperate: false }) } as unknown as T3ThreadHub),
      ownerOnly: (c) => {
        if (c.req.query("observer") === "1") {
          return c.json({ error: "Observer mode is read-only.", code: "OBSERVER_READ_ONLY" }, 403);
        }
        if (c.req.header("x-master-board-action") !== "local") {
          return c.json({ error: "Missing action header" }, 403);
        }
        return null;
      },
      observerRead: (c) => c.req.query("observer") === "1",
      runtime: fakeVisualRuntime,
    },
  );

  const validBody = JSON.stringify({
    version: 1,
    requestId: "req-board-1",
    generation: 1,
    brief: {
      title: "Backpropagation",
      firstFact: "The output error supplies the gradient for the last layer.",
      goal: "Show how gradients propagate backward through layers.",
      prefer: "flow",
    },
  });

  // 1. Missing action header -> 403, zero model calls
  const noHdr = await app.request("http://127.0.0.1:47831/api/leclicky/visual", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: validBody,
  });
  assert.equal(noHdr.status, 403);
  assert.equal(calls.length, 0);

  // 2. Observer -> 403, zero model calls
  const obs = await app.request("http://127.0.0.1:47831/api/leclicky/visual?observer=1", {
    method: "POST",
    headers: { "content-type": "application/json", "x-master-board-action": "local" },
    body: validBody,
  });
  assert.equal(obs.status, 403);
  assert.equal(calls.length, 0);

  // 3. Invalid payload -> 400, zero model calls
  const bad = await app.request("http://127.0.0.1:47831/api/leclicky/visual", {
    method: "POST",
    headers: { "content-type": "application/json", "x-master-board-action": "local" },
    body: JSON.stringify({ version: 1, requestId: "r2", generation: 1, brief: { title: "x" }, extraKey: true }),
  });
  assert.equal(bad.status, 400);
  assert.equal(calls.length, 0);

  // 4. Oversize body (> 8 KiB) -> 413, zero model calls
  const big = await app.request("http://127.0.0.1:47831/api/leclicky/visual", {
    method: "POST",
    headers: { "content-type": "application/json", "x-master-board-action": "local" },
    body: JSON.stringify({ pad: "x".repeat(9000) }),
  });
  assert.equal(big.status, 413);
  assert.equal(calls.length, 0);

  // 5. Valid owner request -> 200 VisualResponse, Cache-Control: no-store, deep sandboxed antigravity, zero Board writes
  const ok = await app.request("http://127.0.0.1:47831/api/leclicky/visual", {
    method: "POST",
    headers: { "content-type": "application/json", "x-master-board-action": "local" },
    body: validBody,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  const json = (await ok.json()) as {
    version: number;
    requestId: string;
    generation: number;
    artifact: { kind: string; spec: { title: string } };
  };
  assert.equal(json.version, 1);
  assert.equal(json.requestId, "req-board-1");
  assert.equal(json.generation, 1);
  assert.equal(json.artifact.kind, "flow");
  assert.equal(json.artifact.spec.title, "Backpropagation");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.provider, "openai");
  assert.equal(calls[0]?.depth, "fast");
  assert.equal(calls[0]?.sandboxed, true);
  assert.equal(calls[0]?.webSearch, false);
  assert.equal(pageNotes.list("edge-page").length, 0);
});
