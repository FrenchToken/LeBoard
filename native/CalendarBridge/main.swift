import AppKit
import EventKit
import Foundation
import Darwin

private struct BridgeConfig: Decodable { let url: String; let token: String }
private struct BridgeRequest: Decodable {
    let settingsVersion: Int
    let calendarIds: [String]
    let from: String
    let to: String
    /** #446: the Board's track words; only a block whose title starts with one sends its notes. An older server sends none. */
    let blockWords: [String]?
}
private enum BridgeFailure: Error { case invalidConfig, invalidResponse, tooManyEvents, http(Int, String) }

/**
 * #330: an append-only diagnostic log next to the config (`<data>/calendar/bridge.log`, mode 0600).
 * It records counts, sizes, durations, states and error codes only.
 * Never write event titles, calendar titles, account names, attendees, locations, identifiers or tokens here.
 */
private final class BridgeLog {
    private let path: String
    private let stamp: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    init(directory: String) { path = (directory as NSString).appendingPathComponent("bridge.log") }
    func write(_ message: String) {
        let line = "\(stamp.string(from: Date())) pid=\(ProcessInfo.processInfo.processIdentifier) \(message)\n"
        // Keep the log small: one rotation at 1 MB.
        if let size = (try? FileManager.default.attributesOfItem(atPath: path))?[.size] as? NSNumber, size.intValue > 1_048_576 {
            try? FileManager.default.removeItem(atPath: path + ".1")
            try? FileManager.default.moveItem(atPath: path, toPath: path + ".1")
        }
        let fd = Darwin.open(path, O_CREAT | O_WRONLY | O_APPEND | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { return }
        defer { Darwin.close(fd) }
        let bytes = Array(line.utf8)
        _ = bytes.withUnsafeBufferPointer { Darwin.write(fd, $0.baseAddress, $0.count) }
    }
    /** A thrown error as a fixed code: never the localized description, which can quote a URL or data. */
    static func describe(_ error: Error) -> String {
        switch error {
        case BridgeFailure.invalidConfig: return "invalid-config"
        case BridgeFailure.invalidResponse: return "invalid-response"
        case BridgeFailure.tooManyEvents: return "too-many-events"
        case let BridgeFailure.http(status, code): return "http status=\(status) code=\(code)"
        case let error as URLError: return "url-error code=\(error.code.rawValue)"
        case is DecodingError: return "decoding-error"
        default: let error = error as NSError; return "error domain=\(error.domain) code=\(error.code)"
        }
    }
}

@MainActor
private final class CalendarDelegate: NSObject, NSApplicationDelegate {
    private let store = EKEventStore()
    private var config: BridgeConfig?
    private var root: URL?
    private var timer: Timer?
    private var observing: NSObjectProtocol?
    private var syncing = false
    private var lastStatus: EKAuthorizationStatus?
    private var lockFD: Int32 = -1
    private var pidPath: String?
    private var log: BridgeLog?
    private var lastPayloadBytes = 0
    private var lastLogged = ""
    private var lastLoggedAt = Date.distantPast
    private let iso: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    func applicationDidFinishLaunching(_ notification: Notification) {
        let args = CommandLine.arguments
        // A read-only qualification probe never opens a permission dialog or reads events.
        if let index = args.firstIndex(of: "--probe"), args.indices.contains(index + 1) {
            let payload = ["authorization": authorizationName()]
            try? JSONSerialization.data(withJSONObject: payload).write(to: URL(fileURLWithPath: args[index + 1]), options: .atomic)
            NSApplication.shared.terminate(nil)
            return
        }
        guard let index = args.firstIndex(of: "--config"), args.indices.contains(index + 1) else {
            NSApplication.shared.terminate(nil); return
        }
        let path = args[index + 1]
        do {
            let file = URL(fileURLWithPath: path)
            let attrs = try FileManager.default.attributesOfItem(atPath: path)
            guard (attrs[.ownerAccountID] as? NSNumber)?.uint32Value == getuid(),
                  (attrs[.posixPermissions] as? NSNumber)?.intValue == 0o600,
                  attrs[.type] as? FileAttributeType == .typeRegular else { throw BridgeFailure.invalidConfig }
            let input = try JSONDecoder().decode(BridgeConfig.self, from: Data(contentsOf: file))
            guard let url = URL(string: input.url), url.scheme == "http", url.host == "127.0.0.1",
                  url.port != nil, url.user == nil, url.password == nil, url.path.isEmpty || url.path == "/",
                  input.token.count == 64, input.token.allSatisfy({ $0.isHexDigit }) else { throw BridgeFailure.invalidConfig }
            // A second open for the same server exits without creating another polling process.
            lockFD = Darwin.open(path + ".lock", O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
            guard lockFD >= 0, flock(lockFD, LOCK_EX | LOCK_NB) == 0 else { throw BridgeFailure.invalidConfig }
            pidPath = path + ".pid"
            FileManager.default.createFile(atPath: pidPath!, contents: Data(String(ProcessInfo.processInfo.processIdentifier).utf8), attributes: [.posixPermissions: 0o600])
            config = input; root = url
            log = BridgeLog(directory: file.deletingLastPathComponent().path)
            log?.write("launch auth=\(authorizationName())")
        } catch { NSApplication.shared.terminate(nil); return }
        Task { @MainActor in
            // #330: post the authorization state first, and keep polling, so the Board sees a bridge
            // that waits for the permission prompt instead of a silent process.
            await synchronize()
            timer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
                Task { @MainActor in await self?.synchronize() }
            }
            observing = NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: store, queue: .main) { [weak self] _ in
                Task { @MainActor in await self?.synchronize() }
            }
            if EKEventStore.authorizationStatus(for: .event) == .notDetermined { await requestAccess() }
        }
    }
    /** #330: an accessory app's prompt can stay behind other windows. Become a regular app while the prompt is open. */
    private func requestAccess() async {
        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        application.activate(ignoringOtherApps: true)
        log?.write("request-access")
        do { let granted = try await store.requestFullAccessToEvents(); log?.write("request-access granted=\(granted) auth=\(authorizationName())") }
        catch { log?.write("request-access failed " + BridgeLog.describe(error)) }
        application.setActivationPolicy(.accessory)
        store.reset()
        await synchronize()
    }
    func applicationWillTerminate(_ notification: Notification) {
        log?.write("terminate")
        timer?.invalidate()
        if let observing { NotificationCenter.default.removeObserver(observing) }
        if lockFD >= 0 { Darwin.close(lockFD) }
        if let pidPath { try? FileManager.default.removeItem(atPath: pidPath) }
    }
    private func authorizationName() -> String {
        switch EKEventStore.authorizationStatus(for: .event) {
        case .fullAccess: return "full-access"
        case .notDetermined: return "not-determined"
        case .denied: return "denied"
        case .restricted: return "restricted"
        case .writeOnly: return "write-only"
        @unknown default: return "unknown"
        }
    }
    private func request(_ path: String, payload: [String: Any]? = nil) async throws -> Data {
        guard let root, let config else { throw BridgeFailure.invalidConfig }
        var request = URLRequest(url: root.appendingPathComponent(path))
        request.timeoutInterval = 8
        request.setValue("Bearer " + config.token, forHTTPHeaderField: "Authorization")
        if let payload {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let body = try JSONSerialization.data(withJSONObject: payload)
            lastPayloadBytes = body.count
            request.httpBody = body
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw BridgeFailure.invalidResponse }
        guard http.statusCode == 200 else { throw BridgeFailure.http(http.statusCode, BridgeFormat.errorCode(data)) }
        return data
    }
    private func nullable(_ value: String?) -> Any { if let value { return value }; return NSNull() }
    private func color(_ calendar: EKCalendar) -> String {
        guard let color = NSColor(cgColor: calendar.cgColor)?.usingColorSpace(.deviceRGB) else { return "#6988e8" }
        return BridgeFormat.hexColor(red: color.redComponent, green: color.greenComponent, blue: color.blueComponent)
    }
    private func eventData(_ event: EKEvent, words: [String], origins: [String]) -> [String: Any] {
        let day = DateFormatter()
        day.calendar = Calendar(identifier: .gregorian)
        day.locale = Locale(identifier: "en_US_POSIX")
        day.dateFormat = "yyyy-MM-dd"
        day.timeZone = event.timeZone ?? .current
        let occurrence = event.hasRecurrenceRules || event.isDetached ? event.occurrenceDate : nil
        let end: Any
        if event.isAllDay {
            // #330: the old code sent the last day itself, so a one-day event had end == start and the server
            // refused the whole snapshot (CALENDAR_INVALID_INTERVAL). The Board reads the exclusive next day.
            end = BridgeFormat.allDayEnd(start: event.startDate, end: event.endDate, timeZone: day.timeZone)
        } else {
            end = event.endDate > event.startDate ? iso.string(from: event.endDate) : NSNull()
        }
        var result: [String: Any] = ["eventIdentifier": event.eventIdentifier ?? event.calendarItemIdentifier,
                "calendarId": event.calendar.calendarIdentifier,
                "externalIdentifier": nullable(event.calendarItemExternalIdentifier),
                "occurrenceStart": nullable(occurrence.map { iso.string(from: $0) }),
                "title": BridgeFormat.clip(event.title ?? "Sans titre"),
                "start": event.isAllDay ? day.string(from: event.startDate) : iso.string(from: event.startDate),
                "end": end,
                "allDay": event.isAllDay,
                "modifiedAt": nullable(event.lastModifiedDate.map { iso.string(from: $0) }),
                "cancelled": event.status == .canceled]
        // Keep the instant for stable legacy IDs and link resolution. Civil identity is separate.
        if event.isAllDay { result["occurrenceDate"] = day.string(from: occurrence ?? event.startDate) }
        // #446, least data: a Coach block sends its notes (its steps and « OÙ : » line); any other event sends at most
        // the Board link of its « OÙ : » line. Shown in Owner's panel only; never logged, never in the agent API.
        if BridgeFormat.isBoardBlock(title: event.title ?? "", words: words) {
            if let notes = BridgeFormat.notes(event.notes) { result["notes"] = notes }
        } else if let link = BridgeFormat.boardLink(event.notes, origins: origins) { result["boardLink"] = link }
        return result
    }
    private func synchronize() async {
        guard !syncing else { return }; syncing = true; defer { syncing = false }
        let started = Date()
        lastPayloadBytes = 0
        var summary = "auth=\(authorizationName())"
        do {
            let input = try JSONDecoder().decode(BridgeRequest.self, from: await request("calendar-bridge/config"))
            guard let from = iso.date(from: input.from), let to = iso.date(from: input.to),
                  to > from, to.timeIntervalSince(from) <= 68 * 86400 else { throw BridgeFailure.invalidResponse }
            let status = EKEventStore.authorizationStatus(for: .event)
            // #330: not-determined is its own state, so the Board can say "allow access" instead of "denied".
            var payload: [String: Any] = ["settingsVersion": input.settingsVersion, "from": input.from, "to": input.to,
                                          "state": status == .notDetermined ? "not-determined" : "denied", "calendars": [], "events": []]
            if status != .fullAccess { lastStatus = status }
            if status == .fullAccess {
                // Access granted in System Settings while this process ran: read with a fresh store state.
                if lastStatus != nil && lastStatus != .fullAccess { store.reset(); lastStatus = .fullAccess }
                let read = Date()
                let calendars = store.calendars(for: .event)
                let selected = calendars.filter { input.calendarIds.contains($0.calendarIdentifier) }
                // Never pass nil calendars: EventKit would read every calendar.
                let events = selected.isEmpty ? [] : store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: selected))
                summary += " calendars=\(calendars.count) requested=\(input.calendarIds.count) selected=\(selected.count) events=\(events.count) all_day=\(events.filter(\.isAllDay).count) recurring=\(events.filter { $0.hasRecurrenceRules }.count) read_ms=\(Int(Date().timeIntervalSince(read) * 1000))"
                guard events.count <= 10000, calendars.count <= 500 else { throw BridgeFailure.tooManyEvents }
                payload["state"] = "connected"
                payload["calendars"] = calendars.map { ["id": $0.calendarIdentifier, "title": BridgeFormat.clip($0.title),
                                                        "account": BridgeFormat.clip($0.source.title), "color": color($0)] }
                let port = root?.port.map(String.init) ?? "47831"
                let origins = ["http://127.0.0.1:\(port)", "http://localhost:\(port)", "http://127.0.0.1:47831", "http://localhost:47831"]
                let words = input.blockWords ?? []
                payload["events"] = BridgeFormat.withinNotesBudget(events.map { eventData($0, words: words, origins: origins) })
            }
            let post = Date()
            _ = try await request("calendar-bridge/snapshot", payload: payload)
            summary += " state=\(payload["state"] as? String ?? "?") bytes=\(lastPayloadBytes) post=200"
            // A steady bridge polls every 15 s: log a success when its counts change, or every 10 min.
            let stable = summary.split(separator: " ").filter { !$0.hasPrefix("read_ms=") }.joined(separator: " ")
            if stable != lastLogged || Date().timeIntervalSince(lastLoggedAt) > 600 {
                lastLogged = stable; lastLoggedAt = Date()
                log?.write("sync ok " + summary + " post_ms=\(Int(Date().timeIntervalSince(post) * 1000)) total_ms=\(Int(Date().timeIntervalSince(started) * 1000))")
            }
        } catch {
            // Server restarts and settings conflicts are retried by the next bounded poll.
            // Never log event titles, tokens, account names or raw responses.
            lastLogged = ""
            log?.write("sync failed " + summary + " bytes=\(lastPayloadBytes) " + BridgeLog.describe(error) + " total_ms=\(Int(Date().timeIntervalSince(started) * 1000))")
        }
    }
}

@main
private struct CalendarMain {
    @MainActor static func main() {
        let application = NSApplication.shared
        let delegate = CalendarDelegate()
        application.setActivationPolicy(.accessory)
        application.delegate = delegate
        // #330: the Board's Reconnect sends SIGTERM; quit cleanly so the lock and pid file are released.
        signal(SIGTERM, SIG_IGN)
        let terminate = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        terminate.setEventHandler { NSApplication.shared.terminate(nil) }
        terminate.resume()
        application.run()
        withExtendedLifetime((delegate, terminate)) {}
    }
}
