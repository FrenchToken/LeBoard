import { useSyncExternalStore } from 'react';
import { useI18n } from '../i18n';
import { heldNavigation, onHeldNavigation } from '../lib/pendingWrites';

/**
 * One plain line while a navigation waits for an unsaved note: the page and its text stay. A failed save offers
 * Retry; a note changed elsewhere offers Keep mine or Use theirs. Each continues the navigation once done.
 */
export function HeldNavigation() {
  const { t } = useI18n();
  const held = useSyncExternalStore(onHeldNavigation, heldNavigation, () => null);
  if (!held) return null;
  return (
    <div className="held-nav" role="alert">
      <span>{held.conflict ? t.notes.changedElsewhere : t.notes.notSavedYet}</span>
      {held.retrying ? <span className="held-nav__busy">{t.notes.saving}</span>
        : held.conflict ? <>
          <button type="button" className="held-nav__retry held-nav__keep" onClick={held.conflict.keepMine}>{t.notes.keepMine}</button>
          <button type="button" className="held-nav__retry held-nav__theirs" onClick={held.conflict.useTheirs}>{t.notes.useTheirs}</button>
        </>
        : <button type="button" className="held-nav__retry" onClick={held.retry}>{t.notes.retry}</button>}
    </div>
  );
}
