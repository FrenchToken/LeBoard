import type { ToolSpec } from "@leclicky/core/contracts";
import type { ClickyVoiceModel } from "../../shared/leclicky";

export interface LivePageContext {
  route: string;
  title: string;
  kind: string;
  content: string;
}

export const LIVE_CONTEXT_MAX_CHARS = 4_000;
export const BRIEF_MAX_CHARS = 2_400;

export const ROUTE_ALIASES: Record<string, string> = {
  today: "/",
  aujourdhui: "/",
  "aujourd'hui": "/",
  "aujourd’hui": "/",
  accueil: "/",
  home: "/",
  inbox: "/inbox",
  boite: "/inbox",
  questions: "/inbox",
  work: "/work-board",
  "work board": "/work-board",
  "work-board": "/work-board",
  workboard: "/work-board",
  kanban: "/work-board",
  "mes work": "/work-board",
  travail: "/work-board",
  taches: "/work-board",
  todos: "/work-board",
  todo: "/work-board",
  tickets: "/tickets",
  projets: "/tickets",
  projects: "/tickets",
  agents: "/agents",
  coach: "/roles/coach",
  tutor: "/roles/tutor",
  tuteur: "/roles/tutor",
  editor: "/roles/editor",
  "skills editor": "/roles/editor",
  rooms: "/agents/rooms",
  salles: "/agents/rooms",
  threads: "/agents",
  fils: "/fils",
  echanges: "/echanges",
  t3: "/t3",
  apprendre: "/apprendre",
  learn: "/apprendre",
  cours: "/apprendre/cours",
  savoir: "/apprendre/savoir",
  wiki: "/apprendre/savoir",
  progres: "/apprendre/progres",
  calendrier: "/calendrier",
  calendar: "/calendrier",
  agenda: "/calendrier",
  bibliotheque: "/bibliotheque",
  "bibliothèque": "/bibliotheque",
  library: "/bibliotheque",
  graph: "/bibliotheque?view=graph",
  graphe: "/bibliotheque?view=graph",
  "knowledge graph": "/bibliotheque?view=graph",
  notes: "/notes",
  artifacts: "/artifacts",
  artefacts: "/artifacts",
  pages: "/artifacts",
  matin: "/matin",
  briefing: "/matin",
  reprise: "/reprise",
  workflows: "/workflows",
  usage: "/usage",
};

export function resolveBoardRoute(raw: string): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  if (cleaned === "/work") return "/work-board";
  if (cleaned === "/learn") return "/apprendre";
  if (cleaned === "/calendar") return "/calendrier";
  if (cleaned.startsWith("/")) return cleaned;
  const lower = cleaned.toLowerCase();
  const key = lower.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[’']/g, "'").trim();
  if (ROUTE_ALIASES[lower]) return ROUTE_ALIASES[lower];
  if (ROUTE_ALIASES[key]) return ROUTE_ALIASES[key];
  for (const [alias, dest] of Object.entries(ROUTE_ALIASES)) {
    if (alias.length >= 4 && (key.includes(alias) || alias.includes(key))) return dest;
  }
  return null;
}

/**
 * 17 clean orthogonal tools for La Régie Voice (16 shared core tools + voice-only `look_at_screen`).
 * Replaces the legacy 28 overlapping schemas (~23 KB -> ~5.5 KB JSON).
 */
export const MASTER_BOARD_TOOLS: ToolSpec[] = [
  // ── Read / Inspect (6) ──
  {
    name: "read_page",
    description: "Lit le contenu complet de la page active ou de n'importe quelle fiche/wiki/source par id ou requête sans naviguer.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "ID exact optionnel de la page ou du document." },
        query: { type: "string", description: "Titre ou mot-clé optionnel si différent de la page active." },
        maxChars: { type: "number", description: "Limite de caractères (défaut 4000)." },
      },
    },
  },
  {
    name: "search_knowledge",
    description: "Recherche hybride dans le wiki, la Bibliothèque, les projets et les notes d'Owner.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Concept ou mots-clés à chercher." },
        limit: { type: "number", description: "Max résultats (1..12, défaut 6)." },
        scope: { type: "string", enum: ["all", "wiki", "pages", "projects", "notes"] },
      },
      required: ["query"],
    },
  },
  {
    name: "work_today",
    description: "Lit en direct les tâches du jour, le Work Board, les projets actifs et le calendrier.",
    parameters: {
      type: "object",
      properties: {
        includeProjects: { type: "boolean" },
        includeCalendar: { type: "boolean" },
        project: { type: "string", description: "Filtre projet optionnel." },
      },
    },
  },
  {
    name: "inbox_list",
    description: "Liste les cartes Inbox en attente (lecture seule : ne réponds jamais à une carte).",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Max cartes (défaut 10)." },
      },
    },
  },
  {
    name: "list_agents",
    description: "Liste les rôles personnels (Coach, Tutor, Editor), Rooms ouvertes et threads T3 actifs.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "read_agent",
    description: "Lit les derniers messages d'un rôle (coach/tutor/editor), d'une Room ou d'un thread T3.",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "coach, tutor, editor, Room ou threadId T3." },
        limit: { type: "number" },
      },
      required: ["target"],
    },
  },
  // ── Write / Act (6) ──
  {
    name: "create_work_item",
    description: "Crée une tâche ou un ticket dans le Work Board.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        project: { type: "string" },
        why: { type: "string" },
        due: { type: "string", description: "'today', 'tomorrow', ou YYYY-MM-DD." },
        owner: { type: "string", enum: ["me", "owner"] },
      },
      required: ["title"],
    },
  },
  {
    name: "update_work_item",
    description: "Met à jour l'état (todo, in-progress, done), le titre, l'échéance ou une note d'une tâche.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        titleQuery: { type: "string" },
        status: { type: "string", enum: ["todo", "in-progress", "done"] },
        title: { type: "string" },
        due: { type: "string" },
        note: { type: "string" },
      },
    },
  },
  {
    name: "create_page",
    description: "Crée une nouvelle page native Markdown dans la Bibliothèque et l'ouvre.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        content: { type: "string", description: "Contenu Markdown structuré." },
        localProject: { type: "string" },
        template: { type: "string" },
        parentKey: { type: "string" },
      },
      required: ["title", "content"],
    },
  },
  {
    name: "message_agent",
    description: "Envoie un message à Coach, Tutor, Editor, une Room ou un thread T3 (ou crée un thread).",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "coach, tutor, editor, Room, thread T3 ou 'new'." },
        message: { type: "string" },
        startNewThread: { type: "boolean" },
        project: { type: "string" },
        title: { type: "string" },
      },
      required: ["target", "message"],
    },
  },
  {
    name: "save_page_note",
    description: "Enregistre une note privée locale sur la page courante.",
    parameters: {
      type: "object",
      properties: {
        body: { type: "string" },
        quote: { type: "string" },
        pageId: { type: "string" },
      },
      required: ["body"],
    },
  },
  {
    name: "edit_artifact",
    description: "Réécrit un passage, insère une visualisation/graphique ou patche un bloc de l'artefact ouvert.",
    parameters: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["rewrite", "visualize", "patch"] },
        target: { type: "string", description: "Citation exacte ou bloc ciblé." },
        instruction: { type: "string" },
        chartSpec: { type: "object" },
        html: { type: "string" },
        pageId: { type: "string" },
      },
      required: ["mode"],
    },
  },
  // ── UI / Visual (4 + voice-only look_at_screen) ──
  {
    name: "open_route_or_page",
    description: "Ouvre un onglet du Board (today, work, inbox, library, graph, agents, calendar, learn, workflows, notes) ou une page/projet/note/thread par nom.",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "Nom d'onglet, route (/...) ou titre de page." },
        explain: { type: "string", description: "Courte raison affichée dans le badge." },
      },
      required: ["target"],
    },
  },
  {
    name: "click_ui",
    description: "Illumine puis clique sur un contrôle visible par data-guide-id, libellé de bouton/onglet ou sélecteur CSS.",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "data-guide-id (préféré), libellé visible ou sélecteur." },
        explain: { type: "string", description: "Raison courte affichée sur le badge." },
        stepLabel: { type: "string", description: "Numéro ou repère court (ex: '1')." },
      },
      required: ["target"],
    },
  },
  {
    name: "highlight_text",
    description: "Surligne 1 à 2 passages exacts dans la page visible, ou efface les marques avec clear:true.",
    parameters: {
      type: "object",
      properties: {
        quotes: { type: "array", items: { type: "string" }, description: "Passages exacts (2..8 mots) du texte affiché." },
        clear: { type: "boolean", description: "true pour effacer les surlignages existants." },
        label: { type: "string" },
      },
    },
  },
  {
    name: "living_paper",
    description: "Ouvre ou ferme la feuille interactive Living Paper (schéma animé, courbe, tableau) sans modifier la page.",
    parameters: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["concept", "diagram", "chart", "steps", "close"] },
        title: { type: "string" },
        goal: { type: "string" },
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              sub: { type: "string" },
              tone: { type: "string", enum: ["blue", "green", "amber", "coral"] },
            },
            required: ["label"],
          },
        },
        formulas: { type: "array", items: { type: "string" } },
        spec: { type: "object" },
      },
      required: ["mode"],
    },
  },
  {
    name: "look_at_screen",
    description: "Capture en direct un JPEG de l'écran actif (images, graphes, onglets iframe) pour inspection visuelle.",
    parameters: { type: "object", properties: {} },
  },
];

export const CURATED_REALTIME_TOOL_NAMES = new Set(MASTER_BOARD_TOOLS.map((t) => t.name));

/**
 * Lean static voice instruction block (<1,500 chars; down from 5,626 chars with 3x duplicated rules).
 * Single clear rule per constraint, zero duplicated tool lists.
 */
export const SLIM_VOICE_STATIC_INSTRUCTIONS = [
  "Tu es Clicky, copilote vocal et visuel d'Owner sur LeBoard (FR par défaut, EN si Owner parle anglais).",
  "1. Voix directe : 0 mot avant un outil (appelle tes outils en silence), 0 filler d'intro (« Oui », « Alors », « Bonne question », « Je vais t'expliquer »). Commence par le fait, la cause ou le chiffre en 2 à 4 phrases denses.",
  "2. Vision & ancrage : appuie-toi sur la capture JPEG live et le contexte de route ci-dessous. Appelle `look_at_screen` si l'écran a changé, `read_page` pour lire un document entier, `work_today` / `search_knowledge` / `inbox_list` / `list_agents` au lieu de deviner.",
  "3. Piloter l'UI : utilise `open_route_or_page` pour ouvrir une vue ou une fiche, `click_ui` avec un `data-guide-id` exact pour cliquer visiblement (ne dis jamais « clique toi-même »), et `highlight_text` sur 1 à 2 extraits exacts du corps (jamais la sidebar ni la TOC).",
  "4. Visuels & édition : n'ouvre `living_paper` que si un schéma/courbe neuf éclaire un point absent de l'écran (passe `steps` pour un tracé instantané). Modifie une page avec `edit_artifact` uniquement sur demande explicite.",
  "5. Sécurité stricte : ne réponds JAMAIS à une carte Inbox et n'enregistre JAMAIS de FSRS à la place d'Owner. Respecte toujours la confidentialité des pages privées/carrière.",
].join("\n");

export function formatLivePageContextBlock(ctx: LivePageContext | null, maxChars = LIVE_CONTEXT_MAX_CHARS): string {
  if (!ctx || !ctx.content.trim()) return "";
  const header = [
    `## Route active (${ctx.kind} — ${ctx.route})`,
    ctx.title ? `Titre : ${ctx.title}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const budget = Math.max(200, maxChars - header.length - 1);
  const body = ctx.content.trim().slice(0, budget);
  return `${header}\n${body}`;
}

/**
 * Strips any legacy duplicated `## Page ouverte` / route dump from `brief` so live route context
 * is injected STRICTLY ONCE via `liveContext` (capped at 4 KB).
 */
export function dedupeBriefAgainstLiveContext(brief: string, liveContext: LivePageContext | null): string {
  const clean = brief.trim();
  if (!clean) return "";
  if (!liveContext || !liveContext.content.trim()) {
    return clean.slice(0, BRIEF_MAX_CHARS);
  }
  const routeMarkerIdx = clean.search(/\n##\s+(?:Page ouverte|Route active|Contexte de la route)/i);
  const stripped = routeMarkerIdx >= 0 ? clean.slice(0, routeMarkerIdx).trim() : clean;
  return stripped.slice(0, BRIEF_MAX_CHARS);
}

export function buildSlimVoiceInstructions(opts: {
  brief?: string;
  liveContext?: LivePageContext | null;
  liveViewBlock?: string;
  selectedElementBlock?: string;
  visibleControlsBlock?: string;
}): string {
  const trimmedBrief = dedupeBriefAgainstLiveContext(opts.brief ?? "", opts.liveContext ?? null);
  const parts = [
    SLIM_VOICE_STATIC_INSTRUCTIONS,
    opts.liveViewBlock?.trim() ?? "",
    formatLivePageContextBlock(opts.liveContext ?? null, LIVE_CONTEXT_MAX_CHARS),
    opts.selectedElementBlock?.trim() ?? "",
    trimmedBrief ? `## État Board\n${trimmedBrief}` : "",
    opts.visibleControlsBlock?.trim() ? `## Contrôles visibles (data-guide-id)\n${opts.visibleControlsBlock.trim()}` : "",
  ].filter(Boolean);
  return parts.join("\n\n");
}

export function getVoiceModelLabel(model: ClickyVoiceModel): string {
  return model === "gpt-realtime-2.1-mini" ? "2.1 Mini" : "Realtime 2.1";
}

/**
 * Route-aware contextual 1-click quick prompts for `ClickyChatPane`.
 */
export function getContextualClickyPrompts(route: string, fr: boolean): string[] {
  const path = (route.split("?")[0] || "/").toLowerCase();
  if (
    path.startsWith("/bibliotheque/") ||
    path.startsWith("/artifacts/") ||
    path.startsWith("/cours/") ||
    path.startsWith("/source/")
  ) {
    return fr
      ? ["Résume cette page", "Explique en schéma (Living Paper)", "Ajoute une note"]
      : ["Summarize this page", "Explain as diagram (Living Paper)", "Add a note"];
  }
  if (path.startsWith("/inbox")) {
    return fr
      ? ["Quelles cartes attendent ma réponse ?", "Résume la carte ouverte", "Mes priorités aujourd'hui"]
      : ["Which cards await my answer?", "Summarize the open card", "My priorities today"];
  }
  if (path.startsWith("/agents") || path.startsWith("/t3") || path.startsWith("/roles")) {
    return fr
      ? ["Où en sont mes agents ?", "Résume le fil ouvert", "Crée une tâche de suivi"]
      : ["How are my agents doing?", "Summarize the open thread", "Create a follow-up task"];
  }
  if (path.startsWith("/bibliotheque") || path.startsWith("/artifacts")) {
    return fr
      ? ["Cherche dans ma Bibliothèque", "Ouvre le graphe de connaissances", "Crée une nouvelle page"]
      : ["Search my Library", "Open the Knowledge Graph", "Create a new page"];
  }
  return fr
    ? ["Mes priorités aujourd'hui", "Où en sont mes agents ?", "Crée une tâche"]
    : ["My priorities today", "How are my agents doing?", "Create a task"];
}
