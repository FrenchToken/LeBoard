import Foundation

/**
 * #330: pure formatting rules shared by the bridge and its test driver (tests/calendar-bridge-format.test.ts).
 * No EventKit or AppKit here, so the rules compile and run without Calendar access.
 */
enum BridgeFormat {
    /** The server's limit for titles and account labels, in Unicode scalars (zod 4 `max` counts code points). */
    static let textLimit = 1000
    /** #446: the server's limit for an event's notes. The Board shows them only in Owner's panel, never to agents. */
    static let notesLimit = 2000

    /** All notes of one snapshot together, in Unicode scalars: at most 4 MB, so the snapshot stays under the server's 8 MB body limit. */
    static let notesBudget = 1_000_000

    /** The events in order; once the notes budget is spent, later events go without their notes (never the whole snapshot refused). */
    static func withinNotesBudget(_ events: [[String: Any]], budget: Int = notesBudget) -> [[String: Any]] {
        var left = budget
        return events.map { event in
            guard let notes = event["notes"] as? String else { return event }
            let size = notes.unicodeScalars.count
            if size > left { var copy = event; copy.removeValue(forKey: "notes"); return copy }
            left -= size
            return event
        }
    }

    /**
     * #446, least data: a block the Board's Coach wrote. The exact UPPER CASE track word, then « · », as the server's
     * `isCoachBlockTitle` (server/calendar-eventkit.ts). « network drinks » or « Admin: RDV » are not blocks.
     * Only such a block sends its notes.
     */
    static func isBoardBlock(title: String, words: [String]) -> Bool {
        let text = String(title.drop(while: { $0.isWhitespace }))
        return words.contains { word in
            let w = word.trimmingCharacters(in: .whitespaces)
            guard !w.isEmpty, w == w.uppercased(), text.hasPrefix(w) else { return false }
            let rest = text.dropFirst(w.count).drop(while: { $0 == " " || $0 == "\t" || $0 == "\u{00A0}" || $0 == "\u{202F}" })
            return rest.first == "·"
        }
    }

    /**
     * #446, least data: for any other event, only the Board link of its « OÙ : » line, never the text around it.
     * A Board URL (one of `origins`) is sent as its path; a Board path or a ticket `#N` / `owner/repo#N` as written.
     * Anything else (another site, plain words) sends nothing.
     */
    static func boardLink(_ notes: String?, origins: [String]) -> String? {
        guard let notes = notes?.precomposedStringWithCanonicalMapping,
              let line = try? NSRegularExpression(pattern: #"^[^\S\r\n]*(?:[-*•][^\S\r\n]*)?O[UÙ][^\S\r\n]*:[^\S\r\n]*(\S.*)$"#, options: [.caseInsensitive, .anchorsMatchLines]),
              let match = line.firstMatch(in: notes, range: NSRange(notes.startIndex..., in: notes)),
              let range = Range(match.range(at: 1), in: notes) else { return nil }
        let text = String(notes[range]).drop(while: { "«\"'(<[".contains($0) || $0.isWhitespace })
        guard let first = text.split(whereSeparator: { $0.isWhitespace }).first else { return nil }
        var word = String(first)
        if word.contains("\\") { return nil }
        while let last = word.last, "»\"')>].,;:!?".contains(last) { word.removeLast() }
        var link: String? = nil
        if word.hasPrefix("/") && !word.hasPrefix("//") { link = word }
        else if let origin = origins.first(where: { word == $0 || word.hasPrefix($0 + "/") || word.hasPrefix($0 + "?") || word.hasPrefix($0 + "#") }) {
            let rest = String(word.dropFirst(origin.count))
            link = rest.hasPrefix("/") ? rest : "/" + rest
        } else if word.range(of: #"^(?:[A-Za-z0-9][A-Za-z0-9_.-]{0,99}/[A-Za-z0-9][A-Za-z0-9_.-]{0,99})?#[1-9][0-9]{0,8}$"#, options: .regularExpression) != nil { link = word }
        // A backslash is refused: a browser reads `/\\x` as `//x`, another site.
        guard let link, link.unicodeScalars.count <= 500, !link.contains("\\"), !link.hasPrefix("//") else { return nil }
        return link
    }

    /** The notes as the Board reads them: trimmed, cut to `notesLimit`; nil when empty. */
    static func notes(_ text: String?) -> String? {
        guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return clip(text, limit: notesLimit)
    }

    /**
     * The exclusive end day of an all-day event, always after its start day.
     * The Board (FullCalendar, provider events, `overlaps`) reads an all-day end as the day AFTER the last day.
     * EventKit gives the last instant of the last day (23:59:59) or sometimes the next midnight:
     * the day of (end - 1 s), plus one day, is right for both. An end at or before the start gives a one-day event.
     */
    static func allDayEnd(start: Date, end: Date, timeZone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let first = calendar.startOfDay(for: start)
        let last = calendar.startOfDay(for: max(start, end.addingTimeInterval(-1)))
        let next = calendar.date(byAdding: .day, value: 1, to: max(first, last)) ?? first.addingTimeInterval(86400)
        return day(next, timeZone: timeZone)
    }

    static func day(_ date: Date, timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.timeZone = timeZone
        return formatter.string(from: date)
    }

    /**
     * At most `limit` Unicode scalars, cut on a character boundary.
     * Swift's `prefix(1000)` counts characters: 1000 accented letters written as letter + combining accent,
     * or 1000 emoji with a skin tone, are 2000 scalars, and the server refused the whole snapshot.
     */
    static func clip(_ text: String, limit: Int = textLimit) -> String {
        if text.unicodeScalars.count <= limit { return text }
        var units = 0
        var end = text.startIndex
        for index in text.indices {
            let next = text.index(after: index)
            let size = text[index..<next].unicodeScalars.count
            if units + size > limit { break }
            units += size; end = next
        }
        return String(text[..<end])
    }

    /** `#rrggbb` from RGB components. Extended-range components (below 0 or above 1) are clamped. */
    static func hexColor(red: Double, green: Double, blue: Double) -> String {
        func byte(_ value: Double) -> Int { value.isFinite ? Int((min(max(value, 0), 1) * 255).rounded()) : 0 }
        return String(format: "#%02x%02x%02x", byte(red), byte(green), byte(blue))
    }

    /**
     * The server's error code, and for a schema error the failing paths (for example `events.12.end`),
     * which hold only indexes and field names. Never the server's free text.
     */
    static func errorCode(_ data: Data) -> String {
        guard let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return "unreadable(\(data.count)B)" }
        let code = (body["code"] as? String).map { String($0.filter { $0.isLetter || $0.isNumber || $0 == "_" }.prefix(64)) } ?? "none"
        let issues = (body["issues"] as? [[String: Any]] ?? []).prefix(5).map { issue -> String in
            let path = (issue["path"] as? String).map { String($0.filter { ($0.isASCII && ($0.isLetter || $0.isNumber)) || $0 == "." || $0 == "_" }.prefix(80)) } ?? "?"
            let kind = (issue["code"] as? String).map { String($0.filter { ($0.isASCII && $0.isLetter) || $0 == "_" }.prefix(40)) } ?? "?"
            return "\(path):\(kind)"
        }
        // Fixed refine codes such as CALENDAR_INVALID_INTERVAL are kept; any other text is dropped.
        let words = (body["error"] as? String).flatMap { text in
            !text.isEmpty && text.allSatisfy({ ($0.isASCII && $0.isUppercase) || $0 == "_" || $0 == " " }) ? String(text.prefix(200)) : nil
        }
        var result = issues.isEmpty ? code : code + " issues=" + issues.joined(separator: ",")
        if let words { result += " error=" + words.split(separator: " ").prefix(5).joined(separator: ",") }
        return result
    }
}
