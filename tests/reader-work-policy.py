"""Synthetic native fixtures against the exact pinned Reader. No model calls."""
import contextlib
from datetime import datetime
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import unittest
import uuid

SOURCE = Path(sys.argv.pop(1))
sys.path.insert(0, str(SOURCE / "bin"))
import conversation_reader as native
from reader_filter import TranscriptFilterAdapter

spec = importlib.util.spec_from_file_location("exporter", "scripts/reader-export-batches.py")
exporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(exporter)
WorkReader = exporter._policy.work_reader(native)
EARLY = datetime.fromisoformat("2026-09-26T00:00:00+02:00")
LATE = datetime.fromisoformat("2026-10-19T00:00:00+02:00")


class PolicyTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="reader-policy-fixture-")
        self.home = Path(self.temp.name)
        self.data = self.home / "board/personal-reader"
        (self.home / "Regie/memory/agora").mkdir(parents=True)

    def tearDown(self):
        self.temp.cleanup()

    def transcript(self, provider, texts, *, cwd=None, session=None, archived=False, parent=None):
        session = session or str(uuid.uuid4())
        cwd = str(cwd or self.home / "projects/demo")
        if provider == "claude":
            context = {"sessionId": session, "cwd": cwd, "entrypoint": "cli", "userType": "external", "isSidechain": False}
            head = {"type": "system", **context}
            if parent:
                head["parent_session_id"] = parent
            rows = [head, *({**context, "type": "user", "uuid": str(uuid.uuid4()), "timestamp": at,
                            "message": {"role": "user", "content": text}} for at, text in texts)]
            path = self.home / ".claude/projects" / re.sub(r"[^a-zA-Z0-9]", "-", cwd) / (session + ".jsonl")
        else:
            head = {"type": "session_meta", "payload": {"id": session, "cwd": cwd, "source": "cli", "originator": "codex-tui"}}
            if parent:
                head["payload"]["parent_thread_id"] = parent
            rows = [head, *({"type": "response_item", "timestamp": at, "payload": {"type": "message", "role": "user",
                              "content": [{"type": "input_text", "text": text}]}} for at, text in texts)]
            path = self.home / ".codex" / ("archived_sessions" if archived else "sessions") / (session + ".jsonl")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows))
        return session, path

    def reader(self, since=EARLY, cls=WorkReader, **kwargs):
        return cls(home=self.home, state_path=self.data / "source.sqlite3", since=since, batch_size=20, **kwargs)

    @staticmethod
    def texts(reader):
        return [r["text"] for b in reader.pending_batches() for r in b["records"]]

    def test_header_and_first_prompt_exclude_whole_sessions_before_filter(self):
        a, _ = self.transcript("claude", [("2026-10-20T10:00:00Z", "AGORA_CANARY secret debate")])
        b, _ = self.transcript("codex", [("2026-10-20T10:00:00Z", "AGORA_CANARY other debate")])
        (self.home / "Regie/memory/agora/topic.md").write_text(f"# Public technical discussion\n> Sessions : codex {b} · claude {a}\n")
        for provider in ("claude", "codex"):
            texts = [("2026-10-20T10:00:00Z", "Tu participes à l'agora : AGORA_CANARY")]
            if provider == "codex":
                texts.insert(0, ("2026-10-20T09:59:00Z", "# AGENTS.md instructions\n<INSTRUCTIONS>context</INSTRUCTIONS>"))
            texts.append(("2026-10-20T10:01:00Z", "AGORA_CANARY later apparently human message"))
            self.transcript(provider, texts, archived=True)
        self.transcript("claude", [("2026-10-20T10:00:00Z", "Explain container layers")])
        seen = []
        class Probe(TranscriptFilterAdapter):
            def __call__(self, record):
                seen.append(record.session_id)
                return super().__call__(record)
        with self.reader(filter_record=Probe(self.home, EARLY)) as reader:
            reader.read_work_pass()
            self.assertEqual(self.texts(reader), ["Explain container layers"])
            self.assertEqual(reader.exclusion_counts()["agora"], 4)
            self.assertNotIn(a, seen)
            self.assertNotIn(b, seen)
            self.assertEqual(len(set(seen)), 1)
            self.assertNotIn("AGORA_CANARY", json.dumps(reader.work_policy()))

    def test_managed_directories_use_parentage_and_exclude_resumed_children(self):
        # The managed folders are the configured learning root (#168, scripts/board-paths.py). The default root is `Regie/learning`,
        # a folder the pinned Reader's folder allowlist refuses (projects, memory, refs, Documents), so its Claude sessions would
        # be excluded as outside the allowlist, not as managed. Configure the root under `projects/`: the managed rule is then the
        # only reason a session in a role's folder is excluded, and `tutor-extra` stays an ordinary project folder.
        learning = self.home / "projects/learning"
        config = self.home / "managed-config"
        config.mkdir()
        (config / "config.json").write_text(json.dumps({"personal": {"learningRoot": str(learning)}}))
        previous = os.environ.get("MASTER_BOARD_DATA_DIR")
        os.environ["MASTER_BOARD_DATA_DIR"] = str(config)
        self.addCleanup(lambda: os.environ.pop("MASTER_BOARD_DATA_DIR", None) if previous is None else os.environ.__setitem__("MASTER_BOARD_DATA_DIR", previous))
        for provider in ("claude", "codex"):
            for role in ("coach", "tutor"):
                self.transcript(provider, [("2026-10-20T10:00:00Z", "MANAGED_CANARY")], cwd=learning / role / "journal")
        parent, _ = self.transcript("codex", [("2026-10-20T10:00:00Z", "Tu participes à l'agora : parent")])
        self.transcript("codex", [("2026-10-20T10:01:00Z", "MANAGED_CANARY inherited work")], parent=parent)
        self.transcript("claude", [("2026-10-20T10:00:00Z", "Explain a normal test")], cwd=learning / "tutor-extra")
        with self.reader() as reader:
            reader.read_work_pass()
            self.assertEqual(self.texts(reader), ["Explain a normal test"])
            self.assertEqual(reader.exclusion_counts(), {"agora": 2, "managed_role": 4, "automation": 0, "private": 0})

    def test_backfill_preserves_delivered_identities_and_pending_batches(self):
        for provider in ("claude", "codex"):
            self.transcript(provider, [("2026-09-25T21:59:59Z", "Before cutoff"), ("2026-09-25T22:00:00Z", "Boundary work"),
                                       ("2026-09-27T10:00:00Z", "Older work"), ("2026-10-22T10:00:00Z", "Recent work")])
        with self.reader(LATE) as reader:
            reader.read_work_pass()
            first = reader.pending_batches()
            self.assertEqual(len(first), 2)
            reader.acknowledge_batch(first[0]["id"])
            pending_id = first[1]["id"]
        with self.reader(EARLY) as reader:
            result, rescan = reader.read_work_pass()
            self.assertTrue(rescan)
            self.assertEqual(result.queued_records, 4)
            self.assertCountEqual(self.texts(reader), ["Boundary work"] * 2 + ["Older work"] * 2 + ["Recent work"])
            self.assertIn(pending_id, [b["id"] for b in reader.pending_batches()])
            for b in reader.pending_batches():
                reader.acknowledge_batch(b["id"])
        with self.reader(EARLY) as reader:
            result, rescan = reader.read_work_pass()
            self.assertFalse(rescan)
            self.assertEqual(result.queued_records, 0)
            self.assertEqual(self.texts(reader), [])
            reader.read_pass(full_reread=True)
            self.assertEqual(self.texts(reader), [])

    def test_policy_retracts_legacy_queue_and_survives_missing_agora_header(self):
        sid, _ = self.transcript("claude", [("2026-10-20T10:00:00Z", "Legacy debate")])
        with self.reader(cls=native.Reader) as reader:
            reader.read_pass()
            self.assertEqual(len(self.texts(reader)), 1)
        header = self.home / "Regie/memory/agora/legacy.md"
        header.write_text(f"# Debate\n> Sessions : codex — · claude {sid}\n")
        with self.reader() as reader:
            reader.read_work_pass()
            self.assertEqual(self.texts(reader), [])
        header.unlink()
        with self.reader() as reader:
            reader.read_work_pass()
            self.assertEqual(self.texts(reader), [])
            self.assertEqual(reader.exclusion_counts()["agora"], 1)

    def test_census_never_modifies_live_state_or_calls_a_model(self):
        self.transcript("claude", [("2026-09-27T10:00:00Z", "Explain the manifest"), ("2026-10-22T10:00:00Z", "Explain image layers")])
        with self.reader(LATE) as reader:
            reader.read_work_pass()
        before = (self.data / "source.sqlite3").read_bytes()
        output = io.StringIO()
        argv = sys.argv
        try:
            sys.argv = ["export", "--source", str(SOURCE), "--data", str(self.data), "--home", str(self.home),
                        "--since", EARLY.isoformat(), "--census"]
            with contextlib.redirect_stdout(output):
                self.assertEqual(exporter.main(), 0)
        finally:
            sys.argv = argv
        report = json.loads(output.getvalue())
        self.assertEqual(report["userMessages"], 2)
        self.assertEqual(report["admittedSessions"], 1)
        self.assertEqual(report["modelCalls"], 0)
        self.assertFalse(report["liveStateChanged"])
        self.assertEqual(before, (self.data / "source.sqlite3").read_bytes())
        self.assertFalse((self.data / "exports").exists())
        self.assertNotIn("Explain", output.getvalue())

    def test_policy_unavailable_fails_closed(self):
        (self.home / "Regie/memory/agora/unsafe.md").symlink_to(self.home / "absent")
        with self.reader() as reader:
            with self.assertRaisesRegex(ValueError, "READER_WORK_POLICY_UNVERIFIED"):
                reader.read_work_pass()

    def test_export_backfill_and_retry_keep_immutable_batch_ids(self):
        self.transcript("claude", [("2026-09-27T10:00:00Z", "Older work"), ("2026-10-22T10:00:00Z", "Recent work")])
        def export(since):
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                exporter.run_export(WorkReader, native, self.data, since, self.home)
            return json.loads(output.getvalue())
        self.assertEqual(export(LATE)["exportedMessages"], 1)
        original = {p.name: p.read_bytes() for p in (self.data / "exports/v2").glob("*.json")}
        self.assertEqual(export(EARLY)["exportedMessages"], 1)
        self.assertEqual(export(EARLY)["exportedMessages"], 0)
        files = list((self.data / "exports/v2").glob("*.json"))
        self.assertEqual(len(files), 2)
        for p in files:
            if p.name in original:
                self.assertEqual(p.read_bytes(), original[p.name])
        messages = [m for p in files for m in json.loads(p.read_text())["batch"]["messages"]]
        self.assertEqual(len({m["messageId"] for m in messages}), 2)

    def test_census_counts_export_before_acknowledgement_once(self):
        self.transcript("claude", [("2026-10-22T10:00:00Z", "Recover one native message")])
        class Interrupted(WorkReader):
            def acknowledge_batch(self, batch_id):
                raise RuntimeError("synthetic interruption after export")
        with self.assertRaisesRegex(RuntimeError, "synthetic interruption"):
            exporter.run_export(Interrupted, native, self.data, EARLY, self.home)
        output = io.StringIO()
        with tempfile.TemporaryDirectory() as directory:
            snapshot = Path(directory)
            with contextlib.closing(sqlite3.connect(self.data / "source.sqlite3")) as source:
                with contextlib.closing(sqlite3.connect(snapshot / "source.sqlite3")) as target:
                    source.backup(target)
            with contextlib.redirect_stdout(output):
                exporter.run_export(WorkReader, native, snapshot, EARLY, self.home, census_from=self.data)
        report = json.loads(output.getvalue())
        self.assertEqual(report["batches"], 1)
        self.assertEqual(report["userMessages"], 1)

    def test_long_message_is_exported_in_parts_and_only_a_too_long_one_stays_deferred(self):
        self.transcript("claude", [("2026-10-22T10:00:00Z", "layers " * 4000)])
        self.transcript("codex", [("2026-10-22T10:00:00Z", "Explain the cache"), ("2026-10-22T10:01:00Z", "cache " * 50000)])
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            exporter.run_export(WorkReader, native, self.data, EARLY, self.home)
        report = json.loads(output.getvalue())
        # A 28,000-character message is read in two parts; a 300,000-character one is over the bound.
        self.assertEqual(report["status"], "complete")
        self.assertEqual(report["exportedBatches"], 2)
        self.assertEqual(report["unsupportedBatches"], 0)
        self.assertEqual(report["deferredCauses"], [{"code": "READER_MESSAGE_TOO_LONG", "count": 1}])
        batches = [json.loads(p.read_text())["batch"] for p in sorted((self.data / "exports/v2").glob("*.json"))]
        texts = sorted(["".join(m["text"] for m in b["messages"]) for b in batches])
        self.assertEqual(texts, ["Explain the cache", ("layers " * 4000).strip()])
        parts = [m["part"] for b in batches for m in b["messages"] if "part" in m]
        self.assertEqual(parts, [{"index": 1, "count": 2}, {"index": 2, "count": 2}])
        with self.reader() as reader:
            self.assertEqual(len(reader.pending_batches()), 1)
            self.assertEqual(sorted(len(t) for t in self.texts(reader)), [17, 300000])

    def test_incomplete_append_keeps_only_the_verified_prefix_exportable(self):
        _, path = self.transcript("claude", [("2026-10-22T10:00:00Z", "A complete message")])
        with path.open("ab") as stream:
            stream.write(b'{"type":"user","message":')
        with self.reader() as reader:
            reader.read_work_pass()
            self.assertEqual(reader.file_states()[0]["status"], "behind")
            self.assertEqual(reader.work_policy()["sessions"][0]["state"], "allowed")
            self.assertEqual(self.texts(reader), ["A complete message"])
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            exporter.run_export(WorkReader, native, self.data, EARLY, self.home)
        self.assertEqual(json.loads(output.getvalue())["exportedMessages"], 1)

    def test_missing_native_proof_defers_one_batch_and_exports_the_others(self):
        bad, path = self.transcript("claude", [("2026-10-22T10:00:00Z", "Filtered message without its old native proof")])
        self.transcript("codex", [("2026-10-22T10:00:00Z", "Unrelated valid work")])
        missing = path.with_name(str(uuid.uuid4()) + ".jsonl")
        class OrphanedProof(WorkReader):
            def read_work_pass(self):
                result = super().read_work_pass()
                # Matches an inherited record whose physical origin has no file
                # cursor, while its selected conversation remains verified.
                self.db.execute("UPDATE batch_records SET source_path=? WHERE batch_id IN (SELECT id FROM batches WHERE session_id=?)",
                                (str(missing), bad))
                return result
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            exporter.run_export(OrphanedProof, native, self.data, EARLY, self.home)
        report = json.loads(output.getvalue())
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["exportedBatches"], 1)
        self.assertEqual(report["deferredCauses"], [{"code": "READER_NATIVE_PROOF_MISSING", "count": 1}])
        self.assertNotIn("Filtered message", output.getvalue())
        self.assertNotIn(str(missing), output.getvalue())
        with self.reader() as reader:
            self.assertEqual(len(reader.pending_batches()), 1)
            self.assertEqual(reader.pending_batches()[0]["session_id"], bad)

    def test_corrupt_native_line_has_a_safe_deferral_code(self):
        _, path = self.transcript("claude", [("2026-10-22T10:00:00Z", "A filtered source")])
        with self.reader() as reader:
            reader.read_work_pass()
            batch = reader.pending_batches()[0]
            records = reader.db.execute("SELECT timestamp,role,author,text,source_path,line_number FROM batch_records WHERE batch_id=? ORDER BY position", (batch["id"],)).fetchall()
            lines = path.read_bytes().splitlines(keepends=True)
            lines[-1] = b'PRIVATE_CORRUPT_NATIVE_LINE\n'
            path.write_bytes(b''.join(lines))
            with self.assertRaisesRegex(ValueError, '^READER_NATIVE_SOURCE_INVALID$') as caught:
                exporter._identity.enrich_records(reader, batch, records, native._envelope)
            self.assertEqual(exporter.native_deferral(caught.exception, native), 'READER_NATIVE_SOURCE_INVALID')

    def test_private_desktop_automation_is_rejected_before_any_message_filter(self):
        bad,path=self.transcript('codex',[("2026-10-22T10:00:00Z",'PRIVATE_AUTOMATION_CANARY')])
        good,good_path=self.transcript('codex',[("2026-10-22T10:00:00Z",'Explain container caching')])
        with contextlib.closing(sqlite3.connect(self.home/'.codex/state_5.sqlite')) as db:
            db.execute('CREATE TABLE threads(id TEXT PRIMARY KEY,rollout_path TEXT,thread_source TEXT,source TEXT,originator TEXT,has_user_event INTEGER)')
            for sid,file,origin in [(bad,path,'automation'),(good,good_path,'user')]:
                db.execute('INSERT INTO threads VALUES(?,?,?,?,?,0)',(sid,str(file),origin,'vscode','Codex Desktop'))
            db.commit()
        seen=[]
        class Probe(TranscriptFilterAdapter):
            def __call__(self,record):seen.append(record.session_id);return super().__call__(record)
        with self.reader(filter_record=Probe(self.home,EARLY)) as reader:
            reader.read_work_pass()
            self.assertNotIn(bad,seen);self.assertEqual(self.texts(reader),['Explain container caching'])
            self.assertEqual(reader.exclusion_counts()['automation'],1)

    def test_toml_targets_job_registry_and_embedded_automation_wrappers_exclude_whole_sessions(self):
        target,_=self.transcript('codex',[("2026-10-22T10:00:00Z",'PRIVATE_TARGET_CANARY')])
        run,_=self.transcript('codex',[("2026-10-22T10:00:00Z",'PRIVATE_RUN_CANARY')])
        self.transcript('codex',[("2026-10-22T09:00:00Z",'Earlier interactive work'),("2026-10-22T10:00:00Z",'Automation: synthetic private job\nAutomation ID: synthetic-job\nAutomation memory: synthetic\nPRIVATE_WRAPPER_CANARY')])
        directory=self.home/'.codex/automations/synthetic';directory.mkdir(parents=True);(directory/'automation.toml').write_text('target_thread_id = "'+target+'"\nprompt = "PRIVATE_CONFIG_CANARY"\n')
        database=self.home/'.codex/sqlite/codex-dev.db';database.parent.mkdir()
        with contextlib.closing(sqlite3.connect(database)) as db:
            db.execute('CREATE TABLE automation_runs(thread_id TEXT)');db.execute('INSERT INTO automation_runs VALUES(?)',(run,));db.commit()
        with self.reader() as reader:
            reader.read_work_pass();self.assertEqual(self.texts(reader),[]);self.assertEqual(reader.exclusion_counts()['automation'],3)
            self.assertNotIn('PRIVATE_',json.dumps(reader.work_policy()))

    def test_a_headless_claude_turn_excludes_the_whole_session_but_tool_notifications_do_not(self):
        bad,path=self.transcript('claude',[("2026-10-22T09:00:00Z",'Earlier human work'),("2026-10-22T10:00:00Z",'PRIVATE_HEADLESS_CANARY')])
        lines=[json.loads(line) for line in path.read_text().splitlines()];lines[-1]['entrypoint']='sdk-cli';path.write_text(''.join(json.dumps(line)+'\n' for line in lines))
        good,_=self.transcript('claude',[("2026-10-22T09:00:00Z",'Explain the normal path'),("2026-10-22T10:00:00Z",'<task-notification>Shell task finished.</task-notification>')])
        with self.reader() as reader:
            reader.read_work_pass();self.assertEqual(reader.exclusion_counts()['automation'],1)
            self.assertNotIn(bad,{b['session_id'] for b in reader.pending_batches()});self.assertIn(good,{b['session_id'] for b in reader.pending_batches()})

    def test_user_reported_private_session_is_excluded_even_when_interactive(self):
        sid,_=self.transcript('codex',[("2026-10-22T09:00:00Z",'PRIVATE_INTERACTIVE_CANARY')])
        (self.home/'Regie/memory/reader-session-exclusions.json').write_text(json.dumps({'schema':'master-board.reader-exclusions/1','sessions':[{'provider':'codex','sessionId':sid,'reason':'private'}]}))
        with self.reader() as reader:
            reader.read_work_pass();self.assertEqual(self.texts(reader),[]);self.assertEqual(reader.exclusion_counts()['private'],1)

    def test_compressed_agora_first_prompt_is_excluded(self):
        _, path = self.transcript("codex", [("2026-10-20T10:00:00Z", "Tu participes à l'agora : compressed")])
        data = path.read_bytes()
        path.with_suffix(".jsonl.zst").write_bytes(b"\x28\xb5\x2f\xfd\xa0" + len(data).to_bytes(4, "little")
                                                    + ((len(data) << 3) | 1).to_bytes(3, "little") + data)
        path.unlink()
        with self.reader() as reader:
            reader.read_work_pass()
            self.assertEqual(self.texts(reader), [])
            self.assertEqual(reader.exclusion_counts()["agora"], 1)


if __name__ == "__main__":
    unittest.main()
