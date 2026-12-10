import { ArrowRight, BookOpenCheck, BookMarked } from 'lucide-react';
import { usePrivateRow } from '../lib/todayPrivacy';
import type { ArtifactSummary, CourseView } from '../../shared/artifacts';
import { api } from '../api';
import { Link, paths } from '../router';
import { useI18n } from '../i18n';
import { useResource, useVisibleInterval } from '../lib/hooks';
import { useQuestion, useRegisteredArtifacts } from '../lib/artifacts';

/*
 * One calm line on Today, from real records only: the next question a course
 * proposes, else a document you left part-way through. Nothing when there is
 * neither, or when they can't be read: never a placeholder, a count or an
 * urgent card, and never anything in the Inbox.
 */

const COURSES_MS = 5 * 60_000;

export function LearningEntry() {
  const courses = useResource('today:courses', (_, signal) => api.courses(signal));
  useVisibleInterval(courses.refresh, COURSES_MS);
  const artifacts = useRegisteredArtifacts();
  const course = courses.data?.courses.find(item => item.next.length > 0) ?? null;
  if (course) return <CourseNext course={course} />;
  // Unfinished reading: a resume marker you left, not marked read. Pinned first, then the most recently registered.
  const resume = (artifacts ?? [])
    .filter(artifact => (artifact.position || artifact.pagePosition) && !artifact.readAt && artifact.stored)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (Date.parse(b.registeredAt) || 0) - (Date.parse(a.registeredAt) || 0))[0];
  return resume ? <ResumeDocument artifact={resume} /> : null;
}

function CourseNext({ course }: { course: CourseView }) {
  const { t } = useI18n();
  const e = t.artifacts.today;
  const next = course.next[0];
  const { question } = useQuestion(next.artifactId, next.questionId);
  const source = course.artifacts.find(artifact => artifact.id === next.artifactId) ?? null;
  // On Today, a course step that names the private topic is one private line, with no link (lib/todayPrivacy).
  const { masked } = usePrivateRow([course.title, question?.title, source?.title, next.artifactId, next.questionId]);
  if (masked) return <PrivateEntry />;
  return (
    <Link to={paths.artifact(next.artifactId, { question: next.questionId })} className="brief-entry brief-entry--learn">
      <span className="brief-entry__mark" aria-hidden="true"><BookOpenCheck size={16} /></span>
      <span className="brief-entry__body">
        <span className="brief-entry__head">
          <span className="brief-entry__label">{e.continue}</span>
          <span className="brief-entry__status">{course.title} · {t.artifacts.courses.reason[next.reason]}</span>
        </span>
        <span className="brief-entry__text">{question?.title ?? source?.title ?? t.artifacts.courses.question(next.questionId)}</span>
      </span>
      <span className="brief-entry__go">{e.open}<ArrowRight size={14} aria-hidden="true" /></span>
    </Link>
  );
}

function ResumeDocument({ artifact }: { artifact: ArtifactSummary }) {
  const { t } = useI18n();
  const e = t.artifacts.today;
  const { masked } = usePrivateRow([artifact.title, artifact.summary, artifact.id]);
  if (masked) return <PrivateEntry />;
  return (
    <Link to={paths.library(artifact.id)} className="brief-entry brief-entry--learn">
      <span className="brief-entry__mark" aria-hidden="true"><BookMarked size={16} /></span>
      <span className="brief-entry__body">
        <span className="brief-entry__head">
          <span className="brief-entry__label">{e.resume}</span>
          <span className="brief-entry__status">{t.artifacts.kinds[artifact.kind]} · {t.artifacts.library.notRead}</span>
        </span>
        <span className="brief-entry__text">{artifact.title}</span>
      </span>
      <span className="brief-entry__go">{e.open}<ArrowRight size={14} aria-hidden="true" /></span>
    </Link>
  );
}

function PrivateEntry() {
  const { t } = useI18n();
  return <p className="brief-entry brief-entry--learn is-private"><span className="brief-entry__text tv2__private">{t.today.v2.privateItem}</span></p>;
}
