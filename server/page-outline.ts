import { createHash } from 'node:crypto';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import type { PageStep } from '../shared/pages';
type Node = DefaultTreeAdapterTypes.Node;
const children = (node: Node): Node[] => 'childNodes' in node ? node.childNodes : [];
const text = (node: Node): string => 'value' in node ? node.value : 'tagName' in node && ['script', 'style', 'template', 'noscript'].includes(node.tagName) ? '' : children(node).map(text).join(' ');
const plain = (node: Node) => text(node).replace(/\s+/g, ' ').trim();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
/**
 * #409: what the HTML declares it teaches. `data-mb-teaches="a b"` sits on a `data-mb-step` region; the ids are Library
 * tree topics (checked by the publish route). `outside` lists the tags that carry it without a step.
 */
export function pageTeaches(html: string): { steps: Record<string, string[]>; outside: string[]; duplicates: string[] } {
  const steps: Record<string, string[]> = {}, outside: string[] = [];
  function visit(node: Node) {
    if ('tagName' in node) {
      const teaches = node.attrs.find(attr => attr.name === 'data-mb-teaches')?.value;
      if (teaches !== undefined) {
        const step = node.attrs.find(attr => attr.name === 'data-mb-step')?.value;
        const ids = teaches.split(/\s+/).filter(Boolean);
        if (step) steps[step] = [...new Set([...(steps[step] ?? []), ...ids])];
        else outside.push(node.tagName);
      }
    }
    children(node).forEach(visit);
  }
  visit(parse(html));
  // A region that teaches has a unique id: two regions with one id could not say which one he reached.
  const all = pageSteps(html), duplicates = Object.keys(steps).filter(step => all.filter(id => id === step).length > 1);
  return { steps, outside, duplicates };
}
/**
 * #409 D: the visible heading of one data-mb-step region: the text of its first h1-h3 or summary, or null when it has
 * none (or the region is not in this HTML). Never the step id.
 */
export function regionHeading(html: string, step: string): string | null {
  const heading = (node: Node): Node | undefined => children(node).find(child => 'tagName' in child && /^(h[1-3]|summary)$/.test(child.tagName)) ?? children(node).map(heading).find(Boolean);
  const find = (node: Node): Node | undefined => 'tagName' in node && node.attrs.some(attr => attr.name === 'data-mb-step' && attr.value === step) ? node : children(node).map(find).find(Boolean);
  const region = find(parse(html)), found = region && heading(region);
  return found ? plain(found).slice(0, 180) || null : null;
}
/** Every data-mb-step id of the HTML, exactly as written, in order (a repeated id appears twice). */
export function pageSteps(html: string): string[] {
  const out: string[] = [];
  function visit(node: Node) {
    if ('tagName' in node) { const step = node.attrs.find(attr => attr.name === 'data-mb-step')?.value; if (step !== undefined) out.push(step); }
    children(node).forEach(visit);
  }
  visit(parse(html)); return out;
}
/** Parse immutable HTML once. Text hashes ignore scripts, style, comments and formatting whitespace. */
export function pageOutline(html: string): PageStep[] {
  const steps: PageStep[] = [], ids = new Set<string>();
  function heading(node: Node): Node | undefined {
    return children(node).find(child => 'tagName' in child && /^(h[1-3]|summary)$/.test(child.tagName)) ?? children(node).map(heading).find(Boolean);
  }
  function visit(node: Node) {
    if ('tagName' in node) {
      const id = node.attrs.find(attr => attr.name === 'id')?.value;
      if (id && !ids.has(id) && /^(section|h[1-3]|details)$/.test(node.tagName)) {
        ids.add(id);
        const range: Node[] = [node];
        if (/^h[1-3]$/.test(node.tagName) && node.parentNode) {
          const siblings = children(node.parentNode), start = siblings.indexOf(node), level = Number(node.tagName[1]);
          for (const sibling of siblings.slice(start + 1)) {
            if ('tagName' in sibling && (/^h[1-3]$/.test(sibling.tagName) && Number(sibling.tagName[1]) <= level || sibling.tagName === 'section')) break;
            range.push(sibling);
          }
        }
        const blocks = range.length > 1 ? range : children(node);
        steps.push({ id, title: plain(heading(node) ?? node).slice(0, 180) || id, hash: hash(range.map(plain).join(' ')),
          blocks: blocks.filter(child => 'tagName' in child).map(child => hash(plain(child))) });
      }
    }
    children(node).forEach(visit);
  }
  visit(parse(html)); return steps;
}
