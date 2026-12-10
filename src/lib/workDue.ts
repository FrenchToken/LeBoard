import { daysBetween, isLate, parisDayOf } from '../../shared/work-board';
import type { Format, Messages } from '../i18n';
/** Display wording only; due instants still use the Board's existing date contract. */
export function workDueWords(due: string | null, now: string | Date, t: Messages, f: Format): string {
  if (!due) return t.workPage.noDate;
  const day = parisDayOf(due),
    distance = daysBetween(parisDayOf(now), day);
  const label = distance === 0 ? t.workPage.today : distance === 1 ? t.workPage.tomorrow : f.shortDay(day);
  return `${label}${due.length > 10 ? ` ${f.clockTime(due)}` : ''}${isLate(due, now) ? ` · ${t.workPage.late}` : ''}`;
}
