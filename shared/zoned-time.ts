/** Matching wall times in an IANA zone, ordered by UTC instant. Skipped times have no match. */
export function wallTimeInstants(day: string, time: string, timezone: string): string[] {
  const target = `${day}T${time.length === 5 ? time + ':00' : time}`, nominal = Date.parse(`${target}Z`);
  if (!Number.isFinite(nominal)) return [];
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const offsets = new Set<number>();
  for (const delta of [-36, -12, 0, 12, 36]) {
    const at = nominal + delta * 3_600_000;
    offsets.add(Date.parse(format.format(at).replace(' ', 'T') + 'Z') - at);
  }
  return [...offsets].map(offset => nominal - offset).filter(at => format.format(at).replace(' ', 'T') === target)
    .sort((a, b) => a - b).map(at => new Date(at).toISOString());
}

/** The first instant of a local day, including a clock change that skips midnight. */
export function firstInstantOfDay(day: string, timezone: string): string | null {
  const nominal = Date.parse(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(nominal) || new Date(nominal).toISOString().slice(0, 10) !== day) return null;
  const midnight = wallTimeInstants(day, '00:00', timezone)[0];
  if (midnight) return midnight;
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
  // If midnight is absent, locate the transition into this date in UTC.
  let before = nominal - 36 * 3_600_000, after = nominal + 36 * 3_600_000;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (format.format(middle) < day) before = middle;
    else after = middle;
  }
  // A time-zone jump can skip an entire date; there is then no first instant.
  return format.format(after) === day ? new Date(after).toISOString() : null;
}
