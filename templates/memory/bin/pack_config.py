"""One configuration and private, link-resistant local storage helpers."""
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import stat
import tempfile


class PackError(Exception):
    """A fixed error code; never include source text in diagnostics."""


def regular_read(path, limit=2_000_000):
    path = Path(path).absolute()
    if any(p.is_symlink() for p in (path, *path.parents)):
        raise PackError("symlink_refused")
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            raise PackError("regular_file_required")
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise PackError("file_limit")
    return data


def local_path(root, relative):
    root = Path(root).absolute()
    path = root / relative
    if Path(relative).is_absolute() or ".." in Path(relative).parts:
        raise PackError("path_escape")
    if any(p.is_symlink() for p in (path, *path.parents)):
        raise PackError("symlink_refused")
    return path


def atomic_write(path, data, *, exclusive=False):
    path = Path(path)
    local_path(path.parent, path.name)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temporary = tempfile.mkstemp(prefix=".memory-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data.encode("utf-8") if isinstance(data, str) else data)
            stream.flush()
            os.fsync(stream.fileno())
        if exclusive:
            os.link(temporary, path)
            os.unlink(temporary)
        else:
            os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def durable_unlink(path):
    path.unlink()
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def load_config(path):
    path = Path(path).absolute()
    config = json.loads(regular_read(path))
    if config.get("version") != 1:
        raise PackError("config_version")
    for key in ("root", "user_name", "language"):
        if not isinstance(config.get(key), str) or not config[key].strip():
            raise PackError("config_identity")
    raw_root = Path(os.path.expanduser(config["root"]))
    config["root_path"] = raw_root if raw_root.is_absolute() else path.parent / raw_root
    config["config_path"] = path
    local_path(config["root_path"], ".state")
    if not isinstance(config.get("enabled"), bool) or config["privacy"].get("enabled") is not True:
        raise PackError("privacy_required")
    for stage in ("reader", "consolidator", "codex"):
        model = config["models"][stage]
        if model["provider"] not in ("claude", "codex") or not isinstance(model["model"], str):
            raise PackError("model_config")
        # Unattended reading has no automatic escalation to a larger model.
        if not (model["provider"] == "claude" and model["model"].startswith("claude-haiku-")
                or model["provider"] == "codex" and model["model"] == "gpt-6-luna"):
            raise PackError("bulk_model_refused")
        if model["effort"] not in ("low", "medium", "high", "max"):
            raise PackError("model_effort")
        if model["provider"] == "codex" and not config["models"]["codex"].get("enabled"):
            if stage != "codex":
                raise PackError("codex_disabled")
    limits, budget = config["limits"], config["index"]
    for key, minimum, maximum in (("input_bytes", 512, 16000), ("batches_per_run", 1, 100),
                                   ("timeout_seconds", 1, 900)):
        if type(limits[key]) is not int or not minimum <= limits[key] <= maximum:
            raise PackError("limits_config")
    if not (512 <= budget["target_bytes"] <= budget["max_bytes"] <= 20000
            and 5 <= budget["max_lines"] <= 120 and 80 <= budget["max_line_chars"] <= 350):
        raise PackError("index_config")
    return config


def policy(config):
    path = local_path(config["root_path"], config["privacy"]["exclusions"])
    value = json.loads(regular_read(path))  # Missing or malformed policy fails closed.
    if not isinstance(value, dict) or set(value) != {"session_ids", "path_globs", "text_patterns"}:
        raise PackError("exclusions_config")
    if any(not isinstance(v, list) or any(not isinstance(x, str) for x in v) for v in value.values()):
        raise PackError("exclusions_config")
    return value


@contextmanager
def locked(config):
    path = local_path(config["root_path"], ".state/lock")
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise PackError("regular_file_required")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise PackError("busy") from None
        yield
    finally:
        os.close(fd)
