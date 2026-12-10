"""Build all eight offline examples. Writes only .work/ beside this script.

Run with the repository's .venv/bin/python. Existing local Kokoro models are required.
--check also runs the existing video lint and replay-frames commands for every page.
--reuse-voice keeps measured timing and audio when only drawings changed.
"""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ENGINE = HERE.parent
ROOT = HERE.parents[4]
cli = ROOT / "video"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("names", nargs="*", default=[])
parser.add_argument("--check", action="store_true")
parser.add_argument("--reuse-voice", action="store_true")
args = parser.parse_args()
names = args.names or ["rooms", "path", "amount", "loop", "transform", "zoom-levels", "compare", "real-artifact"]
results = []
for name in names:
    page = ENGINE / "starter.html" if name == "rooms" else HERE / f"{name}.html"
    narration = ENGINE / "starter.narration.json" if name == "rooms" else HERE / f"{name}.narration.json"
    if not page.is_file() or not narration.is_file():
        parser.error(f"unknown example {name}")
    work = HERE / ".work" / name
    replay, out = work / "replay", work / "out"
    replay.mkdir(parents=True, exist_ok=True)
    out.mkdir(exist_ok=True)
    voice_current = ((replay / "narration.json").exists()
                     and (replay / "narration.json").read_bytes() == narration.read_bytes()
                     and (replay / "timing.json").exists() and (out / "narration.mp3").exists())
    shutil.copyfile(page, replay / "page.html")
    shutil.copyfile(narration, replay / "narration.json")
    def run(label, command):
        result = subprocess.run([str(v) for v in command], capture_output=True, text=True)
        (work / f"{label}.log").write_text(result.stdout + result.stderr)
        results.append({"example": name, "check": label, "exit": result.returncode})
        print(f"{name}: {label}: {'PASS' if result.returncode == 0 else 'FAIL'}", flush=True)
        return result.returncode == 0
    if not args.reuse_voice or not voice_current:
        if not run("voice", [sys.executable, ENGINE.parent / "tts.py", replay, out]):
            continue
        if not run("audio", ["ffmpeg", "-v", "error", "-y", "-i", replay / "narration.wav",
                             "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-c:a", "libmp3lame", "-q:a", "4", out / "narration.mp3"]):
            continue
    if not run("bundle", [sys.executable, ENGINE.parent / "inject.py", replay, out]):
        continue
    if args.check:
        run("lint", [cli, "lint", work])
        run("frames", [cli, "replay-frames", work])
(HERE / ".work" / "results.json").write_text(json.dumps(results, indent=2) + "\n")
sys.exit(1 if any(r["exit"] for r in results) else 0)
