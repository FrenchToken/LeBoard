/**
 * Shared Orthogonal Tool Registry, Route Alias Resolver, and Slim Prompt Builders
 * for Hey Clicky (Text Chat + Realtime Voice).
 *
 * Design goals (Audit #55):
 * - Cut 28 overlapping tools (23 KB) down to 16 crisp orthogonal tools (+ voice-only `look_at_screen` = 17, ~5 KB total).
 * - Single source of truth consumed by BOTH `server/clicky-agent.ts` (OpenAI Responses function calling)
 *   and `POST /api/leclicky/session` / `MasterBoardGuide.tsx` (OpenAI Realtime WebRTC).
 * - Deterministic route alias resolution BEFORE fuzzy search so `open_route_or_page("Work")` works 100% of the time.
 * - Slim, zero-redundancy prompts (<1,000 chars text; ~1,300 chars voice).
 */

export interface ClickyFunctionToolSchema {
  type: "function";
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export const CLICKY_SERVER_READ_TOOL_NAMES = [
  "read_page",
  "search_knowledge",
  "work_today",
  "inbox_list",
  "list_agents",
  "read_agent",
] as const;

export const CLICKY_SERVER_WRITE_TOOL_NAMES = [
  "create_work_item",
  "update_work_item",
  "create_page",
  "message_agent",
  "save_page_note",
  "edit_artifact",
] as const;

export const CLICKY_CLIENT_UI_TOOL_NAMES = [
  "open_route_or_page",
  "click_ui",
  "highlight_text",
  "living_paper",
] as const;

export const CLICKY_VOICE_ONLY_TOOL_NAMES = ["look_at_screen"] as const;

export type ClickyServerReadToolName = (typeof CLICKY_SERVER_READ_TOOL_NAMES)[number];
export type ClickyServerWriteToolName = (typeof CLICKY_SERVER_WRITE_TOOL_NAMES)[number];
export type ClickyClientUiToolName = (typeof CLICKY_CLIENT_UI_TOOL_NAMES)[number];
export type ClickyVoiceOnlyToolName = (typeof CLICKY_VOICE_ONLY_TOOL_NAMES)[number];

export type ClickyCanonicalToolName =
  | ClickyServerReadToolName
  | ClickyServerWriteToolName
  | ClickyClientUiToolName
  | ClickyVoiceOnlyToolName;

/** Backward-compatible legacy tool aliases -> canonical tool names. */
export const CLICKY_LEGACY_TOOL_ALIASES: Record<string, ClickyCanonicalToolName> = {
  // Ticket / task creation
  create_ticket: "create_work_item",
  add_task: "create_work_item",
  // Agent messaging
  talk_to_agent: "message_agent",
  ask_thread: "message_agent",
  // Navigation
  open_page: "open_route_or_page",
  navigate: "open_route_or_page",
  // UI clicking
  click_element: "click_ui",
  click_and_explain: "click_ui",
  interact_with_page: "click_ui",
  do_steps: "click_ui",
  // Highlighting
  highlight_text_on_page: "highlight_text",
  clear_marks: "highlight_text",
  // Knowledge & reading
  board_recall: "search_knowledge",
  read_current_page: "read_page",
  // Artifact editing
  edit_or_visualize_artifact: "edit_artifact",
  rewrite_block_inline: "edit_artifact",
  preview_patch_element: "edit_artifact",
  // Legacy thread listing/reading
  list_threads: "list_agents",
  read_thread: "read_agent",
  board_overview: "work_today",
};

export function canonicalizeClickyToolName(name: string): ClickyCanonicalToolName | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (ALL_CANONICAL_SET.has(trimmed)) return trimmed as ClickyCanonicalToolName;
  return CLICKY_LEGACY_TOOL_ALIASES[trimmed] ?? null;
}

export const CLICKY_TEXT_TOOLS: readonly ClickyFunctionToolSchema[] = [
  // ── Read / Inspect (6) ──
  {
    type: "function",
    name: "read_page",
    description: "Read active page/doc or any page/wiki/source by id or query without navigating.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Page/doc id (omit for active page)." },
        query: { type: "string", description: "Fuzzy title or topic." },
        maxChars: { type: "number", description: "Max chars (default 6000)." },
      },
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "search_knowledge",
    description: "Hybrid search across Wiki, Library pages, Projects, and Notes; returns snippets and routes.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number" },
        scope: { type: "string", enum: ["all", "wiki", "pages", "projects", "notes"] },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "work_today",
    description: "Live Today briefing: open tasks, due items, inbox count, optional projects & calendar.",
    parameters: {
      type: "object",
      properties: {
        includeProjects: { type: "boolean" },
        includeCalendar: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "inbox_list",
    description: "List pending Inbox cards (read-only; never answers cards for Owner).",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "list_agents",
    description: "List live T3 threads, personal roles, and open Rooms with status.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "number" },
        query: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "read_agent",
    description: "Read recent messages/state of a T3 thread, Room, or role (coach/tutor/editor).",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "Role, Room id/title, or T3 thread id/title." },
        limit: { type: "number" },
      },
      required: ["target"],
      additionalProperties: false,
    },
  },

  // ── Write / Act (6) ──
  {
    type: "function",
    name: "create_work_item",
    description: "Create a task or ticket on the Work Board.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        project: { type: "string" },
        why: { type: "string" },
        due: { type: "string", description: "today, tomorrow, or YYYY-MM-DD." },
        owner: { type: "string", enum: ["me", "owner"] },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "update_work_item",
    description: "Update status, title, due date, or note of an existing Work Board item.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Item id or title query." },
        status: { type: "string", description: "todo, in-progress, done, or postpone." },
        title: { type: "string" },
        note: { type: "string" },
        due: { type: "string" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "create_page",
    description: "Create a native Library page from Markdown, optionally linked to a project/parent.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        content: { type: "string", description: "Markdown body." },
        localProject: { type: "string" },
        template: { type: "string" },
        parentKey: { type: "string" },
      },
      required: ["title", "content"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "message_agent",
    description: "Send a message to coach/tutor/editor, an open Room, an existing T3 thread, or a new T3 thread (privacy-enforced).",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "coach, tutor, editor, Room, thread, or 'new'." },
        message: { type: "string" },
        startNewThread: { type: "boolean" },
      },
      required: ["target", "message"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "save_page_note",
    description: "Save a private note/annotation on the active or specified page.",
    parameters: {
      type: "object",
      properties: {
        body: { type: "string" },
        quote: { type: "string" },
        pageId: { type: "string" },
      },
      required: ["body"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "edit_artifact",
    description: "Rewrite a passage, patch HTML, or insert an interactive chart/viz on a page or doc.",
    parameters: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["rewrite", "visualize", "patch"] },
        target: { type: "string", description: "blockId, domId, heading, or quote." },
        instruction: { type: "string" },
        chartSpec: { type: "object" },
        html: { type: "string" },
        pageId: { type: "string" },
        expectedRevision: { type: ["string", "number"] },
      },
      required: ["mode"],
      additionalProperties: false,
    },
  },

  // ── UI / Visual (client-executed, 4) ──
  {
    type: "function",
    name: "open_route_or_page",
    description: "Open a Board section (today, work, inbox, library, graph, agents, calendar, learn, workflows, notes, projects/<slug>) or page by name.",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string" },
        explain: { type: "string" },
      },
      required: ["target"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "click_ui",
    description: "Spotlight, click, and explain a visible button/tab by data-guide-id, label, or CSS selector.",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string" },
        explain: { type: "string" },
        stepLabel: { type: "string" },
      },
      required: ["target"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "highlight_text",
    description: "Highlight exact visible passages on screen, or clear marks (clear=true).",
    parameters: {
      type: "object",
      properties: {
        quotes: { type: "array", items: { type: "string" } },
        clear: { type: "boolean" },
        label: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "living_paper",
    description: "Open, update, or close the interactive Living Paper visualization canvas.",
    parameters: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["concept", "diagram", "chart", "steps", "close"] },
        title: { type: "string" },
        spec: { type: "object" },
      },
      required: ["mode"],
      additionalProperties: false,
    },
  },
] as const;

export const CLICKY_VOICE_ONLY_TOOLS: readonly ClickyFunctionToolSchema[] = [
  {
    type: "function",
    name: "look_at_screen",
    description: "Capture a fresh screenshot of what Owner currently sees on screen.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string" },
      },
      additionalProperties: false,
    },
  },
] as const;

export const CLICKY_VOICE_TOOLS: readonly ClickyFunctionToolSchema[] = [
  ...CLICKY_TEXT_TOOLS,
  ...CLICKY_VOICE_ONLY_TOOLS,
];

const ALL_CANONICAL_SET = new Set<string>([
  ...CLICKY_SERVER_READ_TOOL_NAMES,
  ...CLICKY_SERVER_WRITE_TOOL_NAMES,
  ...CLICKY_CLIENT_UI_TOOL_NAMES,
  ...CLICKY_VOICE_ONLY_TOOL_NAMES,
]);

export const CLIENT_UI_TOOL_SET = new Set<string>(CLICKY_CLIENT_UI_TOOL_NAMES);

export const CLICKY_VOICE_MODELS = ["gpt-realtime-2.1", "gpt-realtime-2.1-mini"] as const;
export type ClickyVoiceModel = (typeof CLICKY_VOICE_MODELS)[number];
export const DEFAULT_CLICKY_VOICE_MODEL: ClickyVoiceModel = "gpt-realtime-2.1";

export function normalizeClickyVoiceModel(raw: unknown): ClickyVoiceModel {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "gpt-realtime-2.1-mini" || s === "mini" || s === "realtime-2.1-mini") {
    return "gpt-realtime-2.1-mini";
  }
  return DEFAULT_CLICKY_VOICE_MODEL;
}

/* ── Deterministic Route Alias Resolver ── */

function foldAlias(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9/?=&_-]+/g, " ")
    .trim();
}

const ROUTE_ALIAS_ENTRIES: Array<{ aliases: string[]; route: string; title: string }> = [
  {
    aliases: ["/", "today", "accueil", "home", "aujourd hui", "aujourdhui", "jour", "brief"],
    route: "/",
    title: "Aujourd’hui",
  },
  {
    aliases: ["work", "work board", "work-board", "workboard", "taches", "tache", "tasks", "task", "tickets", "ticket", "projets", "projects"],
    route: "/work-board",
    title: "Work Board",
  },
  {
    aliases: ["inbox", "boite", "boite de reception", "cartes", "questions"],
    route: "/inbox",
    title: "Inbox",
  },
  {
    aliases: ["library", "bibliotheque", "pages", "docs", "documents", "artefacts", "artifacts"],
    route: "/library",
    title: "Bibliothèque",
  },
  {
    aliases: ["graph", "graphe", "knowledge graph", "graphe de connaissances", "library?view=graph"],
    route: "/library?view=graph",
    title: "Graphe de connaissances",
  },
  {
    aliases: ["agents", "agent", "t3", "rooms", "equipes", "roles"],
    route: "/agents",
    title: "Agents",
  },
  {
    aliases: ["calendar", "calendrier", "agenda"],
    route: "/calendrier",
    title: "Calendrier",
  },
  {
    aliases: ["learn", "apprendre", "cours", "revisions", "fsrs", "wiki", "savoir"],
    route: "/apprendre",
    title: "Apprendre",
  },
  {
    aliases: ["workflows", "workflow", "automations", "automatisations", "routines"],
    route: "/workflows",
    title: "Workflows",
  },
  {
    aliases: ["notes", "note", "bloc-notes", "bloc notes"],
    route: "/notes",
    title: "Notes",
  },
];

const ROUTE_ALIAS_MAP = new Map<string, { route: string; title: string }>();
for (const entry of ROUTE_ALIAS_ENTRIES) {
  for (const a of entry.aliases) {
    ROUTE_ALIAS_MAP.set(a, { route: entry.route, title: entry.title });
  }
}

export function resolveRouteAlias(rawTarget: string): { route: string; title: string } | null {
  const trimmed = rawTarget.trim();
  if (!trimmed) return null;

  // Direct Board route path (e.g. /work-board, /projects/master-board, /artifacts/foo, /library?view=graph)
  if (trimmed.startsWith("/")) {
    const cleanPath = trimmed.replace(/\/+$/, "") || "/";
    const lower = cleanPath.toLowerCase();
    if (lower === "/today") return { route: "/", title: "Aujourd’hui" };
    if (lower === "/work" || lower === "/tickets") return { route: "/work-board", title: "Work Board" };
    if (lower === "/calendar") return { route: "/calendrier", title: "Calendrier" };
    if (lower === "/learn") return { route: "/apprendre", title: "Apprendre" };
    if (lower === "/graph") return { route: "/library?view=graph", title: "Graphe de connaissances" };
    if (lower === "/bibliotheque") return { route: "/library", title: "Bibliothèque" };
    if (
      lower === "/" ||
      lower === "/work-board" ||
      lower === "/inbox" ||
      lower === "/library" ||
      lower === "/library?view=graph" ||
      lower === "/agents" ||
      lower === "/calendrier" ||
      lower === "/apprendre" ||
      lower === "/workflows" ||
      lower === "/notes" ||
      /^\/(?:projects|artifacts|bibliotheque|pages|cours|inbox|notes|roles|main-agents|t3|work\/item)\/[^/\s]+/i.test(cleanPath) ||
      /^\/agents\/rooms(?:\?.*)?$/i.test(cleanPath)
    ) {
      const known = ROUTE_ALIAS_MAP.get(lower.replace(/^\//, ""));
      return { route: cleanPath, title: known?.title ?? cleanPath };
    }
  }

  // projects/<slug> or project/<slug>
  const projMatch = trimmed.match(/^projects?\/([a-z0-9][a-z0-9_-]*)$/i);
  if (projMatch?.[1]) {
    const slug = projMatch[1];
    return { route: `/projects/${encodeURIComponent(slug)}`, title: `Projet ${slug}` };
  }

  // Named alias lookup (exact or stripped of common French/English articles)
  const folded = foldAlias(trimmed).replace(/^(?:la |le |les |l |the |my |mes |mon |ma |onglet |page |section |vue )+/, "").trim();
  const direct = ROUTE_ALIAS_MAP.get(folded);
  if (direct) return direct;

  return null;
}

/* ── Slim Prompt Builders ── */

/**
 * Crisp, zero-redundancy text system prompt (< 1,000 chars).
 */
export function buildSlimTextSystemPrompt(opts?: { hasTargetBlock?: boolean; allowActions?: boolean }): string {
  const parts = [
    "Tu es Clicky, l’assistant intégré au La Régie d’Owner.",
    "Réponds dans la langue d’Owner (FR ou EN), premier mot = réponse directe ou action concrète, zéro blabla.",
    "Utilise tes outils pour lire les vraies données (tâches, pages, wiki, inbox, agents) au lieu de deviner ou dire que tu n’y as pas accès.",
    "Cite les vrais titres et routes cliquables (ex. `/work-board`, `/artifacts/<id>`) issus des outils.",
    "Règles absolues : Inbox = LECTURE SEULE (ne jamais répondre à la place d’Owner) ; Confidentialité = ne jamais envoyer de contenu privé/carrière à un agent non privé (seul `coach` est autorisé).",
  ];
  if (opts?.allowActions !== false) {
    parts.push("Pour naviguer, cliquer, surligner ou expliquer visuellement (Living Paper), appelle l’outil UI dédié puis confirme en 1–2 phrases.");
  }
  if (opts?.hasTargetBlock) {
    parts.push("Un bloc natif cible est actif : utilise `edit_artifact` pour le réécrire ou y insérer une visualisation si Owner le demande.");
  }
  return parts.join("\n");
}

const SLIM_VOICE_BASE_INSTRUCTIONS = [
  "Tu es Clicky, le copilote vocal et visuel intégré au La Régie d’Owner.",
  "Parle dans la langue d’Owner (FR par défaut, EN si demandé), ton calme, direct, concret (1 à 3 phrases courtes par tour).",
  "Avant d’appeler un outil : silence total (aucun « alors », « je regarde », « un instant ») ; appelle l’outil d’abord, puis réponds avec les vrais faits.",
  "Ne devine jamais : utilise les outils pour lire les tâches, pages, wiki, inbox ou agents, et `look_at_screen` si une question porte sur ce qui est affiché visuellement.",
  "Navigation & UI : préfère `open_route_or_page` pour ouvrir une vue/page, `click_ui` avec `data-guide-id` pour cliquer et expliquer, `highlight_text` pour surligner, `living_paper` pour un schéma interactif.",
  "Règles absolues : Inbox = LECTURE SEULE (ouvre la carte pour qu’Owner clique lui-même) ; Confidentialité = ne jamais transférer de contenu privé/carrière vers un agent non privé (seul `coach` y a accès).",
].join("\n");

export interface SlimVoicePromptInput {
  memoryBrief?: string;
  liveContext?: string;
  domSnapshot?: string;
}

/**
 * Slim, non-redundant voice instructions (~1,050 chars static base, strictly capped live context).
 * Eliminates the 5.6 KB bloated prompt and the 9.5 KB double-injection bug from Audit #55.
 */
export function buildSlimVoiceInstructions(input: SlimVoicePromptInput = {}): string {
  const sections: string[] = [SLIM_VOICE_BASE_INSTRUCTIONS];
  const brief = input.memoryBrief?.trim();
  if (brief) {
    sections.push(`## État Board\n${brief.slice(0, 1_600)}`);
  }
  const liveCtx = input.liveContext?.trim();
  if (liveCtx) {
    sections.push(`## Vue ouverte\n${liveCtx.slice(0, 4_000)}`);
  }
  const dom = input.domSnapshot?.trim();
  if (dom) {
    sections.push(`## Contrôles visibles (data-guide-id)\n${dom.slice(0, 1_800)}`);
  }
  return sections.join("\n\n");
}

export function getClickyPromptStats() {
  const enc = new TextEncoder();
  const textToolsBytes = enc.encode(JSON.stringify(CLICKY_TEXT_TOOLS)).length;
  const voiceToolsBytes = enc.encode(JSON.stringify(CLICKY_VOICE_TOOLS)).length;
  return {
    textToolCount: CLICKY_TEXT_TOOLS.length,
    voiceToolCount: CLICKY_VOICE_TOOLS.length,
    textToolsBytes,
    voiceToolsBytes,
    textPromptChars: buildSlimTextSystemPrompt().length,
    voiceBasePromptChars: SLIM_VOICE_BASE_INSTRUCTIONS.length,
  };
}
