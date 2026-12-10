"""Build the Claude artifact page for the video: out/index.html.

Usage: page.py --work DIR

The page plays out/video.mp4 with English captions (embedded from out/captions.vtt), lists the
chapters, the evidence (base and head results), the fact-check verdict and the
cited code at its exact commits. Publish out/index.html with the Artifact tool and
pass video.mp4 and poster.jpg as supporting files.
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
from pathlib import Path

from common import load


def esc(text) -> str:
    return html.escape(str(text), quote=True)


def mmss(t: float) -> str:
    return f"{int(t // 60)}:{int(t % 60):02d}"


CSS = """
:root {
  --bg: #f5f6f8; --panel: #ffffff; --fg: #15181d; --muted: #5a6370; --line: #dde1e7;
  --accent: #1f6f9f; --ok: #2b7a2f; --bad: #b8312a; --warn: #8a6a00; --code: #eef1f4;
  --sans: "IBM Plex Sans", "Helvetica Neue", Arial, sans-serif; --mono: "IBM Plex Mono", Menlo, monospace;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {
  --bg: #121418; --panel: #1b1f26; --fg: #eceff4; --muted: #9aa3ad; --line: #2b313b;
  --accent: #58c4dd; --ok: #83c167; --bad: #fc6255; --warn: #f2c94c; --code: #0f1216; color-scheme: dark; } }
:root[data-theme="dark"] {
  --bg: #121418; --panel: #1b1f26; --fg: #eceff4; --muted: #9aa3ad; --line: #2b313b;
  --accent: #58c4dd; --ok: #83c167; --bad: #fc6255; --warn: #f2c94c; --code: #0f1216; color-scheme: dark; }
body { background: var(--bg); color: var(--fg); font-family: var(--sans); font-size: 17px; line-height: 1.55;
  padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); }
main { max-width: 1060px; margin: 0 auto; padding-block: 32px 64px; display: grid; gap: 28px; }
header { display: grid; gap: 8px; }
.eyebrow { font-size: 13px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); }
h1 { font-size: clamp(24px, 4vw, 34px); line-height: 1.2; margin: 0; text-wrap: balance; }
h2 { font-size: 20px; margin: 0 0 12px; }
.meta { display: flex; flex-wrap: wrap; gap: 8px 16px; color: var(--muted); font-size: 15px; }
.meta code, td code, .refs code { font-family: var(--mono); font-size: 14px; }
.chip { display: inline-block; padding: 1px 10px; border-radius: 999px; border: 1px solid var(--line); font-size: 14px; }
.chip.ok { color: var(--ok); border-color: currentColor; } .chip.bad { color: var(--bad); border-color: currentColor; }
.chip.warn { color: var(--warn); border-color: currentColor; }
video { width: 100%; aspect-ratio: 16 / 9; background: #000; border-radius: 10px; display: block; }
.chapters { display: flex; flex-wrap: wrap; gap: 8px; }
.chapters button { font: inherit; font-size: 15px; color: var(--fg); background: var(--panel); border: 1px solid var(--line);
  border-radius: 8px; padding: 6px 12px; cursor: pointer; display: flex; gap: 8px; align-items: baseline; }
.chapters button:hover, .chapters button:focus-visible { border-color: var(--accent); outline: none; }
.chapters button span { color: var(--muted); font-family: var(--mono); font-size: 13px; }
section.card { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 20px; min-width: 0; }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-size: 15px; }
th, td { text-align: left; padding: 10px 8px; border-top: 1px solid var(--line); vertical-align: top; }
th { color: var(--muted); font-weight: 500; border-top: none; }
details { margin-top: 6px; } summary { cursor: pointer; color: var(--accent); font-size: 14px; }
pre { background: var(--code); border-radius: 8px; padding: 12px; overflow-x: auto; font-family: var(--mono); font-size: 13px; line-height: 1.45; margin: 8px 0 0; }
.issues { margin: 8px 0 0; padding-left: 20px; }
.refs { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
a { color: var(--accent); }
.note { color: var(--muted); font-size: 15px; margin: 0; }
"""


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", required=True, type=Path)
    args = parser.parse_args()
    work = args.work
    pr = load(work / "pr.json")
    board = load(work / "storyboard.resolved.json")
    timeline = load(work / "timeline.json")
    manifest_path = work / "evidence" / "manifest.json"
    manifest = load(manifest_path) if manifest_path.exists() else {"items": []}
    check_path = work / "crosscheck.json"
    check = load(check_path) if check_path.exists() else None

    repo, number = pr["repo"], pr["number"]
    name = repo.split("/")[-1]
    head, base = pr["evidence_head"], pr["evidence_base"]
    if timeline.get("checked") and check:
        verdict = f'<span class="chip ok">Fact-checked by {esc(check["reviewer"].title())}</span>'
    else:
        verdict = '<span class="chip warn">Not fact-checked</span>'

    chapters = "".join(
        f'<button type="button" data-t="{b["start"]}"><span>{mmss(b["start"])}</span>{esc(b["chapter"])}</button>'
        for b in timeline["beats"])

    rows = []
    for item in manifest["items"]:
        def side(res: dict) -> str:
            ok = res["exit"] == 0
            label = "pass" if ok else ("timeout" if res["exit"] is None else "fail")
            return f'<span class="chip {"ok" if ok else "bad"}">{label}</span> <code>{res["sha"][:7]}</code>'
        overlay = "<br><span class='note'>Base run uses the new test files from head.</span>" if item.get("overlay_from_head") else ""
        status_cls = "ok" if item["status"] == "confirmed" else "bad"
        outputs = "".join(f"<details><summary>{s} output (last lines)</summary><pre>{esc(chr(10).join(item[s]['tail']))}</pre></details>"
                          for s in ("base", "head"))
        rows.append(f'<tr><td><code>{esc(item["id"])}</code></td><td>{esc(item["claim"])}{overlay}'
                    f'<pre>$ {esc(item["command"])}</pre>{outputs}</td><td>{side(item["base"])}</td><td>{side(item["head"])}</td>'
                    f'<td><span class="chip {status_cls}">{esc(item["status"])}</span></td></tr>')
    evidence_html = (
        '<section class="card"><h2>Evidence: same command on base and head</h2><div class="scroll"><table>'
        '<thead><tr><th>ID</th><th>Claim and command</th><th>Base</th><th>Head</th><th>Status</th></tr></thead>'
        f'<tbody>{"".join(rows)}</tbody></table></div></section>') if rows else (
        '<section class="card"><h2>Evidence</h2><p class="note">This PR has no runnable evidence. '
        'The video only describes the diff.</p></section>')

    refs = []
    seen = set()
    for beat in board["beats"]:
        candidates = list(beat.get("resolved_refs", []))
        if beat["scene"]["type"] == "code" and beat["scene"].get("resolved"):
            candidates.append(beat["scene"]["resolved"])
        for ref in candidates:
            key = (ref["path"], ref["start"], ref["end"], ref["sha"])
            if key in seen:
                continue
            seen.add(key)
            url = f'https://github.com/{repo}/blob/{ref["sha"]}/{ref["path"]}#L{ref["start"]}-L{ref["end"]}'
            refs.append(f'<li><a href="{esc(url)}"><code>{esc(ref["path"])}:{ref["start"]}–{ref["end"]}</code></a> '
                        f'<span class="note">{esc(ref["side"])} {ref["sha"][:7]}</span></li>')
    refs_html = f'<section class="card"><h2>Code shown in the video</h2><ul class="refs">{"".join(refs)}</ul></section>' if refs else ""

    check_html = ""
    if check:
        issues = "".join(f'<li><strong>{esc(i["severity"])}</strong> · {esc(i["beat"])}: {esc(i["problem"])}</li>' for i in check["issues"])
        check_html = (f'<section class="card"><h2>Fact-check</h2><p class="note">{esc(check["summary"])}</p>'
                      f'{"<ul class=issues>" + issues + "</ul>" if issues else ""}</section>')

    made = dt.date.today().isoformat()
    cues = []
    vtt = (work / "out" / "captions.vtt").read_text(encoding="utf-8").split("\n\n")
    def secs(stamp: str) -> float:
        h, m, rest = stamp.split(":")
        return int(h) * 3600 + int(m) * 60 + float(rest)
    for block in vtt[1:]:
        lines = [line for line in block.strip().split("\n") if line]
        if len(lines) >= 3 and "-->" in lines[1]:
            a, b = (x.strip() for x in lines[1].split("-->"))
            cues.append([round(secs(a), 3), round(secs(b), 3), " ".join(lines[2:])])
    cues_json = json.dumps(cues, ensure_ascii=False).replace("</", "<\\/")
    doc = f"""<title>{esc(name)} #{number} explained</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&display=swap">
<style>{CSS}</style>
<main>
  <header>
    <div class="eyebrow">Pull request explainer · {esc(repo)} #{number}</div>
    <h1>{esc(pr["title"])}</h1>
    <div class="meta">
      <span>{esc(board["kind"])}</span>
      <span>base <code>{base[:7]}</code> → head <code>{head[:7]}</code></span>
      <span>{timeline["total"]:.0f} s</span>
      {verdict}
      <a href="{esc(pr["url"])}">Open the PR</a>
    </div>
  </header>
  <video id="v" controls preload="metadata" playsinline poster="poster.jpg" src="video.mp4"></video>
  <nav class="chapters" aria-label="Chapters">{chapters}</nav>
  <p class="note">Made on {made} for head <code>{head[:7]}</code>. A later commit on the PR makes this video stale.</p>
  {evidence_html}
  {check_html}
  {refs_html}
</main>
<script>
const v = document.getElementById("v");
// Captions are embedded: artifact hosting does not serve .vtt files.
const cues = {cues_json};
const track = v.addTextTrack("captions", "English", "en");
cues.forEach(([a, b, text]) => track.addCue(new VTTCue(a, b, text)));
track.mode = "showing";
document.querySelectorAll(".chapters button").forEach(b => b.addEventListener("click", () => {{
  v.currentTime = Number(b.dataset.t);
  v.play().catch(() => {{}});
}}));
</script>
"""
    (work / "out" / "index.html").write_text(doc, encoding="utf-8")
    print(f"page: {work / 'out' / 'index.html'} (title: {name} #{number} explained)")


if __name__ == "__main__":
    main()
