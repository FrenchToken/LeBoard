import { type DomSnapshot } from './dom-snapshot.js';
import type { FocusItemSpec } from './overlay-engine.js';
export type DoStep = {
    navigate: string;
} | {
    click: string;
} | {
    fill: {
        target: string;
        value: string;
        submit?: boolean;
    };
} | {
    focus: string[];
} | {
    open_document: string;
} | {
    scroll_to: string;
} | {
    wait_for: string;
};
export interface DoStepDone {
    index: number;
    step: DoStep;
    ms: number;
    detail?: string;
}
export interface DoStepFailure {
    index: number;
    step: DoStep;
    reason: string;
    ms: number;
}
export interface DoStepsResult {
    ok: boolean;
    goal: string;
    done: DoStepDone[];
    failed: DoStepFailure | null;
    page: string;
    totalMs: number;
}
export interface SettleOptions {
    getRoute: () => string;
    beforeRoute: string;
    /** When true, wait until the route changes (or matches expectedRoute) before counting quiet time. */
    expectRouteChange?: boolean;
    expectedRoute?: string | null;
    /** Required quiet period with no non-overlay DOM mutations (default 150 ms). */
    quietMs?: number;
    /** Maximum total wait (default 2000 ms). */
    maxMs?: number;
    /** Route/timer polling interval in ms (default 20 ms). */
    pollMs?: number;
    /** Root node for MutationObserver (defaults to document.body). */
    root?: Node | null;
    /** Optional custom mutation observer for unit tests with a fake DOM. */
    observeMutations?: (onMutation: () => void) => () => void;
    /** Optional abort check (e.g. barge-in or session disconnect). */
    shouldAbort?: () => boolean;
    /** Optional monotonic clock in ms (defaults to performance.now / Date.now). */
    now?: () => number;
}
export interface SettleResult {
    settled: boolean;
    timedOut: boolean;
    aborted: boolean;
    routeChanged: boolean;
    route: string;
    ms: number;
}
export interface DoStepsEnv {
    getRoute: () => string;
    navigate: (route: string) => boolean | Promise<boolean>;
    /** Navigation resolves only when the destination acknowledges readiness. */
    acknowledgedNavigation?: boolean;
    signal?: AbortSignal;
    /** Optional route resolver (e.g. "médicaments" -> "/medicaments") so navigate knows if route will change. */
    resolveRoute?: (route: string) => string | null;
    /** Optional target resolver (defaults to resolveTargetElement). */
    resolveTarget?: (target: string) => Element | null;
    /** Optional clickable resolver (defaults to clickableFor). */
    resolveClickable?: (el: Element) => Element;
    /** Visual click highlight (defaults to no-op). */
    pulseClick?: (el: Element) => void | Promise<void>;
    /** Click action (defaults to `(el as HTMLElement).click()`). */
    performClick?: (el: Element) => void;
    /** Focus one or more targets on the current page. */
    focus: (items: FocusItemSpec[]) => Promise<{
        ok: boolean;
        found?: boolean;
        shown?: unknown[];
        missing?: string[];
        error?: string;
    }>;
    /** Open a document by id via host tool. */
    openDocument?: (id: string) => Promise<Record<string, unknown> | null>;
    /** Scroll an element into view (max 150 ms). */
    scrollTo?: (el: Element) => void | Promise<void>;
    /** Read visible page text for `wait_for` (defaults to document.body.textContent). */
    getPageText?: () => string;
    /** Capture a fresh DOM snapshot for the compact `page` output. */
    captureSnapshot?: () => DomSnapshot;
    /** Optional custom mutation observer passed into waitForDomSettle. */
    observeMutations?: (onMutation: () => void) => () => void;
    /** Optional settle timing overrides (useful in tests). */
    quietMs?: number;
    maxSettleMs?: number;
    maxWaitForMs?: number;
    /** Optional abort predicate checked between steps and during waits. */
    shouldAbort?: () => boolean;
    now?: () => number;
}
export declare function normalizeRoute(raw: string | null | undefined): string;
/** Extracts a same-origin pathname if `el` is a link that navigates to another route. */
export declare function extractHrefPath(el: Element): string | null;
/**
 * Waits until the DOM settles after a navigation or click:
 * - If `expectRouteChange` is true, waits until the route changes (or matches `expectedRoute`).
 * - Then waits until there is no non-overlay DOM mutation for `quietMs` (default 150 ms).
 * - Always resolves within `maxMs` (default 2000 ms) or immediately on `shouldAbort()`.
 */
export declare function waitForDomSettle(opts: SettleOptions): Promise<SettleResult>;
export declare function runDoSteps(rawArgs: {
    goal?: unknown;
    steps?: unknown;
}, env: DoStepsEnv): Promise<DoStepsResult>;
//# sourceMappingURL=do-steps.d.ts.map