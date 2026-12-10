# Notices

This skill adapts ideas and short passages from other projects. Changes: rewritten in plain
English for this skill, reduced to the rules we use, and combined with our own replay method.

- **HeyGen HyperFrames** — https://github.com/heygen-com/hyperframes, commit 3dd9f51,
  Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0). Used: the LOOK line and
  colour-role method, large video type sizes, "video facts" (`skills/hyperframes/references/look.md`),
  the voice choice (Kokoro `bf_emma`, speed 0.95) and loudness normalization
  (`references/sound.md`, `skills/media-use`), the readability lint idea (`check`), and the
  explainer doctrine "one diagram that grows" (`references/types/explainer.md`). Their sound
  effects are under the Pixabay Content License and are **not** copied here.
- **Hermes agent, `manim-video` skill** — https://github.com/NousResearch/hermes-agent, commit
  c73cbcc, MIT License. Used: the teaching order (narration first, one visual beat per
  sentence, "animate a sequence, show a picture still") from
  `skills/creative/manim-video/references/animation-design-thinking.md`, and the staircase and
  filling-bar pictures from its KV-cache test video.
- **manim-skill** — https://github.com/yusuke710/manim-skill, commit a0048d9, MIT License.
  Used: the idea that each scene's time budget comes from the narration.
- **Kokoro** voice model (Apache-2.0) through `kokoro-onnx` (MIT).
