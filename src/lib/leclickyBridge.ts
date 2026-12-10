/**
 * Client-side bridge between La Régie pages (PageFrame, NativeDocumentView,
 * SourceDetail, ModelExplorer, Work, Learn, Inbox) and the mounted LeClicky Web SDK
 * instance (overlay + whiteboard + voice + Living Paper).
 *
 * Strictly excludes navigation/sidebar/TOC chrome from content targeting, scrolls
 * smoothly to any matched concept (even at the very bottom of long pages), and draws
 * cumulative green hand-drawn DOM ink (zero OCR, 0 ms) directly over exact words in
 * both sandboxed HTML iframes and standard React La Régie views.
 */

import { findExactTextRange, resolveTargetElement, type MountedWebGuide } from "@leclicky/web";
import type {
  ClickyElementContext,
  ClickyExplorableMode,
  ClickyPatchMode,
  PagePatchBroadcast,
  ClickyWhiteNoteSpec,
  LeClickyWhiteboardHint,
  LivingPaperSpec,
} from "../../shared/leclicky";

let activeGuide: MountedWebGuide | null = null;
let proxyAnchor: HTMLDivElement | null = null;
let proxyTimer: number | null = null;
let frameHighlightSeq = 0;

/* ── Main-DOM Ephemeral Editorial Spotlight Engine (live Range re-anchored, zero residue) ── */
const DOM_INK_MAX = 3;
let domInkSeq = 0;
let domInkTimer: number | null = null;
let domInkFadeTimer: number | null = null;
let domInkHost: HTMLElement | null = null;
let domInkSvg: SVGSVGElement | null = null;
let domInkRepositionRaf: number | null = null;
const domInkPills: HTMLElement[] = [];
const domInkLiveMarks: Array<{
  range: Range;
  group: SVGGElement;
  style: "underline" | "box" | "circle";
  color: "green" | "blue" | "amber" | "coral";
  seq: number;
}> = [];

const DOM_INK_COLORS: Record<"green" | "blue" | "amber" | "coral", { stroke: string; glow: string; fill: string }> = {
  green: { stroke: "#10b981", glow: "rgba(16,185,129,.22)", fill: "rgba(16,185,129,.10)" },
  blue: { stroke: "#2563eb", glow: "rgba(37,99,235,.22)", fill: "rgba(37,99,235,.09)" },
  amber: { stroke: "#d97706", glow: "rgba(217,119,6,.22)", fill: "rgba(217,119,6,.09)" },
  coral: { stroke: "#e11d48", glow: "rgba(225,29,72,.20)", fill: "rgba(225,29,72,.08)" },
};

/* ── Reversible Inline Rewrite Cards (for non-artifact React pages) ── */
interface InlineRewriteEntry {
  id: string;
  target: HTMLElement;
  card: HTMLElement;
}
const inlineRewrites: InlineRewriteEntry[] = [];
let inlineRewriteSeq = 0;

export const CHROME_EXCLUDE = [
  "nav",
  "aside",
  "header",
  "footer",
  ".sidebar",
  ".rail",
  ".toc",
  ".outline",
  ".page-outline__rail",
  ".page-outline__sheet",
  ".page-outline__toggle",
  ".pages-outline",
  ".artifact-outline",
  ".ndoc-toc",
  '[role="navigation"]',
  "[data-openclicky-ui]",
  ".oc-hud-root",
  ".oc-wb-panel",
  ".inline-ask",
  ".note-popover",
  ".clicky-stage",
  ".clicky-patch-bar",
  ".clicky-pen-dock",
  ".clicky-lp",
  ".clicky-inline-rewrite",
  "[data-mb-dom-ink]",
  "[data-mb-dom-ink-pill]",
  "[data-mb-clicky-choreo]",
].join(", ");

export function isSidebarOrChrome(el: Element | null): boolean {
  if (!el) return false;
  return Boolean(el.closest(CHROME_EXCLUDE));
}

export function registerLeClickyGuide(guide: MountedWebGuide | null): void {
  activeGuide = guide;
  if (!guide && proxyAnchor) {
    proxyAnchor.remove();
    proxyAnchor = null;
  }
}

export function getLeClickyGuide(): MountedWebGuide | null {
  return activeGuide;
}

function normalizeText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/* ── Real Scroll Container Discovery & Smooth Scroll (works top-to-bottom on ANY page) ── */
export function findScrollParent(el: Element | null): HTMLElement | null {
  let cur: HTMLElement | null = el instanceof HTMLElement ? el.parentElement : el?.parentElement ?? null;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const style = window.getComputedStyle(cur);
    const overflowY = style.overflowY;
    if ((overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") && cur.scrollHeight > cur.clientHeight + 8) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/**
 * Smoothly scrolls whichever container actually scrolls `anchorEl` (parent Board pane
 * or window) so `targetViewportY` glides comfortably into the upper-middle of the screen.
 * Returns `{ scrolled, landedY }` where `landedY` is the exact post-scroll viewport Y coordinate.
 */
function scrollViewportPointIntoView(anchorEl: Element, targetViewportY: number, height = 28): { scrolled: boolean; landedY: number } {
  const scroller = findScrollParent(anchorEl);
  const viewTop = scroller ? scroller.getBoundingClientRect().top : 0;
  const viewHeight = scroller ? scroller.clientHeight : window.innerHeight;
  const relY = targetViewportY - viewTop;
  const comfortTop = Math.min(110, viewHeight * 0.16);
  const comfortBottom = Math.max(viewHeight - 140, viewHeight * 0.72);
  if (relY >= comfortTop && relY + Math.min(height, 140) <= comfortBottom) {
    return { scrolled: false, landedY: targetViewportY };
  }
  const desiredRelY = Math.max(88, Math.round(viewHeight * 0.34));
  const rawDelta = Math.round(relY - desiredRelY);
  if (Math.abs(rawDelta) < 12) return { scrolled: false, landedY: targetViewportY };
  const currentTop = scroller ? scroller.scrollTop : window.scrollY;
  const maxTop = scroller
    ? Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const nextTop = Math.max(0, Math.min(maxTop, currentTop + rawDelta));
  const appliedDelta = nextTop - currentTop;
  if (Math.abs(appliedDelta) < 4) return { scrolled: false, landedY: targetViewportY };
  try {
    if (scroller) {
      scroller.scrollTo({ top: nextTop, behavior: "smooth" });
    } else {
      window.scrollTo({ top: nextTop, behavior: "smooth" });
    }
  } catch {
    if (scroller) {
      scroller.scrollTop = nextTop;
    } else {
      window.scrollTo(0, nextTop);
    }
  }
  return { scrolled: true, landedY: targetViewportY - appliedDelta };
}

export function getVisiblePageFrames(): HTMLIFrameElement[] {
  if (typeof document === "undefined") return [];
  const frames = Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe.pages-frame"));
  return frames.filter((frame) => {
    const rect = frame.getBoundingClientRect();
    return rect.width >= 100 && rect.height >= 80 && Boolean(frame.contentWindow);
  });
}

export function clearDomInk(): void {
  if (domInkTimer !== null) {
    window.clearTimeout(domInkTimer);
    domInkTimer = null;
  }
  if (domInkFadeTimer !== null) {
    window.clearTimeout(domInkFadeTimer);
    domInkFadeTimer = null;
  }
  if (domInkRepositionRaf !== null) {
    window.cancelAnimationFrame(domInkRepositionRaf);
    domInkRepositionRaf = null;
  }
  domInkLiveMarks.length = 0;
  if (domInkSvg) {
    domInkSvg.remove();
    domInkSvg = null;
  }
  domInkHost = null;
  while (domInkPills.length) {
    domInkPills.pop()?.remove();
  }
}

/** Smoothly fade out all active DOM & iframe highlights so annotations never linger over reading text. */
export function fadeOutHighlights(durationMs = 240): void {
  if (domInkFadeTimer !== null) {
    window.clearTimeout(domInkFadeTimer);
    domInkFadeTimer = null;
  }
  if (domInkTimer !== null) {
    window.clearTimeout(domInkTimer);
    domInkTimer = null;
  }
  if (domInkSvg) {
    domInkSvg.style.transition = `opacity ${durationMs}ms ease`;
    domInkSvg.style.opacity = "0";
  }
  for (const pill of domInkPills) {
    pill.style.transition = `opacity ${durationMs}ms ease`;
    pill.style.opacity = "0";
  }
  if (typeof document !== "undefined") {
    for (const frame of Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe.pages-frame"))) {
      try {
        frame.contentWindow?.postMessage({ type: "master-board:clicky-fade", ms: durationMs }, "*");
      } catch {
        // Ignore cross-origin frame
      }
    }
  }
  domInkFadeTimer = window.setTimeout(() => {
    domInkFadeTimer = null;
    clearDomInk();
  }, durationMs + 30);
}

/** Schedule a gentle auto-fade after Clicky finishes speaking (default 3.2 s — never 45 s!). */
export function scheduleHighlightFade(delayMs = 3200): void {
  if (domInkTimer !== null) window.clearTimeout(domInkTimer);
  domInkTimer = window.setTimeout(() => {
    domInkTimer = null;
    fadeOutHighlights(280);
  }, delayMs);
}

export function clearInlineDomRewrites(): void {
  while (inlineRewrites.length) {
    const entry = inlineRewrites.pop();
    if (!entry) continue;
    entry.target.classList.remove("clicky-inline-rewrite-dimmed");
    entry.card.remove();
  }
}

export function clearIframeHighlights(): void {
  clearDomInk();
  if (typeof document === "undefined") return;
  const frames = Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe.pages-frame"));
  for (const frame of frames) {
    try {
      frame.contentWindow?.postMessage({ type: "master-board:clicky-clear" }, "*");
    } catch {
      // Cross-origin frame might be unloading.
    }
  }
}

/**
 * Sends a surgical highlight request into any visible sandboxed HTML page iframe
 * (server/page-notes-script.ts handles `master-board:clicky-highlight`), waits
 * briefly for `master-board:clicky-rect`, AND smoothly scrolls the parent Board
 * scroll container down/up to center the matched concept in view.
 */
export function highlightInPageFrame(
  quote: string,
  label?: string,
  timeoutMs = 360,
  opts?: { style?: "ring" | "callout" | "underline" | "box" | "circle"; color?: "green" | "blue" | "amber" | "coral"; keepPrevious?: boolean },
): Promise<{ ok: boolean; matchedText?: string; alreadyVisible?: boolean; scrolled?: boolean }> {
  const frames = getVisiblePageFrames();
  if (frames.length === 0) return Promise.resolve({ ok: false });

  const token = `mbc-${Date.now()}-${++frameHighlightSeq}`;
  return new Promise((resolve) => {
    let settled = false;
    let remaining = frames.length;

    const finish = (result: { ok: boolean; matchedText?: string; scrolled?: boolean }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(result);
    };

    const onMessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: unknown;
        ok?: unknown;
        token?: unknown;
        left?: unknown;
        width?: unknown;
        top?: unknown;
        height?: unknown;
        matchedText?: unknown;
      } | null;
      if (!data || data.type !== "master-board:clicky-rect" || data.token !== token) return;
      if (data.ok === true) {
        let scrolled = false;
        if (typeof data.top === "number" && Number.isFinite(data.top)) {
          const matchedFrame = frames.find((f) => f.contentWindow === event.source) ?? frames[0];
          if (matchedFrame) {
            const frameRect = matchedFrame.getBoundingClientRect();
            const h = typeof data.height === "number" && Number.isFinite(data.height) ? data.height : 24;
            const targetViewportY = frameRect.top + data.top;
            const scrollRes = scrollViewportPointIntoView(matchedFrame, targetViewportY, h);
            scrolled = scrollRes.scrolled;
            const localLeft = typeof data.left === "number" && Number.isFinite(data.left) ? data.left : 40;
            const localW = typeof data.width === "number" && Number.isFinite(data.width) ? data.width : 120;
            activeGuide?.overlay.moveCursorTo(
              frameRect.left + localLeft + Math.min(localW * 0.5, 120),
              scrollRes.landedY + h * 0.5,
              { label, lingerMs: 1400 },
            );
          }
        }
        finish({
          ok: true,
          scrolled,
          matchedText: typeof data.matchedText === "string" ? data.matchedText : undefined,
        });
        return;
      }
      remaining -= 1;
      if (remaining <= 0) {
        finish({ ok: false });
      }
    };

    const timer = window.setTimeout(() => finish({ ok: false }), timeoutMs);
    window.addEventListener("message", onMessage);

    for (const frame of frames) {
      try {
        const frameRect = frame.getBoundingClientRect();
        const scroller = findScrollParent(frame);
        const sRect = scroller?.getBoundingClientRect();
        const visMin = Math.max(0, sRect ? sRect.top : 0);
        const visMax = Math.min(window.innerHeight, sRect ? sRect.bottom : window.innerHeight);
        const viewportTop = Math.max(0, Math.round(visMin - frameRect.top));
        const viewportBottom = Math.max(viewportTop + 120, Math.round(visMax - frameRect.top));
        frame.contentWindow?.postMessage(
          {
            type: "master-board:clicky-highlight",
            quote: quote.slice(0, 200),
            label: label?.trim().slice(0, 48) ?? "",
            style: opts?.style ?? "",
            color: opts?.color ?? "green",
            keepPrevious: opts?.keepPrevious === true,
            viewportTop,
            viewportBottom,
            token,
          },
          "*",
        );
      } catch {
        remaining -= 1;
      }
    }
    if (remaining <= 0) finish({ ok: false });
  });
}

function getMainContentRoots(): HTMLElement[] {
  if (typeof document === "undefined") return [];
  const selectors = [
    ".page-outline__body",
    "main",
    '[role="main"]',
    "article",
    ".page-stage",
    ".ndoc",
    ".source-reader",
    ".inbox-page",
    ".work-page",
    ".model-explorer",
  ];
  const found: HTMLElement[] = [];
  for (const sel of selectors) {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      if (isSidebarOrChrome(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 120 || r.height < 40) continue;
      if (!found.some((existing) => existing.contains(el) || el.contains(existing))) {
        found.push(el);
      }
    }
  }
  return found.length ? found : [document.body];
}

/**
 * Finds exact word/phrase client rects via Range.getClientRects() across inline tags
 * (e.g. <strong>mAP</strong>@50) anywhere in the visible React page — zero OCR.
 */
function findTextRangeInDom(quote: string): { rects: DOMRect[]; anchorEl: Element; matchedText: string } | null {
  const needle = normalizeText(quote);
  if (!needle || needle.length < 2) return null;

  const roots = getMainContentRoots();
  for (const root of roots) {
    const blocks = Array.from(
      root.querySelectorAll("p, li, td, th, h1, h2, h3, h4, h5, blockquote, pre, dt, dd, figcaption, [class*=card], [class*=row], [class*=title], [class*=desc]"),
    );
    const candidates: Element[] = blocks.length ? blocks : [root];
    let bestMatch: {
      block: Element;
      len: number;
      startNode: Text;
      startOffset: number;
      endNode: Text;
      endOffset: number;
      matchedText: string;
    } | null = null;

    for (const block of candidates) {
      if (isSidebarOrChrome(block)) continue;
      const rawBlock = block.textContent ?? "";
      const normBlock = normalizeText(rawBlock);
      if (!normBlock || !normBlock.includes(needle)) continue;
      if (bestMatch && normBlock.length >= bestMatch.len) continue;

      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      let fullNorm = "";
      const charMap: Array<{ node: Text; origIdx: number }> = [];
      let prevSpace = true;
      let tNode: Node | null;
      while ((tNode = walker.nextNode())) {
        const txt = tNode as Text;
        const pEl = txt.parentElement;
        if (!pEl || pEl.closest("script, style, noscript") || isSidebarOrChrome(pEl)) continue;
        const val = txt.nodeValue ?? "";
        for (let i = 0; i < val.length; i++) {
          const rawCh = val[i];
          const folded = rawCh
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[\u2018\u2019\u02bc]/g, "'")
            .replace(/[\u2013\u2014]/g, "-")
            .toLowerCase();
          if (/\s/.test(folded)) {
            if (!prevSpace) {
              fullNorm += " ";
              charMap.push({ node: txt, origIdx: i });
              prevSpace = true;
            }
          } else if (folded) {
            for (const c of folded) {
              fullNorm += c;
              charMap.push({ node: txt, origIdx: i });
            }
            prevSpace = false;
          }
        }
      }
      const trimmedEnd = fullNorm.trimEnd();
      const idx = trimmedEnd.indexOf(needle);
      if (idx === -1) continue;
      const startMap = charMap[idx];
      const endMap = charMap[idx + needle.length - 1];
      if (!startMap || !endMap) continue;
      bestMatch = {
        block,
        len: normBlock.length,
        startNode: startMap.node,
        startOffset: startMap.origIdx,
        endNode: endMap.node,
        endOffset: Math.min((endMap.node.nodeValue ?? "").length, endMap.origIdx + 1),
        matchedText: rawBlock.replace(/\s+/g, " ").trim().slice(0, 140),
      };
    }

    if (bestMatch) {
      try {
        const range = document.createRange();
        range.setStart(bestMatch.startNode, bestMatch.startOffset);
        range.setEnd(bestMatch.endNode, bestMatch.endOffset);
        const rects = Array.from(range.getClientRects()).filter((r) => r.width >= 3 && r.height >= 4);
        if (rects.length > 0) {
          return { rects, anchorEl: bestMatch.block, matchedText: bestMatch.matchedText };
        }
      } catch {
        // Fall through to element fallback
      }
    }
  }
  return null;
}

/**
 * Finds the tightest visible main-DOM content element containing `quote`,
 * strictly skipping sidebar, TOC, header, footer, Clicky HUD, and Ask popovers.
 */
export function findTextElementInDom(quote: string): Element | null {
  const needle = normalizeText(quote);
  if (!needle) return null;

  const searchRoots = getMainContentRoots();
  let best: { el: Element; area: number; len: number } | null = null;

  for (const root of searchRoots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent) continue;
      if (parent.closest("script, style, noscript") || isSidebarOrChrome(parent)) continue;
      const text = normalizeText(node.textContent ?? "");
      if (!text.includes(needle)) continue;
      const rect = parent.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;
      const area = rect.width * rect.height;
      const len = (parent.textContent ?? "").length;
      if (!best || len < best.len || (len === best.len && area < best.area)) {
        best = { el: parent, area, len };
      }
    }
    if (best) return best.el;
  }

  // Fallback 1: element-level substring match (handles quotes spanning inline tags)
  const contentSelector = "p, li, td, th, h1, h2, h3, h4, blockquote, pre, code, span, strong, a, button";
  for (const root of searchRoots) {
    const candidates = root.querySelectorAll(contentSelector);
    for (const el of Array.from(candidates)) {
      if (isSidebarOrChrome(el)) continue;
      const text = normalizeText(el.textContent ?? "");
      if (!text.includes(needle)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;
      const area = rect.width * rect.height;
      const len = text.length;
      if (!best || len < best.len || (len === best.len && area < best.area)) {
        best = { el, area, len };
      }
    }
    if (best) return best.el;
  }

  // Fallback 2: keyword overlap (>= 60% of tokens >= 3 chars) inside real content blocks
  const tokens = needle.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  if (tokens.length >= 2) {
    let bestFuzzy: { el: Element; score: number; len: number } | null = null;
    for (const root of searchRoots) {
      const candidates = root.querySelectorAll("p, li, td, th, h1, h2, h3, h4, blockquote, pre");
      for (const el of Array.from(candidates)) {
        if (isSidebarOrChrome(el)) continue;
        const text = normalizeText(el.textContent ?? "");
        if (!text || text.length > 900) continue;
        const hits = tokens.filter((t) => text.includes(t)).length;
        const score = hits / tokens.length;
        if (score < 0.6) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 12 || rect.height < 10) continue;
        if (!bestFuzzy || score > bestFuzzy.score || (score === bestFuzzy.score && text.length < bestFuzzy.len)) {
          bestFuzzy = { el, score, len: text.length };
        }
      }
      if (bestFuzzy) return bestFuzzy.el;
    }
  }

  return null;
}

/* ── Hand-Drawn Organic Green Marker Geometry for Main-DOM React Pages ── */
function makeHandUnderline(b: { left: number; right: number; bottom: number }, seed: number): string {
  const x1 = b.left - 3;
  const x2 = b.right + 3;
  const y = b.bottom + 2.5;
  const w = Math.max(8, x2 - x1);
  const lift = ((seed % 3) - 1) * 1.4;
  return `M ${x1.toFixed(1)} ${(y + 1.1).toFixed(1)} Q ${(x1 + w * 0.35).toFixed(1)} ${(y - 1.5 + lift).toFixed(1)} ${(x1 + w * 0.68).toFixed(1)} ${(y + 0.8).toFixed(1)} T ${x2.toFixed(1)} ${(y - 0.9).toFixed(1)}`;
}

function makeHandBox(b: { left: number; top: number; right: number; bottom: number }, seed: number): string {
  const padX = 5;
  const padY = 3;
  const x1 = b.left - padX;
  const y1 = b.top - padY;
  const x2 = b.right + padX;
  const y2 = b.bottom + padY;
  const j = ((seed % 5) - 2) * 0.7;
  return [
    `M ${(x1 + 4).toFixed(1)} ${(y1 + j).toFixed(1)}`,
    `Q ${((x1 + x2) * 0.5).toFixed(1)} ${(y1 - 2.1).toFixed(1)} ${(x2 - 2).toFixed(1)} ${(y1 + 1.2).toFixed(1)}`,
    `Q ${(x2 + 2.2).toFixed(1)} ${((y1 + y2) * 0.5).toFixed(1)} ${(x2 - 1.4).toFixed(1)} ${(y2 - 1.2).toFixed(1)}`,
    `Q ${((x1 + x2) * 0.5).toFixed(1)} ${(y2 + 2.0).toFixed(1)} ${(x1 + 2.4).toFixed(1)} ${(y2 - 0.8).toFixed(1)}`,
    `Q ${(x1 - 2.1).toFixed(1)} ${((y1 + y2) * 0.5).toFixed(1)} ${(x1 + 5.5).toFixed(1)} ${(y1 - 0.8).toFixed(1)}`,
  ].join(" ");
}

function makeHandCircle(b: { left: number; top: number; right: number; bottom: number }): string {
  const cx = (b.left + b.right) * 0.5;
  const cy = (b.top + b.bottom) * 0.5;
  const rx = Math.max(16, (b.right - b.left) * 0.5 + 10);
  const ry = Math.max(12, (b.bottom - b.top) * 0.5 + 6);
  const pts: string[] = [];
  for (let i = 0; i <= 18; i++) {
    const a = (i / 18) * Math.PI * 2 + 0.12;
    const wob = 1 + Math.sin(i * 2.1) * 0.045;
    const x = cx + Math.cos(a) * rx * wob;
    const y = cy + Math.sin(a) * ry * wob;
    pts.push((i === 0 ? "M " : "L ") + x.toFixed(1) + " " + y.toFixed(1));
  }
  return pts.join(" ");
}

function ensureDomInkLayer(anchorEl: Element): { svg: SVGSVGElement; host: HTMLElement; isWindow: boolean } {
  const scroller = findScrollParent(anchorEl);
  const host = scroller ?? document.body;
  if (domInkSvg && domInkHost === host && domInkSvg.isConnected) {
    domInkSvg.setAttribute("width", String(Math.max(host.scrollWidth, host.clientWidth)));
    domInkSvg.setAttribute("height", String(Math.max(host.scrollHeight, host.clientHeight)));
    return { svg: domInkSvg, host, isWindow: !scroller };
  }
  clearDomInk();
  if (scroller && window.getComputedStyle(scroller).position === "static") {
    scroller.style.position = "relative";
  }
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("data-mb-dom-ink", "1");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText =
    "position:absolute;top:0;left:0;pointer-events:none;z-index:24;overflow:visible;";
  svg.setAttribute("width", String(Math.max(host.scrollWidth, host.clientWidth)));
  svg.setAttribute("height", String(Math.max(host.scrollHeight, host.clientHeight)));
  host.appendChild(svg);
  domInkHost = host;
  domInkSvg = svg;
  return { svg, host, isWindow: !scroller };
}

function drawEditorialMarkIntoGroup(
  g: SVGGElement,
  boxes: Array<{ left: number; top: number; right: number; bottom: number }>,
  kind: "underline" | "box" | "circle",
  pal: { stroke: string; glow: string; fill: string },
  seq: number,
  animate: boolean,
): void {
  while (g.firstChild) g.firstChild.remove();
  boxes.forEach((b, i) => {
    // Soft editorial translucent wash behind the exact phrase (never obscures letters)
    const wash = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    wash.setAttribute("x", (b.left - 2).toFixed(1));
    wash.setAttribute("y", (b.top - 1).toFixed(1));
    wash.setAttribute("width", Math.max(4, b.right - b.left + 4).toFixed(1));
    wash.setAttribute("height", Math.max(4, b.bottom - b.top + 2).toFixed(1));
    wash.setAttribute("rx", "4");
    wash.setAttribute("fill", pal.fill);
    g.appendChild(wash);

    const d =
      kind === "box"
        ? makeHandBox(b, seq + i)
        : kind === "circle"
          ? makeHandCircle(b)
          : makeHandUnderline(b, seq + i);

    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", pal.stroke);
    path.setAttribute("stroke-width", kind === "underline" ? "2.2" : "1.9");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    g.appendChild(path);

    if (animate) {
      try {
        const len = Math.ceil(path.getTotalLength() || 200);
        path.style.strokeDasharray = String(len);
        path.style.strokeDashoffset = String(len);
        requestAnimationFrame(() => {
          path.style.transition = "stroke-dashoffset 0.28s cubic-bezier(0.22, 1, 0.36, 1)";
          path.style.strokeDashoffset = "0";
        });
      } catch {
        // Ignore path length fallback
      }
    }
  });
}

/** Re-measures all live Range marks after scroll/resize so highlights stay glued to text with zero drift. */
export function repositionDomInk(): void {
  if (!domInkSvg || !domInkHost || !domInkLiveMarks.length) return;
  if (domInkRepositionRaf !== null) return;
  domInkRepositionRaf = window.requestAnimationFrame(() => {
    domInkRepositionRaf = null;
    if (!domInkSvg || !domInkHost) return;
    const isWindow = domInkHost === document.body;
    const hostRect = domInkHost.getBoundingClientRect();
    const offsetX = isWindow ? window.scrollX : domInkHost.scrollLeft - hostRect.left;
    const offsetY = isWindow ? window.scrollY : domInkHost.scrollTop - hostRect.top;
    for (const entry of domInkLiveMarks) {
      try {
        const rects = Array.from(entry.range.getClientRects()).filter((r) => r.width >= 3 && r.height >= 4);
        if (!rects.length) continue;
        const boxes = rects.map((r) => ({
          left: r.left + offsetX,
          top: r.top + offsetY,
          right: r.right + offsetX,
          bottom: r.bottom + offsetY,
        }));
        const pal = DOM_INK_COLORS[entry.color] ?? DOM_INK_COLORS.green;
        drawEditorialMarkIntoGroup(entry.group, boxes, entry.style, pal, entry.seq, false);
      } catch {
        // Detached node
      }
    }
  });
}

function drawDomInkOnMainPage(
  rects: DOMRect[],
  anchorEl: Element,
  opts: { style?: "ring" | "callout" | "underline" | "box" | "circle"; color?: "green" | "blue" | "amber" | "coral"; label?: string; range?: Range },
): void {
  const { svg, host, isWindow } = ensureDomInkLayer(anchorEl);
  svg.style.transition = "";
  svg.style.opacity = "1";
  const hostRect = host.getBoundingClientRect();
  const offsetX = isWindow ? window.scrollX : host.scrollLeft - hostRect.left;
  const offsetY = isWindow ? window.scrollY : host.scrollTop - hostRect.top;

  const boxes = rects.map((r) => ({
    left: r.left + offsetX,
    top: r.top + offsetY,
    right: r.right + offsetX,
    bottom: r.bottom + offsetY,
  }));

  while (svg.children.length >= DOM_INK_MAX) {
    svg.firstChild?.remove();
    domInkLiveMarks.shift();
  }

  const colorKey = opts.color ?? "green";
  const pal = DOM_INK_COLORS[colorKey] ?? DOM_INK_COLORS.green;
  const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
  const seq = ++domInkSeq;
  g.setAttribute("data-mb-dom-ink-group", String(seq));
  const kind: "underline" | "box" | "circle" =
    opts.style === "box" || opts.style === "circle" || opts.style === "underline"
      ? opts.style
      : "underline";

  drawEditorialMarkIntoGroup(g, boxes, kind, pal, seq, true);
  svg.appendChild(g);

  if (opts.range) {
    domInkLiveMarks.push({ range: opts.range, group: g, style: kind, color: colorKey, seq });
  }

  // Hard safety fade cap of 11 s (normal voice turns fade cleanly 3.2 s after speech finishes).
  if (domInkTimer !== null) window.clearTimeout(domInkTimer);
  domInkTimer = window.setTimeout(() => fadeOutHighlights(280), 11_000);
}

/**
 * Extracts structured live DOM content from ANY React La Régie route (models, learn,
 * work, notes, library, sources, tickets, etc.) so Clicky is never blind on random pages.
 */
export function extractVisibleMainDomContext(maxChars = 9_000): { title: string; content: string; highlightTargets: string[] } {
  if (typeof document === "undefined") return { title: "", content: "", highlightTargets: [] };
  const roots = getMainContentRoots();
  const lines: string[] = [];
  const targets: string[] = [];
  const seenLines = new Set<string>();
  const seenTargets = new Set<string>();
  let headingTitle = "";

  const pushTarget = (raw: string) => {
    const clean = raw.replace(/\s+/g, " ").trim();
    if (clean.length < 3 || clean.length > 64) return;
    const key = clean.toLowerCase();
    if (seenTargets.has(key) || targets.length >= 28) return;
    seenTargets.add(key);
    targets.push(clean);
  };

  for (const root of roots) {
    const blocks = Array.from(
      root.querySelectorAll("h1, h2, h3, h4, p, li, tr, blockquote, pre, dt, dd, [class*=card-title], [class*=model-name]"),
    );
    for (const el of blocks) {
      if (isSidebarOrChrome(el)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 12 || rect.height < 8) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === "tr") {
        const cells = Array.from(el.querySelectorAll("th, td"))
          .map((c) => (c.textContent ?? "").replace(/\s+/g, " ").trim())
          .filter(Boolean);
        if (!cells.length) continue;
        const rowLine = `| ${cells.join(" | ")} |`;
        if (!seenLines.has(rowLine)) {
          seenLines.add(rowLine);
          lines.push(rowLine);
          if (cells[0]) pushTarget(cells[0]);
        }
        continue;
      }
      if (el.closest("table")) continue;
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!text || text.length < 2) continue;
      let line = text;
      if (tag === "h1") {
        if (!headingTitle) headingTitle = text;
        line = `# ${text}`;
        pushTarget(text);
      } else if (tag === "h2") {
        line = `## ${text}`;
        pushTarget(text);
      } else if (tag === "h3" || tag === "h4") {
        line = `### ${text}`;
        pushTarget(text);
      } else if (tag === "li") {
        line = `- ${text}`;
      } else {
        for (const em of Array.from(el.querySelectorAll("strong, code, b")).slice(0, 4)) {
          pushTarget(em.textContent ?? "");
        }
      }
      if (!seenLines.has(line)) {
        seenLines.add(line);
        lines.push(line);
      }
    }
  }

  let body = lines.join("\n");
  if (body.length > maxChars - 600) {
    body = body.slice(0, maxChars - 600);
  }
  if (targets.length > 0) {
    body += `\n\n### Termes & sections exacts surlignables (haut → bas de la page)\n${targets.map((t) => `« ${t} »`).join(" · ")}`;
  }
  return {
    title: headingTitle || document.title || "",
    content: body.slice(0, maxChars),
    highlightTargets: targets,
  };
}

/**
 * Reversible inline rewrite / annotation on ANY regular React page:
 * smoothly scrolls down to the matched block, marks it in green ink, and inserts a
 * frosted translucent Clicky card right below with Original/Rewritten toggle + dismiss.
 */
export function applyInlineDomRewrite(opts: {
  quote: string;
  rewrittenText: string;
  title?: string;
}): { ok: boolean; id?: string; matchedText?: string } {
  const exact = findExactTextRange(opts.quote, {
    roots: [document.querySelector("main") ?? document.body],
    excludeSelector: "[data-openclicky-ui], .sidebar, .nav, .toc, .alibrary__toc, .doc-toc, .clicky-dom-ink-pill, .clicky-inline-rewrite, .clicky-spot-wrap",
  });
  const el = exact?.anchorEl ?? findTextElementInDom(opts.quote);
  if (!el || !(el instanceof HTMLElement)) {
    return { ok: false };
  }
  const block =
    (el.closest("p, li, blockquote, pre, section, article, tr, [class*=card]") as HTMLElement | null) ?? el;
  const rect = block.getBoundingClientRect();
  scrollViewportPointIntoView(block, rect.top, rect.height);

  if (exact) {
    drawDomInkOnMainPage(exact.rects, exact.anchorEl, { style: "underline", color: "green", range: exact.range });
  } else {
    drawDomInkOnMainPage([rect], block, { style: "box", color: "green" });
  }

  const id = `clicky-rw-${++inlineRewriteSeq}`;
  const card = document.createElement("div");
  card.className = "clicky-inline-rewrite";
  card.setAttribute("data-clicky-rewrite-id", id);

  const header = document.createElement("div");
  header.className = "clicky-inline-rewrite__head";

  const badge = document.createElement("span");
  badge.className = "clicky-inline-rewrite__badge";
  badge.textContent = opts.title?.trim() || "Version clarifiée par Clicky";
  header.appendChild(badge);

  const actions = document.createElement("div");
  actions.className = "clicky-inline-rewrite__actions";

  let dimmed = true;
  block.classList.add("clicky-inline-rewrite-dimmed");

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "clicky-inline-rewrite__btn";
  toggleBtn.textContent = "Voir l’original";
  toggleBtn.addEventListener("click", () => {
    dimmed = !dimmed;
    block.classList.toggle("clicky-inline-rewrite-dimmed", dimmed);
    toggleBtn.textContent = dimmed ? "Voir l’original" : "Masquer l’original";
  });
  actions.appendChild(toggleBtn);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "clicky-inline-rewrite__btn";
  closeBtn.textContent = "×";
  closeBtn.title = "Retirer la réécriture";
  closeBtn.addEventListener("click", () => {
    block.classList.remove("clicky-inline-rewrite-dimmed");
    card.remove();
    const idx = inlineRewrites.findIndex((x) => x.id === id);
    if (idx !== -1) inlineRewrites.splice(idx, 1);
  });
  actions.appendChild(closeBtn);

  header.appendChild(actions);
  card.appendChild(header);

  const body = document.createElement("div");
  body.className = "clicky-inline-rewrite__body";
  body.textContent = opts.rewrittenText.trim();
  card.appendChild(body);

  if (block.tagName.toLowerCase() === "tr" && block.closest("table")?.parentElement) {
    block.closest("table")!.insertAdjacentElement("afterend", card);
  } else {
    block.insertAdjacentElement("afterend", card);
  }

  inlineRewrites.push({ id, target: block, card });
  return {
    ok: true,
    id,
    matchedText: (block.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 140),
  };
}

function createProxyAnchor(rect: { top: number; left: number; width: number; height: number }): HTMLDivElement {
  if (proxyTimer !== null) {
    window.clearTimeout(proxyTimer);
    proxyTimer = null;
  }
  if (!proxyAnchor) {
    proxyAnchor = document.createElement("div");
    proxyAnchor.setAttribute("data-mb-clicky-proxy", "1");
    proxyAnchor.style.cssText = "position:fixed;pointer-events:none;z-index:1;opacity:0;";
    document.body.appendChild(proxyAnchor);
  }
  proxyAnchor.style.top = `${Math.max(8, Math.round(rect.top))}px`;
  proxyAnchor.style.left = `${Math.max(8, Math.round(rect.left))}px`;
  proxyAnchor.style.width = `${Math.max(48, Math.round(rect.width))}px`;
  proxyAnchor.style.height = `${Math.max(20, Math.round(rect.height))}px`;
  proxyTimer = window.setTimeout(() => {
    proxyAnchor?.remove();
    proxyAnchor = null;
    proxyTimer = null;
  }, 14_000);
  return proxyAnchor;
}

export interface HighlightTextOptions {
  label?: string;
  style?: "ring" | "callout" | "underline" | "box" | "circle";
  color?: "green" | "blue" | "amber" | "coral";
  keepPrevious?: boolean;
  fallbackRect?: { top: number; left: number; width: number; height: number } | null;
}

export async function highlightTextOnPage(
  quote: string,
  opts: HighlightTextOptions = {},
): Promise<{ ok: boolean; via: "iframe" | "dom" | "proxy" | "none"; matchedText?: string; scrolled?: boolean }> {
  const guide = activeGuide;
  // Ephemeral by default: replace previous mark cleanly unless caller explicitly accumulates within the same phrase.
  const keepPrevious = opts.keepPrevious === true;
  if (!keepPrevious) {
    guide?.overlay.clear();
    clearIframeHighlights();
  }

  // 1. Sandboxed HTML page iframe: exact word-level editorial ink + parent smooth scroll
  if (getVisiblePageFrames().length > 0) {
    const frameRes = await highlightInPageFrame(quote, opts.label, 360, {
      style: opts.style,
      color: opts.color ?? "green",
      keepPrevious,
    });
    if (frameRes.ok) {
      return { ok: true, via: "iframe", matchedText: frameRes.matchedText, scrolled: frameRes.scrolled };
    }
  }

  // 2. Precision viewport-first grounding via @leclicky/web's findExactTextRange (strict word boundaries, zero loose stopword circles)
  const exactHit = findExactTextRange(quote, {
    roots: getMainContentRoots(),
    preferViewport: true,
    excludeSelector: CHROME_EXCLUDE,
  });
  if (exactHit && exactHit.confidence !== "high-fuzzy" && exactHit.rects.length > 0) {
    const firstRect = exactHit.rects[0]!;
    const scrollRes = scrollViewportPointIntoView(exactHit.anchorEl, firstRect.top, firstRect.height);
    // Glide Living Ghost Cursor to the post-scroll coordinates of the highlighted phrase!
    guide?.overlay.moveCursorTo(
      firstRect.left + Math.min(firstRect.width * 0.5, 120),
      scrollRes.landedY + firstRect.height * 0.5,
      { label: opts.label, lingerMs: 1400 },
    );
    drawDomInkOnMainPage(exactHit.rects, exactHit.anchorEl, {
      style: opts.style,
      color: opts.color ?? "green",
      label: opts.label,
      range: exactHit.range,
    });
    return { ok: true, via: "dom", matchedText: exactHit.matchedText, scrolled: scrollRes.scrolled };
  }

  // 3. Explicit fallback rect ONLY when caller provided exact coordinates (never circle a random wrong paragraph!)
  if (opts.fallbackRect && guide) {
    const label = (opts.label || quote).trim().slice(0, 48);
    const proxy = createProxyAnchor(opts.fallbackRect);
    const res = await guide.overlay.focus(
      {
        target: label,
        label: opts.label?.trim().slice(0, 40) || label,
        color: "blue",
        style: "tint",
      },
      { skipScroll: true, preserveExisting: false, maxMarks: 1 },
      proxy,
    );
    guide.overlay.startLinger(3500);
    return { ok: res.ok, via: "proxy" };
  }

  return { ok: false, via: "none" };
}

function isElementScrollableY(el: HTMLElement): boolean {
  if (el.scrollHeight <= el.clientHeight + 20) return false;
  const st = window.getComputedStyle(el);
  if (st.display === "none" || st.visibility === "hidden") return false;
  const ov = st.overflowY;
  return ov === "auto" || ov === "scroll" || ov === "overlay";
}

function findActiveScrollablePane(roots: HTMLElement[]): HTMLElement | null {
  const candidates: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  const add = (el: HTMLElement | null) => {
    if (!el || seen.has(el) || el === document.body || el === document.documentElement) return;
    if (el.closest("[data-openclicky-ui], .sidebar, .clicky-spot-wrap")) return;
    seen.add(el);
    if (!isElementScrollableY(el)) return;
    const r = el.getBoundingClientRect();
    if (r.width < 180 || r.height < 140 || r.bottom <= 0 || r.top >= window.innerHeight) return;
    candidates.push(el);
  };

  // Prefer the real reader/article pane before generic layout wrappers
  for (const sel of [".alibrary__reader", ".doc-pane", ".ndoc-scroll", ".source-reader", ".page-stage", ".notes-editor__body", "main"]) {
    document.querySelectorAll<HTMLElement>(sel).forEach(add);
  }
  for (const root of roots) {
    add(root);
    add(findScrollParent(root));
    root.querySelectorAll<HTMLElement>("section, article, div, main").forEach(add);
  }
  if (candidates.length === 0) return null;
  // Pick the largest visible scrollable pane (excluding narrow sidebar/tree columns)
  candidates.sort((a, b) => {
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    const scoreA = ra.width * ra.height + (a.matches(".alibrary__reader, .doc-pane, .ndoc-scroll, .source-reader") ? 200_000 : 0);
    const scoreB = rb.width * rb.height + (b.matches(".alibrary__reader, .doc-pane, .ndoc-scroll, .source-reader") ? 200_000 : 0);
    return scoreB - scoreA;
  });
  return candidates[0] ?? null;
}

/** Smoothly scroll the active Board reading container up/down/top/bottom or straight to a heading/phrase. */
export function scrollBoardPage(target: string): { ok: boolean; detail: string } {
  const clean = target.trim();
  const roots = getMainContentRoots();
  const scroller = findActiveScrollablePane(roots);
  const winCanScroll = document.documentElement.scrollHeight > window.innerHeight + 20;
  const low = clean.toLowerCase();

  if (low === "top" || low === "haut" || low === "debut" || low === "début") {
    if (!scroller && !winCanScroll) return { ok: false, detail: "Aucun conteneur défilable sur cette vue." };
    if (scroller) scroller.scrollTo({ top: 0, behavior: "smooth" });
    else window.scrollTo({ top: 0, behavior: "smooth" });
    return { ok: true, detail: "Haut de la page" };
  }
  if (low === "bottom" || low === "bas" || low === "fin") {
    if (!scroller && !winCanScroll) return { ok: false, detail: "Aucun conteneur défilable sur cette vue." };
    if (scroller) scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
    else window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" });
    return { ok: true, detail: "Bas de la page" };
  }
  if (low === "down" || low === "descendre" || low === "suivant") {
    if (!scroller && !winCanScroll) return { ok: false, detail: "Aucun conteneur défilable sur cette vue." };
    const delta = Math.round((scroller?.clientHeight || window.innerHeight || 800) * 0.65);
    if (scroller) scroller.scrollBy({ top: delta, behavior: "smooth" });
    else window.scrollBy({ top: delta, behavior: "smooth" });
    return { ok: true, detail: "Défilement vers le bas" };
  }
  if (low === "up" || low === "monter" || low === "precedent" || low === "précédent") {
    if (!scroller && !winCanScroll) return { ok: false, detail: "Aucun conteneur défilable sur cette vue." };
    const delta = -Math.round((scroller?.clientHeight || window.innerHeight || 800) * 0.65);
    if (scroller) scroller.scrollBy({ top: delta, behavior: "smooth" });
    else window.scrollBy({ top: delta, behavior: "smooth" });
    return { ok: true, detail: "Défilement vers le haut" };
  }

  const hit = findExactTextRange(clean, { roots, preferViewport: false, excludeSelector: CHROME_EXCLUDE });
  if (hit && hit.rects.length > 0) {
    const r = hit.rects[0]!;
    const scrollRes = scrollViewportPointIntoView(hit.anchorEl, r.top, r.height);
    activeGuide?.overlay.moveCursorTo(r.left + 20, scrollRes.landedY + r.height * 0.5, { label: clean.slice(0, 24), lingerMs: 1400 });
    return { ok: true, detail: hit.matchedText };
  }
  return { ok: false, detail: `Passage « ${clean} » introuvable.` };
}

const EXPLICIT_SEARCH_TARGET_RE = /^(search|recherch\w*|filtre\w*|filter|find|cherch\w*|command\s*palette|palette)$/i;

function isVisibleInput(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
  if (el.disabled || el.type === "hidden" || el.type === "password") return false;
  const r = el.getBoundingClientRect();
  if (r.width < 12 || r.height < 12) return false;
  const st = window.getComputedStyle(el);
  return st.display !== "none" && st.visibility !== "hidden" && Number(st.opacity) > 0.05;
}

function matchInputWithinScope(scope: ParentNode, target: string): HTMLInputElement | HTMLTextAreaElement | null {
  const clean = target.trim();
  if (!clean) return null;
  // 1. Direct CSS selector match within scope
  try {
    const direct = scope.querySelector(clean);
    if (isVisibleInput(direct)) return direct;
    const nested = direct?.querySelector("input, textarea") ?? null;
    if (isVisibleInput(nested)) return nested;
  } catch {
    // Not a CSS selector
  }
  // 2. Attribute/label fuzzy match inside scope
  const needle = normalizeText(clean);
  const all = Array.from(scope.querySelectorAll("input, textarea")).filter(isVisibleInput);
  for (const inp of all) {
    const meta = normalizeText(
      [
        inp.getAttribute("aria-label") ?? "",
        inp.placeholder ?? "",
        inp.name ?? "",
        inp.id ?? "",
        inp.getAttribute("data-guide-id") ?? "",
      ].join(" "),
    );
    if (meta && (meta.includes(needle) || needle.includes(meta))) {
      return inp;
    }
  }
  // 3. Explicit search alias ONLY (never blind fallback for arbitrary unknown target names)
  if (EXPLICIT_SEARCH_TARGET_RE.test(clean)) {
    const searchHit = all.find(
      (inp) =>
        inp.type === "search" ||
        inp.hasAttribute("data-view-search") ||
        /search|recherch|filtr|filter/i.test(`${inp.placeholder} ${inp.getAttribute("aria-label") ?? ""}`),
    );
    if (searchHit) return searchHit;
    if (all.length === 1 && scope !== document) return all[0]!;
  }
  return null;
}

/** Find a visible search/filter/form input on the Board, glide the Living Cursor to it, and type into it cleanly. */
export async function fillBoardInput(target: string, value: string, submit = false): Promise<{ ok: boolean; detail: string }> {
  const clean = target.trim();
  if (!clean) return { ok: false, detail: "Cible vide." };

  // When a modal dialog or command palette is open, scope strictly inside it so background inputs are never mutated!
  const activeOverlay = Array.from(document.querySelectorAll<HTMLElement>('dialog[open], .palette, [role="dialog"]:not(.cdock)')).find((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 40 && r.height > 40 && window.getComputedStyle(el).display !== "none";
  });

  let input: HTMLInputElement | HTMLTextAreaElement | null = null;
  if (activeOverlay) {
    input = matchInputWithinScope(activeOverlay, clean);
  } else {
    input = matchInputWithinScope(document, clean);
    if (!input) {
      const resolved = resolveTargetElement(clean);
      const candidate =
        isVisibleInput(resolved)
          ? resolved
          : resolved?.querySelector("input, textarea") ?? null;
      if (isVisibleInput(candidate)) input = candidate;
    }
  }

  if (!input || input.type === "password") {
    return { ok: false, detail: `Champ « ${target} » introuvable.` };
  }
  await activeGuide?.overlay.pulseClick(input);
  input.focus();
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  if (submit) {
    const enterEvent = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true });
    const notCanceled = input.dispatchEvent(enterEvent);
    if (notCanceled) {
      input.form?.requestSubmit?.();
    }
  }
  return { ok: true, detail: `${target} = ${value.slice(0, 60)}` };
}

export function openClickyWhiteboard(hint: LeClickyWhiteboardHint): boolean {
  const guide = activeGuide;
  if (!guide) return false;
  guide.whiteboard.clear();
  guide.whiteboard.open(hint.title);
  if (hint.steps && hint.steps.length > 0) {
    guide.whiteboard.drawSteps({
      title: hint.title,
      subtitle: hint.subtitle,
      steps: hint.steps,
    });
  }
  if (hint.svg) {
    guide.whiteboard.drawDiagram({
      title: hint.title,
      subtitle: hint.subtitle,
      svg: hint.svg,
      caption: hint.caption,
    });
  }
  return true;
}

export async function askInRealtimeVoice(opts: {
  question: string;
  passage?: string;
  pageTitle?: string;
  element?: ClickyElementContext | null;
}): Promise<boolean> {
  const guide = activeGuide;
  if (!guide) return false;
  const el = opts.element ?? selectedElementContext;
  if (el) setSelectedElementContext(el);
  if (!guide.guide.isConnected()) {
    const connected = await guide.guide.connect({ autoStartTalking: false });
    if (!connected) return false;
  }
  const lines = [
    opts.pageTitle ? `Contexte page : ${opts.pageTitle}` : null,
    opts.passage ? `Passage surligné : « ${opts.passage.slice(0, 500)} »` : null,
    el ? formatSelectedElementPromptBlock(el) : null,
    `Question d’Owner : ${opts.question}`,
    "Réponds immédiatement sans aucune phrase d’attente. Voie 1 (comprendre) : explique clairement + utilise render_explorable_stage ou draw_white_note pour animer visuellement sans modifier la page. Voie 2 (si Owner demande explicitement de refaire/modifier un bloc ou graphe) : appelle preview_patch_element.",
  ].filter(Boolean);
  return guide.guide.sendText(lines.join("\n"));
}

export function clearClickyDrawings(): void {
  activeGuide?.overlay.clear();
  clearIframeHighlights();
}


// ─── Clicky Live Studio v3: Element Context Pipe + Motion Explorable Stage + Live DOM Patch ───

export interface ActiveArtifactMeta {
  pageId: string;
  pageVersion: number;
  title: string;
}

export interface ClickyExplorableStageState {
  open: boolean;
  tab: "explorable" | "white_note";
  layout: "split" | "fullscreen";
  loading: boolean;
  error: string | null;
  title: string;
  subtitle?: string;
  caption?: string;
  firstFact?: string;
  mode: ClickyExplorableMode;
  html: string;
  provider?: string;
  model?: string;
  timingMs?: number;
  element: ClickyElementContext | null;
  whiteNote: ClickyWhiteNoteSpec | null;
}

export interface ClickyLivePatchState {
  patchId: string;
  pageId: string;
  baseVersion: number;
  targetId?: string;
  domId?: string | null;
  originalHtml: string;
  originalText: string;
  patchHtml: string;
  mode: ClickyPatchMode;
  changeTitle: string;
  summary: string;
  view: "before" | "after";
  committing: boolean;
  error: string | null;
  noteId?: string;
}

export interface ClickyStudioSnapshot {
  selectedElement: ClickyElementContext | null;
  activeArtifact: ActiveArtifactMeta | null;
  stage: ClickyExplorableStageState;
  livePatch: ClickyLivePatchState | null;
  penMode: boolean;
}

const DEFAULT_STAGE: ClickyExplorableStageState = {
  open: false,
  tab: "explorable",
  layout: "split",
  loading: false,
  error: null,
  title: "Clicky Studio",
  mode: "explorable",
  html: "",
  element: null,
  whiteNote: null,
};

let selectedElementContext: ClickyElementContext | null = null;
let activeArtifactMeta: ActiveArtifactMeta | null = null;
let stageState: ClickyExplorableStageState = { ...DEFAULT_STAGE };
let livePatchState: ClickyLivePatchState | null = null;
let penModeActive = false;
let inspectSeq = 0;
let patchSeq = 0;

const studioListeners = new Set<(snap: ClickyStudioSnapshot) => void>();

function emitStudio(): void {
  const snap = getClickyStudioSnapshot();
  for (const fn of studioListeners) {
    try {
      fn(snap);
    } catch {
      // Never let a listener break others.
    }
  }
}

export function getClickyStudioSnapshot(): ClickyStudioSnapshot {
  return {
    selectedElement: selectedElementContext,
    activeArtifact: activeArtifactMeta,
    stage: stageState,
    livePatch: livePatchState,
    penMode: penModeActive,
  };
}

export function subscribeClickyStudio(listener: (snap: ClickyStudioSnapshot) => void): () => void {
  studioListeners.add(listener);
  return () => {
    studioListeners.delete(listener);
  };
}

export function formatSelectedElementPromptBlock(el: ClickyElementContext | null): string {
  if (!el) return "";
  const lines = [
    `## Élément actuellement ciblé par Owner (via ${el.via})`,
    `Bloc : <${el.tag}> targetId=${el.targetId}${el.domId ? ` id=#${el.domId}` : ""}${el.sectionHeading ? ` · Section « ${el.sectionHeading} »` : ""}`,
    el.figure?.label ? `Figure : ${el.figure.label}` : "",
    el.state ? `État interactif (data-mb-state) : ${el.state}` : "",
    el.selectedText ? `Passage/partie ciblée : « ${el.selectedText.slice(0, 400)} »` : "",
    `Texte du bloc : ${el.text.slice(0, 500)}`,
    `HTML source du bloc : ${el.htmlSnippet.slice(0, 1800)}`,
  ].filter(Boolean);
  return lines.join("\n");
}

export function setSelectedElementContext(ctx: ClickyElementContext | null): void {
  selectedElementContext = ctx
    ? {
        ...ctx,
        pageId: ctx.pageId ?? activeArtifactMeta?.pageId ?? null,
        pageVersion: ctx.pageVersion ?? activeArtifactMeta?.pageVersion ?? null,
      }
    : null;
  if (selectedElementContext && activeGuide?.guide.isConnected()) {
    try {
      activeGuide.updatePageContext(
        formatSelectedElementPromptBlock(selectedElementContext),
        `élément ciblé (${selectedElementContext.tag})`,
      );
    } catch {
      // Non-blocking
    }
  }
  emitStudio();
}

export function getSelectedElementContext(): ClickyElementContext | null {
  return selectedElementContext;
}

export function setActiveArtifactMeta(meta: ActiveArtifactMeta | null): void {
  const changedPage = activeArtifactMeta?.pageId !== meta?.pageId || activeArtifactMeta?.pageVersion !== meta?.pageVersion;
  activeArtifactMeta = meta;
  if (changedPage) {
    livePatchState = null;
  }
  emitStudio();
}

export function getActiveArtifactMeta(): ActiveArtifactMeta | null {
  return activeArtifactMeta;
}

export function setClickyPenMode(enabled: boolean): void {
  penModeActive = enabled;
  emitStudio();
}

export function updateClickyStage(patch: Partial<ClickyExplorableStageState>): void {
  stageState = { ...stageState, ...patch };
  emitStudio();
}

export function closeClickyStage(): void {
  stageState = { ...stageState, open: false, loading: false };
  emitStudio();
}

export function openClickyWhiteNote(spec: ClickyWhiteNoteSpec, element?: ClickyElementContext | null): void {
  stageState = {
    ...stageState,
    open: true,
    tab: "white_note",
    loading: false,
    error: null,
    title: spec.title || "Feuille blanche",
    subtitle: spec.subtitle,
    caption: spec.caption,
    mode: "white_note",
    whiteNote: spec,
    element: element ?? selectedElementContext,
  };
  emitStudio();
}

export function setClickyLivePatch(next: ClickyLivePatchState | null): void {
  livePatchState = next;
  emitStudio();
}

/**
 * Given a viewport bounding box (from UserDraw freehand circle), finds the exact intersecting
 * semantic element inside the visible page iframe via master-board:clicky-inspect-rect.
 */
export function inspectIframeRect(
  viewportRect: { x: number; y: number; width: number; height: number },
  timeoutMs = 700,
): Promise<ClickyElementContext | null> {
  const frames = getVisiblePageFrames();
  if (frames.length === 0) return Promise.resolve(null);
  const frame = frames.find((f) => {
    const r = f.getBoundingClientRect();
    return viewportRect.x + viewportRect.width >= r.left && viewportRect.x <= r.right && viewportRect.y + viewportRect.height >= r.top && viewportRect.y <= r.bottom;
  }) ?? frames[0]!;
  const fr = frame.getBoundingClientRect();
  const localLeft = Math.max(0, viewportRect.x - fr.left);
  const localTop = Math.max(0, viewportRect.y - fr.top);
  const token = `clicky-insp-${++inspectSeq}-${Date.now()}`;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (el: ClickyElementContext | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(el);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || !event.data || event.data.type !== "master-board:clicky-inspected") return;
      if (event.data.token !== token) return;
      finish(event.data.ok && event.data.element ? (event.data.element as ClickyElementContext) : null);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    window.addEventListener("message", onMessage);
    try {
      frame.contentWindow?.postMessage(
        {
          type: "master-board:clicky-inspect-rect",
          token,
          left: localLeft,
          top: localTop,
          width: viewportRect.width,
          height: viewportRect.height,
        },
        "*",
      );
    } catch {
      finish(null);
    }
  });
}

/**
 * Applies a live DOM preview patch inside the active page iframe (lossless swap with Avant/Après toggle).
 */
export function applyLivePagePatchPreview(opts: {
  pageId: string;
  baseVersion: number;
  targetId?: string;
  domId?: string | null;
  quote?: string;
  patchHtml: string;
  mode: ClickyPatchMode;
  changeTitle: string;
  summary: string;
  noteId?: string;
}): Promise<{ ok: true; state: ClickyLivePatchState } | { ok: false; error: string }> {
  const frames = getVisiblePageFrames();
  if (frames.length === 0) {
    return Promise.resolve({ ok: false, error: "Aucune page ouverte pour appliquer le patch live." });
  }
  const frame = frames[0]!;
  // Revert any previous live preview first so we never nest previews
  if (livePatchState) {
    revertLivePagePatch(livePatchState.patchId);
  }
  const patchId = `patch-${++patchSeq}-${Date.now()}`;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: { ok: true; state: ClickyLivePatchState } | { ok: false; error: string }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(res);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || !event.data || event.data.type !== "master-board:clicky-patch-state") return;
      if (event.data.patchId !== patchId) return;
      if (!event.data.ok) {
        finish({ ok: false, error: String(event.data.error || "Échec du patch DOM preview") });
        return;
      }
      const next: ClickyLivePatchState = {
        patchId,
        pageId: opts.pageId,
        baseVersion: opts.baseVersion,
        targetId: typeof event.data.targetId === "string" ? event.data.targetId : opts.targetId,
        domId: typeof event.data.domId === "string" ? event.data.domId : (opts.domId ?? null),
        originalHtml: String(event.data.originalHtml || ""),
        originalText: String(event.data.originalText || ""),
        patchHtml: opts.patchHtml,
        mode: opts.mode,
        changeTitle: opts.changeTitle,
        summary: opts.summary,
        view: "after",
        committing: false,
        error: null,
        noteId: opts.noteId,
      };
      setClickyLivePatch(next);
      finish({ ok: true, state: next });
    };
    const timer = window.setTimeout(() => finish({ ok: false, error: "Timeout preview DOM dans la page" }), 1800);
    window.addEventListener("message", onMessage);
    try {
      frame.contentWindow?.postMessage(
        {
          type: "master-board:clicky-patch-preview",
          patchId,
          targetId: opts.targetId,
          domId: opts.domId ?? undefined,
          quote: opts.quote,
          mode: opts.mode,
          html: opts.patchHtml,
          summary: opts.changeTitle,
        },
        "*",
      );
    } catch {
      finish({ ok: false, error: "postMessage vers la page refusé" });
    }
  });
}

export function toggleLivePagePatchView(patchId: string, view: "before" | "after"): void {
  const frames = getVisiblePageFrames();
  for (const frame of frames) {
    try {
      frame.contentWindow?.postMessage({ type: "master-board:clicky-patch-toggle", patchId, view }, "*");
    } catch {
      // Ignore unloading frame
    }
  }
  if (livePatchState && livePatchState.patchId === patchId) {
    setClickyLivePatch({ ...livePatchState, view });
  }
}

export function revertLivePagePatch(patchId?: string): void {
  const id = patchId || livePatchState?.patchId;
  if (!id) return;
  const frames = getVisiblePageFrames();
  for (const frame of frames) {
    try {
      frame.contentWindow?.postMessage({ type: "master-board:clicky-patch-revert", patchId: id }, "*");
    } catch {
      // Ignore unloading frame
    }
  }
  if (livePatchState && livePatchState.patchId === id) {
    setClickyLivePatch(null);
  }
}

/* ── Clicky Living Paper reactive store ── */

export interface ClickyLivingPaperState {
  open: boolean;
  loading: boolean;
  error: string | null;
  spec: LivingPaperSpec | null;
  revision: number;
  provider?: string;
  model?: string;
  timingMs?: number;
}

let livingPaperState: ClickyLivingPaperState = {
  open: false,
  loading: false,
  error: null,
  spec: null,
  revision: 0,
};

const livingPaperListeners = new Set<() => void>();

function emitLivingPaper(): void {
  for (const fn of livingPaperListeners) {
    try {
      fn();
    } catch {
      // Ignore subscriber error
    }
  }
}

export function getLivingPaperSnapshot(): ClickyLivingPaperState {
  return livingPaperState;
}

export function subscribeLivingPaper(fn: () => void): () => void {
  livingPaperListeners.add(fn);
  return () => {
    livingPaperListeners.delete(fn);
  };
}

export function openLivingPaper(spec: LivingPaperSpec, meta?: { provider?: string; model?: string; timingMs?: number }): void {
  livingPaperState = {
    open: true,
    loading: false,
    error: null,
    spec,
    revision: livingPaperState.revision + 1,
    provider: meta?.provider,
    model: meta?.model,
    timingMs: meta?.timingMs,
  };
  emitLivingPaper();
}

export function setLivingPaperLoading(title: string, kicker?: string): void {
  livingPaperState = {
    open: true,
    loading: true,
    error: null,
    spec: {
      kicker: kicker || "living paper",
      title,
    },
    revision: livingPaperState.revision + 1,
  };
  emitLivingPaper();
}

export function setLivingPaperError(error: string): void {
  livingPaperState = {
    ...livingPaperState,
    open: true,
    loading: false,
    error,
    revision: livingPaperState.revision + 1,
  };
  emitLivingPaper();
}

export function closeLivingPaper(): void {
  if (!livingPaperState.open) return;
  livingPaperState = { ...livingPaperState, open: false, loading: false };
  emitLivingPaper();
}


/**
 * Applies a committed surgical block patch directly inside the open PageFrame iframe DOM
 * with ZERO page reload (returns true if patched in place, false if fallback reload is needed).
 */
export function applyCommittedPagePatchToFrame(
  event: Pick<PagePatchBroadcast, "domId" | "selector" | "heading" | "originalText" | "mode" | "patchHtml">,
  timeoutMs = 1200,
): Promise<boolean> {
  const frames = getVisiblePageFrames();
  if (frames.length === 0) return Promise.resolve(false);
  const frame = frames[0]!;
  const patchId = `committed-${++patchSeq}-${Date.now()}`;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(ok);
    };
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== frame.contentWindow || !ev.data || ev.data.type !== "master-board:committed-patch-result") return;
      if (ev.data.patchId !== patchId) return;
      finish(ev.data.ok === true);
    };
    const timer = window.setTimeout(() => finish(false), timeoutMs);
    window.addEventListener("message", onMessage);
    try {
      frame.contentWindow?.postMessage(
        {
          type: "master-board:apply-committed-patch",
          patchId,
          domId: event.domId ?? undefined,
          selector: event.selector ?? undefined,
          heading: event.heading ?? undefined,
          originalText: event.originalText ?? undefined,
          mode: event.mode,
          patchHtml: event.patchHtml,
        },
        "*",
      );
    } catch {
      finish(false);
    }
  });
}


/* ── Live Vision Viewport + Same-Origin Iframe Screenshotter (input_image for OpenAI Realtime) ── */

export interface LiveIframeState {
  activeControls: string[];
  visibleText: string;
  visibleImages: Array<{ alt: string; w: number; h: number }>;
}

export interface LiveScreenCapture {
  dataUrl: string;
  width: number;
  height: number;
  bytes: number;
  elapsedMs: number;
  fingerprint: string;
  iframeCount: number;
  imageCount: number;
  svgCount: number;
  iframeState?: LiveIframeState | null;
  pageImages?: Array<{ src: string; alt?: string }>;
}

let lastIframeCaptureCache: {
  route: string;
  ts: number;
  state: LiveIframeState;
  pageImages: Array<{ src: string; alt?: string }>;
} | null = null;

function requestIframeCaptureViaPostMessage(
  frame: HTMLIFrameElement,
  opts: { maxWidth: number; maxBytes: number; maxPageImages?: number },
): Promise<LiveScreenCapture | null> {
  return new Promise((resolve) => {
    const win = frame.contentWindow;
    if (!win) { resolve(null); return; }
    const fRect = frame.getBoundingClientRect();
    const vpW = Math.max(1, Math.round(window.innerWidth || 1280));
    const vpH = Math.max(1, Math.round(window.innerHeight || 800));
    const visTop = Math.max(0, fRect.top);
    const visBot = Math.min(vpH, fRect.bottom);
    const visH = Math.round(visBot - visTop);
    if (visH < 140 || fRect.width < 200) { resolve(null); return; }
    const viewTop = Math.max(0, Math.round(-fRect.top));
    const viewWidth = Math.max(240, Math.round(Math.min(fRect.width, vpW - Math.max(0, fRect.left))));
    const reqId = `mbcap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const t0 = performance.now();
    let settled = false;
    const finish = (val: LiveScreenCapture | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMsg);
      resolve(val);
    };
    const onMsg = (ev: MessageEvent) => {
      const d = ev.data;
      if (!d || d.type !== "master-board:clicky-capture-result" || d.reqId !== reqId) return;
      const activeControls = Array.isArray(d.activeControls) ? d.activeControls.filter((x: unknown): x is string => typeof x === "string") : [];
      const visibleText = typeof d.visibleText === "string" ? d.visibleText : "";
      const visibleImages = Array.isArray(d.visibleImages) ? d.visibleImages : [];
      const pageImages = Array.isArray(d.pageImages) ? d.pageImages : [];
      const iframeState: LiveIframeState = { activeControls, visibleText, visibleImages };
      lastIframeCaptureCache = {
        route: window.location.pathname + window.location.search,
        ts: Date.now(),
        state: iframeState,
        pageImages,
      };
      if (!d.ok || typeof d.dataUrl !== "string" || !d.dataUrl.startsWith("data:image/jpeg;base64,")) {
        finish(null);
        return;
      }
      finish({
        dataUrl: d.dataUrl,
        width: Number(d.width) || 0,
        height: Number(d.height) || 0,
        bytes: Number(d.bytes) || d.dataUrl.length,
        elapsedMs: Math.round(performance.now() - t0),
        fingerprint: typeof d.fingerprint === "string" ? d.fingerprint : "",
        iframeCount: 1,
        imageCount: Number(d.imageCount) || 0,
        svgCount: Number(d.svgCount) || 0,
        iframeState,
        pageImages,
      });
    };
    window.addEventListener("message", onMsg);
    const timer = window.setTimeout(() => finish(null), 1800);
    try {
      win.postMessage(
        {
          type: "master-board:clicky-capture",
          reqId,
          viewTop,
          viewHeight: visH,
          viewWidth,
          maxWidth: opts.maxWidth,
          maxBytes: opts.maxBytes,
          maxPageImages: opts.maxPageImages ?? 2,
        },
        "*",
      );
    } catch {
      finish(null);
    }
  });
}

const CAPTURE_SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "LINK",
  "META",
  "HEAD",
  "AUDIO",
  "VIDEO",
]);

function isCaptureColorTransparent(color: string | null | undefined): boolean {
  if (!color) return true;
  const c = color.trim().toLowerCase();
  return c === "transparent" || c === "rgba(0, 0, 0, 0)" || c === "rgba(0,0,0,0)";
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, rad);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function rasterizeInlineSvg(svg: SVGSVGElement, win: Window, width: number, height: number): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    try {
      const clone = svg.cloneNode(true) as SVGSVGElement;
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      clone.setAttribute("width", String(Math.max(1, Math.round(width))));
      clone.setAttribute("height", String(Math.max(1, Math.round(height))));
      if (!clone.getAttribute("viewBox")) {
        const vbW = Math.max(1, Math.round(svg.clientWidth || width));
        const vbH = Math.max(1, Math.round(svg.clientHeight || height));
        clone.setAttribute("viewBox", `0 0 ${vbW} ${vbH}`);
      }

      // Inline essential computed styles onto SVG graphics nodes so CSS classes/vars survive standalone serialization
      const origNodes = svg.querySelectorAll("path, rect, circle, ellipse, line, polyline, polygon, text, tspan");
      const cloneNodes = clone.querySelectorAll("path, rect, circle, ellipse, line, polyline, polygon, text, tspan");
      const count = Math.min(origNodes.length, cloneNodes.length, 240);
      for (let i = 0; i < count; i++) {
        const o = origNodes[i]!;
        const c = cloneNodes[i]!;
        const cs = win.getComputedStyle(o);
        if (cs.display === "none" || cs.visibility === "hidden") {
          c.setAttribute("display", "none");
          continue;
        }
        if (cs.fill && cs.fill !== "none") c.setAttribute("fill", cs.fill);
        else if (cs.fill === "none") c.setAttribute("fill", "none");
        if (cs.stroke && cs.stroke !== "none") c.setAttribute("stroke", cs.stroke);
        if (cs.strokeWidth && cs.strokeWidth !== "0px") c.setAttribute("stroke-width", cs.strokeWidth);
        if (cs.strokeDasharray && cs.strokeDasharray !== "none") c.setAttribute("stroke-dasharray", cs.strokeDasharray);
        if (cs.opacity && cs.opacity !== "1") c.setAttribute("opacity", cs.opacity);
        if (o.tagName.toLowerCase() === "text" || o.tagName.toLowerCase() === "tspan") {
          if (cs.fontSize) c.setAttribute("font-size", cs.fontSize);
          if (cs.fontWeight) c.setAttribute("font-weight", cs.fontWeight);
          if (cs.fontFamily) c.setAttribute("font-family", cs.fontFamily);
        }
      }

      const xml = new XMLSerializer().serializeToString(clone);
      // Skip SVGs that embed cross-origin http(s) <image> references that would taint canvas
      if (/<image[^>]+href=["']https?:\/\//i.test(xml)) {
        resolve(null);
        return;
      }
      const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
      const img = new Image();
      const timer = window.setTimeout(() => resolve(null), 350);
      img.onload = () => {
        window.clearTimeout(timer);
        resolve(img);
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
      img.src = dataUrl;
    } catch {
      resolve(null);
    }
  });
}

async function encodeJpegWithinBudget(canvas: HTMLCanvasElement, maxBytes: number): Promise<string | null> {
  for (const q of [0.72, 0.58, 0.46, 0.34, 0.25]) {
    try {
      const dataUrl = canvas.toDataURL("image/jpeg", q);
      if (dataUrl.startsWith("data:image/jpeg;base64,") && dataUrl.length <= maxBytes) {
        return dataUrl;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Captures what Owner is actually looking at right now — recursing straight into same-origin
 * iframe.pages-frame to paint real <img> photos (e.g. EO RGB + IR thermal), <canvas> figures,
 * inline <svg> bounding boxes/charts, active pills, and wrapped text onto a compact WebRTC-safe JPEG.
 */
export async function captureLiveBoardViewportJpeg(opts?: {
  maxWidth?: number;
  maxBytes?: number;
}): Promise<LiveScreenCapture | null> {
  if (typeof document === "undefined" || typeof window === "undefined" || !document.body) return null;
  const t0 = performance.now();
  const maxWidth = opts?.maxWidth ?? 820;
  const maxBytes = opts?.maxBytes ?? 54_000;

  const vpW = Math.max(1, Math.round(window.innerWidth || 1280));
  const vpH = Math.max(1, Math.round(window.innerHeight || 800));

  // Focus crop on the main reading pane / visible iframe so every JPEG pixel goes to content (not sidebar chrome)
  let cropX = 0;
  let cropY = 0;
  let cropW = vpW;
  let cropH = vpH;
  const activeFrame = getVisiblePageFrames()[0];
  // Sandboxed iframe.pages-frame cannot be read from parent DOM; capture directly inside the iframe via postMessage!
  if (activeFrame) {
    const iframeCap = await requestIframeCaptureViaPostMessage(activeFrame, { maxWidth, maxBytes, maxPageImages: 2 });
    if (iframeCap) return iframeCap;
  }
  const focusEl =
    activeFrame?.closest<HTMLElement>(".alibrary__reader, .doc-page, main") ||
    activeFrame ||
    document.querySelector<HTMLElement>("main, [role='main']");
  if (focusEl) {
    const r = focusEl.getBoundingClientRect();
    const x1 = Math.max(0, Math.floor(r.left));
    const y1 = Math.max(0, Math.floor(r.top));
    const x2 = Math.min(vpW, Math.ceil(r.right));
    const y2 = Math.min(vpH, Math.ceil(r.bottom));
    if (x2 - x1 >= 320 && y2 - y1 >= 240) {
      cropX = x1;
      cropY = y1;
      cropW = x2 - x1;
      cropH = y2 - y1;
    }
  }

  const scale = Math.min(1, maxWidth / Math.max(cropW, cropH));
  const outW = Math.max(1, Math.round(cropW * scale));
  const outH = Math.max(1, Math.round(cropH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-cropX, -cropY);

  const rootBg = window.getComputedStyle(document.body).backgroundColor;
  const htmlBg = window.getComputedStyle(document.documentElement).backgroundColor;
  ctx.fillStyle = !isCaptureColorTransparent(rootBg)
    ? rootBg
    : !isCaptureColorTransparent(htmlBg)
      ? htmlBg
      : "#FAF8F5";
  ctx.fillRect(cropX, cropY, cropW, cropH);

  let fingerprintAcc = `${window.location.pathname}|${cropX},${cropY},${cropW}x${cropH}`;
  let nodeBudget = 950;
  let iframeCount = 0;
  let imageCount = 0;
  let svgCount = 0;

  const paintSubtree = async (
    node: Node,
    doc: Document,
    win: Window,
    offsetX: number,
    offsetY: number,
    inheritedOpacity: number,
  ): Promise<void> => {
    if (nodeBudget <= 0) return;

    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.textContent ?? "";
      if (!raw.trim()) return;
      const parent = node.parentElement;
      if (!parent) return;
      const cs = win.getComputedStyle(parent);
      const fontSize = Math.max(8, Number.parseFloat(cs.fontSize) || 14);
      const text = raw.replace(/\s+/g, " ");

      ctx.save();
      ctx.globalAlpha = inheritedOpacity;
      ctx.font = `${cs.fontWeight || "400"} ${fontSize}px ${cs.fontFamily || "system-ui, -apple-system, sans-serif"}`;
      ctx.fillStyle = cs.color || "#1C1917";
      ctx.textBaseline = "top";
      try {
        const range = doc.createRange();
        range.selectNodeContents(node);
        const rects = range.getClientRects();
        if (rects.length <= 1) {
          const r = rects[0] ?? parent.getBoundingClientRect();
          const gx = r.left + offsetX;
          const gy = r.top + offsetY;
          if (r.width > 0 && r.height > 0 && gy + r.height >= cropY && gy <= cropY + cropH && gx + r.width >= cropX && gx <= cropX + cropW) {
            ctx.fillText(text.trim(), gx, gy + Math.max(0, (r.height - fontSize) * 0.4));
            fingerprintAcc += `|${Math.round(gx)},${Math.round(gy)}:${text.trim().slice(0, 14)}`;
          }
        } else {
          const words = text.trim().split(" ");
          let wi = 0;
          for (let li = 0; li < rects.length && wi < words.length; li++) {
            const lr = rects[li]!;
            const gx = lr.left + offsetX;
            const gy = lr.top + offsetY;
            if (gy + lr.height < cropY || gy > cropY + cropH || lr.width <= 1) continue;
            let line = words[wi++]!;
            while (wi < words.length) {
              const cand = `${line} ${words[wi]!}`;
              if (ctx.measureText(cand).width <= lr.width + 6 || li === rects.length - 1) {
                line = cand;
                wi++;
              } else break;
            }
            ctx.fillText(line, gx, gy + Math.max(0, (lr.height - fontSize) * 0.4));
          }
          fingerprintAcc += `|ml:${text.trim().slice(0, 14)}`;
        }
      } catch {
        // Ignore detached range errors
      }
      ctx.restore();
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (CAPTURE_SKIP_TAGS.has(el.tagName)) return;
    if (el.getAttribute("data-openclicky-ui") || el.getAttribute("data-mb-dom-ink")) return;
    if ((el as HTMLElement).hidden) return;

    const cs = win.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return;
    const op = Number.parseFloat(cs.opacity);
    if (Number.isFinite(op) && op <= 0.02) return;
    const nextOpacity = inheritedOpacity * (Number.isFinite(op) ? op : 1);

    const r = el.getBoundingClientRect();
    const gx = r.left + offsetX;
    const gy = r.top + offsetY;
    const isRoot = el === doc.body || el.tagName === "MAIN" || el.tagName === "SECTION" || el.tagName === "ARTICLE";

    if (!isRoot && r.width <= 0 && r.height <= 0 && cs.overflow === "hidden") return;
    if (
      !isRoot &&
      r.width > 0 &&
      r.height > 0 &&
      (gy + r.height < cropY - 6 || gy > cropY + cropH + 6 || gx + r.width < cropX - 6 || gx > cropX + cropW + 6)
    ) {
      return;
    }

    nodeBudget -= 1;

    // Recurse into same-origin <iframe> (La Régie PageFrame articles!)
    if (el.tagName === "IFRAME") {
      try {
        const frame = el as HTMLIFrameElement;
        const fDoc = frame.contentDocument;
        const fWin = frame.contentWindow;
        if (fDoc?.body && fWin) {
          iframeCount += 1;
          ctx.save();
          traceRoundedRect(ctx, gx, gy, r.width, r.height, 0);
          ctx.clip();
          const fBg = fWin.getComputedStyle(fDoc.body).backgroundColor;
          if (!isCaptureColorTransparent(fBg)) {
            ctx.fillStyle = fBg;
            ctx.fillRect(Math.max(gx, cropX), Math.max(gy, cropY), cropW, cropH);
          }
          await paintSubtree(fDoc.body, fDoc, fWin, gx, gy, nextOpacity);
          ctx.restore();
        }
      } catch {
        // Cross-origin iframe: skip safely
      }
      return;
    }

    // Draw box background & border
    if (r.width > 0.5 && r.height > 0.5) {
      const bg = cs.backgroundColor;
      const bw = Number.parseFloat(cs.borderTopWidth) || 0;
      const radius = Number.parseFloat(cs.borderTopLeftRadius) || 0;

      ctx.save();
      ctx.globalAlpha = nextOpacity;
      if (!isCaptureColorTransparent(bg)) {
        traceRoundedRect(ctx, gx, gy, r.width, r.height, radius);
        ctx.fillStyle = bg;
        ctx.fill();
      }
      if (bw > 0 && !isCaptureColorTransparent(cs.borderTopColor)) {
        traceRoundedRect(ctx, gx + bw / 2, gy + bw / 2, Math.max(0, r.width - bw), Math.max(0, r.height - bw), Math.max(0, radius - bw / 2));
        ctx.strokeStyle = cs.borderTopColor;
        ctx.lineWidth = bw;
        if (cs.borderTopStyle === "dashed") ctx.setLineDash([5, 3]);
        ctx.stroke();
      }

      // Draw real <img> (including data:image/... and same-origin images!)
      if (el.tagName === "IMG") {
        const img = el as HTMLImageElement;
        if (img.complete && img.naturalWidth > 0) {
          try {
            ctx.drawImage(img, gx, gy, r.width, r.height);
            imageCount += 1;
            fingerprintAcc += `|img:${Math.round(gx)},${Math.round(gy)},${img.naturalWidth}x${img.naturalHeight}`;
          } catch {
            // Skip cross-origin image to prevent canvas taint
          }
        }
      }

      // Draw live <canvas> elements (interactive figures, charts, crops!)
      if (el.tagName === "CANVAS") {
        const srcCanvas = el as HTMLCanvasElement;
        if (srcCanvas.width > 0 && srcCanvas.height > 0) {
          try {
            ctx.drawImage(srcCanvas, gx, gy, r.width, r.height);
            imageCount += 1;
            fingerprintAcc += `|cv:${Math.round(gx)},${Math.round(gy)},${srcCanvas.width}x${srcCanvas.height}`;
          } catch {
            // Skip tainted canvas
          }
        }
      }
      ctx.restore();
    }

    // Rasterize inline <svg> (bounding boxes #1..#5 FP, charts, diagrams!)
    if (el.tagName.toLowerCase() === "svg") {
      if (r.width >= 20 && r.height >= 20) {
        const svgImg = await rasterizeInlineSvg(el as unknown as SVGSVGElement, win, r.width, r.height);
        if (svgImg) {
          try {
            ctx.save();
            ctx.globalAlpha = nextOpacity;
            ctx.drawImage(svgImg, gx, gy, r.width, r.height);
            ctx.restore();
            svgCount += 1;
            fingerprintAcc += `|svg:${Math.round(gx)},${Math.round(gy)},${Math.round(r.width)}x${Math.round(r.height)}`;
          } catch {
            // Ignore
          }
        }
      }
      return;
    }

    const clip = (cs.overflow === "hidden" || cs.overflowY === "auto" || cs.overflowY === "scroll") && r.width > 0 && r.height > 0 && el !== doc.body;
    if (clip) {
      ctx.save();
      traceRoundedRect(ctx, gx, gy, r.width, r.height, Number.parseFloat(cs.borderTopLeftRadius) || 0);
      ctx.clip();
      for (const child of Array.from(el.childNodes)) {
        await paintSubtree(child, doc, win, offsetX, offsetY, nextOpacity);
      }
      ctx.restore();
    } else {
      for (const child of Array.from(el.childNodes)) {
        await paintSubtree(child, doc, win, offsetX, offsetY, nextOpacity);
      }
    }
  };

  await paintSubtree(document.body, document, window, 0, 0, 1);
  ctx.restore();

  const dataUrl = await encodeJpegWithinBudget(canvas, maxBytes);
  if (!dataUrl) return null;

  let hash = 2166136261;
  for (let i = 0; i < fingerprintAcc.length; i++) {
    hash ^= fingerprintAcc.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  return {
    dataUrl,
    width: outW,
    height: outH,
    bytes: dataUrl.length,
    elapsedMs: Math.round(performance.now() - t0),
    fingerprint: (hash >>> 0).toString(36),
    iframeCount,
    imageCount,
    svgCount,
  };
}

/**
 * Extracts what is CURRENTLY visible & selected inside the open PageFrame iframe
 * (active step/pill buttons, live interactive caption updated by JS, and visible text in viewport).
 */
export function extractLiveIframeState(): {
  activeControls: string[];
  visibleText: string;
  visibleImages: Array<{ alt: string; w: number; h: number }>;
} | null {
  const frames = getVisiblePageFrames();
  if (frames.length === 0) return null;
  const frame = frames[0]!;
  try {
    const fDoc = frame.contentDocument;
    if (!fDoc?.body) {
      const routeNow = window.location.pathname + window.location.search;
      if (lastIframeCaptureCache && lastIframeCaptureCache.route === routeNow && Date.now() - lastIframeCaptureCache.ts < 60_000) {
        return lastIframeCaptureCache.state;
      }
      return null;
    }
    const fRect = frame.getBoundingClientRect();
    const vpH = window.innerHeight || 800;

    const activeControls: string[] = [];
    const seenCtrl = new Set<string>();
    const ctrlCandidates = fDoc.querySelectorAll<HTMLElement>(
      "button[aria-pressed='true'], button[aria-selected='true'], [role='tab'][aria-selected='true'], button.active, button.is-active, .pill-btn.active",
    );
    for (const btn of ctrlCandidates) {
      const r = btn.getBoundingClientRect();
      const vy = fRect.top + r.top;
      if (vy + r.height < -80 || vy > vpH + 120) continue;
      const t = (btn.innerText || btn.textContent || "").replace(/\s+/g, " ").trim();
      if (t && !seenCtrl.has(t)) {
        seenCtrl.add(t);
        activeControls.push(t.slice(0, 60));
      }
    }

    const lines: string[] = [];
    const seenLine = new Set<string>();
    const blocks = fDoc.querySelectorAll<HTMLElement>("h1, h2, h3, h4, p, figcaption, li, [data-mb-state], .caption, .note, .detail, .callout");
    for (const el of blocks) {
      const r = el.getBoundingClientRect();
      const vy = fRect.top + r.top;
      if (r.height <= 0 || vy + r.height < 0 || vy > vpH) continue;
      const t = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (!t || t.length < 3 || seenLine.has(t)) continue;
      seenLine.add(t);
      lines.push(t.slice(0, 260));
      if (lines.length >= 16) break;
    }

    const visibleImages: Array<{ alt: string; w: number; h: number }> = [];
    for (const img of Array.from(fDoc.querySelectorAll<HTMLImageElement>("img"))) {
      const r = img.getBoundingClientRect();
      const vy = fRect.top + r.top;
      if (r.width < 60 || r.height < 50 || vy + r.height < 0 || vy > vpH) continue;
      visibleImages.push({
        alt: (img.alt || "image").slice(0, 120),
        w: Math.round(img.naturalWidth || r.width),
        h: Math.round(img.naturalHeight || r.height),
      });
    }

    return {
      activeControls: activeControls.slice(0, 8),
      visibleText: lines.join("\n").slice(0, 1_800),
      visibleImages: visibleImages.slice(0, 4),
    };
  } catch {
    const routeNow = window.location.pathname + window.location.search;
    if (lastIframeCaptureCache && lastIframeCaptureCache.route === routeNow && Date.now() - lastIframeCaptureCache.ts < 60_000) {
      return lastIframeCaptureCache.state;
    }
    return null;
  }
}

/**
 * Extracts real <img> images currently visible on Owner’s open page (iframe or main DOM)
 * so Living Paper can display the page’s own real photos instead of empty placeholders.
 */
export function extractVisiblePageImages(maxCount = 2): Array<{ src: string; alt?: string }> {
  if (typeof document === "undefined") return [];
  const results: Array<{ src: string; alt?: string }> = [];
  const seen = new Set<string>();
  const vpH = window.innerHeight || 800;

  const collectFromDoc = (doc: Document, offsetY: number) => {
    for (const img of Array.from(doc.querySelectorAll<HTMLImageElement>("img"))) {
      if (results.length >= maxCount) break;
      if (!img.complete || img.naturalWidth < 90 || img.naturalHeight < 70) continue;
      const r = img.getBoundingClientRect();
      const vy = r.top + offsetY;
      if (vy + r.height < -200 || vy > vpH + 200) continue;
      const src = img.getAttribute("src") || img.src || "";
      if (!src || seen.has(src)) continue;
      // Only pass same-origin URLs or compact data URLs (< 240 KB)
      if (src.startsWith("/") || src.startsWith(window.location.origin) || (src.startsWith("data:image/") && src.length <= 240_000)) {
        seen.add(src);
        results.push({ src, alt: (img.alt || "").trim().slice(0, 140) || undefined });
      }
    }
  };

  for (const frame of getVisiblePageFrames()) {
    try {
      if (frame.contentDocument) {
        collectFromDoc(frame.contentDocument, frame.getBoundingClientRect().top);
      }
    } catch {
      // Skip
    }
  }
  const routeNow = window.location.pathname + window.location.search;
  if (results.length < maxCount && lastIframeCaptureCache && lastIframeCaptureCache.route === routeNow && Date.now() - lastIframeCaptureCache.ts < 60_000) {
    for (const img of lastIframeCaptureCache.pageImages) {
      if (results.length >= maxCount) break;
      if (img.src && !seen.has(img.src)) {
        seen.add(img.src);
        results.push(img);
      }
    }
  }
  if (results.length < maxCount) {
    collectFromDoc(document, 0);
  }
  return results;
}

export interface PageInteractResult {
  ok: boolean;
  clickedLabel?: string;
  activeControls?: string[];
  visibleText?: string;
}

/**
 * Clicks an interactive button, tab, or candidate selector (e.g. "#5 Leurre", "Étape 2")
 * inside the active sandboxed iframe.pages-frame (or main DOM), smoothly scrolls it into view,
 * and returns the freshly updated live page state.
 */
export async function interactWithPageControl(label: string): Promise<PageInteractResult> {
  const trimmed = label.trim();
  if (!trimmed || typeof window === "undefined") return { ok: false };

  const frames = getVisiblePageFrames();
  if (frames.length > 0) {
    const frame = frames[0]!;
    const win = frame.contentWindow;
    if (win) {
      const iframeRes = await new Promise<PageInteractResult & { top?: number }>((resolve) => {
        const reqId = `mbint-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        let settled = false;
        const finish = (v: PageInteractResult & { top?: number }) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          window.removeEventListener("message", onMsg);
          resolve(v);
        };
        const onMsg = (ev: MessageEvent) => {
          const d = ev.data;
          if (!d || d.type !== "master-board:clicky-interact-result" || d.reqId !== reqId) return;
          if (d.ok) {
            const activeControls = Array.isArray(d.activeControls) ? d.activeControls.filter((x: unknown): x is string => typeof x === "string") : [];
            const visibleText = typeof d.visibleText === "string" ? d.visibleText : "";
            const routeNow = window.location.pathname + window.location.search;
            if (lastIframeCaptureCache && lastIframeCaptureCache.route === routeNow) {
              lastIframeCaptureCache = {
                ...lastIframeCaptureCache,
                ts: Date.now(),
                state: {
                  ...lastIframeCaptureCache.state,
                  activeControls,
                  visibleText: visibleText || lastIframeCaptureCache.state.visibleText,
                },
              };
            }
            finish({
              ok: true,
              clickedLabel: typeof d.clickedLabel === "string" ? d.clickedLabel : trimmed,
              activeControls,
              visibleText,
              top: typeof d.top === "number" ? d.top : undefined,
            });
          } else {
            finish({ ok: false });
          }
        };
        window.addEventListener("message", onMsg);
        const timer = window.setTimeout(() => finish({ ok: false }), 1300);
        try {
          win.postMessage({ type: "master-board:clicky-interact", reqId, label: trimmed }, "*");
        } catch {
          finish({ ok: false });
        }
      });
      if (iframeRes.ok) {
        // Smoothly bring the clicked control into view if off-screen
        if (typeof iframeRes.top === "number") {
          const fRect = frame.getBoundingClientRect();
          const vpY = fRect.top + iframeRes.top;
          const vpH = window.innerHeight || 800;
          if (vpY < 60 || vpY > vpH - 80) {
            let p: HTMLElement | null = frame.parentElement;
            let scrolled = false;
            while (p && p !== document.body) {
              const cs = getComputedStyle(p);
              if ((cs.overflowY === "auto" || cs.overflowY === "scroll") && p.scrollHeight > p.clientHeight + 20) {
                const desired = Math.max(0, p.scrollTop + vpY - Math.round(vpH * 0.42));
                p.scrollTo({ top: desired, behavior: "smooth" });
                scrolled = true;
                break;
              }
              p = p.parentElement;
            }
            if (!scrolled) {
              window.scrollTo({ top: Math.max(0, window.scrollY + vpY - Math.round(vpH * 0.42)), behavior: "smooth" });
            }
          }
        }
        return {
          ok: true,
          clickedLabel: iframeRes.clickedLabel,
          activeControls: iframeRes.activeControls,
          visibleText: iframeRes.visibleText,
        };
      }
    }
  }

  // Fallback: main DOM buttons / tabs (skipping Clicky HUD & navigation sidebar)
  const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const want = fold(trimmed);
  const cands = Array.from(document.querySelectorAll<HTMLElement>("main button, main [role='tab'], main [role='button'], [role='main'] button"));
  let best: HTMLElement | null = null;
  let bestScore = 0;
  for (const el of cands) {
    if (el.closest("#leclicky-web-hud, [data-clicky-studio], [data-clicky-living-paper]")) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const txt = fold(el.innerText || el.textContent || el.getAttribute("aria-label") || "");
    if (!txt) continue;
    const sc = txt === want ? 100 : txt.includes(want) ? 80 : want.includes(txt) && txt.length >= 3 ? 60 : 0;
    if (sc > bestScore) { bestScore = sc; best = el; }
  }
  if (!best) return { ok: false };
  best.scrollIntoView({ behavior: "smooth", block: "center" });
  const clickedText = (best.innerText || best.textContent || trimmed).trim().slice(0, 80);
  showClickySpotlightChoreo(best.getBoundingClientRect(), { label: clickedText });
  best.click();
  return { ok: true, clickedLabel: clickedText };
}

/* ── 100x Deterministic Guide Targeting & Visible Click-then-Explain Choreography ── */

let choreoStepSeq = 0;
const choreoTimers = new Set<ReturnType<typeof setTimeout>>();

function scheduleChoreoTimer(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
  const id = setTimeout(() => {
    choreoTimers.delete(id);
    fn();
  }, ms);
  choreoTimers.add(id);
  return id;
}

export function clearClickyChoreo(): void {
  for (const id of choreoTimers) clearTimeout(id);
  choreoTimers.clear();
  if (typeof document === "undefined") return;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-mb-clicky-choreo]"))) {
    el.remove();
  }
}

function clearExpiredChoreoNodes(): void {
  clearClickyChoreo();
}

function foldGuideText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

const GUIDE_ID_ALIASES: Record<string, string[]> = {
  today: ["nav-today"],
  "aujourd'hui": ["nav-today"],
  aujourdhui: ["nav-today"],
  accueil: ["nav-today"],
  home: ["nav-today"],
  inbox: ["nav-inbox"],
  boite: ["nav-inbox"],
  questions: ["nav-inbox"],
  work: ["nav-work", "nav-work-board"],
  "work board": ["nav-work-board", "nav-work"],
  "work-board": ["nav-work-board", "nav-work"],
  tickets: ["nav-work", "nav-work-board"],
  taches: ["nav-work", "nav-work-board"],
  library: ["nav-library"],
  bibliotheque: ["nav-library"],
  agents: ["nav-agents"],
  calendar: ["nav-calendar"],
  calendrier: ["nav-calendar"],
  agenda: ["nav-calendar"],
  learn: ["nav-learn"],
  apprendre: ["nav-learn"],
  cours: ["nav-learn"],
  workflows: ["nav-workflows"],
  notes: ["nav-notes"],
  search: ["search-trigger"],
  rechercher: ["search-trigger"],
  recherche: ["search-trigger"],
  clicky: ["clicky-launcher"],
  "collapse sidebar": ["sidebar-collapse"],
  "replier barre": ["sidebar-collapse"],
  "customize sidebar": ["sidebar-customize"],
  "personnaliser barre": ["sidebar-customize"],
  nouveau: ["nouveau-bell"],
  notifications: ["nouveau-bell"],
  bell: ["nouveau-bell"],
  cloche: ["nouveau-bell"],
  "side channel": ["t3-side-channel-toggle"],
  "new page": ["new-page"],
  "nouvelle page": ["new-page"],
  "new task": ["new-task"],
  "nouvelle tache": ["new-task"],
  "new note": ["new-note"],
  "nouvelle note": ["new-note"],
  graph: ["open-knowledge-graph"],
  graphe: ["open-knowledge-graph"],
  "knowledge graph": ["open-knowledge-graph"],
  "graphe de connaissances": ["open-knowledge-graph"],
};

const CHROME_EXCLUSION_SELECTOR = "[data-openclicky-ui], .oc-hud-root, .clicky-stage, [data-clicky-chat], [data-mb-clicky-choreo]";

function isElementVisibleForGuide(el: HTMLElement): boolean {
  if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
  if (typeof el.getBoundingClientRect === "function") {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
  }
  return true;
}

function matchesScope(el: HTMLElement, scope: "any" | "nav" | "content"): boolean {
  if (scope === "any") return true;
  const inNav = Boolean(el.closest("nav, aside, header, [role='navigation']"));
  return scope === "nav" ? inNav : !inNav;
}

export interface VisibleGuideTarget {
  id: string;
  label: string;
  tag: string;
  href?: string;
  current?: boolean;
}

/**
 * Deterministic target resolver for Clicky UI actions (`click_ui`, `click_and_explain`):
 * 1) Exact `[data-guide-id]` match (folded)
 * 2) Fuzzy alias & token match across `[data-guide-id]` attributes
 * 3) Fallback to `@leclicky/web`'s `resolveTargetElement`, aria-label, visible text, href, or CSS selector.
 */
export function resolveGuideTarget(
  target: string,
  opts: { scope?: "any" | "nav" | "content"; root?: ParentNode } = {},
): HTMLElement | null {
  const trimmed = target.trim();
  if (!trimmed || typeof document === "undefined") return null;
  const root = opts.root ?? document;
  const scope = opts.scope ?? "any";
  const want = foldGuideText(trimmed);
  const wantSlug = want.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

  const guideEls = Array.from(root.querySelectorAll<HTMLElement>("[data-guide-id]")).filter(
    (el) => !el.closest(CHROME_EXCLUSION_SELECTOR) && isElementVisibleForGuide(el),
  );

  // 1. Exact data-guide-id match (preferring requested scope)
  let exactFallback: HTMLElement | null = null;
  for (const el of guideEls) {
    const gid = foldGuideText(el.getAttribute("data-guide-id") || "");
    if (gid === want || (wantSlug && gid === wantSlug)) {
      if (matchesScope(el, scope)) return el;
      if (!exactFallback) exactFallback = el;
    }
  }
  if (exactFallback) return exactFallback;

  // 2. Fuzzy alias table match on data-guide-id
  const aliasIds = GUIDE_ID_ALIASES[want] ?? GUIDE_ID_ALIASES[wantSlug] ?? [];
  for (const aliasId of aliasIds) {
    const hit = guideEls.find((el) => foldGuideText(el.getAttribute("data-guide-id") || "") === aliasId);
    if (hit) return hit;
  }

  // 2b. Fuzzy token/prefix match across data-guide-id
  let bestGuideEl: HTMLElement | null = null;
  let bestGuideScore = 0;
  const wantTokens = wantSlug.split("-").filter((tok) => tok.length >= 2);
  for (const el of guideEls) {
    const gid = foldGuideText(el.getAttribute("data-guide-id") || "");
    if (!gid) continue;
    const scopeBonus = matchesScope(el, scope) ? 10 : 0;
    let sc = 0;
    if (wantSlug && (gid.endsWith(`-${wantSlug}`) || gid.startsWith(`${wantSlug}-`))) sc = 96 + scopeBonus;
    else if (wantSlug && gid.includes(wantSlug)) sc = 86 + scopeBonus;
    else if (wantTokens.length >= 2) {
      const gidTokens = new Set(gid.split("-"));
      const hits = wantTokens.filter((tok) => gidTokens.has(tok)).length;
      if (hits === wantTokens.length) sc = 84 + scopeBonus;
      else if (hits > 0 && hits / wantTokens.length >= 0.65) sc = 72 + scopeBonus;
    }
    if (sc > bestGuideScore) {
      bestGuideScore = sc;
      bestGuideEl = el;
    }
  }
  if (bestGuideEl && bestGuideScore >= 72) return bestGuideEl;

  // 3. Fallback: @leclicky/web resolveTargetElement (only when scanning document)
  if (root === document) {
    try {
      const direct = resolveTargetElement(trimmed);
      if (direct instanceof HTMLElement && !direct.closest(CHROME_EXCLUSION_SELECTOR) && isElementVisibleForGuide(direct)) {
        return direct;
      }
    } catch {
      // Ignore selector error
    }
  }

  // 4. Fallback: aria-label, title, visible text, href across interactive elements
  const selector =
    scope === "nav"
      ? "nav a, nav button, aside a, aside button, header a, header button, [role='navigation'] a, [role='navigation'] button"
      : scope === "content"
        ? "main a, main button, main [role='button'], main [role='tab'], main summary, [role='main'] a, [role='main'] button"
        : "a, button, [role='button'], [role='tab'], [role='menuitem'], summary, [data-guide-id], [data-anchor]";
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(selector));
  let bestEl: HTMLElement | null = null;
  let bestScore = 0;
  for (const el of candidates) {
    if (el.closest(CHROME_EXCLUSION_SELECTOR) || !isElementVisibleForGuide(el)) continue;
    const guideId = foldGuideText(el.getAttribute("data-guide-id") || el.getAttribute("data-anchor") || "");
    const aria = foldGuideText(el.getAttribute("aria-label") || el.getAttribute("title") || "");
    const txt = foldGuideText(el.innerText || el.textContent || "");
    const href = foldGuideText(el.getAttribute("href") || "");
    const hay = [guideId, txt, aria].filter(Boolean);
    let sc = 0;
    if (guideId && guideId === want) sc = 120;
    else if (txt === want || aria === want) sc = 110;
    else if (href && (href === want || href === `/${want}`)) sc = 105;
    else if (hay.some((h) => h.startsWith(want))) sc = 92;
    else if (hay.some((h) => h.includes(want))) sc = 80;
    else if (txt.length >= 3 && want.includes(txt)) sc = 64;
    if (sc > bestScore) {
      bestScore = sc;
      bestEl = el;
    }
  }
  if (bestEl) return bestEl;

  // 5. Safe CSS selector fallback (e.g. `#some-id` or `.some-btn`)
  if (/^[#.[a-zA-Z]/.test(trimmed) && !/\s{2,}/.test(trimmed)) {
    try {
      const cssHit = root.querySelector<HTMLElement>(trimmed);
      if (cssHit && !cssHit.closest(CHROME_EXCLUSION_SELECTOR) && isElementVisibleForGuide(cssHit)) {
        return cssHit;
      }
    } catch {
      // Invalid CSS selector — ignore
    }
  }

  return null;
}

/**
 * Lists visible `[data-guide-id]` controls on the active screen (capped to top 35 controls)
 * so Clicky's live DOM snapshot stays compact (~1.5 KB) and deterministic.
 */
export function listVisibleGuideTargets(
  opts: { maxItems?: number; root?: ParentNode } = {},
): VisibleGuideTarget[] {
  if (typeof document === "undefined") return [];
  const root = opts.root ?? document;
  const maxItems = Math.max(1, Math.min(60, opts.maxItems ?? 35));
  const seen = new Set<string>();
  const targets: VisibleGuideTarget[] = [];

  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-guide-id]"))) {
    if (targets.length >= maxItems) break;
    if (el.closest(CHROME_EXCLUSION_SELECTOR) || !isElementVisibleForGuide(el)) continue;
    const id = (el.getAttribute("data-guide-id") || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = (
      el.getAttribute("aria-label") ||
      el.getAttribute("title") ||
      el.innerText ||
      el.textContent ||
      id
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 48);
    const href = el.getAttribute("href") || undefined;
    const current = el.getAttribute("aria-current") === "page" || el.classList.contains("is-current") || undefined;
    targets.push({
      id,
      label: label || id,
      tag: el.tagName.toLowerCase(),
      ...(href ? { href } : {}),
      ...(current ? { current: true } : {}),
    });
  }

  return targets;
}

/** Formats visible `data-guide-id` controls into a compact prompt block (capped at ~1.5 KB). */
export function formatVisibleGuideTargetsForPrompt(
  opts: { maxItems?: number; maxChars?: number; root?: ParentNode } = {},
): string {
  const maxChars = opts.maxChars ?? 1500;
  const targets = listVisibleGuideTargets({ maxItems: opts.maxItems ?? 35, root: opts.root });
  if (targets.length === 0) return "";
  const lines: string[] = [];
  let len = 0;
  for (const t of targets) {
    const line = `- [${t.id}] ${t.label}${t.current ? " (actif)" : ""}${t.href ? ` → ${t.href}` : ""}`;
    if (len + line.length + 1 > maxChars) break;
    lines.push(line);
    len += line.length + 1;
  }
  return lines.join("\n");
}

export function showClickySpotlightChoreo(
  rect: { left: number; top: number; width: number; height: number },
  opts: { label: string; reason?: string; stepNumber?: number; stepLabel?: string; lingerMs?: number } = { label: "" },
): void {
  if (typeof document === "undefined" || !document.body) return;
  clearExpiredChoreoNodes();

  const pad = 6;
  const left = Math.max(4, Math.round(rect.left - pad));
  const top = Math.max(4, Math.round(rect.top - pad));
  const width = Math.max(24, Math.round(rect.width + pad * 2));
  const height = Math.max(24, Math.round(rect.height + pad * 2));
  const cx = left + width / 2;
  const cy = top + height / 2;
  const lingerMs = opts.lingerMs ?? 1650;
  const stepNum = opts.stepNumber ?? ((++choreoStepSeq - 1) % 9) + 1;

  // Move live ghost cursor if WebRTC guide overlay is mounted
  try {
    activeGuide?.overlay.moveCursorTo(cx, cy, { label: opts.label.slice(0, 32), lingerMs: Math.min(lingerMs, 1500) });
  } catch {
    // Optional overlay cursor
  }

  const ring = document.createElement("div");
  ring.className = "clicky-choreo-ring";
  ring.setAttribute("data-mb-clicky-choreo", "ring");
  ring.setAttribute("data-openclicky-ui", "1");
  ring.setAttribute("aria-hidden", "true");
  ring.style.left = `${left}px`;
  ring.style.top = `${top}px`;
  ring.style.width = `${width}px`;
  ring.style.height = `${height}px`;
  document.body.appendChild(ring);

  const badge = document.createElement("div");
  badge.className = "clicky-choreo-badge";
  badge.setAttribute("data-mb-clicky-choreo", "badge");
  badge.setAttribute("data-openclicky-ui", "1");
  badge.setAttribute("role", "status");
  const numEl = document.createElement("span");
  numEl.className = "clicky-choreo-badge__num";
  numEl.textContent = opts.stepLabel?.trim().slice(0, 8) || String(stepNum);
  const textWrap = document.createElement("span");
  textWrap.className = "clicky-choreo-badge__text";
  const labelEl = document.createElement("strong");
  labelEl.textContent = (opts.label || "Action").slice(0, 44);
  textWrap.appendChild(labelEl);
  if (opts.reason?.trim()) {
    const reasonEl = document.createElement("span");
    reasonEl.className = "clicky-choreo-badge__reason";
    reasonEl.textContent = opts.reason.trim().slice(0, 68);
    textWrap.appendChild(reasonEl);
  }
  badge.appendChild(numEl);
  badge.appendChild(textWrap);

  const vpW = typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
  const vpH = typeof window !== "undefined" ? window.innerHeight || 800 : 800;
  const placeBelow = top < 58 && top + height + 54 < vpH;
  const badgeTop = placeBelow ? top + height + 10 : Math.max(10, top - 42);
  const badgeLeft = Math.max(12, Math.min(vpW - 260, left));
  badge.style.left = `${badgeLeft}px`;
  badge.style.top = `${badgeTop}px`;
  document.body.appendChild(badge);

  scheduleChoreoTimer(() => {
    ring.classList.add("is-fading");
    badge.classList.add("is-fading");
    scheduleChoreoTimer(() => {
      ring.remove();
      badge.remove();
    }, 260);
  }, lingerMs);
}

export function showClickyChoreoToast(label: string, reason?: string, lingerMs = 1750): void {
  if (typeof document === "undefined" || !document.body) return;
  clearExpiredChoreoNodes();

  const toast = document.createElement("div");
  toast.className = "clicky-choreo-toast";
  toast.setAttribute("data-mb-clicky-choreo", "toast");
  toast.setAttribute("data-openclicky-ui", "1");
  toast.setAttribute("role", "status");

  const dot = document.createElement("span");
  dot.className = "clicky-choreo-toast__dot";
  const labelEl = document.createElement("strong");
  labelEl.textContent = `Clicky → ${label.slice(0, 56)}`;
  toast.appendChild(dot);
  toast.appendChild(labelEl);
  if (reason?.trim()) {
    const reasonEl = document.createElement("span");
    reasonEl.className = "clicky-choreo-toast__reason";
    reasonEl.textContent = reason.trim().slice(0, 80);
    toast.appendChild(reasonEl);
  }
  document.body.appendChild(toast);

  scheduleChoreoTimer(() => {
    toast.classList.add("is-fading");
    scheduleChoreoTimer(() => toast.remove(), 260);
  }, lingerMs);
}

export interface ChoreoClickResult {
  ok: boolean;
  guideId?: string | null;
  clickedLabel?: string;
  tag?: string;
  href?: string | null;
  routeBefore?: string;
  routeAfter?: string;
  via?: "dom" | "iframe";
  activeControls?: string[];
  visibleText?: string;
  error?: string;
}

/**
 * Visible Click-then-Explain choreography:
 * 1) Resolves target via deterministic `data-guide-id` (exact/alias) first, then aria/text/CSS/iframe
 * 2) Scrolls it into view & paints an unmistakable pulsing spotlight ring + step badge BEFORE clicking
 * 3) Waits a brief beat so Owner tracks the move, fires the click, and cleans up timers cleanly
 */
export async function choreographClickAndExplain(
  target: string,
  opts: { reason?: string; scope?: "any" | "nav" | "content"; stepNumber?: number; stepLabel?: string; delayMs?: number } = {},
): Promise<ChoreoClickResult> {
  const trimmed = target.trim();
  if (!trimmed || typeof document === "undefined") {
    return { ok: false, error: "target est requis." };
  }
  const routeBefore = typeof window !== "undefined" ? window.location.pathname + window.location.search : "/";
  const scope = opts.scope ?? "any";
  const delayMs = opts.delayMs ?? 210;

  const matchedEl = resolveGuideTarget(trimmed, { scope });

  if (matchedEl) {
    if (typeof matchedEl.scrollIntoView === "function") {
      matchedEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    const guideId = matchedEl.getAttribute("data-guide-id");
    const clickedLabel = (
      matchedEl.getAttribute("aria-label") ||
      matchedEl.innerText ||
      matchedEl.textContent ||
      guideId ||
      trimmed
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    const rect = matchedEl.getBoundingClientRect();
    showClickySpotlightChoreo(rect, {
      label: clickedLabel,
      reason: opts.reason,
      stepNumber: opts.stepNumber,
      stepLabel: opts.stepLabel,
    });
    if (delayMs > 0) {
      await new Promise<void>((resolve) => {
        scheduleChoreoTimer(resolve, delayMs);
      });
    }
    matchedEl.click();
    const routeAfter = typeof window !== "undefined" ? window.location.pathname + window.location.search : "/";
    return {
      ok: true,
      guideId,
      clickedLabel,
      tag: matchedEl.tagName.toLowerCase(),
      href: matchedEl.getAttribute("href"),
      routeBefore,
      routeAfter,
      via: "dom",
    };
  }

  // Fallback: interactive controls inside sandboxed HTML page iframe
  if (scope !== "nav") {
    const iframeRes = await interactWithPageControl(trimmed);
    if (iframeRes.ok) {
      showClickyChoreoToast(iframeRes.clickedLabel || trimmed, opts.reason);
      return {
        ok: true,
        clickedLabel: iframeRes.clickedLabel || trimmed,
        routeBefore,
        routeAfter: typeof window !== "undefined" ? window.location.pathname + window.location.search : "/",
        via: "iframe",
        activeControls: iframeRes.activeControls,
        visibleText: iframeRes.visibleText,
      };
    }
  }

  return { ok: false, error: `Élément cliquable « ${trimmed} » introuvable sur l’écran actuel.` };
}

/**
 * Highlights a matching visible link (or displays a floating choreography badge) BEFORE
 * navigating to `url`, so Owner sees and follows every page jump.
 */
export async function choreographNavigateTo(
  url: string,
  navigateFn: (to: string) => void,
  opts: { title?: string; reason?: string; delayMs?: number } = {},
): Promise<{ navigated: boolean; highlightedLink: boolean }> {
  const cleanUrl = url.trim();
  if (!cleanUrl) return { navigated: false, highlightedLink: false };
  const delayMs = opts.delayMs ?? 190;
  const label = opts.title?.trim() || cleanUrl;

  if (typeof document !== "undefined") {
    const basePath = cleanUrl.split("?")[0] || cleanUrl;
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"));
    let matchLink: HTMLAnchorElement | null = null;
    for (const a of links) {
      if (a.closest("[data-openclicky-ui], .oc-hud-root, [data-clicky-chat]")) continue;
      const href = a.getAttribute("href") || "";
      if (href === cleanUrl || href === basePath) {
        const r = a.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          matchLink = a;
          break;
        }
      }
    }
    if (matchLink) {
      showClickySpotlightChoreo(matchLink.getBoundingClientRect(), {
        label,
        reason: opts.reason,
      });
      if (delayMs > 0) {
        await new Promise((r) => window.setTimeout(r, delayMs));
      }
      navigateFn(cleanUrl);
      return { navigated: true, highlightedLink: true };
    }
    showClickyChoreoToast(label, opts.reason);
  }

  navigateFn(cleanUrl);
  return { navigated: true, highlightedLink: false };
}
