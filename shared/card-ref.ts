/*
 * #384: a `ref` context block names a real object; the Board draws the object itself, and a click opens it. The agent
 * copies nothing. Reference first; else draw (`figure`); text last.
 *
 *   page-step   ref: a Board page id (or /artifacts/<id>), optionally pinned to a version as <id>@<version> (#395)
 *               range: the step (data-mb-step or id), optional
 *   document    ref: a Library document id (or /bibliotheque/<id>) range: a heading block id, optional
 *   file-range  ref: <project id>/<file link id>                  range: lines "12-30", optional (80 lines at most)
 *   table-row   ref: <project id>/<CSV file link id>              range: the record number, 1 = first data row
 *   project     ref: a local project id or slug
 *   ticket      ref: a Work ticket id, "#384" or "owner/repo#384"
 */
export const REF_KINDS = ['page-step', 'document', 'file-range', 'table-row', 'project', 'ticket'] as const;
export type RefKind = typeof REF_KINDS[number];
export interface RefBlock { type: 'ref'; kind: RefKind; ref: string; range?: string; caption?: string }

export const FILE_LINES = 80;
const ID = /^[\w.:-]{1,200}$/;

export type RefTarget =
  | { kind: 'page-step'; page: string; step: string | null; version?: number }
  | { kind: 'document'; document: string; section: string | null }
  | { kind: 'file-range'; project: string; link: string; from: number; to: number }
  | { kind: 'table-row'; project: string; link: string; row: number }
  | { kind: 'project'; project: string }
  | { kind: 'ticket'; ticket: string; number: number | null; repository: string | null };

/** What a `ref` block points at, or why it cannot point at anything. Shape only: the Board resolves the object itself. */
export function refTarget(block: Pick<RefBlock, 'kind' | 'ref' | 'range'>): RefTarget | { error: string } {
  const ref = block.ref.trim(), range = block.range?.trim() || null;
  const fail = (why: string) => ({ error: `ref ${block.kind} "${block.ref}": ${why}` });
  const projectLink = () => { const [project, link, ...rest] = ref.split('/'); return project && link && !rest.length && ID.test(project) && ID.test(link) ? { project, link } : null; };
  switch (block.kind) {
    case 'page-step': {
      // #395: "<id>@<version>" pins the version the card asks about; without it the card shows the newest.
      const [page, pinned, ...extra] = ref.replace(/^(?:https?:\/\/[^/]+)?\/artifacts\//, '').split(/[?#]/)[0].split('@');
      if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(page) || extra.length) return fail('give the Board page id, for example "sample-page", or pin a version: "sample-page@2".');
      if (pinned !== undefined && !/^[1-9]\d{0,5}$/.test(pinned)) return fail('a pinned version is a whole number from 1, for example "sample-page@2".');
      if (range && !/^[A-Za-z][\w:-]{0,160}$/.test(range)) return fail('range is the step id, for example "landing".');
      return { kind: 'page-step', page, step: range, ...(pinned !== undefined ? { version: Number(pinned) } : {}) };
    }
    case 'document': {
      const document = ref.replace(/^(?:https?:\/\/[^/]+)?\/bibliotheque\//, '').split(/[?#]/)[0];
      if (!/^[a-z0-9][a-z0-9-]{0,159}$/.test(document)) return fail('give the Library document id, for example "sample-notes".');
      if (range && !/^[\w:-]{1,160}$/.test(range)) return fail('range is a heading block id.');
      return { kind: 'document', document, section: range };
    }
    case 'file-range': {
      const at = projectLink();
      if (!at) return fail('give "<project id>/<file link id>".');
      const lines = range ? /^(\d{1,6})(?:-(\d{1,6}))?$/.exec(range) : null;
      if (range && !lines) return fail('range is lines, for example "12-30".');
      const from = lines ? Number(lines[1]) : 1, to = lines ? Number(lines[2] ?? lines[1]) : FILE_LINES;
      if (from < 1 || to < from) return fail('the range starts at line 1 or later and ends after it starts.');
      if (to - from + 1 > FILE_LINES) return fail(`show at most ${FILE_LINES} lines.`);
      return { kind: 'file-range', ...at, from, to };
    }
    case 'table-row': {
      const at = projectLink();
      if (!at) return fail('give "<project id>/<CSV file link id>".');
      if (!range || !/^[1-9]\d{0,6}$/.test(range)) return fail('range is the record number, 1 for the first data row.');
      return { kind: 'table-row', ...at, row: Number(range) };
    }
    case 'project':
      return ID.test(ref) ? { kind: 'project', project: ref } : fail('give the project id or slug.');
    case 'ticket': {
      const number = /^(?:([\w.-]+\/[\w.-]+))?#(\d{1,7})$/.exec(ref);
      if (number) return { kind: 'ticket', ticket: ref, number: Number(number[2]), repository: number[1] ?? null };
      return ID.test(ref) ? { kind: 'ticket', ticket: ref, number: null, repository: null } : fail('give the Work ticket id, or "#384".');
    }
  }
}
