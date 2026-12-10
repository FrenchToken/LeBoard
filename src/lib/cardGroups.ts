import type { InputRequest, QuestionDocument } from '../../shared/attention';
import { cardOrder } from '../../shared/card-order';

 
export type CardGroupKey = 'routines' | 'tickets';
const GROUP_OF: Record<string, CardGroupKey> = { 'board:workflow-repair': 'routines', 'board:work-reconciler': 'tickets' };
export const cardGroupOf = (request: InputRequest): CardGroupKey | null => GROUP_OF[request.asker.sessionId] ?? null;
export const BULK_CHOICE: Record<CardGroupKey, string> = { routines: 'retry', tickets: 'close' };

export type DecisionRow = { kind: 'card'; request: InputRequest } | { kind: 'group'; key: CardGroupKey; requests: InputRequest[] };

/** One row per decision, in the order given. A group sits where its first card was. One left stays a group, so its row keeps what it says about an answer. */
export function decisionRows(requests: InputRequest[]): DecisionRow[] {
  const byKey = new Map<CardGroupKey, InputRequest[]>();
  for (const request of requests) { const key = cardGroupOf(request); if (key) byKey.set(key, [...(byKey.get(key) ?? []), request]); }
  const seen = new Set<CardGroupKey>();
  return requests.flatMap((request): DecisionRow[] => {
    const key = cardGroupOf(request);
    if (!key) return [{ kind: 'card', request }];
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ kind: 'group', key, requests: byKey.get(key)! }];
  });
}

/** The first sentence, for a line he reads at a glance. The whole text stays under Details. */
export function firstSentence(text: string | undefined | null, max = 160): string {
  const plain = (text ?? '').replace(/\s+/g, ' ').trim();
  const end = plain.search(/[.!?](\s|$)/);
  const sentence = end > 0 ? plain.slice(0, end + 1) : plain;
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence;
}

/** What a member of a group is called: the routine or the ticket, not the question around it. */
export function groupItemName(request: InputRequest, doc: QuestionDocument | null, key: CardGroupKey): string {
  const title = doc?.title?.trim() || request.text.split('\n')[0];
  if (key === 'routines') return plainJobName(title.replace(/\s+is still broken$/, ''));
  return doc?.ask.match(/“(.+)”/)?.[1] ?? title;
}
export const groupOptions = (request: InputRequest, doc: QuestionDocument | null) => cardOrder(request.id, doc?.options ?? []);

/** The one line under a group's item: what he must do for a routine, why it may be finished for a ticket. */
export function groupItemLine(doc: QuestionDocument | null, key: CardGroupKey): string {
  const text = (doc?.context ?? []).flatMap(block => (block.type === 'text' ? [block.md] : [])).join('\n\n');
  if (key === 'routines') return firstSentence(text.match(/\*\*Plan:\*\*\s*(.+)/)?.[1] ?? doc?.why, 200);
  return firstSentence(text.split('\n\n').find(part => !part.startsWith('Ticket:') && !part.startsWith('Your choice')) ?? '', 200);
}

/** A launchd label is not a name he knows: `org.example.codex-baseline-refresh` reads "Codex baseline refresh". */
export function plainJobName(name: string): string {
  const match = name.match(/^(?:com|org)\.[a-z0-9-]+\.(.+)$/i);
  if (!match) return name;
  const words = match[1].replace(/[-_.]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A routine that only he can repair comes before one a re-run may repair. */
export const needsHisFix = (doc: QuestionDocument | null) => /^This needs you/.test(doc?.ask ?? '');

 
export function isSmallCard(doc: QuestionDocument | null | undefined): boolean {
  if (!doc || doc.parts || doc.format !== 'choose' || doc.purpose !== 'decision' || doc.action || doc.preview || doc.decision || doc.content?.length || doc.context?.length) return false;
  if (doc.why?.trim() || doc.comesFrom?.trim() || doc.standsNow?.trim() || doc.onlyYou?.trim() || doc.terms?.length) return false;
  const options = doc.options ?? [];
  if (options.length < 2 || options.length > 4) return false;
  const count = (text: string) => text.trim().split(/\s+/).length;
  if (options.some(option => option.consequence?.trim() || option.cost?.trim() || option.recommended || count(option.label) > 6)) return false;
  return count(doc.ask) <= 40;
}

/** The title, only when it says something the question does not. */
export function smallCardTitle(doc: Pick<QuestionDocument, 'title' | 'ask'>): string | null {
  const plain = (text: string) => text.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return ` ${plain(doc.ask)} `.includes(` ${plain(doc.title)} `) ? null : doc.title.trim();
}

/** A work summary's Markdown links, as their words. "[key revocation](codex:01a…)" reads "key revocation". */
export function plainLinks(text: string): string {
  return text.replace(/\[([^\]]+)\]\([^)\s]*\)/g, '$1');
}
