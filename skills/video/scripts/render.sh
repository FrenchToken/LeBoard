#!/usr/bin/env bash
# Render hf/index.html to out/video.mp4, then extract one check frame per beat.
# Usage: render.sh WORK_DIR
# The check frames (out/frames/*.png) are for the agent's visual review before publishing.
set -euo pipefail

work="$(cd "${1:?usage: render.sh WORK_DIR}" && pwd)"
hf_version="0.8.157"
export HYPERFRAMES_SKIP_SKILLS=1 DO_NOT_TRACK=1 HYPERFRAMES_NO_TELEMETRY=1 HYPERFRAMES_NO_UPDATE_CHECK=1

mkdir -p "$work/out/frames"
rm -f "$work/out/frames/"*.png
(cd "$work/hf" && npx -y "hyperframes@$hf_version" lint >"$work/out/lint.txt" 2>&1) || {
  cat "$work/out/lint.txt"
  echo "hyperframes lint reported errors" >&2
  exit 1
}
(cd "$work/hf" && npx -y "hyperframes@$hf_version" render -o "$work/out/video.mp4" --crf 28 --quiet >"$work/out/render.log" 2>&1) || {
  tail -40 "$work/out/render.log"
  exit 1
}

# Keep the file under the 15 MB artifact limit.
size=$(stat -f %z "$work/out/video.mp4" 2>/dev/null || stat -c %s "$work/out/video.mp4")
if [ "$size" -gt 14500000 ]; then
  ffmpeg -v error -y -i "$work/out/video.mp4" -c:v libx264 -crf 32 -preset slow -pix_fmt yuv420p \
    -c:a aac -b:a 96k -movflags +faststart "$work/out/video.small.mp4"
  mv "$work/out/video.small.mp4" "$work/out/video.mp4"
fi

python3 - "$work" <<'PY'
import json, subprocess, sys
from pathlib import Path
work = Path(sys.argv[1])
timeline = json.loads((work / "timeline.json").read_text())
for i, beat in enumerate(timeline["beats"]):
    t = beat["start"] + beat["duration"] * 0.8
    out = work / "out" / "frames" / f"{i:02d}-{beat['id']}.png"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", str(work / "out" / "video.mp4"),
                    "-frames:v", "1", "-vf", "scale=960:-1", str(out)], check=True)
first = timeline["beats"][0]
subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{first['start'] + first['duration'] * 0.8:.2f}",
                "-i", str(work / "out" / "video.mp4"), "-frames:v", "1", "-vf", "scale=1280:-1", "-q:v", "4",
                str(work / "out" / "poster.jpg")], check=True)
probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration,size", "-of", "json",
                        str(work / "out" / "video.mp4")], capture_output=True, text=True, check=True)
fmt = json.loads(probe.stdout)["format"]
print(f"video.mp4: {float(fmt['duration']):.1f} s, {int(fmt['size']) / 1e6:.1f} MB; check frames in {work / 'out' / 'frames'}")
PY
