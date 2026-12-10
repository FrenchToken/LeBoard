/** Agent-authored content. HTML figures are inert and have no network access. */
export type CardContentBlock =
  | { type: 'text'; text: string }
  | { type: 'code' | 'prompt'; text: string; language?: string; highlight?: number[] }
  | { type: 'samples'; samples: { title: string; text: string; highlight?: number[] }[] }
  | { type: 'table'; columns: string[]; rows: string[][] }
  | { type: 'bars'; metric: string; unit: string; max: number; rows: { label: string; value: number | null; worst?: number }[]; evidence?: { command: string; date: string } }
  | { type: 'diagram'; nodes: { id: string; label: string; state?: 'same' | 'new' | 'removed' }[]; edges: { from: string; to: string; maxLoops?: number }[] }
  | { type: 'html'; html: string; caption: string; height?: number }
  | { type: 'references'; items: DecisionReference[] };
/**
 * A card's own content block (#367). `part` binds it to one part of a card with parts: the Board shows it only while
 * that part is on screen. On a card with parts, every block names its part (QUESTION_PICTURE_NO_PART at post time).
 */
export type QuestionContentBlock = CardContentBlock & { part?: string };
export interface DecisionReference {
  title: string; url: string; checked: string; note: string; author?: string; quote?: string;
  /** Existing Library source. Links never manufacture a source. */
  sourceId?: string;
}
export interface DecisionCard {
  scenario: string;
  lenses: { id: string; title: string; kind: 'mechanism' | 'tradeoff' | 'risk' | 'bench' | 'references' | 'other';
    cells: { optionId: string; summary: string; blocks: CardContentBlock[] }[] }[];
  /** Shared best/worst time scale, below the mechanism. */
  timing?: Extract<CardContentBlock, { type: 'bars' }>;
  agentView: { pick: string; reason: string; options: { optionId: string; text: string }[] };
}
/** Observation of the UI, never a competence score. */
export interface DecisionInteraction { opened: string[]; openedBeforeChoice: string[]; pickedBeforeReveal: boolean; revealed: boolean }
export interface DecisionRecord extends DecisionInteraction { scenario: string; agentPick: string; agentReason: string; references: DecisionReference[] }
export const defaultLensOpen = (kind: DecisionCard['lenses'][number]['kind']) => ['mechanism', 'tradeoff', 'risk'].includes(kind);
