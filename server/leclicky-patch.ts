// Pure HTML element locator & surgical patcher for Clicky live page upgrades.
// Preserves the rest of the page byte-for-byte so PageStore publishes clean v+1 versions
// compatible with #450 ReadSince and #491 NoteChange.

import type { BlockPatchMode } from "../shared/leclicky";

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

function stripRuntimeAttrs(html: string): string {
  return html
    .replace(/\sdata-mb-el="[^"]*"/gi, "")
    .replace(/\sdata-mb-clicky-[a-z-]+(?:="[^"]*")?/gi, "");
}

function normText(s: string): string {
  return s
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Given the index of an opening tag "<tag ...>" in html, returns the exclusive end index
 * of its matching closing "</tag>" (handling arbitrarily nested tags of the same name).
 */
function findBalancedElementEnd(html: string, openStart: number, tagName: string): number {
  const lowerTag = tagName.toLowerCase();
  const openTagEnd = html.indexOf(">", openStart);
  if (openTagEnd === -1) return -1;
  if (VOID_TAGS.has(lowerTag) || html[openTagEnd - 1] === "/") {
    return openTagEnd + 1;
  }
  const tagRe = new RegExp(`<(/?)${lowerTag}(?=[\\s>/])[^>]*>`, "gi");
  tagRe.lastIndex = openTagEnd + 1;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    const full = match[0];
    const isClose = match[1] === "/";
    const isSelfClose = !isClose && full.endsWith("/>");
    if (isClose) {
      depth -= 1;
      if (depth === 0) return tagRe.lastIndex;
    } else if (!isSelfClose) {
      depth += 1;
    }
  }
  return -1;
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
}

function findSpanByDomId(html: string, domId: string): { start: number; end: number } | null {
  const escaped = escapeRe(domId);
  const re = new RegExp(`<([a-z][a-z0-9-]*)\\b[^>]*\\b(?:id|data-mb-step|data-mb-block)=["']${escaped}["'][^>]*>`, "i");
  const m = re.exec(html);
  if (!m || m.index === undefined) return null;
  const end = findBalancedElementEnd(html, m.index, m[1]!);
  if (end === -1) return null;
  return { start: m.index, end };
}

function findSpanBySelector(html: string, rawSelector: string): { start: number; end: number } | null {
  const sel = rawSelector.trim();
  if (!sel) return null;
  const idMatch = /^(?:([a-z][a-z0-9-]*))?#([a-zA-Z_][a-zA-Z0-9:._-]*)$/i.exec(sel);
  if (idMatch) {
    const tagPart = idMatch[1] ? escapeRe(idMatch[1]) : "[a-z][a-z0-9-]*";
    const idVal = escapeRe(idMatch[2]!);
    const re = new RegExp(`<(${tagPart})\\b[^>]*\\bid=["']${idVal}["'][^>]*>`, "i");
    const m = re.exec(html);
    if (m && m.index !== undefined) {
      const end = findBalancedElementEnd(html, m.index, m[1]!);
      if (end !== -1) return { start: m.index, end };
    }
    return findSpanByDomId(html, idMatch[2]!);
  }
  const attrMatch = /^(?:([a-z][a-z0-9-]*))?\[([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*["']?([^"'\]]+)["']?\]$/i.exec(sel);
  if (attrMatch) {
    const tagPart = attrMatch[1] ? escapeRe(attrMatch[1]) : "[a-z][a-z0-9-]*";
    const attrName = escapeRe(attrMatch[2]!);
    const attrVal = escapeRe(attrMatch[3]!);
    const re = new RegExp(`<(${tagPart})\\b[^>]*\\b${attrName}=["']${attrVal}["'][^>]*>`, "i");
    const m = re.exec(html);
    if (m && m.index !== undefined) {
      const end = findBalancedElementEnd(html, m.index, m[1]!);
      if (end !== -1) return { start: m.index, end };
    }
  }
  const clsMatch = /^(?:([a-z][a-z0-9-]*))?\.([a-zA-Z_-][a-zA-Z0-9_-]*)$/i.exec(sel);
  if (clsMatch) {
    const tagPart = clsMatch[1] ? escapeRe(clsMatch[1]) : "[a-z][a-z0-9-]*";
    const clsVal = escapeRe(clsMatch[2]!);
    const re = new RegExp(`<(${tagPart})\\b[^>]*\\bclass=["'][^"']*(?:^|\\s)${clsVal}(?:\\s|$)[^"']*["'][^>]*>`, "i");
    const m = re.exec(html);
    if (m && m.index !== undefined) {
      const end = findBalancedElementEnd(html, m.index, m[1]!);
      if (end !== -1) return { start: m.index, end };
    }
  }
  return null;
}

function findSpanByHeading(html: string, heading: string): { start: number; end: number } | null {
  const clean = heading.trim();
  if (!clean) return null;
  const byId = findSpanByDomId(html, clean);
  if (byId) return byId;
  const needle = normText(clean);
  if (!needle) return null;
  const bodyMatch = /<body\b[^>]*>/i.exec(html);
  const bodyStart = bodyMatch ? bodyMatch.index + bodyMatch[0].length : 0;
  const secRe = /<(section|article)\b[^>]*>/gi;
  secRe.lastIndex = bodyStart;
  let sm: RegExpExecArray | null;
  while ((sm = secRe.exec(html)) !== null) {
    const end = findBalancedElementEnd(html, sm.index, sm[1]!);
    if (end === -1) continue;
    const slice = html.slice(sm.index, end);
    const hm = /<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/i.exec(slice);
    if (hm && normText(hm[1]!) === needle) {
      return { start: sm.index, end };
    }
  }
  const hRe = /<(h[1-4])\b[^>]*>([\s\S]*?)<\/\1>/gi;
  hRe.lastIndex = bodyStart;
  let hm: RegExpExecArray | null;
  while ((hm = hRe.exec(html)) !== null) {
    if (normText(hm[2]!) === needle) {
      return { start: hm.index, end: hm.index + hm[0].length };
    }
  }
  return null;
}

function findSpanByExactSnippet(html: string, originalHtml: string): { start: number; end: number } | null {
  const cleaned = stripRuntimeAttrs(originalHtml).trim();
  if (cleaned.length < 12) return null;
  const idx = html.indexOf(cleaned);
  if (idx !== -1) return { start: idx, end: idx + cleaned.length };
  const openTagMatch = /^<([a-z][a-z0-9-]*)\s+[^>]+>/i.exec(cleaned);
  if (!openTagMatch) return null;
  const tag = openTagMatch[1]!;
  const openExact = openTagMatch[0];
  const openIdx = html.indexOf(openExact);
  if (openIdx !== -1) {
    const end = findBalancedElementEnd(html, openIdx, tag);
    if (end !== -1) {
      const candidateNorm = normText(html.slice(openIdx, end));
      const targetNorm = normText(cleaned);
      if (targetNorm.length === 0 || candidateNorm === targetNorm || candidateNorm.includes(targetNorm.slice(0, 80))) {
        return { start: openIdx, end };
      }
    }
  }
  return null;
}

function findSpanByTagAndText(
  html: string,
  preferredTag: string | null,
  originalText: string,
): { start: number; end: number } | null {
  const needle = normText(originalText);
  if (needle.length < 8) return null;
  const needleHead = needle.slice(0, Math.min(needle.length, 120));
  const needleTokens = needle.split(/[^a-z0-9\u00c0-\u024f]+/i).filter((w) => w.length >= 3);

  const bodyStart = (() => {
    const m = /<body\b[^>]*>/i.exec(html);
    return m ? m.index + m[0].length : 0;
  })();

  const allowedTags = new Set([
    "figure", "table", "div", "section", "article", "blockquote",
    "pre", "p", "ul", "ol", "svg", "h1", "h2", "h3", "aside",
  ]);
  const tagRe = /<([a-z][a-z0-9-]*)\b[^>]*>/gi;
  tagRe.lastIndex = bodyStart;

  let best: { start: number; end: number; score: number } | null = null;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[1]!.toLowerCase();
    if (!allowedTags.has(tag)) continue;
    const end = findBalancedElementEnd(html, m.index, tag);
    if (end === -1) continue;
    const slice = html.slice(m.index, end);
    if (slice.length > 45_000) continue;
    const txt = normText(slice);
    if (!txt) continue;

    let score = -1;
    if (txt === needle) {
      score = 10_000;
    } else if (txt.includes(needleHead)) {
      const lenRatio = Math.min(needle.length, txt.length) / Math.max(needle.length, txt.length, 1);
      score = 5_000 + Math.round(lenRatio * 3_000);
    } else if (needleTokens.length >= 3) {
      let hits = 0;
      for (const tok of needleTokens) if (txt.includes(tok)) hits += 1;
      const ratio = hits / needleTokens.length;
      if (ratio >= 0.72 && txt.length <= needle.length * 2.4 + 240) {
        score = Math.round(ratio * 4_000) - Math.round(Math.abs(txt.length - needle.length) * 0.4);
      }
    }
    if (score < 0) continue;
    if (preferredTag && tag === preferredTag.toLowerCase()) score += 600;
    if (!best || score > best.score) {
      best = { start: m.index, end, score };
    }
  }
  return best ? { start: best.start, end: best.end } : null;
}

export interface ApplyElementPatchInput {
  domId?: string | null;
  selector?: string | null;
  heading?: string | null;
  originalHtml?: string;
  originalText?: string;
  patchHtml?: string;
  mode: BlockPatchMode;
}

export interface ApplyElementPatchResult {
  ok: true;
  html: string;
  matchedBy: "domId" | "selector" | "heading" | "exactHtml" | "tagAndText" | "appendMain";
}

export function applyHtmlElementPatch(
  fullHtml: string,
  input: ApplyElementPatchInput,
): ApplyElementPatchResult | { ok: false; error: string } {
  const cleanPatch = (input.patchHtml ?? "").trim();
  if (input.mode !== "remove") {
    if (!cleanPatch) return { ok: false, error: "patchHtml vide" };
    if (!hasBalancedScripts(cleanPatch)) {
      return { ok: false, error: "Fragment HTML invalide : balise <script> non fermée." };
    }
  }

  const preferredTag = input.originalHtml
    ? (/^<([a-z][a-z0-9-]*)/i.exec(input.originalHtml.trim())?.[1] ?? null)
    : null;

  let span: { start: number; end: number } | null = null;
  let matchedBy: ApplyElementPatchResult["matchedBy"] | null = null;

  if (input.domId && input.domId.trim()) {
    span = findSpanByDomId(fullHtml, input.domId.trim());
    if (span) matchedBy = "domId";
  }
  if (!span && input.selector && input.selector.trim()) {
    span = findSpanBySelector(fullHtml, input.selector.trim());
    if (span) matchedBy = "selector";
  }
  if (!span && input.heading && input.heading.trim()) {
    span = findSpanByHeading(fullHtml, input.heading.trim());
    if (span) matchedBy = "heading";
  }
  if (!span && input.originalHtml) {
    span = findSpanByExactSnippet(fullHtml, input.originalHtml);
    if (span) matchedBy = "exactHtml";
  }
  if (!span) {
    const textHint = input.originalText?.trim() || (input.originalHtml ? normText(input.originalHtml) : "");
    if (textHint) {
      span = findSpanByTagAndText(fullHtml, preferredTag, textHint);
      if (span) matchedBy = "tagAndText";
    }
  }

  if (span && matchedBy) {
    let nextHtml: string;
    if (input.mode === "insert_after") {
      nextHtml = fullHtml.slice(0, span.end) + "\n" + cleanPatch + "\n" + fullHtml.slice(span.end);
    } else if (input.mode === "insert_before") {
      nextHtml = fullHtml.slice(0, span.start) + cleanPatch + "\n" + fullHtml.slice(span.start);
    } else if (input.mode === "remove") {
      nextHtml = fullHtml.slice(0, span.start) + fullHtml.slice(span.end);
    } else {
      nextHtml = fullHtml.slice(0, span.start) + cleanPatch + fullHtml.slice(span.end);
    }
    return { ok: true, html: nextHtml, matchedBy };
  }

  if (input.mode === "insert_after" && !input.domId && !input.selector && !input.heading) {
    const anchor = /<\/(?:main|article|body)>/i.exec(fullHtml);
    if (anchor && anchor.index !== undefined) {
      const nextHtml = fullHtml.slice(0, anchor.index) + "\n" + cleanPatch + "\n" + fullHtml.slice(anchor.index);
      return { ok: true, html: nextHtml, matchedBy: "appendMain" };
    }
  }

  return {
    ok: false,
    error: "Impossible de localiser exactement le bloc cible dans la version source de la page.",
  };
}

/** Verifies that every opening <script> tag has a matching </script> closing tag (catches truncated output). */
export function hasBalancedScripts(html: string): boolean {
  const opens = (html.match(/<script\b[^>]*>/gi) ?? []).length;
  const closes = (html.match(/<\/script\s*>/gi) ?? []).length;
  return opens === closes;
}

/** Extracts clean HTML fragment from a model response (handles optional ```html fences, backticks inside JS, and unclosed fences). */
export function extractHtmlFragment(raw: string): string {
  let body = raw.trim();
  // Match from first ```html / ```svg fence to the LAST closing ``` on its own line (greedy so JS backticks inside <script> never truncate).
  const fenced = body.match(/```(?:html|svg|xml)?[^\n]*\r?\n([\s\S]*)\r?\n```\s*$/i);
  if (fenced) {
    body = fenced[1]!.trim();
  } else {
    // Strip a leading unclosed fence or an inline fenced block if there is trailing prose.
    const fencedInline = body.match(/```(?:html|svg|xml)?[^\n]*\r?\n([\s\S]*?)\r?\n```(?![\s\S]*\r?\n```)/i);
    if (fencedInline) {
      body = fencedInline[1]!.trim();
    } else {
      body = body
        .replace(/^\s*```(?:html|svg|xml)?[^\n]*\r?\n/i, "")
        .replace(/\r?\n```\s*$/, "")
        .trim();
    }
  }
  // Remove any stray standalone markdown fence lines that could leak as text or break <script>.
  body = body.replace(/^\s*```(?:html|svg|xml|json|meta|js|javascript|css)?\s*$/gim, "").trim();

  const bodyInner = body.match(/<body\b[^>]*>([\s\S]*)<\/body>/i);
  if (bodyInner && bodyInner.index !== undefined) {
    const beforeBody = body.slice(0, bodyInner.index);
    const headStyles = [...beforeBody.matchAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi)].map((m) => m[0]).join("\n");
    return [headStyles, bodyInner[1]!.trim()].filter(Boolean).join("\n");
  }
  return body;
}

/** Parses optional JSON metadata header + HTML fragment from patch/explorable responses. */
export function extractMetaAndHtml(raw: string): {
  title?: string;
  subtitle?: string;
  caption?: string;
  summary?: string;
  changeTitle?: string;
  html: string;
} {
  let meta: Record<string, unknown> = {};
  let rest = raw.trim();
  const metaBlock = rest.match(/```(?:json|meta)[^\n]*\r?\n([\s\S]*?)\r?\n```/i);
  if (metaBlock) {
    try {
      const parsed = JSON.parse(metaBlock[1]!.trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        meta = parsed as Record<string, unknown>;
      }
    } catch {
      // Ignore malformed metadata JSON; still extract HTML cleanly.
    }
    rest = (rest.slice(0, metaBlock.index ?? 0) + rest.slice((metaBlock.index ?? 0) + metaBlock[0].length)).trim();
  }
  const html = extractHtmlFragment(rest);
  const str = (k: string, max: number) =>
    typeof meta[k] === "string" && (meta[k] as string).trim()
      ? (meta[k] as string).trim().slice(0, max)
      : undefined;
  return {
    title: str("title", 140),
    subtitle: str("subtitle", 240),
    caption: str("caption", 260),
    summary: str("summary", 280),
    changeTitle: str("changeTitle", 120),
    html,
  };
}
