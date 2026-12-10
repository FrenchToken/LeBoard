import { boardTimezone } from '../../shared/board-settings';

/** Position on the displayed local clock day. Overnight events are clipped to its edges. */
export function timelineMinute(value: string | number, day: string, timeZone = boardTimezone()): number {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value));
  const part = (key: string) => parts.find(item => item.type === key)!.value;
  const localDay = `${part('year')}-${part('month')}-${part('day')}`;
  return localDay < day ? 0 : localDay > day ? 1440 : Number(part('hour')) * 60 + Number(part('minute'));
}
