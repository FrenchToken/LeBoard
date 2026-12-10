"""Run each evidence command on the PR base and on the PR head, and record what happened.

Usage: evidence.py --work DIR [--repo-dir PATH] [--keep] [--only E4,E5]

Input: DIR/evidence/spec.json, written by the agent:

{
  "setup": ["optional command run once in each tree before the items"],
  "items": [
    {
      "id": "E1",
      "claim": "A terminal Pod no longer triggers a rollback",
      "command": "bash scripts/test_deploy.sh",
      "expect": {"base": "fail", "head": "pass"},
      "overlay_from_head": ["scripts/test_deploy.sh"],
      "relation": "differs",
      "timeout": 600,
      "tail": 25,
      "show": "regex of the key output lines to put on screen"
    }
  ]
}

- expect.base / expect.head: "pass" (exit 0), "fail" (exit != 0) or "any".
- overlay_from_head: files copied from the head commit into the base tree before
  the base run. Use it to run the PR's new test against the old code.
- relation: optional "differs" or "same" on the normalized output of both runs.
- show: optional regex; matching output lines (max 6 per side) are the ones the
  video puts on screen. Without it the video shows the last lines.
- ui_result: instead of "command", the path (in DIR) of a ui-demo-video
  result.json. A side passes when its scenario completed and its expectations held.
- observation: a dated fact that is not a base/head run, such as a CI run's log or a
  release record in git history. {"source": "CI run 1234567890" or "example-repo@6f7827e",
  "date": "2026-10-21T13:16:36Z"}. The command runs once, in DIR (not in a tree), and must
  print a sanitized excerpt; expect is "pass", "fail" or "any" for that one run.
  Log: DIR/evidence/logs/<id>-observed.log.

Output: DIR/evidence/manifest.json and DIR/evidence/logs/<id>-<side>.log.
An item is "confirmed" only when every expectation holds. Exit code 2 when an
item is refuted or errored: the storyboard must not use it as proof.
"""

from __future__ import annotations

import argparse
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

from common import load, run, sanitize, save


def ensure_commit(repo: Path, sha: str) -> None:
    if run(["git", "-C", str(repo), "cat-file", "-e", f"{sha}^{{commit}}"], check=False).returncode != 0:
        run(["git", "-C", str(repo), "fetch", "--quiet", "origin", sha])


def add_tree(repo: Path, path: Path, sha: str) -> None:
    if path.exists():
        current = run(["git", "-C", str(path), "rev-parse", "HEAD"], check=False).stdout.strip()
        if current == sha:
            run(["git", "-C", str(path), "reset", "--hard", "--quiet", sha])
            run(["git", "-C", str(path), "clean", "-fdq"])
            return
        run(["git", "-C", str(repo), "worktree", "remove", "--force", str(path)], check=False)
        shutil.rmtree(path, ignore_errors=True)
    path.parent.mkdir(parents=True, exist_ok=True)
    run(["git", "-C", str(repo), "worktree", "add", "--detach", "--quiet", str(path), sha])


def overlay(repo: Path, head: str, tree: Path, files: list[str]) -> None:
    for rel in files:
        content = run(["git", "-C", str(repo), "show", f"{head}:{rel}"]).stdout
        target = tree / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")


def execute(command: str, tree: Path, timeout: int) -> dict:
    started = time.monotonic()
    try:
        proc = subprocess.run(["bash", "-c", command], cwd=tree, text=True, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, timeout=timeout)
        output, code, error = proc.stdout, proc.returncode, None
    except subprocess.TimeoutExpired as exc:
        output = exc.stdout or ""
        if isinstance(output, bytes):
            output = output.decode("utf-8", "replace")
        code, error = None, f"timeout after {timeout}s"
    return {
        "exit": code,
        "error": error,
        "duration_s": round(time.monotonic() - started, 2),
        "output": sanitize(output.replace(str(tree), "<tree>")),
    }


def holds(expect: str, result: dict) -> bool:
    if result["exit"] is None:
        return False
    return expect == "any" or (expect == "pass") == (result["exit"] == 0)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--work", required=True, type=Path)
    parser.add_argument("--repo-dir", type=Path)
    parser.add_argument("--keep", action="store_true", help="keep the base and head worktrees")
    parser.add_argument("--only", help="comma-separated item ids to run; other items keep their manifest record")
    args = parser.parse_args()
    only = set(args.only.split(",")) if args.only else None

    pr = load(args.work / "pr.json")
    spec = load(args.work / "evidence" / "spec.json")
    repo = (args.repo_dir or Path(pr.get("repo_dir") or "")).resolve()
    if not (repo / ".git").exists():
        sys.exit("a local clone is required: pass --repo-dir or set repo_dir in pr.json")

    sides = {"base": pr["evidence_base"], "head": pr["evidence_head"]}
    trees = {side: args.work / "trees" / side for side in sides}
    for side, sha in sides.items():
        ensure_commit(repo, sha)
        add_tree(repo, trees[side], sha)

    logs = args.work / "evidence" / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    setup_results = {}
    for side, tree in trees.items():
        for cmd in spec.get("setup", []):
            result = execute(cmd, tree, 1800)
            result["output"] = result["output"].rstrip("\n").split("\n")[-15:]
            setup_results.setdefault(side, []).append(result | {"command": cmd})

    items = []
    previous = {}
    if only and (args.work / "evidence" / "manifest.json").exists():
        previous = {i["id"]: i for i in load(args.work / "evidence" / "manifest.json")["items"]}
    for item in spec["items"]:
        if only and item["id"] not in only:
            if item["id"] in previous:
                items.append(previous[item["id"]])
            continue
        record = {key: item.get(key) for key in ("id", "claim", "command", "expect", "relation", "overlay_from_head", "show", "observation")}
        if item.get("observation"):
            result = execute(item["command"], args.work, int(item.get("timeout", 600)))
            (logs / f"{item['id']}-observed.log").write_text(result["output"], encoding="utf-8")
            lines = result.pop("output").rstrip("\n").split("\n")
            result["tail"] = lines[-int(item.get("tail", 25)):]
            if item.get("show"):
                pattern = re.compile(item["show"])
                result["key_lines"] = [line for line in lines if pattern.search(line)][:6]
            record["observed"] = result | {"source": item["observation"].get("source"), "date": item["observation"].get("date")}
            ok = holds(item.get("expect", "pass"), result)
            record["status"] = "error" if result["error"] else ("confirmed" if ok else "refuted")
            items.append(record)
            print(f"{item['id']}: {record['status']:9s} (observed {record['observed']['source']}) exit={result['exit']}  {item['claim']}")
            continue
        if item.get("ui_result"):
            ui = load(args.work / item["ui_result"])
            record["command"] = f"ui-demo-video scenario {ui.get('scenario')} ({item['ui_result']})"
            for side in ("base", "head"):
                res = ui["results"].get(side)
                if not res:
                    record[side] = {"exit": None, "error": "side not recorded", "duration_s": 0, "tail": [], "sha": sides[side]}
                    continue
                failed = [f"step {e['index']}: {e.get('error', '')}" for e in res["steps"] if not e["ok"]]
                worked = res["completed"] and res["expects_ok"]
                lines = failed or [f"completed {len(res['steps'])} steps; expectations held"]
                record[side] = {"exit": 0 if worked else 1, "error": None, "duration_s": 0, "tail": lines,
                                "key_lines": lines[:6], "sha": sides[side], "video": res.get("video"), "mocked": res.get("mocked")}
            checks = [holds(item["expect"][s], record[s]) for s in ("base", "head")]
            errored = any(record[s]["error"] for s in ("base", "head"))
            record["status"] = "error" if errored else ("confirmed" if all(checks) else "refuted")
            items.append(record)
            print(f"{item['id']}: {record['status']:9s} (ui) base exit={record['base']['exit']} head exit={record['head']['exit']}  {item['claim']}")
            continue
        timeout, tail = int(item.get("timeout", 600)), int(item.get("tail", 25))
        for side, tree in trees.items():
            if side == "base" and item.get("overlay_from_head"):
                overlay(repo, sides["head"], tree, item["overlay_from_head"])
            result = execute(item["command"], tree, timeout)
            (logs / f"{item['id']}-{side}.log").write_text(result["output"], encoding="utf-8")
            lines = result.pop("output").rstrip("\n").split("\n")
            result["tail"] = lines[-tail:]
            if item.get("show"):
                pattern = re.compile(item["show"])
                result["key_lines"] = [line for line in lines if pattern.search(line)][:6]
            result["sha"] = sides[side]
            record[side] = result
            if side == "base" and item.get("overlay_from_head"):
                run(["git", "-C", str(tree), "checkout", "--quiet", "--", "."], check=False)
                run(["git", "-C", str(tree), "clean", "-fdq"], check=False)

        checks = [holds(item["expect"][side], record[side]) for side in ("base", "head")]
        relation = item.get("relation")
        if relation:
            same = (logs / f"{item['id']}-base.log").read_text() == (logs / f"{item['id']}-head.log").read_text()
            checks.append(same if relation == "same" else not same)
        errored = any(record[side]["error"] for side in ("base", "head"))
        record["status"] = "error" if errored else ("confirmed" if all(checks) else "refuted")
        items.append(record)
        print(f"{item['id']}: {record['status']:9s} base exit={record['base']['exit']} head exit={record['head']['exit']}  {item['claim']}")

    save(args.work / "evidence" / "manifest.json", {
        "pr": pr["ref"],
        "base": sides["base"],
        "head": sides["head"],
        "setup": setup_results,
        "items": items,
    })

    if not args.keep:
        for tree in trees.values():
            # Tests can leave read-only files, which make `git worktree remove` fail.
            run(["chmod", "-R", "u+w", str(tree)], check=False)
            run(["git", "-C", str(repo), "worktree", "remove", "--force", str(tree)], check=False)
            shutil.rmtree(tree, ignore_errors=True)
        run(["git", "-C", str(repo), "worktree", "prune"], check=False)

    if any(i["status"] != "confirmed" for i in items):
        sys.exit(2)


if __name__ == "__main__":
    main()
