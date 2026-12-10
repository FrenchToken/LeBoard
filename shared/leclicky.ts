// Shared contracts between La Régie client and /api/leclicky/* routes.

import type { FigureAnchor, NoteStore, PageNote } from "./page-notes";

export interface LeClickyDrawHint {
  /** Exact visible phrase to highlight/annotate on the page (defaults to the asked passage). */
  targetText?: string;
  /** Short badge label (<= 60 chars) drawn beside the highlight. */
  label?: string;
  /** Visual annotation style. */
  style?: "ring" | "callout" | "underline" | "box" | "circle";
  /** Marker ink colour (defaults to HeyClicky marker green). */
  color?: "green" | "blue" | "amber" | "coral";
  /** Keep earlier ink marks on the page while explaining multiple concepts (default true). */
  keepPrevious?: boolean;
}

export interface LeClickyWhiteboardStep {
  title: string;
  detail: string;
  tag?: string;
}

export interface LeClickyWhiteboardHint {
  title: string;
  subtitle?: string;
  steps?: LeClickyWhiteboardStep[];
  svg?: string;
  caption?: string;
}

/** Exact element targeted by Owner via click, text selection, or freehand circle on a Board page. */
export interface ClickyElementContext {
  /** Deterministic block handle assigned in the page iframe (data-mb-el="mb-el-N"). */
  targetId: string;
  /** Lowercase HTML/SVG tag name (e.g. "figure", "table", "p", "div", "svg"). */
  tag: string;
  /** Native id or data-mb-step attribute if present. */
  domId?: string | null;
  /** Nearest preceding heading text (section context). */
  sectionHeading?: string | null;
  /** Visible text excerpt (<= 700 chars). */
  text: string;
  /** Highlighted text or figure part label, if any. */
  selectedText?: string | null;
  /** Sanitized outerHTML snippet (scripts stripped, <= 4000 chars) for grounding and patching. */
  htmlSnippet: string;
  /** Interactive figure state (data-mb-state) if present. */
  state?: string | null;
  /** FigureAnchor (#483/#538) when a figure or part of a figure is targeted. */
  figure?: FigureAnchor | null;
  /** How Owner targeted the element. */
  via: "click" | "selection" | "circle";
  /** Active page id if known. */
  pageId?: string | null;
  /** Active page version if known. */
  pageVersion?: number | null;
  /** Capture timestamp (ms). */
  capturedAt: number;
}

export type ClickyExplorableMode = "explorable" | "motion_diagram" | "white_note";

export interface ClickyExplorableRequest {
  goal: string;
  title?: string;
  mode?: ClickyExplorableMode;
  route?: string;
  pageId?: string;
  pageTitle?: string;
  firstFact?: string;
  theme?: "light" | "dark";
  element?: ClickyElementContext | null;
}

export interface ClickyExplorableResponse {
  ok: true;
  title: string;
  subtitle?: string;
  mode: ClickyExplorableMode;
  html: string;
  caption?: string;
  summary?: string;
  provider: string;
  model: string;
  timingMs: number;
}

export type WhiteNoteDrawItem =
  | {
      kind: "box";
      x: number;
      y: number;
      w: number;
      h: number;
      label: string;
      detail?: string;
      color?: "blue" | "teal" | "amber" | "coral" | "violet" | "ink";
    }
  | {
      kind: "arrow";
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      label?: string;
      color?: "blue" | "teal" | "amber" | "coral" | "violet" | "ink";
      curved?: boolean;
    }
  | {
      kind: "circle";
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      label?: string;
      color?: "blue" | "teal" | "amber" | "coral" | "violet" | "ink";
    }
  | {
      kind: "highlight";
      x: number;
      y: number;
      w: number;
      text: string;
      color?: "amber" | "blue" | "teal" | "coral";
    }
  | {
      kind: "text";
      x: number;
      y: number;
      text: string;
      size?: "lg" | "md" | "sm";
      color?: "blue" | "teal" | "amber" | "coral" | "violet" | "ink";
    }
  | {
      kind: "polyline";
      points: Array<[number, number]>;
      label?: string;
      color?: "blue" | "teal" | "amber" | "coral" | "violet" | "ink";
    };

export interface ClickyWhiteNoteSpec {
  title: string;
  subtitle?: string;
  items: WhiteNoteDrawItem[];
  caption?: string;
}

export type ClickyPatchMode = "replace_element" | "replace_figure" | "insert_after";

export type BlockPatchMode = ClickyPatchMode | "replace" | "insert_before" | "remove";

export const PAGE_PATCH_SSE_EVENT = "page_patch";

export interface PagePatchBroadcast {
  kind: "page" | "document";
  id: string;
  version: number | null;
  revision: string | null;
  domId: string | null;
  selector: string | null;
  heading: string | null;
  originalText: string | null;
  mode: BlockPatchMode;
  patchHtml: string;
  matchedBy: string;
  summary: string;
  at: string;
}

export interface ClickyPatchPreviewRequest {
  pageId: string;
  pageVersion?: number;
  route?: string;
  targetId?: string;
  domId?: string | null;
  quote?: string;
  originalHtml?: string;
  originalText?: string;
  sectionHeading?: string | null;
  goal: string;
  mode?: ClickyPatchMode;
  theme?: "light" | "dark";
  /** Prefer low-latency fast model (Flash / Haiku / mini) for 1–3s circled micro-edits. */
  fastPath?: boolean;
}

export interface ClickyPatchPreviewResponse {
  ok: true;
  summary: string;
  changeTitle: string;
  patchHtml: string;
  mode: ClickyPatchMode;
  provider: string;
  model: string;
  timingMs: number;
}

export interface ClickyPatchCommitRequest {
  pageId: string;
  baseVersion: number;
  targetId?: string;
  domId?: string | null;
  originalHtml: string;
  originalText?: string;
  patchHtml: string;
  mode: ClickyPatchMode;
  summary: string;
  noteId?: string;
}

export interface ClickyPatchCommitResponse {
  ok: true;
  id: string;
  version: number;
  changed: boolean;
  url: string;
  summary: string;
}

export interface LeClickyAskSource {
  id: string;
  kind: string;
  title: string;
  url: string | null;
  seenByOwner: boolean;
}

export type LeClickyAskActionKind = "answer" | "rewrite" | "add_reference" | "delegate_comment";

export interface LeClickyAskAppliedRewrite {
  traceId: string;
  artifactId: string;
  blockId: string;
  field: "markdown" | "caption";
  revision: string;
  beforeText: string;
  afterText: string;
  feedback: string;
  summary: string;
  addedReference?: { title: string; url: string } | null;
}

export interface LeClickyAskSuggestedInsert {
  artifactId: string;
  expectedRevision: string;
  blockId: string;
  field: "markdown" | "caption";
  afterText: string;
  summary: string;
}

export interface LeClickyAskDelegateComment {
  text: string;
  reason: string;
}

export function matchesVoiceQuote(haystack: string, explicitQuote?: string): boolean {
  const fold = (s: string) =>
    s
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  const quoteFolded = explicitQuote ? fold(explicitQuote) : "";
  if (quoteFolded.length === 0) return true;
  const hay = fold(haystack);
  if (quoteFolded.length < 6) {
    const escaped = quoteFolded.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const boundaryRe = new RegExp(`(^|[^a-z0-9_+#])${escaped}(?=$|[^a-z0-9_+#])`);
    return boundaryRe.test(hay);
  }
  if (hay.includes(quoteFolded)) return true;
  const words = new Set(quoteFolded.split(" ").filter((w) => w.length >= 4));
  if (words.size < 2) return false;
  const hayWords = new Set(hay.split(" "));
  let hits = 0;
  for (const w of words) if (hayWords.has(w)) hits += 1;
  return hits / words.size >= 0.6;
}

export interface LeClickyAskRequest {
  question: string;
  passage?: string;
  pageId?: string;
  store?: NoteStore;
  blockId?: string;
  /** Expected revision of the displayed native document — rejects stale/historical writes. */
  expectedRevision?: string;
  pageTitle?: string;
  noteId?: string;
  element?: ClickyElementContext | null;
  history?: Array<{ role: "user" | "assistant"; text: string }>;
  /** When true (default when noteId is supplied), persists the reply as a PageNote and clears blocked delivery. */
  persistReply?: boolean;
}

export interface LeClickyAskResponse {
  ok: true;
  answer: string;
  action?: LeClickyAskActionKind;
  appliedRewrite?: LeClickyAskAppliedRewrite | null;
  suggestedInsert?: LeClickyAskSuggestedInsert | null;
  delegateComment?: LeClickyAskDelegateComment | null;
  conflict?: "DOCUMENT_STALE" | "BLOCK_NOT_FOUND" | null;
  draw: LeClickyDrawHint | null;
  whiteboard: LeClickyWhiteboardHint | null;
  sources: LeClickyAskSource[];
  provider: string;
  model: string;
  timingMs: number;
  savedReply: PageNote | null;
}

export interface LeClickyAskStreamRequest extends LeClickyAskRequest {
  /** Active browser route (e.g. /bibliotheque/doc-1 or /work-board) for full-site grounding. */
  route?: string;
  /** Enable full site action tool execution inside streaming text chat (default true). */
  allowActions?: boolean;
  /** Use slim fast-path context retrieval to minimize TTFT (default true). */
  fastContext?: boolean;
}

export type ClickyVoiceModel = "gpt-realtime-2.1" | "gpt-realtime-2.1-mini";

export interface LeClickyStreamAction {
  id: string;
  tool: string;
  status: "pending" | "running" | "done" | "error" | "client";
  label: string;
  kind?: "server" | "client";
  args?: Record<string, unknown>;
  result?: Record<string, unknown>;
  summary?: string;
  route?: string;
  url?: string;
  durationMs?: number;
  error?: string;
}

export interface LeClickyToolTrace {
  callId: string;
  tool: string;
  args: Record<string, unknown>;
  kind: "server" | "client";
  ok: boolean;
  summary: string;
  route?: string;
  durationMs: number;
  error?: string;
}

export type LeClickyStreamEvent =
  | {
      type: "status";
      stage?: "context" | "thinking" | "acting";
      phase?: string;
      label: string;
      route?: string;
      model?: string;
    }
  | {
      type: "tool_start";
      callId: string;
      tool: string;
      args?: Record<string, unknown>;
      kind?: "server" | "client";
      label?: string;
    }
  | {
      type: "tool_result";
      callId: string;
      tool: string;
      ok: boolean;
      summary?: string;
      route?: string;
      url?: string;
      data?: unknown;
      durationMs?: number;
      error?: string;
    }
  | { type: "action"; action: LeClickyStreamAction }
  | { type: "delta"; text: string }
  | {
      type: "done";
      response: LeClickyAskResponse;
      actions: LeClickyStreamAction[];
      text?: string;
      model?: string;
      provider?: string;
      ttftMs?: number | null;
      totalMs?: number;
      turns?: number;
      toolCalls?: LeClickyToolTrace[];
    }
  | { type: "error"; error: string; message?: string; code?: string };

export interface ClickyChartSeries {
  name: string;
  values: number[];
  color?: string;
}

export interface ClickyChartSpec {
  kind: "bar" | "line" | "compare" | "metric";
  title: string;
  subtitle?: string;
  labels: string[];
  series: ClickyChartSeries[];
  unit?: string;
  caption?: string;
}

export type LeClickyToolName =
  // Canonical 16 tools (12 server + 4 UI)
  | "read_page"
  | "search_knowledge"
  | "work_today"
  | "inbox_list"
  | "list_agents"
  | "read_agent"
  | "create_work_item"
  | "update_work_item"
  | "create_page"
  | "message_agent"
  | "save_page_note"
  | "edit_artifact"
  | "open_route_or_page"
  | "click_ui"
  | "highlight_text"
  | "living_paper"
  // Legacy backward-compatible aliases
  | "board_overview"
  | "board_recall"
  | "read_current_page"
  | "open_page"
  | "navigate"
  | "create_ticket"
  | "add_task"
  | "talk_to_agent"
  | "list_threads"
  | "read_thread"
  | "ask_thread"
  | "edit_or_visualize_artifact"
  | "rewrite_block_inline"
  | "preview_patch_element"
  | "click_element"
  | "click_and_explain"
  | "interact_with_page"
  | "do_steps"
  | "highlight_text_on_page"
  | "clear_marks";

export interface LeClickyToolRequest {
  name: LeClickyToolName;
  args?: Record<string, unknown>;
}

/* ── Clicky Living Paper (interactive graph-paper notebook + Polaroids + live curves/tables) ── */

export interface LivingPaperPolaroid {
  id?: string;
  /** Short search phrase for Wikimedia Commons photo lookup (e.g. "quadcopter drone sky"). */
  query: string;
  /** Optional index into the open page’s own real images (0 or 1) for instant zero-latency Polaroids. */
  pageImageIndex?: number;
  /** Resolved same-origin proxy URL populated by server or client search. */
  imageUrl?: string;
  /** Optional photo attribution credit. */
  credit?: string;
  title: string;
  subtitle?: string;
  /** Slight Polaroid rotation in degrees (e.g. -2.2 or 1.8). */
  tilt?: number;
  status?: "ok" | "bad" | "neutral";
  /** When set to "bbox_iou", renders an interactive ground-truth + draggable predicted box over the photo. */
  interactive?: "bbox_iou";
  /** Ground-truth bounding box in [xPct, yPct, wPct, hPct] (0..100). */
  gtBox?: [number, number, number, number];
  /** Initial predicted bounding box in [xPct, yPct, wPct, hPct] (0..100). */
  predBox?: [number, number, number, number];
  /** Object class label shown on the box (e.g. "drone"). */
  className?: string;
}

export interface LivingPaperDetection {
  label: string;
  score: number;
  correct: boolean;
}

export interface LivingPaperPRCurve {
  xLabel?: string;
  yLabel?: string;
  areaLabel?: string;
  /** Ranked detections (confidence 0..1 + whether prediction is correct). User can toggle or slide threshold live. */
  detections: LivingPaperDetection[];
  /** Total real ground-truth objects in the scene (defaults to count of correct detections). */
  totalPositives?: number;
  /** Initial confidence threshold (0..1, defaults to 0). */
  threshold?: number;
}

export interface LivingPaperCurve {
  xLabel: string;
  yLabel: string;
  areaLabel?: string;
  /** Normalized [x (0..1), y (0..1)] points drawn with hand-drawn strokes. */
  points: Array<[number, number]>;
  stepped?: boolean;
  slider?: {
    label: string;
    min: number;
    max: number;
    step?: number;
    value: number;
    unit?: string;
    /** "cutoff" trims curve at slider X; "scale" scales Y response smoothly. */
    mode?: "cutoff" | "scale";
  };
}

export interface LivingPaperTableRow {
  label: string;
  cells: Array<string | { mark: "ok" | "bad" }>;
  metric?: string;
  highlight?: boolean;
}

export interface LivingPaperTable {
  headers: string[];
  rows: LivingPaperTableRow[];
  /** Allows Owner to click cells to toggle ok/bad or click rows to swap order and see AP recompute live. */
  interactiveAp?: boolean;
  footer?: string;
}

export interface LivingPaperSketchNode {
  id: string;
  label: string;
  sub?: string;
  tone?: "ink" | "blue" | "green" | "amber" | "coral";
}

export interface LivingPaperSketchEdge {
  from: string;
  to: string;
  label?: string;
}

export interface LivingPaperSketch {
  nodes: LivingPaperSketchNode[];
  edges: LivingPaperSketchEdge[];
}

export interface LivingPaperSpec {
  /** Small muted header strip label (e.g. "score de détection"). */
  kicker?: string;
  title: string;
  subtitle?: string;
  polaroids?: LivingPaperPolaroid[];
  prCurve?: LivingPaperPRCurve;
  curve?: LivingPaperCurve;
  table?: LivingPaperTable;
  sketch?: LivingPaperSketch;
  /** Up to 3 crisp equation / takeaway lines rendered below the visual. */
  formulas?: string[];
  /** Optional 5-second tactile micro-challenge inviting Owner to manipulate the figure. */
  challenge?: string;
}

export interface LivingPaperRequest {
  goal: string;
  title?: string;
  kicker?: string;
  route?: string;
  pageId?: string;
  pageTitle?: string;
  pageContext?: string;
  includePhotos?: boolean;
  /** Real images already visible on Owner’s open page (preferred over stock search). */
  pageImages?: Array<{ src: string; alt?: string }>;
  element?: ClickyElementContext | null;
}

export interface LivingPaperResponse {
  ok: true;
  spec: LivingPaperSpec;
  provider: string;
  model: string;
  timingMs: number;
}
