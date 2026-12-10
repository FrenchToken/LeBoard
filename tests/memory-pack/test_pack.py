"""Synthetic contract tests. Every write and fake CLI stays under temporary HOME."""
from contextlib import contextmanager
from dataclasses import asdict
from datetime import date
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

PACK = Path(__file__).resolve().parents[2] / "templates/memory"
FIXTURES = Path(__file__).with_name("fixtures")
sys.path.insert(0, str(PACK / "bin"))
import memory
import memory_store
from conversation_reader import batches
from memory_store import commit, gate_index, index_text, make_note, note_text, notes, parse_note, recover
from model_runner import extract
from pack_config import PackError, atomic_write, load_config, local_path, locked, policy
from reader_contract import Admitted, Excluded
from transcript_filter import clean_text, filter_record, redact_secrets


class PackTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="memory-pack-test-")
        self.home = Path(self.temporary.name).resolve()
        self.env = patch.dict(os.environ, {"HOME": str(self.home), "PYTHONDONTWRITEBYTECODE": "1",
                                          "CODEX_HOME": str(self.home / ".codex"),
                                          "CLAUDE_CONFIG_DIR": str(self.home / ".claude")})
        self.env.start()
        self.pack = self.home / "pack"
        shutil.copytree(PACK, self.pack, ignore=shutil.ignore_patterns("__pycache__"))
        self.config_path = self.pack / "config.json"
        self.config = load_config(self.config_path)
        memory.initialize(self.config)
        self.root = self.config["root_path"]
        self.project = self.home / "projects/demo"
        self.project.mkdir(parents=True)
        self.config["privacy"]["allowed_project_roots"] = [str(self.project)]
        self.exclusions = policy(self.config)

    def tearDown(self):
        self.env.stop()
        self.temporary.cleanup()

    def save_config(self):
        raw = {k: v for k, v in self.config.items() if k not in ("root_path", "config_path")}
        self.config_path.write_text(json.dumps(raw))

    def cli(self, *args, body="", **extra):
        self.save_config()
        return subprocess.run([sys.executable, str(self.pack / "bin/memory.py"), *args], input=body,
                              capture_output=True, text=True, env={**os.environ, **extra}, timeout=10)

    def row(self, text="Use three small rows.", role="user", **extra):
        return dict(type=role, sessionId="synthetic-session", cwd=str(self.project), entrypoint="cli",
                    timestamp="2026-01-10T10:00:00Z", message={"role": role, "content": text}, **extra)

    def transcript(self, rows, provider="claude"):
        folder = self.home / "native" / provider
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / "session.jsonl"
        path.write_text("".join(json.dumps(row) + "\n" for row in rows))
        self.config["transcripts"] = [{"provider": provider, "path": str(folder)}]
        return path

    @staticmethod
    def extractor(config, records, stage):
        return [dict(kind="preference", body=record["text"].split("\n\nEvidence:")[0], evidence="Synthetic direct request.",
                     source_ref=record["source_ref"], date=record["date"]) for record in records]

    def capture(self, body="Use three small rows.", kind="preference"):
        return memory.capture(self.config, kind, body, "Synthetic direct request.", "2026-01-10")

    def fake_claude(self, mode="ok"):
        folder = self.home / "tools"
        folder.mkdir(exist_ok=True)
        script = folder / "claude"
        script.write_text("#!" + sys.executable + "\n" + '''
import json,os,sys,time
payload=json.load(sys.stdin)
open(os.path.join(os.environ['HOME'],'model-call.json'),'w').write(json.dumps({'args':sys.argv[1:],'payload':payload,'env_keys':list(os.environ)}))
mode=os.environ.get('MEMORY_FAKE_MODE','ok')
if mode=='failed':print('private-canary',file=sys.stderr);sys.exit(9)
if mode=='timeout':time.sleep(3)
if mode=='invalid':print('{"result":"invalid private-canary"}');sys.exit(0)
obs=[{'kind':'preference','body':r['text'].split('\\n\\nEvidence:')[0],'evidence':'Synthetic direct request.','source_ref':r['source_ref'],'date':r['date']} for r in payload['records']]
print(json.dumps({'structured_output':{'observations':obs}}))
''')
        script.chmod(0o700)
        return patch.dict(os.environ, {"PATH": str(folder) + os.pathsep + os.environ["PATH"], "MEMORY_FAKE_MODE": mode})

    def test_empty_memory_is_complete_without_model(self):
        with patch("memory.extract", side_effect=AssertionError("no model")):
            result = memory.consolidate(self.config, extractor=lambda *a: self.fail("no model"))
        self.assertEqual(result, dict(status="complete", batches=0, notes=0))
        self.assertIn("No indexed notes", (self.root / "MEMORY.md").read_text())

    def test_initializer_never_seeds_user_memory(self):
        self.assertEqual(self.cli("init").returncode, 0)
        self.assertEqual(notes(self.config), {})
        self.assertEqual([path.name for path in (self.root / "inbox").glob("*.md")], ["README.md"])
        self.assertNotIn("synthetic", (self.root / "MEMORY.md").read_text())
        self.assertNotEqual(self.cli("init", "--sample").returncode, 0)
        self.assertEqual(notes(self.config), {})

    def test_sample_consolidates_and_deduplicates(self):
        note = parse_note((FIXTURES / "sample-note.md").read_text())
        (self.root / "inbox" / (note["id"] + ".md")).write_text(note_text(note))
        result = memory.consolidate(self.config, extractor=self.extractor)
        self.assertEqual(result["notes"], 1)
        self.assertEqual(len(notes(self.config)), 1)
        self.assertEqual(memory.consolidate(self.config, extractor=self.extractor)["notes"], 0)
        self.assertEqual(len(list((self.root / "inbox/done").glob("*.md"))), 1)

    def test_manual_cli_with_native_login_stub_and_language(self):
        self.config["language"], self.config["user_name"] = "fr", "Example user"
        self.capture()
        with self.fake_claude():
            result = self.cli("run", ANTHROPIC_API_KEY="never-forward")
        self.assertEqual(result.returncode, 0, result.stderr)
        call = json.loads((self.home / "model-call.json").read_text())
        self.assertEqual(call["payload"]["language"], "fr")
        self.assertEqual(call["payload"]["user_name"], "Example user")
        self.assertNotIn("ANTHROPIC_API_KEY", call["env_keys"])
        self.assertIn("--no-session-persistence", call["args"])
        self.assertEqual(call["args"][call["args"].index("--tools") + 1], "")
        self.assertIn("--strict-mcp-config", call["args"])

    def test_scheduled_job_is_disabled_without_model(self):
        result = memory.consolidate(self.config, scheduled=True, extractor=lambda *a: self.fail("no model"))
        self.assertEqual(result["status"], "disabled")

    def test_capture_uses_configured_external_root(self):
        self.config["root"] = "../selected-memory"
        self.save_config()
        self.config = load_config(self.config_path)
        memory.initialize(self.config)
        receipt = self.capture()
        self.assertTrue((self.home / "selected-memory" / receipt["file"]).is_file())

    def test_every_note_kind_round_trips(self):
        for kind in memory_store.KINDS:
            with self.subTest(kind=kind):
                self.assertEqual(parse_note(note_text(make_note(kind, "A useful observation.", "Direct attempt.", "explicit", "capture", "2026-01-10", self.exclusions)))["kind"], kind)

    def test_capture_never_overwrites_or_reuses_archive_name(self):
        one, two = self.capture(), self.capture()
        self.assertNotEqual(one["file"], two["file"])
        memory.consolidate(self.config, extractor=self.extractor)
        three = self.capture()
        self.assertNotIn(three["file"], (one["file"], two["file"]))
        self.assertEqual(len(notes(self.config)), 1)

    def test_competing_capture_cannot_overwrite_an_external_writer(self):
        write = memory.atomic_write
        def competitor(path, data, **kwargs):
            path.write_text("External capture.")
            return write(path, data, **kwargs)
        with patch("memory.atomic_write", side_effect=competitor), self.assertRaises(FileExistsError):
            self.capture()
        self.assertEqual(next((self.root / "inbox").glob("2026-*.md")).read_text(), "External capture.")

    def test_invalid_kind_date_and_private_capture_write_nothing(self):
        for kind, day, body in (("unknown", "2026-01-10", "Some text."), ("fact", "../../outside", "Some text."),
                                ("fact", "2026-13-40", "Some text."), ("fact", "2026-01-10", "My doctor changed my prescription.")):
            with self.subTest(kind=kind, day=day, body=body), self.assertRaises((PackError, ValueError)):
                memory.capture(self.config, kind, body, "Observed.", day)
        self.assertEqual(list((self.root / "inbox").glob("2026-*.md")), [])

    def test_secrets_redacted_before_note_storage(self):
        receipt = self.capture("Use this endpoint. API_KEY=synthetic-secret\npassword: 'synthetic phrase'")
        self.assertNotIn("synthetic-secret", (self.root / receipt["file"]).read_text())
        self.assertNotIn("synthetic phrase", (self.root / receipt["file"]).read_text())

    def test_privacy_keeps_technical_terms(self):
        text = "The parent process streams a series of test results."
        self.assertEqual(clean_text(text, self.exclusions), text)

    def test_private_paragraph_and_custom_exclusion_removed(self):
        self.exclusions["text_patterns"] = ["hidden-category"]
        self.assertEqual(clean_text("A technical result.\n\nMy family arrived.\n\nhidden-category canary", self.exclusions), "A technical result.")

    def test_private_policy_defaults_are_empty_and_required(self):
        self.assertEqual(self.exclusions, dict(session_ids=[], path_globs=[], text_patterns=[]))
        (self.root / "exclusions.json").unlink()
        with self.assertRaises(FileNotFoundError):
            memory.consolidate(self.config, extractor=lambda *a: self.fail("no model"))

    def test_malformed_policy_fails_before_model(self):
        for value in ({"session_ids": "wrong"}, ["session_ids", "path_globs", "text_patterns"]):
            (self.root / "exclusions.json").write_text(json.dumps(value))
            with self.subTest(value=value), self.assertRaises(PackError):
                memory.consolidate(self.config, extractor=lambda *a: self.fail("no model"))

    def test_invalid_regex_fails_before_model(self):
        self.exclusions["text_patterns"] = ["["]
        (self.root / "exclusions.json").write_text(json.dumps(self.exclusions))
        result = self.cli("run")
        self.assertEqual(result.returncode, 1)
        self.assertNotIn("Traceback", result.stderr)

    def test_privacy_cannot_be_disabled(self):
        self.config["privacy"]["enabled"] = False
        self.assertEqual(self.cli("status").returncode, 1)

    def test_large_model_cannot_be_scheduled(self):
        self.config["models"]["reader"]["model"] = "large-unattended-model"
        self.assertEqual(self.cli("status").returncode, 1)

    def test_claude_visible_text_only_and_qualified_author(self):
        row = self.row([{"type": "thinking", "thinking": "canary"}, {"type": "tool_result", "content": "canary"}, {"type": "text", "text": "A direct request."}])
        result = filter_record(row, "claude", {"session_id": "synthetic-session", "cwd": str(self.project)}, self.config, self.exclusions, "record:1")
        self.assertIsInstance(result, Admitted)
        self.assertEqual(result.author, "human")
        self.assertEqual(result.text, "A direct request.")

    def test_injected_and_automatic_user_turns_are_excluded(self):
        context = {"session_id": "synthetic-session", "cwd": str(self.project)}
        for row in (self.row("<system-reminder>canary</system-reminder>"), self.row(isMeta=True),
                    self.row(isSidechain=True), self.row("# AGENTS.md instructions")):
            with self.subTest(row=row):
                self.assertIsInstance(filter_record(row, "claude", context, self.config, self.exclusions, "record:1"), Excluded)

    def test_unknown_client_remains_unknown(self):
        row = self.row()
        del row["entrypoint"]
        result = filter_record(row, "claude", {"session_id": "synthetic-session", "cwd": str(self.project)}, self.config, self.exclusions, "record:1")
        self.assertEqual(result.author, "unknown")

    def test_assistant_cannot_provide_human_learning_evidence(self):
        record = {"text": "An explanation.", "author": "assistant", "date": "2026-01-10", "source_ref": "record:1"}
        candidate = {"kind": "learning:implemented-alone", "body": "A claim.", "evidence": "An explanation.", "date": record["date"], "source_ref": record["source_ref"]}
        with self.assertRaises(PackError):
            memory.accept(self.config, [record], [candidate], {}, ("key", "value"), self.exclusions)
        self.assertEqual(notes(self.config), {})

    def test_fabricated_provenance_and_date_are_refused(self):
        record = {"text": "A request.", "author": "human", "date": "2026-01-10", "source_ref": "record:1"}
        for ref, day in (("fabricated", "2026-01-10"), ("record:1", "2026-01-11")):
            candidate = {"kind": "fact", "body": "A claim.", "evidence": "Direct.", "date": day, "source_ref": ref}
            with self.assertRaises(PackError):
                memory.accept(self.config, [record], [candidate], {}, ("key", "value"), self.exclusions)

    def test_reader_incremental_append_and_no_raw_copy(self):
        path = self.transcript([self.row()])
        original = path.read_bytes()
        result = memory.consolidate(self.config, extractor=self.extractor)
        self.assertEqual(result["notes"], 1)
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(memory.consolidate(self.config, extractor=self.extractor)["batches"], 0)
        with path.open("a") as stream:
            stream.write(json.dumps(self.row("Use short functions.")) + "\n")
        self.assertEqual(memory.consolidate(self.config, extractor=self.extractor)["notes"], 1)
        self.assertNotIn("Use short functions", (self.root / ".state/cursors.json").read_text())
        self.assertFalse((self.root / "sources").exists())

    def test_partial_last_line_waits_without_cursor_loss(self):
        path = self.transcript([self.row()])
        tail = json.dumps(self.row("A second direct request."))
        with path.open("a") as stream:
            stream.write(tail[:20])
        memory.consolidate(self.config, extractor=self.extractor)
        with path.open("a") as stream:
            stream.write(tail[20:] + "\n")
        self.assertEqual(memory.consolidate(self.config, extractor=self.extractor)["notes"], 1)

    def test_rewritten_prefix_restarts_and_deduplicates(self):
        path = self.transcript([self.row()])
        memory.consolidate(self.config, extractor=self.extractor)
        path.write_text(json.dumps(self.row("A changed request.")) + "\n")
        self.assertEqual(memory.consolidate(self.config, extractor=self.extractor)["notes"], 1)

    def test_private_cwd_later_in_session_excludes_entire_session(self):
        row = self.row("canary")
        row["cwd"] = str(self.project / "private")
        self.transcript([self.row("earlier canary"), row])
        self.assertEqual(list(batches(self.config, self.exclusions, {})), [])

    def test_reader_defaults_to_no_project_access(self):
        self.config["privacy"]["allowed_project_roots"] = []
        self.transcript([self.row("canary")])
        self.assertEqual(list(batches(self.config, self.exclusions, {})), [])

    def test_exclusion_change_applies_before_retry(self):
        self.transcript([self.row("canary")])
        with self.assertRaises(PackError):
            memory.consolidate(self.config, extractor=lambda *a: (_ for _ in ()).throw(PackError("model_failed")))
        self.exclusions["session_ids"] = ["synthetic-session"]
        (self.root / "exclusions.json").write_text(json.dumps(self.exclusions))
        self.assertEqual(memory.consolidate(self.config, extractor=lambda *a: self.fail("no model"))["batches"], 0)

    def test_codex_is_optional_and_uses_only_native_message_records(self):
        metadata = {"type": "session_meta", "payload": {"id": "synthetic-codex", "cwd": str(self.project), "source": "cli", "originator": "codex-tui"}}
        message = {"type": "response_item", "timestamp": "2026-01-10T10:00:00Z", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "Use a small batch."}]}}
        self.transcript([metadata, {"type": "event_msg", "payload": {"type": "user_message", "message": "canary duplicate"}}, message], "codex")
        self.assertEqual(list(batches(self.config, self.exclusions, {})), [])
        self.config["models"]["codex"]["enabled"] = True
        records, _ = next(batches(self.config, self.exclusions, {}))
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["author"], "human")

    def test_batch_limit_preserves_progress_for_next_run(self):
        self.config["limits"]["input_bytes"] = 700
        self.config["limits"]["batches_per_run"] = 1
        self.transcript([self.row("Request " + str(n) + "." * 300) for n in range(3)])
        for n in range(3):
            self.assertEqual(memory.consolidate(self.config, extractor=self.extractor)["notes"], 1)
        self.assertEqual(len(notes(self.config)), 3)

    def test_native_model_failure_preserves_inbox_index_and_cursor(self):
        receipt = self.capture()
        before = (self.root / "MEMORY.md").read_bytes()
        with self.fake_claude("failed"):
            result = self.cli("run")
        self.assertEqual(result.returncode, 1)
        self.assertNotIn("private-canary", result.stderr + result.stdout)
        self.assertTrue((self.root / receipt["file"]).exists())
        self.assertEqual((self.root / "MEMORY.md").read_bytes(), before)
        self.assertFalse((self.root / ".state/cursors.json").exists())

    def test_invalid_model_json_keeps_input_for_retry(self):
        receipt = self.capture()
        with self.fake_claude("invalid"):
            result = self.cli("run")
        self.assertEqual(result.returncode, 1)
        self.assertNotIn("private-canary", result.stderr)
        self.assertTrue((self.root / receipt["file"]).exists())

    def test_model_timeout_is_failure_without_escalation(self):
        self.config["limits"]["timeout_seconds"] = 1
        self.capture()
        with self.fake_claude("timeout"):
            result = self.cli("run")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(notes(self.config), {})

    def test_filtered_model_boundary_contains_no_raw_canary(self):
        path = self.transcript([
            self.row("Use a short example.\n\nMy family has a canary.\n\nAPI_KEY=canary-secret"),
            self.row([{"type": "tool_result", "content": "canary tool output"}]),
            self.row("<system-reminder>canary injected prompt</system-reminder>"),
        ])
        original = path.read_bytes()
        with self.fake_claude():
            result = self.cli("run")
        self.assertEqual(result.returncode, 0, result.stderr)
        call = (self.home / "model-call.json").read_text()
        self.assertNotIn("canary", call)
        self.assertIn("Use a short example", call)
        self.assertEqual(path.read_bytes(), original)

    def test_json_secrets_never_reach_model_or_saved_notes(self):
        path = self.transcript([self.row('{"password":"canary","api_key":"canary"}')])
        original = path.read_bytes()
        with self.fake_claude():
            result = self.cli("run")
        self.assertEqual(result.returncode, 0, result.stderr)
        saved = notes(self.config)
        self.assertEqual(len(saved), 1)
        outputs = {
            "model input": (self.home / "model-call.json").read_text(),
            "saved note": note_text(next(iter(saved.values()))),
            "memory index": (self.root / "MEMORY.md").read_text(),
        }
        for boundary, text in outputs.items():
            with self.subTest(boundary=boundary):
                self.assertNotIn("canary", text)
        self.assertEqual(path.read_bytes(), original)

    def test_secret_assignments_handle_quotes_without_removing_public_fields(self):
        cases = (
            '{"password":"canary","api_key":"canary","mode":"public"}',
            r'{"password":"canary\"suffix","mode":"public"}',
            "{'password':'canary','api_key':'canary','mode':'public'}",
            "{'password':'canary\\'suffix','mode':'public'}",
            '"PASSWORD" : "canary"; mode=public',
            'Use password="canary"; mode=public',
            'Use api_key=canary; mode=public',
        )
        for text in cases:
            with self.subTest(text=text):
                redacted = redact_secrets(text)
                self.assertNotIn("canary", redacted)
                self.assertNotIn("suffix", redacted)
                self.assertIn("public", redacted)
                self.assertIn("[REDACTED]", redacted)

    def test_optional_codex_disables_tools_and_native_mcp_without_editing_settings(self):
        native = self.home / ".codex"
        native.mkdir()
        settings = native / "config.toml"
        settings.write_text('[mcp_servers.synthetic]\ncommand="never-run"\n')
        original = settings.read_bytes()
        tools = self.home / "tools"
        tools.mkdir()
        fake = tools / "codex"
        fake.write_text("#!" + sys.executable + "\n" + '''
import json,os,pathlib,sys
sys.stdin.read()
args=sys.argv[1:]
pathlib.Path(os.environ['HOME'],'codex-args.json').write_text(json.dumps(args))
pathlib.Path(args[args.index('-o')+1]).write_text('{"observations":[]}')
''')
        fake.chmod(0o700)
        self.config["models"]["codex"]["enabled"] = True
        self.config["models"]["reader"] = dict(provider="codex", model="gpt-6-luna", effort="medium")
        with patch.dict(os.environ, {"PATH": str(tools) + os.pathsep + os.environ["PATH"]}):
            self.assertEqual(extract(self.config, [], "reader"), [])
        args = json.loads((self.home / "codex-args.json").read_text())
        for value in ('features.shell_tool=false', 'features.apps=false', 'features.hooks=false',
                      'mcp_servers."synthetic".enabled=false', 'web_search="disabled"'):
            self.assertIn(value, args)
        self.assertEqual(settings.read_bytes(), original)

    def test_wholly_private_import_is_archived_without_model(self):
        note = make_note("fact", "A placeholder.", "Direct request.", "import", "capture", "2026-01-10", self.exclusions)
        note["body"] = "My doctor changed my prescription."
        path = self.root / "inbox/private-example.md"
        path.write_text(note_text(note))
        result = memory.consolidate(self.config, extractor=lambda *a: self.fail("no model"))
        self.assertEqual(result["notes"], 0)
        self.assertNotIn("prescription", (self.root / "inbox/done/private-example.md").read_text())

    def test_native_rollback_is_refused_before_model(self):
        self.config["models"]["codex"]["enabled"] = True
        self.transcript([{"type": "session_meta", "payload": {"id": "synthetic", "cwd": str(self.project), "source": "cli"}},
                         {"type": "event_msg", "payload": {"type": "thread_rolled_back", "num_turns": 1}}], "codex")
        with self.assertRaises(PackError):
            memory.consolidate(self.config, extractor=lambda *a: self.fail("no model"))

    def test_index_limits_utf8_bytes_lines_and_unicode_links(self):
        items = {}
        for n in range(250):
            note = make_note("fact", "Événement " + str(n) + " " + "字" * 180, "Synthetic evidence.", "explicit", "capture", "2026-01-10", self.exclusions)
            items[note["id"]] = note
        index = index_text(self.config, items)
        self.assertLessEqual(len(index.encode()), 16000)
        self.assertLessEqual(len(index.splitlines()), 120)
        self.assertTrue(all(len(line) <= 350 for line in index.splitlines()))
        gate_index(self.config, "[note](notes/2026-01-10-évidence.md)", {"2026-01-10-évidence": {}})
        with self.assertRaises(PackError):
            gate_index(self.config, "[note](notes/missing.md)", items)

    def test_index_gate_refusal_does_not_consume_input(self):
        receipt = self.capture()
        with patch("memory_store.gate_index", side_effect=PackError("index_budget")), self.assertRaises(PackError):
            memory.consolidate(self.config, extractor=self.extractor)
        self.assertTrue((self.root / receipt["file"]).exists())
        self.assertEqual(notes(self.config), {})

    def test_commit_failure_rolls_back_index_and_notes(self):
        before = (self.root / "MEMORY.md").read_text()
        write = memory_store.atomic_write
        def failing(path, data):
            if str(path).endswith("new.md"):
                raise OSError("synthetic write failure")
            return write(path, data)
        with patch("memory_store.atomic_write", side_effect=failing), self.assertRaises(OSError):
            commit(self.config, {"MEMORY.md": "changed", "notes/new.md": "new"})
        self.assertEqual((self.root / "MEMORY.md").read_text(), before)
        self.assertFalse((self.root / "notes/new.md").exists())

    def test_crash_journal_recovers_before_next_run(self):
        original = (self.root / "MEMORY.md").read_text()
        atomic_write(self.root / ".state/transaction.json", json.dumps({"MEMORY.md": original, "notes/new.md": None}))
        (self.root / "MEMORY.md").write_text("interrupted")
        (self.root / "notes/new.md").write_text("interrupted")
        with locked(self.config):
            recover(self.config)
        self.assertEqual((self.root / "MEMORY.md").read_text(), original)
        self.assertFalse((self.root / "notes/new.md").exists())

    def test_symlink_and_fifo_cannot_escape_storage(self):
        canary = self.home / "outside"
        canary.write_text("unchanged")
        (self.root / "MEMORY.md").unlink()
        (self.root / "MEMORY.md").symlink_to(canary)
        with self.assertRaises(PackError):
            memory.consolidate(self.config, extractor=self.extractor)
        self.assertEqual(canary.read_text(), "unchanged")
        fifo = self.root / "inbox/fifo.md"
        os.mkfifo(fifo)
        with self.assertRaises(PackError):
            memory.consolidate(self.config, extractor=self.extractor)

    def test_symlinked_transcript_root_is_refused(self):
        path = self.transcript([self.row("canary")])
        alias = self.home / "alias"
        alias.symlink_to(path.parent, target_is_directory=True)
        self.config["transcripts"][0]["path"] = str(alias)
        with self.assertRaises(PackError):
            list(batches(self.config, self.exclusions, {}))

    def test_second_writer_cannot_take_consolidator_lock(self):
        with locked(self.config), self.assertRaises(PackError):
            self.capture()

    def test_recursion_guard_prevents_background_self_reading(self):
        with patch.dict(os.environ, {"MEMORY_PACK_RUNNING": "1"}), self.assertRaises(PackError):
            memory.consolidate(self.config, extractor=lambda *a: self.fail("no model"))

    def test_job_installer_is_neutral_disabled_and_never_loads(self):
        with patch("subprocess.run", side_effect=AssertionError("no scheduler process")):
            result = memory.install_job(self.config)
        self.assertEqual(result["status"], "installed-disabled")
        path = self.home / "Library/LaunchAgents/local.memory-pack.consolidate.plist"
        value = plistlib.loads(path.read_bytes())
        self.assertTrue(value["Disabled"])
        self.assertFalse(value["RunAtLoad"])
        self.assertIn("--scheduled", value["ProgramArguments"])
        self.assertFalse(self.config["enabled"])
        with self.assertRaises(PackError):
            memory.install_job(self.config)


if __name__ == "__main__":
    unittest.main()
