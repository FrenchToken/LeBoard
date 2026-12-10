---
name: raise-ambition
description: "Use for 'raise my ambition', 'am I thinking too small?', or pre-flight before parallel agent work. Reframes recurring human QA loops, parallel work without a shared judge, and metrics that hide user failure. Skip for bounded reversible fixes with a working check."
---

# raise-ambition: reframe before scaling

Find the smallest change to a brief that changes what succeeds for the user. Start by naming **one failure the original brief would accept while the user still fails**.

## 1. Two modes

- **Human Pre-Flight** (user asks to raise ambition or before parallel fan-out): return 4 things in order: (1) **Blind spot** (how the brief passes while the user fails), (2) **Axis** (`Speed | Altitude | Depth | Range` and which decision it changes), (3) **Replacement prompt** (paste-ready with real constraints), (4) **One-case smoke test** (input, action, observable verdict, what failure changes).
- **Agent Execution:** Apply internally whenever human QA keeps catching the same bug, workers lack a shared judge, or a passing metric hides user failure. **Skip completely** for a bounded, reversible fix that already has a working check.

## 2. Four Axes

| Signal | Axis | Brief change |
|---|---|---|
| Bounded change + working check already settles it | **Speed** | Shorten path to verified result; execute directly. |
| Humans repeatedly catch, route, or retest recurrences | **Altitude** | Assign the recurring outcome, failure signal, and bounded repair loop. |
| Metric improves while users still fail | **Depth** | Inspect primary evidence; build a check catching the real failure; try a stretch target with guardrails. |
| A familiar tool/noun constrains the design | **Range** | Replace noun with user's verb; borrow a concrete method from another field (e.g., fault injection). |
| Parallel workers lack a common verdict | **Altitude → Depth** | Freeze one shared outcome, judge, and baseline BEFORE dividing work. |

## 3. Freeze an independent judge & run 1 case

- Define input, expected end state, measurement boundary, pass condition, and guardrail before tuning.
- **Independence rule:** The system under test cannot certify itself. Use an independent state assertion, instrument reading, frozen reference, controlled perturbation, or human/field outcome.
- Run **1 known-bad control** that exploits the suspected shortcut: if the judge accepts it, fix the judge first.
- Run **1 minimal real case** end-to-end before fanning out to parallel workers (give every worker the exact same frozen case and scorer). Keep an unseen holdout for generalization claims.

## 4. Stop conditions (anti-bloat)

Stop or push back if: scope expands past 1 workflow; extra reviews add zero decision-changing evidence; building a harness overtakes fixing 1 real defect; a known-bad control passes; a trivial fix grows into a workshop; commits become indivisible; or ownership crosses a permission boundary.
