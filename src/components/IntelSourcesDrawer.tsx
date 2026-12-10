import { useEffect, useMemo, useState } from 'react';
import {
  LoaderCircle,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import {
  INTEL_CATEGORIES,
  INTEL_CATEGORY_META,
  type IntelCategory,
  type IntelRadarStatus,
  type IntelSource,
  type IntelSourceKind,
} from '../../shared/intel-radar';
import { useI18n } from '../i18n';
import { useNow } from '../lib/hooks';
import { isObserver } from '../lib/uiTelemetry';
import '../styles/intel-radar.css';

interface IntelSourcesDrawerProps {
  open: boolean;
  sources: IntelSource[];
  status: IntelRadarStatus | null;
  scanning: boolean;
  onClose: () => void;
  onScanNow: () => Promise<void>;
  onTogglePause: () => Promise<void>;
  onChanged: () => Promise<void>;
}

const KIND_LABELS: Record<IntelSourceKind, string> = {
  rss: 'RSS / Atom',
  'hf-daily-papers': 'HF API',
  arxiv: 'arXiv',
  'hn-frontpage': 'HN Algolia',
  'hn-show': 'Show HN',
  reddit: 'Reddit',
  lobsters: 'Lobste.rs',
  'github-trending': 'GitHub API',
  'html-links': 'Web',
};

async function intelWrite<T>(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Master-Board-Action': 'local',
    },
    credentials: 'same-origin',
    body: method === 'DELETE' ? undefined : JSON.stringify(body ?? {}),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload as T;
}

export function IntelSourcesDrawer({
  open,
  sources,
  status,
  scanning,
  onClose,
  onScanNow,
  onTogglePause,
  onChanged,
}: IntelSourcesDrawerProps) {
  const { f, locale } = useI18n();
  const fr = locale === 'fr';
  const now = useNow();
  const observer = isObserver();

  const [categoryFilter, setCategoryFilter] = useState<'all' | IntelCategory>('all');
  const [search, setSearch] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [newCategory, setNewCategory] = useState<IntelCategory>('ai-papers');
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const activeCount = useMemo(() => sources.filter(s => s.enabled).length, [sources]);
  const failingCount = useMemo(() => sources.filter(s => s.enabled && s.lastStatus === 'error').length, [sources]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sources.filter(s => {
      if (categoryFilter !== 'all' && s.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.url.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        (s.target ?? '').toLowerCase().includes(q)
      );
    });
  }, [sources, categoryFilter, search]);

  if (!open) return null;

  async function handleAddSource(event: React.FormEvent) {
    event.preventDefault();
    if (observer || !urlInput.trim()) return;
    setAdding(true);
    setError(null);
    setFeedback(null);
    try {
      const created = await intelWrite<{ source: IntelSource }>('/api/intel/sources', 'POST', {
        url: urlInput.trim(),
        name: nameInput.trim() || undefined,
        category: newCategory,
      });
      setUrlInput('');
      setNameInput('');
      setFeedback(
        fr
          ? `Source ajoutée : ${created.source.name}. Clique sur « Scanner » pour la lire.`
          : `Added source: ${created.source.name}. Click "Scan now" to fetch it.`,
      );
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : fr ? 'Impossible d’ajouter cette source.' : 'Could not add source.');
    } finally {
      setAdding(false);
    }
  }

  async function handleToggle(source: IntelSource) {
    if (observer) return;
    setBusyId(source.id);
    setError(null);
    try {
      await intelWrite(`/api/intel/sources/${encodeURIComponent(source.id)}`, 'PATCH', {
        enabled: !source.enabled,
      });
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(source: IntelSource) {
    if (observer || source.builtIn) return;
    setBusyId(source.id);
    setError(null);
    try {
      await intelWrite(`/api/intel/sources/${encodeURIComponent(source.id)}`, 'DELETE');
      setFeedback(fr ? `Source supprimée : ${source.name}.` : `Removed source: ${source.name}.`);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusyId(null);
    }
  }

  function healthLabel(source: IntelSource): string {
    if (source.lastStatus === 'ok') {
      const when = source.lastFetchedAt ? f.relativeTime(source.lastFetchedAt, now) : '';
      return fr
        ? `OK · ${source.lastItemCount} éléments${when ? ` · ${when}` : ''}`
        : `OK · ${source.lastItemCount} items${when ? ` · ${when}` : ''}`;
    }
    if (source.lastStatus === 'empty') {
      const when = source.lastFetchedAt ? f.relativeTime(source.lastFetchedAt, now) : '';
      return fr ? `Vide${when ? ` · ${when}` : ''}` : `Empty${when ? ` · ${when}` : ''}`;
    }
    if (source.lastStatus === 'error') {
      const code = source.lastError ?? (source.lastHttpStatus ? `HTTP ${source.lastHttpStatus}` : 'error');
      return fr ? `Erreur (${code})` : `Error (${code})`;
    }
    return fr ? 'Pas encore scannée' : 'Not scanned yet';
  }

  return (
    <div
      className="intel-drawer-backdrop"
      role="presentation"
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        className="intel-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="intel-drawer-title"
        data-intel-sources-drawer
      >
        <header className="intel-drawer__head">
          <div>
            <h2 id="intel-drawer-title" className="intel-drawer__title">
              {fr ? 'Sources du Radar' : 'Intelligence Sources'}
            </h2>
            <p className="intel-drawer__sub">
              {fr
                ? `${activeCount} actives sur ${sources.length}${failingCount ? ` · ${failingCount} en erreur` : ''}`
                : `${activeCount} active of ${sources.length}${failingCount ? ` · ${failingCount} failing` : ''}`}
            </p>
          </div>
          <button
            type="button"
            className="intel-btn intel-btn--quiet"
            onClick={onClose}
            aria-label={fr ? 'Fermer' : 'Close'}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        {!observer && (
          <div className="intel-drawer__toolbar">
            <button
              type="button"
              className="intel-btn intel-btn--primary"
              disabled={scanning}
              onClick={() => void onScanNow()}
            >
              {scanning ? (
                <LoaderCircle size={15} className="spin" aria-hidden="true" />
              ) : (
                <RefreshCw size={15} aria-hidden="true" />
              )}
              {scanning ? (fr ? 'Scan en cours…' : 'Scanning…') : fr ? 'Scanner maintenant' : 'Scan now'}
            </button>
            {status && (
              <button type="button" className="intel-btn" onClick={() => void onTogglePause()}>
                {status.paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
                {status.paused
                  ? fr
                    ? 'Reprendre le radar auto'
                    : 'Resume auto-scan'
                  : fr
                    ? `Auto · toutes les ${status.intervalMinutes} min`
                    : `Auto · every ${status.intervalMinutes} min`}
              </button>
            )}
          </div>
        )}

        <div className="intel-drawer__body">
          {error && (
            <p className="intel-notice intel-notice--error" role="alert">
              <TriangleAlert size={14} aria-hidden="true" />
              {error}
            </p>
          )}
          {feedback && (
            <p className="intel-notice intel-notice--ok" role="status">
              {feedback}
            </p>
          )}

          {!observer && (
            <form className="intel-add-form" onSubmit={handleAddSource}>
              <p className="intel-add-form__title">
                {fr ? 'Ajouter un flux RSS, blog ou subreddit' : 'Add custom RSS, blog, or subreddit'}
              </p>
              <input
                type="text"
                className="intel-input"
                value={urlInput}
                onChange={e => setUrlInput(e.target.value)}
                placeholder={fr ? 'https://blog.example.com/feed.xml ou r/LocalLLaMA' : 'https://blog.example.com/feed.xml or r/LocalLLaMA'}
                aria-label={fr ? 'URL du flux ou subreddit' : 'Feed URL or subreddit'}
                required
              />
              <div className="intel-add-form__grid">
                <input
                  type="text"
                  className="intel-input"
                  value={nameInput}
                  onChange={e => setNameInput(e.target.value)}
                  placeholder={fr ? 'Nom (optionnel)' : 'Name (optional)'}
                  aria-label={fr ? 'Nom de la source' : 'Source name'}
                />
                <select
                  className="intel-select"
                  value={newCategory}
                  onChange={e => setNewCategory(e.target.value as IntelCategory)}
                  aria-label={fr ? 'Catégorie' : 'Category'}
                >
                  {INTEL_CATEGORIES.map(cat => (
                    <option key={cat} value={cat}>
                      {fr ? INTEL_CATEGORY_META[cat].fr : INTEL_CATEGORY_META[cat].en}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <button type="submit" className="intel-btn intel-btn--primary" disabled={adding || !urlInput.trim()}>
                  {adding ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
                  {fr ? 'Ajouter la source' : 'Add source'}
                </button>
              </div>
            </form>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ position: 'relative' }}>
              <Search
                size={15}
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: 11,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-3)',
                  pointerEvents: 'none',
                }}
              />
              <input
                type="search"
                className="intel-input"
                style={{ paddingLeft: 34 }}
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={fr ? 'Filtrer les sources…' : 'Filter sources…'}
                aria-label={fr ? 'Filtrer les sources' : 'Filter sources'}
              />
            </div>

            <div className="intel-tabs" role="tablist" aria-label={fr ? 'Catégories' : 'Categories'}>
              <button
                type="button"
                role="tab"
                aria-selected={categoryFilter === 'all'}
                className={`intel-tab${categoryFilter === 'all' ? ' is-active' : ''}`}
                onClick={() => setCategoryFilter('all')}
              >
                {fr ? 'Toutes' : 'All'}
                <span className="intel-tab__count">{sources.length}</span>
              </button>
              {INTEL_CATEGORIES.map(cat => (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={categoryFilter === cat}
                  className={`intel-tab${categoryFilter === cat ? ' is-active' : ''}`}
                  onClick={() => setCategoryFilter(cat)}
                >
                  {fr ? INTEL_CATEGORY_META[cat].shortFr : INTEL_CATEGORY_META[cat].shortEn}
                  <span className="intel-tab__count">{sources.filter(s => s.category === cat).length}</span>
                </button>
              ))}
            </div>
          </div>

          <ul className="intel-source-list">
            {filtered.map(source => (
              <li key={source.id} className={`intel-source-row${source.enabled ? '' : ' is-disabled'}`}>
                <div className="intel-source-row__info">
                  <div className="intel-source-row__top">
                    <span className="intel-source-row__name">{source.name}</span>
                    <span className="intel-badge">{KIND_LABELS[source.kind]}</span>
                    {!source.builtIn && <span className="intel-badge">{fr ? 'Perso' : 'Custom'}</span>}
                  </div>
                  <p className="intel-source-row__desc">{source.description}</p>
                  <div className="intel-source-row__health">
                    <span className={`intel-health-dot intel-health-dot--${source.lastStatus}`} aria-hidden="true" />
                    <span>{healthLabel(source)}</span>
                  </div>
                </div>
                {!observer && (
                  <div className="intel-source-row__controls">
                    <label className="intel-toggle" title={source.enabled ? (fr ? 'Désactiver' : 'Disable') : (fr ? 'Activer' : 'Enable')}>
                      <input
                        type="checkbox"
                        checked={source.enabled}
                        disabled={busyId === source.id}
                        aria-label={`${source.enabled ? 'Disable' : 'Enable'} ${source.name}`}
                        onChange={() => void handleToggle(source)}
                      />
                    </label>
                    {!source.builtIn && (
                      <button
                        type="button"
                        className="intel-btn intel-btn--quiet"
                        disabled={busyId === source.id}
                        aria-label={fr ? `Supprimer ${source.name}` : `Remove ${source.name}`}
                        onClick={() => void handleDelete(source)}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      </aside>
    </div>
  );
}
