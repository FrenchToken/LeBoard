"""Bounded local snapshots. Cursors advance only with accepted output.

No transcript is copied or persisted. A changed prefix restarts that file.
Partial final lines wait for the native writer. Unknown metadata fails closed.
"""
from dataclasses import asdict
from fnmatch import fnmatch
import hashlib
import json
import os
from pathlib import Path
import stat

from pack_config import PackError
from reader_contract import Admitted
from transcript_filter import allowed_cwd, filter_record


def identity(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def sources(config, exclusions):
    for source in config["transcripts"]:
        provider = source["provider"]
        if provider not in ("claude", "codex"):
            raise PackError("source_provider")
        if provider == "codex" and not config["models"]["codex"].get("enabled"):
            continue
        root = Path(source["path"]).expanduser().absolute()
        if any(p.is_symlink() for p in (root, *root.parents)):
            raise PackError("source_symlink")
        if not root.exists():
            continue
        for directory, dirs, files in os.walk(root, followlinks=False):
            dirs[:] = sorted(d for d in dirs if not (Path(directory) / d).is_symlink())
            for name in sorted(files):
                path = Path(directory) / name
                if name.endswith(".jsonl") and not path.is_symlink():
                    if not any(fnmatch(str(path), pattern) for pattern in exclusions["path_globs"]):
                        yield provider, path


def batches(config, exclusions, cursors):
    """Yield (filtered records, replacement cursor) from stable regular files."""
    maximum = config["limits"]["input_bytes"]
    for provider, path in sources(config, exclusions):
        key = hashlib.sha256(str(path).encode()).hexdigest()
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(descriptor, "rb") as stream:
            before = os.fstat(stream.fileno())
            if not stat.S_ISREG(before.st_mode):
                raise PackError("source_regular_file")
            # Metadata preflight covers every cwd, including later private turns.
            context = None
            while stream.tell() < before.st_size:
                line = stream.readline(1_000_001)
                if len(line) > 1_000_000:
                    raise PackError("record_limit")
                if not line.endswith(b"\n"):
                    break
                try:
                    row = json.loads(line)
                except (ValueError, UnicodeError):
                    raise PackError("invalid_transcript") from None
                if not isinstance(row, dict):
                    raise PackError("invalid_transcript")
                metadata = row.get("payload", {}) if provider == "codex" else row
                if not isinstance(metadata, dict):
                    raise PackError("invalid_metadata")
                if provider == "codex" and metadata.get("type") == "thread_rolled_back":
                    raise PackError("unsupported_native_rollback")
                if provider == "codex" and row.get("type") == "session_meta" and context is None:
                    context = {"session_id": metadata.get("id"), "cwd": metadata.get("cwd"),
                               "originator": metadata.get("originator"), "source": metadata.get("source")}
                if provider == "claude" and row.get("type") in ("user", "assistant") and context is None:
                    context = {"session_id": row.get("sessionId"), "cwd": row.get("cwd")}
                if "cwd" in metadata and not allowed_cwd(metadata["cwd"], config, exclusions):
                    context = None
                    break
                if provider == "claude" and (row.get("isSidechain") or row.get("entrypoint") == "sdk-cli"):
                    context = None
                    break
            if not context or not isinstance(context.get("session_id"), str):
                continue
            if context["session_id"] in exclusions["session_ids"]:
                continue
            if provider == "codex" and context.get("source") not in ("cli", "vscode"):
                continue
            old = cursors.get(key, {})
            offset = old.get("offset", 0)
            if type(offset) is not int or not 0 <= offset <= before.st_size:
                offset = 0
            stream.seek(0)
            prefix = hashlib.sha256()
            left = offset
            while left:
                block = stream.read(min(left, 65536))
                prefix.update(block)
                left -= len(block)
            if old.get("prefix") != prefix.hexdigest():
                offset = 0
                prefix = hashlib.sha256()
                stream.seek(0)
            records, size = [], 2
            while stream.tell() < before.st_size:
                start = stream.tell()
                line = stream.readline(1_000_001)
                if not line.endswith(b"\n"):
                    break
                row = json.loads(line)
                ref = "conversation:" + key[:24] + ":" + str(start)
                result = filter_record(row, provider, context, config, exclusions, ref)
                record = asdict(result) if isinstance(result, Admitted) else None
                cost = len(json.dumps(record, ensure_ascii=False).encode()) + 1 if record else 0
                if record and cost + size > maximum:
                    if not records:
                        raise PackError("message_exceeds_batch")
                    stream.seek(start)
                    break
                prefix.update(line)
                offset = stream.tell()
                if record:
                    records.append(record)
                    size += cost
            # Never authorize output from a replaced or concurrently edited source.
            if identity(before) != identity(os.fstat(stream.fileno())) or identity(before) != identity(path.stat()):
                raise PackError("source_changed")
            if offset != old.get("offset") or prefix.hexdigest() != old.get("prefix"):
                yield records, (key, {"offset": offset, "prefix": prefix.hexdigest()})
