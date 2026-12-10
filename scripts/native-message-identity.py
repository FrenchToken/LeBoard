"""Native coordinates only. This module never exports source text or chooses authorship."""
import hashlib
import json


def coordinates(provider, session_id, timestamp, native_id, source_position):
    if provider not in ("claude", "codex") or not timestamp:
        raise ValueError("READER_NATIVE_SOURCE_INVALID")
    if not isinstance(source_position, int) or source_position < 0:
        raise ValueError("READER_NATIVE_POSITION_INVALID")
    if provider == "claude" and not native_id:
        raise ValueError("READER_NATIVE_ID_MISSING")
    if native_id:
        identity, kind = native_id, "native"
    else:
        payload = json.dumps([provider, session_id, timestamp, source_position], ensure_ascii=False, separators=(",", ":"))
        identity, kind = "sha256:" + hashlib.sha256(payload.encode("utf-8")).hexdigest(), "source-position-hash"
    return {"provider": provider, "sessionId": session_id, "messageId": identity, "messageIdKind": kind,
            "sourcePosition": source_position, "at": timestamp}


def enrich_records(reader, batch, records, envelope):
    """Read coordinates for already admitted records, through the pinned Reader's safe file opener."""
    paths = {}
    for record in records:
        row = dict(record)
        paths.setdefault(row["source_path"], {})[row["line_number"]] = row
    found = {}
    from pathlib import Path
    for path, selected in paths.items():
        proof = reader.db.execute("SELECT byte_offset,prefix_hash FROM files WHERE path=?", (path,)).fetchone()
        if proof is None:
            raise ValueError("READER_NATIVE_PROOF_MISSING")
        digest = hashlib.sha256()
        with reader._open(Path(path)) as stream:
            line_number = 0
            while stream.tell() < proof["byte_offset"]:
                offset = stream.tell()
                raw_line = stream.readline(proof["byte_offset"] - offset)
                if not raw_line:
                    raise ValueError("READER_NATIVE_SOURCE_CHANGED")
                digest.update(raw_line)
                line_number += 1
                if line_number not in selected:
                    continue
                record = selected.pop(line_number)
                try:
                    raw = json.loads(raw_line)
                except (ValueError, UnicodeError):
                    raise ValueError("READER_NATIVE_SOURCE_INVALID") from None
                if not isinstance(raw, dict):
                    raise ValueError("READER_NATIVE_SOURCE_INVALID")
                timestamp, role, _, native_id = envelope(raw)
                if timestamp != record["timestamp"] or role != record["role"]:
                    raise ValueError("READER_NATIVE_SOURCE_CHANGED")
                native = coordinates(batch["agent"], batch["session_id"], timestamp, native_id, offset)
                found[(path, line_number)] = {**record, **native}
        if selected or digest.hexdigest() != proof["prefix_hash"]:
            raise ValueError("READER_NATIVE_SOURCE_CHANGED")
    return [found[(r["source_path"], r["line_number"])] for r in records]
