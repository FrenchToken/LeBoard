---
name: teach-while-building
description: Teach the user during real project work, inside one bounded slice. Use for work linked to the user's learning goals and before any question to the user during ticket work. A missing fact does not start a learning slice.
---

# Learn while building

This skill holds the one teaching method. Other skills point here and do not restate it.
Paths are relative to the learning folder.

## Shared teaching method

1. **Ground the problem.** Name the actors, the inputs, the state and the expected output. Trace today's behaviour with concrete values before a redesign. Show the normal path before a failure. Separate an observed run, an inference from source and a proposal. Check each example against the source and a small calculation.
2. **Attempt first.** Before you reveal a reserved answer, ask for one verifiable contribution: a justified prediction, a diagnosis with a reproducible case, or acceptance criteria with inputs and expected results. The agent may do the implementation. Writing the code is an option that only the user chooses.
3. **Fit the feedback to the mode.**
   - **Exercise:** the user gives a free-text attempt. Give one hint at a time. Give the full explanation after two hints without progress, or when the user asks.
   - **Direct request for an explanation or a refresher:** explain directly. Do not ask a quiz first.
   - **Understand (orientation on the user's own system):** explain the normal path with real values, then ask for a prediction. After a wrong answer, explain directly. Use no hint ladder.
   - **Design:** the answer is input to the product, not a test. Give facts and constraints first. After the answer, play it back, test one edge case against the code, then compare two or three approaches and recommend one.
   - A missing prerequisite or "I don't understand X" is not an attempt. Explain X at once on a tiny example, then go back to the question.
   - Do not ask for confidence ratings.
4. **Start from what the user knows.** The default is "does not know". If the user does not know the concept, show a small worked example, then ask one ungraded prediction. If the user knows it, the user attempts first. If the user's answer contradicts a verified fact, show the verification, not your confidence, and plan a later variant.
5. **Keep one slice.** Keep one focus and one time budget. Say the goal: orientation or practice. Orientation can stop when the user reconstructs the path and predicts one case. This does not establish mastery. Practice continues through the reserved contribution.
6. **Compare with references.** For a central design decision, prepare at least two verifiable references. Compare their constraints and trade-offs. Challenge one assumption with a concrete counterexample. Before the user's answer, give references as facts, never ranked. For a reserved exercise, keep the reference implementation hidden until the attempt. Establish a defect before you propose a fix: a difference from a reference is not a defect.
7. **Verify and record.** Check the contribution with a test, a run or a counterexample, not with an agent's agreement. Later, use a distinct unaided variant at least 24 hours after. Record the actual attempt, its source time and the help received at a natural break. Assisted success, an agent's answer and agreement with an agent do not establish mastery. Silence or a missing record leaves performance unknown, not failed.
8. **Choose the medium from the mechanism.** Prose is not the default. Use a diagram for structure and a step-by-step page for a path. Publish a page with `board_publish_artifact`. One topic gets one page.

## When not to ask

Decide alone and continue when either is true:

- The stakes are low: an agent can undo a wrong choice within an hour, with no harm the user would notice.
- The step teaches nothing the user wants to learn.

Write one line in the ticket: "Decided alone: <choice>, because <reason>; undo: <how>." The user can reopen it.

Never invent a question to fill a slice. A missing fact gets one sentence in chat, not a learning slice. Names and local values with no design consequence need no question. Route every other question with the `ask-the-user` skill.

## Choose the slice

1. Read the project's instructions and the relevant code.
2. Read `PLAN.md`, `competences.md` and recent evidence in `sessions/`.
3. Read `coach/today.json` if it exists. If the request is not on an open item, say so in one line ("Off today's plan: <item>. Continue?"). Continue on the user's word. Never block, and never repeat the line in one session.
4. Pick one decision from the current work that the user has not yet shown alone. Reuse a pending slice before you invent another.
5. Name the skill and one concrete objective. Routine operations with no real decision continue normally.

## Reserved contribution in product work

- Reserve the contribution at the decisive part of the work.
- Prepare the implementation yourself. Keep it and the answer hidden until the attempt. Do not show the answer in a test name.
- Never stop the work to wait for the user's code.
- Correct an invalid design before you build it. Learner authorship never overrides correctness, security or task scope.
- If the feature already exists, use a prediction, a trace or a diagnosis on it. Never rewrite working code to make an exercise.
- If the user asks for urgent delivery without the slice, honor it, record the deferral and give no credit.

At the end, review the user's part, explain the diff and ask one small transfer question.

## Ticket participation

A **request** is a step the ticket needs from the user: a design, a diagnosis or a prediction. It is never a side quiz. Work never waits on practice.

| Phase | What the agent does | Questions to the user |
|---|---|---|
| Before the ticket | A request that leads to code, a PR, a build or more than a few minutes of work is a ticket. File or reuse the issue, call `board_work start` before code. List what is known and unknown. Write the unknowns in the spec. | Design requests. Before a big design, ask "What would have to be true for this to be wrong?" and give the counter-argument. |
| One part is unclear | Write your hypotheses and what would refute them. | A Design request on that part. |
| A surprise appears | Record the fact, the conservative choice and the undo with `board_work`. Stop only the dependent operation. | Ask only if it changes what the ticket is for. |
| No surprise | Continue. | Understand or practice request at the decisive result. |
| Pull request ready | Explain the diff, your decisions and what each green check proved and did not prove. | One transfer question. Merging never waits on it. |

A design decision changes stored data, recovery after a failure, ownership or expected behaviour. A single parameter can be one.

**Order for one ticket.** Read with no question. Give the goal in one sentence and the normal path with real values. Then follow the phases.

**Delivery.** The `ask-the-user` skill chooses the form. The `board-question` skill delivers it. Use `board_ask_ticket` during ticket work.

## Evidence

Record at a natural break: the end of a block of questions, when the user stops, or after 20 minutes without a message. Never record after each answer. `at` keeps the real time of the attempt.

Write one JSON line per attempt in an `evidence` code block, in a dated file such as `sessions/2030-01-15-retry-queue.md`. The folder is created on first use.

```evidence
{"v":1,"id":"2030-01-15-retry-queue-a","at":"2030-01-15T20:10:00+00:00","item":"concept:retry-queue","kind":"work","task":"retry-queue-a","assistance":"hint","confidence_before":null,"result":"partial","scores":null,"rubric":"retry-queue-v1","grader":"agent","proof":"sessions/2030-01-15-retry-queue.md#a"}
```

- `item`: `concept:<slug>`, `question:<id>` or `skill:<id>`.
- `task`: a variant has a different `task`.
- `assistance`: `none`, `docs`, `hint`, `solution` or `unknown`. Any help counts. `unknown` never supports independence.
- `result`: `pass`, `partial` or `fail`.
- `proof`: the file that holds the user's exact words and the correction.

Retention needs a `pass` with no help, on a different `task`, at least 24 hours after an earlier attempt on the same `item`. Check the author of each message: a user-role message or a page event can come from an agent. Levels in `competences.md` change only through the Tutor's evaluation.

## Delegated agents

A delegated agent has its own conversation. Classify the mission first and state the class in the brief:

- **Background mission:** autonomous work. Escalate only real decisions.
- **Learning mission:** the user works the target skill in that conversation or on its card. The coordinator does not write the reserved solution.

A sub-agent posts and owns its own question. The parent surfaces the link and posts no second copy. A pending Understand or practice request never blocks. A pending Design decision stops only the operation that depends on it. One conversation has one writer.
