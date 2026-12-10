import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import type { LeClickyRuntime } from "@leclicky/server";
import { registerLeClickyApi } from "../server/leclicky-api";
import { PageNotes } from "../server/page-notes";
import { PAGE_NOTES } from "../server/page-notes-script";
import type { BoardService } from "../server/service";
import type { T3ThreadHub } from "../server/t3-threads";
import { parseRoute } from "../src/router";
import { clickySpotlightStore } from "../src/lib/clickySpotlightStore";

function makeOpenPageApp() {
  const pageNotes = new PageNotes(new DatabaseSync(":memory:"));
  const runtime = {
    config: {},
    meta: {},
    realtime: { isReady: () => false, mintSession: async () => { throw new Error("off"); } },
    tts: { speak: async () => { throw new Error("off"); } },
    stt: { transcribe: async () => "" },
    models: {
      run: async () => { throw new Error("off"); },
      status: async () => ({ defaultProvider: "antigravity", providers: [] }),
      ensureLocalWeights: async () => ({ ok: true }),
    },
  } as unknown as LeClickyRuntime;

  const service = {
    pageNotes,
    catalogue: {
      read: async () => ({
        entries: [
          { id: "mon-profil", title: "Mon profil", store: "artifact", folderPath: "Guides", project: "master-board" },
          { id: "vlm-course", title: "Vision Language Models", store: "course", folderPath: "Cours", project: null },
          { id: "gpu-bench-html", title: "GPU Benchmark Visualizer", store: "page", folderPath: "Benchmarks", project: null },
          { id: "archived-doc", title: "Mon profil archivé", store: "artifact", archivedAt: "2026-11-01T00:00:00Z" },
        ],
      }),
    },
    workProjectsWithCounts: () => ({
      projects: [
        { slug: "master-board", title: "La Régie" },
        { slug: "edge-radar", title: "Edge Radar EO/IR" },
      ],
    }),
    workBoardSnapshot: async () => ({
      rows: [
        { id: "task-711", title: "Refondre Clicky Spotlight", domain: "master-board", state: "doing" },
        { id: "task-old", title: "Refondre Clicky Spotlight ancien", domain: "master-board", state: "done" },
      ],
    }),
    notes: {
      snapshot: () => ({
        notes: [
          { id: "note-42", text: "Checklist démo investisseurs\nPoints clés GPU & latence" },
        ],
      }),
    },
    rooms: {
      list: () => [
        { id: "room-arch", title: "Architecture Clicky", status: "open" },
        { id: "room-closed", title: "Architecture Clicky fermé", status: "closed" },
      ],
    },
  } as unknown as BoardService;

  const t3Hub = {
    overview: async () => ({
      threads: [
        { id: "t3-thread-99", title: "Optimisation WebRTC temps réel", projectName: "leclicky" },
      ],
    }),
  } as unknown as T3ThreadHub;

  const app = new Hono();
  registerLeClickyApi(app, service, {
    runtime,
    getT3Hub: () => t3Hub,
    ownerOnly: (() => null) as never,
    observerRead: (() => false) as never,
  });
  return app;
}

async function callOpenPage(app: Hono, args: Record<string, unknown>) {
  const res = await app.request("/api/leclicky/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "open_page", args }),
  });
  assert.equal(res.status, 200);
  return (await res.json()) as { ok: boolean; url?: string; title?: string; kind?: string; error?: string; alternatives?: unknown[] };
}

test("open_page resolves every entity type to a valid non-missing Board route", async () => {
  const app = makeOpenPageApp();

  const cases: Array<{ query: string; kind?: string; expectedUrl: string; expectedView: string }> = [
    { query: "Mon profil", expectedUrl: "/bibliotheque/mon-profil?read=1", expectedView: "library" },
    { query: "Vision Language Models", kind: "course", expectedUrl: "/cours/vlm-course", expectedView: "courses" },
    { query: "GPU Benchmark Visualizer", expectedUrl: "/artifacts/gpu-bench-html", expectedView: "artifacts" },
    { query: "Edge Radar", kind: "project", expectedUrl: "/projects/edge-radar", expectedView: "tickets" },
    { query: "Refondre Clicky Spotlight", kind: "ticket", expectedUrl: "/work/item/task-711", expectedView: "workItem" },
    { query: "Checklist démo investisseurs", kind: "note", expectedUrl: "/notes/note-42", expectedView: "notes" },
    { query: "Architecture Clicky", kind: "room", expectedUrl: "/agents/rooms?room=room-arch", expectedView: "agents" },
    { query: "Architecture Clicky", kind: "thread", expectedUrl: "/agents/rooms?room=room-arch", expectedView: "agents" },
    { query: "Optimisation WebRTC", kind: "thread", expectedUrl: "/t3?thread=t3-thread-99", expectedView: "t3Studio" },
  ];

  for (const tc of cases) {
    const out = await callOpenPage(app, { query: tc.query, ...(tc.kind ? { kind: tc.kind } : {}) });
    assert.equal(out.ok, true, `Expected match for ${tc.query}, got ${JSON.stringify(out)}`);
    assert.equal(out.url, tc.expectedUrl, `Unexpected URL for ${tc.query}`);
    const parsed = parseRoute(out.url!);
    assert.equal(parsed.view, tc.expectedView, `Route ${out.url} parsed to ${parsed.view} instead of ${tc.expectedView}`);
  }

  const miss = await callOpenPage(app, { query: "introuvable xyz 9999" });
  assert.equal(miss.ok, false);

  // Punctuation-only query must never match an arbitrary document
  const punct = await callOpenPage(app, { query: "???", kind: "any" });
  assert.equal(punct.ok, false);

  // kind:"document" must not leak courses
  const courseAsDoc = await callOpenPage(app, { query: "Vision Language Models", kind: "document" });
  assert.equal(courseAsDoc.ok, false);
});

test("clickySpotlightStore keeps zero chrome at rest and cleanly summons/dismisses", () => {
  clickySpotlightStore.dismiss();
  assert.equal(clickySpotlightStore.getSnapshot().open, false);
  assert.equal(clickySpotlightStore.getSnapshot().caption, "");

  clickySpotlightStore.summon({ startVoice: false });
  assert.equal(clickySpotlightStore.getSnapshot().open, true);

  clickySpotlightStore.setCaption("Clicky prêt", "normal", 0);
  assert.equal(clickySpotlightStore.getSnapshot().caption, "Clicky prêt");

  clickySpotlightStore.dismiss();
  assert.equal(clickySpotlightStore.getSnapshot().open, false);
  assert.equal(clickySpotlightStore.getSnapshot().caption, "");
  assert.equal(clickySpotlightStore.getSnapshot().micLevel, 0);

  clickySpotlightStore.setVoiceState("listening");
  assert.equal(clickySpotlightStore.getSnapshot().open, true);
  assert.equal(clickySpotlightStore.getSnapshot().voiceState, "listening");

  clickySpotlightStore.setVoiceState("disconnected");
  clickySpotlightStore.dismiss();
  assert.equal(clickySpotlightStore.getSnapshot().open, false);
});

test("iframe page-notes script uses viewport bounds, weak-quote guards and ephemeral ink", () => {
  const script = PAGE_NOTES;
  assert.match(script, /ratio < 0\.85/);
  assert.match(script, /master-board:clicky-fade/);
  assert.match(script, /keepPrevious === true/);
  assert.match(script, /isWeakQuote/);
  assert.match(script, /viewportTop/);
  assert.match(script, /viewportBottom/);
  assert.match(script, /e\.key !== 'Escape'/);
  assert.match(script, /w\.length >= 3/);
  assert.doesNotMatch(script, /\binkSvg\b/);
  assert.doesNotMatch(script, /45000/);
});
