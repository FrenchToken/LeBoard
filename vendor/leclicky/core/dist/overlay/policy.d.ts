export declare const MAX_MARKS = 3;
export interface LiveMarkRef {
    id: string;
    epoch: number;
    order: number;
}
/**
 * Which live marks to evict when `incoming` marks are added: the oldest first, so at most `max`
 * remain. When the incoming batch alone exceeds `max`, its oldest members are evicted too
 * (they are returned in `dropIncoming`).
 */
export declare function planEviction(liveIds: readonly string[], incomingIds: readonly string[], max?: number): {
    evict: string[];
    dropIncoming: string[];
};
/** D9: the first mark of a new turn clears the marks of older turns. */
export declare function marksFromOlderTurns(live: readonly LiveMarkRef[], epoch: number): string[];
export type HudPhase = 'idle' | 'listening' | 'thinking' | 'speaking' | 'error';
/**
 * Overlay messages to send on a phase change (D9, D11): linger starts on any entry into idle or
 * error; while listening marks dim to 45 % and the linger clock pauses; other phases hold marks.
 */
export declare function overlayMessagesForPhase(prev: HudPhase, next: HudPhase): Array<'dim' | 'undim' | 'linger-start' | 'linger-pause'>;
//# sourceMappingURL=policy.d.ts.map