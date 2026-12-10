#!/usr/bin/env bash
# Build before-after.mp4 (side by side, same height) and after.mp4 from the recordings.
# Usage: side_by_side.sh DIR   (expects DIR/before.webm and DIR/after.webm)
# The shorter clip holds its last frame so both sides end together.
set -euo pipefail
dir="$(cd "${1:?usage: side_by_side.sh DIR}" && pwd)"
dur() { ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$1"; }

ffmpeg -v error -y -i "$dir/after.webm" -c:v libx264 -crf 24 -pix_fmt yuv420p -movflags +faststart -an "$dir/after.mp4"
if [ ! -f "$dir/before.webm" ]; then
  echo "after.mp4 only (no before.webm)"; exit 0
fi
b="$(dur "$dir/before.webm")"; a="$(dur "$dir/after.webm")"
pad_b="$(python3 -c "print(max(0, $a - $b))")"; pad_a="$(python3 -c "print(max(0, $b - $a))")"
ffmpeg -v error -y -i "$dir/before.webm" -i "$dir/after.webm" -filter_complex \
  "[0:v]scale=-2:720,tpad=stop_mode=clone:stop_duration=${pad_b},pad=iw+12:ih:0:0:color=0x121418[l];[1:v]scale=-2:720,tpad=stop_mode=clone:stop_duration=${pad_a}[r];[l][r]hstack=inputs=2,format=yuv420p[v]" \
  -map "[v]" -c:v libx264 -crf 24 -movflags +faststart "$dir/before-after.mp4"
echo "wrote $dir/before-after.mp4 and $dir/after.mp4"
