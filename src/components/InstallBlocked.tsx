import { api } from '../api';
import { useI18n } from '../i18n';
import { useResource, useVisibleInterval } from '../lib/hooks';

/**
 * #418: an install hold whose installer cannot be confirmed for 15 minutes stops every routine (reader, brief, recall,
 * course, agents) until it is cleared. One red line says so, on Today and on Workflows, with the command that clears it.
 */
export function InstallBlocked() {
  const { t } = useI18n();
  const hold = useResource('install:hold', (_, signal) => api.installHold(signal));
  useVisibleInterval(hold.refresh, 60_000);
  const blocked = hold.data?.blocked;
  if (!blocked) return null;
  const since = new Date(blocked.since).toLocaleTimeString(t.locale === 'fr' ? 'fr-FR' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  return <p className="install-blocked" role="alert">
    {t.locale === 'fr'
      ? <>Installation bloquée depuis {since} : les routines attendent. <code>npm run service:install -- --force</code> la libère.</>
      : <>Installation blocked since {since}: the routines wait. <code>npm run service:install -- --force</code> clears it.</>}
  </p>;
}
