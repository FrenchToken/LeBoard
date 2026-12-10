---
name: board-ui-design
description: Design rules for any change to one of the Board's own screens. Load it before you change src UI code, brief a builder for a screen or merge a UI pull request.
---

# Board UI design

Load this skill before you change a Board screen.

## The principles

1. **One shell per page.** Similar pages share one frame. Do not build a second frame for one case.
2. **Spatial stability.** A click, a tab switch or typing never moves the frame. Only the effect changes.
3. **Focus stays where the user acts.** Do not scroll or move the view away from the control in use.
4. **Content at real size.** Never scale a page to fit. Text stays readable at the container's width.
5. **Hierarchy.** The question or the main object is the first thing the eye finds.
6. **Similar objects look and act the same.** Two cards of one kind share one layout.
7. **Feedback for every action.** Each click shows a visible result or a clear error.
8. **Real alternatives in a decision.** Offer different options, not only yes or no.
9. **Never remove or move a used view without asking.**
10. **Density without noise.** Show what helps the next action. Fold the metadata.
11. **Empty, loading and error states.** Each state says what happens and what to do.
12. **Phone.** At 390 px nothing overflows and every control can be reached.
13. **One left edge.** Titles and content start at the same x.

## Before you ship

1. Open the screen in demo mode with synthetic data.
2. Capture the screen before and after the change, at the same route, size and data.
3. Click every option, switch every tab and type at least 40 characters in every field.
4. Resize to 1440 and 390 px, in light and dark themes.
5. Compare before and after side by side. Write what you saw in the pull request.
