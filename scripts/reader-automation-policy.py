"""Content-free native/automation provenance. No prompts, titles or summaries leave this module."""
from contextlib import closing
from pathlib import Path
import importlib.util as _paths_import
_paths_spec = _paths_import.spec_from_file_location("board_paths", Path(__file__).with_name("board-paths.py"))
_paths_module = _paths_import.module_from_spec(_paths_spec)
_paths_spec.loader.exec_module(_paths_module)
personal_roots = _paths_module.personal_roots

import re
import sqlite3
import tomllib
import json

UUID = re.compile(r"^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$")
INTERACTIVE = {"cli", "vscode"}


def generated_prompt(text, initial=True):
    text = text.lstrip("\ufeff \t\r\n")
    return ((text.startswith("Automation:") and ("Automation ID:" in text or "Automation memory:" in text))
            or initial and text.startswith(("[MASTER_BOARD_READER", "Tu es le consolidateur")))


class AutomationPolicy:
    def __init__(self, home, data_directory=None):
        self.home = Path(home)
        self.data_directory = data_directory
        self.excluded = set()
        self.origins = {}
        self.has_native_origins = False
        self.private_sessions = set()

    def _connect(self, path):
        if path.is_symlink() or not path.is_file():
            raise ValueError("READER_AUTOMATION_POLICY_UNVERIFIED")
        connection = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=5)
        connection.row_factory = sqlite3.Row
        return connection

    def refresh(self):
        self.origins = {}
        self.has_native_origins = False
        try:
            exclusions = personal_roots(self.home, self.data_directory)[1] / 'reader-session-exclusions.json'
            if exclusions.exists():
                if exclusions.is_symlink() or exclusions.stat().st_size>1_000_000:raise ValueError('READER_AUTOMATION_POLICY_UNVERIFIED')
                value=json.loads(exclusions.read_text())
                if value.get('schema')!='master-board.reader-exclusions/1' or not isinstance(value.get('sessions'),list):raise ValueError('READER_AUTOMATION_POLICY_UNVERIFIED')
                for entry in value['sessions']:
                    if entry.get('provider') not in ('claude','codex') or not UUID.fullmatch(entry.get('sessionId','')) or entry.get('reason')!='private':raise ValueError('READER_AUTOMATION_POLICY_UNVERIFIED')
                    self.private_sessions.add((entry['provider'],entry['sessionId']))
                self.excluded.update(self.private_sessions)
            # target_thread_id can point at an old interactive thread. The whole
            # thread is now an automation source, even if its header says vscode.
            directory = self.home / ".codex/automations"
            if directory.exists():
                if directory.is_symlink():
                    raise ValueError("READER_AUTOMATION_POLICY_UNVERIFIED")
                for folder in directory.iterdir():
                    path = folder / "automation.toml"
                    if not path.exists():
                        continue
                    if folder.is_symlink() or path.is_symlink() or path.stat().st_size > 1_000_000:
                        raise ValueError("READER_AUTOMATION_POLICY_UNVERIFIED")
                    config = tomllib.loads(path.read_text())
                    def targets(value, parent=""):
                        if not isinstance(value, dict):
                            return
                        for key, item in value.items():
                            if key in ("prompt", "name"):
                                continue
                            if ("thread" in key or "session" in key or parent == "target" and key == "id"):
                                for candidate in item if isinstance(item, list) else [item]:
                                    if isinstance(candidate, str) and UUID.fullmatch(candidate):
                                        self.excluded.add(("codex", candidate.lower()))
                            targets(item, key)
                    targets(config)
            for path in (self.home / ".codex/sqlite/codex-dev.db", self.home / ".codex/codex-dev.db"):
                if not path.exists():
                    continue
                with closing(self._connect(path)) as db:
                    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                    if "automation_runs" in tables:
                        self.excluded.update(("codex", r[0].lower()) for r in db.execute("SELECT thread_id FROM automation_runs")
                                             if isinstance(r[0], str) and UUID.fullmatch(r[0]))
                    if "automations" in tables and "target_thread_id" in {r[1] for r in db.execute("PRAGMA table_info(automations)")}:
                        self.excluded.update(("codex", r[0].lower()) for r in db.execute("SELECT target_thread_id FROM automations")
                                             if isinstance(r[0], str) and UUID.fullmatch(r[0]))
            # The native origin discriminator is separate from transport source.
            native = self.home / ".codex"
            paths = sorted((p for p in native.iterdir() if re.fullmatch(r"state_\d+\.sqlite", p.name)), key=lambda p: int(re.search(r"\d+", p.name)[0])) if native.exists() else []
            for path in paths:
                with closing(self._connect(path)) as db:
                    columns = {r[1] for r in db.execute("PRAGMA table_info(threads)")}
                    if not {"id", "thread_source", "source"}.issubset(columns):
                        continue
                    self.has_native_origins = True
                    fields = [k for k in ("id", "thread_source", "source", "originator", "created_at", "updated_at") if k in columns]
                    for row in db.execute("SELECT " + ",".join(fields) + " FROM threads"):
                        item = dict(row);sid = item["id"]
                        if not isinstance(sid, str) or not UUID.fullmatch(sid):
                            continue
                        self.origins[sid] = item
                        if item["thread_source"] not in (None, "user") or item["source"] not in INTERACTIVE or item.get("originator") == "codex_exec":
                            self.excluded.add(("codex", sid))
        except (OSError, sqlite3.Error, ValueError, TypeError):
            raise ValueError("READER_AUTOMATION_POLICY_UNVERIFIED") from None

    def codex_origin_verified(self, session_id):
        # Older fixtures/providers without an origin registry are checked through
        # their explicit interactive header AND a real human message by WorkReader.
        return not self.has_native_origins or self.origins.get(session_id, {}).get("thread_source") == "user"

    def within_window(self, provider, session_id, since):
        if provider != "codex" or since is None:
            return True
        origin = self.origins.get(session_id)
        if not origin:
            return True  # Discovery/cursor dates remain the available evidence.
        times = [v for k in ("created_at", "updated_at") if isinstance(v := origin.get(k), (int, float))]
        return not times or max(times) >= since.timestamp()
