import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  CalendarDays,
  Clock,
  ExternalLink,
  FileText,
  GraduationCap,
  Inbox,
  LayoutGrid,
  MessageSquareQuote,
  Newspaper,
  Pencil,
  Plus,
  RefreshCw,
  SquareKanban,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { MorePage, MorePageKind } from '../../shared/more-pages';
import type { WhileAwayEvent, WhileAwayEventKind } from '../../shared/while-away';
import { api } from '../api';
import { formatAwayHeader, intelRadarTakeaway, normalizeEveningBlockPayload, type EveningBlockPreview } from '../components/TodayBrief';
import { useI18n } from '../i18n';
import { briefLead, domainOf, earlierEdition, editionFor, isRunning, pick, safeUrl, useBriefing, useCatchUp } from '../lib/briefing';
import { firstSentence } from '../lib/cardGroups';
import { useResource, useVisibleInterval } from '../lib/hooks';
import { talkToAgentWithContext } from '../lib/t3SideChannelActions';
import { TodayPrivacyProvider, usePrivateRow } from '../lib/todayPrivacy';
import { isObserver } from '../lib/uiTelemetry';
import { requestId } from '../lib/uuid';
import { Link, navigate, paths } from '../router';
import { useUi } from '../state/ui';
import '../styles/today-redesign.css';

const LOCAL_MORE_KEY = 'master-board:more-pages:cache:v1';

function readCachedPages(): MorePage[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_MORE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MorePage[]) : [];
  } catch {
    return [];
  }
}

function writeCachedPages(pages: MorePage[]) {
  try {
    window.localStorage.setItem(LOCAL_MORE_KEY, JSON.stringify(pages));
  } catch {
    // ignore
  }
}

function notifySidebarMoreChanged() {
  window.dispatchEvent(new CustomEvent('master-board:more-pages-changed'));
}

type BuiltinMoreSection = 'brief' | 'away' | 'evening' | 'custom';

interface RadarFeedItem {
  id: string;
  title: string;
  sourceName?: string;
  source?: string;
  category?: string;
  url?: string;
  publishedAt?: string;
  discoveredAt?: string;
  summary?: string | null;
  whyItMatters?: string | null;
  launchPlaybookTakeaway?: string | null;
  insight?: {
    summary?: string | null;
    whyItMatters?: string | null;
    launchPlaybookTakeaway?: string | null;
    concreteAction?: string | null;
  } | null;
}

interface DailyArticle {
  id: string;
  title: string;
  source: string;
  category: string | null;
  summary: string | null;
  action: string | null;
  url: string | null;
  day: string;
}

/**
 * `/more/<section>` — navigated from the expandable `More` sub-list in the left sidebar.
 * Clean focused single-section pages (zero redundant top pill bar):
 * - `/more/brief`   -> Daily Morning Brief feed by day (TL;DR + actionable article summaries)
 * - `/more/away`    -> Curated executive "While You Were Away" digest (grouped, noise-free)
 * - `/more/evening` -> Tonight's 30-Min Learning Block
 * - `/more/<id>`    -> Any user-created custom page
 * - `/more/custom`  -> Manage & add unlimited custom pages
 */
export function MoreView({ tab }: { tab: string | null }) {
  const { locale, f } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const { notify } = useUi();

  const activeSection = tab || 'custom';
  const [adding, setAdding] = useState(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('new') === '1',
  );
  const [editingPage, setEditingPage] = useState<MorePage | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formKind, setFormKind] = useState<MorePageKind>('note');
  const [formUrl, setFormUrl] = useState('');
  const [formBody, setFormBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const pagesRes = useResource('more:pages', (_, signal) => api.morePages(signal));
  const [pages, setPages] = useState<MorePage[]>(() => pagesRes.data?.pages ?? readCachedPages());

  useEffect(() => {
    if (pagesRes.data?.pages) {
      setPages(pagesRes.data.pages);
      writeCachedPages(pagesRes.data.pages);
    }
  }, [pagesRes.data]);

  useEffect(() => {
    const onOpen = () => {
      if (observer) return;
      setEditingPage(null);
      setFormTitle('');
      setFormKind('note');
      setFormUrl('');
      setFormBody('');
      setFormError(null);
      setAdding(true);
    };
    window.addEventListener('master-board:more-open-composer', onOpen);
    return () => window.removeEventListener('master-board:more-open-composer', onOpen);
  }, [observer]);

  const selectedCustomPage = pages.find((p) => p.id === activeSection) ?? null;
  const effectiveSection: BuiltinMoreSection | 'custom-page' = selectedCustomPage
    ? 'custom-page'
    : activeSection === 'away' || activeSection === 'evening' || activeSection === 'brief'
      ? activeSection
      : 'custom';

  function openAddForm() {
    setEditingPage(null);
    setFormTitle('');
    setFormKind('note');
    setFormUrl('');
    setFormBody('');
    setFormError(null);
    setAdding(true);
  }

  function openEditForm(page: MorePage) {
    setEditingPage(page);
    setFormTitle(page.title);
    setFormKind(page.kind);
    setFormUrl(page.url ?? '');
    setFormBody(page.body ?? '');
    setFormError(null);
    setAdding(true);
  }

  async function savePage(event: FormEvent) {
    event.preventDefault();
    const title = formTitle.trim();
    if (!title || saving || observer) return;
    setSaving(true);
    setFormError(null);
    try {
      if (editingPage) {
        const res = await api.updateMorePage(editingPage.id, {
          title,
          kind: formKind,
          url: formKind === 'note' ? null : formUrl.trim() || null,
          body: formBody.trim() || null,
        });
        const next = pages.map((p) => (p.id === editingPage.id ? res.page : p));
        setPages(next);
        writeCachedPages(next);
        notifySidebarMoreChanged();
        notify({ tone: 'success', title: fr ? 'Page mise à jour' : 'Page updated' });
      } else {
        const res = await api.createMorePage({
          title,
          kind: formKind,
          url: formKind === 'note' ? null : formUrl.trim() || null,
          body: formBody.trim() || null,
        });
        const next = [...pages, res.page];
        setPages(next);
        writeCachedPages(next);
        notifySidebarMoreChanged();
        notify({ tone: 'success', title: fr ? 'Page ajoutée à Plus' : 'Page added to More' });
        navigate(paths.more(res.page.id));
      }
      setAdding(false);
      setEditingPage(null);
      pagesRes.reload();
    } catch {
      setFormError(fr ? 'Impossible d’enregistrer la page.' : 'Could not save page.');
    } finally {
      setSaving(false);
    }
  }

  async function deletePage(page: MorePage) {
    if (observer) return;
    try {
      await api.deleteMorePage(page.id);
      const next = pages.filter((p) => p.id !== page.id);
      setPages(next);
      writeCachedPages(next);
      notifySidebarMoreChanged();
      if (activeSection === page.id) navigate(paths.more('custom'));
      notify({ tone: 'neutral', title: fr ? 'Page supprimée' : 'Page removed' });
      pagesRes.reload();
    } catch {
      notify({ tone: 'danger', title: fr ? 'Suppression impossible' : 'Could not remove page' });
    }
  }

  async function movePage(page: MorePage, delta: -1 | 1) {
    if (observer) return;
    const idx = pages.findIndex((p) => p.id === page.id);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= pages.length) return;
    const next = [...pages];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    setPages(next);
    writeCachedPages(next);
    try {
      const res = await api.reorderMorePages(next.map((p) => p.id));
      setPages(res.pages);
      writeCachedPages(res.pages);
      notifySidebarMoreChanged();
    } catch {
      pagesRes.reload();
    }
  }

  return (
    <TodayPrivacyProvider>
      <div className="view view--scroll more-page" data-testid="more-hub-page">
        <div className="today-page__inner">
          {adding && !observer && (
            <form className="today-card more-composer" onSubmit={(e) => void savePage(e)} data-testid="more-page-composer">
              <div className="today-card__head">
                <h2 className="today-card__title">
                  {editingPage
                    ? fr ? 'Modifier la page' : 'Edit page'
                    : fr ? 'Nouvelle page dans Plus' : 'New page in More'}
                </h2>
                <button
                  type="button"
                  className="icon-btn icon-btn--sm"
                  aria-label={fr ? 'Fermer' : 'Close'}
                  onClick={() => {
                    setAdding(false);
                    setEditingPage(null);
                  }}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>

              <div className="more-composer__grid">
                <label className="more-field">
                  <span>{fr ? 'Titre' : 'Title'}</span>
                  <input
                    type="text"
                    required
                    value={formTitle}
                    onChange={(e) => setFormTitle(e.target.value)}
                    placeholder={fr ? 'Ex. Roadmap Q1, Veille produits, Notes…' : 'e.g. Q1 Roadmap, Product Watch, Notes…'}
                    data-testid="more-page-title-input"
                  />
                </label>

                <label className="more-field">
                  <span>{fr ? 'Type' : 'Type'}</span>
                  <select value={formKind} onChange={(e) => setFormKind(e.target.value as MorePageKind)}>
                    <option value="note">{fr ? 'Note / Page libre' : 'Note / Custom page'}</option>
                    <option value="board">{fr ? 'Raccourci Board (/library, /work…)' : 'Board shortcut (/library, /work…)'}</option>
                    <option value="link">{fr ? 'Lien externe (https://…)' : 'External link (https://…)'}</option>
                  </select>
                </label>

                {formKind !== 'note' && (
                  <label className="more-field more-field--full">
                    <span>{formKind === 'board' ? (fr ? 'Chemin Board' : 'Board path') : 'URL'}</span>
                    <input
                      type="text"
                      value={formUrl}
                      onChange={(e) => setFormUrl(e.target.value)}
                      placeholder={formKind === 'board' ? '/library' : 'https://…'}
                    />
                  </label>
                )}

                <label className="more-field more-field--full">
                  <span>{fr ? 'Contenu / Notes' : 'Content / Notes'}</span>
                  <textarea
                    rows={4}
                    value={formBody}
                    onChange={(e) => setFormBody(e.target.value)}
                    placeholder={fr ? 'Écris ton brief, ta checklist ou tes liens ici…' : 'Write your brief, checklist, or links here…'}
                    data-testid="more-page-body-input"
                  />
                </label>
              </div>

              {formError && <p className="today-quickadd__err" role="alert">{formError}</p>}

              <div className="more-composer__actions">
                <button
                  type="submit"
                  className="btn btn--primary btn--sm"
                  disabled={saving || !formTitle.trim()}
                  data-testid="more-page-save-btn"
                >
                  {saving ? (fr ? 'Enregistrement…' : 'Saving…') : editingPage ? (fr ? 'Enregistrer' : 'Save') : (fr ? 'Créer la page' : 'Create page')}
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => {
                    setAdding(false);
                    setEditingPage(null);
                  }}
                >
                  {fr ? 'Annuler' : 'Cancel'}
                </button>
              </div>
            </form>
          )}

          <div className="more-content">
            {effectiveSection === 'brief' && <MoreMorningBriefFeed />}
            {effectiveSection === 'away' && <MoreWhileAwayDigest />}
            {effectiveSection === 'evening' && <MoreEveningBlockSection />}
            {effectiveSection === 'custom' && (
              <MoreCustomPagesList
                pages={pages}
                observer={observer}
                onAdd={openAddForm}
                onEdit={openEditForm}
                onMove={(p, d) => void movePage(p, d)}
                onDelete={(p) => void deletePage(p)}
              />
            )}
            {effectiveSection === 'custom-page' && selectedCustomPage && (
              <MoreCustomPageDetail
                page={selectedCustomPage}
                observer={observer}
                updatedLabel={f.relativeTime(selectedCustomPage.updatedAt, Date.now())}
                onEdit={() => openEditForm(selectedCustomPage)}
                onDelete={() => void deletePage(selectedCustomPage)}
              />
            )}
          </div>
        </div>
      </div>
    </TodayPrivacyProvider>
  );
}

/**
 * Daily Morning Brief Feed:
 * - Browsable by day (Today + recent editions)
 * - Top TL;DR executive bullets for the selected day
 * - Clean article cards with Summary + concrete Actionable Takeaway + Read / Discuss with agent
 */
function MoreMorningBriefFeed() {
  const { locale, f } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const briefing = useBriefing(selectedDay, 120_000);
  useCatchUp(briefing.data, briefing.reload);
  const radar = useResource<{ items?: RadarFeedItem[]; breaking?: RadarFeedItem[] } | null>('more:intel-radar', async (_, signal) => {
    try {
      const res = await fetch('/api/intel/radar?limit=18', { headers: { Accept: 'application/json' }, credentials: 'same-origin', signal });
      return res.ok ? ((await res.json()) as { items?: RadarFeedItem[]; breaking?: RadarFeedItem[] }) : null;
    } catch {
      return null;
    }
  });
  const [busy, setBusy] = useState(false);

  const briefData = briefing.data;
  const availableDays = useMemo(() => {
    const days = new Set<string>();
    if (briefData?.today) days.add(briefData.today);
    if (briefData?.edition?.date) days.add(briefData.edition.date);
    if (briefData?.lastGood?.date) days.add(briefData.lastGood.date);
    for (const ed of briefData?.archive ?? []) {
      if (ed.date && ed.stories > 0) days.add(ed.date);
    }
    for (const item of radar.data?.items ?? []) {
      const iso = item.publishedAt ?? item.discoveredAt;
      if (iso && /^\d{4}-\d{2}-\d{2}/.test(iso)) days.add(iso.slice(0, 10));
    }
    return [...days].sort((a, b) => b.localeCompare(a)).slice(0, 7);
  }, [briefData, radar.data]);

  const activeDay = selectedDay && availableDays.includes(selectedDay) ? selectedDay : availableDays[0] ?? briefData?.today ?? '';

  const activeEd = briefData && activeDay
    ? editionFor(briefData, activeDay) ?? (activeDay === briefData.today ? earlierEdition(briefData, briefData.today) : briefData.edition)
    : null;
  const running = briefData ? isRunning(briefData, activeEd) : false;

  const articles = useMemo<DailyArticle[]>(() => {
    const list: DailyArticle[] = [];
    const seen = new Set<string>();
    const itemById = new Map((activeEd?.items ?? []).map((it) => [it.id, it] as const));
    const sourceById = new Map((briefData?.sources ?? []).map((src) => [src.id, src.name] as const));

    // 1. Curated edition stories for the selected day
    for (const [idx, story] of (activeEd?.brief?.stories ?? []).entries()) {
      const title = pick(story.headline, locale).trim();
      if (!title) continue;
      const key = title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const firstItem = story.itemIds.map((id) => itemById.get(id)).find(Boolean);
      const url = firstItem?.url ? safeUrl(firstItem.url) : null;
      const source = (firstItem?.sourceId ? sourceById.get(firstItem.sourceId) : null) || (url ? domainOf(url) : null) || 'Morning Brief';
      const summary = story.whatChanged ? pick(story.whatChanged, locale) : null;
      const nextStep = story.nextStep ? pick(story.nextStep, locale) : null;
      const why = story.whyItMatters ? pick(story.whyItMatters, locale) : null;
      const action = nextStep || why;
      list.push({
        id: `story:${activeDay}:${idx}`,
        title,
        source,
        category: story.section ?? null,
        summary: summary ? firstSentence(summary, 240) : null,
        action: action ? firstSentence(action, 240) : null,
        url,
        day: activeEd?.date ?? activeDay,
      });
    }

    // 2. Live radar articles matching the selected day (deduplicate generic repeated boilerplate takeaways!)
    const radarPool = [...(radar.data?.breaking ?? []), ...(radar.data?.items ?? [])];
    const takeawayCounts = new Map<string, number>();
    for (const item of radarPool) {
      const tk = (intelRadarTakeaway(item) ?? '').trim().toLowerCase();
      if (tk) takeawayCounts.set(tk, (takeawayCounts.get(tk) ?? 0) + 1);
    }
    for (const item of radarPool) {
      const itemDay = (item.publishedAt ?? item.discoveredAt ?? '').slice(0, 10);
      const include = !activeDay || itemDay === activeDay || (activeDay === briefData?.today && !itemDay);
      if (!include) continue;
      const title = (item.title ?? '').trim();
      if (!title) continue;
      const key = title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const url = item.url ? safeUrl(item.url) : null;
      const rawSummary = item.summary ?? item.insight?.summary ?? null;
      const rawTakeaway = intelRadarTakeaway(item);
      const isBoilerplate = rawTakeaway ? (takeawayCounts.get(rawTakeaway.trim().toLowerCase()) ?? 0) >= 3 : false;
      const uniqueAction = isBoilerplate ? null : rawTakeaway;
      list.push({
        id: `radar:${item.id}`,
        title,
        source: item.sourceName || item.source || (url ? domainOf(url) : null) || 'Radar',
        category: item.category ?? null,
        summary: rawSummary ? firstSentence(rawSummary, 220) : null,
        action: uniqueAction ? firstSentence(uniqueAction, 240) : null,
        url,
        day: itemDay || activeDay,
      });
    }

    return list;
  }, [activeEd, activeDay, briefData?.today, locale, radar.data]);

  // Day TL;DR bullets: edition lead + top 3 crisp takeaways
  const tldrBullets = useMemo(() => {
    const out: string[] = [];
    const lead = activeEd?.brief ? briefLead(activeEd.brief, locale) : null;
    if (lead) out.push(lead);
    for (const art of articles) {
      if (out.length >= 3) break;
      const line = art.action ? `${art.title} — ${firstSentence(art.action, 140)}` : art.title;
      if (!out.some((x) => x.toLowerCase().includes(art.title.toLowerCase().slice(0, 24)))) {
        out.push(line);
      }
    }
    return out.slice(0, 3);
  }, [activeEd, articles, locale]);

  async function refresh() {
    if (observer || busy) return;
    setBusy(true);
    try {
      await Promise.allSettled([
        api.briefingRun(requestId(), 'manual'),
        fetch('/api/intel/scan', {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
          credentials: 'same-origin',
          body: JSON.stringify({}),
        }),
      ]);
      briefing.reload();
      radar.reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-feed" data-testid="more-section-brief">
      <header className="today-header">
        <div className="today-header__left">
          <div className="today-header__title-row">
            <h1 className="today-header__title">Morning Brief</h1>
            {activeDay && <span className="today-header__date">{f.longDay(activeDay)}</span>}
          </div>
        </div>
        <div className="more-section__actions">
          {!observer && (
            <button type="button" className="today-briefs__action" disabled={busy || running} onClick={() => void refresh()}>
              <RefreshCw size={13} aria-hidden="true" className={busy || running ? 'spin' : ''} />
              {busy || running ? (fr ? 'Scan…' : 'Scanning…') : (fr ? 'Actualiser' : 'Refresh')}
            </button>
          )}
          <Link to={paths.briefing()} className="today-card__link">
            {fr ? 'Sources & réglages' : 'Sources & settings'}
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </div>
      </header>

      {/* Day selector strip */}
      {availableDays.length > 0 && (
        <div className="mb-feed__days" role="tablist" aria-label={fr ? 'Par jour' : 'By day'}>
          {availableDays.map((day) => {
            const isToday = day === briefData?.today;
            const active = day === activeDay;
            return (
              <button
                key={day}
                type="button"
                role="tab"
                aria-selected={active}
                className={`mb-feed__day-btn${active ? ' is-active' : ''}`}
                onClick={() => setSelectedDay(day)}
              >
                <CalendarDays size={13} aria-hidden="true" />
                <span>{isToday ? (fr ? `Aujourd’hui · ${f.shortDay(day)}` : `Today · ${f.shortDay(day)}`) : f.shortDay(day)}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Daily TL;DR card */}
      {tldrBullets.length > 0 && (
        <section className="today-card mb-tldr" aria-label="TL;DR">
          <div className="mb-tldr__head">
            <span className="mb-tldr__label">TL;DR</span>
            <span className="today-card__submeta">
              {fr ? `${articles.length} articles actionnables` : `${articles.length} actionable articles`}
            </span>
          </div>
          <ul className="mb-tldr__list">
            {tldrBullets.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </section>
      )}

      {/* Actionable Daily Article Feed */}
      {articles.length === 0 ? (
        <section className="today-card">
          <p className="today-card__quiet">
            {fr
              ? 'Aucun article pour cette journée. Clique sur Actualiser pour lancer le scan.'
              : 'No articles for this day yet. Click Refresh to scan sources.'}
          </p>
        </section>
      ) : (
        <div className="mb-feed__list">
          {articles.map((article) => (
            <DailyArticleCard key={article.id} article={article} fr={fr} />
          ))}
        </div>
      )}
    </div>
  );
}

function DailyArticleCard({ article, fr }: { article: DailyArticle; fr: boolean }) {
  const { t } = useI18n();
  const { masked } = usePrivateRow([article.title, article.summary, article.action]);
  if (masked) {
    return (
      <article className="today-card mb-article">
        <p className="today-card__quiet">{t.today.v2.privateStory}</p>
      </article>
    );
  }
  return (
    <article className="today-card mb-article">
      <div className="mb-article__meta">
        <span className="mb-article__source">{article.source}</span>
        {article.category && <span className="mb-article__cat">{article.category}</span>}
      </div>

      <h2 className="mb-article__title">
        {article.url ? (
          <a href={article.url} target="_blank" rel="noopener noreferrer" className="mb-article__link">
            {article.title}
            <ExternalLink size={14} aria-hidden="true" />
          </a>
        ) : (
          article.title
        )}
      </h2>

      {article.summary && <p className="mb-article__summary">{article.summary}</p>}

      {article.action && (
        <div className="mb-article__action">
          <span className="mb-article__action-label">{fr ? 'Actionnable' : 'Takeaway'}</span>
          <p className="mb-article__action-text">{article.action}</p>
        </div>
      )}

      <div className="mb-article__foot">
        {article.url && (
          <a href={article.url} target="_blank" rel="noopener noreferrer" className="today-card__link">
            <span>{fr ? 'Lire la source' : 'Read source'}</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        )}
        <button
          type="button"
          className="today-card__link mb-article__discuss"
          onClick={() =>
            talkToAgentWithContext({
              id: article.id,
              kind: 'page',
              label: article.title,
              title: article.title,
              summary: article.action ?? article.summary ?? undefined,
              content: [article.summary, article.action, article.url].filter(Boolean).join('\n'),
              path: article.url ?? undefined,
            })
          }
        >
          <MessageSquareQuote size={13} aria-hidden="true" />
          <span>{fr ? 'Discuter avec un agent' : 'Discuss with agent'}</span>
        </button>
      </div>
    </article>
  );
}

/**
 * Curated executive "While You Were Away" digest:
 * Groups only high-signal changes (pending decisions, active tickets, published pages, real named sessions).
 * Never dumps raw cron/sub-agent chunks.
 */
function MoreWhileAwayDigest() {
  const { t, locale, f } = useI18n();
  const fr = locale === 'fr';
  const away = useResource('more:while-away', (_, signal) => api.whileAway(signal));
  useVisibleInterval(away.refresh, 120_000);

  const data = away.data;
  const headerPill = data
    ? formatAwayHeader(data.sinceAt, data.awayMinutes, data.fallbackWindow, f.clockTime, fr)
    : fr ? 'Chargement…' : 'Loading…';

  const items = data?.items ?? [];
  const rawGroups: Array<{ kind: WhileAwayEventKind; title: string; items: WhileAwayEvent[] }> = [
    {
      kind: 'inbox',
      title: fr ? 'Décisions qui t’attendent' : 'Needs your decision',
      items: items.filter((e) => e.kind === 'inbox'),
    },
    {
      kind: 'ticket',
      title: fr ? 'Tickets actifs & livrés' : 'Tickets moving',
      items: items.filter((e) => e.kind === 'ticket'),
    },
    {
      kind: 'page',
      title: fr ? 'Publié dans la Bibliothèque' : 'Published in Library',
      items: items.filter((e) => e.kind === 'page'),
    },
    {
      kind: 'agent-run',
      title: fr ? 'Sessions notables' : 'Notable sessions',
      items: items.filter((e) => e.kind === 'agent-run'),
    },
  ];
  const groups = rawGroups.filter((g) => g.items.length > 0);

  return (
    <div className="mb-away" data-testid="more-section-away">
      <header className="today-header">
        <div className="today-header__left">
          <div className="today-header__title-row">
            <h1 className="today-header__title">{fr ? 'Pendant ton absence' : 'While You Were Away'}</h1>
            <span className="today-header__date">{headerPill}</span>
          </div>
          {data && (
            <div className="today-header__pulses">
              {data.counts.inbox > 0 && (
                <span className="today-pulse today-pulse--accent">
                  {fr ? `${data.counts.inbox} décision${data.counts.inbox > 1 ? 's' : ''}` : `${data.counts.inbox} decision${data.counts.inbox > 1 ? 's' : ''}`}
                </span>
              )}
              {data.counts.tickets > 0 && (
                <span className="today-pulse today-pulse--neutral">
                  {fr ? `${data.counts.tickets} tickets` : `${data.counts.tickets} tickets`}
                </span>
              )}
              {data.counts.pages > 0 && (
                <span className="today-pulse today-pulse--neutral">
                  {fr ? `${data.counts.pages} pages` : `${data.counts.pages} pages`}
                </span>
              )}
            </div>
          )}
        </div>
        <button type="button" className="today-briefs__action" onClick={away.reload}>
          <RefreshCw size={13} aria-hidden="true" />
          {fr ? 'Actualiser' : 'Refresh'}
        </button>
      </header>

      {groups.length === 0 ? (
        <section className="today-card">
          <p className="today-card__quiet">
            {data
              ? fr
                ? 'Rien d’important pendant ton absence — tout est calme.'
                : 'All quiet while you were away — nothing needs your attention.'
              : fr ? 'Chargement…' : 'Loading…'}
          </p>
        </section>
      ) : (
        <div className="mb-away__groups">
          {groups.map((group) => (
            <section key={group.kind} className="today-card mb-away__group">
              <div className="today-card__head">
                <h2 className="today-card__title">{group.title}</h2>
                <span className="today-pill today-pill--muted">{group.items.length}</span>
              </div>
              <ul className="more-away-list">
                {group.items.map((item) => (
                  <MoreAwayEventRow
                    key={item.id}
                    item={item}
                    privateLabel={t.today.v2.privateTopic}
                    timeLabel={f.clockTime(item.at)}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function MoreAwayEventRow({
  item,
  privateLabel,
  timeLabel,
}: {
  item: WhileAwayEvent;
  privateLabel: string;
  timeLabel: string;
}) {
  const { masked } = usePrivateRow([item.title, item.subtitle]);
  const isPrivate = item.private || masked;
  const icon =
    item.kind === 'inbox' ? (
      <Inbox size={15} aria-hidden="true" />
    ) : item.kind === 'ticket' ? (
      <SquareKanban size={15} aria-hidden="true" />
    ) : item.kind === 'page' ? (
      <FileText size={15} aria-hidden="true" />
    ) : (
      <Terminal size={15} aria-hidden="true" />
    );

  return (
    <li>
      <Link to={isPrivate ? paths.more('away') : item.url} className="more-away-row">
        <span className="more-away-row__time">{timeLabel}</span>
        <span className="more-away-row__icon">{icon}</span>
        <span className="more-away-row__main">
          <span className="more-away-row__title">{isPrivate ? privateLabel : item.title}</span>
          {!isPrivate && item.subtitle && <span className="more-away-row__sub">{item.subtitle}</span>}
        </span>
        <ArrowRight size={14} className="more-away-row__go" aria-hidden="true" />
      </Link>
    </li>
  );
}

function MoreEveningBlockSection() {
  const { locale } = useI18n();
  const fr = locale === 'fr';
  const block = useResource<EveningBlockPreview | null>('more:evening-block', async (_, signal) => {
    if (!isObserver()) {
      try {
        const res = await fetch('/api/evening-block/today', { headers: { Accept: 'application/json' }, credentials: 'same-origin', signal });
        if (res.ok) return normalizeEveningBlockPayload((await res.json()) as Record<string, unknown>);
      } catch {
        // fallback
      }
    }
    try {
      const legacy = await api.nightBlock(signal);
      if (!legacy?.block) return null;
      return {
        date: legacy.block.day,
        status: legacy.block.state,
        durationMinutes: legacy.block.minutes || 30,
        totalQuestions: legacy.block.total,
        answeredCount: legacy.block.answered,
      };
    } catch {
      return null;
    }
  });

  const quiz = block.data;
  const totalQ = quiz?.totalQuestions ?? quiz?.questions?.length ?? 0;
  const answeredQ =
    quiz?.answeredCount ?? quiz?.questions?.filter((q) => Boolean(q.rating || q.userAnswer?.trim())).length ?? 0;
  const scheduled = quiz?.scheduledTime || '18:30';

  return (
    <div data-testid="more-section-evening">
      <header className="today-header">
        <div className="today-header__left">
          <div className="today-header__title-row">
            <h1 className="today-header__title">{fr ? 'Bloc 30 min du soir' : "Tonight's 30-Min Block"}</h1>
            <span className="today-header__date">{totalQ > 0 ? `${answeredQ}/${totalQ} Qs` : scheduled}</span>
          </div>
        </div>
        <Link to={paths.learn()} className="btn btn--primary btn--sm">
          {fr ? 'Lancer dans Apprendre' : 'Open in Learn'}
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </header>

      <section className="today-card more-section">
        <div className="today-card__head">
          <div className="today-card__title-group">
            <GraduationCap size={16} className="today-card__icon" aria-hidden="true" />
            <h2 className="today-card__title">{fr ? 'Révision structurée en 4 étapes' : '4-Stage Structured Recall'}</h2>
          </div>
        </div>
        <p className="more-section__lead">
          {fr
            ? 'Session quotidienne de 30 minutes ancrée dans tes vidéos YouTube, conversations d’agents, commits et lectures des dernières 24h.'
            : 'Daily 30-minute retrieval & transfer session grounded in your last 24h of YouTube, agent chats, commits, and readings.'}
        </p>
        <div className="today-briefs__signals">
          <span className="today-pill today-pill--muted">{quiz?.signals?.youtube ?? 0} YouTube</span>
          <span className="today-pill today-pill--muted">{quiz?.signals?.chats ?? 0} Chats</span>
          <span className="today-pill today-pill--muted">{quiz?.signals?.work ?? 0} {fr ? 'Travail' : 'Work'}</span>
          <span className="today-pill today-pill--muted">{quiz?.signals?.readings ?? 0} {fr ? 'Lectures' : 'Readings'}</span>
          {typeof quiz?.streakDays === 'number' && quiz.streakDays > 0 && (
            <span className="today-pill today-pill--ok">
              {fr ? `Série : ${quiz.streakDays} jours` : `${quiz.streakDays}-day streak`}
            </span>
          )}
        </div>
      </section>
    </div>
  );
}

function MoreCustomPagesList({
  pages,
  observer,
  onAdd,
  onEdit,
  onMove,
  onDelete,
}: {
  pages: MorePage[];
  observer: boolean;
  onAdd: () => void;
  onEdit: (page: MorePage) => void;
  onMove: (page: MorePage, delta: -1 | 1) => void;
  onDelete: (page: MorePage) => void;
}) {
  const { locale } = useI18n();
  const fr = locale === 'fr';
  return (
    <div data-testid="more-section-custom">
      <header className="today-header">
        <div className="today-header__left">
          <div className="today-header__title-row">
            <h1 className="today-header__title">{fr ? 'Pages personnalisées' : 'Custom Pages'}</h1>
            <span className="today-header__date">{pages.length}</span>
          </div>
        </div>
        {!observer && (
          <button type="button" className="btn btn--primary btn--sm" data-testid="more-add-page-btn" onClick={onAdd}>
            <Plus size={14} aria-hidden="true" />
            <span>{fr ? 'Ajouter une page' : 'Add page'}</span>
          </button>
        )}
      </header>

      <section className="today-card more-section">
        {pages.length === 0 ? (
          <p className="today-card__quiet">
            {fr
              ? 'Ajoute autant de pages ou raccourcis que tu veux : ils apparaissent directement sous Plus dans la barre latérale.'
              : 'Add as many custom pages or shortcuts as you want — they appear directly under More in the left sidebar.'}
          </p>
        ) : (
          <ul className="more-custom-list">
            {pages.map((page, idx) => (
              <li key={page.id} className="more-custom-row" data-more-page-id={page.id}>
                <button
                  type="button"
                  className="more-custom-row__open"
                  onClick={() => navigate(paths.more(page.id))}
                >
                  <span className="more-custom-row__title">{page.title}</span>
                  {page.url && <span className="more-custom-row__meta">{page.url}</span>}
                  {!page.url && page.body && (
                    <span className="more-custom-row__meta">{firstSentence(page.body, 90)}</span>
                  )}
                </button>
                {!observer && (
                  <div className="more-custom-row__acts">
                    <button
                      type="button"
                      className="kickoff-btn-icon"
                      disabled={idx === 0}
                      aria-label={fr ? 'Monter' : 'Move up'}
                      onClick={() => onMove(page, -1)}
                    >
                      <ArrowUp size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="kickoff-btn-icon"
                      disabled={idx === pages.length - 1}
                      aria-label={fr ? 'Descendre' : 'Move down'}
                      onClick={() => onMove(page, 1)}
                    >
                      <ArrowDown size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="kickoff-btn-icon"
                      aria-label={fr ? 'Modifier' : 'Edit'}
                      onClick={() => onEdit(page)}
                    >
                      <Pencil size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="kickoff-btn-icon"
                      aria-label={fr ? 'Supprimer' : 'Delete'}
                      onClick={() => onDelete(page)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function MoreCustomPageDetail({
  page,
  observer,
  updatedLabel,
  onEdit,
  onDelete,
}: {
  page: MorePage;
  observer: boolean;
  updatedLabel: string;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { locale } = useI18n();
  const fr = locale === 'fr';
  return (
    <div data-testid="more-custom-detail">
      <header className="today-header">
        <div className="today-header__left">
          <div className="today-header__title-row">
            <h1 className="today-header__title">{page.title}</h1>
            <span className="today-header__date">{updatedLabel}</span>
          </div>
        </div>
        {!observer && (
          <div className="more-section__actions">
            <button type="button" className="today-briefs__action" onClick={onEdit}>
              <Pencil size={13} aria-hidden="true" />
              {fr ? 'Modifier' : 'Edit'}
            </button>
            <button type="button" className="today-briefs__action" onClick={onDelete}>
              <Trash2 size={13} aria-hidden="true" />
              {fr ? 'Supprimer' : 'Delete'}
            </button>
          </div>
        )}
      </header>

      <section className="today-card more-section">
        {page.url && (
          <div className="more-custom-link-box">
            {page.kind === 'board' && page.url.startsWith('/') ? (
              <Link to={page.url} className="today-briefs__open">
                <span>{page.url}</span>
                <ArrowRight size={14} aria-hidden="true" />
              </Link>
            ) : (
              <a href={page.url} target="_blank" rel="noopener noreferrer" className="today-briefs__open">
                <span>{page.url}</span>
                <ArrowUpRight size={14} aria-hidden="true" />
              </a>
            )}
          </div>
        )}

        {page.body ? (
          <div className="more-custom-body">{page.body}</div>
        ) : (
          !page.url && (
            <p className="today-card__quiet">
              {fr ? 'Page vide — clique sur Modifier pour ajouter du contenu.' : 'Empty page — click Edit to add notes or links.'}
            </p>
          )
        )}
      </section>
    </div>
  );
}
