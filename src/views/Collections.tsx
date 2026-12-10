import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Columns3,
  Download,
  ExternalLink,
  Kanban,
  MessageSquareQuote,
  Plus,
  Search,
  Send,
  Sparkles,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { Fragment, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  COLLECTION_PRESETS,
  renderCollectionPrompt,
  type Collection,
  type CollectionColumn,
  type CollectionColumnType,
  type CollectionPreset,
  type CollectionRecord,
  type CollectionSummary,
  type CollectionViewKind,
} from '../../shared/collections';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useResource } from '../lib/hooks';
import { talkToAgentWithContext } from '../lib/t3SideChannelActions';
import { isObserver } from '../lib/uiTelemetry';
import { Link, navigate, paths } from '../router';
import { useUi } from '../state/ui';
import '../styles/collections.css';

const COLUMN_TYPES: Array<{ value: CollectionColumnType; label: string }> = [
  { value: 'text', label: 'Texte' },
  { value: 'longtext', label: 'Texte long (dépliable)' },
  { value: 'select', label: 'Sélection' },
  { value: 'multiselect', label: 'Multi-tags' },
  { value: 'number', label: 'Nombre' },
  { value: 'currency', label: 'Montant (€/$/CHF)' },
  { value: 'checkbox', label: 'Case à cocher' },
  { value: 'url', label: 'Lien URL' },
  { value: 'email', label: 'Email / Handle' },
  { value: 'date', label: 'Date' },
];

function shortDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 28);
  }
}

function formatCellValue(col: CollectionColumn, value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (col.type === 'checkbox') return value ? '✓' : '—';
  if (col.type === 'currency') {
    const num = Number(value);
    if (Number.isFinite(num)) return `${num.toLocaleString('fr-FR')} ${col.currency ?? '€'}`;
    return String(value);
  }
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}

function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function recordToChatSummary(collection: Collection, record: CollectionRecord): string {
  const lines = [`Collection: ${collection.title} (id: ${collection.slug})`, `Record: ${record.title} (id: ${record.id})`];
  if (record.stage) lines.push(`Stage: ${record.stage}`);
  lines.push(`Done: ${record.done ? 'yes' : 'no'}`);
  for (const col of collection.columns) {
    const val = formatCellValue(col, record.fields[col.id]);
    if (val) lines.push(`${col.name}: ${val}`);
  }
  const known = new Set(collection.columns.map((c) => c.id));
  for (const [k, v] of Object.entries(record.fields)) {
    if (!known.has(k) && v !== null && v !== undefined && v !== '') {
      lines.push(`${k}: ${String(v)}`);
    }
  }
  if (record.notes.trim()) lines.push(`Notes:\n${record.notes.trim()}`);
  return lines.join('\n');
}

export function CollectionsView({ id }: { id: string | null }) {
  if (id) return <CollectionDetailPage collectionId={id} />;
  return <CollectionsIndexPage />;
}

/** Index: list all native CRMs / Collections + 1-click preset creation. */
function CollectionsIndexPage() {
  const { locale, f } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const { notify } = useUi();
  const res = useResource('collections:list', (_, signal) => api.collections(signal));
  const [creatingPreset, setCreatingPreset] = useState<CollectionPreset | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [busy, setBusy] = useState(false);

  const collections: CollectionSummary[] = res.data?.collections ?? [];

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!creatingPreset || !newTitle.trim() || busy || observer) return;
    setBusy(true);
    try {
      const { collection } = await api.createCollection({
        title: newTitle.trim(),
        description: newDesc.trim() || null,
        preset: creatingPreset,
      });
      setCreatingPreset(null);
      setNewTitle('');
      setNewDesc('');
      notify({ tone: 'success', title: fr ? 'Collection créée' : 'Collection created' });
      navigate(paths.collections(collection.slug));
    } catch {
      notify({ tone: 'danger', title: fr ? 'Création impossible' : 'Could not create collection' });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(col: CollectionSummary) {
    if (observer) return;
    try {
      await api.deleteCollection(col.id);
      res.reload();
      notify({ tone: 'neutral', title: fr ? 'Collection supprimée' : 'Collection removed' });
    } catch {
      notify({ tone: 'danger', title: fr ? 'Suppression impossible' : 'Could not delete collection' });
    }
  }

  return (
    <div className="view view--scroll col-page" data-testid="collections-index">
      <div className="col-page__inner">
        <header className="col-head">
          <div className="col-head__left">
            <h1 className="col-head__title">{fr ? 'CRM & Collections' : 'CRM & Collections'}</h1>
            <p className="col-head__sub">
              {fr
                ? 'Objets flexibles éditables (colonnes typées, lignes dépliables, actions directes avec tes agents via board_collection).'
                : 'Live editable collections (typed columns, expandable rows, 1-click agent actions via board_collection).'}
            </p>
          </div>
          {!observer && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              data-testid="collections-new-btn"
              onClick={() => {
                setCreatingPreset('crm');
                setNewTitle('');
                setNewDesc('');
              }}
            >
              <Plus size={14} aria-hidden="true" />
              <span>{fr ? 'Nouvelle collection' : 'New collection'}</span>
            </button>
          )}
        </header>

        {creatingPreset && !observer && (
          <form className="col-panel col-create-form" onSubmit={(e) => void handleCreate(e)} data-testid="collection-create-form">
            <div className="col-panel__head">
              <h2 className="col-panel__title">{fr ? 'Créer une collection' : 'Create a collection'}</h2>
              <button type="button" className="icon-btn icon-btn--sm" onClick={() => setCreatingPreset(null)} aria-label="Close">
                <X size={15} />
              </button>
            </div>
            <div className="col-preset-pills">
              {(Object.keys(COLLECTION_PRESETS) as CollectionPreset[]).map((key) => {
                const tpl = COLLECTION_PRESETS[key];
                return (
                  <button
                    key={key}
                    type="button"
                    className={`col-pill-btn${creatingPreset === key ? ' is-active' : ''}`}
                    onClick={() => {
                      setCreatingPreset(key);
                      if (!newTitle.trim()) setNewTitle(fr ? tpl.titleFr : tpl.title);
                    }}
                  >
                    {fr ? tpl.titleFr : tpl.title}
                  </button>
                );
              })}
            </div>
            <div className="col-create-form__fields">
              <input
                type="text"
                required
                className="col-input"
                placeholder={fr ? 'Nom (ex. YC Co-Founders, Startups Paris/Zurich…)' : 'Title (e.g. YC Co-Founders, Startups Paris/Zurich…)'}
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                data-testid="collection-title-input"
              />
              <input
                type="text"
                className="col-input"
                placeholder={fr ? 'Description courte (optionnel)' : 'Short description (optional)'}
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
              />
              <button type="submit" className="btn btn--primary btn--sm" disabled={busy || !newTitle.trim()} data-testid="collection-submit-btn">
                {busy ? (fr ? 'Création…' : 'Creating…') : (fr ? 'Créer' : 'Create')}
              </button>
            </div>
          </form>
        )}

        {collections.length > 0 && (
          <section className="col-panel" aria-label={fr ? 'Tes collections' : 'Your collections'}>
            <div className="col-panel__head">
              <h2 className="col-panel__title">{fr ? 'Tes collections actives' : 'Active collections'}</h2>
              <span className="col-muted">{collections.length}</span>
            </div>
            <ul className="col-list">
              {collections.map((col) => (
                <li key={col.id} className="col-list__row">
                  <Link to={paths.collections(col.slug)} className="col-list__link">
                    <span className="col-list__main">
                      <span className="col-list__title">{col.title}</span>
                      {col.description && <span className="col-list__desc">{col.description}</span>}
                    </span>
                    <span className="col-list__meta">
                      <span>{fr ? `${col.recordCount} lignes` : `${col.recordCount} rows`}</span>
                      {col.doneCount > 0 && <span>· {col.doneCount} {fr ? 'fait' : 'done'}</span>}
                      <span>· {f.relativeTime(col.updatedAt, Date.now())}</span>
                    </span>
                  </Link>
                  {!observer && (
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm col-list__del"
                      aria-label={fr ? 'Supprimer' : 'Delete'}
                      onClick={() => void handleDelete(col)}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="col-presets">
          <h2 className="col-section-label">{fr ? 'Démarrer depuis un modèle (modifiable à volonté)' : 'Start from a flexible preset'}</h2>
          <div className="col-presets__grid">
            {(Object.keys(COLLECTION_PRESETS) as CollectionPreset[]).map((key) => {
              const tpl = COLLECTION_PRESETS[key];
              return (
                <button
                  key={key}
                  type="button"
                  className="col-preset-card"
                  disabled={observer}
                  onClick={() => {
                    setCreatingPreset(key);
                    setNewTitle(fr ? tpl.titleFr : tpl.title);
                    setNewDesc(fr ? tpl.descriptionFr : tpl.description);
                  }}
                >
                  <span className="col-preset-card__title">{fr ? tpl.titleFr : tpl.title}</span>
                  <span className="col-preset-card__desc">{fr ? tpl.descriptionFr : tpl.description}</span>
                  <span className="col-preset-card__cols">
                    {tpl.columns.filter((c) => c.visibleInTable).map((c) => c.name).join(' · ')}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}

/** Detail page: Compact expandable table + Kanban board + dynamic column editor + 1-click Agent dispatch. */
function CollectionDetailPage({ collectionId }: { collectionId: string }) {
  const { locale, f } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const { notify } = useUi();

  const res = useResource(`collection:${collectionId}`, (_, signal) => api.collection(collectionId, signal));
  const [collection, setCollection] = useState<Collection | null>(() => res.data?.collection ?? null);
  const [records, setRecords] = useState<CollectionRecord[]>(() => res.data?.records ?? []);

  useEffect(() => {
    if (res.data) {
      setCollection(res.data.collection);
      setRecords(res.data.records);
    }
  }, [res.data]);

  const [view, setView] = useState<CollectionViewKind>('table');
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [hideDone, setHideDone] = useState(false);
  const [sortBy, setSortBy] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [quickTitle, setQuickTitle] = useState('');
  const [addingRow, setAddingRow] = useState(false);

  // New column form state
  const [newColName, setNewColName] = useState('');
  const [newColType, setNewColType] = useState<CollectionColumnType>('text');
  const [newColOptions, setNewColOptions] = useState('');
  const [newColVisible, setNewColVisible] = useState(true);

  const visibleColumns = useMemo(
    () => (collection?.columns ?? []).filter((c) => c.visibleInTable),
    [collection],
  );

  const filteredRecords = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = records.filter((r) => {
      if (hideDone && r.done) return false;
      if (stageFilter !== 'all' && (r.stage ?? '') !== stageFilter) return false;
      if (q) {
        const hay = `${r.title} ${r.stage ?? ''} ${r.notes} ${JSON.stringify(r.fields)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (sortBy) {
      const { key, dir } = sortBy;
      const mult = dir === 'asc' ? 1 : -1;
      list = [...list].sort((a, b) => {
        const av = key === '__title' ? a.title : key === '__stage' ? a.stage ?? '' : a.fields[key] ?? '';
        const bv = key === '__title' ? b.title : key === '__stage' ? b.stage ?? '' : b.fields[key] ?? '';
        const an = Number(av), bn = Number(bv);
        if (av !== '' && bv !== '' && Number.isFinite(an) && Number.isFinite(bn)) return (an - bn) * mult;
        return String(av).localeCompare(String(bv)) * mult;
      });
    }
    return list;
  }, [records, hideDone, stageFilter, search, sortBy]);

  if (!collection) {
    return (
      <div className="view view--scroll col-page">
        <div className="col-page__inner">
          <p className="col-muted">{res.error ? (fr ? 'Collection introuvable.' : 'Collection not found.') : (fr ? 'Chargement…' : 'Loading…')}</p>
          <Link to={paths.collections()} className="col-back-link">
            <ArrowLeft size={14} /> {fr ? 'Toutes les collections' : 'All collections'}
          </Link>
        </div>
      </div>
    );
  }

  const doneCount = records.filter((r) => r.done).length;
  const col = collection;

  function toggleExpand(recId: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(recId)) next.delete(recId);
      else next.add(recId);
      return next;
    });
  }

  function toggleSelect(recId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(recId)) next.delete(recId);
      else next.add(recId);
      return next;
    });
  }

  function toggleSort(key: string) {
    setSortBy((prev) =>
      prev?.key === key
        ? prev.dir === 'asc'
          ? { key, dir: 'desc' }
          : null
        : { key, dir: 'asc' },
    );
  }

  async function addQuickRow(e: FormEvent) {
    e.preventDefault();
    const title = quickTitle.trim();
    if (!title || addingRow || observer) return;
    setAddingRow(true);
    try {
      const { record } = await api.upsertCollectionRecords(col.id, [
        { title, stage: stageFilter !== 'all' ? stageFilter : col.stageOptions[0] ?? null },
      ]);
      setRecords((prev) => [...prev, record]);
      setQuickTitle('');
    } catch {
      notify({ tone: 'danger', title: fr ? 'Ajout impossible' : 'Could not add row' });
    } finally {
      setAddingRow(false);
    }
  }

  async function patchRecord(
    recordId: string,
    patch: Parameters<typeof api.updateCollectionRecord>[2],
  ) {
    if (observer) return;
    // Optimistic update for snappy 1-click checkbox & stage feel
    setRecords((prev) =>
      prev.map((r) =>
        r.id === recordId
          ? {
              ...r,
              ...(patch.title !== undefined ? { title: patch.title } : {}),
              ...(patch.done !== undefined ? { done: patch.done } : {}),
              ...(patch.stage !== undefined ? { stage: patch.stage } : {}),
              ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
              ...(patch.fields ? { fields: { ...r.fields, ...patch.fields } } : {}),
            }
          : r,
      ),
    );
    try {
      const { record } = await api.updateCollectionRecord(col.id, recordId, patch);
      setRecords((prev) => prev.map((r) => (r.id === recordId ? record : r)));
    } catch {
      res.reload();
      notify({ tone: 'danger', title: fr ? 'Sauvegarde échouée' : 'Save failed' });
    }
  }

  async function removeRecord(recordId: string) {
    if (observer) return;
    setRecords((prev) => prev.filter((r) => r.id !== recordId));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(recordId);
      return next;
    });
    try {
      await api.deleteCollectionRecord(col.id, recordId);
    } catch {
      res.reload();
    }
  }

  async function handleAddColumn(e: FormEvent) {
    e.preventDefault();
    if (!newColName.trim() || observer) return;
    const opts = newColOptions
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const { collection: next } = await api.addCollectionColumn(col.id, {
        name: newColName.trim(),
        type: newColType,
        visibleInTable: newColVisible,
        ...(opts.length ? { options: opts } : {}),
      });
      setCollection(next);
      setNewColName('');
      setNewColOptions('');
      notify({ tone: 'success', title: fr ? 'Colonne ajoutée' : 'Column added' });
    } catch {
      notify({ tone: 'danger', title: fr ? 'Erreur colonne' : 'Could not add column' });
    }
  }

  async function toggleColVisible(column: CollectionColumn) {
    if (observer) return;
    try {
      const { collection: next } = await api.updateCollectionColumn(col.id, column.id, {
        visibleInTable: !column.visibleInTable,
      });
      setCollection(next);
    } catch {
      // ignore
    }
  }

  async function deleteCol(colId: string) {
    if (observer) return;
    try {
      const { collection: next } = await api.removeCollectionColumn(col.id, colId);
      setCollection(next);
    } catch {
      // ignore
    }
  }

  async function promoteDynamicKey(key: string) {
    if (observer) return;
    try {
      const { collection: next } = await api.addCollectionColumn(col.id, {
        name: key,
        type: 'text',
        visibleInTable: true,
      });
      setCollection(next);
      notify({ tone: 'success', title: fr ? `Colonne « ${key} » ajoutée` : `Column "${key}" promoted` });
    } catch {
      // ignore
    }
  }

  function sendRowToAgent(record: CollectionRecord, promptTemplate?: string) {
    const prompt = promptTemplate
      ? renderCollectionPrompt(promptTemplate, record)
      : `Aide-moi sur la ligne "${record.title}" dans la collection "${col.title}" (id: ${col.slug}, recordId: ${record.id}). Tu peux mettre à jour cette ligne directement via board_collection.`;
    talkToAgentWithContext({
      id: `colrec:${record.id}`,
      kind: 'page',
      label: `${col.title} · ${record.title}`,
      title: record.title,
      summary: prompt,
      content: `${prompt}\n\n---\n${recordToChatSummary(col, record)}`,
      path: `/collections/${col.slug}`,
    });
  }

  function sendSelectionToAgent() {
    const picked = filteredRecords.filter((r) => selectedIds.has(r.id));
    const list = picked.length > 0 ? picked : filteredRecords.slice(0, 15);
    const body = list.map((r) => `• ${r.title} [${r.stage ?? '—'}${r.done ? ', fait' : ''}]`).join('\n');
    talkToAgentWithContext({
      id: `col:${col.id}`,
      kind: 'page',
      label: `${col.title} (${list.length})`,
      title: col.title,
      summary: `Collection "${col.title}" (slug: ${col.slug}) — ${list.length} lignes`,
      content: `Collection "${col.title}" (slug: ${col.slug}, outil MCP: board_collection).\nLignes sélectionnées (${list.length}) :\n${body}`,
      path: `/collections/${col.slug}`,
    });
  }

  function exportCsv() {
    const cols = col.columns;
    const headers = ['Title', 'Done', 'Stage', ...cols.map((c) => c.name), 'Notes'];
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const rows = filteredRecords.map((r) => [
      r.title,
      r.done ? 'true' : 'false',
      r.stage ?? '',
      ...cols.map((c) => formatCellValue(c, r.fields[c.id])),
      r.notes,
    ]);
    const csv = [headers.map(esc).join(','), ...rows.map((row) => row.map(esc).join(','))].join('\n');
    downloadFile(`${col.slug}.csv`, csv, 'text/csv;charset=utf-8');
  }

  const primaryAction = col.actions.find((a) => a.kind === 'agent_prompt') ?? null;

  return (
    <div className="view view--scroll col-page" data-testid="collection-detail">
      <div className="col-page__inner">
        <div className="col-crumb">
          <Link to={paths.collections()} className="col-back-link">
            <ArrowLeft size={14} aria-hidden="true" />
            <span>{fr ? 'CRM & Collections' : 'CRM & Collections'}</span>
          </Link>
          <span className="col-muted">·</span>
          <span className="col-mono">board_collection ({col.slug})</span>
        </div>

        <header className="col-head">
          <div className="col-head__left">
            <div className="col-head__title-row">
              <h1 className="col-head__title">{col.title}</h1>
              <span className="col-stat-pill">
                {records.length} {fr ? 'lignes' : 'rows'} · {doneCount} {fr ? 'fait' : 'done'}
              </span>
            </div>
            {col.description && <p className="col-head__sub">{col.description}</p>}
          </div>

          <div className="col-head__acts">
            <div className="col-view-toggle" role="tablist">
              <button type="button" className={view === 'table' ? 'is-active' : ''} onClick={() => setView('table')}>
                <Table2 size={14} /> {fr ? 'Table' : 'Table'}
              </button>
              <button type="button" className={view === 'board' ? 'is-active' : ''} onClick={() => setView('board')}>
                <Kanban size={14} /> {fr ? 'Pipeline' : 'Board'}
              </button>
            </div>
            {!observer && (
              <button
                type="button"
                className={`col-btn${schemaOpen ? ' is-active' : ''}`}
                data-testid="collection-columns-btn"
                onClick={() => setSchemaOpen((v) => !v)}
              >
                <Columns3 size={14} />
                <span>{fr ? 'Colonnes' : 'Columns'}</span>
              </button>
            )}
            <button type="button" className="col-btn" onClick={sendSelectionToAgent} data-testid="collection-ask-agent-btn">
              <MessageSquareQuote size={14} />
              <span>{selectedIds.size > 0 ? (fr ? `Agent (${selectedIds.size})` : `Agent (${selectedIds.size})`) : (fr ? 'Agent' : 'Ask Agent')}</span>
            </button>
            <button type="button" className="col-btn" onClick={exportCsv} title="Export CSV">
              <Download size={14} />
              <span>CSV</span>
            </button>
          </div>
        </header>

        {/* Dynamic Schema / Columns Panel */}
        {schemaOpen && !observer && (
          <section className="col-panel col-schema" data-testid="collection-schema-panel">
            <div className="col-panel__head">
              <h2 className="col-panel__title">{fr ? 'Colonnes & champs de l’objet' : 'Object schema & columns'}</h2>
              <button type="button" className="icon-btn icon-btn--sm" onClick={() => setSchemaOpen(false)} aria-label="Close">
                <X size={15} />
              </button>
            </div>

            <div className="col-schema__list">
              {col.columns.map((c) => (
                <div key={c.id} className="col-schema__item">
                  <label className="col-schema__check">
                    <input type="checkbox" checked={c.visibleInTable} onChange={() => void toggleColVisible(c)} />
                    <span className="col-schema__name">{c.name}</span>
                  </label>
                  <span className="col-schema__type">{c.type}</span>
                  <span className="col-schema__vis">{c.visibleInTable ? (fr ? 'Table' : 'Table') : (fr ? 'Déplié' : 'Expanded')}</span>
                  <button type="button" className="icon-btn icon-btn--sm" onClick={() => void deleteCol(c.id)} aria-label="Delete column">
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>

            <form className="col-schema__add" onSubmit={(e) => void handleAddColumn(e)}>
              <input
                type="text"
                className="col-input"
                placeholder={fr ? 'Nouvelle colonne (ex. Salaire, Intro, Score…)' : 'New column name…'}
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                data-testid="collection-new-col-name"
              />
              <select
                className="col-select"
                value={newColType}
                onChange={(e) => setNewColType(e.target.value as CollectionColumnType)}
              >
                {COLUMN_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
              {(newColType === 'select' || newColType === 'multiselect') && (
                <input
                  type="text"
                  className="col-input"
                  placeholder={fr ? 'Options séparées par virgule' : 'Comma-separated options'}
                  value={newColOptions}
                  onChange={(e) => setNewColOptions(e.target.value)}
                />
              )}
              <label className="col-schema__vis-toggle">
                <input type="checkbox" checked={newColVisible} onChange={(e) => setNewColVisible(e.target.checked)} />
                <span>{fr ? 'Visible en table' : 'In table'}</span>
              </label>
              <button type="submit" className="btn btn--primary btn--sm" disabled={!newColName.trim()} data-testid="collection-add-col-submit">
                <Plus size={14} /> {fr ? 'Ajouter' : 'Add'}
              </button>
            </form>
          </section>
        )}

        {/* Toolbar: Search + Stage Filters + Hide Done + Expand/Collapse */}
        <div className="col-toolbar">
          <div className="col-search">
            <Search size={14} aria-hidden="true" />
            <input
              type="text"
              placeholder={fr ? 'Rechercher nom, boîte, ville, notes…' : 'Search name, company, notes…'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="col-filters">
            <button
              type="button"
              className={`col-pill-btn${stageFilter === 'all' ? ' is-active' : ''}`}
              onClick={() => setStageFilter('all')}
            >
              {fr ? `Tout (${records.length})` : `All (${records.length})`}
            </button>
            {col.stageOptions.map((st) => {
              const count = records.filter((r) => (r.stage ?? '') === st).length;
              return (
                <button
                  key={st}
                  type="button"
                  className={`col-pill-btn${stageFilter === st ? ' is-active' : ''}`}
                  onClick={() => setStageFilter(st)}
                >
                  {st} {count > 0 ? `(${count})` : ''}
                </button>
              );
            })}
          </div>
          <div className="col-toolbar__right">
            <label className="col-toggle-inline">
              <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} />
              <span>{fr ? 'Masquer faits' : 'Hide done'}</span>
            </label>
            <button
              type="button"
              className="col-link-btn"
              onClick={() =>
                setExpandedIds((prev) =>
                  prev.size > 0 ? new Set() : new Set(filteredRecords.map((r) => r.id)),
                )
              }
            >
              {expandedIds.size > 0 ? (fr ? 'Tout replier' : 'Collapse all') : (fr ? 'Tout déplier' : 'Expand all')}
            </button>
          </div>
        </div>

        {/* Inline Quick-Add Row */}
        {!observer && (
          <form className="col-quickadd" onSubmit={(e) => void addQuickRow(e)}>
            <Plus size={15} aria-hidden="true" />
            <input
              type="text"
              placeholder={fr ? 'Ajouter une ligne (Entrée pour créer)…' : 'Add a row (press Enter)…'}
              value={quickTitle}
              onChange={(e) => setQuickTitle(e.target.value)}
              data-testid="collection-quickadd-input"
            />
            {quickTitle.trim() && (
              <button type="submit" className="btn btn--primary btn--sm" disabled={addingRow}>
                {fr ? 'Ajouter' : 'Add'}
              </button>
            )}
          </form>
        )}

        {/* COMPACT EXPANDABLE TABLE VIEW */}
        {view === 'table' && (
          <div className="col-table-wrap" data-testid="collection-table">
            <table className="col-table">
              <thead>
                <tr>
                  <th className="col-th--narrow" />
                  <th className="col-th--narrow" />
                  <th>
                    <button type="button" className="col-sort-btn" onClick={() => toggleSort('__title')}>
                      {fr ? 'Nom' : 'Name'}
                      {sortBy?.key === '__title' ? (sortBy.dir === 'asc' ? ' ↑' : ' ↓') : ''}
                    </button>
                  </th>
                  <th>
                    <button type="button" className="col-sort-btn" onClick={() => toggleSort('__stage')}>
                      {fr ? 'Statut' : 'Stage'}
                      {sortBy?.key === '__stage' ? (sortBy.dir === 'asc' ? ' ↑' : ' ↓') : ''}
                    </button>
                  </th>
                  {visibleColumns.map((c) => (
                    <th key={c.id}>
                      <button type="button" className="col-sort-btn" onClick={() => toggleSort(c.id)}>
                        {c.name}
                        {sortBy?.key === c.id ? (sortBy.dir === 'asc' ? ' ↑' : ' ↓') : ''}
                      </button>
                    </th>
                  ))}
                  <th className="col-th--actions">{fr ? 'Actions' : 'Actions'}</th>
                </tr>
              </thead>
              <tbody>
                {filteredRecords.length === 0 ? (
                  <tr>
                    <td colSpan={visibleColumns.length + 5} className="col-empty">
                      {fr
                        ? 'Aucune ligne pour l’instant. Ajoute une ligne ci-dessus ou demande à un agent de remplir via board_collection.'
                        : 'No rows yet. Add one above or ask an agent to populate this collection via board_collection.'}
                    </td>
                  </tr>
                ) : (
                  filteredRecords.map((rec) => {
                    const isExpanded = expandedIds.has(rec.id);
                    const isSelected = selectedIds.has(rec.id);
                    return (
                      <Fragment key={rec.id}>
                        <tr className={`col-tr${rec.done ? ' is-done' : ''}${isExpanded ? ' is-expanded' : ''}${isSelected ? ' is-selected' : ''}`}>
                          <td className="col-td--narrow">
                            <button
                              type="button"
                              className="col-expand-btn"
                              aria-expanded={isExpanded}
                              aria-label={isExpanded ? 'Collapse row' : 'Expand row'}
                              onClick={() => toggleExpand(rec.id)}
                            >
                              {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                            </button>
                          </td>
                          <td className="col-td--narrow">
                            <button
                              type="button"
                              role="checkbox"
                              aria-checked={rec.done}
                              className={`col-check-circle${rec.done ? ' is-checked' : ''}`}
                              disabled={observer}
                              onClick={() => void patchRecord(rec.id, { done: !rec.done })}
                              title={fr ? 'Cliquer pour barrer / marquer fait' : 'Click to mark done'}
                            >
                              {rec.done && <Check size={11} strokeWidth={2.75} />}
                            </button>
                          </td>
                          <td className="col-td--title">
                            <button
                              type="button"
                              className="col-row-title-btn"
                              onClick={() => toggleExpand(rec.id)}
                            >
                              {rec.title}
                            </button>
                          </td>
                          <td>
                            <select
                              className="col-stage-select"
                              disabled={observer}
                              value={rec.stage ?? ''}
                              onChange={(e) => void patchRecord(rec.id, { stage: e.target.value || null })}
                            >
                              <option value="">—</option>
                              {col.stageOptions.map((opt) => (
                                <option key={opt} value={opt}>{opt}</option>
                              ))}
                              {rec.stage && !col.stageOptions.includes(rec.stage) && (
                                <option value={rec.stage}>{rec.stage}</option>
                              )}
                            </select>
                          </td>
                          {visibleColumns.map((c) => (
                            <td key={c.id} className="col-td--cell">
                              <InlineTableCell
                                col={c}
                                value={rec.fields[c.id]}
                                disabled={observer}
                                onSave={(val) => void patchRecord(rec.id, { fields: { [c.id]: val } })}
                              />
                            </td>
                          ))}
                          <td className="col-td--actions">
                            <div className="col-row-acts">
                              <button
                                type="button"
                                className="col-act-btn"
                                title={primaryAction?.label ?? (fr ? 'Message via agent' : 'Message via agent')}
                                onClick={() => sendRowToAgent(rec, primaryAction?.promptTemplate)}
                              >
                                <Send size={12} />
                                <span>{primaryAction?.label ?? 'Message'}</span>
                              </button>
                              <input
                                type="checkbox"
                                className="col-row-select"
                                checked={isSelected}
                                onChange={() => toggleSelect(rec.id)}
                                title={fr ? 'Sélectionner pour action groupée' : 'Select for bulk agent action'}
                              />
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="col-tr-detail">
                            <td colSpan={visibleColumns.length + 5}>
                              <ExpandedRecordDetail
                                collection={col}
                                record={rec}
                                observer={observer}
                                fr={fr}
                                formatTime={(iso) => f.relativeTime(iso, Date.now())}
                                onPatch={(patch) => void patchRecord(rec.id, patch)}
                                onDelete={() => void removeRecord(rec.id)}
                                onSendAction={(tpl) => sendRowToAgent(rec, tpl)}
                                onPromoteField={(k) => void promoteDynamicKey(k)}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* KANBAN BOARD VIEW */}
        {view === 'board' && (
          <div className="col-board" data-testid="collection-board">
            {col.stageOptions.map((st) => {
              const laneRecords = filteredRecords.filter((r) => (r.stage ?? '') === st);
              return (
                <section key={st} className="col-board__lane">
                  <div className="col-board__lane-head">
                    <h3>{st}</h3>
                    <span className="col-muted">{laneRecords.length}</span>
                  </div>
                  <div className="col-board__cards">
                    {laneRecords.map((rec) => (
                      <article key={rec.id} className={`col-board__card${rec.done ? ' is-done' : ''}`}>
                        <div className="col-board__card-top">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={rec.done}
                            className={`col-check-circle${rec.done ? ' is-checked' : ''}`}
                            disabled={observer}
                            onClick={() => void patchRecord(rec.id, { done: !rec.done })}
                          >
                            {rec.done && <Check size={11} strokeWidth={2.75} />}
                          </button>
                          <button
                            type="button"
                            className="col-row-title-btn"
                            onClick={() => {
                              setView('table');
                              setExpandedIds(new Set([rec.id]));
                            }}
                          >
                            {rec.title}
                          </button>
                        </div>
                        <div className="col-board__card-meta">
                          {visibleColumns.slice(0, 3).map((c) => {
                            const txt = formatCellValue(c, rec.fields[c.id]);
                            return txt ? <span key={c.id}>{txt}</span> : null;
                          })}
                        </div>
                        <div className="col-board__card-foot">
                          <select
                            className="col-stage-select"
                            disabled={observer}
                            value={rec.stage ?? ''}
                            onChange={(e) => void patchRecord(rec.id, { stage: e.target.value || null })}
                          >
                            {col.stageOptions.map((opt) => (
                              <option key={opt} value={opt}>{opt}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="col-act-btn"
                            onClick={() => sendRowToAgent(rec, primaryAction?.promptTemplate)}
                          >
                            <Send size={12} />
                            <span>{primaryAction?.label ?? 'Message'}</span>
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function InlineTableCell({
  col,
  value,
  disabled,
  onSave,
}: {
  col: CollectionColumn;
  value: unknown;
  disabled: boolean;
  onSave: (val: unknown) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  if (col.type === 'checkbox') {
    return (
      <input
        type="checkbox"
        checked={Boolean(value)}
        disabled={disabled}
        onChange={(e) => onSave(e.target.checked)}
      />
    );
  }

  if (col.type === 'select' && col.options?.length) {
    return (
      <select
        className="col-cell-select"
        disabled={disabled}
        value={typeof value === 'string' ? value : ''}
        onChange={(e) => onSave(e.target.value || null)}
      >
        <option value="">—</option>
        {col.options.map((opt) => (
          <option key={opt} value={opt}>{opt}</option>
        ))}
        {typeof value === 'string' && value && !col.options.includes(value) && (
          <option value={value}>{value}</option>
        )}
      </select>
    );
  }

  if (col.type === 'url' && typeof value === 'string' && value.trim() && !editing) {
    const href = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    return (
      <span className="col-url-cell">
        <a href={href} target="_blank" rel="noopener noreferrer" className="col-url-link">
          <span>{shortDomain(href)}</span>
          <ExternalLink size={12} aria-hidden="true" />
        </a>
      </span>
    );
  }

  if (editing && !disabled) {
    return (
      <input
        type={col.type === 'number' || col.type === 'currency' ? 'number' : col.type === 'date' ? 'date' : 'text'}
        autoFocus
        className="col-cell-input"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          const next = col.type === 'number' || col.type === 'currency' ? (draft.trim() ? Number(draft) : null) : draft.trim() || null;
          if (next !== value) onSave(next);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') setEditing(false);
        }}
      />
    );
  }

  const display = formatCellValue(col, value);
  return (
    <button
      type="button"
      className={`col-cell-btn${display ? '' : ' is-empty'}`}
      disabled={disabled}
      onClick={() => {
        setDraft(value === null || value === undefined ? '' : String(value));
        setEditing(true);
      }}
    >
      {display || '—'}
    </button>
  );
}

function ExpandedRecordDetail({
  collection,
  record,
  observer,
  fr,
  formatTime,
  onPatch,
  onDelete,
  onSendAction,
  onPromoteField,
}: {
  collection: Collection;
  record: CollectionRecord;
  observer: boolean;
  fr: boolean;
  formatTime: (iso: string) => string;
  onPatch: (patch: Parameters<typeof api.updateCollectionRecord>[2]) => void;
  onDelete: () => void;
  onSendAction: (promptTemplate?: string) => void;
  onPromoteField: (key: string) => void;
}) {
  const [notesDraft, setNotesDraft] = useState(record.notes);
  const [logText, setLogText] = useState('');
  const [logKind, setLogKind] = useState<'note' | 'message'>('note');

  useEffect(() => {
    setNotesDraft(record.notes);
  }, [record.notes]);

  const knownCols = new Set(collection.columns.map((c) => c.id));
  const extraEntries = Object.entries(record.fields).filter(
    ([k, v]) => !knownCols.has(k) && v !== null && v !== undefined && v !== '',
  );

  function submitActivity(e: FormEvent) {
    e.preventDefault();
    if (!logText.trim() || observer) return;
    onPatch({ activity: { actor: 'user', kind: logKind, text: logText.trim() } });
    setLogText('');
  }

  return (
    <div className="col-detail" data-testid="collection-row-detail">
      <div className="col-detail__grid">
        {/* Left: All Structured Fields + Extra Dynamic Agent Properties */}
        <div className="col-detail__fields">
          {collection.columns.map((c) => (
            <div key={c.id} className="col-detail__field">
              <label className="col-detail__label">{c.name}</label>
              {c.type === 'longtext' ? (
                <textarea
                  rows={3}
                  disabled={observer}
                  className="col-textarea"
                  defaultValue={typeof record.fields[c.id] === 'string' ? (record.fields[c.id] as string) : ''}
                  placeholder="—"
                  onBlur={(e) => {
                    const next = e.target.value.trim() || null;
                    if (next !== (record.fields[c.id] ?? null)) onPatch({ fields: { [c.id]: next } });
                  }}
                />
              ) : c.type === 'url' ? (
                <div className="col-detail__url-row">
                  <input
                    type="text"
                    disabled={observer}
                    className="col-input"
                    defaultValue={typeof record.fields[c.id] === 'string' ? (record.fields[c.id] as string) : ''}
                    placeholder="https://…"
                    onBlur={(e) => {
                      const next = e.target.value.trim() || null;
                      if (next !== (record.fields[c.id] ?? null)) onPatch({ fields: { [c.id]: next } });
                    }}
                  />
                  {typeof record.fields[c.id] === 'string' && Boolean(record.fields[c.id]) && (
                    <a
                      href={String(record.fields[c.id])}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="col-btn"
                    >
                      <ArrowUpRight size={13} />
                    </a>
                  )}
                </div>
              ) : (
                <input
                  type={c.type === 'number' || c.type === 'currency' ? 'number' : c.type === 'date' ? 'date' : 'text'}
                  disabled={observer}
                  className="col-input"
                  defaultValue={record.fields[c.id] === null || record.fields[c.id] === undefined ? '' : String(record.fields[c.id])}
                  placeholder="—"
                  onBlur={(e) => {
                    const raw = e.target.value.trim();
                    const next = c.type === 'number' || c.type === 'currency' ? (raw ? Number(raw) : null) : raw || null;
                    if (next !== (record.fields[c.id] ?? null)) onPatch({ fields: { [c.id]: next } });
                  }}
                />
              )}
            </div>
          ))}

          {extraEntries.length > 0 && (
            <div className="col-detail__extras">
              <div className="col-detail__label">{fr ? 'Champs dynamiques (ajoutés par agent)' : 'Extra agent fields'}</div>
              {extraEntries.map(([k, v]) => (
                <div key={k} className="col-extra-row">
                  <span className="col-mono">{k}</span>
                  <span className="col-extra-val">{String(v)}</span>
                  {!observer && (
                    <button type="button" className="col-link-btn" onClick={() => onPromoteField(k)}>
                      + {fr ? 'Colonne' : 'Column'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right: Notes + Outreach / Activity Timeline + Custom Agent Actions */}
        <div className="col-detail__side">
          <div className="col-detail__field">
            <label className="col-detail__label">{fr ? 'Notes' : 'Notes'}</label>
            <textarea
              rows={4}
              disabled={observer}
              className="col-textarea"
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
              onBlur={() => {
                if (notesDraft !== record.notes) onPatch({ notes: notesDraft });
              }}
              placeholder={fr ? 'Notes libres, angle d’approche, points de vigilance…' : 'Freeform notes, angle, follow-up…'}
            />
          </div>

          <div className="col-detail__actions">
            {collection.actions.map((act) => (
              <button
                key={act.id}
                type="button"
                className="col-btn"
                onClick={() => {
                  if (act.kind === 'agent_prompt') onSendAction(act.promptTemplate);
                  else if (act.kind === 'mark_done') onPatch({ done: true });
                  else if (act.kind === 'set_stage' && act.stageValue) onPatch({ stage: act.stageValue });
                }}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>{act.label}</span>
              </button>
            ))}
            {!observer && (
              <button type="button" className="col-btn col-btn--danger" onClick={onDelete}>
                <Trash2 size={13} />
                <span>{fr ? 'Supprimer' : 'Delete'}</span>
              </button>
            )}
          </div>

          <div className="col-activity">
            <div className="col-detail__label">{fr ? 'Journal & messages' : 'Activity & outreach'}</div>
            {!observer && (
              <form className="col-activity__form" onSubmit={submitActivity}>
                <select
                  className="col-select col-select--sm"
                  value={logKind}
                  onChange={(e) => setLogKind(e.target.value as 'note' | 'message')}
                >
                  <option value="note">{fr ? 'Note' : 'Note'}</option>
                  <option value="message">{fr ? 'Message envoyé' : 'Message sent'}</option>
                </select>
                <input
                  type="text"
                  className="col-input"
                  placeholder={fr ? 'Consigner un message envoyé ou une note…' : 'Log a sent message or note…'}
                  value={logText}
                  onChange={(e) => setLogText(e.target.value)}
                />
                <button type="submit" className="col-btn" disabled={!logText.trim()}>
                  {fr ? 'Ajouter' : 'Log'}
                </button>
              </form>
            )}
            {record.activities.length > 0 && (
              <ul className="col-activity__list">
                {record.activities.slice(0, 8).map((act) => (
                  <li key={act.id} className="col-activity__item">
                    <span className="col-activity__meta">
                      {act.actor === 'agent' ? 'Agent' : fr ? 'Toi' : 'You'} · {act.kind} · {formatTime(act.at)}
                    </span>
                    <span className="col-activity__text">{act.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
