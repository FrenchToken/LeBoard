import { Component, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { CloudOff, LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react';
import { failureText, useI18n } from '../i18n';
import { useWorkspace } from '../state/workspace';
import { canReloadChunk, isChunkLoadError, recoverChunk, reportClientError } from '../lib/clientReliability';
import { boardSettings } from '../../shared/board-settings';

/**
 * Where a page needs the board's workspace and it has not arrived: said while
 * it is read, or why it could not be, with a way to read it again. Never an
 * empty page that looks ready. `inline`: inside a column (the chat list).
 */
export function WorkspacePending({ inline = false }: { inline?: boolean }) {
  const { status, error, reload, refreshing } = useWorkspace();
  const { t } = useI18n();
  if (status === 'error') {
    const retry = (
      <button type="button" className="btn btn--secondary btn--sm" onClick={() => void reload()} disabled={refreshing}>
        {refreshing ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}{t.common.retry}
      </button>
    );
    if (inline) {
      return (
        <div className="crail__empty" role="alert">
          <CloudOff size={20} aria-hidden="true" />
          <p className="crail__empty-title">{t.shell.bootErrorTitle}</p>
          <p>{error ? failureText(error, t) : t.shell.noResponse}</p>
          {retry}
        </div>
      );
    }
    return (
      <div className="boot boot--inline" role="alert">
        <CloudOff size={30} className="boot__icon" aria-hidden="true" />
        <p className="boot__title">{t.shell.bootErrorTitle}</p>
        <p className="boot__text">
          {error ? failureText(error, t) : t.shell.noResponse} {t.shell.runStart} <code className="md-code">npm run dev</code> {t.shell.runOr} <code className="md-code">npm start</code>{t.shell.runEnd}
        </p>
        {retry}
      </div>
    );
  }
  return inline
    ? <div className="crail__empty workspace-pending" role="status"><p className="inline-icon"><LoaderCircle size={14} className="spin" aria-hidden="true" />{t.shell.bootLoading}</p></div>
    : <div className="boot boot--inline workspace-pending" role="status"><p className="boot__text"><LoaderCircle size={14} className="spin" aria-hidden="true" />{t.shell.bootLoading}</p></div>;
}

/*
 * Around each page: while its code arrives, a quiet line that only appears
 * if the wait is noticeable; if its code cannot be fetched, or the page stops
 * with an error, that is said with its technical detail and a way to reload,
 * while the sidebar and the assistant keep working.
 */

export function RouteLoading() {
  const { t } = useI18n();
  return (
    <div className="view view--center route-loading" role="status">
      <p className="inline-icon muted"><LoaderCircle size={14} className="spin" aria-hidden="true" />{t.shell.routeLoading}</p>
    </div>
  );
}

function RouteFailure({ error }: { error: unknown }) {
  const { t } = useI18n();
  const detail = error instanceof Error ? error.message : String(error);
  return (
    <div className="view view--center" role="alert">
      <div className="empty">
        <TriangleAlert size={22} className="boot__icon" aria-hidden="true" />
        <p className="empty__title">{t.shell.routeFailedTitle}</p>
        <p className="empty__text">{t.shell.routeFailedText}</p>
        {detail && <p className="route-failure__detail"><code className="md-code">{detail}</code></p>}
        <button type="button" className="btn btn--secondary" onClick={() => window.location.reload()}>
          <RefreshCw size={14} aria-hidden="true" />{t.shell.reloadPage}
        </button>
      </div>
    </div>
  );
}

class RouteBoundary extends Component<{ children: ReactNode }, { error: unknown; recoveryRefused: boolean }> {
  state: { error: unknown; recoveryRefused: boolean } = { error: null, recoveryRefused: false };

  static getDerivedStateFromError(error: unknown) { return { error: error ?? new Error('Unknown error') }; }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    // A stale chunk that reloads is the expected aftermath of an install, not a bug: report only what the user is left with.
    const refuse = () => { reportClientError(error, 'Page failed', info.componentStack ?? ''); this.setState({ recoveryRefused: true }); };
    // An unsaved write refuses the reload: the failure page is shown instead, and the text is kept.
    if (isChunkLoadError(error) && recoverChunk(error, refuse)) return;
    reportClientError(error, 'Page failed', info.componentStack ?? '');
    if (isChunkLoadError(error)) this.setState({ recoveryRefused: true });
  }

  render() {
    if (this.state.error && !this.state.recoveryRefused && isChunkLoadError(this.state.error) && canReloadChunk()) return null;
    return this.state.error ? <RouteFailure error={this.state.error} /> : this.props.children;
  }
}

function CalendarEmptyStep() {
  const { t } = useI18n();
  return <p className="cal__hint" style={{padding:'8px 16px'}}>{t.calendar.emptyStep}</p>;
}

/** `resetKey`: a different page starts with a clean boundary. */
export function RouteFrame({ resetKey, fallback, children }: { resetKey: string; fallback?: ReactNode; children: ReactNode }) {
  return (
    <RouteBoundary key={resetKey}>
      <Suspense fallback={fallback ?? <RouteLoading />}>
        {resetKey === 'calendar' && boardSettings().projects?.length === 0 && <CalendarEmptyStep />}
        {children}
      </Suspense>
    </RouteBoundary>
  );
}
