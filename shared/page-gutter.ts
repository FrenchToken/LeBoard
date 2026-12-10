/**
 * #310 (one left edge): the side gutter of a Board page, in the frame and on the Board around it.
 * A framed page pads its content by `--board-gutter` (the content server defines it in every page);
 * the project page's header uses the same values on the same width, so the title and the page's first line
 * start on one left edge. `src/styles/project-home.css` repeats these numbers (tests/page-gutter.test.ts checks).
 */
export const PAGE_GUTTER = { wide: 24, narrow: 16, narrowAt: 600 } as const;

/** The variable a framed page reads: 24 px, 16 px when the frame is 600 px wide or less. */
export const PAGE_GUTTER_CSS = `<style data-board-gutter>:root{--board-gutter:${PAGE_GUTTER.wide}px}`
  + `@media (max-width:${PAGE_GUTTER.narrowAt}px){:root{--board-gutter:${PAGE_GUTTER.narrow}px}}</style>`;
