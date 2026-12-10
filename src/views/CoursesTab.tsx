import { useMemo } from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';
import type { CoursesSnapshot } from '../../shared/artifacts';
import { LEARNING_PLAN } from '../../shared/project-plan';
import { NoteText } from '../components/NoteText';
import { usePlanView } from '../components/PlanSections';
import { Link, paths } from '../router';
import { useI18n } from '../i18n';
import { usePrivateDisplay } from '../lib/privacy';
import { isBoardPath } from '../lib/planPage';
import { continueRow, courseRow, courseTarget } from '../lib/learnCourses';
import type { ApiFailure } from '../api';
import type { Resource } from '../lib/hooks';

/*
 * #526: Learn's « Courses » tab, where his real courses are listed without changing Learn's first screen (his answer of
 * 19/11: « Keep today »). Two blocks: « Continue » (his current step: the Learning plan's NOW, the step the Overview
 * shows; absent when there is none) and « Your courses » (one row per course, read from `GET /api/courses`, already read by
 * Learn). A course opens in place in the course view that exists (`/apprendre/sources/<course>`; `/cours/<course>` still lands there).
 * No progress per course is stored, so none is drawn.
 */

export function CoursesMain({ courses, collectionIds }: { collectionIds: ReadonlySet<string>; courses: Pick<Resource<CoursesSnapshot>, 'data' | 'error' | 'reload'> & { error: ApiFailure | null } }) {
  const { t } = useI18n();
  const C = t.apprendre.courses;
  const plan = usePlanView(LEARNING_PLAN);
  const rawNow = useMemo(() => continueRow(plan.view?.now), [plan.view]);
  const now = usePrivateDisplay(rawNow);
  const rawRows = useMemo(() => courses.data?.courses.map(courseRow) ?? null, [courses.data]);
  const rows = usePrivateDisplay(rawRows);
  // The plan is read before the body shows, so the « Continue » block never pushes the rows down when it arrives.
  const settled = plan.view !== null || plan.error !== null;
  const lead = !settled || (rows === null && !courses.error) ? C.loading : rows === null ? C.failed : rows.length === 0 ? C.empty : C.count(rows.length);
  return (
    <div className="view view--scroll apage-view">
      <div className="apage apage--wide ac">
        <header className="apage__head">
          <h1 className="apage__title">{C.title}</h1>
          <p className="apage__lead" role="status">{lead}</p>
        </header>
        {settled && rows === null && courses.error && (
          <div role="alert"><button type="button" className="btn btn--secondary btn--sm" onClick={courses.reload}><RefreshCw size={14} aria-hidden="true" />{C.retry}</button></div>
        )}
        {settled && now && (
          <section className="ac__block" aria-labelledby="ac-continue">
            <h2 className="lov__h2" id="ac-continue">{C.continue}</h2>
            <div className="ac__now">
              <div className="ac__now-what">
                <span className="ac__now-text">{now.text}</span>
                <span className="ac__now-meta">
                  {[now.inProgress ? t.planPage.inProgress : null, now.who === 'You' ? t.planPage.you : now.who, now.minutes ? t.planPage.minutes(now.minutes) : null].filter(Boolean).join(' · ')}
                  {now.note ? <>{' · '}<NoteText text={now.note} /></> : null}
                </span>
              </div>
              {/* A link that a privacy mask turned into a label is neither a Board path nor an http(s) address: no button then. */}
              {now.link && (isBoardPath(now.link)
                ? <Link to={now.link} className="btn btn--primary ac__resume">{now.inProgress ? C.resume : C.open}</Link>
                : /^https?:\/\//.test(now.link)
                  ? <a href={now.link} className="btn btn--primary ac__resume" target="_blank" rel="noreferrer noopener">{now.inProgress ? C.resume : C.open}</a>
                  : null)}
            </div>
          </section>
        )}
        {settled && rows !== null && rows.length > 0 && (
          <ul className="ac__list" aria-label={C.title}>
            {rows.map((row, index) => (
              <li key={`${index}:${row.id}`} className="ac__row">
                {/* A course opens its course view; with none, the page of its proven next section; with neither, a plain row. */}
                {(() => {
                  const target = courseTarget(row, collectionIds);
                  return target
                    ? <Link to={paths.sources(target.id)} className="ac__link"><span className="ac__text"><RowText row={row} /></span><ChevronRight size={18} className="ract__chevron ac__chevron" aria-hidden="true" /></Link>
                    : <div className="ac__link ac__link--plain"><span className="ac__text"><RowText row={row} /></span></div>;
                })()}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function RowText({ row }: { row: { title: string; sections: number; next: string | null } }) {
  const C = useI18n().t.apprendre.courses;
  return (
    <>
      <span className="ac__title">{row.title}</span>
      <span className="ac__sub">{C.sections(row.sections)}{row.next ? ` · ${C.next(row.next)}` : ''}</span>
    </>
  );
}
