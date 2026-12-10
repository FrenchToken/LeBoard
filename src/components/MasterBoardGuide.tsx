import { useEffect, useRef } from "react";
import {
  formatSnapshotForPrompt,
  mountWebGuide,
  resolveTargetElement,
  type FocusItemSpec,
  type MountedWebGuide,
} from "@leclicky/web";
import {
  matchesVoiceQuote,
  type ClickyExplorableMode,
  type ClickyPatchMode,
  type ClickyVoiceModel,
  type ClickyWhiteNoteSpec,
  type LeClickyToolName,
  type LivingPaperSpec,
  type WhiteNoteDrawItem,
} from "../../shared/leclicky";
import { api } from "../api";
import {
  applyInlineDomRewrite,
  applyLivePagePatchPreview,
  clearClickyChoreo,
  clearIframeHighlights,
  clearInlineDomRewrites,
  captureLiveBoardViewportJpeg,
  choreographClickAndExplain,
  choreographNavigateTo,
  extractLiveIframeState,
  extractVisibleMainDomContext,
  extractVisiblePageImages,
  closeClickyStage,
  fadeOutHighlights,
  fillBoardInput,
  findTextElementInDom,
  formatSelectedElementPromptBlock,
  formatVisibleGuideTargetsForPrompt,
  getActiveArtifactMeta,
  getClickyStudioSnapshot,
  getSelectedElementContext,
  getVisiblePageFrames,
  highlightTextOnPage,
  interactWithPageControl,
  isSidebarOrChrome,
  openClickyWhiteNote,
  openLivingPaper,
  repositionDomInk,
  scheduleHighlightFade,
  scrollBoardPage,
  setLivingPaperLoading,
  setLivingPaperError,
  closeLivingPaper,
  setClickyPenMode,
  registerLeClickyGuide,
  revertLivePagePatch,
  updateClickyStage,
} from "../lib/leclickyBridge";
import { clickySpotlightStore } from "../lib/clickySpotlightStore";
import {
  buildSlimVoiceInstructions,
  CURATED_REALTIME_TOOL_NAMES,
  formatLivePageContextBlock,
  LIVE_CONTEXT_MAX_CHARS,
  MASTER_BOARD_TOOLS,
  resolveBoardRoute,
  type LivePageContext,
} from "../lib/clickyVoiceConfig";
import { ClickyCircleOverlay } from "./ClickyCircleOverlay";
import { ClickyExplorableStage } from "./ClickyExplorableStage";
import { ClickyLivingPaper } from "./ClickyLivingPaper";
import { ClickyLivePatchBar } from "./ClickyLivePatchBar";
import { ClickySpotlight } from "./ClickySpotlight";
import { usePrivacy } from "../lib/privacy";
import { navigate, type Route } from "../router";
import "../styles/leclicky-hud.css";

interface DisplayedNativeDoc {
  artifactId: string;
  revision: string;
  pinned: boolean;
  writable: boolean;
}

/**
 * Only returns a native document when NativeReader's `.ndoc__article` is actually mounted with both
 * `data-artifact-id` and `data-artifact-revision`. Never synthesizes a writable native doc from URL alone
 * (so `?view=original` or iframe views cleanly route to their proper iframe/HTML tools).
 */
function getDisplayedNativeDocForVoice(): DisplayedNativeDoc | null {
  const article = document.querySelector<HTMLElement>(".ndoc__article[data-artifact-id][data-artifact-revision]");
  if (!article) return null;
  const artifactId = article.dataset.artifactId?.trim();
  const revision = article.dataset.artifactRevision?.trim();
  if (!artifactId || !revision) return null;
  return {
    artifactId,
    revision,
    pinned: article.dataset.artifactPinned === "true",
    writable: article.dataset.artifactWritable === "true",
  };
}

/**
 * Resolves the target block for a voice rewrite/patch on a native document:
 * 1) Live text selection inside `.ndoc__article` wins over any cached circled element.
 * 2) Cached `selectedEl` is used ONLY when bound to the same `artifactId` AND consistent with `explicitQuote`.
 * 3) When `explicitQuote` contradicts the cached element (including short quotes like "PDF"), omit `blockId` so the server resolves by quote.
 */
function resolveNativeVoiceTarget(
  artifactId: string,
  explicitQuote?: string,
): {
  blockId: string | undefined;
  passage: string | undefined;
  element: ReturnType<typeof getSelectedElementContext>;
} {
  const matchesQuote = (haystack: string): boolean => matchesVoiceQuote(haystack, explicitQuote);

  // 1. Live selection inside the displayed native article wins first.
  const sel = window.getSelection();
  const selText = sel && !sel.isCollapsed ? sel.toString().trim() : "";
  if (sel && selText) {
    const anchor = sel.anchorNode;
    const anchorEl = anchor
      ? (anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement)
      : null;
    const liveBlock = anchorEl?.closest<HTMLElement>(".ndoc__article [data-block-id], .ndoc__article [data-block]");
    const liveBlockId = liveBlock?.dataset.blockId || liveBlock?.dataset.block || undefined;
    if (liveBlock && liveBlockId && matchesQuote(liveBlock.innerText || liveBlock.textContent || selText)) {
      return {
        blockId: liveBlockId,
        passage: explicitQuote || selText.slice(0, 600),
        element: null,
      };
    }
  }

  // 2. Cached circled/selected element ONLY when it matches this exact document AND matches the spoken quote.
  const selectedEl = getSelectedElementContext();
  if (
    selectedEl &&
    selectedEl.pageId === artifactId &&
    selectedEl.domId &&
    matchesQuote(selectedEl.text || selectedEl.selectedText || "")
  ) {
    return {
      blockId: selectedEl.domId,
      passage: explicitQuote || selectedEl.selectedText || selectedEl.text.slice(0, 240) || undefined,
      element: selectedEl,
    };
  }

  // 3. Otherwise let the server resolve strictly by the spoken quote on this document.
  return {
    blockId: undefined,
    passage: explicitQuote,
    element: null,
  };
}

function buildVoiceSessionEndpoint(model: ClickyVoiceModel): string {
  return `/api/leclicky/session?voiceModel=${encodeURIComponent(model)}`;
}

function buildVoiceSessionHeaders(model: ClickyVoiceModel): Record<string, string> {
  return {
    "x-master-board-action": "local",
    "x-clicky-voice-model": model,
  };
}

function buildMasterBoardInstructions(
  snapshot: Parameters<typeof formatSnapshotForPrompt>[0],
  brief: string,
  liveContext: LivePageContext | null,
): string {
  const iframeState = extractLiveIframeState();
  const liveViewBlock = iframeState
    ? [
        "## État interactif live (iframe)",
        iframeState.activeControls.length ? `Actifs : ${iframeState.activeControls.join(" · ")}` : "",
        iframeState.visibleImages.length
          ? `Images : ${iframeState.visibleImages.map((i) => `${i.alt} (${i.w}×${i.h})`).join(" | ")}`
          : "",
        iframeState.visibleText ? iframeState.visibleText.slice(0, 700) : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  const guideTargetsBlock =
    formatVisibleGuideTargetsForPrompt({ maxItems: 35, maxChars: 1500 }) ||
    formatSnapshotForPrompt(snapshot).slice(0, 1200);

  return buildSlimVoiceInstructions({
    brief,
    liveContext,
    liveViewBlock,
    selectedElementBlock: formatSelectedElementPromptBlock(getSelectedElementContext()),
    visibleControlsBlock: guideTargetsBlock,
  });
}

function getGuideDataChannel(mounted: MountedWebGuide | null): RTCDataChannel | null {
  if (!mounted?.guide?.isConnected?.()) return null;
  const dc = (mounted.guide as unknown as { dc?: RTCDataChannel | null }).dc ?? null;
  if (!dc || dc.readyState !== "open") return null;
  return dc;
}

async function pushLiveVisionFrameToGuide(
  mounted: MountedWebGuide | null,
  reason: string,
  lastFingerprintRef: { current: string },
  force = false,
): Promise<{ sent: boolean; fingerprint?: string; bytes?: number; iframeState?: ReturnType<typeof extractLiveIframeState> }> {
  const dc = getGuideDataChannel(mounted);
  if (!dc) return { sent: false };
  const capture = await captureLiveBoardViewportJpeg({ maxWidth: 820, maxBytes: 50_000 });
  const iframeState = capture?.iframeState ?? extractLiveIframeState();
  if (!capture) return { sent: false, iframeState };

  const fp = `${capture.fingerprint}|${iframeState?.activeControls.join(",") ?? ""}`;
  if (!force && fp === lastFingerprintRef.current) {
    return { sent: false, fingerprint: fp, bytes: capture.bytes, iframeState };
  }

  const stateLines = [
    `[CAPTURE VISUELLE ÉCRAN LIVE (${reason}) — silencieuse, ne réponds pas à ce message seul]`,
    `Route : ${window.location.pathname}${window.location.search}`,
    iframeState?.activeControls.length ? `Sélection active : ${iframeState.activeControls.join(" · ")}` : "",
    iframeState?.visibleText ? `Texte/légende sous les yeux : ${iframeState.visibleText.slice(0, 900)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const payload = JSON.stringify({
    type: "conversation.item.create",
    item: {
      type: "message",
      role: "user",
      content: [
        { type: "input_text", text: stateLines },
        { type: "input_image", image_url: capture.dataUrl },
      ],
    },
  });

  // Respect WebRTC SCTP DataChannel frame safety (~64 KB)
  const byteLen = new TextEncoder().encode(payload).length;
  if (byteLen > 61_000 || (dc.bufferedAmount ?? 0) + byteLen > 62_000) {
    return { sent: false, fingerprint: fp, bytes: byteLen, iframeState };
  }

  try {
    dc.send(payload);
    lastFingerprintRef.current = fp;
    return { sent: true, fingerprint: fp, bytes: byteLen, iframeState };
  } catch {
    return { sent: false, fingerprint: fp, bytes: byteLen, iframeState };
  }
}

function pushSilentContextToGuide(guide: MountedWebGuide | null, ctx: LivePageContext | null): boolean {
  if (!guide || !ctx || !ctx.content.trim()) return false;
  return guide.updatePageContext(formatLivePageContextBlock(ctx), "page active");
}

/**
 * Guards @leclicky/web's overlay engine so Clicky NEVER stacks chunky orange ovals
 * on the left TOC/sidebar and automatically routes article targets into the visible
 * sandboxed HTML page iframe.
 */
function installOverlayGuard(mounted: MountedWebGuide): void {
  const overlay = mounted.overlay;
  const origClear = overlay.clear.bind(overlay);
  const origFocus = overlay.focus.bind(overlay);
  const origFocusMany = overlay.focusMany.bind(overlay);

  overlay.clear = () => {
    origClear();
    clearIframeHighlights();
  };

  const runUniversalInk = async (
    query: string,
    style: "underline" | "box" | "circle" | "callout",
    label?: string,
  ) => {
    const clean = (query || "").trim();
    if (!clean) return null;
    const res = await highlightTextOnPage(clean, {
      label,
      style,
      color: "green",
      keepPrevious: false,
    });
    return res.ok ? res : null;
  };

  overlay.focus = async (spec, opts, targetEl) => {
    const query = spec.textMatch || spec.target;
    const inkStyle = spec.style === "circle" ? "circle" : spec.style === "box" ? "box" : "underline";
    const ink = await runUniversalInk(query, inkStyle, spec.label);
    if (ink) {
      return { ok: true, id: "mb-dom-ink-focus", resolvedText: ink.matchedText ?? spec.target };
    }

    let resolved = targetEl ?? resolveTargetElement(spec.target);
    if (resolved && isSidebarOrChrome(resolved)) {
      const mainEl = findTextElementInDom(query);
      if (mainEl) resolved = mainEl;
    }

    return origFocus(
      { ...spec, color: spec.color === "teal" ? "teal" : "blue", style: spec.style === "circle" ? "tint" : (spec.style ?? "tint") },
      { ...(opts ?? {}), preserveExisting: true, maxMarks: 4 },
      resolved ?? undefined,
    );
  };

  overlay.circle = async (target, label, opts) => {
    const ink = await runUniversalInk(opts?.textMatch || target, "circle", label);
    if (ink) {
      return { ok: true, id: "mb-dom-ink-circle", resolvedText: ink.matchedText ?? target };
    }
    return overlay.focus(
      { target, label, color: "blue", style: "circle", textMatch: opts?.textMatch },
      { ...(opts ?? {}), preserveExisting: true, maxMarks: 4 },
    );
  };

  overlay.highlight = async (target, label, opts) => {
    const ink = await runUniversalInk(opts?.textMatch || target, "box", label);
    if (ink) {
      return { ok: true, id: "mb-dom-ink-highlight", resolvedText: ink.matchedText ?? target };
    }
    return overlay.focus(
      { target, label, color: "blue", style: "box", textMatch: opts?.textMatch },
      { ...(opts ?? {}), preserveExisting: true, maxMarks: 4 },
    );
  };

  overlay.callout = async (target, label, opts) => {
    const ink = await runUniversalInk(opts?.textMatch || target, "box", label);
    if (ink) {
      return { ok: true, id: "mb-dom-ink-callout", resolvedText: ink.matchedText ?? target };
    }
    return overlay.focus(
      { target, label, color: "blue", style: "box", textMatch: opts?.textMatch },
      { ...(opts ?? {}), preserveExisting: true, maxMarks: 4 },
    );
  };

  overlay.underline = async (target, opts) => {
    const ink = await runUniversalInk(opts?.textMatch || target, "underline");
    if (ink) {
      return { ok: true, id: "mb-dom-ink-underline", resolvedText: ink.matchedText ?? target };
    }
    return overlay.focus(
      { target, color: "blue", style: "tint", textMatch: opts?.textMatch },
      { ...(opts ?? {}), preserveExisting: true, maxMarks: 4 },
    );
  };

  overlay.focusMany = async (items, context) => {
    const capped = items.slice(0, 3);
    const shown: Array<{ target: string; color: "blue" | "teal"; style: "tint"; label?: string; resolvedText: string }> = [];
    const missing: string[] = [];
    for (let i = 0; i < capped.length; i++) {
      const item = capped[i];
      const ink = await runUniversalInk(item.textMatch || item.target, i === 0 ? "underline" : "box", item.label);
      if (ink) {
        shown.push({
          target: item.target,
          color: i === 0 ? "blue" : "teal",
          style: "tint",
          label: item.label,
          resolvedText: ink.matchedText ?? item.target,
        });
      } else {
        missing.push(item.target);
      }
    }
    if (shown.length > 0) {
      return { ok: true, shown, missing, found: true };
    }
    const cleanedItems: FocusItemSpec[] = capped.map((item, idx) => ({
      ...item,
      color: idx === 0 ? "blue" : "teal",
      style: item.style === "circle" ? "tint" : (item.style ?? "tint"),
    }));
    return origFocusMany(cleanedItems, context);
  };
}

const BACKEND_TOOLS = new Set<LeClickyToolName>([
  "read_page",
  "search_knowledge",
  "open_route_or_page",
  "edit_artifact",
  "board_overview",
  "board_recall",
  "inbox_list",
  "work_today",
  "create_work_item",
  "create_ticket",
  "add_task",
  "update_work_item",
  "create_page",
  "list_agents",
  "read_agent",
  "talk_to_agent",
  "message_agent",
  "list_threads",
  "read_thread",
  "ask_thread",
  "save_page_note",
  "edit_or_visualize_artifact",
]);

const CLIENT_SIDE_TOOL_NAMES = new Set([
  "click_ui",
  "click_and_explain",
  "click_element",
  "interact_with_page",
  "open_route_or_page",
  "open_page",
  "navigate",
  "highlight_text",
  "highlight_text_on_page",
  "clear_marks",
  "living_paper",
  "look_at_screen",
  "scroll_page",
  "fill_input",
]);

function summarizeVoiceToolResult(name: string, result: unknown): { ok: boolean; summary?: string; route?: string; error?: string } {
  if (!result || typeof result !== "object") return { ok: true };
  const rec = result as Record<string, unknown>;
  const ok = rec.ok !== false;
  const route =
    typeof rec.route === "string"
      ? rec.route
      : typeof rec.url === "string"
        ? rec.url
        : typeof rec.routeAfter === "string" && rec.routeAfter !== rec.routeBefore
          ? rec.routeAfter
          : undefined;
  const error = typeof rec.error === "string" ? rec.error : undefined;
  const summary =
    typeof rec.summary === "string"
      ? rec.summary
      : typeof rec.opened === "string"
        ? `${rec.opened}${route ? ` (${route})` : ""}`
        : typeof rec.clickedLabel === "string"
          ? rec.clickedLabel
          : typeof rec.title === "string"
            ? rec.title
            : typeof rec.drawn === "string"
              ? rec.drawn
              : typeof rec.message === "string"
                ? rec.message
                : name === "highlight_text" && rec.cleared
                  ? "Marques effacées"
                  : undefined;
  return { ok, summary, route, error };
}

export function MasterBoardGuide({ route }: { route: Route }) {
  const { observer } = usePrivacy();
  const guideRef = useRef<MountedWebGuide | null>(null);
  const liveContextRef = useRef<LivePageContext | null>(null);
  const lastPushedKeyRef = useRef<string>("");
  const lastVisionFpRef = useRef<string>("");

  // Pre-fetch full structured page content on mount and on every route change (server + live React DOM fallback!)
  useEffect(() => {
    if (observer || typeof window === "undefined") return;
    const fullRoute = window.location.pathname + window.location.search;
    const ac = new AbortController();
    let cancelled = false;
    let serverCtx: LivePageContext | null = null;

    clearIframeHighlights();
    clearInlineDomRewrites();

    const publishMergedContext = () => {
      if (cancelled) return;
      const domCtx = getVisiblePageFrames().length === 0 ? extractVisibleMainDomContext(LIVE_CONTEXT_MAX_CHARS) : { title: "", content: "", highlightTargets: [] };
      const serverContent = serverCtx?.content?.trim() ?? "";
      const domContent = domCtx.content.trim();
      const useDom = !serverContent || (serverCtx?.kind === "board" && domContent.length > serverContent.length) || (serverContent.length < 360 && domContent.length > serverContent.length);
      const mergedContent = useDom
        ? [serverContent && serverContent.length < 600 ? serverContent : "", domContent].filter(Boolean).join("\n\n")
        : serverContent;
      if (!mergedContent) return;
      const ctx: LivePageContext = {
        route: serverCtx?.route || fullRoute,
        title: serverCtx?.title || domCtx.title || document.title || "",
        kind: serverCtx?.kind || "board",
        content: mergedContent.slice(0, LIVE_CONTEXT_MAX_CHARS),
      };
      liveContextRef.current = ctx;
      const key = `${ctx.route}::${ctx.content.length}::${ctx.content.slice(0, 120)}`;
      if (guideRef.current?.guide.isConnected() && key !== lastPushedKeyRef.current) {
        if (pushSilentContextToGuide(guideRef.current, ctx)) {
          lastPushedKeyRef.current = key;
        }
      }
    };

    // Immediate DOM scrape + delayed re-scrapes after async React routes finish rendering (e.g. /models, /apprendre, /work)
    publishMergedContext();
    const t1 = window.setTimeout(publishMergedContext, 450);
    const t2 = window.setTimeout(publishMergedContext, 1400);

    api
      .leclickyContext(fullRoute, ac.signal)
      .then((res) => {
        if (cancelled || !res?.ok) return;
        serverCtx = {
          route: res.route || fullRoute,
          title: res.title || "",
          kind: res.kind || "page",
          content: res.context || res.content || "",
        };
        publishMergedContext();
      })
      .catch(() => {
        publishMergedContext();
      });

    return () => {
      cancelled = true;
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      ac.abort();
    };
  }, [observer, route]);

  useEffect(() => {
    if (observer || typeof window === "undefined") return;

    let prevVoiceState = "disconnected";
    let voiceToolSeq = 0;
    let activeVoiceModel = clickySpotlightStore.getVoiceModel();

    const executeVoiceTool = async (
      name: string,
      args: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<Record<string, unknown> | null> => {
      if (name === "click_ui" || name === "click_and_explain" || name === "click_element") {
        const target = typeof args.target === "string"
          ? args.target.trim()
          : typeof args.label === "string"
            ? args.label.trim()
            : "";
        if (!target) return { ok: false, error: "target est requis." };
        const reason = typeof args.explain === "string"
          ? args.explain.trim()
          : typeof args.reason === "string"
            ? args.reason.trim()
            : undefined;
        const stepLabel = typeof args.stepLabel === "string" ? args.stepLabel.trim() : undefined;
        const scope = args.scope === "nav" || args.scope === "content" ? args.scope : "any";
        const res = await choreographClickAndExplain(target, { reason, scope, stepLabel });
        if (res.ok) {
          window.setTimeout(() => {
            void pushLiveVisionFrameToGuide(guideRef.current, `clic ${res.clickedLabel || target}`, lastVisionFpRef, true);
          }, 350);
        }
        return { ...res };
      }
      if (name === "interact_with_page") {
        const label = typeof args.label === "string" ? args.label.trim() : typeof args.target === "string" ? args.target.trim() : "";
        if (!label) return { ok: false, error: "label requis" };
        const res = await interactWithPageControl(label);
        if (res.ok) {
          void pushLiveVisionFrameToGuide(guideRef.current, `clic ${res.clickedLabel || label}`, lastVisionFpRef, true);
        }
        return { ...res };
      }
      if (name === "look_at_screen") {
        const res = await pushLiveVisionFrameToGuide(guideRef.current, "inspection demandée", lastVisionFpRef, true);
        return {
          ok: true,
          imageSent: res.sent,
          activeControls: res.iframeState?.activeControls ?? [],
          visibleText: res.iframeState?.visibleText ?? "",
          visibleImages: res.iframeState?.visibleImages ?? [],
        };
      }
      if (name === "read_page" || name === "read_current_page") {
        const explicitId = typeof args.id === "string" ? args.id.trim() : "";
        const explicitQuery = typeof args.query === "string" ? args.query.trim() : "";
        if (explicitId || explicitQuery) {
          return api.leclickyTool("read_page", args, signal);
        }
        const fullRoute = window.location.pathname + window.location.search;
        const cap = typeof args.maxChars === "number" && args.maxChars > 0 ? Math.min(12_000, args.maxChars) : LIVE_CONTEXT_MAX_CHARS;
        try {
          const fresh = await api.leclickyContext(fullRoute, signal);
          if (fresh?.ok) {
            const content = (fresh.context || fresh.content || "").slice(0, cap);
            liveContextRef.current = {
              route: fresh.route || fullRoute,
              title: fresh.title || "",
              kind: fresh.kind || "page",
              content: content.slice(0, LIVE_CONTEXT_MAX_CHARS),
            };
            return { ok: true, route: fresh.route, title: fresh.title, kind: fresh.kind, content };
          }
        } catch {
          // Fall through to live DOM context
        }
        const domCtx = extractVisibleMainDomContext(cap);
        if (domCtx.content.trim()) {
          const ctx: LivePageContext = {
            route: fullRoute,
            title: domCtx.title || document.title || "",
            kind: "board",
            content: domCtx.content.slice(0, LIVE_CONTEXT_MAX_CHARS),
          };
          liveContextRef.current = ctx;
          return { ok: true, ...ctx };
        }
        if (liveContextRef.current) return { ok: true, ...liveContextRef.current };
        return { ok: false, error: "Aucun contenu de page lisible sur cette route." };
      }
      if (name === "open_route_or_page" || name === "open_page" || name === "navigate") {
        const rawTarget =
          typeof args.target === "string"
            ? args.target.trim()
            : typeof args.query === "string"
              ? args.query.trim()
              : typeof args.tab === "string"
                ? args.tab.trim()
                : typeof args.path === "string"
                  ? args.path.trim()
                  : "";
        if (!rawTarget) return { ok: false, error: "target est requis." };
        const reason =
          typeof args.explain === "string"
            ? args.explain.trim()
            : typeof args.reason === "string"
              ? args.reason.trim()
              : undefined;
        // Resolve well-known Board routes/aliases locally in 0 ms before fuzzy catalogue search
        const directRoute = resolveBoardRoute(rawTarget);
        if (directRoute) {
          await choreographNavigateTo(directRoute, navigate, { title: rawTarget, reason });
          window.setTimeout(() => {
            void pushLiveVisionFrameToGuide(guideRef.current, `ouverture ${rawTarget}`, lastVisionFpRef, true);
          }, 550);
          return { ok: true, opened: rawTarget, route: directRoute, url: directRoute, resolvedBy: "alias" };
        }
        const kind = typeof args.kind === "string" ? args.kind : "any";
        const res = (await api.leclickyTool("open_page", { query: rawTarget, kind }, signal)) as {
          ok?: boolean;
          url?: string;
          route?: string;
          title?: string;
          kind?: string;
          alternatives?: unknown[];
          error?: string;
        };
        const destUrl = res?.route || res?.url;
        if (res?.ok && destUrl) {
          await choreographNavigateTo(destUrl, navigate, { title: res.title || rawTarget, reason });
          window.setTimeout(() => {
            void pushLiveVisionFrameToGuide(guideRef.current, `ouverture ${res.title || rawTarget}`, lastVisionFpRef, true);
          }, 650);
          return {
            ok: true,
            opened: res.title || rawTarget,
            route: destUrl,
            url: destUrl,
            kind: res.kind,
            alternatives: res.alternatives ?? [],
          };
        }
        return res ?? { ok: false, error: `Introuvable : ${rawTarget}` };
      }
      if (name === "scroll_page") {
        const target = typeof args.target === "string" ? args.target.trim() : "";
        if (!target) return { ok: false, error: "target est requis." };
        const res = scrollBoardPage(target);
        if (res.ok) {
          window.setTimeout(() => {
            void pushLiveVisionFrameToGuide(guideRef.current, `scroll ${target}`, lastVisionFpRef, true);
          }, 420);
        }
        return res;
      }
      if (name === "fill_input") {
        const target = typeof args.target === "string" ? args.target.trim() : "";
        const value = typeof args.value === "string" ? args.value : "";
        if (!target) return { ok: false, error: "target est requis." };
        const res = await fillBoardInput(target, value, args.submit === true);
        if (res.ok) {
          window.setTimeout(() => {
            void pushLiveVisionFrameToGuide(guideRef.current, `saisie ${target}`, lastVisionFpRef, true);
          }, 420);
        }
        return res;
      }
      if (name === "highlight_text" || name === "highlight_text_on_page") {
        if (args.clear === true) {
          clearIframeHighlights();
          clearInlineDomRewrites();
          return { ok: true, cleared: true };
        }
        const quotes = Array.isArray(args.quotes)
          ? args.quotes.filter((q): q is string => typeof q === "string" && q.trim().length > 0).map((q) => q.trim())
          : typeof args.quote === "string" && args.quote.trim()
            ? [args.quote.trim()]
            : [];
        if (quotes.length === 0) return { ok: false, error: "quotes requis (ou clear: true)" };
        const styleRaw = args.style;
        const style =
          styleRaw === "underline" || styleRaw === "box" || styleRaw === "circle" || styleRaw === "callout"
            ? styleRaw
            : undefined;
        const colorRaw = args.color;
        const color =
          colorRaw === "green" || colorRaw === "blue" || colorRaw === "amber" || colorRaw === "coral"
            ? colorRaw
            : "green";
        let lastRes: Awaited<ReturnType<typeof highlightTextOnPage>> | null = null;
        for (let i = 0; i < quotes.slice(0, 3).length; i++) {
          lastRes = await highlightTextOnPage(quotes[i]!, {
            label: i === 0 && typeof args.label === "string" ? args.label : undefined,
            style,
            color,
            keepPrevious: i > 0 || args.keepPrevious === true,
          });
        }
        return lastRes ?? { ok: false, error: "Passage introuvable" };
      }
      if (name === "clear_marks") {
        clearIframeHighlights();
        clearInlineDomRewrites();
        return { ok: true, cleared: true };
      }
      if (name === "rewrite_block_inline") {
          const quote = String(args.quote ?? "").trim();
          const rewrittenText = String(args.rewrittenText ?? "").trim();
          const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : undefined;
          if (!quote || !rewrittenText) {
            return { ok: false, error: "quote et rewrittenText requis" };
          }
          // On a mounted native Board document, strictly require writable latest revision + saved RewriteTrace (never fall back to fake DOM text).
          const nativeDoc = getDisplayedNativeDocForVoice();
          if (nativeDoc) {
            if (nativeDoc.pinned) {
              return { ok: false, conflict: "PINNED_REVISION", error: "Tu consultes une ancienne révision épinglée. Ouvre la dernière version avant de modifier." };
            }
            if (!nativeDoc.writable) {
              return { ok: false, conflict: "READ_ONLY", error: "Cette fiche est actuellement en lecture seule." };
            }
            const target = resolveNativeVoiceTarget(nativeDoc.artifactId, quote);
            try {
              const asked = await api.leclickyAsk({
                question: `Réécris ce passage exactement ainsi (${title || "réécriture vocale live"}) : ${rewrittenText}`,
                passage: quote,
                pageId: nativeDoc.artifactId,
                store: "artifact",
                blockId: target.blockId,
                expectedRevision: nativeDoc.revision,
                pageTitle: document.title || undefined,
                element: target.element,
                persistReply: false,
              });
              if (asked.appliedRewrite) {
                return {
                  ok: true,
                  via: "native_rewrite_trace",
                  traceId: asked.appliedRewrite.traceId,
                  blockId: asked.appliedRewrite.blockId,
                  summary: asked.appliedRewrite.summary,
                  message: "Réécriture appliquée en direct en mode barré sur la fiche. Owner peut cliquer Accepter ou Annuler pendant que tu continues à lui parler.",
                };
              }
              return {
                ok: false,
                applied: false,
                conflict: asked.conflict ?? null,
                answer: asked.answer,
                error: asked.conflict
                  ? asked.answer
                  : (asked.answer || "Aucune modification enregistrée sur la fiche."),
              };
            } catch (err) {
              return { ok: false, error: err instanceof Error ? err.message : "Échec de la réécriture native." };
            }
          }
          // On a regular React page (non-iframe), apply reversible frosted inline rewrite + smooth scroll + green ink
          if (getVisiblePageFrames().length === 0) {
            const rw = applyInlineDomRewrite({ quote, rewrittenText, title });
            if (rw.ok) {
              return { ok: true, via: "dom_inline_rewrite", id: rw.id, matchedText: rw.matchedText };
            }
          }
          // On an artifact iframe page, highlight/scroll to the passage and also open a clean Living Paper note or trigger live patch
          const hl = await highlightTextOnPage(quote, { style: "box", color: "green", label: title || "Clarifié", keepPrevious: true });
          const artifact = getActiveArtifactMeta();
          if (artifact) {
            const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
            void api
              .leclickyPatchElement({
                pageId: artifact.pageId,
                pageVersion: artifact.pageVersion,
                route: window.location.pathname + window.location.search,
                quote,
                originalText: hl.matchedText || quote,
                goal: `Remplace ce passage par cette explication plus claire : ${rewrittenText}`,
                mode: "replace_element",
                theme,
              })
              .then((synthesized) =>
                applyLivePagePatchPreview({
                  pageId: artifact.pageId,
                  baseVersion: artifact.pageVersion,
                  quote,
                  patchHtml: synthesized.patchHtml,
                  mode: synthesized.mode,
                  changeTitle: title || synthesized.changeTitle,
                  summary: synthesized.summary,
                }),
              )
              .catch(() => {
                // Non-blocking
              });
            return { ok: true, via: "artifact_live_patch", matchedText: hl.matchedText || quote, scrolled: hl.scrolled };
          }
          return { ok: hl.ok, via: hl.via, matchedText: hl.matchedText, scrolled: hl.scrolled };
        }
        if (name === "living_paper") {
          if (args.mode === "close") {
            closeLivingPaper();
            return { ok: true, closed: true };
          }
          const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : "Living Paper";
          const kicker = typeof args.kicker === "string" && args.kicker.trim() ? args.kicker.trim() : undefined;
          // 0 ms INSTANT PATH: if the voice model supplied steps directly, draw stroke-by-stroke immediately (and pin real page Polaroids locally in 0 ms when includePhotos: true)!
          const rawSteps = Array.isArray(args.steps) ? args.steps : [];
          const localPageImgs = args.includePhotos === true ? extractVisiblePageImages(2) : [];
          if (rawSteps.length >= 2 && (args.includePhotos !== true || localPageImgs.length > 0)) {
            const tones = ["blue", "green", "amber", "coral"] as const;
            const nodes = rawSteps.slice(0, 5).map((s: unknown, i: number) => {
              const rec = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
              const rawTone = rec.tone;
              const tone = rawTone === "blue" || rawTone === "green" || rawTone === "amber" || rawTone === "coral" ? rawTone : tones[i % tones.length];
              return {
                id: `s${i + 1}`,
                label: String(rec.label ?? `Étape ${i + 1}`).trim().slice(0, 24),
                sub: typeof rec.sub === "string" && rec.sub.trim() ? rec.sub.trim().slice(0, 34) : undefined,
                tone,
              };
            });
            const edges = nodes.slice(0, -1).map((n, i) => ({ from: n.id, to: nodes[i + 1]!.id }));
            const formulas = Array.isArray(args.formulas)
              ? args.formulas.filter((f: unknown): f is string => typeof f === "string" && f.trim().length > 0).slice(0, 3)
              : undefined;
            const challenge = typeof args.challenge === "string" && args.challenge.trim() ? args.challenge.trim().slice(0, 140) : undefined;
            const polaroids =
              localPageImgs.length > 0
                ? localPageImgs.map((img, i) => {
                    const label = (img.alt || (i === 0 ? "Vue EO visible" : "Vue IR thermique")).slice(0, 40);
                    return {
                      id: `p${i + 1}`,
                      query: label,
                      imageUrl: img.src,
                      title: label,
                      tilt: i === 0 ? -1.4 : 1.3,
                      status: "neutral" as const,
                    };
                  })
                : undefined;
            openLivingPaper(
              {
                title,
                kicker: kicker || "schéma live",
                polaroids,
                sketch: { nodes, edges },
                formulas,
                challenge,
              },
              { provider: "realtime", model: "instant", timingMs: 0 },
            );
            return { ok: true, drawn: title, instantMs: 0, photosPinned: polaroids?.length ?? 0 };
          }
          const goal = typeof args.goal === "string" && args.goal.trim() ? args.goal.trim() : title;
          const directSpec = args.spec && typeof args.spec === "object" ? (args.spec as LivingPaperSpec) : null;
          if (directSpec && directSpec.title) {
            openLivingPaper({ ...directSpec, kicker: directSpec.kicker || kicker });
            return { ok: true, mode: "direct", title: directSpec.title, nonBlocking: true };
          }
          // Fire-and-forget: open translucent graph-paper immediately & stream the interactive spec in background so voice NEVER stalls!
          setLivingPaperLoading(title, kicker);
          const artifact = getActiveArtifactMeta();
          const selectedEl = getSelectedElementContext();
          void api
            .leclickyLivingPaper({
              goal,
              title,
              kicker,
              includePhotos: args.includePhotos !== false,
              route: window.location.pathname + window.location.search,
              pageId: artifact?.pageId,
              pageTitle: artifact?.title || liveContextRef.current?.title || document.title,
              pageContext: (liveContextRef.current?.content || extractVisibleMainDomContext(3_600).content).slice(0, 3_600),
              pageImages: args.includePhotos === false ? [] : extractVisiblePageImages(2),
              element: selectedEl,
            })
            .then((res) => {
              openLivingPaper(res.spec, { provider: res.provider, model: res.model, timingMs: res.timingMs });
            })
            .catch((err) => {
              setLivingPaperError(err instanceof Error ? err.message : "Échec de génération Living Paper.");
            });
          return { ok: true, drawn: title };
        }
        if (name === "get_selected_element") {
          const el = getSelectedElementContext();
          if (!el) return { ok: false, message: "Aucun élément n’est actuellement sélectionné ou entouré sur la page." };
          return { ok: true, element: el };
        }
        if (name === "render_explorable_stage") {
          const goal = String(args.goal ?? "").trim();
          const directHtml = typeof args.html === "string" ? args.html.trim() : "";
          const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : goal.slice(0, 72) || "Clicky Studio";
          const firstFact = typeof args.firstFact === "string" ? args.firstFact.trim() : undefined;
          const mode: ClickyExplorableMode = args.mode === "motion_diagram" ? "motion_diagram" : "explorable";
          const selectedEl = getSelectedElementContext();
          const artifact = getActiveArtifactMeta();
          if (directHtml) {
            updateClickyStage({
              open: true,
              tab: "explorable",
              loading: false,
              error: null,
              title,
              firstFact,
              mode,
              html: directHtml,
              element: selectedEl,
            });
            return { ok: true, mode, renderedDirect: true, title };
          }
          if (!goal) return { ok: false, error: "goal est requis" };
          const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
          updateClickyStage({
            open: true,
            tab: "explorable",
            loading: true,
            error: null,
            title,
            firstFact,
            mode,
            html: "",
            element: selectedEl,
          });
          try {
            const res = await api.leclickyExplorable(
              {
                goal,
                title,
                mode,
                route: window.location.pathname + window.location.search,
                pageId: artifact?.pageId,
                pageTitle: artifact?.title || liveContextRef.current?.title || document.title,
                firstFact,
                theme,
                element: selectedEl,
              },
              signal,
            );
            updateClickyStage({
              open: true,
              tab: "explorable",
              loading: false,
              error: null,
              title: res.title,
              subtitle: res.subtitle,
              caption: res.caption,
              mode: res.mode,
              html: res.html,
              provider: res.provider,
              model: res.model,
              timingMs: res.timingMs,
              element: selectedEl,
            });
            return {
              ok: true,
              title: res.title,
              caption: res.caption,
              provider: res.provider,
              model: res.model,
              timingMs: res.timingMs,
              pageModified: false,
            };
          } catch (err) {
            const msg = err instanceof Error ? err.message : "Échec de génération du visuel interactif.";
            updateClickyStage({ open: true, tab: "explorable", loading: false, error: msg });
            return { ok: false, error: msg };
          }
        }
        if (name === "draw_white_note") {
          const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : "Feuille blanche";
          const items = Array.isArray(args.items) ? (args.items as WhiteNoteDrawItem[]) : [];
          const spec: ClickyWhiteNoteSpec = {
            title,
            subtitle: typeof args.subtitle === "string" ? args.subtitle : undefined,
            caption: typeof args.caption === "string" ? args.caption : undefined,
            items,
          };
          openClickyWhiteNote(spec, getSelectedElementContext());
          return { ok: true, title, itemCount: items.length, pageModified: false };
        }
        if (name === "preview_patch_element") {
          const goal = String(args.goal ?? "").trim();
          if (!goal) return { ok: false, error: "goal est requis" };
          const nativeDoc = getDisplayedNativeDocForVoice();
          const selectedEl = getSelectedElementContext();
          if (nativeDoc && getVisiblePageFrames().length === 0) {
            if (nativeDoc.pinned) {
              return { ok: false, conflict: "PINNED_REVISION", error: "Tu consultes une ancienne révision épinglée. Ouvre la dernière version avant de modifier." };
            }
            if (!nativeDoc.writable) {
              return { ok: false, conflict: "READ_ONLY", error: "Cette fiche est actuellement en lecture seule." };
            }
            const explicitQuote = typeof args.quote === "string" && args.quote.trim() ? args.quote.trim() : undefined;
            const target = resolveNativeVoiceTarget(nativeDoc.artifactId, explicitQuote);
            try {
              const asked = await api.leclickyAsk({
                question: goal,
                passage: target.passage,
                pageId: nativeDoc.artifactId,
                store: "artifact",
                blockId: target.blockId,
                expectedRevision: nativeDoc.revision,
                pageTitle: document.title || undefined,
                element: target.element,
                persistReply: false,
              });
              if (asked.appliedRewrite) {
                return {
                  ok: true,
                  previewLive: true,
                  via: "native_rewrite_trace",
                  traceId: asked.appliedRewrite.traceId,
                  blockId: asked.appliedRewrite.blockId,
                  summary: asked.appliedRewrite.summary,
                  message: "Réécriture appliquée en direct en mode barré sur le paragraphe. Parle à Owner pendant qu’il relit ou écrit.",
                };
              }
              return {
                ok: false,
                previewLive: false,
                conflict: asked.conflict ?? null,
                answer: asked.answer,
                error: asked.answer || "Aucune modification enregistrée sur la fiche.",
              };
            } catch (err) {
              return { ok: false, error: err instanceof Error ? err.message : "Échec de la réécriture live." };
            }
          }
          const artifact = getActiveArtifactMeta();
          if (!artifact) {
            return { ok: false, error: "Aucune page artefact ouverte pour appliquer un patch live." };
          }
          const mode: ClickyPatchMode =
            args.mode === "insert_after" || args.mode === "replace_figure"
              ? args.mode
              : (selectedEl?.figure ? "replace_figure" : "replace_element");
          const targetId = typeof args.targetId === "string" && args.targetId.trim()
            ? args.targetId.trim()
            : selectedEl?.targetId;
          const quote = typeof args.quote === "string" && args.quote.trim()
            ? args.quote.trim()
            : (selectedEl?.selectedText || selectedEl?.text.slice(0, 120) || undefined);
          const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
          try {
            const synthesized = await api.leclickyPatchElement(
              {
                pageId: artifact.pageId,
                pageVersion: artifact.pageVersion,
                route: window.location.pathname + window.location.search,
                targetId,
                domId: selectedEl?.domId ?? null,
                quote,
                originalHtml: selectedEl?.htmlSnippet,
                originalText: selectedEl?.text || quote,
                sectionHeading: selectedEl?.sectionHeading ?? null,
                goal,
                mode,
                theme,
              },
              signal,
            );
            const preview = await applyLivePagePatchPreview({
              pageId: artifact.pageId,
              baseVersion: artifact.pageVersion,
              targetId,
              domId: selectedEl?.domId ?? null,
              quote,
              patchHtml: synthesized.patchHtml,
              mode: synthesized.mode,
              changeTitle: synthesized.changeTitle,
              summary: synthesized.summary,
            });
            if (!preview.ok) return { ok: false, error: preview.error };
            return {
              ok: true,
              previewLive: true,
              patchId: preview.state.patchId,
              changeTitle: synthesized.changeTitle,
              summary: synthesized.summary,
              provider: synthesized.provider,
              model: synthesized.model,
              timingMs: synthesized.timingMs,
              message: "Preview appliquée en direct dans la page. Owner peut basculer Avant/Après puis cliquer Garder ou Annuler.",
            };
          } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : "Échec du patch live." };
          }
        }
        if (name === "create_page") {
          const normalized = {
            ...args,
            markdown: typeof args.markdown === "string" ? args.markdown : typeof args.content === "string" ? args.content : "",
          };
          const res = (await api.leclickyTool("create_page", normalized, signal)) as { ok?: boolean; url?: string; route?: string; title?: string };
          const destUrl = res?.route || res?.url;
          if (res?.ok && destUrl && args.open !== false) {
            await choreographNavigateTo(destUrl, navigate, { title: res.title || String(args.title || "Nouvelle page"), reason: "Page créée" });
          }
          return res;
        }
        if (name === "save_page_note") {
          const nativeDoc = getDisplayedNativeDocForVoice();
          const artifact = getActiveArtifactMeta();
          const bodyText = typeof args.body === "string" ? args.body : typeof args.text === "string" ? args.text : "";
          const enrichedArgs: Record<string, unknown> = {
            ...args,
            body: bodyText,
            text: bodyText,
            ...(!args.pageId && nativeDoc
              ? { pageId: nativeDoc.artifactId, store: "artifact" }
              : !args.pageId && artifact
                ? { pageId: artifact.pageId, store: "page" }
                : {}),
          };
          return api.leclickyTool("save_page_note", enrichedArgs, signal);
        }
        if (name === "edit_artifact" || name === "edit_or_visualize_artifact") {
          const nativeDoc = getDisplayedNativeDocForVoice();
          const artifact = getActiveArtifactMeta();
          const enrichedArgs: Record<string, unknown> = { ...args };
          if (!enrichedArgs.pageId) {
            if (nativeDoc) {
              enrichedArgs.pageId = nativeDoc.artifactId;
              enrichedArgs.store = "artifact";
              enrichedArgs.expectedRevision = nativeDoc.revision;
              const explicitQuote =
                typeof args.quote === "string"
                  ? args.quote
                  : typeof args.target === "string"
                    ? args.target
                    : undefined;
              const resolvedTarget = resolveNativeVoiceTarget(nativeDoc.artifactId, explicitQuote);
              if (resolvedTarget.blockId && !enrichedArgs.blockId) enrichedArgs.blockId = resolvedTarget.blockId;
              if (resolvedTarget.passage && !enrichedArgs.quote) enrichedArgs.quote = resolvedTarget.passage;
            } else if (artifact) {
              enrichedArgs.pageId = artifact.pageId;
              enrichedArgs.store = "page";
              enrichedArgs.pageVersion = artifact.pageVersion;
            }
          }
          return api.leclickyTool(name as LeClickyToolName, enrichedArgs, signal);
        }
        if (name === "message_agent" || name === "talk_to_agent" || name === "ask_thread") {
          const nativeDoc = getDisplayedNativeDocForVoice();
          const artifact = getActiveArtifactMeta();
          const enrichedArgs: Record<string, unknown> = {
            ...args,
            ...(nativeDoc
              ? { sourcePageId: nativeDoc.artifactId, sourceStore: "artifact" }
              : artifact
                ? { sourcePageId: artifact.pageId, sourceStore: "page" }
                : {}),
          };
          return api.leclickyTool(name as LeClickyToolName, enrichedArgs, signal);
        }
        if (BACKEND_TOOLS.has(name as LeClickyToolName)) {
          return api.leclickyTool(name as LeClickyToolName, args, signal);
        }
        return null;
      };

    const mounted = mountWebGuide({
      sessionEndpoint: buildVoiceSessionEndpoint(activeVoiceModel),
      sessionHeaders: buildVoiceSessionHeaders(activeVoiceModel),
      voice: "marin",
      mode: "hands-free",
      enableVisualCapture: true,
      headlessDock: true,
      onCaption: (text, tone) => {
        clickySpotlightStore.setCaption(text, tone);
        const clean = text.trim();
        if (clean && tone !== "error") {
          clickySpotlightStore.pushMessage({ role: "assistant", text: clean, via: "voice" });
        }
      },
      onMicLevel: (level) => clickySpotlightStore.setMicLevel(level),
      getRoute: () => window.location.pathname + window.location.search,
      resolveRoute: resolveBoardRoute,
      onNavigate: (tab) => {
        const target = resolveBoardRoute(tab);
        if (!target) return false;
        navigate(target);
        return true;
      },
      onAfterNavigate: async (destRoute) => {
        try {
          const fresh = await api.leclickyContext(destRoute);
          if (fresh?.ok) {
            const content = (fresh.context || fresh.content || "").trim().slice(0, LIVE_CONTEXT_MAX_CHARS);
            liveContextRef.current = {
              route: fresh.route || destRoute,
              title: fresh.title || document.title,
              kind: fresh.kind || "page",
              content,
            };
            lastPushedKeyRef.current = `${liveContextRef.current.route}::${content.slice(0, 120)}`;
            void pushLiveVisionFrameToGuide(guideRef.current, `après navigation ${destRoute}`, lastVisionFpRef, true);
            return {
              pageTitle: liveContextRef.current.title,
              pageKind: liveContextRef.current.kind,
              ...(content ? { pageContent: content.slice(0, 2_400) } : {}),
            };
          }
        } catch {
          // Non-blocking: compact DOM snapshot is still returned by @leclicky/web
        }
        void pushLiveVisionFrameToGuide(guideRef.current, `après navigation ${destRoute}`, lastVisionFpRef, true);
        return {};
      },
      disableLegacyWhiteboardTools: true,
      toolFilter: (tool) => CURATED_REALTIME_TOOL_NAMES.has(tool.name),
      onStateChange: (state) => {
        const prev = prevVoiceState;
        prevVoiceState = state;
        clickySpotlightStore.setVoiceState(state);

        if (state === "disconnected" || state === "error") {
          lastPushedKeyRef.current = "";
          lastVisionFpRef.current = "";
          clearIframeHighlights();
          return;
        }
        if (state === "listening" && prev !== "listening") {
          fadeOutHighlights(180);
        } else if (state === "idle" && prev === "speaking") {
          scheduleHighlightFade(3200);
        }
        if ((state === "idle" || state === "listening") && liveContextRef.current) {
          const ctx = liveContextRef.current;
          const key = `${ctx.route}::${ctx.content.slice(0, 120)}`;
          if (key !== lastPushedKeyRef.current) {
            if (pushSilentContextToGuide(guideRef.current, ctx)) {
              lastPushedKeyRef.current = key;
            }
          }
        }
        if (state === "idle" || state === "listening" || state === "thinking") {
          void pushLiveVisionFrameToGuide(
            guideRef.current,
            state === "thinking" ? "avant réponse" : "écran actif",
            lastVisionFpRef,
            lastVisionFpRef.current === "",
          );
        }
      },
      instructionsBuilder: (snapshot, brief) => {
        const ctx = liveContextRef.current;
        if (ctx) {
          lastPushedKeyRef.current = `${ctx.route}::${ctx.content.slice(0, 120)}`;
        }
        return buildMasterBoardInstructions(snapshot, brief, ctx);
      },
      extraTools: MASTER_BOARD_TOOLS,
      onExtraTool: async (name, args, signal) => {
        const callId = `voice-tool-${Date.now()}-${++voiceToolSeq}`;
        const t0 = performance.now();
        const kind: "server" | "client" = CLIENT_SIDE_TOOL_NAMES.has(name) ? "client" : "server";
        clickySpotlightStore.recordVoiceTool({
          id: callId,
          tool: name,
          label: name,
          status: "running",
          kind,
          args,
        });
        try {
          const result = await executeVoiceTool(name, args, signal);
          const durationMs = Math.max(1, Math.round(performance.now() - t0));
          const info = summarizeVoiceToolResult(name, result);
          clickySpotlightStore.recordVoiceTool({
            id: callId,
            tool: name,
            label: info.route ? `${name} → ${info.route}` : name,
            status: !info.ok ? "error" : kind === "client" ? "client" : "done",
            kind,
            args,
            summary: info.summary,
            route: info.route,
            url: info.route,
            durationMs,
            error: info.error,
          });
          return result;
        } catch (err) {
          const durationMs = Math.max(1, Math.round(performance.now() - t0));
          const error = err instanceof Error ? err.message : "Tool error";
          clickySpotlightStore.recordVoiceTool({
            id: callId,
            tool: name,
            label: name,
            status: "error",
            kind,
            args,
            durationMs,
            error,
          });
          throw err;
        }
      },
    });

    // Keep Realtime session endpoint/headers in sync whenever Owner toggles Voice model (2.1 vs 2.1 Mini).
    const unsubscribeVoiceModel = clickySpotlightStore.subscribe(() => {
      const nextModel = clickySpotlightStore.getVoiceModel();
      if (nextModel === activeVoiceModel) return;
      activeVoiceModel = nextModel;
      const guideOpts = (mounted.guide as unknown as { opts?: { sessionEndpoint?: string; sessionHeaders?: Record<string, string> } }).opts;
      if (guideOpts) {
        guideOpts.sessionEndpoint = buildVoiceSessionEndpoint(nextModel);
        guideOpts.sessionHeaders = buildVoiceSessionHeaders(nextModel);
      }
    });

    // Curated toolset is now enforced cleanly upstream via @leclicky/web's disableLegacyWhiteboardTools + toolFilter.
    installOverlayGuard(mounted);
    guideRef.current = mounted;
    registerLeClickyGuide(mounted);

    // Unify @leclicky/web HUD with La Régie translucent glass Feuille blanche & Circle-to-Inspect (zero extra floating pills on page).
    const hudRoot = document.querySelector<HTMLElement>(".oc-hud-root");
    const onHudCaptureClick = (e: MouseEvent) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("button");
      if (!btn) return;
      const label = (btn.textContent || "").trim();
      if (label === "Page blanche") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const artifact = getActiveArtifactMeta();
        openClickyWhiteNote(
          {
            title: artifact?.title ? `Feuille blanche · ${artifact.title}` : "Feuille blanche",
            subtitle: "Dessine ou parle à Clicky pour schématiser en direct",
            items: [],
          },
          getSelectedElementContext(),
        );
        hudRoot?.querySelector(".oc-hud-menu")?.classList.remove("is-open");
      }
    };
    hudRoot?.addEventListener("click", onHudCaptureClick, true);
    const hudMenu = hudRoot?.querySelector<HTMLElement>(".oc-hud-menu");
    let circleMenuItem: HTMLButtonElement | null = null;
    if (hudMenu) {
      circleMenuItem = document.createElement("button");
      circleMenuItem.type = "button";
      circleMenuItem.className = "oc-hud-menu-item";
      circleMenuItem.setAttribute("role", "menuitem");
      circleMenuItem.innerHTML = "<span>Entourer un élément (⌥C)</span>";
      circleMenuItem.addEventListener("click", () => {
        hudMenu.classList.remove("is-open");
        setClickyPenMode(true);
      });
      hudMenu.insertBefore(circleMenuItem, hudMenu.firstChild);
    }

    (window as unknown as Record<string, unknown>).__mbClickyStudio = {
      getState: getClickyStudioSnapshot,
      openWhiteNote: openClickyWhiteNote,
      closeStage: closeClickyStage,
      revertPatch: revertLivePagePatch,
      triggerExplorable: async (goal: string, opts?: { title?: string; mode?: ClickyExplorableMode; firstFact?: string }) => {
        const selectedEl = getSelectedElementContext();
        const artifact = getActiveArtifactMeta();
        const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
        const mode: ClickyExplorableMode = opts?.mode ?? "explorable";
        updateClickyStage({
          open: true,
          tab: "explorable",
          loading: true,
          error: null,
          title: opts?.title || goal.slice(0, 72),
          firstFact: opts?.firstFact,
          mode,
          html: "",
          element: selectedEl,
        });
        const res = await api.leclickyExplorable({
          goal,
          title: opts?.title,
          mode,
          route: window.location.pathname + window.location.search,
          pageId: artifact?.pageId,
          pageTitle: artifact?.title || document.title,
          firstFact: opts?.firstFact,
          theme,
          element: selectedEl,
        });
        updateClickyStage({
          open: true,
          tab: "explorable",
          loading: false,
          error: null,
          title: res.title,
          subtitle: res.subtitle,
          caption: res.caption,
          mode: res.mode,
          html: res.html,
          provider: res.provider,
          model: res.model,
          timingMs: res.timingMs,
          element: selectedEl,
        });
        return res;
      },
      triggerLivePatch: async (goal: string, opts?: { quote?: string; targetId?: string; mode?: ClickyPatchMode }) => {
        const artifact = getActiveArtifactMeta();
        if (!artifact) throw new Error("Aucune page artefact ouverte.");
        const selectedEl = getSelectedElementContext();
        const mode: ClickyPatchMode = opts?.mode ?? (selectedEl?.figure ? "replace_figure" : "replace_element");
        const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
        const quote = opts?.quote || selectedEl?.selectedText || selectedEl?.text.slice(0, 120);
        const targetId = opts?.targetId || selectedEl?.targetId;
        const synthesized = await api.leclickyPatchElement({
          pageId: artifact.pageId,
          pageVersion: artifact.pageVersion,
          route: window.location.pathname + window.location.search,
          targetId,
          domId: selectedEl?.domId ?? null,
          quote,
          originalHtml: selectedEl?.htmlSnippet,
          originalText: selectedEl?.text || quote,
          sectionHeading: selectedEl?.sectionHeading ?? null,
          goal,
          mode,
          theme,
        });
        const preview = await applyLivePagePatchPreview({
          pageId: artifact.pageId,
          baseVersion: artifact.pageVersion,
          targetId,
          domId: selectedEl?.domId ?? null,
          quote,
          patchHtml: synthesized.patchHtml,
          mode: synthesized.mode,
          changeTitle: synthesized.changeTitle,
          summary: synthesized.summary,
        });
        return { synthesized, preview };
      },
      openLivingPaper: (spec: LivingPaperSpec) => {
        openLivingPaper(spec);
      },
      closeLivingPaper: () => {
        closeLivingPaper();
      },
      generateLivingPaper: async (opts: { goal: string; title?: string; kicker?: string; includePhotos?: boolean }) => {
        const title = opts.title || opts.goal.slice(0, 72) || "Living Paper";
        setLivingPaperLoading(title, opts.kicker);
        const artifact = getActiveArtifactMeta();
        const selectedEl = getSelectedElementContext();
        try {
          const res = await api.leclickyLivingPaper({
            goal: opts.goal,
            title,
            kicker: opts.kicker,
            includePhotos: opts.includePhotos !== false,
            route: window.location.pathname + window.location.search,
            pageId: artifact?.pageId,
            pageTitle: artifact?.title || liveContextRef.current?.title || document.title,
            pageContext: (liveContextRef.current?.content || extractVisibleMainDomContext(3_600).content).slice(0, 3_600),
            element: selectedEl,
            pageImages: opts.includePhotos === false ? [] : extractVisiblePageImages(2),
          });
          openLivingPaper(res.spec, { provider: res.provider, model: res.model, timingMs: res.timingMs });
          return res.spec;
        } catch (err) {
          setLivingPaperError(err instanceof Error ? err.message : "Échec de génération Living Paper.");
          throw err;
        }
      },
      markText: (opts: { text: string; style?: "underline" | "box" | "circle" | "callout"; color?: "green" | "blue" | "amber" | "coral"; label?: string; keepPrevious?: boolean }) => {
        return highlightTextOnPage(opts.text, {
          style: opts.style ?? "underline",
          color: opts.color ?? "green",
          label: opts.label,
          keepPrevious: opts.keepPrevious !== false,
        });
      },
      clearMarks: () => {
        clearIframeHighlights();
        clearInlineDomRewrites();
      },
      extractDomContext: () => extractVisibleMainDomContext(9_000),
      rewriteInline: (opts: { quote: string; rewrittenText: string; title?: string }) => applyInlineDomRewrite(opts),
      clearRewrites: () => clearInlineDomRewrites(),
      captureScreen: (opts?: { maxWidth?: number; maxBytes?: number }) => captureLiveBoardViewportJpeg(opts),
      extractIframeState: () => extractLiveIframeState(),
      extractPageImages: (n?: number) => extractVisiblePageImages(n),
      interactWithPage: (label: string) => interactWithPageControl(label),
      sessionToolNames: () => ((mounted.guide as unknown as { buildSessionTools?: () => Array<{ name: string }> }).buildSessionTools?.() ?? []).map((t) => t.name),
    };

    return () => {
      unsubscribeVoiceModel();
      delete (window as unknown as Record<string, unknown>).__mbClickyStudio;
      hudRoot?.removeEventListener("click", onHudCaptureClick, true);
      circleMenuItem?.remove();
      clearClickyChoreo();
      clearIframeHighlights();
      registerLeClickyGuide(null);
      guideRef.current = null;
      mounted.destroy();
    };
  }, [observer]);

  useEffect(() => {
    if (observer || !guideRef.current) return;
    guideRef.current.notifyRouteChange(window.location.pathname + window.location.search);
    // Push fresh live JPEG after route + iframe finish painting
    const v1 = window.setTimeout(() => {
      void pushLiveVisionFrameToGuide(guideRef.current, "changement de page", lastVisionFpRef, true);
    }, 850);
    const v2 = window.setTimeout(() => {
      void pushLiveVisionFrameToGuide(guideRef.current, "page stabilisée", lastVisionFpRef, false);
    }, 1800);
    return () => {
      window.clearTimeout(v1);
      window.clearTimeout(v2);
    };
  }, [observer, route]);

  // Keep Clicky’s live visual screenshot in sync whenever Owner scrolls or clicks interactive tabs/buttons inside the page or iframe
  useEffect(() => {
    if (observer || typeof window === "undefined") return;
    let debounceTimer: number | null = null;
    const scheduleVisionRefresh = (reason: string) => {
      if (!guideRef.current?.guide.isConnected()) return;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void pushLiveVisionFrameToGuide(guideRef.current, reason, lastVisionFpRef, false);
      }, 480);
    };

    const onScroll = () => {
      repositionDomInk();
      scheduleVisionRefresh("scroll");
    };
    const onResize = () => repositionDomInk();
    const onClick = (ev: MouseEvent) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (target && !target.closest("[data-openclicky-ui], .oc-hud-root")) {
        fadeOutHighlights(180);
      }
      scheduleVisionRefresh("interaction");
    };
    // Co-authoring: primary-button click on Parler (.oc-hud-talk) preserves keyboard focus when Owner is typing,
    // while leaving More / menus completely free for normal focus & Tab navigation.
    const onHudMouseDown = (ev: MouseEvent) => {
      if (ev.button !== 0) return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target?.closest(".oc-hud-talk")) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        (active.tagName === "TEXTAREA" || active.tagName === "INPUT" || active.isContentEditable)
      ) {
        ev.preventDefault();
      }
    };
    // Keyboard accessibility for Clicky HUD More menu:
    // - Escape closes an open .oc-hud-menu / .oc-hud-drawer and stops propagation so ArtifactsShell never closes the document.
    // - Forward Tab from .oc-hud-more-btn enters the open .oc-hud-menu items (since .oc-hud-menu precedes .oc-hud-bar in DOM).
    const onHudKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        fadeOutHighlights(160);
      }
      const openMenu = document.querySelector<HTMLElement>(".oc-hud-menu.is-open");
      const openDrawer = document.querySelector<HTMLElement>(".oc-hud-drawer.is-open");
      if (ev.key === "Escape" && (openMenu || openDrawer)) {
        ev.preventDefault();
        ev.stopPropagation();
        if (openMenu) {
          openMenu.classList.remove("is-open");
          const moreBtn = document.querySelector<HTMLButtonElement>(".oc-hud-more-btn");
          moreBtn?.classList.remove("is-active");
          moreBtn?.setAttribute("aria-expanded", "false");
          moreBtn?.focus({ preventScroll: true });
        }
        if (openDrawer) {
          openDrawer.classList.remove("is-open", "is-writing");
        }
        return;
      }
      if (ev.key === "Tab" && !ev.shiftKey && openMenu) {
        const active = document.activeElement;
        const items = Array.from(openMenu.querySelectorAll<HTMLButtonElement>(".oc-hud-menu-item:not([hidden])"));
        if (active instanceof Element && active.closest(".oc-hud-more-btn") && items.length > 0) {
          ev.preventDefault();
          items[0]!.focus();
        }
      }
    };
    const onIframeMessage = (ev: MessageEvent) => {
      if (ev.data?.type === "master-board:clicky-interaction") {
        scheduleVisionRefresh("interaction iframe");
      }
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("click", onClick, true);
    window.addEventListener("mousedown", onHudMouseDown, true);
    window.addEventListener("keydown", onHudKeyDown, true);
    window.addEventListener("message", onIframeMessage);

    // Also observe clicks inside same-origin iframe.pages-frame (e.g. clicking #5 Leurre or Étape 2!)
    const attachedDocs = new Set<Document>();
    const bindFrames = () => {
      for (const frame of getVisiblePageFrames()) {
        try {
          const fDoc = frame.contentDocument;
          if (fDoc && !attachedDocs.has(fDoc)) {
            attachedDocs.add(fDoc);
            fDoc.addEventListener("click", onClick, true);
          }
        } catch {
          // Cross-origin frame
        }
      }
    };
    bindFrames();
    const bindTimer = window.setInterval(bindFrames, 1200);

    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      window.clearInterval(bindTimer);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("mousedown", onHudMouseDown, true);
      window.removeEventListener("keydown", onHudKeyDown, true);
      window.removeEventListener("message", onIframeMessage);
      for (const fDoc of attachedDocs) {
        try {
          fDoc.removeEventListener("click", onClick, true);
        } catch {
          // Detached
        }
      }
    };
  }, [observer, route]);

  if (observer) return null;
  const routeKey = JSON.stringify(route);
  return (
    <>
      <ClickySpotlight />
      <ClickyLivingPaper routeKey={routeKey} />
      <ClickyExplorableStage routeKey={routeKey} />
      <ClickyLivePatchBar />
      <ClickyCircleOverlay />
    </>
  );
}
