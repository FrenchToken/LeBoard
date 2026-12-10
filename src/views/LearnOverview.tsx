import { useMemo, type ReactNode } from 'react';
import { ArrowRight, ChevronRight } from 'lucide-react';
import type { ArtifactAttempt, ArtifactSummary } from '../../shared/artifacts';
import { isLearning, type LibraryTreeView } from '../../shared/library';
import type { LearningSnapshot } from '../../shared/personal';
import { Link, paths } from '../router';
import { useI18n, type Format, type Messages } from '../i18n';
import { dateFormat, numberFormat } from '../i18n/locale';
import { useNow } from '../lib/hooks';
import { usePrivateDisplay } from '../lib/privacy';
import { axisLabel, type AxisProjection } from '../lib/learningAxes';
import { resolveTopicId } from '../lib/libraryTree';
import { parisDay } from '../lib/personal';
import { improveNext, levelCounts, newest, shortAxisName, weekActivity, type ImproveItem, type ImproveStep, type WeekActivity } from '../lib/learnOverview';
import { refLink } from './Topics';
import { SkillRadar, type OverviewContext } from './Learning';
import { GoalSection, NowSection, PlanSection, RecordResources, SinceSection, TrainedSkills, WaitingSection, usePlanView } from '../components/PlanSections';
import { LEARNING_PLAN } from '../../shared/project-plan';
import { ProfilePrinciples } from '../components/ProfilePrinciples';
import { KnowledgeHub } from '../components/KnowledgeHub';
import { EveningQuizSession } from '../components/EveningQuizSession';
import type { ProfileResponse } from '../../shared/profile';
import type { Resource } from '../lib/hooks';
import '../styles/learn-overview.css';

/*
 * Learn's Overview (#264, landing A, approved 15 Nov 2026): the first screen
 * of Progress. The skills radar on the left, the three areas to improve next
 * on the right, each with one concrete step; the last seven days below; then
 * the library as three quiet tiles and, folded, where every number comes
 * from. The rest of Progress (topics being learned, recent changes, skills by
 * area, attempts) follows unchanged. A read-only projection.
 * #275 (learnRadar A, approved 16 Nov): when Learning has a goal of the week, the radar stays first with Goal and NOW
 * beside it, then Waiting for you, Since yesterday, Plan and Resources; Improve next and This week follow them.
 * #292: the first screen at 1440 × 900 holds the radar, Goal, NOW, Waiting for you and Since yesterday (all four
 * beside the radar, its sentence above it). Everything else, in the same order, sits in one "More" fold below,
 * with the rest of the page (`context.more`). The fold opens by itself when an axis or a skill is asked for.
 */

/** What Apprendre already reads for its tabs, handed to the Overview. */
export interface OverviewInputs {
  /** #460: his principles (`/api/profile`), read by Apprendre for this band and its header notice. */
  profile: Resource<ProfileResponse>;
  tree: LibraryTreeView | null;
  /** Every Library document, with its read mark. */
  documents: ArtifactSummary[] | null;
  /** Course answers, from every course. */
  attempts: ArtifactAttempt[] | null;
  /** The documents Sources lists: collections' documents and single resources. */
  sources: ArtifactSummary[];
  pathList: { id: string; title: string }[];
  /** Optional flag to open tonight's 30-minute evening quiz session immediately. */
  openEveningQuiz?: boolean;
}

/** "1.8" in English, "1,8" in French: one decimal. */
export function useOneDecimal(): (value: number) => string {
  const { locale } = useI18n();
  return useMemo(() => {
    const format = numberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    return (value: number) => format.format(value);
  }, [locale]);
}

/** A `YYYY-MM-DD` or a timestamp as a short day ("14 Nov"), or the words for none. */
export function dayText(value: string | null, f: Format, none: string): string {
  if (!value) return none;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : parisDay(value);
  return day ? f.shortDay(day) : none;
}

/** The step's first line: what to do, in a few words. */
export function stepVerb(step: ImproveStep, O: Messages['apprendre']['overview']): string {
  return step.kind === 'answer' ? O.answerVerb(step.questions) : O.readVerb(step.questions);
}

/** Where a step opens: the page itself, at its first open question when the tree names one. */
export function stepLink(step: ImproveStep): string {
  return refLink({ artifactId: step.document.id, ...(step.kind === 'answer' && step.questionId ? { questionId: step.questionId } : {}) });
}

export function LearnOverview({ data, view, scale, openAxis, onAxis, more, moreOpen, onMore, inputs }: OverviewContext & { inputs: OverviewInputs }) {
  const { t, locale } = useI18n();
  const O = t.apprendre.overview;
  const now = useNow();
  const tree = inputs.tree?.tree ?? null;
  const today = parisDay(new Date(now).toISOString()) ?? new Date(now).toISOString().slice(0, 10);
  const rawImprove = useMemo(() => improveNext({ axes: view.axes, tree, documents: inputs.documents ?? [], attempts: inputs.attempts ?? [] }),
    [view.axes, tree, inputs.documents, inputs.attempts]);
  const rawWeek = useMemo(() => weekActivity({
    today, documents: inputs.documents ?? [], attempts: inputs.attempts ?? [], daily: data.daily,
    concept: id => (inputs.tree ? resolveTopicId(inputs.tree, id) ?? id : id),
  }), [today, inputs.documents, inputs.attempts, inputs.tree, data.daily]);
  // Titles come from documents and the tree: shown through the privacy rules like every other Learn list.
  const improve = usePrivateDisplay(rawImprove);
  const week = usePrivateDisplay(rawWeek);
  const pathList = usePrivateDisplay(inputs.pathList);
  const marks = useMemo(() => new Map(improve.map(item => [item.axis.id, item.rank] as const)), [improve]);
  const counts = levelCounts(data.skills);
  const unvalued = view.axes.filter(axis => axis.value === null);
  const toSort = view.unsorted.length + view.missing.length;
  const first = improve[0] ? shortAxisName(axisLabel(improve[0].axis.label, locale)) : null;
  const plan = usePlanView(LEARNING_PLAN);

  const radarFigure = (
    <>
      {data.skills.length > 0
        ? <figure className="pradar lov__figure">
          <SkillRadar view={view} scale={scale} openAxis={openAxis} onAxis={onAxis} marks={marks} withKey />
          <figcaption className="lov__legend">
            <span><i className="lov__line lov__line--dashed" aria-hidden="true" />{O.legendEstimated}</span>
            <span><i className="lov__line" aria-hidden="true" />{O.legendMeasured(counts.measured)}</span>
            {improve.length > 0 && <span><i className="pradar__mark" aria-hidden="true">1</i>{O.legendImprove}</span>}
          </figcaption>
        </figure>
        : <p className="pcard__missing">{t.personal.learning.noSkills}</p>}
    </>
  );
  const improveBlock = (
    <>
      <h2 className="lov__h2" id="lov-improve">{O.improve}</h2>
      <p className="lov__note">{O.improveIntro}</p>
      {improve.length === 0
        ? <p className="pcard__missing">{O.noImprove}</p>
        : <ol className="lov-imp" aria-labelledby="lov-improve">{improve.map(item => <ImproveRow key={item.axis.id} item={item} />)}</ol>}
      {(unvalued.length > 0 || toSort > 0) && (
        <p className="lov__foot">
          {unvalued.map(axis => O.noValue(axisLabel(axis.label, locale), tree?.topics.filter(topic => topic.kind === 'topic' && topic.axis === axis.id).length ?? 0)).join(' ')}
          {toSort > 0 && ` ${O.toSort(toSort)}`}
        </p>
      )}
    </>
  );
  const lede = (
    <p className={`lov__lede${plan.view?.plan.goal ? ' lov__lede--side' : ''}`}>
      {counts.measured === 0 ? O.ledeAll(view.axes.length) : O.ledeSome(counts.measured, data.skills.length)}{' '}
      <span>{first ? O.ledeNext(first) : O.ledeNoSkill}</span>
    </p>
  );
  const library = (
    <section className="lov__block" aria-labelledby="lov-library">
      <h2 className="lov__h2" id="lov-library">{O.library}</h2>
      <p className="lov__note">{O.libraryIntro}</p>
      <div className="lov-lib">
        <Link to={paths.savoir()} className="lov-lib__tile">
          <b>{O.topicsTile}</b>
          <span>{tree ? O.topicsLine(tree.topics.filter(topic => topic.kind === 'topic').length, tree.axes.length, tree.topics.filter(topic => topic.kind === 'topic' && isLearning(topic)).length) : t.apprendre.loading}</span>
        </Link>
        <div className="lov-lib__tile lov-lib__tile--paths">
          <b>{O.pathsTile}</b>
          {pathList.length
            ? <span className="lov-lib__paths">{pathList.map(path => <Link key={path.id} to={paths.savoir(null, path.id)} className="lov-lib__path">{path.title}</Link>)}</span>
            : <span>{O.noPaths}</span>}
        </div>
        <Link to={paths.library()} className="lov-lib__tile">
          <b>{O.sourcesTile}</b>
          <span>{O.sourcesLine(inputs.sources.length, inputs.sources.filter(item => !item.readAt).length)}</span>
        </Link>
      </div>
    </section>
  );
  const whereFrom = <WhereFrom data={data} view={view} inputs={inputs} counts={counts} toSort={toSort} />;
  const fold = (children: ReactNode) => (
    // One fold for everything below the first screen (#292); controlled, so an axis or a skill asked for opens it.
    <details className="lov-more" open={moreOpen} onToggle={event => onMore(event.currentTarget.open)}>
      <summary className="lov-more__summary">
        <ChevronRight size={16} className="lov-more__chevron" aria-hidden="true" />
        <b>{O.more}</b><span>{O.moreList}</span>
      </summary>
      <div className="lov-more__body">{children}</div>
    </details>
  );
  return (
    <section className="lov" aria-label={O.label}>
      {/* #460: the user's standing principles, first on Learn, in large type, read from the profile document. */}
      <ProfilePrinciples resource={inputs.profile} />
      {/* Daily 30-minute evening learning & quiz block (YouTube + Agent Chats + Work + Readings). */}
      <EveningQuizSession initialOpen={Boolean(inputs.openEveningQuiz)} />
      {plan.view?.plan.goal ? <>
        {/* #275, learnRadar A (approved 16 Nov): the radar stays first. #292: the four sections he reads first beside it. */}
        <div className="pl-band pl-band--first">
          <div className="lov__radar">
            {lede}
            {radarFigure}
          </div>
          <div className="pl-band__side">
            <GoalSection view={plan.view} planRef={LEARNING_PLAN} onSaved={plan.show} onReload={plan.reload} learning />
            <NowSection view={plan.view} planRef={LEARNING_PLAN} onSaved={plan.show} onReload={plan.reload} learning />
            <WaitingSection view={plan.view} />
            <SinceSection view={plan.view} />
          </div>
        </div>
        {fold(<>
          <div className="lov-more__trained"><TrainedSkills view={plan.view} skills={data.skills} /></div>
          <div className="pl-learn-rest">
            <PlanSection view={plan.view} planRef={LEARNING_PLAN} onSaved={plan.show} onReload={plan.reload} learning />
            <RecordResources view={plan.view} />
          </div>
          {/* Improve next and This week, unchanged, below the six sections. */}
          <div className="lov__improve pl-below">{improveBlock}</div>
          <WeekStrip week={week} today={today} />
          {library}
          <KnowledgeHub />
          {whereFrom}
          {more}
        </>)}
      </> : <>
        {lede}
        <div className="lov__top">
          <div className="lov__radar">
            {radarFigure}
          </div>
          {/* The side waits for the Learning record, so it never swaps once drawn. */}
          <div className="lov__improve">{plan.view || plan.error ? improveBlock : null}</div>
        </div>
        <WeekStrip week={week} today={today} />
        {fold(<>{library}<KnowledgeHub />{whereFrom}{more}</>)}
      </>}
    </section>
  );
}

function ImproveRow({ item }: { item: ImproveItem }) {
  const { t, f, locale } = useI18n();
  const O = t.apprendre.overview;
  const one = useOneDecimal();
  const { axis, step } = item;
  const name = axisLabel(axis.label, locale);
  const skillLevels = axis.known.map(skill => (typeof skill.level === 'number' ? one(skill.level).replace(/[.,]0$/, '') : '?'));
  const meta = !step ? null : step.sameAs ? O.sameAs(step.sameAs) : step.kind === 'answer' ? O.answerMeta(dayText(step.readAt, f, O.none)) : `${step.document.title} · ${O.readMeta}`;
  return (
    <li className="lov-imp__row" data-axis={axis.id}>
      <span className="lov-imp__rank" aria-hidden="true">{item.rank}</span>
      <div className="lov-imp__body">
        <p className="lov-imp__axis">
          <Link to={paths.progres(null, axis.id)} className="lov-imp__name">{name}</Link>
          <span className="lov-imp__level" aria-hidden="true"><span style={{ width: `${Math.min(1, Math.max(0, (axis.value ?? 0) / 4)) * 100}%` }} /></span>
          <span className="lov-imp__value">{axis.value === null ? '' : one(axis.value)}</span>
          <span className="lov-imp__kind">
            {axis.estimated ? O.estimated : O.measured}{skillLevels.length > 0 && <> · {O.axisSkills(axis.known.length, skillLevels.join(', '))}</>}
          </span>
        </p>
        {step
          ? (
            <div className="lov-step">
              <div className="lov-step__what">
                <span className="lov-step__verb">{stepVerb(step, O)}</span>
                <Link to={paths.savoir(step.topic.id)} className="lov-step__title">{step.topic.title}</Link>
                <span className="lov-step__meta" title={meta ?? undefined}>{meta}</span>
              </div>
              <Link to={stepLink(step)} className="btn btn--secondary btn--sm lov-step__go">
                {step.kind === 'answer' ? O.answerButton : O.readButton}<ArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>
          )
          : (
            <p className="lov-imp__none">
              {item.topics ? O.noStep : O.noTopic} <Link to={paths.savoir()} className="subtle-link">{O.openTopics}</Link>
            </p>
          )}
      </div>
    </li>
  );
}

function WeekStrip({ week, today }: { week: WeekActivity; today: string }) {
  const { t, f, locale } = useI18n();
  const O = t.apprendre.overview;
  const weekday = dateFormat(locale, { weekday: 'short' });
  const dayNumber = dateFormat(locale, { day: 'numeric' });
  const at = (day: string) => new Date(`${day}T12:00:00Z`);
  const range = `${f.shortDay(week.days[0].day)} – ${f.shortDay(week.days[6].day)}`;
  const max = Math.max(1, ...week.windows.map(window => window.pages));
  return (
    <section className="lov__block lov-week" aria-labelledby="lov-week">
      <h2 className="lov__h2" id="lov-week">{O.week(range)}</h2>
      <p className="lov__note">{O.weekIntro}</p>
      <ol className="lov-week__days">
        {week.days.map(day => {
          const has = day.pages.length + day.answers + day.attempts > 0;
          return (
            <li key={day.day} className={`lov-day${has ? ' has' : ''}${day.day === today ? ' is-today' : ''}`} data-day={day.day}>
              <p className="lov-day__name"><b>{weekday.format(at(day.day))}</b> {dayNumber.format(at(day.day))}</p>
              <div className="lov-day__items">
                {day.pages.slice(0, 2).map(page => <Link key={page.id} to={paths.library(page.id)} className="lov-day__page">{page.title}</Link>)}
                {day.pages.length > 2 && <span className="lov-day__more">{O.dayMore(day.pages.length - 2)}</span>}
                {(day.answers > 0 || day.attempts > 0 || day.concepts.length > 0) && (
                  <span className="lov-day__counts">
                    {[day.answers ? O.dayAnswers(day.answers) : null, day.attempts ? O.dayAttempts(day.attempts) : null, day.concepts.length ? O.dayConcepts(day.concepts.length) : null].filter(Boolean).join(' · ')}
                  </span>
                )}
                {!has && <span className="lov-day__none">{O.dayNone}</span>}
              </div>
            </li>
          );
        })}
      </ol>
      <p className="lov-week__totals">
        <span><b>{f.number(week.totals.pages)}</b> {O.pages(week.totals.pages)}</span>
        <span><b>{f.number(week.totals.answers)}</b> {O.answers(week.totals.answers)}</span>
        <span><b>{f.number(week.totals.attempts)}</b> {O.attempts(week.totals.attempts)}</span>
        <span><b>{f.number(week.totals.concepts)}</b> {O.concepts(week.totals.concepts)}</span>
      </p>
      <div className="lov-week__windows" role="group" aria-label={O.windows}>
        {week.windows.map(window => (
          <div key={window.to} className={`lov-window${window.to === today ? ' is-current' : ''}`}>
            <span className="lov-window__range">{f.shortDay(window.from)} – {f.shortDay(window.to)}</span>
            <span className="lov-window__bar" aria-hidden="true"><span style={{ width: `${(window.pages / max) * 100}%` }} /></span>
            <span className="lov-window__value">{O.windowPages(window.pages)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function WhereFrom({ data, view, inputs, counts, toSort }: {
  data: LearningSnapshot; view: AxisProjection; inputs: OverviewInputs; counts: ReturnType<typeof levelCounts>; toSort: number;
}) {
  const { t, f } = useI18n();
  const O = t.apprendre.overview;
  const R = O.rows;
  const registryId = data.skills[0]?.sourceId ?? null;
  const registry = data.sources.find(source => source.id === registryId) ?? null;
  const file = registry?.path ? registry.path.split('/').pop() ?? '' : '';
  const tree = inputs.tree?.tree ?? null;
  const lastRead = newest((inputs.documents ?? []).map(document => document.readAt));
  const lastAnswer = newest((inputs.attempts ?? []).map(attempt => attempt.createdAt));
  const lastAttempt = newest(data.daily.filter(entry => entry.attempts > 0).map(entry => entry.date));
  const rows: [string, string, string, string][] = [
    [R.value.label, R.value.how, R.value.source(registry?.label ?? '', file), R.value.date(dayText(registry?.modifiedAt ?? null, f, O.none), f.fullDateTime(data.observedAt))],
    [R.kind.label, R.kind.how(counts.measured, counts.estimated, counts.none), R.kind.source, f.fullDateTime(data.observedAt)],
    [R.areas.label, R.areas.how(view.axes.length, toSort), R.areas.source, R.areas.date(dayText(tree?.builtAt ?? null, f, O.none))],
    [R.improve.label, R.improve.how, R.improve.source, R.improve.date],
    [R.pages.label, R.pages.how, R.pages.source, R.pages.date(dayText(lastRead, f, O.none))],
    [R.answers.label, R.answers.how, R.answers.source, R.answers.date(dayText(lastAnswer, f, O.none))],
    [R.attempts.label, R.attempts.how, R.attempts.source, R.attempts.date(dayText(lastAttempt, f, O.none))],
    [R.concepts.label, R.concepts.how, R.concepts.source, R.pages.date(dayText(lastRead, f, O.none))],
  ];
  return (
    <details className="lov-src">
      <summary><ChevronRight size={15} className="lov-src__chevron" aria-hidden="true" />{O.whereFrom}</summary>
      <table className="lov-src__table">
        <thead><tr><th scope="col">{O.columns.number}</th><th scope="col">{O.columns.how}</th><th scope="col">{O.columns.source}</th><th scope="col">{O.columns.date}</th></tr></thead>
        <tbody>
          {rows.map(([label, how, source, date]) => (
            <tr key={label}>
              <th scope="row" data-label={O.columns.number}>{label}</th>
              <td data-label={O.columns.how}>{how}</td>
              <td data-label={O.columns.source}>{source}</td>
              <td data-label={O.columns.date}>{date}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
