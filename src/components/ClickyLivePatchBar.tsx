import { useEffect, useState } from "react";
import { Check, Undo2, Sparkles } from "lucide-react";
import { api } from "../api";
import {
  getClickyStudioSnapshot,
  revertLivePagePatch,
  setClickyLivePatch,
  subscribeClickyStudio,
  toggleLivePagePatchView,
  type ClickyLivePatchState,
} from "../lib/leclickyBridge";

export const PAGE_PATCHED_EVENT = "master-board:page-patched";

export function ClickyLivePatchBar() {
  const [patch, setPatch] = useState<ClickyLivePatchState | null>(
    () => getClickyStudioSnapshot().livePatch,
  );

  useEffect(() => {
    return subscribeClickyStudio((snap) => setPatch(snap.livePatch));
  }, []);

  if (!patch) return null;

  const commit = async () => {
    if (patch.committing) return;
    setClickyLivePatch({ ...patch, committing: true, error: null });
    try {
      const res = await api.leclickyPatchCommit({
        pageId: patch.pageId,
        baseVersion: patch.baseVersion,
        targetId: patch.targetId,
        domId: patch.domId ?? null,
        originalHtml: patch.originalHtml,
        originalText: patch.originalText,
        patchHtml: patch.patchHtml,
        mode: patch.mode,
        summary: patch.summary,
        noteId: patch.noteId,
      });
      setClickyLivePatch(null);
      window.dispatchEvent(
        new CustomEvent(PAGE_PATCHED_EVENT, {
          detail: {
            pageId: res.id,
            version: res.version,
            summary: res.summary,
          },
        }),
      );
    } catch (err) {
      setClickyLivePatch({
        ...patch,
        committing: false,
        error: err instanceof Error ? err.message : "Échec de l’enregistrement v+1.",
      });
    }
  };

  return (
    <div className="clicky-patch-bar" role="region" aria-label="Validation du patch live Clicky" data-clicky-patch-bar="open">
      <div className="clicky-patch-bar__info">
        <div className="clicky-patch-bar__title">
          <Sparkles size={13} style={{ verticalAlign: "-2px", marginRight: 5 }} aria-hidden="true" />
          Patch live · {patch.changeTitle}
        </div>
        <div className="clicky-patch-bar__summary">
          {patch.error ? `Erreur : ${patch.error}` : patch.summary}
        </div>
      </div>

      <div className="clicky-patch-bar__seg" role="group" aria-label="Comparer avant et après">
        <button
          type="button"
          className={patch.view === "before" ? "is-active" : ""}
          disabled={patch.committing}
          onClick={() => toggleLivePagePatchView(patch.patchId, "before")}
        >
          Avant
        </button>
        <button
          type="button"
          className={patch.view === "after" ? "is-active" : ""}
          disabled={patch.committing}
          onClick={() => toggleLivePagePatchView(patch.patchId, "after")}
        >
          Après
        </button>
      </div>

      <div className="clicky-patch-bar__actions">
        <button
          type="button"
          className="clicky-stage__btn clicky-stage__btn--accent"
          disabled={patch.committing}
          onClick={() => void commit()}
          data-clicky-patch-action="commit"
        >
          <Check size={13} aria-hidden="true" />
          {patch.committing ? "Enregistrement…" : `Garder (v${patch.baseVersion + 1})`}
        </button>
        <button
          type="button"
          className="clicky-stage__btn"
          disabled={patch.committing}
          onClick={() => revertLivePagePatch(patch.patchId)}
          data-clicky-patch-action="revert"
        >
          <Undo2 size={13} aria-hidden="true" />
          Annuler
        </button>
      </div>
    </div>
  );
}
