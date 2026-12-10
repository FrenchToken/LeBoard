import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { api } from '../api';
import { useNow, useResource, useVisibleInterval } from '../lib/hooks';
import { useI18n } from '../i18n';
import '../styles/artifact-status.css';

const date = (value: string, locale: string) => new Date(value).toLocaleString(locale === 'fr' ? 'fr-FR' : 'en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * The same facts above HTML, native documents, original layouts, and Inbox pages.
 * `folded` (the Inbox card's page pane, #425): one line under the pane's title. It opens a panel over the page, so the
 * page never moves; Escape, a click outside and the chevron close it. The line shows only once the status is known,
 * and a change is acknowledged only when he opens the panel, never from the line alone.
 */
export function ArtifactStatus({ artifactKey, onAnchor, folded = false }: { artifactKey: string; onAnchor: (anchor: string) => void; folded?: boolean }) {
  const { t } = useI18n(), S = t.artifactStatus, locale = t.locale;
  const forceNext = useRef(false);
  const result = useResource(`artifact-status:${artifactKey}`, (_key, signal) => { const force = forceNext.current; forceNext.current = false; return api.artifactStatus(artifactKey, signal, force); });
  useVisibleInterval(result.refresh, 30_000);
  const now = useNow();
  const box = useRef<HTMLElement>(null), line = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const baseline = useRef<{ key: string; version: number } | null>(null);
  const [seenError, setSeenError] = useState(false);
  const data = result.data;
  if (data && baseline.current?.key !== artifactKey) baseline.current = { key: artifactKey, version: data.seenVersion };
  const news = data?.news.filter(item => item.version > (baseline.current?.version ?? 0)) ?? [];
  const age = (at: string | null) => at ? S.minutesAgo(Math.max(0, Math.floor((now - Date.parse(at)) / 60_000))) : S.neverConfirmed;
  useEffect(() => {
    // Folded: the change counts as seen only once the panel is open and its content visible.
    if (!data || data.empty || data.masked || data.version <= data.seenVersion || !box.current || (folded && !open)) return;
    if (/(?:^|;\s*)mb_observer=1(?:;|$)/.test(document.cookie) || new URLSearchParams(location.search).get('observer') === '1') return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting) || document.visibilityState !== 'visible') return;
      observer.disconnect();
      void api.artifactStatusSeen(artifactKey, data.version).then(() => setSeenError(false), () => setSeenError(true));
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [artifactKey, data, folded, open]);
  // A layout effect: the listeners are in place before the next key press, not after the next paint.
  useLayoutEffect(() => {
    if (!folded || !open) return;
    // The panel sits over the page: Escape and a click outside close it, before any other Escape handler.
    const key = (event: KeyboardEvent) => { if (event.key !== 'Escape' || event.defaultPrevented) return; event.preventDefault(); event.stopPropagation(); setOpen(false); line.current?.querySelector('summary')?.focus(); };
    const press = (event: PointerEvent) => { if (line.current && !line.current.contains(event.target as Node)) setOpen(false); };
    // A click in the page itself (an iframe) never reaches this document: the window loses focus to the frame instead.
    const blur = () => window.setTimeout(() => { if (document.activeElement instanceof HTMLIFrameElement) setOpen(false); });
    document.addEventListener('keydown', key, true); document.addEventListener('pointerdown', press, true); window.addEventListener('blur', blur);
    // Opened by the keyboard or a click: focus goes into the panel, on its first control.
    // A control that is disabled (Refresh while it runs) cannot take the focus: the panel itself takes it then.
    const first = box.current?.querySelector<HTMLElement>('button:not([disabled]), a[href]') ?? box.current;
    first?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('keydown', key, true); document.removeEventListener('pointerdown', press, true); window.removeEventListener('blur', blur);
      // Closed with the focus inside the panel (or lost): it returns to the line. A click elsewhere keeps its own focus.
      const active = document.activeElement;
      if (!active || active === document.body || (line.current?.contains(active) && active.tagName !== 'SUMMARY')) line.current?.querySelector('summary')?.focus({ preventScroll: true });
    };
  }, [folded, open]);
  // Nothing declared and nothing linked: no box at all (most older pages). Folded: nothing until the answer says there is a status.
  if (data?.masked || data?.empty || (folded && !data)) return null;
  const label = (state: keyof typeof S.state | null | undefined) => S.state[state ?? 'unknown'];
  const body = <>
    <div className="artifact-status__head">
      <h2>{S.title}</h2>
      <button type="button" onClick={() => { forceNext.current=true; result.reload(); }} disabled={result.loading}>{S.refresh}</button>
    </div>
    {!data ? <p>{result.error ? S.readError : S.reading}</p> : <>
      {news.length > 0 && <p className="artifact-status__new"><strong>{S.newSince} {news.map(item => item.text).join(' ')}</strong></p>}
      <p className="artifact-status__time">{data.updatedAt ? S.updated(date(data.updatedAt, locale)) : ''}
        {data.checkedAt ? S.checked(date(data.checkedAt, locale), age(data.checkedAt)) : !data.empty ? S.notConfirmed : ''}</p>
      {(result.error || data.errors.length > 0) && <p role="status">{S.githubDown}</p>}
      {seenError && <p role="status">{S.seenError}</p>}
      {data.links.length > 0 && <ul className="artifact-status__links">{data.links.map(link => <li key={link.ref}>
        <span>{link.url ? <a href={link.url} target="_blank" rel="noreferrer">{link.ref} ({link.title || (link.kind === 'pr' ? S.pullRequest : S.ticket)})</a> : link.ref}</span>
        <span>{label(link.state)}{link.mergedAt ? ` ${date(link.mergedAt, locale)}` : ''}
          {link.error && <span className="artifact-status__age">{S.lastConfirmed(age(link.checkedAt))}</span>}</span>
      </li>)}</ul>}
      {data.features.length > 0 && <ul className="artifact-status__features">{data.features.map(feature => <li key={feature.id}>
        <button type="button" onClick={() => { if (folded) setOpen(false); onAnchor(feature.anchor); }}>{feature.title}</button>
        <span><span>{label(feature.resolvedState)}</span>
          <span className="artifact-status__age" title={feature.by ?? undefined}>{S.source[feature.source === 'github' || feature.source === 'deployment' || feature.source === 'author' ? feature.source : 'unknown']}</span>
          {feature.deployment && feature.resolvedState === 'live' && <a href={feature.deployment.url} target="_blank" rel="noreferrer">{S.deployment(date(feature.deployment.at, locale))}</a>}
        </span>
      </li>)}</ul>}
      {data.code.map(check => <p className="artifact-status__code" key={`${check.repository}:${check.sha}:${check.paths.join(',')}`}>
        {check.state === 'changed' ? <strong>{S.codeChanged(check.sha.slice(0, 7), check.head?.slice(0, 7) ?? '?')}</strong>
          : check.state === 'same' ? S.codeSame : S.codeUnknown}
        <span>{check.repository} · {check.paths.join(', ')}</span>
        {check.error && <span>{S.comparisonDown(age(check.checkedAt))}</span>}
      </p>)}
    </>}
  </>;
  if (!folded) return <section ref={box} className="artifact-status" aria-label="Artifact status">{body}</section>;
  if (!data) return null;
  const L = S.line, changed = data.code.some(check => check.state === 'changed'), failed = Boolean(result.error || data.errors.length);
  // A narrow pane counts the states (« 1 open · 1 merged »); a wide one names each link (« #1 Open », « PR #2 Merged »).
  const counts = [...data.links.reduce((map, link) => map.set(link.state ?? 'unknown', (map.get(link.state ?? 'unknown') ?? 0) + 1), new Map<string, number>())]
    .map(([state, n]) => L.count(n, label(state as keyof typeof S.state))).join(' · ');
  return <details ref={line} className="artifact-status artifact-status--line" aria-label={S.title} open={open}
    onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    {/* The state changes on the click itself (Enter and Space click a summary too), not on the later toggle event. */}
    <summary onClick={event => { event.preventDefault(); setOpen(value => !value); }} aria-label={`${S.title}: ${[counts, changed ? L.codeChanged : '', failed ? L.githubDown : '', news.length ? L.fresh : ''].filter(Boolean).join(', ')}`}>
      <span className="artifact-status__lead">{S.title}</span>
      <span className="artifact-status__wide">{data.links.slice(0, 3).map(link => <span key={link.ref} className="artifact-status__chip" data-state={link.state ?? 'unknown'}>
        {`${link.kind === 'pr' ? L.pr(link.ref.split('#').pop() ?? '') : L.ticket(link.ref.split('#').pop() ?? '')} ${label(link.state)}`}</span>)}
        {data.links.length > 3 && <span>+{data.links.length - 3}</span>}</span>
      {counts && <span className="artifact-status__narrow artifact-status__counts" title={counts}>{counts}</span>}
      {changed && <span className="artifact-status__warn" data-alert="code"><span className="artifact-status__wide">{L.codeChanged}</span><span className="artifact-status__narrow">{L.codeChangedShort}</span></span>}
      {failed && <span className="artifact-status__warn" data-alert="github"><span className="artifact-status__wide">{L.githubDown}</span><span className="artifact-status__narrow">{L.githubDownShort}</span></span>}
      {data.updatedAt && <span className="artifact-status__time">{L.updated(new Date(data.updatedAt).toLocaleTimeString(locale === 'fr' ? 'fr-FR' : 'en-GB', { hour: '2-digit', minute: '2-digit' }))}</span>}
      {news.length > 0 && <span className="artifact-status__badge">{L.fresh}</span>}
      <span className="artifact-status__caret" aria-hidden="true" />
    </summary>
    <div ref={box as RefObject<HTMLDivElement>} className="artifact-status__body" role="region" aria-label={S.title} tabIndex={-1}>{body}</div>
  </details>;
}

export interface ArtifactAnchor { id: string; serial: number }
export function useArtifactAnchor() {
  const [anchor, setAnchor] = useState<ArtifactAnchor | null>(null);
  return { anchor, go: (id: string) => setAnchor(previous => ({ id, serial: (previous?.serial ?? 0) + 1 })) };
}
