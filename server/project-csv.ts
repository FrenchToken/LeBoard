import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { z } from 'zod';
import {
  CSV_FIXED_STATUSES, CSV_SENT_STATUS, CSV_TABLE_COLUMNS, PROJECT_PREVIEW_MAX, csvNorm, csvSentInWeek, csvWeekOf,
  type ProjectCsvTable,
} from '../shared/work-projects';
import { parisDayOf } from '../shared/work-board';
import { WorkProjectError } from './work-projects';

/*
 * #325: a linked CSV as an editable table. The file stays the source of truth: agents keep writing it directly.
 * A write changes only the cells it names. Every other byte (other rows, other cells of the row, quotes, line
 * endings, a BOM) is copied from the file as it was. The write carries the hash it read; a different file on disk is
 * PROJECT_CSV_STALE with the current row. The new file goes to a temp file in the same folder, then a rename; the
 * previous version stays as `<file>.bak`.
 */

export interface CsvField { start: number; end: number; value: string }
export interface CsvRecord { start: number; end: number; fields: CsvField[] }

/** RFC 4180, lenient: quoted fields with "" and line breaks, CRLF, LF or CR line ends, a last line with no end. */
export function parseCsv(text: string, delimiter = ','): CsvRecord[] {
  const records: CsvRecord[] = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const start = i;
    const fields: CsvField[] = [];
    for (;;) {
      const fieldStart = i;
      let value = '';
      if (text[i] === '"') {
        i++;
        for (;;) {
          const quote = text.indexOf('"', i);
          if (quote < 0) { value += text.slice(i); i = n; break; }
          value += text.slice(i, quote);
          if (text[quote + 1] === '"') { value += '"'; i = quote + 2; continue; }
          i = quote + 1;
          break;
        }
        // Text after the closing quote (not RFC 4180) is kept as it is.
        while (i < n && text[i] !== delimiter && text[i] !== '\n' && text[i] !== '\r') value += text[i++];
      } else {
        while (i < n && text[i] !== delimiter && text[i] !== '\n' && text[i] !== '\r') i++;
        value = text.slice(fieldStart, i);
      }
      fields.push({ start: fieldStart, end: i, value });
      if (i < n && text[i] === delimiter) { i++; continue; }
      break;
    }
    records.push({ start, end: i, fields });
    if (text[i] === '\r') i++;
    if (text[i] === '\n') i++;
  }
  return records;
}

/** A value as one CSV field: quoted only when it must be. */
export const encodeCsvField = (value: string, delimiter = ',') =>
  value.includes(delimiter) || /["\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

/** The file with the named cells of one record changed. Every other character is copied. */
export function editCsv(text: string, records: CsvRecord[], index: number, values: Map<number, string>, delimiter = ','): string {
  const record = records[index];
  const width = Math.max(record.fields.length, ...[...values.keys()].map(column => column + 1));
  const parts: string[] = [];
  for (let column = 0; column < width; column++) {
    const field = record.fields[column];
    const next = values.get(column);
    if (next === undefined || (field && field.value === next)) parts.push(field ? text.slice(field.start, field.end) : '');
    else parts.push(encodeCsvField(next, delimiter));
  }
  return text.slice(0, record.start) + parts.join(delimiter) + text.slice(record.end);
}

const hashOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const delimiterOf = (text: string) => {
  const head = text.slice(0, text.search(/\r|\n|$/));
  return !head.includes(',') && head.includes(';') ? ';' : ',';
};
const blank = (record: CsvRecord) => record.fields.length === 1 && record.fields[0].value.trim() === '';
const columnOf = (columns: string[], names: readonly string[]) => {
  for (const name of names) { const at = columns.findIndex(column => csvNorm(column) === name); if (at >= 0) return at; }
  return null;
};

interface Loaded { bytes: Buffer; text: string; delimiter: string; records: CsvRecord[]; columns: string[] }
function load(real: string): Loaded {
  if (extname(real).toLowerCase() !== '.csv') throw new WorkProjectError('PROJECT_FILE_NOT_CSV', 400);
  const stat = statSync(real);
  if (!stat.isFile()) throw new WorkProjectError('PROJECT_FILE_NOT_CSV', 400);
  if (stat.size > PROJECT_PREVIEW_MAX) throw new WorkProjectError('PROJECT_CSV_TOO_LARGE', 400);
  const bytes = readFileSync(real);
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw new WorkProjectError('PROJECT_CSV_NOT_UTF8', 400); }
  const delimiter = delimiterOf(text);
  const records = parseCsv(text, delimiter);
  const columns = (records[0]?.fields ?? []).map(field => field.value.replace(/^﻿/, ''));
  return { bytes, text, delimiter, records, columns };
}

/** The table the Board draws: columns, rows, the status choices and the counters. */
export function readCsvTable(file: { linkId: string; real: string }, now = new Date()): ProjectCsvTable {
  return shape(file, load(file.real), now);
}

function shape(file: { linkId: string; real: string }, loaded: Loaded, now: Date): ProjectCsvTable {
  const { columns, records } = loaded;
  const rows = records.slice(1).map((record, at) => ({ index: at + 1, record })).filter(({ record }) => !blank(record))
    .map(({ index, record }) => ({ index, cells: columns.map((_, column) => record.fields[column]?.value ?? '') }));
  const statusColumn = columnOf(columns, CSV_TABLE_COLUMNS.status), contactColumn = columnOf(columns, CSV_TABLE_COLUMNS.contact);
  const week = csvWeekOf(parisDayOf(now));
  const statuses: string[] = [...CSV_FIXED_STATUSES];
  const counted = new Map<string, { status: string; count: number }>();
  for (const status of statuses) counted.set(csvNorm(status), { status, count: 0 });
  let sentThisWeek = 0;
  if (statusColumn !== null) for (const row of rows) {
    const status = row.cells[statusColumn].trim(), key = csvNorm(status);
    if (status && !statuses.some(item => csvNorm(item) === key)) statuses.push(status);
    const entry = counted.get(key) ?? { status, count: 0 };
    entry.count++;
    counted.set(key, entry);
    if (contactColumn !== null && csvSentInWeek(status, row.cells[contactColumn], week)) sentThisWeek++;
  }
  return {
    linkId: file.linkId, name: basename(file.real), path: file.real, hash: hashOf(loaded.bytes), columns, rows, statusColumn, contactColumn,
    statuses: statusColumn === null ? [] : statuses, counts: [...counted.values()].filter(entry => entry.count > 0), sentThisWeek, week,
  };
}

export const CsvWriteSchema = z.object({
  linkId: z.string().uuid(),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  row: z.number().int().min(1),
  values: z.array(z.object({ column: z.number().int().min(0).max(500), value: z.string().max(20_000) }).strict()).min(1).max(50),
}).strict();

/** Writes the cells, or refuses: stale hash, unknown row or column. Setting "envoyé" fills an empty last contact with today. */
export function writeCsvCells(file: { linkId: string; real: string }, raw: unknown, now = new Date()): ProjectCsvTable {
  const input = CsvWriteSchema.parse(raw);
  const loaded = load(file.real);
  const record = loaded.records[input.row];
  const current = record && !blank(record) ? loaded.columns.map((_, column) => record.fields[column]?.value ?? '') : null;
  if (hashOf(loaded.bytes) !== input.hash) throw new WorkProjectError('PROJECT_CSV_STALE', 409, { hash: hashOf(loaded.bytes), row: current });
  if (!current) throw new WorkProjectError('PROJECT_CSV_ROW_NOT_FOUND', 404);
  const values = new Map<number, string>();
  for (const { column, value } of input.values) {
    if (column >= loaded.columns.length) throw new WorkProjectError('PROJECT_CSV_COLUMN_NOT_FOUND', 400);
    values.set(column, value);
  }
  const table = shape(file, loaded, now);
  const { statusColumn, contactColumn } = table;
  const status = statusColumn === null ? undefined : values.get(statusColumn);
  if (status !== undefined && contactColumn !== null && csvNorm(status) === csvNorm(CSV_SENT_STATUS) && csvNorm(current[statusColumn!]) !== csvNorm(status)
    && !(values.get(contactColumn) ?? current[contactColumn]).trim()) values.set(contactColumn, parisDayOf(now));
  const next = editCsv(loaded.text, loaded.records, input.row, values, loaded.delimiter);
  if (next === loaded.text) return table;
  writeAtomic(file.real, loaded.bytes, Buffer.from(next, 'utf8'));
  return shape(file, load(file.real), now);
}

/** The previous bytes to `<file>.bak`, the new bytes to a temp file in the same folder, then one rename. */
function writeAtomic(real: string, previous: Buffer, bytes: Buffer) {
  const mode = statSync(real).mode & 0o777;
  const put = (target: string, data: Buffer) => {
    const temp = join(dirname(real), `.${basename(real)}.${randomUUID()}.tmp`);
    try {
      const fd = openSync(temp, 'wx', mode);
      try { writeSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temp, target);
    } catch (error) { rmSync(temp, { force: true }); throw error; }
  };
  put(`${real}.bak`, previous);
  put(real, bytes);
}
