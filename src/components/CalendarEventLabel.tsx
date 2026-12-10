/*
 * A timed block in the day and week grids, the way Google Calendar draws one: the title always comes first.
 * Under an hour: one line, "Title · 10:00", cut with an ellipsis. From an hour up: the title, then the range.
 * The block keeps its true height; its full title and range are in the tooltip.
 */
export const LONG_BLOCK_MS = 60 * 60_000;
export function eventTooltip(title: string, start: string, end: string | null) { return `${title}, ${end ? `${start} – ${end}` : start}`; }
export function EventLabel({ title, start, end, durationMs }: { title: string; start: string; end: string | null; durationMs: number }) {
  const tip = eventTooltip(title, start, end);
  if (durationMs >= LONG_BLOCK_MS) return (
    <div className="cal-ev__label cal-ev__label--two" title={tip}>
      <span className="cal-ev__title">{title}</span>
      <span className="cal-ev__time">{end ? `${start} – ${end}` : start}</span>
    </div>
  );
  return (
    <div className="cal-ev__label cal-ev__label--one" title={tip}>
      <span className="cal-ev__title">{title}</span><span className="cal-ev__time"> · {start}</span>
    </div>
  );
}
