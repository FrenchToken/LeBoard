"""Shared helpers for the pr-explainer-video pipeline.

Every step reads and writes files in one work directory per PR. The layout is:

    pr.json, diff.patch        fetch_pr.py
    evidence/spec.json         written by the agent
    evidence/manifest.json     evidence.py
    storyboard.json            written by the agent
    storyboard.resolved.json   check_storyboard.py (real code and outputs filled in)
    crosscheck.json            crosscheck.py
    audio/*.wav, timeline.json narrate.py
    hf/                        compose.py (HyperFrames project)
    out/                       render.sh, page.py (video, captions, artifact page)
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any

SKILL_DIR = Path(__file__).resolve().parent.parent
TOOLING_DIR = SKILL_DIR.parent.parent
CACHE_DIR = Path(os.environ.get("PR_VIDEO_CACHE", Path.home() / ".cache" / "regie-video"))

# Timing model shared by narrate.py (captions) and compose.py (scenes and audio clips).
LEAD_S = 0.5   # silence before the narration of a beat starts
TAIL_S = 0.9   # silence after the narration, before the next beat
MIN_BEAT_S = 3.0

REQUIRED_BEATS = ["before", "problem", "after", "why", "fit"]
TRIVIAL_MAX_WORDS = 45


def load(path: Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def save(path: Path, data: Any) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def run(cmd: list[str], cwd: Path | None = None, check: bool = True, **kw) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, cwd=cwd, check=check, text=True, capture_output=True, **kw)


def beat_durations(beats: list[dict], audio: dict[str, float]) -> list[tuple[str, float, float]]:
    """Return (beat id, start, duration) for each beat from the narration lengths."""
    out, t = [], 0.0
    for beat in beats:
        spoken = audio.get(beat["id"], 0.0)
        duration = max(MIN_BEAT_S, LEAD_S + spoken + TAIL_S, float(beat.get("min_seconds", 0)))
        out.append((beat["id"], round(t, 3), round(duration, 3)))
        t += duration
    return out


_SECRET_PATTERNS = [
    (re.compile(r"(gh[pousr]_[A-Za-z0-9]{20,})"), "<redacted-token>"),
    (re.compile(r"(sk-[A-Za-z0-9_-]{20,})"), "<redacted-key>"),
    (re.compile(r"(AKIA[0-9A-Z]{16})"), "<redacted-key>"),
    (re.compile(r"(?i)((?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)\S+"), r"\1<redacted>"),
    (re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b"), "<ip>"),
    (re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}"), "<redacted-jwt>"),
]


def sanitize(text: str) -> str:
    """Mask tokens, keys, IPv4 addresses and the home directory in captured output."""
    text = text.replace(str(Path.home()), "~")
    for pattern, repl in _SECRET_PATTERNS:
        text = pattern.sub(repl, text)
    return text


def git_show_lines(repo: Path, sha: str, path: str) -> list[str] | None:
    proc = run(["git", "-C", str(repo), "show", f"{sha}:{path}"], check=False)
    if proc.returncode != 0:
        return None
    return proc.stdout.split("\n")


REF_RE = re.compile(r"^(?P<path>[^:@]+):(?P<start>\d+)(?:-(?P<end>\d+))?@(?P<side>base|head)$")


def parse_ref(ref: str) -> dict:
    m = REF_RE.match(ref)
    if not m:
        raise ValueError(f"bad code ref {ref!r}: expected path:START[-END]@base|head")
    start = int(m["start"])
    end = int(m["end"] or start)
    if end < start:
        raise ValueError(f"bad code ref {ref!r}: END before START")
    return {"path": m["path"], "start": start, "end": end, "side": m["side"]}


def words(text: str) -> int:
    return len(re.findall(r"[A-Za-z0-9']+", text))


FRENCH_HINTS = re.compile(r"\b(le|la|les|des|est|une|avec|pour|dans|sans|nous|vous|mais)\b", re.I)
