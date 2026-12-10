# Generic memory pack

A local memory pack for one user. Python 3.11 or later is required.
The default model uses the user's existing Claude CLI login.
No API key, Codex installation, server, or Python package is required.

This tree is a new implementation. Its data folders contain placeholders only.
It does not include a debate system, account settings, or automatic publishing.

## Prepare and run

Copy this directory to a new location. Keep the existing system separate.
The application setup command also seeds this template without replacing existing files.

Edit `config.json`:

- `root`: the data folder. Relative paths use the config folder as their base.
- `user_name`: the name used in model input.
- `language`: the output language, such as `en` or `fr`.
- `models`: the reader, consolidator, and optional Codex model settings.
- `privacy.allowed_project_roots`: explicit absolute project paths. The initial list is empty.
- `transcripts`: explicit native JSONL folders. The initial list is empty.

Run these commands from the copied pack:

```sh
python3 bin/memory.py init
python3 bin/memory.py status
python3 bin/memory.py run
python3 bin/memory.py gate
```

An empty run succeeds without calling a model.
A manual run is explicit, even while scheduled runs remain disabled.
Authenticate with the native Claude CLI before processing nonempty input.
The pack does not read, copy, or manage login credentials.

Capture a note:

```sh
printf '%s\n' '<observation>' |
  python3 bin/memory.py note --kind fact --evidence '<source evidence>'
python3 bin/memory.py run
```

Use `--config /path/to/config.json` before the command for another configuration.
`bin/inbox_note.py` offers the same note command.
`sh bin/consolidate.sh` is a scheduled entry point. It respects `enabled: false`.

Initialization never adds sample captures. Test fixtures stay outside the installed pack.
The repository tests replace the native model with a local stub.

## Layout

```text
config.json              One config for identity, paths, models, and limits
exclusions.json          Empty local exclusion policy at installation
bin/                     Code and the English model prompt
workflows/memory.json    Workflow registry definition for the coordinator
MEMORY.md                Small generated index for optional agent injection
inbox/                   Explicit captures waiting for consolidation
inbox/done/              Sanitized captures after accepted consolidation
notes/                   Durable dated observations with evidence
.state/cursors.json      Local accepted offsets and hashes; no transcript text
.state/transaction.json  Recovery journal, present only during a commit
.state/lock              Operating-system lock; no stale-process killing
```

Generated notes and state are private and ignored by this pack's Git rules.
The host never runs Git, pushes a branch, publishes an artifact, or modifies agent settings.
Choose whether to inject `MEMORY.md` in your agent's own settings.
Follow note links when more context is needed.

## Standard note format

Each note has one observation and this frontmatter:

```yaml
---
id: "<YYYY-MM-DD-slug>"
date: "<YYYY-MM-DD>"
updated: "<YYYY-MM-DD>"
kind: "<kind>"
source: "<source>"
source_ref: "<source reference>"
evidence: "<source evidence>"
---
<one durable observation>
```

Replace these placeholders with actual values.
The parser accepts this documented YAML subset: one JSON-quoted string per field.
Every field is required. Unknown fields and duplicate fields are rejected.
`date` is the original evidence date. `updated` records the note revision date.
An assistant explanation never establishes human mastery.

| Kind | Meaning |
| --- | --- |
| `fact` | An observed durable fact |
| `preference` | An explicit user preference |
| `decision` | A recorded decision |
| `learning:explained` | A human explanation with direct evidence |
| `learning:rephrased` | A human restatement with direct evidence |
| `learning:implemented-alone` | Independent human implementation with direct evidence |
| `difficulty` | A demonstrated human difficulty |

Use `source: "explicit"` only for direct, explicit user captures.
Imported notes use another source value and retain unknown authorship.
No skill registry or learning level is changed.
Identical body and kind pairs are deduplicated. Semantic similarity does not merge evidence automatically.
Conflicting claims remain separate dated notes.

## Conversation privacy

The privacy filter is required and enabled by default.
No project or conversation folder is selected at installation.
For example, after selecting a project, set its absolute path in `allowed_project_roots`.
Then add the appropriate native history root:

```json
{
  "transcripts": [
    { "provider": "claude", "path": "~/.claude/projects" }
  ]
}
```

This fragment belongs in the single config. Keep its other fields.
Codex transcript reading also requires `models.codex.enabled: true`.
Add `~/.codex/sessions` or `~/.codex/archived_sessions` only when required.

The reader admits visible user and assistant text from native JSONL records.
It excludes tool calls, tool outputs, reasoning, injected user turns, and automated sessions.
Unknown clients retain unknown authorship. They cannot establish human learning evidence.
Every declared project folder must pass the scope and privacy checks.
A private folder declaration excludes the entire session.

The filter removes common English and French private paragraphs and redacts common credentials.
Technical terms such as “parent process” remain valid.
Heuristics cannot identify every private fact or language.
Use the local exclusion policy for additional private categories:

```json
{
  "session_ids": [],
  "path_globs": [],
  "text_patterns": []
}
```

`path_globs` applies to source files and project folders.
`text_patterns` contains case-insensitive regular expressions for private paragraphs.
Missing, unreadable, malformed, or invalid policies stop processing before any model call.
Policy changes apply before a retry. They do not delete previously accepted notes.

Raw conversations remain in their native local files.
Only filtered text, qualified authorship, evidence dates, and opaque source references reach the model.
Filtered text reaches the configured provider through its native login.
No raw transcript copy or raw conversation queue is created.

This release supports ordinary Claude JSONL and Codex `response_item` message records.
Compressed histories, native rollback events, and cross-file fork reconstruction are not supported.
Do not select such histories for this release.

## Bounds and failures

The index targets 16,000 UTF-8 bytes.
Hard limits are 20,000 bytes, 120 lines, and 350 characters per line.
Its links must resolve to existing notes, including Unicode note identifiers.
Older details remain in `notes/` when the index fills.
The host builds the index deterministically; the model cannot edit it.

Each input batch is bounded by `limits.input_bytes`.
A run accepts at most `limits.batches_per_run` batches.
Reaching that limit reports `partial`; the next run continues from accepted offsets.
An oversized message is refused rather than truncated or silently skipped.
Partial final JSONL lines wait for the native writer.
Changed prefixes restart reading. Exact duplicate observations retain one note.

Only Haiku and Luna are allowed for unattended model steps.
The configured model and effort are passed explicitly. There is no larger-model fallback.
Claude runs without tools, MCP servers, hooks, project settings, or session persistence.
Codex is optional and disabled initially. Its invocation disables shell execution, apps, hooks, plugins, and configured MCP servers.
The shell and MCP controls follow the [official Codex configuration reference](https://developers.openai.com/codex/config-reference).

A model failure, invalid provenance, invalid output, or gate refusal preserves the affected input and cursor.
Earlier accepted batches remain saved. There is no automatic retry or model escalation.
Commit failures roll back notes, index, archive, and cursor together.
The next command recovers an interrupted commit before continuing.
Logs and CLI errors contain counts and fixed codes, never model prompts or private text.

## Scheduling and Workflows handoff

`python3 bin/memory.py install-job` writes one disabled macOS job definition.
The neutral default label is `local.memory-pack.consolidate`.
It refuses to replace an existing job. It never runs `launchctl` or loads a job.
The config also keeps `enabled: false`, so accidental scheduled invocation performs no work.

The coordinator can register `workflows/memory.json` in the configured workflow registry.
The source identity matches the neutral job label.
If the label changes, update that descriptor before registration.

Activation must come from an explicit Workflows action.
That action must update `enabled`, enable the prepared job, and verify native load state.
The current Board has no generic native-job activation control.
This lane therefore supplies the disabled job and registry contract; the activation interface remains a coordinator integration task.
No existing personal job or setting is migrated or replaced.

## Tests

From the repository root:

```sh
node --import tsx scripts/chat-bench/safe-test.ts tests/memory-pack.test.ts
node scripts/memory-pack-scan.mjs
```

The wrapper creates a temporary HOME and data folder.
The pack scan rejects populated data folders and excluded feature references.
Python tests in `tests/memory-pack/` create nested temporary homes and synthetic native histories.
Sample notes live only in `tests/memory-pack/fixtures/`.
Native CLI calls use stubs. The job installer never loads a scheduler.
The suite includes empty memory, sample notes, filtering, author attribution,
incremental reads, batch limits, failed extraction, index gates, and crash recovery.
