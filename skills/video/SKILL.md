---
name: video
description: "Make a local narrated video and Board page (`pr`, `ui`, `concept`, `showcase`, `product`, `lecture`). Always uses local Kokoro-82M (`kokoro-onnx`, voice `am_fenrir`) and `easy-lemon.mp3` at `-22 dB`. Never for a plain text answer (`page`)."
---

# video: local narrated explainers & PR videos

Everything runs locally — no hosted voice, video, or music APIs.

## 1. Absolute Voice & Music Rule (7 Dec 2026)

- **TTS engine:** Always local **Kokoro-82M** via `kokoro-onnx` (`~/.cache/regie-video/kokoro/`). **Never use any other TTS engine.**
- **Default voice:** **`am_fenrir`** for every video type. Other approved voices: `am_michael`, `af_heart`, `af_bella` (EN), `ff_siwis` (FR).
- **Music bed:** `~/.cache/regie-video/music/easy-lemon.mp3`, ducked at **`-22 dB`**. Never commit downloaded music to git.

## 2. Six Video Types

| Type | Trigger | Focus |
|---|---|---|
| `pr` | Important PR ready for review (or non-draft open / stale commit) | Real problem → mechanism diagram → real diff/capture proof → our 1-sentence take. Small PRs get before/after images, no video. |
| `ui` | Any PR changing a visible screen (record BEFORE making `pr` video) | Short silent/narrated real screen before & after recording (`ui/scripts/`). |
| `concept` | Only when Owner asks | Misconception first → smallest concrete example → continuous visual transformation (3B1B craft). |
| `showcase` | First-person demo of Owner's tool/project | Real workflow + live artifact first, architecture second. |
| `product` | Only when Owner asks | Crisp problem hook → real product motion → clear outcome. |
| `lecture` | Long recorded lecture | Concept-by-concept revision page + optional short clip (`cours`). |

## 3. Core Craft Rules

1. **Real before drawn, mechanism always drawn (`montrer`).** Software opens as real captures/requests; connections and hidden state are clean animated SVG diagrams.
2. **Smallest real example first** (6 tokens before a full GPU; the single failing request), then scale.
3. **Transform, don't slide-deck.** 5–9 travelling shots per ~2-min video. Keep ≤12 visual elements per frame. At `1920×1080`: primary text `≥24px`, secondary `≥18px`, floor `14px`, hero numbers `120–200px`, single accent color (`look/DESIGN.md`).
4. **Voice matches motion.** Reveal each element when spoken; voice never reads bullet walls; 140–150 wpm with 1–1.5s holds. Plain English, terms defined inline (`voix`).
5. **Honest data & privacy:** Tag every value (`Observed`, `From code`, `Computed`, or `Illustrative`). Zero secrets, tokens, local paths, or private user data. Use isolated worktrees under `WORK` — never dirty the caller repo.

## 4. Pipeline (`optional video CLI`)

Work dir: `~/.cache/regie-video/pr-videos/<name>/` (for PRs) or any local folder. Set PR_VIDEO_CACHE to your video asset directory. Run the optional video CLI from your PATH; these commands require that separate installation.

1. Write `WORK/OWNER` and `WORK/replay/narration.json` (Kokoro `am_fenrir`, 140–150 wpm, explicit holds).
2. Build `WORK/replay/page.html` from `replay/engine/starter.html` (scene modules live in `replay/engine/scenes/`).
3. Generate audio + timed HTML: `video replay-page WORK`
4. Lint & inspect frames: `video lint WORK` && `video replay-frames WORK` (inspect every beat frame for overlaps/clipping!).
5. Render MP4 with ducked music: `video replay-video WORK`
6. Fact-check against real code/commits, then publish `WORK/out/index.html` as a La Régie page (`page`, `board_publish_artifact`, `outputKind: "video"`). Open the Board URL and verify playback before reporting.
7. Rebuild and republish whenever a new PR commit makes the video stale.
