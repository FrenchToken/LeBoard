import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { editCsv, parseCsv, readCsvTable, writeCsvCells } from '../server/project-csv';
import { csvSentInWeek, csvWeekOf } from '../shared/work-projects';
import { parisDayOf } from '../shared/work-board';

/* #325: a linked CSV as an editable table. Generic data only, in a temp HOME. */
const ORIGIN = 'http://127.0.0.1:47831';
const browser = { Origin: ORIGIN, 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json' };
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// CRLF, a BOM, a quoted field with a comma, a quoted field over two lines with "" inside, a blank line, no final line end.
const CRM = '﻿rang,nom,societe,profil,statut,dernier_contact,notes,message,date_envoi\r\n'
  + '1,Contact 1,Company A,https://example.com/in/contact-1,à contacter,,,"Hello,\r\nshort ""quoted"" text",2026-11-20\r\n'
  + '2,Contact 2,"Company B, Inc",,envoyé,2026-11-16,first note,Plain text,2026-11-16\r\n'
  + '\r\n'
  + '3,Contact 3,Company C,,répondu,2026-11-02,,"",2026-11-02';

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'project-csv-')));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: true, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning') } } }, store);
  const token = ((service.inputCredential as unknown as { token: Buffer | null }).token)?.toString('hex');
  if (!token) writeFileSync(service.inputCredential.file, JSON.stringify({ url: ORIGIN, token: randomBytes(32).toString('hex') }));
  const app = createApi(service);
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = browser) =>
    app.request(`${ORIGIN}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const json = async (response: Response | Promise<Response>, status = 200) => {
    const r = await response, text = await r.text();
    assert.equal(r.status, status, text);
    return JSON.parse(text);
  };
  const dir = join(root, 'files');
  mkdirSync(dir, { recursive: true });
  return { root, dir, store, service, call, json, async close() {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
    store.close(); rmSync(root, { recursive: true, force: true });
  } };
}

test('parser: quoted commas, "" and multi-line fields; an unchanged edit gives the same bytes', () => {
  const records = parseCsv(CRM);
  assert.equal(records.length, 5, 'header, three rows and the blank line');
  assert.equal(records[1].fields[7].value, 'Hello,\r\nshort "quoted" text');
  assert.equal(records[2].fields[2].value, 'Company B, Inc');
  assert.equal(records[4].fields[7].value, '');
  // Each record's text joins back to the file.
  let rebuilt = '';
  for (const record of records) rebuilt += CRM.slice(rebuilt.length, record.end);
  assert.equal(rebuilt, CRM);
  // An edit with the same values, and with no values, keeps every byte.
  const same = new Map(records[2].fields.map((field, column) => [column, field.value]));
  assert.equal(editCsv(CRM, records, 2, same), CRM);
  assert.equal(editCsv(CRM, records, 1, new Map()), CRM);
  for (const text of ['a,b\nc,d\n', 'a,b\n"x\ny",z', 'a;b\r1;2\r', '', 'a,,\n,,\n']) {
    const parsed = parseCsv(text);
    assert.equal(parsed.reduce((at, record) => record.end >= at ? record.end : at, 0) <= text.length, true);
    for (const [index, record] of parsed.entries()) assert.equal(editCsv(text, parsed, index, new Map(record.fields.map((f, c) => [c, f.value]))), text, JSON.stringify(text));
  }
});

test('one cell edit: only that cell changes, quoting when needed; the file keeps CRLF, the BOM and the other rows', async () => {
  const f = fixture();
  try {
    const path = join(f.dir, 'crm.csv');
    writeFileSync(path, CRM);
    const file = { linkId: randomUUID(), real: path };
    const table = readCsvTable(file);
    assert.deepEqual(table.columns.slice(0, 2), ['rang', 'nom'], 'the BOM is not part of the first column name');
    assert.deepEqual(table.rows.map(row => row.index), [1, 2, 4], 'the blank line is not a row');
    const next = writeCsvCells(file, { linkId: file.linkId, hash: table.hash, row: 2, values: [{ column: 6, value: 'call back, Monday' }] });
    const after = readFileSync(path, 'utf8');
    assert.equal(after, CRM.replace('first note', '"call back, Monday"'), 'one cell changed, quoted because of its comma');
    assert.equal(readFileSync(`${path}.bak`, 'utf8'), CRM, 'the previous version is kept');
    assert.equal(next.hash, sha(readFileSync(path)));
    assert.deepEqual(readdirSync(f.dir).sort(), ['crm.csv', 'crm.csv.bak'], 'no temp file left');
    // A multi-line value in the last row (no final line end).
    writeCsvCells(file, { linkId: file.linkId, hash: next.hash, row: 4, values: [{ column: 7, value: 'line one\nline "two"' }] });
    assert.equal(readFileSync(path, 'utf8'), after.replace(/,""(,2026-11-02)$/, ',"line one\nline ""two"""$1'));
  } finally { await f.close(); }
});

test('status "envoyé" fills an empty last contact with today (Paris); sent this week counts envoyé and later by last contact', async () => {
  const f = fixture();
  try {
    const path = join(f.dir, 'crm.csv');
    const now = new Date('2026-11-18T10:00:00Z'); // A Wednesday: the week is Mon 16 to Sun 22 Nov.
    writeFileSync(path, CRM);
    const file = { linkId: randomUUID(), real: path };
    const table = readCsvTable(file, now);
    assert.deepEqual([table.statusColumn, table.contactColumn], [4, 5]);
    assert.deepEqual(table.week, { from: '2026-11-16', to: '2026-11-22' });
    // Contact 2: envoyé, 16 Nov → sent this week. Contact 3: répondu, 2 Nov → not this week. The planned date_envoi never counts.
    assert.equal(table.sentThisWeek, 1);
    assert.deepEqual(table.counts, [{ status: 'à contacter', count: 1 }, { status: 'envoyé', count: 1 }, { status: 'répondu', count: 1 }]);
    assert.deepEqual(table.statuses, ['à contacter', 'envoyé', 'répondu', 'café fixé', 'café fait', 'pas de réponse']);
    const sent = writeCsvCells(file, { linkId: file.linkId, hash: table.hash, row: 1, values: [{ column: 4, value: 'envoyé' }] }, now);
    assert.equal(sent.rows[0].cells[5], parisDayOf(now), 'the last contact is today');
    assert.equal(sent.sentThisWeek, 2);
    assert.match(readFileSync(path, 'utf8'), /\r\n1,Contact 1,Company A,https:\/\/example.com\/in\/contact-1,envoyé,2026-11-18,,"Hello,/);
    // A last contact already set is kept; another status never fills it.
    const reply = writeCsvCells(file, { linkId: file.linkId, hash: sent.hash, row: 2, values: [{ column: 4, value: 'café fixé' }] }, now);
    assert.equal(reply.rows[1].cells[5], '2026-11-16');
    assert.equal(reply.sentThisWeek, 2, 'a later status still counts');
    // The rule itself.
    const week = csvWeekOf('2026-11-22');
    assert.deepEqual(week, { from: '2026-11-16', to: '2026-11-22' }, 'Sunday belongs to the week that started on Monday');
    assert.equal(csvSentInWeek('Envoye', '2026-11-16', week), true);
    assert.equal(csvSentInWeek('pas de réponse', '2026-11-22', week), true);
    assert.equal(csvSentInWeek('à contacter', '2026-11-17', week), false, 'not sent');
    assert.equal(csvSentInWeek('envoyé', '2026-11-15', week), false, 'last week');
    assert.equal(csvSentInWeek('envoyé', '', week), false);
  } finally { await f.close(); }
});

test('routes: a stale hash is refused with the current row; unlinked, non-CSV, observer and foreign origin are refused', async () => {
  const f = fixture();
  try {
    const project = f.store.workProjects.create('Synthetic CSV');
    const path = join(f.dir, 'crm.csv'), other = join(f.dir, 'other.csv'), text = join(f.dir, 'notes.md');
    writeFileSync(path, CRM); writeFileSync(other, 'a,b\n1,2\n'); writeFileSync(text, '# x');
    const link = f.store.workProjects.addLink(project.id, { kind: 'file', ref: path }, 'owner').linkId;
    const md = f.store.workProjects.addLink(project.id, { kind: 'file', ref: text }, 'owner').linkId;
    const read = (id: string, headers: Record<string, string> = { 'X-Master-Board-Action': 'local' }, query = '') => f.call('GET', `/api/work/projects/${project.id}/files/table?link=${id}${query}`, undefined, headers);
    const write = (body: unknown, headers: Record<string, string> = browser) => f.call('POST', `/api/work/projects/${project.id}/files/table`, body, headers);
    const table = await f.json(read(link));
    assert.equal(table.rows.length, 3);
    // An agent edits the file meanwhile.
    const edited = CRM.replace('first note', 'agent note');
    writeFileSync(path, edited);
    const stale = await f.json(write({ linkId: link, hash: table.hash, row: 2, values: [{ column: 4, value: 'répondu' }] }), 409);
    assert.equal(stale.code, 'PROJECT_CSV_STALE');
    assert.equal(stale.row[6], 'agent note', 'the refusal carries the current row');
    assert.equal(readFileSync(path, 'utf8'), edited, 'a refused write changes nothing');
    assert.equal(existsSync(`${path}.bak`), false);
    // A refresh shows the agent's edit, and a write with the new hash passes.
    const fresh = await f.json(read(link));
    assert.equal(fresh.rows[1].cells[6], 'agent note');
    const done = await f.json(write({ linkId: link, hash: fresh.hash, row: 2, values: [{ column: 4, value: 'répondu' }] }));
    assert.equal(done.rows[1].cells[4], 'répondu');
    // Refusals.
    assert.equal((await f.json(read(randomUUID()), 404)).code, 'PROJECT_FILE_NOT_LINKED');
    assert.equal((await f.json(write({ linkId: randomUUID(), hash: done.hash, row: 1, values: [{ column: 4, value: 'x' }] }), 404)).code, 'PROJECT_FILE_NOT_LINKED', 'an unlinked file');
    const otherProject = f.store.workProjects.create('Other project');
    f.store.workProjects.addLink(otherProject.id, { kind: 'file', ref: other }, 'owner');
    assert.equal((await f.json(f.call('GET', `/api/work/projects/${otherProject.id}/files/table?link=${link}`, undefined, { 'X-Master-Board-Action': 'local' }), 404)).code, 'PROJECT_FILE_NOT_LINKED', 'a link of another project');
    assert.equal((await f.json(read(md), 400)).code, 'PROJECT_FILE_NOT_CSV');
    assert.equal((await f.json(write({ linkId: link, hash: done.hash, row: 99, values: [{ column: 4, value: 'x' }] }), 404)).code, 'PROJECT_CSV_ROW_NOT_FOUND');
    assert.equal((await f.json(write({ linkId: link, hash: done.hash, row: 1, values: [{ column: 40, value: 'x' }] }), 400)).code, 'PROJECT_CSV_COLUMN_NOT_FOUND');
    assert.equal((await f.json(read(link, { 'X-Master-Board-Action': 'local', cookie: 'mb_observer=1' }), 403)).code, 'OBSERVER_READ_ONLY');
    assert.equal((await f.json(read(link, { 'X-Master-Board-Action': 'local' }, '&observer=1'), 403)).code, 'OBSERVER_READ_ONLY');
    assert.equal((await f.json(write({ linkId: link, hash: done.hash, row: 1, values: [{ column: 4, value: 'x' }] }, { ...browser, cookie: 'mb_observer=1' }), 403)).code, 'OBSERVER_READ_ONLY');
    assert.equal((await f.json(read(link, {}), 403)).code, 'INVALID_ORIGIN', 'a read without the Board header');
    assert.equal((await f.json(write({ linkId: link, hash: done.hash, row: 1, values: [{ column: 4, value: 'x' }] }, { ...browser, Origin: 'http://evil.example' }), 403)).code, 'INVALID_ORIGIN');
    assert.equal(readFileSync(path, 'utf8'), edited.replace(',envoyé,2026-11-16,agent note', ',répondu,2026-11-16,agent note'), 'only the accepted write changed the file');
  } finally { await f.close(); }
});
