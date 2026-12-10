// Pure timing lint, shared by the CLI and its tests. Rates include the beat's pauses.
export function rhythmWarnings(timing, narration = {}) {
  const warnings = [], parts = new Map();
  const scripts = new Map((narration.beats || []).map(b => [b.id, b]));
  let recaps = 0;
  for (const b of timing.beats) {
    const script = scripts.get(b.id) || {};
    const kind = b.kind ?? script.kind ?? "reveal";
    const text = (script.lines || []).map(l => typeof l === "string" ? l : l.text).join(" ").replace(/\{[^}]+\}/g, "");
    const words = b.words ?? (text.trim() ? text.trim().split(/\s+/).length :
      (timing.captions || []).filter(c => c.start >= b.start && c.start < b.end).reduce((n, c) => n + c.text.trim().split(/\s+/).length, 0));
    const seconds = b.end - b.start;
    const wpm = words * 60 / seconds;
    if (!(seconds > 0) || !Number.isFinite(seconds)) warnings.push(`${b.id}: invalid beat duration`);
    else if (wpm > 160) warnings.push(`${b.id}: ${wpm.toFixed(0)} words/min exceeds 160 (aim for 140–150)`);
    // The silence after the speech: only a reveal needs the 1–1.5 s hold; a prediction waits at least 3 s.
    const pause = Number.isFinite(b.speech_end) ? b.end - b.speech_end : NaN;
    const reveal = b.reveal ?? script.reveal ?? kind === "reveal";
    if (reveal && !(pause >= 1 - .001)) warnings.push(`${b.id}: reveal has no 1–1.5 s silent hold`);
    if (kind === "predict" && !(pause >= 3 - .001)) warnings.push(`${b.id}: predict has no 3 s pause before the answer`);
    if (kind === "recap") recaps++;
    const part = b.part ?? script.part;
    if (part) {
      const kinds = parts.get(part) || new Set(); kinds.add(kind); parts.set(part, kinds);
    }
  }
  for (const [part, kinds] of parts) if (!kinds.has("signpost")) warnings.push(`${part}: missing signpost`);
  // One recap per video, not one per part; checked once the video names its parts.
  if (parts.size && recaps !== 1) warnings.push(recaps ? `${recaps} recaps: use one recap per video` : "missing recap: use one recap per video");
  return warnings;
}
