/*
 * The model plan's usage windows are the limit for automatic work, not a dollar amount. Other sessions on the same
 * account share them. Claude Code reports them in its stream, as a `rate_limit_event`.
 * Automatic work stops near a limit and starts again when the window resets. The owner's own messages always pass.
 */
export const USAGE_HOLD_AT = 0.9;
export interface UsageHold { window: string; utilization: number | null; resetsAt: string }
interface PlanWindow { name: string; utilization: number | null; resetsAt: number; rejected: boolean }

const instant = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? (value < 1e12 ? value * 1000 : value) : null;

export class PlanUsage {
  private windows = new Map<string, PlanWindow>();
  private set(name: string, raw: { utilization?: unknown; resetsAt?: unknown; status?: unknown }) {
    const resetsAt = instant(raw.resetsAt);
    if (resetsAt === null) return;
    this.windows.set(name, { name, resetsAt, rejected: raw.status === 'rejected', utilization: typeof raw.utilization === 'number' && Number.isFinite(raw.utilization) ? raw.utilization : null });
  }
  /** Reads one line of a Claude Code stream. Any other line is ignored. */
  observe(event: unknown) {
    const line = event as { type?: unknown; rate_limit_info?: { unifiedWindows?: unknown; rateLimitType?: unknown; utilization?: unknown; resetsAt?: unknown; status?: unknown } } | null;
    if (line?.type !== 'rate_limit_event' || !line.rate_limit_info) return;
    const info = line.rate_limit_info, named = info.unifiedWindows;
    if (named && typeof named === 'object') for (const [name, value] of Object.entries(named as Record<string, object>)) this.set(name, value);
    else if (typeof info.rateLimitType === 'string') this.set(info.rateLimitType, info);
  }
  /** The window that stops automatic work now, the one that resets last. Nothing is known: nothing is stopped. */
  hold(now: number): UsageHold | null {
    const full = [...this.windows.values()].filter(item => item.resetsAt > now && (item.rejected || (item.utilization ?? 0) >= USAGE_HOLD_AT)).sort((a, b) => b.resetsAt - a.resetsAt)[0];
    return full ? { window: full.name, utilization: full.utilization, resetsAt: new Date(full.resetsAt).toISOString() } : null;
  }
}
export const planUsage = new PlanUsage();
