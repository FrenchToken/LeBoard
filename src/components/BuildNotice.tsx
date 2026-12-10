import { useSyncExternalStore } from 'react';
import { useI18n } from '../i18n';
import { hasNewBuild, subscribeBuild } from '../lib/clientReliability';
import { leaveAfterSaving } from '../lib/pendingWrites';

/** Ask once. Only his click reloads, after pending notes and display choices have saved. */
export function BuildNotice() {
  const { t } = useI18n();
  const available = useSyncExternalStore(subscribeBuild, hasNewBuild, () => false);
  if (!available) return null;
  return <div className="banner" role="status" data-build-notice>
    <span>{t.display.updateAvailable}</span>{' '}
    <button type="button" className="btn btn--small" onClick={() => leaveAfterSaving(() => window.location.reload())}>{t.display.reload}</button>
  </div>;
}
