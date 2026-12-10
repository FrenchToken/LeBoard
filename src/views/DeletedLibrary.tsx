import { useEffect, useState } from 'react';
import { Undo2 } from 'lucide-react';
import type { DeletedLibraryItem } from '../../shared/catalogue';
import { api, toFailure } from '../api';
import { failureText, useI18n } from '../i18n';
import { useNow, useResource } from '../lib/hooks';
import { observerLock, unlessObserver } from '../lib/observerLock';
import { Link, paths } from '../router';
import { useUi } from '../state/ui';
import { notifyLibraryDeletionChanged, subscribeLibraryDeletion } from '../components/LibraryDelete';
import '../styles/page-notes.css';
import '../styles/todo-menu.css';

/**
 * #600: Library › Deleted view (?view=deleted).
 * Lists soft-deleted HTML pages and native documents (with who, when, and why) so Owner can restore any item.
 */
export function DeletedLibrary() {
  const { t, f } = useI18n();
  const D = t.catalogue.deletion;
  const now = useNow();
  const { notify } = useUi();
  const data = useResource('library-deleted', (_, signal) => api.deletedLibrary(signal));
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => subscribeLibraryDeletion(() => { data.refresh(); }), [data.refresh]);

  async function restore(item: DeletedLibraryItem) {
    if (busyKey) return;
    setBusyKey(item.key);
    try {
      if (item.kind === 'page') await api.restorePage(item.id);
      else await api.restoreArtifact(item.id);
      notifyLibraryDeletionChanged();
      notify({ tone: 'success', title: m => m.catalogue.deletion.restored });
    } catch (error) {
      notify({ tone: 'danger', title: m => m.catalogue.deletion.failed, detail: m => failureText(toFailure(error), m) });
    } finally {
      setBusyKey(null);
    }
  }

  const items = data.data?.items ?? [];

  return (
    <section className="view view--scroll feedback-log deleted-lib" aria-label={D.viewTitle}>
      <header className="feedback-log__head">
        <Link to={paths.library()}>{D.backLibrary}</Link>
        <h1>{D.viewTitle}</h1>
        <p>{D.viewIntro}</p>
      </header>
      {data.error && <p role="alert">{D.viewFailed}</p>}
      {!data.data && !data.error && <p role="status">{t.common.loading}</p>}
      {data.data && items.length === 0 && <p className="deleted-lib__empty">{D.viewEmpty}</p>}
      {items.length > 0 && (
        <ol className="deleted-lib__list" data-deleted-library-list>
          {items.map(item => {
            const who = item.deletedBy === 'owner' ? D.you : item.deletedBy;
            return (
              <li key={item.key} className="deleted-lib__row" data-deleted-item={item.key}>
                <div className="deleted-lib__body">
                  <div className="deleted-lib__head">
                    <span className="deleted-lib__kind">{item.kind === 'page' ? D.kindPage : D.kindDocument}</span>
                    <span className="deleted-lib__title">{item.title}</span>
                  </div>
                  {item.reason && <p className="deleted-lib__reason">{item.reason}</p>}
                  <p className="deleted-lib__meta" title={f.fullDateTime(item.deletedAt)}>
                    {D.deletedBy(who, f.relativeTime(item.deletedAt, now))}
                  </p>
                </div>
                <button
                  type="button"
                  className="wt-restore deleted-lib__restore"
                  data-restore-item={item.key}
                  disabled={busyKey !== null}
                  {...observerLock(t.workPage.readOnly)}
                  onClick={unlessObserver(() => void restore(item))}
                >
                  <Undo2 size={14} aria-hidden="true" />
                  {D.restore}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
