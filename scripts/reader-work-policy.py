"""Board work-only policy layered over the pinned, local transcript reader.

Persist only session identities and exclusion reasons here. The pinned reader
still owns privacy filtering, occurrence identities, cursors and acknowledgements.
"""
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
import importlib.util as _paths_import
_paths_spec = _paths_import.spec_from_file_location("board_paths", Path(__file__).with_name("board-paths.py"))
_paths_module = _paths_import.module_from_spec(_paths_spec)
_paths_spec.loader.exec_module(_paths_module)
personal_roots = _paths_module.personal_roots

import re
import importlib.util

_spec = importlib.util.spec_from_file_location("reader_automation_policy", Path(__file__).with_name("reader-automation-policy.py"))
_automation = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_automation)

REVISION = "work-sessions/2"
UUID = r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
HEADER = re.compile(r"^>\s*Sessions\s*:.*$", re.MULTILINE)
MEMBER = re.compile(r"\b(codex|claude)\s+(" + UUID + r")\b", re.IGNORECASE)
REASONS = ("agora", "managed_role", "automation", "private")


def text_content(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(b["text"] for b in content if isinstance(b, dict)
                         and b.get("type") in ("text", "input_text", "output_text")
                         and isinstance(b.get("text"), str))
    return ""


def work_reader(module):
    import transcript_filter as tf
    class WorkReader(module.Reader):
        def __init__(self, **kwargs):
            super().__init__(**kwargs)
            self.db.execute("CREATE TABLE IF NOT EXISTS board_reader_window(id INTEGER PRIMARY KEY CHECK(id=1), since TEXT NOT NULL)")
            if "policy_revision" not in {r[1] for r in self.db.execute("PRAGMA table_info(board_reader_window)")}:
                self.db.execute("ALTER TABLE board_reader_window ADD COLUMN policy_revision TEXT")
            self.work_exclusions = {}
            self.automation = _automation.AutomationPolicy(self.home)
            self._origin_cache = {}

        def _remember_work_exclusion(self, agent, session_id, reason):
            key = agent, session_id
            # An Agora identity keeps its more specific reason across resumes.
            priority={'automation':0,'managed_role':1,'agora':2,'private':3}
            old=self.work_exclusions.get(key)
            if old in priority and priority[old]>priority[reason]:reason=old
            self.work_exclusions[key] = reason
            self.db.execute("INSERT INTO automatic_sessions VALUES(?,?,?,?) ON CONFLICT(agent,session_id) DO UPDATE SET origin=excluded.origin",
                            (agent, session_id, reason, self._now()))

        def refresh_work_policy(self):
            self.work_exclusions = {key: reason for key, reason in self._automatic().items() if reason in REASONS}
            directory = personal_roots(self.home)[1] / "agora"
            try:
                if not self._safe_path(directory):
                    raise ValueError("READER_WORK_POLICY_UNVERIFIED")
                paths = sorted(directory.iterdir())
            except FileNotFoundError:
                paths = []
            except OSError:
                raise ValueError("READER_WORK_POLICY_UNVERIFIED") from None
            with self._transaction():
                for path in paths:
                    if path.suffix != ".md":
                        continue
                    try:
                        # Header only. Never retain titles or conversation content.
                        with self._open_native(path) as stream:
                            head = b"".join(stream.readline(16384) for _ in range(8)).decode("utf-8")
                    except (OSError, UnicodeError, module.ReadError):
                        raise ValueError("READER_WORK_POLICY_UNVERIFIED") from None
                    for header in HEADER.findall(head):
                        for agent, session_id in MEMBER.findall(header):
                            self._remember_work_exclusion(agent.lower(), session_id.lower(), "agora")
                self.automation.refresh()
                for agent, session_id in self.automation.excluded:
                    self._remember_work_exclusion(agent, session_id, "private" if (agent,session_id) in self.automation.private_sessions else "automation")
                self._purge_automatic(self._automatic())

        def _managed_folder(self, cwd):
            if not cwd:
                return False
            path = Path(cwd).resolve()
            return any(path.is_relative_to((personal_roots(self.home)[0] / role).resolve())
                       for role in ("coach", "tutor"))

        def _inspect(self, path, agent, folder_allowed=True):
            source = super()._inspect(path, agent, folder_allowed)
            reason = self.work_exclusions.get((agent, source.session_id))
            if not reason and self._managed_folder(source.cwd):
                reason = "managed_role"
            if not reason and ((agent, source.session_id) in self.automation.excluded
                               or (source.reason or "").startswith("agent_started:") or source.reason == "sidechain"):
                reason = "automation"
            unverified = agent == "codex" and not self.automation.codex_origin_verified(source.session_id)
            if not reason and source.status is None:
                try:
                    origin = self._interactive_origin(source)
                    if origin in REASONS:
                        reason = origin
                    elif origin != "human":
                        source.status, source.reason = "unclassified", origin
                    elif unverified:
                        source.status, source.reason = "unclassified", "interactive_origin_unverified"
                except (OSError, module.ReadError) as error:
                    self._set_error(source, error)
            if reason:
                self._remember_work_exclusion(agent, source.session_id, reason)
                source.status, source.reason = "excluded", "automatic:" + reason
            return source

        def _interactive_origin(self, source):
            info = source.path.stat()
            key = (source.agent, source.session_id, str(source.path), info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
            if key in self._origin_cache:
                return self._origin_cache[key]
            human, first = False, True
            with self._open(source.path) as stream:
                while line := stream.readline():
                    if not line.endswith(b"\n"):
                        break  # An unfinished append is not an admitted message.
                    if len(line) > 2_000_000:
                        raise module.ReadError("work_origin_unverified")
                    raw = module._json_line(line)
                    if source.agent == "claude" and raw.get("type") in ("user", "assistant"):
                        if raw.get("entrypoint") in ("sdk-cli", "sdk-ts") or raw.get("isSidechain"):
                            self._origin_cache[key] = "automation"
                            return "automation"
                    _, role, content, _ = module._envelope(raw)
                    if role != "user":
                        continue
                    text = text_content(content).lstrip("\ufeff \t\r\n")
                    if not text or text.startswith(("# AGENTS.md instructions", "<environment_context>", "<user_instructions>")):
                        continue
                    if first and text.startswith(("Tu participes à l'agora", "Tu participes à l’agora")):
                        self._origin_cache[key] = "agora"
                        return "agora"
                    first = False
                    if _automation.generated_prompt(text, initial=not human):
                        self._origin_cache[key] = "automation"
                        return "automation"
                    author = (tf.claude_user_author(raw, text) if source.agent == "claude" else
                              tf.codex_user_author(tf.SessionContext(source.session_id, source.cwd, source.originator, source.session_source), text))
                    human |= author == "owner"
            result = "human" if human else "interactive_human_missing"
            self._origin_cache[key] = result
            return result

        def _sources(self):
            self.refresh_work_policy()
            return super()._sources()

        def read_work_pass(self):
            previous = self.db.execute("SELECT since,policy_revision FROM board_reader_window WHERE id=1").fetchone()
            # Legacy state has no saved cutoff. Revisit it once, preserving all
            # delivered occurrence tombstones and the batch sequence.
            full = previous is None or previous[1] != REVISION or self.since < datetime.fromisoformat(previous[0])
            result = self.read_pass(full_reread=full)
            if self._agora_policy_complete:
                # Failed sources retain their own error state and are retried by
                # the pinned reader; the window records the requested scan only.
                self.db.execute("INSERT INTO board_reader_window VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET since=excluded.since,policy_revision=excluded.policy_revision",
                                (self.since.isoformat(), REVISION))
            return result, full

        def work_policy(self):
            self.refresh_work_policy()
            automatic = self._automatic()
            sessions = {}
            for row in self.file_states():
                key = row["agent"], row["session_id"]
                if not re.fullmatch(UUID, key[1]):
                    continue
                reason = automatic.get(key)
                # A live transcript may end with an unfinished appended line.
                # Its verified complete prefix remains eligible. A partial
                # header or an unverified source never does.
                verified = row["status"] == "up to date" or (
                    row["status"] == "behind" and row.get("reason") is None and row.get("byte_offset", 0) > 0)
                state = "excluded" if reason in REASONS or row["status"] == "excluded" else (
                    "allowed" if verified else "unverified")
                entry = {"provider": key[0], "sessionId": key[1], "state": state,
                         "reason": reason if reason in REASONS else None}
                old = sessions.get(key)
                rank = {"allowed": 0, "unverified": 1, "excluded": 2}
                if old is None or rank[state] > rank[old["state"]]:
                    sessions[key] = entry
            for key, reason in automatic.items():
                if reason in REASONS:
                    sessions[key] = {"provider": key[0], "sessionId": key[1], "state": "excluded", "reason": reason}
            return {"schema": "master-board.reader-work-policy/1", "revision": REVISION,
                    "generatedAt": datetime.now(timezone.utc).isoformat(),
                    "sessions": [sessions[key] for key in sorted(sessions)]}

        def exclusion_counts(self):
            # Count discovered sessions, not header references or messages.
            automatic = self._automatic()
            seen = {(r["agent"], r["session_id"]) for r in self.file_states()}
            counts = Counter(automatic.get(key) for key in seen if self.automation.within_window(*key, self.since))
            return {reason: counts[reason] for reason in REASONS}

    return WorkReader
