import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import {
  Bot,
  Check,
  GitPullRequestDraft,
  ImagePlus,
  Loader2,
  Send,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../api';
import { parseMarkdownNodes } from '../lib/richMarkdown';
import { navigate } from '../router';
import { useI18n } from '../i18n';
import type { SlashPageContext } from './SlashPageMenu';
import { buildSuggestedBlockMarkdown } from './FlowFormatBar';

export type FlowInlineRequest =
  | {
      kind: 'ia';
      initialPrompt?: string;
      autoSubmit?: boolean;
      blockId: string | null;
      selectedText: string;
      blockText: string;
      coords: { left: number; top: number; bottom: number };
    }
  | {
      kind: 'image';
      initialPrompt?: string;
      initialTab?: 'generate' | 'upload';
      afterBlockId: string | null;
      coords: { left: number; top: number; bottom: number };
    }
  | {
      kind: 'agent';
      initialBrief?: string;
      initialTarget?: 'coach' | 'tutor' | 'editor' | 't3';
      blockId: string | null;
      blockText: string;
      coords: { left: number; top: number; bottom: number };
    }
  | {
      kind: 'suggest';
      blockId: string | null;
      selectedText: string;
      blockText: string;
      from: number;
      to: number;
      initialReplacement?: string;
      defaultDelete?: boolean;
      coords: { left: number; top: number; bottom: number };
    };

const IA_CHIPS_FR = ['Clarifier', 'Raccourcir', 'Développer avec un exemple', 'Mettre en tableau'];
const IA_CHIPS_EN = ['Clarify', 'Shorten', 'Expand with an example', 'Turn into a table'];

function replaceFirstOccurrence(haystack: string, needle: string, replacement: string): string {
  if (!needle) return replacement;
  const idx = haystack.indexOf(needle);
  if (idx < 0) return replacement;
  return `${haystack.slice(0, idx)}${replacement}${haystack.slice(idx + needle.length)}`;
}

/**
 * Compact floating inline composer anchored at the cursor/selection for:
 * - `/ia` (Clicky inline rewrite or draft insertion)
 * - `/image` (AI diagram/illustration generation or local image upload as a native ImageBlock)
 * - `/agent` (background delegation to Coach, Tutor, Skills Editor, or a T3 thread)
 * - `Suggérer` (Google Docs-style strikethrough deletion / replacement via RewriteTrace)
 */
export function FlowInlinePanel({
  editor,
  request,
  pageContext,
  onClose,
}: {
  editor: Editor | null;
  request: FlowInlineRequest | null;
  pageContext?: SlashPageContext;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const [text, setText] = useState('');
  const [caption, setCaption] = useState('');
  const [imageTab, setImageTab] = useState<'generate' | 'upload'>('generate');
  const [imageStyle, setImageStyle] = useState<'diagram' | 'illustration'>('diagram');
  const [uploadFile, setUploadFile] = useState<{
    name: string;
    mimeType: string;
    dataBase64: string;
    previewUrl: string;
    width: number;
    height: number;
  } | null>(null);
  const [agentTarget, setAgentTarget] = useState<'coach' | 'tutor' | 'editor' | 't3'>('coach');
  const [suggestNote, setSuggestNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [iaDraft, setIaDraft] = useState<string | null>(null);
  const [doneInfo, setDoneInfo] = useState<{ message: string; url?: string } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const autoSubmittedRef = useRef(false);

  // Reset form state and focus synchronously before paint so the very first keystroke is never dropped
  useLayoutEffect(() => {
    if (!request) return;
    setError(null);
    setBusy(false);
    setIaDraft(null);
    setDoneInfo(null);
    setUploadFile(null);
    setCaption('');
    setSuggestNote('');
    autoSubmittedRef.current = false;
    let initialVal = '';
    if (request.kind === 'ia') {
      initialVal = request.initialPrompt ?? '';
      setText(initialVal);
    } else if (request.kind === 'image') {
      initialVal = request.initialPrompt ?? '';
      setText(initialVal);
      setImageTab(request.initialTab ?? 'generate');
      setImageStyle('diagram');
    } else if (request.kind === 'agent') {
      initialVal = request.initialBrief ?? '';
      setText(initialVal);
      setAgentTarget(request.initialTarget ?? 'coach');
    } else if (request.kind === 'suggest') {
      initialVal = request.initialReplacement !== undefined
        ? request.initialReplacement
        : request.defaultDelete ? '' : request.selectedText;
      setText(initialVal);
    }
    const el = inputRef.current;
    if (el) {
      el.focus();
      const end = initialVal.length;
      try { el.setSelectionRange(end, end); } catch { /* ignore */ }
    }
  }, [request]);

  // Escape closes the inline panel cleanly
  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        editor?.commands.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [request, onClose, editor]);

  const runIa = async (promptOverride?: string) => {
    if (!request || request.kind !== 'ia' || busy) return;
    const question = (promptOverride ?? text).trim();
    if (!question) return;
    setBusy(true);
    setError(null);
    setIaDraft(null);
    try {
      const passage = (request.selectedText || request.blockText || '').trim();
      const res = await api.leclickyAsk({
        question,
        ...(passage ? { passage: passage.slice(0, 3800) } : {}),
        ...(pageContext?.artifactId ? { pageId: pageContext.artifactId, store: 'artifact' as const } : {}),
        ...(request.blockId ? { blockId: request.blockId } : {}),
        ...(pageContext?.revision ? { expectedRevision: pageContext.revision } : {}),
        ...(pageContext?.title ? { pageTitle: pageContext.title } : {}),
      });
      if (res.appliedRewrite) {
        pageContext?.onDocumentMutated?.();
        onClose();
        return;
      }
      const drafted = (res.suggestedInsert?.afterText ?? res.answer ?? '').trim();
      if (drafted) {
        setIaDraft(drafted);
      } else {
        setError(fr ? 'Aucune proposition renvoyée.' : 'No suggestion returned.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : (fr ? 'Erreur lors de la demande IA.' : 'AI request failed.'));
    } finally {
      setBusy(false);
    }
  };

  // Auto-submit when invoked via `/ia <prompt>` + Enter
  useEffect(() => {
    if (request?.kind === 'ia' && request.autoSubmit && request.initialPrompt && !autoSubmittedRef.current) {
      autoSubmittedRef.current = true;
      void runIa(request.initialPrompt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  if (!request) return null;

  const insertDraftIntoEditor = () => {
    if (!editor || !iaDraft) return;
    const nodes = parseMarkdownNodes(iaDraft);
    if (nodes.length === 1 && nodes[0].type === 'paragraph') {
      editor.chain().focus().insertContent(nodes[0].content ?? []).run();
    } else if (nodes.length > 0) {
      editor.chain().focus().insertContent(nodes).run();
    } else {
      editor.chain().focus().insertContent(iaDraft).run();
    }
    onClose();
  };

  const handleFilePick = (file: File | null) => {
    if (!file) return;
    setError(null);
    if (file.size > 6 * 1024 * 1024) {
      setError(fr ? 'Image trop lourde (max 6 Mo).' : 'Image too large (max 6 MB).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) return;
      const img = new Image();
      img.onload = () => {
        setUploadFile({
          name: file.name,
          mimeType: file.type || 'image/png',
          dataBase64: dataUrl,
          previewUrl: dataUrl,
          width: img.naturalWidth || 1200,
          height: img.naturalHeight || 680,
        });
      };
      img.onerror = () => {
        setUploadFile({
          name: file.name,
          mimeType: file.type || 'image/png',
          dataBase64: dataUrl,
          previewUrl: dataUrl,
          width: 1200,
          height: 680,
        });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  };

  const submitImage = async () => {
    if (request.kind !== 'image' || busy) return;
    if (!pageContext?.artifactId) {
      setError(fr ? 'Insertion d’image disponible uniquement sur un document natif.' : 'Image insertion requires a native document.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (imageTab === 'upload') {
        if (!uploadFile) {
          setError(fr ? 'Choisis d’abord un fichier image.' : 'Pick an image file first.');
          setBusy(false);
          return;
        }
        await api.insertArtifactImage(pageContext.artifactId, {
          mode: 'upload',
          filename: uploadFile.name,
          mimeType: uploadFile.mimeType,
          dataBase64: uploadFile.dataBase64,
          alt: caption.trim() || uploadFile.name.replace(/\.[^.]+$/, ''),
          caption: caption.trim() || undefined,
          width: uploadFile.width,
          height: uploadFile.height,
          afterBlockId: request.afterBlockId,
          expectedRevision: pageContext.revision ?? null,
        });
      } else {
        const prompt = text.trim();
        if (prompt.length < 2) {
          setError(fr ? 'Décris le visuel ou le schéma à générer.' : 'Describe the diagram or image to generate.');
          setBusy(false);
          return;
        }
        await api.insertArtifactImage(pageContext.artifactId, {
          mode: 'generate',
          prompt,
          style: imageStyle,
          alt: prompt.slice(0, 180),
          caption: caption.trim() || prompt.slice(0, 260),
          afterBlockId: request.afterBlockId,
          expectedRevision: pageContext.revision ?? null,
        });
      }
      pageContext.onDocumentMutated?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : (fr ? 'Impossible d’insérer l’image.' : 'Could not insert image.'));
    } finally {
      setBusy(false);
    }
  };

  const submitAgent = async () => {
    if (request.kind !== 'agent' || busy) return;
    const brief = text.trim();
    if (!brief) return;
    setBusy(true);
    setError(null);
    const docHeader = [
      pageContext?.title ? `Document : ${pageContext.title}` : null,
      typeof window !== 'undefined' ? `URL : ${window.location.pathname}` : null,
      request.blockId ? `Bloc : #${request.blockId}` : null,
      request.blockText ? `Extrait : « ${request.blockText.slice(0, 260)} »` : null,
    ]
      .filter(Boolean)
      .join('\n');
    const fullMessage = docHeader ? `${docHeader}\n\nDemande d'Owner :\n${brief}` : brief;
    try {
      if (agentTarget === 't3') {
        const res = await api.leclickyTool('ask_thread', {
          title: pageContext?.title ? `${pageContext.title} — ${brief.slice(0, 48)}` : brief.slice(0, 72),
          message: fullMessage,
        });
        const url = typeof res.url === 'string' ? res.url : '/agents';
        setDoneInfo({
          message: fr ? 'Délégué dans un thread T3 Code.' : 'Delegated to a T3 Code thread.',
          url,
        });
      } else {
        const res = await api.leclickyTool('talk_to_agent', {
          target: agentTarget,
          message: fullMessage,
        });
        const url = typeof res.url === 'string' ? res.url : `/roles/${agentTarget}`;
        const label = agentTarget === 'coach' ? 'Coach' : agentTarget === 'tutor' ? (fr ? 'Tuteur' : 'Tutor') : 'Skills Editor';
        setDoneInfo({
          message: fr ? `Envoyé à ${label}.` : `Sent to ${label}.`,
          url,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : (fr ? 'Envoi à l’agent impossible.' : 'Could not reach agent.'));
    } finally {
      setBusy(false);
    }
  };

  const submitSuggestion = async (asDelete: boolean) => {
    if (request.kind !== 'suggest' || busy) return;
    const replacement = asDelete ? '' : text;
    if (!asDelete && replacement === request.selectedText) {
      setError(fr ? 'Modifie le texte ou clique sur « Proposer la suppression ».' : 'Edit the text or click "Suggest deletion".');
      return;
    }
    // If the block is saved with an id & revision, create a real tracked RewriteTrace (Avant / Réécrit + Accepter / Annuler).
    if (pageContext?.artifactId && pageContext?.revision && request.blockId) {
      setBusy(true);
      setError(null);
      try {
        // Compute exact Markdown via ProseMirror range transaction so repeated words, paragraph breaks,
        // bold/italic/color/highlight marks in the enclosing block are 100% preserved.
        const computed = editor
          ? buildSuggestedBlockMarkdown(editor, request.from, request.to, replacement)
          : null;
        const afterText = (computed ?? replaceFirstOccurrence(request.blockText, request.selectedText, replacement)).trim();
        const feedback = suggestNote.trim()
          ? `Suggestion Owner · ${suggestNote.trim()}`
          : asDelete
            ? (fr ? 'Suggestion Owner · suppression' : 'Owner suggestion · delete')
            : (fr ? 'Suggestion Owner · modification' : 'Owner suggestion · edit');
        await api.applyArtifactRewrite(pageContext.artifactId, {
          expectedRevision: pageContext.revision,
          blockId: request.blockId,
          field: 'markdown',
          afterText: afterText || '…',
          feedback,
        });
        pageContext.onDocumentMutated?.();
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : (fr ? 'Impossible d’enregistrer la suggestion.' : 'Could not record suggestion.'));
      } finally {
        setBusy(false);
      }
      return;
    }
    // Fallback for a brand-new unsaved paragraph: mark inline strikethrough + green suggested replacement right in FlowEditor
    if (editor) {
      const content = asDelete
        ? [{ type: 'text', text: request.selectedText, marks: [{ type: 'strike' }] }]
        : [
            { type: 'text', text: request.selectedText, marks: [{ type: 'strike' }] },
            { type: 'text', text: ' ' },
            { type: 'text', text: replacement, marks: [{ type: 'boardHighlight', attrs: { tone: 'green' } }] },
          ];
      editor.chain().focus().deleteRange({ from: request.from, to: request.to }).insertContent(content).run();
      onClose();
    }
  };

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const isPhone = vw <= 640;
  const panelWidth = Math.min(vw - 24, 420);
  const left = Math.max(12, Math.min(request.coords.left, vw - panelWidth - 12));
  // Reserve 104 px at the bottom on mobile so Clicky's floating dock never intercepts submit buttons.
  const bottomClearance = isPhone ? 104 : 24;
  const estimatedHeight = request.kind === 'image' && imageTab === 'upload' && uploadFile ? 380 : 320;
  const maxTop = Math.max(12, vh - bottomClearance - estimatedHeight);
  const top = Math.max(12, Math.min(request.coords.bottom + 8, maxTop));
  const maxHeight = Math.max(200, vh - top - bottomClearance);

  return (
    <div
      className="flow-inline-panel"
      role="dialog"
      aria-label={
        request.kind === 'ia'
          ? (fr ? 'Demander à Clicky (/ia)' : 'Ask Clicky (/ia)')
          : request.kind === 'image'
            ? (fr ? 'Insérer ou générer une image (/image)' : 'Insert or generate image (/image)')
            : request.kind === 'agent'
              ? (fr ? 'Déléguer à un agent (/agent)' : 'Delegate to agent (/agent)')
              : (fr ? 'Proposer une modification (Mode Suggestion)' : 'Suggest change (Suggestion mode)')
      }
      style={{ left, top, width: panelWidth, maxHeight }}
    >
      <div className="flow-inline-panel__head">
        <span className="flow-inline-panel__title">
          {request.kind === 'ia' && <><Sparkles size={14} aria-hidden="true" /><span>{fr ? '/ia · Clicky dans ce bloc' : '/ia · Clicky in this block'}</span></>}
          {request.kind === 'image' && <><ImagePlus size={14} aria-hidden="true" /><span>{fr ? '/image · Visuel IA ou fichier' : '/image · AI visual or upload'}</span></>}
          {request.kind === 'agent' && <><Bot size={14} aria-hidden="true" /><span>{fr ? '/agent · Déléguer en arrière-plan' : '/agent · Background delegation'}</span></>}
          {request.kind === 'suggest' && <><GitPullRequestDraft size={14} aria-hidden="true" /><span>{fr ? 'Suggestion suivie (Avant / Après)' : 'Tracked suggestion'}</span></>}
        </span>
        <button type="button" className="icon-btn icon-btn--sm" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose}>
          <X size={13} aria-hidden="true" />
        </button>
      </div>

      {request.kind === 'ia' && (
        <div className="flow-inline-panel__body">
          {request.selectedText && (
            <div className="flow-inline-panel__quote" title={request.selectedText}>
              « {request.selectedText.slice(0, 140)}{request.selectedText.length > 140 ? '…' : ''} »
            </div>
          )}
          <textarea
            ref={inputRef}
            autoFocus
            className="flow-inline-panel__textarea"
            rows={2}
            value={text}
            disabled={busy}
            placeholder={fr ? 'Ex. Rédige la transition, clarifie ce passage, ajoute un tableau…' : 'e.g. Rewrite clearly, add a comparison table, draft next paragraph…'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void runIa();
              }
            }}
          />
          <div className="flow-inline-panel__chips">
            {(fr ? IA_CHIPS_FR : IA_CHIPS_EN).map((chip) => (
              <button
                key={chip}
                type="button"
                className="flow-inline-panel__chip"
                disabled={busy}
                onClick={() => { setText(chip); void runIa(chip); }}
              >
                {chip}
              </button>
            ))}
          </div>
          {iaDraft && (
            <div className="flow-inline-panel__preview">
              <div className="flow-inline-panel__preview-text">{iaDraft}</div>
              <div className="flow-inline-panel__actions">
                <button type="button" className="btn btn--primary btn--sm" onClick={insertDraftIntoEditor}>
                  <Check size={13} aria-hidden="true" />{fr ? 'Insérer ici' : 'Insert here'}
                </button>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => setIaDraft(null)}>
                  {fr ? 'Réessayer' : 'Retry'}
                </button>
              </div>
            </div>
          )}
          {!iaDraft && (
            <div className="flow-inline-panel__actions">
              <button type="button" className="btn btn--primary btn--sm" disabled={busy || !text.trim()} onClick={() => void runIa()}>
                {busy ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}
                {busy ? (fr ? 'Clicky rédige…' : 'Clicky is writing…') : (fr ? 'Lancer' : 'Run')}
              </button>
              <span className="flow-inline-panel__hint">
                {request.blockId
                  ? (fr ? 'Modifie avec suivi Accepter / Annuler' : 'Tracked with Accept / Revert')
                  : (fr ? 'Insère directement au curseur' : 'Inserts at cursor')}
              </span>
            </div>
          )}
        </div>
      )}

      {request.kind === 'image' && (
        <div className="flow-inline-panel__body">
          <div className="flow-inline-panel__tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={imageTab === 'generate'}
              className={`flow-inline-panel__tab${imageTab === 'generate' ? ' is-active' : ''}`}
              onClick={() => setImageTab('generate')}
            >
              <Sparkles size={13} aria-hidden="true" />{fr ? 'Générer IA' : 'AI Generate'}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={imageTab === 'upload'}
              className={`flow-inline-panel__tab${imageTab === 'upload' ? ' is-active' : ''}`}
              onClick={() => setImageTab('upload')}
            >
              <Upload size={13} aria-hidden="true" />{fr ? 'Importer un fichier' : 'Upload file'}
            </button>
          </div>

          {imageTab === 'generate' ? (
            <>
              <textarea
                ref={inputRef}
                autoFocus
                className="flow-inline-panel__textarea"
                rows={2}
                value={text}
                disabled={busy}
                placeholder={fr ? 'Ex. Schéma architecture RAG (embeddings → vector DB → reranker → LLM)' : 'e.g. RAG pipeline architecture diagram with embeddings and reranker'}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void submitImage();
                  }
                }}
              />
              <div className="flow-inline-panel__chips">
                <button
                  type="button"
                  className={`flow-inline-panel__chip${imageStyle === 'diagram' ? ' is-active' : ''}`}
                  onClick={() => setImageStyle('diagram')}
                >
                  {fr ? 'Schéma SVG net' : 'Crisp SVG diagram'}
                </button>
                <button
                  type="button"
                  className={`flow-inline-panel__chip${imageStyle === 'illustration' ? ' is-active' : ''}`}
                  onClick={() => setImageStyle('illustration')}
                >
                  {fr ? 'Illustration IA' : 'AI illustration'}
                </button>
              </div>
            </>
          ) : (
            <div className="flow-inline-panel__upload">
              <label className="flow-inline-panel__drop">
                <Upload size={15} aria-hidden="true" />
                <span>{uploadFile ? uploadFile.name : (fr ? 'Choisir PNG, JPG, WebP ou SVG (max 6 Mo)' : 'Choose PNG, JPG, WebP or SVG (max 6 MB)')}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                  hidden
                  onChange={(e) => handleFilePick(e.target.files?.[0] ?? null)}
                />
              </label>
              {uploadFile && (
                <img className="flow-inline-panel__thumb" src={uploadFile.previewUrl} alt={uploadFile.name} />
              )}
            </div>
          )}

          <input
            type="text"
            className="flow-inline-panel__input"
            value={caption}
            disabled={busy}
            placeholder={fr ? 'Légende (optionnel)' : 'Caption (optional)'}
            onChange={(e) => setCaption(e.target.value)}
          />

          <div className="flow-inline-panel__actions">
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={busy || (imageTab === 'generate' ? text.trim().length < 2 : !uploadFile)}
              onClick={() => void submitImage()}
            >
              {busy ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <ImagePlus size={13} aria-hidden="true" />}
              {busy
                ? (fr ? 'Création en cours…' : 'Creating…')
                : imageTab === 'generate'
                  ? (fr ? 'Générer et insérer' : 'Generate & insert')
                  : (fr ? 'Insérer l’image' : 'Insert image')}
            </button>
            <span className="flow-inline-panel__hint">
              {fr ? 'Bloc image natif juste sous ce paragraphe' : 'Native image block right below'}
            </span>
          </div>
        </div>
      )}

      {request.kind === 'agent' && (
        <div className="flow-inline-panel__body">
          {doneInfo ? (
            <div className="flow-inline-panel__done">
              <span><Check size={14} aria-hidden="true" /> {doneInfo.message}</span>
              <div className="flow-inline-panel__actions">
                {doneInfo.url && (
                  <button type="button" className="btn btn--secondary btn--sm" onClick={() => { onClose(); navigate(doneInfo.url!); }}>
                    {fr ? 'Ouvrir' : 'Open'}
                  </button>
                )}
                <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>
                  {fr ? 'Fermer' : 'Close'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flow-inline-panel__chips">
                {([
                  ['coach', 'Coach'],
                  ['tutor', fr ? 'Tuteur' : 'Tutor'],
                  ['editor', 'Skills Editor'],
                  ['t3', 'Thread T3'],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`flow-inline-panel__chip${agentTarget === id ? ' is-active' : ''}`}
                    onClick={() => setAgentTarget(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <textarea
                ref={inputRef}
                autoFocus
                className="flow-inline-panel__textarea"
                rows={3}
                value={text}
                disabled={busy}
                placeholder={fr ? 'Brief pour l’agent (le titre du document et ce paragraphe sont joints automatiquement)…' : 'Brief for the agent (document title and current block are attached automatically)…'}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void submitAgent();
                  }
                }}
              />
              <div className="flow-inline-panel__actions">
                <button type="button" className="btn btn--primary btn--sm" disabled={busy || !text.trim()} onClick={() => void submitAgent()}>
                  {busy ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <Send size={13} aria-hidden="true" />}
                  {busy ? (fr ? 'Envoi…' : 'Sending…') : (fr ? 'Déléguer' : 'Delegate')}
                </button>
                <span className="flow-inline-panel__hint">Cmd+↵</span>
              </div>
            </>
          )}
        </div>
      )}

      {request.kind === 'suggest' && (
        <div className="flow-inline-panel__body">
          <div className="flow-inline-panel__del-preview">
            <span className="flow-inline-panel__del-label">{fr ? 'Passage sélectionné' : 'Selected text'}</span>
            <del>{request.selectedText}</del>
          </div>
          <textarea
            ref={inputRef}
            autoFocus
            className="flow-inline-panel__textarea"
            rows={2}
            value={text}
            disabled={busy}
            placeholder={fr ? 'Nouveau texte proposé (laisse vide pour proposer une suppression)…' : 'Proposed replacement (leave blank to suggest deletion)…'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void submitSuggestion(!text.trim());
              }
            }}
          />
          <input
            type="text"
            className="flow-inline-panel__input"
            value={suggestNote}
            disabled={busy}
            placeholder={fr ? 'Raison / note pour l’agent (optionnel)' : 'Reason / note for agent (optional)'}
            onChange={(e) => setSuggestNote(e.target.value)}
          />
          <div className="flow-inline-panel__actions">
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={busy || !text.trim() || text === request.selectedText}
              onClick={() => void submitSuggestion(false)}
            >
              {busy ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
              {fr ? 'Proposer la modif' : 'Suggest edit'}
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm flow-inline-panel__danger-btn"
              disabled={busy}
              onClick={() => void submitSuggestion(true)}
            >
              <Trash2 size={13} aria-hidden="true" />
              {fr ? 'Proposer la suppression' : 'Suggest delete'}
            </button>
          </div>
        </div>
      )}

      {error && <p className="slash-page-menu__err" role="alert">{error}</p>}
    </div>
  );
}
