import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { ByokProvider } from "../shared/auth";
import {
  createLeClickyRuntime,
  createModelsStatusHandler,
  createRealtimeSessionHandler,
  createRunModelHandler,
  createSpeakHandler,
  createVisualExplainerHandler,
  type LeClickyRuntime,
} from "@leclicky/server";
import type {
  ClickyChartSpec,
  ClickyExplorableResponse,
  ClickyPatchCommitResponse,
  ClickyPatchPreviewResponse,
  LeClickyAskActionKind,
  LeClickyAskAppliedRewrite,
  LeClickyAskDelegateComment,
  LeClickyAskResponse,
  LeClickyAskSource,
  LeClickyAskSuggestedInsert,
  LeClickyDrawHint,
  LeClickyStreamAction,
  LeClickyStreamEvent,
  LeClickyToolName,
  LeClickyWhiteboardHint,
  LivingPaperResponse,
  LivingPaperSpec,
} from "../shared/leclicky";
import { fetchProxiedPhoto, searchWikimediaPhoto } from "./leclicky-photo";
import { applyHtmlElementPatch, extractMetaAndHtml, hasBalancedScripts } from "./leclicky-patch";
import {
  StreamFenceParser,
  buildInteractiveChartHtml,
  checkAgentDispatchPrivacy,
  markdownToNativeBlocks,
  shouldSkipKnowledgeRecall,
  stripRemoteHtmlTags,
  wrapStandaloneInteractiveHtml,
  type ParsedClickyToolCall,
} from "./leclicky-100x";
import {
  CLICKY_TEXT_TOOLS,
  CLICKY_VOICE_TOOLS,
  DEFAULT_CLICKY_VOICE_MODEL,
  buildSlimTextSystemPrompt,
  buildSlimVoiceInstructions,
  canonicalizeClickyToolName,
  getClickyPromptStats,
  normalizeClickyVoiceModel,
  resolveRouteAlias,
} from "../shared/clicky-tools";
import {
  DEFAULT_CLICKY_CHAT_MODEL,
  hasOpenAIStreamingSupport,
  runClickyAgentLoop,
} from "./clicky-agent";
import { tabOf } from "../shared/attention";
import { NOTE_STORES, outputKindOwner, type NoteStore, type PageNote } from "../shared/page-notes";
import type { BoardService } from "./service";
import type { T3ThreadHub } from "./t3-threads";

export {
  CLICKY_TEXT_TOOLS,
  CLICKY_VOICE_TOOLS,
  StreamFenceParser,
  buildInteractiveChartHtml,
  buildSlimTextSystemPrompt,
  buildSlimVoiceInstructions,
  checkAgentDispatchPrivacy,
  getClickyPromptStats,
  markdownToNativeBlocks,
  normalizeClickyVoiceModel,
  resolveRouteAlias,
  shouldSkipKnowledgeRecall,
  stripRemoteHtmlTags,
  wrapStandaloneInteractiveHtml,
};

export interface LeClickyApiDeps {
  getT3Hub: () => T3ThreadHub;
  ownerOnly: (c: Context) => Response | null;
  observerRead: (c: Context) => boolean;
  /** Optional injected runtime for deterministic tests. */
  runtime?: LeClickyRuntime;
  /** Optional custom fetch implementation for deterministic streaming tests. */
  fetchImpl?: typeof fetch;
  /** Optional per-tenant decrypted BYOK keys supplier (used strictly in `runtime.tenant` mode). */
  getTenantKeys?: () => Partial<Record<ByokProvider, string>>;
}

function ownerDisplayName(service: BoardService): string {
  const configured = service.runtime.config.owner?.trim();
  if (configured) return configured;
  return service.runtime.tenant ? "Workspace Owner" : "Owner";
}

function ownerActorId(service: BoardService): string {
  if (!service.runtime.tenant) return "owner";
  return service.runtime.config.owner?.trim() || "owner";
}

/**
 * Builds a strictly tenant-isolated LeClicky runtime backed ONLY by that tenant's encrypted BYOK keys
 * and `<tenantDir>/cache/tts`. Never reads host `~/.leclicky/.env`, `process.env.OPENAI_API_KEY`,
 * host Antigravity (`agy`), host Claude Code CLI, or host Ollama.
 */
function createTenantScopedLeClickyRuntime(
  service: BoardService,
  getTenantKeys: (() => Partial<Record<ByokProvider, string>>) | undefined,
  fetchImpl?: typeof fetch,
): LeClickyRuntime {
  const tenantConfigDir = join(service.runtime.dataDir, "leclicky");
  const tenantTtsCacheDir = join(service.runtime.dataDir, "cache", "tts");
  const base = createLeClickyRuntime({
    configDir: tenantConfigDir,
    defaultModelProvider: "openai",
    openai: {
      ttsCacheDir: tenantTtsCacheDir,
      mock: false,
    },
    antigravity: { binary: "/nonexistent-tenant-disabled-agy" },
    claudeCode: { binary: "/nonexistent-tenant-disabled-claude" },
    ...(fetchImpl ? { fetchImpl } : {}),
  });

  const syncKeys = () => {
    const keys = getTenantKeys ? getTenantKeys() : {};
    const openAiKey = keys.openai?.trim() || undefined;
    base.config.openai.apiKey = openAiKey;
    base.config.openai.ttsCacheDir = tenantTtsCacheDir;
    base.meta.openAIKeySource = openAiKey ? "override" : "none";
    return keys;
  };
  syncKeys();

  const requireOpenAiKey = (overrideKey?: string): string => {
    syncKeys();
    const key = overrideKey?.trim() || base.config.openai.apiKey;
    if (!key) {
      throw new Error("Add your OpenAI API key in Account Settings to enable voice & AI in your workspace.");
    }
    return key;
  };

  return {
    config: base.config,
    meta: base.meta,
    realtime: {
      isReady: (apiKeyOverride?: string) => {
        syncKeys();
        return Boolean(apiKeyOverride?.trim() || base.config.openai.apiKey);
      },
      mintSession: async (req) => {
        requireOpenAiKey(req?.apiKey);
        return base.realtime.mintSession(req);
      },
    },
    tts: {
      speak: async (req) => {
        requireOpenAiKey();
        return base.tts.speak(req);
      },
    },
    stt: {
      transcribe: async (file, opts) => {
        requireOpenAiKey();
        return base.stt.transcribe(file, opts);
      },
    },
    models: {
      run: async (req) => {
        requireOpenAiKey(req.apiKey);
        return base.models.run({ ...req, provider: "openai" });
      },
      streamChat: (req) => {
        const key = requireOpenAiKey(req.apiKey);
        return base.models.streamChat({ ...req, apiKey: key });
      },
      status: async () => {
        const keys = syncKeys();
        const openAIReady = Boolean(keys.openai);
        return {
          defaultProvider: "openai",
          resolvedDefaultProvider: openAIReady ? "openai" : null,
          openai: {
            ready: openAIReady,
            mock: false,
            hasApiKey: openAIReady,
            keySource: openAIReady ? "override" : "none",
            realtimeModel: base.config.openai.realtimeModel,
            ttsModel: base.config.openai.ttsModel,
            transcribeModel: base.config.openai.transcribeModel,
            responsesModel: base.config.openai.responsesModel,
            streamChatModel: base.config.openai.streamChatModel,
            vlmModel: base.config.openai.vlmModel,
            voice: base.config.openai.voice,
          },
          antigravity: {
            ready: false,
            binary: null,
            models: { ...base.config.antigravity.models },
          },
          local: {
            ready: false,
            defaultModel: base.config.local.defaultModel,
            defaultVisionModel: base.config.local.defaultVisionModel,
            ollama: { reachable: false, baseUrl: "", models: [] },
            vllm: { reachable: false, baseUrl: "", models: [] },
          },
          claudeCode: {
            ready: false,
            binary: null,
          },
        };
      },
      ensureLocalWeights: async () => {
        throw new Error("Local host model downloads are disabled in cloud workspaces.");
      },
    },
  };
}

const ElementContextSchema = z.object({
  targetId: z.string().max(120),
  tag: z.string().max(40),
  domId: z.string().max(200).nullable().optional(),
  sectionHeading: z.string().max(300).nullable().optional(),
  text: z.string().max(1_200),
  selectedText: z.string().max(1_200).nullable().optional(),
  htmlSnippet: z.string().max(8_000),
  state: z.string().max(160).nullable().optional(),
  figure: z.record(z.string(), z.unknown()).nullable().optional(),
  via: z.enum(["click", "selection", "circle"]),
  pageId: z.string().max(250).nullable().optional(),
  pageVersion: z.number().int().positive().nullable().optional(),
  capturedAt: z.number().optional(),
});

const AskInputSchema = z.object({
  question: z.string().trim().min(1).max(4_000),
  passage: z.string().trim().max(4_000).optional(),
  pageId: z.string().trim().max(250).optional(),
  store: z.enum(NOTE_STORES).optional(),
  blockId: z.string().trim().max(160).optional(),
  expectedRevision: z.string().trim().max(120).optional(),
  pageTitle: z.string().trim().max(300).optional(),
  noteId: z.string().trim().max(200).optional(),
  element: ElementContextSchema.nullable().optional(),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4_000) }))
    .max(12)
    .optional(),
  persistReply: z.boolean().optional(),
}).strict();

const AskStreamInputSchema = AskInputSchema.extend({
  route: z.string().trim().max(400).optional(),
  allowActions: z.boolean().optional(),
  fastContext: z.boolean().optional(),
}).strict();

const ExplorableInputSchema = z.object({
  goal: z.string().trim().min(2).max(2_400),
  title: z.string().trim().max(160).optional(),
  mode: z.enum(["explorable", "motion_diagram", "white_note"]).optional(),
  route: z.string().trim().max(400).optional(),
  pageId: z.string().trim().max(250).optional(),
  pageTitle: z.string().trim().max(300).optional(),
  firstFact: z.string().trim().max(320).optional(),
  theme: z.enum(["light", "dark"]).optional(),
  element: ElementContextSchema.nullable().optional(),
}).strict();

const PatchPreviewInputSchema = z.object({
  pageId: z.string().trim().min(1).max(250),
  pageVersion: z.number().int().positive().optional(),
  route: z.string().trim().max(400).optional(),
  targetId: z.string().trim().max(120).optional(),
  domId: z.string().trim().max(200).nullable().optional(),
  quote: z.string().trim().max(1_200).optional(),
  originalHtml: z.string().max(16_000).optional(),
  originalText: z.string().max(4_000).optional(),
  sectionHeading: z.string().trim().max(300).nullable().optional(),
  goal: z.string().trim().min(2).max(2_400),
  mode: z.enum(["replace_element", "replace_figure", "insert_after"]).optional(),
  theme: z.enum(["light", "dark"]).optional(),
  fastPath: z.boolean().optional(),
}).strict();

const PatchCommitInputSchema = z.object({
  pageId: z.string().trim().min(1).max(250),
  baseVersion: z.number().int().positive(),
  targetId: z.string().trim().max(120).optional(),
  domId: z.string().trim().max(200).nullable().optional(),
  originalHtml: z.string().max(40_000),
  originalText: z.string().max(4_000).optional(),
  patchHtml: z.string().trim().min(1).max(120_000),
  mode: z.enum(["replace_element", "replace_figure", "insert_after"]),
  summary: z.string().trim().min(2).max(400),
  noteId: z.string().trim().max(200).optional(),
}).strict();

const ToolInputSchema = z.object({
  name: z.enum([
    // Canonical 16 tools
    "read_page",
    "search_knowledge",
    "work_today",
    "inbox_list",
    "list_agents",
    "read_agent",
    "create_work_item",
    "update_work_item",
    "create_page",
    "message_agent",
    "save_page_note",
    "edit_artifact",
    "open_route_or_page",
    "click_ui",
    "highlight_text",
    "living_paper",
    // Backward-compatible legacy aliases
    "board_overview",
    "board_recall",
    "read_current_page",
    "open_page",
    "navigate",
    "create_ticket",
    "add_task",
    "talk_to_agent",
    "list_threads",
    "read_thread",
    "ask_thread",
    "edit_or_visualize_artifact",
    "rewrite_block_inline",
    "preview_patch_element",
    "click_element",
    "click_and_explain",
    "interact_with_page",
    "do_steps",
    "highlight_text_on_page",
    "clear_marks",
  ]),
  args: z.record(z.string(), z.unknown()).optional(),
}).strict();

const DRAW_FENCE_RE = /\`\`\`clicky-draw\s*\n([\s\S]*?)\n\`\`\`/i;
const ACTION_FENCE_RE = /\`\`\`clicky-action\s*\n([\s\S]*?)\n\`\`\`/i;
const TOOL_FENCE_GLOBAL_RE = /\`\`\`clicky-tool\s*\n[\s\S]*?\n\`\`\`/gi;

export interface ParsedClickyAction {
  action: LeClickyAskActionKind;
  afterText: string | null;
  summary: string | null;
  reference: { title: string; url: string } | null;
  suggestedInsert: { afterText: string; summary: string } | null;
  delegateComment: LeClickyAskDelegateComment | null;
}

/** Normalizes a user's already-rendered selection / spoken quote as literal text (never strips `__`, `*`, `#`, etc.). */
function foldLiteralQuote(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Extracts visible text from raw block Markdown while preserving inline/fenced code spans VERBATIM
 * (e.g. `` `model.__init__()` `` keeps `__init__` intact) and keeping literal technical punctuation (`C#`, `F#`, `C++`).
 */
function foldMarkdownForMatch(text: string): string {
  const codeSpans: string[] = [];
  const stash = (inner: string): string => {
    const idx = codeSpans.length;
    codeSpans.push(inner);
    return `\u0000CODE${idx}\u0000`;
  };
  // 1. Stash fenced code blocks and inline code spans first so Markdown emphasis rules never mutate code identifiers.
  let out = text
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, (_m, body: string) => stash(body))
    .replace(/`([^`\n]+)`/g, (_m, body: string) => stash(body));
  // 2. Strip Markdown formatting in prose outside code spans.
  out = out
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/(^|[^\w])([*_])(?=\S)([^*_]+?)(?<=\S)\2(?=$|[^\w])/g, "$1$3");
  // 3. Restore verbatim code contents and apply literal folding.
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_m, i: string) => codeSpans[Number(i)] ?? "");
  return foldLiteralQuote(out);
}

export interface TargetNativeBlock {
  blockId: string;
  field: "markdown" | "caption";
  beforeText: string;
}

/** Resolves the exact native document block for an inline Ask by explicit blockId or highlighted passage. */
export function resolveTargetNativeBlock(
  blocks: ReadonlyArray<Record<string, unknown>>,
  blockId?: string | null,
  passage?: string | null,
): TargetNativeBlock | null {
  const toTarget = (block: Record<string, unknown>): TargetNativeBlock | null => {
    const id = typeof block.id === "string" ? block.id : null;
    if (!id) return null;
    if ((block.type === "text" || block.type === "aside") && typeof block.markdown === "string") {
      return { blockId: id, field: "markdown", beforeText: block.markdown };
    }
    if ((block.type === "image" || block.type === "interactive" || block.type === "video") && typeof block.caption === "string") {
      return { blockId: id, field: "caption", beforeText: block.caption };
    }
    return null;
  };

  // User's quote/selection is already rendered text — fold it literally without stripping `__`, `*`, etc.
  const needle = passage ? foldLiteralQuote(passage) : "";
  const directHit = blockId
    ? (() => {
        const direct = blocks.find((b) => b.id === blockId);
        return direct ? toTarget(direct) : null;
      })()
    : null;

  // ID-only path applies ONLY when no quote/passage was supplied.
  if (needle.length === 0) {
    return directHit;
  }

  const allTargets = blocks
    .map((b) => toTarget(b))
    .filter((t): t is TargetNativeBlock => Boolean(t));

  // 1. Global exact match FIRST — for short quotes (< 6 chars, e.g. "PDF", "C#", "C"), require faithful
  //    token boundaries (including #, +, _ as identifier characters so "C" never matches "C#" and "C#" never matches "C").
  const escapeReg = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const exactMatches = (() => {
    if (needle.length < 6) {
      const boundaryRe = new RegExp(`(^|[^a-z0-9_+#])${escapeReg(needle)}(?=$|[^a-z0-9_+#])`);
      return allTargets.filter((t) => boundaryRe.test(foldMarkdownForMatch(t.beforeText)));
    }
    return allTargets.filter((t) => foldMarkdownForMatch(t.beforeText).includes(needle));
  })();

  if (exactMatches.length === 1) {
    return exactMatches[0]!;
  }
  if (exactMatches.length > 1) {
    // Disambiguate duplicate exact matches ONLY if explicit blockId names one of them; otherwise refuse ambiguity.
    if (directHit && exactMatches.some((t) => t.blockId === directHit.blockId)) {
      return directHit;
    }
    return null;
  }

  // Short nonempty quote matched nothing: never fall back to an unrelated cached blockId.
  if (needle.length < 6) {
    return null;
  }

  // 2. No exact substring match anywhere -> fuzzy token overlap (>= 0.65), refusing ambiguity across competing blocks.
  const needleWords = new Set(needle.split(" ").filter((w) => w.length >= 4));
  if (needleWords.size >= 2) {
    const scored = allTargets
      .map((target) => {
        const hayWords = new Set(foldMarkdownForMatch(target.beforeText).split(" "));
        let hits = 0;
        for (const w of needleWords) if (hayWords.has(w)) hits += 1;
        return { target, score: hits / needleWords.size };
      })
      .filter((s) => s.score >= 0.65)
      .sort((a, b) => b.score - a.score);
    if (scored.length === 1) {
      return scored[0]!.target;
    }
    if (scored.length > 1) {
      const top = scored[0]!;
      const second = scored[1]!;
      if (top.score - second.score >= 0.1) return top.target;
      if (directHit) {
        const directScored = scored.find((s) => s.target.blockId === directHit.blockId);
        if (directScored && top.score - directScored.score < 0.1) return directHit;
      }
      return null;
    }
  }
  return null;
}

export function parseClickyActionOutput(rawText: string): {
  answer: string;
  action: ParsedClickyAction;
} {
  let answer = rawText.trim();
  const fallback: ParsedClickyAction = {
    action: "answer",
    afterText: null,
    summary: null,
    reference: null,
    suggestedInsert: null,
    delegateComment: null,
  };
  const match = answer.match(ACTION_FENCE_RE);
  if (!match) return { answer, action: fallback };
  answer = answer.replace(ACTION_FENCE_RE, "").trim();
  try {
    const raw = JSON.parse(match[1]) as Record<string, unknown>;
    const kind =
      raw.action === "rewrite" || raw.action === "add_reference" || raw.action === "delegate_comment"
        ? raw.action
        : "answer";
    const afterText = typeof raw.afterText === "string" && raw.afterText.trim() ? raw.afterText.trim() : null;
    const summary = typeof raw.summary === "string" && raw.summary.trim() ? raw.summary.trim().slice(0, 220) : null;
    const refRaw = raw.reference && typeof raw.reference === "object" ? (raw.reference as Record<string, unknown>) : null;
    const reference =
      refRaw && typeof refRaw.title === "string" && typeof refRaw.url === "string" && /^(https?:\/\/|\/)/.test(refRaw.url.trim())
        ? { title: refRaw.title.trim().slice(0, 140), url: refRaw.url.trim().slice(0, 600) }
        : null;
    const insRaw = raw.suggestedInsert && typeof raw.suggestedInsert === "object"
      ? (raw.suggestedInsert as Record<string, unknown>)
      : null;
    const suggestedInsert =
      insRaw && typeof insRaw.afterText === "string" && insRaw.afterText.trim()
        ? {
            afterText: insRaw.afterText.trim(),
            summary: typeof insRaw.summary === "string" && insRaw.summary.trim()
              ? insRaw.summary.trim().slice(0, 180)
              : "Intégrer cette précision dans le paragraphe",
          }
        : null;
    const delegateComment =
      kind === "delegate_comment" && typeof raw.commentText === "string" && raw.commentText.trim()
        ? {
            text: raw.commentText.trim().slice(0, 2000),
            reason: typeof raw.reason === "string" && raw.reason.trim()
              ? raw.reason.trim().slice(0, 240)
              : "Tâche plus large déléguée en commentaire de marge.",
          }
        : null;
    return {
      answer: answer || summary || rawText.trim(),
      action: { action: kind, afterText, summary, reference, suggestedInsert, delegateComment },
    };
  } catch {
    return { answer: answer || rawText.trim(), action: fallback };
  }
}

export function parseClickyAskOutput(rawText: string): {
  answer: string;
  draw: LeClickyDrawHint | null;
  whiteboard: LeClickyWhiteboardHint | null;
} {
  let draw: LeClickyDrawHint | null = null;
  let whiteboard: LeClickyWhiteboardHint | null = null;
  let answer = rawText.trim();
  const match = answer.match(DRAW_FENCE_RE);
  if (match) {
    try {
      const parsed = JSON.parse(match[1]) as {
        draw?: LeClickyDrawHint | null;
        targetText?: string;
        label?: string;
        style?: LeClickyDrawHint["style"];
        whiteboard?: LeClickyWhiteboardHint | null;
      };
      const rawDraw = parsed.draw ?? (parsed.targetText || parsed.label ? parsed : null);
      if (rawDraw && (typeof rawDraw.targetText === "string" || typeof rawDraw.label === "string")) {
        const style = rawDraw.style;
        draw = {
          targetText: typeof rawDraw.targetText === "string" ? rawDraw.targetText.slice(0, 180) : undefined,
          label: typeof rawDraw.label === "string" ? rawDraw.label.slice(0, 80) : undefined,
          style: style === "ring" || style === "callout" || style === "underline" || style === "box" ? style : "callout",
        };
      }
      if (parsed.whiteboard && typeof parsed.whiteboard.title === "string") {
        whiteboard = {
          title: parsed.whiteboard.title.slice(0, 120),
          subtitle: typeof parsed.whiteboard.subtitle === "string" ? parsed.whiteboard.subtitle.slice(0, 160) : undefined,
          steps: Array.isArray(parsed.whiteboard.steps)
            ? parsed.whiteboard.steps
                .filter((s): s is { title: string; detail: string; tag?: string } =>
                  Boolean(s && typeof s.title === "string" && typeof s.detail === "string"))
                .slice(0, 6)
                .map((s) => ({
                  title: s.title.slice(0, 80),
                  detail: s.detail.slice(0, 220),
                  tag: typeof s.tag === "string" ? s.tag.slice(0, 32) : undefined,
                }))
            : undefined,
          svg: typeof parsed.whiteboard.svg === "string" ? parsed.whiteboard.svg.slice(0, 8_000) : undefined,
          caption: typeof parsed.whiteboard.caption === "string" ? parsed.whiteboard.caption.slice(0, 180) : undefined,
        };
      }
    } catch {
      // Ignore malformed optional draw block; keep clean answer text.
    }
    answer = answer.replace(DRAW_FENCE_RE, "").trim();
  }
  return { answer: answer || rawText.trim(), draw, whiteboard };
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&laquo;/gi, "«")
    .replace(/&raquo;/gi, "»")
    .replace(/&rarr;/gi, "→")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–");
}

/** Preserves headings, table rows, bullet items, and clickable URLs so Clicky sees exact page structure. */
export function extractStructuredHtml(html: string, maxChars = 9_500): string {
  let s = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " [schéma SVG] ")
    .replace(/<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => {
      const cleanLabel = label.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      return cleanLabel ? `${cleanLabel} (${href})` : href;
    })
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, (_m: string, inner: string) => {
      const cells = Array.from(inner.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi))
        .map((c) => c[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
        .filter(Boolean);
      return cells.length ? `\n| ${cells.join(" | ")} |` : "";
    })
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<(?:p|div|section|blockquote|br|hr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  s = decodeEntities(s)
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s.slice(0, maxChars);
}

function stripHtmlBrief(html: string, maxChars = 2_400): string {
  return extractStructuredHtml(html, maxChars);
}

export interface ClickyRouteContext {
  route: string;
  kind: "page" | "document" | "inbox" | "project" | "work-item" | "learn" | "work" | "agents" | "calendar" | "board";
  title: string | null;
  context: string;
}

/** Reads the FULL real content of whatever page/document/card/project Owner currently has open. */
export async function readRouteContext(service: BoardService, rawRoute: string): Promise<ClickyRouteContext> {
  const route = rawRoute.trim() || "/";
  let pathname = route;
  let searchParams = new URLSearchParams();
  try {
    const u = new URL(route.startsWith("/") ? `http://local${route}` : route);
    pathname = u.pathname;
    searchParams = u.searchParams;
  } catch { /* keep raw */ }

  const parts = pathname.split("/").filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
});

  // 1. HTML Page (/artifacts/:id, /pages/:id, /bibliotheque/:id, /cours/:course/:id)
  const pageCandidateId =
    (parts[0] === "artifacts" || parts[0] === "pages" || parts[0] === "bibliotheque") && parts[1]
      ? parts[1]
      : parts[0] === "cours" && parts[2]
        ? parts[2]
        : null;
  if (pageCandidateId) {
    const pageId = pageCandidateId;
    try {
      const page = service.pages.get(pageId);
      const reqVer = Number(searchParams.get("v") || parts[2] || page.latest.version);
      const ver = Number.isFinite(reqVer) && reqVer > 0 ? reqVer : page.latest.version;
      const html = service.pages.html(pageId, ver).toString("utf8");
      const body = extractStructuredHtml(html, 9_500);
      const meta = [
        `Type: Page HTML La Régie (/artifacts/${pageId}, v${ver})`,
        `Titre: ${page.title}`,
        page.project && page.project !== "none" ? `Projet: ${page.project}` : null,
        page.purpose ? `Objectif: ${page.purpose}` : null,
      ].filter(Boolean).join(" | ");
      return {
        route,
        kind: "page",
        title: page.title,
        context: `${meta}\n\n${body}`,
      };
    } catch { /* fall through to native doc or default */ }
  }

  // 2. Native Document (/bibliotheque/:id, /documents/:id, /artifacts/:id, /cours/:course/:id)
  const docCandidateId =
    (parts[0] === "bibliotheque" || parts[0] === "documents" || parts[0] === "artifacts") && parts[1]
      ? parts[1]
      : parts[0] === "cours" && parts[2]
        ? parts[2]
        : null;
  if (docCandidateId) {
    const docId = docCandidateId;
    try {
      const detail = service.artifacts.detail(docId);
      const doc = detail.document as { lead?: string; blocks?: Array<Record<string, unknown>> } | null | undefined;
      const lines: string[] = [
        `Type: Document natif (/bibliotheque/${docId})`,
        `Titre: ${detail.artifact.title}`,
      ];
      if (doc?.lead) lines.push(`Chapeau: ${doc.lead}`);
      for (const b of doc?.blocks ?? []) {
        if (b.type === "heading" && typeof b.text === "string") lines.push(`\n## ${b.text}`);
        else if (typeof b.markdown === "string") lines.push(b.markdown);
        else if (typeof b.text === "string") lines.push(b.text);
        else if (typeof b.title === "string") lines.push(`[Bloc ${String(b.type ?? "")}: ${b.title}]`);
      }
      return {
        route,
        kind: "document",
        title: detail.artifact.title,
        context: lines.join("\n").slice(0, 9_500),
      };
    } catch { /* fall through */ }
  }

  // 3. Inbox card (/inbox/:id)
  if (parts[0] === "inbox" && parts[1]) {
    const reqId = parts[1];
    try {
      const page = await service.requestsForPage();
      const card = page.requests.find((r) => r.id === reqId);
      if (card) {
        const title = card.document?.title ?? card.text.slice(0, 120);
        const lines = [
          `Type: Carte Inbox (${card.id}) — LECTURE SEULE (ne jamais répondre à la place de ${ownerDisplayName(service)})`,
          `Titre: ${title}`,
          `Texte / Question: ${card.text}`,
        ];
        if (card.document?.options?.length) {
          lines.push("Options proposées:");
          for (const opt of card.document.options) {
            const extra = [opt.effect, opt.consequence, opt.cost].filter(Boolean).join(" — ");
            lines.push(`- ${opt.label}${extra ? `: ${extra}` : ""}`);
          }
        }
        // Also inline linked page if referenced in the card
        const refMatch = JSON.stringify(card).match(/\/(?:artifacts|pages)\/([A-Za-z0-9._-]+)/);
        if (refMatch?.[1]) {
          try {
            const linked = service.pages.get(refMatch[1]);
            const html = service.pages.html(linked.id, linked.latest.version).toString("utf8");
            lines.push(`\n--- Page liée (${linked.title}) ---\n${extractStructuredHtml(html, 5_500)}`);
          } catch { /* optional */ }
        }
        return { route, kind: "inbox", title, context: lines.join("\n").slice(0, 9_500) };
      }
    } catch { /* fall through */ }
  }

  // 4. Local Project (/projects/:slug)
  if (parts[0] === "projects" && parts[1]) {
    try {
      const proj = service.store.workProjects.resolve(parts[1]);
      const links = service.store.workProjects.links(proj.id);
      const homePageId = service.store.workProjects.homePage(proj.id);
      let homePageExcerpt: string | null = null;
      if (homePageId) {
        try {
          const p = service.pages.get(homePageId);
          homePageExcerpt = extractStructuredHtml(service.pages.html(p.id, p.latest.version).toString("utf8"), 4_500);
        } catch { /* optional */ }
      }
      const lines = [
        `Type: Projet Work (/projects/${proj.slug})`,
        `Titre: ${proj.title}`,
        proj.body ? `Description:\n${proj.body.slice(0, 3_500)}` : null,
        links.length ? `Liens du projet (${links.length}):\n${links.slice(0, 12).map((l) => `- [${l.kind}] ${l.title || l.ref}`).join("\n")}` : null,
        homePageExcerpt ? `--- Page d’accueil du projet ---\n${homePageExcerpt}` : null,
      ].filter(Boolean);
      return { route, kind: "project", title: proj.title, context: lines.join("\n\n").slice(0, 9_500) };
    } catch { /* fall through */ }
  }

  // 5. Rich live context for top-level Board routes (/, /work-board, /tickets, /inbox, /agents, /roles/*, /calendrier, /apprendre)
  const todayIso = new Date().toISOString().slice(0, 10);

  const clean = (pathname.replace(/\/+$/, "") || "/").toLowerCase();
  if (clean === "/" || clean === "/today" || clean === "/work-board" || clean === "/work" || clean.startsWith("/tickets")) {
    try {
      const [wb, projectsSnap, reqPage, calSnap] = await Promise.allSettled([
        service.workBoardSnapshot({}, true),
        Promise.resolve(service.workProjectsWithCounts()),
        service.requestsForPage(),
        service.calendar.snapshot({ from: `${todayIso}T00:00:00.000Z`, to: `${todayIso}T23:59:59.999Z` }, { refresh: false }),
      ]);
      const rows = wb.status === "fulfilled" ? wb.value.rows : [];
      const openRows = rows.filter((r) => r.state !== "done");
      const dueOrOverdue = openRows.filter((r) => r.due && r.due <= todayIso);
      const inProgress = openRows.filter((r) => r.state === "in-progress");
      const otherOpen = openRows.filter((r) => !r.due || r.due > todayIso).slice(0, 12);
      const projects = projectsSnap.status === "fulfilled" ? projectsSnap.value.projects.slice(0, 12) : [];
      const owed = reqPage.status === "fulfilled" ? reqPage.value.requests.filter((r) => tabOf(r) === "owe") : [];
      const events = calSnap.status === "fulfilled" ? calSnap.value.events.slice(0, 10) : [];

      const lines: string[] = [
        `Date du jour : ${todayIso}`,
        `Tâches ouvertes : ${openRows.length} (dont ${dueOrOverdue.length} échues/aujourd’hui, ${inProgress.length} en cours) · Cartes Inbox en attente : ${owed.length}`,
      ];
      if (dueOrOverdue.length > 0) {
        lines.push(
          "À faire aujourd’hui / en retard :\n" +
            dueOrOverdue
              .slice(0, 12)
              .map((r) => `- [${r.id}] ${r.title}${r.due ? ` (échéance ${r.due})` : ""}${r.state === "in-progress" ? " [en cours]" : ""}${r.domain ? ` · ${r.domain}` : ""}`)
              .join("\n"),
        );
      }
      if (inProgress.length > 0) {
        lines.push(
          "En cours :\n" +
            inProgress
              .slice(0, 8)
              .map((r) => `- [${r.id}] ${r.title}${r.due ? ` (échéance ${r.due})` : ""}`)
              .join("\n"),
        );
      }
      if (otherOpen.length > 0) {
        lines.push(
          "Autres tâches ouvertes :\n" +
            otherOpen
              .slice(0, 10)
              .map((r) => `- [${r.id}] ${r.title}${r.due ? ` (${r.due})` : ""}${r.domain ? ` · ${r.domain}` : ""}`)
              .join("\n"),
        );
      }
      if (events.length > 0) {
        lines.push(
          "Calendrier aujourd’hui :\n" +
            events.map((e) => `- ${e.title} (${e.start.slice(11, 16)}${e.end ? `–${e.end.slice(11, 16)}` : ""})`).join("\n"),
        );
      }
      if (projects.length > 0) {
        lines.push(
          "Projets actifs :\n" +
            projects.map((p) => `- ${p.title} (slug: ${p.slug}, id: ${p.id})`).join("\n"),
        );
      }
      const title = clean === "/" || clean === "/today" ? "Aujourd’hui" : clean.startsWith("/tickets") ? "Projets & Tickets" : "Work Board";
      return { route, kind: "work", title, context: lines.join("\n\n").slice(0, 7_000) };
    } catch { /* fall through */ }
  }

  if (clean === "/inbox") {
    try {
      const reqPage = await service.requestsForPage();
      const owed = reqPage.requests.filter((r) => tabOf(r) === "owe");
      const lines = [
        `Cartes Inbox en attente de ${ownerDisplayName(service)} : ${owed.length}`,
        ...owed.slice(0, 14).map((r) => `- [${r.id}] (${r.kind}) ${r.document?.title ?? r.text.slice(0, 100)} -> /inbox/${encodeURIComponent(r.id)}`),
      ];
      return { route, kind: "inbox", title: "Inbox", context: lines.join("\n").slice(0, 6_000) };
    } catch { /* fall through */ }
  }

  if (clean.startsWith("/agents") || clean.startsWith("/roles/") || clean.startsWith("/main-agents/")) {
    try {
      const mainAgents = service.mainAgents.snapshot().entries;
      const roles = service.personalAgents.all();
      const rooms = service.rooms.list().filter((r) => r.status === "open").slice(0, 8);
      const lines: string[] = [
        "Agents principaux :\n" +
          mainAgents.map((e) => `- ${e.label} (${e.id}, provider: ${e.provider})`).join("\n"),
        "Rôles personnels :\n" +
          roles.map((r) => `- ${r.role} : statut=${r.status}, enabled=${r.enabled} -> /roles/${r.role}`).join("\n"),
      ];
      if (rooms.length > 0) {
        lines.push(
          "Rooms ouvertes :\n" +
            rooms.map((r) => `- [${r.id}] ${r.title} (${r.messageCount} msgs) -> /agents/rooms?room=${encodeURIComponent(r.id)}`).join("\n"),
        );
      }
      return { route, kind: "agents", title: "Agents", context: lines.join("\n\n").slice(0, 6_000) };
    } catch { /* fall through */ }
  }

  if (clean.startsWith("/calendrier")) {
    try {
      const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const cal = await service.calendar.snapshot({ from: `${todayIso}T00:00:00.000Z`, to: `${nextWeek}T23:59:59.999Z` }, { refresh: false });
      const lines = [
        `Calendrier (${todayIso} → ${nextWeek}) — ${cal.events.length} événements :`,
        ...cal.events.slice(0, 18).map((e) => `- ${e.start.slice(0, 16).replace("T", " ")} : ${e.title}`),
      ];
      return { route, kind: "calendar", title: "Calendrier", context: lines.join("\n").slice(0, 5_000) };
    } catch { /* fall through */ }
  }

  if (clean.startsWith("/apprendre")) {
    try {
      const due = service.fsrs.dueQueue(12);
      const lines = [
        `Concepts FSRS à réviser (${due.length}) :`,
        ...due.map((c) => `- ${c.title} (${c.conceptId})`),
      ];
      return { route, kind: "learn", title: "Apprendre", context: lines.join("\n").slice(0, 4_000) };
    } catch { /* fall through */ }
  }

  return { route, kind: "board", title: null, context: "" };
}

function readPageContext(service: BoardService, pageId?: string, store?: NoteStore): { title: string | null; excerpt: string | null } {
  if (!pageId) return { title: null, excerpt: null };
  try {
    if (!store || store === "page") {
      const page = service.pages.get(pageId);
      let excerpt: string | null = null;
      try {
        const html = service.pages.html(pageId, page.latest.version).toString("utf8");
        excerpt = stripHtmlBrief(html);
      } catch {
        // Optional excerpt
      }
      return { title: page.title ?? null, excerpt };
    }
    if (store === "artifact") {
      const detail = service.artifacts.detail(pageId);
      const doc = detail.document as { blocks?: Array<{ text?: string; markdown?: string; title?: string }> } | null | undefined;
      const snippet = doc?.blocks
        ?.map((b) => [b.title, b.text, b.markdown].filter(Boolean).join(" "))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 1_600);
      return { title: detail.artifact.title ?? null, excerpt: snippet || null };
    }
  } catch {
    // Missing page/artifact is non-fatal for Ask.
  }
  return { title: null, excerpt: null };
}

/**
 * Slim live memory brief for `/api/leclicky/session` (< 1.5 KB).
 * Intentionally does NOT embed `readRouteContext` (which caused a 9.5 KB duplicate page
 * injection and 1,450 ms `/` session mint latency in Audit #55); live route content is
 * passed once via `liveContextRef` and full pages are loaded on demand via `read_page`.
 */
export async function buildLiveMemoryBrief(
  service: BoardService,
  getT3Hub: () => T3ThreadHub,
  body: Record<string, unknown>,
): Promise<string> {
  const lines: string[] = [];
  const route = typeof body.route === "string" ? body.route.trim() : "";
  const pageTitle = typeof body.pageTitle === "string" ? body.pageTitle.trim() : "";
  if (route || pageTitle) {
    lines.push(`Page active: ${pageTitle || route} (${route || "/"})`);
  }

  const [reqRes, t3Res] = await Promise.allSettled([
    service.requestsForPage(),
    getT3Hub().overview(),
  ]);

  if (reqRes.status === "fulfilled") {
    const owed = reqRes.value.requests.filter((r) => tabOf(r) === "owe");
    lines.push(`Inbox en attente (${ownerDisplayName(service)} doit répondre): ${owed.length}`);
    for (const r of owed.slice(0, 4)) {
      lines.push(`  - [${r.id}] ${r.document?.title ?? r.text.slice(0, 100)}`);
    }
  }

  try {
    const due = service.fsrs.dueQueue(5);
    if (due.length > 0) {
      lines.push(`Concepts FSRS à réviser (${due.length}+): ${due.map((c) => c.title).join(", ")}`);
    }
  } catch {
    // Non-blocking
  }

  if (t3Res.status === "fulfilled") {
    const t3 = t3Res.value;
    if (t3.engine.state === "connected") {
      const active = t3.threads.filter((t) => !t.archived);
      const working = active.filter((t) => t.working || t.waitingForApproval);
      lines.push(`Threads T3 Code: ${active.length} actifs (${working.length} en cours / en attente), écriture=${t3.canOperate ? "oui" : "lecture seule"}`);
      for (const th of (working.length ? working : active).slice(0, 4)) {
        lines.push(`  - ${th.title} [${th.status}] (${th.projectName ?? "projet"}) id=${th.id}`);
      }
    } else {
      lines.push(`Threads T3 Code: déconnecté (${t3.engine.reason})`);
    }
  }

  return lines.join("\n");
}

function summarizeBoardOverview(service: BoardService, getT3Hub: () => T3ThreadHub) {
  return (async () => {
    const [reqResult, t3Result] = await Promise.allSettled([
      service.requestsForPage(),
      getT3Hub().overview(),
    ]);
    const owed = reqResult.status === "fulfilled"
      ? reqResult.value.requests
          .filter((r) => tabOf(r) === "owe")
          .slice(0, 8)
          .map((r) => ({ id: r.id, title: r.document?.title ?? r.text.slice(0, 100), kind: r.kind, askedAt: r.askedAt }))
      : [];
    let fsrsDue: Array<{ conceptId: string; title: string; status: string; retrievability: number; urgency: number }> = [];
    try {
      fsrsDue = service.fsrs.dueQueue(8).map((c) => ({
        conceptId: c.conceptId,
        title: c.title,
        status: c.status,
        retrievability: Math.round(c.retrievability * 100),
        urgency: Math.round(c.urgency),
      }));
    } catch {
      // Non-fatal
    }
    const t3 = t3Result.status === "fulfilled" ? t3Result.value : null;
    const threads = t3 && t3.engine.state === "connected"
      ? t3.threads
          .filter((th) => !th.archived)
          .slice(0, 8)
          .map((th) => ({
            id: th.id,
            title: th.title,
            projectName: th.projectName,
            status: th.status,
            working: th.working,
            waitingForApproval: th.waitingForApproval,
          }))
      : [];
    return {
      ok: true,
      inboxOwedCount: owed.length,
      inboxOwed: owed,
      fsrsDueCount: fsrsDue.length,
      fsrsDue,
      t3Connected: t3?.engine.state === "connected",
      t3CanOperate: t3?.canOperate ?? false,
      threads,
    };
  })();
}

export function registerLeClickyApi(app: Hono, service: BoardService, deps: LeClickyApiDeps): void {
  const isTenant = Boolean(service.runtime.tenant);
  const ownerName = ownerDisplayName(service);
  const ownerActor = ownerActorId(service);
  let cachedRuntime: LeClickyRuntime | undefined = deps.runtime;
  const runtime = () =>
    (cachedRuntime ??= isTenant
      ? createTenantScopedLeClickyRuntime(service, deps.getTenantKeys, deps.fetchImpl)
      : createLeClickyRuntime({ defaultModelProvider: "antigravity" }));

  const modelsHandler = () => createModelsStatusHandler(runtime());
  const runHandler = () => createRunModelHandler(runtime());
  const speakHandler = () => createSpeakHandler(runtime(), { voice: "marin" });
  let cachedVisualHandler: ((req: Request) => Promise<Response>) | undefined;
  const visualHandler = () =>
    (cachedVisualHandler ??= createVisualExplainerHandler(runtime(), {
      provider: "openai",
      fallbackProvider: isTenant ? "openai" : "antigravity",
      depth: "fast",
      timeoutMs: 25_000,
    }));
  const sessionHandler = () =>
    createRealtimeSessionHandler(runtime(), {
      resolveSession: async (req, body) => {
        const routeFromHeader = req.headers.get("x-mb-route") || "";
        const mergedBody = { ...body, route: typeof body.route === "string" && body.route ? body.route : routeFromHeader };
        let queryVoiceModel: string | null = null;
        try {
          queryVoiceModel = new URL(req.url).searchParams.get("voiceModel");
        } catch {
          // Non-URL request
        }
        const voiceModel = normalizeClickyVoiceModel(
          body.voiceModel ?? queryVoiceModel ?? req.headers.get("x-clicky-voice-model") ?? DEFAULT_CLICKY_VOICE_MODEL,
        );
        const memoryBrief = await buildLiveMemoryBrief(service, deps.getT3Hub, mergedBody);
        const instructions = buildSlimVoiceInstructions({ memoryBrief });
        const systemPromptStats = {
          ...getClickyPromptStats(),
          memoryBriefChars: memoryBrief.length,
          instructionsChars: instructions.length,
        };
        return {
          session: {
            model: voiceModel,
            voice: typeof body.voice === "string" ? body.voice : "marin",
          },
          extra: {
            memoryBrief,
            voiceModel,
            tools: CLICKY_VOICE_TOOLS,
            instructions,
            systemPromptStats,
          },
        };
      },
    });

  // Readiness report (GET). Blocked in observer mode to avoid probing local credentials.
  app.get("/api/leclicky/models", async (c) => {
    if (deps.observerRead(c)) {
      return c.json({ error: "Observer mode is read-only.", code: "OBSERVER_READ_ONLY" }, 403);
    }
    return modelsHandler()(c.req.raw);
  });

  // Instant full-page context reader for Clicky (0-latency grounding on route open & route switch).
  app.get("/api/leclicky/context", async (c) => {
    if (deps.observerRead(c)) {
      return c.json({ error: "Observer mode is read-only.", code: "OBSERVER_READ_ONLY" }, 403);
    }
    const route = c.req.query("route") ?? "/";
    const ctx = await readRouteContext(service, route);
    return c.json({ ok: true, ...ctx, content: ctx.context });
  });

  // Ephemeral OpenAI Realtime WebRTC token + live La Régie memoryBrief.
  app.post("/api/leclicky/session", async (c) => {
    const refused = deps.ownerOnly(c);
    if (refused) return refused;
    return sessionHandler()(c.req.raw);
  });

  // TTS streaming endpoint (GET for <audio src> playback + POST).
  app.get("/api/leclicky/speak", async (c) => {
    if (deps.observerRead(c)) {
      return c.json({ error: "Observer mode is read-only.", code: "OBSERVER_READ_ONLY" }, 403);
    }
    return speakHandler().GET(c.req.raw);
  });
  app.post("/api/leclicky/speak", async (c) => {
    const refused = deps.ownerOnly(c);
    if (refused) return refused;
    return speakHandler().POST(c.req.raw);
  });

  // Direct model router (Antigravity Gemini / OpenAI / Local / Claude Code).
  app.post("/api/leclicky/run", async (c) => {
    const refused = deps.ownerOnly(c);
    if (refused) return refused;
    return runHandler()(c.req.raw);
  });

  // Live Visual Studio v2 — System 2 visual explainer synthesis (flow / 3d / interactive sandbox).
  app.post("/api/leclicky/visual", async (c) => {
    const refused = deps.ownerOnly(c);
    if (refused) return refused;
    return visualHandler()(c.req.raw);
  });

  // Inline Notion `/image` insertion on native documents (local upload or AI-generated diagram/illustration).
  const InsertImageSchema = z.discriminatedUnion("mode", [
    z.object({
      mode: z.literal("upload"),
      filename: z.string().min(1).max(160),
      mimeType: z.string().min(1).max(80),
      dataBase64: z.string().min(8).max(11_000_000),
      alt: z.string().max(280).optional(),
      caption: z.string().max(400).optional(),
      width: z.number().int().min(16).max(8192).optional(),
      height: z.number().int().min(16).max(8192).optional(),
      afterBlockId: z.string().max(80).nullable().optional(),
      expectedRevision: z.string().max(120).nullable().optional(),
    }),
    z.object({
      mode: z.literal("generate"),
      prompt: z.string().trim().min(2).max(1200),
      style: z.enum(["diagram", "illustration"]).optional(),
      alt: z.string().max(280).optional(),
      caption: z.string().max(400).optional(),
      afterBlockId: z.string().max(80).nullable().optional(),
      expectedRevision: z.string().max(120).nullable().optional(),
    }),
  ]);

  const MIME_TO_EXT: Record<string, string> = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/svg+xml": ".svg",
  };

  const sanitizeSvgOutput = (raw: string): { svg: string; width: number; height: number } | null => {
    const match = raw.match(/<svg[\s\S]*?<\/svg>/i);
    if (!match) return null;
    let svg = match[0]
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/javascript:/gi, "");
    if (!/\bxmlns=/.test(svg)) {
      svg = svg.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    const vb = /viewBox=["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(svg);
    const width = vb ? Math.max(320, Math.min(2000, Math.round(Number(vb[1]) || 1200))) : 1200;
    const height = vb ? Math.max(200, Math.min(1600, Math.round(Number(vb[2]) || 680))) : 680;
    return { svg, width, height };
  };

  app.post("/api/artifacts/:id/insert-image", async (c) => {
    const refused = deps.ownerOnly(c);
    if (refused) return refused;
    const id = c.req.param("id");
    const parsed = InsertImageSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ ok: false, error: "Requête d'insertion d'image invalide.", issues: parsed.error.issues }, 400);
    }
    const input = parsed.data;
    try {
      if (input.mode === "upload") {
        const ext = MIME_TO_EXT[input.mimeType.toLowerCase()];
        if (!ext) {
          return c.json({ ok: false, error: `Format image non supporté (${input.mimeType}).` }, 400);
        }
        const cleaned = input.dataBase64.replace(/^data:[^;]+;base64,/, "");
        const bytes = Buffer.from(cleaned, "base64");
        if (!bytes.length || bytes.length > 7 * 1024 * 1024) {
          return c.json({ ok: false, error: "Image vide ou supérieure à 7 Mo." }, 400);
        }
        const safeFilename = input.filename.toLowerCase().endsWith(ext)
          ? input.filename
          : `${input.filename.replace(/\.[^.]+$/, "")}${ext}`;
        const res = service.nativeDocuments.insertImageBlock(
          id,
          {
            expectedRevision: input.expectedRevision ?? null,
            afterBlockId: input.afterBlockId ?? null,
            filename: safeFilename,
            bytes,
            alt: input.alt?.trim() || safeFilename.replace(/\.[^.]+$/, ""),
            caption: input.caption ?? null,
            width: input.width ?? 1200,
            height: input.height ?? 680,
          },
          { provider: "cli", sessionId: null },
        );
        service.workspaceView.invalidate();
        service.payloads.invalidate();
        service.emitPagePatch({
          kind: "document",
          id,
          version: null,
          revision: res.revision,
          domId: res.blockId,
          selector: null,
          heading: null,
          originalText: null,
          mode: "replace",
          patchHtml: "",
          matchedBy: "insert-image",
          summary: `Image ajoutée (${safeFilename})`,
          at: new Date().toISOString(),
        });
        return c.json({ ok: true, ...res, generatedBy: "upload" }, 201);
      }

      // AI image generation mode (`diagram` SVG or `illustration` raster via OpenAI Images with SVG fallback)
      const style = input.style ?? "diagram";
      let bytes: Buffer | null = null;
      let filename = "visuel-ia.svg";
      let width = 1200;
      let height = 680;
      let generatedBy = "svg-diagram";

      if (style === "illustration") {
        const openaiKey = isTenant
          ? deps.getTenantKeys?.().openai?.trim()
          : process.env.OPENAI_API_KEY?.trim();
        if (openaiKey) {
          try {
            const imgRes = await fetch("https://api.openai.com/v1/images/generations", {
              method: "POST",
              headers: {
                Authorization: `Bearer ${openaiKey}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                model: "gpt-image-1",
                prompt: `${input.prompt}. Clean editorial technical illustration, crisp typography if any, balanced composition, no clutter.`,
                size: "1536x1024",
              }),
              signal: AbortSignal.timeout(45_000),
            });
            if (imgRes.ok) {
              const payload = (await imgRes.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
              const first = payload.data?.[0];
              if (first?.b64_json) {
                bytes = Buffer.from(first.b64_json, "base64");
                filename = "illustration-ia.png";
                width = 1536;
                height = 1024;
                generatedBy = "openai-gpt-image-1";
              }
            }
          } catch {
            // Fall through gracefully to crisp SVG synthesis
          }
        }
      }

      if (!bytes) {
        const svgSystem = [
          "You design publication-grade editorial technical diagrams as a single self-contained SVG.",
          "Return ONLY raw <svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1200 680\">...</svg> markup, with no markdown fences and no prose.",
          "Rules:",
          "- Crisp neutral editorial background (#0f172a slate card or clean subtle gradient) with high-contrast readable typography (font-family: system-ui, -apple-system, sans-serif, font-size 14px-24px).",
          "- Use clean rounded cards, clear labels, directional arrows with <marker>, generous spacing, zero overlapping text.",
          "- Strictly NO <script>, NO inline event handlers (onclick, onload, etc.), NO external URLs or <foreignObject>.",
          "- Match the user's language (French if prompt is French).",
        ].join("\n");
        let svgText: string | null = null;
        const svgProviders = isTenant ? (["openai"] as const) : (["openai", "antigravity"] as const);
        for (const provider of svgProviders) {
          try {
            const modelRes = await runtime().models.run({
              provider,
              depth: "fast",
              maxOutputTokens: 4500,
              system: svgSystem,
              prompt: `Crée un schéma clair, précis et lisible illustrant : ${input.prompt}`,
            });
            const cleaned = sanitizeSvgOutput(modelRes.text);
            if (cleaned) {
              svgText = cleaned.svg;
              width = cleaned.width;
              height = cleaned.height;
              generatedBy = `${provider}-svg`;
              break;
            }
          } catch {
            // Try fallback provider
          }
        }
        if (!svgText) {
          return c.json({ ok: false, error: "Impossible de générer le visuel IA pour le moment." }, 502);
        }
        bytes = Buffer.from(svgText, "utf8");
        filename = "schema-ia.svg";
      }

      const res = service.nativeDocuments.insertImageBlock(
        id,
        {
          expectedRevision: input.expectedRevision ?? null,
          afterBlockId: input.afterBlockId ?? null,
          filename,
          bytes,
          alt: input.alt?.trim() || input.prompt.slice(0, 180),
          caption: input.caption?.trim() || input.prompt.slice(0, 260),
          width,
          height,
        },
        { provider: "cli", sessionId: null },
      );
      service.workspaceView.invalidate();
      service.payloads.invalidate();
      service.emitPagePatch({
        kind: "document",
        id,
        version: null,
        revision: res.revision,
        domId: res.blockId,
        selector: null,
        heading: null,
        originalText: null,
        mode: "replace",
        patchHtml: "",
        matchedBy: "insert-image",
        summary: `Visuel IA ajouté : ${input.prompt.slice(0, 120)}`,
        at: new Date().toISOString(),
      });
      return c.json({ ok: true, ...res, generatedBy }, 201);
    } catch (err) {
      const status = typeof (err as { status?: number })?.status === "number" ? (err as { status: number }).status : 500;
      const code = (err as { code?: string })?.code;
      return c.json({ ok: false, code, error: err instanceof Error ? err.message : String(err) }, status as 400 | 404 | 409 | 500);
    }
  });

  // Helper: run fast specialist model with OpenAI <-> Antigravity fallback and script-completeness validation.
  const runStudioModel = async (system: string, prompt: string, maxOutputTokens = 6000) => {
    const providers: Array<"openai" | "antigravity"> = ["openai", "antigravity"];
    let lastResult: Awaited<ReturnType<ReturnType<typeof runtime>["models"]["run"]>> | null = null;
    let lastErr: unknown = null;
    for (const provider of providers) {
      try {
        const res = await runtime().models.run({
          provider,
          depth: "fast",
          maxOutputTokens,
          system,
          prompt,
        });
        lastResult = res;
        const parsed = extractMetaAndHtml(res.text);
        if (parsed.html && parsed.html.length >= 40 && hasBalancedScripts(parsed.html)) {
          return res;
        }
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastResult) return lastResult;
    throw lastErr ?? new Error("Aucun modèle studio disponible.");
  };

  // Dedicated fast JSON runner for Living Paper — avoids runStudioModel’s HTML check that forced a redundant 2nd provider call!
  const runJsonStudioModel = async (system: string, prompt: string, maxOutputTokens = 1400) => {
    // Try fast non-reasoning gpt-4.1-mini first (gpt-4.1-nano is deprecated/404), then gpt-4o-mini, then default OpenAI, then Antigravity.
    const attempts: Array<{ provider: "openai" | "antigravity"; model?: string; depth?: "fast" }> = [
      { provider: "openai", model: "gpt-4.1-mini" },
      { provider: "openai", model: "gpt-4o-mini" },
      { provider: "openai", depth: "fast" },
      { provider: "antigravity", depth: "fast" },
    ];
    let lastResult: Awaited<ReturnType<ReturnType<typeof runtime>["models"]["run"]>> | null = null;
    let lastErr: unknown = null;
    for (const attempt of attempts) {
      try {
        const res = await runtime().models.run({
          provider: attempt.provider,
          ...(attempt.model ? { model: attempt.model } : {}),
          ...(attempt.depth ? { depth: attempt.depth } : {}),
          maxOutputTokens,
          system,
          prompt,
        });
        lastResult = res;
        const match = res.text.match(/\{[\s\S]*\}/);
        if (match) {
          try {
            JSON.parse(match[0]);
            return res;
          } catch {
            // Try fallback if malformed JSON
          }
        }
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastResult) return lastResult;
    throw lastErr ?? new Error("Aucun modèle Living Paper disponible.");
  };

  // Unchained Motion Explorable Studio (Bret Victor / Ciechanowski / Little Bit Better) rendered in BoardCanvas.
  app.post("/api/leclicky/explorable", async (c) => {
    const refused = deps.ownerOnly(c);
    if (refused) return refused;

    const input = ExplorableInputSchema.parse(await c.req.json());
    const startedAt = Date.now();
    const mode = input.mode ?? "explorable";
    const route = input.route || (input.pageId ? `/artifacts/${encodeURIComponent(input.pageId)}` : "");
    let pageCtxText = "";
    let resolvedTitle = input.pageTitle || "";
    if (route) {
      try {
        const ctx = await readRouteContext(service, route);
        pageCtxText = ctx.context.slice(0, 7_000);
        if (!resolvedTitle && ctx.title) resolvedTitle = ctx.title;
      } catch {
        // Best effort
      }
    }

    const system = [
      "Tu es un directeur artistique et ingénieur en explications interactives de niveau Bret Victor, Bartosz Ciechanowski, Pudding.cool et Little Bit Better.",
      "Ta mission : produire UN fragment HTML/CSS/SVG/JS 100% autonome, fluide, animé et manipulable qui s'affiche dans BoardCanvas (iframe sandbox='allow-scripts', AUCUNE librairie externe, AUCUN CDN, AUCUN fetch).",
      "DESIGN & THÈME (OBLIGATOIRE) :",
      "- Utilise UNIQUEMENT les variables CSS déjà injectées par le La Régie : var(--bg), var(--surface), var(--ink), var(--muted), var(--accent), var(--border) (avec des accents lisibles #3b82f6, #10b981, #f59e0b, #ef4444, #8b5cf6). Jamais de texte noir sur fond sombre ni blanc sur fond clair.",
      "- Mise en page aérée, 100% responsive (width: 100%, max-width: 860px, margin: 0 auto, font-family: system-ui, -apple-system, sans-serif). AUCUN height: 100vh.",
      "MOUVEMENT & INTERACTIVITÉ (ZÉRO BOÎTES STATIQUES) :",
      "- Anime réellement le mécanisme : traits dessinés au trait SVG (stroke-dasharray/stroke-dashoffset avec bouton 'Rejouer'), flux de données/particules en mouvement (<animateMotion> ou requestAnimationFrame 60fps), transitions fluides sur les barres/courbes.",
      "- Ajoute 1 à 3 contrôles VRAIMENT utiles liés aux données/concepts de la page (slider continu avec lecture chiffrée en direct, toggle Avant/Après ou Contrôle/Test, onglets de vrais cas/exemples) — jamais de bouton décoratif.",
      "- Chaque chiffre/étiquette doit venir du contenu réel fourni (si un chiffre n'est pas mesuré, indique-le clairement).",
      "- N'écris pas de murs de texte : 1 courte phrase d'ancrage au-dessus ou à côté de la figure vivante, labels nets sans chevauchement.",
      "FORMAT DE SORTIE STRICT :",
      "1) Un bloc JSON court :",
      "```json",
      '{"title":"Titre court","subtitle":"Sous-titre 1 ligne","caption":"Ce qu’on observe en bougeant le contrôle"}',
      "```",
      "2) Suivi immédiatement d'un bloc ```html contenant <style>...</style> + le markup + <script>...</script> (tout encapsulé dans une IIFE).",
    ].join("\n");

    const promptParts = [
      `Mode souhaité : ${mode}`,
      input.title ? `Titre demandé : ${input.title}` : "",
      `Objectif d’explication : ${input.goal}`,
      input.firstFact ? `Premier fait clé à mettre en scène : ${input.firstFact}` : "",
      resolvedTitle ? `Page active : ${resolvedTitle}` : "",
      input.element
        ? [
            `## Élément exact ciblé par ${ownerName}`,
            `Tag: <${input.element.tag}>${input.element.domId ? ` #${input.element.domId}` : ""}${input.element.sectionHeading ? ` · Section: ${input.element.sectionHeading}` : ""}`,
            input.element.state ? `État live (data-mb-state): ${input.element.state}` : "",
            input.element.selectedText ? `Passage/partie ciblée: ${input.element.selectedText}` : "",
            `Texte de l’élément: ${input.element.text.slice(0, 600)}`,
            `HTML de l’élément:\n${input.element.htmlSnippet.slice(0, 2200)}`,
          ]
            .filter(Boolean)
            .join("\n")
        : "",
      pageCtxText ? `## Contexte de la page\n${pageCtxText}` : "",
    ].filter(Boolean);

    const runResult = await runStudioModel(system, promptParts.join("\n\n"));
    const parsed = extractMetaAndHtml(runResult.text);
    if (!parsed.html || parsed.html.length < 40) {
      return c.json({ ok: false, error: "Le modèle n’a pas retourné de visuel HTML exploitable." }, 502);
    }

    const payload: ClickyExplorableResponse = {
      ok: true,
      title: parsed.title || input.title || input.goal.slice(0, 72),
      subtitle: parsed.subtitle,
      mode,
      html: parsed.html,
      caption: parsed.caption,
      summary: parsed.summary || parsed.caption,
      provider: runResult.provider,
      model: runResult.model,
      timingMs: Date.now() - startedAt,
    };
    return c.json(payload);
  });

  // Same-origin Wikimedia Commons real photo lookup + proxy (strict CSP safe, cached).
  app.get("/api/leclicky/photo/search", async (c) => {
    const q = (c.req.query("q") || "").trim();
    if (!q) return c.json({ ok: false, error: "Paramètre q manquant." }, 400);
    const photo = await searchWikimediaPhoto(q);
    if (!photo) return c.json({ ok: false, error: "Aucune photo trouvée." }, 404);
    return c.json({ ok: true, ...photo });
  });

  app.get("/api/leclicky/photo/proxy", async (c) => {
    const id = (c.req.query("id") || "").trim();
    if (!id) return c.text("Missing id", 400);
    const img = await fetchProxiedPhoto(id);
    if (!img) return c.text("Not found", 404);
    return new Response(Buffer.from(img.bytes), {
      status: 200,
      headers: {
        "Content-Type": img.contentType,
        "Cache-Control": "public, max-age=3600",
      },
    });
  });

  // Living Paper Visual Director — returns a clean, interactive graph-paper notebook spec grounded in the active page.
  const livingPaperSchema = z.object({
    goal: z.string().min(1).max(1600),
    title: z.string().max(120).optional(),
    kicker: z.string().max(60).optional(),
    route: z.string().max(300).optional(),
    pageId: z.string().max(200).optional(),
    pageTitle: z.string().max(240).optional(),
    pageContext: z.string().max(4800).optional(),
    includePhotos: z.boolean().optional(),
    pageImages: z.array(z.object({ src: z.string().max(400_000), alt: z.string().max(240).optional() })).max(4).optional(),
    element: ElementContextSchema.optional().nullable(),
  });

  app.post("/api/leclicky/living-paper", async (c) => {
    const refused = deps.ownerOnly(c);
    if (refused) return refused;
    const raw = await c.req.json().catch(() => null);
    const parsedReq = livingPaperSchema.safeParse(raw);
    if (!parsedReq.success) {
      return c.json({ ok: false, error: "Requête Living Paper invalide." }, 400);
    }
    const input = parsedReq.data;
    const startedAt = Date.now();

    const route = input.route || (input.pageId ? `/artifacts/${encodeURIComponent(input.pageId)}` : "");
    let pageCtxText = "";
    let resolvedTitle = input.pageTitle || "";
    if (route) {
      try {
        const ctx = await readRouteContext(service, route);
        pageCtxText = ctx.context.slice(0, 3200);
        if (!resolvedTitle && ctx.title) resolvedTitle = ctx.title;
      } catch {
        // Best effort
      }
    }
    if (input.pageContext && input.pageContext.trim().length > pageCtxText.length) {
      pageCtxText = input.pageContext.trim().slice(0, 3600);
    }

    const system = [
      "Tu es le Directeur Visuel de Clicky Living Paper — un cahier quadrillé translucide ultra-épuré et INTERACTIF inspiré de HeyClicky + Bret Victor.",
      "Tu ne génères JAMAIS de HTML ni de CSS. Tu retournes UNIQUEMENT un objet JSON strict (LivingPaperSpec) que le moteur graphique dessine au feutre à 60 fps pendant que la voix explique.",
      "PRINCIPES DE GOÛT ABSOLU :",
      "- Ancré à 100 % dans le sujet et les VRAIS chiffres de la page active (jamais d’exemples génériques hors sujet, jamais de chiffres inventés).",
      "- Aéré, minimal, zéro surcharge : 1 titre court percutant (<= 40 car.), 1 seul bloc visuel central (prCurve OU curve OU table OU sketch), 2 à 3 formules courtes, et 1 ligne de conclusion/défi.",
      "- Choisis le bon bloc visuel central :",
      "  • Pipeline / architecture / étapes : sketch de 3 à 4 nœuds courts et flèches. CONTRAINTE STRICTE : chaque nœud a label <= 18 caractères et sub <= 28 caractères (JAMAIS une phrase entière dans une boîte !).",
      "  • Compromis continu (quantification INT8, seuil, taille en px) : curve avec points [[x,y]...] (0..1) et un slider interactif.",
      "  • Comparaison / classement / avant-après : table avec interactiveAp: true ou cells {mark:'ok'|'bad'}.",
      "  • Précision / Rappel / mAP : prCurve avec 5 détections réalistes (label, score, correct).",
      "- POLAROIDS (0 à 2 max) :",
      "  • Si des photos réelles de la page sont listées ci-dessous et éclairent l’explication, réutilise-les en mettant pageImageIndex: 0 ou 1 (zéro latence, 100 % exactes !).",
      `  • N’inclus JAMAIS interactive: "bbox_iou" sauf si ${ownerName} demande explicitement l’IoU ou mAP@50 vs mAP@75.`,
      `  • Si aucune photo n’est indispensable (ou que la photo est déjà sous les yeux de ${ownerName} sur la page), mets polaroids: [].`,
      "  • Si tu cherches sur Wikimedia, utilise uniquement 2 à 3 mots anglais simples et concrets (ex: \"quadcopter drone\", \"thermal infrared camera\").",
      "SCHEMA JSON STRICT (retourne UNIQUEMENT le bloc JSON, rien d’autre) :",
      "{",
      '  "kicker": "2-4 mots minuscules (ex: usine vlm int8)",',
      '  "title": "Titre court manuscrit",',
      '  "subtitle": "Sous-titre bref optionnel (<= 65 car.)",',
      '  "polaroids": [{ "pageImageIndex": 0, "query": "english photo query (si pas pageImageIndex)", "title": "Légende courte", "subtitle": "1 ligne max", "tilt": -2, "status": "ok|bad|neutral" }],',
      '  "prCurve": { "xLabel": "Rappel", "yLabel": "Précision", "areaLabel": "AP", "detections": [{ "label": "Drone #1", "score": 0.94, "correct": true }], "totalPositives": 3, "threshold": 0.25 },',
      '  "curve": { "xLabel": "Axe X", "yLabel": "Axe Y", "areaLabel": "Zone", "points": [[0,0.9],[0.5,0.75],[1,0.2]], "stepped": false, "slider": { "label": "Paramètre", "min": 4, "max": 32, "step": 2, "value": 10, "unit": "px", "mode": "cutoff" } },',
      '  "table": { "headers": ["Cas", "1re prédiction", "2e prédiction", "Score"], "rows": [{ "label": "Avant", "cells": [{ "mark": "bad" }, { "mark": "ok" }], "metric": "50 %" }], "interactiveAp": true, "footer": "Ligne de conclusion" },',
      '  "sketch": { "nodes": [{ "id": "a", "label": "1 · Proposeur", "sub": "SAM 3 / YOLOE-26", "tone": "blue" }], "edges": [{ "from": "a", "to": "b", "label": "boîtes" }] },',
      '  "formulas": ["L_GT : classes et boîtes annotées", "α · L_logit : scores du professeur", "β · L_CWD : cartes FPN canal par canal"],',
      '  "challenge": "Micro-défi ou point clé en 1 ligne."',
      "}",
    ].join("\n");

    const pageImgs = Array.isArray(input.pageImages) ? input.pageImages.slice(0, 2) : [];
    const pageImgsPrompt = pageImgs.length > 0 && input.includePhotos !== false
      ? "Photos réelles disponibles sur la page ouverte :\n" + pageImgs.map((im, idx) => `- pageImageIndex: ${idx} → ${im.alt || "Photo de la page"}`).join("\n")
      : "";

    const prompt = [
      input.title ? `Titre souhaité : ${input.title}` : "",
      input.kicker ? `Thème : ${input.kicker}` : "",
      `Demande d’explication : ${input.goal}`,
      input.includePhotos === false ? "Ne mets pas de Polaroids photo (polaroids: [])." : "Inclus 1 à 2 Polaroids uniquement si une photo réelle aide vraiment.",
      pageImgsPrompt,
      resolvedTitle ? `Page active : ${resolvedTitle}` : "",
      input.element?.text ? `Passage ciblé : ${input.element.text.slice(0, 500)}` : "",
      pageCtxText ? `Contexte de la page :\n${pageCtxText}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const runResult = await runJsonStudioModel(system, prompt, 1600);
    const jsonMatch = runResult.text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return c.json({ ok: false, error: "Le modèle n’a pas retourné de JSON Living Paper." }, 502);
    }
    let parsedSpec: LivingPaperSpec;
    try {
      parsedSpec = JSON.parse(jsonMatch[0]) as LivingPaperSpec;
    } catch {
      return c.json({ ok: false, error: "JSON Living Paper invalide." }, 502);
    }

    // Resolve Polaroids: prefer instant real page photos when requested, then pre-verified Wikimedia
    if (Array.isArray(parsedSpec.polaroids) && parsedSpec.polaroids.length > 0) {
      parsedSpec.polaroids = parsedSpec.polaroids.slice(0, 2);
      const wantIoU = /\b(iou|map@|bo[iî]te|bounding|pr[eé]cision|rappel)\b/i.test(input.goal + " " + (input.title || ""));
      await Promise.all(
        parsedSpec.polaroids.map(async (pol, idx) => {
          if (!wantIoU && pol.interactive === "bbox_iou") {
            delete pol.interactive;
          }
          if (typeof pol.pageImageIndex === "number" && pageImgs[pol.pageImageIndex]?.src) {
            pol.imageUrl = pageImgs[pol.pageImageIndex]!.src;
            pol.credit = "Photo réelle de la page";
          } else if (!pol.imageUrl && pol.query) {
            const resolved = await searchWikimediaPhoto(pol.query);
            if (resolved) {
              pol.imageUrl = resolved.imageUrl;
              pol.credit = resolved.credit;
            } else if (pageImgs[idx]?.src) {
              pol.imageUrl = pageImgs[idx]!.src;
              pol.credit = "Photo réelle de la page";
            }
          }
          if (typeof pol.tilt !== "number") pol.tilt = idx === 0 ? -2.1 : 1.9;
        }),
      );
      // NEVER send an unresolved polaroid (eliminates empty grey placeholder boxes forever)
      parsedSpec.polaroids = parsedSpec.polaroids.filter((p) => Boolean(p.imageUrl));
    }

        if (Array.isArray(parsedSpec.formulas)) {
      parsedSpec.formulas = parsedSpec.formulas.slice(0, 3);
    }

    const responsePayload: LivingPaperResponse = {
      ok: true,
      spec: {
        ...parsedSpec,
        title: parsedSpec.title || input.title || input.goal.slice(0, 60),
        kicker: parsedSpec.kicker || input.kicker || "living paper",
      },
      provider: runResult.provider,
      model: runResult.model,
      timingMs: Date.now() - startedAt,
    };
    return c.json(responsePayload);
  });

  // Live DOM Patch Synthesizer (Voie 2 — upgrade a figure, table, or block in place with live preview).
  app.post("/api/leclicky/patch-element", async (c) => {
    const refused = deps.ownerOnly(c);
    if (refused) return refused;

    const input = PatchPreviewInputSchema.parse(await c.req.json());
    const startedAt = Date.now();
    const mode = input.mode ?? "replace_element";
    const scopeId = `mbp-${randomUUID().slice(0, 8)}`;

    let pageTitle = input.pageId;
    let pageExcerpt = "";
    try {
      const ctx = readPageContext(service, input.pageId, "page");
      if (ctx.title) pageTitle = ctx.title;
      pageExcerpt = (ctx.excerpt ?? "").slice(0, 4_500);
    } catch {
      // Best effort
    }

    const system = [
      "Tu es Clicky en mode ÉDITION CHIRURGICALE EN DIRECT d’une page HTML du La Régie (style Bret Victor / Bartosz Ciechanowski / Pudding.cool).",
      "Ta mission : produire UNIQUEMENT le bloc HTML+CSS+JS autonome qui remplace (ou suit) le bloc cible dans la page existante, sans casser le reste du document.",
      "CONTRAINTES TECHNIQUES STRICTES :",
      `- Encapsule TOUT dans un conteneur racine <section id="${scopeId}" data-mb-step="${scopeId}" data-mb-clicky-unit="1"> (avec un attribut data-mb-state="..." mis à jour par le script si interactif).`,
      `- Préfixe TOUS tes sélecteurs CSS par #${scopeId} pour ne jamais polluer le reste de la page.`,
      `- Encapsule ton <script> dans une IIFE qui cherche const root = document.getElementById("${scopeId}"); et attache tous les écouteurs sur root (zéro variable globale, zéro dépendance externe, zéro fetch).`,
      "- Respecte les thèmes clair & sombre grâce aux couleurs relatives (color: inherit; border: 1px solid color-mix(in srgb, currentColor 18%, transparent); background: color-mix(in srgb, currentColor 4%, transparent);) + accents nets (#3b82f6, #10b981, #f59e0b).",
      "- Si la demande concerne un graphe, un schéma ou une explication : rends-le vivant (traits animés SVG ou courbes fluides, slider/toggle manipulable, vraies données de la page, texte court ancré à côté).",
      "- Garde la vérité factuelle stricte de la page : n’invente aucune métrique.",
      "FORMAT DE SORTIE STRICT :",
      "1) Bloc JSON court :",
      "```json",
      '{"changeTitle":"Titre très court du changement (<= 55 car.)","summary":"Résumé clair en 1 phrase de ce qui a changé pour le bandeau ReadSince"}',
      "```",
      "2) Suivi immédiatement d'un bloc ```html contenant le conteneur racine <section id=...> complet (vise 2500 à 4500 caractères max, propre, rapide et terminé par </script></section> puis ```). Ne mets JAMAIS de triple backtick dans le JavaScript.",
    ].join("\n");

    const promptParts = [
      `Page : ${pageTitle} (${input.pageId})`,
      `Mode de patch : ${mode}`,
      `Demande de ${ownerName} : ${input.goal}`,
      input.sectionHeading ? `Section concernée : ${input.sectionHeading}` : "",
      input.originalText ? `Texte actuel du bloc cible :\n${input.originalText.slice(0, 1500)}` : "",
      input.originalHtml ? `HTML actuel du bloc cible :\n${input.originalHtml.slice(0, 4500)}` : "",
      pageExcerpt ? `Contexte global de la page :\n${pageExcerpt}` : "",
    ].filter(Boolean);

    const isFast = input.fastPath === true;
    const runResult = await runStudioModel(system, promptParts.join("\n\n"), isFast ? 2800 : 5200);
    const parsed = extractMetaAndHtml(runResult.text);
    if (!parsed.html || parsed.html.length < 30) {
      return c.json({ ok: false, error: "Le modèle n’a pas généré de bloc HTML valide." }, 502);
    }

    const payload: ClickyPatchPreviewResponse = {
      ok: true,
      changeTitle: parsed.changeTitle || input.goal.slice(0, 55),
      summary: parsed.summary || input.goal.slice(0, 180),
      patchHtml: parsed.html,
      mode,
      provider: runResult.provider,
      model: runResult.model,
      timingMs: Date.now() - startedAt,
    };
    return c.json(payload);
  });

  // Safe Versioned Commit for a Live DOM Patch -> publishes v+1 via PageStore (#450 ReadSince + optional #491 NoteChange).
  app.post("/api/leclicky/patch-commit", async (c) => {
    const refused = deps.ownerOnly(c);
    if (refused) return refused;

    const input = PatchCommitInputSchema.parse(await c.req.json());
    const detail = service.pages.get(input.pageId);
    const currentHtml = service.pages.html(input.pageId, input.baseVersion).toString("utf8");

    const applied = applyHtmlElementPatch(currentHtml, {
      domId: input.domId ?? null,
      originalHtml: input.originalHtml,
      originalText: input.originalText,
      patchHtml: input.patchHtml,
      mode: input.mode,
    });
    if (!applied.ok) {
      return c.json({ ok: false, error: applied.error }, 409);
    }

    const receipt = service.pages.publish(
      {
        id: detail.id,
        title: detail.title,
        html: applied.html,
        project: detail.project,
        purpose: detail.purpose ?? "explain",
        origin: detail.origin ?? "work",
        topics: detail.topics,
        reason: detail.reason ?? undefined,
        outputKind: detail.outputKind ?? undefined,
        initiative: detail.initiative,
        importance: detail.importance,
        learning: detail.learning,
        ticket: detail.ticket ?? undefined,
        summary: detail.summary ?? undefined,
        note: `Clicky (live) — ${input.summary}`,
      },
      {
        provider: "gemini",
        sessionId: "leclicky:live-patch",
        path: null,
      },
    );

    if (input.noteId) {
      try {
        service.pageNotes.settleChange(
          input.noteId,
          { outcome: "changed", toVersion: receipt.version },
          { toVersion: receipt.version, toRevision: null },
          { kind: "agent", provider: "gemini", sessionId: "leclicky:live-patch", name: "Clicky" },
          { outputKind: detail.outputKind ?? "other", madeBy: null, owner: outputKindOwner(detail.outputKind ?? "other") },
        );
      } catch {
        // Non-fatal: the page version itself is already cleanly published.
      }
    }

    service.emitPagePatch?.({
      kind: "page",
      id: receipt.id,
      version: receipt.version,
      revision: null,
      domId: input.domId ?? null,
      selector: null,
      heading: null,
      originalText: input.originalText?.slice(0, 240) ?? null,
      mode: input.mode,
      patchHtml: input.patchHtml,
      matchedBy: applied.matchedBy,
      summary: input.summary,
      at: new Date().toISOString(),
    });

    const payload: ClickyPatchCommitResponse = {
      ok: true,
      id: receipt.id,
      version: receipt.version,
      changed: receipt.changed,
      url: receipt.url,
      summary: input.summary,
    };
    return c.json(payload);
  });

  // Instant Inline Ask powered by Clicky (Antigravity Gemini 4 Neon + Knowledge OS recall).
  // Solves PAGE_CREATOR_GONE on closed/private pages and optionally persists the reply into page_notes.
  app.post("/api/leclicky/ask", async (c) => {
    const refused = deps.ownerOnly(c);
    if (refused) return refused;

    const input = AskInputSchema.parse(await c.req.json());
    const startedAt = Date.now();

    // 1. Gather page context + Knowledge OS recall (private owner context allowed).
    const pageCtx = readPageContext(service, input.pageId, input.store);
    const pageTitle = input.pageTitle || pageCtx.title || input.pageId || "Page La Régie";

    let sources: LeClickyAskSource[] = [];
    let recallContext = "";
    try {
      const recallQuery = [input.passage, input.question].filter(Boolean).join(" ").slice(0, 320);
      const recalled = service.knowledgeRecall.recall({
        query: recallQuery,
        limit: 5,
        includePrivate: true,
        passagesPerHit: 2,
      });
      sources = recalled.hits.slice(0, 5).map((h) => ({
        id: h.id,
        kind: h.kind,
        title: h.title,
        url: h.url ?? null,
        seenByOwner: h.seenByOwner,
      }));
      if (recalled.hits.length > 0) {
        recallContext = recalled.hits
          .slice(0, 4)
          .map((h) => {
            const pass = h.passages.map((p) => p.text).join(" / ").slice(0, 360);
            return `- [${h.kind}] ${h.title}${h.seenByOwner ? " (déjà lu)" : ""}: ${pass || h.summary}`;
          })
          .join("\n");
      }
    } catch {
      // Recall is best-effort; never block an Ask answer.
    }

    // 1b. When on a native document, resolve the exact target block so Ask can edit/cite directly!
    // Enforce expectedRevision so a historical (?revision=) or stale view can never overwrite newer text.
    let targetDocRevision: string | null = null;
    let targetBlock: TargetNativeBlock | null = null;
    let revisionConflict: "DOCUMENT_STALE" | null = null;
    if (input.store === "artifact" && input.pageId) {
      try {
        const native = service.nativeDocuments.get(input.pageId);
        if (input.expectedRevision && input.expectedRevision !== native.revision) {
          revisionConflict = "DOCUMENT_STALE";
        } else {
          targetDocRevision = native.revision;
          const elMatchesPage = !input.element?.pageId || input.element.pageId === input.pageId;
          targetBlock = resolveTargetNativeBlock(
            native.document.blocks as unknown as Array<Record<string, unknown>>,
            input.blockId ?? (elMatchesPage ? input.element?.domId : null) ?? null,
            input.passage ?? (elMatchesPage ? input.element?.selectedText : null) ?? null,
          );
        }
      } catch {
        // Non-native or unreadable artifact: fall back cleanly to answer-only mode.
      }
    }

    const STALE_CONFLICT_REPLY =
      "La fiche a évolué depuis cet affichage (révision obsolète ou historique) — aucune modification n’a été appliquée. Recharge la dernière version avant de réessayer.";

    const persistAskReply = (replyBody: string, replyProvider?: string | null, replyModel?: string | null): PageNote | null => {
      if (!input.noteId || input.persistReply === false) return null;
      try {
        const target = service.pageNotes.get(input.noteId);
        const root = target.replyTo ? service.pageNotes.get(target.replyTo) : target;
        const created = service.pageNotes.create(
          root.pageId,
          {
            requestId: randomUUID(),
            kind: "reply",
            replyTo: root.id,
            text: replyBody,
            pageVersion: root.pageVersion,
            links: [],
          },
          { kind: "agent", provider: "gemini", sessionId: "leclicky:neon", name: "Clicky" },
          { store: root.store, revision: root.revision },
          undefined,
          undefined,
          { provider: replyProvider ?? "gemini", model: replyModel ?? null },
        );
        service.pageNotes.setDelivery(target.id, {
          to: "leclicky:neon",
          state: "delivered",
          code: null,
          via: "owner",
          owner: null,
        });
        return created;
      } catch {
        return null;
      }
    };

    if (revisionConflict === "DOCUMENT_STALE") {
      const savedReply = persistAskReply(STALE_CONFLICT_REPLY);
      const stalePayload: LeClickyAskResponse = {
        ok: true,
        answer: STALE_CONFLICT_REPLY,
        action: "answer",
        appliedRewrite: null,
        suggestedInsert: null,
        delegateComment: null,
        conflict: "DOCUMENT_STALE",
        draw: null,
        whiteboard: null,
        sources,
        provider: "local",
        model: "revision-guard",
        timingMs: Date.now() - startedAt,
        savedReply,
      };
      return c.json(stalePayload);
    }

    const system = [
      `Tu es Clicky, l’assistant 100× intégré dans le La Régie de ${ownerName} (façon Cursor Cmd+K sur un document vivant).`,
      "Réponds en français clair, direct et concret (ou dans la langue de la question si elle est en anglais).",
      "Commence immédiatement par la réponse ou confirmation utile — zéro blabla, 2 à 6 lignes max.",
      targetBlock
        ? [
            "CAPACITÉ D’ACTION DIRECTE SUR LE BLOC SÉLECTIONNÉ (agis tout de suite dès que l’intention est claire) :",
            `Choisis automatiquement l’un des 4 modes selon la demande de ${ownerName} :`,
            "1. RÉÉCRITURE / CORRECTION ÉVIDENTE (ex. « rends ça plus direct », « reformule », « remplace X par Y », « corrige », « raccourcis », « traduis », « mets en gras ») :",
            '   Ajoute EN FIN de réponse un bloc ```clicky-action JSON : {"action":"rewrite","afterText":"<markdown COMPLET du bloc mis à jour, en conservant les phrases non concernées>","summary":"<1 ligne courte de ce qui a changé>"}',
            "2. AJOUT DE RÉFÉRENCE / SOURCE (ex. « ajoute la source », « mets le lien du papier », « cite la référence ») :",
            "   Utilise UNIQUEMENT une URL réelle issue des sources Knowledge OS fournies ou de la page (JAMAIS d’URL inventée).",
            '   Ajoute ```clicky-action JSON : {"action":"add_reference","afterText":"<markdown COMPLET du bloc avec le lien [Label](url) inséré proprement>","reference":{"title":"...","url":"..."},"summary":"<1 ligne>"}',
            "3. QUESTION RAPIDE (ex. « c’est quoi LWIR ? », « pourquoi 438 ? ») :",
            '   Réponds clairement en 2–5 lignes. Si la réponse mériterait d’être intégrée en une courte précision dans le paragraphe, ajoute optionnellement ```clicky-action JSON : {"action":"answer","suggestedInsert":{"afterText":"<markdown complet du bloc avec la courte précision tissée proprement>","summary":"Intégrer cette précision au paragraphe"}}',
            "4. GROS CHANTIER / TÂCHE DE FOND (ex. « relance le benchmark GPU et refais toute la section », « modifie tout le document ») :",
            '   Ajoute ```clicky-action JSON : {"action":"delegate_comment","commentText":"<brief clair et court prêt à envoyer à l’agent de fond>","reason":"<pourquoi ça relève de l’agent de fond>"}',
          ].join("\n")
        : "Explique le terme ou passage dans le contexte précis de la page et des sources Knowledge OS fournies.",
      "Optionnel (uniquement si action=answer) : tu peux ajouter un bloc ```clicky-draw JSON pour surligner un terme exact.",
    ].join("\n");

    const promptParts: string[] = [];
    promptParts.push(`Page : ${pageTitle}`);
    if (input.passage) promptParts.push(`Passage sélectionné : « ${input.passage} »`);
    if (targetBlock) {
      promptParts.push(
        `Bloc cible modifiable (${targetBlock.blockId}, champ ${targetBlock.field}) — Markdown COMPLET actuel :\n<<<BLOCK\n${targetBlock.beforeText}\nBLOCK>>>`,
      );
    }
    if (input.element) {
      const el = input.element;
      promptParts.push([
        `Élément ciblé sur la page (via ${el.via}, <${el.tag}>${el.domId ? ` #${el.domId}` : ""}${el.sectionHeading ? ` · section « ${el.sectionHeading} »` : ""}):`,
        el.state ? `État interactif (data-mb-state) : ${el.state}` : "",
        el.selectedText ? `Texte/partie ciblée : ${el.selectedText}` : "",
        `Extrait texte : ${el.text.slice(0, 500)}`,
      ].filter(Boolean).join("\n"));
    }
    if (pageCtx.excerpt) promptParts.push(`Extrait de la page : ${pageCtx.excerpt.slice(0, 3500)}`);
    if (recallContext) {
      const urlList = sources
        .filter((s) => s.url)
        .map((s) => `- ${s.title} -> ${s.url}`)
        .join("\n");
      promptParts.push(`Mémoire Knowledge OS associée :\n${recallContext}${urlList ? `\nURLs vérifiées disponibles :\n${urlList}` : ""}`);
    }
    if (input.history && input.history.length > 0) {
      promptParts.push(
        "Échange précédent :\n" +
          input.history.map((m) => `${m.role === "user" ? ownerName : "Clicky"}: ${m.text}`).join("\n"),
      );
    }
    promptParts.push(`Demande de ${ownerName} : ${input.question}`);

    const rt = runtime();
    const useOpenAIFast = Boolean(rt.config?.openai?.apiKey?.trim() && !rt.config?.openai?.mock);
    const runResult = useOpenAIFast
      ? await rt.models
          .run({
            provider: "openai",
            model: DEFAULT_CLICKY_CHAT_MODEL,
            depth: "fast",
            maxOutputTokens: 1_500,
            system,
            prompt: promptParts.join("\n\n"),
          })
          .catch(() =>
            rt.models.run({
              provider: "antigravity",
              depth: "fast",
              system,
              prompt: promptParts.join("\n\n"),
            }),
          )
      : await rt.models.run({
          provider: "antigravity",
          depth: "fast",
          system,
          prompt: promptParts.join("\n\n"),
        });

    const actionParsed = parseClickyActionOutput(runResult.text);
    const parsed = parseClickyAskOutput(actionParsed.answer);

    // 2a. Execute live inline rewrite / reference addition atomically via RewriteTraceStore (strikethrough + permanent trace!)
    let actionKind: LeClickyAskActionKind = actionParsed.action.action;
    let appliedRewrite: LeClickyAskAppliedRewrite | null = null;
    let suggestedInsert: LeClickyAskSuggestedInsert | null = null;
    let delegateComment: LeClickyAskDelegateComment | null = actionParsed.action.delegateComment;

    if (
      targetBlock &&
      targetDocRevision &&
      input.pageId &&
      (actionKind === "rewrite" || actionKind === "add_reference") &&
      actionParsed.action.afterText &&
      actionParsed.action.afterText !== targetBlock.beforeText
    ) {
      try {
        const applied = service.rewriteTraces.applyRewrite(
          input.pageId,
          {
            expectedRevision: targetDocRevision,
            blockId: targetBlock.blockId,
            field: targetBlock.field,
            afterText: actionParsed.action.afterText,
            feedback: input.question,
          },
          { provider: "cli", sessionId: "leclicky:neon" },
        );
        appliedRewrite = {
          traceId: applied.trace.id,
          artifactId: input.pageId,
          blockId: targetBlock.blockId,
          field: targetBlock.field,
          revision: applied.revision,
          beforeText: applied.trace.beforeText,
          afterText: applied.trace.afterText,
          feedback: applied.trace.feedback,
          summary: actionParsed.action.summary || (actionKind === "add_reference" ? "Référence ajoutée sur le bloc." : "Bloc réécrit en mode barré."),
          addedReference: actionParsed.action.reference,
        };
      } catch (err) {
        const code = (err as { code?: unknown } | null)?.code;
        if (code === "DOCUMENT_STALE") {
          revisionConflict = "DOCUMENT_STALE";
        }
        actionKind = "answer";
      }
    } else if (
      targetBlock &&
      targetDocRevision &&
      input.pageId &&
      actionKind === "answer" &&
      actionParsed.action.suggestedInsert &&
      actionParsed.action.suggestedInsert.afterText !== targetBlock.beforeText
    ) {
      suggestedInsert = {
        artifactId: input.pageId,
        expectedRevision: targetDocRevision,
        blockId: targetBlock.blockId,
        field: targetBlock.field,
        afterText: actionParsed.action.suggestedInsert.afterText,
        summary: actionParsed.action.suggestedInsert.summary,
      };
    } else if (actionKind === "rewrite" || actionKind === "add_reference") {
      actionKind = "answer";
    }

    const finalAnswer = revisionConflict
      ? STALE_CONFLICT_REPLY
      : appliedRewrite
        ? `✓ ${appliedRewrite.summary}`
        : parsed.answer;

    const draw: LeClickyDrawHint | null =
      appliedRewrite || revisionConflict
        ? null
        : parsed.draw ?? (input.passage
          ? { targetText: input.passage.slice(0, 140), label: input.passage.slice(0, 40), style: "callout" }
          : null);

    // 2b. Optionally persist reply to page_notes and clear blocked PAGE_CREATOR_GONE state (using truthful conflict text on stale revision).
    const savedReply = persistAskReply(finalAnswer, runResult.provider, runResult.model);

    const payload: LeClickyAskResponse = {
      ok: true,
      answer: finalAnswer,
      action: actionKind,
      appliedRewrite,
      suggestedInsert: revisionConflict ? null : suggestedInsert,
      delegateComment: revisionConflict ? null : delegateComment,
      conflict: revisionConflict,
      draw,
      whiteboard: revisionConflict ? null : parsed.whiteboard,
      sources,
      provider: runResult.provider,
      model: runResult.model,
      timingMs: Date.now() - startedAt,
      savedReply,
    };
    return c.json(payload);
  });

  // Helper: prefer unified AgentEngine (#729) when attached on BoardService, falling back to getT3Hub().
  const resolveAgentEngine = () => {
    const attached = typeof service.agentEngine === "function" ? service.agentEngine() : null;
    return attached ?? deps.getT3Hub();
  };

  type ToolExecResult = { status: number; body: Record<string, unknown> };
  const okTool = (body: Record<string, unknown>, status = 200): ToolExecResult => ({ status, body });

  // Unified La Régie + T3 / AgentEngine tool executor shared by POST /api/leclicky/tool (Voice) and POST /api/leclicky/ask/stream (Text).
  const executeClickyTool = async (
    name: LeClickyToolName,
    args: Record<string, unknown> = {},
    ctx: { pageId?: string; store?: NoteStore; route?: string; expectedRevision?: string; pageVersion?: number } = {},
  ): Promise<ToolExecResult> => {
    if (name === "board_overview") {
      return okTool(await summarizeBoardOverview(service, deps.getT3Hub));
    }

    // ── 1. read_page (and alias read_current_page): read active or any page/doc/wiki/source without navigating ──
    if (name === "read_page" || name === "read_current_page") {
      const maxChars = Math.max(400, Math.min(12_000, Number(args.maxChars ?? 6_000) || 6_000));
      const explicitId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : "";
      const query = typeof args.query === "string" && args.query.trim() ? args.query.trim() : "";

      const readById = async (targetId: string): Promise<Record<string, unknown> | null> => {
        // a) Try native document / artifact first
        try {
          const detail = service.artifacts?.detail?.(targetId);
          if (detail?.artifact) {
            const doc = detail.document as { lead?: string; blocks?: Array<Record<string, unknown>> } | null | undefined;
            const headings: string[] = [];
            const bodyParts: string[] = [];
            if (doc?.lead) bodyParts.push(doc.lead);
            for (const b of doc?.blocks ?? []) {
              if (b.type === "heading" && typeof b.text === "string") {
                headings.push(b.text);
                bodyParts.push(`\n## ${b.text}`);
              } else if (typeof b.markdown === "string") {
                bodyParts.push(b.markdown);
              } else if (typeof b.text === "string") {
                bodyParts.push(b.text);
              } else if (typeof b.title === "string") {
                bodyParts.push(`[${String(b.type ?? "bloc")}: ${b.title}]`);
              }
            }
            const notes = (() => {
              try {
                return service.pageNotes?.list?.(targetId, "artifact")?.slice(0, 6).map((n) => ({ id: n.id, text: n.text.slice(0, 220), kind: n.kind })) ?? [];
              } catch {
                return [];
              }
            })();
            const route = `/bibliotheque/${encodeURIComponent(targetId)}?read=1`;
            return {
              ok: true,
              id: targetId,
              kind: "document",
              title: detail.artifact.title ?? targetId,
              summary: detail.artifact.summary ?? doc?.lead?.slice(0, 260) ?? "",
              headings: headings.slice(0, 24),
              body: bodyParts.join("\n").slice(0, maxChars),
              notesCount: notes.length,
              notes,
              route,
              url: route,
            };
          }
        } catch {
          // Not a native doc; try HTML page below.
        }

        // b) Try HTML page
        try {
          const page = service.pages?.get?.(targetId);
          if (page) {
            const html = service.pages.html(targetId, page.latest.version).toString("utf8");
            const body = extractStructuredHtml(html, maxChars);
            const headings = [...body.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => m[1]!.trim()).slice(0, 24);
            const notes = (() => {
              try {
                return service.pageNotes?.list?.(targetId, "page")?.slice(0, 6).map((n) => ({ id: n.id, text: n.text.slice(0, 220), kind: n.kind })) ?? [];
              } catch {
                return [];
              }
            })();
            const route = `/artifacts/${encodeURIComponent(targetId)}`;
            return {
              ok: true,
              id: targetId,
              kind: "page",
              title: page.title ?? targetId,
              version: page.latest.version,
              summary: page.summary ?? "",
              headings,
              body,
              notesCount: notes.length,
              notes,
              route,
              url: route,
            };
          }
        } catch {
          // Not an HTML page.
        }

        return null;
      };

      // Step 1: exact id (explicit or from active ctx)
      const directId = explicitId || (!query ? ctx.pageId?.trim() || "" : "");
      if (directId) {
        const direct = await readById(directId);
        if (direct) return okTool(direct);
      }

      // Step 2: fuzzy lookup via catalogue + knowledgeRecall when query (or unmatched id) is provided
      const searchNeedle = query || explicitId;
      if (searchNeedle) {
        const fold = (s: string) =>
          s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        const qFold = fold(searchNeedle);
        const qTokens = qFold.split(/\s+/).filter((t) => t.length >= 2);
        const score = (title: string, extra = ""): number => {
          const tf = fold(title);
          const ef = fold(extra);
          if (!tf) return 0;
          if (tf === qFold) return 1000;
          if (tf.startsWith(qFold)) return 850;
          if (tf.includes(qFold)) return 720 - Math.min(200, tf.length - qFold.length);
          if (qTokens.length > 0) {
            const hay = `${tf} ${ef}`;
            const hits = qTokens.filter((tok) => hay.includes(tok)).length;
            if (hits === qTokens.length) return 600 - Math.min(180, tf.length);
            if (hits / qTokens.length >= 0.6) return Math.round((hits / qTokens.length) * 450);
          }
          return 0;
        };

        try {
          const cat = await service.catalogue?.read?.(undefined, { warm: false });
          const ranked = (cat?.entries ?? [])
            .filter((e) => !e.archivedAt && !e.replacedBy)
            .map((e) => ({ entry: e, sc: score(e.title, `${e.id} ${e.folderPath ?? ""} ${e.project ?? ""}`) }))
            .filter((x) => x.sc > 0)
            .sort((a, b) => b.sc - a.sc);
          if (ranked[0]) {
            const loaded = await readById(ranked[0].entry.id);
            if (loaded) return okTool(loaded);
          }
        } catch {
          // Catalogue optional
        }

        // Fall back to wiki/knowledgeRecall hit
        try {
          const recalled = service.knowledgeRecall?.recall?.({
            query: searchNeedle,
            limit: 2,
            includePrivate: true,
            passagesPerHit: 4,
          });
          const best = recalled?.hits?.[0];
          if (best) {
            const route = best.url ?? `/apprendre/savoir/${encodeURIComponent(best.id)}`;
            return okTool({
              ok: true,
              id: best.id,
              kind: best.kind,
              title: best.title,
              summary: best.summary ?? "",
              headings: [],
              body: (best.passages?.map((p) => p.text).join("\n\n") || best.summary || "").slice(0, maxChars),
              notesCount: 0,
              notes: [],
              route,
              url: route,
            });
          }
        } catch {
          // Recall optional
        }

        return okTool({ ok: false, error: `Aucune page ou source trouvée pour « ${searchNeedle} ».` }, 404);
      }

      // Step 3: no id & no query -> read current route context
      const activeRoute = ctx.route?.trim() || "/";
      const routeCtx = await readRouteContext(service, activeRoute);
      return okTool({
        ok: true,
        id: activeRoute,
        kind: routeCtx.kind,
        title: routeCtx.title ?? activeRoute,
        summary: "",
        headings: [],
        body: routeCtx.context.slice(0, maxChars),
        notesCount: 0,
        notes: [],
        route: activeRoute,
        url: activeRoute,
      });
    }

    // ── 2. open_route_or_page (and legacy aliases open_page / navigate): route aliases FIRST, then fuzzy search ──
    if (name === "open_route_or_page" || name === "open_page" || name === "navigate") {
      const rawQuery = String(args.target ?? args.query ?? args.route ?? "").trim();
      if (!rawQuery) return okTool({ ok: false, error: "target (ou query) est requis." }, 400);
      const explain = typeof args.explain === "string" ? args.explain.trim().slice(0, 200) : undefined;

      // Resolve route aliases deterministically FIRST so open_route_or_page("Work") works 100% of the time!
      const aliasHit = resolveRouteAlias(rawQuery);
      if (aliasHit) {
        return okTool({
          ok: true,
          route: aliasHit.route,
          url: aliasHit.route,
          title: aliasHit.title,
          kind: "route",
          resolvedBy: "alias",
          ...(explain ? { explain } : {}),
        });
      }

      const kindFilter = typeof args.kind === "string" ? args.kind.trim().toLowerCase() : "any";
      const fold = (s: string) =>
        s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const qFold = fold(rawQuery);
      if (!qFold) {
        return okTool({ ok: false, error: `Aucune page ou élément trouvé pour « ${rawQuery} ».` });
      }
      const qTokens = qFold.split(/\s+/).filter((t) => t.length >= 2);

      const scoreMatch = (title: string, extra = ""): number => {
        const tf = fold(title);
        const ef = fold(extra);
        if (!tf) return 0;
        if (tf === qFold) return 1000;
        if (tf.startsWith(qFold)) return 860;
        if (tf.includes(qFold)) return 740 - Math.min(200, tf.length - qFold.length);
        if (qTokens.length > 0) {
          const hay = `${tf} ${ef}`;
          const hits = qTokens.filter((tok) => hay.includes(tok)).length;
          if (hits === qTokens.length) return 620 - Math.min(180, tf.length);
          if (hits > 0 && hits / qTokens.length >= 0.6) return Math.round((hits / qTokens.length) * 480);
        }
        return 0;
      };

      const [catRes, projRes, workRes, notesRes, roomsRes, t3Res] = await Promise.allSettled([
        service.catalogue?.read?.(undefined, { warm: false }) ?? Promise.resolve({ entries: [] }),
        Promise.resolve(service.workProjectsWithCounts?.() ?? { projects: [] }),
        service.workBoardSnapshot?.({}, true) ?? Promise.resolve({ rows: [] }),
        Promise.resolve(service.notes?.snapshot?.() ?? { notes: [] }),
        Promise.resolve(service.rooms?.list?.() ?? []),
        resolveAgentEngine().overview(),
      ]);

      type Hit = { url: string; title: string; kind: string; score: number };
      const hits: Hit[] = [];

      if ((kindFilter === "any" || kindFilter === "document" || kindFilter === "course") && catRes.status === "fulfilled") {
        for (const e of catRes.value.entries) {
          if (e.archivedAt || e.replacedBy) continue;
          if (kindFilter === "course" && e.store !== "course") continue;
          if (kindFilter === "document" && e.store === "course") continue;
          const sc = scoreMatch(e.title, `${e.id} ${e.folderPath ?? ""} ${e.project ?? ""}`);
          if (sc > 0) {
            const url =
              e.store === "course"
                ? `/cours/${encodeURIComponent(e.id)}`
                : e.store === "artifact"
                  ? `/bibliotheque/${encodeURIComponent(e.id)}?read=1`
                  : `/artifacts/${encodeURIComponent(e.id)}`;
            hits.push({ url, title: e.title, kind: e.store === "course" ? "course" : "document", score: sc + (e.store === "artifact" ? 15 : 0) });
          }
        }
      }

      if ((kindFilter === "any" || kindFilter === "project") && projRes.status === "fulfilled") {
        for (const p of projRes.value.projects) {
          const sc = scoreMatch(p.title, p.slug);
          if (sc > 0) hits.push({ url: `/projects/${encodeURIComponent(p.slug)}`, title: p.title, kind: "project", score: sc + 10 });
        }
      }

      if ((kindFilter === "any" || kindFilter === "ticket") && workRes.status === "fulfilled") {
        for (const r of workRes.value.rows) {
          if (r.state === "done") continue;
          const sc = scoreMatch(r.title, `${r.domain ?? ""} ${r.id}`);
          if (sc > 0) hits.push({ url: `/work/item/${encodeURIComponent(r.id)}`, title: r.title, kind: "ticket", score: sc });
        }
      }

      if ((kindFilter === "any" || kindFilter === "note") && notesRes.status === "fulfilled") {
        for (const n of notesRes.value.notes) {
          const noteTitle = (n.text.split("\n")[0] || n.text).trim().slice(0, 80) || "Note";
          const sc = scoreMatch(noteTitle, `${n.text.slice(0, 200)} ${n.id}`);
          if (sc > 0) hits.push({ url: `/notes/${encodeURIComponent(n.id)}`, title: noteTitle, kind: "note", score: sc });
        }
      }

      if ((kindFilter === "any" || kindFilter === "room" || kindFilter === "thread") && roomsRes.status === "fulfilled") {
        for (const rm of roomsRes.value) {
          if (rm.status !== "open") continue;
          const sc = scoreMatch(rm.title, rm.id);
          if (sc > 0) hits.push({ url: `/agents/rooms?room=${encodeURIComponent(rm.id)}`, title: rm.title, kind: "room", score: sc });
        }
      }

      if ((kindFilter === "any" || kindFilter === "thread") && t3Res.status === "fulfilled" && t3Res.value.threads) {
        for (const th of t3Res.value.threads) {
          const sc = scoreMatch(th.title || th.id, th.projectName ?? "");
          if (sc > 0) hits.push({ url: `/t3?thread=${encodeURIComponent(th.id)}`, title: th.title || th.id, kind: "thread", score: sc });
        }
      }

      hits.sort((a, b) => b.score - a.score);
      if (hits.length === 0) {
        return okTool({ ok: false, error: `Aucune page ou élément trouvé pour « ${rawQuery} ».` });
      }
      const best = hits[0]!;
      return okTool({
        ok: true,
        route: best.url,
        url: best.url,
        title: best.title,
        kind: best.kind,
        resolvedBy: "fuzzy",
        ...(explain ? { explain } : {}),
        alternatives: hits.slice(1, 5).map((h) => ({ title: h.title, kind: h.kind, url: h.url, route: h.url })),
      });
    }

    // ── 3. search_knowledge (and legacy alias board_recall): hybrid Wiki + Library + Projects + Notes ──
    if (name === "search_knowledge" || name === "board_recall") {
      const query = String(args.query ?? "").trim();
      if (!query) return okTool({ ok: false, error: "query est requis." }, 400);
      const limit = Math.max(1, Math.min(12, Number(args.limit ?? 6) || 6));
      const rawScope = typeof args.scope === "string" ? args.scope.trim().toLowerCase() : "all";
      const scope: "all" | "wiki" | "pages" | "projects" | "notes" =
        rawScope === "wiki" || rawScope === "pages" || rawScope === "projects" || rawScope === "notes" ? rawScope : "all";
      const seenOnly = Boolean(args.seenOnly);

      type SearchHit = {
        id: string;
        kind: string;
        title: string;
        route: string | null;
        url: string | null;
        seenByOwner: boolean;
        summary: string;
        passages: string[];
        score: number;
      };
      const merged: SearchHit[] = [];
      const byKey = new Map<string, SearchHit>();
      const pushHit = (hit: SearchHit) => {
        const key = hit.url || hit.id;
        if (!key) return;
        const existing = byKey.get(key);
        if (existing) {
          existing.score = Math.max(existing.score, hit.score);
          if (!existing.summary && hit.summary) existing.summary = hit.summary;
          if (existing.passages.length === 0 && hit.passages.length > 0) existing.passages = hit.passages;
          return;
        }
        byKey.set(key, hit);
        merged.push(hit);
      };

      const foldSearch = (s: string): string =>
        s
          .normalize("NFKD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, " ")
          .trim();
      const qLower = query.toLowerCase();
      const qFolded = foldSearch(query);
      const qTokens = Array.from(
        new Set(qFolded.split(" ").filter((t) => t.length >= 2 || /^\d$/.test(t))),
      );
      const textScore = (title: string, body = ""): number => {
        const tl = title.toLowerCase();
        const bl = body.toLowerCase();
        const tf = foldSearch(title);
        const bf = foldSearch(body);
        if (tl === qLower || (qFolded.length >= 2 && tf === qFolded)) return 115;
        if (qFolded.length >= 3 && tf.startsWith(qFolded)) return 112;
        if (tl.includes(qLower) || (qFolded.length >= 3 && tf.includes(qFolded))) return 105;
        if (qTokens.length > 0) {
          const titleHits = qTokens.filter((tok) => tf.includes(tok)).length;
          const hay = `${tf} ${bf}`;
          const allHits = qTokens.filter((tok) => hay.includes(tok)).length;
          if (qTokens.length >= 2) {
            if (titleHits === qTokens.length) return 100;
            if (titleHits / qTokens.length >= 0.75) return 96;
            if (qFolded.length >= 3 && bf.startsWith(qFolded)) return 96;
            if (allHits === qTokens.length && (titleHits / qTokens.length >= 0.5 || (qFolded.length >= 3 && bf.includes(qFolded)))) {
              return 94;
            }
          } else if (titleHits === 1) {
            return 96;
          }
          if (bl.includes(qLower) || (qFolded.length >= 3 && bf.includes(qFolded))) return 72;
          if (allHits > 0) {
            return Math.min(70, Math.round((allHits / qTokens.length) * 60) + (titleHits > 0 ? 10 : 0));
          }
        } else if (bl.includes(qLower)) {
          return 72;
        }
        return 0;
      };

      // a) Hybrid LLM Wiki & Knowledge Recall (bm25f+rrf) — capped at 88 unless title itself matches strongly
      if (scope === "all" || scope === "wiki" || scope === "pages") {
        try {
          const recalled = service.knowledgeRecall?.recall?.({
            query,
            limit,
            seenOnly,
            includePrivate: true,
            passagesPerHit: 2,
          });
          const recallHits = recalled?.hits ?? [];
          const maxRecallScore = recallHits.reduce((m, item) => Math.max(m, Number(item.score) || 0), 0);
          for (let idx = 0; idx < recallHits.length; idx++) {
            const h = recallHits[idx];
            if (scope === "wiki" && h.kind !== "wiki" && h.kind !== "concept") continue;
            if (scope === "pages" && h.kind === "wiki") continue;
            const rawScore = Number(h.score);
            const relRecall =
              Number.isFinite(rawScore) && rawScore > 0 && maxRecallScore > 0
                ? Math.round(58 + (rawScore / maxRecallScore) * 30)
                : Math.max(55, 86 - idx * 4);
            const recallScore = Math.min(88, Math.max(40, relRecall));
            const titleBoost = textScore(h.title, `${h.id} ${(h.aliases ?? []).join(" ")}`);
            pushHit({
              id: h.id,
              kind: h.kind,
              title: h.title,
              route: h.url ?? null,
              url: h.url ?? null,
              seenByOwner: h.seenByOwner,
              summary: (h.summary ?? "").slice(0, 260),
              passages: (h.passages ?? []).slice(0, 2).map((p) => p.text.slice(0, 320)),
              score: Math.max(recallScore, titleBoost),
            });
          }
        } catch {
          // Recall optional in minimal harnesses
        }
      }

      // b) Library catalogue titles (catches freshly created pages not yet reindexed in recall)
      if ((scope === "all" || scope === "pages") && name !== "board_recall") {
        try {
          const cat = await service.catalogue?.read?.(undefined, { warm: false });
          for (const e of cat?.entries ?? []) {
            if (e.archivedAt || e.replacedBy) continue;
            const sc = textScore(e.title, `${e.id} ${e.project ?? ""} ${e.folderPath ?? ""}`);
            if (sc >= 35) {
              const route =
                e.store === "course"
                  ? `/cours/${encodeURIComponent(e.id)}`
                  : e.store === "artifact"
                    ? `/bibliotheque/${encodeURIComponent(e.id)}?read=1`
                    : `/artifacts/${encodeURIComponent(e.id)}`;
              pushHit({
                id: e.id,
                kind: e.store,
                title: e.title,
                route,
                url: route,
                seenByOwner: true,
                summary: `${e.store} · ${e.project && e.project !== "none" ? e.project : "Bibliothèque"}`,
                passages: [],
                score: sc,
              });
            }
          }
        } catch {
          // Optional
        }
      }

      // c) Local Projects
      if ((scope === "all" || scope === "projects") && name !== "board_recall") {
        try {
          const projects = service.workProjectsWithCounts?.().projects ?? [];
          for (const p of projects) {
            const sc = textScore(p.title, `${p.slug} ${(p as { body?: string }).body ?? ""}`);
            if (sc >= 35) {
              const route = `/projects/${encodeURIComponent(p.slug)}`;
              pushHit({
                id: p.id,
                kind: "project",
                title: p.title,
                route,
                url: route,
                seenByOwner: true,
                summary: `Projet (${p.slug})`,
                passages: [],
                score: sc,
              });
            }
          }
        } catch {
          // Optional
        }
      }

      // d) Quick Notes
      if ((scope === "all" || scope === "notes") && name !== "board_recall") {
        try {
          const notes = service.notes?.snapshot?.().notes ?? [];
          for (const n of notes) {
            const noteTitle = (n.text.split("\n")[0] || n.text).trim().slice(0, 80) || "Note";
            const sc = textScore(noteTitle, n.text.slice(0, 400));
            if (sc >= 35) {
              const route = `/notes/${encodeURIComponent(n.id)}`;
              pushHit({
                id: n.id,
                kind: "note",
                title: noteTitle,
                route,
                url: route,
                seenByOwner: true,
                summary: n.text.slice(0, 220),
                passages: [n.text.slice(0, 300)],
                score: sc,
              });
            }
          }
        } catch {
          // Optional
        }
      }

      merged.sort((a, b) => b.score - a.score);
      const top = merged.slice(0, limit).map(({ score: _score, ...rest }) => rest);
      return okTool({
        ok: true,
        query,
        scope,
        totalHits: top.length,
        hits: top,
      });
    }

    if (name === "work_today") {
      const todayIso = new Date().toISOString().slice(0, 10);
      const filterProject = typeof args.project === "string" ? args.project.trim().toLowerCase() : "";
      const includeDone = Boolean(args.includeDone);
      const includeProjects = args.includeProjects !== false;
      const includeCalendar = args.includeCalendar !== false;
      const [wb, projectsSnap, reqPage, calSnap] = await Promise.allSettled([
        service.workBoardSnapshot({}, true),
        includeProjects || filterProject ? Promise.resolve(service.workProjectsWithCounts()) : Promise.resolve({ projects: [] }),
        service.requestsForPage(),
        includeCalendar
          ? service.calendar.snapshot({ from: `${todayIso}T00:00:00.000Z`, to: `${todayIso}T23:59:59.999Z` }, { refresh: false })
          : Promise.resolve({ events: [] }),
      ]);
      const allProjects = projectsSnap.status === "fulfilled" ? projectsSnap.value.projects : [];
      const projById = new Map(allProjects.map((p) => [p.id, p] as const));
      const allRows = wb.status === "fulfilled" ? wb.value.rows : [];
      const filteredRows = allRows.filter((r) => {
        if (!includeDone && r.state === "done") return false;
        if (!filterProject) return true;
        const proj = r.projectId ? projById.get(r.projectId) : null;
        const hay = `${r.domain ?? ""} ${proj?.title ?? ""} ${proj?.slug ?? ""} ${r.title}`.toLowerCase();
        return hay.includes(filterProject);
      });
      const mapRow = (r: (typeof allRows)[number]) => {
        const proj = r.projectId ? projById.get(r.projectId) : null;
        return {
          id: r.id,
          title: r.title,
          state: r.state,
          due: r.due,
          project: proj?.title ?? r.domain ?? null,
          projectSlug: proj?.slug ?? null,
          owner: r.owner?.name ?? null,
          revision: r.revision,
          url: `/work/item/${encodeURIComponent(r.id)}`,
        };
      };
      const dueTodayOrOverdue = filteredRows.filter((r) => r.due && r.due <= todayIso).slice(0, 15).map(mapRow);
      const inProgress = filteredRows.filter((r) => r.state === "in-progress").slice(0, 10).map(mapRow);
      const upcomingOrUnscheduled = filteredRows
        .filter((r) => (!r.due || r.due > todayIso) && r.state !== "in-progress")
        .slice(0, 15)
        .map(mapRow);
      const owed = reqPage.status === "fulfilled" ? reqPage.value.requests.filter((r) => tabOf(r) === "owe") : [];
      const events = includeCalendar && calSnap.status === "fulfilled"
        ? calSnap.value.events.slice(0, 10).map((e) => ({ title: e.title, start: e.start, end: e.end, allDay: e.allDay }))
        : [];
      return okTool({
        ok: true,
        today: todayIso,
        counts: {
          openTotal: filteredRows.length,
          dueTodayOrOverdue: dueTodayOrOverdue.length,
          inProgress: inProgress.length,
          inboxWaiting: owed.length,
          calendarToday: events.length,
        },
        dueTodayOrOverdue,
        inProgress,
        upcomingOrUnscheduled,
        ...(includeCalendar ? { calendarToday: events } : {}),
        inboxPreview: owed.slice(0, 5).map((r) => ({ id: r.id, kind: r.kind, title: r.document?.title ?? r.text.slice(0, 90), url: `/inbox/${encodeURIComponent(r.id)}` })),
        ...(includeProjects ? { projects: allProjects.slice(0, 12).map((p) => ({ id: p.id, slug: p.slug, title: p.title, url: `/projects/${encodeURIComponent(p.slug)}` })) } : {}),
        route: "/work-board",
        workBoardUrl: "/work-board",
      });
    }

    if (name === "create_work_item" || name === "create_ticket" || name === "add_task") {
      const title = String(args.title ?? "").trim();
      if (!title) return okTool({ ok: false, error: "title est requis." }, 400);
      const todayIso = new Date().toISOString().slice(0, 10);
      const rawDue = typeof args.due === "string" ? args.due.trim().toLowerCase() : "";
      let due: string | null | undefined = undefined;
      if (rawDue === "today" || rawDue === "aujourd'hui" || rawDue === "aujourdhui") {
        due = todayIso;
      } else if (rawDue === "tomorrow" || rawDue === "demain") {
        due = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      } else if (/^\d{4}-\d{2}-\d{2}$/.test(rawDue)) {
        due = rawDue;
      }

      let projectId: string | undefined;
      let matchedProjectTitle: string | null = null;
      const wantedProject = typeof args.project === "string" ? args.project.trim() : "";
      if (wantedProject && typeof service.workProjectsWithCounts === "function") {
        const needle = wantedProject.toLowerCase();
        const projects = service.workProjectsWithCounts().projects;
        const found =
          projects.find((p) => p.id === wantedProject || p.slug.toLowerCase() === needle || p.title.toLowerCase() === needle) ??
          projects.find((p) => p.title.toLowerCase().includes(needle) || p.slug.toLowerCase().includes(needle));
        if (found) {
          projectId = found.id;
          matchedProjectTitle = found.title;
        }
      }

      const rawAssignee = typeof args.assignee === "string" ? args.assignee.trim().toLowerCase() : "";
      const assignee: "coach" | "tutor" | undefined = rawAssignee === "coach" || rawAssignee === "tutor" ? rawAssignee : undefined;
      const label = typeof args.label === "string" && args.label.trim() ? args.label.trim().slice(0, 32) : undefined;
      const backlog = typeof args.backlog === "boolean" ? args.backlog : undefined;

      const created = service.workBoard.write(
        {
          action: "create",
          requestId: randomUUID(),
          title: title.slice(0, 240),
          ...(due ? { due } : {}),
          ...(projectId ? { projectId } : {}),
          ...(assignee ? { assignee } : {}),
          ...(label ? { label } : {}),
          ...(backlog !== undefined ? { backlog } : {}),
        },
        service.notes,
        [],
      );
      service.workspaceView?.invalidate?.();
      service.payloads?.invalidate?.();
      return okTool({
        ok: true,
        tool: name,
        created: {
          id: created.id,
          title: created.title,
          due: created.due,
          state: created.state,
          project: matchedProjectTitle,
          revision: created.revision,
        },
        url: "/work-board",
        itemUrl: `/work/item/${encodeURIComponent(created.id)}`,
      });
    }

    if (name === "create_page") {
      const title = String(args.title ?? "").trim();
      if (!title) return okTool({ ok: false, error: "title est requis." }, 400);
      const rawMarkdown =
        typeof args.content === "string" && args.content.trim()
          ? args.content.trim()
          : typeof args.markdown === "string"
            ? args.markdown.trim()
            : typeof args.body === "string"
              ? args.body.trim()
              : "";
      const rawSections = Array.isArray(args.sections)
        ? (args.sections as Array<Record<string, unknown>>)
            .filter((s) => s && typeof s === "object")
            .map((s) => ({
              heading: typeof s.heading === "string" ? s.heading : undefined,
              level: s.level === 3 ? (3 as const) : (2 as const),
              markdown: typeof s.markdown === "string" ? s.markdown : typeof s.text === "string" ? s.text : "",
            }))
        : undefined;
      const lead = typeof args.lead === "string" && args.lead.trim() ? args.lead.trim().slice(0, 2000) : undefined;
      const lang = typeof args.lang === "string" && /^[a-zA-Z]{2,8}$/.test(args.lang.trim()) ? args.lang.trim() : "fr";
      const rawPurpose = typeof args.purpose === "string" ? args.purpose.trim().toLowerCase() : "explain";
      const purpose: "explain" | "teach" | "consolidate" =
        rawPurpose === "teach" || rawPurpose === "consolidate" ? rawPurpose : "explain";
      const project =
        typeof args.project === "string" && /^[a-z0-9][a-z0-9-]{0,79}$/.test(args.project.trim())
          ? args.project.trim()
          : "none";
      const summary =
        typeof args.summary === "string" && args.summary.trim()
          ? args.summary.trim().slice(0, 800)
          : lead?.slice(0, 240) ?? "";
      const requestedId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : undefined;
      const blocks = markdownToNativeBlocks(rawMarkdown || lead || title, rawSections);

      try {
        const receipt = service.nativeDocuments.handle(
          {
            action: "publish",
            ...(requestedId ? { id: requestedId } : {}),
            title: title.slice(0, 180),
            project,
            purpose,
            origin: "work",
            summary,
            document: {
              schema: "master-board.document/1",
              lang,
              ...(lead ? { lead } : {}),
              blocks,
            },
          },
          { provider: "gemini", sessionId: "leclicky:100x" },
        ) as { id: string; revision: string; url: string; changed?: boolean };

        // Optional localProject linking and parentKey nesting (best-effort; never breaks publish)
        const wantedLocalProject = typeof args.localProject === "string" ? args.localProject.trim() : "";
        let linkedProjectTitle: string | null = null;
        if (wantedLocalProject && typeof service.workProjectsWithCounts === "function") {
          try {
            const needle = wantedLocalProject.toLowerCase();
            const projects = service.workProjectsWithCounts().projects;
            const found =
              projects.find((p) => p.id === wantedLocalProject || p.slug.toLowerCase() === needle || p.title.toLowerCase() === needle) ??
              projects.find((p) => p.title.toLowerCase().includes(needle) || p.slug.toLowerCase().includes(needle));
            if (found && service.store?.workProjects?.addLink) {
              service.store.workProjects.addLink(
                found.id,
                { kind: "page", ref: `artifact:${receipt.id}`, title: title.slice(0, 180) },
                ownerActor,
                title.slice(0, 180),
              );
              linkedProjectTitle = found.title;
            }
          } catch {
            // Optional project link
          }
        }
        const parentKey = typeof args.parentKey === "string" && args.parentKey.trim() ? args.parentKey.trim() : null;
        if (parentKey && typeof service.catalogue?.organize === "function") {
          try {
            await service.catalogue.organize(`artifact:${receipt.id}`, { parentKey });
          } catch {
            // Optional nesting
          }
        }

        service.workspaceView?.invalidate?.();
        service.payloads?.invalidate?.();
        const route = `/bibliotheque/${encodeURIComponent(receipt.id)}?read=1`;
        return okTool({
          ok: true,
          id: receipt.id,
          title: title.slice(0, 180),
          revision: receipt.revision,
          changed: receipt.changed ?? true,
          route,
          url: route,
          ...(linkedProjectTitle ? { localProject: linkedProjectTitle } : {}),
          blockCount: blocks.length,
        }, 201);
      } catch (err) {
        const status = typeof (err as { status?: number })?.status === "number" ? (err as { status: number }).status : 400;
        const code = (err as { code?: string })?.code;
        return okTool({ ok: false, code, error: err instanceof Error ? err.message : String(err) }, status);
      }
    }

    if (name === "update_work_item") {
      const rawId = typeof args.id === "string" ? args.id.trim() : "";
      const rawQuery = typeof args.titleQuery === "string" ? args.titleQuery.trim().toLowerCase() : rawId.toLowerCase();
      const wb = await service.workBoardSnapshot({}, true);
      const target =
        (rawId ? wb.rows.find((r) => r.id === rawId) : null) ??
        (rawQuery ? wb.rows.find((r) => r.state !== "done" && r.title.toLowerCase().includes(rawQuery)) : null) ??
        (rawQuery ? wb.rows.find((r) => r.title.toLowerCase().includes(rawQuery)) : null);
      if (!target) {
        return okTool({ ok: false, error: "Tâche introuvable dans le Work Board." }, 404);
      }
      const rawStatus = typeof args.status === "string" ? args.status.trim().toLowerCase() : "";
      const action =
        typeof args.action === "string"
          ? args.action.trim().toLowerCase()
          : rawStatus === "postpone" || rawStatus === "postponed"
            ? "postpone"
            : "update";
      const todayIso = new Date().toISOString().slice(0, 10);
      const parseDate = (v: unknown) => {
        const s = typeof v === "string" ? v.trim().toLowerCase() : "";
        if (s === "today" || s === "aujourd'hui" || s === "aujourdhui") return todayIso;
        if (s === "tomorrow" || s === "demain") return new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
        return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined;
      };
      const reasonText =
        typeof args.reason === "string" && args.reason.trim()
          ? args.reason.trim().slice(0, 240)
          : typeof args.note === "string" && args.note.trim()
            ? args.note.trim().slice(0, 240)
            : undefined;
      if (action === "postpone") {
        const to = parseDate(args.due ?? args.to);
        if (!to) return okTool({ ok: false, error: "Date cible (YYYY-MM-DD ou 'demain') requise pour reporter." }, 400);
        const updated = service.workBoard.write(
          {
            action: "postpone",
            requestId: randomUUID(),
            id: target.id,
            expectedRevision: target.revision,
            to,
            ...(reasonText ? { reason: reasonText } : {}),
          },
          service.notes,
          wb.rows,
        );
        service.workspaceView?.invalidate?.();
        service.payloads?.invalidate?.();
        return okTool({ ok: true, id: updated.id, title: updated.title, due: updated.due, state: updated.state, route: "/work-board", url: "/work-board" });
      }
      const stateCandidate = (typeof args.state === "string" ? args.state.trim().toLowerCase() : rawStatus);
      const state: "todo" | "in-progress" | "done" | undefined =
        stateCandidate === "todo" || stateCandidate === "open"
          ? "todo"
          : stateCandidate === "in-progress" || stateCandidate === "in_progress" || stateCandidate === "doing" || stateCandidate === "working"
            ? "in-progress"
            : stateCandidate === "done" || stateCandidate === "closed" || stateCandidate === "completed"
              ? "done"
              : undefined;
      const due = parseDate(args.due);
      const newTitle = typeof args.title === "string" && args.title.trim() ? args.title.trim().slice(0, 240) : undefined;
      const updated = service.workBoard.write(
        {
          action: "update",
          requestId: randomUUID(),
          id: target.id,
          expectedRevision: target.revision,
          ...(state ? { state } : {}),
          ...(due ? { due } : {}),
          ...(newTitle ? { title: newTitle } : {}),
        },
        service.notes,
        wb.rows,
      );
      service.workspaceView?.invalidate?.();
      service.payloads?.invalidate?.();
      return okTool({ ok: true, id: updated.id, title: updated.title, due: updated.due, state: updated.state, route: "/work-board", url: "/work-board" });
    }

    if (name === "list_agents") {
      const limit = Math.max(1, Math.min(25, Number(args.limit ?? 10) || 10));
      const filterQ = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
      const matchesFilter = (...parts: Array<string | null | undefined>) =>
        !filterQ || parts.some((p) => typeof p === "string" && p.toLowerCase().includes(filterQ));

      const mainAgents = (service.mainAgents?.snapshot?.().entries ?? [])
        .filter((e) => matchesFilter(e.id, e.label, e.provider))
        .slice(0, limit)
        .map((e) => ({
          id: e.id,
          label: e.label,
          kind: e.backing.kind,
          role: e.backing.kind === "role" ? e.backing.role : null,
          provider: e.provider,
          url: e.backing.kind === "role" ? `/roles/${e.backing.role}` : `/main-agents/${encodeURIComponent(e.id)}`,
        }));
      const personalRoles = (service.personalAgents?.all?.() ?? [])
        .filter((r) => matchesFilter(r.role, r.status))
        .map((r) => ({
          role: r.role,
          enabled: r.enabled,
          status: r.status,
          url: `/roles/${r.role}`,
        }));
      const rooms = (service.rooms?.list?.() ?? [])
        .filter((r) => matchesFilter(r.id, r.title, r.status))
        .slice(0, limit)
        .map((r) => ({
          id: r.id,
          title: r.title,
          status: r.status,
          messageCount: r.messageCount,
          members: r.members.map((m) => m.name),
          url: `/agents/rooms?room=${encodeURIComponent(r.id)}`,
        }));
      let t3Connected = false;
      let t3Threads: Array<Record<string, unknown>> = [];
      let t3Projects: Array<{ id: string; title: string }> = [];
      try {
        const overview = await resolveAgentEngine().overview();
        if (overview.engine.state === "connected") {
          t3Connected = true;
          t3Projects = overview.projects.map((p) => ({ id: p.id, title: p.title }));
          t3Threads = overview.threads
            .filter((t) => !t.archived && matchesFilter(t.id, t.title, t.projectName, t.status))
            .slice(0, limit)
            .map((t) => ({
              id: t.id,
              title: t.title,
              projectName: t.projectName,
              provider: t.provider,
              status: t.status,
              working: t.working,
              waitingForApproval: t.waitingForApproval,
              url: `/t3/threads/${encodeURIComponent(t.id)}`,
            }));
        }
      } catch { /* T3 optional */ }
      return okTool({
        ok: true,
        mainAgents,
        personalRoles,
        rooms,
        t3: { connected: t3Connected, projects: t3Projects, threads: t3Threads },
        route: "/agents",
        agentsUrl: "/agents",
      });
    }

    if (name === "read_agent") {
      const target = String(args.target ?? args.role ?? args.roomId ?? args.threadId ?? "").trim();
      const targetLower = target.toLowerCase();
      const msgLimit = Math.max(1, Math.min(20, Number(args.limit ?? 6) || 6));
      if (!target) return okTool({ ok: false, error: "target (coach, tutor, editor, roomId ou threadId) est requis." }, 400);

      const roleMatch =
        targetLower === "coach" || targetLower === "role:coach"
          ? "coach"
          : targetLower === "tutor" || targetLower === "tuteur" || targetLower === "role:tutor"
            ? "tutor"
            : targetLower === "editor" || targetLower === "skills editor" || targetLower === "role:editor"
              ? "editor"
              : null;
      if (roleMatch) {
        const snap = service.personalAgents.snapshot(roleMatch);
        let messages: Array<{ role: string; text: string; at?: string }> = [];
        try {
          const hist = await service.roleHistory(roleMatch);
          messages = (hist.messages ?? []).slice(-msgLimit).map((m) => ({
            role: m.role,
            text: (m.text ?? "").slice(0, 500),
            at: m.createdAt ?? undefined,
          }));
        } catch { /* history optional */ }
        return okTool({
          ok: true,
          kind: "role",
          role: roleMatch,
          status: snap.status,
          enabled: snap.enabled,
          route: `/roles/${roleMatch}`,
          url: `/roles/${roleMatch}`,
          recentMessages: messages,
        });
      }

      const room = service.rooms
        ?.list?.()
        .find((r) => r.id === target || r.title.toLowerCase() === targetLower || r.title.toLowerCase().includes(targetLower));
      if (room) {
        const detail = service.rooms.detail(room.id);
        const route = `/agents/rooms?room=${encodeURIComponent(room.id)}`;
        return okTool({
          ok: true,
          kind: "room",
          roomId: room.id,
          title: room.title,
          status: room.status,
          route,
          url: route,
          recentMessages: detail.messages.slice(-msgLimit).map((m) => ({
            sender: m.from.kind === "owner" ? ownerName : m.from.kind === "board" ? "Board" : m.from.sessionId,
            text: m.text.slice(0, 500),
            at: m.createdAt,
          })),
        });
      }

      try {
        const engine = resolveAgentEngine();
        let resolvedThreadId = target;
        try {
          const ov = await engine.overview();
          if (ov.engine.state === "connected") {
            const matched = ov.threads.find(
              (t) => !t.archived && (t.id === target || t.title.toLowerCase() === targetLower || t.title.toLowerCase().includes(targetLower)),
            );
            if (matched) resolvedThreadId = matched.id;
          }
        } catch { /* direct attempt */ }
        const snap = await engine.snapshot(resolvedThreadId);
        if (snap.engine.state === "connected" && snap.timeline) {
          const messages = snap.timeline.rows
            .filter((row): row is Extract<typeof row, { kind: "message" }> => row.kind === "message")
            .slice(-msgLimit)
            .map((m) => ({ role: m.role, text: m.text.slice(0, 500), streaming: m.streaming }));
          const route = `/t3/threads/${encodeURIComponent(snap.threadId)}`;
          return okTool({
            ok: true,
            kind: "t3_thread",
            threadId: snap.threadId,
            title: snap.timeline.title,
            projectName: snap.timeline.projectName,
            working: snap.timeline.working,
            route,
            url: route,
            recentMessages: messages,
          });
        }
      } catch { /* fall through */ }

      return okTool({ ok: false, error: `Agent, room ou thread "${target}" introuvable.` }, 404);
    }

    if (name === "talk_to_agent" || name === "message_agent") {
      const message = String(args.message ?? args.prompt ?? "").trim();
      if (!message) return okTool({ ok: false, error: "message est requis." }, 400);
      const target = String(args.target ?? args.role ?? args.roomId ?? args.threadId ?? "").trim();
      const targetLower = target.toLowerCase();
      const sourcePageId =
        typeof args.sourcePageId === "string" && args.sourcePageId.trim()
          ? args.sourcePageId.trim()
          : ctx.pageId;
      const sourceStore =
        typeof args.sourceStore === "string" && (NOTE_STORES as readonly string[]).includes(args.sourceStore)
          ? (args.sourceStore as NoteStore)
          : ctx.store;

      // Strict privacy guard: NEVER send private/career pages or career-worded content to non-private agents.
      const privacy = await checkAgentDispatchPrivacy(service, {
        target: target || "t3",
        message,
        sourcePageId,
        sourceStore,
      });
      if (!privacy.allowed) {
        return okTool({ ok: false, code: privacy.code ?? "PRIVACY_BLOCKED", error: privacy.reason }, 403);
      }

      const roleMatch =
        targetLower === "coach" || targetLower === "role:coach"
          ? "coach"
          : targetLower === "tutor" || targetLower === "tuteur" || targetLower === "role:tutor"
            ? "tutor"
            : targetLower === "editor" || targetLower === "skills editor" || targetLower === "role:editor"
              ? "editor"
              : null;
      if (roleMatch) {
        if (!service.personalAgents) {
          return okTool({ ok: false, error: `Agent personnel "${roleMatch}" indisponible.` }, 503);
        }
        const sent = service.personalAgents.humanMessage(roleMatch, { requestId: randomUUID(), text: message });
        return okTool({
          ok: true,
          kind: "role",
          role: roleMatch,
          accepted: true,
          event: sent,
          url: `/roles/${roleMatch}`,
        });
      }

      if (target && service.rooms) {
        const room = service.rooms
          .list()
          .find((r) => r.status === "open" && (r.id === target || r.title.toLowerCase() === targetLower || r.title.toLowerCase().includes(targetLower)));
        if (room) {
          const posted = service.rooms.post(room.id, { requestId: randomUUID(), text: message });
          return okTool({
            ok: true,
            kind: "room",
            roomId: room.id,
            title: room.title,
            messageId: posted.id,
            url: `/agents/rooms?room=${encodeURIComponent(room.id)}`,
          });
        }
      }

      const engine = resolveAgentEngine();
      const requestedMode = args.dispatchMode;
      const dispatchMode =
        requestedMode === "start_immediately" || requestedMode === "queue_after_active" || requestedMode === "steer_active"
          ? requestedMode
          : "queue_after_active";

      const startNewThread = args.startNewThread === true;

      // Resolve by exact threadId OR thread title match via AgentEngine
      if (!startNewThread && target && targetLower !== "new" && targetLower !== "t3") {
        let resolvedThreadId = target;
        try {
          const ov = await engine.overview();
          if (ov.engine.state === "connected") {
            const matched = ov.threads.find(
              (t) =>
                !t.archived &&
                (t.id === target || t.title.toLowerCase() === targetLower || t.title.toLowerCase().includes(targetLower)),
            );
            if (matched) resolvedThreadId = matched.id;
          }
        } catch { /* direct threadId attempt below */ }
        try {
          const sent = await engine.sendMessage(resolvedThreadId, { text: message, dispatchMode });
          return okTool({
            ok: true,
            kind: "t3_thread",
            action: "sent",
            threadId: sent.threadId,
            url: `/t3/threads/${encodeURIComponent(sent.threadId)}`,
          });
        } catch {
          try {
            const sent = await engine.sendMessage(resolvedThreadId, { text: message, dispatchMode: "start_immediately" });
            return okTool({
              ok: true,
              kind: "t3_thread",
              action: "sent",
              threadId: sent.threadId,
              url: `/t3/threads/${encodeURIComponent(sent.threadId)}`,
            });
          } catch { /* fall through to spawn new thread */ }
        }
      }

      const overview = await engine.overview();
      if (overview.engine.state !== "connected") {
        return okTool({ ok: false, error: `Agent "${target || "t3"}" introuvable et T3 Code non connecté (${overview.engine.message}).` }, 503);
      }
      if (!overview.canOperate) {
        return okTool({ ok: false, error: "Token T3 Code en lecture seule." }, 403);
      }
      const wantedProject = typeof args.project === "string" ? args.project.trim() : typeof args.projectId === "string" ? args.projectId.trim() : "";
      const project =
        overview.projects.find((p) => p.id === wantedProject || p.title.toLowerCase() === wantedProject.toLowerCase() || p.title.toLowerCase().includes(wantedProject.toLowerCase())) ??
        overview.projects[0];
      if (!project) return okTool({ ok: false, error: "Aucun projet T3 Code disponible." }, 404);
      const created = await engine.createThread({
        projectId: project.id,
        prompt: message,
        title: typeof args.title === "string" && args.title.trim() ? args.title.trim().slice(0, 120) : undefined,
      });
      return okTool({
        ok: true,
        kind: "t3_thread",
        action: "created",
        threadId: created.threadId,
        projectTitle: project.title,
        url: `/t3/threads/${encodeURIComponent(created.threadId)}`,
      });
    }

    if (
      name === "edit_artifact" ||
      name === "edit_or_visualize_artifact" ||
      name === "rewrite_block_inline" ||
      name === "preview_patch_element"
    ) {
      const pageId = String(args.pageId ?? args.artifactId ?? ctx.pageId ?? "").trim();
      if (!pageId) return okTool({ ok: false, error: "pageId (ou artifactId) est requis." }, 400);
      const rawStore = typeof args.store === "string" ? args.store.trim() : ctx.store;
      let store: "artifact" | "page" = rawStore === "page" ? "page" : "artifact";
      if (!rawStore) {
        try {
          service.nativeDocuments.get(pageId);
          store = "artifact";
        } catch {
          store = "page";
        }
      }
      const rawMode = typeof args.mode === "string" ? args.mode.trim().toLowerCase() : "";
      const hasChart = Boolean(args.chartSpec && typeof args.chartSpec === "object");
      const mode: "edit" | "visualize" =
        rawMode === "visualize" || rawMode === "chart" || hasChart || typeof args.visualizationGoal === "string"
          ? "visualize"
          : "edit";
      const targetRef = typeof args.target === "string" && args.target.trim() ? args.target.trim() : "";

      if (mode === "visualize") {
        const vizTitle = String(
          args.title ?? (args.chartSpec as { title?: string } | undefined)?.title ?? args.instruction ?? args.goal ?? "Visualisation interactive",
        )
          .trim()
          .slice(0, 140);
        const goal = String(args.visualizationGoal ?? args.instruction ?? args.goal ?? vizTitle).trim();
        const caption = typeof args.caption === "string" && args.caption.trim() ? args.caption.trim().slice(0, 400) : undefined;
        let vizHtml = "";
        let generatedBy = "deterministic-chart";

        if (hasChart) {
          const spec = args.chartSpec as ClickyChartSpec;
          vizHtml = buildInteractiveChartHtml({
            kind: spec.kind === "line" || spec.kind === "compare" || spec.kind === "metric" ? spec.kind : "bar",
            title: spec.title || vizTitle,
            subtitle: spec.subtitle,
            labels: Array.isArray(spec.labels) ? spec.labels.map(String) : [],
            series: Array.isArray(spec.series) ? spec.series : [],
            unit: spec.unit,
            caption: spec.caption ?? caption,
          });
        } else if (typeof args.html === "string" && args.html.trim().length >= 20) {
          vizHtml = stripRemoteHtmlTags(args.html.trim());
          generatedBy = "inline-html";
          if (!vizHtml || !hasBalancedScripts(vizHtml)) {
            return okTool({ ok: false, error: "HTML interactif invalide : balise <script> non fermée ou vide." }, 400);
          }
        } else {
          const pageCtx = readPageContext(service, pageId, store);
          const scopeId = `mbviz-${randomUUID().slice(0, 8)}`;
          const system = [
            "Tu es Clicky Visual Studio. Produis UNIQUEMENT un bloc HTML+CSS+JS interactif autonome (zéro CDN, zéro fetch, zéro URL externe).",
            `Encapsule tout dans <section id="${scopeId}" data-mb-clicky-unit="1"> avec CSS préfixé #${scopeId} et <script>(function(){...})();</script>.`,
            "Utilise var(--surface), var(--ink), var(--border) avec de vrais contrôles interactifs liés aux données de la page.",
            "Format strict: un bloc ```html ... ``` complet.",
          ].join("\n");
          const prompt = [
            `Titre : ${vizTitle}`,
            `Objectif de visualisation : ${goal}`,
            pageCtx.excerpt ? `Contexte réel de l’artefact :\n${pageCtx.excerpt.slice(0, 2600)}` : "",
          ]
            .filter(Boolean)
            .join("\n\n");
          // Uses fast OpenAI Responses (never spawns agy CLI!)
          const runRes = await runtime().models.run({
            provider: "openai",
            model: DEFAULT_CLICKY_CHAT_MODEL,
            depth: "fast",
            maxOutputTokens: 3_600,
            system,
            prompt,
          });
          const parsed = extractMetaAndHtml(runRes.text);
          const sanitizedParsed = parsed.html ? stripRemoteHtmlTags(parsed.html) : "";
          if (!sanitizedParsed || !hasBalancedScripts(sanitizedParsed)) {
            return okTool({ ok: false, error: "Impossible de générer une visualisation interactive valide." }, 502);
          }
          vizHtml = sanitizedParsed;
          generatedBy = `${runRes.provider}:${runRes.model}`;
        }

        if (store === "artifact") {
          try {
            const expectedRevision =
              typeof args.expectedRevision === "string" && args.expectedRevision.trim()
                ? args.expectedRevision.trim()
                : ctx.expectedRevision ?? null;
            const afterBlockId =
              typeof args.afterBlockId === "string" && args.afterBlockId.trim()
                ? args.afterBlockId.trim()
                : typeof args.blockId === "string" && args.blockId.trim()
                  ? args.blockId.trim()
                  : targetRef || null;
            const standaloneHtml = wrapStandaloneInteractiveHtml(vizHtml, vizTitle);
            const inserted = service.nativeDocuments.insertInteractiveBlock(
              pageId,
              {
                expectedRevision,
                afterBlockId,
                title: vizTitle,
                html: standaloneHtml,
                caption: caption ?? goal.slice(0, 260),
                fallbackText: `${vizTitle} — ${caption ?? goal}`.slice(0, 600),
                minHeight: typeof args.minHeight === "number" ? args.minHeight : 320,
                maxHeight: typeof args.maxHeight === "number" ? args.maxHeight : 640,
                wide: args.wide === true,
              },
              { provider: "gemini", sessionId: "leclicky:100x" },
            );
            service.workspaceView?.invalidate?.();
            service.payloads?.invalidate?.();
            service.emitPagePatch?.({
              kind: "document",
              id: pageId,
              version: null,
              revision: inserted.revision,
              domId: inserted.blockId,
              selector: null,
              heading: null,
              originalText: null,
              mode: "insert_after",
              patchHtml: "",
              matchedBy: "insert-interactive",
              summary: `Visualisation interactive ajoutée : ${vizTitle}`,
              at: new Date().toISOString(),
            });
            const route = `/bibliotheque/${encodeURIComponent(pageId)}?read=1`;
            return okTool({
              ok: true,
              mode: "visualize",
              kind: "document",
              id: pageId,
              revision: inserted.revision,
              blockId: inserted.blockId,
              entry: inserted.entry,
              title: vizTitle,
              generatedBy,
              route,
              url: route,
            }, 201);
          } catch (err) {
            const status = typeof (err as { status?: number })?.status === "number" ? (err as { status: number }).status : 400;
            const code = (err as { code?: string })?.code;
            return okTool({ ok: false, code, error: err instanceof Error ? err.message : String(err) }, status);
          }
        }

        // HTML page visualization insertion
        try {
          const detail = service.pages.get(pageId);
          const safePageVizHtml = stripRemoteHtmlTags(vizHtml);
          if (!safePageVizHtml || !hasBalancedScripts(safePageVizHtml)) {
            return okTool({ ok: false, error: "HTML interactif invalide après assainissement." }, 400);
          }
          const baseVersion =
            typeof args.pageVersion === "number"
              ? args.pageVersion
              : typeof args.expectedRevision === "number"
                ? args.expectedRevision
                : ctx.pageVersion ?? detail.latest.version;
          if (args.previewOnly === true) {
            return okTool({
              ok: true,
              mode: "visualize",
              kind: "page",
              previewOnly: true,
              id: pageId,
              title: vizTitle,
              patchHtml: safePageVizHtml,
              generatedBy,
              route: `/artifacts/${encodeURIComponent(pageId)}`,
              url: `/artifacts/${encodeURIComponent(pageId)}`,
            });
          }
          const currentHtml = service.pages.html(pageId, baseVersion).toString("utf8");
          const applied = applyHtmlElementPatch(currentHtml, {
            domId: typeof args.domId === "string" ? args.domId : targetRef || null,
            heading: typeof args.heading === "string" ? args.heading : null,
            originalText: typeof args.quote === "string" ? args.quote : undefined,
            patchHtml: safePageVizHtml,
            mode: "insert_after",
          });
          if (!applied.ok) {
            return okTool({ ok: false, error: applied.error }, 409);
          }
          const receipt = service.pages.publish(
            {
              id: detail.id,
              title: detail.title,
              html: applied.html,
              project: detail.project,
              purpose: detail.purpose ?? "explain",
              origin: detail.origin ?? "work",
              topics: detail.topics,
              reason: detail.reason ?? undefined,
              outputKind: detail.outputKind ?? undefined,
              initiative: detail.initiative,
              importance: detail.importance,
              learning: detail.learning,
              ticket: detail.ticket ?? undefined,
              summary: detail.summary ?? undefined,
              note: `Clicky (viz) — ${vizTitle}`,
            },
            { provider: "gemini", sessionId: "leclicky:100x", path: null },
          );
          service.emitPagePatch?.({
            kind: "page",
            id: receipt.id,
            version: receipt.version,
            revision: null,
            domId: typeof args.domId === "string" ? args.domId : targetRef || null,
            selector: null,
            heading: typeof args.heading === "string" ? args.heading : null,
            originalText: typeof args.quote === "string" ? args.quote.slice(0, 240) : null,
            mode: "insert_after",
            patchHtml: safePageVizHtml,
            matchedBy: applied.matchedBy,
            summary: `Visualisation ajoutée : ${vizTitle}`,
            at: new Date().toISOString(),
          });
          return okTool({
            ok: true,
            mode: "visualize",
            kind: "page",
            id: receipt.id,
            version: receipt.version,
            title: vizTitle,
            generatedBy,
            route: receipt.url,
            url: receipt.url,
          }, 201);
        } catch (err) {
          const status = typeof (err as { status?: number })?.status === "number" ? (err as { status: number }).status : 404;
          const code = (err as { code?: string })?.code;
          return okTool({ ok: false, code, error: err instanceof Error ? err.message : `Page "${pageId}" introuvable.` }, status);
        }
      }

      // mode === "edit" | "rewrite" | "patch": direct passage rewrite on native document or HTML page
      const quote =
        typeof args.quote === "string"
          ? args.quote.trim()
          : typeof args.passage === "string"
            ? args.passage.trim()
            : targetRef;
      const instruction = String(args.instruction ?? args.goal ?? "").trim();
      const explicitAfterText = typeof args.afterText === "string" ? args.afterText.trim() : typeof args.rewrittenText === "string" ? args.rewrittenText.trim() : "";

      if (store === "artifact" && rawMode !== "patch") {
        try {
          const native = service.nativeDocuments.get(pageId);
          const expectedRevision =
            typeof args.expectedRevision === "string" && args.expectedRevision.trim()
              ? args.expectedRevision.trim()
              : ctx.expectedRevision ?? native.revision;
          if (expectedRevision !== native.revision) {
            return okTool({ ok: false, code: "DOCUMENT_STALE", error: "Révision obsolète — recharge la fiche avant de modifier." }, 409);
          }
          const explicitBlockId = typeof args.blockId === "string" && args.blockId.trim() ? args.blockId.trim() : null;
          const explicitQuote =
            typeof args.quote === "string" && args.quote.trim()
              ? args.quote.trim()
              : typeof args.passage === "string" && args.passage.trim()
                ? args.passage.trim()
                : null;
          const blocksArr = native.document.blocks as unknown as Array<Record<string, unknown>>;
          const targetBlock =
            explicitBlockId || explicitQuote
              ? resolveTargetNativeBlock(blocksArr, explicitBlockId, explicitQuote)
              : targetRef
                ? resolveTargetNativeBlock(blocksArr, targetRef, null) ?? resolveTargetNativeBlock(blocksArr, null, targetRef)
                : resolveTargetNativeBlock(blocksArr, null, null);
          if (!targetBlock) {
            return okTool({ ok: false, code: "BLOCK_NOT_FOUND", error: "Bloc cible introuvable dans le document natif." }, 404);
          }
          let afterText = explicitAfterText;
          if (!afterText) {
            if (!instruction) return okTool({ ok: false, error: "afterText ou instruction est requis." }, 400);
            // Fast OpenAI Responses (NEVER spawns agy CLI!)
            const runRes = await runtime().models.run({
              provider: "openai",
              model: DEFAULT_CLICKY_CHAT_MODEL,
              depth: "fast",
              maxOutputTokens: 1_400,
              system: "Réécris uniquement le bloc Markdown fourni selon la consigne. Retourne UNIQUEMENT le nouveau Markdown brut, sans commentaires ni fences.",
              prompt: `Consigne : ${instruction}\n\nBloc actuel :\n${targetBlock.beforeText}`,
            });
            afterText = runRes.text.trim();
          }
          if (!afterText || afterText === targetBlock.beforeText) {
            return okTool({ ok: false, error: "Aucune modification produite sur le bloc." }, 400);
          }
          const applied = service.rewriteTraces.applyRewrite(
            pageId,
            {
              expectedRevision,
              blockId: targetBlock.blockId,
              field: targetBlock.field,
              afterText,
              feedback: instruction || "Édition directe Clicky",
            },
            { provider: "cli", sessionId: "leclicky:100x" },
          );
          service.emitPagePatch?.({
            kind: "document",
            id: pageId,
            version: null,
            revision: applied.revision,
            domId: targetBlock.blockId,
            selector: null,
            heading: null,
            originalText: targetBlock.beforeText.slice(0, 240),
            mode: "replace",
            patchHtml: "",
            matchedBy: "rewrite-trace",
            summary: instruction.slice(0, 140) || "Passage réécrit par Clicky",
            at: new Date().toISOString(),
          });
          const route = `/bibliotheque/${encodeURIComponent(pageId)}?read=1`;
          return okTool({
            ok: true,
            mode: "edit",
            kind: "document",
            id: pageId,
            revision: applied.revision,
            blockId: targetBlock.blockId,
            traceId: applied.trace.id,
            beforeText: applied.trace.beforeText,
            afterText: applied.trace.afterText,
            route,
            url: route,
          });
        } catch (err) {
          const status = typeof (err as { status?: number })?.status === "number" ? (err as { status: number }).status : 400;
          const code = (err as { code?: string })?.code;
          return okTool({ ok: false, code, error: err instanceof Error ? err.message : String(err) }, status);
        }
      }

      // HTML page surgical edit / patch
      try {
        const detail = service.pages.get(pageId);
        const baseVersion =
          typeof args.pageVersion === "number"
            ? args.pageVersion
            : typeof args.expectedRevision === "number"
              ? args.expectedRevision
              : ctx.pageVersion ?? detail.latest.version;
        const currentHtml = service.pages.html(pageId, baseVersion).toString("utf8");
        const rawHtmlPatch =
          typeof args.patchHtml === "string" && args.patchHtml.trim()
            ? args.patchHtml.trim()
            : typeof args.html === "string" && args.html.trim()
              ? args.html.trim()
              : "";
        const patchHtml = rawHtmlPatch
          ? stripRemoteHtmlTags(rawHtmlPatch)
          : explicitAfterText
            ? `<p>${explicitAfterText.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>`
            : "";
        if (!patchHtml) return okTool({ ok: false, error: "patchHtml, html ou afterText est requis pour modifier une page HTML." }, 400);
        if (!hasBalancedScripts(patchHtml)) {
          return okTool({ ok: false, error: "patchHtml invalide : balise <script> non fermée." }, 400);
        }
        const applied = applyHtmlElementPatch(currentHtml, {
          domId: typeof args.domId === "string" ? args.domId : targetRef || null,
          heading: typeof args.heading === "string" ? args.heading : null,
          originalText: quote || undefined,
          patchHtml,
          mode: "replace_element",
        });
        if (!applied.ok) return okTool({ ok: false, error: applied.error }, 409);
        const receipt = service.pages.publish(
          {
            id: detail.id,
            title: detail.title,
            html: applied.html,
            project: detail.project,
            purpose: detail.purpose ?? "explain",
            origin: detail.origin ?? "work",
            topics: detail.topics,
            reason: detail.reason ?? undefined,
            outputKind: detail.outputKind ?? undefined,
            initiative: detail.initiative,
            importance: detail.importance,
            learning: detail.learning,
            ticket: detail.ticket ?? undefined,
            summary: detail.summary ?? undefined,
            note: `Clicky (edit) — ${instruction.slice(0, 120) || "Passage modifié"}`,
          },
          { provider: "gemini", sessionId: "leclicky:100x", path: null },
        );
        return okTool({
          ok: true,
          mode: rawMode === "patch" ? "patch" : "edit",
          kind: "page",
          id: receipt.id,
          version: receipt.version,
          route: receipt.url,
          url: receipt.url,
        });
      } catch (err) {
        const status = typeof (err as { status?: number })?.status === "number" ? (err as { status: number }).status : 404;
        const code = (err as { code?: string })?.code;
        return okTool({ ok: false, code, error: err instanceof Error ? err.message : `Page "${pageId}" introuvable.` }, status);
      }
    }

    if (name === "inbox_list") {
      const limit = Math.max(1, Math.min(20, Number(args.limit ?? 10) || 10));
      const page = await service.requestsForPage();
      const owed = page.requests
        .filter((r) => tabOf(r) === "owe")
        .slice(0, limit)
        .map((r) => ({
          id: r.id,
          title: r.document?.title ?? r.text.slice(0, 100),
          kind: r.kind,
          prompt: r.text.slice(0, 240),
          url: `/inbox/${encodeURIComponent(r.id)}`,
        }));
      return okTool({
        ok: true,
        readOnlyRule: `Ne jamais répondre à une carte Inbox à la place de ${ownerName} — navigue vers la carte pour qu’il clique lui-même.`,
        count: owed.length,
        items: owed,
      });
    }

    if (name === "list_threads") {
      const force = Boolean(args.force);
      const overview = await resolveAgentEngine().overview({ force });
      if (overview.engine.state !== "connected") {
        return okTool({
          ok: false,
          connected: false,
          reason: overview.engine.reason,
          message: overview.engine.message,
          threads: [],
          projects: [],
        });
      }
      const threads = overview.threads
        .filter((t) => !t.archived)
        .slice(0, 18)
        .map((t) => ({
          id: t.id,
          title: t.title,
          projectId: t.projectId,
          projectName: t.projectName,
          provider: t.provider,
          model: t.model,
          status: t.status,
          working: t.working,
          waitingForApproval: t.waitingForApproval,
          updatedAt: t.updatedAt,
        }));
      return okTool({
        ok: true,
        connected: true,
        canOperate: overview.canOperate,
        projects: overview.projects.map((p) => ({ id: p.id, title: p.title })),
        threads,
      });
    }

    if (name === "read_thread") {
      const threadId = String(args.threadId ?? "").trim();
      if (!threadId) return okTool({ ok: false, error: "threadId est requis." }, 400);
      const snap = await resolveAgentEngine().snapshot(threadId);
      if (snap.engine.state !== "connected" || !snap.timeline) {
        return okTool({
          ok: false,
          connected: false,
          message: snap.engine.state === "not-connected" ? snap.engine.message : "Thread indisponible.",
        });
      }
      const messages = snap.timeline.rows
        .filter((row): row is Extract<typeof row, { kind: "message" }> => row.kind === "message")
        .slice(-6)
        .map((m) => ({
          role: m.role,
          text: m.text.slice(0, 600),
          streaming: m.streaming,
        }));
      return okTool({
        ok: true,
        connected: true,
        threadId: snap.threadId,
        title: snap.timeline.title,
        projectName: snap.timeline.projectName,
        working: snap.timeline.working,
        waitingForApproval: snap.timeline.waitingForApproval,
        recentMessages: messages,
      });
    }

    if (name === "ask_thread") {
      const message = String(args.message ?? "").trim();
      if (!message) return okTool({ ok: false, error: "message est requis." }, 400);
      const threadId = typeof args.threadId === "string" && args.threadId.trim() ? args.threadId.trim() : null;
      const sourcePageId =
        typeof args.sourcePageId === "string" && args.sourcePageId.trim()
          ? args.sourcePageId.trim()
          : ctx.pageId;
      const privacy = await checkAgentDispatchPrivacy(service, {
        target: "t3",
        message,
        sourcePageId,
        sourceStore: ctx.store,
      });
      if (!privacy.allowed) {
        return okTool({ ok: false, code: privacy.code ?? "PRIVACY_BLOCKED", error: privacy.reason }, 403);
      }

      const engine = resolveAgentEngine();
      if (threadId) {
        const requestedMode = args.dispatchMode;
        const dispatchMode =
          requestedMode === "start_immediately" || requestedMode === "queue_after_active" || requestedMode === "steer_active"
            ? requestedMode
            : "queue_after_active";
        try {
          const sent = await engine.sendMessage(threadId, { text: message, dispatchMode });
          return okTool({ ok: true, action: "sent", threadId: sent.threadId, messageId: sent.messageId, url: "/agents" });
        } catch (err) {
          if (dispatchMode !== "start_immediately") {
            const sent = await engine.sendMessage(threadId, { text: message, dispatchMode: "start_immediately" });
            return okTool({ ok: true, action: "sent", threadId: sent.threadId, messageId: sent.messageId, url: "/agents" });
          }
          return okTool({ ok: false, error: err instanceof Error ? err.message : String(err) }, 502);
        }
      }

      const overview = await engine.overview();
      if (overview.engine.state !== "connected") {
        return okTool({ ok: false, connected: false, error: overview.engine.message }, 503);
      }
      if (!overview.canOperate) {
        return okTool({ ok: false, error: "Token T3 Code en lecture seule (orchestration:operate requis)." }, 403);
      }
      const wantedProject = typeof args.projectId === "string" ? args.projectId.trim() : "";
      const project =
        overview.projects.find((p) => p.id === wantedProject || p.title.toLowerCase() === wantedProject.toLowerCase()) ??
        overview.projects[0];
      if (!project) {
        return okTool({ ok: false, error: "Aucun projet T3 Code disponible." }, 404);
      }
      const title = typeof args.title === "string" && args.title.trim() ? args.title.trim().slice(0, 120) : undefined;
      const created = await engine.createThread({
        projectId: project.id,
        prompt: message,
        title,
      });
      return okTool({
        ok: true,
        action: "created",
        threadId: created.threadId,
        projectId: project.id,
        projectTitle: project.title,
        url: "/agents",
      });
    }

    if (name === "save_page_note") {
      const pageId = String(args.pageId ?? ctx.pageId ?? "").trim();
      const text = String(args.body ?? args.text ?? "").trim();
      if (!pageId || !text) return okTool({ ok: false, error: "pageId et body/text sont requis." }, 400);
      const storeRaw = typeof args.store === "string" ? args.store : ctx.store ?? "page";
      const store: NoteStore = (NOTE_STORES as readonly string[]).includes(storeRaw) ? (storeRaw as NoteStore) : "page";
      const quote = typeof args.quote === "string" && args.quote.trim() ? args.quote.trim().slice(0, 600) : undefined;
      const anchor = quote ? { selector: { exact: quote } } : null;
      const pageVersion = store === "page"
        ? (() => { try { return service.pages.get(pageId).latest.version; } catch { return 1; } })()
        : 1;
      const saved = service.pageNotes.create(
        pageId,
        {
          requestId: randomUUID(),
          kind: "comment",
          text,
          pageVersion,
          anchor,
          askAgent: false,
          links: [],
        },
        { kind: "owner" },
        { store, revision: null },
      );
      return okTool({ ok: true, noteId: saved.id, pageId: saved.pageId, store: saved.store });
    }

    // Client-executed UI tools (acknowledged cleanly if invoked via /api/leclicky/tool)
    const canonicalUi = canonicalizeClickyToolName(name);
    if (canonicalUi === "click_ui" || canonicalUi === "highlight_text" || canonicalUi === "living_paper") {
      return okTool({ ok: true, clientAction: true, tool: canonicalUi, args });
    }

    return okTool({ ok: false, error: `Outil inconnu: ${name}` }, 400);
  };

  // Pro Streaming Multi-Step Agentic SSE endpoint for ClickyChatPane.
  app.post("/api/leclicky/ask/stream", async (c) => {
    const refused = deps.ownerOnly(c);
    if (refused) return refused;

    const parsedReq = AskStreamInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsedReq.success) {
      return c.json({ ok: false, error: "Requête stream invalide.", issues: parsedReq.error.issues }, 400);
    }
    const input = parsedReq.data;
    const startedAt = Date.now();
    const encoder = new TextEncoder();
    const activeRoute = input.route?.trim() || "/";

    const CLIENT_UI_TOOLS = new Set([
      "click_ui",
      "click_and_explain",
      "click_element",
      "interact_with_page",
      "highlight_text",
      "highlight_text_on_page",
      "clear_marks",
      "living_paper",
      "scroll_page",
    ]);
    const SERVER_ACTION_TOOLS = new Set<LeClickyToolName>([
      "read_page",
      "read_current_page",
      "search_knowledge",
      "board_recall",
      "open_route_or_page",
      "open_page",
      "navigate",
      "work_today",
      "inbox_list",
      "create_work_item",
      "create_ticket",
      "add_task",
      "update_work_item",
      "create_page",
      "list_agents",
      "read_agent",
      "talk_to_agent",
      "message_agent",
      "ask_thread",
      "save_page_note",
      "edit_artifact",
      "edit_or_visualize_artifact",
      "rewrite_block_inline",
      "preview_patch_element",
    ]);

    const streamAbort = new AbortController();
    let closed = false;
    const onReqAbort = () => {
      closed = true;
      streamAbort.abort();
    };
    if (c.req.raw.signal?.aborted) {
      onReqAbort();
    } else {
      c.req.raw.signal?.addEventListener("abort", onReqAbort, { once: true });
    }

    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        closed = true;
        streamAbort.abort();
      },
      async start(controller) {
        const send = (ev: LeClickyStreamEvent) => {
          if (closed || streamAbort.signal.aborted) return;
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
          } catch {
            closed = true;
          }
        };
        const close = () => {
          c.req.raw.signal?.removeEventListener("abort", onReqAbort);
          if (closed) return;
          closed = true;
          try {
            controller.close();
          } catch {
            // Already closed
          }
        };

        try {
          send({ type: "status", stage: "context", phase: "context", label: "Lecture du contexte…", route: activeRoute });

          // Route grounding fix (Audit #55): ALWAYS resolve compact live route context alongside readPageContext.
          const pageCtx = readPageContext(service, input.pageId, input.store);
          let routeCtx: ClickyRouteContext | null = null;
          try {
            routeCtx = await readRouteContext(service, activeRoute);
          } catch {
            routeCtx = null;
          }
          const pageTitle = input.pageTitle || pageCtx.title || routeCtx?.title || input.pageId || "Page La Régie";

          let targetDocRevision: string | null = null;
          let targetBlock: TargetNativeBlock | null = null;
          let revisionConflict: "DOCUMENT_STALE" | null = null;
          if (input.store === "artifact" && input.pageId) {
            try {
              const native = service.nativeDocuments.get(input.pageId);
              if (input.expectedRevision && input.expectedRevision !== native.revision) {
                revisionConflict = "DOCUMENT_STALE";
              } else {
                targetDocRevision = native.revision;
                const elMatchesPage = !input.element?.pageId || input.element.pageId === input.pageId;
                targetBlock = resolveTargetNativeBlock(
                  native.document.blocks as unknown as Array<Record<string, unknown>>,
                  input.blockId ?? (elMatchesPage ? input.element?.domId : null) ?? null,
                  input.passage ?? (elMatchesPage ? input.element?.selectedText : null) ?? null,
                );
              }
            } catch {
              // Non-native artifact
            }
          }

          const STALE_CONFLICT_REPLY =
            "La fiche a évolué depuis cet affichage (révision obsolète ou historique) — aucune modification n’a été appliquée. Recharge la dernière version avant de réessayer.";

          if (revisionConflict === "DOCUMENT_STALE") {
            send({ type: "delta", text: STALE_CONFLICT_REPLY });
            const totalMs = Date.now() - startedAt;
            send({
              type: "done",
              text: STALE_CONFLICT_REPLY,
              model: "revision-guard",
              provider: "local",
              ttftMs: totalMs,
              totalMs,
              turns: 0,
              toolCalls: [],
              response: {
                ok: true,
                answer: STALE_CONFLICT_REPLY,
                action: "answer",
                appliedRewrite: null,
                suggestedInsert: null,
                delegateComment: null,
                conflict: "DOCUMENT_STALE",
                draw: null,
                whiteboard: null,
                sources: [],
                provider: "local",
                model: "revision-guard",
                timingMs: totalMs,
                savedReply: null,
              },
              actions: [],
            });
            close();
            return;
          }

          const actionsEnabled = input.allowActions !== false;
          const rt = runtime();

          // ── Primary Path: True Multi-Step Streaming OpenAI Responses Native Function-Calling Agent Loop ──
          if (hasOpenAIStreamingSupport(rt)) {
            const agentResult = await runClickyAgentLoop({
              runtime: rt,
              question: input.question,
              route: activeRoute,
              routeContext: routeCtx,
              pageContext: {
                pageId: input.pageId,
                store: input.store,
                title: pageTitle,
                excerpt: pageCtx.excerpt,
              },
              passage: input.passage,
              targetBlock,
              element: input.element ?? null,
              history: input.history,
              allowActions: actionsEnabled,
              signal: streamAbort.signal,
              fetchImpl: deps.fetchImpl,
              executeServerTool: (toolName, toolArgs) =>
                executeClickyTool(toolName, toolArgs, {
                  pageId: input.pageId,
                  store: input.store,
                  route: activeRoute,
                  expectedRevision: targetDocRevision ?? input.expectedRevision,
                  pageVersion: input.element?.pageVersion ?? undefined,
                }),
              emit: send,
            });

            if (closed || streamAbort.signal.aborted) return;

            const payload: LeClickyAskResponse = {
              ok: true,
              answer: agentResult.text,
              action: "answer",
              appliedRewrite: null,
              suggestedInsert: null,
              delegateComment: null,
              conflict: null,
              draw: null,
              whiteboard: null,
              sources: agentResult.sources,
              provider: agentResult.provider,
              model: agentResult.model,
              timingMs: agentResult.totalMs,
              savedReply: null,
            };

            send({
              type: "done",
              response: payload,
              actions: agentResult.actions,
              text: agentResult.text,
              model: agentResult.model,
              provider: agentResult.provider,
              ttftMs: agentResult.ttftMs,
              totalMs: agentResult.totalMs,
              turns: agentResult.turns,
              toolCalls: agentResult.toolCalls,
            });
            return;
          }

          // ── Fallback Path (no OpenAI key configured / offline mock runtime): Antigravity + StreamFenceParser ──
          const fastMode = input.fastContext !== false;
          let sources: LeClickyAskSource[] = [];
          let recallContext = "";
          if (!fastMode || !shouldSkipKnowledgeRecall(input.question)) {
            try {
              const recallQuery = [input.passage, input.question].filter(Boolean).join(" ").slice(0, 260);
              const recalled = service.knowledgeRecall.recall({
                query: recallQuery,
                limit: fastMode ? 3 : 5,
                includePrivate: true,
                passagesPerHit: fastMode ? 1 : 2,
              });
              sources = recalled.hits.slice(0, fastMode ? 3 : 5).map((h) => ({
                id: h.id,
                kind: h.kind,
                title: h.title,
                url: h.url ?? null,
                seenByOwner: h.seenByOwner,
              }));
              if (recalled.hits.length > 0) {
                recallContext = recalled.hits
                  .slice(0, fastMode ? 3 : 4)
                  .map((h) => {
                    const pass = h.passages.map((p) => p.text).join(" / ").slice(0, 260);
                    return `- [${h.kind}] ${h.title}${h.seenByOwner ? " (déjà lu)" : ""}: ${pass || h.summary}`;
                  })
                  .join("\n");
              }
            } catch {
              // Best-effort recall
            }
          }

          const system = [
            buildSlimTextSystemPrompt({ hasTargetBlock: Boolean(targetBlock), allowActions: actionsEnabled }),
            actionsEnabled
              ? 'Pour déclencher un outil en mode fallback, émets un bloc ```clicky-tool JSON {"tool":"<nom>","args":{...}}.'
              : "",
            targetBlock
              ? 'Pour réécrire le bloc sélectionné en mode barré : ajoute ```clicky-action JSON {"action":"rewrite","afterText":"<markdown complet>","summary":"<1 ligne>"}.'
              : "",
          ]
            .filter(Boolean)
            .join("\n");

          const promptParts: string[] = [];
          promptParts.push(`Page : ${pageTitle} (${activeRoute})`);
          if (input.pageId) promptParts.push(`Artefact/Page ID : ${input.pageId} (store=${input.store ?? "auto"})`);
          if (input.passage) promptParts.push(`Passage sélectionné : « ${input.passage} »`);
          if (targetBlock) {
            promptParts.push(
              `Bloc cible modifiable (${targetBlock.blockId}, champ ${targetBlock.field}) :\n<<<BLOCK\n${targetBlock.beforeText}\nBLOCK>>>`,
            );
          }
          if (input.element) {
            const el = input.element;
            promptParts.push(
              `Élément ciblé (<${el.tag}>${el.domId ? ` #${el.domId}` : ""}): ${el.selectedText || el.text.slice(0, 420)}`,
            );
          }
          const groundedSnippet = (routeCtx?.context?.trim() || pageCtx.excerpt?.trim() || "").slice(0, 3_500);
          if (groundedSnippet) promptParts.push(`Contexte de la vue ouverte :\n${groundedSnippet}`);
          if (recallContext) promptParts.push(`Mémoire Knowledge OS :\n${recallContext}`);
          if (input.history && input.history.length > 0) {
            promptParts.push(
              "Historique récent :\n" +
                input.history.slice(-12).map((m) => `${m.role === "user" ? ownerName : "Clicky"}: ${m.text}`).join("\n"),
            );
          }
          promptParts.push(`Demande de ${ownerName} : ${input.question}`);

          send({ type: "status", stage: "thinking", phase: "thinking", label: "Hey Clicky réfléchit…", route: activeRoute });

          const executedActions: LeClickyStreamAction[] = [];
          const pendingToolTasks: Array<Promise<void>> = [];
          let receivedStepDelta = false;
          let fallbackTtftMs: number | null = null;

          const dispatchToolCall = (call: ParsedClickyToolCall) => {
            if (!actionsEnabled || closed || streamAbort.signal.aborted) return;
            const actionId = `act-${randomUUID().slice(0, 8)}`;
            const label = call.label || call.tool;

            if (CLIENT_UI_TOOLS.has(call.tool)) {
              const clientAction: LeClickyStreamAction = {
                id: actionId,
                tool: call.tool,
                status: "client",
                label,
                args: call.args,
              };
              executedActions.push(clientAction);
              send({ type: "action", action: clientAction });
              return;
            }

            if (SERVER_ACTION_TOOLS.has(call.tool as LeClickyToolName)) {
              const runningAction: LeClickyStreamAction = {
                id: actionId,
                tool: call.tool,
                status: "running",
                label,
                args: call.args,
              };
              send({ type: "status", stage: "acting", phase: "acting", label, route: activeRoute });
              send({ type: "action", action: runningAction });

              const task = (async () => {
                if (closed || streamAbort.signal.aborted) return;
                try {
                  const res = await executeClickyTool(call.tool as LeClickyToolName, call.args, {
                    pageId: input.pageId,
                    store: input.store,
                    route: activeRoute,
                    expectedRevision: targetDocRevision ?? input.expectedRevision,
                    pageVersion: input.element?.pageVersion ?? undefined,
                  });
                  const ok = res.status < 400 && res.body.ok !== false;
                  const url = typeof res.body.route === "string" ? res.body.route : typeof res.body.url === "string" ? res.body.url : undefined;
                  const isNav = call.tool === "open_page" || call.tool === "open_route_or_page" || call.tool === "navigate";
                  const finalAction: LeClickyStreamAction = {
                    id: actionId,
                    tool: call.tool,
                    status: ok ? (isNav && url ? "client" : "done") : "error",
                    label,
                    args: call.args,
                    result: res.body,
                    ...(url ? { url } : {}),
                    ...(!ok && typeof res.body.error === "string" ? { error: res.body.error } : {}),
                  };
                  executedActions.push(finalAction);
                  send({ type: "action", action: finalAction });
                } catch (err) {
                  const errAction: LeClickyStreamAction = {
                    id: actionId,
                    tool: call.tool,
                    status: "error",
                    label,
                    args: call.args,
                    error: err instanceof Error ? err.message : String(err),
                  };
                  executedActions.push(errAction);
                  send({ type: "action", action: errAction });
                }
              })();
              pendingToolTasks.push(task);
            }
          };

          const parser = new StreamFenceParser({
            onDelta: (text) => {
              if (fallbackTtftMs === null) fallbackTtftMs = Date.now() - startedAt;
              send({ type: "delta", text });
            },
            onToolCall: dispatchToolCall,
          });

          const runResult = await rt.models.run({
            provider: "antigravity",
            depth: "fast",
            system,
            prompt: promptParts.join("\n\n"),
            signal: streamAbort.signal,
            onStep: (step) => {
              if (typeof step.textDelta === "string" && step.textDelta.length > 0) {
                receivedStepDelta = true;
                parser.push(step.textDelta);
              }
            },
          });

          if (closed || streamAbort.signal.aborted) {
            return;
          }

          if (!receivedStepDelta && runResult.text) {
            parser.push(runResult.text);
          }
          const finished = parser.finish();
          if (pendingToolTasks.length > 0) {
            await Promise.allSettled(pendingToolTasks);
          }

          const cleanedRaw = runResult.text.replace(TOOL_FENCE_GLOBAL_RE, "").trim();
          const actionParsed = parseClickyActionOutput(cleanedRaw);
          const parsed = parseClickyAskOutput(actionParsed.answer);

          let actionKind: LeClickyAskActionKind = actionParsed.action.action;
          let appliedRewrite: LeClickyAskAppliedRewrite | null = null;
          let suggestedInsert: LeClickyAskSuggestedInsert | null = null;
          const delegateComment: LeClickyAskDelegateComment | null = actionParsed.action.delegateComment;

          if (
            targetBlock &&
            targetDocRevision &&
            input.pageId &&
            (actionKind === "rewrite" || actionKind === "add_reference") &&
            actionParsed.action.afterText &&
            actionParsed.action.afterText !== targetBlock.beforeText
          ) {
            try {
              const applied = service.rewriteTraces.applyRewrite(
                input.pageId,
                {
                  expectedRevision: targetDocRevision,
                  blockId: targetBlock.blockId,
                  field: targetBlock.field,
                  afterText: actionParsed.action.afterText,
                  feedback: input.question,
                },
                { provider: "cli", sessionId: "leclicky:neon" },
              );
              appliedRewrite = {
                traceId: applied.trace.id,
                artifactId: input.pageId,
                blockId: targetBlock.blockId,
                field: targetBlock.field,
                revision: applied.revision,
                beforeText: applied.trace.beforeText,
                afterText: applied.trace.afterText,
                feedback: applied.trace.feedback,
                summary: actionParsed.action.summary || "Bloc réécrit en mode barré.",
                addedReference: actionParsed.action.reference,
              };
            } catch (err) {
              if ((err as { code?: unknown } | null)?.code === "DOCUMENT_STALE") {
                revisionConflict = "DOCUMENT_STALE";
              }
              actionKind = "answer";
            }
          } else if (
            targetBlock &&
            targetDocRevision &&
            input.pageId &&
            actionKind === "answer" &&
            actionParsed.action.suggestedInsert &&
            actionParsed.action.suggestedInsert.afterText !== targetBlock.beforeText
          ) {
            suggestedInsert = {
              artifactId: input.pageId,
              expectedRevision: targetDocRevision,
              blockId: targetBlock.blockId,
              field: targetBlock.field,
              afterText: actionParsed.action.suggestedInsert.afterText,
              summary: actionParsed.action.suggestedInsert.summary,
            };
          } else if (actionKind === "rewrite" || actionKind === "add_reference") {
            actionKind = "answer";
          }

          const finalAnswer = revisionConflict
            ? STALE_CONFLICT_REPLY
            : appliedRewrite
              ? `✓ ${appliedRewrite.summary}`
              : (finished.visibleText || parsed.answer).trim();

          const draw: LeClickyDrawHint | null =
            appliedRewrite || revisionConflict
              ? null
              : parsed.draw ??
                (input.passage
                  ? { targetText: input.passage.slice(0, 140), label: input.passage.slice(0, 40), style: "callout" }
                  : null);

          if (draw?.targetText) {
            const hlAction: LeClickyStreamAction = {
              id: `act-hl-${randomUUID().slice(0, 6)}`,
              tool: "highlight_text_on_page",
              status: "client",
              label: draw.label || "Surligné sur la page",
              args: draw as unknown as Record<string, unknown>,
            };
            executedActions.push(hlAction);
            send({ type: "action", action: hlAction });
          }

          const totalMs = Date.now() - startedAt;
          const payload: LeClickyAskResponse = {
            ok: true,
            answer: finalAnswer,
            action: actionKind,
            appliedRewrite,
            suggestedInsert: revisionConflict ? null : suggestedInsert,
            delegateComment: revisionConflict ? null : delegateComment,
            conflict: revisionConflict,
            draw,
            whiteboard: revisionConflict ? null : parsed.whiteboard,
            sources,
            provider: runResult.provider,
            model: runResult.model,
            timingMs: totalMs,
            savedReply: null,
          };

          send({
            type: "done",
            response: payload,
            actions: executedActions,
            text: finalAnswer,
            model: runResult.model,
            provider: runResult.provider,
            ttftMs: fallbackTtftMs,
            totalMs,
            turns: 1,
            toolCalls: [],
          });
        } catch (err) {
          if (!closed && !streamAbort.signal.aborted && (err as { name?: string })?.name !== "AbortError") {
            const msg = err instanceof Error ? err.message : String(err);
            send({
              type: "error",
              error: msg,
              message: msg,
              code: (err as { code?: string })?.code,
            });
          }
        } finally {
          close();
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      },
    });
  });

  // La Régie + T3 Threads tool execution endpoint called by WebRealtimeGuide extraTools.
  app.post("/api/leclicky/tool", async (c) => {
    const refused = deps.ownerOnly(c);
    if (refused) return refused;

    const { name, args = {} } = ToolInputSchema.parse(await c.req.json());
    const route = c.req.header("x-mb-route") || undefined;
    const result = await executeClickyTool(name, args, { route });
    return c.json(result.body, result.status as 200 | 201 | 400 | 403 | 404 | 409 | 502 | 503);
  });
}
