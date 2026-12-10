# Native document example (synthetic)

A complete native Board document with made-up content. It registers as it is: copy the folder as a bundle and register it the usual way. The board shows it as one reading page: prose with a table, a diagram, an interactive figure, two questions in the text, and a part kept as in an original. It also has a worked case that opens only after a review of your answer to the first question, and a final consolidation that opens only once both answers have been reviewed.

```
artifact.json             manifest: identity, title, kind, context, questions, "document": "document.json"
document.json             the reading (heading, text, image, question, interactive, original blocks)
media/wal-diagram.svg     image block
media/replay-static.svg   static version of the interactive figure, also linked from the text
figure/index.html         interactive figure page (framed alone, sandboxed)
figure/board-figure.js    figure SDK: reads theme/lang/token, reports the height
figure/figure.{js,css}    the figure itself
```

The example has no video: a video must be a real clip whose captions and scenes say what it actually shows. To add one, use the template under **Video block** below.

## Authoring rules

- **No title in the blocks.** The page title is the manifest's `title`. Headings start at level 2. `lead` is one short paragraph.
- **`text` is Markdown.** It covers paragraphs, lists, tables, code and quotes. No headings, images or HTML inside it: use `heading` and `image` blocks.
  - `[label](asset:path)` links a file of this bundle.
  - `[label](#s-<blockId>)` links a section, `#q-<questionId>` a question, and `#b-<blockId>` any block.
  - Web links stay as written.
- **Worked material.** `"requiresFeedbackFor": "<questionId>"` keeps a block closed until a review has come back on an answer to that question as it reads now. A consecutive run shows one notice that links to the question. Its headings stay out of the contents until it opens. Question blocks themselves are never gated.
  - **Joint gate.** `"requiresFeedbackFor": ["<questionId>", "<questionId>"]` opens only when **every** listed question has such a review (as with the final "Putting it together" section here). Its notice links, by title, the questions still waiting.
- **Questions live in the manifest.** A `question` block only places one by `questionId`. Questions you register but don't place still show, after the text.
- **Say where answers go.** Set `"context"` in `artifact.json` (see the board's `docs/question-routing.md`):
  - `"study"` (this example): an answer goes to a separate review. The card says « Envoyer pour relecture », then names the actual reviewer.
  - `"work"`: an answer goes back to the author recorded in `creator`. The card says « Envoyer à <auteur> ». A practice answer can also count for learning, only when the reader asks. Without `creator`, the answer is saved and sent to nobody.
  - A question's `"recipient": "author" | "review"` overrides the page. Never infer the context from a course, a concept or a title.
- **Media are bundle paths.** Paths are relative to the bundle and must exist: no URLs, no `..`. Images and videos declare `width` and `height`, so their space is reserved before they load. An image needs `alt`, unless it is marked `decorative`.
- **Video.** Use `captions` (WebVTT) whenever there is speech. Without captions, `description` is required. `scenes` (`start` and optional `end`, in seconds, in order) become steps you can replay.
- **Interactive figures.** Use one only when an image or video can't carry the idea.
  - The page loads with `?theme=light|dark&lang=..&boardFigureToken=..`.
  - It may only post `{ protocol: 'master-board.figure/1', type: 'size', token, height }`. `board-figure.js` does this for you.
  - The height is clamped to `minHeight`…`maxHeight` only, never to the window. `minHeight` can be at most 1600 and `maxHeight` at most 6000; a tall `maxHeight` is an opt-in for figures that really are that tall. Up to `maxHeight` the figure is shown whole, in the page's one reading scroll.
  - `"wide": true` gives an interactive figure the document's whole width. The contents then sit inline above the text instead of in a margin.
  - `fallback.text` is required. It's shown before the figure loads, if it fails, in print, and to anyone who chooses the static version.
- **`original` blocks are for converted documents.** They keep a part that has no faithful native form, with its exact text. Converted documents also carry `source` (the original entry kept in the bundle, `convertedAt`, `converter`, and coverage).

## Video block (template)

This is a template, not part of the example. Fill it from an actual clip:
- `width`, `height` and `duration` as the file reports them.
- Captions that transcribe what is actually said.
- Scenes at the times where those steps actually happen.

Every file must exist in the bundle.

```json
{
  "type": "video",
  "id": "<block-id>",
  "src": "media/<clip>.mp4",
  "mime": "video/mp4",
  "width": 1280,
  "height": 720,
  "duration": 0,
  "poster": "media/<clip>-poster.jpg",
  "captions": [
    { "src": "media/<clip>.en.vtt", "lang": "en", "label": "English", "default": true },
    { "src": "media/<clip>.fr.vtt", "lang": "fr", "label": "Français" }
  ],
  "scenes": [
    { "id": "<scene-id>", "title": "<what happens>", "start": 0, "end": 0 }
  ],
  "caption": "<one line under the video>",
  "description": "<what the video shows, as text; required without captions>",
  "wide": true
}
```

- `poster`, `scenes`, `caption` and `wide` are optional.
- Each scene's `end` defaults to the next scene's start, or to the end of the video.
- Without speech, leave `captions` empty and write the `description`. The board then marks the video "No captions".
