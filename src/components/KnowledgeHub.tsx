import { useCallback, useEffect, useState } from 'react';
import type {
  AdaptiveConceptBrief,
  ErrorBookEntry,
  FsrsConceptCard,
  FsrsRating,
  KnowledgeHealthReport,
  KnowledgeIngestKind,
  KnowledgeIngestResult,
  KnowledgePersistMode,
  RecallResponse,
} from '../../shared/knowledge-os';
import { api } from '../api';
import { isObserver } from '../lib/uiTelemetry';
import '../styles/knowledge-hub.css';

type HubTab = 'recall' | 'ingest' | 'fsrs' | 'health';

const RATING_LABELS: { rating: FsrsRating; label: string }[] = [
  { rating: 1, label: 'À revoir' },
  { rating: 2, label: 'Difficile' },
  { rating: 3, label: 'Bien' },
  { rating: 4, label: 'Facile' },
];

export function KnowledgeHub() {
  const observer = isObserver();
  const [tab, setTab] = useState<HubTab>('recall');
  const [health, setHealth] = useState<KnowledgeHealthReport | null>(null);
  const [fsrsCards, setFsrsCards] = useState<FsrsConceptCard[]>([]);
  const [errors, setErrors] = useState<ErrorBookEntry[]>([]);
  const [busyHealth, setBusyHealth] = useState(false);

  // Recall state
  const [query, setQuery] = useState('');
  const [seenOnly, setSeenOnly] = useState(false);
  const [recallLoading, setRecallLoading] = useState(false);
  const [recallError, setRecallError] = useState<string | null>(null);
  const [recallData, setRecallData] = useState<(RecallResponse & { adaptiveBriefs?: AdaptiveConceptBrief[] }) | null>(null);

  // Ingest state
  const [ingestKind, setIngestKind] = useState<KnowledgeIngestKind>('url');
  const [ingestTitle, setIngestTitle] = useState('');
  const [ingestUrl, setIngestUrl] = useState('');
  const [ingestPath, setIngestPath] = useState('');
  const [ingestContent, setIngestContent] = useState('');
  const [ingestPersist, setIngestPersist] = useState<KnowledgePersistMode>('index-only');
  const [ingestSeen, setIngestSeen] = useState(false);
  const [ingestBusy, setIngestBusy] = useState(false);
  const [ingestErr, setIngestErr] = useState<string | null>(null);
  const [ingestReceipt, setIngestReceipt] = useState<KnowledgeIngestResult | null>(null);

  const loadHealthAndLearning = useCallback(async (reindex = false) => {
    setBusyHealth(true);
    try {
      const [h, f, e] = await Promise.all([
        api.knowledgeHealth(reindex),
        api.learningFsrs(),
        api.learningErrorBook('open'),
      ]);
      setHealth(h);
      setFsrsCards(f.dueQueue.length ? f.dueQueue : f.cards.slice(0, 12));
      setErrors(e.entries);
    } catch {
      // Non-blocking secondary workbench.
    } finally {
      setBusyHealth(false);
    }
  }, []);

  useEffect(() => {
    void loadHealthAndLearning(false);
  }, [loadHealthAndLearning]);

  const runRecall = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = query.trim();
    if (!q) return;
    setRecallLoading(true);
    setRecallError(null);
    try {
      const res = await api.knowledgeRecall({ q, limit: 10, includeProfile: true });
      setRecallData(res);
    } catch (err) {
      setRecallError(err instanceof Error ? err.message : 'Erreur de rappel');
    } finally {
      setRecallLoading(false);
    }
  };

  const runIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (observer) return;
    setIngestBusy(true);
    setIngestErr(null);
    setIngestReceipt(null);
    try {
      const res = await api.knowledgeIngest({
        kind: ingestKind,
        title: ingestTitle.trim() || undefined,
        url: ingestKind === 'url' ? ingestUrl.trim() : undefined,
        filePath: ingestKind === 'file' ? ingestPath.trim() : undefined,
        content: ingestContent.trim() || undefined,
        persistTo: ingestPersist,
        sourceAgent: 'board-ui',
        seenByOwner: ingestSeen,
      });
      setIngestReceipt(res);
      setIngestTitle('');
      setIngestUrl('');
      setIngestPath('');
      setIngestContent('');
      void loadHealthAndLearning(false);
    } catch (err) {
      setIngestErr(err instanceof Error ? err.message : 'Échec de l’ingestion');
    } finally {
      setIngestBusy(false);
    }
  };

  const markHitSeen = async (id: string, seen: boolean) => {
    if (observer) return;
    try {
      await api.knowledgeSetSeen(id, seen);
      setRecallData(prev =>
        prev
          ? {
              ...prev,
              hits: prev.hits.map(h =>
                h.id === id
                  ? { ...h, seenByOwner: seen }
                  : h.linkedReading
                    ? { ...h, linkedReading: h.linkedReading.map(lr => (lr.id === id ? { ...lr, seenByOwner: seen } : lr)) }
                    : h,
              ),
            }
          : prev,
      );
    } catch {
      // ignore
    }
  };

  const gradeFsrs = async (conceptId: string, rating: FsrsRating) => {
    if (observer) return;
    try {
      const { card } = await api.learningFsrsReview({ conceptId, rating, source: 'manual' });
      setFsrsCards(prev => prev.map(c => (c.conceptId === conceptId ? card : c)));
      void loadHealthAndLearning(false);
    } catch {
      // ignore transient error
    }
  };

  const updateErrorStatus = async (id: string, status: 'improving' | 'resolved') => {
    if (observer) return;
    try {
      await api.learningErrorBookUpdate(id, { status });
      void loadHealthAndLearning(false);
    } catch {
      // ignore
    }
  };

  const visibleHits = (recallData?.hits ?? []).filter(h => !seenOnly || h.seenByOwner);

  return (
    <section className="khub" aria-labelledby="khub-heading">
      <div className="khub__head">
        <div>
          <h2 className="khub__title" id="khub-heading">LLM Wiki, Connaissances &amp; Rétention FSRS-5</h2>
          <p className="khub__sub">
            Rappel hybride (BM25 + HippoRAG-2 PPR), ingestion instantanée, carnet d&apos;erreurs et santé du wiki — partagé en MCP avec tous tes agents.
          </p>
        </div>
        {health && (
          <div className="khub__pills" aria-label="Indicateurs de la base">
            <span className="khub__pill">{health.index.indexedItems} éléments</span>
            <span className="khub__pill">{health.index.indexedPassages} passages</span>
            <span className="khub__pill">Wiki {health.wiki.coveragePercent}%</span>
            <span className={`khub__pill${health.learning.dueNow > 0 ? ' khub__pill--warn' : ''}`}>
              {health.learning.dueNow} FSRS dus
            </span>
            <span className={`khub__pill${health.learning.activeErrors > 0 ? ' khub__pill--warn' : ''}`}>
              {health.learning.activeErrors} erreurs actives
            </span>
          </div>
        )}
      </div>

      <div className="khub__tabs" role="tablist" aria-label="Outils de connaissance">
        <button type="button" role="tab" aria-selected={tab === 'recall'} className={`khub__tab${tab === 'recall' ? ' is-active' : ''}`} onClick={() => setTab('recall')}>
          Rappel hybride
        </button>
        {!observer && (
          <button type="button" role="tab" aria-selected={tab === 'ingest'} className={`khub__tab${tab === 'ingest' ? ' is-active' : ''}`} onClick={() => setTab('ingest')}>
            Ingérer
          </button>
        )}
        <button type="button" role="tab" aria-selected={tab === 'fsrs'} className={`khub__tab${tab === 'fsrs' ? ' is-active' : ''}`} onClick={() => setTab('fsrs')}>
          FSRS-5 &amp; Carnet d&apos;erreurs
        </button>
        <button type="button" role="tab" aria-selected={tab === 'health'} className={`khub__tab${tab === 'health' ? ' is-active' : ''}`} onClick={() => setTab('health')}>
          Santé Wiki
        </button>
      </div>

      {tab === 'recall' && (
        <div>
          <form className="khub__search" onSubmit={runRecall}>
            <input
              type="search"
              className="khub__input"
              placeholder="Chercher dans wiki, sources, claims, notes, ~/memory, objectifs (ex: kv cache, transformer, RLHF)…"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
            <label className="khub__check">
              <input type="checkbox" checked={seenOnly} onChange={e => setSeenOnly(e.target.checked)} />
              Déjà vu par toi
            </label>
            <button type="submit" className="khub__btn" disabled={recallLoading || !query.trim()}>
              {recallLoading ? 'Recherche…' : 'Rappeler'}
            </button>
          </form>

          {recallError && <div className="khub__alert">{recallError}</div>}

          {recallData?.alerts.length ? (
            <div className="khub__alert">
              <strong>Alertes bi-temporelles :</strong>{' '}
              {recallData.alerts.map(a => `${a.title} (${a.detail})`).join(' · ')}
            </div>
          ) : null}

          {recallData?.adaptiveBriefs?.length ? (
            <div className="khub__briefs" aria-label="Brief adaptatif">
              {recallData.adaptiveBriefs.slice(0, 3).map(b => (
                <div key={b.conceptId} className="khub__brief">
                  <div className="khub__brief-top">
                    <span className="khub__brief-title">{b.title} · D{b.degree} ({Math.round(b.fsrs.retrievability * 100)}%)</span>
                    <span className="khub__brief-mode">{b.recommendedMode}</span>
                  </div>
                  <p className="khub__brief-dir">{b.agentDirective}</p>
                </div>
              ))}
            </div>
          ) : null}

          {recallData && (
            <>
              <p className="khub__muted">
                {visibleHits.length} résultat{visibleHits.length > 1 ? 's' : ''} en {recallData.stats.elapsedMs} ms
                {recallData.matchedConcepts.length ? ` · Concepts : ${recallData.matchedConcepts.map(c => c.title).join(', ')}` : ''}
              </p>
              <ul className="khub__list">
                {visibleHits.map(hit => (
                  <li key={hit.id} className="khub__hit">
                    <div className="khub__hit-top">
                      <span className="khub__tag">{hit.kind}</span>
                      <span className={`khub__tag${hit.seenByOwner ? ' khub__tag--seen' : ''}`}>
                        {hit.seenByOwner ? 'Vu' : 'Base'}
                      </span>
                      {hit.hopsFromSeed > 0 && (
                        <span className="khub__tag khub__tag--hop">
                          +{hit.hopsFromSeed} hop{hit.viaConcepts.length ? ` via ${hit.viaConcepts[0]}` : ''}
                        </span>
                      )}
                      {hit.temporal.status !== 'current' && (
                        <span className="khub__tag khub__tag--warn">{hit.temporal.status}</span>
                      )}
                      {hit.linkedReading?.map(lr => (
                        <span key={`${lr.relation}:${lr.id}`} className={`khub__tag${lr.seenByOwner ? ' khub__tag--seen' : ''}`}>
                          {lr.relation === 'explains' ? 'Explique' : 'Expliqué par'} : {lr.title.slice(0, 36)} ({lr.seenByOwner ? 'lu' : 'non lu'})
                        </span>
                      ))}
                      <span className="khub__hit-title">{hit.title}</span>
                      {!hit.seenByOwner && !observer && (
                        <button
                          type="button"
                          className="khub__btn khub__btn--ghost"
                          onClick={() => void markHitSeen(hit.id, true)}
                        >
                          Marquer lu
                        </button>
                      )}
                    </div>
                    {hit.summary && <p className="khub__hit-summary">{hit.summary}</p>}
                    {hit.passages[0] && (
                      <blockquote className="khub__passage">
                        {hit.passages[0].heading ? `[${hit.passages[0].heading}] ` : ''}
                        {hit.passages[0].text.slice(0, 340)}
                      </blockquote>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {tab === 'ingest' && !observer && (
        <div>
          <form className="khub__form" onSubmit={runIngest}>
            <div className="khub__row">
              <select
                className="khub__select"
                aria-label="Type d'ingestion"
                value={ingestKind}
                onChange={e => {
                  const next = e.target.value as KnowledgeIngestKind;
                  setIngestKind(next);
                  setIngestSeen(next !== 'url' && next !== 'file');
                }}
              >
                <option value="url">URL publique (article / doc)</option>
                <option value="file">Fichier local (.md / .pdf / code)</option>
                <option value="text">Note libre</option>
                <option value="conversation">Takeaway de conversation</option>
                <option value="wiki-synthesis">Synthèse Wiki</option>
              </select>
              <select
                className="khub__select"
                aria-label="Persistance"
                value={ingestPersist}
                onChange={e => setIngestPersist(e.target.value as KnowledgePersistMode)}
              >
                <option value="index-only">Index instantané (SQLite)</option>
                <option value="memory-note">Index + Note ~/memory/notes</option>
                <option value="wiki-proposal">Index + Note + log.md wiki</option>
              </select>
              <input
                type="text"
                className="khub__input"
                placeholder="Titre (optionnel, auto-extrait)"
                value={ingestTitle}
                onChange={e => setIngestTitle(e.target.value)}
              />
            </div>

            {ingestKind === 'url' && (
              <input
                type="url"
                className="khub__input"
                placeholder="https://arxiv.org/abs/..."
                value={ingestUrl}
                onChange={e => setIngestUrl(e.target.value)}
                required
              />
            )}

            {ingestKind === 'file' && (
              <input
                type="text"
                className="khub__input"
                placeholder="~/Downloads/paper.pdf ou /chemin/note.md"
                value={ingestPath}
                onChange={e => setIngestPath(e.target.value)}
                required
              />
            )}

            <textarea
              className="khub__textarea"
              placeholder={
                ingestKind === 'url' || ingestKind === 'file'
                  ? 'Texte optionnel (laisse vide pour extraction automatique)…'
                  : 'Colle ta note, ta synthèse ou les points clés appris…'
              }
              value={ingestContent}
              onChange={e => setIngestContent(e.target.value)}
              required={ingestKind !== 'url' && ingestKind !== 'file'}
            />

            <div className="khub__row">
              <label className="khub__check">
                <input
                  type="checkbox"
                  checked={ingestSeen}
                  onChange={e => setIngestSeen(e.target.checked)}
                />
                Déjà lu par Owner (décoche pour un PDF/URL juste déposé en référence)
              </label>
              <button type="submit" className="khub__btn" disabled={ingestBusy}>
                {ingestBusy ? 'Ingestion & indexation…' : 'Ingérer & relier au graphe'}
              </button>
            </div>
          </form>

          {ingestErr && <div className="khub__alert" style={{ marginTop: 10 }}>{ingestErr}</div>}

          {ingestReceipt && (
            <div className="khub__receipt">
              <strong>Indexé en {ingestReceipt.timingMs} ms :</strong> {ingestReceipt.title} ({ingestReceipt.passagesIndexed} passages, {ingestReceipt.edgesCreated} arêtes)
              {ingestReceipt.matchedConcepts.length > 0 && (
                <p className="khub__hit-summary">Concepts liés : {ingestReceipt.matchedConcepts.join(', ')}</p>
              )}
              {ingestReceipt.neighborSuggestions.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <span className="khub__muted">Évolution A-MEM suggérée :</span>
                  <ul className="khub__list" style={{ marginTop: 6 }}>
                    {ingestReceipt.neighborSuggestions.slice(0, 4).map(n => (
                      <li key={n.id} className="khub__hit">
                        <span className={`khub__tag${n.relation === 'potential-contradiction' ? ' khub__tag--warn' : ''}`}>
                          {n.relation}
                        </span>{' '}
                        <strong>{n.title}</strong> — {n.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'fsrs' && (
        <div className="khub__split">
          <div>
            <h3 className="khub__col-title">File de révision FSRS-5</h3>
            {fsrsCards.length === 0 ? (
              <p className="khub__muted">Aucun concept suivi en FSRS pour l&apos;instant.</p>
            ) : (
              <ul className="khub__list">
                {fsrsCards.slice(0, 10).map(card => (
                  <li key={card.conceptId} className="khub__fsrs-row">
                    <div className="khub__hit-top">
                      <span className="khub__hit-title">{card.title}</span>
                      <span className={`khub__tag${card.status === 'overdue' || card.status === 'fragile' ? ' khub__tag--warn' : ''}`}>
                        {card.status} · R {Math.round(card.retrievability * 100)}% · S {card.stabilityDays.toFixed(1)}j
                      </span>
                    </div>
                    <div className="khub__bar" aria-hidden="true">
                      <span style={{ width: `${Math.max(4, Math.min(100, Math.round(card.retrievability * 100)))}%` }} />
                    </div>
                    {!observer && (
                      <div className="khub__grades">
                        {RATING_LABELS.map(r => (
                          <button
                            key={r.rating}
                            type="button"
                            className="khub__btn khub__btn--ghost khub__btn--sm"
                            onClick={() => void gradeFsrs(card.conceptId, r.rating)}
                          >
                            {r.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 className="khub__col-title">Carnet d&apos;erreurs actif (Error Book)</h3>
            {errors.length === 0 ? (
              <p className="khub__muted">Aucune erreur récurrente active — chaque impasse détectée par tes agents apparaîtra ici.</p>
            ) : (
              <ul className="khub__list">
                {errors.slice(0, 10).map(err => (
                  <li key={err.id} className="khub__err-row">
                    <div className="khub__hit-top">
                      <span className="khub__tag khub__tag--warn">×{err.occurrences}</span>
                      <span className="khub__tag">{err.conceptId}</span>
                      <span className="khub__hit-title">{err.pattern}</span>
                    </div>
                    <p className="khub__err-line"><strong>Modèle erroné :</strong> {err.wrongMentalModel}</p>
                    <p className="khub__err-line"><strong>Mécanisme juste :</strong> {err.correctMechanism}</p>
                    {!observer && (
                      <div className="khub__grades" style={{ marginTop: 8 }}>
                        <button type="button" className="khub__btn khub__btn--ghost khub__btn--sm" onClick={() => void updateErrorStatus(err.id, 'improving')}>
                          En progrès
                        </button>
                        <button type="button" className="khub__btn khub__btn--ghost khub__btn--sm" onClick={() => void updateErrorStatus(err.id, 'resolved')}>
                          Résolu
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {tab === 'health' && (
        <div>
          <div className="khub__row" style={{ marginBottom: 12 }}>
            <button type="button" className="khub__btn khub__btn--ghost" disabled={busyHealth} onClick={() => void loadHealthAndLearning(true)}>
              {busyHealth ? 'Ré-indexation…' : 'Ré-indexer tout & vérifier la santé'}
            </button>
            {health?.index.lastSyncedAt && (
              <span className="khub__muted">Dernière sync : {new Date(health.index.lastSyncedAt).toLocaleString()}</span>
            )}
          </div>

          {health && (
            <>
              <div className="khub__pills" style={{ marginBottom: 14 }}>
                <span className="khub__pill">Couverture wiki : {health.wiki.treeTopicsCovered}/{health.wiki.treeTopicsTotal} ({health.wiki.coveragePercent}%)</span>
                <span className="khub__pill">Sources à compiler : {health.wiki.uncompiledSources.length}</span>
                <span className="khub__pill">Wikilinks cassés : {health.wiki.brokenWikilinks.length}</span>
                <span className="khub__pill">Éléments remplacés : {health.temporal.supersededItems}</span>
                <span className={`khub__pill${health.temporal.openContradictions > 0 ? ' khub__pill--warn' : ''}`}>
                  Contradictions : {health.temporal.openContradictions}
                </span>
              </div>

              {health.recommendations.length > 0 && (
                <ul className="khub__list">
                  {health.recommendations.map((rec, i) => (
                    <li key={i} className="khub__hit">
                      <div className="khub__hit-top">
                        <span className={`khub__tag${rec.priority === 'high' ? ' khub__tag--warn' : ''}`}>{rec.priority}</span>
                        <span className="khub__tag">{rec.category}</span>
                        <span className="khub__hit-title">{rec.title}</span>
                      </div>
                      <p className="khub__hit-summary">{rec.action}</p>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
