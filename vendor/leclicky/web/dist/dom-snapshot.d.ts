export interface ViewportRect {
    x: number;
    y: number;
    width: number;
    height: number;
}
export type TargetKind = 'value' | 'text' | 'control' | 'cell' | 'heading' | 'card' | 'chart' | 'body';
export interface DomElementSummary {
    /** Stable identifier the AI can pass back to circle/arrow/highlight/point_at. */
    id: string;
    /** Explicit data-guide-id if authored by the host app. */
    guideId?: string;
    tag: string;
    kind?: TargetKind;
    role?: string;
    label: string;
    text: string;
    rect: ViewportRect;
    inViewport: boolean;
    interactive: boolean;
    /** A card/row block (preferred focus_elements target). */
    block?: boolean;
}
export interface NavTargetSummary {
    /** Stable identifier (data-guide-id, data-anchor, or data-oc-ref). */
    id: string;
    /** Human-readable sidebar/tab label (badges stripped). */
    label: string;
    /** Destination pathname/href when the nav item is a link. */
    href?: string;
    /** True when this nav item represents the active page/tab. */
    current: boolean;
    tag: string;
}
export interface DomSnapshot {
    route: string;
    title: string;
    viewport: {
        width: number;
        height: number;
        isMobile: boolean;
    };
    scroll: {
        x: number;
        y: number;
    };
    elements: DomElementSummary[];
    /** App-level navigation items discovered in sidebars, nav bars, and tab bars. */
    navigation?: NavTargetSummary[];
    cleanHtml: string;
    capturedAtMs: number;
}
export interface CaptureOptions {
    root?: Element | null;
    route?: string;
    maxElements?: number;
    maxHtmlChars?: number;
    candidates?: Iterable<Element>;
}
export declare function isOpenClickyUi(el: Element | null): boolean;
export declare function isPrivateOrSensitive(el: Element | null): boolean;
/**
 * Produces compact, semantic HTML from the active view so the AI understands
 * cards, tables, labels, numbers, and layout hierarchy without wasting tokens on utility classes.
 * Strictly strips hidden/opacity:0 subtrees, [data-openclicky-ui], [data-guide-private],
 * and sensitive input values (passwords, tokens, credit cards, etc.).
 */
export declare function extractCleanHtml(root: Element, maxChars?: number): string;
/** K1: the visible text of a card or row, its lines joined by « · », at most 160 chars. */
export declare function blockText(el: Element, max?: number): string;
export declare function targetKind(el: Element): TargetKind;
/** Track semantic membership incrementally. Geometry is read fresh when the host requests a snapshot. */
export declare class DomTargetIndex {
    private readonly root;
    private readonly nodes;
    private readonly observer;
    constructor(root?: Element);
    private add;
    capture(route?: string): DomSnapshot;
    destroy(): void;
}
export declare function captureDomSnapshot(options?: CaptureOptions): DomSnapshot;
/**
 * Resolves a target string returned by the AI to a live visible DOM element.
 * Supports:
 * 1. Exact `data-guide-id`
 * 2. Exact `data-oc-ref`
 * 3. Element `#id` or safe CSS selector
 * 4. Fuzzy diacritics-insensitive text / aria-label match (picking the smallest matching visible element)
 */
export declare const NAVIGATION_CHROME_SELECTOR: string;
/** Discovers app-level navigation links/tabs (sidebar, top nav, tablist) so the AI always knows every reachable page. */
export declare function extractNavigationItems(root?: ParentNode | null, maxItems?: number): NavTargetSummary[];
/** Resolves a navigation query (route path like "/work-board" or sidebar label like "Work", "Agents", "Calendrier")
 *  directly to the visible sidebar/nav link WITHOUT navigation-chrome penalty. */
export declare function resolveNavigationElement(query: string, root?: ParentNode | null): Element | null;
export declare function isNavigationChrome(el: Element | null): boolean;
export declare function resolveTargetElement(target: string, root?: ParentNode, options?: {
    preferNavigation?: boolean;
}): Element | null;
export interface ExactTextRangeMatch {
    range: Range;
    rects: DOMRect[];
    anchorEl: Element;
    matchedText: string;
    confidence: 'exact' | 'phrase' | 'high-fuzzy';
    inViewport: boolean;
}
/**
 * High-precision, viewport-aware text range finder:
 * 1. Scores every candidate block matching `quote` by word-boundary accuracy + viewport visibility + tightness.
 * 2. Never matches short tokens (`<= 4` chars) inside unrelated longer words.
 * 3. Never circles random unrelated paragraphs on loose stopword overlap (requires >= 85% distinctive token hit).
 * 4. Returns a live DOM `Range` so overlays can re-measure cleanly on scroll/resize with zero drift.
 */
export declare function findExactTextRange(quote: string, opts?: {
    roots?: Element[];
    preferViewport?: boolean;
    excludeSelector?: string;
}): ExactTextRangeMatch | null;
export declare function textRangeTargets(el: Element, maxWords?: number): {
    text: string;
    rects: ViewportRect[];
}[];
export declare function resolveTextRangeRects(el: Element, textMatch: string, occurrenceIndex?: number): ViewportRect[];
export declare function getTextLineRects(el: Element): ViewportRect[];
/** K1: the element click_element / do_steps must click. A text or card resolves to its nearest clickable ancestor; if none,
 *  to its first visible clickable descendant; else to itself. */
export declare function isGuideProtected(el: Element): boolean;
export declare function clickableFor(el: Element): Element;
/** K1-B: compact snapshot returned by do_steps, navigate and click_element (~1500 chars max).
 *  Holds the route, the visible/offscreen blocks and the clickable ids with short text. */
export declare function formatCompactSnapshot(snapshot: DomSnapshot, maxChars?: number): string;
//# sourceMappingURL=dom-snapshot.d.ts.map