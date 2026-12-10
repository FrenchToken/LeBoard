# Optional Claude routines

These files use the existing workflow registry format. Installation copies them;
it does not register a scheduler or start a model. Every template has `enabled: false`.

`execution` describes a local Claude Code command. `schedule` is a disabled
schedule proposal in the user's system time zone. `bin/run-routine.py` runs one
explicitly requested pass. It installs no job and needs no Codex or API key.

```sh
python3 bin/run-routine.py morning-brief --run-once
```

The command reads only Markdown packets the user places in
`workflows/inbox/<routine-id>/`. It saves a dated local report in
`workflows/runs/<routine-id>/`. Missing inputs do not start Claude.
Reports are proposals; they do not send mail, post cards, or publish pages.
The reader never scans native conversation history.

The memory routine calls `memory/bin/consolidate.py`; supply `--memory-root`
when the memory folder is not beside the learning folder.
Its contract is in that folder's `CONTRACT.md`.

## Activation boundary

The current Workflows screen can describe these templates, but its settings
adapter supports only fixed built-in roles. It cannot enable or schedule these
five templates yet. Their steps therefore say `not built`.
The coordinator must connect explicit Workflows enablement to a Claude scheduler
before promising scheduled execution. Do not install a launch agent as a shortcut.
No existing routine, role setting, or native schedule is changed by this pack.
