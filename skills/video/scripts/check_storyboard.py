"""Validate storyboard.json against the PR and its evidence, then resolve real content.

Usage: check_storyboard.py --work DIR

Errors (exit 1):
- schema violations; head_sha differs from the PR head (the storyboard is stale);
- missing required beats (before, problem, after, why, fit) unless kind is trivial;
- a trivial storyboard longer than 45 spoken words or 3 beats;
- a cited evidence item that is missing, or not confirmed in a beat that is not
  marked "hypothesis";
- a behavior or ui storyboard whose "problem" and "after" beats cite no
  confirmed evidence;
- a code ref whose file or lines do not exist at that commit; a diff scene on a
  file or hunk absent from diff.patch; a video scene whose file is missing;
- narration that is not English, or a beat longer than 90 words.

Writes storyboard.resolved.json: each scene gets "resolved" content read from
git, diff.patch and the evidence manifest. Visuals never carry invented code.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

import jsonschema

from common import (FRENCH_HINTS, REQUIRED_BEATS, SKILL_DIR, TRIVIAL_MAX_WORDS, git_show_lines,
                    load, parse_ref, save, words)


def parse_diff(patch: str) -> dict[str, list[list[str]]]:
    """Map each file in a unified diff to its hunks (lists of lines, header first)."""
    files: dict[str, list[list[str]]] = {}
    current = None
    for line in patch.split("\n"):
        if line.startswith("diff --git "):
            m = re.match(r"diff --git a/(.+?) b/(.+)$", line)
            current = m[2] if m else None
            if current:
                files[current] = []
        elif current and line.startswith("@@"):
            files[current].append([line])
        elif current and files[current] and not line.startswith(("--- ", "+++ ", "index ")):
            files[current][-1].append(line)
    return files


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--work", required=True, type=Path)
    args = parser.parse_args()
    work = args.work

    pr = load(work / "pr.json")
    board = load(work / "storyboard.json")
    manifest_path = work / "evidence" / "manifest.json"
    manifest = load(manifest_path) if manifest_path.exists() else {"items": []}
    evidence = {item["id"]: item for item in manifest["items"]}
    diff = parse_diff((work / "diff.patch").read_text(encoding="utf-8"))
    repo = Path(pr.get("repo_dir") or "")
    shas = {"base": pr["evidence_base"], "head": pr["evidence_head"]}

    errors: list[str] = []
    warnings: list[str] = []
    schema = load(SKILL_DIR / "schema" / "storyboard.schema.json")
    for err in jsonschema.Draft202012Validator(schema).iter_errors(board):
        errors.append(f"schema: {'/'.join(map(str, err.path))}: {err.message}")
    if errors:
        print("\n".join(errors))
        sys.exit(1)

    if board["head_sha"] != pr["evidence_head"]:
        errors.append(f"stale: storyboard head_sha {board['head_sha'][:12]} != PR head {pr['evidence_head'][:12]}")
    if board["pr"] != pr["ref"]:
        errors.append(f"storyboard pr {board['pr']} != {pr['ref']}")

    ids = [beat["id"] for beat in board["beats"]]
    if len(set(ids)) != len(ids):
        errors.append("beat ids must be unique")
    total_words = sum(words(beat["narration"]) for beat in board["beats"])
    if board["kind"] == "trivial":
        if total_words > TRIVIAL_MAX_WORDS or len(ids) > 3:
            errors.append(f"trivial clip: {total_words} words in {len(ids)} beats (max {TRIVIAL_MAX_WORDS} words, 3 beats)")
    else:
        positions = [ids.index(b) if b in ids else -1 for b in REQUIRED_BEATS]
        missing = [b for b, p in zip(REQUIRED_BEATS, positions) if p < 0]
        if missing:
            errors.append(f"missing required beats: {', '.join(missing)}")
        elif positions != sorted(positions):
            errors.append(f"required beats must appear in this order: {', '.join(REQUIRED_BEATS)}")
        if total_words > 330:
            warnings.append(f"{total_words} spoken words (about {total_words / 150:.1f} min); aim for 330 or fewer")

    def resolve_ref(ref: str, where: str) -> dict | None:
        try:
            parsed = parse_ref(ref)
        except ValueError as exc:
            errors.append(f"{where}: {exc}")
            return None
        if not repo or not (repo / ".git").exists():
            errors.append(f"{where}: repo_dir is required to resolve {ref}")
            return None
        lines = git_show_lines(repo, shas[parsed["side"]], parsed["path"])
        if lines is None:
            errors.append(f"{where}: {parsed['path']} does not exist at {parsed['side']} {shas[parsed['side']][:12]}")
            return None
        if parsed["end"] > len(lines):
            errors.append(f"{where}: {ref} ends after the last line ({len(lines)})")
            return None
        return parsed | {"sha": shas[parsed["side"]], "lines": lines[parsed["start"] - 1:parsed["end"]]}

    behavior_proof = {"problem": False, "after": False}
    for beat in board["beats"]:
        where = f"beat {beat['id']}"
        n = words(beat["narration"])
        if n > 90:
            errors.append(f"{where}: {n} words; split the beat (max 90)")
        elif n > 75:
            warnings.append(f"{where}: {n} words; consider splitting")
        if len(FRENCH_HINTS.findall(beat["narration"])) >= 3:
            errors.append(f"{where}: narration looks French; PR videos are English")
        for eid in beat.get("evidence", []):
            item = evidence.get(eid)
            if not item:
                errors.append(f"{where}: evidence {eid} is not in evidence/manifest.json")
            elif item["status"] != "confirmed" and not beat.get("hypothesis"):
                errors.append(f"{where}: evidence {eid} is {item['status']}; drop it or mark the beat as a hypothesis")
            elif item["status"] == "confirmed" and beat["id"] in behavior_proof:
                behavior_proof[beat["id"]] = True
        beat["resolved_refs"] = [r for r in (resolve_ref(ref, where) for ref in beat.get("code_refs", [])) if r]

        scene = beat["scene"]
        kind = scene["type"]
        if kind == "code":
            scene["resolved"] = resolve_ref(scene["ref"], f"{where} code scene")
            if scene["resolved"] and len(scene["resolved"]["lines"]) > 24:
                errors.append(f"{where}: code scene shows {len(scene['resolved']['lines'])} lines (max 24)")
        elif kind == "diff":
            hunks = diff.get(scene["file"])
            index = scene.get("hunk", 0)
            if not hunks:
                errors.append(f"{where}: {scene['file']} is not changed in diff.patch")
            elif index >= len(hunks):
                errors.append(f"{where}: {scene['file']} has {len(hunks)} hunks; hunk {index} does not exist")
            else:
                lines = hunks[index]
                limit = scene.get("max_lines", 18)
                scene["resolved"] = {"file": scene["file"], "header": lines[0], "lines": lines[1:1 + limit],
                                     "truncated": len(lines) - 1 > limit, "sha": shas["head"]}
        elif kind == "evidence":
            item = evidence.get(scene["id"])
            if not item:
                errors.append(f"{where}: evidence scene {scene['id']} is not in the manifest")
            else:
                scene["resolved"] = item
                if scene["id"] not in beat.get("evidence", []):
                    beat.setdefault("evidence", []).append(scene["id"])
        elif kind == "video":
            if not (work / scene["src"]).exists():
                errors.append(f"{where}: video {scene['src']} not found in the work directory")
        elif kind == "flow":
            node_ids = {node["id"] for node in scene["nodes"]}
            for edge in scene.get("edges", []):
                if edge["from"] not in node_ids or edge["to"] not in node_ids:
                    errors.append(f"{where}: edge {edge['from']} -> {edge['to']} uses an unknown node")

    if board["kind"] in ("behavior", "ui"):
        for beat_id, proven in behavior_proof.items():
            if not proven:
                errors.append(f"beat {beat_id}: a {board['kind']} PR needs at least one confirmed evidence item here")

    for w in warnings:
        print(f"warning: {w}")
    if errors:
        for e in errors:
            print(f"error: {e}")
        sys.exit(1)
    save(work / "storyboard.resolved.json", board)
    print(f"storyboard OK: {len(ids)} beats, {total_words} spoken words, kind {board['kind']}")


if __name__ == "__main__":
    main()
