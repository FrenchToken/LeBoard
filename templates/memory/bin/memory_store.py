"""Standard notes, deterministic index, and recoverable local commits."""
from datetime import date
import hashlib
import json
import re
import unicodedata

from pack_config import PackError, atomic_write, durable_unlink, local_path, regular_read
from transcript_filter import clean_text

KINDS = ("fact", "preference", "decision", "learning:explained", "learning:rephrased",
         "learning:implemented-alone", "difficulty")
FIELDS = ("id", "date", "updated", "kind", "source", "source_ref", "evidence")


def valid_date(value):
    if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
        raise PackError("note_date")
    return value


def note_text(note):
    return "---\n" + "".join(k + ": " + json.dumps(note[k], ensure_ascii=False) + "\n" for k in FIELDS) + "---\n" + note["body"].strip() + "\n"


def parse_note(text):
    if not text.startswith("---\n") or "\n---\n" not in text[4:]:
        raise PackError("note_frontmatter")
    head, body = text[4:].split("\n---\n", 1)
    result = {}
    for line in head.splitlines():
        key, separator, value = line.partition(": ")
        if not separator or key not in FIELDS or key in result:
            raise PackError("note_frontmatter")
        try:
            result[key] = json.loads(value)
        except ValueError:
            raise PackError("note_frontmatter") from None
    if set(result) != set(FIELDS) or not all(isinstance(v, str) for v in result.values()):
        raise PackError("note_fields")
    if result["kind"] not in KINDS or not re.fullmatch(r"\d{4}-\d{2}-\d{2}-[\w-]+", result["id"]):
        raise PackError("note_kind_or_id")
    valid_date(result["date"])
    valid_date(result["updated"])
    result["body"] = body.strip()
    if not result["body"] or not result["source_ref"] or not result["evidence"]:
        raise PackError("note_empty")
    return result


def make_note(kind, body, evidence, source, source_ref, day, exclusions):
    if kind not in KINDS:
        raise PackError("note_kind")
    day = valid_date(day)
    values = [clean_text(str(value), exclusions) for value in (body, evidence, source, source_ref)]
    if any(not v or len(v.encode()) > 6000 for v in values):
        raise PackError("note_private_or_large")
    body, evidence, source, source_ref = values
    slug = unicodedata.normalize("NFKD", body).encode("ascii", "ignore").decode().lower()
    slug = re.sub(r"[^a-z0-9]+", "-", slug).strip("-")[:45].strip("-") or "observation"
    digest = hashlib.sha256((kind + "\n" + body.casefold()).encode()).hexdigest()[:12]
    return dict(id=day + "-" + slug + "-" + digest, date=day, updated=day,
                kind=kind, source=source, source_ref=source_ref, evidence=" ".join(evidence.split()), body=body)


def notes(config):
    folder = local_path(config["root_path"], "notes")
    return {path.stem: parse_note(regular_read(path, 16000).decode())
            for path in sorted(folder.glob("*.md"))} if folder.exists() else {}


def index_text(config, items):
    # The index is a bounded navigation layer. Details remain in dated notes.
    budget = config["index"]
    lines = ["# Memory index", "", "<!-- Output language: " + config["language"][:40].replace("\n", " ") + " -->", ""]
    for note in sorted(items.values(), key=lambda n: (n["date"], n["id"]), reverse=True):
        link = "[" + note["id"] + "](notes/" + note["id"] + ".md)"
        lead = "- " + note["kind"] + ": "
        room = budget["max_line_chars"] - len(lead) - len(link) - 3
        if room < 8:
            raise PackError("index_link_limit")
        summary = " ".join(note["body"].split())[:room]
        line = lead + summary + " · " + link
        candidate = "\n".join([*lines, line]) + "\n"
        if len(lines) >= budget["max_lines"] or len(candidate.encode()) > budget["target_bytes"]:
            break
        lines.append(line)
    if len(lines) == 4:
        lines.append("No indexed notes. Search notes/ for additional evidence.")
    text = "\n".join(lines) + "\n"
    gate_index(config, text, items)
    return text


def gate_index(config, text, items):
    budget = config["index"]
    lines = text.splitlines()
    if len(text.encode()) > budget["max_bytes"] or len(lines) > budget["max_lines"]:
        raise PackError("index_budget")
    if any(len(line) > budget["max_line_chars"] for line in lines):
        raise PackError("index_line_budget")
    for target in re.findall(r"\]\(notes/([^/)]+)\.md\)", text):
        if target not in items:
            raise PackError("index_missing_note")


def _validate_destination(relative):
    if relative not in ("MEMORY.md", ".state/cursors.json") and not re.fullmatch(
            r"(?:notes|inbox/done)/[\w.-]+\.md", relative):
        raise PackError("transaction_scope")


def recover(config):
    """Roll back an interrupted commit. A model never edits live files."""
    root = config["root_path"]
    journal = local_path(root, ".state/transaction.json")
    if not journal.exists():
        return
    entries = json.loads(regular_read(journal, 16_000_000))
    if not isinstance(entries, dict):
        raise PackError("transaction_journal")
    for relative, previous in entries.items():
        _validate_destination(relative)
        local_path(root, relative)
        if previous is not None and not isinstance(previous, str):
            raise PackError("transaction_journal")
    for relative, previous in entries.items():
        destination = local_path(root, relative)
        if previous is None:
            destination.unlink(missing_ok=True)
        else:
            atomic_write(destination, previous)
    durable_unlink(journal)


def commit(config, writes):
    root = config["root_path"]
    before = {}
    for relative in writes:
        _validate_destination(relative)
        path = local_path(root, relative)
        before[relative] = regular_read(path).decode() if path.exists() else None
    journal = local_path(root, ".state/transaction.json")
    atomic_write(journal, json.dumps(before, ensure_ascii=False))
    try:
        for relative, text in writes.items():
            atomic_write(local_path(root, relative), text)
        durable_unlink(journal)  # The cursor and outputs now belong to the same accepted batch.
    except BaseException:
        recover(config)
        raise
