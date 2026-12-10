# src/

The React 19 UI: views, components, state, styles, i18n and client helpers.

## Map

- `views/`: one file per screen (`views/Inbox.tsx`, `views/Work.tsx`, `views/Briefing.tsx`). `router.tsx` routes them.
- The Inbox card frame (question left, picture right) is `components/InboxCard.tsx` and `components/InboxCardSide.tsx`, placed by `views/Inbox.tsx`.
- `components/`: shared pieces. `components/System.tsx` has `Toolbar`, `Segmented`, `Card`. `components/Markdown.tsx` renders agent text.
- `styles/system/tokens.css`: colours, type, spacing, edges. Old names (`--ink`, `--line`, `--surface-muted`) are aliases.
- `styles/*.css`: page rules, one file per area. Keep page selectors out of `styles/system/`.
- `i18n/`: the roots `i18n/en.ts` and `i18n/fr.ts`, plus `*.en.ts` and `*.fr.ts` pairs. The `Messages` type checks that `fr` has every key.
- `lib/`: client helpers (`lib/frameResize.ts`, `lib/inboxCards.ts`). `state/`: stores and preferences. `api.ts`: calls to the server.

## Design choices

- Load `skills/board-ui-design/SKILL.md` before any screen. Do its pass on the real screen in observer mode; replay an interaction on the bench.
- Three shapes exist: soft, square, sharp (`:root[data-shape]`, `docs/design-system.md`). A rule for one must not cap another.
  Past damage: a soft-shape cap stopped the Inbox pane (19/11, #519).
- Layout stability for the Inbox is asserted by `scripts/e2e/inbox-deck-guard.ts`.
- Every string goes through `useI18n()`. Add the key to both the `en` and `fr` files. `npm run check` fails on a missing `fr` key.
- A `ResizeObserver` that writes layout uses `observeInFrame` from `src/lib/frameResize.ts`. A direct write raises a loop error.
  Check: `scripts/e2e/resize-observer-loop.ts` must show zero client errors.
- A view stays thin: logic goes in `lib/`, with a unit test. A React effect only syncs with something outside React.
  Derive values in render; act in event handlers.
- A loop animation marks live work only (a running dot) and stops with it. Why: it repaints every frame.
- Agent text goes through `components/Markdown.tsx`, which injects no raw HTML from the text. Add no second HTML path for it.
- In the PR, captures come from the bench with synthetic data. Real captures stay on a `localOnly` Board page (`skills/ticket`, Before and after of a screen).

## Do not

- Do not add a remote image or script.

## Check a change here

- Run the e2e script of the screen you changed on the bench (command in the root file).
