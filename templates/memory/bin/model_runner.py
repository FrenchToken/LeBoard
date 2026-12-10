"""Native login only. No API key broker, shell, tools, or fallback model."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import tomllib

from pack_config import PackError, regular_read

SCHEMA = {"type": "object", "additionalProperties": False, "required": ["observations"],
          "properties": {"observations": {"type": "array", "maxItems": 30, "items": {
              "type": "object", "additionalProperties": False,
              "required": ["kind", "body", "evidence", "source_ref", "date"],
              "properties": {key: {"type": "string"} for key in ("kind", "body", "evidence", "source_ref", "date")}}}}}


def codex_flags():
    # These overrides affect this invocation only. Never edit the native config.
    settings = ['features.shell_tool=false', 'features.apps=false', 'features.hooks=false',
                'features.plugins=false', 'features.multi_agent=false', 'features.js_repl=false',
                'web_search="disabled"', 'project_doc_max_bytes=0']
    path = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")) / "config.toml"
    if path.exists():
        config = tomllib.loads(regular_read(path).decode())
        # Empty tables can merge with native settings, so disable each server explicitly.
        for name in config.get("mcp_servers", {}):
            settings.append("mcp_servers." + json.dumps(name) + ".enabled=false")
        for name in config.get("plugins", {}):
            settings.append("plugins." + json.dumps(name) + ".enabled=false")
    return [flag for setting in settings for flag in ("-c", setting)]


def extract(config, records, stage):
    model = config["models"][stage]
    instructions = regular_read(Path(__file__).with_name("prompt.md")).decode()
    payload = json.dumps({"user_name": config["user_name"], "language": config["language"], "records": records}, ensure_ascii=False)
    # Prevent API credentials in a parent shell from replacing the user's login.
    blocked = {"ANTHROPIC_BASE_URL", "OPENAI_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"}
    env = {k: v for k, v in os.environ.items() if k not in blocked and not any(word in k.upper() for word in ("API_KEY", "AUTH_TOKEN"))}
    env["MEMORY_PACK_RUNNING"] = "1"
    with tempfile.TemporaryDirectory(prefix="memory-pack-model-") as temporary:
        temporary = str(Path(temporary).resolve())
        if model["provider"] == "claude":
            args = ["claude", "-p", "--model", model["model"], "--effort", model["effort"],
                    "--output-format", "json", "--json-schema", json.dumps(SCHEMA),
                    "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
                    "--setting-sources", "", "--settings", '{"disableAllHooks":true}',
                    "--no-session-persistence", "--system-prompt", instructions]
        else:
            # Optional, read-only native exec. The output schema keeps model text separate from events.
            schema_path = Path(temporary) / "schema.json"
            schema_path.write_text(json.dumps(SCHEMA))
            output = Path(temporary) / "reply.json"
            args = ["codex", "exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only",
                    "-m", model["model"], "-c", 'model_reasoning_effort="' + model["effort"] + '"',
                    *codex_flags(), "--output-schema", str(schema_path), "-o", str(output), "-"]
            payload = instructions + "\n\n" + payload
        # Model stderr never enters memory logs. A file avoids a full-pipe deadlock.
        with tempfile.TemporaryFile() as errors, tempfile.TemporaryFile() as stdout:
            try:
                result = subprocess.run(args, input=payload.encode(), stdout=stdout, stderr=errors,
                                        env=env, cwd=temporary, timeout=config["limits"]["timeout_seconds"])
            except (OSError, subprocess.TimeoutExpired):
                raise PackError("model_unavailable_or_timeout") from None
            if result.returncode:
                raise PackError("model_failed")
            if model["provider"] == "claude":
                stdout.seek(0)
                raw = stdout.read(100001)
                if len(raw) > 100000:
                    raise PackError("model_output_limit")
                envelope = json.loads(raw)
                if envelope.get("is_error"):
                    raise PackError("model_failed")
                value = envelope.get("structured_output")
                if value is None:
                    value = json.loads(envelope.get("result", ""))
            else:
                value = json.loads(regular_read(output, 100000))
    if not isinstance(value, dict) or set(value) != {"observations"} or not isinstance(value["observations"], list) or len(value["observations"]) > 30:
        raise PackError("model_output_shape")
    return value["observations"]
