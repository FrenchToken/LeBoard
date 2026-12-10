"""Fetch a GitHub PR into the work directory: pr.json and diff.patch.

Usage: fetch_pr.py --pr OWNER/REPO#N|URL --work DIR [--repo-dir PATH]

The evidence pair is chosen so that base..head contains exactly the PR:
- merged PR: head = merge commit, base = its first parent;
- open PR:   head = PR head, base = merge-base(base branch, PR head).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

from common import run, save

FIELDS = ",".join([
    "number", "title", "body", "state", "isDraft", "url", "author", "baseRefName",
    "headRefName", "baseRefOid", "headRefOid", "mergeCommit", "mergedAt",
    "additions", "deletions", "changedFiles", "files", "labels",
])


def parse_pr(ref: str) -> tuple[str, int]:
    m = re.match(r"^https://github\.com/([^/]+/[^/]+)/pull/(\d+)", ref) or re.match(r"^([^/\s]+/[^#\s]+)#(\d+)$", ref)
    if not m:
        sys.exit(f"cannot parse PR reference {ref!r}; use OWNER/REPO#N or a PR URL")
    return m[1], int(m[2])


def gh_json(args: list[str]) -> dict:
    proc = run(["gh", *args], check=False)
    if proc.returncode != 0:
        sys.exit(f"gh {' '.join(args)} failed:\n{proc.stderr.strip()}")
    return json.loads(proc.stdout)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pr", required=True)
    parser.add_argument("--work", required=True, type=Path)
    parser.add_argument("--repo-dir", type=Path, help="local clone used for worktrees and code refs")
    args = parser.parse_args()

    repo, number = parse_pr(args.pr)
    pr = gh_json(["pr", "view", str(number), "--repo", repo, "--json", FIELDS])

    if pr.get("mergeCommit") and pr.get("mergedAt"):
        head = pr["mergeCommit"]["oid"]
        commit = gh_json(["api", f"repos/{repo}/commits/{head}"])
        base = commit["parents"][0]["sha"]
        mode = "merged: head is the merge commit, base its first parent"
    else:
        head = pr["headRefOid"]
        compare = gh_json(["api", f"repos/{repo}/compare/{pr['baseRefOid']}...{head}"])
        base = compare["merge_base_commit"]["sha"]
        mode = "open: head is the PR head, base the merge base with the base branch"

    diff = run(["gh", "pr", "diff", str(number), "--repo", repo], check=False)
    if diff.returncode != 0:
        sys.exit(f"gh pr diff failed:\n{diff.stderr.strip()}")

    args.work.mkdir(parents=True, exist_ok=True)
    (args.work / "diff.patch").write_text(diff.stdout, encoding="utf-8")
    record = {
        "repo": repo,
        "number": number,
        "ref": f"{repo}#{number}",
        "url": pr["url"],
        "title": pr["title"],
        "body": pr.get("body") or "",
        "state": pr["state"],
        "is_draft": pr["isDraft"],
        "author": (pr.get("author") or {}).get("login"),
        "base_branch": pr["baseRefName"],
        "head_branch": pr["headRefName"],
        "labels": [label["name"] for label in pr.get("labels", [])],
        "additions": pr["additions"],
        "deletions": pr["deletions"],
        "changed_files": pr["changedFiles"],
        "files": [{"path": f["path"], "additions": f["additions"], "deletions": f["deletions"]} for f in pr["files"]],
        "evidence_base": base,
        "evidence_head": head,
        "evidence_pair": mode,
        "repo_dir": str(args.repo_dir.resolve()) if args.repo_dir else None,
    }
    save(args.work / "pr.json", record)
    print(f"{record['ref']}: {record['title']}")
    print(f"base {base[:12]}  head {head[:12]}  ({mode})")
    print(f"{record['changed_files']} files, +{record['additions']} -{record['deletions']}")


if __name__ == "__main__":
    main()
