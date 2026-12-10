import { usePrivateDisplay } from '../lib/privacy';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { BookOpenCheck, ChevronDown, CircleAlert, CircleDashed, Flag, RefreshCw, TriangleAlert, X } from 'lucide-react';
import type { LearningAction, LearningEvidence, LearningSkill, LearningSnapshot } from '../../shared/personal';
import { api } from '../api';
import { Link, navigate, paths } from '../router';
import { failureText, useI18n, type Format, type Locale, type Messages } from '../i18n';
import { numberFormat } from '../i18n/locale';
import { useWorkspace } from '../state/workspace';
import { useNow, useResource, useVisibleInterval } from '../lib/hooks';
import { agentName } from '../lib/agents';
import { actionDay, dayRange, isClosedStatus, knownLevel, parisDay, personalText, planActions, type ActionPlan } from '../lib/personal';
import { areaPath, axisAngle, axisLabel, axisPoints, learningAxes, miniRadarLayout, projectAxes, radarLayout, ringPoints, ringRadius, tickSpoke, type AxisConfig, type AxisProjection, type AxisView } from '../lib/learningAxes';
import { usePublishPage } from '../lib/pageContext';
import { ProviderGlyph, StateDot } from '../components/Glyphs';
import { PersonalFailed, PersonalHead, PersonalLoading, SourceList, SourcesProvider } from '../components/Personal';

/*
 * Learning, as the existing systems record it: the skill radar first, then
 * each day's activity and your own attempts. A read-only projection: no
 * readiness percentage, no level raised by an agent's work. The radar has
 * eight axes from a display configuration: one point per axis, the mean of
 * its skills' known levels as the API gives them, and the area they enclose.
 * Unknown is never drawn as zero. No value carries a source button: the
 * page's sources are listed once, in the closed Sources fold at the bottom.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const REFRESH_MS = 5 * 60_000;
/** About the goal notes beside the plan. The page has no goal block, so this notice has nothing to qualify. */
const GOAL_NOTICE = 'GOAL_RECONCILIATION';

/**
 * `embedded`: inside Apprendre's Progrès tab, without the page's own header;
 * `link` gives that place's address for a skill (null: no skill open), and
 * `axis` an axis to open and bring into view.
 */
/** What the Overview draws with (#264): the page's own axis projection and open axis, so the radar and the list below stay one. */
export interface OverviewContext {
  data: LearningSnapshot; view: AxisProjection; scale: number; openAxis: string | null; onAxis: (id: string) => void;
  /** #292: the rest of the page (topics being learned, recent changes, skills, attempts, sources), for the Overview's one fold. */
  more: ReactNode;
  /** The fold is open: he opened it, or an axis or a skill was asked for (they live inside it). */
  moreOpen: boolean; onMore: (open: boolean) => void;
}

export function LearningView({ skillId, embedded = false, axis = null, link = paths.learning, axes = null, before = null, overview = null }: {
  skillId: string | null; embedded?: boolean; axis?: string | null; link?: (skillId: string | null) => string;
  /** The radar's axes; Learn passes the Tutor's tree axes. Without them, the provisional configuration file. */
  axes?: AxisConfig | null;
  /** Shown first on the page, above the skills (Learn's topics being learned). */
  before?: ReactNode;
  /** Learn's Overview (#264): drawn first, with the radar; the skills section below keeps only the axis list. */
  overview?: ((context: OverviewContext) => ReactNode) | null;
}) {
  const { t } = useI18n();
  const raw = useResource('learning', (_, signal) => api.learning(signal));
  const resource = { ...raw, data: usePrivateDisplay(raw.data) };
  const displayAxes = usePrivateDisplay(axes ?? learningAxes);
  useVisibleInterval(resource.refresh, REFRESH_MS);
  if (!resource.data) return resource.error ? <PersonalFailed error={resource.error} onRetry={resource.reload} /> : <PersonalLoading />;
  return (
    <SourcesProvider sources={resource.data.sources}>
      {/* A failed re-read keeps the last one on screen, said so. */}
      <LearningPage data={resource.data} skillId={skillId} loading={resource.loading} onRefresh={resource.reload}
        refreshError={resource.error ? failureText(resource.error, t) : null} embedded={embedded} axis={axis} link={link} axes={displayAxes} before={before} overview={overview} />
    </SourcesProvider>
  );
}

interface Derived {
  skillById: Map<string, LearningSkill>;
  evidenceBySkill: Map<string, LearningEvidence[]>;
  evidence: LearningEvidence[];
  plan: ActionPlan;
  actionsBySkill: Map<string, LearningAction[]>;
  pendingBySkill: Map<string, LearningSnapshot['checkpoints']>;
  /** Warnings about the sources themselves, shown above the radar only when there is one. */
  notices: LearningSnapshot['notices'];
  scale: number;
  axes: AxisProjection;
  /** Source IDs the page's values name but the snapshot does not list: counted in the Sources fold, never dropped silently. */
  unlisted: number;
}

function derive(data: LearningSnapshot, config: AxisConfig): Derived {
  const skillById = new Map(data.skills.map(skill => [skill.id, skill] as const));
  const evidenceById = new Map(data.evidence.map(item => [item.id, item] as const));
  const evidence = [...data.evidence].sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
  const evidenceBySkill = new Map<string, LearningEvidence[]>();
  const add = (skill: string, item: LearningEvidence) => {
    const list = evidenceBySkill.get(skill) ?? [];
    if (!list.includes(item)) list.push(item);
    evidenceBySkill.set(skill, list);
  };
  for (const item of evidence) item.skillIds.forEach(skill => add(skill, item));
  for (const skill of data.skills) skill.evidenceIds.forEach(id => { const item = evidenceById.get(id); if (item) add(skill.id, item); });
  for (const list of evidenceBySkill.values()) list.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));

  // Around the day the sources were read: today, upcoming, undated, then the unresolved backlog.
  const plan = planActions(data.actions, data.observedAt);
  const actionsBySkill = new Map<string, LearningAction[]>();
  for (const action of plan.ordered) action.skillIds.forEach(skill => actionsBySkill.set(skill, [...(actionsBySkill.get(skill) ?? []), action]));
  const pending = data.checkpoints.filter(checkpoint => !isClosedStatus(checkpoint.status));
  const pendingBySkill = new Map<string, LearningSnapshot['checkpoints']>();
  for (const checkpoint of pending) pendingBySkill.set(checkpoint.skillId, [...(pendingBySkill.get(checkpoint.skillId) ?? []), checkpoint]);
  const notices = data.notices.filter(notice => notice.code !== GOAL_NOTICE);

  // The sources behind what the page shows: a named ID the snapshot does not list is counted, never dropped silently.
  const listed = new Set(data.sources.map(source => source.id));
  const named = new Set([
    ...notices.flatMap(notice => notice.sourceIds), ...data.skills.map(skill => skill.sourceId), ...data.evidence.map(item => item.sourceId),
    ...data.actions.map(action => action.sourceId), ...data.checkpoints.map(checkpoint => checkpoint.sourceId),
  ]);

  return {
    // The registry's own canonical scale, never inferred from the values.
    skillById, evidenceBySkill, evidence, plan, actionsBySkill, pendingBySkill, notices, scale: data.levelScale,
    axes: projectAxes(data.skills, config),
    unlisted: [...named].filter(id => id && !listed.has(id)).length,
  };
}

function LearningPage({ data, skillId, loading, onRefresh, refreshError, embedded, axis, link, axes, before, overview }: {
  data: LearningSnapshot; skillId: string | null; loading: boolean; onRefresh: () => void; refreshError: string | null;
  embedded: boolean; axis: string | null; link: (skillId: string | null) => string; axes: AxisConfig; before: ReactNode;
  overview: ((context: OverviewContext) => ReactNode) | null;
}) {
  const { t } = useI18n();
  const L = t.personal.learning;
  const d = useMemo(() => derive(data, axes), [data, axes]);
  const selected = skillId ? d.skillById.get(skillId) ?? null : null;
  const select = (id: string | null) => navigate(link(id === skillId ? null : id));
  // One axis list open at a time; a skill opened by its address opens its axis.
  const axisOf = (id: string | null) => { const place = id ? d.axes.placeOf.get(id) : undefined; return place?.kind === 'axis' ? place.axisId : null; };
  const [openAxis, setOpenAxis] = useState<string | null>(() => axisOf(skillId));
  // #292: with the Overview, everything below its first screen is one fold; a skill or an axis asked for opens it.
  // #467: `#soir` (Today's « Voir dans Learn ») asks for the evening reviews, which sit in the fold.
  const [moreOpen, setMoreOpen] = useState(() => !!skillId || !!axis || /^#soir(?:=|$)/.test(window.location.hash));
  useEffect(() => { const axis = axisOf(skillId); if (axis) setOpenAxis(axis); if (skillId) setMoreOpen(true); }, [skillId, d.axes]);
  // An axis asked for by the address (Apprendre's tree): opened and brought into view, each time it is asked.
  useEffect(() => {
    if (!axis || !d.axes.axes.some(item => item.id === axis)) return;
    setOpenAxis(axis);
    setMoreOpen(true);
    window.requestAnimationFrame(() => document.getElementById(`learn-axis-${axis}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  }, [axis, d.axes]);
  const toggleAxis = (id: string) => { setMoreOpen(true); setOpenAxis(current => (current === id ? null : id)); };
  // For the assistant's page line: the skill this address opens, by ID; its name is a label only.
  usePublishPage({ kind: 'learning', skillId }, selected?.label ?? null);
  const rest = <LearningRest data={data} d={d} skillId={skillId} selected={selected} openAxis={openAxis} toggleAxis={toggleAxis} select={select} link={link}
    before={before} overview={!!overview} refreshError={refreshError} embedded={embedded} loading={loading} onRefresh={onRefresh} />;

  return (
    <div className={`view view--scroll plearn${embedded ? ' plearn--embedded' : ''}`}>
      <div className="ppage">
        {!embedded && (
          <PersonalHead eyebrow={L.eyebrow} title={L.title} subtitle={L.subtitle} observedAt={data.observedAt} demo={data.demo} loading={loading} onRefresh={onRefresh}>
            <Link to={paths.courses()} className="btn btn--secondary btn--sm" title={t.artifacts.learningLinkTitle}><BookOpenCheck size={14} aria-hidden="true" />{t.artifacts.learningLink}</Link>
          </PersonalHead>
        )}
        {overview && refreshError && <p className="pnotice pnotice--warn" role="status"><TriangleAlert size={13} aria-hidden="true" />{refreshError}</p>}
        {overview ? overview({ data, view: d.axes, scale: d.scale, openAxis, onAxis: toggleAxis, more: rest, moreOpen, onMore: setMoreOpen }) : rest}
      </div>
    </div>
  );
}

/** Everything after the Overview, or the whole page without one. */
function LearningRest({ data, d, skillId, selected, openAxis, toggleAxis, select, link, before, overview, refreshError, embedded, loading, onRefresh }: {
  data: LearningSnapshot; d: ReturnType<typeof derive>; skillId: string | null; selected: LearningSkill | null; openAxis: string | null;
  toggleAxis: (id: string) => void; select: (id: string | null) => void; link: (skillId: string | null) => string; before: ReactNode;
  overview: boolean; refreshError: string | null; embedded: boolean; loading: boolean; onRefresh: () => void;
}) {
  const { t, f, locale } = useI18n();
  const now = useNow();
  const L = t.personal.learning;
  const [day, setDay] = useState<string | null>(null);
  const { plan } = d;
  return (
      <>
        {before}
        {!overview && refreshError && <p className="pnotice pnotice--warn" role="status"><TriangleAlert size={13} aria-hidden="true" />{refreshError}</p>}

        {d.notices.length > 0 && (
          <section className="pnotices" aria-label={L.notices}>
            {d.notices.map((notice, index) => (
              <p key={`${notice.code}:${index}`} className="pnotice"><CircleAlert size={13} aria-hidden="true" /><span>{personalText(notice.text, locale)}</span></p>
            ))}
          </section>
        )}

        <section className="psection psection--first" aria-labelledby="learn-skills">
          <h2 id="learn-skills" className="psection__title">{L.skills}</h2>
          {data.skills.length === 0 && <p className="pcard__missing">{L.noSkills}</p>}
          {data.skills.length > 0 && overview && (
            <AxisList view={d.axes} scale={d.scale} openAxis={openAxis} selectedId={selected?.id ?? null} onAxis={toggleAxis} onSkill={id => select(id)}
              evidenceBySkill={d.evidenceBySkill} pendingBySkill={d.pendingBySkill} />
          )}
          {data.skills.length > 0 && !overview && (
            <div className="pskills">
              <figure className="pradar">
                <SkillRadar view={d.axes} scale={d.scale} openAxis={openAxis} onAxis={toggleAxis} />
                <figcaption className="pradar__legend">
                  {L.radarMean} <span className="pradar__estimated"><i className="pmark pmark--hollow" aria-hidden="true" />{L.radarEstimated}</span>
                </figcaption>
              </figure>
              <AxisList view={d.axes} scale={d.scale} openAxis={openAxis} selectedId={selected?.id ?? null} onAxis={toggleAxis} onSkill={id => select(id)}
                evidenceBySkill={d.evidenceBySkill} pendingBySkill={d.pendingBySkill} />
            </div>
          )}
          {/* Missing configured IDs are still reported when the registry returns nothing. */}
          {data.skills.length === 0 && d.axes.missing.length > 0 && (
            <AxisList view={d.axes} scale={d.scale} openAxis={null} selectedId={null} onAxis={toggleAxis} onSkill={id => select(id)}
              evidenceBySkill={d.evidenceBySkill} pendingBySkill={d.pendingBySkill} extrasOnly />
          )}
          {skillId && (selected
            ? <SkillDetail skill={selected} place={placeName(d.axes, selected.id, t, locale)} scale={d.scale} evidence={d.evidenceBySkill.get(selected.id) ?? []} actions={d.actionsBySkill.get(selected.id) ?? []}
              checkpoints={d.pendingBySkill.get(selected.id) ?? []} onSkill={select} skills={d.skillById} sourceDay={plan.sourceDay} close={link(null)} />
            : <p className="pnotice pnotice--warn"><CircleAlert size={13} aria-hidden="true" />{L.skill.notFound} <Link to={link(null)} className="subtle-link">{L.skill.close}</Link></p>)}
        </section>

        <section className="psection" aria-labelledby="learn-daily">
          <h2 id="learn-daily" className="psection__title">{L.daily}</h2>
          <p className="psection__intro">{L.dailyIntro}{selected && <> {L.forSkill(selected.label)}</>}</p>
          {data.daily.length === 0
            ? <p className="pcard__missing">{L.noDaily}</p>
            : <DailyChart daily={data.daily} day={day} onDay={value => setDay(value === day ? null : value)} skillId={selected?.id ?? null} />}
        </section>

        <EvidenceSection evidence={d.evidence} day={day} onClearDay={() => setDay(null)} onSkill={select} skills={d.skillById} />

        <SourceList sources={data.sources} unlisted={d.unlisted} />
        {/* Without the page header: when it was read, and a way to read it again, quietly at the end. */}
        {embedded && (
          <p className="plearn__read">
            <span title={f.fullDateTime(data.observedAt)}>{t.apprendre.progres.read(f.relativeTime(data.observedAt, now))}</span>
            <button type="button" className="btn btn--ghost btn--sm" onClick={onRefresh} disabled={loading}>
              <RefreshCw size={13} className={loading ? 'spin' : undefined} aria-hidden="true" />{t.apprendre.progres.refresh}
            </button>
          </p>
        )}
      </>
  );
}

/* ───────────── Pieces ───────────── */

function dateText(value: string | null, f: Format): string | null {
  if (!value) return null;
  if (DAY.test(value)) return f.shortDay(value);
  const day = parisDay(value);
  return day ? f.shortDay(day) : value;
}

function ActionLine({ action, onSkill, skills, sourceDay }: {
  action: LearningAction; onSkill: (id: string) => void; skills: Map<string, LearningSkill>;
  /** The day the sources were read: an action planned that day is "today", one before it is still open from then. */
  sourceDay: string | null;
}) {
  const { t, f } = useI18n();
  const L = t.personal.learning;
  const when = dateText(action.date, f);
  const day = actionDay(action.date);
  const timing = !when ? L.undated : day && sourceDay && day === sourceDay ? L.today : day && sourceDay && day < sourceDay ? L.overdueFrom(when) : L.due(when);
  return (
    <div className={`paction${day && sourceDay && day < sourceDay ? ' is-overdue' : ''}`}>
      <p className="paction__title">{action.title}</p>
      <p className="paction__meta">
        <span className="tag">{action.status}</span>
        <span className="paction__when">{timing}</span>
        {action.skillIds.map(id => <SkillChip key={id} id={id} skills={skills} onSkill={onSkill} />)}
      </p>
    </div>
  );
}

function SkillChip({ id, skills, onSkill }: { id: string; skills: Map<string, LearningSkill>; onSkill: (id: string) => void }) {
  const skill = skills.get(id);
  return <button type="button" className="pskill-chip" onClick={() => onSkill(id)}>{skill?.label ?? id}</button>;
}

/** Chats the sources name, as the board knows them; one it does not list is said so. */
function SessionLinks({ ids }: { ids: string[] }) {
  const { index } = useWorkspace();
  const { t } = useI18n();
  if (!ids.length) return null;
  return (
    <ul className="psessions">
      {ids.map(id => {
        const session = index.sessions.get(id);
        return (
          <li key={id}>
            {session
              ? <Link to={paths.agents(session.id)} className="psession"><StateDot session={session} /><ProviderGlyph provider={session.provider} size={12} /><span>{agentName(session)}</span></Link>
              : <span className="psession is-missing" title={id}><code className="mono">{id.length > 14 ? `${id.slice(0, 12)}…` : id}</code> {t.personal.learning.sessionMissing}</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** A level on the registry's 0–`scale` scale, as written ("2/4"); never a percentage. */
function levelText(skill: LearningSkill, scale: number, t: Messages, f: Format): string {
  const L = t.personal.learning.level;
  const level = knownLevel(skill);
  if (skill.assessment === 'unassessed') return L.unassessed;
  if (level === null) return L.unknown;
  return skill.assessment === 'assessed' ? L.assessed(f.decimal(level), f.number(scale)) : L.estimated(f.decimal(level), f.number(scale));
}

/** Where a known level sits on the scale, 0 to 1, clamped: a value outside the registry's range is never drawn past it. */
const onScale = (level: number, scale: number) => Math.min(1, Math.max(0, level / scale));

function LevelMark({ skill, scale }: { skill: LearningSkill; scale: number }) {
  const { t, f } = useI18n();
  const level = knownLevel(skill);
  const kind = level === null ? 'unassessed' : skill.assessment;
  return (
    <span className={`plevel plevel--${kind}`}>
      <span className="plevel__track" aria-hidden="true">
        {level !== null ? <span className="plevel__fill" style={{ width: `${onScale(level, scale) * 100}%` }} /> : <span className="plevel__unknown">?</span>}
      </span>
      <span className="plevel__text">{levelText(skill, scale, t, f)}</span>
    </span>
  );
}

/** Where a skill sits in the axis configuration, as words: its axis, waiting to be split, or to sort. */
function placeName(view: AxisProjection, id: string, t: Messages, locale: Locale): string {
  const place = view.placeOf.get(id);
  if (place?.kind === 'axis') { const axis = view.axes.find(item => item.id === place.axisId); if (axis) return axisLabel(axis.label, locale); }
  return place?.kind === 'pending' ? t.personal.learning.axes.pending : t.personal.learning.axes.unsorted;
}

/** "5 skills · 1 with no known level", or "No skill defined yet": counts only, never a level. */
function axisSummary(axis: AxisView, t: Messages): string {
  const A = t.personal.learning.axes;
  if (!axis.configured.length) return A.empty;
  return [A.count(axis.skills.length), axis.unknown.length ? A.noLevel(axis.unknown.length) : null, axis.missing.length ? A.notReturned(axis.missing.length) : null]
    .filter(Boolean).join(' · ');
}

/** The width an element actually has, read again when it changes; the radar draws at one pixel per unit. */
function useWidth(ref: RefObject<HTMLElement | null>, fallback: number): number {
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setWidth(Math.round(element.clientWidth) || fallback);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, fallback]);
  return width;
}

/** An axis value with one decimal, in the page's language: "1,8" in French, "1.8" in English. */
function useAxisValue(): (value: number) => string {
  const { locale } = useI18n();
  return useMemo(() => {
    const format = numberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    return (value: number) => format.format(value);
  }, [locale]);
}

/** Where a compact badge's value sits: outward when there is room, below the badge at the left and right edges. */
const badgeSide = (cos: number, sin: number) => (Math.abs(sin) < 0.2 ? 'below' : Math.abs(cos) < 0.2 || cos > 0 ? 'right' : 'left');

/**
 * Eight spokes, one per configured axis, on level rings 0–4. Each axis with a
 * known level has one point at the mean of its skills' known levels, and the
 * points enclose a filled area. A point is hollow when a level behind it is
 * only estimated; when every level is estimated the area is lighter and its
 * outline dashed. An axis with no known level has no point and no zero: the
 * area joins its two neighbours directly. A click or the keyboard on an axis
 * opens its list.
 */
export function SkillRadar({ view, scale, openAxis, onAxis, mini = false, marks, withKey = false }: {
  view: AxisProjection; scale: number; openAxis: string | null; onAxis: (id: string) => void;
  /** A card's radar (#264): the plate, the area and the points only, with no labels and no clicks. */
  mini?: boolean;
  /** Improve-next ranks by axis ID (#264): a numbered ring beside those axes' names. */
  marks?: ReadonlyMap<string, number>;
  /** When the radar is narrow and names give way to numbers: list the numbers' names below it (#264 Overview). */
  withKey?: boolean;
}) {
  const { t, f, locale } = useI18n();
  const L = t.personal.learning;
  const A = L.axes;
  const value = useAxisValue();
  const box = useRef<HTMLDivElement>(null);
  const available = useWidth(box, mini ? 120 : 560);
  const layout = useMemo(() => (mini ? miniRadarLayout(available, scale) : radarLayout(available, scale)), [available, scale, mini]);
  const { frame, compact } = layout;
  const count = view.axes.length;
  const points = useMemo(() => axisPoints(view.axes, frame), [view.axes, frame]);
  const area = areaPath(points);
  const levels = Array.from({ length: scale + 1 }, (_, i) => i);
  const half = Math.PI / count;
  // Level numbers sit in the sector the area reaches least into, on the middle of each ring's edge.
  const tickAngle = axisAngle(tickSpoke(points, frame, count), count);
  const tip = frame.R + 12;
  const reach = frame.R + 10;
  const at = (r: number, a: number) => `${(frame.cx + r * Math.cos(a)).toFixed(2)},${(frame.cy + r * Math.sin(a)).toFixed(2)}`;
  const names = view.axes.map(axis => axisLabel(axis.label, locale));
  const described = view.axes.map((axis, i) => (axis.value === null ? A.noValue(names[i]) : A.valued(names[i], value(axis.value), axis.estimated))).join(' ; ');
  if (mini) {
    return (
      <div ref={box} className="pradar__box pradar__box--mini" style={{ height: layout.height }}>
        <svg className="pradar__svg" width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`} role="img" aria-label={L.radarLabel(described)}>
          {[...levels].reverse().map(level => (
            <polygon key={level} points={ringPoints(frame, level, count)} className={`pradar__band${level % 2 ? ' is-alt' : ''}${level === 0 ? ' is-zero' : ''}${level === scale ? ' is-outer' : ''}`} />
          ))}
          {area && <path d={area} className={`pradar__area${points.length < 3 ? ' is-line' : ''}${view.allEstimated ? ' is-estimated' : ''}`} />}
          {points.map(point => (
            <circle key={point.axisId} cx={point.x} cy={point.y} r={point.estimated ? frame.pointRadius : frame.pointRadius + 0.8}
              className={`pradar__point pradar__point--mini${point.estimated ? ' is-estimated' : ''}`} />
          ))}
        </svg>
      </div>
    );
  }
  const keyed = withKey && compact;
  return (<>
    <div ref={box} className={`pradar__box${compact ? ' is-compact' : ''}`} style={{ height: layout.height }}>
      <svg className="pradar__svg" width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`}
        role="img" aria-label={L.radarLabel(described)}>
        {/* The plate: one polygon per level, outer first, so the bands alternate and each ring keeps its edge. */}
        {[...levels].reverse().map(level => (
          <polygon key={level} points={ringPoints(frame, level, count)} className={`pradar__band${level % 2 ? ' is-alt' : ''}${level === 0 ? ' is-zero' : ''}${level === scale ? ' is-outer' : ''}`} />
        ))}
        {/* Each axis's slice of the plate: the whole slice opens its list. */}
        {view.axes.map((axis, i) => {
          const a = axisAngle(i, count);
          return (
            <polygon key={axis.id} points={`${frame.cx},${frame.cy} ${at(reach * Math.cos(half), a - half)} ${at(reach, a)} ${at(reach * Math.cos(half), a + half)}`}
              className={`pradar__sector${openAxis === axis.id ? ' is-open' : ''}`} onClick={() => onAxis(axis.id)} />
          );
        })}
        {view.axes.map((axis, i) => {
          const a = axisAngle(i, count);
          const cos = Math.cos(a);
          const sin = Math.sin(a);
          return (
            <line key={axis.id} x1={frame.cx + frame.r0 * cos} y1={frame.cy + frame.r0 * sin} x2={frame.cx + (frame.R + 6) * cos} y2={frame.cy + (frame.R + 6) * sin}
              className={`pradar__axis${axis.value === null ? ' is-empty' : ''}${openAxis === axis.id ? ' is-open' : ''}`} />
          );
        })}
        {area && <path d={area} className={`pradar__area${points.length < 3 ? ' is-line' : ''}${view.allEstimated ? ' is-estimated' : ''}`} />}
        {levels.map(level => {
          const r = ringRadius(frame, level) * Math.cos(half);
          return (
            <text key={level} x={frame.cx + r * Math.cos(tickAngle)} y={frame.cy + r * Math.sin(tickAngle)} textAnchor="middle" dominantBaseline="central" className="pradar__tick">
              {f.number(level)}
            </text>
          );
        })}
        {points.map(point => {
          const axis = view.axes[point.index];
          return (
            <g key={point.axisId} className={`pradar__dot${point.estimated ? ' is-estimated' : ''}${openAxis === axis.id ? ' is-open' : ''}`} onClick={() => onAxis(axis.id)}>
              <title>{A.pointTitle(names[point.index], value(point.value), axis.known.length, point.estimated)}</title>
              {openAxis === axis.id && <circle cx={point.x} cy={point.y} r={frame.pointRadius + 4.5} className="pradar__halo" />}
              {/* A filled point is drawn a little larger, so it reads the same size as a hollow one beside it. */}
              <circle cx={point.x} cy={point.y} r={point.estimated ? frame.pointRadius : frame.pointRadius + 1.5} className="pradar__point" />
            </g>
          );
        })}
      </svg>
      {view.axes.map((axis, i) => {
        const a = axisAngle(i, count);
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        const name = names[i];
        const open = openAxis === axis.id;
        const common = {
          type: 'button' as const, 'aria-expanded': open, 'aria-controls': `learn-axis-${axis.id}`,
          'aria-label': L.axes.toggle(axis.value === null ? name : A.valued(name, value(axis.value), axis.estimated), axisSummary(axis, t)), onClick: () => onAxis(axis.id),
        };
        if (compact) {
          const r = frame.R + 18;
          return (
            <button key={axis.id} {...common} className={`pradar__badge${open ? ' is-open' : ''}${axis.configured.length ? '' : ' is-empty'}${marks?.has(axis.id) ? ' is-marked' : ''}`}
              style={{ left: frame.cx + r * cos, top: frame.cy + r * sin }} title={name}>
              {axis.number}
              {axis.value !== null && <span className={`pradar__badge-value pradar__badge-value--${badgeSide(cos, sin)}`} aria-hidden="true">{value(axis.value)}</span>}
            </button>
          );
        }
        // Beside the tip: centred above and below, to the side elsewhere; never wider than the room it has.
        const side = Math.abs(cos) < 0.2 ? 'middle' : cos > 0 ? 'start' : 'end';
        const x = frame.cx + tip * cos;
        const y = frame.cy + tip * sin;
        const maxWidth = side === 'middle' ? 2 * tip * Math.SQRT1_2 - 24 : side === 'start' ? layout.width - x - 2 : x - 2;
        const transform = side === 'middle' ? `translate(-50%, ${sin < 0 ? '-100%' : '0'})` : `translate(${side === 'start' ? '0' : '-100%'}, -50%)`;
        return (
          <button key={axis.id} {...common} className={`pradar__label pradar__label--${side}${open ? ' is-open' : ''}${axis.configured.length ? '' : ' is-empty'}`}
            style={{ left: x, top: y, maxWidth, transform }}>
            <span className="pradar__name">
              {marks?.has(axis.id) && <span className="pradar__mark" aria-hidden="true">{marks.get(axis.id)}</span>}
              {name}
              {axis.value !== null && <span className="pradar__value"> · {value(axis.value)}</span>}
            </span>
            {!axis.configured.length && <span className="pradar__empty">{A.empty}</span>}
          </button>
        );
      })}
    </div>
    {keyed && (
      <ol className="pradar__key" aria-label={A.list}>
        {view.axes.map((axis, i) => (
          <li key={axis.id} className={`pradar__key-row${axis.value === null ? ' is-empty' : ''}`}>
            <span className="pradar__key-num" aria-hidden="true">{axis.number}</span>
            <span className="pradar__key-name" title={names[i]}>
              {marks?.has(axis.id) && <span className="pradar__mark" aria-hidden="true">{marks.get(axis.id)}</span>}
              {names[i].split(/:\s/)[0]}
            </span>
            <span className="pradar__key-value">{axis.value === null ? A.noValueShort : value(axis.value)}</span>
          </li>
        ))}
      </ol>
    )}
  </>);
}

/**
 * The axes as a list, in the radar's order, each with the value its point
 * shows. Each opens to its skills with their full names, levels and statuses
 * as the API gives them: the breakdown behind the value. The skill waiting to
 * be split and anything to sort follow, always visible, and feed no value.
 */
function AxisList({ view, scale, openAxis, selectedId, onAxis, onSkill, evidenceBySkill, pendingBySkill, extrasOnly = false }: {
  view: AxisProjection; scale: number; openAxis: string | null; selectedId: string | null; onAxis: (id: string) => void; onSkill: (id: string) => void;
  evidenceBySkill: Map<string, LearningEvidence[]>; pendingBySkill: Map<string, LearningSnapshot['checkpoints']>; extrasOnly?: boolean;
}) {
  const { t, locale } = useI18n();
  const L = t.personal.learning;
  const A = L.axes;
  const value = useAxisValue();
  const row = (skill: LearningSkill) => (
    <CompetenceRow key={skill.id} skill={skill} scale={scale} selected={skill.id === selectedId}
      evidence={evidenceBySkill.get(skill.id)?.length ?? 0} pending={pendingBySkill.get(skill.id)?.length ?? 0} onSelect={() => onSkill(skill.id)} />
  );
  const openRef = useRef<HTMLLIElement>(null);
  const shown = useRef(false);
  // Opened from the radar on a narrow page, the list is below it: bring the axis into view. Not on the first render.
  useEffect(() => {
    if (!shown.current) { shown.current = true; return; }
    openRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [openAxis]);
  const toSort = view.unsorted.length + view.missing.length;
  return (
    <div className="paxes">
      {!extrasOnly && (
        <ol className="paxes__list" aria-label={A.list}>
          {view.axes.map(axis => {
            const open = openAxis === axis.id;
            return (
              <li key={axis.id} id={`learn-axis-${axis.id}`} ref={open ? openRef : undefined} className={`paxis${open ? ' is-open' : ''}${axis.configured.length ? '' : ' is-empty'}`}>
                <button type="button" className="paxis__head" aria-expanded={open} aria-controls={`learn-axis-${axis.id}-skills`} onClick={() => onAxis(axis.id)}>
                  <span className="paxis__num" aria-hidden="true">{axis.number}</span>
                  <span className="paxis__titles">
                    <span className="paxis__name">{axisLabel(axis.label, locale)}</span>
                    <span className="paxis__summary">{axisSummary(axis, t)}</span>
                  </span>
                  {axis.value !== null && (
                    <span className={`paxis__value${axis.estimated ? ' is-estimated' : ''}`}>
                      <i className="paxis__dot" aria-hidden="true" />{value(axis.value)}
                      <span className="sr-only"> {A.meanKind(axis.estimated)}</span>
                    </span>
                  )}
                  <ChevronDown size={16} className="paxis__chevron" aria-hidden="true" />
                </button>
                {open && (axis.skills.length
                  ? <ul id={`learn-axis-${axis.id}-skills`} className="pcomps">{axis.skills.map(row)}</ul>
                  : <p id={`learn-axis-${axis.id}-skills`} className="pcomps__empty">{axis.configured.length ? A.allMissing : A.empty}</p>)}
              </li>
            );
          })}
        </ol>
      )}
      {!extrasOnly && view.pending.length > 0 && (
        <section className="pextra" aria-labelledby="learn-pending">
          <h3 id="learn-pending" className="pextra__title"><CircleDashed size={15} aria-hidden="true" />{A.pending}</h3>
          <p className="pextra__note">{A.pendingNote}</p>
          <ul className="pcomps">{view.pending.map(row)}</ul>
        </section>
      )}
      {toSort > 0 && (
        <section className="pextra pextra--warn" aria-labelledby="learn-unsorted">
          <h3 id="learn-unsorted" className="pextra__title"><TriangleAlert size={15} aria-hidden="true" />{A.unsorted} <span className="block__count">{toSort}</span></h3>
          <p className="pextra__note">{A.unsortedNote}</p>
          <ul className="pcomps">
            {view.unsorted.map(row)}
            {view.missing.map(item => {
              const axisId = item.place.kind === 'axis' ? item.place.axisId : null;
              const axis = axisId ? view.axes.find(entry => entry.id === axisId) : null;
              return (
                <li key={`missing:${item.id}`} className="pcomp pcomp--missing">
                  <p className="pcomp__name"><code className="mono">{item.id}</code></p>
                  <p className="pcomp__meta">{axisId ? A.missing(axis ? axisLabel(axis.label, locale) : axisId) : A.missingPending}</p>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

/** One skill in an axis list: the API's name, level, status and note, and a way to open it. */
function CompetenceRow({ skill, scale, selected, evidence, pending, onSelect }: {
  skill: LearningSkill; scale: number; selected: boolean; evidence: number; pending: number; onSelect: () => void;
}) {
  const { t } = useI18n();
  const L = t.personal.learning;
  // The registry's own words for the level, when they say more than its number.
  const note = skill.note && skill.note.trim() !== String(skill.level ?? '') ? skill.note : null;
  return (
    <li className={`pcomp${selected ? ' is-selected' : ''}`}>
      <button type="button" className="pcomp__main" aria-pressed={selected} onClick={onSelect} title={skill.id}>
        <span className="pcomp__name">{skill.label}</span>
        <LevelMark skill={skill} scale={scale} />
      </button>
      <p className="pcomp__meta">
        {note && <span>{L.skill.note} · {note}</span>}
        <span>{L.evidenceCount(evidence)}</span>
        {pending > 0 && <span className="pcomp__pending"><Flag size={13} aria-hidden="true" />{L.pendingCount(pending)}</span>}
      </p>
    </li>
  );
}

function SkillDetail({ skill, place, scale, evidence, actions, checkpoints, onSkill, skills, sourceDay, close }: {
  skill: LearningSkill; place: string; scale: number; evidence: LearningEvidence[]; actions: LearningAction[]; checkpoints: LearningSnapshot['checkpoints'];
  onSkill: (id: string) => void; skills: Map<string, LearningSkill>; sourceDay: string | null; close: string;
}) {
  const { t } = useI18n();
  const S = t.personal.learning.skill;
  return (
    <section className="pskill" aria-labelledby="learn-skill-title">
      <header className="pskill__head">
        <div className="pskill__titles">
          <p className="eyebrow">{place}</p>
          <h3 id="learn-skill-title" className="pskill__title">{skill.label}</h3>
          <p className="pskill__meta"><LevelMark skill={skill} scale={scale} /></p>
          {skill.note && <p className="pcard__text"><b>{S.note} · </b>{skill.note}</p>}
        </div>
        <Link to={close} className="icon-btn" aria-label={S.close} title={S.close}><X size={16} aria-hidden="true" /></Link>
      </header>
      <div className="pskill__cols">
        <div>
          <h4 className="pskill__col">{S.evidence} <span className="block__count">{evidence.length}</span></h4>
          {evidence.length ? <ul className="pevidence pevidence--compact">{evidence.slice(0, 8).map(item => <EvidenceItem key={item.id} item={item} onSkill={onSkill} skills={skills} compact />)}</ul>
            : <p className="pcard__missing">{S.noEvidence}</p>}
        </div>
        <div>
          <h4 className="pskill__col">{S.actions} <span className="block__count">{actions.length}</span></h4>
          {actions.length ? <ul className="pactions">{actions.map(action => <li key={action.id}><ActionLine action={action} onSkill={onSkill} skills={skills} sourceDay={sourceDay} /></li>)}</ul>
            : <p className="pcard__missing">{S.noActions}</p>}
        </div>
        <div>
          <h4 className="pskill__col">{S.checkpoints} <span className="block__count">{checkpoints.length}</span></h4>
          {checkpoints.length
            ? <ul className="pcheckpoints">
              {checkpoints.map(checkpoint => (
                <li key={checkpoint.id}>
                  <p className="paction__meta"><span className="tag">{checkpoint.status}</span></p>
                  {checkpoint.next && <p className="pcard__text">{S.next(checkpoint.next)}</p>}
                  <SessionLinks ids={checkpoint.sessionIds} />
                </li>
              ))}
            </ul>
            : <p className="pcard__missing">{S.noCheckpoints}</p>}
        </div>
      </div>
    </section>
  );
}

/** Attempts per day: solid for independent ones. A day without a count is "none recorded", drawn as a dot, never as a level. */
function DailyChart({ daily, day, onDay, skillId }: { daily: LearningSnapshot['daily']; day: string | null; onDay: (day: string) => void; skillId: string | null }) {
  const { t, f } = useI18n();
  const L = t.personal.learning;
  const byDate = useMemo(() => new Map(daily.map(entry => [entry.date, entry] as const)), [daily]);
  const days = useMemo(() => dayRange(daily.map(entry => entry.date)), [daily]);
  const max = Math.max(1, ...daily.map(entry => entry.attempts));
  const [focus, setFocus] = useState<string | null>(null);
  const current = focus && days.includes(focus) ? focus : day && days.includes(day) ? day : days[days.length - 1];

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const at = days.indexOf(current);
    const to = event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? days.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    const next = days[Math.max(0, Math.min(days.length - 1, to))];
    setFocus(next);
    (event.currentTarget.querySelector(`[data-day="${next}"]`) as HTMLElement | null)?.focus();
  }

  const label = (value: string) => f.shortDay(value);
  if (!days.length) return <p className="pcard__missing">{L.noDaily}</p>;
  return (
    <div className="pdaily">
      <div className="pdaily__legend" aria-hidden="true">
        <span><i className="pdaily__key pdaily__key--ind" />{L.legendIndependent}</span>
        <span><i className="pdaily__key" />{L.legendAll}</span>
      </div>
      <div className="pdaily__bars" role="group" aria-label={L.daily} onKeyDown={onKeyDown}>
        {days.map(value => {
          const entry = byDate.get(value);
          const attempts = entry?.attempts ?? 0;
          const independent = Math.min(attempts, entry?.independentAttempts ?? 0);
          const dim = skillId !== null && !(entry?.skillIds.includes(skillId) ?? false);
          return (
            <button key={value} type="button" data-day={value} tabIndex={value === current ? 0 : -1} aria-pressed={day === value}
              className={`pday${entry ? '' : ' is-none'}${dim ? ' is-dim' : ''}${day === value ? ' is-selected' : ''}`}
              aria-label={entry ? L.dayLabel(f.longDay(value), attempts, independent) : L.dayNone(f.longDay(value))}
              title={entry ? L.dayLabel(label(value), attempts, independent) : L.dayNone(label(value))}
              onFocus={() => setFocus(value)} onClick={() => onDay(value)}>
              {entry && attempts > 0
                ? (
                  <span className="pday__bar" style={{ height: `${Math.max(6, (attempts / max) * 100)}%` }}>
                    <span className="pday__ind" style={{ height: `${(independent / attempts) * 100}%` }} />
                  </span>
                )
                : <span className="pday__dot" />}
            </button>
          );
        })}
      </div>
      <div className="pdaily__axis" aria-hidden="true">
        <span>{label(days[0])}</span>
        {days.length > 2 && <span>{label(days[Math.floor(days.length / 2)])}</span>}
        <span>{label(days[days.length - 1])}</span>
      </div>
    </div>
  );
}

function EvidenceSection({ evidence, day, onClearDay, onSkill, skills }: {
  evidence: LearningEvidence[]; day: string | null; onClearDay: () => void; onSkill: (id: string) => void; skills: Map<string, LearningSkill>;
}) {
  const { t, f } = useI18n();
  const L = t.personal.learning;
  const [limit, setLimit] = useState(8);
  const list = day ? evidence.filter(item => parisDay(item.at) === day) : evidence;
  const shown = day ? list : list.slice(0, limit);
  return (
    <section className="psection" aria-labelledby="learn-evidence">
      <div className="psection__row">
        <h2 id="learn-evidence" className="psection__title">{day ? L.evidenceOn(f.longDay(day)) : L.evidence}</h2>
        {day && <button type="button" className="btn btn--ghost btn--sm" onClick={onClearDay}>{L.clearDay}</button>}
      </div>
      {shown.length === 0
        ? <p className="pcard__missing">{day ? L.noEvidenceDay : L.noEvidence}</p>
        : <ul className="pevidence">{shown.map(item => <EvidenceItem key={item.id} item={item} onSkill={onSkill} skills={skills} />)}</ul>}
      {!day && list.length > limit && (
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => setLimit(value => value + 12)}>{L.more(list.length - limit)}</button>
      )}
    </section>
  );
}

function EvidenceItem({ item, onSkill, skills, compact = false }: {
  item: LearningEvidence; onSkill: (id: string) => void; skills: Map<string, LearningSkill>; compact?: boolean;
}) {
  const { t, f } = useI18n();
  const now = useNow();
  const L = t.personal.learning;
  return (
    <li className="pev">
      <p className="pev__head">
        <time dateTime={item.at} title={f.fullDateTime(item.at)} className="pev__time">{f.shortTime(item.at, now)}</time>
        <span className="pev__title">{item.title}</span>
        {item.kind && <span className="tag">{item.kind}</span>}
      </p>
      <p className="pev__meta">
        {item.result && <span className="pev__result">{item.result}</span>}
        {item.assistance && <span>{L.assistance(item.assistance)}</span>}
        {!compact && item.skillIds.map(id => <SkillChip key={id} id={id} skills={skills} onSkill={onSkill} />)}
      </p>
      {item.proof && (
        <details className="pev__proof">
          <summary>{L.proof}</summary>
          <p>{item.proof}</p>
        </details>
      )}
    </li>
  );
}
