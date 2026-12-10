import { useMemo } from 'react';
import { ArrowRight, ChevronRight } from 'lucide-react';
import { api } from '../api';
import { Link, paths } from '../router';
import { useI18n } from '../i18n';
import { useResource, useVisibleInterval } from '../lib/hooks';
import { usePrivateDisplay } from '../lib/privacy';
import { axisLabel, projectAxes } from '../lib/learningAxes';
import { treeAxisConfig } from '../lib/libraryTree';
import { improveNext, levelCounts, shortAxisName } from '../lib/learnOverview';
import { SkillRadar } from '../views/Learning';
import { dayText, stepLink, stepVerb, useOneDecimal } from '../views/LearnOverview';
import '../styles/learn-overview.css';

/*
 * Today's skills card (#264, card A, approved 15 Nov 2026): under Tonight's
 * review, a small radar, the lowest areas and one next step, with a way into
 * Learn. The same numbers and the same step as Learn's Overview, from the
 * same reads. Nothing shows while they load or when there is no skill yet.
 */

const REFRESH_MS = 5 * 60_000;
const noop = () => {};

/** The reads behind the skills card, shared with Today's Learning card (#275). */
export function useSkillsCard() {
  const learning = useResource('today:skills:learning', (_, signal) => api.learning(signal));
  const tree = useResource('today:skills:tree', (_, signal) => api.libraryTree(signal));
  const library = useResource('today:skills:artifacts', (_, signal) => api.artifacts(signal));
  const courses = useResource('today:skills:courses', (_, signal) => api.courses(signal));
  useVisibleInterval(learning.refresh, REFRESH_MS);
  const data = usePrivateDisplay(learning.data);
  const treeView = usePrivateDisplay(tree.data);
  const view = useMemo(() => (data && treeView?.tree ? projectAxes(data.skills, treeAxisConfig(treeView.tree)) : null), [data, treeView]);
  const attempts = useMemo(() => courses.data?.courses.flatMap(course => course.attempts) ?? [], [courses.data]);
  const rawImprove = useMemo(() => (view ? improveNext({ axes: view.axes, tree: treeView?.tree ?? null, documents: library.data?.artifacts ?? [], attempts }) : []),
    [view, treeView, library.data, attempts]);
  const improve = usePrivateDisplay(rawImprove);
  return { data, view, improve };
}

export function SkillsCard() {
  const { t, f, locale } = useI18n();
  const O = t.apprendre.overview;
  const C = O.card;
  const one = useOneDecimal();
  const { data, view, improve } = useSkillsCard();
  if (!data || !view || data.skills.length === 0) return null;
  const counts = levelCounts(data.skills);
  const step = improve.find(item => item.step)?.step ?? null;
  const lowest = improve.map(item => `${shortAxisName(axisLabel(item.axis.label, locale))} ${one(item.axis.value ?? 0)}`).join(' · ');
  const meta = step ? (step.kind === 'answer' ? C.readOn(dayText(step.readAt, f, O.none)) : `${step.document.title} · ${O.readMeta}`) : '';
  return (
    <section className="lskills" aria-labelledby="today-skills">
      <div className="lskills__radar"><SkillRadar view={view} scale={data.levelScale} openAxis={null} onAxis={noop} mini /></div>
      <div className="lskills__body">
        <div className="lskills__head">
          <h2 id="today-skills">{C.title} <span>· {counts.measured ? C.measured(counts.measured) : C.allEstimated}</span></h2>
          <Link to={paths.progres()} className="lskills__open">{C.open}<ChevronRight size={14} aria-hidden="true" /></Link>
        </div>
        {lowest && <p className="lskills__line">{C.lowest(lowest)}</p>}
        {step && (
          <div className="lov-step">
            <div className="lov-step__what">
              <span className="lov-step__verb">{C.next(stepVerb(step, O))}</span>
              <Link to={paths.savoir(step.topic.id)} className="lov-step__title">{step.topic.title}</Link>
              <span className="lov-step__meta" title={meta}>{meta}</span>
            </div>
            <Link to={stepLink(step)} className="btn btn--secondary btn--sm lov-step__go">
              {step.kind === 'answer' ? O.answerButton : O.readButton}<ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}
