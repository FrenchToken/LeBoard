import { parse, serializeOuter, type DefaultTreeAdapterTypes } from 'parse5';
import type { FigureAnchor } from '../shared/page-notes';
import { CHANGE_OLD_HTML_MAX } from '../shared/page-notes';

/*
 * #491: when he sends « Change it now » on a figure, the Board keeps the figure as the page had it, in the thread, so the fold
 * never depends on finding it again in an old version. The HTML is page content: scripts, handlers, javascript: links,
 * frames and forms are removed, and the reader shows it in a sandboxed frame without scripts. Over the cap: nothing is kept.
 */

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

const FIGURE = new Set(['figure', 'table', 'svg', 'img', 'canvas', 'video']);
const DROP = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'form', 'link', 'meta', 'base']);
const isElement = (node: Node): node is Element => 'tagName' in node;
const attr = (el: Element, name: string) => el.attrs.find(a => a.name === name)?.value;

/** The same set the page script anchors (server/page-notes-script.ts FIG), as far as markup can tell. */
function isFigure(el: Element): boolean {
  const classes = (attr(el, 'class') ?? '').split(/\s+/);
  return FIGURE.has(el.tagName) || classes.includes('fig') || classes.includes('slide') || attr(el, 'data-mb-figure') !== undefined || attr(el, 'data-mb-slide') !== undefined;
}

/** The page's outermost figures, in document order. */
function figuresOf(root: Node): Element[] {
  const out: Element[] = [];
  const walk = (node: Node, inside: boolean) => {
    const children = 'childNodes' in node ? node.childNodes : [];
    for (const child of children) {
      if (!isElement(child)) continue;
      if (attr(child, 'data-mb-ui') !== undefined) continue;
      const figure = isFigure(child);
      if (figure && !inside) out.push(child);
      walk(child, inside || figure);
    }
  };
  walk(root, false);
  return out;
}

function clean(node: Node): void {
  if (!('childNodes' in node)) return;
  node.childNodes = node.childNodes.filter(child => !(isElement(child) && DROP.has(child.tagName)));
  for (const child of node.childNodes) {
    if (isElement(child)) {
      child.attrs = child.attrs.filter(a => !/^on/i.test(a.name) && !(/^(href|src|xlink:href|action|formaction)$/i.test(a.name) && /^\s*(javascript|data:text\/html)/i.test(a.value)));
    }
    clean(child);
  }
}

/** The figure an anchor means, as sanitized HTML, or null when it is not found or too large. Its id first, then its place with the same tag. */
export function figureHtml(html: string, figure: FigureAnchor): string | null {
  let document: Node;
  try { document = parse(html); } catch { return null; }
  const list = figuresOf(document);
  const byId = figure.id ? list.find(el => (attr(el, 'data-mb-step') || attr(el, 'id')) === figure.id) : undefined;
  const found = byId ?? (list[figure.index]?.tagName === figure.tag ? list[figure.index] : undefined);
  if (!found) return null;
  // serializeOuter needs a node of its own: clean a detached copy of the markup.
  const copy = parse(`<!doctype html><body>${serializeOuter(found)}</body>`) as DefaultTreeAdapterTypes.Document;
  clean(copy);
  const body = (copy.childNodes.find(n => isElement(n) && n.tagName === 'html') as Element | undefined)?.childNodes.find(n => isElement(n) && n.tagName === 'body') as Element | undefined;
  if (!body) return null;
  const out = body.childNodes.map(child => serializeOuter(child)).join('');
  return out && out.length <= CHANGE_OLD_HTML_MAX ? out : null;
}
