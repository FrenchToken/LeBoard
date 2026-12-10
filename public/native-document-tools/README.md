# Native document tools

Two small figure components for converting source pages into native Board documents. Each one becomes an `interactive` block: a module framed alone (`sandbox="allow-scripts"`) that reports only its height. Neither is a page template: source titles, headers, prose and questions stay in the document's own blocks.

```
board-figure.js        SDK (master-board.figure/1): reads theme/lang/boardFigureToken; sends { type: 'size', token, height }
fig-adapter/           one figure of a page built with the generic figure kit (Fig.create)
flow/                  a map plus ordered state snapshots (window.BOARD_FLOW_DATA)
panel-adapter/         one self-contained DOM-driven diagram with its own controller (e.g. a step bar, legend and comparison grid)
```

**Frame height.** The board sizes every module's frame to its reported height, clamped only to the block's `minHeight`…`maxHeight`, never to the window. `maxHeight` is at most 6000 and `minHeight` at most 1600; the server refuses more. Keep the default bounds small, and opt in to a tall `maxHeight` (e.g. 5000) only for a module that really is that tall, such as a side-by-side comparison that stacks on a phone. Mark such a module `"wide": true`: the board then gives it the document's whole width, with the contents inline instead of in a margin. A module up to its `maxHeight` is shown whole, and the page keeps one reading scroll. A module that stays taller than its declared `maxHeight` scrolls inside its frame, so that its controls aren't cut off. A brief overshoot while the board resizes the frame doesn't count.

Copy what a module needs into the bundle, keeping relative paths. Every file a block references must exist in the revision; the board resolves paths only against `contentBase`.

## 1. Figure-only adapter (`fig-adapter/`)

Create one module file per source figure, for example:

```
figures/fig-cache.html        from fig-adapter/template.html
figures/_board/board-figure.js
figures/_board/fig-adapter.js
figures/_board/fig-adapter.css
figures/_source/figure.js     the source kit, unchanged
figures/_source/figure.css    the source kit styles, unchanged
figures/_source/…             source assets the figures use
```

**Assembly order.** Fill each `{{…}}` in the template exactly once:

1. `{{LANG}}`, `{{FIGURE_ID}}` (attribute-escaped) and `{{FIGURE_TITLE}}` (HTML-escaped).
2. `{{SOURCE_STYLES}}`: the source figure stylesheet(s), plus any source `<style>` rules the figures use, verbatim and in source order. Leave out page layout, article and prose rules; the adapter resets `html`/`body` anyway. The adapter stylesheet always comes after this slot, so the board's palette and fonts replace the page tokens (`--paper --card --ink --muted --line --accent --role-a --role-b --ok --bad`, their `-tint`s, `--font-body --font-mono`).
3. `{{SOURCE_FIGURES}}`: every `.fig` container of the source page, with its `id`, verbatim and in source order. Nothing else from the page goes in.
4. The board SDK and the adapter, as already written in the template. They come before any source script.
5. `{{SOURCE_KIT}}`: `<script src="_source/figure.js"></script>`.
6. `{{SOURCE_SCRIPTS}}`: every source script that calls `Fig.create`, all of them, verbatim and in source order. Inline or extracted to files makes no difference, as long as the order is kept.

**Other `Fig.create` calls.** They all run, unchanged. The adapter keeps every non-selected figure container in the page, but inert, `aria-hidden` and off screen. So every call finds its element, figures that share state keep working, and nothing is filtered, rewritten or stubbed. Off-screen figures never autoplay, because the kit's visibility observer never fires for them. Their height never counts, because they are positioned absolutely.

**Failures are shown, not hidden.** The adapter shows a notice in the frame, with the error text, in these cases:
- No figure has the selected id.
- A figure file didn't load.
- The selected figure didn't start (it's missing from `window.__figs` after the source scripts ran).
- A script reported an error later.

If the selected figure started but another part of the source page failed, the adapter says that instead. In every case the frame keeps the figure's own drawn state (the source SVG at t = 0), and the block's static fallback remains the board's version for print and for readers who choose it.

**Controls.** Play, the scrubber, step chips, sliders and the prediction are the source's own, untouched. A prediction choice stays in the frame: the frame's storage is unavailable in the sandbox, which the kit already tolerates, and nothing reaches the board. Figures are exploration, not learning evidence.

**Block.** For example:

```json
{ "type": "interactive", "id": "fig-cache", "entry": "figures/fig-cache.html", "title": "…",
  "minHeight": 320, "maxHeight": 900, "aspect": 1.6,
  "fallback": { "text": "…the source figcaption, as text…", "image": "figures/fig-cache.png", "width": 1200, "height": 680 } }
```

Pick `maxHeight` (at most 6000) so that the figure, its controls and an open prediction fit. The board sizes the frame to the figure's reported height within `minHeight`…`maxHeight` only, never to the window. Up to `maxHeight`, the figure is shown whole and the page keeps one reading scroll. Only a module taller than its declared `maxHeight` scrolls inside its frame, rather than cutting off controls.

**Checks before publishing:**
- Open each module on its own: no notice appears, and the selected figure is the only one visible.
- Play runs to each step, the chips work, sliders change the drawing, and a prediction answers.
- `window.__figs` lists the figure.
- Try light and dark (`?theme=dark`) and a narrow width.

## 2. Flow figure (`flow/`)

```
flows/<module>/index.html     from flow/index.html (it loads ../board-figure.js, figure-data.js, flow.js)
flows/<module>/flow.js
flows/<module>/flow.css
flows/<module>/figure-data.js window.BOARD_FLOW_DATA = { … }  (supplied by Root)
flows/board-figure.js
```

Make one module per use: the normal steps, a scenario's setup, and each worked outcome. Put a worked-outcome module in a block with `requiresFeedbackFor`, and the board doesn't mount or load it until feedback on that question has come back.
- A string names one question.
- A list (`["q-a", "q-b"]`) requires a completed review, on the question as it reads now, for **every** listed question. Use this for a consolidation that follows several scenarios.
- Contiguous blocks with the same gate share one notice, which links the questions still waiting.

**Data.** Only what the figure draws (see the comment at the top of `flow.js` for the full shape):

```js
window.BOARD_FLOW_DATA = {
  lang: 'en',
  map: { label, nodes: [{ id, title, lines, x, y, w, h, color }], edges: [{ id, d, lx, ly, label }] },
  steps: [{ title, path, text, ref, nodes: [id], down: [id], edges: [{ id, label, token }],
            stateTitle, state: [{ store, name, cols: [..], rows: [[..]], changed: [row | [row, col]], empty }] }],
};
```

- Steps from a scenario's `inject` or a `reveal` use the same step shape; `down` marks failed nodes.
- Strings are always set as text.
- `d` must be plain SVG path data, and `color` a `#hex` or a simple name (blue, green, teal, orange, yellow, red, pink, purple, gray).
- Map parts that fail these checks are counted and reported in the figure.
- With no data the figure says so. It never draws an empty success.

**Controls.** Play, Previous, Next, numbered steps, and the arrow keys within the controls. A single step shows no controls. There is no title, source question or answer field, and nothing is sent anywhere except the height.

**Check.** `flow/example.html` runs the component on synthetic data (`figure-data.example.js`).

## 3. Panel adapter (`panel-adapter/`)

Use this for a source diagram that its own script drives directly through the DOM, without `Fig.create`. For example: one step bar, a legend, and a comparison grid whose cells (`[data-mode]`, `[data-part]`) hold two maps and their state tables, updated together.

```
panels/<panel>.html            from panel-adapter/template.html
panels/_board/board-figure.js
panels/_board/panel-adapter.js
panels/_board/panel-adapter.css
panels/_source/…               source assets the panel uses
```

**Assembly order.** Fill each `{{…}}` exactly once:

1. `{{LANG}}` (attribute-escaped) and `{{TITLE}}` (HTML-escaped).
2. `{{SOURCE_STYLES}}`: the source rules for the panel's elements (step bar, legend, grid, cells, maps, tables), verbatim and in source order. Leave out page layout, article, heading, prose, question and copy-control rules. The adapter stylesheet always comes after, so the board's tokens replace the page's: `--bg --surface --ink --muted --line --code-bg --font-display --font-body --font-mono`. Semantic colours stay as the source defines them.
3. `{{PANEL}}`: only the panel's elements (e.g. `.stepbar`, `.legend`, `.cmpgrid`), verbatim and in source order. No article, headings, prose, question inputs, draft storage or copy controls.
4. The board SDK and the adapter, as written in the template. They come before the source script.
5. `{{SOURCE_SCRIPTS}}`: the panel's exact controller, plus any data it reads, verbatim and in source order.

**What the adapter does:**
- **No startup assumptions.** It makes no `Fig.create` assumption, adds no stand-in data and doesn't rewrite the source.
- **Sticky or fixed elements are unpinned.** For example, the step bar now simply leads the panel.
- **Failures are shown in the frame, with the error text.** This covers a module with no panel, a file that didn't load, and a script error. A controller that still reaches for something left out (a question input, a copy button, draft storage) fails visibly that way. Fix the extraction rather than the controller.
- **The source's controls, grid and table layout stay exactly as authored.** Nothing the reader does in the panel is sent to the board or saved.

**Checks before publishing:**
- Open the module on its own: no notice appears.
- Every step of the step bar updates both maps and their tables together, and the legend matches.
- Try light and dark (`?theme=dark`) and a narrow width.
- Set `maxHeight` to the tallest step plus room for the step bar.

## 4. In the document's text

- `[label](asset:media/narration.mp3)` links a file of this revision. It opens in a new tab, and is shown as "file not available" when the path is missing or invalid.
- `[label](#s-<blockId>)`, `#q-<questionId>` and `#b-<blockId>` link places on the page. A link to worked material that is still locked leads to its notice.
- `http(s)` citations are left exactly as written.
