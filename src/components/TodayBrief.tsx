import { useEffect, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  GraduationCap,
  History,
  Newspaper,
  Radio,
  RefreshCw,
  Sparkles,
  Table2,
} from 'lucide-react';
import { usePrivateRow } from '../lib/todayPrivacy';
import type { WorkTopic } from '../../shared/work-brief';
import type { FeedbackReviewToday } from '../../shared/feedback-review';
import type { ResumeItem } from '../../shared/today-left';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useResource, useVisibleInterval } from '../lib/hooks';
import { isObserver } from '../lib/uiTelemetry';
import { requestId } from '../lib/uuid';
import { Link, paths } from '../router';
import { briefLead, earlierEdition, editionFor, isRunning, pick, useBriefing, useCatchUp } from '../lib/briefing';
import { firstSentence, plainLinks } from '../lib/cardGroups';
import {
  earlierWorkEdition,
  hasRecall,
  hasText,
  isEditionRunning,
  orderedTopics,
  useWorkBrief,
  useWorkBriefPreview,
  useWorkCatchUp,
  workEditionFor,
  workText,
} from '../lib/workBrief';
import { cleanRecallTopics, type CleanRecallItem } from '../lib/todayRecallFilter';

/*
 * Today's Daily Command Strip + quiet brief sections:
 * - Morning Brief & Live Intelligence Radar (always visible, falls back to latest edition + 1-click Refresh)
 * - Yesterday's Work Recall (always visible, falls back to latest recall / recent activity + 1-click Generate)
 * - Tonight's 30-Min Learning Block (links straight to /learn with readiness & signal summary)
 */

interface IntelRadarItemPreview {
  id: string;
  title: string;
  sourceName?: string;
  source?: string;
  importance?: 'breaking' | 'high' | 'normal';
  whyItMatters?: string | null;
  launchPlaybookTakeaway?: string | null;
  insight?: {
    whyItMatters?: string | null;
    launchPlaybookTakeaway?: string | null;
    concreteAction?: string | null;
  } | null;
}

export function intelRadarTakeaway(item: IntelRadarItemPreview): string | null {
  return (
    item.insight?.launchPlaybookTakeaway ??
    item.insight?.whyItMatters ??
    item.launchPlaybookTakeaway ??
    item.whyItMatters ??
    item.sourceName ??
    item.source ??
    null
  );
}

interface IntelRadarSnapshot {
  items?: IntelRadarItemPreview[];
  breaking?: IntelRadarItemPreview[];
  lastScannedAt?: string | null;
}

export interface EveningBlockPreview {
  date?: string;
  status?: string;
  durationMinutes?: number;
  totalQuestions?: number;
  answeredCount?: number;
  questions?: Array<{ id: string; rating?: string | null; userAnswer?: string | null }>;
  signals?: {
    youtube?: number;
    chats?: number;
    work?: number;
    readings?: number;
    carryover?: number;
  };
  streakDays?: number;
  scheduledTime?: string;
}

/** Normalizes Track 4's `GET /api/evening-block/today` payload (`{ today, scheduledTime, streakDays, block, previewCounts }`) and flat payloads. */
export function normalizeEveningBlockPayload(raw: Record<string, unknown> | null | undefined): EveningBlockPreview | null {
  if (!raw || typeof raw !== 'object') return null;
  const block =
    raw.block && typeof raw.block === 'object' ? (raw.block as Record<string, unknown>) : null;
  const digest =
    block?.digest && typeof block.digest === 'object' ? (block.digest as Record<string, unknown>) : null;
  const rawSignals =
    (digest?.signalCounts && typeof digest.signalCounts === 'object'
      ? (digest.signalCounts as Record<string, unknown>)
      : null) ??
    (block?.counts && typeof block.counts === 'object' ? (block.counts as Record<string, unknown>) : null) ??
    (raw.previewCounts && typeof raw.previewCounts === 'object' ? (raw.previewCounts as Record<string, unknown>) : null) ??
    (raw.signals && typeof raw.signals === 'object' ? (raw.signals as Record<string, unknown>) : null);
  const normalizedSignals: EveningBlockPreview['signals'] = rawSignals
    ? {
        youtube: typeof rawSignals.youtube === 'number' ? rawSignals.youtube : 0,
        chats:
          typeof rawSignals.chats === 'number'
            ? rawSignals.chats
            : typeof rawSignals.chat === 'number'
              ? rawSignals.chat
              : 0,
        work: typeof rawSignals.work === 'number' ? rawSignals.work : 0,
        readings:
          typeof rawSignals.readings === 'number'
            ? rawSignals.readings
            : typeof rawSignals.reading === 'number'
              ? rawSignals.reading
              : 0,
        ...(typeof rawSignals.carryover === 'number'
          ? { carryover: rawSignals.carryover }
          : typeof rawSignals.review === 'number'
            ? { carryover: rawSignals.review }
            : {}),
      }
    : undefined;

  const questions = Array.isArray(block?.questions)
    ? (block!.questions as EveningBlockPreview['questions'])
    : Array.isArray(raw.questions)
      ? (raw.questions as EveningBlockPreview['questions'])
      : undefined;

  const totalQuestions =
    typeof block?.totalQuestions === 'number'
      ? block.totalQuestions
      : typeof raw.totalQuestions === 'number'
        ? raw.totalQuestions
        : questions?.length;

  const answeredCount =
    typeof block?.answeredCount === 'number'
      ? block.answeredCount
      : typeof raw.answeredCount === 'number'
        ? raw.answeredCount
        : questions?.filter((q) => Boolean(q.rating || q.userAnswer?.trim())).length;

  return {
    date:
      typeof block?.date === 'string'
        ? block.date
        : typeof raw.date === 'string'
          ? raw.date
          : typeof raw.today === 'string'
            ? raw.today
            : undefined,
    status:
      typeof block?.status === 'string'
        ? block.status
        : typeof raw.status === 'string'
          ? raw.status
          : block
            ? 'ready'
            : undefined,
    durationMinutes:
      typeof block?.totalMinutes === 'number'
        ? block.totalMinutes
        : typeof raw.durationMinutes === 'number'
          ? raw.durationMinutes
          : 30,
    totalQuestions,
    answeredCount,
    questions,
    signals: normalizedSignals,
    streakDays: typeof raw.streakDays === 'number' ? raw.streakDays : undefined,
    scheduledTime: typeof raw.scheduledTime === 'string' ? raw.scheduledTime : undefined,
  };
}

/** One sentence of a work summary, as plain words. */
function WorkLine({ value, className }: { value: Parameters<typeof workText>[0]; className?: string }) {
  const { locale } = useI18n();
  const { children, lang } = workText(value, locale);
  return <span className={className} lang={lang}>{firstSentence(plainLinks(String(children ?? '')), 200)}</span>;
}

const TOPICS_SHOWN = 3;
/** What happened yesterday: the topics that matter, each with its next step. */
export function YesterdaySection() {
  const resource = useWorkBriefPreview();
  useWorkCatchUp(resource.data, resource.reload);
  const { t } = useI18n();
  const B = t.today.brief;
  const edition = resource.data?.edition ?? null;
  const topics = edition ? orderedTopics(edition).map(entry => entry.topic).filter(topic => hasText(topic.title)).slice(0, TOPICS_SHOWN) : [];
  return (
    <section className="tbrief__part" aria-labelledby="h-yesterday">
      <h2 id="h-yesterday" className="tbrief__label">{B.yesterday}<Link to={paths.workBrief()} className="block__more">{B.all}<ArrowRight size={13} aria-hidden="true" /></Link></h2>
      {topics.length === 0 ? <p className="tbrief__empty">{resource.data ? B.yesterdayEmpty : B.loading}</p> : (
        <ul className="tbrief__news">
          {topics.map(topic => <TopicRow key={topic.id} topic={topic} />)}
        </ul>
      )}
    </section>
  );
}

/** One topic of the recall. On Today, a topic that names the private topic reads "Private topic" (lib/todayPrivacy). */
function TopicRow({ topic }: { topic: WorkTopic }) {
  const { t } = useI18n();
  const { masked } = usePrivateRow([topic.title, topic.summary, topic.outcomes, topic.nextStep, topic.decisions, topic.id]);
  if (masked) return <li><Link to={paths.workBrief()} className="tbrief__news-row is-private"><span className="tbrief__title tv2__private">{t.today.v2.privateTopic}</span></Link></li>;
  return (
    <li>
      <Link to={paths.workBrief(null, topic.id)} className="tbrief__news-row">
        <WorkLine className="tbrief__title" value={topic.title} />
        <WorkLine className="tbrief__line" value={topic.outcomes.find(hasText) ?? topic.summary} />
      </Link>
    </li>
  );
}

const STORIES_SHOWN = 3;
/** While he slept: the morning brief's first stories (falls back to latest available edition if today's is missing). */
export function NightSection() {
  const resource = useBriefing(null, 120_000);
  useCatchUp(resource.data, resource.reload);
  const { t, locale } = useI18n();
  const B = t.today.brief;
  const todayEdition = resource.data ? editionFor(resource.data, resource.data.today) : null;
  const edition = todayEdition?.brief ? todayEdition : (resource.data ? earlierEdition(resource.data, resource.data.today) : null);
  const stories = edition?.brief?.stories.slice(0, STORIES_SHOWN) ?? [];
  const lead = edition?.brief ? briefLead(edition.brief, locale) : null;
  return (
    <section className="tbrief__part" aria-labelledby="h-night">
      <h2 id="h-night" className="tbrief__label">{B.night}<Link to={paths.briefing()} className="block__more">{B.all}<ArrowRight size={13} aria-hidden="true" /></Link></h2>
      {stories.length === 0 ? <p className="tbrief__empty">{resource.data ? B.nightEmpty : B.loading}</p> : <>
        {lead && <Lead text={lead} />}
        <ul className="tbrief__news">
          {stories.map((story, index) => <StoryRow key={index} headline={pick(story.headline, locale)} why={pick(story.whyItMatters, locale)} />)}
        </ul>
      </>}
    </section>
  );
}

function Lead({ text }: { text: string }) {
  const { masked } = usePrivateRow([text]);
  return masked ? null : <p className="tbrief__lead">{firstSentence(text, 220)}</p>;
}

function StoryRow({ headline, why }: { headline: string; why: string }) {
  const { t } = useI18n();
  const { masked } = usePrivateRow([headline, why]);
  return (
    <li>
      <Link to={paths.briefing()} className={`tbrief__news-row${masked ? ' is-private' : ''}`}>
        <span className={`tbrief__title${masked ? ' tv2__private' : ''}`}>{masked ? t.today.v2.privateStory : headline}</span>
        {!masked && <span className="tbrief__line">{firstSentence(why, 160)}</span>}
      </Link>
    </li>
  );
}

/** Command strip story row respecting privacy masking. */
function CmdStoryItem({ headline, sub, to }: { headline: string; sub?: string | null; to: string }) {
  const { t } = useI18n();
  const { masked } = usePrivateRow([headline, sub]);
  return (
    <li>
      <Link to={to} className="today-briefs__item">
        <span className="today-briefs__item-title">{masked ? t.today.v2.privateStory : headline}</span>
        {!masked && sub ? <span className="today-briefs__item-sub">{firstSentence(sub, 105)}</span> : null}
      </Link>
    </li>
  );
}

/** Command strip work recall topic row respecting privacy masking & prompt filtering. */
function CmdTopicItem({ item }: { item: CleanRecallItem }) {
  const { t } = useI18n();
  const { topic, title, subtitle } = item;
  const { masked } = usePrivateRow([topic.title, topic.summary, topic.outcomes, topic.nextStep, topic.decisions, topic.id]);
  return (
    <li>
      <Link to={masked ? paths.workBrief() : paths.workBrief(null, topic.id)} className="today-briefs__item">
        <span className="today-briefs__item-title">{masked ? t.today.v2.privateTopic : title}</span>
        {!masked && subtitle ? <span className="today-briefs__item-sub">{subtitle}</span> : null}
      </Link>
    </li>
  );
}

export interface TodayCommandStripProps {
  resume?: ResumeItem | null;
  doneCount?: number;
  activeAgentCount?: number;
}

type BriefTab = 'brief' | 'yesterday' | 'evening';

/**
 * Unified, calm 3-tab Daily Briefings & Learning card for the Today right rail (~240px tall):
 * 1. Morning Brief & Live Intelligence Radar (latest edition + 1-click Refresh)
 * 2. Yesterday's Work Recall (filters raw system prompts + 1-click Generate)
 * 3. Tonight's 30-Min Learning Block (direct link to /apprendre with readiness & signals)
 */
export function TodayCommandStrip({
  resume = null,
  doneCount = 0,
  activeAgentCount = 0,
}: TodayCommandStripProps) {
  const { t, locale, f } = useI18n();
  const fr = locale === 'fr';
  const r = t.todayPage.redesign;
  const observer = isObserver();
  const [tab, setTab] = useState<BriefTab>('brief');

  // 1. Morning Brief + Live Radar
  const briefing = useBriefing(null, 120_000);
  useCatchUp(briefing.data, briefing.reload);
  const radar = useResource<IntelRadarSnapshot | null>('today:intel-radar', async (_, signal) => {
    try {
      const res = await fetch('/api/intel/radar?limit=4', {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as IntelRadarSnapshot;
    } catch {
      return null;
    }
  });
  useVisibleInterval(radar.refresh, 180_000);

  // 2. Yesterday's Work Recall
  const workBrief = useWorkBrief(null, 120_000);
  useWorkCatchUp(workBrief.data, workBrief.reload);

  // 3. Tonight's 30-Min Learning Block (Track 4 endpoint with fallback to legacy night-block)
  const eveningBlock = useResource<EveningBlockPreview | null>('today:evening-block', async (_, signal) => {
    if (!isObserver()) {
      try {
        const res = await fetch('/api/evening-block/today', {
          headers: { Accept: 'application/json' },
          credentials: 'same-origin',
          signal,
        });
        if (res.ok) {
          const raw = (await res.json()) as Record<string, unknown>;
          return normalizeEveningBlockPayload(raw);
        }
      } catch {
        // fall back to legacy night-block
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
  useVisibleInterval(eveningBlock.refresh, 180_000);

  const [refreshingBrief, setRefreshingBrief] = useState(false);
  const [briefNotice, setBriefNotice] = useState<string | null>(null);
  const [generatingRecall, setGeneratingRecall] = useState(false);
  const [recallNotice, setRecallNotice] = useState<string | null>(null);

  const { masked: resumeMasked } = usePrivateRow([resume?.title, resume?.project?.title]);

  // Resolve Morning Brief edition (today -> earlier fallback)
  const briefData = briefing.data;
  const todayBriefEdition = briefData ? editionFor(briefData, briefData.today) : null;
  const fallbackBriefEdition = briefData ? earlierEdition(briefData, briefData.today) : null;
  const activeBriefEdition = todayBriefEdition?.brief ? todayBriefEdition : fallbackBriefEdition;
  const briefRunningNow = briefData ? isRunning(briefData, todayBriefEdition) : false;
  const briefStories = activeBriefEdition?.brief?.stories.slice(0, 2) ?? [];
  const briefLeadText = activeBriefEdition?.brief ? briefLead(activeBriefEdition.brief, locale) : null;
  const radarItems = (radar.data?.breaking?.length ? radar.data.breaking : radar.data?.items ?? []).slice(0, 2);

  const briefBadge = briefRunningNow
    ? { tone: 'muted' as const, label: fr ? 'Actualisation…' : 'Refreshing…' }
    : todayBriefEdition?.brief
      ? { tone: 'ok' as const, label: fr ? 'Prêt' : 'Ready' }
      : radarItems.length > 0
        ? { tone: 'muted' as const, label: fr ? 'Radar' : 'Live radar' }
        : fallbackBriefEdition
          ? { tone: 'muted' as const, label: f.longDay(fallbackBriefEdition.date) }
          : { tone: 'muted' as const, label: fr ? 'À actualiser' : 'Needs refresh' };

  // Resolve Yesterday's Work Recall edition (today -> earlier fallback), filtering out raw system prompts
  const recallData = workBrief.data;
  const todayRecallEdition = recallData ? workEditionFor(recallData, recallData.today) : null;
  const fallbackRecallEdition = recallData ? earlierWorkEdition(recallData, recallData.today) : null;
  const activeRecallEdition = hasRecall(todayRecallEdition) ? todayRecallEdition : fallbackRecallEdition;
  const recallRunningNow = Boolean(isEditionRunning(todayRecallEdition) || recallData?.running);
  const allCleanRecallTopics = activeRecallEdition
    ? cleanRecallTopics(
        orderedTopics(activeRecallEdition).map((e) => e.topic),
        locale,
      )
    : [];
  const recallTopics = allCleanRecallTopics.slice(0, 3);

  const recallBadge = recallRunningNow
    ? { tone: 'muted' as const, label: fr ? 'Génération…' : 'Generating…' }
    : allCleanRecallTopics.length > 0
      ? {
          tone: 'ok' as const,
          label: fr
            ? `${allCleanRecallTopics.length} sujet${allCleanRecallTopics.length > 1 ? 's' : ''}`
            : `${allCleanRecallTopics.length} topic${allCleanRecallTopics.length > 1 ? 's' : ''}`,
        }
      : fallbackRecallEdition
        ? { tone: 'muted' as const, label: f.longDay(fallbackRecallEdition.date) }
        : { tone: 'muted' as const, label: fr ? 'Non généré' : 'Not generated' };

  // Resolve Tonight's 30-Min Learning Block
  const quiz = eveningBlock.data;
  const totalQ = quiz?.totalQuestions ?? quiz?.questions?.length ?? 0;
  const answeredQ =
    quiz?.answeredCount ??
    quiz?.questions?.filter((q) => Boolean(q.rating || q.userAnswer?.trim())).length ??
    0;
  const quizDone = Boolean(quiz && (quiz.status === 'completed' || quiz.status === 'complete' || (totalQ > 0 && answeredQ >= totalQ)));
  const quizInProgress = Boolean(quiz && !quizDone && answeredQ > 0 && (totalQ === 0 || answeredQ < totalQ));
  const quizReady = Boolean(quiz && (quiz.status === 'ready' || quiz.status === 'open' || quiz.status === 'in_progress' || totalQ > 0));
  const scheduledLabel = quiz?.scheduledTime || '18:30';
  const quizBadge = quizDone
    ? { tone: 'ok' as const, label: fr ? 'Terminé' : 'Done' }
    : quizInProgress
      ? { tone: 'accent' as const, label: `${answeredQ}/${totalQ || 12}` }
      : quizReady
        ? { tone: 'ok' as const, label: fr ? `Prêt · ${totalQ || 12} Qs` : `Ready · ${totalQ || 12} Qs` }
        : { tone: 'muted' as const, label: scheduledLabel };

  async function handleRefreshBrief() {
    if (observer || refreshingBrief) return;
    setRefreshingBrief(true);
    setBriefNotice(null);
    try {
      const [briefRes] = await Promise.allSettled([
        api.briefingRun(requestId(), 'manual'),
        fetch('/api/intel/scan', {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
          credentials: 'same-origin',
          body: JSON.stringify({}),
        }),
      ]);
      if (briefRes.status === 'fulfilled') {
        setBriefNotice(
          briefRes.value.accepted || briefRes.value.reason === 'running'
            ? fr ? 'Actualisation du Morning Brief lancée.' : 'Morning Brief refresh started.'
            : fr ? 'Brief déjà à jour.' : 'Brief is up to date.',
        );
      } else {
        setBriefNotice(fr ? 'Scan lancé en arrière-plan.' : 'Background refresh requested.');
      }
      briefing.reload();
      radar.reload();
    } finally {
      setRefreshingBrief(false);
    }
  }

  async function handleGenerateRecall() {
    if (observer || generatingRecall) return;
    setGeneratingRecall(true);
    setRecallNotice(null);
    try {
      const receipt = await api.workBriefRun(requestId(), 'manual');
      setRecallNotice(
        receipt.accepted || receipt.reason === 'running'
          ? fr ? 'Génération de la reprise d’hier lancée.' : 'Yesterday’s work recall started.'
          : receipt.reason === 'complete'
            ? fr ? 'Reprise déjà prête.' : 'Recall is already ready.'
            : fr ? 'Demande enregistrée.' : 'Recall request queued.',
      );
      workBrief.reload();
    } catch (error) {
      setRecallNotice(error instanceof Error ? error.message : fr ? 'Échec du lancement.' : 'Could not start recall.');
    } finally {
      setGeneratingRecall(false);
    }
  }

  const tabs: { id: BriefTab; label: string; icon: ReactNode }[] = [
    { id: 'brief', label: r.tabBrief, icon: radarItems.length > 0 ? <Radio size={14} aria-hidden="true" /> : <Newspaper size={14} aria-hidden="true" /> },
    { id: 'yesterday', label: r.tabYesterday, icon: <History size={14} aria-hidden="true" /> },
    { id: 'evening', label: r.tabEvening, icon: <GraduationCap size={14} aria-hidden="true" /> },
  ];

  function onTabKeyDown(event: React.KeyboardEvent, index: number) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    setTab(next.id);
  }

  return (
    <section
      className="today-card today-briefs"
      aria-label={r.briefingsTitle}
      data-testid="today-command-strip"
    >
      <div className="today-briefs__tabs" role="tablist" aria-label={r.briefingsTitle}>
        {tabs.map((item, index) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`today-brief-tab-${item.id}`}
              aria-selected={active}
              aria-controls={`today-brief-panel-${item.id}`}
              tabIndex={active ? 0 : -1}
              className={`today-briefs__tab${active ? ' is-active' : ''}`}
              onClick={() => setTab(item.id)}
              onKeyDown={(e) => onTabKeyDown(e, index)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* 1. Morning Brief & Live Intelligence Radar */}
      <article
        id="today-brief-panel-brief"
        role="tabpanel"
        aria-labelledby="today-brief-tab-brief"
        hidden={tab !== 'brief'}
        className="today-briefs__panel"
        data-testid="today-morning-brief-card"
      >
        <div className="today-briefs__meta-row">
          <span className="today-briefs__heading">{fr ? 'Morning Brief & Radar' : 'Morning Brief & Radar'}</span>
          <span className={`today-pill today-pill--${briefBadge.tone}`}>{briefBadge.label}</span>
        </div>

        {briefStories.length > 0 || radarItems.length > 0 ? (
          <>
            {briefLeadText && briefStories.length > 0 && (
              <p className="today-briefs__lede">{firstSentence(briefLeadText, 120)}</p>
            )}
            <ul className="today-briefs__list">
              {briefStories.slice(0, 2).map((story, i) => (
                <CmdStoryItem
                  key={`b:${i}`}
                  headline={pick(story.headline, locale)}
                  sub={pick(story.whyItMatters, locale)}
                  to={paths.briefing(activeBriefEdition?.date !== briefData?.today ? activeBriefEdition?.date : null)}
                />
              ))}
              {briefStories.length === 0 &&
                radarItems.slice(0, 2).map((item) => (
                  <CmdStoryItem
                    key={`r:${item.id}`}
                    headline={item.title}
                    sub={intelRadarTakeaway(item)}
                    to={paths.briefing()}
                  />
                ))}
            </ul>
          </>
        ) : (
          <p className="today-briefs__lede">
            {fr
              ? 'Le brief du matin n’est pas encore prêt. Actualise pour lancer la collecte.'
              : 'Today’s morning brief has not landed yet. Refresh to collect today’s radar.'}
          </p>
        )}

        {briefNotice && <p className="today-briefs__note" role="status">{briefNotice}</p>}

        <div className="today-briefs__foot">
          <Link to={paths.briefing()} className="today-briefs__open">
            {fr ? 'Ouvrir le Morning Brief' : 'Open Morning Brief'}
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
          {!observer && (
            <button
              type="button"
              className="today-briefs__action"
              data-testid="today-refresh-brief-btn"
              disabled={refreshingBrief || briefRunningNow}
              onClick={() => void handleRefreshBrief()}
            >
              <RefreshCw size={13} aria-hidden="true" className={refreshingBrief || briefRunningNow ? 'spin' : ''} />
              {refreshingBrief || briefRunningNow
                ? fr ? 'En cours…' : 'Refreshing…'
                : fr ? 'Actualiser' : 'Refresh'}
            </button>
          )}
        </div>
      </article>

      {/* 2. Yesterday's Work Recall (system prompts filtered) */}
      <article
        id="today-brief-panel-yesterday"
        role="tabpanel"
        aria-labelledby="today-brief-tab-yesterday"
        hidden={tab !== 'yesterday'}
        className="today-briefs__panel"
        data-testid="today-yesterday-recall-card"
      >
        <div className="today-briefs__meta-row">
          <span className="today-briefs__heading">{fr ? 'Travail d’hier' : "Yesterday's Work Recall"}</span>
          <span className={`today-pill today-pill--${recallBadge.tone}`}>{recallBadge.label}</span>
        </div>

        {recallTopics.length > 0 ? (
          <ul className="today-briefs__list">
            {recallTopics.map((item) => (
              <CmdTopicItem key={item.topic.id} item={item} />
            ))}
          </ul>
        ) : (
          <>
            <p className="today-briefs__lede">
              {fr
                ? 'Aucun sujet lisible enregistré pour hier.'
                : 'No morning recall topics ready for yesterday yet.'}
            </p>
            <ul className="today-briefs__list">
              {resume && !resumeMasked ? (
                <li>
                  <Link to={resume.href ?? paths.workBrief()} className="today-briefs__item">
                    <span className="today-briefs__item-title">{resume.title}</span>
                    {resume.project?.title && <span className="today-briefs__item-sub">{resume.project.title}</span>}
                  </Link>
                </li>
              ) : null}
              <li>
                <Link to={paths.workBriefToday()} className="today-briefs__item">
                  <span className="today-briefs__item-title">
                    {fr
                      ? `Activité : ${doneCount} terminé${doneCount > 1 ? 's' : ''} · ${activeAgentCount} actif${activeAgentCount > 1 ? 's' : ''}`
                      : `Activity: ${doneCount} completed · ${activeAgentCount} active`}
                  </span>
                  <span className="today-briefs__item-sub">
                    {fr ? 'Voir l’activité en direct sur Reprise' : 'Open live activity on Work Recall'}
                  </span>
                </Link>
              </li>
            </ul>
          </>
        )}

        {recallNotice && <p className="today-briefs__note" role="status">{recallNotice}</p>}

        <div className="today-briefs__foot">
          <Link to={paths.workBrief()} className="today-briefs__open">
            {fr ? 'Ouvrir la reprise' : 'Open Recall'}
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
          {!observer && (
            <button
              type="button"
              className="today-briefs__action"
              data-testid="today-generate-recall-btn"
              disabled={generatingRecall || recallRunningNow}
              onClick={() => void handleGenerateRecall()}
            >
              <Sparkles size={13} aria-hidden="true" />
              {generatingRecall || recallRunningNow
                ? fr ? 'Génération…' : 'Generating…'
                : fr ? 'Générer' : 'Generate'}
            </button>
          )}
        </div>
      </article>

      {/* 3. Tonight's 30-Min Learning Block */}
      <article
        id="today-brief-panel-evening"
        role="tabpanel"
        aria-labelledby="today-brief-tab-evening"
        hidden={tab !== 'evening'}
        className="today-briefs__panel"
        data-testid="today-evening-quiz-card"
      >
        <div className="today-briefs__meta-row">
          <span className="today-briefs__heading">{fr ? 'Bloc du soir · 30 min' : '30-Min Evening Block'}</span>
          <span className={`today-pill today-pill--${quizBadge.tone}`}>{quizBadge.label}</span>
        </div>

        <p className="today-briefs__lede">
          {quizDone
            ? fr
              ? 'Bloc de 30 minutes terminé et planifié en répétition espacée.'
              : 'Today’s 30-minute retrieval block is complete and scheduled for spaced repetition.'
            : fr
              ? 'Quiz en 4 étapes basé sur tes vidéos YouTube, chats, commits et lectures des 24h.'
              : '4-stage retrieval quiz grounded in your last 24h of YouTube, chats, commits, and readings.'}
        </p>

        {quiz?.signals ? (
          <div className="today-briefs__signals">
            <span className="today-pill today-pill--muted">{quiz.signals.youtube ?? 0} YouTube</span>
            <span className="today-pill today-pill--muted">{quiz.signals.chats ?? 0} Chats</span>
            <span className="today-pill today-pill--muted">{quiz.signals.work ?? 0} {fr ? 'Travail' : 'Work'}</span>
            <span className="today-pill today-pill--muted">{quiz.signals.readings ?? 0} {fr ? 'Lectures' : 'Readings'}</span>
          </div>
        ) : (
          <div className="today-briefs__signals">
            <span className="today-pill today-pill--muted">30 min · 4 {fr ? 'étapes' : 'stages'}</span>
            <span className="today-pill today-pill--muted">YouTube · Chats · Work</span>
          </div>
        )}

        <div className="today-briefs__foot">
          <Link to={paths.learn()} className="today-briefs__open" data-testid="today-open-evening-quiz-link">
            {quizDone
              ? fr ? 'Voir le bilan' : 'Review summary'
              : quizInProgress
                ? fr ? 'Reprendre le bloc 30 min' : 'Resume 30-min block'
                : fr ? 'Lancer le bloc 30 min' : 'Start 30-min block'}
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
          {typeof quiz?.streakDays === 'number' && quiz.streakDays > 0 && (
            <span className="today-briefs__note">
              {fr ? `Série : ${quiz.streakDays} j` : `${quiz.streakDays}-day streak`}
            </span>
          )}
        </div>
      </article>
    </section>
  );
}

/** Format an away duration concisely (e.g. "2h 15m away", "45m away", "12h window"). */
export function formatAwayHeader(
  sinceAt: string,
  awayMinutes: number,
  fallbackWindow: boolean,
  clockTime: (iso: string) => string,
  fr: boolean,
): string {
  const clock = clockTime(sinceAt);
  const hours = Math.floor(awayMinutes / 60);
  const mins = awayMinutes % 60;
  const dur =
    hours >= 1
      ? mins >= 10
        ? `${hours}h ${mins}m`
        : `${hours}h`
      : `${Math.max(1, mins)}m`;
  if (fallbackWindow) {
    return fr ? `Depuis ${clock} · dernières ${dur}` : `Since ${clock} · last ${dur}`;
  }
  return fr ? `Depuis ${clock} · absent ${dur}` : `Since ${clock} · ${dur} away`;
}

/**
 * Compact Bottom Daily Briefings strip on Today (ALWAYS below To-Dos, compact Decision strip,
 * and Horizontal Ticket Proposals Carousel):
 * 1. Morning Brief & Radar (links directly to /briefing)
 * 2. Active QCM / Retrieval Quiz (auto-detects today's real published QCM)
 * 3. Native CRM & Collections (links directly to /collections)
 */
export function TodayBottomBriefings() {
  const { locale, f } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();

  // 1. Morning Brief (cached server-side + ETag; no extra duplicate radar/evening-block roundtrips!)
  const briefing = useBriefing(null, 300_000);
  useCatchUp(briefing.data, briefing.reload);

  // 2. Real QCM / Quiz published recently (~300B cached endpoint instead of 520KB catalogue!)
  const qcmRes = useResource('today:qcm', (_, signal) => api.todayQcm(signal));

  // 3. Native CRM & Collections (~1ms SQLite query)
  const collections = useResource('today:collections', (_, signal) => api.collections(signal));

  const [refreshingBrief, setRefreshingBrief] = useState(false);
  const [briefNotice, setBriefNotice] = useState<string | null>(null);

  // Morning Brief state
  const briefData = briefing.data;
  const todayBriefEdition = briefData ? editionFor(briefData, briefData.today) : null;
  const fallbackBriefEdition = briefData ? earlierEdition(briefData, briefData.today) : null;
  const activeBriefEdition = todayBriefEdition?.brief ? todayBriefEdition : fallbackBriefEdition;
  const briefRunningNow = briefData ? isRunning(briefData, todayBriefEdition) : false;
  const briefStories = activeBriefEdition?.brief?.stories.slice(0, 2) ?? [];
  const briefLeadText = activeBriefEdition?.brief ? briefLead(activeBriefEdition.brief, locale) : null;

  const briefBadge = briefRunningNow
    ? { tone: 'muted' as const, label: fr ? 'Actualisation…' : 'Refreshing…' }
    : todayBriefEdition?.brief
      ? { tone: 'ok' as const, label: fr ? 'Prêt' : 'Ready' }
      : fallbackBriefEdition
        ? { tone: 'muted' as const, label: f.longDay(fallbackBriefEdition.date) }
        : { tone: 'muted' as const, label: fr ? 'À actualiser' : 'Needs refresh' };

  // Real published QCM / Quiz detection (already filtered server-side to <= 7 days)
  const localToday = new Date();
  const todayIso = `${localToday.getFullYear()}-${String(localToday.getMonth() + 1).padStart(2, '0')}-${String(localToday.getDate()).padStart(2, '0')}`;
  const recentQcm = qcmRes.data?.qcm
    ? { entry: qcmRes.data.qcm, isToday: qcmRes.data.qcm.at.startsWith(todayIso) }
    : null;

  // Native CRM & Collections list
  const collectionItems = (collections.data?.collections ?? []).slice(0, 3);

  async function handleRefreshBrief() {
    if (observer || refreshingBrief) return;
    setRefreshingBrief(true);
    setBriefNotice(null);
    try {
      const briefRes = await api.briefingRun(requestId(), 'manual').catch(() => null);
      if (briefRes) {
        setBriefNotice(
          briefRes.accepted || briefRes.reason === 'running'
            ? fr ? 'Actualisation lancée.' : 'Refresh started.'
            : fr ? 'Brief déjà à jour.' : 'Brief is up to date.',
        );
      } else {
        setBriefNotice(fr ? 'Actualisation lancée.' : 'Refresh requested.');
      }
      briefing.reload();
    } finally {
      setRefreshingBrief(false);
    }
  }

  return (
    <section
      className="today-bottom-briefings"
      aria-labelledby="today-bottom-briefings-heading"
      data-testid="today-bottom-briefings"
    >
      <div className="today-bottom-briefings__head">
        <h2 id="today-bottom-briefings-heading" className="today-bottom-briefings__title">
          {fr ? 'Briefings & Outils' : 'Daily Briefings & Tools'}
        </h2>
        <Link to={paths.more('custom')} className="today-card__link" data-testid="today-open-more-link">
          {fr ? 'Ouvrir dans Plus' : 'Open in More'}
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>

      <div className="today-bottom-briefings__grid">
        {/* 1. Morning Brief */}
        <article className="today-card today-brief-card" data-testid="today-morning-brief-card">
          <div className="today-briefs__meta-row">
            <span className="today-brief-card__label">
              <Newspaper size={14} aria-hidden="true" />
              <span>Morning Brief</span>
            </span>
            <span className={`today-pill today-pill--${briefBadge.tone}`}>{briefBadge.label}</span>
          </div>

          {briefStories.length > 0 ? (
            <>
              {briefLeadText && (
                <p className="today-briefs__lede">{firstSentence(briefLeadText, 115)}</p>
              )}
              <ul className="today-briefs__list">
                {briefStories.map((story, i) => (
                  <CmdStoryItem
                    key={`b:${i}`}
                    headline={pick(story.headline, locale)}
                    sub={pick(story.whyItMatters, locale)}
                    to={paths.briefing(activeBriefEdition?.date !== briefData?.today ? activeBriefEdition?.date : null)}
                  />
                ))}
              </ul>
            </>
          ) : (
            <p className="today-briefs__lede">
              {fr
                ? 'Ouvre le Morning Brief pour voir ton radar et tes sources du jour.'
                : 'Open Morning Brief to read today’s radar and curated stories.'}
            </p>
          )}

          {briefNotice && <p className="today-briefs__note" role="status">{briefNotice}</p>}

          <div className="today-briefs__foot">
            <Link to={paths.briefing()} className="today-briefs__open">
              {fr ? 'Ouvrir le Morning Brief' : 'Open Morning Brief'}
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
            {!observer && (
              <button
                type="button"
                className="today-briefs__action"
                data-testid="today-refresh-brief-btn"
                disabled={refreshingBrief || briefRunningNow}
                onClick={() => void handleRefreshBrief()}
              >
                <RefreshCw size={13} aria-hidden="true" className={refreshingBrief || briefRunningNow ? 'spin' : ''} />
                {refreshingBrief || briefRunningNow
                  ? fr ? 'En cours…' : 'Refreshing…'
                  : fr ? 'Actualiser' : 'Refresh'}
              </button>
            )}
          </div>
        </article>

        {/* 2. Active QCM / Retrieval Quiz */}
        <article className="today-card today-brief-card" data-testid="today-evening-quiz-card">
          <div className="today-briefs__meta-row">
            <span className="today-brief-card__label">
              <GraduationCap size={14} aria-hidden="true" />
              <span>{recentQcm ? (fr ? 'QCM du jour' : "Today's QCM") : (fr ? 'Apprendre & QCM' : 'Learn & QCM')}</span>
            </span>
            {recentQcm ? (
              <span className="today-pill today-pill--ok">
                {recentQcm.isToday ? (fr ? 'Aujourd’hui' : 'Today') : f.longDay(recentQcm.entry.at.slice(0, 10))}
              </span>
            ) : (
              <span className="today-pill today-pill--muted">Learn</span>
            )}
          </div>

          {recentQcm ? (
            <>
              <p className="today-briefs__lede" style={{ color: 'var(--text)', fontWeight: 500 }}>
                {recentQcm.entry.title}
              </p>
              {recentQcm.entry.summary && (
                <p className="today-briefs__lede">{firstSentence(recentQcm.entry.summary, 130)}</p>
              )}
              {recentQcm.entry.topics && recentQcm.entry.topics.length > 0 && (
                <div className="today-briefs__signals">
                  {recentQcm.entry.topics.slice(0, 4).map((topic) => (
                    <span key={topic} className="today-pill today-pill--muted">{topic}</span>
                  ))}
                </div>
              )}
              <div className="today-briefs__foot">
                <Link to={recentQcm.entry.url} className="today-briefs__open" data-testid="today-open-evening-quiz-link">
                  {fr ? 'Lancer le QCM' : 'Open QCM'}
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
                <Link to={paths.learn()} className="today-briefs__note" style={{ textDecoration: 'none' }}>
                  {fr ? 'Apprendre' : 'Learn'}
                </Link>
              </div>
            </>
          ) : (
            <>
              <p className="today-briefs__lede">
                {fr
                  ? 'Aucun nouveau QCM cette semaine. Reprends tes cours et révisions dans Apprendre.'
                  : 'No new QCM this week. Continue your courses and practice in Learn.'}
              </p>
              <div className="today-briefs__foot">
                <Link to={paths.learn()} className="today-briefs__open" data-testid="today-open-evening-quiz-link">
                  {fr ? 'Ouvrir Apprendre' : 'Open Learn'}
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </div>
            </>
          )}
        </article>

        {/* 3. Native CRM & Collections */}
        <article className="today-card today-brief-card" data-testid="today-collections-card">
          <div className="today-briefs__meta-row">
            <span className="today-brief-card__label">
              <Table2 size={14} aria-hidden="true" />
              <span>CRM & Collections</span>
            </span>
            <span className="today-pill today-pill--muted">
              {collections.data
                ? `${collections.data.collections.length} ${fr ? (collections.data.collections.length > 1 ? 'tables' : 'table') : (collections.data.collections.length === 1 ? 'table' : 'tables')}`
                : '…'}
            </span>
          </div>

          {collectionItems.length > 0 ? (
            <ul className="today-briefs__list">
              {collectionItems.map((col) => (
                <CmdStoryItem
                  key={col.id}
                  headline={col.title}
                  sub={`${col.recordCount} ${fr ? 'lignes' : 'rows'} · ${col.doneCount} ${fr ? 'fait' : 'done'}`}
                  to={paths.collections(col.slug)}
                />
              ))}
            </ul>
          ) : (
            <p className="today-briefs__lede">
              {fr
                ? 'Tables éditables partagées avec tes agents (CRM, co-founders, startups, recrutement).'
                : 'Editable tables shared live with your agents (CRM, co-founders, startups, hiring).'}
            </p>
          )}

          <div className="today-briefs__foot">
            <Link to={paths.collections()} className="today-briefs__open">
              {fr ? 'Ouvrir CRM & Collections' : 'Open CRM & Collections'}
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
        </article>
      </div>
    </section>
  );
}

/** His mail: how many important ones wait. No sender and no subject here: those stay in the mail page. */
export function MailSection() {
  const { t } = useI18n();
  const B = t.today.brief;
  const state = useResource('today:mail', () => api.mailState());
  const data = state.data;
  // The mail store opens after the first read, so a page that came too early reads again.
  useEffect(() => {
    if (!data || data.ready) return;
    const timer = window.setTimeout(state.reload, 1500);
    return () => window.clearTimeout(timer);
  }, [data, state.reload]);
  if (!data?.ready) return null;
  return (
    <section className="tbrief__part" aria-labelledby="h-mail" data-track-ignore>
      <h2 id="h-mail" className="tbrief__label">{B.mail}</h2>
      <p className="tbrief__mail"><Link to={`${paths.inbox()}?tab=mail`}>{!data.accounts ? B.mailNone : data.importantUnread ? B.mailImportant(data.importantUnread) : B.mailQuiet}</Link></p>
    </section>
  );
}

/** A Board link opens in the Board; another one in a new tab. */
function CauseLink({ href, className, children }: { href: string; className: string; children: ReactNode }) {
  let url: URL | null = null;
  try { url = new URL(href, window.location.origin); } catch { url = null; }
  if (url && url.origin === window.location.origin) return <Link to={`${url.pathname}${url.search}${url.hash}`} className={className}>{children}</Link>;
  return <a href={href} className={className} target="_blank" rel="noopener noreferrer">{children}</a>;
}

/**
 * #607: « Hier soir »: what the Skills editor did with his feedback last evening, one plain line per cause with its link.
 * A night it did not review says so in one line, with the items that wait. Nothing to review: nothing shows.
 */
export function EveningFeedbackReview() {
  const { t } = useI18n();
  const E = t.todayPage.evening;
  const resource = useResource('today:feedback-review', (_, signal) => api.feedbackReview(signal));
  useVisibleInterval(resource.refresh, 300_000);
  const review: FeedbackReviewToday | null = resource.data?.review ?? null;
  const { masked } = usePrivateRow([review?.causes.map(cause => cause.line)]);
  if (!review) return null;
  return (
    <section className="night-review night-review--notice evening-review" aria-labelledby="h-evening-review" data-evening-review={review.state}>
      <h2 id="h-evening-review">{E.title}</h2>
      {masked ? <p>{E.private}</p>
        : review.state !== 'reviewed' ? <p className="evening-review__quiet" role="status">{review.state === 'running' ? E.running(review.waiting) : E.notReviewed(review.waiting)}</p>
        : <ul className="evening-review__causes">
          {review.causes.map((cause, index) => {
            const body = <>
              <span className="evening-review__line">{cause.line}</span>
              <span className="evening-review__meta">{E.count(cause.count)} · {E.outcome[cause.outcome]}</span>
            </>;
            return <li key={index}>{cause.link
              ? <CauseLink href={cause.link} className="evening-review__row">{body}<ArrowRight size={14} aria-label={E.open} className="evening-review__go" /></CauseLink>
              : <div className="evening-review__row">{body}</div>}</li>;
          })}
        </ul>}
    </section>
  );
}
