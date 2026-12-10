import { useState } from 'react';
import type { CalendarConnection } from '../../shared/calendar';
import { parisDayOf } from '../../shared/projects';
import { api } from '../api';
import { useI18n } from '../i18n';
import { isObserver } from '../lib/uiTelemetry';
import '../styles/calendar-offline.css';

/** #330: the macOS pane where Calendar access is granted. */
export const CALENDAR_PRIVACY_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars';

/** #322: the bridge was connected or tried, and cannot be read now. */
export const calendarOffline = (access: CalendarConnection | null | undefined) => access?.state === 'unavailable';
/** #330: the bridge runs, and macOS has refused or not yet given Calendar access. */
export const calendarNeedsPermission = (access: CalendarConnection | null | undefined) => access?.state === 'denied' || access?.state === 'not-determined';
/** Either line replaces "Nothing timed today": a calendar that cannot be read is not an empty day. */
export const calendarBlocked = (access: CalendarConnection | null | undefined) => calendarOffline(access) || calendarNeedsPermission(access);

/**
 * "Calendar offline since 4 Nov · Reconnect" (#322), or "Allow calendar access in System Settings › Privacy › Calendars ·
 * Open System Settings · Reconnect" (#330), on Today's 24-hour line and on the Calendar page.
 * Reconnect is the existing Connect action: the server stops the running Mac app and opens a fresh one.
 */
export function CalendarOffline({ access, onReconnected, className = '' }: {
  access: CalendarConnection | null | undefined; onReconnected: () => void; className?: string;
}) {
  const { t, f } = useI18n(), C = t.calendar.offline, P = t.calendar.permission;
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const permission = calendarNeedsPermission(access);
  if (!permission && !calendarOffline(access)) return null;
  const words = permission ? P.line : access!.lastSyncedAt ? C.since(f.shortDay(parisDayOf(Date.parse(access!.lastSyncedAt)))) : C.unknown;
  async function reconnect() {
    setBusy(true); setFailed(false);
    try { await api.calendarConnect(); } catch { setFailed(true); }
    setBusy(false); onReconnected();
  }
  const owner = !isObserver();
  return <p className={`cal-offline ${className}`.trim()} role="status" data-calendar-offline="" data-calendar-access={access!.state}>
    <span>{words}</span>
    {owner && permission && <><span aria-hidden="true"> · </span>
      <a className="cal-offline__reconnect" href={CALENDAR_PRIVACY_URL} data-calendar-settings="">{P.open}</a></>}
    {owner && <><span aria-hidden="true"> · </span>
      <button type="button" className="cal-offline__reconnect" disabled={busy} onClick={() => void reconnect()}>{C.reconnect}</button></>}
    {failed && <span className="cal-offline__failed"> · {C.failed}</span>}
  </p>;
}
