import { useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  MessageSquare,
  Play,
  PlusCircle,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { KickoffFindingKind, KickoffProposal } from '../../shared/kickoff';
import { api, ApiFailure } from '../api';
import { useI18n } from '../i18n';
import { useResource, useVisibleInterval } from '../lib/hooks';
import { formatKickoffProposal, matchesKickoffScope } from '../lib/kickoffFormat';
import { usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';
import { isObserver } from '../lib/uiTelemetry';
import { requestId } from '../lib/uuid';
import { Link, navigate, paths } from '../router';
import { useUi } from '../state/ui';
import { useWorkspace } from '../state/workspace';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './ChatControls';
import { copyText } from './Copy';
import { RunTicketSheet, useTicketLauncher, type RunTicketDraft } from './RunTicketSheet';

const KIND_ORDER: readonly KickoffFindingKind[] = ['bug', 'risk', 'follow-up', 'todo'];

const KIND_LABELS: Record<KickoffFindingKind, { fr: string; en: string }> = {
  bug: { fr: 'Bug', en: 'Bug' },
  'follow-up': { fr: 'Suite', en: 'Follow-up' },
  todo: { fr: 'À faire', en: 'To do' },
  risk: { fr: 'Risque', en: 'Risk' },
};

const RIBBON_OPEN_KEY = 'master-board.work.kickoff-ribbon.open.v1';

function readRibbonPref(): boolean | null {
  try {
    const raw = sessionStorage.getItem(RIBBON_OPEN_KEY);
    if (raw === '1') return true;
    if (raw === '0') return false;
  } catch { /* ignore */ }
  return null;
}

function writeRibbonPref(open: boolean) {
  try {
    sessionStorage.setItem(RIBBON_OPEN_KEY, open ? '1' : '0');
  } catch { /* ignore */ }
}

/**
 * Shared Morning Kickoff strip (Today) & Ticket Suggestions / Harvest Queue (Work).
 * Reads `GET /api/kickoff` without side effects and shares proposal IDs & dispositions.
 */
export function MorningKickoffStrip({
  surface,
  mode,
  scopeProjectName = null,
  searchQuery = '',
  onOpenFull,
  onMutated,
}: {
  surface: 'today' | 'work';
  /** On Work: `'ribbon'` renders a compact 1-line collapsible strip; `'full'` renders the Suggestions tab; `'carousel'` renders a horizontal scrollable card strip on Today. */
  mode?: 'ribbon' | 'full' | 'carousel';
  scopeProjectName?: string | null;
  searchQuery?: string;
  onOpenFull?: () => void;
  onMutated?: () => void;
}) {
  const effectiveMode: 'ribbon' | 'full' | 'carousel' = mode ?? (surface === 'work' ? 'ribbon' : 'carousel');
  const railRef = useRef<HTMLUListElement>(null);
  const { locale, t, f } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const privacy = usePrivacy();
  const { notify } = useUi();
  const { afterMutation } = useWorkspace();
  const resource = useResource('kickoff:queue', (_, signal) => api.kickoff(signal));
  useVisibleInterval(resource.refresh, 60_000);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [recentPromoted, setRecentPromoted] = useState<{ ticketId?: string; title: string; url: string; projectRef?: string | null; summary?: string; isPrivate: boolean } | null>(null);
  const [runProposal, setRunProposal] = useState<{ proposal: KickoffProposal; draft: RunTicketDraft } | null>(null);
  const { draft: runExistingDraft, setDraft: setRunExistingDraft, launch: launchExisting } = useTicketLauncher();
  const [ribbonPref, setRibbonPref] = useState<boolean | null>(() => readRibbonPref());
  const [kindFilter, setKindFilter] = useState<KickoffFindingKind | 'all'>('all');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [rowMenu, setRowMenu] = useState<{ proposal: KickoffProposal; headline: string; anchor: Anchor } | null>(null);

  const proposals = resource.data?.proposals ?? [];
  const visible = useMemo(
    () =>
      proposals.filter(
        (p) => !(p.private && !privacy.reveal) && (privacy.reveal || !privateRow([p.title, p.summary, p.projectRef, p.sessionTitle])),
      ),
    [proposals, privacy.reveal],
  );
  const hiddenPrivateCount = proposals.length - visible.length;

  // Scope-aware ordering: when Work is scoped to a project, surface matching suggestions first.
  const ordered = useMemo(() => {
    if (!scopeProjectName) return visible;
    const matching = visible.filter((p) => matchesKickoffScope(p, scopeProjectName));
    const others = visible.filter((p) => !matchesKickoffScope(p, scopeProjectName));
    return [...matching, ...others];
  }, [visible, scopeProjectName]);

  const scopedCount = useMemo(
    () => (scopeProjectName ? visible.filter((p) => matchesKickoffScope(p, scopeProjectName)).length : visible.length),
    [visible, scopeProjectName],
  );

  // Full-tab filters (kind, project, and Work search input)
  const projectRefs = useMemo(
    () => [...new Set(visible.map((p) => p.projectRef).filter((v): v is string => Boolean(v)))].sort(),
    [visible],
  );
  const kindCounts = useMemo(() => {
    const counts = new Map<KickoffFindingKind, number>();
    for (const p of visible) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
    return counts;
  }, [visible]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return ordered.filter((p) => {
      if (effectiveMode === 'full') {
        if (kindFilter !== 'all' && p.kind !== kindFilter) return false;
        if (projectFilter !== 'all' && p.projectRef !== projectFilter) return false;
      }
      if (q) {
        const hay = `${p.title} ${p.summary} ${p.evidenceSnippet} ${p.projectRef ?? ''} ${p.targetRef ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [ordered, effectiveMode, kindFilter, projectFilter, searchQuery]);

  if (observer) return null;

  const showPromotedBanner = Boolean(recentPromoted && (!recentPromoted.isPrivate || privacy.reveal));
  if (proposals.length === 0 && !showPromotedBanner && !(surface === 'work' && effectiveMode === 'full')) {
    return null;
  }

  // On Work ribbon: default collapsed when 2+ proposals so Work List/Board stays front and center;
  // auto-expanded when only 1 compact proposal exists (barely 1 row tall).
  const isRibbon = surface === 'work' && effectiveMode === 'ribbon';
  const expanded = isRibbon ? (ribbonPref ?? visible.length <= 1) : true;

  function toggleRibbon() {
    const next = !expanded;
    setRibbonPref(next);
    writeRibbonPref(next);
  }

  async function act(proposal: KickoffProposal, action: 'promote' | 'snooze' | 'dismiss', formattedTitle?: string) {
    if (busyId || observer) return;
    setBusyId(proposal.id);
    try {
      const payload = { requestId: requestId(), expectedRevision: proposal.revision };
      const res =
        action === 'promote'
          ? await api.kickoffPromote(proposal.id, payload)
          : action === 'snooze'
            ? await api.kickoffSnooze(proposal.id, payload)
            : await api.kickoffDismiss(proposal.id, payload);
      if (action === 'promote' && res.workItemUrl) {
        const isPrivate = Boolean(proposal.private || privateRow([proposal.title, proposal.summary, proposal.projectRef, proposal.sessionTitle]));
        setRecentPromoted({
          ticketId: res.ticketId,
          title: formattedTitle ?? proposal.title,
          url: res.workItemUrl,
          projectRef: proposal.projectRef,
          summary: proposal.summary,
          isPrivate,
        });
        notify({
          tone: 'success',
          title: fr ? 'Ticket local créé depuis les conseils' : 'Local ticket created from suggestions',
        });
      }
      resource.reload();
      await afterMutation();
      onMutated?.();
    } catch (error) {
      if (error instanceof ApiFailure && (error.code === 'KICKOFF_STALE' || error.code === 'KICKOFF_ALREADY_PROMOTED')) {
        notify({
          tone: 'neutral',
          title: fr ? 'File mise à jour ailleurs — rechargement.' : 'Queue changed elsewhere — refreshing.',
        });
        resource.reload();
      } else {
        notify({
          tone: 'danger',
          title: fr ? 'Action impossible sur cette piste.' : 'Could not update this proposal.',
        });
      }
    } finally {
      setBusyId(null);
    }
  }

  function openCreateAndRun(proposal: KickoffProposal, headline: string) {
    if (busyId || observer) return;
    const specLines = [
      `## ${fr ? 'Objectif' : 'Goal'}`,
      headline,
      '',
      `## ${fr ? 'Contexte détecté' : 'Harvested context'}`,
      proposal.summary ? `- ${proposal.summary}` : null,
      proposal.targetRef ? `- ${fr ? 'Cible' : 'Target'}: \`${proposal.targetRef}\`` : null,
      proposal.projectRef ? `- ${fr ? 'Projet' : 'Project'}: ${proposal.projectRef}` : null,
      proposal.evidenceSnippet ? `- ${fr ? 'Indice' : 'Evidence'}: ${proposal.evidenceSnippet}` : null,
      '',
      `## ${fr ? 'Critères de fin' : 'Done when'}`,
      fr ? '- Le problème est corrigé et vérifié localement avec preuve concrète.' : '- Issue is resolved and verified locally with concrete proof.',
    ].filter((line): line is string => line !== null);

    setRunProposal({
      proposal,
      draft: {
        ticketId: null,
        title: headline,
        body: specLines.join('\n'),
        projectName: proposal.projectRef ?? null,
      },
    });
  }

  const heading =
    surface === 'today'
      ? fr
        ? 'Morning Kickoff · Pistes détectées'
        : 'Morning Kickoff · Harvested leads'
      : fr
        ? 'Conseils de tickets · Découvertes d’agents'
        : 'Ticket suggestions · Agent discoveries';

  const ribbonLabel = fr ? 'Conseils de tickets' : 'Ticket suggestions';
  const leadProposal = ordered[0] ?? null;
  const leadFormatted = leadProposal ? formatKickoffProposal(leadProposal) : null;

  const renderProposalRow = (proposal: KickoffProposal, compact: boolean) => {
    const busy = busyId === proposal.id;
    const kindLabel = fr ? KIND_LABELS[proposal.kind].fr : KIND_LABELS[proposal.kind].en;
    const { headline, detail } = formatKickoffProposal(proposal);
    const inScope = scopeProjectName ? matchesKickoffScope(proposal, scopeProjectName) : true;
    const sessionHref = proposal.sessionId ? paths.agents(proposal.sessionId) : null;

    return (
      <li
        key={proposal.id}
        className={`kickoff-card${compact ? ' kickoff-card--compact' : ''}${scopeProjectName && !inScope ? ' is-other-scope' : ''}`}
        data-kickoff-id={proposal.id}
        onContextMenu={(event) => {
          if ((event.target as HTMLElement).closest('input, textarea, [contenteditable]')) return;
          event.preventDefault();
          event.stopPropagation();
          const keyboard = event.clientX === 0 && event.clientY === 0;
          setRowMenu({
            proposal,
            headline,
            anchor: keyboard
              ? anchorOf(event.currentTarget)
              : { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY },
          });
        }}
      >
        <div className="kickoff-card__body">
          <div className="kickoff-card__meta">
            <span className={`kickoff-badge kickoff-badge--${proposal.kind}`}>{kindLabel}</span>
            {proposal.projectRef && <span className="kickoff-meta-item kickoff-meta-item--proj">{proposal.projectRef}</span>}
            {proposal.targetRef && <code className="kickoff-target">{proposal.targetRef}</code>}
            {!compact && sessionHref && (
              <Link className="kickoff-source-link" to={sessionHref} title={proposal.sessionTitle || undefined}>
                <MessageSquare size={12} aria-hidden="true" />
                <span>{fr ? 'Session source' : 'Source session'}</span>
              </Link>
            )}
            {!compact && proposal.observedAt && (
              <time className="kickoff-meta-time">{f.relativeTime(proposal.observedAt, Date.now())}</time>
            )}
          </div>
          <p className="kickoff-card__title">{headline}</p>
          {detail && <p className="kickoff-card__snippet">{detail}</p>}
        </div>
        <div className="kickoff-card__actions">
          <span className="kickoff-split">
            <button
              type="button"
              className="kickoff-btn-promote"
              disabled={busy || Boolean(busyId)}
              onClick={() => void act(proposal, 'promote', headline)}
            >
              <PlusCircle size={14} aria-hidden="true" />
              <span>{busy ? (fr ? 'Création…' : 'Creating…') : (fr ? 'Créer le ticket' : 'Create ticket')}</span>
            </button>
            <button
              type="button"
              className="kickoff-btn-run"
              data-kickoff-create-run
              disabled={busy || Boolean(busyId)}
              onClick={() => openCreateAndRun(proposal, headline)}
              title={fr ? 'Créer le ticket et lancer immédiatement avec un agent' : 'Create ticket and run immediately with an agent'}
            >
              <Play size={13} aria-hidden="true" />
              <span>{fr ? 'Lancer' : 'Run'}</span>
            </button>
          </span>
          <button
            type="button"
            className="kickoff-btn-quiet"
            disabled={busy || Boolean(busyId)}
            onClick={() => void act(proposal, 'snooze', headline)}
            title={fr ? 'Reporter de 24h' : 'Snooze 24h'}
          >
            <Clock size={14} aria-hidden="true" />
            <span>{fr ? 'Plus tard' : 'Snooze'}</span>
          </button>
          <button
            type="button"
            className="kickoff-btn-icon"
            disabled={busy || Boolean(busyId)}
            onClick={() => void act(proposal, 'dismiss', headline)}
            aria-label={fr ? `Ignorer ${headline}` : `Dismiss ${headline}`}
            title={fr ? 'Ignorer définitivement' : 'Dismiss permanently'}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </li>
    );
  };

  const contextMenu = rowMenu ? (() => {
    const { proposal, headline } = rowMenu;
    const entries: MenuEntry[] = [
      {
        kind: 'item',
        key: 'promote',
        label: fr ? 'Créer le ticket' : 'Create ticket',
        icon: <PlusCircle size={14} />,
        onSelect: () => void act(proposal, 'promote', headline),
      },
      {
        kind: 'item',
        key: 'promote-run',
        label: fr ? 'Créer et lancer avec un agent…' : 'Create & run with agent…',
        icon: <Play size={14} />,
        onSelect: () => openCreateAndRun(proposal, headline),
      },
      {
        kind: 'item',
        key: 'snooze',
        label: fr ? 'Reporter de 24h' : 'Snooze 24h',
        icon: <Clock size={14} />,
        onSelect: () => void act(proposal, 'snooze', headline),
      },
      {
        kind: 'item',
        key: 'copy',
        label: fr ? 'Copier le titre' : 'Copy title',
        icon: <Copy size={14} />,
        onSelect: () => {
          void copyText(headline).then((ok) =>
            notify({
              tone: ok ? 'success' : 'danger',
              title: ok ? (fr ? 'Titre copié' : 'Title copied') : (fr ? 'Copie impossible' : 'Copy failed'),
            }),
          );
        },
      },
      ...(proposal.sessionId
        ? [{
            kind: 'item' as const,
            key: 'session',
            label: fr ? 'Ouvrir la session source' : 'Open source session',
            icon: <MessageSquare size={14} />,
            onSelect: () => navigate(paths.agents(proposal.sessionId)),
          }]
        : []),
      { kind: 'separator', key: 'sep-dismiss' },
      {
        kind: 'item',
        key: 'dismiss',
        label: fr ? 'Ignorer définitivement' : 'Dismiss permanently',
        icon: <Trash2 size={14} />,
        danger: true,
        onSelect: () => void act(proposal, 'dismiss', headline),
      },
    ];
    return (
      <ActionMenu
        anchor={rowMenu.anchor}
        align="start"
        label={headline}
        onClose={() => setRowMenu(null)}
        entries={entries}
      />
    );
  })() : null;

  // Compact collapsible ribbon on Work (List / Board / To-dos / Asked / Agents / Overview)
  if (isRibbon) {
    return (
      <section
        className={`kickoff-ribbon${expanded ? ' is-open' : ''}`}
        data-kickoff-surface="work"
        data-kickoff-mode="ribbon"
        data-kickoff-expanded={expanded ? 'true' : 'false'}
        aria-label={heading}
      >
        <div className="kickoff-ribbon__bar">
          <button
            type="button"
            className="kickoff-ribbon__trigger"
            aria-expanded={expanded}
            data-kickoff-toggle
            onClick={toggleRibbon}
          >
            <Sparkles size={15} aria-hidden="true" className="kickoff-strip__icon" />
            <span className="kickoff-ribbon__label">{ribbonLabel}</span>
            <span className="kickoff-strip__count">
              {scopeProjectName && scopedCount < proposals.length ? `${scopedCount}/${proposals.length}` : proposals.length}
            </span>
            {!expanded && leadProposal && leadFormatted && (
              <span className="kickoff-ribbon__teaser">
                {leadProposal.projectRef && <span className="kickoff-ribbon__proj">{leadProposal.projectRef}</span>}
                <span className="kickoff-ribbon__headline">{leadFormatted.headline}</span>
              </span>
            )}
          </button>
          <div className="kickoff-ribbon__controls">
            {resource.data?.editionDate && expanded && (
              <span className="kickoff-strip__edition">
                {fr ? `Édition ${resource.data.editionDate}` : `Edition ${resource.data.editionDate}`}
              </span>
            )}
            <button
              type="button"
              className="kickoff-ribbon__btn"
              aria-expanded={expanded}
              onClick={toggleRibbon}
            >
              <span>
                {expanded
                  ? (fr ? 'Réduire' : 'Collapse')
                  : (fr ? `Voir (${visible.length})` : `Review (${visible.length})`)}
              </span>
              {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
            </button>
            {onOpenFull && (
              <button
                type="button"
                className="kickoff-ribbon__btn kickoff-ribbon__btn--open"
                data-kickoff-open-tab
                onClick={onOpenFull}
              >
                <span>{fr ? 'Tout ouvrir' : 'Open tab'}</span>
                <ArrowUpRight size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {showPromotedBanner && recentPromoted && (
          <div className="kickoff-strip__promoted" role="status">
            <span>
              {fr ? 'Ticket créé : ' : 'Created ticket: '}
              <strong>{recentPromoted.title}</strong>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
              {recentPromoted.ticketId && (
                <button
                  type="button"
                  className="trun-link-btn"
                  onClick={() =>
                    void launchExisting({
                      ticketId: recentPromoted.ticketId!,
                      title: recentPromoted.title,
                      body: recentPromoted.summary ?? '',
                      projectName: recentPromoted.projectRef ?? null,
                    })
                  }
                >
                  <Play size={12} style={{ verticalAlign: '-1px', marginRight: '4px' }} />
                  {fr ? 'Lancer avec un agent' : 'Run with agent'}
                </button>
              )}
              <Link className="kickoff-strip__open" to={recentPromoted.url}>
                {fr ? 'Ouvrir le ticket' : 'Open work item'}
                <ArrowUpRight size={14} aria-hidden="true" />
              </Link>
            </span>
          </div>
        )}

        {expanded && visible.length > 0 && (
          <div className="kickoff-tray">
            <ul className="kickoff-list kickoff-list--compact">
              {ordered.map((proposal) => renderProposalRow(proposal, true))}
            </ul>
          </div>
        )}

        {expanded && hiddenPrivateCount > 0 && (
          <p className="kickoff-strip__private">
            {fr
              ? `${hiddenPrivateCount} ${hiddenPrivateCount === 1 ? 'piste privée masquée' : 'pistes privées masquées'} (${t.privacy.conversation}).`
              : `${hiddenPrivateCount} private ${hiddenPrivateCount === 1 ? 'proposal hidden' : 'proposals hidden'}.`}
          </p>
        )}
        {contextMenu}
        <RunTicketSheet
          draft={runProposal?.draft ?? runExistingDraft}
          onClose={() => {
            setRunProposal(null);
            setRunExistingDraft(null);
          }}
          onCreateTicket={
            runProposal
              ? async () => {
                  const res = await api.kickoffPromote(runProposal.proposal.id, {
                    requestId: requestId(),
                    expectedRevision: runProposal.proposal.revision,
                  });
                  if (!res.ticketId) throw new Error('Ticket promotion returned no ID.');
                  return { ticketId: res.ticketId, title: runProposal.draft.title };
                }
              : undefined
          }
          onDispatched={() => {
            resource.reload();
            void afterMutation();
            onMutated?.();
          }}
        />
      </section>
    );
  }

  // Horizontal scrollable carousel on Today (never a vertical wall of 8+ rows!)
  if (effectiveMode === 'carousel') {
    const scrollRail = (delta: number) => {
      railRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
    };
    return (
      <section
        className="today-card kickoff-carousel"
        data-kickoff-surface={surface}
        data-kickoff-mode="carousel"
        data-testid="today-kickoff-carousel"
        aria-label={heading}
      >
        <header className="today-card__head kickoff-carousel__head">
          <div className="today-card__title-group">
            <Sparkles size={15} aria-hidden="true" className="kickoff-strip__icon" />
            <h2 className="today-card__title">{heading}</h2>
            <span className="today-pill today-pill--muted">{visible.length}</span>
          </div>
          <div className="kickoff-carousel__nav">
            <button
              type="button"
              className="kickoff-carousel__arrow"
              aria-label={fr ? 'Pistes précédentes' : 'Previous leads'}
              onClick={() => scrollRail(-356)}
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="kickoff-carousel__arrow"
              aria-label={fr ? 'Pistes suivantes' : 'Next leads'}
              onClick={() => scrollRail(356)}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        {showPromotedBanner && recentPromoted && (
          <div className="kickoff-strip__promoted" role="status">
            <span>
              {fr ? 'Ticket créé : ' : 'Created ticket: '}
              <strong>{recentPromoted.title}</strong>
            </span>
            <Link className="kickoff-strip__open" to={recentPromoted.url}>
              {fr ? 'Ouvrir le ticket' : 'Open work item'}
              <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          </div>
        )}

        {visible.length > 0 && (
          <ul ref={railRef} className="kickoff-carousel__track" data-testid="kickoff-carousel-track">
            {visible.map((proposal) => renderProposalRow(proposal, true))}
          </ul>
        )}

        {hiddenPrivateCount > 0 && (
          <p className="kickoff-strip__private">
            {fr
              ? `${hiddenPrivateCount} ${hiddenPrivateCount === 1 ? 'piste privée masquée' : 'pistes privées masquées'} (${t.privacy.conversation}).`
              : `${hiddenPrivateCount} private ${hiddenPrivateCount === 1 ? 'proposal hidden' : 'proposals hidden'}.`}
          </p>
        )}

        {contextMenu}
        <RunTicketSheet
          draft={runProposal?.draft ?? runExistingDraft}
          onClose={() => {
            setRunProposal(null);
            setRunExistingDraft(null);
          }}
          onCreateTicket={
            runProposal
              ? async () => {
                  const res = await api.kickoffPromote(runProposal.proposal.id, {
                    requestId: requestId(),
                    expectedRevision: runProposal.proposal.revision,
                  });
                  if (!res.ticketId) throw new Error('Ticket promotion returned no ID.');
                  return { ticketId: res.ticketId, title: runProposal.draft.title };
                }
              : undefined
          }
          onDispatched={() => {
            resource.reload();
            void afterMutation();
            onMutated?.();
          }}
        />
      </section>
    );
  }

  // Full dedicated Suggestions view (Work › Suggestions tab) or Today Morning Kickoff
  const listItems = surface === 'work' ? filtered : visible;
  return (
    <section
      className={`kickoff-strip kickoff-strip--${surface}${effectiveMode === 'full' && surface === 'work' ? ' kickoff-strip--full' : ''}`}
      data-kickoff-surface={surface}
      data-kickoff-mode={effectiveMode}
      aria-label={heading}
    >
      <header className="kickoff-strip__head">
        <div className="kickoff-strip__title-row">
          <Sparkles size={16} aria-hidden="true" className="kickoff-strip__icon" />
          <h2>{heading}</h2>
          <span className="kickoff-strip__count">{proposals.length}</span>
        </div>
        {resource.data?.editionDate && (
          <span className="kickoff-strip__edition">
            {fr ? `Édition ${resource.data.editionDate}` : `Edition ${resource.data.editionDate}`}
          </span>
        )}
      </header>

      {surface === 'work' && visible.length > 0 && (
        <div className="kickoff-filters" role="toolbar" aria-label={fr ? 'Filtrer les conseils' : 'Filter suggestions'}>
          <div className="kickoff-filter-group">
            <button
              type="button"
              className={`kickoff-fchip${kindFilter === 'all' ? ' is-on' : ''}`}
              aria-pressed={kindFilter === 'all'}
              onClick={() => setKindFilter('all')}
            >
              {fr ? 'Tout' : 'All'} <span>{visible.length}</span>
            </button>
            {KIND_ORDER.filter((k) => (kindCounts.get(k) ?? 0) > 0).map((k) => (
              <button
                key={k}
                type="button"
                className={`kickoff-fchip${kindFilter === k ? ' is-on' : ''}`}
                aria-pressed={kindFilter === k}
                onClick={() => setKindFilter(kindFilter === k ? 'all' : k)}
              >
                {fr ? KIND_LABELS[k].fr : KIND_LABELS[k].en} <span>{kindCounts.get(k)}</span>
              </button>
            ))}
          </div>
          {projectRefs.length > 1 && (
            <div className="kickoff-filter-group">
              <button
                type="button"
                className={`kickoff-fchip${projectFilter === 'all' ? ' is-on' : ''}`}
                aria-pressed={projectFilter === 'all'}
                onClick={() => setProjectFilter('all')}
              >
                {fr ? 'Tous projets' : 'All projects'}
              </button>
              {projectRefs.map((ref) => (
                <button
                  key={ref}
                  type="button"
                  className={`kickoff-fchip${projectFilter === ref ? ' is-on' : ''}`}
                  aria-pressed={projectFilter === ref}
                  onClick={() => setProjectFilter(projectFilter === ref ? 'all' : ref)}
                >
                  {ref}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {showPromotedBanner && recentPromoted && (
        <div className="kickoff-strip__promoted" role="status">
          <span>
            {fr ? 'Ticket créé : ' : 'Created ticket: '}
            <strong>{recentPromoted.title}</strong>
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
            {recentPromoted.ticketId && (
              <button
                type="button"
                className="trun-link-btn"
                onClick={() =>
                  void launchExisting({
                    ticketId: recentPromoted.ticketId!,
                    title: recentPromoted.title,
                    body: recentPromoted.summary ?? '',
                    projectName: recentPromoted.projectRef ?? null,
                  })
                }
              >
                <Play size={12} style={{ verticalAlign: '-1px', marginRight: '4px' }} />
                {fr ? 'Lancer avec un agent' : 'Run with agent'}
              </button>
            )}
            <Link className="kickoff-strip__open" to={recentPromoted.url}>
              {fr ? 'Ouvrir le ticket' : 'Open work item'}
              <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          </span>
        </div>
      )}

      {listItems.length > 0 ? (
        <ul className="kickoff-list">
          {listItems.map((proposal) => renderProposalRow(proposal, false))}
        </ul>
      ) : surface === 'work' ? (
        <div className="kickoff-empty">
          <p>
            {proposals.length === 0
              ? (fr ? 'Aucun conseil de ticket en attente. Les découvertes des agents apparaîtront ici.' : 'No ticket suggestions pending. Agent discoveries will appear here.')
              : (fr ? 'Aucun conseil ne correspond à ce filtre.' : 'No suggestions match this filter.')}
          </p>
        </div>
      ) : null}

      {hiddenPrivateCount > 0 && (
        <p className="kickoff-strip__private">
          {fr
            ? `${hiddenPrivateCount} ${hiddenPrivateCount === 1 ? 'piste privée masquée' : 'pistes privées masquées'} (${t.privacy.conversation}).`
            : `${hiddenPrivateCount} private ${hiddenPrivateCount === 1 ? 'proposal hidden' : 'proposals hidden'}.`}
        </p>
      )}
      {contextMenu}
      <RunTicketSheet
        draft={runProposal?.draft ?? runExistingDraft}
        onClose={() => {
          setRunProposal(null);
          setRunExistingDraft(null);
        }}
        onCreateTicket={
          runProposal
            ? async () => {
                const res = await api.kickoffPromote(runProposal.proposal.id, {
                  requestId: requestId(),
                  expectedRevision: runProposal.proposal.revision,
                });
                if (!res.ticketId) throw new Error('Ticket promotion returned no ID.');
                return { ticketId: res.ticketId, title: runProposal.draft.title };
              }
            : undefined
        }
        onDispatched={() => {
          resource.reload();
          void afterMutation();
          onMutated?.();
        }}
      />
    </section>
  );
}
