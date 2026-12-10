"""Offline pipeline contracts. Run with the repository's existing .venv/bin/python."""
import importlib.util
from html.parser import HTMLParser
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("video_tts", HERE / "tts.py")
tts = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tts)
spec = importlib.util.spec_from_file_location("video_frames", HERE / "frames.py")
frames = importlib.util.module_from_spec(spec)
spec.loader.exec_module(frames)


class Voice:
    def __init__(self):
        self.calls = []
        self.voices = []

    def create_timed(self, text, *, voice, speed, lang):
        self.calls.append(speed)
        self.voices.append((voice, lang))
        words = text.split()
        seconds = len(words) * 60 / (180 * speed)
        duration = seconds / len(words)
        timings = []
        for i in range(len(words)):
            timings += [SimpleNamespace(phoneme="x", start=i * duration, end=(i + 1) * duration),
                        SimpleNamespace(phoneme=" ", start=(i + 1) * duration, end=(i + 1) * duration)]
        return np.ones(round(seconds * 24000), dtype=np.float32), 24000, timings


class PipelineTests(unittest.TestCase):
    def setUp(self):
        work = HERE / "engine/examples/.work"
        work.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=work)
        self.addCleanup(self.temp.cleanup)
        self.replay = Path(self.temp.name) / "replay"
        self.out = Path(self.temp.name) / "out"
        self.replay.mkdir()

    def test_pace_uses_measured_audio_and_keeps_explicit_speed(self):
        voice = Voice()
        line = " ".join(["word"] * 24)
        clips, speed = tts.paced_audio(voice, [line], "am_fenrir", 1.4, 145, 1.4)
        seconds = sum(len(a) / sr for a, sr, _ in clips) + 1.4
        self.assertAlmostEqual(24 * 60 / seconds, 145, places=2)
        self.assertLess(speed, 1.4)
        self.assertEqual(len(voice.calls), 2)
        voice.calls.clear()
        _, speed = tts.paced_audio(voice, [line], "am_fenrir", .9, None, 1.4)
        self.assertEqual((speed, voice.calls), (.9, [.9]))

    def test_hold_is_silent_even_when_next_beat_requests_no_gap(self):
        cfg = {"target_wpm": None, "beats": [
            {"id": "a", "chapter": "Reveal", "lines": ["{show} one object moves here"], "hold_s": 1.2},
            {"id": "b", "chapter": "Recap", "kind": "recap", "gap_before_s": 0, "lines": ["The same object stays visible"]}
        ]}
        (self.replay / "narration.json").write_text(json.dumps(cfg))
        fake = Voice()
        with patch.object(tts, "Kokoro", return_value=fake), patch.object(sys, "argv", ["tts.py", str(self.replay), str(self.out)]):
            tts.main()
        self.assertEqual(fake.voices[0], ("am_fenrir", "en-us"))
        timing = json.loads((self.replay / "timing.json").read_text())
        a, b = timing["beats"]
        self.assertAlmostEqual(b["start"] - a["speech_end"], 1.2, delta=.0011)
        self.assertEqual(a["words"], 4)  # a standalone cue does not add a spoken word
        self.assertEqual(timing["cues"]["show"], a["start"])
        audio, rate = sf.read(self.replay / "narration.wav")
        hold = audio[round((a["speech_end"] + .002) * rate):round((b["start"] - .002) * rate)]
        self.assertTrue(np.all(hold == 0))
        self.assertAlmostEqual(len(audio) / rate, timing["total"], places=3)
        self.assertTrue((self.out / "captions.vtt").read_text().startswith("WEBVTT"))

    def test_display_matches_the_spoken_form_in_any_case_and_keeps_the_shown_form(self):
        subs = [["fifteen", "15"], ["one hundred", "100"]]
        self.assertEqual(tts.display("Fifteen at most. One hundred is fifteen more.", subs), "15 at most. 100 is 15 more.")
        self.assertEqual(tts.display("The fifteenth line waits.", subs), "The fifteenth line waits.")

    def test_review_frames_add_the_moments_a_beat_names_to_its_two_defaults(self):
        timing = {"total": 20.0, "cues": {"save": 4.0}, "beats": [
            {"id": "a", "start": 0.6, "speech_end": 4.0, "end": 5.0},
            {"id": "b", "start": 5.0, "speech_end": 9.0, "end": 10.0}]}
        narration = {"beats": [{"id": "a", "frames": ["cue:save+0.4", 2.5]}, {"id": "b"}]}
        self.assertEqual(frames.moment("beat:b@0.5", timing), 7.5)
        self.assertEqual(frames.moment(2.5, timing, timing["beats"][1]), 7.5)  # a number counts from the beat's start
        self.assertEqual([(b["id"], t) for b, t in frames.beat_moments(timing, narration)],
                         [("a", 2.3), ("a", 3.1), ("a", 4.4), ("a", 4.9), ("b", 7.0), ("b", 9.9)])
        with self.assertRaises(ValueError):
            frames.moment("cue:missing", timing)

    def test_bundled_modules_and_literal_timing_need_no_network(self):
        (self.replay / "timing.json").write_text(json.dumps({"total": 1, "beats": [], "text": "</script><script>unsafe()"}))
        (self.replay / "page.html").write_text('''<link rel="stylesheet" href="engine.css">
<link rel="stylesheet" href="calm.css"><script src="engine.js"></script>
<script src="scenes/core.js"></script><script src="scenes/path.js"></script>
<script type="application/json">__TIMING__</script>''')
        result = subprocess.run([sys.executable, HERE / "inject.py", self.replay, self.out], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        html = (self.out / "index.html").read_text()
        class Assets(HTMLParser):
            def handle_starttag(self, tag, attrs):
                attrs = dict(attrs)
                if tag == "script" and "src" in attrs or tag == "link" and attrs.get("rel") == "stylesheet":
                    raise AssertionError("unbundled asset: " + str(attrs))
        Assets().feed(html)
        self.assertNotIn("</script><script>unsafe()", html)
        self.assertIn('\\u003c/script>', html)

    def test_unknown_module_fails_before_output(self):
        (self.replay / "timing.json").write_text('{"total":1,"beats":[]}')
        (self.replay / "page.html").write_text('<script src="scenes/missing.js"></script><script>__TIMING__</script>')
        result = subprocess.run([sys.executable, HERE / "inject.py", self.replay, self.out], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unknown replay asset", result.stderr)
        self.assertFalse((self.out / "index.html").exists())


if __name__ == "__main__":
    unittest.main()
