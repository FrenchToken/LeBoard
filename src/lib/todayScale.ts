/**
 * The scale of Today's compact 24-hour line: linear, so the whole day always fits its width (no sideways scroll).
 * The empty past before the first row of the day and before now (two hours or more) folds into one segment,
 * labelled « 00–06 »; the other hours share the rest of the width. Minutes are on the displayed local day (0–1440).
 * Hour numbers: every hour when the line is at least `WIDE` px wide, every third hour when it is not (a phone).
 * Positions are in px from the left edge of the line.
 */
export interface CompactFold { x: number; width: number; label: string }
export interface CompactHour { hour: number; x: number; label: boolean }
export interface CompactScale {
  fold: CompactFold | null;
  hours: CompactHour[];
  /** Left edge of the now time, in px. The hour numbers under it are hidden. */
  nowLabel: number;
  x: (minute: number) => number;
}

/** A line at least this wide (px) numbers every hour; a narrower one (a phone) every third hour. */
export const WIDE = 480;
export const NOW_LABEL = 46;
const FOLD = 48;
const pad = (hour: number) => String(hour).padStart(2, '0');

export function compactScale({ available, now, first }: { available: number; now: number; first: number | null }): CompactScale {
  const width = Math.max(0, available);
  const clampedNow = Math.max(0, Math.min(1439, now));
  const hours = Math.floor(Math.min(first ?? 1440, clampedNow, 1439) / 60);
  const fold = hours >= 2 ? Math.min(FOLD, width / 6) : 0;
  const origin = fold ? hours : 0;
  const per = (width - fold) / (24 - origin);
  const x = (minute: number) => {
    const m = Math.max(0, Math.min(1440, minute));
    return m <= origin * 60 ? (fold ? fold * (m / (origin * 60)) : 0) : fold + (m / 60 - origin) * per;
  };
  const nowLabel = Math.min(x(clampedNow) + 4, Math.max(0, width - NOW_LABEL));
  const every = width >= WIDE ? 1 : 3;
  const ticks: CompactHour[] = [];
  for (let hour = origin; hour <= 24; hour++) {
    const at = x(hour * 60);
    const shown = hour % every === 0 && hour > 0 && hour < 24 && !(at + 8 > nowLabel - 6 && at - 8 < nowLabel + NOW_LABEL + 6) && !(fold && hour === origin);
    ticks.push({ hour, x: at, label: shown });
  }
  return { fold: fold ? { x: 0, width: fold, label: `${pad(0)}–${pad(origin - 1)}` } : null, hours: ticks, nowLabel, x };
}
