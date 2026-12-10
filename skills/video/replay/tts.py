"""Synthesize the narration locally with Kokoro and compute word-level cue times.

Usage: tts.py REPLAY_DIR OUT_DIR
Reads REPLAY_DIR/narration.json. Writes REPLAY_DIR/narration.wav and REPLAY_DIR/timing.json,
then OUT_DIR/narration.txt and OUT_DIR/captions.vtt.
A cue `{name}` sits just before the word that names an element; the page shows the element
when the voice starts that word (timing.json "cues").
"""

from __future__ import annotations

import os
import json
import re
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

CUE = re.compile(r"\{([a-z0-9_]+)\}")


def words_from_timings(timings):
    words, cur = [], None
    for x in timings:
        if x.phoneme.strip() == "":
            cur = None
            continue
        if cur is None:
            cur = [x.start, x.end]
            words.append(cur)
        else:
            cur[1] = x.end
    return words


def first_mismatch(kokoro, tokens, lang="en-us"):
    """First word where the phonemizer's word groups stop matching the text's words, with context."""
    try:
        for k in range(1, len(tokens) + 1):
            if len(kokoro.tokenizer.phonemize(" ".join(tokens[:k]), lang).split()) != k:
                i = k - 1
                before, after = " ".join(tokens[max(0, i - 3):i]), " ".join(tokens[i + 1:i + 4])
                return f'first mismatch at word {k} "{tokens[i]}": …{before} [{tokens[i]}] {after}…'
    except Exception as e:  # diagnosis only: never stop the synthesis
        return f"first mismatch not found ({e})"
    return "first mismatch not found (the line's groups differ only in context)"


def display(text: str, subs) -> str:
    # whole words and phrases only: "six" must not change inside "sixty", "the sixth" stays;
    # the spoken form matches in any case ("Fifteen" and "fifteen"), the shown form is kept as written
    for a, b in subs:
        text = re.sub(r"(?<!\w)" + re.escape(a) + r"(?!\w)", lambda _m, b=b: b, text, flags=re.IGNORECASE)
    return text


def vtt_time(t: float) -> str:
    h, rem = divmod(t, 3600)
    m, s = divmod(rem, 60)
    return f"{int(h):02d}:{int(m):02d}:{s:06.3f}"


def paced_audio(kokoro, lines, voice, speed, target_wpm, pause_s, lang="en-us"):
    """Measure first; recalibrate Kokoro speed without stretching audio or guessing cue times.

    The target includes line gaps and the post-reveal hold. Explicit target_wpm=null
    retains the caller's exact speed. Very short beats may not reach the target.
    """
    words = sum(len(CUE.sub("", line).split()) for line in lines)
    for attempt in range(3):
        clips = [kokoro.create_timed(CUE.sub("", line), voice=voice, speed=speed, lang=lang) for line in lines]
        speech_s = sum(len(audio) / sr for audio, sr, _ in clips)
        measured = 60 * words / (speech_s + pause_s)
        if not target_wpm or abs(measured - target_wpm) <= 5 or attempt == 2:
            return clips, speed
        desired_speech_s = 60 * words / target_wpm - pause_s
        if desired_speech_s <= 0:
            return clips, speed
        speed = min(1.5, max(.5, speed * speech_s / desired_speech_s))


def main() -> None:
    build, out = Path(sys.argv[1]), Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    cfg = json.loads((build / "narration.json").read_text())
    cfg = {"voice": "am_fenrir", "speed": 0.95, "target_wpm": 145, "lead_s": 0.6, "line_gap_s": 0.18,
           "beat_gap_s": 0.2, "tail_s": 0.6, "reveal_hold_s": 1.2, "display": [], **cfg}
    lang = cfg.get("lang") or ("fr-fr" if cfg["voice"].startswith("ff_") else "en-us")
    # A line is a string, or {"text": ..., "pause_before_s": s} to wait for a recorded action;
    # a beat may set "gap_before_s" instead of the global beat_gap_s.
    pauses = {}
    for bi, beat in enumerate(cfg["beats"]):
        for li, line in enumerate(beat["lines"]):
            if isinstance(line, dict):
                pauses[(bi, li)] = float(line.get("pause_before_s", cfg["line_gap_s"]))
                beat["lines"][li] = line["text"]
    model = Path(os.environ.get("PR_VIDEO_CACHE", Path.home() / ".cache/regie-video")) / "kokoro"
    kokoro = Kokoro(str(model / "kokoro-v1.0.onnx"), str(model / "voices-v1.0.bin"))
    rate = 24000
    chunks = [np.zeros(int(cfg["lead_s"] * rate), dtype=np.float32)]
    t = cfg["lead_s"]
    beats, captions, cues = [], [], {}
    total_words = 0
    for bi, beat in enumerate(cfg["beats"]):
        if bi > 0:
            gap = np.zeros(int(float(beat.get("gap_before_s", cfg["beat_gap_s"])) * rate), dtype=np.float32)
            chunks.append(gap)
            t += len(gap) / rate
        b_start = t
        beat_words = 0
        kind = beat.get("kind", "reveal")
        reveal = beat.get("reveal", kind == "reveal")
        hold = float(beat.get("hold_s", cfg["reveal_hold_s"] if reveal else 0))
        if not np.isfinite(hold) or hold < 0:
            raise ValueError(f"{beat['id']}: hold_s must be finite and non-negative")
        after = float(cfg["beats"][bi + 1].get("gap_before_s", cfg["beat_gap_s"])) if bi + 1 < len(cfg["beats"]) else cfg["tail_s"]
        pause_s = hold + after + sum(pauses.get((bi, li), cfg["line_gap_s"]) for li in range(1, len(beat["lines"])))
        clips, used_speed = paced_audio(kokoro, beat["lines"], cfg["voice"], cfg["speed"], cfg["target_wpm"], pause_s, lang=lang)
        for li, line in enumerate(beat["lines"]):
            if li > 0:
                gap = np.zeros(int(pauses.get((bi, li), cfg["line_gap_s"]) * rate), dtype=np.float32)
                chunks.append(gap)
                t += len(gap) / rate
            # Cue -> index of the next word.
            plain_tokens, cue_at = [], {}
            for tok in line.split():
                m = CUE.match(tok)
                while m:
                    cue_at[m.group(1)] = len(plain_tokens)
                    tok = tok[m.end():]
                    m = CUE.match(tok)
                if tok:
                    plain_tokens.append(tok)
            plain = " ".join(plain_tokens)
            total_words += len(plain_tokens)
            beat_words += len(plain_tokens)
            audio, sr, timings = clips[li]
            assert sr == rate
            words = words_from_timings(timings)
            dur = len(audio) / sr
            n_t, n_p = len(plain_tokens), len(words)
            exact = n_t == n_p
            for name, wi in cue_at.items():
                if wi >= n_t:
                    raise ValueError(f"cue {{{name}}} needs a following word")
                if exact:
                    wt = words[wi][0]
                elif n_p:
                    wt = words[min(n_p - 1, round(wi * n_p / n_t))][0]
                else:
                    wt = dur * wi / max(1, n_t)
                cues[name] = round(t + wt, 3)
            if not exact:
                print(f"  word count differs ({n_t} text vs {n_p} phoneme groups), proportional cues: {plain}")
                print(f"    {first_mismatch(kokoro, plain_tokens, lang=lang)}")
            captions.append({"start": round(t, 3), "end": round(t + dur, 3), "text": display(plain, cfg["display"])})
            chunks.append(audio.astype(np.float32))
            t += dur
        beats.append({"id": beat["id"], "chapter": beat["chapter"], "start": round(b_start, 3),
                      "speech_end": round(t, 3), "words": beat_words, "kind": kind,
                      "reveal": reveal, "hold_s": hold, "part": beat.get("part"), "speed": round(used_speed, 3)})
        # This silence belongs to the reveal, even when the following beat requests no gap.
        gap = np.zeros(round(hold * rate), dtype=np.float32)
        chunks.append(gap)
        t += len(gap) / rate
    chunks.append(np.zeros(int(cfg["tail_s"] * rate), dtype=np.float32))
    t += cfg["tail_s"]
    total = round(t, 3)
    for i, b in enumerate(beats):
        b["end"] = beats[i + 1]["start"] if i + 1 < len(beats) else total
    sf.write(build / "narration.wav", np.concatenate(chunks), rate)
    (build / "timing.json").write_text(json.dumps({"total": total, "beats": beats, "captions": captions, "cues": cues}, indent=1))
    lines = []
    for beat in cfg["beats"]:
        lines.append(f"[{beat['chapter']}]")
        lines.append(" ".join(display(CUE.sub("", l), cfg["display"]) for l in beat["lines"]))
        lines.append("")
    (out / "narration.txt").write_text("\n".join(lines).strip() + "\n")
    vtt = ["WEBVTT", ""]
    for i, c in enumerate(captions, 1):
        vtt += [str(i), f"{vtt_time(c['start'])} --> {vtt_time(c['end'])}", c["text"], ""]
    (out / "captions.vtt").write_text("\n".join(vtt))
    print(f"total {total:.2f} s, {total_words} words, {len(cues)} cues")
    for b in beats:
        wpm = b['words'] * 60 / (b['end'] - b['start'])
        print(f"  {b['id']:9s} {b['start']:6.2f} -> {b['end']:6.2f}  {wpm:.0f} wpm, hold {b['hold_s']:.1f}s")


if __name__ == "__main__":
    main()
