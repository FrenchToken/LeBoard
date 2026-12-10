"""Ask the other model to fact-check the resolved storyboard before any rendering.

Usage: crosscheck.py --work DIR --reviewer codex|claude

The reviewer must be the model that did NOT write the video. It reads the work
directory read-only (pr.json, diff.patch, evidence/, and the replay page and narration
in out/, or storyboard.resolved.json for the legacy storyboard videos) and writes crosscheck.json: {"verdict": "pass"|"fail", "summary", "issues": [...]}.
Exit 1 when the verdict is "fail" (at least one blocker).
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

from common import SKILL_DIR, load, save

# A replay review can take 15-20 minutes at max effort. Override with PR_VIDEO_CROSSCHECK_TIMEOUT.
TIMEOUT_S = int(os.environ.get("PR_VIDEO_CROSSCHECK_TIMEOUT", "2700"))

PROMPT = """You are an independent fact-checker for a video that explains a GitHub pull request.
Read these files in the current directory: pr.json, diff.patch, evidence/manifest.json,
evidence/logs/*.log and storyboard.resolved.json. Do not modify anything.

The video must be exactly true. For every beat of storyboard.resolved.json, check each factual
statement of its narration and of its scene text (titles, node labels, notes, captions, points):
1. "before" and "problem" must describe the behavior at the base commit. "after" must describe the
   head commit. Check them against diff.patch and the resolved code lines.
2. A statement about observed behavior must be supported by a confirmed evidence item whose base and
   head results show it. A passing test is evidence only for what that test checks.
3. "why" must not claim a benefit that the diff or the evidence does not support.
4. "fit" must be consistent with the PR description and the changed files.
5. Flag invented numbers, names, files, functions, flags or outcomes. Flag overclaiming words
   (always, never, all, guaranteed) that the evidence does not support.
Severity "blocker" = false or unsupported statement. "minor" = imprecise but not false.
verdict is "fail" when there is at least one blocker. Write in English. Return only the JSON object.
"""


REPLAY_PROMPT = """You are an independent fact-checker for a video that explains a GitHub pull request.
The video is a replay of one concrete scenario on a map of the system, step by step.
Read these files in the current directory: pr.json, diff.patch, evidence/manifest.json,
evidence/logs/*.log, out/narration.txt (the spoken words, one block per beat) and out/index.html
(the page: map labels, step texts, state panels, answer cards, the STEPS list in its script).
If the PR's repository is checked out at the path in pr.json "repo_dir", you may read it to check
a mechanism. Do not modify anything.

The video must be exactly true. Check every factual statement of the narration and of the page:
1. Causality: the order of events and who does what (which component writes, records, refuses,
   publishes) must match the code at the right commit. A picture that shows a different mechanism
   (for example a barrier that stops a write, when the code records the write and refuses later)
   is a blocker.
2. Steps that describe the old behavior must match the base commit; steps that describe the fix
   must match the head commit (diff.patch).
3. A statement about observed behavior needs a confirmed evidence item whose base and head results
   show it. A passing test is evidence only for what that test checks. Values labelled "Observed"
   must appear in the evidence logs; constructed values must be labelled "illustrative".
4. Flag invented numbers, names, files, functions or outcomes, and overclaiming words (always,
   never, all, guaranteed) that the evidence does not support. Flag claims of live calls or of
   environments (Linux, staging, production) that the evidence did not run.
5. Infra and CI: check the order of stages against the workflow files (what triggers the next
   stage, who requests it, what it waits for, what runs in hooks or exit traps, what is reset
   between runs). Durations, times and outputs belong to one specific run: flag a value reused
   from another run. A panel must say whether a value comes from a record or a live read.
Report EVERY blocker you find in this one pass; do not stop after the first few. If the file
crosscheck.previous.json exists, it holds the previous round: check that each of its issues is
fixed, then look for regressions and anything it missed.
In each issue, "beat" is the beat id or the step title. Severity "blocker" = false or unsupported
statement. "minor" = imprecise but not false. verdict is "fail" when there is at least one blocker.
Write in English. Return only the JSON object.
"""


def via_codex(work: Path, out: Path, prompt: str) -> None:
    cmd = [
        "codex", "exec", *(["-m", os.environ["PR_VIDEO_CODEX_MODEL"]] if os.environ.get("PR_VIDEO_CODEX_MODEL") else []),
        "-c", 'model_reasoning_effort="high"',
        "-s", "read-only", "--skip-git-repo-check", "--ephemeral", "-C", str(work),
        "--output-schema", str(SKILL_DIR / "schema" / "crosscheck.schema.json"),
        "-o", str(out), prompt,
    ]
    try:
        proc = subprocess.run(cmd, text=True, capture_output=True, timeout=TIMEOUT_S)
    except subprocess.TimeoutExpired:
        sys.exit(f"codex exec gave no answer in {TIMEOUT_S} s; rerun crosscheck")
    if proc.returncode != 0 or not out.exists():
        sys.exit(f"codex exec failed ({proc.returncode}):\n{proc.stderr[-2000:]}")


def via_claude(work: Path, out: Path, prompt: str) -> None:
    schema = (SKILL_DIR / "schema" / "crosscheck.schema.json").read_text()
    prompt = prompt + "\nThe JSON object must match this JSON Schema:\n" + schema
    cmd = ["claude", "-p", prompt, "--output-format", "json", "--allowedTools", "Read,Glob,Grep"]
    try:
        proc = subprocess.run(cmd, cwd=work, text=True, capture_output=True, timeout=TIMEOUT_S)
    except subprocess.TimeoutExpired:
        sys.exit(f"claude -p gave no answer in {TIMEOUT_S} s; rerun crosscheck")
    if proc.returncode != 0:
        sys.exit(f"claude -p failed ({proc.returncode}):\n{proc.stderr[-2000:]}")
    text = json.loads(proc.stdout)["result"].strip()
    start, end = text.find("{"), text.rfind("}")
    out.write_text(text[start:end + 1], encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", required=True, type=Path)
    parser.add_argument("--reviewer", required=True, choices=["codex", "claude"])
    args = parser.parse_args()
    work = args.work.resolve()
    replay = (work / "out" / "narration.txt").exists() and (work / "replay" / "page.html").exists()
    if not replay and not (work / "storyboard.resolved.json").exists():
        sys.exit("run `pr-video replay WORK` first (or check_storyboard.py for a legacy storyboard)")
    out = work / "crosscheck.json"
    if replay and out.exists():
        out.replace(work / "crosscheck.previous.json")
    out.unlink(missing_ok=True)
    (via_codex if args.reviewer == "codex" else via_claude)(work, out, REPLAY_PROMPT if replay else PROMPT)

    result = load(out)
    result["reviewer"] = args.reviewer
    result["mode"] = "replay" if replay else "storyboard"
    result["head_sha"] = load(work / "pr.json")["evidence_head"] if replay else load(work / "storyboard.resolved.json")["head_sha"]
    save(out, result)
    print(f"crosscheck by {args.reviewer}: {result['verdict']} - {result['summary']}")
    for issue in result["issues"]:
        print(f"  [{issue['severity']}] {issue['beat']}: {issue['problem']}  -> {issue['fix']}")
    if result["verdict"] != "pass":
        sys.exit(1)


if __name__ == "__main__":
    main()
