import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { SlashPageMenu, type SlashPageContext } from './SlashPageMenu';
import { Editor, Extension, type JSONContent } from '@tiptap/core';
import { Plugin, PluginKey, Selection, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PmNode } from '@tiptap/pm/model';
import { Placeholder } from '@tiptap/extensions';
import { loadRich, markdownKit, parseMarkdownNodes, serializeRich, type RichLoad, type RichPlan } from '../lib/richMarkdown';
import { referencesVersion, resolveIssueUrl, resolvePage, resolveTicket, resolveWikilink, shortTitle, subscribeReferences, type Reference, type WikilinkReference } from '../lib/references';
import { privateName } from '../lib/privateName';
import { navigate } from '../router';
import { api } from '../api';
import { refreshCatalogue } from '../lib/catalogue';
import { isObserver } from '../lib/uiTelemetry';
import { WIKILINK_REGEX_SOURCE } from '../../shared/wikilinks';

/*
 * #358: the page body edited in place, as rich text (Tiptap on ProseMirror), saved as the exact Markdown it started
 * from (see lib/richMarkdown). The editor wears the rendered body's tags and classes, so a click places the caret at the
 * same point under the pointer and nothing moves. Its own chunk: loaded once, when a page can be edited.
 */

export { loadRich, serializeRich };
export type { RichLoad };

export interface RichHandle {
  /** The document as Markdown, exact for every block he did not touch. */
  markdown: () => string;
  focus: () => void;
}

export interface RichEvents {
  save: () => void;
  cancel: () => void;
  /** Focus left the editor for `related` (null: the window or nothing). */
  blur: (related: EventTarget | null) => void;
  /** The editor could not hold this body exactly: open the Markdown box. */
  refuse: () => void;
}

export default function RichBody({ load, body, at, reserve, label, placeholder, disabled, repository, pageContext, handle, events }: {
  load: { doc: JSONContent; plan: RichPlan };
  body: string;
  at: { x: number; y: number } | null;
  /** The rendered body's height: held while the editor mounts, so the page never gets shorter and never scrolls. */
  reserve: number | null;
  label: string;
  placeholder: string;
  disabled: boolean;
  repository: string | null;
  pageContext?: SlashPageContext;
  handle: RefObject<RichHandle | null>;
  events: RefObject<RichEvents>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const [editorInst, setEditorInst] = useState<Editor | null>(null);

  // Mounted before the first paint: the rendered body and the editor swap in one frame, the caret under the pointer.
  useLayoutEffect(() => {
    const instance = new Editor({
      element: host.current!,
      extensions: [
        ...markdownKit(),
        Placeholder.configure({ placeholder, showOnlyWhenEditable: false }),
        boardKeys(events),
        references(repository),
      ],
      content: load.doc,
      injectCSS: false,
      autofocus: false,
      editorProps: {
        attributes: { class: 'md md--reading doc-body__md doc-rich', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, spellcheck: 'true' },
        handlePaste: (view, event) => {
          // Markdown pasted as plain text keeps its headings, lists and tables; rich text and code keep the default.
          const data = event.clipboardData;
          const text = data?.getData('text/plain') ?? '';
          if (!text || data?.types.includes('text/html') || view.state.selection.$from.parent.type.spec.code) return false;
          // One plain line (a word, an address on a selected word) keeps the default paste and the link paste.
          if (!text.includes('\n') && !/[*_`[#>|~]|^\s*([-+]|\d+[.)])\s/.test(text)) return false;
          const nodes = parseMarkdownNodes(text);
          if (!nodes.length) return false;
          instance.commands.insertContent(nodes.length === 1 && nodes[0].type === 'paragraph' ? nodes[0].content ?? [] : nodes);
          return true;
        },
        handleClick: (_view, _pos, event) => handleWikilinkClick(event),
      },
      onBlur: ({ event }) => events.current.blur(event.relatedTarget),
    });
    editor.current = instance;
    setEditorInst(instance);
    host.current!.style.minHeight = '';
    if (serializeRich(load.plan, instance.getJSON().content ?? []) !== body) {
      events.current.refuse();
      return () => instance.destroy();
    }
    const view = instance.view;
    const hit = at ? view.posAtCoords({ left: at.x, top: at.y }) : null;
    const place = view.state.doc.resolve(hit ? hit.pos : view.state.doc.content.size);
    // In text, the caret goes exactly there. Right of a cell's text or past a block's end, it goes back to that text's
    // end; before a block, forward to its start.
    const back = !hit || place.index() >= place.parent.childCount;
    view.dispatch(view.state.tr.setSelection(place.parent.inlineContent ? Selection.near(place) : Selection.near(place, back ? -1 : 1)));
    view.focus();
    handle.current = {
      markdown: () => serializeRich(load.plan, instance.getJSON().content ?? []),
      focus: () => instance.view.focus(),
    };
    return () => { handle.current = null; instance.destroy(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { editor.current?.setEditable(!disabled, false); }, [disabled]);

  // Titles learned while he edits redraw the chips.
  useEffect(() => subscribeReferences(() => {
    const view = editor.current?.view;
    if (view && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(REFS, referencesVersion()));
  }), []);

  return (
    <>
      <div ref={host} className="doc-rich__host" style={reserve ? { minHeight: reserve } : undefined} />
      <SlashPageMenu editor={editorInst} pageContext={pageContext} enabled={!disabled} />
    </>
  );
}

/** ⌘↵ (or Ctrl+↵) saves and Esc cancels before any other key binding (a hard break also wants ⌘↵). */
function boardKeys(events: RefObject<RichEvents>) {
  return Extension.create({
    name: 'boardKeys',
    priority: 1000,
    addKeyboardShortcuts() {
      return {
        'Mod-Enter': () => { events.current.save(); return true; },
        // Ctrl+Enter saved in the Markdown box on a Mac too.
        'Ctrl-Enter': () => { events.current.save(); return true; },
        Escape: () => { events.current.cancel(); return true; },
      };
    },
  });
}

export const REFS = new PluginKey<DecorationSet>('board-references');

/**
 * The same chips as the rendered body, drawn over the text while he edits: `#350` keeps its text and gains its title,
 * a page path is shown as its title. The chip under the caret shows its source, so he can edit it.
 */
export function references(repository: string | null) {
  return Extension.create({
    name: 'boardReferences',
    addProseMirrorPlugins() {
      return [new Plugin({
        key: REFS,
        state: {
          init: (_, state) => referenceDecorations(state, repository),
          apply: (tr, old, _before, state) => (tr.docChanged || tr.selectionSet || tr.getMeta(REFS) !== undefined ? referenceDecorations(state, repository) : old),
        },
        props: { decorations: state => REFS.getState(state) },
      })];
    },
  });
}

const TICKET = /(?<![\w/#&.-])(?:([A-Za-z0-9][\w.-]*\/[\w.-]+))?#(\d{1,7})(?![\w-])/g;
const ISSUE_URL = /\bhttps:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+\/?(?![\w/])/g;
const PAGE_PATH = /(?<![\w/.:%-])\/(?:artifacts|bibliotheque)\/[\w%.-]*[\w%-]/g;
const WIKILINK = new RegExp(WIKILINK_REGEX_SOURCE, 'g');

/** Click handler shared by FlowEditor and RichBody for live-preview Obsidian wikilink chips. */
export function handleWikilinkClick(event: MouseEvent): boolean {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const el = (event.target as Element | null)?.closest?.('[data-wikilink-href], [data-wikilink-create]') as HTMLElement | null;
  if (!el) return false;
  const href = el.dataset.wikilinkHref;
  if (href) {
    event.preventDefault();
    event.stopPropagation();
    navigate(href);
    return true;
  }
  const createTitle = el.dataset.wikilinkCreate;
  if (createTitle && !isObserver()) {
    event.preventDefault();
    event.stopPropagation();
    void api.createLibraryPage({ title: createTitle }).then(created => {
      refreshCatalogue();
      navigate(created.url);
    }).catch(() => undefined);
    return true;
  }
  return false;
}

function wikilinkChipEl(rawTarget: string, heading: string | null, alias: string | null, resolved: WikilinkReference | null): HTMLElement {
  const wrap = document.createElement('span');
  wrap.contentEditable = 'false';
  const mark = document.createElement('span');
  mark.className = 'md-wikilink__mark';
  mark.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  if (resolved) {
    const title = privateName(resolved.title);
    const href = heading ? `${resolved.href}#${encodeURIComponent(heading)}` : resolved.href;
    wrap.className = `md-wikilink is-resolved md-ref--edit${resolved.closed ? ' is-closed' : ''}`;
    wrap.dataset.wikilinkHref = href;
    wrap.dataset.wikilinkKind = resolved.kind;
    wrap.title = title;
    mark.textContent = '↗';
    label.textContent = alias || shortTitle(title);
  } else {
    wrap.className = 'md-wikilink is-broken md-ref--edit';
    if (!isObserver()) wrap.dataset.wikilinkCreate = rawTarget;
    wrap.title = isObserver() ? `Unresolved link: ${rawTarget}` : `Page does not exist yet — click to create "${rawTarget}"`;
    mark.textContent = isObserver() ? '?' : '+';
    label.textContent = alias || rawTarget;
  }
  wrap.append(mark, label);
  return wrap;
}

function referenceDecorations(state: EditorState, repository: string | null): DecorationSet {
  const found: Decoration[] = [];
  const { from, to } = state.selection;
  const touched = (start: number, end: number) => from <= end && to >= start;
  const add = (start: number, end: number, reference: Reference, keepSource: boolean) => {
    if (touched(start, end)) return;
    const title = shortTitle(privateName(reference.title));
    if (keepSource) found.push(Decoration.inline(start, end, { class: 'md-ref__n md-ref--edit', title: privateName(reference.title) }));
    else found.push(Decoration.inline(start, end, { class: 'md-ref__src' }));
    // No marks: a page chip never takes the code span's look.
    found.push(Decoration.widget(end, () => chip(reference, title, keepSource), { side: -1, marks: [], key: `${reference.href}:${title}:${keepSource}`, ignoreSelection: true }));
  };
  state.doc.descendants((node: PmNode, pos: number, parent: PmNode | null) => {
    if (parent?.type.spec.code) return false;
    if (!node.isText || !node.text) return true;
    const text = node.text;
    const marks = node.marks.map(mark => mark.type.name);
    if (marks.includes('link')) return false;
    if (marks.includes('code')) {
      const page = /^\/(?:artifacts|bibliotheque)\//.test(text.trim()) ? resolvePage(text.trim()) : null;
      if (page) add(pos, pos + text.length, page, false);
      return false;
    }
    const wikiSpans: [number, number][] = [];
    for (const match of text.matchAll(WIKILINK)) {
      const start = pos + match.index;
      const end = start + match[0].length;
      wikiSpans.push([start, end]);
      if (touched(start, end)) continue;
      const rawTarget = match[1].trim();
      const heading = match[2]?.trim() || null;
      const alias = match[3]?.trim() || null;
      const resolved = resolveWikilink(rawTarget, repository);
      found.push(Decoration.inline(start, end, { class: 'md-ref__src' }));
      found.push(Decoration.widget(end, () => wikilinkChipEl(rawTarget, heading, alias, resolved), {
        side: -1,
        marks: [],
        key: `wl:${rawTarget}:${heading ?? ''}:${alias ?? ''}:${resolved?.href ?? 'broken'}`,
        ignoreSelection: true,
      }));
    }
    const inWiki = (start: number, end: number) => wikiSpans.some(([ws, we]) => start >= ws && end <= we);
    for (const match of text.matchAll(ISSUE_URL)) {
      const start = pos + match.index, end = start + match[0].length;
      if (inWiki(start, end)) continue;
      const ticket = resolveIssueUrl(match[0]);
      if (ticket) add(start, end, ticket, false);
    }
    for (const match of text.matchAll(TICKET)) {
      const start = pos + match.index, end = start + match[0].length;
      if (inWiki(start, end)) continue;
      const ticket = resolveTicket(Number(match[2]), match[1] ?? repository);
      if (ticket) add(start, end, ticket, true);
    }
    for (const match of text.matchAll(PAGE_PATH)) {
      const start = pos + match.index, end = start + match[0].length;
      if (inWiki(start, end)) continue;
      const page = resolvePage(match[0]);
      if (page) add(start, end, page, false);
    }
    return false;
  });
  return DecorationSet.create(state.doc, found);
}

/**
 * The chip parts the rendered body draws: after a visible `#350`, its title; in place of a hidden source, `#350` and
 * the title for a ticket, the title alone for a page.
 */
function chip(reference: Reference, title: string, afterNumber: boolean): HTMLElement {
  const part = (className: string, text: string) => {
    const span = document.createElement('span');
    span.className = `${className} md-ref--edit`;
    span.textContent = text;
    return span;
  };
  const wrap = document.createElement('span');
  wrap.contentEditable = 'false';
  wrap.className = 'md-ref md-ref--edit';
  if (!afterNumber && reference.kind === 'ticket') wrap.append(part('md-ref__n', `#${reference.number}`));
  wrap.append(part(reference.kind === 'page' ? 'md-ref__t md-ref__t--solo' : 'md-ref__t', title));
  return wrap;
}
