/** Selector of the "blocks" a non-interactive target snaps to (card, row, list item). */
export declare const FOCUS_BLOCK_SELECTOR = "[data-guide-card], [data-guide-block], .card, .med-row, li, tr, article, [class*=\"-card\"], [class*=\"-tile\"], [class*=\"-row\"]";
/**
 * K1: class tokens that mark a real card or row. Covers the demo (`card`, `med-row`) and the
 * health app's prefixed classes (`dv3-card`, `dv3-tile`, `mz-card`, `mx-row`, `sx-row`, `fr-row`,
 * `dr-card`, `fr-next-card`), but not their parts (`dv3-card-title`, `fr-row-date`).
 */
export declare const FOCUS_BLOCK_CLASS_RE: RegExp;
/** True when a class attribute marks a card/row block. */
export declare function hasBlockClass(className: string | null | undefined): boolean;
/** Selector of interactive targets that must never snap to their block. */
export declare const FOCUS_INTERACTIVE_SELECTOR = "button, a, input, select, textarea, [role=\"button\"], [role=\"tab\"]";
/** Max share of the viewport a block may cover to be a snap target. */
export declare const MAX_BLOCK_VIEWPORT_SHARE = 0.6;
export interface SnapNode {
    /** Matches FOCUS_INTERACTIVE_SELECTOR. */
    interactive: boolean;
    /** Matches FOCUS_BLOCK_SELECTOR. */
    block: boolean;
    width: number;
    height: number;
    /** K1: number of card/row blocks inside. 2+ makes a section; a single card stays a card at any size. */
    blocksInside?: number;
}
export interface SnapOptions {
    exact?: boolean;
    scope?: 'target' | 'card';
    /** Requested style is "circle" and the target is compact: keep it tight. */
    compactCircle?: boolean;
}
/**
 * Returns the index in `ancestors` (nearest first) of the block to frame instead of `target`,
 * or -1 to keep the target itself.
 */
export declare function chooseSnapIndex(target: SnapNode, ancestors: SnapNode[], viewport: {
    width: number;
    height: number;
}, opts?: SnapOptions): number;
/** Lowercase, no accents, only digits and words ("78mmHg" -> ["78", "mmhg"]). */
export declare function normalizeTokens(raw: string): string[];
/** True when the label only repeats text already visible in the framed block. */
export declare function isLabelRedundant(label: string, blockText: string): boolean;
export interface PlannedFocusItem<K, C, S = unknown> {
    /** Identity of the resolved element (after snapping). */
    key: K;
    target: string;
    label?: string;
    color: C;
    style?: S;
    /** Visible text of the framed element, for label redundancy. */
    blockText: string;
}
export interface MergedFocusItem<K, C, S = unknown> {
    key: K;
    target: string;
    label?: string;
    color: C;
    style?: S;
    number?: number;
}
/**
 * Merges items that resolve to the same element (first color wins), drops redundant labels,
 * and numbers 1..n only when 2+ marks remain.
 */
export declare function mergeFocusItems<K, C, S = unknown>(items: Array<PlannedFocusItem<K, C, S>>): Array<MergedFocusItem<K, C, S>>;
/** A frame taller than this share of the viewport is a section, not a row. */
export declare const MAX_FRAME_HEIGHT_SHARE = 0.45;
/** A frame this wide (share of the content width) with a large height is a page container. */
export declare const MAX_FRAME_WIDTH_SHARE = 0.95;
/** « Large height » for the width rule. */
export declare const WIDE_FRAME_HEIGHT_SHARE = 0.25;
/** True when a box is a section or page container (too big to frame). A box that holds fewer than
 *  2 rows or cards (`blocksInside`) is one card: never too big. */
export declare function isTooBigToFrame(box: {
    width: number;
    height: number;
    blocksInside?: number;
}, viewport: {
    width: number;
    height: number;
}, contentWidth?: number): boolean;
/** The words of a target or a sentence that can pick a row: no filler, no short words (digits kept). */
export declare function meaningfulWords(raw: string): string[];
export interface RowCandidate {
    text: string;
    width: number;
    height: number;
    blocksInside?: number;
}
/**
 * K1: inside a container too big to frame, the row or card to frame instead: the one that matches the most
 * words (target words first, then the person's last sentence), the smallest on ties. -1 when none matches.
 */
export declare function pickRowInside(candidates: RowCandidate[], wordSets: string[][], viewport: {
    width: number;
    height: number;
}, contentWidth?: number): number;
//# sourceMappingURL=focus-policy.d.ts.map