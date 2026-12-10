import type { JSONContent } from '@tiptap/core';
import type { DocumentBlock } from '../../shared/native-documents';
import { freshBlockId, isIsland } from '../../shared/owner-words';
import { loadRich, serializeRich, type RichPlan } from './richMarkdown';

/*
 * #608: a native document he writes in like a Notion page. The blocks are cut into flows and islands. A flow is a run
 * of headings and text blocks: one rich-text editor (lib/richMarkdown, the editor of #358) where he clicks and types.
 * An island is everything he cannot type into: a figure, a question, media, a side note, text behind feedback, a text
 * the editor cannot hold exactly. After an island that no text follows, an empty flow lets him write there.
 *
 * Each text block keeps its exact Markdown when he does not touch it (the #358 plan), and its id: the editor node
 * carries the block id, so a paragraph he adds with Enter stays in its block.
 */

export type FlowBlock = Extract<DocumentBlock, { type: 'heading' | 'text' }>;
export type Segment =
  | { kind: 'flow'; key: string; blocks: FlowBlock[] }
  | { kind: 'island'; key: string; block: DocumentBlock; index: number };

/** An empty plan: every node is written in the Board's Markdown style. */
const NEW_PLAN: RichPlan = { blocks: [], trail: '', crlf: false };

/**
 * The document's flows and islands, in order. `island` marks more blocks the reader keeps out of the editor (locked or
 * opened aids); `breaks` starts a new flow at a block something is drawn before (an « Added » tag, a margin note).
 */
export function segmentsOf(blocks: readonly DocumentBlock[], island: (block: DocumentBlock) => boolean = () => false, breaks: (block: DocumentBlock) => boolean = () => false): Segment[] {
  const out: Segment[] = [];
  let flow: FlowBlock[] | null = null;
  const close = () => { if (flow?.length) out.push({ kind: 'flow', key: `flow:${flow[0].id}`, blocks: flow }); flow = null; };
  blocks.forEach((block, index) => {
    const editable = block && !isIsland(block) && !island(block) && (block.type !== 'text' || loadRich(block.markdown).ok);
    if (!editable) {
      close();
      out.push({ kind: 'island', key: `island:${block?.id ?? index}`, block, index });
      // Nothing to type in right after it: an empty flow, so he can write between the figure and what follows.
      const next = blocks[index + 1];
      if (!next || next.type !== 'text' || isIsland(next) || island(next) || !loadRich(next.markdown).ok || breaks(next))
        out.push({ kind: 'flow', key: `gap:${block?.id ?? index}`, blocks: [] });
      return;
    }
    if (breaks(block)) close();
    (flow ??= []).push(block as FlowBlock);
  });
  close();
  return out;
}

export interface FlowContent { doc: JSONContent; plans: Map<string, RichPlan> }

/** A flow as the editor's document: one `docHeading` per heading, one `docText` per text block. */
export function flowContent(blocks: readonly FlowBlock[]): FlowContent {
  const plans = new Map<string, RichPlan>();
  const content: JSONContent[] = blocks.map(block => {
    if (block.type === 'heading') return { type: 'docHeading', attrs: { blockId: block.id, level: block.level === 3 ? 3 : 2 }, content: block.text ? [{ type: 'text', text: block.text }] : [] };
    const load = loadRich(block.markdown);
    if (!load.ok) throw Error(`Text block ${block.id} cannot be edited in place.`);
    plans.set(block.id, load.plan);
    return { type: 'docText', attrs: { blockId: block.id }, content: load.doc.content?.length ? load.doc.content : [{ type: 'paragraph' }] };
  });
  if (!content.length) content.push({ type: 'docText', attrs: { blockId: null }, content: [{ type: 'paragraph' }] });
  return { doc: { type: 'doc', content }, plans };
}

const plainText = (node: JSONContent): string => (node.text ?? '') + (node.content ?? []).map(plainText).join('');

/**
 * The editor's document back as blocks. A text node keeps its block id (a second node with the same id, after a
 * split, gets a new one) and the exact Markdown of every paragraph he did not change. An emptied heading keeps its
 * words: he never removes a section by accident. `ids` holds every id of the document, and receives the new ones.
 */
export function flowBlocks(doc: JSONContent, original: readonly FlowBlock[], plans: ReadonlyMap<string, RichPlan>, ids: Set<string>): { blocks: FlowBlock[]; assigned: Map<number, string> } {
  const headings = new Map(original.flatMap(block => (block.type === 'heading' ? [[block.id, block] as const] : [])));
  const used = new Set<string>();
  const assigned = new Map<number, string>();
  const blocks: FlowBlock[] = [];
  (doc.content ?? []).forEach((node, index) => {
    const id = typeof node.attrs?.blockId === 'string' ? node.attrs.blockId : null;
    if (node.type === 'docHeading') {
      const old = id ? headings.get(id) : undefined;
      if (old && !used.has(old.id)) {
        used.add(old.id);
        const text = plainText(node).trim();
        blocks.push({ ...old, text: text || old.text });
        return;
      }
      // A heading copied in: its words become a paragraph.
      const text = plainText(node).trim();
      if (text) blocks.push(textBlock(text, index));
      return;
    }
    if (node.type !== 'docText') return;
    const markdown = serializeRich((id && plans.get(id)) || NEW_PLAN, node.content ?? []).trim();
    if (!markdown) return;
    if (id && !used.has(id)) { used.add(id); blocks.push({ type: 'text', id, markdown } as FlowBlock); return; }
    blocks.push(textBlock(markdown, index));
  });
  return { blocks, assigned };

  function textBlock(markdown: string, index: number): FlowBlock {
    const id = freshBlockId([...ids].map(value => ({ id: value })));
    ids.add(id);
    used.add(id);
    assigned.set(index, id);
    return { type: 'text', id, markdown } as FlowBlock;
  }
}

/** What the reader compares to tell his own saved text from someone else's revision. */
export function textSignature(blocks: readonly DocumentBlock[]): string {
  return JSON.stringify(blocks.map(block => (block.type === 'heading' ? ['h', block.id, block.text] : block.type === 'text' ? ['t', block.id, block.markdown] : [block.type, block.id])));
}
