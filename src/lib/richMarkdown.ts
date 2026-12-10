import { getSchema, Mark, mergeAttributes, type AnyExtension, type JSONContent } from '@tiptap/core';
import type { Node as PmNode, Schema } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import Heading from '@tiptap/extension-heading';
import CodeBlock from '@tiptap/extension-code-block';
import HardBreak from '@tiptap/extension-hard-break';
import Code from '@tiptap/extension-code';
import { Markdown, MarkdownManager } from '@tiptap/markdown';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Lexer, type Token, type Tokens } from 'marked';

/*
 * #358: the page body is edited as rich text and saved as Markdown, byte for byte.
 *
 * The editor (Tiptap on ProseMirror) loads Markdown and writes it back. A Markdown writer always has its own style
 * (bullets, table padding, escapes), so a plain parse and serialize changes text nobody touched. Here every top-level
 * block keeps its exact source: the body is cut into blocks with their separators, and at save time a block whose
 * content did not change writes its old source back. Only a block he changed is written again, in the Board's style:
 * `-` bullets, `1.` lists, `**bold**`, `*italic*`, compact `| a | b |` tables, fenced code.
 *
 * A body with something the editor cannot show as it is (raw HTML, an image, link definitions, mixed line endings)
 * is refused: the page opens the Markdown box instead and says why.
 */

/** Why a body opens in the Markdown box. */
export type RichRefusal = 'html' | 'image' | 'definitions' | 'line-endings' | 'unsupported';

export interface RichBlock {
  /** The block's own Markdown, without its trailing newlines. */
  raw: string;
  /** The exact text between the previous block and this one; for the first block, the text before it. */
  gap: string;
  /** The canonical Markdown of each editor node this block became (usually one). */
  keys: string[];
  /** The type of the first of those nodes: an edited node of the same type keeps the block's separators. */
  type: string;
}

export interface RichPlan {
  blocks: RichBlock[];
  /** The exact text after the last block. */
  trail: string;
  /** Every line ended with CRLF: the Markdown is read with LF and written back with CRLF. */
  crlf: boolean;
}

export type RichLoad = { ok: true; doc: JSONContent; plan: RichPlan } | { ok: false; reason: RichRefusal };

export const HIGHLIGHT_TONES = ['amber', 'blue', 'green', 'red', 'purple'] as const;
export type HighlightTone = (typeof HIGHLIGHT_TONES)[number];
export const TEXT_COLOR_TONES = ['amber', 'blue', 'green', 'red', 'purple', 'gray'] as const;
export type TextColorTone = (typeof TEXT_COLOR_TONES)[number];

const HIGHLIGHT_TONE_SET = new Set<string>(HIGHLIGHT_TONES);
const TEXT_COLOR_TONE_SET = new Set<string>(TEXT_COLOR_TONES);

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    boardHighlight: {
      setBoardHighlight: (tone?: HighlightTone) => ReturnType;
      toggleBoardHighlight: (tone?: HighlightTone) => ReturnType;
      unsetBoardHighlight: () => ReturnType;
    };
    boardTextColor: {
      setBoardTextColor: (tone: TextColorTone) => ReturnType;
      unsetBoardTextColor: () => ReturnType;
    };
  }
}

/** Board look for the editor's nodes: the same tags and classes as `Markdown.tsx`, so nothing moves on click. */
const HEADING_TAGS = ['h3', 'h4', 'h5', 'h6', 'h6', 'h6'] as const;

/**
 * The editor's extensions. The same list builds the schema and the Markdown reader and writer, in the browser and in
 * tests (no DOM needed to build it).
 */
export function markdownKit(options: { document?: boolean } = {}): AnyExtension[] {
  return [
    StarterKit.configure({
      // #608: a native document brings its own top node (headings and text blocks).
      ...(options.document === false ? { document: false } : {}),
      // No Markdown for underline; no trailing empty paragraph added after a table or a list.
      underline: false,
      trailingNode: false,
      paragraph: { HTMLAttributes: { class: 'md-p' } },
      blockquote: { HTMLAttributes: { class: 'md-quote' } },
      bulletList: { HTMLAttributes: { class: 'md-list' } },
      orderedList: { HTMLAttributes: { class: 'md-list' } },
      code: false,
      horizontalRule: { HTMLAttributes: { class: 'md-hr' } },
      link: { openOnClick: false, autolink: false, linkOnPaste: true, HTMLAttributes: { class: 'md-link', target: null, rel: null } },
      heading: false,
      codeBlock: false,
      hardBreak: false,
    }),
    BoardCode.configure({ HTMLAttributes: { class: 'md-code' } }),
    BoardHighlight,
    BoardTextColor,
    BoardHeading,
    BoardCodeBlock,
    BoardHardBreak,
    TaskList.configure({ HTMLAttributes: { class: 'md-list md-list--tasks' } }),
    TaskItem.configure({ nested: true, HTMLAttributes: { class: 'md-task' } }),
    BoardTable.configure({ resizable: false, View: null }),
    TableRow,
    TableHeader,
    TableCell,
    Markdown.configure({ markedOptions: { gfm: true, breaks: false } }),
  ];
}

/* Inline code can sit inside bold or a link, as agents often write it (`**Storage (`x.ts`)**`). */
const BoardCode = Code.extend({ excludes: '' });

/*
 * Notion-style lossless highlight (`==text==` or `=={blue}text==`) and text color (`::{blue}text::`).
 * Zero raw HTML is ever written to Markdown, so blocks stay editable in FlowEditor and safe in Markdown.tsx.
 */
const HIGHLIGHT_RE = /^==(?:\{(amber|blue|green|red|purple)\})?(?=\S)((?:(?!==)[\s\S])*?\S)==/;
const TEXT_COLOR_RE = /^::\{(amber|blue|green|red|purple|gray)\}(?=\S)((?:(?!::)[\s\S])*?\S)::/;

const BoardHighlight = Mark.create({
  name: 'boardHighlight',
  excludes: '',
  addAttributes() {
    return {
      tone: {
        default: 'amber',
        parseHTML: (el) => {
          const raw = el.getAttribute('data-hl') ?? 'amber';
          return HIGHLIGHT_TONE_SET.has(raw) ? raw : 'amber';
        },
      },
    };
  },
  parseHTML() {
    return [{ tag: 'mark[data-hl]' }, { tag: 'mark' }];
  },
  renderHTML({ HTMLAttributes }) {
    const tone = HIGHLIGHT_TONE_SET.has(String(HTMLAttributes.tone)) ? String(HTMLAttributes.tone) : 'amber';
    return ['mark', mergeAttributes({ class: `md-hl md-hl--${tone}`, 'data-hl': tone }), 0];
  },
  markdownTokenName: 'boardHighlight',
  markdownTokenizer: {
    name: 'boardHighlight',
    level: 'inline',
    start: '==',
    tokenize: (src, _tokens, lexer) => {
      const match = HIGHLIGHT_RE.exec(src);
      if (!match) return undefined;
      const tone = match[1] && HIGHLIGHT_TONE_SET.has(match[1]) ? match[1] : 'amber';
      return {
        type: 'boardHighlight',
        raw: match[0],
        tone,
        text: match[2],
        tokens: lexer.inlineTokens(match[2]),
      };
    },
  },
  parseMarkdown: (token, helpers) => {
    const rawTone = (token as { tone?: string }).tone;
    const tone = rawTone && HIGHLIGHT_TONE_SET.has(rawTone) ? rawTone : 'amber';
    return helpers.applyMark('boardHighlight', helpers.parseInline(token.tokens || []), { tone });
  },
  renderMarkdown: (node, h) => {
    const tone = typeof node.attrs?.tone === 'string' && HIGHLIGHT_TONE_SET.has(node.attrs.tone) ? node.attrs.tone : 'amber';
    const prefix = tone === 'amber' ? '' : `{${tone}}`;
    return `==${prefix}${h.renderChildren(node)}==`;
  },
  addCommands() {
    return {
      setBoardHighlight: (tone: HighlightTone = 'amber') => ({ commands }) => commands.setMark(this.name, { tone }),
      toggleBoardHighlight: (tone: HighlightTone = 'amber') => ({ commands }) => commands.toggleMark(this.name, { tone }),
      unsetBoardHighlight: () => ({ commands }) => commands.unsetMark(this.name),
    };
  },
});

const BoardTextColor = Mark.create({
  name: 'boardTextColor',
  excludes: '',
  addAttributes() {
    return {
      tone: {
        default: 'blue',
        parseHTML: (el) => {
          const raw = el.getAttribute('data-color') ?? 'blue';
          return TEXT_COLOR_TONE_SET.has(raw) ? raw : 'blue';
        },
      },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-color]' }];
  },
  renderHTML({ HTMLAttributes }) {
    const tone = TEXT_COLOR_TONE_SET.has(String(HTMLAttributes.tone)) ? String(HTMLAttributes.tone) : 'blue';
    return ['span', mergeAttributes({ class: `md-color md-color--${tone}`, 'data-color': tone }), 0];
  },
  markdownTokenName: 'boardTextColor',
  markdownTokenizer: {
    name: 'boardTextColor',
    level: 'inline',
    start: '::{',
    tokenize: (src, _tokens, lexer) => {
      const match = TEXT_COLOR_RE.exec(src);
      if (!match) return undefined;
      const tone = match[1];
      return {
        type: 'boardTextColor',
        raw: match[0],
        tone,
        text: match[2],
        tokens: lexer.inlineTokens(match[2]),
      };
    },
  },
  parseMarkdown: (token, helpers) => {
    const rawTone = (token as { tone?: string }).tone;
    const tone = rawTone && TEXT_COLOR_TONE_SET.has(rawTone) ? rawTone : 'blue';
    return helpers.applyMark('boardTextColor', helpers.parseInline(token.tokens || []), { tone });
  },
  renderMarkdown: (node, h) => {
    const tone = typeof node.attrs?.tone === 'string' && TEXT_COLOR_TONE_SET.has(node.attrs.tone) ? node.attrs.tone : 'blue';
    return `::{${tone}}${h.renderChildren(node)}::`;
  },
  addCommands() {
    return {
      setBoardTextColor: (tone: TextColorTone) => ({ commands }) => commands.setMark(this.name, { tone }),
      unsetBoardTextColor: () => ({ commands }) => commands.unsetMark(this.name),
    };
  },
});

/* Headings: level 1 is drawn as h3, as the rendered body does (the page title is the only h1). */
const BoardHeading = Heading.extend({
  renderHTML({ node, HTMLAttributes }) {
    const level = Math.min(6, Math.max(1, Number(node.attrs.level) || 1));
    return [HEADING_TAGS[level - 1], mergeAttributes(HTMLAttributes, { class: `md-h md-h${level}` }), 0];
  },
});

/* A fenced code block in the rendered body's frame: a quiet bar with the language, then the code. */
const BoardCodeBlock = CodeBlock.extend({
  renderHTML({ node }) {
    return ['div', { class: 'md-pre' },
      ['div', { class: 'md-pre__bar', contenteditable: 'false' }, ['span', {}, node.attrs.language || 'text']],
      ['pre', {}, ['code', {}, 0]]];
  },
});

/* A line break inside a paragraph is a newline, as the Board and GitHub issue bodies read it. */
const BoardHardBreak = HardBreak.extend({
  renderMarkdown: () => '\n',
});

/* Tables: the rendered body's frame (`div.md-table`), and the Board's compact Markdown, never padded columns. */
const BoardTable = Table.extend({
  renderHTML() {
    return ['div', { class: 'md-table' }, ['table', {}, ['tbody', {}, 0]]];
  },
  renderMarkdown: (node, h) => compactTable(node, child => h.renderChildren(child)),
});

function compactTable(node: JSONContent, render: (child: JSONContent[]) => string): string {
  const rows = (node.content ?? []).map(row => (row.content ?? []).map(cell => {
    const text = (cell.content ?? []).map(child => render(child.content ?? [])).join(' ');
    return { text: text.replace(/\s*\n\s*/g, ' ').replace(/(?<!\\)\|/g, '\\|').trim(), align: (cell.attrs?.align ?? null) as string | null };
  }));
  if (!rows.length || !rows[0].length) return '';
  const width = Math.max(...rows.map(row => row.length));
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  const pad = (row: { text: string }[]) => Array.from({ length: width }, (_, i) => row[i]?.text ?? '');
  const marks = Array.from({ length: width }, (_, i) => {
    const align = rows[0][i]?.align;
    return align === 'center' ? ':---:' : align === 'right' ? '---:' : align === 'left' ? ':---' : '---';
  });
  return [line(pad(rows[0])), line(marks), ...rows.slice(1).map(row => line(pad(row)))].join('\n');
}

let kit: { schema: Schema; manager: MarkdownManager; light: MarkdownManager } | null = null;

/** The schema and two writers: one with light escapes (checked by a read-back), one with the full escapes. */
function tools() {
  if (kit) return kit;
  const extensions = markdownKit();
  const schema = getSchema(extensions);
  const manager = new MarkdownManager({ extensions, markedOptions: { gfm: true, breaks: false } });
  const light = new MarkdownManager({ extensions, markedOptions: { gfm: true, breaks: false } });
  patchWriter(manager, false);
  patchWriter(light, true);
  kit = { schema, manager, light };
  return kit;
}

type Writer = { encodeTextForMarkdown: (text: string, node: JSONContent, parent?: JSONContent) => string; codeTypes: Set<string> };

/**
 * Text escapes. `light`: only what always matters (backslashes before punctuation, backticks, a line that would start
 * a heading, a list or a quote); the block is read back, and a difference sends it to the full escapes. `full`: the
 * library's escapes (`\*`, `\_`, `\[` …), without HTML entities (the Board reads `<` and `&` as text), plus the same
 * line starts.
 */
function patchWriter(manager: MarkdownManager, light: boolean) {
  const writer = manager as unknown as Writer;
  writer.encodeTextForMarkdown = (text, node, parent) => {
    const inCode = (parent?.type != null && writer.codeTypes.has(parent.type))
      || (node.marks ?? []).some(mark => writer.codeTypes.has(typeof mark === 'string' ? mark : mark.type));
    if (inCode) return text;
    let out = text.replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\').replace(/`/g, '\\`')
      // A tag or an entity would stop being text.
      .replace(/<(?=[A-Za-z/!?])/g, '\\<').replace(/&(?=#?\w+;)/g, '\\&');
    if (!light) out = out.replace(/([*_[\]~])/g, '\\$1');
    // Only a paragraph's lines can turn into a heading, a list or a quote.
    return parent?.type === 'paragraph' ? escapeLineStarts(out, parent.content?.[0] === node) : out;
  };
}

/** A line of text that would start a heading, a list or a quote is escaped (`\#`, `\-`, `1\.`, `\>`). */
function escapeLineStarts(text: string, atBlockStart: boolean): string {
  return text.replace(/(^|\n)([ \t]{0,3})(#{1,6}(?=[ \t]|$)|[-+*](?=[ \t])|>|\d{1,9}[.)](?=[ \t]))/g,
    (all: string, start: string, indent: string, mark: string) => {
      if (!start && !atBlockStart) return all;
      return start + indent + (/^\d/.test(mark) ? mark.replace(/([.)])$/, '\\$1') : `\\${mark}`);
    });
}

/** The node as the Board writes it: light escapes when they read back to the same node, else the full escapes. */
export function blockMarkdown(node: JSONContent): string {
  const { schema, manager, light } = tools();
  if (node.type === 'paragraph' && !node.content?.length) return '';
  const wrap = (content: JSONContent[]) => ({ type: 'doc', content });
  const quick = bareLinks(light.serialize(wrap([node])));
  try {
    const back = light.parse(quick).content ?? [];
    if (back.length === 1 && schema.nodeFromJSON(back[0]).eq(schema.nodeFromJSON(node))) return quick;
  } catch { /* Read the full escapes. */ }
  return bareLinks(manager.serialize(wrap([node])));
}

/** `[https://x](https://x)` is the bare address on GitHub too. */
const bareLinks = (markdown: string) => markdown.replace(/\[(https?:\/\/[^\s\]()]+)\]\(\1\)/g, '$1');

const BLOCK_TYPES = new Set(['space', 'paragraph', 'heading', 'list', 'list_item', 'blockquote', 'code', 'table', 'hr', 'text', 'checkbox']);
const INLINE_TYPES = new Set(['text', 'strong', 'em', 'del', 'codespan', 'link', 'br', 'escape', 'checkbox']);

/** Tags a browser or GitHub reads as HTML. Any other `<word>` is a placeholder written in prose. */
const HTML_TAGS = new Set(('a abbr address article aside audio b bdi bdo blockquote body br button canvas caption cite code col colgroup data '
  + 'dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hr html i iframe img '
  + 'input ins kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup option output p picture pre progress q '
  + 'rp rt ruby s samp script section select slot small source span strong style sub summary sup svg table tbody td template textarea tfoot '
  + 'th thead time title tr track u ul var video wbr').split(' '));

/**
 * The first thing in these tokens the editor cannot show as written, or null. Inline HTML is collected in `html`: a
 * made-up tag such as `<id>` reads as text on the Board, and stays text in the editor (checked after the parse).
 */
function refusalOf(tokens: Token[], html: string[], inline = false): RichRefusal | null {
  for (const token of tokens) {
    if (token.type === 'html') {
      if (/<!--/.test(token.raw) || [...token.raw.matchAll(/<\/?([a-zA-Z][\w-]*)/g)].some(tag => HTML_TAGS.has(tag[1].toLowerCase()))) return 'html';
      html.push(token.raw.trim());
      continue;
    }
    if (token.type === 'image') return 'image';
    if (token.type === 'def') return 'definitions';
    if (!(inline ? INLINE_TYPES : BLOCK_TYPES).has(token.type) && !BLOCK_TYPES.has(token.type)) return 'unsupported';
    if (token.type === 'link' && /^\[[^\]]*\](\[[^\]]*\])?$/.test(token.raw)) return 'definitions';
    const children = refusalOf((token as Tokens.Generic).tokens ?? [], html, true);
    if (children) return children;
    if (token.type === 'list') for (const item of (token as Tokens.List).items) { const inner = refusalOf(item.tokens, html); if (inner) return inner; }
    if (token.type === 'table') {
      const table = token as Tokens.Table;
      for (const cell of [...table.header, ...table.rows.flat()]) { const inner = refusalOf(cell.tokens, html, true); if (inner) return inner; }
    }
  }
  return null;
}

/** Every text of these nodes, in order. */
function textOf(nodes: JSONContent[]): string {
  return nodes.map(node => (node.text ?? '') + textOf(node.content ?? [])).join('');
}

/**
 * Reads a body for the rich editor: the document to edit and the plan that writes it back exactly. Refused when the
 * editor would hide or change part of the text.
 */
export function loadRich(markdown: string): RichLoad {
  let source = markdown;
  let crlf = false;
  if (markdown.includes('\r')) {
    const lf = markdown.replace(/\r\n/g, '\n');
    if (lf.includes('\r') || markdown.replace(/\r\n/g, '').includes('\n')) return { ok: false, reason: 'line-endings' };
    source = lf;
    crlf = true;
  }
  const { schema, manager } = tools();
  let tokens: Token[];
  try { tokens = new Lexer({ gfm: true, breaks: false }).lex(source); } catch { return { ok: false, reason: 'unsupported' }; }
  if (tokens.map(token => token.raw).join('') !== source) return { ok: false, reason: 'unsupported' };

  const blocks: { raw: string; gap: string; nodes: JSONContent[] }[] = [];
  let pending = '';
  for (const token of tokens) {
    if (token.type === 'space') { pending += token.raw; continue; }
    const raw = token.raw.replace(/\n+$/, '');
    const html: string[] = [];
    const refused = refusalOf([token], html);
    if (refused) return { ok: false, reason: refused };
    let nodes: JSONContent[];
    try { nodes = manager.parse(raw).content ?? []; } catch { return { ok: false, reason: html.length ? 'html' : 'unsupported' }; }
    if (!nodes.length) return { ok: false, reason: 'unsupported' };
    // A real tag (`<br>`, `<kbd>`) would be read as HTML or dropped; a made-up one stays as its own text.
    const shownText = textOf(nodes);
    if (html.some(tag => !shownText.includes(tag))) return { ok: false, reason: 'html' };
    blocks.push({ raw, gap: pending, nodes });
    pending = token.raw.slice(raw.length);
  }
  const content = blocks.flatMap(block => block.nodes);
  let doc: PmNode;
  try {
    doc = schema.nodeFromJSON({ type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] });
    doc.check();
  } catch { return { ok: false, reason: 'unsupported' }; }
  // The keys come from the document as the editor holds it, so an unchanged node always finds its block.
  const shown = (doc.toJSON() as JSONContent).content ?? [];
  let at = 0;
  const plan: RichPlan = { crlf, trail: pending, blocks: blocks.map(block => {
    const nodes = shown.slice(at, at + block.nodes.length);
    at += block.nodes.length;
    return { raw: block.raw, gap: block.gap, keys: nodes.map(blockMarkdown), type: nodes[0]?.type ?? '' };
  }) };
  if (!blocks.length) plan.trail = source;
  const json = doc.toJSON() as JSONContent;
  if (serializeRich(plan, json.content ?? []) !== markdown) return { ok: false, reason: 'unsupported' };
  return { ok: true, doc: json, plan };
}

/**
 * The document as Markdown. Each run of nodes that still matches a block of the plan writes that block's own source.
 * A node he changed takes the place of the old block it replaces (the unused block between its matched neighbours,
 * when the type is the same) and keeps that block's separators, so `## Problem` + newline + text stays as written;
 * any other new node is written in the Board's style, one blank line apart. Empty paragraphs write nothing.
 */
export function serializeRich(plan: RichPlan, nodes: JSONContent[]): string {
  const keys = nodes.map(blockMarkdown);
  const used = new Set<number>();
  const matches = (block: number, at: number) => !used.has(block)
    && plan.blocks[block].keys.length > 0
    && plan.blocks[block].keys.every((key, offset) => keys[at + offset] === key);
  // 1. Unchanged runs find their blocks: the next block first, else any unused one (a block he moved).
  const runs: { at: number; length: number; block: number }[] = [];
  let last = -1;
  for (let i = 0; i < nodes.length;) {
    let block = last + 1 < plan.blocks.length && matches(last + 1, i) ? last + 1 : -1;
    if (block < 0) block = plan.blocks.findIndex((_, index) => matches(index, i));
    if (block >= 0) {
      used.add(block);
      runs.push({ at: i, length: plan.blocks[block].keys.length, block });
      i += plan.blocks[block].keys.length;
      last = block;
      continue;
    }
    runs.push({ at: i, length: 1, block: -1 });
    i += 1;
    last = -1;
  }
  // 2. A changed node takes the place of the next unused block after its matched neighbour, when the type is the same.
  const pieces: { text: string; slot: number; source: boolean }[] = [];
  let previous = -1;
  for (const run of runs) {
    if (run.block >= 0) {
      pieces.push({ text: plan.blocks[run.block].raw, slot: run.block, source: true });
      previous = run.block;
      continue;
    }
    const text = keys[run.at];
    const next = previous + 1;
    const slot = next < plan.blocks.length && !used.has(next) && plan.blocks[next].type === nodes[run.at].type ? next : -1;
    if (slot >= 0) { used.add(slot); previous = slot; }
    if (text) pieces.push({ text, slot, source: false });
  }
  // 3. Separators: a piece right after the block before it in the old text keeps its old separator.
  let out = '';
  let lastSlot = -1;
  pieces.forEach((piece, index) => {
    const keeps = index === 0 ? piece.slot === 0 : piece.slot > 0 && piece.slot === lastSlot + 1;
    const before = keeps ? plan.blocks[piece.slot].gap : index === 0 ? '' : '\n\n';
    out += before + piece.text;
    if (piece.slot >= 0) lastSlot = piece.slot;
  });
  out = pieces.length ? out + plan.trail : plan.blocks.length ? '' : plan.trail;
  return plan.crlf ? out.replace(/\n/g, '\r\n') : out;
}

/** Markdown typed or pasted as plain text, as editor nodes (a paste of Markdown keeps its headings, lists and tables). */
export function parseMarkdownNodes(markdown: string): JSONContent[] {
  return tools().manager.parse(markdown.replace(/\r\n?/g, '\n')).content ?? [];
}

/**
 * Compute the exact updated Markdown of the enclosing `docText` block after replacing the
 * ProseMirror range `[from, to]` with `replacement` (or deleting it when `replacement === ''`).
 * Never mutates live editor state, preserves all paragraph breaks and inline marks (bold, color,
 * highlight, links), and edits only the exact selected occurrence even when words repeat.
 */
export function buildSuggestedBlockMarkdown(
  state: {
    doc: PmNode;
    tr: {
      insertText: (text: string, from: number, to: number) => unknown;
      delete: (from: number, to: number) => unknown;
      doc: PmNode;
    };
  },
  from: number,
  to: number,
  replacement: string,
): string | null {
  if (from < 0 || to < from || to > state.doc.content.size) return null;
  const $from = state.doc.resolve(from);
  let docTextDepth = -1;
  for (let d = $from.depth; d >= 1; d--) {
    if ($from.node(d).type.name === 'docText') {
      docTextDepth = d;
      break;
    }
  }
  if (docTextDepth < 0) return null;
  const docTextPos = $from.before(docTextDepth);
  const docTextEnd = $from.after(docTextDepth);
  if (to > docTextEnd - 1) return null;

  const tr = state.tr;
  if (replacement.length > 0) {
    tr.insertText(replacement, from, to);
  } else {
    tr.delete(from, to);
  }
  const updated = tr.doc.nodeAt(docTextPos);
  if (!updated || updated.type.name !== 'docText') return null;
  const json = updated.toJSON() as { content?: JSONContent[] };
  return serializeRich({ blocks: [], trail: '', crlf: false }, json.content ?? []).trim();
}
