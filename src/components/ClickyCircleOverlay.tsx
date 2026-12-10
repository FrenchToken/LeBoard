import { useEffect, useRef, useState } from "react";
import { UserDraw, selectionBounds } from "@leclicky/web";
import { MessageSquare, Mic, Sparkles, X, Zap } from "lucide-react";
import { getRecipient, MAIN_ROLES, setRoleDraft } from "../lib/personalAgents";
import { buildSurgicalBlockDraft, parseT3Recipient } from "../lib/t3SideChannel";
import { openT3InSideChannel } from "../lib/t3SideChannelActions";
import { companionStore } from "../state/companion";
import type { ClickyElementContext } from "../../shared/leclicky";
import { api } from "../api";
import {
  applyLivePagePatchPreview,
  askInRealtimeVoice,
  getClickyStudioSnapshot,
  inspectIframeRect,
  setClickyPenMode,
  setSelectedElementContext,
  subscribeClickyStudio,
  updateClickyStage,
  type ActiveArtifactMeta,
} from "../lib/leclickyBridge";

interface DisplayedNativeDoc {
  artifactId: string;
  revision: string;
  pinned: boolean;
  writable: boolean;
}

interface CircledTarget {
  element: ClickyElementContext;
  menuX: number;
  menuY: number;
  nativeDoc: DisplayedNativeDoc | null;
}

/** Reads the live mounted NativeReader state from `.ndoc__article` (requires both artifactId and revision; never guesses from URL). */
function getDisplayedNativeDoc(): DisplayedNativeDoc | null {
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

/** Fallback hit-test for native Board documents where blocks live in DOM `[data-block-id]` or editable FlowEditor `[data-block]`. */
function inspectNativeBlockRect(bounds: { x: number; y: number; width: number; height: number }): {
  element: ClickyElementContext;
  nativeDoc: DisplayedNativeDoc;
} | null {
  const nativeDoc = getDisplayedNativeDoc();
  if (!nativeDoc) return null;
  const blocks = Array.from(
    document.querySelectorAll<HTMLElement>(".ndoc__article [data-block-id], .ndoc__article [data-block]"),
  );
  if (!blocks.length) return null;

  const bx1 = bounds.x;
  const by1 = bounds.y;
  const bx2 = bounds.x + Math.max(8, bounds.width);
  const by2 = bounds.y + Math.max(8, bounds.height);

  let best: { el: HTMLElement; area: number } | null = null;
  for (const el of blocks) {
    const r = el.getBoundingClientRect();
    const ox = Math.max(0, Math.min(bx2, r.right) - Math.max(bx1, r.left));
    const oy = Math.max(0, Math.min(by2, r.bottom) - Math.max(by1, r.top));
    const area = ox * oy;
    if (area > 4 && (!best || area > best.area)) {
      best = { el, area };
    }
  }
  if (!best) return null;
  const el = best.el;
  const blockId = el.dataset.blockId || el.dataset.block || el.id || "";
  const text = (el.innerText || el.textContent || "").trim();
  if (!text) return null;

  // Find closest preceding section heading inside the native article
  let heading: string | null = null;
  const allHeadings = Array.from(document.querySelectorAll<HTMLElement>(".ndoc__article h2, .ndoc__article h3"));
  const elTop = el.getBoundingClientRect().top;
  for (const h of allHeadings) {
    if (h.getBoundingClientRect().top <= elTop + 8) heading = (h.textContent || "").trim();
  }

  return {
    nativeDoc,
    element: {
      targetId: blockId || `native-${Date.now()}`,
      tag: el.tagName.toLowerCase(),
      domId: blockId || null,
      sectionHeading: heading,
      text: text.slice(0, 1200),
      selectedText: text.slice(0, 400),
      htmlSnippet: el.outerHTML.slice(0, 4000),
      via: "circle",
      pageId: nativeDoc.artifactId,
      capturedAt: Date.now(),
    },
  };
}

export function ClickyCircleOverlay() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawRef = useRef<UserDraw | null>(null);
  const [penMode, setPenMode] = useState<boolean>(() => getClickyStudioSnapshot().penMode);
  const [artifact, setArtifact] = useState<ActiveArtifactMeta | null>(
    () => getClickyStudioSnapshot().activeArtifact,
  );
  const [hidePill, setHidePill] = useState<boolean>(
    () => getClickyStudioSnapshot().stage.open || Boolean(getClickyStudioSnapshot().livePatch),
  );
  const [circled, setCircled] = useState<CircledTarget | null>(null);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState<"explorable" | "patch" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [answerText, setAnswerText] = useState<string | null>(null);

  useEffect(() => {
    return subscribeClickyStudio((snap) => {
      setPenMode(snap.penMode);
      setArtifact(snap.activeArtifact);
      setHidePill(snap.stage.open || Boolean(snap.livePatch));
    });
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ud = new UserDraw(canvas, (points) => {
      if (points.length < 3) return;
      const bounds = selectionBounds(points, 6);
      setClickyPenMode(false);
      void inspectIframeRect(bounds).then((iframeEl) => {
        const nativeHit = iframeEl ? null : inspectNativeBlockRect(bounds);
        const el = iframeEl ?? nativeHit?.element ?? null;
        if (!el) return;
        setSelectedElementContext(el);
        const menuW = 340;
        const menuH = 228;
        const menuX = Math.max(12, Math.min(window.innerWidth - menuW - 12, bounds.x));
        const belowY = bounds.y + bounds.height + 12;
        const aboveY = bounds.y - menuH - 12;
        const menuY = belowY + menuH <= window.innerHeight - 12
          ? belowY
          : aboveY >= 12
            ? aboveY
            : Math.max(12, Math.min(window.innerHeight - menuH - 12, belowY));
        setCircled({ element: el, menuX, menuY, nativeDoc: nativeHit?.nativeDoc ?? null });
        setPrompt("");
        setError(null);
        setAnswerText(null);
      });
    });
    drawRef.current = ud;
    return () => {
      ud.destroy();
      drawRef.current = null;
    };
  }, []);

  useEffect(() => {
    drawRef.current?.setPenMode(penMode);
    if (penMode) {
      drawRef.current?.clear();
      setCircled(null);
    }
  }, [penMode]);

  useEffect(() => {
    if (!penMode && !circled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setClickyPenMode(false);
        setCircled(null);
        drawRef.current?.clear();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [penMode, circled]);

  const dismissMenu = () => {
    setCircled(null);
    setError(null);
    setAnswerText(null);
    drawRef.current?.clear();
  };

  const runExplorable = async () => {
    if (!circled || busy) return;
    const goal =
      prompt.trim() ||
      `Explique visuellement et interactivement cet élément : ${circled.element.text.slice(0, 140)}`;
    setBusy("explorable");
    setError(null);
    const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    updateClickyStage({
      open: true,
      tab: "explorable",
      loading: true,
      error: null,
      title: circled.element.figure?.label || circled.element.sectionHeading || "Explication animée",
      firstFact: circled.element.text.slice(0, 180),
      mode: "explorable",
      html: "",
      element: circled.element,
    });
    dismissMenu();
    try {
      const res = await api.leclickyExplorable({
        goal,
        mode: "explorable",
        route: window.location.pathname + window.location.search,
        pageId: artifact?.pageId,
        pageTitle: artifact?.title || document.title,
        firstFact: circled.element.text.slice(0, 180),
        theme,
        element: circled.element,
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
        element: circled.element,
      });
    } catch (err) {
      updateClickyStage({
        open: true,
        tab: "explorable",
        loading: false,
        error: err instanceof Error ? err.message : "Échec de génération du visuel interactif.",
      });
    } finally {
      setBusy(null);
    }
  };

  const circledNative = circled?.nativeDoc ?? null;
  const nativeEditable = Boolean(circledNative && !circledNative.pinned && circledNative.writable && circled?.element.domId);
  const canLiveRewrite = Boolean(artifact || nativeEditable);

  const runLivePatch = async () => {
    if (!circled || busy) return;
    const goal =
      prompt.trim() ||
      (circledNative
        ? "Réécris ce paragraphe de façon plus directe, claire et concrète en gardant tous les faits exacts."
        : "Transforme ce bloc en unité explorable claire et interactive (figure animée + contrôle manipulable + texte court) en gardant les faits exacts.");
    setBusy("patch");
    setError(null);
    setAnswerText(null);

    // Native document: recheck live mounted reader flags (pinned, writable, artifactId, revision) immediately before dispatch.
    if (circledNative && circled.element.domId) {
      const liveDoc = getDisplayedNativeDoc();
      if (!liveDoc) {
        setError("La fiche native n’est plus affichée. Reviens sur la fiche avant de modifier.");
        setBusy(null);
        return;
      }
      if (circledNative.pinned || liveDoc.pinned) {
        setError("Révision historique épinglée : ouvre la dernière version avant de modifier.");
        setBusy(null);
        return;
      }
      if (!circledNative.writable || !liveDoc.writable) {
        setError("Cette fiche est en lecture seule.");
        setBusy(null);
        return;
      }
      if (liveDoc.artifactId !== circledNative.artifactId || liveDoc.revision !== circledNative.revision) {
        setError("La fiche affichée a changé depuis ta capture. Entoure le bloc à nouveau sur la version actuelle.");
        setBusy(null);
        return;
      }
      try {
        const res = await api.leclickyAsk({
          question: goal,
          passage: circled.element.text.slice(0, 600),
          pageId: liveDoc.artifactId,
          store: "artifact",
          blockId: circled.element.domId,
          expectedRevision: liveDoc.revision,
          pageTitle: document.title || undefined,
          element: circled.element,
          persistReply: false,
        });
        if (res.appliedRewrite) {
          dismissMenu();
        } else if (res.conflict) {
          setError(res.answer || "Conflit de révision : recharge la dernière version avant de modifier.");
        } else {
          setAnswerText(res.answer || "Aucune modification proposée sur ce bloc.");
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Échec de la réécriture live.");
      } finally {
        setBusy(null);
      }
      return;
    }

    if (!artifact) {
      setBusy(null);
      return;
    }
    const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    try {
      const synthesized = await api.leclickyPatchElement({
        pageId: artifact.pageId,
        pageVersion: artifact.pageVersion,
        route: window.location.pathname + window.location.search,
        targetId: circled.element.targetId,
        domId: circled.element.domId ?? null,
        originalHtml: circled.element.htmlSnippet,
        originalText: circled.element.text,
        sectionHeading: circled.element.sectionHeading ?? null,
        goal,
        mode: circled.element.figure ? "replace_figure" : "replace_element",
        theme,
        fastPath: true,
      });
      const preview = await applyLivePagePatchPreview({
        pageId: artifact.pageId,
        baseVersion: artifact.pageVersion,
        targetId: circled.element.targetId,
        domId: circled.element.domId ?? null,
        quote: circled.element.selectedText || circled.element.text.slice(0, 100),
        patchHtml: synthesized.patchHtml,
        mode: synthesized.mode,
        changeTitle: synthesized.changeTitle,
        summary: synthesized.summary,
      });
      if (!preview.ok) {
        setError(preview.error);
      } else {
        dismissMenu();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Échec du patch live.");
    } finally {
      setBusy(null);
    }
  };

  const sendToMyAgent = () => {
    if (!circled) return;
    const draft = buildSurgicalBlockDraft({
      pageId: artifact?.pageId,
      pageTitle: artifact?.title || document.title,
      pageVersion: artifact?.pageVersion,
      domId: circled.element.domId ?? null,
      sectionHeading: circled.element.sectionHeading ?? null,
      tag: circled.element.tag,
      excerpt: circled.element.selectedText || circled.element.text,
      instruction: prompt.trim() || null,
    });
    const currentRecipient = getRecipient();
    const activeT3Id = parseT3Recipient(currentRecipient);
    if (activeT3Id) {
      openT3InSideChannel(activeT3Id, { quote: draft });
    } else if (currentRecipient && (MAIN_ROLES as readonly string[]).includes(currentRecipient)) {
      setRoleDraft(currentRecipient as (typeof MAIN_ROLES)[number], draft);
      companionStore.setOpen(true);
    } else {
      // Never silently switch to a random agent: open the side channel and copy the draft so Owner picks HIS agent.
      companionStore.setOpen(true);
      void navigator.clipboard?.writeText(draft).catch(() => undefined);
    }
    dismissMenu();
  };

  return (
    <>
      <canvas ref={canvasRef} className="clicky-circle-canvas" aria-hidden="true" />

      {penMode && (
        <div className="clicky-pen-dock" role="status">
          <span>Entoure n’importe quel graphe, chiffre ou texte sur la page</span>
          <button
            type="button"
            className="clicky-stage__btn"
            onClick={() => {
              setClickyPenMode(false);
              drawRef.current?.clear();
            }}
          >
            <X size={12} aria-hidden="true" />
            Annuler
          </button>
        </div>
      )}

      {circled && (
        <div
          className="clicky-circle-menu"
          style={{ left: circled.menuX, top: circled.menuY }}
          role="dialog"
          aria-label="Action Clicky sur l’élément entouré"
        >
          <div className="clicky-circle-menu__head">
            <span>
              Élément capturé · &lt;{circled.element.tag}&gt;
              {circled.element.sectionHeading ? ` · ${circled.element.sectionHeading.slice(0, 26)}` : ""}
            </span>
            <button type="button" className="clicky-stage__btn" onClick={dismissMenu} aria-label="Fermer">
              <X size={11} aria-hidden="true" />
            </button>
          </div>
          <div className="clicky-circle-menu__excerpt">{circled.element.text.slice(0, 140)}</div>
          <input
            type="text"
            className="clicky-circle-menu__input"
            placeholder={circledNative ? "Dis quoi changer… (ex : réécris plus direct, ajoute la source)" : "Question ou modif… (ex : refais en slider)"}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (nativeEditable) void runLivePatch();
                else void runExplorable();
              }
            }}
            autoFocus
          />
          {circledNative?.pinned && (
            <div className="clicky-circle-menu__answer" role="note">
              Révision historique en lecture seule — ouvre la dernière version pour réécrire ce bloc.
            </div>
          )}
          {answerText && <div className="clicky-circle-menu__answer" role="status">{answerText}</div>}
          {error && <div className="clicky-stage__error">{error}</div>}
          <div className="clicky-circle-menu__row">
            {canLiveRewrite && (
              <button
                type="button"
                className="clicky-stage__btn clicky-stage__btn--accent"
                disabled={busy !== null}
                onClick={() => void runLivePatch()}
                title={circledNative ? "Réécrit ce bloc en direct en mode barré (Passe 1/2/3)" : "Micro-retouche rapide (Flash, 1–3 s) directement sur ce bloc"}
                data-clicky-fast-patch
              >
                <Zap size={12} aria-hidden="true" />
                {busy === "patch" ? "Réécriture…" : circledNative ? "Réécrire live" : "Flash (1–3 s)"}
              </button>
            )}
            <button
              type="button"
              className="clicky-stage__btn"
              disabled={busy !== null}
              onClick={sendToMyAgent}
              title="Envoie ce bloc à ton agent actif (patch chirurgical sans sous-agent)"
              data-clicky-send-my-agent
            >
              <MessageSquare size={12} aria-hidden="true" />
              Mon agent
            </button>
            <button
              type="button"
              className="clicky-stage__btn"
              disabled={busy !== null}
              onClick={() => void runExplorable()}
            >
              <Sparkles size={12} aria-hidden="true" />
              {busy === "explorable" ? "Création…" : "Expliquer"}
            </button>
            <button
              type="button"
              className="clicky-stage__btn"
              disabled={busy !== null}
              onClick={() => {
                void askInRealtimeVoice({
                  question: prompt.trim() || "Explique-moi cet élément que je viens d’entourer.",
                  element: circled.element,
                  pageTitle: artifact?.title || document.title,
                });
                dismissMenu();
              }}
            >
              <Mic size={12} aria-hidden="true" />
              Voix
            </button>
          </div>
        </div>
      )}
    </>
  );
}
