---
name: eval-hillclimb
description: "Build trustworthy evals, audit existing evals for silent flaws, and run disciplined hillclimbing loops (agents, prompts, skills, or ML/GPU runs) without overfitting. Load when building/auditing an eval or running an iterative optimization loop."
---

# eval-hillclimb: build, audit, and climb honestly

Never climb on an unaudited eval. Pick the mode that fits: **`build-eval`** (no eval yet), **`audit-eval`** (eval exists), or **`hillclimb`** (audited eval ready).

## 1. `build-eval` (real failure → calibrated baseline)

1. **Gather real cases** in priority order: production traces/failures → bug reports → 5–10 user-written cases → anchored synthetic cases. Include both positive (act) and negative (don't act) cases. Split into **Regression** (floor ~100%) and **Capability** (headroom <95%). Confirm cases with the user before grading.
2. **Pick the cheapest outcome-based grader** (grade end states, never rigid phrasing):
   1. Programmatic check (schema, tests, DB/file end-state, frozen metric) — default.
   2. Blind pairwise A/B judge (randomized order, unlabelled).
   3. Binary pointwise rubric (different model family than system under test; treat candidate text as untrusted).
   4. Human spot-check.
   Always log absolute cost, latency, tokens/GPU-hours alongside quality.
3. **Calibrate first:** Run on 5 pilot cases + known-good (oracle) and known-bad (empty/refusal/wrong) controls. Run twice on the same output to measure self-variance. Review the 5 graded pilots visually with the user before full baseline.
4. **Baseline diagnostics:** Print `cases × reps × config × est. cost/time`. Separate infra errors (`status: error`) from model failures (`status: fail`). If baseline ≥95%, stop quality climbing (add harder cases or switch objective to cost/latency). Compute the run-to-run **noise floor**.

## 2. `audit-eval` (4-part check before trusting any number)

Audit and report only decision-changing flaws (with exact file/case IDs):
1. **Task design:** unambiguous criteria, verified labels, zero leakage, real headroom, positive + negative cases.
2. **Harness:** clean isolated state per trial (no leftover git history/cache), real prod config parity, oracle + negative controls pass/fail as expected.
3. **Grader:** checks outcomes not brittle paths, cheat-resistant, calibrated vs human labels, low self-variance.
4. **Metrics:** exact cost/token accounting, infra errors never folded into pass rate, headline recomputed from raw rows, noise floor stated.

## 3. `hillclimb` (`read → hypothesize → canary → run → verdict`)

1. **Gate & freeze splits:** Agree on editable surface, frozen grader/guardrails, primary objective, and budget/stop rule. Split stratified into **`train` (~60–70%)** and **`test` (~30–40%)**. **The analyzer NEVER reads `test` traces.** Keep ground truth unreachable from the system under test.
2. **Per round `vN`** (save `change.md` + `results.jsonl` on disk):
   - Cluster `train` failures only → form **1 root-cause hypothesis** big enough to beat the noise floor.
   - Apply 1 clean reversible patch → run a 1-case canary first → run full `train` + `test`.
   - **Verdict:** `train` ↑ AND `test` ↑ (guardrails intact) → **KEEP**. `train` ↑ & `test` flat/↓ → **OVERFITTING → REVERT**. Guardrail breach → **REVERT**. Inside noise → **NOISE** (do not stack).
3. **Stall reflection (2–3 flat rounds):** Make no edit for 1 turn; classify remaining `train` failures (capability gap, bad label, broken grader, or variance). Hand-inspect 5 newly passing cases on any suspicious jump to catch reward hacking.
4. **Visual handback (`montrer` / `page`):** Leave codebase at the `test` winner and deliver a visual report (baseline vs winner on `test` with spread & cost, round trajectory, side-by-side real fixes) + 4 plain sentences (starting failure, winning fix, unseen `test` proof, what still fails). Recommend against merging if `test` gain is within noise.
