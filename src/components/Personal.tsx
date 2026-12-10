import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { CircleAlert, FileText, FlaskConical, LoaderCircle, RefreshCw } from 'lucide-react';
import type { PersonalSource } from '../../shared/personal';
import { api, type ApiFailure } from '../api';
import { failureText, useI18n } from '../i18n';
import { systemText } from '../i18n/system';
import { useNow, useResource } from '../lib/hooks';
import { basename } from '../lib/format';
import { Dialog } from './Dialog';
import { CopyButton } from './Copy';

/*
 * What Learning and Workflows share: where each value comes from. A source is
 * opened by the ID its snapshot lists, never by a path built here; its text is
 * shown as plain text, read on demand, and never handed to the assistant.
 */

interface SourcesValue { byId: Map<string, PersonalSource>; open: (id: string) => void }
const SourcesContext = createContext<SourcesValue | null>(null);

/** One viewer per page; every chip and source row below opens it. */
export function SourcesProvider({ sources, children }: { sources: PersonalSource[]; children: ReactNode }) {
  const [viewing, setViewing] = useState<string | null>(null);
  const byId = useMemo(() => new Map(sources.map(source => [source.id, source] as const)), [sources]);
  const open = useCallback((id: string) => setViewing(id), []);
  const value = useMemo(() => ({ byId, open }), [byId, open]);
  return (
    <SourcesContext.Provider value={value}>
      {children}
      <SourceDialog id={viewing} listed={viewing ? byId.get(viewing) ?? null : null} onClose={() => setViewing(null)} />
    </SourcesContext.Provider>
  );
}

const useSources = () => useContext(SourcesContext);

/** The sources behind a value, each a small button that opens it. An ID the snapshot does not list is said, not opened. */
export function SourceChips({ ids }: { ids: string[] }) {
  const { t } = useI18n();
  const sources = useSources();
  const unique = [...new Set(ids)];
  if (!unique.length || !sources) return null;
  return (
    <span className="psrc-chips">
      {unique.map(id => {
        const source = sources.byId.get(id);
        if (!source) return <span key={id} className="psrc-chip is-unknown" title={id}>{t.personal.sources.unknownSource}</span>;
        return (
          <button key={id} type="button" className={`psrc-chip${source.available ? '' : ' is-missing'}`} title={t.personal.sources.chipTitle(source.label)}
            onClick={() => sources.open(id)}>
            <FileText size={11} aria-hidden="true" />{source.label}
          </button>
        );
      })}
    </span>
  );
}

/** Title, freshness of the read, demo marker and a way to read again. */
export function PersonalHead({ eyebrow, title, subtitle, observedAt, demo, loading, onRefresh, children }: {
  eyebrow: string; title: string; subtitle: string; observedAt: string | null; demo: boolean; loading: boolean; onRefresh: () => void; children?: ReactNode;
}) {
  const { t, f } = useI18n();
  const now = useNow();
  const p = t.personal;
  return (
    <header className="phead">
      <div className="phead__titles">
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="view__title">{title}</h1>
        <p className="view__subtitle phead__subtitle">{subtitle}</p>
      </div>
      <div className="phead__meta">
        {demo && <span className="tag tag--hint phead__demo" title={p.demoTitle}><FlaskConical size={12} aria-hidden="true" />{p.demo}</span>}
        {observedAt && <span className="phead__read" title={f.fullDateTime(observedAt)}>{p.read(f.relativeTime(observedAt, now))}</span>}
        <button type="button" className="icon-btn icon-btn--sm" onClick={onRefresh} disabled={loading} aria-label={p.refresh} title={p.refresh}>
          <RefreshCw size={14} className={loading ? 'spin' : undefined} aria-hidden="true" />
        </button>
        {children}
      </div>
    </header>
  );
}

export function PersonalLoading() {
  const { t } = useI18n();
  return <div className="view view--center" role="status"><p className="inline-icon muted"><LoaderCircle size={14} className="spin" aria-hidden="true" />{t.personal.loading}</p></div>;
}

export function PersonalFailed({ error, onRetry }: { error: ApiFailure | null; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="view view--center">
      <div className="empty" role="alert">
        <CircleAlert size={22} className="muted" aria-hidden="true" />
        <p className="empty__title">{t.personal.failed}</p>
        {error && <p className="empty__text">{failureText(error, t)}</p>}
        <button type="button" className="btn btn--secondary btn--sm" onClick={onRetry}><RefreshCw size={14} aria-hidden="true" />{t.common.retry}</button>
      </div>
    </div>
  );
}

/**
 * Every source with its state and dates, once each, in one fold closed by
 * default at the bottom of the page; a missing one stays listed, and values
 * that name a source the snapshot does not list are counted.
 */
export function SourceList({ sources, unlisted = 0 }: { sources: PersonalSource[]; unlisted?: number }) {
  const { t, f } = useI18n();
  const now = useNow();
  const ctx = useSources();
  const s = t.personal.sources;
  const unique = [...new Map(sources.map(source => [source.id, source] as const)).values()];
  if (!unique.length && !unlisted) return null;
  return (
    <details className="psection psources-fold">
      <summary className="psources-fold__summary">
        <h2 id="personal-sources" className="psection__title">{s.title}</h2>
        <span className="block__count">{unique.length}</span>
      </summary>
      <p className="psection__intro">{s.intro}</p>
      {unlisted > 0 && <p className="psource__warn"><CircleAlert size={12} aria-hidden="true" />{s.unlisted(unlisted)}</p>}
      <ul className="psources">
        {unique.map(source => (
          <li key={source.id} className={`psource${source.available ? '' : ' is-missing'}`}>
            <span className={`source__dot source__dot--${source.available ? 'connected' : 'unavailable'}`} aria-hidden="true" />
            <div className="psource__main">
              <p className="psource__label">{source.label} <span className="psource__state">{source.available ? s.available : s.missing}</span></p>
              <p className="psource__path mono" title={source.path}>{basename(source.path) || source.path}</p>
              <p className="psource__dates">
                <span title={source.modifiedAt ? f.fullDateTime(source.modifiedAt) : undefined}>
                  {source.modifiedAt ? s.modified(f.relativeTime(source.modifiedAt, now)) : s.modifiedUnknown}
                </span>
                {' · '}<span title={f.fullDateTime(source.readAt)}>{s.readAt(f.relativeTime(source.readAt, now))}</span>
              </p>
              {source.warning && <p className="psource__warn"><CircleAlert size={12} aria-hidden="true" />{systemText(source.warning, t.locale)}</p>}
            </div>
            {source.available && ctx && (
              <button type="button" className="btn btn--ghost btn--sm" aria-label={s.viewLabel(source.label)} onClick={() => ctx.open(source.id)}>{s.view}</button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The file as read now, plain text. Read only while open. */
function SourceDialog({ id, listed, onClose }: { id: string | null; listed: PersonalSource | null; onClose: () => void }) {
  const { t, f } = useI18n();
  const now = useNow();
  const s = t.personal.sources;
  const file = useResource(id ? `personal-source:${id}` : null, (key, signal) => api.personalSource(key.slice('personal-source:'.length), signal));
  const source = file.data?.source ?? listed;
  return (
    <Dialog open={id !== null} onClose={onClose} title={source?.label ?? s.title} size="lg" className="psource-dialog"
      description={source ? (
        <span className="psource-dialog__meta">
          <code className="mono" title={source.path}>{source.path}</code>
          <CopyButton value={source.path} label={s.copyPath} />
          <span>{source.modifiedAt ? s.modified(f.relativeTime(source.modifiedAt, now)) : s.modifiedUnknown}</span>
        </span>
      ) : undefined}>
      <div className="dialog__body">
        {file.loading && !file.data && <p className="inline-icon muted" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{s.dialogLoading}</p>}
        {file.error && <p className="form-error" role="alert">{failureText(file.error, t)}</p>}
        {source?.warning && <p className="psource__warn"><CircleAlert size={12} aria-hidden="true" />{systemText(source.warning, t.locale)}</p>}
        {file.data && (file.data.text
          ? <pre className="psource-dialog__text">{file.data.text}</pre>
          : <p className="muted">{s.empty}</p>)}
        {file.data?.truncated && <p className="footnote">{s.truncated}</p>}
      </div>
    </Dialog>
  );
}
