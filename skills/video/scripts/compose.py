"""Build the HyperFrames project (hf/index.html) from the resolved storyboard and timeline.

Usage: compose.py --work DIR

Each beat becomes one timed <section> with a scene from the kit (title, flow, code,
diff, evidence, compare, points, video, recap) and one <audio> clip with its
narration. All motion is one paused GSAP timeline, so frames are deterministic.
Code, diff and evidence scenes only show content resolved from git, diff.patch and
the evidence manifest by check_storyboard.py.
"""

from __future__ import annotations

import argparse
import html
import json
import math
import shutil
from pathlib import Path

from common import CACHE_DIR, SKILL_DIR, load

W, H = 1920, 1080
GSAP = CACHE_DIR / "gsap" / "3.14.2" / "gsap.min.js"
MARKS = {"ok": "✓", "bad": "✗", "new": "★", "neutral": "•", "removed": "–"}
COLORS = {"neutral": "var(--blue)", "ok": "var(--green)", "bad": "var(--red)", "new": "var(--yellow)", "removed": "var(--grey)"}


def esc(text) -> str:
    return html.escape(str(text), quote=True)


class Scene:
    """Collect the markup and the timeline tweens of one beat."""

    def __init__(self, index: int, start: float, duration: float):
        self.p = f"s{index}"
        self.start, self.duration = start, duration
        self.parts: list[str] = []
        self.tweens: list[str] = []

    def t(self, frac: float) -> float:
        """Absolute time at a fraction of the reveal window (first 70% of the beat)."""
        window = max(1.0, min(self.duration * 0.7, self.duration - 1.0))
        return round(self.start + 0.35 + frac * window, 3)

    def show(self, sel: str, at: float, dur: float = 0.6, y: float = 12, scale: float = 1) -> None:
        """Fade in from a small offset; fromTo keeps GSAP the only owner of the transform."""
        self.tweens.append(f'tl.fromTo("{sel}", {{opacity: 0, y: {y}, scale: {scale}}}, '
                           f'{{opacity: 1, y: 0, scale: 1, duration: {dur}, ease: "power2.out"}}, {at});')

    def raw(self, js: str) -> None:
        self.tweens.append(js)


def scene_title(s: Scene, sc: dict, board: dict) -> None:
    s.parts.append(f'<div class="t-badge" id="{s.p}-b">{esc(board["kind"])}</div>')
    s.parts.append(f'<div class="t-title" id="{s.p}-t">{esc(sc["title"])}</div>')
    if sc.get("subtitle"):
        s.parts.append(f'<div class="t-sub" id="{s.p}-s">{esc(sc["subtitle"])}</div>')
        s.show(f"#{s.p}-s", s.t(0.35), 0.8, y=24)
    s.show(f"#{s.p}-b", s.t(0.0), y=16)
    s.show(f"#{s.p}-t", s.t(0.08), 0.9, y=24)


def layout_nodes(n: int) -> list[tuple[float, float, float, float]]:
    rows = 1 if n <= 4 else 2
    per_row = math.ceil(n / rows)
    gap = 130
    width = min(380, (1680 - (per_row - 1) * gap) / per_row)
    height = 170
    boxes = []
    for i in range(n):
        row, col = divmod(i, per_row)
        in_row = per_row if row < rows - 1 else n - per_row * (rows - 1)
        total = in_row * width + (in_row - 1) * gap
        x = (W - total) / 2 + col * (width + gap)
        y = (H / 2 - height / 2 + 20) if rows == 1 else (330 + row * 300)
        boxes.append((x, y, width, height))
    return boxes


def scene_flow(s: Scene, sc: dict) -> None:
    nodes = sc["nodes"]
    boxes = layout_nodes(len(nodes))
    pos = {}
    for i, (node, (x, y, w, h)) in enumerate(zip(nodes, boxes)):
        state = node.get("state", "neutral")
        pos[node["id"]] = (x, y, w, h)
        note = f'<div class="note">{esc(node["note"])}</div>' if node.get("note") else ""
        s.parts.append(f'<div class="node {state}" id="{s.p}-n{i}" style="left:{x:.0f}px;top:{y:.0f}px;width:{w:.0f}px;height:{h}px">'
                       f'<div class="label">{esc(node["label"])}</div>{note}</div>')
    edges = sc.get("edges", [])
    svg = [f'<svg class="edges" viewBox="0 0 {W} {H}"><defs>']
    for state, color in COLORS.items():
        svg.append(f'<marker id="{s.p}-m-{state}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">'
                   f'<path d="M0,0 L10,5 L0,10 z" style="fill:{color};stroke:none"/></marker>')
    svg.append("</defs>")
    for j, edge in enumerate(edges):
        ax, ay, aw, ah = pos[edge["from"]]
        bx, by, bw, bh = pos[edge["to"]]
        acx, acy, bcx, bcy = ax + aw / 2, ay + ah / 2, bx + bw / 2, by + bh / 2
        if abs(acy - bcy) < 1:  # same row: horizontal arrow between facing sides
            x1, x2 = (ax + aw + 14, bx - 14) if bcx > acx else (ax - 14, bx + bw + 14)
            d, lx, ly = f"M{x1:.0f},{acy:.0f} L{x2:.0f},{bcy:.0f}", (x1 + x2) / 2, acy - 20
        else:  # different rows: vertical-ish curve
            y1, y2 = (ay + ah + 14, by - 14) if bcy > acy else (ay - 14, by + bh + 14)
            d = f"M{acx:.0f},{y1:.0f} C{acx:.0f},{(y1 + y2) / 2:.0f} {bcx:.0f},{(y1 + y2) / 2:.0f} {bcx:.0f},{y2:.0f}"
            lx, ly = (acx + bcx) / 2 + 16, (y1 + y2) / 2
        state = edge.get("state", "neutral")
        length = math.hypot(x2 - x1, bcy - acy) if abs(acy - bcy) < 1 else math.hypot(bcx - acx, y2 - y1) * 1.3
        dash = "stroke-dasharray:14 10;" if state == "removed" else f"stroke-dasharray:{length:.0f};stroke-dashoffset:{length:.0f};"
        svg.append(f'<path id="{s.p}-e{j}" d="{d}" style="stroke:{COLORS[state]};{dash}opacity:0" marker-end="url(#{s.p}-m-{state})"/>')
        if edge.get("label"):
            svg.append(f'<text id="{s.p}-el{j}" x="{lx:.0f}" y="{ly:.0f}" text-anchor="middle" style="opacity:0">{esc(edge["label"])}</text>')
    svg.append("</svg>")
    s.parts.insert(0, "".join(svg))
    # Reveal each node, then every edge whose two ends are visible.
    order, shown, drawn = [], set(), set()
    for i, node in enumerate(nodes):
        order.append(("n", i))
        shown.add(node["id"])
        for j, edge in enumerate(edges):
            if j not in drawn and edge["from"] in shown and edge["to"] in shown:
                order.append(("e", j))
                drawn.add(j)
    for k, (kind, i) in enumerate(order):
        at = s.t(k / max(1, len(order)))
        if kind == "n":
            s.show(f"#{s.p}-n{i}", at, 0.55, y=0, scale=0.85)
            continue
        s.raw(f'tl.to("#{s.p}-e{i}", {{opacity: 1, strokeDashoffset: 0, duration: 0.8, ease: "power1.inOut"}}, {at});')
        if edges[i].get("label"):
            s.raw(f'tl.to("#{s.p}-el{i}", {{opacity: 1, duration: 0.4}}, {round(at + 0.5, 3)});')
    for i, node in enumerate(nodes):
        if node.get("state") in ("bad", "new"):
            s.raw(f'tl.to("#{s.p}-n{i}", {{scale: 1.06, duration: 0.35, yoyo: true, repeat: 1, ease: "sine.inOut"}}, {s.t(1.0)});')
    if sc.get("caption"):
        s.parts.append(f'<div class="caption" id="{s.p}-c">{esc(sc["caption"])}</div>')
        s.show(f"#{s.p}-c", s.t(1.0))


def code_rows(s: Scene, rows: list[tuple[str, str, str]], head: str, font: int, line_h: int, highlight: set[int]) -> None:
    out = [f'<div class="panel" id="{s.p}-p"><div class="head">{esc(head)}</div>']
    for i, (no, text, cls) in enumerate(rows):
        lit = " lit" if no.isdigit() and int(no) in highlight else ""
        out.append(f'<div class="row {cls}{lit}" id="{s.p}-r{i}" style="font-size:{font}px;line-height:{line_h}px">'
                   f'<span class="no">{esc(no)}</span><span class="txt">{esc(text) or " "}</span></div>')
    out.append("</div>")
    s.parts.append("".join(out))
    s.show(f"#{s.p}-p", s.t(0.0), 0.5)
    for i in range(len(rows)):
        s.raw(f'tl.to("#{s.p}-r{i}", {{opacity: 1, duration: 0.25}}, {s.t(0.05 + 0.55 * i / max(1, len(rows)))});')
    lit_rows = [i for i, (no, _, cls) in enumerate(rows) if (no.isdigit() and int(no) in highlight) or cls == "add"]
    for i in lit_rows:
        s.raw(f'tl.fromTo("#{s.p}-r{i}", {{backgroundColor: "rgba(242,201,76,0.0)"}}, {{backgroundColor: "rgba(242,201,76,0.22)", duration: 0.5, yoyo: true, repeat: 1}}, {s.t(0.8)});')


def size_for(n: int) -> tuple[int, int]:
    return (30, 44) if n <= 14 else (25, 36) if n <= 19 else (21, 30)


def scene_code(s: Scene, sc: dict) -> None:
    ref = sc["resolved"]
    rows = [(str(ref["start"] + i), line, "") for i, line in enumerate(ref["lines"])]
    font, lh = size_for(len(rows))
    head = f'{ref["path"]}  ·  {ref["side"]} {ref["sha"][:7]}  ·  lines {ref["start"]}–{ref["end"]}'
    code_rows(s, rows, head, font, lh, set(sc.get("highlight", [])))
    if sc.get("caption"):
        s.parts.append(f'<div class="caption" id="{s.p}-c" style="bottom:70px">{esc(sc["caption"])}</div>')
        s.show(f"#{s.p}-c", s.t(0.9))


def scene_diff(s: Scene, sc: dict) -> None:
    res = sc["resolved"]
    rows = [("", res["header"], "hunk")]
    for line in res["lines"]:
        cls = "add" if line.startswith("+") else "del" if line.startswith("-") else ""
        rows.append(("+" if cls == "add" else "−" if cls == "del" else "", line[1:] if line[:1] in "+- " else line, cls))
    if res.get("truncated"):
        rows.append(("", "…", ""))
    font, lh = size_for(len(rows))
    code_rows(s, rows, f'{res["file"]}  ·  diff base → head {res["sha"][:7]}', font, lh, set())
    if sc.get("caption"):
        s.parts.append(f'<div class="caption" id="{s.p}-c" style="bottom:70px">{esc(sc["caption"])}</div>')
        s.show(f"#{s.p}-c", s.t(0.9))


def scene_evidence(s: Scene, sc: dict) -> None:
    item = sc["resolved"]
    s.parts.append(f'<div class="claim" id="{s.p}-q">{esc(sc.get("caption") or item["claim"])}</div>')
    s.show(f"#{s.p}-q", s.t(0.0))
    for side, cls, label in (("base", "l", "Before"), ("head", "r", "After")):
        res = item[side]
        note = " + new test from head" if side == "base" and item.get("overlay_from_head") else ""
        tail = "\n".join(res.get("key_lines") or res["tail"][-14:])
        ok = res["exit"] == 0
        s.parts.append(
            f'<div class="term {cls}" id="{s.p}-{side}"><div class="who">{label} · {side} {res["sha"][:7]}{esc(note)}</div>'
            f'<div class="cmd">$ {esc(item["command"])}</div><div class="out">{esc(tail)}</div></div>'
            f'<div class="status {cls} {"pass" if ok else "fail"}" id="{s.p}-{side}-x">'
            f'{"PASS" if ok else "FAIL"} · exit {res["exit"] if res["exit"] is not None else "timeout"}</div>')
    s.show(f"#{s.p}-base", s.t(0.1), 0.6)
    s.show(f"#{s.p}-base-x", s.t(0.35), 0.4)
    s.show(f"#{s.p}-head", s.t(0.5), 0.6)
    s.show(f"#{s.p}-head-x", s.t(0.75), 0.4)
    s.parts.append(f'<div class="verdict" id="{s.p}-v">Evidence {esc(item["id"])}: {esc(item["status"])} · expected base {esc(item["expect"]["base"])}, head {esc(item["expect"]["head"])}</div>')
    s.show(f"#{s.p}-v", s.t(0.95))


def scene_compare(s: Scene, sc: dict) -> None:
    k = 0
    total = len(sc["before"].get("points", [])) + len(sc["after"].get("points", [])) + 2
    for side, cls, mark in (("before", "l", "bad"), ("after", "r", "ok")):
        col = sc[side]
        items = "".join(f'<div class="item" id="{s.p}-{cls}{i}"><span class="mark {mark}">{MARKS[mark]}</span><span>{esc(p)}</span></div>'
                        for i, p in enumerate(col.get("points", [])))
        s.parts.append(f'<div class="col {cls}"><h2 id="{s.p}-{cls}h">{esc(col.get("title", side.title()))}</h2>{items}</div>')
        s.show(f"#{s.p}-{cls}h", s.t(k / total)); k += 1
        for i in range(len(col.get("points", []))):
            s.show(f"#{s.p}-{cls}{i}", s.t(k / total)); k += 1


def scene_points(s: Scene, sc: dict, big: bool = False) -> None:
    items = sc["items"]
    norm = [it if isinstance(it, dict) else {"text": it, "state": "neutral"} for it in items]
    title = f'<h2 id="{s.p}-h">{esc(sc["title"])}</h2>' if sc.get("title") else ""
    body = "".join(f'<div class="item" id="{s.p}-i{i}" style="font-size:{44 if big else 38}px">'
                   f'<span class="mark {it.get("state", "neutral")}">{MARKS[it.get("state", "neutral")] if not big else i + 1}</span><span>{esc(it["text"])}</span></div>'
                   for i, it in enumerate(norm))
    s.parts.append(f'<div class="list">{title}{body}</div>')
    if title:
        s.show(f"#{s.p}-h", s.t(0.0))
    for i in range(len(norm)):
        s.show(f"#{s.p}-i{i}", s.t((i + 1) / (len(norm) + 1)))


def scene_video(s: Scene, sc: dict, media_name: str) -> None:
    s.parts.append(f'<video class="clip vid" id="{s.p}-v" src="media/{esc(media_name)}" muted playsinline '
                   f'data-start="{s.start}" data-duration="{s.duration}" data-track-index="2"></video>')
    if sc.get("caption"):
        s.parts.append(f'<div class="caption" id="{s.p}-c" style="bottom:70px">{esc(sc["caption"])}</div>')
        s.show(f"#{s.p}-c", s.t(0.1))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", required=True, type=Path)
    args = parser.parse_args()
    work = args.work
    board = load(work / "storyboard.resolved.json")
    timeline = load(work / "timeline.json")
    hf = work / "hf"
    if hf.exists():
        shutil.rmtree(hf)
    (hf / "audio").mkdir(parents=True)
    (hf / "media").mkdir()
    shutil.copy(GSAP, hf / "gsap.min.js")
    shutil.copy(SKILL_DIR / "kit" / "theme.css", hf / "theme.css")

    sections, audio, tweens = [], [], []
    for i, (beat, tb) in enumerate(zip(board["beats"], timeline["beats"])):
        s = Scene(i, tb["start"], tb["duration"])
        sc = beat["scene"]
        kind = sc["type"]
        if kind == "title":
            scene_title(s, sc, board)
        elif kind == "flow":
            scene_flow(s, sc)
        elif kind == "code":
            scene_code(s, sc)
        elif kind == "diff":
            scene_diff(s, sc)
        elif kind == "evidence":
            scene_evidence(s, sc)
        elif kind == "compare":
            scene_compare(s, sc)
        elif kind in ("points", "recap"):
            scene_points(s, sc, big=kind == "recap")
        elif kind == "video":
            name = f"{beat['id']}{Path(sc['src']).suffix}"
            shutil.copy(work / sc["src"], hf / "media" / name)
            scene_video(s, sc, name)
        chapter = f'<div class="chapter" id="{s.p}-ch">{esc(beat["chapter"])}</div>'
        hyp = '<div class="hyp">Hypothesis</div>' if beat.get("hypothesis") else ""
        sections.append(f'<section class="clip scene" id="{s.p}" data-start="{tb["start"]}" data-duration="{tb["duration"]}" '
                        f'data-track-index="0">{chapter}{hyp}{"".join(s.parts)}</section>')
        tweens.append(f'tl.to("#{s.p}-ch", {{opacity: 1, duration: 0.5}}, {tb["start"] + 0.1});')
        tweens += s.tweens
        shutil.copy(work / tb["audio"], hf / "audio" / f"{beat['id']}.wav")
        audio.append(f'<audio class="clip" id="a-{beat["id"]}" src="audio/{beat["id"]}.wav" data-start="{tb["audio_start"]}" '
                     f'data-duration="{tb["audio_s"]}" data-track-index="1" data-volume="1"></audio>')

    total = timeline["total"]
    pr_ref = esc(board["pr"])
    doc = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width={W}, height={H}" />
<script src="gsap.min.js"></script>
<link rel="stylesheet" href="theme.css" />
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="{total}" data-width="{W}" data-height="{H}">
<div class="chrome-ref clip" id="ref" data-start="0" data-duration="{total}" data-track-index="3">{pr_ref}</div>
<div class="progress clip" id="progress" data-start="0" data-duration="{total}" data-track-index="4"></div>
{chr(10).join(sections)}
{chr(10).join(audio)}
</div>
<script>
window.__timelines = window.__timelines || {{}};
const tl = gsap.timeline({{ paused: true }});
tl.fromTo("#progress", {{ width: 0 }}, {{ width: {W}, duration: {total}, ease: "none" }}, 0);
{chr(10).join(t for t in tweens if t)}
window.__timelines["main"] = tl;
</script>
</body>
</html>
"""
    (hf / "index.html").write_text(doc, encoding="utf-8")
    (hf / "hyperframes.json").write_text(json.dumps({"paths": {"assets": "media"}}, indent=2))
    (hf / "meta.json").write_text(json.dumps({"id": board["pr"].replace("/", "-").replace("#", "-pr-"), "name": board["title"]}, indent=2))
    print(f"composed {len(sections)} scenes, {total:.1f} s -> {hf / 'index.html'}")


if __name__ == "__main__":
    main()
