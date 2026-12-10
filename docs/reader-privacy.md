# Reader privacy containment

The Reader admits verified interactive work conversations only. The original
private-topic and secret filters remain required after origin verification.
The native policy revision is `work-sessions/2`. An old, absent or unreadable
policy cannot authorize extraction, filtered-source access or Tutor admission.

## Explicit private identities

A reported private session can have a genuine interactive origin. Store its
identity in `~/memory/reader-session-exclusions.json`, with mode 0600:

```json
{
  "schema": "master-board.reader-exclusions/1",
  "sessions": [
    {"provider": "codex", "sessionId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "reason": "private"}
  ]
}
```

Do not store titles, excerpts or private topics in this file. Existing exclusion
identities remain in the producer registry across rescans and missing sources.

## Local purge

Stop the Reader and Tutor through the settings registry first. Wait for their
children to stop. The purge refuses an enabled role or a live child.

Generate a fresh content-free policy using an isolated census. Then inspect a
plan before applying it:

```sh
python3 scripts/reader-privacy-purge.py \
  --data "$HOME/Library/Application Support/Master Board/data" \
  --policy /private/path/work-policy.json \
  --root /private/path/known-reader-backup \
  --plan /private/path/privacy-audit/incident.json
```

Repeat the same command with `--apply` after reviewing the IDs and counts.
Additional `--root` arguments include known data copies and private qualification
directories. The plan records path hashes, session IDs and derivative IDs.
It never records conversation text, prompts, titles or excerpts.

The purge removes exported packets, filtered producer records, observations,
Tutor events, affected run receipts and owned model-output files. It follows
Tutor session handoffs. Valid work from an affected turn returns to the queue.
The current contaminated Tutor session is replaced with an unused identity;
both roles remain disabled. A `privacy-reset` marks the clean boundary.
Numeric usage receipts remain, so deleting content does not refund spent quotas.

SQLite deletion uses `secure_delete`, checkpoint and vacuum. This removes live
database remnants; it is not a claim about filesystem snapshots or remote copies.
Original user and automation transcripts remain untouched. Only model sessions
owned by the Reader pipeline and affected Tutor contexts are derivatives here.

The Tutor journal working copy is redacted. Git objects, remotes and external
backups are separate scope. Do not force-push or rewrite shared history without
explicit authorization. Data already sent to a model cannot be recalled by this
local cleanup. The audit records both limitations.

If a later check finds a handoff descendant, create another plan with
`--seed-audit /private/path/privacy-audit/incident.json`. A completed plan is
idempotent. Newly found identities require another plan rather than widening an
approved mutation silently.

## Tutor shell

`--allowedTools` grants permission; it does not define the complete tool set.
The runtime derives `--tools` from built-ins named in the role's existing scoped
permissions. It keeps `dontAsk`, the allow rules and the deny rules unchanged.
It refreshes the system prompt on resume with `--system-prompt-snapshot off`.

The Tutor prompt supplies the installed absolute entry points for
`reader-batch.mjs show` and `board-artifacts list`. A denied `cd` or arbitrary shell
command does not prove that Bash is unavailable. Report the exact failure of the
permitted command. Do not add a general Bash permission to bypass that failure.

Qualification uses a synthetic filtered batch and the existing Tutor settings.
It requires successful tool-result receipts for both commands, first in a fresh
native conversation and then after resume. It does not read an excluded source
or establish that a Savoir page was written.

## Tests

The Python policy fixtures cover native automation provenance, TOML targets,
automation registries, generated prompts, headless turns and private identities.
The purge fixtures cover provider identity, exact batch matching, handoff closure,
safe-work retention, usage accounting and the stopped-role requirement.
Server tests refuse stale policies and block old queued observations without
blocking human messages. Native shell qualification is separate from unit tests.

## Local private words

The display matcher reads exactly this file on the Mac:

`~/Library/Application Support/Master Board/private-words.json`

It is outside the checkout and outside the `data` directory. The server resolves
`~` from its runtime home. A missing file means empty local arrays; reads create
nothing. Generic sample phrases still mask zephyr and quokka.
Provider names, summaries and network terms have no personal defaults.

The complete JSON format is:

```json
{
  "words": ["Zorbax"],
  "phrases": ["zephrax quoklax"],
  "allow": ["Zorbax SDK"]
}
```

These are fictional examples. `words` matches literal whole Unicode words,
including names in folder paths. `phrases` matches a literal text span. Matching
ignores case and normalizes Unicode with NFKC. Regular expressions are not
accepted. `allow` removes only its matching literal span before classification.
Another private name in the same text still masks that text. All three arrays
are required. Each array accepts at most 500 entries of 1–200 characters.

Open **Privacy settings** in the sidebar to add or remove entries and
test a text. Saving replaces the file atomically with mode `0600`. An observer
cannot open the editor or save it. Nothing is stored in browser storage or git.
The browser reads the rules before rendering the Board and checks for changes
every two seconds, on focus and after saving. Server checks re-read changed files.
Invalid edits retain the last valid rules and show a read warning. On first
load, the browser waits for valid rules; it never assumes an empty list.

### Existing installation: coordinator handoff

Before installing this change, the coordinator must create the real local file
from the previous constant in git history and the locally held extra names.
Do not paste those names into a ticket, PR, fixture or screenshot. The builder
must not write the owner's application data. This migration is manual because
an automatic migration would ship the removed private names in the new package.
Do not install until that file is ready. Preserve equivalent rules for the
owner's existing names. Do not copy the old broad expression verbatim: ordinary
summary, network and provider words must remain visible. Use `phrases` for
substring rules and `allow` for explicitly permitted path or repository spans.
No service installation, real-file migration or real-data screenshot is part of
the isolated builder's validation.

The source-scan regression is hermetic. It plants invented words in a temporary
folder to prove that the scan finds them. Then it scans `shared/` and `server/`
for the same invented words. It never reads the real Board data folder.

The coordinator repeats the scan with a staged list. Stage a JSON file in the
same format that holds only the names moved out of git. Do not stage the whole
local list: it can hold company names, domains and handles that the code needs
for other reasons, such as news sources and launchd labels. Then run:

`MB_PRIVATE_SCAN_LIST=/path/to/staged.json node --import tsx --test tests/private-words.test.ts`

The scan matches `words` as whole words and `phrases` as spans. It reports a
count of files and prints no matched text.
