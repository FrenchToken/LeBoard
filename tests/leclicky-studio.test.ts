import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { LeClickyRuntime } from "@leclicky/server";
import { applyHtmlElementPatch, extractHtmlFragment, extractMetaAndHtml, hasBalancedScripts } from "../server/leclicky-patch";
import { registerLeClickyApi } from "../server/leclicky-api";
import { PAGE_NOTES } from "../server/page-notes-script";
import { PageStore } from "../server/page-store";
import type { BoardService } from "../server/service";
import type { T3ThreadHub } from "../server/t3-threads";

const SAMPLE_HTML = `<!doctype html>
<html lang="fr">
<head><title>Distill Gate</title></head>
<body>
<main>
  <h1>Notre projet distill-gate</h1>
  <div class="tldr" id="sec-tldr">
    <div class="inner"><strong>L'idée :</strong> <span>professeur vers élève</span></div>
  </div>
  <h2>Température de distillation</h2>
  <p>La température T=2.0 adoucit la distribution du Teacher afin que le Student capte la similarité entre classes proches.</p>
  <table>
    <thead><tr><th>Étape</th><th>Qui</th></tr></thead>
    <tbody><tr><td>Perte KL + T</td><td>Toi</td></tr></tbody>
  </table>
</main>
</body>
</html>`;

test("applyHtmlElementPatch replaces nested block by domId cleanly", () => {
  const res = applyHtmlElementPatch(SAMPLE_HTML, {
    domId: "sec-tldr",
    patchHtml: '<section id="mbp-1">Nouveau TLDR interactif</section>',
    mode: "replace_element",
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.matchedBy, "domId");
  assert.match(res.html, /Nouveau TLDR interactif/);
  assert.doesNotMatch(res.html, /professeur vers élève/);
  // Rest of page preserved verbatim
  assert.match(res.html, /La température T=2\.0 adoucit/);
  assert.match(res.html, /Perte KL \+ T/);
});

test("applyHtmlElementPatch strips runtime data-mb-el attributes and matches exact HTML", () => {
  const res = applyHtmlElementPatch(SAMPLE_HTML, {
    originalHtml:
      '<p data-mb-el="mb-el-4" data-mb-clicky-mark="">La température T=2.0 adoucit la distribution du Teacher afin que le Student capte la similarité entre classes proches.</p>',
    patchHtml: '<section id="mbp-2">Slider T interactif</section>',
    mode: "replace_element",
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.matchedBy, "exactHtml");
  assert.match(res.html, /Slider T interactif/);
  assert.doesNotMatch(res.html, /adoucit la distribution/);
});

test("applyHtmlElementPatch falls back to balanced tagAndText match and supports insert_after", () => {
  const res = applyHtmlElementPatch(SAMPLE_HTML, {
    originalText: "Perte KL + T Toi",
    originalHtml: "<table><tr><td>Perte KL + T</td></tr></table>",
    patchHtml: '<section id="mbp-3">Figure ajoutée après table</section>',
    mode: "insert_after",
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.matchedBy, "tagAndText");
  assert.match(res.html, /<\/table>\s*<section id="mbp-3">Figure ajoutée après table<\/section>/);
});

test("extractMetaAndHtml parses JSON header + fenced HTML cleanly", () => {
  const raw = [
    "```json",
    '{"title":"Effet de T","changeTitle":"Slider T interactif","summary":"Remplace le texte par un slider T."}',
    "```",
    "```html",
    '<section id="mbp-demo"><style>#mbp-demo{color:inherit}</style><svg></svg></section>',
    "```",
  ].join("\n");
  const parsed = extractMetaAndHtml(raw);
  assert.equal(parsed.title, "Effet de T");
  assert.equal(parsed.changeTitle, "Slider T interactif");
  assert.equal(parsed.summary, "Remplace le texte par un slider T.");
  assert.match(parsed.html, /^<section id="mbp-demo">/);
  assert.equal(extractHtmlFragment("<html><head><style>.a{}</style></head><body><div>Hi</div></body></html>"), "<style>.a{}</style>\n<div>Hi</div>");
  assert.equal(extractHtmlFragment("<html><body><style>.a{}</style><div>Hi</div></body></html>"), "<style>.a{}</style><div>Hi</div>");
});

test("HTTP /api/leclicky/explorable, /patch-element and /patch-commit publish real v+1 in PageStore", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mb-clicky-studio-"));
  try {
    const pages = new PageStore(dir);
    pages.publish(
      {
        id: "demo-distill",
        title: "Distill Gate Demo",
        html: SAMPLE_HTML,
        project: "none",
        purpose: "explain",
        origin: "work",
        topics: ["training"],
      },
      { provider: "gemini", sessionId: "test", path: null },
    );

    const fakeRuntime = {
      config: {} as LeClickyRuntime["config"],
      meta: {} as LeClickyRuntime["meta"],
      models: {
        run: async ({ prompt }: { prompt: string }) => {
          if (prompt.includes("Mode de patch")) {
            return {
              text: [
                "```json",
                '{"changeTitle":"Slider T interactif","summary":"Remplace le paragraphe T=2.0 par un simulateur live."}',
                "```",
                "```html",
                '<section id="mbp-live-1" data-mb-step="mbp-live-1"><h3>Simulateur T</h3><input type="range" min="0.5" max="4" value="2" /></section>',
                "```",
              ].join("\n"),
              provider: "openai",
              model: "gpt-5.4-mini",
            };
          }
          return {
            text: [
              "```json",
              '{"title":"Distillation interactive","subtitle":"Bouge T pour voir les probabilités","caption":"T=2 révèle les classes proches."}',
              "```",
              "```html",
              '<div><svg viewBox="0 0 200 80"><path d="M10 40 L190 40" stroke="var(--accent)"/></svg><input type="range" min="0.5" max="4" value="2"/></div>',
              "```",
            ].join("\n"),
            provider: "openai",
            model: "gpt-5.4-mini",
          };
        },
      },
    } as unknown as LeClickyRuntime;

    const fakeService = {
      pages,
      knowledgeRecall: { recall: () => ({ query: "", hits: [] }) },
    } as unknown as BoardService;

    const app = new Hono();
    registerLeClickyApi(app, fakeService, {
      getT3Hub: () => ({} as T3ThreadHub),
      ownerOnly: () => null,
      observerRead: () => false,
      runtime: fakeRuntime,
    });

    // 1. Voie 1 — Explorable
    const expRes = await app.request("/api/leclicky/explorable", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        goal: "Montre l'effet de la température T sur softmax",
        pageId: "demo-distill",
        theme: "dark",
      }),
    });
    assert.equal(expRes.status, 200);
    const expJson = (await expRes.json()) as { ok: boolean; html: string; title: string };
    assert.equal(expJson.ok, true);
    assert.equal(expJson.title, "Distillation interactive");
    assert.match(expJson.html, /<input type="range"/);
    // Page version untouched (Voie 1 invariant!)
    assert.equal(pages.get("demo-distill").latest.version, 1);

    // 2. Voie 2 — Synthesize patch
    const patchRes = await app.request("/api/leclicky/patch-element", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        pageId: "demo-distill",
        pageVersion: 1,
        originalText: "La température T=2.0 adoucit la distribution du Teacher",
        goal: "Remplace ce paragraphe par un simulateur T interactif",
        mode: "replace_element",
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as { ok: boolean; patchHtml: string; summary: string; changeTitle: string };
    assert.equal(patchJson.ok, true);
    assert.equal(patchJson.changeTitle, "Slider T interactif");
    assert.match(patchJson.patchHtml, /Simulateur T/);

    // 3. Voie 2 — Commit v+1
    const commitRes = await app.request("/api/leclicky/patch-commit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        pageId: "demo-distill",
        baseVersion: 1,
        originalHtml:
          "<p>La température T=2.0 adoucit la distribution du Teacher afin que le Student capte la similarité entre classes proches.</p>",
        originalText: "La température T=2.0 adoucit la distribution du Teacher",
        patchHtml: patchJson.patchHtml,
        mode: "replace_element",
        summary: patchJson.summary,
      }),
    });
    assert.equal(commitRes.status, 200);
    const commitJson = (await commitRes.json()) as { ok: boolean; version: number; changed: boolean };
    assert.equal(commitJson.ok, true);
    assert.equal(commitJson.version, 2);
    assert.equal(commitJson.changed, true);

    const updatedHtml = pages.html("demo-distill", 2).toString("utf8");
    assert.match(updatedHtml, /Simulateur T/);
    assert.match(updatedHtml, /Notre projet distill-gate/);
    assert.match(updatedHtml, /Perte KL \+ T/);
    // v1 still preserved intact for rollback / ReadSince diff!
    assert.match(pages.html("demo-distill", 1).toString("utf8"), /La température T=2\.0 adoucit/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extractHtmlFragment strips unclosed fences and preserves JS backticks cleanly", () => {
  const unclosed = "```json\n{\"title\":\"Demo\"}\n```\n```html\n<div>Hi</div><script>const x = 1;</script>";
  const parsed = extractMetaAndHtml(unclosed);
  assert.equal(parsed.title, "Demo");
  assert.equal(parsed.html.includes("```"), false);
  assert.equal(hasBalancedScripts(parsed.html), true);

  const truncated = "<div>Hi</div><script>const x = 1;";
  assert.equal(hasBalancedScripts(truncated), false);

  const rawWithFence = "```html\n<div>Ok</div><script>const s = `val ${1+1}`;</script>\n```";
  const clean = extractHtmlFragment(rawWithFence);
  assert.equal(clean.includes("```"), false);
  assert.equal(clean.includes("val ${1+1}"), true);
});

test("POST /api/leclicky/living-paper returns structured Living Paper spec and PAGE_NOTES includes cumulative DOM ink", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mb-lp-test-"));
  try {
    const pages = new PageStore(join(dir, "pages"));
    pages.publish(
      {
        id: "meridian-map",
        title: "Benchmark Meridian AI",
        project: "none",
        purpose: "decide",
        origin: "work",
        reason: "asked",
        html: "<!doctype html><html><body><main><h1>mAP</h1><p>Le score standard s’appelle la <strong>mAP</strong>. On regarde surtout <strong>mAP@50</strong> et <strong>mAP@50-95</strong>.</p></main></body></html>",
      },
      { provider: "gemini", sessionId: "test-lp", path: null },
    );

    const app = new Hono();
    const fakeService = {
      pages,
      knowledgeRecall: { recall: () => ({ query: "", hits: [] }) },
    } as unknown as BoardService;
    const fakeRuntime = {
      config: {} as LeClickyRuntime["config"],
      meta: {} as LeClickyRuntime["meta"],
      models: {
        run: async () => ({
          provider: "mock",
          model: "mock-flash",
          text: JSON.stringify({
            kicker: "score de détection",
            title: "De la précision à la mAP",
            prCurve: {
              xLabel: "Rappel",
              yLabel: "Précision",
              areaLabel: "AP",
              detections: [
                { label: "Drone #1", score: 0.94, correct: true },
                { label: "Drone #2", score: 0.86, correct: false },
                { label: "Drone #3", score: 0.72, correct: true },
              ],
            },
            formulas: [
              "Précision = bonnes détections ÷ détections",
              "Rappel = objets retrouvés ÷ objets présents",
              "mAP = moyenne des AP par classe",
            ],
            challenge: "Clique une détection pour voir la courbe PR recalculer.",
          }),
        }),
      },
    } as unknown as LeClickyRuntime;

    registerLeClickyApi(app, fakeService, {
      getT3Hub: () => ({} as T3ThreadHub),
      ownerOnly: () => null,
      observerRead: () => false,
      runtime: fakeRuntime,
    });

    const res = await app.request("/api/leclicky/living-paper", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        goal: "Explique mAP@50 vs mAP@50-95",
        title: "De la précision à la mAP",
        pageId: "meridian-map",
        includePhotos: false,
      }),
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as { ok: boolean; spec: { title: string; prCurve?: { detections: unknown[] }; formulas?: string[] } };
    assert.equal(json.ok, true);
    assert.equal(json.spec.title, "De la précision à la mAP");
    assert.equal(json.spec.prCurve?.detections.length, 3);
    assert.equal(json.spec.formulas?.length, 3);

    // Cumulative DOM Living Ink is embedded in PAGE_NOTES (Range.getClientRects + hand-drawn SVG overlay)
    assert.match(PAGE_NOTES, /data-mb-clicky-ink/);
    assert.match(PAGE_NOTES, /findTextRangeRects/);
    assert.match(PAGE_NOTES, /keepPrevious/);
    // Sandboxed iframe live JPEG capture + active state + interaction ping are embedded and syntactically valid
    assert.match(PAGE_NOTES, /master-board:clicky-capture/);
    assert.match(PAGE_NOTES, /master-board:clicky-capture-result/);
    assert.match(PAGE_NOTES, /master-board:clicky-interaction/);
    const scriptMatch = PAGE_NOTES.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, "PAGE_NOTES should contain a <script> block");
    assert.doesNotThrow(() => new Function(scriptMatch![1]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("LeClicky navigation context + Work/Tickets/Agents tools work end-to-end", async () => {
  const todayIso = new Date().toISOString().slice(0, 10);
  const rows: Array<{
    id: string;
    title: string;
    state: "todo" | "in-progress" | "done";
    due: string | null;
    domain: string | null;
    projectId: string | null;
    owner: { name: string } | null;
    revision: number;
  }> = [
    {
      id: "work-1",
      title: "Finir le benchmark EO/IR",
      state: "todo",
      due: todayIso,
      domain: "meridian",
      projectId: "proj-1",
      owner: { name: "Owner" },
      revision: 1,
    },
  ];
  const roleMessages: Array<{ role: string; text: string }> = [];
  const roomMessages: Array<{ roomId: string; text: string }> = [];

  const fakeService = {
    notes: {},
    workspaceView: { invalidate: () => undefined },
    payloads: { invalidate: () => undefined },
    workBoardSnapshot: async () => ({ rows }),
    workProjectsWithCounts: () => ({
      projects: [
        { id: "proj-1", slug: "meridian", title: "Meridian AI", archived: false },
      ],
    }),
    workBoard: {
      write: (input: { action: string; id?: string; title?: string; due?: string | null; state?: "todo" | "in-progress" | "done"; projectId?: string }) => {
        if (input.action === "create") {
          const created = {
            id: `work-${rows.length + 1}`,
            title: input.title ?? "",
            state: "todo" as const,
            due: input.due ?? null,
            domain: null,
            projectId: input.projectId ?? null,
            owner: null,
            revision: 1,
          };
          rows.push(created);
          return created;
        }
        const found = rows.find((r) => r.id === input.id);
        if (!found) throw new Error("NOT_FOUND");
        if (input.state) found.state = input.state;
        if (input.title) found.title = input.title;
        if (input.due !== undefined) found.due = input.due;
        found.revision += 1;
        return found;
      },
    },
    requestsForPage: async () => ({ requests: [] }),
    calendar: {
      snapshot: async () => ({
        events: [
          { title: "Standup Meridian", start: `${todayIso}T10:00:00Z`, end: `${todayIso}T10:30:00Z`, allDay: false },
        ],
      }),
    },
    mainAgents: {
      snapshot: () => ({
        entries: [
          { id: "main-coach", label: "Coach", provider: "claude", backing: { kind: "role", role: "coach" } },
          { id: "main-tutor", label: "Tutor", provider: "claude", backing: { kind: "role", role: "tutor" } },
        ],
      }),
    },
    personalAgents: {
      all: () => [
        { role: "coach", status: "idle", enabled: true },
        { role: "tutor", status: "idle", enabled: true },
        { role: "editor", status: "idle", enabled: true },
      ],
      snapshot: (role: string) => ({ role, status: "idle", enabled: true }),
      humanMessage: (role: string, payload: { requestId: string; text: string }) => {
        roleMessages.push({ role, text: payload.text });
        return { id: payload.requestId, queued: true };
      },
    },
    roleHistory: async () => ({
      messages: [{ role: "assistant", text: "Priorité du matin : finir le benchmark.", createdAt: new Date().toISOString() }],
    }),
    rooms: {
      list: () => [
        { id: "room-1", title: "Architecture Clicky", status: "open", messageCount: 2, members: [{ name: "Coach" }] },
      ],
      detail: () => ({
        messages: [
          {
            seq: 1,
            id: "m1",
            roomId: "room-1",
            from: { kind: "owner" },
            kind: "chat",
            text: "On améliore la nav",
            mentions: [],
            createdAt: new Date().toISOString(),
            requestId: "r1",
            wakes: [],
          },
        ],
      }),
      post: (roomId: string, payload: { requestId: string; text: string }) => {
        roomMessages.push({ roomId, text: payload.text });
        return { id: payload.requestId };
      },
    },
  } as unknown as BoardService;

  const fakeT3Hub = {
    overview: async () => ({
      engine: { state: "connected" },
      canOperate: true,
      projects: [{ id: "t3p1", title: "master-board" }],
      threads: [
        {
          id: "t3t1",
          title: "Improve Clicky navigation",
          projectId: "t3p1",
          projectName: "master-board",
          provider: "gemini",
          model: "gemini-4",
          status: "idle",
          working: false,
          waitingForApproval: false,
          archived: false,
          updatedAt: new Date().toISOString(),
        },
      ],
    }),
    snapshot: async () => ({ engine: { state: "not-connected", message: "offline" } }),
  } as unknown as T3ThreadHub;

  const app = new Hono();
  registerLeClickyApi(app, fakeService, {
    getT3Hub: () => fakeT3Hub,
    ownerOnly: () => null,
    observerRead: () => false,
  });

  // 1. Top-level route contexts return rich server data
  const workCtxRes = await app.request("/api/leclicky/context?route=%2Fwork-board");
  assert.equal(workCtxRes.status, 200);
  const workCtx = (await workCtxRes.json()) as { kind: string; title: string; context: string };
  assert.equal(workCtx.kind, "work");
  assert.equal(workCtx.title, "Work Board");
  assert.match(workCtx.context, /Finir le benchmark EO\/IR/);
  assert.match(workCtx.context, /Standup Meridian/);

  const agentsCtxRes = await app.request("/api/leclicky/context?route=%2Fagents");
  assert.equal(agentsCtxRes.status, 200);
  const agentsCtx = (await agentsCtxRes.json()) as { kind: string; title: string; context: string };
  assert.equal(agentsCtx.kind, "agents");
  assert.match(agentsCtx.context, /Coach/);
  assert.match(agentsCtx.context, /Architecture Clicky/);

  // 2. work_today returns due tasks, calendar, projects
  const todayRes = await app.request("/api/leclicky/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "work_today", args: {} }),
  });
  assert.equal(todayRes.status, 200);
  const todayJson = (await todayRes.json()) as { ok: boolean; counts: { dueTodayOrOverdue: number }; dueTodayOrOverdue: Array<{ id: string; title: string }> };
  assert.equal(todayJson.ok, true);
  assert.equal(todayJson.counts.dueTodayOrOverdue, 1);
  assert.equal(todayJson.dueTodayOrOverdue[0]?.title, "Finir le benchmark EO/IR");

  // 3. create_work_item creates a ticket linked to the matched project
  const createRes = await app.request("/api/leclicky/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "create_work_item",
      args: { title: "Tester la nav sidebar Clicky", due: "today", project: "Meridian" },
    }),
  });
  assert.equal(createRes.status, 200);
  const createJson = (await createRes.json()) as { ok: boolean; created: { id: string; title: string; project: string; due: string } };
  assert.equal(createJson.ok, true);
  assert.equal(createJson.created.title, "Tester la nav sidebar Clicky");
  assert.equal(createJson.created.project, "Meridian AI");
  assert.equal(createJson.created.due, todayIso);

  // 4. update_work_item transitions status
  const updRes = await app.request("/api/leclicky/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "update_work_item",
      args: { id: createJson.created.id, state: "in-progress" },
    }),
  });
  assert.equal(updRes.status, 200);
  const updJson = (await updRes.json()) as { ok: boolean; state: string };
  assert.equal(updJson.ok, true);
  assert.equal(updJson.state, "in-progress");

  // 5. list_agents + read_agent + talk_to_agent (role + room)
  const listRes = await app.request("/api/leclicky/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "list_agents", args: {} }),
  });
  assert.equal(listRes.status, 200);
  const listJson = (await listRes.json()) as { ok: boolean; personalRoles: unknown[]; rooms: unknown[]; t3: { connected: boolean; threads: unknown[] } };
  assert.equal(listJson.ok, true);
  assert.equal(listJson.personalRoles.length, 3);
  assert.equal(listJson.rooms.length, 1);
  assert.equal(listJson.t3.connected, true);
  assert.equal(listJson.t3.threads.length, 1);

  const readCoachRes = await app.request("/api/leclicky/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "read_agent", args: { target: "coach" } }),
  });
  assert.equal(readCoachRes.status, 200);
  const readCoachJson = (await readCoachRes.json()) as { ok: boolean; kind: string; recentMessages: Array<{ text: string }> };
  assert.equal(readCoachJson.ok, true);
  assert.equal(readCoachJson.kind, "role");
  assert.match(readCoachJson.recentMessages[0]?.text ?? "", /benchmark/);

  const talkCoachRes = await app.request("/api/leclicky/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "talk_to_agent", args: { target: "coach", message: "Prépare le point de 14h" } }),
  });
  assert.equal(talkCoachRes.status, 200);
  assert.equal(roleMessages.length, 1);
  assert.equal(roleMessages[0]?.role, "coach");

  const talkRoomRes = await app.request("/api/leclicky/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "talk_to_agent", args: { target: "Architecture Clicky", message: "La nav sidebar est prête" } }),
  });
  assert.equal(talkRoomRes.status, 200);
  assert.equal(roomMessages.length, 1);
  assert.equal(roomMessages[0]?.roomId, "room-1");
});
