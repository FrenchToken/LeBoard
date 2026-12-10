// Pure lifecycle policy for marks (SPEC §F.1 lifecycle, D9, D11). Shared by the overlay renderer
// (per display) and the main-process dispatcher (global across displays). No DOM, no Electron.
export const MAX_MARKS = 3;
/**
 * Which live marks to evict when `incoming` marks are added: the oldest first, so at most `max`
 * remain. When the incoming batch alone exceeds `max`, its oldest members are evicted too
 * (they are returned in `dropIncoming`).
 */
export function planEviction(liveIds, incomingIds, max = MAX_MARKS) {
    const fresh = incomingIds.filter((id) => !liveIds.includes(id));
    const total = liveIds.length + fresh.length;
    if (total <= max)
        return { evict: [], dropIncoming: [] };
    let over = total - max;
    const evict = liveIds.slice(0, Math.min(over, liveIds.length));
    over -= evict.length;
    const dropIncoming = over > 0 ? fresh.slice(0, over) : [];
    return { evict, dropIncoming };
}
/** D9: the first mark of a new turn clears the marks of older turns. */
export function marksFromOlderTurns(live, epoch) {
    return live.filter((m) => m.epoch < epoch).map((m) => m.id);
}
/**
 * Overlay messages to send on a phase change (D9, D11): linger starts on any entry into idle or
 * error; while listening marks dim to 45 % and the linger clock pauses; other phases hold marks.
 */
export function overlayMessagesForPhase(prev, next) {
    if (prev === next)
        return [];
    const out = [];
    if (prev === 'listening')
        out.push('undim');
    if (next === 'listening')
        out.push('dim', 'linger-pause');
    else if (next === 'idle' || next === 'error')
        out.push('linger-start');
    else
        out.push('linger-pause'); // thinking / speaking hold the marks
    return out;
}
//# sourceMappingURL=policy.js.map