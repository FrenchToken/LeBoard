# Local memory consolidation

Run `python3 bin/consolidate.py` from this memory folder. The command uses the
user's existing Claude Code login. It needs Python 3 and `claude` on PATH.
It needs no API key, Codex, Git repository, or remote publication.

## Input

Only regular `inbox/*.md` files with this header are eligible:

```markdown
---
kind: fact
evidence: A dated, verifiable source reference.
---
A short note supported by that evidence.
```

Supported kinds: `fact`, `preference`, `attempt`, `difficulty`, and `decision`.
`README.md` is ignored. Links, invalid headers, empty bodies, and batches above
64,000 characters are refused. The command never scans conversations or other folders.

## Processing and output

- Haiku reads the bounded notes in one pass, with tools, hooks, MCP, and session persistence disabled.
- It returns one short summary per input filename. Missing, duplicate, or extra filenames fail the run.
- Python renders `MEMORY.md` with each summary, kind, evidence, and a link to the unchanged original note.
- The source note remains the authority. Model summaries need human review; they cannot grant mastery.
- Conflicting dated notes remain separate. Removing an input removes it from the next rebuilt index.
- An unchanged input and index skip Claude. An empty inbox builds an empty index without Claude.
- A lock rejects concurrent runs. Recheck inputs and the previous index before an atomic replacement.
- A failed model, invalid response, or changed input preserves the previous index and all notes.
- `.state/consolidate.json` records hashes and counts. It contains no note text.

No Git command, scheduler installation, push, or publication is performed.
No routine starts on installation. Enablement belongs to the Board's Workflows adapter.
