---
name: montrer
description: "Visual craft guide for Owner: dark/light native palette, crisp SVG architecture diagrams, clean data charts, smooth CSS/SVG micro-animations, scale-1 readability, and honest sourcing. Load before building any figure, chart, diagram, Inbox card visual, or Board page."
---

# montrer: visual craft for fast understanding

Owner reads outputs hours later with the chat forgotten. Assume level 1 on any new topic: define terms inline and make every visual understandable in under 2 minutes.

## 1. Two-axis visual gate

Choose **medium** and **craft** independently for every figure:

1. **Medium (prose first, motion earned):**
   - **Prose or table (default):** use plain text or a clean comparison table whenever 15 seconds settles the point.
   - **Static semantic visual:** use a real screenshot, data chart, or inline SVG diagram when topology, flow, or quantities read faster drawn. No cap on static figures — place each right after the paragraph that raises its question.
   - **Motion / interaction (0–2 per page max):** animate or add controls ONLY if it passes the **Still Test** (*"What is lost if only the final frame is static?"*). If nothing, keep it still.
2. **Craft (applies to every visual):**
   - **Real semantic objects, never generic box grids.** Reject rows of identical rounded boxes that only toggle borders.
   - **Swap Test:** if replacing the labels turns the diagram into a different subject without changing the drawing, throw it away. Draw what the thing actually is (queues, buffers to scale, wire hops, logs, timelines, real UI).

## 2. Design direction: quiet monochrome craft (ZERO AI slop)

Match La Régie's calm, Linear/Notion/Tufte editorial aesthetic — **minimal and refined, never crude or rainbow-colored**:

- **95% warm-neutral monochrome:** use ONLY Board CSS variables (`var(--bg)`, `var(--surface)`, `var(--surface-muted)`, `var(--line)`, `var(--line-2)`, `var(--text)`, `var(--text-2)`, `var(--text-3)`). Never hardcode `#fff`/`#000` or Tailwind blue-slate (`#0f172a`, `#1e293b`, `#3b82f6`).
- **Banned AI-slop patterns (NEVER ship these):**
  - **No boxed card containers / "blocks" wrapping UI sections, feeds, lists, or tables** (never stack or nest rounded bordered `background: var(--surface)` boxes across a page — render directly on the open `var(--bg)` canvas separated only by 1px hairline rules and generous whitespace).
  - No rainbow stacked bars or multi-colored category walls (bright green + blue + yellow + purple blocks).
  - No solid neon filter pills, loud colored badges, or thick colored left-border stripes (`border-left: 3px solid accent`).
  - No chunky cartoon diagram boxes, heavy drop shadows, or bloated multi-paragraph card walls.
- **Restrained color budget:** use monochrome ink/hairlines for 95% of the UI, and at most **one** quiet accent (`var(--accent)`) or subtle 6px status dot for the single focal element or state.
- **Compact expandable tables for lists/CRMs/audits:** show 1 crisp scannable row per item (key columns only), expand details on click, and include lightweight inline actions (`Done`, `Archive`, `Copy`, `Open`).
- **Refined diagrams & charts:** thin `1px–1.5px` crisp SVG strokes, subtle muted fills (`var(--surface)`), clear typographic hierarchy, exact data/labels — detailed and precise, never clunky or oversized.
- **Fonts:** `var(--font)` for prose/labels, `var(--mono)` for numbers, IDs, timings, and code.

## 3. Scale-1 readability & zero overlap

- **Never shrink to fit.** Render at scale 1 with `width: 100%; height: auto;` and an explicit SVG `viewBox` (e.g. `viewBox="0 0 640 240"`).
- **Minimum sizes:** `≥14px` body/UI text, `≥12px` diagram labels/axis ticks. Never drop below `12px`.
- **Zero colored side-bars:** never put thick colored left-border stripes (`border-left: 3px solid accent`) on cards or callouts — use clean uniform `1px solid var(--line)` borders.
- **Zero collisions:** leave ≥16px padding inside boxes, ≥24px gaps between connected nodes, short labels (≤3–4 words per node; put details on a second `<tspan>` line).
- **Responsive:** every container must fit cleanly at `1440px` desktop AND `390px` mobile with zero horizontal overflow (`overflow-x: auto` only for wide tables/code).

## 4. Crisp SVG architecture diagrams

- Structure left-to-right (request flow) or top-to-bottom (layer stack).
- Give distinct visual roles to distinct parts: rounded rects for services/workers, cylinders/stacked bands for stores/DBs, segmented slots for queues/buffers, dashed boxes for trust/network boundaries.
- Use crisp directional arrows (`<marker id="arrow" ...>`) with short edge labels (protocol, payload, latency) placed off the line (`dy="-6"`), never colliding with arrowheads.
- Highlight the **one** changed or failing hop in `var(--accent)` or `#ef4444`; keep unchanged context muted in `var(--line)`.

## 5. Clean data charts & honest evidence

- **Shared scale:** compared bars or series MUST share the exact same axis/max and unit.
- **Direct labels:** put exact values directly at the bar tip or point — avoid legend hunting. Show target/baseline thresholds as a dashed reference line.
- **Honest basis:** tag every number with its basis (`MEASURED`, `FORMULA`, or `MODEL`) and clickable source inline. Write `Not measured` when no run exists — never invent percentages or fake curves.

## 6. Micro-animations (Still Test only)

- Animate ONLY to show causality: packet/token motion (`stroke-dashoffset` flow), buffer fill/eviction, or option state morphing (`transition: all 180ms ease`).
- Keep loops calm (1.5–3s ease), provide a Play/Step toggle for multi-stage sequences, and always honor:
  ```css
  @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
  ```

## 7. Quick visual QA before delivery

1. Check at **1440px** (dark + light) and **390px** (mobile): zero overlapping text, zero clipped labels, zero horizontal scroll.
2. Verify every number against its real source (or mark `Not measured`).
3. Confirm **zero private data** (secrets, local paths, real user PII) appears in anything headed to GitHub or public output (`localOnly: true` for real Board captures).
