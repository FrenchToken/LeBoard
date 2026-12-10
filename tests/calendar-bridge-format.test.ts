import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { EventKitSnapshotSchema, isCoachBlockTitle } from '../server/calendar-eventkit';
// #446 round 3: the titles both rules read. The look-alikes from the review send no notes.
const blockTitles = ['NETWORK · Écrire à deux contacts', '  LEARN\u00a0· lire', 'Project review – cabinet', 'Admin: RDV banque', 'network drinks', 'Learn French',
  'NETWORK: x', 'ADMINISTRATION · x', 'Café · x', 'Private meeting'];
import { signingIdentity } from '../scripts/calendar-bridge-signing.mjs';

// #330: the bridge's pure rules (native/CalendarBridge/Format.swift), compiled with a small driver. macOS only.
const swift = process.platform === 'darwin' && existsSync('/usr/bin/xcrun');
const driver = `let BLOCK_TITLES: [String] = ${JSON.stringify(blockTitles)}\n` + String.raw`
import Foundation
let paris = TimeZone(identifier: "Europe/Paris")!
let tokyo = TimeZone(identifier: "Asia/Tokyo")!
func at(_ text: String, _ zone: TimeZone) -> Date {
    let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = zone; f.dateFormat = "yyyy-MM-dd HH:mm:ss"
    return f.date(from: text)!
}
var out: [String: Any] = [:]
// EventKit's all-day shapes: last second of the last day, next midnight, several days, a zero-length end, another zone, a DST change.
out["oneDayLastSecond"] = BridgeFormat.allDayEnd(start: at("2026-11-20 00:00:00", paris), end: at("2026-11-20 23:59:59", paris), timeZone: paris)
out["oneDayNextMidnight"] = BridgeFormat.allDayEnd(start: at("2026-11-20 00:00:00", paris), end: at("2026-11-21 00:00:00", paris), timeZone: paris)
out["threeDays"] = BridgeFormat.allDayEnd(start: at("2026-11-18 00:00:00", paris), end: at("2026-11-20 23:59:59", paris), timeZone: paris)
out["endAtStart"] = BridgeFormat.allDayEnd(start: at("2026-11-20 00:00:00", paris), end: at("2026-11-20 00:00:00", paris), timeZone: paris)
out["endBeforeStart"] = BridgeFormat.allDayEnd(start: at("2026-11-20 00:00:00", paris), end: at("2026-11-19 00:00:00", paris), timeZone: paris)
out["tokyo"] = BridgeFormat.allDayEnd(start: at("2026-11-20 00:00:00", tokyo), end: at("2026-11-20 23:59:59", tokyo), timeZone: tokyo)
out["dstAutumn"] = BridgeFormat.allDayEnd(start: at("2026-10-25 00:00:00", paris), end: at("2026-10-25 23:59:59", paris), timeZone: paris)
out["clipAscii"] = BridgeFormat.clip(String(repeating: "a", count: 1500))
out["clipShort"] = BridgeFormat.clip("Short")
out["clipCombining"] = BridgeFormat.clip(String(repeating: "e\u{301}", count: 1000))
out["clipSkinTone"] = BridgeFormat.clip(String(repeating: "\u{1F44D}\u{1F3FD}", count: 700))
out["clipAstral"] = BridgeFormat.clip(String(repeating: "\u{1D11E}", count: 1200))
out["colors"] = [BridgeFormat.hexColor(red: 0.2, green: 0.4, blue: 0.6), BridgeFormat.hexColor(red: 1.07, green: -0.02, blue: 0.5),
                 BridgeFormat.hexColor(red: .nan, green: 1, blue: 0)]
out["errors"] = [
    BridgeFormat.errorCode(Data(#"{"code":"EVENTKIT_SNAPSHOT_INVALID","issues":[{"path":"events.1","code":"custom"},{"path":"calendars.0.color","code":"invalid_format"}]}"#.utf8)),
    BridgeFormat.errorCode(Data(#"{"error":"CALENDAR_INVALID_INTERVAL","code":"INVALID_INPUT"}"#.utf8)),
    BridgeFormat.errorCode(Data(#"{"error":"Private meeting with someone","code":"INVALID_INPUT"}"#.utf8)),
    BridgeFormat.errorCode(Data("not json".utf8)),
]
// #446: notes are trimmed, cut to 2000 scalars, empty ones dropped; the snapshot's notes budget drops later notes only.
out["notes"] = [BridgeFormat.notes("  \n\t ") ?? "nil", BridgeFormat.notes(nil) ?? "nil", BridgeFormat.notes("\n OÙ : /projects/demo \n") ?? "nil"]
out["notesLong"] = BridgeFormat.notes(String(repeating: "\u{1F44D}\u{1F3FD}", count: 1500)) ?? "nil"
out["notesBudget"] = BridgeFormat.withinNotesBudget([["id": "a", "notes": "12345"], ["id": "b"], ["id": "c", "notes": "123456"], ["id": "d", "notes": "12"]], budget: 8)
    .map { ($0["id"] as! String) + ":" + (($0["notes"] as? String) ?? "-") }
let words = ["LEARN", "PROJECT", "NETWORK", "ADMIN", "Café"]
out["blocks"] = BLOCK_TITLES.map { BridgeFormat.isBoardBlock(title: $0, words: words) }
let origins = ["http://127.0.0.1:51234", "http://localhost:51234", "http://127.0.0.1:47831", "http://localhost:47831"]
out["links"] = [
    "Private words\nOÙ : http://127.0.0.1:47831/projects/demo?x=1 and more private words",
    "- OU\u{0300}\u{00a0}: « /inbox/demo » (private)", "Où : http://localhost:51234/tickets/a.", "OÙ : #443", "OÙ : demo-owner/demo-repo#12",
    "OÙ : /\\evil.com", "OÙ : http://127.0.0.1:47831/\\evil.com", "OÙ : https://example.com/projects/demo", "OÙ : http://127.0.0.1:9999/projects/demo", "OÙ : //example.com/x", "OÙ : at the desk", "No where line", "je ne sais pas ou : /x",
].map { BridgeFormat.boardLink($0, origins: origins) ?? "nil" }
print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!)
`;

test('#330: the bridge sends an all-day end as the exclusive next day, clips titles to the server limit and logs no free text', { skip: !swift && 'needs macOS and xcrun' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-format-'));
  try {
    writeFileSync(join(dir, 'main.swift'), driver);
    const binary = join(dir, 'driver');
    execFileSync('/usr/bin/xcrun', ['swiftc', '-swift-version', '5', join(process.cwd(), 'native/CalendarBridge/Format.swift'), join(dir, 'main.swift'), '-o', binary], { stdio: 'pipe' });
    const out = JSON.parse(execFileSync(binary, { encoding: 'utf8' }));
    assert.equal(out.oneDayLastSecond, '2026-11-21');
    assert.equal(out.oneDayNextMidnight, '2026-11-21');
    assert.equal(out.threeDays, '2026-11-21');
    assert.equal(out.endAtStart, '2026-11-21');
    assert.equal(out.endBeforeStart, '2026-11-21');
    assert.equal(out.tokyo, '2026-11-21');
    assert.equal(out.dstAutumn, '2026-10-26');
    const limit = z.string().max(1000);
    for (const name of ['clipAscii', 'clipCombining', 'clipSkinTone', 'clipAstral']) assert.ok(limit.safeParse(out[name]).success, `${name} fits the server limit`);
    assert.equal(out.clipAscii.length, 1000);
    assert.equal(out.clipShort, 'Short');
    assert.equal(out.clipCombining, 'é'.repeat(500), 'cut on a character boundary');
    assert.equal(out.clipSkinTone, '👍🏽'.repeat(500));
    assert.equal([...out.clipAstral].length, 1000);
    assert.deepEqual(out.colors, ['#336699', '#ff0080', '#00ff00']);
    assert.deepEqual(out.notes, ['nil', 'nil', 'OÙ : /projects/demo']);
    assert.equal(out.notesLong, '👍🏽'.repeat(1000), '#446: notes cut to the 2000-scalar server limit on a character boundary');
    assert.ok(z.string().max(2000).safeParse(out.notesLong).success);
    // Round 3: the exact UPPER CASE word then « · », the same answer as the server's isCoachBlockTitle on every title.
    assert.deepEqual(out.blocks, [true, true, false, false, false, false, false, false, false, false]);
    assert.deepEqual(out.blocks, blockTitles.map(title => isCoachBlockTitle(title, ['LEARN', 'PROJECT', 'NETWORK', 'ADMIN', 'Café'])));
    assert.deepEqual(out.links, ['/projects/demo?x=1', '/inbox/demo', '/tickets/a', '#443', 'demo-owner/demo-repo#12', 'nil', 'nil', 'nil', 'nil', 'nil', 'nil', 'nil', 'nil'],
      '#446: only the Board link, never the words around it');
    assert.deepEqual(out.notesBudget, ['a:12345', 'b:-', 'c:-', 'd:12'], '#446: over budget, only that event loses its notes');
    assert.deepEqual(out.errors, ['EVENTKIT_SNAPSHOT_INVALID issues=events.1:custom,calendars.0.color:invalid_format',
      'INVALID_INPUT error=CALENDAR_INVALID_INTERVAL', 'INVALID_INPUT', 'unreadable(8B)']);
    // The Swift output passes the server schema as one snapshot.
    const event = (id: string, start: string, end: string) => ({ eventIdentifier: id, calendarId: 'c', externalIdentifier: null, occurrenceStart: null, occurrenceDate: start,
      title: out.clipSkinTone, start, end, allDay: true, modifiedAt: null, cancelled: false });
    const parsed = EventKitSnapshotSchema.safeParse({ state: 'connected', settingsVersion: 1, from: '2026-11-10T00:00:00Z', to: '2027-01-10T00:00:00Z',
      calendars: out.colors.map((color: string, i: number) => ({ id: `c${i ? i : ''}`, title: out.clipCombining, account: out.clipAstral, color })),
      events: [event('a', '2026-11-20', out.oneDayLastSecond), event('b', '2026-11-18', out.threeDays), event('c', '2026-10-25', out.dstAutumn)] });
    assert.ok(parsed.success, JSON.stringify(parsed.error?.issues.map(i => i.path)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#330: the build signs with the first valid Apple Development identity, ad hoc when there is none', () => {
  const listing = [
    '  1) 1111111111111111111111111111111111111111 "Developer ID Application: Example (TEAM)"',
    '  2) E217E2F6F612EF8C418D4B1B233671EA19ED3214 "Apple Development: Example Person (ABCDE12345)"',
    '  3) 2222222222222222222222222222222222222222 "Apple Development: Second (FGHIJ67890)"',
    '     3 valid identities found'].join('\n');
  assert.equal(signingIdentity(listing), 'E217E2F6F612EF8C418D4B1B233671EA19ED3214');
  assert.equal(signingIdentity('     0 valid identities found\n'), '-');
  assert.equal(signingIdentity(''), '-');
});
