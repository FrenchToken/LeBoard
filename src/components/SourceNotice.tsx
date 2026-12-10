import { useState } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../i18n';
import { useNow } from '../lib/hooks';

const KEY = 'master-board:source-notice:dismissed';
/** Source failures never expose command output. Dismissal expires on the next local day. */
export function SourceNotice({ count, fetchedAt, source = 'GitHub' }: { count: number; fetchedAt: string | null; source?: string }) {
  const { t, f } = useI18n();
  const now = useNow();
  const day = new Date(now).toLocaleDateString('en-CA');
  const [dismissed, setDismissed] = useState(() => { try { return localStorage.getItem(KEY); } catch { return null; } });
  if (!count || dismissed === day) return null;
  const last = fetchedAt ? `${f.relativeTime(fetchedAt, now)} ${f.clockTime(fetchedAt)}` : t.shell.sourceNever;
  return <div className="source-notice" role="status">
    <details><summary>{t.shell.sourceUnavailable(source, count, last)}</summary>
      <p>{t.shell.sourceDetails}</p>
    </details>
    <button type="button" className="icon-btn icon-btn--sm" aria-label={t.shell.dismissSource} onClick={() => {
      setDismissed(day); try { localStorage.setItem(KEY, day); } catch { /* This visit only. */ }
    }}><X size={14} aria-hidden="true" /></button>
  </div>;
}
