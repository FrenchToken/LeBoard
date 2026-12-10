# T3 Code design notes (for the V1 judge)

Source: the T3 Code repository, `pingdotgg/t3code`, branch `main`, read on 1 Nov 2026: `apps/web/src/index.css` and `apps/web/src/components/chat/*`.
These notes cover the chat column only. They do not cover app navigation.

## Lane and type

- The messages and the composer share one centred lane, at most 46rem (736 px) wide.
- Sans font: the system font (`-apple-system`, `BlinkMacSystemFont`, Inter). Mono font: `ui-monospace`, SF Mono, Menlo.
- Markdown: paragraph and list margin 0.65rem. Headings from 1.25rem down to 0.875rem.
- Code block: radius 0.5rem, padding 0.8rem 0.9rem. Inline code: radius 0.25rem, 0.85em.

## Colours

- Light: background `oklch(99.2% 0 0)`, text zinc-900, muted text zinc-500, border zinc-200, primary `oklch(0.488 0.217 264)`.
- Dark: background `#000`, text neutral-100, muted text neutral-400, border white at 8%, primary `oklch(0.571 0.21 264)`.
- Message surface. Light: zinc-200 at 55% mixed with zinc-100. Dark: neutral-950 at 92% mixed with white.
- Colour is rare. Status words are muted, not green or orange. Red is for Stop and for failure.

## Messages

- A user message is a bubble on the right: at most 80% of the lane, radius `rounded-2xl`, padding 0.75rem, message surface.
- Its time and copy button appear only on hover. Time uses tabular numbers.
- An assistant message has no avatar and no bubble: plain text in the lane, with a small author heading.
- Its meta line (status badge, copy, time) stays hidden until hover. There is no time while it streams.
- Space between rows: 1rem by default, 0.25rem inside a group.

## Work log and live state

- A tool call is one line: at least 24 px high, small text, secondary label colour, truncated on one line, with a 24 px icon slot.
- Groups fold. The reply stays the main thing on the page.
- The live row reads "Working for 12s": small muted text, tabular numbers, 24 px high.
- The tool that runs now has a soft shine on its text, not a coloured chip.

## Composer

- One card in the lane: radius `rounded-2xl`, a hairline outline (black at 8% in light), a soft shadow in light and none in dark, a card surface.
- The input is on top. A controls row below it holds the model and effort pickers.
- Send is a circle of 32 to 36 px with an up arrow. It is greyed when empty.
- Stop is a circle of 32 px, solid red at 90%, with a white filled square. It replaces Send when the input is empty.
- No helper sentence sits in the composer in the normal state.

## Questions and queue

- A question appears in a banner attached to the composer. It is not a separate heavy card.
- Each option is a plain row: a radio circle, a medium label, a small description, and a key hint with its number.
- Selected options use the normal text colour; the others use text at 70%.
- A queued message is a dashed, unfilled `rounded-2xl` bubble above the composer, with "Send now", edit and remove.

## Scrolling

- "Scroll to end" is a small glass pill with a chevron, centred just above the composer.
