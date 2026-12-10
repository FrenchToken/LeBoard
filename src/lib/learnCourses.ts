import type { CourseView } from '../../shared/artifacts';
import type { NowView } from '../../shared/project-plan';

/*
 * #526, Learn's « Courses » tab: the rules that turn what the Board already knows into rows. Pure; nothing here scores or
 * guesses. A course shows its title and its number of sections. Its next section shows only when the course's own accepted
 * path names a next question (`CourseView.next`) and exactly one section holds that question's page; else nothing. No
 * progress per course is stored: the tab shows no bar and no percentage.
 */

export interface CourseRow { id: string; title: string; sections: number; next: string | null; nextArtifactId: string | null }

/** The next section: its title and the page of the course's next question that it holds; null when the Board cannot prove one. */
export function nextSectionOf(course: Pick<CourseView, 'next' | 'sections'>): { title: string; artifactId: string } | null {
  const artifactId = course.next[0]?.artifactId;
  if (!artifactId) return null;
  const holders = course.sections.filter(section => section.artifactIds.includes(artifactId));
  return holders.length === 1 ? { title: holders[0].title, artifactId } : null;
}

/** The title of the section that holds the page of the course's next question, or null when the Board cannot prove one. */
export const nextSection = (course: Pick<CourseView, 'next' | 'sections'>): string | null => nextSectionOf(course)?.title ?? null;

export const courseRow = (course: Pick<CourseView, 'id' | 'title' | 'next' | 'sections'>): CourseRow => {
  const next = nextSectionOf(course);
  return { id: course.id, title: course.title, sections: course.sections.length, next: next?.title ?? null, nextArtifactId: next?.artifactId ?? null };
};

/** Where a course row opens: its course view when it has one; else the page of its proven next section; else nowhere (a plain row). */
export const courseTarget = (row: Pick<CourseRow, 'id' | 'nextArtifactId'>, collectionIds: ReadonlySet<string>): { kind: 'course' | 'page'; id: string } | null =>
  collectionIds.has(row.id) ? { kind: 'course', id: row.id } : row.nextArtifactId ? { kind: 'page', id: row.nextArtifactId } : null;

export interface ContinueRow { text: string; who: string; minutes: number | null; note: string | null; inProgress: boolean; link: string | null }

/** His current step is the Learning plan's NOW (the same step the Overview shows). A finished or absent NOW is no current step. */
export function continueRow(now: Pick<NowView, 'text' | 'who' | 'minutes' | 'note' | 'link' | 'taskState'> | null | undefined): ContinueRow | null {
  if (!now || !now.text.trim() || now.taskState === 'done') return null;
  return { text: now.text, who: now.who, minutes: now.minutes, note: now.note || null, inProgress: now.taskState === 'in-progress', link: now.link || null };
}
