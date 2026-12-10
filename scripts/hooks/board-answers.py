#!/usr/bin/env python3
"""Deliver saved Board answers after a main-thread tool call. Fail silently."""
import json
import os
from pathlib import Path
import signal
import sys
import time
import urllib.parse
import urllib.request


def timeout(_signum, _frame):
    raise TimeoutError()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main():
    deadline = time.monotonic() + 1.5
    event = json.load(sys.stdin)
    if "agent_id" in event or "agent_type" in event:
        return
    if event.get("hook_event_name", "PostToolUse") != "PostToolUse":
        return
    transcript = event["transcript_path"]
    if "subagents" in Path(transcript).parts or "subagents" in Path(transcript).resolve().parts:
        return
    config_path = os.environ.get("MASTER_BOARD_INPUT_TOOL") or str(
        Path.home() / "Library/Application Support/Master Board/data/input-tool.json"
    )
    config = json.loads(Path(config_path).read_text())
    url = urllib.parse.urlsplit(config["url"])
    if (url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost", "::1")
            or url.username or url.password or url.path not in ("", "/") or url.query or url.fragment):
        return
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def post(action, body):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return {}
        request = urllib.request.Request(config["url"].rstrip("/") + "/input-api/answers/" + action,
                                         data=json.dumps(body).encode(), headers={"Content-Type": "application/json",
                                                                                "Authorization": "Bearer " + config["token"]})
        with opener.open(request, timeout=remaining) as response:
            return json.load(response)

    identity = {"sessionId": event["session_id"], "transcriptPath": transcript}
    result = post("fresh", {"provider": "claude", **identity})
    items = result.get("items", result.get("answers", []))
    if items and isinstance(result.get("context"), str) and result["context"]:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse",
                                                "additionalContext": result["context"]}}))
        sys.stdout.flush()
        offers = [item["offerId"] for item in items if isinstance(item, dict) and item.get("offerId")]
        if offers:
            post("ack", {**identity, "offerIds": offers})


if __name__ == "__main__":
    try:
        signal.signal(signal.SIGALRM, timeout)
        signal.setitimer(signal.ITIMER_REAL, 1.5)
        main()
    except Exception:
        pass
