export interface PageHeading { id: string; level: number; text: string; top: number; anchors: string[] }
export interface OutlineQuestion { id: string; requestId: string; partId?: string; step: string; text: string; answered: boolean }
/** The first heading at an anchor owns its questions. Subheadings do not duplicate them. */
export function questionsAtHeadings(items: PageHeading[], questions: OutlineQuestion[]): Map<string, OutlineQuestion[]> {
  const groups = new Map<string, OutlineQuestion[]>(), seen = new Set<string>();
  for (const question of questions) {
    if (seen.has(question.id)) continue;
    const heading = items.find(item => item.id === question.step) ?? items.find(item => item.anchors.includes(question.step));
    if (!heading) continue;
    seen.add(question.id); groups.set(heading.id, [...(groups.get(heading.id) ?? []), question]);
  }
  return groups;
}
