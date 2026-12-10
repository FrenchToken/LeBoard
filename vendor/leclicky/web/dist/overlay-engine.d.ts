import type { GlobalRect as Rect } from '@leclicky/core/contracts';
import { resolveTargetElement } from './dom-snapshot.js';
export type WebMarkKind = 'circle' | 'arrow' | 'highlight' | 'pointer' | 'focus' | 'underline' | 'callout';
export type FocusColor = 'ember' | 'teal' | 'blue' | 'amber' | 'violet';
export type FocusStyle = 'card' | 'box' | 'tint' | 'circle';
export interface FocusItemSpec {
    target: string;
    label?: string;
    number?: number;
    color?: FocusColor;
    style?: FocusStyle;
    /** Use card scope only when the entire card is requested. */
    scope?: 'target' | 'card';
    textMatch?: string;
    occurrenceIndex?: number;
}
export interface ActiveMarkInfo {
    id: string;
    kind: WebMarkKind;
    target: string;
    fromTarget?: string;
    label?: string;
    color?: FocusColor;
    number?: number;
    rect: Rect;
}
export interface MarkDrawOptions {
    /** Skip auto-scroll if the caller already scrolled. */
    skipScroll?: boolean;
    /** Override max marks before eviction (default 3). */
    maxMarks?: number;
    /** Keep marks from earlier in this turn without clearing older epochs. */
    preserveExisting?: boolean;
    textMatch?: string;
    occurrenceIndex?: number;
}
export declare const FOCUS_COLOR_CYCLE: FocusColor[];
/**
 * K1: an element too big to frame (a section, a page) is replaced by the smallest visible row or card inside it
 * whose text matches the target words, else the words of the person's last sentence. null: frame nothing.
 * A small element is returned as is.
 */
export declare function refineFrameTarget(el: Element, item: Pick<FocusItemSpec, 'target' | 'label'>, hint?: string): Element | null;
export declare class WebOverlayEngine {
    private readonly container;
    private readonly resolveTarget;
    private readonly focusLayer;
    private readonly svg;
    private readonly marksLayer;
    private readonly cursorEl;
    private readonly cursorLabelEl;
    private cursorTimer;
    private cursorClickTimer;
    private readonly marks;
    private readonly markOrder;
    private markSeq;
    private turnEpoch;
    private lastPointerPos;
    private lingerTimer;
    private rafReposition;
    private destroyed;
    private readonly resizeObserver;
    private readonly mutationObserver;
    private readonly onScrollOrResize;
    constructor(container?: HTMLElement, resolveTarget?: typeof resolveTargetElement);
    private readonly onUserKeyDown;
    private readonly onUserPointerDown;
    /** Smoothly glide the living ghost cursor to viewport `(x, y)` and auto-fade after arrival. */
    moveCursorTo(x: number, y: number, opts?: {
        label?: string;
        clickPulse?: boolean;
        lingerMs?: number;
    }): void;
    hideCursor(): void;
    /** Starts a new conversational turn: the next mark drawn clears marks from older turns. */
    beginTurn(): void;
    /** Scrolls an element into view fast (0 ms when visible, max 150 ms otherwise). */
    scrollToElement(el: Element): Promise<void>;
    /** Brief subtle tap ripple when the AI clicks an element directly (no lingering circle).
     *  K1-B: 0 ms scroll wait when already visible in viewport, max 150 ms when offscreen. */
    pulseClick(el: Element): Promise<void>;
    private syncSvgViewport;
    private isReducedMotion;
    private nextMarkId;
    private evictIfNeeded;
    private removeMark;
    private otherBounds;
    private buildLabelGroup;
    private ensureFocusBoxDom;
    private renderFocusBox;
    /**
     * Lays out all active DOM focus boxes together so vertically stacked rows get a crisp 4px breathing gap
     * and numbered badges move cleanly to the left border (zero overlap with neighboring cards or text).
     */
    private layoutFocusBoxes;
    private renderMarkContent;
    private renderPointerInto;
    /** K1: the person's last sentence; picks the row inside a section too big to frame. */
    private speechHint;
    setSpeechHint(text: string): void;
    private addMark;
    /**
     * Highlights 1 element with a crisp DOM-native hover/card spotlight, rounded box, tint, or tight circle,
     * optionally carrying a numbered badge (1, 2, 3) and label.
     */
    focus(spec: FocusItemSpec, opts?: MarkDrawOptions, targetEl?: Element): Promise<{
        ok: boolean;
        id?: string;
        resolvedText?: string;
        error?: string;
    }>;
    /**
     * Highlights up to 6 DOM elements at once. Non-interactive targets (title, value, pill) snap to their
     * card/row block; items that land on the same block merge into one mark; labels that only repeat
     * visible text are dropped; numbers 1..n appear only when 2+ marks remain.
     */
    focusMany(items: FocusItemSpec[], context?: {
        hint?: string;
    }): Promise<{
        ok: boolean;
        shown: Array<{
            target: string;
            resolvedId?: string;
            number?: number;
            color: FocusColor;
            style: FocusStyle;
            label?: string;
            resolvedText?: string;
        }>;
        missing: string[];
        found?: boolean;
        tooBig?: string[];
        next?: string;
    }>;
    underline(target: string, opts?: MarkDrawOptions): Promise<{
        ok: boolean;
        id?: string;
        resolvedText?: string;
        error?: string;
    }>;
    callout(target: string, label: string, opts?: MarkDrawOptions): Promise<{
        ok: boolean;
        id?: string;
        resolvedText?: string;
        error?: string;
    }>;
    circle(target: string, label?: string, opts?: MarkDrawOptions): Promise<{
        ok: boolean;
        id?: string;
        resolvedText?: string;
        error?: string;
    }>;
    arrow(from: string, to: string, label?: string, opts?: MarkDrawOptions): Promise<{
        ok: boolean;
        id?: string;
        resolvedText?: string;
        error?: string;
    }>;
    highlight(target: string, label?: string, opts?: MarkDrawOptions): Promise<{
        ok: boolean;
        id?: string;
        resolvedText?: string;
        error?: string;
    }>;
    pointAt(target: string, label?: string, opts?: MarkDrawOptions): Promise<{
        ok: boolean;
        id?: string;
        resolvedText?: string;
        error?: string;
    }>;
    /** Re-anchors every live mark to its live DOM element rect (called on scroll/resize/layout change). */
    reposition(): void;
    /** D9 barge-in dimming: smoothly dim marks while user interrupts / speaks. */
    setDimmed(dimmed: boolean): void;
    /** Compresses any in-flight draw-on animations to finish cleanly within <= 100 ms. */
    finishInFlight(): void;
    /** Starts a linger timer to fade out marks gently after the AI finishes speaking. */
    startLinger(ms?: number): void;
    pauseLinger(): void;
    clear(): void;
    getActiveMarks(): ActiveMarkInfo[];
    destroy(): void;
}
//# sourceMappingURL=overlay-engine.d.ts.map