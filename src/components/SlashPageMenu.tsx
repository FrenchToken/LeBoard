import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import {
  BookOpen,
  Bot,
  Code,
  FilePlus2,
  FileText,
  Folder,
  Hash,
  Heading2,
  Heading3,
  ImagePlus,
  Link2,
  List,
  ListChecks,
  Minus,
  Quote,
  Sparkles,
  StickyNote,
  Table2,
  Upload,
} from 'lucide-react';
import { api } from '../api';
import { refreshCatalogue, useCatalogue } from '../lib/catalogue';
import { catalogueOpenUrl } from '../lib/catalogueList';
import { localWikilinkSuggestions } from '../lib/references';
import { navigate } from '../router';
import { useI18n } from '../i18n';
import { detectSlashTrigger, type SlashTriggerMode } from '../../shared/library-fs';
import { formatWikilinkInsert, type WikilinkNodeKind, type WikilinkSuggestion } from '../../shared/wikilinks';
import { resolveActiveDocText } from './FlowFormatBar';
import type { FlowInlineRequest } from './FlowInlinePanel';
import '../styles/slash-page-menu.css';
export { detectSlashTrigger };

export interface SlashPageContext {
  /** Catalogue key of the current document (`artifact:<id>` or `page:<id>`), if any. */
  parentKey?: string | null;
  /** Native document artifact id, when editing a Library native document. */
  artifactId?: string | null;
  /** Latest revision of the native document, for `expectedRevision` guards. */
  revision?: string | null;
  /** Document title, for contextualizing `/ia` and `/agent`. */
  title?: string | null;
  folderPath?: string | null;
  project?: string | null;
  localProject?: string | null;
  /** Notify parent reader to reload/follow after `/ia`, `/image`, or suggestion mutations. */
  onDocumentMutated?: () => void;
}

export interface SlashMatch {
  mode: SlashTriggerMode;
  from: number;
  to: number;
  query: string;
  command?: string;
  coords: { left: number; top: number; bottom: number };
}

type BlockActionId = 'h2' | 'h3' | 'bullet' | 'todo' | 'quote' | 'code' | 'table' | 'hr';

type MenuItem =
  | { kind: 'create'; title: string }
  | { kind: 'link'; key: string; title: string; url: string; sub: string; nodeKind?: Exclude<WikilinkNodeKind, 'unresolved'>; insertText?: string }
  | { kind: 'open_ia'; title: string; sub: string; prompt: string; autoSubmit?: boolean }
  | { kind: 'open_image'; title: string; sub: string; prompt: string; tab: 'generate' | 'upload' }
  | { kind: 'open_agent'; title: string; sub: string; brief: string; target: 'coach' | 'tutor' | 'editor' | 't3' }
  | { kind: 'switch_mode'; targetMode: 'page' | 'link'; title: string; sub: string }
  | { kind: 'block'; block: BlockActionId; title: string; sub: string; keywords: string };

/**
 * Unified Notion `/` slash command palette + Obsidian `[[` wikilink menu attached to a live Tiptap Editor.
 * - `/ia` opens inline Clicky writing/rewriting at the cursor.
 * - `/image` generates an AI diagram/illustration or uploads a local image as a native ImageBlock.
 * - `/agent` delegates a brief to Coach, Tutor, Skills Editor, or a T3 thread.
 * - `/page` creates & links a nested sub-page; `[[` fuzzy-links existing Library documents.
 * - `/h2`, `/h3`, `/liste`, `/todo`, `/citation`, `/code`, `/tableau`, `/sep` insert Notion blocks.
 */
export function SlashPageMenu({
  editor,
  pageContext,
  enabled = true,
  onOpenInline,
}: {
  editor: Editor | null;
  pageContext?: SlashPageContext;
  enabled?: boolean;
  onOpenInline?: (req: FlowInlineRequest) => void;
}) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const catalogue = useCatalogue();
  const [match, setMatch] = useState<SlashMatch | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remoteSuggestions, setRemoteSuggestions] = useState<WikilinkSuggestion[] | null>(null);
  const matchRef = useRef<SlashMatch | null>(null);
  matchRef.current = match;
  const listRef = useRef<HTMLUListElement>(null);

  // Fetch fuzzy wikilink suggestions across pages, wiki concepts, sources, projects & tickets when in `[[` link mode.
  useEffect(() => {
    if (!match || match.mode !== 'link') {
      setRemoteSuggestions(null);
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void api
        .wikilinkSuggest(match.query, { exclude: pageContext?.parentKey ?? null, limit: 10 })
        .then(res => {
          if (!ctrl.signal.aborted) setRemoteSuggestions(res.suggestions);
        })
        .catch(() => {
          /* local fallback remains visible */
        });
    }, 65);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [match?.mode, match?.query, pageContext?.parentKey]);

  const entries = useMemo(
    () => (catalogue.data?.entries ?? []).filter(e => e.store !== 'course' && !e.private && !e.archivedAt && !e.replacedBy),
    [catalogue.data?.entries],
  );

  const items = useMemo<MenuItem[]>(() => {
    if (!match) return [];
    const q = match.query.trim();
    const qLow = q.toLowerCase();

    if (match.mode === 'ia') {
      return [
        {
          kind: 'open_ia',
          title: q
            ? (fr ? `Clicky · « ${q} »` : `Clicky · "${q}"`)
            : (fr ? 'Écrire ou modifier ici avec Clicky' : 'Write or edit here with Clicky'),
          sub: q
            ? (fr ? 'Entrée pour lancer tout de suite' : 'Press Enter to run now')
            : (fr ? 'Ouvre le prompt IA au curseur (suivi Accepter / Annuler)' : 'Opens inline AI prompt at cursor'),
          prompt: q,
          autoSubmit: q.length >= 4,
        },
      ];
    }

    if (match.mode === 'image') {
      return [
        {
          kind: 'open_image',
          title: q
            ? (fr ? `Générer un visuel IA : « ${q} »` : `Generate AI visual: "${q}"`)
            : (fr ? 'Générer une image ou un schéma IA' : 'Generate AI image or diagram'),
          sub: fr ? 'Schéma SVG net ou illustration IA · bloc image natif' : 'Crisp SVG diagram or AI illustration · native image block',
          prompt: q,
          tab: 'generate',
        },
        {
          kind: 'open_image',
          title: fr ? 'Importer une image depuis le Mac' : 'Upload an image file',
          sub: fr ? 'PNG, JPG, WebP ou SVG inséré sous ce paragraphe' : 'PNG, JPG, WebP or SVG inserted below',
          prompt: q,
          tab: 'upload',
        },
      ];
    }

    if (match.mode === 'agent') {
      const cmd = match.command ?? '';
      const defaultTarget: 'coach' | 'tutor' | 'editor' | 't3' =
        cmd === 'tutor' || cmd === 'tuteur'
          ? 'tutor'
          : cmd === 't3'
            ? 't3'
            : 'coach';
      const targets: Array<{ id: 'coach' | 'tutor' | 'editor' | 't3'; title: string; sub: string }> = [
        { id: 'coach', title: 'Coach', sub: fr ? 'Priorités, stratégie, revue de travail' : 'Priorities, strategy, work review' },
        { id: 'tutor', title: fr ? 'Tuteur' : 'Tutor', sub: fr ? 'Cours, exercices, fiches de révision' : 'Courses, exercises, revision notes' },
        { id: 't3', title: 'Thread T3 Code', sub: fr ? 'Code, benchmark, investigation multi-fichiers' : 'Code, benchmarks, multi-file work' },
        { id: 'editor', title: 'Skills Editor', sub: fr ? 'Améliorer un skill ou une instruction' : 'Improve a skill or instruction' },
      ];
      const sorted = [...targets].sort((a, b) => (a.id === defaultTarget ? -1 : b.id === defaultTarget ? 1 : 0));
      return sorted.map((tgt) => ({
        kind: 'open_agent',
        target: tgt.id,
        title: q ? `${tgt.title} · « ${q} »` : `${fr ? 'Déléguer à' : 'Delegate to'} ${tgt.title}`,
        sub: tgt.sub,
        brief: q,
      }));
    }

    if (match.mode === 'menu') {
      const allCommands: Array<{ item: MenuItem; search: string }> = [
        {
          item: {
            kind: 'open_ia',
            title: fr ? '/ia · Écrire ou modifier avec Clicky' : '/ia · Write or edit with Clicky',
            sub: fr ? 'Prompt IA inline au curseur ou sur ce bloc' : 'Inline AI prompt right at cursor',
            prompt: '',
          },
          search: 'ia ai ask write clicky rediger modifier prompt',
        },
        {
          item: {
            kind: 'open_image',
            title: fr ? '/image · Générer ou importer une image' : '/image · Generate or upload image',
            sub: fr ? 'Schéma SVG IA, illustration IA ou fichier local' : 'AI SVG diagram, illustration or local file',
            prompt: '',
            tab: 'generate',
          },
          search: 'image img photo visuel schema diagramme illustration upload importer',
        },
        {
          item: {
            kind: 'open_agent',
            title: fr ? '/agent · Déléguer à Coach, Tuteur ou T3' : '/agent · Delegate to Coach, Tutor or T3',
            sub: fr ? 'Envoie le contexte de ce document sans quitter la page' : 'Sends this document context in background',
            brief: '',
            target: 'coach',
          },
          search: 'agent coach tutor tuteur t3 deleguer thread',
        },
        {
          item: {
            kind: 'switch_mode',
            targetMode: 'page',
            title: fr ? '/page · Imbriquer une sous-page' : '/page · Nest a sub-page',
            sub: fr ? 'Crée une page liée dans la Bibliothèque' : 'Creates a linked sub-page in Library',
          },
          search: 'page subpage sous-page doc creer',
        },
        {
          item: {
            kind: 'switch_mode',
            targetMode: 'link',
            title: fr ? '[[ · Lier un document existant' : '[[ · Link an existing document',
            sub: fr ? 'Lien croisé Obsidian dans la carte' : 'Obsidian cross-link on the map',
          },
          search: 'link lien wikilink obsidian document',
        },
        {
          item: {
            kind: 'block',
            block: 'h2',
            title: fr ? 'Intertitre H2' : 'Subheading H2',
            sub: fr ? 'Intertitre dans ce bloc' : 'Inline subheading in this block',
            keywords: 'h2 titre intertitre heading subtitle',
          },
          search: 'h2 titre intertitre heading subtitle',
        },
        {
          item: {
            kind: 'block',
            block: 'h3',
            title: fr ? 'Intertitre H3' : 'Subheading H3',
            sub: fr ? 'Sous-intertitre dans ce bloc' : 'Inline small heading in this block',
            keywords: 'h3 titre intertitre heading',
          },
          search: 'h3 titre intertitre heading',
        },
        {
          item: {
            kind: 'block',
            block: 'bullet',
            title: fr ? 'Liste à puces' : 'Bulleted list',
            sub: fr ? 'Points clés' : 'Key bullet points',
            keywords: 'liste list puces bullet ul',
          },
          search: 'liste list puces bullet ul',
        },
        {
          item: {
            kind: 'block',
            block: 'todo',
            title: fr ? 'Checklist (tâches)' : 'To-do checklist',
            sub: fr ? 'Cases à cocher' : 'Checkboxes',
            keywords: 'todo task checklist tache cases',
          },
          search: 'todo task checklist tache cases',
        },
        {
          item: {
            kind: 'block',
            block: 'quote',
            title: fr ? 'Citation' : 'Blockquote',
            sub: fr ? 'Mettre en exergue un extrait' : 'Highlight a quote',
            keywords: 'quote citation callout',
          },
          search: 'quote citation callout',
        },
        {
          item: {
            kind: 'block',
            block: 'code',
            title: fr ? 'Bloc de code' : 'Code block',
            sub: fr ? 'Extrait technique' : 'Fenced code block',
            keywords: 'code snippet pre',
          },
          search: 'code snippet pre',
        },
        {
          item: {
            kind: 'block',
            block: 'table',
            title: fr ? 'Tableau' : 'Table',
            sub: fr ? 'Grille comparative 2×2' : '2×2 comparison table',
            keywords: 'table tableau grille',
          },
          search: 'table tableau grille',
        },
        {
          item: {
            kind: 'block',
            block: 'hr',
            title: fr ? 'Séparateur' : 'Divider',
            sub: fr ? 'Ligne horizontale' : 'Horizontal rule',
            keywords: 'sep hr divider separateur ligne',
          },
          search: 'sep hr divider separateur ligne',
        },
      ];
      return allCommands
        .filter((entry) => !qLow || entry.search.includes(qLow) || entry.item.title.toLowerCase().includes(qLow))
        .map((entry) => entry.item);
    }

    const filtered: MenuItem[] = match.mode === 'link'
      ? (remoteSuggestions ?? localWikilinkSuggestions(q, pageContext?.parentKey ?? null, 10)).map<MenuItem>(s => ({
          kind: 'link',
          key: s.key,
          title: s.title,
          url: s.url,
          sub: s.subtitle,
          nodeKind: s.kind,
          insertText: s.insertText,
        }))
      : entries
          .filter(e => e.key !== pageContext?.parentKey)
          .filter(e => !qLow || e.title.toLowerCase().includes(qLow) || e.id.toLowerCase().includes(qLow))
          .slice(0, 6)
          .map<MenuItem>(e => ({
            kind: 'link',
            key: e.key,
            title: e.title,
            url: catalogueOpenUrl(e),
            sub: [e.folderPath, e.project && e.project !== 'none' ? e.project : null].filter(Boolean).join(' · '),
            nodeKind: e.store === 'page' ? 'page' : 'document',
            insertText: formatWikilinkInsert({ kind: e.store === 'page' ? 'page' : 'document', rawId: e.id, title: e.title }),
          }));

    const out: MenuItem[] = [];
    if (match.mode === 'page') {
      out.push({ kind: 'create', title: q || (fr ? 'Nouvelle sous-page' : 'New sub-page') });
      out.push(...filtered);
    } else {
      out.push(...filtered);
      if (q.length >= 2 && !filtered.some(item => item.kind === 'link' && item.title.toLowerCase() === qLow)) {
        out.push({ kind: 'create', title: q });
      }
    }
    return out;
  }, [match, entries, remoteSuggestions, pageContext?.parentKey, fr]);

  useEffect(() => { setActiveIndex(0); setError(null); }, [match?.mode, match?.query]);

  // Keep the keyboard-selected option visible inside the scrollable 240 px palette.
  useEffect(() => {
    if (!match) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, match]);

  const insertLink = useCallback((ed: Editor, from: number, to: number, label: string, href: string) => {
    ed.chain()
      .focus()
      .deleteRange({ from, to })
      .insertContent([
        { type: 'text', text: label, marks: [{ type: 'link', attrs: { href } }] },
        { type: 'text', text: ' ' },
      ])
      .run();
  }, []);

  const insertWikilink = useCallback((ed: Editor, from: number, to: number, rawWikilink: string) => {
    ed.chain()
      .focus()
      .deleteRange({ from, to })
      .insertContent(`${rawWikilink} `)
      .run();
  }, []);

  const applyBlockAction = useCallback((ed: Editor, from: number, to: number, block: BlockActionId) => {
    const chain = ed.chain().focus().deleteRange({ from, to });
    if (block === 'h2') chain.toggleHeading({ level: 2 }).run();
    else if (block === 'h3') chain.toggleHeading({ level: 3 }).run();
    else if (block === 'bullet') chain.toggleBulletList().run();
    else if (block === 'todo') chain.toggleTaskList().run();
    else if (block === 'quote') chain.toggleBlockquote().run();
    else if (block === 'code') chain.toggleCodeBlock().run();
    else if (block === 'table') chain.insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run();
    else if (block === 'hr') chain.setHorizontalRule().run();
  }, []);

  const choose = useCallback(async (item: MenuItem, openAfter = false) => {
    const cur = matchRef.current;
    if (!editor || !cur || busy) return;

    if (item.kind === 'block') {
      applyBlockAction(editor, cur.from, cur.to, item.block);
      setMatch(null);
      return;
    }

    if (item.kind === 'switch_mode') {
      const replacement = item.targetMode === 'page' ? '/page ' : '[[';
      editor.chain().focus().deleteRange({ from: cur.from, to: cur.to }).insertContent(replacement).run();
      return;
    }

    if (item.kind === 'open_ia') {
      const { blockId, blockText } = resolveActiveDocText(editor);
      editor.chain().focus().deleteRange({ from: cur.from, to: cur.to }).run();
      setMatch(null);
      onOpenInline?.({
        kind: 'ia',
        initialPrompt: item.prompt,
        autoSubmit: item.autoSubmit,
        blockId,
        selectedText: '',
        blockText: blockText.replace(/\/(?:ia|ai|ask|write_ia|write)\b[^\n]*/i, '').trim(),
        coords: cur.coords,
      });
      return;
    }

    if (item.kind === 'open_image') {
      const { blockId } = resolveActiveDocText(editor);
      editor.chain().focus().deleteRange({ from: cur.from, to: cur.to }).run();
      setMatch(null);
      onOpenInline?.({
        kind: 'image',
        initialPrompt: item.prompt,
        initialTab: item.tab,
        afterBlockId: blockId,
        coords: cur.coords,
      });
      return;
    }

    if (item.kind === 'open_agent') {
      const { blockId, blockText } = resolveActiveDocText(editor);
      editor.chain().focus().deleteRange({ from: cur.from, to: cur.to }).run();
      setMatch(null);
      onOpenInline?.({
        kind: 'agent',
        initialBrief: item.brief,
        initialTarget: item.target,
        blockId,
        blockText: blockText.replace(/\/(?:agent|coach|tutor|tuteur|t3)\b[^\n]*/i, '').trim(),
        coords: cur.coords,
      });
      return;
    }

    if (item.kind === 'link') {
      if (cur.mode === 'link' && item.insertText) {
        insertWikilink(editor, cur.from, cur.to, item.insertText);
      } else {
        insertLink(editor, cur.from, cur.to, item.title, item.url);
      }
      setMatch(null);
      if (openAfter) navigate(item.url);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const created = await api.createLibraryPage({
        title: item.title,
        parentKey: pageContext?.parentKey ?? null,
        folderPath: pageContext?.folderPath ?? null,
        project: pageContext?.project ?? null,
        localProject: pageContext?.localProject ?? null,
        lang: fr ? 'fr' : 'en',
      });
      if (cur.mode === 'link') {
        insertWikilink(editor, cur.from, cur.to, formatWikilinkInsert({ kind: 'document', rawId: created.id, title: created.title }));
      } else {
        insertLink(editor, cur.from, cur.to, `📄 ${created.title}`, created.url);
      }
      setMatch(null);
      refreshCatalogue();
      if (openAfter) navigate(created.url);
    } catch {
      setError(fr ? 'Création impossible.' : 'Could not create page.');
    } finally {
      setBusy(false);
    }
  }, [editor, busy, insertLink, insertWikilink, applyBlockAction, onOpenInline, pageContext, fr]);

  // Listen to editor selection/document updates to show/hide trigger menu
  useEffect(() => {
    if (!editor || !enabled) { setMatch(null); return; }
    const scan = () => {
      if (!editor.isEditable || !editor.isFocused) { setMatch(null); return; }
      const { selection } = editor.state;
      if (!selection.empty) { setMatch(null); return; }
      const { $from } = selection;
      if ($from.parent.type.spec.code || $from.parent.type.name === 'docHeading') { setMatch(null); return; }
      const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\n', '\uFFFC');
      const found = detectSlashTrigger(textBefore, $from.pos);
      if (!found) { setMatch(null); return; }
      try {
        const coords = editor.view.coordsAtPos(found.from);
        setMatch({ ...found, coords: { left: coords.left, top: coords.top, bottom: coords.bottom } });
      } catch {
        setMatch(null);
      }
    };
    const onBlur = () => {
      window.setTimeout(() => {
        if (!editor.isFocused) setMatch(null);
      }, 160);
    };
    editor.on('update', scan);
    editor.on('selectionUpdate', scan);
    editor.on('blur', onBlur);
    return () => {
      editor.off('update', scan);
      editor.off('selectionUpdate', scan);
      editor.off('blur', onBlur);
    };
  }, [editor, enabled]);

  // Keyboard navigation while menu is open
  useEffect(() => {
    if (!editor || !match || !items.length) return;
    const dom = editor.view.dom;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchRef.current) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex(i => (i + 1) % items.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex(i => (i - 1 + items.length) % items.length);
      } else if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        const selected = items[activeIndex] ?? items[0];
        if (selected) void choose(selected, event.shiftKey);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMatch(null);
      }
    };
    dom.addEventListener('keydown', onKeyDown, true);
    return () => dom.removeEventListener('keydown', onKeyDown, true);
  }, [editor, match, items, activeIndex, choose]);

  if (!match || !items.length) return null;

  const left = Math.max(12, Math.min(match.coords.left, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 340));
  const top = Math.min(match.coords.bottom + 6, (typeof window !== 'undefined' ? window.innerHeight : 800) - 300);

  const headLabel =
    match.mode === 'menu'
      ? (fr ? '/ · Commandes IA, pages et blocs' : '/ · AI, pages & blocks')
      : match.mode === 'ia'
        ? (fr ? '/ia · Clicky dans ce bloc' : '/ia · Clicky in this block')
        : match.mode === 'image'
          ? (fr ? '/image · Visuel IA ou import' : '/image · AI visual or upload')
          : match.mode === 'agent'
            ? (fr ? '/agent · Déléguer en arrière-plan' : '/agent · Delegate in background')
            : match.mode === 'page'
              ? (fr ? '/page · Imbriquer une sous-page' : '/page · Nest a sub-page')
              : (fr ? '[[ · Lier un document (Obsidian)' : '[[ · Link a document (Obsidian)');

  const iconFor = (item: MenuItem) => {
    if (item.kind === 'create') return <FilePlus2 size={15} />;
    if (item.kind === 'link') {
      switch (item.nodeKind) {
        case 'wiki': return <BookOpen size={14} />;
        case 'source': return <BookOpen size={14} />;
        case 'project': return <Folder size={14} />;
        case 'ticket': return <Hash size={14} />;
        case 'note': return <StickyNote size={14} />;
        default: return match.mode === 'link' ? <Link2 size={14} /> : <FileText size={14} />;
      }
    }
    if (item.kind === 'open_ia') return <Sparkles size={14} />;
    if (item.kind === 'open_image') return item.tab === 'upload' ? <Upload size={14} /> : <ImagePlus size={14} />;
    if (item.kind === 'open_agent') return <Bot size={14} />;
    if (item.kind === 'switch_mode') return item.targetMode === 'page' ? <FilePlus2 size={14} /> : <Link2 size={14} />;
    switch (item.block) {
      case 'h2': return <Heading2 size={14} />;
      case 'h3': return <Heading3 size={14} />;
      case 'bullet': return <List size={14} />;
      case 'todo': return <ListChecks size={14} />;
      case 'quote': return <Quote size={14} />;
      case 'code': return <Code size={14} />;
      case 'table': return <Table2 size={14} />;
      case 'hr': return <Minus size={14} />;
    }
  };

  return (
    <div
      className="slash-page-menu"
      role="listbox"
      aria-label={headLabel}
      style={{ left, top }}
      onMouseDown={e => e.preventDefault()}
    >
      <div className="slash-page-menu__head">
        <span>{headLabel}</span>
        <kbd>↵</kbd>
      </div>
      <ul ref={listRef} className="slash-page-menu__list">
        {items.map((item, idx) => {
          const itemKey =
            item.kind === 'create'
              ? `create:${item.title}`
              : item.kind === 'link'
                ? item.key
                : item.kind === 'block'
                  ? `block:${item.block}`
                  : item.kind === 'open_image'
                    ? `image:${item.tab}`
                    : item.kind === 'open_agent'
                      ? `agent:${item.target}`
                      : item.kind === 'switch_mode'
                        ? `switch:${item.targetMode}`
                        : `ia:${idx}`;
          return (
            <li key={itemKey}>
              <button
                type="button"
                role="option"
                aria-selected={idx === activeIndex}
                disabled={busy}
                className={`slash-page-menu__item${idx === activeIndex ? ' is-active' : ''}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => void choose(item, false)}
              >
                <span className="slash-page-menu__icon" aria-hidden="true">
                  {iconFor(item)}
                </span>
                <span className="slash-page-menu__body">
                  <span className="slash-page-menu__title">
                    {item.kind === 'create'
                      ? (fr ? `Créer la sous-page « ${item.title} »` : `Create sub-page "${item.title}"`)
                      : item.title}
                  </span>
                  {item.kind === 'create' ? (
                    <span className="slash-page-menu__sub">
                      {fr ? 'Imbriquée ici · Shift+↵ pour ouvrir tout de suite' : 'Nested here · Shift+↵ to open immediately'}
                    </span>
                  ) : item.sub ? (
                    <span className="slash-page-menu__sub">{item.sub}</span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {error && <p className="slash-page-menu__err" role="alert">{error}</p>}
    </div>
  );
}
