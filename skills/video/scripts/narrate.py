"""Generate the English narration (local Kokoro TTS), the beat timeline and the captions.

Usage: narrate.py --work DIR [--voice am_fenrir] [--speed 1.0] [--allow-unchecked]

Requires crosscheck.json with verdict "pass" for the same head commit, unless
--allow-unchecked is given (the page then shows "not fact-checked").
Writes audio/<beat>.wav, timeline.json and out/captions.vtt.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

from common import CACHE_DIR, LEAD_S, beat_durations, load, save

MODEL_DIR = CACHE_DIR / "kokoro"


def vtt_time(t: float) -> str:
    h, rem = divmod(t, 3600)
    m, s = divmod(rem, 60)
    return f"{int(h):02d}:{int(m):02d}:{s:06.3f}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", required=True, type=Path)
    parser.add_argument("--voice")
    parser.add_argument("--speed", type=float)
    parser.add_argument("--allow-unchecked", action="store_true")
    args = parser.parse_args()
    work = args.work

    board = load(work / "storyboard.resolved.json")
    check_path = work / "crosscheck.json"
    checked = False
    if check_path.exists():
        check = load(check_path)
        checked = check.get("verdict") == "pass" and check.get("head_sha") == board["head_sha"]
    if not checked and not args.allow_unchecked:
        sys.exit("crosscheck.json is missing, failed or stale; run crosscheck.py (or pass --allow-unchecked)")

    import soundfile as sf
    from kokoro_onnx import Kokoro

    voice = args.voice or board.get("voice") or "am_fenrir"
    speed = args.speed or board.get("speed") or 1.0
    lang = board.get("lang") or ("fr-fr" if voice.startswith("ff_") else "en-us")
    kokoro = Kokoro(str(MODEL_DIR / "kokoro-v1.0.onnx"), str(MODEL_DIR / "voices-v1.0.bin"))
    audio_dir = work / "audio"
    audio_dir.mkdir(exist_ok=True)
    lengths: dict[str, float] = {}
    for beat in board["beats"]:
        samples, rate = kokoro.create(beat["narration"], voice=voice, speed=speed, lang=lang)
        sf.write(audio_dir / f"{beat['id']}.wav", samples, rate)
        lengths[beat["id"]] = round(len(samples) / rate, 3)
        print(f"{beat['id']:10s} {lengths[beat['id']]:6.2f} s")

    plan = beat_durations(board["beats"], lengths)
    beats_out, cues = [], []
    for beat, (bid, start, duration) in zip(board["beats"], plan):
        spoken = lengths[bid]
        beats_out.append({"id": bid, "chapter": beat["chapter"], "start": start, "duration": duration,
                          "audio": f"audio/{bid}.wav", "audio_start": round(start + LEAD_S, 3), "audio_s": spoken})
        sentences = [s for s in re.split(r"(?<=[.!?])\s+", beat["narration"].strip()) if s]
        total = sum(len(s) for s in sentences) or 1
        t = start + LEAD_S
        for sentence in sentences:
            span = spoken * len(sentence) / total
            cues.append((t, t + span, sentence))
            t += span
    total = round(sum(d for _, _, d in plan), 3)
    save(work / "timeline.json", {"voice": voice, "speed": speed, "checked": checked, "total": total, "beats": beats_out})

    out = work / "out"
    out.mkdir(exist_ok=True)
    lines = ["WEBVTT", ""]
    for i, (a, b, text) in enumerate(cues, 1):
        lines += [str(i), f"{vtt_time(a)} --> {vtt_time(b)}", text, ""]
    (out / "captions.vtt").write_text("\n".join(lines), encoding="utf-8")
    print(f"total {total:.1f} s, voice {voice}, fact-checked: {checked}")


if __name__ == "__main__":
    main()
