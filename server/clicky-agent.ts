/**
 * Multi-Step Streaming Agentic Engine for Hey Clicky (`POST /api/leclicky/ask/stream`).
 *
 * Uses direct OpenAI Responses API (`/v1/responses`, `stream: true`) with native function calling:
 * - Up to 5 turns with parallel server tool execution per turn.
 * - Feeds real `function_call_output` back into the next turn so Clicky reads live tasks, pages,
 *   wiki, inbox, and agents before answering.
 * - Delegates automatically to `runtime.models.streamChat` when exposed by `@leclicky/server`,
 *   or runs its built-in SSE `/v1/responses` client directly using `runtime.config.openai`.
 * - Strictly respects `AbortSignal`, `store: false` privacy, and tool output size caps.
 */

import { randomUUID } from "node:crypto";
import type { LeClickyRuntime } from "@leclicky/server";
import type {
  LeClickyAskSource,
  LeClickyStreamAction,
  LeClickyStreamEvent,
  LeClickyToolName,
  LeClickyToolTrace,
} from "../shared/leclicky";
import {
  CLICKY_TEXT_TOOLS,
  CLIENT_UI_TOOL_SET,
  buildSlimTextSystemPrompt,
  canonicalizeClickyToolName,
} from "../shared/clicky-tools";

export const DEFAULT_CLICKY_CHAT_MODEL = process.env.CLICKY_CHAT_MODEL?.trim() || "gpt-6-luna";
export const MAX_AGENT_TURNS = 5;
const MAX_TOOL_OUTPUT_CHARS = 14_000;
const MAX_HISTORY_TURNS = 12;

export interface OpenAIResponseTool {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  strict?: boolean;
}

export type OpenAIResponseInputItem =
  | { role: "user" | "assistant" | "system" | "developer"; content: string | Array<Record<string, unknown>> }
  | { type: "function_call"; call_id: string; name: string; arguments: string }
  | { type: "function_call_output"; call_id: string; output: string };

export interface StreamChatFunctionCall {
  callId: string;
  name: string;
  argumentsJson: string;
}

export interface StreamChatUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface StreamChatDoneEvent {
  type: "done";
  responseId: string | null;
  text: string;
  functionCalls: StreamChatFunctionCall[];
  usage?: StreamChatUsage;
  latencyMs: number;
  ttftMs: number | null;
  model: string;
}

export type StreamChatEvent =
  | { type: "response_created"; responseId: string; model?: string }
  | { type: "text_delta"; delta: string }
  | { type: "function_call_done"; callId: string; name: string; argumentsJson: string }
  | StreamChatDoneEvent;

export type StreamChatResult = Omit<StreamChatDoneEvent, "type">;

export interface StreamChatRequest {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  instructions?: string;
  input: string | OpenAIResponseInputItem[];
  previousResponseId?: string;
  tools?: OpenAIResponseTool[];
  toolChoice?: "auto" | "none" | "required" | { type: "function"; name: string };
  parallelToolCalls?: boolean;
  reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high";
  maxOutputTokens?: number;
  store?: boolean;
  signal?: AbortSignal;
  onEvent?: (ev: StreamChatEvent) => void;
}

export type StreamChatFn = (req: StreamChatRequest) => Promise<StreamChatResult>;

type RuntimeWithOptionalStreamChat = Omit<LeClickyRuntime, "models"> & {
  models: LeClickyRuntime["models"] & {
    streamChat?: StreamChatFn;
  };
};

/**
 * Checks whether the runtime can run native streaming OpenAI Responses function calling
 * (either via `@leclicky/server`'s `models.streamChat` or via a configured OpenAI API key).
 * Intentionally does NOT read `process.env` directly so test runtimes with `config: {}` stay offline.
 */
export function hasOpenAIStreamingSupport(runtime: LeClickyRuntime): boolean {
  const rt = runtime as RuntimeWithOptionalStreamChat;
  const openai = rt.config?.openai;
  if (openai?.mock) return false;
  if (typeof rt.models?.streamChat === "function") {
    if (openai && !openai.apiKey?.trim()) return false;
    return true;
  }
  if (!openai) return false;
  return Boolean(openai.apiKey?.trim());
}

/**
 * Direct OpenAI `/v1/responses` SSE streaming implementation with proper chunk-split frame buffering,
 * parallel `function_call` accumulation, `AbortSignal` cleanup, and TTFT measurement.
 */
export async function streamOpenAIResponsesLocal(
  req: StreamChatRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<StreamChatResult> {
  const startedAt = Date.now();
  const apiKey = req.apiKey?.trim();
  if (!apiKey) {
    throw new Error("OpenAI API key missing for Clicky agent stream.");
  }
  const baseUrl = (req.baseUrl?.trim() || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = req.model?.trim() || DEFAULT_CLICKY_CHAT_MODEL;

  const body: Record<string, unknown> = {
    model,
    input: req.input,
    stream: true,
    max_output_tokens: req.maxOutputTokens ?? 1_600,
    store: req.store ?? false,
  };
  if (req.instructions) body.instructions = req.instructions;
  if (req.previousResponseId) body.previous_response_id = req.previousResponseId;
  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools;
    body.tool_choice = req.toolChoice ?? "auto";
    if (req.parallelToolCalls !== undefined) body.parallel_tool_calls = req.parallelToolCalls;
  }
  if (/^(?:gpt-[56]|o[134])/i.test(model)) {
    const requestedEffort = req.reasoningEffort ?? "none";
    const safeEffort =
      /^gpt-(?:5\.4|6)/i.test(model) && requestedEffort === "minimal" ? "none" : requestedEffort;
    body.reasoning = { effort: safeEffort };
  }

  const res = await fetchImpl(`${baseUrl}/responses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(body),
    signal: req.signal,
  });

  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`OpenAI responses HTTP ${res.status}: ${detail}`);
  }
  if (!res.body) {
    throw new Error("OpenAI responses stream returned an empty body.");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let responseId: string | null = null;
  let resolvedModel = model;
  let fullText = "";
  let ttftMs: number | null = null;
  let usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number } | undefined;

  // Track function calls by item_id (and/or call_id) across incremental argument deltas.
  const callsByItemId = new Map<string, { callId: string; name: string; args: string; emitted: boolean }>();
  const completedCalls: StreamChatFunctionCall[] = [];
  const seenCallIds = new Set<string>();

  const emitFunctionCall = (callId: string, name: string, argumentsJson: string) => {
    if (!callId || !name || seenCallIds.has(callId)) return;
    seenCallIds.add(callId);
    const call: StreamChatFunctionCall = { callId, name, argumentsJson: argumentsJson || "{}" };
    completedCalls.push(call);
    req.onEvent?.({ type: "function_call_done", ...call });
  };

  const handlePayload = (eventName: string, payload: Record<string, unknown>) => {
    const type = typeof payload.type === "string" ? payload.type : eventName;

    if (type === "response.created") {
      const resp = payload.response as Record<string, unknown> | undefined;
      if (typeof resp?.id === "string") responseId = resp.id;
      if (typeof resp?.model === "string") resolvedModel = resp.model;
      if (responseId) {
        req.onEvent?.({ type: "response_created", responseId, model: resolvedModel });
      }
      return;
    }

    if (type === "response.output_text.delta") {
      const delta = typeof payload.delta === "string" ? payload.delta : "";
      if (delta) {
        if (ttftMs === null) ttftMs = Date.now() - startedAt;
        fullText += delta;
        req.onEvent?.({ type: "text_delta", delta });
      }
      return;
    }

    if (type === "response.output_item.added") {
      const item = payload.item as Record<string, unknown> | undefined;
      if (item?.type === "function_call") {
        const itemId = String(item.id ?? item.call_id ?? randomUUID());
        const callId = String(item.call_id ?? item.id ?? itemId);
        const name = String(item.name ?? "");
        const args = typeof item.arguments === "string" ? item.arguments : "";
        callsByItemId.set(itemId, { callId, name, args, emitted: false });
      }
      return;
    }

    if (type === "response.function_call_arguments.delta") {
      const itemId = String(payload.item_id ?? payload.call_id ?? "");
      const delta = typeof payload.delta === "string" ? payload.delta : "";
      if (itemId && delta) {
        const entry = callsByItemId.get(itemId);
        if (entry) entry.args += delta;
      }
      return;
    }

    if (type === "response.function_call_arguments.done") {
      const itemId = String(payload.item_id ?? payload.call_id ?? "");
      const args = typeof payload.arguments === "string" ? payload.arguments : "";
      const entry = callsByItemId.get(itemId);
      if (entry) {
        entry.args = args || entry.args;
        if (!entry.emitted) {
          entry.emitted = true;
          emitFunctionCall(entry.callId, entry.name, entry.args);
        }
      } else if (typeof payload.name === "string") {
        emitFunctionCall(String(payload.call_id ?? itemId), payload.name, args);
      }
      return;
    }

    if (type === "response.output_item.done") {
      const item = payload.item as Record<string, unknown> | undefined;
      if (item?.type === "function_call") {
        const itemId = String(item.id ?? item.call_id ?? "");
        const callId = String(item.call_id ?? item.id ?? itemId);
        const name = String(item.name ?? "");
        const args = typeof item.arguments === "string" ? item.arguments : callsByItemId.get(itemId)?.args ?? "{}";
        const existing = callsByItemId.get(itemId);
        if (existing) existing.emitted = true;
        emitFunctionCall(callId, name, args);
      }
      return;
    }

    if (type === "response.completed") {
      const resp = payload.response as Record<string, unknown> | undefined;
      if (typeof resp?.id === "string") responseId = resp.id;
      if (typeof resp?.model === "string") resolvedModel = resp.model;
      const rawUsage = resp?.usage as Record<string, unknown> | undefined;
      if (rawUsage) {
        usage = {
          inputTokens: typeof rawUsage.input_tokens === "number" ? rawUsage.input_tokens : undefined,
          outputTokens: typeof rawUsage.output_tokens === "number" ? rawUsage.output_tokens : undefined,
          totalTokens: typeof rawUsage.total_tokens === "number" ? rawUsage.total_tokens : undefined,
        };
      }
      // Recover any function calls present only in response.completed.output
      const outputItems = Array.isArray(resp?.output) ? (resp.output as Array<Record<string, unknown>>) : [];
      for (const item of outputItems) {
        if (item.type === "function_call") {
          emitFunctionCall(
            String(item.call_id ?? item.id ?? ""),
            String(item.name ?? ""),
            typeof item.arguments === "string" ? item.arguments : "{}",
          );
        }
      }
      return;
    }

    if (type === "response.failed" || type === "error") {
      const errObj = (payload.error ?? (payload.response as Record<string, unknown> | undefined)?.error) as
        | Record<string, unknown>
        | undefined;
      const msg =
        (typeof errObj?.message === "string" && errObj.message) ||
        (typeof payload.message === "string" && payload.message) ||
        "OpenAI response stream failed.";
      throw new Error(msg);
    }
  };

  const processFrame = (rawFrame: string) => {
    const lines = rawFrame.split(/\r?\n/);
    let eventName = "";
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const dataStr = dataLines.join("\n").trim();
    if (!dataStr || dataStr === "[DONE]") return;
    try {
      const parsed = JSON.parse(dataStr) as Record<string, unknown>;
      handlePayload(eventName, parsed);
    } catch (err) {
      if (err instanceof SyntaxError) return; // ignore malformed heartbeat
      throw err;
    }
  };

  let streamFinished = false;
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (req.signal?.aborted) {
    onAbort();
  } else {
    req.signal?.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (true) {
      if (req.signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) {
        streamFinished = true;
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let sepIdx: number;
      while (!req.signal?.aborted && (sepIdx = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const frame = buffer.slice(0, sepIdx);
        const sepLen = buffer.slice(sepIdx).startsWith("\r\n\r\n") ? 4 : 2;
        buffer = buffer.slice(sepIdx + sepLen);
        if (frame.trim()) processFrame(frame);
      }
    }
    if (!req.signal?.aborted) {
      buffer += decoder.decode();
      if (buffer.trim()) processFrame(buffer);
    }
  } finally {
    req.signal?.removeEventListener("abort", onAbort);
    if (!streamFinished) {
      await reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore already released lock
    }
  }

  // Flush any function calls that never saw explicit done event before EOF
  for (const entry of callsByItemId.values()) {
    if (!entry.emitted && entry.name) {
      emitFunctionCall(entry.callId, entry.name, entry.args);
    }
  }

  const result: StreamChatResult = {
    responseId,
    text: fullText,
    functionCalls: completedCalls,
    usage,
    latencyMs: Date.now() - startedAt,
    ttftMs,
    model: resolvedModel,
  };
  req.onEvent?.({ type: "done", ...result });
  return result;
}

/* ── Tool Result Summarization & Helpers ── */

function safeParseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback to empty object
  }
  return {};
}

export function summarizeToolResult(tool: string, ok: boolean, body: Record<string, unknown>): string {
  if (!ok) {
    return typeof body.error === "string" && body.error.trim()
      ? body.error.trim().slice(0, 140)
      : `Erreur sur ${tool}`;
  }
  switch (tool) {
    case "work_today": {
      const counts = body.counts as { openTotal?: number; dueTodayOrOverdue?: number; inboxWaiting?: number } | undefined;
      if (counts) {
        return `${counts.openTotal ?? 0} tâches ouvertes · ${counts.dueTodayOrOverdue ?? 0} aujourd’hui · ${counts.inboxWaiting ?? 0} Inbox`;
      }
      return "Briefing du jour chargé";
    }
    case "read_page": {
      const title = typeof body.title === "string" ? body.title : "Page";
      const chars = typeof body.body === "string" ? body.body.length : 0;
      return `Lu « ${title.slice(0, 60)} » (${chars} car.)`;
    }
    case "search_knowledge": {
      const total = typeof body.totalHits === "number" ? body.totalHits : Array.isArray(body.hits) ? body.hits.length : 0;
      return `${total} résultat${total > 1 ? "s" : ""} trouvé${total > 1 ? "s" : ""}`;
    }
    case "inbox_list": {
      const count = typeof body.count === "number" ? body.count : 0;
      return `${count} carte${count > 1 ? "s" : ""} Inbox en attente`;
    }
    case "list_agents": {
      const roles = Array.isArray(body.personalRoles) ? body.personalRoles.length : 0;
      const rooms = Array.isArray(body.rooms) ? body.rooms.length : 0;
      const t3 = body.t3 as { threads?: unknown[] } | undefined;
      const threads = Array.isArray(t3?.threads) ? t3.threads.length : 0;
      return `${threads} threads T3 · ${roles} rôles · ${rooms} rooms`;
    }
    case "read_agent": {
      const label = typeof body.title === "string" ? body.title : typeof body.role === "string" ? body.role : "Agent";
      const msgs = Array.isArray(body.recentMessages) ? body.recentMessages.length : 0;
      return `${label} · ${msgs} message${msgs > 1 ? "s" : ""}`;
    }
    case "create_work_item": {
      const created = body.created as { title?: string } | undefined;
      return created?.title ? `Tâche créée : ${created.title.slice(0, 70)}` : "Tâche créée";
    }
    case "update_work_item": {
      const title = typeof body.title === "string" ? body.title : "Tâche";
      const state = typeof body.state === "string" ? ` (${body.state})` : "";
      return `Mis à jour : ${title.slice(0, 60)}${state}`;
    }
    case "create_page": {
      const title = typeof body.title === "string" ? body.title : "Page";
      return `Page créée : ${title.slice(0, 60)}`;
    }
    case "message_agent": {
      const kind = typeof body.kind === "string" ? body.kind : "agent";
      const target = typeof body.role === "string" ? body.role : typeof body.title === "string" ? body.title : kind;
      return `Message envoyé à ${target}`;
    }
    case "save_page_note":
      return "Note enregistrée sur la page";
    case "edit_artifact": {
      const mode = typeof body.mode === "string" ? body.mode : "edit";
      return mode === "visualize" ? "Visualisation insérée" : "Artefact modifié";
    }
    case "open_route_or_page": {
      const title = typeof body.title === "string" ? body.title : "";
      const route = typeof body.route === "string" ? body.route : typeof body.url === "string" ? body.url : "";
      return title && route ? `Ouverture de ${title} (${route})` : route ? `Ouverture de ${route}` : "Navigation lancée";
    }
    case "click_ui":
      return `Clic sur ${String(body.target ?? "contrôle").slice(0, 50)}`;
    case "highlight_text":
      return body.cleared ? "Surlignages effacés" : "Passage surligné";
    case "living_paper":
      return body.mode === "close" ? "Living Paper fermé" : `Living Paper : ${String(body.title ?? body.mode ?? "ouvert").slice(0, 50)}`;
    default:
      return `${tool} terminé`;
  }
}

function serializeToolOutputForModel(body: Record<string, unknown>): string {
  const json = JSON.stringify(body);
  if (json.length <= MAX_TOOL_OUTPUT_CHARS) return json;
  return `${json.slice(0, MAX_TOOL_OUTPUT_CHARS - 40)}... [truncated ${json.length - MAX_TOOL_OUTPUT_CHARS} chars]"}`;
}

export interface AgentToolExecutorResult {
  status: number;
  body: Record<string, unknown>;
}

export interface ClickyAgentLoopOptions {
  runtime: LeClickyRuntime;
  question: string;
  route?: string;
  routeContext?: { title: string | null; kind: string; context: string } | null;
  pageContext?: { pageId?: string; store?: string; title?: string | null; excerpt?: string | null } | null;
  passage?: string;
  targetBlock?: { blockId: string; field: string; beforeText: string } | null;
  element?: {
    tag: string;
    domId?: string | null;
    selectedText?: string | null;
    text: string;
  } | null;
  history?: Array<{ role: "user" | "assistant"; text: string }>;
  allowActions?: boolean;
  maxTurns?: number;
  model?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  executeServerTool: (name: LeClickyToolName, args: Record<string, unknown>) => Promise<AgentToolExecutorResult>;
  emit: (event: LeClickyStreamEvent) => void;
}

export interface ClickyAgentLoopResult {
  text: string;
  provider: string;
  model: string;
  turns: number;
  ttftMs: number | null;
  totalMs: number;
  actions: LeClickyStreamAction[];
  toolCalls: LeClickyToolTrace[];
  sources: LeClickyAskSource[];
}

/**
 * Runs the real multi-step streaming OpenAI Responses agentic loop (up to 5 turns).
 * Emits `status`, `tool_start`, `tool_result`, `action`, and `delta` events live as they happen.
 */
export async function runClickyAgentLoop(opts: ClickyAgentLoopOptions): Promise<ClickyAgentLoopResult> {
  const startedAt = Date.now();
  const maxTurns = Math.max(1, Math.min(8, opts.maxTurns ?? MAX_AGENT_TURNS));
  const allowActions = opts.allowActions !== false;
  const rt = opts.runtime as RuntimeWithOptionalStreamChat;
  const model =
    opts.model?.trim() ||
    (typeof rt.models?.streamChat === "function" ? undefined : DEFAULT_CLICKY_CHAT_MODEL);

  const instructions = buildSlimTextSystemPrompt({
    hasTargetBlock: Boolean(opts.targetBlock),
    allowActions,
  });

  // Build compact grounded user context (~3,500 chars cap, zero HippoRAG stall on turn 0)
  const contextLines: string[] = [];
  const activeRoute = opts.route?.trim() || "/";
  const activeTitle = opts.pageContext?.title || opts.routeContext?.title || activeRoute;
  contextLines.push(`Route active: ${activeRoute} (${activeTitle})`);
  if (opts.pageContext?.pageId) {
    contextLines.push(`Page/Artefact ID: ${opts.pageContext.pageId} (store=${opts.pageContext.store ?? "auto"})`);
  }
  if (opts.passage) {
    contextLines.push(`Passage sélectionné: « ${opts.passage.slice(0, 600)} »`);
  }
  if (opts.targetBlock) {
    contextLines.push(
      `Bloc cible (${opts.targetBlock.blockId}, champ ${opts.targetBlock.field}):\n${opts.targetBlock.beforeText.slice(0, 1_200)}`,
    );
  }
  if (opts.element) {
    contextLines.push(
      `Élément ciblé (<${opts.element.tag}>${opts.element.domId ? ` #${opts.element.domId}` : ""}): ${(opts.element.selectedText || opts.element.text).slice(0, 400)}`,
    );
  }

  // Prefer routeContext (which covers /, /work-board, /inbox, /agents, /artifacts/:id, /bibliotheque/:id, etc.)
  // and fall back to pageContext.excerpt when routeContext is empty. Cap cleanly to 3,500 chars!
  const liveSnippet = (opts.routeContext?.context?.trim() || opts.pageContext?.excerpt?.trim() || "").slice(0, 3_500);
  if (liveSnippet) {
    contextLines.push(`Contexte live de la vue ouverte:\n${liveSnippet}`);
  }

  // Build multi-turn OpenAI Responses input array (capped to last 12 turns)
  const inputItems: OpenAIResponseInputItem[] = [];
  if (opts.history && opts.history.length > 0) {
    for (const msg of opts.history.slice(-MAX_HISTORY_TURNS)) {
      const text = msg.text.trim().slice(0, 2_000);
      if (!text) continue;
      inputItems.push({ role: msg.role, content: text });
    }
  }
  inputItems.push({
    role: "user",
    content: `${contextLines.join("\n")}\n\nDemande d’Owner : ${opts.question}`,
  });

  const tools: OpenAIResponseTool[] = (
    allowActions
      ? CLICKY_TEXT_TOOLS
      : CLICKY_TEXT_TOOLS.filter((t) => !CLIENT_UI_TOOL_SET.has(t.name))
  ).map((t) => ({
    type: t.type,
    name: t.name,
    description: t.description,
    parameters: t.parameters as Record<string, unknown>,
  }));

  const streamTurn: StreamChatFn =
    typeof rt.models?.streamChat === "function"
      ? (req) => rt.models.streamChat!(req)
      : (req) =>
          streamOpenAIResponsesLocal(
            {
              ...req,
              apiKey: req.apiKey ?? rt.config?.openai?.apiKey,
              baseUrl: req.baseUrl ?? rt.config?.openai?.baseUrl,
            },
            opts.fetchImpl,
          );

  const actions: LeClickyStreamAction[] = [];
  const toolTraces: LeClickyToolTrace[] = [];
  const sources: LeClickyAskSource[] = [];
  const seenSourceIds = new Set<string>();

  const pushSource = (src: LeClickyAskSource) => {
    if (!src.id || seenSourceIds.has(src.id)) return;
    seenSourceIds.add(src.id);
    sources.push(src);
  };

  let visibleText = "";
  let firstDeltaMs: number | null = null;
  let resolvedModel = model || DEFAULT_CLICKY_CHAT_MODEL;
  let turns = 0;

  for (let turn = 1; turn <= maxTurns; turn++) {
    if (opts.signal?.aborted) break;
    turns = turn;

    opts.emit({
      type: "status",
      stage: "thinking",
      phase: "thinking",
      label: turn === 1 ? "Clicky réfléchit…" : "Clicky synthétise la réponse…",
      route: activeRoute,
      model: resolvedModel,
    });

    const isFinalTurn = turn === maxTurns;
    let turnHadText = false;

    const turnResult = await streamTurn({
      model,
      instructions,
      input: inputItems,
      tools: isFinalTurn ? undefined : [...tools],
      toolChoice: isFinalTurn ? undefined : "auto",
      parallelToolCalls: true,
      maxOutputTokens: 1_500,
      store: false,
      signal: opts.signal,
      onEvent: (ev) => {
        if (ev.type === "text_delta" && ev.delta) {
          if (firstDeltaMs === null) firstDeltaMs = Date.now() - startedAt;
          if (!turnHadText && visibleText.length > 0 && !visibleText.endsWith("\n")) {
            visibleText += "\n\n";
            opts.emit({ type: "delta", text: "\n\n" });
          }
          turnHadText = true;
          visibleText += ev.delta;
          opts.emit({ type: "delta", text: ev.delta });
        }
      },
    });

    if (turnResult.model) resolvedModel = turnResult.model;

    // If the turn produced no deltas via callback but returned text, emit it now
    if (!turnHadText && turnResult.text) {
      if (firstDeltaMs === null) firstDeltaMs = Date.now() - startedAt;
      if (visibleText.length > 0 && !visibleText.endsWith("\n")) {
        visibleText += "\n\n";
        opts.emit({ type: "delta", text: "\n\n" });
      }
      visibleText += turnResult.text;
      opts.emit({ type: "delta", text: turnResult.text });
    }

    // No tool calls -> agent loop finished!
    if (!turnResult.functionCalls || turnResult.functionCalls.length === 0 || isFinalTurn) {
      break;
    }

    // Append assistant text (if any) and every function_call item to conversation input
    if (turnResult.text) {
      inputItems.push({ role: "assistant", content: turnResult.text });
    }
    for (const fc of turnResult.functionCalls) {
      inputItems.push({
        type: "function_call",
        call_id: fc.callId,
        name: fc.name,
        arguments: fc.argumentsJson,
      });
    }

    // Execute all tool calls from this turn in parallel!
    const outputs = await Promise.all(
      turnResult.functionCalls.map(async (fc) => {
        const callStarted = Date.now();
        const canonical = canonicalizeClickyToolName(fc.name) ?? fc.name;
        const parsedArgs = safeParseArgs(fc.argumentsJson);
        const isPureClientUi =
          canonical === "click_ui" || canonical === "highlight_text" || canonical === "living_paper";
        const isHybridNav = canonical === "open_route_or_page";
        const kind: "server" | "client" = isPureClientUi ? "client" : "server";

        opts.emit({
          type: "tool_start",
          callId: fc.callId,
          tool: canonical,
          args: parsedArgs,
          kind,
          label: canonical,
        });

        // Pure client UI tools (click_ui, highlight_text, living_paper)
        if (isPureClientUi) {
          const action: LeClickyStreamAction = {
            id: fc.callId,
            tool: canonical,
            status: "client",
            label:
              typeof parsedArgs.stepLabel === "string" && parsedArgs.stepLabel.trim()
                ? parsedArgs.stepLabel.trim()
                : typeof parsedArgs.title === "string" && parsedArgs.title.trim()
                  ? parsedArgs.title.trim()
                  : typeof parsedArgs.target === "string" && parsedArgs.target.trim()
                    ? parsedArgs.target.trim()
                    : canonical,
            args: parsedArgs,
          };
          actions.push(action);
          opts.emit({ type: "action", action });

          const clientResult: Record<string, unknown> = {
            ok: true,
            executedOnClient: true,
            tool: canonical,
            ...parsedArgs,
          };
          const durationMs = Date.now() - callStarted;
          const summary = summarizeToolResult(canonical, true, clientResult);
          toolTraces.push({
            callId: fc.callId,
            tool: canonical,
            args: parsedArgs,
            kind: "client",
            ok: true,
            summary,
            durationMs,
          });
          opts.emit({
            type: "tool_result",
            callId: fc.callId,
            tool: canonical,
            ok: true,
            summary,
            data: clientResult,
            durationMs,
          });
          return {
            callId: fc.callId,
            output: serializeToolOutputForModel(clientResult),
          };
        }

        // Server tool (including hybrid `open_route_or_page`)
        opts.emit({
          type: "status",
          stage: "acting",
          phase: "acting",
          label: `Outil : ${canonical}…`,
          route: activeRoute,
          model: resolvedModel,
        });

        try {
          const res = await opts.executeServerTool(canonical as LeClickyToolName, parsedArgs);
          const durationMs = Date.now() - callStarted;
          const ok = res.status < 400 && res.body.ok !== false;
          const route =
            typeof res.body.route === "string"
              ? res.body.route
              : typeof res.body.url === "string"
                ? res.body.url
                : undefined;
          const summary = summarizeToolResult(canonical, ok, res.body);
          const errText = !ok && typeof res.body.error === "string" ? res.body.error : undefined;

          // Collect grounded sources from search_knowledge / read_page
          if (ok && canonical === "search_knowledge" && Array.isArray(res.body.hits)) {
            for (const h of res.body.hits as Array<Record<string, unknown>>) {
              if (typeof h.id === "string" && typeof h.title === "string") {
                pushSource({
                  id: h.id,
                  kind: typeof h.kind === "string" ? h.kind : "wiki",
                  title: h.title,
                  url: typeof h.route === "string" ? h.route : typeof h.url === "string" ? h.url : null,
                  seenByOwner: Boolean(h.seenByOwner),
                });
              }
            }
          } else if (ok && canonical === "read_page" && typeof res.body.id === "string" && typeof res.body.title === "string") {
            pushSource({
              id: res.body.id,
              kind: typeof res.body.kind === "string" ? res.body.kind : "page",
              title: res.body.title,
              url: route ?? null,
              seenByOwner: true,
            });
          }

          // Emit action chip (client navigation for open_route_or_page, or done/error chip for write/nav actions)
          const action: LeClickyStreamAction = {
            id: fc.callId,
            tool: canonical,
            status: ok ? (isHybridNav && route ? "client" : "done") : "error",
            label: summary,
            args: isHybridNav && route ? { ...parsedArgs, route, url: route, title: res.body.title } : parsedArgs,
            result: res.body,
            ...(route ? { url: route } : {}),
            ...(errText ? { error: errText } : {}),
          };
          actions.push(action);
          opts.emit({ type: "action", action });

          toolTraces.push({
            callId: fc.callId,
            tool: canonical,
            args: parsedArgs,
            kind: isHybridNav ? "client" : "server",
            ok,
            summary,
            ...(route ? { route } : {}),
            durationMs,
            ...(errText ? { error: errText } : {}),
          });

          opts.emit({
            type: "tool_result",
            callId: fc.callId,
            tool: canonical,
            ok,
            summary,
            ...(route ? { route } : {}),
            data: res.body,
            durationMs,
            ...(errText ? { error: errText } : {}),
          });

          return {
            callId: fc.callId,
            output: serializeToolOutputForModel(res.body),
          };
        } catch (err) {
          const durationMs = Date.now() - callStarted;
          const errMsg = err instanceof Error ? err.message : String(err);
          const errBody = { ok: false, error: errMsg };
          const action: LeClickyStreamAction = {
            id: fc.callId,
            tool: canonical,
            status: "error",
            label: errMsg.slice(0, 80),
            args: parsedArgs,
            error: errMsg,
          };
          actions.push(action);
          opts.emit({ type: "action", action });

          toolTraces.push({
            callId: fc.callId,
            tool: canonical,
            args: parsedArgs,
            kind: "server",
            ok: false,
            summary: errMsg.slice(0, 120),
            durationMs,
            error: errMsg,
          });

          opts.emit({
            type: "tool_result",
            callId: fc.callId,
            tool: canonical,
            ok: false,
            summary: errMsg.slice(0, 120),
            durationMs,
            error: errMsg,
          });

          return {
            callId: fc.callId,
            output: serializeToolOutputForModel(errBody),
          };
        }
      }),
    );

    // Feed tool results back into OpenAI for the next turn
    for (const out of outputs) {
      inputItems.push({
        type: "function_call_output",
        call_id: out.callId,
        output: out.output,
      });
    }
  }

  return {
    text: visibleText.trim(),
    provider: "openai",
    model: resolvedModel,
    turns,
    ttftMs: firstDeltaMs,
    totalMs: Date.now() - startedAt,
    actions,
    toolCalls: toolTraces,
    sources,
  };
}
