import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import {
  Bold,
  ChevronDown,
  Code,
  GitPullRequestDraft,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListChecks,
  Palette,
  Quote,
  Sparkles,
  Strikethrough,
  Text,
  Trash2,
  Unlink,
} from 'lucide-react';
import {
  HIGHLIGHT_TONES,
  TEXT_COLOR_TONES,
  buildSuggestedBlockMarkdown as buildSuggestedBlockMarkdownFromState,
  type HighlightTone,
  type TextColorTone,
} from '../lib/richMarkdown';
import { useI18n } from '../i18n';
import '../styles/flow-format-bar.css';

export interface FlowSelectionPayload {
  blockId: string | null;
  selectedText: string;
  blockText: string;
  from: number;
  to: number;
  coords: { left: number; top: number; bottom: number };
}

type SubPanel = null | 'block' | 'color' | 'link';

interface BarGeom {
  left: number;
  top: number;
  bottom: number;
  blockId: string | null;
  selectedText: string;
  blockText: string;
  from: number;
  to: number;
}

const TONE_LABELS_FR: Record<TextColorTone, string> = {
  amber: 'Ambre',
  blue: 'Bleu',
  green: 'Vert',
  red: 'Rouge',
  purple: 'Violet',
  gray: 'Gris',
};

const TONE_LABELS_EN: Record<TextColorTone, string> = {
  amber: 'Amber',
  blue: 'Blue',
  green: 'Green',
  red: 'Red',
  purple: 'Purple',
  gray: 'Gray',
};

/** Resolve the enclosing `docText` block id and full plain text for the current ProseMirror selection. */
export function resolveActiveDocText(editor: Editor): { blockId: string | null; blockText: string } {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d >= 1; d--) {
    const node = $from.node(d);
    if (node.type.name === 'docText') {
      const id = typeof node.attrs?.blockId === 'string' ? node.attrs.blockId : null;
      return { blockId: id, blockText: node.textContent };
    }
  }
  return { blockId: null, blockText: '' };
}

/**
 * Compute the exact updated Markdown of the enclosing `docText` block after replacing the
 * ProseMirror range `[from, to]` with `replacement` (or deleting it when `replacement === ''`).
 * Never mutates the live editor state, preserves all paragraph breaks, bold/italic/color/highlight
 * marks, and targets only the exact selected occurrence even when a word repeats in the block.
 */
export function buildSuggestedBlockMarkdown(
  editor: Editor,
  from: number,
  to: number,
  replacement: string,
): string | null {
  return buildSuggestedBlockMarkdownFromState(editor.state, from, to, replacement);
}

/**
 * Notion-style floating rich formatting toolbar shown ABOVE selected text inside editable FlowEditor blocks.
 * Positioned above the selection so it never overlaps PageNotes' `.note-bar` (which renders below).
 */
export function FlowFormatBar({
  editor,
  enabled = true,
  suggestMode = false,
  onAskSelection,
  onSuggestSelection,
}: {
  editor: Editor | null;
  enabled?: boolean;
  suggestMode?: boolean;
  onAskSelection?: (payload: FlowSelectionPayload) => void;
  onSuggestSelection?: (payload: FlowSelectionPayload) => void;
}) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const [geom, setGeom] = useState<BarGeom | null>(null);
  const [panel, setPanel] = useState<SubPanel>(null);
  const [linkUrl, setLinkUrl] = useState('');
  const [, setTick] = useState(0);
  const barRef = useRef<HTMLDivElement>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<SubPanel>(null);
  panelRef.current = panel;

  const compute = useCallback(() => {
    if (!editor || !enabled || !editor.isEditable) {
      setGeom(null);
      setPanel(null);
      return;
    }
    const { selection } = editor.state;
    if (selection.empty) {
      if (panelRef.current !== 'link') {
        setGeom(null);
        setPanel(null);
      }
      return;
    }
    const { $from, $to } = selection;
    // Never show rich formatting toolbar inside a locked heading or code block
    if ($from.parent.type.name === 'docHeading' || $to.parent.type.name === 'docHeading') {
      setGeom(null);
      setPanel(null);
      return;
    }
    if ($from.parent.type.spec.code && $to.parent.type.spec.code) {
      setGeom(null);
      setPanel(null);
      return;
    }
    const selectedText = editor.state.doc.textBetween(selection.from, selection.to, '\n').trim();
    if (!selectedText) {
      setGeom(null);
      setPanel(null);
      return;
    }
    try {
      const start = editor.view.coordsAtPos(selection.from);
      const end = editor.view.coordsAtPos(selection.to);
      const top = Math.min(start.top, end.top);
      const bottom = Math.max(start.bottom, end.bottom);
      const midLeft = (start.left + end.right) / 2;
      const { blockId, blockText } = resolveActiveDocText(editor);
      setGeom({
        left: midLeft,
        top,
        bottom,
        blockId,
        selectedText,
        blockText,
        from: selection.from,
        to: selection.to,
      });
      setTick((n) => n + 1);
    } catch {
      setGeom(null);
    }
  }, [editor, enabled]);

  useEffect(() => {
    if (!editor || !enabled) {
      setGeom(null);
      setPanel(null);
      return;
    }
    const onBlur = () => {
      window.setTimeout(() => {
        const active = document.activeElement;
        if (active && barRef.current?.contains(active)) return;
        if (!editor.isFocused) {
          setGeom(null);
          setPanel(null);
        }
      }, 150);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (panelRef.current || geom)) {
        setPanel(null);
        if (!panelRef.current) setGeom(null);
      }
    };
    editor.on('selectionUpdate', compute);
    editor.on('transaction', compute);
    editor.on('blur', onBlur);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      editor.off('selectionUpdate', compute);
      editor.off('transaction', compute);
      editor.off('blur', onBlur);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [editor, enabled, compute, geom]);

  useEffect(() => {
    if (panel === 'link') {
      window.requestAnimationFrame(() => linkInputRef.current?.focus());
    }
  }, [panel]);

  if (!editor || !geom) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const barWidth = Math.min(vw - 24, 460);
  const clampedLeft = Math.max(12 + barWidth / 2, Math.min(geom.left, vw - 12 - barWidth / 2));
  // Always place ABOVE the selection (46 px clearance); if too close to viewport top, clamp cleanly at 10 px.
  const barTop = Math.max(10, geom.top - 48);
  // Open popovers ABOVE the bar whenever there is room so they never cover the selected text or `.note-bar` below.
  const popAbove = barTop >= 180;

  const activeColor = (editor.getAttributes('boardTextColor')?.tone as TextColorTone | undefined) ?? null;
  const activeHl = (editor.getAttributes('boardHighlight')?.tone as HighlightTone | undefined) ?? null;
  const activeLink = (editor.getAttributes('link')?.href as string | undefined) ?? '';

  const blockLabel = editor.isActive('heading', { level: 2 })
    ? 'H2'
    : editor.isActive('heading', { level: 3 })
      ? 'H3'
      : editor.isActive('taskList')
        ? (fr ? 'Tâches' : 'To-do')
        : editor.isActive('bulletList')
          ? (fr ? 'Liste' : 'List')
          : editor.isActive('blockquote')
            ? (fr ? 'Citation' : 'Quote')
            : editor.isActive('codeBlock')
              ? 'Code'
              : (fr ? 'Texte' : 'Text');

  const applyLink = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = linkUrl.trim();
    if (!raw) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
    } else {
      const safe = /^(https?:\/\/|\/|#)/i.test(raw) ? raw : `https://${raw}`;
      editor.chain().focus().extendMarkRange('link').setLink({ href: safe }).run();
    }
    setPanel(null);
  };

  const payload: FlowSelectionPayload = {
    blockId: geom.blockId,
    selectedText: geom.selectedText,
    blockText: geom.blockText,
    from: geom.from,
    to: geom.to,
    coords: { left: geom.left, top: geom.top, bottom: geom.bottom },
  };

  return (
    <div
      ref={barRef}
      className={`flow-format-bar${popAbove ? ' is-pop-above' : ''}`}
      role="toolbar"
      aria-label={fr ? 'Mise en forme du texte' : 'Text formatting'}
      style={{ left: clampedLeft, top: barTop }}
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).tagName !== 'INPUT') e.preventDefault();
      }}
    >
      <div className="flow-format-bar__row">
        <button
          type="button"
          className={`flow-format-bar__btn flow-format-bar__btn--wide${panel === 'block' ? ' is-active' : ''}`}
          aria-expanded={panel === 'block'}
          title={fr ? 'Type de bloc' : 'Turn into'}
          onClick={() => setPanel((p) => (p === 'block' ? null : 'block'))}
        >
          <span>{blockLabel}</span>
          <ChevronDown size={12} aria-hidden="true" />
        </button>

        <span className="flow-format-bar__sep" aria-hidden="true" />

        <button
          type="button"
          className={`flow-format-bar__btn${editor.isActive('bold') ? ' is-active' : ''}`}
          aria-pressed={editor.isActive('bold')}
          aria-label={fr ? 'Gras (Cmd+B)' : 'Bold (Cmd+B)'}
          title={fr ? 'Gras (Cmd+B)' : 'Bold (Cmd+B)'}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`flow-format-bar__btn${editor.isActive('italic') ? ' is-active' : ''}`}
          aria-pressed={editor.isActive('italic')}
          aria-label={fr ? 'Italique (Cmd+I)' : 'Italic (Cmd+I)'}
          title={fr ? 'Italique (Cmd+I)' : 'Italic (Cmd+I)'}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`flow-format-bar__btn${editor.isActive('strike') ? ' is-active' : ''}`}
          aria-pressed={editor.isActive('strike')}
          aria-label={fr ? 'Barré' : 'Strikethrough'}
          title={fr ? 'Barré' : 'Strikethrough'}
          onClick={() => editor.chain().focus().toggleStrike().run()}
        >
          <Strikethrough size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`flow-format-bar__btn${editor.isActive('code') ? ' is-active' : ''}`}
          aria-pressed={editor.isActive('code')}
          aria-label={fr ? 'Code en ligne' : 'Inline code'}
          title={fr ? 'Code en ligne' : 'Inline code'}
          onClick={() => editor.chain().focus().toggleCode().run()}
        >
          <Code size={14} aria-hidden="true" />
        </button>

        <button
          type="button"
          className={`flow-format-bar__btn${panel === 'color' || activeColor || activeHl ? ' is-active' : ''}`}
          aria-expanded={panel === 'color'}
          aria-label={fr ? 'Couleur et surlignage' : 'Text color and highlight'}
          title={fr ? 'Couleur & surlignage' : 'Color & highlight'}
          onClick={() => setPanel((p) => (p === 'color' ? null : 'color'))}
        >
          <Palette size={14} aria-hidden="true" />
          {(activeColor || activeHl) && (
            <span className={`flow-format-bar__dot flow-format-bar__dot--${activeColor ?? activeHl}`} aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          className={`flow-format-bar__btn${panel === 'link' || Boolean(activeLink) ? ' is-active' : ''}`}
          aria-expanded={panel === 'link'}
          aria-label={fr ? 'Lien' : 'Link'}
          title={fr ? 'Ajouter un lien' : 'Add link'}
          onClick={() => {
            setLinkUrl(activeLink);
            setPanel((p) => (p === 'link' ? null : 'link'));
          }}
        >
          <Link2 size={14} aria-hidden="true" />
        </button>

        {(onAskSelection || onSuggestSelection) && <span className="flow-format-bar__sep" aria-hidden="true" />}

        {onAskSelection && (
          <button
            type="button"
            className="flow-format-bar__btn flow-format-bar__btn--accent"
            aria-label={fr ? 'Réécrire IA' : 'AI Rewrite'}
            title={fr ? 'Réécrire ou enrichir ce passage dans le bloc (/ia)' : 'Rewrite or expand this passage in place (/ia)'}
            onClick={() => {
              setPanel(null);
              onAskSelection(payload);
            }}
          >
            <Sparkles size={13} aria-hidden="true" />
            <span className="flow-format-bar__label-full">{fr ? 'Réécrire IA' : 'AI Rewrite'}</span>
            <span className="flow-format-bar__label-short" aria-hidden="true">{fr ? 'Réécrire' : 'Rewrite'}</span>
          </button>
        )}

        {onSuggestSelection && (
          <button
            type="button"
            className={`flow-format-bar__btn flow-format-bar__btn--wide${suggestMode ? ' is-suggest' : ''}`}
            aria-label={fr ? 'Suggérer une modification' : 'Suggest edit'}
            title={fr ? 'Proposer une modification ou suppression en suivi (Google Docs)' : 'Suggest edit or deletion (track changes)'}
            onClick={() => {
              setPanel(null);
              onSuggestSelection(payload);
            }}
          >
            <GitPullRequestDraft size={13} aria-hidden="true" />
            <span className="flow-format-bar__label-full">{fr ? 'Suggérer' : 'Suggest'}</span>
            <span className="flow-format-bar__label-short" aria-hidden="true">{fr ? 'Sugg.' : 'Sugg.'}</span>
          </button>
        )}
      </div>

      {panel === 'block' && (
        <div className="flow-format-bar__popover flow-format-bar__popover--list" role="menu">
          <button type="button" role="menuitem" className="flow-format-bar__opt" onClick={() => { editor.chain().focus().setParagraph().run(); setPanel(null); }}>
            <Text size={14} aria-hidden="true" /><span>{fr ? 'Texte normal' : 'Plain text'}</span>
          </button>
          <button type="button" role="menuitem" className="flow-format-bar__opt" onClick={() => { editor.chain().focus().toggleHeading({ level: 2 }).run(); setPanel(null); }}>
            <Heading2 size={14} aria-hidden="true" /><span>{fr ? 'Intertitre H2' : 'Subheading H2'}</span>
          </button>
          <button type="button" role="menuitem" className="flow-format-bar__opt" onClick={() => { editor.chain().focus().toggleHeading({ level: 3 }).run(); setPanel(null); }}>
            <Heading3 size={14} aria-hidden="true" /><span>{fr ? 'Intertitre H3' : 'Subheading H3'}</span>
          </button>
          <button type="button" role="menuitem" className="flow-format-bar__opt" onClick={() => { editor.chain().focus().toggleBulletList().run(); setPanel(null); }}>
            <List size={14} aria-hidden="true" /><span>{fr ? 'Liste à puces' : 'Bulleted list'}</span>
          </button>
          <button type="button" role="menuitem" className="flow-format-bar__opt" onClick={() => { editor.chain().focus().toggleTaskList().run(); setPanel(null); }}>
            <ListChecks size={14} aria-hidden="true" /><span>{fr ? 'Checklist' : 'To-do list'}</span>
          </button>
          <button type="button" role="menuitem" className="flow-format-bar__opt" onClick={() => { editor.chain().focus().toggleBlockquote().run(); setPanel(null); }}>
            <Quote size={14} aria-hidden="true" /><span>{fr ? 'Citation' : 'Quote'}</span>
          </button>
          <button type="button" role="menuitem" className="flow-format-bar__opt" onClick={() => { editor.chain().focus().toggleCodeBlock().run(); setPanel(null); }}>
            <Code size={14} aria-hidden="true" /><span>{fr ? 'Bloc de code' : 'Code block'}</span>
          </button>
        </div>
      )}

      {panel === 'color' && (
        <div className="flow-format-bar__popover flow-format-bar__popover--palette" role="dialog" aria-label={fr ? 'Couleurs' : 'Colors'}>
          <div className="flow-format-bar__section-label">{fr ? 'Couleur du texte' : 'Text color'}</div>
          <div className="flow-format-bar__swatches">
            <button
              type="button"
              className={`flow-format-bar__swatch flow-format-bar__swatch--default${!activeColor ? ' is-selected' : ''}`}
              title={fr ? 'Par défaut' : 'Default'}
              onClick={() => { editor.chain().focus().unsetBoardTextColor().run(); setPanel(null); }}
            >
              A
            </button>
            {TEXT_COLOR_TONES.map((tone) => (
              <button
                key={tone}
                type="button"
                className={`flow-format-bar__swatch flow-format-bar__swatch--text-${tone}${activeColor === tone ? ' is-selected' : ''}`}
                title={fr ? TONE_LABELS_FR[tone] : TONE_LABELS_EN[tone]}
                aria-label={`${fr ? 'Texte' : 'Text'} ${fr ? TONE_LABELS_FR[tone] : TONE_LABELS_EN[tone]}`}
                onClick={() => {
                  if (activeColor === tone) editor.chain().focus().unsetBoardTextColor().run();
                  else editor.chain().focus().setBoardTextColor(tone).run();
                  setPanel(null);
                }}
              >
                A
              </button>
            ))}
          </div>

          <div className="flow-format-bar__section-label">{fr ? 'Surlignage' : 'Highlight'}</div>
          <div className="flow-format-bar__swatches">
            <button
              type="button"
              className={`flow-format-bar__swatch flow-format-bar__swatch--none${!activeHl ? ' is-selected' : ''}`}
              title={fr ? 'Aucun surlignage' : 'No highlight'}
              onClick={() => { editor.chain().focus().unsetBoardHighlight().run(); setPanel(null); }}
            >
              <Trash2 size={11} aria-hidden="true" />
            </button>
            {HIGHLIGHT_TONES.map((tone: HighlightTone) => (
              <button
                key={tone}
                type="button"
                className={`flow-format-bar__swatch flow-format-bar__swatch--hl-${tone}${activeHl === tone ? ' is-selected' : ''}`}
                title={fr ? TONE_LABELS_FR[tone] : TONE_LABELS_EN[tone]}
                aria-label={`${fr ? 'Surligner' : 'Highlight'} ${fr ? TONE_LABELS_FR[tone] : TONE_LABELS_EN[tone]}`}
                onClick={() => {
                  if (activeHl === tone) editor.chain().focus().unsetBoardHighlight().run();
                  else editor.chain().focus().setBoardHighlight(tone).run();
                  setPanel(null);
                }}
              >
                A
              </button>
            ))}
          </div>
        </div>
      )}

      {panel === 'link' && (
        <form className="flow-format-bar__popover flow-format-bar__popover--link" onSubmit={applyLink}>
          <input
            ref={linkInputRef}
            type="text"
            className="flow-format-bar__input"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder={fr ? 'https://… ou /bibliotheque/…' : 'https://… or /bibliotheque/…'}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setPanel(null); editor.commands.focus(); } }}
          />
          <button type="submit" className="btn btn--primary btn--sm">{fr ? 'OK' : 'Set'}</button>
          {activeLink && (
            <button
              type="button"
              className="flow-format-bar__btn"
              title={fr ? 'Retirer le lien' : 'Remove link'}
              onClick={() => { editor.chain().focus().extendMarkRange('link').unsetLink().run(); setPanel(null); }}
            >
              <Unlink size={13} aria-hidden="true" />
            </button>
          )}
        </form>
      )}
    </div>
  );
}
