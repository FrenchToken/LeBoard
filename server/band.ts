import { cardOrder } from '../shared/card-order';
import type { InputRequest } from '../shared/attention';
import { shownStakes } from '../shared/question-stakes';

/**
 * The open cards as the band above the prompt in Claude Desktop shows them. The
 * Board is where Owner is only 14 minutes a day (1 Nov); Desktop is where he works.
 * Read-only: he answers on the Board. Whether a Desktop button may record an answer
 * is his decision, because no local press can prove a human made it.
 */
export interface BandOption { label: string; consequence: string; recommended: string | null }
export interface BandCard {
  id: string;
  stakes: 'blocker' | 'participation' | null;
  title: string; why: string | null; detail: string;
  options: BandOption[];
  askedAt: string; url: string;
}

const flatten = (r: InputRequest): string => {
  const parts = (r.document?.context ?? []).map(block => {
    if (block.type === 'text') return block.md;
    if (block.type === 'steps') return [block.title ? `**${block.title}**` : '', ...block.steps.map((s, i) => `${i + 1}. ${s.actor ? `${s.actor}: ` : ''}${s.text}`)].filter(Boolean).join('\n');
    if (block.type === 'code') return `\`\`\`${block.lang}\n${block.source}\n\`\`\``;
    if (block.type === 'ref') return block.caption ?? `${block.kind}: ${block.ref}${block.range ? ` (${block.range})` : ''}`;
    if (block.type === 'figure') return block.caption ?? '';
    return block.fallback;
  });
  for (const [i, part] of (r.document?.parts ?? []).entries()) parts.push(`${i + 1}. ${part.ask}`);
  if (!r.document && r.context) parts.push(r.context);
  return parts.join('\n\n');
};

export function bandCard(r: InputRequest, base: string): BandCard {
  const doc = r.document;
  return {
    id: r.id, stakes: shownStakes(r), title: doc?.title ?? r.text, why: doc?.why ?? null, detail: flatten(r),
    // Same as every other screen: no fixed order, and no recommendation until he asks on the Board.
    options: cardOrder(r.id, (doc?.options ?? []).map(o => ({ id: o.id, label: o.label, consequence: o.consequence ?? '', recommended: null }))).map(({ id: _id, ...option }) => option),
    askedAt: r.askedAt, url: `${base}/inbox/${encodeURIComponent(r.id)}`,
  };
}

const open = (r: InputRequest) => !r.answer && !r.closed && !r.disposition?.deletedAt && !r.chatAnswer && !r.conversationAnswer;

/** Blockers first, then the oldest: what he owes longest comes first. */
export function bandCards(requests: InputRequest[], base: string): BandCard[] {
  const rank = (c: BandCard) => (c.stakes === 'blocker' ? 0 : 1);
  return requests.filter(open).map(r => bandCard(r, base)).sort((a, b) => rank(a) - rank(b) || a.askedAt.localeCompare(b.askedAt));
}
