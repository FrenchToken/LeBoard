#!/usr/bin/env python3
"""Generic memory pack. All writes stay under the configured root.

The optional job installer writes a disabled definition under the current HOME.
It never loads a scheduler, changes agent settings, or publishes a repository.
"""
import argparse
from datetime import date
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import sys

from conversation_reader import batches
from memory_store import commit, gate_index, index_text, make_note, note_text, notes, parse_note, recover
from model_runner import extract
from pack_config import PackError, atomic_write, load_config, local_path, locked, policy, regular_read
from transcript_filter import clean_text


def initialize(config):
    root = config["root_path"]
    for name in ("notes", "inbox/done", ".state"):
        local_path(root, name).mkdir(parents=True, exist_ok=True, mode=0o700)
    exclusions = local_path(root, config["privacy"]["exclusions"])
    if not exclusions.exists():
        atomic_write(exclusions, json.dumps(dict(session_ids=[], path_globs=[], text_patterns=[])) + "\n")
    if not local_path(root, "MEMORY.md").exists():
        atomic_write(local_path(root, "MEMORY.md"), index_text(config, {}))


def capture(config, kind, body, evidence, day):
    exclusions = policy(config)
    note = make_note(kind, body, evidence, "explicit", "explicit-capture", day, exclusions)
    with locked(config):
        recover(config)
        for suffix in range(1, 1000):
            name = note["id"] + ("" if suffix == 1 else "-" + str(suffix)) + ".md"
            path = local_path(config["root_path"], "inbox/" + name)
            if not path.exists() and not local_path(config["root_path"], "inbox/done/" + name).exists():
                atomic_write(path, note_text(note), exclusive=True)
                return {"status": "captured", "file": "inbox/" + name}
        raise PackError("note_collision_limit")


def read_cursors(config):
    path = local_path(config["root_path"], ".state/cursors.json")
    return json.loads(regular_read(path, 4_000_000)) if path.exists() else {}


def accept(config, records, candidates, cursors, update, exclusions, archive=None):
    items = notes(config)
    writes = {}
    by_ref = {record["source_ref"]: record for record in records}
    for candidate in candidates:
        if not isinstance(candidate, dict) or set(candidate) != {"kind", "body", "evidence", "source_ref", "date"}:
            raise PackError("observation_shape")
        if not all(isinstance(v, str) for v in candidate.values()):
            raise PackError("observation_shape")
        record = by_ref.get(candidate["source_ref"])
        if not record or candidate["date"] != record["date"]:
            raise PackError("observation_provenance")
        if (candidate["kind"].startswith("learning:") or candidate["kind"] == "difficulty") and record["author"] != "human":
            raise PackError("human_evidence_required")
        note = make_note(candidate["kind"], candidate["body"], candidate["evidence"],
                         "conversation" if archive is None else "inbox", candidate["source_ref"], candidate["date"], exclusions)
        # Identical claims retain one note and the original evidence date.
        duplicate = next((n for n in items.values() if n["kind"] == note["kind"] and
                          n["body"].casefold() == note["body"].casefold()), None)
        if duplicate:
            continue
        items[note["id"]] = note
        writes["notes/" + note["id"] + ".md"] = note_text(note)
    next_cursors = {**cursors, update[0]: update[1]}
    writes["MEMORY.md"] = index_text(config, items)
    writes[".state/cursors.json"] = json.dumps(next_cursors, sort_keys=True) + "\n"
    if archive:
        writes["inbox/done/" + archive[0].name] = archive[1]
    commit(config, writes)
    if archive:
        archive[0].unlink()  # A completed cursor makes cleanup safe to retry after interruption.
    cursors.update(next_cursors)
    return len(writes) - 2 - (1 if archive else 0)


def consolidate(config, scheduled=False, extractor=extract):
    if scheduled and not config["enabled"]:
        return {"status": "disabled", "batches": 0, "notes": 0}
    if os.environ.get("MEMORY_PACK_RUNNING") == "1":
        raise PackError("recursive_run")
    root = config["root_path"]
    completed = created = 0
    with locked(config):
        recover(config)
        exclusions, cursors = policy(config), read_cursors(config)
        # Validate local regex policy before reading any source or starting a model.
        clean_text("policy validation", exclusions)
        for path in sorted(local_path(root, "inbox").glob("*.md")):
            if path.name == "README.md":
                continue
            original = regular_read(path, 16000)
            digest = hashlib.sha256(original).hexdigest()
            key = "inbox:" + path.name
            if cursors.get(key) == digest:
                path.unlink()
                continue
            note = parse_note(original.decode())
            body, evidence = clean_text(note["body"], exclusions), clean_text(note["evidence"], exclusions)
            text = body + "\n\nEvidence: " + evidence if body else ""
            ref = "inbox:" + hashlib.sha256(path.name.encode()).hexdigest()[:24]
            record = {"text": text, "author": "human" if note["source"] == "explicit" else "unknown",
                      "role": "user", "source_ref": ref, "date": note["date"]}
            if len(json.dumps([record], ensure_ascii=False).encode()) > config["limits"]["input_bytes"]:
                raise PackError("note_exceeds_batch")
            candidates = extractor(config, [record], "consolidator") if text else []
            sanitized = {**note, "body": text or "Private content excluded.", "evidence": clean_text(note["evidence"], exclusions) or "excluded",
                         "source_ref": ref, "source": "explicit" if record["author"] == "human" else "inbox"}
            created += accept(config, [record], candidates, cursors, (key, digest), exclusions,
                              archive=(path, note_text(sanitized)))
            completed += 1
            if completed >= config["limits"]["batches_per_run"]:
                break
        while completed < config["limits"]["batches_per_run"]:
            # Reopen sources for each bounded batch: no stale pending raw records.
            batch = next(batches(config, exclusions, cursors), None)
            if batch is None:
                break
            records, update = batch
            candidates = extractor(config, records, "reader") if records else []
            created += accept(config, records, candidates, cursors, update, exclusions)
            completed += 1
        if not completed:
            # Empty memory is a valid, model-free run.
            index = index_text(config, notes(config))
            path = local_path(root, "MEMORY.md")
            if not path.exists() or regular_read(path).decode() != index:
                atomic_write(path, index)
    return {"status": "complete" if completed < config["limits"]["batches_per_run"] else "partial",
            "batches": completed, "notes": created}


def install_job(config):
    """Prepare only. Workflows owns activation; no launchctl call is made here."""
    label = config["schedule"]["label"]
    interval = config["schedule"]["interval_seconds"]
    if not re.fullmatch(r"[a-z][a-z0-9.-]{3,80}", label) or type(interval) is not int or interval < 60:
        raise PackError("schedule_config")
    root = config["root_path"]
    log = local_path(root, ".state/job.log")
    log.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    destination = local_path(Path.home(), "Library/LaunchAgents/" + label + ".plist")
    # Existing jobs and their enabled state are never replaced by an installer.
    if destination.exists():
        raise PackError("job_exists")
    value = {"Label": label, "Disabled": True, "RunAtLoad": False, "StartInterval": interval,
             "ProgramArguments": [sys.executable, str(Path(__file__).absolute()), "--config", str(config["config_path"]), "run", "--scheduled"],
             "EnvironmentVariables": {"HOME": str(Path.home()), "PATH": os.environ.get("PATH", "/usr/bin:/bin")},
             "StandardOutPath": str(log), "StandardErrorPath": str(log)}
    atomic_write(destination, plistlib.dumps(value), exclusive=True)
    return {"status": "installed-disabled", "label": label, "loaded": False}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=Path(__file__).parent.parent / "config.json")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("init")
    note = commands.add_parser("note")
    note.add_argument("--kind", required=True)
    note.add_argument("--evidence", required=True)
    note.add_argument("--date", default=date.today().isoformat())
    run = commands.add_parser("run")
    run.add_argument("--scheduled", action="store_true")
    commands.add_parser("gate")
    commands.add_parser("install-job")
    commands.add_parser("status")
    args = parser.parse_args(argv)
    try:
        config = load_config(args.config)
        if args.command == "init":
            with locked(config):
                recover(config)
                initialize(config)
            result = {"status": "initialized", "enabled": config["enabled"]}
        elif args.command == "note":
            result = capture(config, args.kind, sys.stdin.read(16001), args.evidence, args.date)
        elif args.command == "run":
            result = consolidate(config, args.scheduled)
        elif args.command == "gate":
            with locked(config):
                recover(config)
                gate_index(config, regular_read(local_path(config["root_path"], "MEMORY.md")).decode(), notes(config))
            result = {"status": "valid"}
        elif args.command == "install-job":
            result = install_job(config)
        else:
            result = {"enabled": config["enabled"], "label": config["schedule"]["label"],
                      "privacy": True, "codex": config["models"]["codex"]["enabled"]}
        print(json.dumps(result))
        return 0
    except Exception as error:
        # Native failures and malformed content never print prompts, paths, or source text.
        code = str(error) if isinstance(error, PackError) else type(error).__name__
        print(json.dumps({"status": "failed", "error": code}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
