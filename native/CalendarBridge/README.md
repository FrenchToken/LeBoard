# La Régie Calendars

This macOS 14+ accessory app keeps EventKit calls and Calendar permission in one native process.
It reads selected calendars for the existing Board server. It never saves or deletes calendar events.

Build from the repository root:

```sh
node scripts/build-calendar-bridge.mjs
```

The script compiles Swift, creates the app bundle, signs it locally, and verifies the signature.
It does not install the app, change launchd, or open a Calendar permission dialog.
Keep the bundle at `native/CalendarBridge/build/Master Board Calendars.app` for the connect route.
Before an authorized Board deployment, build this bundle. The existing installer copies the `native` directory with the app.
The build directory is ignored by Git.

Use **Connect my calendars** in the Board to launch the app with its private configuration file.
The first launch posts its authorization state, then requests macOS Calendar access. The app is brought to the front for the prompt.
Select calendars in the Board after discovery.
No calendar is selected automatically. New calendars default to the agent privacy level **Busy**.
Only calendar IDs, title, account label, color and selected-event timing and title fields cross the bridge, plus, since #446, the least of the notes:
- A block the Board's Coach wrote sends its notes (trimmed, at most 2000 characters). The bridge knows such a block by its title:
  it starts with one of the Board's track words, exactly and in UPPER CASE, then « · » (« NETWORK · Écrire »). The server sends
  the words as `blockWords` in `/calendar-bridge/config` and applies the same rule (`isCoachBlockTitle`).
  « network drinks » or « Admin: RDV » are not blocks. The block-ended signal (#343) keeps its own, looser rule.
- Any other event sends no notes. When its notes hold a « OÙ : » line that points to the Board, it sends only that link
  (`boardLink`: a Board path, or a ticket `#N` / `owner/repo#N`), never the text around it. A link with a backslash is refused.
- The server checks both rules again and drops anything else before it stores the snapshot.
They are shown only in Owner's event panel. The agent API, the block-ended signal, the bridge log and observer mode never carry them.
Attendee lists and locations are never requested for serialization.

The app polls the server every 15 seconds. The same process reconnects after a server restart.
A per-configuration file lock prevents duplicate bridge processes for one Board server.
The adjacent `.pid` file identifies the process for local qualification and cleanup.
Closing the server does not terminate the app; it needs to remain available for the next connection.
Reconnect in the Board sends SIGTERM to that process before it opens a fresh one; the app quits cleanly on SIGTERM.
The build signs with the first valid "Apple Development" identity from `security find-identity -v -p codesigning`.
A stable identity keeps the Calendar permission across rebuilds. Without one, the build signs ad hoc,
and a rebuilt binary can lose the permission; the Board then shows the permission line.

The app appends one line to `<data>/calendar/bridge.log` (mode 0600, one rotation at 1 MB)
at each launch, each failed sync, and each change of counts (at least every 10 minutes).
A line holds the authorization state, calendar and event counts, payload bytes, durations,
the HTTP status and the server's error code (for a schema error, the failing field paths such as `events.3.end`).
It never holds event or calendar titles, account names, attendees, locations, identifiers or the token.

All-day events cross the bridge with an exclusive end day (the day after the last day), as the Board reads them.

To inspect permission without prompting or reading calendar data:

```sh
open -n 'native/CalendarBridge/build/Master Board Calendars.app' --args --probe /tmp/master-board-calendar-permission.json
cat /tmp/master-board-calendar-permission.json
```

The probe writes only the authorization status and exits.
With the Apple Development signature, the permission stayed granted across several rebuilds (checked live on 17 November 2026, #330).
This check must not be confused with retention across a server restart.

The server protocol, privacy boundaries and command contracts are documented in [the API guide](../../docs/api.md#calendar-phase-1).

## Qualification on October 25, 2026

- Swift compilation and local signature verification passed on macOS.
- The probe initially reported `not-determined`.
- A real connect obtained full Calendar permission and reported `connected` to an isolated test server.
- After restarting that server, the same native process synchronized again with the persisted token.
- No calendar was selected during this test; zero personal events were imported.
- The server's macOS notification command completed successfully; visual notification delivery was not verified.
- Synthetic tests cover selected-event reading, a 9 a.m. to 10 a.m. move, recurring occurrences, and ambiguous copies.
- A real iPhone edit, visual notification delivery, frontend behavior, and permission retention across app updates remain separate checks.
