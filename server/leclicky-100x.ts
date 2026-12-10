import { randomUUID } from "node:crypto";
import type { ClickyChartSpec } from "../shared/leclicky";
import { isPrivateEntry } from "../shared/catalogue";
import type { NoteStore } from "../shared/page-notes";
import { isCareerText } from "../shared/private-text";
import type { BoardService } from "./service";

export interface ParsedClickyToolCall {
  tool: string;
  args: Record<string, unknown>;
  label?: string;
}

const CLICKY_FENCE_KINDS = ["clicky-tool", "clicky-action", "clicky-draw"] as const;
type ClickyFenceKind = (typeof CLICKY_FENCE_KINDS)[number];

/**
 * Incremental streaming fence filter for `/api/leclicky/ask/stream`.
 *
 * - Forwards normal prose deltas immediately (<1 ms buffering overhead) while holding back
 *   any potential ` ```clicky-tool ` / ` ```clicky-action ` / ` ```clicky-draw ` fence so raw
 *   JSON never flashes inside the user's chat bubble.
 * - Fires `onToolCall` MID-STREAM the instant a ` ```clicky-tool ` block closes, enabling
 *   visible click-then-explain choreography and tool execution BEFORE/DURING explanation streaming.
 */
export class StreamFenceParser {
  private pending = "";
  private insideFence: { kind: ClickyFenceKind; body: string } | null = null;
  private visibleAcc = "";
  private fullAcc = "";
  readonly toolCalls: ParsedClickyToolCall[] = [];
  readonly rawFences: Record<ClickyFenceKind, string[]> = {
    "clicky-tool": [],
    "clicky-action": [],
    "clicky-draw": [],
  };

  constructor(
    private readonly callbacks: {
      onDelta?: (text: string) => void;
      onToolCall?: (call: ParsedClickyToolCall) => void;
    } = {},
  ) {}

  push(chunk: string): void {
    if (!chunk) return;
    this.fullAcc += chunk;
    this.pending += chunk;
    this.drain(false);
  }

  finish(): { visibleText: string; fullText: string; toolCalls: ParsedClickyToolCall[] } {
    this.drain(true);
    return {
      visibleText: this.visibleAcc.trim(),
      fullText: this.fullAcc,
      toolCalls: this.toolCalls,
    };
  }

  private emitVisible(text: string): void {
    if (!text) return;
    this.visibleAcc += text;
    this.callbacks.onDelta?.(text);
  }

  private handleClosedFence(kind: ClickyFenceKind, body: string): void {
    const trimmed = body.trim();
    this.rawFences[kind].push(trimmed);
    if (kind === "clicky-tool") {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const toolName =
          typeof parsed.tool === "string"
            ? parsed.tool.trim()
            : typeof parsed.name === "string"
              ? parsed.name.trim()
              : "";
        if (toolName) {
          const rawArgs =
            parsed.args && typeof parsed.args === "object" && !Array.isArray(parsed.args)
              ? (parsed.args as Record<string, unknown>)
              : Object.fromEntries(
                  Object.entries(parsed).filter(([k]) => k !== "tool" && k !== "name" && k !== "label"),
                );
          const call: ParsedClickyToolCall = {
            tool: toolName,
            args: rawArgs,
            label: typeof parsed.label === "string" ? parsed.label.trim().slice(0, 120) : undefined,
          };
          this.toolCalls.push(call);
          this.callbacks.onToolCall?.(call);
        }
      } catch {
        // Ignore malformed tool JSON; visible prose remains intact.
      }
    }
  }

  private drain(final: boolean): void {
    while (this.pending.length > 0) {
      if (this.insideFence) {
        const closeMatch = /\r?\n```[ \t]*(?:\r?\n|$)/.exec(this.pending);
        if (closeMatch && closeMatch.index !== undefined) {
          this.insideFence.body += this.pending.slice(0, closeMatch.index);
          const { kind, body } = this.insideFence;
          this.insideFence = null;
          this.pending = this.pending.slice(closeMatch.index + closeMatch[0].length);
          this.handleClosedFence(kind, body);
          continue;
        }
        if (final) {
          const trailingClose = this.pending.indexOf("```");
          if (trailingClose !== -1) {
            this.insideFence.body += this.pending.slice(0, trailingClose);
            const { kind, body } = this.insideFence;
            this.insideFence = null;
            this.pending = this.pending.slice(trailingClose + 3);
            this.handleClosedFence(kind, body);
            continue;
          }
          // Unclosed fence at EOF: drop silently so broken JSON never leaks.
          this.insideFence = null;
          this.pending = "";
          return;
        }
        // Keep last 8 chars in case `\n``` ` spans chunk boundary
        if (this.pending.length > 8) {
          this.insideFence.body += this.pending.slice(0, this.pending.length - 8);
          this.pending = this.pending.slice(this.pending.length - 8);
        }
        return;
      }

      // Not inside a Clicky fence: search for the next ```
      const tickIdx = this.pending.indexOf("```");
      if (tickIdx === -1) {
        if (final) {
          this.emitVisible(this.pending);
          this.pending = "";
          return;
        }
        // Hold back trailing 1-2 backticks that might begin ``` in the next chunk
        const holdBack = this.pending.endsWith("``") ? 2 : this.pending.endsWith("`") ? 1 : 0;
        const safeLen = this.pending.length - holdBack;
        if (safeLen > 0) {
          this.emitVisible(this.pending.slice(0, safeLen));
          this.pending = this.pending.slice(safeLen);
        }
        return;
      }

      // Flush prose strictly before ```
      if (tickIdx > 0) {
        this.emitVisible(this.pending.slice(0, tickIdx));
        this.pending = this.pending.slice(tickIdx);
      }

      // Now pending starts with ``` — wait until we see a newline or confirm it's not a clicky-* fence
      const nlIdx = this.pending.indexOf("\n");
      if (nlIdx === -1) {
        const headerCandidate = this.pending.slice(3).trim().toLowerCase();
        const couldBeClicky = CLICKY_FENCE_KINDS.some(
          (k) => k.startsWith(headerCandidate) || headerCandidate.startsWith(k),
        );
        if (!final && couldBeClicky && this.pending.length < 28) {
          return;
        }
        // Not a clicky fence (e.g. ```ts or EOF) — flush the ``` and continue
        this.emitVisible(this.pending.slice(0, 3));
        this.pending = this.pending.slice(3);
        continue;
      }

      const lang = this.pending.slice(3, nlIdx).trim().toLowerCase();
      if (lang === "clicky-tool" || lang === "clicky-action" || lang === "clicky-draw") {
        this.insideFence = { kind: lang, body: "" };
        this.pending = this.pending.slice(nlIdx + 1);
        continue;
      }

      // Ordinary markdown code fence (e.g. ```python): emit header normally
      this.emitVisible(this.pending.slice(0, nlIdx + 1));
      this.pending = this.pending.slice(nlIdx + 1);
    }
  }
}

/**
 * Slim fast-path heuristic: skips HippoRAG-2 knowledge recall for pure imperative UI/action
 * commands (clicking, opening a route, creating a quick task) that don't ask a knowledge question.
 */
export function shouldSkipKnowledgeRecall(question: string): boolean {
  const q = question.trim().toLowerCase();
  if (q.length > 140) return false;
  if (/\?|pourquoi|comment|explique|explain|résume|resume|summarize|c'est quoi|what is|différence|compare/i.test(q)) {
    return false;
  }
  return /^(?:clique|click|ouvre|open|va sur|go to|navigue|navigate|scrolle|scroll|descends|remonte|crée un ticket|cree un ticket|create (?:a )?ticket|ajoute une tâche|ajoute une tache|add (?:a )?task)\b/i.test(q);
}

/**
 * Converts Markdown prose (possibly with `##` / `###` headings and paragraphs) into valid
 * `master-board.document/1` blocks accepted by `validateNativeDocument` (no `#` headings,
 * raw HTML, or `![img](...)` inside prose `text` blocks).
 */
export function markdownToNativeBlocks(
  rawMarkdown: string,
  sections?: Array<{ heading?: string; level?: 2 | 3; markdown: string }>,
): Array<{ type: "heading"; id: string; level: 2 | 3; text: string } | { type: "text"; id: string; markdown: string }> {
  const blocks: Array<
    { type: "heading"; id: string; level: 2 | 3; text: string } | { type: "text"; id: string; markdown: string }
  > = [];
  const usedIds = new Set<string>();

  const makeId = (prefix: string, seed?: string): string => {
    const base = (seed ?? prefix)
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || prefix;
    let candidate = /^[a-z0-9]/.test(base) ? base : `${prefix}-${base}`;
    let n = 2;
    while (usedIds.has(candidate)) {
      candidate = `${base.slice(0, 56)}-${n++}`;
    }
    usedIds.add(candidate);
    return candidate;
  };

  const sanitizeProseLines = (text: string): string => {
    const out: string[] = [];
    let fence: string | null = null;
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s{0,3}(`{3,}|~{3,})/);
      if (m) {
        if (!fence) fence = m[1]!;
        else if (m[1]![0] === fence[0] && m[1]!.length >= fence.length) fence = null;
        out.push(line);
        continue;
      }
      if (fence) {
        out.push(line);
        continue;
      }
      // Strip forbidden raw HTML tags and markdown images outside code fences
      const cleaned = line
        .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
        .replace(/<\/?(?:script|style|iframe|html|body|h[1-6]|img)\b[^>]*>/gi, "");
      out.push(cleaned);
    }
    return out.join("\n").trim();
  };

  const pushProse = (text: string) => {
    const clean = sanitizeProseLines(text);
    if (!clean) return;
    blocks.push({ type: "text", id: makeId("text", `block-${blocks.length + 1}`), markdown: clean });
  };

  if (Array.isArray(sections) && sections.length > 0) {
    for (const sec of sections) {
      if (sec.heading?.trim()) {
        const headingText = sec.heading.trim().slice(0, 480);
        blocks.push({
          type: "heading",
          id: makeId("sec", headingText),
          level: sec.level === 3 ? 3 : 2,
          text: headingText,
        });
      }
      if (sec.markdown?.trim()) {
        pushProse(sec.markdown);
      }
    }
  } else {
    const lines = rawMarkdown.split(/\r?\n/);
    let buf: string[] = [];
    let fence: string | null = null;
    const flushBuf = () => {
      if (buf.length > 0) {
        pushProse(buf.join("\n"));
        buf = [];
      }
    };
    for (const line of lines) {
      const fm = line.match(/^\s{0,3}(`{3,}|~{3,})/);
      if (fm) {
        if (!fence) fence = fm[1]!;
        else if (fm[1]![0] === fence[0] && fm[1]!.length >= fence.length) fence = null;
        buf.push(line);
        continue;
      }
      if (!fence) {
        const hm = line.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
        if (hm) {
          flushBuf();
          const level: 2 | 3 = hm[1]!.length >= 3 ? 3 : 2;
          const text = hm[2]!.trim().slice(0, 480);
          if (text) {
            blocks.push({ type: "heading", id: makeId("sec", text), level, text });
          }
          continue;
        }
      }
      buf.push(line);
    }
    flushBuf();
  }

  if (blocks.length === 0) {
    blocks.push({ type: "text", id: "intro", markdown: rawMarkdown.trim() || "Nouvelle page." });
  }
  return blocks;
}

function escHtml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Strips remote `<script>`, `<iframe>`, `<link>`, and `<img>` tags (both paired and self-closing)
 * that reference external `http://`, `https://`, or protocol-relative `//` URLs.
 */
export function stripRemoteHtmlTags(html: string): string {
  return html
    .replace(/<(script|iframe)\b[^>]*\s(?:src|href)\s*=\s*["']?(?:https?:)?\/\/[^>]*(?:\/>|>[\s\S]*?<\/\1>)/gi, "")
    .replace(/<(link|img)\b[^>]*\s(?:src|href)\s*=\s*["']?(?:https?:)?\/\/[^>]*\/?>/gi, "")
    .trim();
}

const CHART_PALETTE = ["#2563eb", "#10b981", "#f59e0b", "#e11d48", "#8b5cf6", "#06b6d4"];

/**
 * Generates a fast (<1ms), self-contained, zero-CDN, theme-aware interactive chart/visualization
 * HTML fragment (usable both in HTML page patches and native document `interactive` blocks).
 */
export function buildInteractiveChartHtml(spec: ClickyChartSpec, scopeId = `mbviz-${randomUUID().slice(0, 8)}`): string {
  const safeId = scopeId.replace(/[^a-zA-Z0-9_-]/g, "");
  const kind = spec.kind || "bar";
  const labels = (spec.labels ?? []).slice(0, 24).map((l) => String(l).slice(0, 48));
  const series = (spec.series ?? [])
    .slice(0, 6)
    .map((s, idx) => ({
      name: String(s.name || `Série ${idx + 1}`).slice(0, 48),
      values: (s.values ?? []).slice(0, labels.length || 24).map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0)),
      color: typeof s.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(s.color) ? s.color : CHART_PALETTE[idx % CHART_PALETTE.length]!,
    }));
  const unit = (spec.unit ?? "").slice(0, 16);
  const dataJson = JSON.stringify({ kind, labels, series, unit }).replace(/</g, "\\u003c");

  return [
    `<section id="${safeId}" data-mb-step="${safeId}" data-mb-clicky-unit="1" data-mb-state="${escHtml(kind)}">`,
    `<style>`,
    `#${safeId}{font-family:system-ui,-apple-system,sans-serif;color:var(--ink,inherit);background:var(--surface,color-mix(in srgb,currentColor 4%,transparent));border:1px solid var(--border,color-mix(in srgb,currentColor 16%,transparent));border-radius:14px;padding:16px 18px;margin:14px 0;box-sizing:border-box}`,
    `#${safeId} .cv-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:12px}`,
    `#${safeId} .cv-title{margin:0;font-size:16px;font-weight:650;letter-spacing:-0.01em}`,
    `#${safeId} .cv-sub{margin:2px 0 0;font-size:13px;opacity:.75}`,
    `#${safeId} .cv-controls{display:flex;flex-wrap:wrap;gap:6px;align-items:center}`,
    `#${safeId} .cv-chip{appearance:none;border:1px solid color-mix(in srgb,currentColor 20%,transparent);background:transparent;color:inherit;border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:opacity .15s,background .15s}`,
    `#${safeId} .cv-chip[aria-pressed="false"]{opacity:.42}`,
    `#${safeId} .cv-dot{width:8px;height:8px;border-radius:50%;display:inline-block}`,
    `#${safeId} .cv-stage{position:relative;width:100%;overflow-x:auto}`,
    `#${safeId} svg{display:block;width:100%;height:auto;max-height:300px}`,
    `#${safeId} .cv-tip{margin-top:8px;min-height:20px;font-size:13px;opacity:.88;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}`,
    `#${safeId} .cv-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px}`,
    `#${safeId} .cv-kpi{padding:12px;border-radius:10px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);background:color-mix(in srgb,currentColor 3%,transparent)}`,
    `#${safeId} .cv-kpi-label{font-size:12px;opacity:.72}`,
    `#${safeId} .cv-kpi-val{font-size:22px;font-weight:700;margin-top:4px}`,
    `#${safeId} .cv-cap{margin:8px 0 0;font-size:12px;opacity:.72}`,
    `</style>`,
    `<div class="cv-head"><div><h3 class="cv-title">${escHtml(spec.title)}</h3>${spec.subtitle ? `<p class="cv-sub">${escHtml(spec.subtitle)}</p>` : ""}</div><div class="cv-controls" data-cv-controls></div></div>`,
    `<div class="cv-stage" data-cv-stage></div>`,
    `<div class="cv-tip" data-cv-tip>Survolez ou cliquez une valeur pour inspecter les chiffres exacts.</div>`,
    spec.caption ? `<p class="cv-cap">${escHtml(spec.caption)}</p>` : "",
    `<script>(function(){`,
    `var root=document.getElementById(${JSON.stringify(safeId)});if(!root)return;`,
    `var data=${dataJson};`,
    `var stage=root.querySelector("[data-cv-stage]");var ctrl=root.querySelector("[data-cv-controls]");var tip=root.querySelector("[data-cv-tip]");`,
    `var active=data.series.map(function(){return true;});var mode=data.kind==="compare"?"bar":data.kind;`,
    `function fmt(v){var n=Math.round(v*100)/100;return String(n)+(data.unit?" "+data.unit:"");}`,
    `function esc(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");}`,
    `function renderControls(){ctrl.innerHTML="";data.series.forEach(function(s,i){var b=document.createElement("button");b.type="button";b.className="cv-chip";b.setAttribute("aria-pressed",String(active[i]));var dot=document.createElement("span");dot.className="cv-dot";dot.style.background=s.color;b.appendChild(dot);b.appendChild(document.createTextNode(s.name));b.onclick=function(){var count=active.filter(Boolean).length;if(active[i]&&count<=1)return;active[i]=!active[i];renderControls();render();};ctrl.appendChild(b);});if(data.kind!=="metric"){var t=document.createElement("button");t.type="button";t.className="cv-chip";t.textContent=mode==="bar"?"Courbe":"Barres";t.onclick=function(){mode=mode==="bar"?"line":"bar";root.setAttribute("data-mb-state",mode);renderControls();render();};ctrl.appendChild(t);}}`,
    `function render(){var vis=data.series.map(function(s,i){return active[i]?s:null;}).filter(Boolean);if(!vis.length||!data.labels.length){stage.textContent="Aucune donnée.";return;}`,
    `if(mode==="metric"){var html='<div class="cv-metrics">';data.labels.forEach(function(l,i){var v=vis[0].values[i]||0;html+='<div class="cv-kpi"><div class="cv-kpi-label">'+esc(l)+'</div><div class="cv-kpi-val" style="color:'+esc(vis[0].color)+'">'+esc(fmt(v))+'</div></div>';});html+='</div>';stage.innerHTML=html;return;}`,
    `var W=640,H=240,pL=44,pR=18,pT=18,pB=38,cW=W-pL-pR,cH=H-pT-pB;`,
    `var maxV=1;vis.forEach(function(s){s.values.forEach(function(v){if(v>maxV)maxV=v;});});maxV=maxV*1.12;`,
    `var parts=['<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Graphique interactif">'];`,
    `for(var g=0;g<=4;g++){var gy=pT+cH*(g/4);var gv=maxV*(1-g/4);parts.push('<line x1="'+pL+'" y1="'+gy.toFixed(1)+'" x2="'+(W-pR)+'" y2="'+gy.toFixed(1)+'" stroke="currentColor" stroke-opacity="0.12" />');parts.push('<text x="'+(pL-6)+'" y="'+(gy+4).toFixed(1)+'" text-anchor="end" font-size="10" fill="currentColor" opacity="0.65">'+Math.round(gv*10)/10+'</text>');}`,
    `var n=data.labels.length,step=cW/Math.max(1,n);`,
    `if(mode==="bar"){var bw=Math.max(8,Math.min(34,(step*0.72)/vis.length));data.labels.forEach(function(lbl,li){var cx=pL+li*step+step/2;parts.push('<text x="'+cx.toFixed(1)+'" y="'+(H-12)+'" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.78">'+esc(lbl)+'</text>');vis.forEach(function(s,si){var val=s.values[li]||0;var h=Math.max(2,(val/maxV)*cH);var x=cx-(vis.length*bw)/2+si*bw;var y=pT+cH-h;parts.push('<rect data-lbl="'+esc(lbl)+'" data-ser="'+esc(s.name)+'" data-val="'+val+'" x="'+x.toFixed(1)+'" y="'+y.toFixed(1)+'" width="'+(bw-2).toFixed(1)+'" height="'+h.toFixed(1)+'" rx="4" fill="'+esc(s.color)+'" style="cursor:pointer;transition:opacity .15s" />');});});}else{data.labels.forEach(function(lbl,li){var cx=pL+(n===1?cW/2:(li/(n-1))*cW);parts.push('<text x="'+cx.toFixed(1)+'" y="'+(H-12)+'" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.78">'+esc(lbl)+'</text>');});vis.forEach(function(s){var pts=[];s.values.forEach(function(val,li){var cx=pL+(n===1?cW/2:(li/(n-1))*cW);var cy=pT+cH-(val/maxV)*cH;pts.push(cx.toFixed(1)+','+cy.toFixed(1));});parts.push('<polyline fill="none" stroke="'+esc(s.color)+'" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" points="'+pts.join(" ")+'" />');s.values.forEach(function(val,li){var cx=pL+(n===1?cW/2:(li/(n-1))*cW);var cy=pT+cH-(val/maxV)*cH;parts.push('<circle data-lbl="'+esc(data.labels[li])+'" data-ser="'+esc(s.name)+'" data-val="'+val+'" cx="'+cx.toFixed(1)+'" cy="'+cy.toFixed(1)+'" r="5" fill="'+esc(s.color)+'" style="cursor:pointer" />');});});}`,
    `parts.push('</svg>');stage.innerHTML=parts.join("");`,
    `stage.querySelectorAll("[data-val]").forEach(function(el){var show=function(){tip.textContent=el.getAttribute("data-lbl")+" · "+el.getAttribute("data-ser")+" : "+fmt(Number(el.getAttribute("data-val")));};el.addEventListener("mouseenter",show);el.addEventListener("click",show);});}`,
    `renderControls();render();`,
    `})();</script>`,
    `</section>`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Wraps an HTML visualization fragment into a self-contained standalone HTML document suitable
 * for a native document `interactive` block entry, stripping any remote script/link/img/iframe URLs.
 */
export function wrapStandaloneInteractiveHtml(fragmentHtml: string, title: string): string {
  const sanitized = stripRemoteHtmlTags(fragmentHtml);
  if (/^<!doctype\s+html/i.test(sanitized) || /<html\b/i.test(sanitized)) {
    return sanitized;
  }
  return [
    "<!doctype html>",
    '<html lang="fr">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escHtml(title)}</title>`,
    "<style>:root{--bg:#ffffff;--surface:#f8fafc;--ink:#0f172a;--muted:#475569;--border:rgba(15,23,42,.14);--accent:#2563eb}@media(prefers-color-scheme:dark){:root{--bg:#0f172a;--surface:#1e293b;--ink:#f1f5f9;--muted:#94a3b8;--border:rgba(241,245,249,.16);--accent:#60a5fa}}html,body{margin:0;padding:4px 6px;background:transparent;color:var(--ink);font-family:system-ui,-apple-system,sans-serif}</style>",
    "</head>",
    "<body>",
    sanitized,
    "</body>",
    "</html>",
  ].join("\n");
}

export interface AgentPrivacyCheckInput {
  target: string;
  message: string;
  sourcePageId?: string | null;
  sourceStore?: NoteStore | null;
}

export interface AgentPrivacyVerdict {
  allowed: boolean;
  code?: "PRIVACY_BLOCKED";
  reason?: string;
}

const PRIVATE_AUTHORIZED_TARGETS = new Set(["coach", "role:coach"]);

/**
 * Strict privacy guard for dispatching prompts to agents/rooms/T3 threads:
 * NEVER send private/career pages or career-worded content to non-private agents
 * (T3 Code threads, multi-agent Rooms, Tutor, Skills editor).
 */
export async function checkAgentDispatchPrivacy(
  service: BoardService,
  input: AgentPrivacyCheckInput,
): Promise<AgentPrivacyVerdict> {
  const targetLower = input.target.trim().toLowerCase();
  // Coach is Owner's personal private coach role; all T3 threads, Rooms, Tutor, and Skills Editor are non-private.
  if (PRIVATE_AUTHORIZED_TARGETS.has(targetLower)) {
    return { allowed: true };
  }

  // 1. Check message text itself for configured private/career words or patterns.
  if (isCareerText(input.message)) {
    return {
      allowed: false,
      code: "PRIVACY_BLOCKED",
      reason: "Refusé : ce message contient du contenu privé/carrière qui ne peut pas être envoyé à un agent non privé.",
    };
  }

  // 2. Check the active source page/artifact (if any) for private space, career project, private local project, or private title.
  const pageId = input.sourcePageId?.trim();
  if (pageId) {
    let pageIsPrivate = false;

    if (isCareerText(pageId)) {
      pageIsPrivate = true;
    }

    if (!pageIsPrivate && service.pages) {
      try {
        const page = service.pages.get(pageId) as {
          title?: string;
          project?: string | null;
          summary?: string | null;
          private?: boolean;
        };
        if (
          page.private === true ||
          page.project === "career" ||
          isCareerText(page.title) ||
          isCareerText(page.summary)
        ) {
          pageIsPrivate = true;
        }
      } catch {
        // Not an HTML page; check artifacts/catalogue below.
      }
    }

    if (!pageIsPrivate && service.artifacts) {
      try {
        const detail = service.artifacts.detail(pageId) as {
          artifact?: { title?: string; project?: string | null; summary?: string | null; private?: boolean };
        };
        const art = detail?.artifact;
        if (
          art &&
          (art.private === true ||
            art.project === "career" ||
            isCareerText(art.title) ||
            isCareerText(art.summary))
        ) {
          pageIsPrivate = true;
        }
      } catch {
        // Not a native artifact; check catalogue below.
      }
    }

    if (!pageIsPrivate && service.catalogue) {
      try {
        const cat = await service.catalogue.read(undefined, { warm: false });
        const entry = cat.entries.find((e) => e.id === pageId);
        if (entry && (isPrivateEntry(entry) || entry.project === "career" || isCareerText(entry.title))) {
          pageIsPrivate = true;
        }
      } catch {
        // Catalogue optional in minimal test harnesses.
      }
    }

    if (pageIsPrivate) {
      return {
        allowed: false,
        code: "PRIVACY_BLOCKED",
        reason: `Refusé : la page active (« ${pageId} ») est privée/carrière et ne peut pas être envoyée à un agent non privé.`,
      };
    }
  }

  return { allowed: true };
}
