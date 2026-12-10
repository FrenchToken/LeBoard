import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import type { LeClickyRuntime } from "@leclicky/server";
import { bodyCap } from "../server/app";
import { ArtifactStore } from "../server/artifacts";
import { NativeDocumentTool } from "../server/native-document-tool";
import { RewriteTraceStore } from "../server/rewrite-traces";
import { PageNotes } from "../server/page-notes";
import {
  StreamFenceParser,
  buildInteractiveChartHtml,
  checkAgentDispatchPrivacy,
  markdownToNativeBlocks,
  registerLeClickyApi,
  shouldSkipKnowledgeRecall,
  wrapStandaloneInteractiveHtml,
} from "../server/leclicky-api";
import { hasBalancedScripts } from "../server/leclicky-patch";
import { setPrivateWords, emptyPrivateWords } from "../shared/private-text";
import type { LeClickyStreamEvent } from "../shared/leclicky";
import type { BoardService } from "../server/service";
import type { T3ThreadHub } from "../server/t3-threads";
import { clickySpotlightStore } from "../src/lib/clickySpotlightStore";

function parseSseEvents(raw: string): LeClickyStreamEvent[] {
  return raw
    .split("\n\n")
    .map((frame) =>
      frame
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n"),
    )
    .filter(Boolean)
    .map((json) => JSON.parse(json) as LeClickyStreamEvent);
}

function make100xHarness(opts?: { streamChunks?: string[]; modelText?: string }) {
  const dir = mkdtempSync(join(tmpdir(), "clicky-100x-"));
  const db = new DatabaseSync(":memory:");
  const pageNotes = new PageNotes(db);
  const artifacts = new ArtifactStore(db, { dataDir: dir, home: dir, config: { projects: [] } } as never);
  const nativeDocuments = new NativeDocumentTool(artifacts);
  const rewriteTraces = new RewriteTraceStore(db, artifacts, nativeDocuments);

  const workWrites: Array<Record<string, unknown>> = [];
  const roleMessages: Array<{ role: string; text: string }> = [];
  const roomMessages: Array<{ roomId: string; text: string }> = [];
  const t3Sent: Array<{ threadId: string; text: string; dispatchMode?: string }> = [];
  const t3Created: Array<{ projectId: string; prompt: string; title?: string }> = [];
  const publishedPages: Array<{ id: string; version: number; html: string }> = [];
  const emittedPatches: Array<Record<string, unknown>> = [];
  let recallCalls = 0;

  let pageHtmlV1 = [
    "<!doctype html><html><body><main>",
    '<section id="sec-bench"><h2>Benchmarks</h2><p>Latence initiale 420 ms sur CPU.</p></section>',
    "</main></body></html>",
  ].join("\n");
  let pageVersion = 1;

  const service = {
    pageNotes,
    artifacts,
    nativeDocuments,
    rewriteTraces,
    pages: {
      get: (id: string) => {
        if (id === "missing-page") {
          throw Object.assign(new Error("Page not found"), { status: 404, code: "PAGE_NOT_FOUND" });
        }
        if (id === "zephyr-secret-page") {
          return { id, title: "zephyr Offer Plan", project: "career", latest: { version: 1 }, topics: [] };
        }
        return {
          id,
          title: "Benchmark Edge",
          project: "master-board",
          purpose: "explain",
          origin: "work",
          topics: [],
          latest: { version: pageVersion },
        };
      },
      html: () => Buffer.from(pageHtmlV1, "utf8"),
      publish: (input: { id: string; html: string }) => {
        pageHtmlV1 = input.html;
        pageVersion += 1;
        publishedPages.push({ id: input.id, version: pageVersion, html: input.html });
        return { id: input.id, version: pageVersion, changed: true, url: `/artifacts/${input.id}` };
      },
    },
    catalogue: {
      read: async () => ({
        entries: [
          { id: "private-space-doc", title: "Personal Budget Notes", store: "artifact", space: "private", project: "none" },
          { id: "public-guide", title: "La Régie Architecture", store: "artifact", space: "public", project: "master-board" },
        ],
      }),
    },
    workProjectsWithCounts: () => ({
      projects: [
        { id: "proj-1", slug: "master-board", title: "Refonte La Régie" },
      ],
    }),
    workBoard: {
      write: (input: Record<string, unknown>) => {
        workWrites.push(input);
        return {
          id: `todo:item-${workWrites.length}`,
          title: String(input.title ?? ""),
          due: (input.due as string | undefined) ?? null,
          state: "todo",
          revision: "rev-1",
        };
      },
    },
    notes: {},
    workspaceView: { invalidate: () => {} },
    payloads: { invalidate: () => {} },
    emitPagePatch: (patch: Record<string, unknown>) => {
      emittedPatches.push(patch);
    },
    personalAgents: {
      humanMessage: (role: string, payload: { text: string }) => {
        roleMessages.push({ role, text: payload.text });
        return { id: "ev-1", role, text: payload.text };
      },
    },
    rooms: {
      list: () => [
        { id: "room-arch", title: "Architecture Sync", status: "open", messageCount: 2, members: [] },
      ],
      post: (roomId: string, payload: { text: string }) => {
        roomMessages.push({ roomId, text: payload.text });
        return { id: "rmsg-1" };
      },
    },
    knowledgeRecall: {
      recall: ({ query }: { query: string }) => {
        recallCalls += 1;
        return {
          query,
          hits: [
            {
              id: "wiki:clicky",
              kind: "wiki",
              title: "Hey Clicky Streaming",
              summary: "Streaming SSE architecture.",
              url: "/apprendre/savoir/clicky",
              seenByOwner: true,
              passages: [{ text: "SSE streaming delivers first token in <300ms." }],
            },
          ],
        };
      },
    },
    requestsForPage: async () => ({ requests: [], sources: [], incidents: [] }),
    fsrs: { dueQueue: () => [] },
    agentEngine: () => t3Hub,
  } as unknown as BoardService;

  const t3Hub = {
    overview: async () => ({
      engine: { state: "connected" },
      canOperate: true,
      projects: [{ id: "proj-mb", title: "master-board" }],
      threads: [
        {
          id: "thread-alpha",
          title: "Frontend Polish",
          projectId: "proj-mb",
          projectName: "master-board",
          provider: "antigravity",
          status: "idle",
          working: false,
          waitingForApproval: false,
          archived: false,
        },
      ],
      providers: [],
    }),
    sendMessage: async (threadId: string, input: { text: string; dispatchMode?: string }) => {
      t3Sent.push({ threadId, text: input.text, dispatchMode: input.dispatchMode });
      return { ok: true, threadId, messageId: "m-1" };
    },
    createThread: async (input: { projectId: string; prompt: string; title?: string }) => {
      t3Created.push(input);
      return { ok: true, threadId: "thread-new-99" };
    },
  } as unknown as T3ThreadHub;

  const runtime: LeClickyRuntime = {
    config: {} as LeClickyRuntime["config"],
    meta: {} as LeClickyRuntime["meta"],
    realtime: { isReady: () => true, mintSession: async () => ({}) as never },
    tts: { speak: async () => ({}) as never },
    stt: { transcribe: async () => "" },
    models: {
      run: async (req) => {
        const chunks = opts?.streamChunks ?? [opts?.modelText ?? "Réponse directe."];
        let full = "";
        for (const ch of chunks) {
          full += ch;
          req.onStep?.({ id: "s1", label: "stream", status: "running", textDelta: ch });
        }
        return {
          provider: "antigravity",
          model: "gemini-4-neon-medium",
          text: full,
          durationMs: 12,
        };
      },
      status: async () => ({}) as never,
      ensureLocalWeights: async () => ({}) as never,
      streamChat: undefined as unknown as LeClickyRuntime["models"]["streamChat"],
    },
  };

  const app = new Hono();
  const observerRead = (c: { req: { query: (k: string) => string | undefined } }) => c.req.query("observer") === "1";
  const ownerOnly = (c: { req: { query: (k: string) => string | undefined; header: (k: string) => string | undefined }; json: (b: unknown, s: number) => Response }) => {
    if (observerRead(c)) return c.json({ error: "Observer mode is read-only.", code: "OBSERVER_READ_ONLY" }, 403);
    if (c.req.header("x-master-board-action") !== "local") return c.json({ error: "Local only", code: "INVALID_ORIGIN" }, 403);
    return null;
  };

  registerLeClickyApi(app, service, {
    getT3Hub: () => t3Hub,
    ownerOnly: ownerOnly as never,
    observerRead: observerRead as never,
    runtime,
  });

  const cleanup = () => {
    rmSync(dir, { recursive: true, force: true });
  };

  return {
    app,
    service,
    nativeDocuments,
    workWrites,
    roleMessages,
    roomMessages,
    t3Sent,
    t3Created,
    publishedPages,
    emittedPatches,
    getRecallCalls: () => recallCalls,
    cleanup,
  };
}

describe("Pillar 2 — Hey Clicky 100x Streaming, Choreography & Full Site Agency", () => {
  test("StreamFenceParser streams prose across split backticks and triggers clicky-tool MID-STREAM without leaking JSON", () => {
    const deltas: string[] = [];
    const timeline: string[] = [];
    const parser = new StreamFenceParser({
      onDelta: (t) => {
        deltas.push(t);
        timeline.push(`delta:${t}`);
      },
      onToolCall: (call) => {
        timeline.push(`tool:${call.tool}`);
      },
    });

    // Simulate tiny token chunks splitting ``` and clicky-tool across chunk boundaries
    const chunks = [
      "``",
      "`clicky-tool\n",
      '{"tool":"click_and_explain","label":"Clic Work Board","args":{"target":"Work Board","reason":"Ouvrir tes tâches"}}\n',
      "``",
      "`\n",
      "J'ai cliqué sur ",
      "**Work Board** ",
      "pour afficher tes tâches.\n",
      "```ts\nconst x = 1;\n```\n",
      "```clicky-draw\n",
      '{"targetText":"Work Board","style":"ring"}\n',
      "```",
    ];
    for (const ch of chunks) parser.push(ch);
    const out = parser.finish();

    assert.equal(out.toolCalls.length, 1);
    assert.equal(out.toolCalls[0]!.tool, "click_and_explain");
    assert.equal(out.toolCalls[0]!.args.target, "Work Board");

    // Tool MUST fire BEFORE explanation deltas start
    const toolIdx = timeline.findIndex((e) => e === "tool:click_and_explain");
    const firstDeltaIdx = timeline.findIndex((e) => e.startsWith("delta:J'ai"));
    assert.ok(toolIdx >= 0 && firstDeltaIdx > toolIdx, "tool should execute mid-stream before explanation prose");

    // Visible output keeps normal ```ts code block and excludes clicky-* raw JSON
    const combined = deltas.join("");
    assert.ok(combined.includes("**Work Board**"));
    assert.ok(combined.includes("const x = 1;"));
    assert.ok(!combined.includes("clicky-tool"));
    assert.ok(!combined.includes("clicky-draw"));
    assert.ok(!combined.includes('"target":"Work Board"'));
  });

  test("POST /api/leclicky/ask/stream enforces observer/origin guards, bodyCap, and streams action + delta + done SSE", async () => {
    assert.ok(bodyCap("/api/leclicky/ask/stream") > 65_536);

    const h = make100xHarness({
      streamChunks: [
        "```clicky-tool\n",
        '{"tool":"click_and_explain","label":"Clic sur Work Board","args":{"target":"Work Board","reason":"Voir tes tâches"}}\n',
        "```\n",
        "```clicky-tool\n",
        '{"tool":"create_ticket","label":"Ticket créé","args":{"title":"Tester le streaming Clicky","due":"today","project":"master-board"}}\n',
        "```\n",
        "J'ai ouvert Work Board ",
        "et créé le ticket.",
      ],
    });
    try {
      // Observer mode blocked (403)
      const obsRes = await h.app.request("/api/leclicky/ask/stream?observer=1", {
        method: "POST",
        headers: { "content-type": "application/json", "x-master-board-action": "local" },
        body: JSON.stringify({ question: "Clique sur Work Board" }),
      });
      assert.equal(obsRes.status, 403);

      // Missing local action header blocked (403)
      const noOriginRes = await h.app.request("/api/leclicky/ask/stream", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "Clique sur Work Board" }),
      });
      assert.equal(noOriginRes.status, 403);

      // Owner streaming request succeeds with SSE events
      const res = await h.app.request("/api/leclicky/ask/stream", {
        method: "POST",
        headers: { "content-type": "application/json", "x-master-board-action": "local" },
        body: JSON.stringify({ question: "Clique sur Work Board et crée un ticket", route: "/" }),
      });
      assert.equal(res.status, 200);
      assert.ok((res.headers.get("content-type") ?? "").includes("text/event-stream"));

      const events = parseSseEvents(await res.text());
      const types = events.map((e) => e.type);
      assert.ok(types.includes("status"));
      assert.ok(types.includes("action"));
      assert.ok(types.includes("delta"));
      assert.equal(types.at(-1), "done");

      // Verify both client choreography action AND server create_ticket executed
      const actionEvents = events.filter((e): e is Extract<LeClickyStreamEvent, { type: "action" }> => e.type === "action");
      assert.ok(actionEvents.some((e) => e.action.tool === "click_and_explain" && e.action.status === "client"));
      assert.ok(actionEvents.some((e) => e.action.tool === "create_ticket" && e.action.status === "done"));
      assert.equal(h.workWrites.length, 1);
      assert.equal(h.workWrites[0]!.title, "Tester le streaming Clicky");

      // Slim fast-path skipped unnecessary HippoRAG-2 recall for imperative click command
      assert.equal(shouldSkipKnowledgeRecall("Clique sur Work Board"), true);
      assert.equal(shouldSkipKnowledgeRecall("Explique comment marche HippoRAG-2 ?"), false);
      assert.equal(h.getRecallCalls(), 0);

      const doneEv = events.find((e): e is Extract<LeClickyStreamEvent, { type: "done" }> => e.type === "done")!;
      assert.equal(doneEv.response.answer, "J'ai ouvert Work Board et créé le ticket.");
    } finally {
      h.cleanup();
    }
  });

  test("Full site action tools: create_ticket, add_task, create_page, and message_agent via AgentEngine", async () => {
    const h = make100xHarness();
    try {
      const callTool = async (name: string, args: Record<string, unknown>) => {
        const res = await h.app.request("/api/leclicky/tool", {
          method: "POST",
          headers: { "content-type": "application/json", "x-master-board-action": "local" },
          body: JSON.stringify({ name, args }),
        });
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      };

      // 1. create_ticket + add_task
      const t1 = await callTool("create_ticket", { title: "Audit latence SSE", due: "tomorrow", project: "master-board", label: "perf" });
      assert.equal(t1.status, 200);
      assert.equal(t1.body.ok, true);
      assert.equal((t1.body.created as { project: string }).project, "Refonte La Régie");

      const t2 = await callTool("add_task", { title: "Vérifier dark mode", due: "today" });
      assert.equal(t2.status, 200);
      assert.equal(t2.body.ok, true);
      assert.equal(h.workWrites.length, 2);

      // 2. create_page (converts markdown headings + strips forbidden raw HTML safely)
      const blocks = markdownToNativeBlocks("## Contexte\nTexte <b>propre</b>.\n### Détails\n- Point 1\n![img](x.png)");
      assert.equal(blocks[0]!.type, "heading");
      assert.equal(blocks[1]!.type, "text");

      const pageRes = await callTool("create_page", {
        title: "Plan Streaming Clicky",
        lead: "Architecture temps réel SSE + outils.",
        markdown: "## Objectifs\nRéduire le TTFT sous 300 ms.\n### Mesures\nLatence mesurée localement.",
      });
      assert.equal(pageRes.status, 201);
      assert.equal(pageRes.body.ok, true);
      assert.equal(pageRes.body.id, "plan-streaming-clicky");
      assert.equal(pageRes.body.url, "/bibliotheque/plan-streaming-clicky?read=1");
      const storedDoc = h.nativeDocuments.get("plan-streaming-clicky");
      assert.ok(storedDoc.document.blocks.some((b) => b.type === "heading" && b.text === "Objectifs"));

      // 3. message_agent -> personal role, open Room, existing T3 thread by title, and new T3 thread
      const rCoach = await callTool("message_agent", { target: "coach", message: "Point rapide sur mes objectifs" });
      assert.equal(rCoach.status, 200);
      assert.equal(rCoach.body.kind, "role");
      assert.equal(h.roleMessages.length, 1);

      const rRoom = await callTool("message_agent", { target: "Architecture Sync", message: "Le streaming SSE est prêt" });
      assert.equal(rRoom.status, 200);
      assert.equal(rRoom.body.kind, "room");
      assert.equal(h.roomMessages.length, 1);

      const rThreadByTitle = await callTool("message_agent", { target: "Frontend Polish", message: "Peux-tu vérifier le CSS ?" });
      assert.equal(rThreadByTitle.status, 200);
      assert.equal(rThreadByTitle.body.kind, "t3_thread");
      assert.equal(rThreadByTitle.body.threadId, "thread-alpha");
      assert.equal(h.t3Sent.length, 1);

      const rNewThread = await callTool("message_agent", { target: "new", project: "master-board", title: "Bench SSE", message: "Lance un profilage" });
      assert.equal(rNewThread.status, 200);
      assert.equal(rNewThread.body.action, "created");
      assert.equal(h.t3Created.length, 1);
    } finally {
      h.cleanup();
    }
  });

  test("Privacy guard blocks sending private/career pages or private words to non-private agents", async () => {
    setPrivateWords({ words: ["SecretCorp"], phrases: [], allow: [] });
    const h = make100xHarness();
    try {
      const callTool = async (name: string, args: Record<string, unknown>) => {
        const res = await h.app.request("/api/leclicky/tool", {
          method: "POST",
          headers: { "content-type": "application/json", "x-master-board-action": "local" },
          body: JSON.stringify({ name, args }),
        });
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      };

      // 1. zephyr page -> T3 thread BLOCKED (403 PRIVACY_BLOCKED)
      const blockedCareer = await callTool("message_agent", {
        target: "thread-alpha",
        message: "Résume cette page",
        sourcePageId: "zephyr-secret-page",
      });
      assert.equal(blockedCareer.status, 403);
      assert.equal(blockedCareer.body.code, "PRIVACY_BLOCKED");
      assert.equal(h.t3Sent.length, 0);

      // 2. Private-space catalogue entry -> Room BLOCKED
      const blockedSpace = await callTool("message_agent", {
        target: "Architecture Sync",
        message: "Partage le résumé",
        sourcePageId: "private-space-doc",
      });
      assert.equal(blockedSpace.status, 403);
      assert.equal(blockedSpace.body.code, "PRIVACY_BLOCKED");
      assert.equal(h.roomMessages.length, 0);

      // 3. Configured private word in prompt -> tutor / ask_thread BLOCKED
      const blockedWord = await callTool("message_agent", {
        target: "tutor",
        message: "Prepare my SecretCorp zephyr notes",
      });
      assert.equal(blockedWord.status, 403);
      assert.equal(blockedWord.body.code, "PRIVACY_BLOCKED");

      const blockedAskThread = await callTool("ask_thread", {
        threadId: "thread-alpha",
        message: "Check SecretCorp details",
      });
      assert.equal(blockedAskThread.status, 403);
      assert.equal(blockedAskThread.body.code, "PRIVACY_BLOCKED");

      // Regression #33-1: ask_thread with threadId="coach" MUST NOT bypass privacy guard
      const blockedCoachThreadId = await callTool("ask_thread", {
        threadId: "coach",
        message: "Check SecretCorp details",
        sourcePageId: "zephyr-secret-page",
      });
      assert.equal(blockedCoachThreadId.status, 403);
      assert.equal(blockedCoachThreadId.body.code, "PRIVACY_BLOCKED");
      assert.equal(h.t3Sent.length, 0);

      // Regression #33-1b: missing personalAgents returns 503 for coach instead of falling through to Room/T3
      const savedPersonalAgents = (h.service as unknown as Record<string, unknown>).personalAgents;
      (h.service as unknown as Record<string, unknown>).personalAgents = undefined;
      try {
        const missingPersonal = await callTool("message_agent", {
          target: "coach",
          message: "Review SecretCorp options",
          sourcePageId: "zephyr-secret-page",
        });
        assert.equal(missingPersonal.status, 503);
        assert.equal(h.t3Sent.length, 0);
        assert.equal(h.roomMessages.length, 0);
      } finally {
        (h.service as unknown as Record<string, unknown>).personalAgents = savedPersonalAgents;
      }

      // 4. Personal coach IS allowed on private context; public page -> T3 IS allowed
      const verdictCoach = await checkAgentDispatchPrivacy(h.service, {
        target: "coach",
        message: "Review SecretCorp options",
        sourcePageId: "zephyr-secret-page",
      });
      assert.equal(verdictCoach.allowed, true);

      const allowedPublic = await callTool("message_agent", {
        target: "thread-alpha",
        message: "Audit this public guide",
        sourcePageId: "public-guide",
      });
      assert.equal(allowedPublic.status, 200);
      assert.equal(h.t3Sent.length, 1);
    } finally {
      setPrivateWords(emptyPrivateWords());
      h.cleanup();
    }
  });

  test("edit_or_visualize_artifact edits native passages atomically AND injects interactive charts into native docs & HTML pages", async () => {
    const h = make100xHarness();
    try {
      // Seed a real native document
      const created = h.nativeDocuments.handle(
        {
          action: "publish",
          id: "bench-doc",
          title: "Latency Benchmark",
          project: "none",
          purpose: "explain",
          origin: "work",
          document: {
            schema: "master-board.document/1",
            lang: "fr",
            blocks: [
              { type: "heading", id: "sec-1", level: 2, text: "Résultats" },
              { type: "text", id: "p-1", markdown: "La latence actuelle est de 420 ms avant streaming." },
            ],
          },
        },
        { provider: "gemini", sessionId: "test" },
      ) as { id: string; revision: string };

      const callTool = async (name: string, args: Record<string, unknown>) => {
        const res = await h.app.request("/api/leclicky/tool", {
          method: "POST",
          headers: { "content-type": "application/json", "x-master-board-action": "local" },
          body: JSON.stringify({ name, args }),
        });
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      };

      // 1. Stale revision is strictly rejected (409 DOCUMENT_STALE)
      const staleEdit = await callTool("edit_or_visualize_artifact", {
        mode: "edit",
        pageId: "bench-doc",
        store: "artifact",
        expectedRevision: "0".repeat(64),
        quote: "latence actuelle",
        afterText: "Nouvelle version.",
      });
      assert.equal(staleEdit.status, 409);
      assert.equal(staleEdit.body.code, "DOCUMENT_STALE");

      // 2. Valid edit rewrites the native block atomically and advances revision
      const editRes = await callTool("edit_or_visualize_artifact", {
        mode: "edit",
        pageId: "bench-doc",
        store: "artifact",
        expectedRevision: created.revision,
        quote: "latence actuelle",
        afterText: "La latence passe sous 180 ms grâce au streaming SSE.",
      });
      assert.equal(editRes.status, 200);
      assert.equal(editRes.body.ok, true);
      assert.equal(editRes.body.blockId, "p-1");
      const revAfterEdit = String(editRes.body.revision);
      assert.notEqual(revAfterEdit, created.revision);

      // 3. Visualize mode injects a real native `interactive` chart block (zero CDN, XSS-safe, balanced scripts)
      const vizRes = await callTool("edit_or_visualize_artifact", {
        mode: "visualize",
        pageId: "bench-doc",
        store: "artifact",
        expectedRevision: revAfterEdit,
        afterBlockId: "p-1",
        chartSpec: {
          kind: "bar",
          title: "Latence TTFT <Avant / Après>",
          labels: ["Avant", "Après SSE"],
          series: [{ name: "TTFT", values: [420, 140] }],
          unit: "ms",
        },
      });
      assert.equal(vizRes.status, 201);
      assert.equal(vizRes.body.ok, true);
      assert.equal(vizRes.body.kind, "document");
      assert.ok(String(vizRes.body.entry).startsWith("assets/clicky-viz-"));

      const updatedDoc = h.nativeDocuments.get("bench-doc");
      const interactiveBlock = updatedDoc.document.blocks.find((b) => b.type === "interactive");
      assert.ok(interactiveBlock, "native document should contain inserted interactive block");

      // Check chart HTML safety (including series/label XSS escaping & remote tag stripping)
      const chartHtml = buildInteractiveChartHtml({
        kind: "line",
        title: 'Test <script>alert(1)</script>',
        labels: ['<img src=x onerror=alert(1)>', "T2"],
        series: [{ name: '<svg onload=alert(1)>', values: [1, 2] }],
      });
      assert.equal(hasBalancedScripts(chartHtml), true);
      assert.ok(!chartHtml.includes("<script>alert(1)</script>"));
      assert.ok(chartHtml.includes("function esc(s)"));
      assert.ok(chartHtml.includes("createTextNode(s.name)"));
      const wrapped = wrapStandaloneInteractiveHtml(
        '<script src="https://evil.example/x.js">bad()</script><img src="https://evil.example/p.png"><p>Safe</p>',
        "Safe",
      );
      assert.ok(!wrapped.includes("evil.example"));
      assert.ok(wrapped.includes("<p>Safe</p>"));

      // 4. Visualize mode on HTML page publishes v+1 with inserted interactive chart section
      const htmlViz = await callTool("edit_or_visualize_artifact", {
        mode: "visualize",
        pageId: "bench-html",
        store: "page",
        domId: "sec-bench",
        chartSpec: {
          kind: "compare",
          title: "Comparaison CPU vs GPU",
          labels: ["CPU", "GPU"],
          series: [{ name: "ms", values: [420, 45] }],
          unit: "ms",
        },
      });
      assert.equal(htmlViz.status, 201);
      assert.equal(htmlViz.body.kind, "page");
      assert.equal(htmlViz.body.version, 2);
      assert.equal(h.publishedPages.length, 1);
      assert.ok(h.publishedPages[0]!.html.includes("Comparaison CPU vs GPU"));

      // Regression #33-2: HTML page visualize & edit strip remote paired/self-closing tags + handle missing pageId cleanly (404)
      const sanitizedViz = await callTool("edit_or_visualize_artifact", {
        mode: "visualize",
        pageId: "bench-html",
        store: "page",
        domId: "sec-bench",
        html: '<section id="v2"><script src="https://evil.example/a.js"/><iframe src="https://evil.example/f"/><div>Safe Viz</div></section>',
      });
      assert.equal(sanitizedViz.status, 201);
      assert.ok(!h.publishedPages.at(-1)!.html.includes("evil.example"));
      assert.ok(h.publishedPages.at(-1)!.html.includes("Safe Viz"));

      const sanitizedEdit = await callTool("edit_or_visualize_artifact", {
        mode: "edit",
        pageId: "bench-html",
        store: "page",
        domId: "sec-bench",
        patchHtml: '<section id="sec-bench"><script src="https://evil.example/b.js">x()</script><p>Clean Edit</p></section>',
      });
      assert.equal(sanitizedEdit.status, 200);
      assert.ok(!h.publishedPages.at(-1)!.html.includes("evil.example"));
      assert.ok(h.publishedPages.at(-1)!.html.includes("Clean Edit"));

      const missingPageViz = await callTool("edit_or_visualize_artifact", {
        mode: "visualize",
        pageId: "missing-page",
        store: "page",
        chartSpec: { kind: "bar", title: 42 as unknown as string, subtitle: null as unknown as string, labels: ["A"], series: [{ name: "S", values: [1] }] },
      });
      assert.equal(missingPageViz.status, 404);
      assert.equal(missingPageViz.body.ok, false);

      const missingPageEdit = await callTool("edit_or_visualize_artifact", {
        mode: "edit",
        pageId: "missing-page",
        store: "page",
        afterText: "Updated",
      });
      assert.equal(missingPageEdit.status, 404);
      assert.equal(missingPageEdit.body.ok, false);
    } finally {
      h.cleanup();
    }
  });

  test("Regression #33-3: fence-only streamed response executes server tool strictly ONCE without fallback duplication", async () => {
    const h = make100xHarness({
      streamChunks: [
        "```clicky-tool\n",
        '{"tool":"create_ticket","label":"Ticket unique","args":{"title":"Pas de doublon","due":"today"}}\n',
        "```",
      ],
    });
    try {
      const res = await h.app.request("/api/leclicky/ask/stream", {
        method: "POST",
        headers: { "content-type": "application/json", "x-master-board-action": "local" },
        body: JSON.stringify({ question: "Crée un ticket Pas de doublon" }),
      });
      assert.equal(res.status, 200);
      const events = parseSseEvents(await res.text());
      assert.equal(h.workWrites.length, 1, "server tool must execute strictly once, not twice");
      assert.equal(events.at(-1)?.type, "done");
    } finally {
      h.cleanup();
    }
  });

  test("clickySpotlightStore supports optimistic streaming messages and live action chip updates", () => {
    clickySpotlightStore.clearMessages();
    const m = clickySpotlightStore.pushMessage({
      role: "assistant",
      text: "",
      via: "text",
      streaming: true,
      statusLabel: "Lecture du contexte…",
      actions: [],
    });
    assert.equal(clickySpotlightStore.getSnapshot().messages.length, 1);
    assert.equal(m.streaming, true);

    clickySpotlightStore.updateMessage(m.id, (prev) => ({
      ...prev,
      text: prev.text + "Premier token ",
      statusLabel: undefined,
      actions: [{ id: "a1", tool: "click_and_explain", label: "Clic Work Board", status: "client" }],
    }));
    clickySpotlightStore.updateMessage(m.id, (prev) => ({
      ...prev,
      text: prev.text + "finalisé.",
      streaming: false,
    }));

    const latest = clickySpotlightStore.getSnapshot().messages[0]!;
    assert.equal(latest.text, "Premier token finalisé.");
    assert.equal(latest.streaming, false);
    assert.equal(latest.actions?.length, 1);
    assert.equal(latest.actions?.[0]!.tool, "click_and_explain");
    clickySpotlightStore.clearMessages();
  });
});
