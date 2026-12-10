# Design system and shell

This is the first part of #152 (Board redesign from first principles).
Page layouts remain in their existing stylesheets.

## Tokens and components

`src/styles/system/tokens.css` defines colour, type, spacing, edges and motion.
The existing token names are aliases, so old pages use the same palette.
Gentle is the default: controls, chips, inputs, menus and row highlights use 6 px corners.
Cards and dialogs use 8 px corners. Panes and page structure stay straight and flush.
Display → Style also offers Sharp and Soft. The preference uses `master-board:shape`.
The existing `square` value now means Gentle. `sharp` selects the previous sharp treatment.
Every page radius uses a system token. Theme keeps its existing preference key.

Use `Toolbar`, `Segmented` and `Card` from `src/components/System.tsx` for new pages.
`Segmented` has arrow-key selection and a lens sized from its labels.
`Pane`, `Menu`, `CommandBar` and `Toast` reuse the existing column, action menu,
command palette and toast implementations. Columns keep their existing width and
fold preferences. Pointer and keyboard resizing work through the same controls.

Use `morph(update)` for a synchronous view or detail change. Navigation and style
changes already use it. It commits React within a 200 ms view transition.
Reduced motion commits the same change without the animation. Keep layouts and
page selectors outside `src/styles/system/`.

## Navigation

The default places are Today, Work, Inbox, Notes, Library, Learn and Calendar.
Work opens `/tickets`. Library opens `/bibliotheque`. More retains the other pages.
Saved custom sidebar placements remain valid. Reset restores the seven-place default.
All existing addresses and redirects remain available.

The agent list uses the existing main-agent directory and stable conversation links.
Its state words come from existing observations. The shell does not start an agent.

Use G then T, W, I, N, L, A or C for the seven places in that order.
⌘/Ctrl K opens search. ? opens the shortcut sheet. Typing and modal dialogs retain
their keys. Sticky rows can use `--header-h` from the measured sticky page header.

## Browser evidence

Run `node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/system-shell.ts --no-write`.
The launcher provides a temporary home, stub providers and no jobs.
The script uses synthetic tickets, questions, notes, conversations, sources and pages.
It visits every screen and legacy alias at 1440 and 390 px, dark and light, in both shapes.
It checks text size, viewport fit, shell controls, navigation, motion and pane resizing.
Screenshots and measurements stay in `.local/e2e/system-shell/` and are never committed.
Use `--baseline` on the base source for the before captures. Use `--quick --only today,tickets`
for a bounded smoke check. Browser evidence is synthetic. It does not prove a live installation.

The refinement sweep uses `scripts/e2e/system-refine.ts` through the same guarded launcher.
It checks all three shapes in both themes and widths. Captures stay in `.local/e2e/system-refine-round2/`.
`system-refine-work.ts` exercises many masked cards, public pagination, and observer column bounds.
Private summaries count the whole column and follow its pagination control.
