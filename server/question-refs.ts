import type { RefTarget } from '../shared/card-ref';
import { refsOf } from '../shared/card-context';
import type { QuestionDocument } from '../shared/attention';

/*
 * #384: on post and revise, the Board resolves each `ref` of a card's context. An object it does not have is refused
 * by name (QUESTION_REF_UNRESOLVED), so a card never shows « Not found » to him.
 */
export interface RefResolver {
  /** The served HTML of a Board page's latest version, or of the version given (#395), or null. */
  page(id: string, version?: number): string | null;
  /** The heading ids of a Library document, [] for a document without headings, or null when it does not exist. */
  document(id: string): string[] | null;
  /** The number of lines of a project's linked file, or null when the link does not exist. */
  file(project: string, link: string): number | null;
  /** The number of data rows of a project's linked CSV, or null. */
  rows(project: string, link: string): number | null;
  project(ref: string): boolean;
  ticket(ref: string): Promise<boolean>;
}

const stepIn = (html: string, step: string) => new RegExp(`(?:data-mb-step|id)\\s*=\\s*["']${step.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`).test(html);

async function why(target: RefTarget, resolve: RefResolver): Promise<string | null> {
  switch (target.kind) {
    case 'page-step': {
      if (resolve.page(target.page) === null) return 'names no Board page';
      const html = target.version === undefined ? resolve.page(target.page) : resolve.page(target.page, target.version);
      if (html === null) return `names version ${target.version} of that page, which does not exist`;
      return target.step && !stepIn(html, target.step) ? `names no step "${target.step}" on ${target.version === undefined ? 'that page' : `version ${target.version} of that page`}` : null;
    }
    case 'document': { const ids = resolve.document(target.document); return ids === null ? 'names no Library document' : target.section && !ids.includes(target.section) ? `names no heading "${target.section}" in that document` : null; }
    case 'file-range': { const lines = resolve.file(target.project, target.link); return lines === null ? 'names no file linked to that project' : target.from > lines ? `starts after the file's last line (${lines})` : null; }
    case 'table-row': { const rows = resolve.rows(target.project, target.link); return rows === null ? 'names no CSV file linked to that project' : target.row > rows ? `names record ${target.row}; the table has ${rows}` : null; }
    case 'project': return resolve.project(target.project) ? null : 'names no project';
    case 'ticket': return await resolve.ticket(target.ticket) ? null : 'names no Work ticket, or more than one';
  }
}

/** Every ref the Board cannot resolve, with where it is and why. */
export async function unresolvedRefs(doc: Pick<QuestionDocument, 'context' | 'parts' | 'options' | 'preview'> | null | undefined, resolve: RefResolver) {
  const missing: { where: string; ref: string; why: string }[] = [];
  for (const item of refsOf(doc)) { const problem = await why(item.target, resolve); if (problem) missing.push({ where: item.where, ref: item.ref, why: problem }); }
  return missing;
}
