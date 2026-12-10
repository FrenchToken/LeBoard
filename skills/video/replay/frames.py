"""Extract the review frames and the poster from OUT_DIR/video.mp4.

Usage: frames.py REPLAY_DIR OUT_DIR [POSTER_BEAT_ID]
Writes OUT_DIR/frames/NN-<beat id>-<time>s.png: for every beat, the middle of its speech and the
end of the beat, plus the moments the beat names in narration.json ("frames": ["cue:save+0.4", 2.5]),
so events in the middle of a beat reach the reviewer and the newcomer test. A named moment uses the
syntax of `video replay-frames`: seconds (counted from the beat's start), cue:NAME[+-DT] or
beat:ID[@FRACTION][+-DT]. NN counts the frames through the video. Writes OUT_DIR/poster.jpg from
the end of POSTER_BEAT_ID (default: the beat marked "poster": true in narration.json, else the
middle beat). Look at every frame.
"""

import json
import re
import subprocess
import sys
from pathlib import Path

SPEC = re.compile(r"(cue|beat):([A-Za-z0-9_]+)(?:@([0-9.]+))?([+-][0-9.]+)?")


def moment(spec, timing, beat=None):
    """Seconds for one frame spec. A bare number is absolute, or counts from `beat`'s start when given."""
    base = beat["start"] if beat else 0.0
    m = SPEC.fullmatch(spec.strip()) if isinstance(spec, str) else None
    if m is None:
        try:
            t = float(spec) + base
        except (TypeError, ValueError):
            raise ValueError(f"cannot read frame time {spec!r} (use 12.5, cue:NAME+0.4 or beat:ID@0.6)") from None
    else:
        kind, name, frac, dt = m.groups()
        if kind == "cue":
            if name not in timing["cues"]:
                raise ValueError(f"no cue '{name}' in timing.json (cues: {', '.join(sorted(timing['cues']))})")
            t = timing["cues"][name]
        else:
            beats = {b["id"]: b for b in timing["beats"]}
            if name not in beats:
                raise ValueError(f"no beat '{name}' (beats: {', '.join(beats)})")
            b = beats[name]
            t = b["start"] + float(frac) * (b["end"] - b["start"]) if frac else b["start"]
        t += float(dt or 0)
    return min(max(t, 0.0), timing["total"])


def named_moments(timing, narration):
    """The moments the beats name in narration.json ("frames"), as (beat, seconds) in beat order."""
    named = {b["id"]: b.get("frames", []) for b in narration.get("beats", [])}
    return [(b, moment(spec, timing, b)) for b in timing["beats"] for spec in named.get(b["id"], [])]


def beat_moments(timing, narration):
    """Every review frame as (beat, seconds): the two default moments of each beat and its named ones."""
    extras = named_moments(timing, narration)
    out = []
    for b in timing["beats"]:
        times = {round((b["start"] + b["speech_end"]) / 2, 1), round(b["end"] - 0.12, 1)}
        times.update(round(t, 1) for x, t in extras if x is b)
        out += [(b, t) for t in sorted(times)]
    return out


def main() -> None:
    replay, out = Path(sys.argv[1]), Path(sys.argv[2])
    timing = json.loads((replay / "timing.json").read_text())
    narration = json.loads((replay / "narration.json").read_text())
    beats = timing["beats"]
    video = out / "video.mp4"
    (out / "frames").mkdir(exist_ok=True)

    def grab(t: float, dest: Path, *extra: str) -> None:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", str(video), "-frames:v", "1",
                        *extra, str(dest)], check=True)

    for old in (out / "frames").glob("*.png"):
        old.unlink()
    frames = beat_moments(timing, narration)
    for i, (beat, t) in enumerate(frames, 1):
        grab(t, out / "frames" / f"{i:02d}-{beat['id']}-{t:.1f}s.png")

    marked = [b["id"] for b in narration["beats"] if b.get("poster")]
    wanted = sys.argv[3] if len(sys.argv) > 3 else (marked[0] if marked else None)
    poster = next((b for b in beats if b["id"] == wanted), None) or beats[len(beats) // 2]
    grab(poster["end"] - 0.12, out / "poster.jpg", "-vf", "scale=1280:-1", "-q:v", "3")
    print(f"{len(frames)} frames and poster ({poster['id']}) written in {out}")


if __name__ == "__main__":
    main()
