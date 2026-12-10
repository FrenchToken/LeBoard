import { ArrowRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TodayNowItem, TodaySnapshot } from '../../shared/today';
import { api } from '../api';
import { FocusBand } from '../components/FocusBand';
import { InstallBlocked } from '../components/InstallBlocked';
import { MainAgentsLine } from '../components/MainAgents';
import { MorningKickoffStrip } from '../components/MorningKickoffStrip';
import { NightReview } from '../components/NightReview';
import { requestStrings } from '../components/SmallCard';
import { Segmented } from '../components/System';
import { EveningFeedbackReview, TodayBottomBriefings } from '../components/TodayBrief';
import { doneItems, partitionTodayModel, QuietResumeLine, TodayDay } from '../components/TodayLeft';
import { useI18n } from '../i18n';
import { agentName, agentNamesRaw } from '../lib/agents';
import { askerOf } from '../lib/attention';
import { useResource, useVisibleInterval } from '../lib/hooks';
import { usePageView } from '../lib/pageView';
import { usePrivacy } from '../lib/privacy';
import { dayModel } from '../lib/todayDay';
import { privateRow } from '../lib/todayPage';
import { TodayPrivacyProvider } from '../lib/todayPrivacy';
import { mergeTodaySnapshot } from '../lib/todayZones';
import { Link, paths } from '../router';
import { useWorkspace } from '../state/workspace';
import '../styles/focus.css';
import '../styles/plan-page.css';
import '../styles/today-redesign.css';
import '../styles/today-zones.css';
import '../styles/workflow-studio.css';

/**
 * Redesigned Today view (Owner's A-to-Z specification):
 * 1. Calm serif header + quiet date & live pulse pills + List/Agenda toggle
 * 2. Hero #1 above the fold: Today's To-Dos (inline add, timed + untimed + Start/Done) + Up Next Today calendar beside it
 * 3. Compact Needs Your Decision action strip (<= 96px tall, opens straight in Inbox — no 900px inline form!)
 * 4. Horizontal scrollable Ticket Proposals carousel (Morning Kickoff · Harvested leads)
 * 5. Active Today (collapsible agent work) + conditional reviews
 * 6. Bottom Daily Briefings strip (Morning Brief & Radar · While you were away · Tonight's 30-Min Block) + link to /more
 */
export function TodayView() {
  const { t, f, locale } = useI18n();
  const fr = locale === 'fr';
  const z = t.today.zones;
  const m = t.todayPage;
  const d = t.todayPage.day;
  const r = t.todayPage.redesign;
  const [layout, setLayout] = usePageView('master-board:today:view', ['list', 'agenda'], 'list');
  const { snapshot, index } = useWorkspace();
  const privacy = usePrivacy();
  const resource = useResource('today:zones', (_, signal) => api.today(signal));
  const left = useResource('today:left', (_, signal) => api.todayLeft(signal));
  useVisibleInterval(left.refresh, 60_000);
  const [view, setView] = useState<TodaySnapshot | null>(() => resource.data ?? null);
  useVisibleInterval(resource.refresh, 60_000);

  const snapshotKey = snapshot
    ? `${(snapshot.inputRequests ?? []).length}:${(snapshot.inputRequests ?? [])
        .map((req) => `${req.id}:${req.answer?.savedAt ?? ''}:${req.closed ? 1 : 0}`)
        .join(',')}|${snapshot.tickets.length}`
    : null;
  const prevSnapshotKey = useRef(snapshotKey);
  useEffect(() => {
    if (prevSnapshotKey.current === snapshotKey) return;
    prevSnapshotKey.current = snapshotKey;
    resource.refresh();
    left.refresh();
  }, [snapshotKey, resource.refresh, left.refresh]);
  useEffect(() => {
    if (resource.data) setView((previous) => mergeTodaySnapshot(previous, resource.data!));
  }, [resource.data]);

  const reloadAll = () => {
    resource.reload();
    left.reload();
  };

  // Exact open to-do count shared between header pulse pill and Hero card.
  const openTodosCount = useMemo(() => {
    if (!view || !left.data) return null;
    const dayEvents = view.today.available
      ? view.today.events.filter((event) => !event.routine && event.source !== 'routine')
      : [];
    const done = doneItems(view.workBoard?.done ?? [], left.data.items);
    const model = dayModel({
      items: left.data.items,
      done,
      events: dayEvents,
      day: view.today.day,
      now: view.generatedAt,
    });
    return partitionTodayModel(model).openCount;
  }, [view, left.data]);

  if (!view) {
    return (
      <div className="view today-zones today-page">
        <div className="today-page__inner">
          <p role="status">{resource.error ? z.unavailable : z.loading}</p>
          {resource.error && (
            <button type="button" className="btn btn--secondary" onClick={resource.reload}>
              {t.common.retry}
            </button>
          )}
        </div>
      </div>
    );
  }

  const maskedNow = (item: TodayNowItem) => {
    const asker = askerOf(item.request, index.sessions);
    return (
      item.private ||
      (!privacy.reveal &&
        privateRow([requestStrings(item.request), agentNamesRaw(asker), asker?.directory, asker?.project?.name]))
    );
  };
  const shownNow = view.now.items.filter((item) => !maskedNow(item));
  const leadDecision = shownNow[0] ?? null;
  const dayEvents = view.today.available
    ? view.today.events.filter((event) => !event.routine && event.source !== 'routine')
    : [];
  const decisionsCount = view.now.items.length + view.now.more;
  const activeAgentCount = view.agentWork?.length ?? 0;

  // Compact single-bar Needs Your Decision action strip (<= 96px tall; opens straight in Inbox!).
  const decisionsStrip =
    decisionsCount > 0 ? (() => {
      const req = leadDecision?.request ?? null;
      const asker = req ? askerOf(req, index.sessions) : null;
      const askerLabel = asker
        ? agentName(asker)
        : req?.asker?.role
          ? req.asker.role.charAt(0).toUpperCase() + req.asker.role.slice(1)
          : req?.asker?.sessionId?.startsWith('gemini:')
            ? 'Gemini'
            : req?.asker?.sessionId?.startsWith('claude:')
              ? 'Claude'
              : req?.asker?.sessionId?.startsWith('codex:')
                ? 'Codex'
                : null;
      const title = leadDecision
        ? req!.document?.title ?? req!.document?.ask ?? req!.text
        : z.privateQuestion;
      const minutes = leadDecision
        ? leadDecision.minutes ??
          (req!.document?.parts?.length ||
            (leadDecision.needs === 'prediction' ? 2 : leadDecision.choices > 2 ? leadDecision.choices : 1))
        : null;
      const effortText = leadDecision && minutes !== null ? z.effort[leadDecision.needs](leadDecision.choices, minutes) : null;
      const href = req ? paths.inbox(req.id) : view.now.inboxUrl;
      const moreCount = Math.max(0, decisionsCount - 1);

      return (
        <section
          className="today-now-strip"
          data-zone="now"
          data-guide-id="today-now-section"
          data-testid="today-now-strip"
          aria-labelledby="today-now"
        >
          <div className="today-now-strip__main">
            <div className="today-now-strip__kicker">
              <span className="today-dot today-dot--accent" aria-hidden="true" />
              <h2 id="today-now" className="today-now-strip__label">
                {r.decisionsTitle}
              </h2>
              <span className="today-pill today-pill--accent">
                {fr ? `${decisionsCount} en attente` : `${decisionsCount} waiting`}
              </span>
              {askerLabel && <span className="today-now-strip__badge">{askerLabel}</span>}
              {effortText && <span className="today-now-strip__meta">{effortText}</span>}
              {moreCount > 0 && (
                <span className="today-now-strip__meta">
                  {fr ? `· +${moreCount} autre${moreCount > 1 ? 's' : ''}` : `· +${moreCount} more`}
                </span>
              )}
            </div>
            <Link to={href} className="today-now-strip__title">
              {title}
            </Link>
          </div>
          <Link to={href} className="today-now-strip__cta" data-testid="today-now-open-inbox">
            <span>{fr ? 'Ouvrir dans Inbox' : 'Open in Inbox'}</span>
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </section>
      );
    })() : null;

  // Quiet 1-line continue bar only when non-duplicate.
  const resumeItem = left.data?.resume ?? null;
  const resumeDuplicatesDecision =
    resumeItem?.kind === 'card' && view.now.items.some((item) => item.request.id === resumeItem.id);
  const resumeDuplicatesTodo =
    resumeItem?.kind === 'todo' && (left.data?.items ?? []).some((item) => item.id === resumeItem.id);
  const resumeNode =
    resumeItem && !resumeDuplicatesDecision && !resumeDuplicatesTodo ? (
      <QuietResumeLine item={resumeItem} />
    ) : null;

  // Horizontal scrollable Ticket Proposals carousel + conditional evening reviews.
  const extras = (
    <>
      <MorningKickoffStrip surface="today" mode="carousel" onMutated={reloadAll} />
      <NightReview formOnly />
      <EveningFeedbackReview />
    </>
  );

  // Bottom Daily Briefings strip (Morning Brief · While you were away · Tonight's 30-Min Block).
  const bottomBriefings = <TodayBottomBriefings />;

  return (
    <TodayPrivacyProvider>
      <div className={`view view--scroll today today-zones today-page today-layout--${layout}`}>
        <div className="today-page__inner">
          <header className="today-header" data-guide-id="today-header">
            <div className="today-header__left">
              <div className="today-header__title-row">
                <h1 className="today-header__title">{t.nav.today}</h1>
                <span className="today-header__date">
                  {f.longDate(new Date(`${view.today.day}T12:00:00Z`))}
                </span>
              </div>
              <div className="today-header__pulses" aria-label={m.view}>
                {openTodosCount !== null && (
                  <span className="today-pulse today-pulse--neutral">{r.pulseTodos(openTodosCount)}</span>
                )}
                {decisionsCount > 0 && (
                  <a href="#today-now" className="today-pulse today-pulse--accent">
                    <span className="today-dot today-dot--accent" aria-hidden="true" />
                    {r.pulseDecisions(decisionsCount)}
                  </a>
                )}
                {activeAgentCount > 0 && (
                  <a href="#today-active-heading" className="today-pulse today-pulse--live">
                    <span className="today-dot today-dot--live" aria-hidden="true" />
                    {r.pulseAgents(activeAgentCount)}
                  </a>
                )}
              </div>
            </div>
            <Segmented
              label={m.view}
              value={layout}
              onChange={setLayout}
              options={[
                { value: 'list', label: d.list },
                { value: 'agenda', label: d.agenda },
              ]}
            />
          </header>

          <InstallBlocked />

          <TodayDay
            data={left.data ?? null}
            error={!!left.error}
            now={view.generatedAt}
            reload={reloadAll}
            view={layout}
            events={dayEvents}
            day={view.today.day}
            done={view.workBoard?.done ?? []}
            available={view.today.available}
            access={view.today.access}
            agentWork={view.agentWork}
            onReconnected={resource.reload}
            decisions={decisionsStrip}
            briefings={bottomBriefings}
            extras={extras}
            band={<FocusBand hideEmpty={!!left.data?.items.length} />}
            resumeNode={resumeNode}
          />

          {(view.unavailable.includes('pages') || resource.error) && (
            <p className="today-zones__meta" role="status">
              {resource.error ? z.refreshFailed : z.pagesUnavailable}
            </p>
          )}
          <footer className="today-zones__footer">
            <MainAgentsLine />
          </footer>
        </div>
      </div>
    </TodayPrivacyProvider>
  );
}
