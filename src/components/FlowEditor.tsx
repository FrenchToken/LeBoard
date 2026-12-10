import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { SlashPageMenu, type SlashPageContext } from './SlashPageMenu';
import { FlowFormatBar, resolveActiveDocText, type FlowSelectionPayload } from './FlowFormatBar';
import { FlowInlinePanel, type FlowInlineRequest } from './FlowInlinePanel';
import { api } from '../api';
import { Editor, Extension, Node, type JSONContent } from '@tiptap/core';
import { Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PmNode } from '@tiptap/pm/model';
import { Placeholder } from '@tiptap/extensions';
import { markdownKit, parseMarkdownNodes } from '../lib/richMarkdown';
import { blockAnchor, sectionAnchor } from '../lib/nativeDocument';
import { navigate } from '../router';
import { handleWikilinkClick, REFS, references } from './RichBody';
import { referencesVersion, subscribeReferences } from '../lib/references';

/*
 * #608: one flow of a native document (its headings and text blocks) as rich text he types in, with no Edit button.
 * It wears the reader's own tags and classes (`h2.ndoc-h`, `div.ndoc-block.ndoc-text > div.md.md--doc`), so the page
 * looks the same before and after a click. A heading stays a heading: Enter in it opens a paragraph under it,
 * Backspace at its start never merges it into the text above. Its own chunk, loaded with the reader.
 */

export interface FlowHandle {
  /** The editor's document now. */
  json: () => JSONContent;
  /** No text at all (an empty flow after a figure). */
  isEmpty: () => boolean;
  /** Gives the new text blocks their ids, so the next save keeps them (no history step). */
  assign: (ids: ReadonlyMap<number, string>) => void;
}

export interface FlowEvents { change: () => void }

/** « Edited by Tutor · 16 Nov » above a heading: its words and their full date, by heading id. */
export type SectionMarks = ReadonlyMap<string, { text: string; title: string }>;

const FlowDocument = Node.create({ name: 'doc', topNode: true, content: '(docHeading | docText)+' });

const DocHeading = Node.create({
  name: 'docHeading',
  content: 'text*',
  marks: '',
  defining: true,
  addAttributes: () => ({ blockId: { default: null, rendered: false }, level: { default: 2, rendered: false } }),
  parseHTML: () => [{ tag: 'h2.ndoc-h', attrs: { level: 2 } }, { tag: 'h3.ndoc-h', attrs: { level: 3 } }],
  renderHTML({ node }) {
    const level = node.attrs.level === 3 ? 3 : 2, id = node.attrs.blockId as string | null;
    return [`h${level}`, { class: `ndoc-h ndoc-h${level}`, ...(id ? { id: sectionAnchor(id), 'data-section': id, 'data-block': id, 'data-block-id': id } : {}) }, 0];
  },
});

const DocText = Node.create({
  name: 'docText',
  content: 'block+',
  addAttributes: () => ({ blockId: { default: null, rendered: false } }),
  parseHTML: () => [{ tag: 'div.ndoc-text' }],
  renderHTML({ node }) {
    const id = node.attrs.blockId as string | null;
    return ['div', { class: 'ndoc-block ndoc-text', ...(id ? { id: blockAnchor(id), 'data-block': id, 'data-block-id': id } : {}) }, ['div', { class: 'md md--doc' }, 0]];
  },
});

/** Enter, Backspace and Delete around a heading: a section is never split or merged away by a key. */
const HeadingKeys = Extension.create({
  name: 'flowHeadingKeys',
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { state } = editor, { $from, $to } = state.selection;
        if ($from.parent.type.name !== 'docHeading' || !$to.sameParent($from)) return false;
        const { docText, paragraph } = state.schema.nodes;
        const tr = state.tr;
        if (!state.selection.empty) tr.deleteSelection();
        const $at = tr.doc.resolve(tr.mapping.map($from.pos));
        const heading = $at.parent;
        if ($at.parentOffset === 0 && heading.content.size > 0) {
          // At its start: a paragraph above the heading.
          const above = $at.before();
          const previous = tr.doc.resolve(above).nodeBefore;
          if (previous?.type === docText) {
            tr.insert(above - 1, paragraph.create());
            tr.setSelection(TextSelection.create(tr.doc, above));
          } else {
            tr.insert(above, docText.create(null, paragraph.create()));
            tr.setSelection(TextSelection.create(tr.doc, above + 2));
          }
        } else {
          // Anywhere else: what follows the caret becomes the first paragraph under the heading.
          const tail = heading.content.cut($at.parentOffset);
          const below = $at.after() - ($at.end() - $at.pos);
          tr.delete($at.pos, $at.end());
          const next = tr.doc.resolve(below).nodeAfter;
          const line = paragraph.create(null, tail.size ? tail : null);
          if (next?.type === docText) tr.insert(below + 1, line);
          else tr.insert(below, docText.create(null, line));
          tr.setSelection(TextSelection.create(tr.doc, below + 2));
        }
        editor.view.dispatch(tr.scrollIntoView());
        return true;
      },
      Backspace: ({ editor }) => {
        const { state } = editor, { $from, empty } = state.selection;
        if (!empty || $from.parentOffset !== 0) return false;
        if ($from.parent.type.name === 'docHeading') {
          // At a heading's start: go to the end of the text above, never merge the heading into it.
          const before = $from.before();
          if (before > 0) editor.view.dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(before), -1)));
          return true;
        }
        // At the start of the first paragraph under a heading: an empty one goes, a full one stays.
        const depth = $from.depth;
        if (depth < 2 || $from.node(1).type.name !== 'docText' || $from.index(1) !== 0 || $from.index(depth - 1) !== 0) return false;
        const start = $from.before(1), above = state.doc.resolve(start).nodeBefore;
        if (above?.type.name !== 'docHeading') return false;
        const tr = state.tr;
        if ($from.parent.content.size === 0 && $from.depth === 2) {
          if ($from.node(1).childCount === 1) tr.delete(start, $from.after(1));
          else tr.delete($from.before(2), $from.after(2));
        }
        tr.setSelection(Selection.near(tr.doc.resolve(start), -1));
        editor.view.dispatch(tr);
        return true;
      },
      Delete: ({ editor }) => {
        const { state } = editor, { $from, empty } = state.selection;
        if (!empty || $from.parentOffset !== $from.parent.content.size) return false;
        if ($from.parent.type.name === 'docHeading') return true;
        // At the very end of a text block whose next node is a heading.
        if ($from.depth < 2 || $from.node(1).type.name !== 'docText' || $from.after(1) !== $from.end(1) + 1) return false;
        for (let depth = $from.depth; depth > 1; depth--) if ($from.index(depth - 1) !== $from.node(depth - 1).childCount - 1) return false;
        return state.doc.resolve($from.after(1)).nodeAfter?.type.name === 'docHeading';
      },
    };
  },
});

const MARKS = new PluginKey<DecorationSet>('flow-section-marks');
const PASS_MARKS = new PluginKey<DecorationSet>('flow-rewrite-pass-marks');

/** Accepted agent-rewrite pass hairlines (`data-rewrite-pass="1|2|3"`) decorated directly onto editable `docText` blocks. */
function rewritePassMarks(passMarks: RefObject<ReadonlyMap<string, number> | undefined>) {
  const draw = (doc: PmNode) => {
    const map = passMarks.current;
    if (!map || map.size === 0) return DecorationSet.empty;
    const found: Decoration[] = [];
    doc.forEach((node, pos) => {
      if (node.type.name !== 'docText') return;
      const id = node.attrs.blockId as string | null;
      const count = id ? map.get(id) : undefined;
      if (!count) return;
      const tier = Math.min(3, Math.max(1, count));
      found.push(Decoration.node(pos, pos + node.nodeSize, {
        'data-rewrite-pass': String(tier),
        title: `Modifié par l’agent · Passe ${count}`,
      }));
    });
    return DecorationSet.create(doc, found);
  };
  return Extension.create({
    name: 'flowRewritePassMarks',
    addProseMirrorPlugins() {
      return [new Plugin({
        key: PASS_MARKS,
        state: { init: (_, state) => draw(state.doc), apply: (tr, old, _before, state) => (tr.docChanged || tr.getMeta(PASS_MARKS) ? draw(state.doc) : old) },
        props: { decorations: state => PASS_MARKS.getState(state) },
      })];
    },
  });
}

/** The « Edited by … » line above each heading, drawn outside the text (never typed into, never searched). */
function sectionMarks(marks: RefObject<SectionMarks>) {
  const draw = (doc: PmNode) => {
    const found: Decoration[] = [];
    doc.forEach((node, pos) => {
      const id = node.type.name === 'docHeading' ? node.attrs.blockId as string | null : null;
      const mark = id ? marks.current.get(id) : undefined;
      if (!mark) return;
      found.push(Decoration.widget(pos, () => {
        const line = document.createElement('div');
        line.className = 'ndoc-edited';
        line.contentEditable = 'false';
        line.dataset.searchSkip = '';
        const who = document.createElement('span');
        who.className = 'ndoc-edited__who';
        who.textContent = mark.text;
        who.title = mark.title;
        line.append(who);
        return line;
      }, { side: -1, key: `${id}:${mark.text}`, ignoreSelection: true }));
    });
    return DecorationSet.create(doc, found);
  };
  return Extension.create({
    name: 'flowSectionMarks',
    addProseMirrorPlugins() {
      return [new Plugin({
        key: MARKS,
        state: { init: (_, state) => draw(state.doc), apply: (tr, old, _before, state) => (tr.docChanged || tr.getMeta(MARKS) ? draw(state.doc) : old) },
        props: { decorations: state => MARKS.getState(state) },
      })];
    },
  });
}

export default function FlowEditor({ content, label, placeholder, repository, marks, passMarks, handle, events, editable = true, suggestMode = false, pageContext }: {
  content: JSONContent;
  /** False while a refused save waits for him: his words stay on screen, no key changes them. */
  editable?: boolean;
  /** Google Docs-style Suggestion mode: Backspace/Delete on a selection opens a tracked suggestion instead of erasing. */
  suggestMode?: boolean;
  label: string;
  placeholder: string;
  repository: string | null;
  marks: SectionMarks;
  passMarks?: ReadonlyMap<string, number>;
  handle: RefObject<FlowHandle | null>;
  events: RefObject<FlowEvents>;
  /** Notion `/page`, `/ia`, `/image`, `/agent` & Obsidian `[[` context. */
  pageContext?: SlashPageContext;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const [editorInst, setEditorInst] = useState<Editor | null>(null);
  const [inlineRequest, setInlineRequest] = useState<FlowInlineRequest | null>(null);
  const markRef = useRef<SectionMarks>(marks);
  markRef.current = marks;
  const passMarkRef = useRef<ReadonlyMap<string, number> | undefined>(passMarks);
  passMarkRef.current = passMarks;
  const pageContextRef = useRef<SlashPageContext | undefined>(pageContext);
  pageContextRef.current = pageContext;
  const suggestModeRef = useRef(suggestMode);
  suggestModeRef.current = suggestMode;

  useLayoutEffect(() => {
    const instance = new Editor({
      element: host.current!,
      extensions: [
        ...markdownKit({ document: false }),
        FlowDocument, DocHeading, DocText, HeadingKeys,
        Placeholder.configure({ placeholder: ({ node }) => (node.type.name === 'paragraph' ? placeholder : ''), includeChildren: true, showOnlyCurrent: true }),
        references(repository),
        sectionMarks(markRef),
        rewritePassMarks(passMarkRef),
      ],
      content,
      injectCSS: false,
      autofocus: false,
      editorProps: {
        attributes: { class: 'ndoc-flow__text', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, spellcheck: 'true' },
        handlePaste: (view, event) => {
          const data = event.clipboardData;
          // Clipboard image paste -> upload & insert as a native ImageBlock right below the active block.
          const imgItem = data?.items ? [...data.items].find(it => it.type.startsWith('image/')) : undefined;
          const ctx = pageContextRef.current;
          if (imgItem && ctx?.artifactId) {
            const file = imgItem.getAsFile();
            if (file && file.size <= 6 * 1024 * 1024) {
              event.preventDefault();
              const { blockId } = resolveActiveDocText(instance);
              const reader = new FileReader();
              reader.onload = () => {
                const dataUrl = typeof reader.result === 'string' ? reader.result : '';
                if (!dataUrl) return;
                const img = new Image();
                const send = (w: number, h: number) => {
                  void api.insertArtifactImage(ctx.artifactId!, {
                    mode: 'upload',
                    filename: file.name || `capture-${Date.now()}.png`,
                    mimeType: file.type || 'image/png',
                    dataBase64: dataUrl,
                    alt: file.name ? file.name.replace(/\.[^.]+$/, '') : 'Image collée',
                    width: w,
                    height: h,
                    afterBlockId: blockId,
                    expectedRevision: ctx.revision ?? null,
                  }).then(() => ctx.onDocumentMutated?.()).catch(() => undefined);
                };
                img.onload = () => send(img.naturalWidth || 1200, img.naturalHeight || 680);
                img.onerror = () => send(1200, 680);
                img.src = dataUrl;
              };
              reader.readAsDataURL(file);
              return true;
            }
          }
          // Suggestion Mode: pasting plain text over a selection opens a tracked suggestion instead of overwriting.
          const pastedPlain = data?.getData('text/plain') ?? '';
          if (suggestModeRef.current && pastedPlain && !view.state.selection.empty && view.state.selection.$from.parent.type.name !== 'docHeading') {
            const { from, to } = view.state.selection;
            const selectedText = view.state.doc.textBetween(from, to, '\n').trim();
            if (selectedText) {
              event.preventDefault();
              const { blockId, blockText } = resolveActiveDocText(instance);
              try {
                const start = view.coordsAtPos(from);
                const end = view.coordsAtPos(to);
                setInlineRequest({
                  kind: 'suggest',
                  blockId,
                  selectedText,
                  blockText,
                  from,
                  to,
                  initialReplacement: pastedPlain,
                  defaultDelete: false,
                  coords: { left: start.left, top: Math.min(start.top, end.top), bottom: Math.max(start.bottom, end.bottom) },
                });
                return true;
              } catch {
                // Fall through if coords unavailable
              }
            }
          }
          // Markdown pasted as plain text keeps its lists and tables (as in the page editor, #358).
          const text = pastedPlain;
          if (!text || data?.types.includes('text/html') || view.state.selection.$from.parent.type.spec.code || view.state.selection.$from.parent.type.name === 'docHeading') return false;
          if (!text.includes('\n') && !/[*_`[#>|~]|^\s*([-+]|\d+[.)])\s/.test(text)) return false;
          const nodes = parseMarkdownNodes(text);
          if (!nodes.length) return false;
          instance.commands.insertContent(nodes.length === 1 && nodes[0].type === 'paragraph' ? nodes[0].content ?? [] : nodes);
          return true;
        },
        handleClick: (_view, _pos, event) => {
          if (handleWikilinkClick(event)) return true;
          // A link opens on click, as in the reading; the caret goes elsewhere.
          const link = (event.target as Element | null)?.closest?.('a[href]');
          if (!link || event.button !== 0) return false;
          const href = link.getAttribute('href') ?? '';
          if (href.startsWith('#')) { window.location.hash = href; return true; }
          if (href.startsWith('/')) { navigate(href); return true; }
          if (/^https?:\/\//i.test(href)) { window.open(href, '_blank', 'noopener,noreferrer'); return true; }
          return false;
        },
      },
      onUpdate: ({ transaction }) => { if (transaction.docChanged && !transaction.getMeta('flow-ids')) events.current.change(); },
    });
    editor.current = instance;
    setEditorInst(instance);
    handle.current = {
      json: () => instance.getJSON(),
      isEmpty: () => instance.state.doc.textContent.length === 0,
      assign: ids => {
        if (!ids.size) return;
        const tr = instance.state.tr;
        let index = 0;
        instance.state.doc.forEach((node, pos) => {
          const id = ids.get(index++);
          if (id && node.type.name === 'docText') tr.setNodeMarkup(pos, undefined, { ...node.attrs, blockId: id });
        });
        tr.setMeta('addToHistory', false).setMeta('flow-ids', true);
        instance.view.dispatch(tr);
      },
    };
    return () => { handle.current = null; setEditorInst(null); instance.destroy(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { editor.current?.setEditable(editable, false); }, [editable]);

  // Redraw reference & wikilink chips when the catalogue or ticket list finishes loading.
  useEffect(() => subscribeReferences(() => {
    const view = editor.current?.view;
    if (view && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(REFS, referencesVersion()).setMeta('addToHistory', false));
  }), []);

  // New « Edited by » words redraw the lines.
  useEffect(() => {
    const view = editor.current?.view;
    if (view && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(MARKS, true).setMeta('addToHistory', false));
  }, [marks]);

  // Accepted rewrite pass markers redraw when traces accept/revert.
  useEffect(() => {
    const view = editor.current?.view;
    if (view && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(PASS_MARKS, true).setMeta('addToHistory', false));
  }, [passMarks]);

  // Suggestion Mode: Backspace, Delete, Enter, or typing over selected text opens a tracked suggestion instead of silent overwrite.
  useEffect(() => {
    if (!editorInst || !editable || !suggestMode) return;
    const dom = editorInst.view.dom;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!suggestModeRef.current) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
      const isDelete = event.key === 'Backspace' || event.key === 'Delete';
      const isEnter = event.key === 'Enter';
      const isPrintable = event.key.length === 1;
      if (!isDelete && !isEnter && !isPrintable) return;
      const { selection } = editorInst.state;
      if (selection.empty) return;
      if (selection.$from.parent.type.name === 'docHeading' || selection.$to.parent.type.name === 'docHeading') return;
      const selectedText = editorInst.state.doc.textBetween(selection.from, selection.to, '\n').trim();
      if (!selectedText) return;
      event.preventDefault();
      event.stopPropagation();
      const { blockId, blockText } = resolveActiveDocText(editorInst);
      try {
        const start = editorInst.view.coordsAtPos(selection.from);
        const end = editorInst.view.coordsAtPos(selection.to);
        setInlineRequest({
          kind: 'suggest',
          blockId,
          selectedText,
          blockText,
          from: selection.from,
          to: selection.to,
          initialReplacement: isDelete ? '' : isEnter ? '\n' : event.key,
          defaultDelete: isDelete,
          coords: { left: start.left, top: Math.min(start.top, end.top), bottom: Math.max(start.bottom, end.bottom) },
        });
      } catch {
        // Fallback if coords unavailable
      }
    };
    dom.addEventListener('keydown', onKeyDown, true);
    return () => dom.removeEventListener('keydown', onKeyDown, true);
  }, [editorInst, editable, suggestMode]);

  const handleAskSelection = (sel: FlowSelectionPayload) => {
    setInlineRequest({
      kind: 'ia',
      initialPrompt: '',
      blockId: sel.blockId,
      selectedText: sel.selectedText,
      blockText: sel.blockText,
      coords: sel.coords,
    });
  };

  const handleSuggestSelection = (sel: FlowSelectionPayload) => {
    setInlineRequest({
      kind: 'suggest',
      blockId: sel.blockId,
      selectedText: sel.selectedText,
      blockText: sel.blockText,
      from: sel.from,
      to: sel.to,
      defaultDelete: false,
      coords: sel.coords,
    });
  };

  return (
    <>
      <div ref={host} className="ndoc-flow__host" />
      <FlowFormatBar
        editor={editorInst}
        enabled={editable}
        suggestMode={suggestMode}
        onAskSelection={handleAskSelection}
        onSuggestSelection={handleSuggestSelection}
      />
      <SlashPageMenu
        editor={editorInst}
        pageContext={pageContext}
        enabled={editable}
        onOpenInline={setInlineRequest}
      />
      <FlowInlinePanel
        editor={editorInst}
        request={inlineRequest}
        pageContext={pageContext}
        onClose={() => setInlineRequest(null)}
      />
    </>
  );
}
