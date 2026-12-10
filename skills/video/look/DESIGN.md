---
name: Video look tokens
---

# Video Look Tokens (`1920×1080`)

Use semantic color roles (never decorative color), **one focus accent per frame**, flat surfaces (no glass/heavy shadows), and big readable type.

## 1. Palettes

| Role | Paper Light | Paper Dark | Calm Light (`calm.css`) | Calm Dark (`calm.css`) |
|---|---|---|---|---|
| Ground | `#F2F1F0` | `#151413` | `#fafaf9` | `#111313` |
| Card / Soft fill | `#FFFFFF` | `#1F1D1C` | `#eeefee` | `#242827` |
| Primary ink | `#201E1D` | `#EEECEA` | `#242625` | `#ecefed` |
| Muted ink | `#6B6461` | `#A49E9A` | `#636765` | `#a4aba7` |
| Focus accent | `#E5401C` | `#FF5A33` | `#315bc5` | `#8eafff` |
| Data role A / B | `#0E7C86` / `#B9800E` | `#5FC3CC` / `#E6B45A` | — | — |
| Verdict ok / bad | `#2C7A43` / `#B2362B` | `#10b981` / `#ef4444` | `#10b981` / `#ef4444` | `#10b981` / `#ef4444` |

## 2. Typography & Compression Rules (`1920×1080`)

- **Fonts:** Display/Body `Avenir Next, Helvetica Neue, sans-serif` (800 display, 500–600 body); Mono `JetBrains Mono, SF Mono, monospace`.
- **Sizes:** Hero numbers `120–200px`, titles `56–72px`, captions `38px`, primary labels `≥24px` (`30–44px` for concept/product), secondary `≥18px`, hard floor `14px` (enforced by `video lint`). If text doesn't fit, zoom or cut words — never shrink type.
- **H.264 safety:** Avoid full-screen dark linear gradients (they band); use solid fills or a small local radial glow. Keep strokes `≥2–3px` so thin 1px hairlines don't vanish under video compression.

## 3. Semantic Software Shapes (`montrer`)

Draw real objects, never identical rounded boxes: **Pod** (capsule), **Container** (dashed inner rect), **Process** (mono block), **Capacity** (proportional bar/slots with limit line), **Service** (junction + endpoints), **GPU** (compute grid + HBM stacks), **Real UI/File/Card** (real capture or real lines first, then compact icon).
