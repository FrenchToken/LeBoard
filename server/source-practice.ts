import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { resolveQuote } from '../shared/page-notes';
import { blocksText, normalizeQuote, sourcePath } from '../shared/sources';
import { PRACTICE_DECISIONS, PRACTICE_MATCHES, PRACTICE_TOPIC_FAMILIES, raisesLine, type PracticeDecision, type PracticeImportResult, type PracticeMatch, type PracticeRow } from '../shared/source-practice';
import { SourceLibrary } from './sources';
import { parisDay } from './calendar-validation';

/** At most this many lines reach the owner per Paris day, best-ranked first. */
export const PRACTICE_LINES_PER_DAY = 3;

/*
 * #445 Practice rows. `source_practice` is filled from every `knowledge/sources/<id>/practice.json` (re-runnable: a row is
 * keyed by its source and section). The file owns the content; the Board owns the decision, so a re-import never changes
 * `decision`, `decided_at`, `words` or `touched_at`. Nothing here writes a file.
 */

export class PracticeError extends Error {
  constructor(readonly code: string, readonly status: 400 | 404 | 409 = 404) { super(code); }
}

const Text = (max: number) => z.string().trim().min(1).max(max);
const FileRow = z.object({
  section: Text(300), quote: Text(8000), ourRule: z.string().trim().max(4000).nullable().optional(),
  match: z.enum(PRACTICE_MATCHES), weDo: z.string().trim().max(4000).nullable().optional(),
}).passthrough();

export const PracticeDecideSchema = z.object({
  decision: z.enum(['adopted', 'partly', 'declined']),
  /** His words: required when he adopts all or part of a row. */
  words: z.string().trim().max(2000).optional(),
}).strict().refine(v => v.decision === 'declined' || !!v.words, { message: 'His words are required with adopted or partly.' });

export const PracticeSearchSchema = z.object({
  query: z.string().max(300).optional(),
  topics: z.array(z.string().min(1).max(60)).max(12).optional(),
  /** `true`: the work touches these rows, so the lines can reach the owner (first touch only). */
  touch: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();

interface Stored {
  id: string; source_id: string; source_title: string; source_url: string | null; publisher: string | null; section: string; quote: string;
  our_rule: string | null; match: PracticeMatch; we_do: string | null; found: number | null; decision: PracticeDecision;
  decided_at: string | null; words: string | null; touched_at: string | null;
}

const MATCH_ORDER: Record<PracticeMatch, number> = { differs: 0, none: 1, partly: 2, same: 3 };
const slug = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'row';
const fold = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
const words = (text: string) => fold(text).match(/[a-z0-9]{3,}/g) ?? [];
/** A word and its family: « review » reaches « check », « rule » and « verification ». */
export function topicTokens(input: string[]): Set<string> {
  const out = new Set<string>();
  for (const word of input.flatMap(words)) {
    out.add(word);
    for (const family of PRACTICE_TOPIC_FAMILIES) if (family.includes(word)) family.forEach(member => out.add(member));
  }
  return out;
}
/** A shared stem of five letters counts as the same word: « checks » and « checking ». */
const stem = (word: string) => word.slice(0, 5);

export class SourcePractice {
  constructor(private db: DatabaseSync, private clock = () => new Date()) {
    db.exec(`CREATE TABLE IF NOT EXISTS source_practice(
      id TEXT PRIMARY KEY, source_id TEXT NOT NULL, source_title TEXT NOT NULL, source_url TEXT, publisher TEXT, section TEXT NOT NULL,
      quote TEXT NOT NULL, our_rule TEXT, match TEXT NOT NULL, we_do TEXT, found INTEGER,
      decision TEXT NOT NULL DEFAULT 'open', decided_at TEXT, words TEXT, touched_at TEXT, imported_at TEXT NOT NULL,
      UNIQUE(source_id, section));
      CREATE INDEX IF NOT EXISTS source_practice_decision ON source_practice(decision, match);`);
  }

  /** Reads every source's `practice.json` into the table. Run again at any time: it adds only new rows. */
  importAll(library: SourceLibrary): PracticeImportResult {
    const result: PracticeImportResult = { sources: 0, added: 0, updated: 0, skipped: 0 };
    const now = this.clock().toISOString();
    const insert = this.db.prepare(`INSERT INTO source_practice(id,source_id,source_title,source_url,publisher,section,quote,our_rule,match,we_do,found,imported_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
    const update = this.db.prepare(`UPDATE source_practice SET source_title=?,source_url=?,publisher=?,quote=?,our_rule=?,match=?,we_do=?,found=?,imported_at=? WHERE id=?`);
    const find = this.db.prepare('SELECT * FROM source_practice WHERE source_id=? AND section=?');
    const taken = this.db.prepare('SELECT 1 FROM source_practice WHERE id=?');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const meta of library.list().metas) {
        const file = library.practice(meta.id);
        if (!file) { if (library.hasPractice(meta.id)) console.warn(`[practice] ${meta.id}/practice.json could not be read: not a list of rows`); continue; }
        result.sources++;
        const { blocks } = library.version(meta);
        const text = blocks ? blocksText(blocks) : null;
        const seen = new Set<string>();
        for (const raw of file.rows) {
          const parsed = FileRow.safeParse(raw);
          if (!parsed.success || seen.has(parsed.data.section)) { result.skipped++; continue; }
          seen.add(parsed.data.section);
          const row = parsed.data;
          // No row text is invented: a quote that the source's text does not hold is stored, marked, and never raised.
          const found = text === null ? null : resolveQuote(text, { exact: normalizeQuote(row.quote) }) ? 1 : 0;
          const publisher = file.publisher ?? meta.author ?? null, url = meta.url ?? meta.resolved_url ?? null;
          const existing = find.get(meta.id, row.section) as { id: string } | undefined;
          if (existing) { update.run(meta.title, url, publisher, row.quote, row.ourRule ?? null, row.match, row.weDo ?? null, found, now, existing.id); result.updated++; continue; }
          let id = `${meta.id}#${slug(row.section)}`, n = 2;
          while (taken.get(id)) id = `${meta.id}#${slug(row.section)}-${n++}`;
          insert.run(id, meta.id, meta.title, url, publisher, row.section, row.quote, row.ourRule ?? null, row.match, row.weDo ?? null, found, now);
          result.added++;
        }
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return result;
  }

  private shape(row: Stored): PracticeRow {
    return { id: row.id, sourceId: row.source_id, sourceTitle: row.source_title, sourceUrl: row.source_url, publisher: row.publisher, section: row.section, quote: row.quote,
      ourRule: row.our_rule, match: row.match, weDo: row.we_do, found: row.found === null ? null : row.found === 1, decision: row.decision, decidedAt: row.decided_at,
      words: row.words, touchedAt: row.touched_at, url: sourcePath(row.source_id, { q: normalizeQuote(row.quote) }) };
  }

  all(): PracticeRow[] {
    return (this.db.prepare('SELECT * FROM source_practice').all() as unknown as Stored[]).map(row => this.shape(row));
  }

  get(id: string): PracticeRow | null {
    const row = this.db.prepare('SELECT * FROM source_practice WHERE id=?').get(id) as Stored | undefined;
    return row ? this.shape(row) : null;
  }

  /**
   * The rows that match a query or topics, the ones where our way differs or we have no rule first. A word matches by its
   * topic family and by a five-letter stem. No query and no topics: every row. `touch` marks the open rows that can
   * surface as touched, once: a second touch keeps the first time.
   */
  search(raw: unknown): { kind: 'practice'; rows: PracticeRow[] } {
    const input = PracticeSearchSchema.parse(raw ?? {});
    const wanted = topicTokens([input.query ?? '', ...(input.topics ?? [])]);
    const stems = new Set([...wanted].map(stem));
    const scored = this.all().map(row => {
      if (!wanted.size) return { row, score: 1 };
      const have = new Set(words([row.section, row.quote, row.ourRule ?? '', row.weDo ?? ''].join(' ')).map(stem));
      return { row, score: [...stems].filter(item => have.has(item)).length };
    }).filter(item => item.score > 0)
      .sort((a, b) => MATCH_ORDER[a.row.match] - MATCH_ORDER[b.row.match] || b.score - a.score || a.row.id.localeCompare(b.row.id))
      .slice(0, input.limit ?? 50);
    let rows = scored.map(item => item.row);
    if (input.touch && wanted.size) {
      const now = this.clock(), today = parisDay(now);
      let room = PRACTICE_LINES_PER_DAY - this.all().filter(row => row.touchedAt && parisDay(new Date(row.touchedAt)) === today).length;
      const mark = this.db.prepare("UPDATE source_practice SET touched_at=? WHERE id=? AND touched_at IS NULL AND decision='open' AND found IS NOT 0");
      // `rows` is ranked: differs first, then none. The others stay untouched for a later day.
      for (const row of rows) {
        if (room <= 0) break;
        if (raisesLine(row.match) && row.decision === 'open' && row.found !== false && !row.touchedAt) { mark.run(now.toISOString(), row.id); room--; }
      }
      rows = rows.map(row => this.get(row.id)!);
    }
    return { kind: 'practice', rows };
  }

  /** The lines « Nouveau » shows: touched, still open, our way differs or no rule, and the quote is in the source. */
  lines(): PracticeRow[] {
    return this.all().filter(row => row.touchedAt && row.decision === 'open' && raisesLine(row.match) && row.found !== false)
      .sort((a, b) => b.touchedAt!.localeCompare(a.touchedAt!) || a.id.localeCompare(b.id));
  }

  /** His decision. `declined` is never raised again; `adopted` and `partly` keep his words for the agent that files the work. */
  decide(id: string, raw: unknown): PracticeRow {
    const input = PracticeDecideSchema.parse(raw);
    const row = this.get(id);
    if (!row) throw new PracticeError('PRACTICE_NOT_FOUND', 404);
    if (row.decision !== 'open') throw new PracticeError('PRACTICE_ALREADY_DECIDED', 409);
    this.db.prepare("UPDATE source_practice SET decision=?,decided_at=?,words=? WHERE id=? AND decision='open'").run(input.decision, this.clock().toISOString(), input.words ?? null, id);
    return this.get(id)!;
  }
}

export { PRACTICE_DECISIONS };
