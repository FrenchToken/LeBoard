#!/usr/bin/env python3
"""Export immutable, filtered batches from the pinned Reader. stdout has counts only."""
import argparse
from contextlib import closing
from datetime import datetime
import hashlib
import importlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import uuid
import importlib.util
import math
import sqlite3
import tempfile
from collections import Counter

_spec = importlib.util.spec_from_file_location("native_message_identity", Path(__file__).with_name("native-message-identity.py"))
_identity = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_identity)
_spec = importlib.util.spec_from_file_location("reader_work_policy", Path(__file__).with_name("reader-work-policy.py"))
_policy = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_policy)

PIN = "76b8f4e542aedc66126c2a6c315605669297eec8"
DETAIL_LIMIT = 200
# Same set as READER_SKIPPED_SOURCE_REASONS in server/personal-reader-jobs.ts.
SKIPPED_SOURCE_REASONS = frozenset({"selected_rollout_unavailable"})
# Same limits as server/reader-source.ts. Lengths count UTF-16 code units, as JavaScript does on the Board.
READER_PART_CHARS = 24000          # One message text, or one part of a longer message.
READER_MESSAGE_MAX_CHARS = 200000  # Above this, a message is not read and its batch stays deferred.
READER_BATCH_CHARS = 180000        # One Board batch as JSON (server/personal-reader.ts refuses more).
READER_BATCH_MESSAGES = 100        # ReaderBatchSchema accepts at most 100 messages.
# Deferred on purpose, never a failure of the pass: a session not proven to be work, and a message over the bound.
HELD_DEFERRALS = frozenset({"READER_SOURCE_UNVERIFIED", "READER_MESSAGE_TOO_LONG"})
NATIVE_DEFERRALS = frozenset({
    "READER_NATIVE_PROOF_MISSING", "READER_NATIVE_SOURCE_CHANGED",
    "READER_NATIVE_ID_MISSING", "READER_NATIVE_SOURCE_INVALID", "READER_NATIVE_POSITION_INVALID",
})


def native_deferral(error, reader_module):
    # Missing coordinates cannot justify inventing a position or changing an
    # identity. Keep that batch pending, but do not abandon unrelated exports.
    if isinstance(error, ValueError) and str(error) in NATIVE_DEFERRALS:
        return str(error)
    if isinstance(error, (OSError, reader_module.ReadError)):
        return "READER_NATIVE_SOURCE_UNAVAILABLE"
    return None


def source_issues(reader):
    issues = []
    for source in reader.file_states():
        if source["status"] not in ("error", "unclassified") and source.get("reason") != "partial_header":
            continue
        session = source.get("session_id", "")
        reason = source.get("reason") or "unknown"
        issues.append({"sourceId": hashlib.sha256(source["path"].encode()).hexdigest(),
                       "provider": source["agent"] if source["agent"] in ("claude", "codex") else None,
                       "sessionId": session if re.fullmatch(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}", session) else None,
                       "status": source["status"],
                       "reason": reason if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_:-]{0,119}", reason) else "unknown"})
    return issues


def text_length(text):
    """Length as the Board counts it: UTF-16 code units, so a character outside the BMP counts twice."""
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def message_parts(text, limit=READER_PART_CHARS):
    """Ordered parts of at most `limit` characters. ''.join(parts) == text: nothing is ever truncated.

    A part ends after the last paragraph break of its window, else after the last line break, else at the limit.
    A break in the first half of the window is not used, so every part but the last keeps at least half the limit.
    """
    parts, start = [], 0
    while text_length(text[start:]) > limit:
        end, units = start, 0
        while units + (2 if ord(text[end]) > 0xFFFF else 1) <= limit:  # A character outside the BMP counts twice.
            units += 2 if ord(text[end]) > 0xFFFF else 1
            end += 1
        window = text[start:end]
        paragraph, line = window.rfind("\n\n"), window.rfind("\n")
        if paragraph >= len(window) // 2:
            end = start + paragraph + 2
        elif line >= len(window) // 2:
            end = start + line + 1
        parts.append(text[start:end])
        start = end
    parts.append(text[start:])
    return parts


def too_long(record):
    return bool(record["text"]) and text_length(record["text"]) > READER_MESSAGE_MAX_CHARS


def filtered_batch(producer_id, batch, records):
    """The readable messages of one pinned batch. A long message becomes ordered parts with the same identity.

    A message over READER_MESSAGE_MAX_CHARS is left out; the caller keeps its batch deferred.
    """
    messages = []
    for index, record in enumerate(records):
        author = record["author"]
        if author in ("agent", "claude", "codex"):
            author = "assistant"
        if author not in ("owner", "assistant", "injected"):
            raise ValueError("READER_AUTHOR_UNCLASSIFIED")
        if not record["timestamp"] or not record["text"]:
            raise ValueError("READER_MESSAGE_UNSUPPORTED")
        if author == "owner" and record["role"] != "user" or author == "assistant" and record["role"] != "assistant":
            raise ValueError("READER_AUTHOR_UNCLASSIFIED")
        if too_long(record):
            continue
        message = {"provider": batch["agent"], "sessionId": batch["session_id"],
                   "messageId": record["messageId"], "messageIdKind": record["messageIdKind"],
                   "sourcePosition": record["sourcePosition"], "role": record["role"],
                   "messageIndex": index, "at": record["timestamp"], "author": author}
        parts = message_parts(record["text"])
        if len(parts) == 1:
            messages.append({**message, "text": record["text"]})
        else:
            messages.extend({**message, "part": {"index": n, "count": len(parts)}, "text": part}
                            for n, part in enumerate(parts, 1))
    return {"batchId": f"{producer_id}:v2:{batch['id']}", "messages": messages}


def batch_chars(value):
    return text_length(json.dumps(value, ensure_ascii=False))


def board_batches(exported):
    """[(file suffix, Board batch)] for one pinned batch, every message and part in order.

    A batch that fits keeps its identity and file name. Otherwise its messages go into consecutive batches
    `<id>:1-of-n`, `<id>:2-of-n`, ... The parts of one message stay in one batch when they fit in one;
    a message too long for any batch starts where there is room and goes on in the next batches.
    """
    if not exported["messages"]:
        return []
    if batch_chars(exported) <= READER_BATCH_CHARS and len(exported["messages"]) <= READER_BATCH_MESSAGES:
        return [("", exported)]
    groups = []  # The parts of one message form one group.
    for message in exported["messages"]:
        if message.get("part", {}).get("index", 1) > 1:
            groups[-1].append(message)
        else:
            groups.append([message])
    # Room for the longest suffix the id can get.
    envelope = batch_chars({"batchId": exported["batchId"] + ":99-of-99", "messages": []})
    cost = lambda message: batch_chars(message) + 2
    chunks, size = [[]], envelope
    def place(message):
        nonlocal size
        if chunks[-1] and (size + cost(message) > READER_BATCH_CHARS or len(chunks[-1]) >= READER_BATCH_MESSAGES):
            chunks.append([])
            size = envelope
        chunks[-1].append(message)
        size += cost(message)
    fits = lambda group, used, count: used + sum(map(cost, group)) <= READER_BATCH_CHARS and count + len(group) <= READER_BATCH_MESSAGES
    for group in groups:
        if chunks[-1] and not fits(group, size, len(chunks[-1])) and fits(group, envelope, 0):
            chunks.append([])  # A new batch keeps the parts of this message together.
            size = envelope
        for message in group:
            place(message)
    width = len(str(len(chunks)))
    return [(f"-{n:0{width}d}", {"batchId": f"{exported['batchId']}:{n}-of-{len(chunks)}", "messages": chunk})
            for n, chunk in enumerate(chunks, 1)]


def unsupported_records(records):
    return any(not r["timestamp"] or not r["text"] for r in records)


def export_batch_number(stem):
    """The pinned batch id in an export file name: <producer>-<batch>.json or <producer>-<batch>-<n>.json."""
    match = re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-(\d+)(?:-\d+)?", stem)
    return int(match.group(1)) if match else int(stem.rsplit("-", 1)[1])


def durable_json(path, value, *, replace=False):
    encoded = (json.dumps(value, ensure_ascii=False, sort_keys=True) + "\n").encode()
    if path.exists() and not replace:
        if path.read_bytes() != encoded:
            raise ValueError("READER_EXPORT_IDENTITY_CONFLICT")
        return
    temp = path.with_suffix(".pending")
    if temp.exists():
        temp.unlink()  # Caller holds the Reader lock; this is an interrupted staging write.
    with open(temp, "xb") as stream:
        os.chmod(temp, 0o600)
        stream.write(encoded)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temp, path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--since", required=True)
    parser.add_argument("--census", action="store_true", help="Scan a private copy of the state, report counts only; no export, ack or model call")
    parser.add_argument("--home", type=Path, default=Path.home(), help="Native source home (synthetic fixtures may override it)")
    args = parser.parse_args()
    source, data = args.source.resolve(), args.data.resolve()
    head = subprocess.run(["git", "-C", str(source), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    dirty = subprocess.run(["git", "-C", str(source), "status", "--porcelain", "--", "bin"], capture_output=True, text=True, check=True).stdout.strip()
    if head != PIN or dirty or data.is_relative_to(source):
        raise ValueError("READER_SOURCE_NOT_PINNED_OR_STATE_NOT_ISOLATED")
    since = datetime.fromisoformat(args.since.replace("Z", "+00:00"))
    if since.tzinfo is None:
        raise ValueError("READER_SINCE_REQUIRES_TIMEZONE")
    sys.path.insert(0, str(source / "bin"))
    reader_module = importlib.import_module("conversation_reader")
    Reader = _policy.work_reader(reader_module)
    if args.census:
        # SQLite backup includes committed WAL records. Never reset or advance
        # live cursors to compute the backlog. Filtered exports stay read-only.
        with tempfile.TemporaryDirectory(prefix="board-reader-census-") as temporary:
            snapshot = Path(temporary)
            if (data / "source.sqlite3").exists():
                with closing(sqlite3.connect((data / "source.sqlite3").as_uri() + "?mode=ro", uri=True)) as original:
                    with closing(sqlite3.connect(snapshot / "source.sqlite3")) as copied:
                        original.backup(copied)
            if (data / "producer.json").exists():
                durable_json(snapshot / "producer.json", json.loads((data / "producer.json").read_text()))
            return run_export(Reader, reader_module, snapshot, since, args.home, census_from=data)
    return run_export(Reader, reader_module, data, since, args.home)


def run_export(Reader, reader_module, data, since, home, *, census_from=None):
    data.mkdir(parents=True, exist_ok=True, mode=0o700)
    exports = data / "exports" / "v2"
    exports.mkdir(parents=True, exist_ok=True, mode=0o700)
    if exports.is_symlink() or exports.parent.is_symlink():
        raise ValueError("READER_EXPORT_UNSAFE_DIRECTORY")
    count = deferred = messages = unsupported = 0
    deferred_ids, deferred_causes = [], {}
    with Reader(state_path=data / "source.sqlite3", since=since, batch_size=20, home=home) as reader, reader.state_lock():
        producer = data / "producer.json"
        if not producer.exists():
            durable_json(producer, {"id": str(uuid.uuid4())})
        producer_id = json.loads(producer.read_text())["id"]
        result, rescanned = reader.read_work_pass()
        with reader._transaction():
            reader._private_ids = reader._read_private_ids()
            reader._recheck_pending_privacy(check_native=True)
        if not reader._agora_policy_complete:
            raise ValueError("READER_POLICY_UNVERIFIED")
        policy = reader.work_policy()
        allowed = {(s["provider"], s["sessionId"]) for s in policy["sessions"] if s["state"] == "allowed"}
        exclusions = reader.exclusion_counts()
        if census_from is not None:
            return census(reader, result, since, exclusions, rescanned, policy, census_from)
        policy_path = data / "work-policy.json"
        durable_json(policy_path, policy, replace=True)
        policy_hash = hashlib.sha256(policy_path.read_bytes()).hexdigest()
        def defer(batch_id, code):
            nonlocal deferred
            deferred += 1
            deferred_causes[code] = deferred_causes.get(code, 0) + 1
            if len(deferred_ids) < DETAIL_LIMIT:
                deferred_ids.append(f"{producer_id}:v2:{batch_id}")
        # Batches are already filtered. No native source path or raw payload is exported.
        last_batch = 0
        while True:
            row = reader.db.execute("SELECT * FROM batches WHERE status='pending' AND id>? ORDER BY id LIMIT 1", (last_batch,)).fetchone()
            if row is None:
                break
            batch = dict(row)
            last_batch = batch["id"]
            if (batch["agent"], batch["session_id"]) not in allowed or not reader._batch_exportable(batch["id"]):
                defer(batch["id"], "READER_SOURCE_UNVERIFIED")
                continue
            records = reader.db.execute("SELECT timestamp,role,author,text,source_path,line_number FROM batch_records WHERE batch_id=? ORDER BY position", (batch["id"],)).fetchall()
            if unsupported_records(records):
                defer(batch["id"], "READER_MESSAGE_UNSUPPORTED")
                unsupported += 1
                continue  # Preserve the entire batch; never truncate source text.
            try:
                records = _identity.enrich_records(reader, batch, records, reader_module._envelope)
            except Exception as error:
                code = native_deferral(error, reader_module)
                if code is None:
                    raise
                defer(batch["id"], code)
                continue
            # A long message is read in ordered parts (17 Nov). Before, its whole batch was deferred at every pass.
            chunks = board_batches(filtered_batch(producer_id, batch, records))
            if any(batch_chars(chunk) > READER_BATCH_CHARS for _, chunk in chunks):
                defer(batch["id"], "READER_EXPORT_TOO_LARGE")
                unsupported += 1
                continue
            for suffix, exported in chunks:
                path = exports / f"{producer_id}-{batch['id']}{suffix}.json"
                # A crash before rename leaves only a staging file, never a consumable export.
                pending = path.with_suffix(".pending")
                if pending.exists():
                    pending.unlink()
                new = not path.exists()
                durable_json(path, {"schema": "master-board.reader-batch/2", "filterRevision": PIN, "batch": exported})
                if new:
                    count += 1
                    messages += len(exported["messages"])
            if any(too_long(r) for r in records):
                # The rest of the batch is exported and read. The batch stays pending, so a later bound can still
                # read the long message; until then the same export is rewritten identically at each pass.
                defer(batch["id"], "READER_MESSAGE_TOO_LONG")
                continue
            reader.acknowledge_batch(batch["id"])
        issues = source_issues(reader)
        issue_counts = Counter((i["status"], i["reason"]) for i in issues)
        # A Codex thread whose rollout file is gone has nothing left to read: skipped, not a problem (17 Nov).
        problems = any(i["status"] != "unclassified" and i["reason"] not in SKIPPED_SOURCE_REASONS for i in issues)
        problem_deferred = deferred - sum(deferred_causes.get(code, 0) for code in HELD_DEFERRALS)
    print(json.dumps({"schema": "master-board.reader-export/1",
                      "status": "partial" if result.errors or problem_deferred or problems else "complete",
                      "discoveredSources": result.files, "queuedRecords": result.queued_records,
                      "exportedBatches": count, "exportedMessages": messages,
                      "deferredBatches": deferred, "deferredBatchIds": deferred_ids,
                      "deferredBatchIdsOmitted": deferred - len(deferred_ids),
                      "sourceErrors": result.errors, "sourceIssues": issues[:DETAIL_LIMIT],
                      "sourceIssuesOmitted": max(0, len(issues) - DETAIL_LIMIT),
                      "sourceIssueCounts": [{"status": status, "reason": reason, "count": n} for (status, reason), n in sorted(issue_counts.items())][:DETAIL_LIMIT],
                      "excluded": exclusions, "rescanned": rescanned, "unsupportedBatches": unsupported,
                      "deferredCauses": [{"code": code, "count": deferred_causes[code]} for code in sorted(deferred_causes)],
                      "workPolicy": {"revision": _policy.REVISION, "sha256": policy_hash}}))
    # Complete and partial exports both have a usable durable result. Fatal failures use exit 2.
    return 0


def census(reader, result, since, excluded, rescanned, policy, original):
    """Backlog only: pending records plus saved, unconsumed eligible exports.

    Character estimates include JSON coordinates and an approximate 1200-token
    instruction allowance per call. They exclude model reasoning and output.
    """
    allowed = {(s["provider"], s["sessionId"]) for s in policy["sessions"] if s["state"] == "allowed"}
    sessions, pending_ids = set(), set()
    users = messages = batches = chars = deferred = saved = unsupported = unverified = 0
    def add(provider, session_id, records):
        nonlocal users, messages, batches, chars
        if not records:
            return
        sessions.add((provider, session_id))
        batches += 1
        for record in records:
            messages += 1
            users += record.get("author") == "owner" and record.get("role", "user") == "user"
            # Include real filtered text and the native coordinate envelope.
            # Identity values need not be derived by rereading every transcript.
            envelope = {"provider": provider, "sessionId": session_id, "messageIndex": 0,
                        "messageId": "sha256:" + "0" * 64, "messageIdKind": "source-position-hash",
                        "sourcePosition": 9999999, "at": record.get("timestamp", record.get("at")),
                        "author": record["author"], "role": record.get("role", "user"), "text": record["text"]}
            chars += len(json.dumps(envelope, ensure_ascii=False))
    for batch in reader.pending_batches():
        pending_ids.add(batch["id"])
        if (batch["agent"], batch["session_id"]) not in allowed:
            deferred += 1
            unverified += 1
            continue
        if not reader._batch_exportable(batch["id"]):
            deferred += 1
            continue
        if unsupported_records(batch["records"]):
            deferred += 1
            unsupported += 1
            continue
        if any(too_long(r) for r in batch["records"]):
            deferred += 1  # The rest of the batch is read; the long message is not.
        add(batch["agent"], batch["session_id"], [r for r in batch["records"] if not too_long(r)])
    delivered = set()
    board = original.parent / "board.sqlite"
    if board.exists():
        with closing(sqlite3.connect(board.as_uri() + "?mode=ro", uri=True)) as db:
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='personal_reader_batches'").fetchone():
                delivered = {r[0] for r in db.execute("SELECT id FROM personal_reader_batches WHERE state IN ('observed','delivered','excluded')")}
    for path in sorted((original / "exports").glob("**/*.json")):
        if path.is_symlink() or path.stat().st_size > 1_000_000:
            raise ValueError("READER_EXPORT_INVALID")
        packet = json.loads(path.read_text())
        batch = packet["batch"]
        if batch["batchId"] in delivered:
            continue
        # Export is durable before acknowledgement. A crash in that interval
        # leaves the same batch both in SQLite and in exports, not two calls.
        if export_batch_number(path.stem) in pending_ids:
            continue
        records = batch["messages"]
        if not records or any((m["provider"], m["sessionId"]) not in allowed for m in records):
            continue
        # Existing exports were already acknowledged in source.sqlite3, so their
        # occurrence identities cannot appear in its pending queue.
        add(records[0]["provider"], records[0]["sessionId"], records)
        saved += 1
    issues = source_issues(reader)
    reasons = {}
    for issue in issues:
        reasons[issue["reason"]] = reasons.get(issue["reason"], 0) + 1
    print(json.dumps({"schema": "master-board.reader-census/1", "since": since.isoformat(),
                      "scope": "remaining-model-input", "modelCalls": 0, "liveStateChanged": False,
                      "admittedSessions": len(sessions), "userMessages": users, "messages": messages,
                      "batches": batches, "savedExportBatches": saved, "newlyQueuedMessages": result.queued_records,
                      "estimatedInputTokens": math.ceil(chars / 4) + batches * 1200,
                      "estimateMethod": "filtered JSON characters / 4 + 1200 instruction tokens per batch; excludes reasoning and output",
                      "excluded": excluded, "rescanned": rescanned, "deferredBatches": deferred,
                      "unsupportedBatches": unsupported, "unverifiedBatches": unverified,
                      "sourceIssues": reasons, "status": "partial" if issues or deferred or result.errors else "complete"}))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        # Avoid raw paths or text in failure receipts.
        code = str(error) if isinstance(error, ValueError) and str(error).startswith("READER_") else type(error).__name__
        print(json.dumps({"error": code, "count": 1}), file=sys.stderr)
        raise SystemExit(2)
