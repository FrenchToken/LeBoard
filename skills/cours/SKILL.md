---
name: cours
description: "Build or update learning programmes, step explainer pages, lecture revision sheets, Learn placement, and practice questions (`new`, `reprise`, `variant`) with sealed keys on La Régie. Only the Tutor publishes formal practice (`PRACTICE_TUTOR_ONLY`); other agents send real work cases (`teach-while-building`)."
---

# cours: programmes, step pages, and practice

Give Owner one coherent view of each subject (ordered steps, prerequisites, real mastery state) and make him act on each step so his attempt proves understanding. **The Tutor** owns order, step pages, keys, and practice; **the Coach** points to the next step; other agents send real cases.

## 1. Core rules

- **One programme per subject.** Course steps = lectures; project steps = ideas needed in prerequisite order (max 3 new concepts per run). Each step has a stable `id`, 1-idea title, 1 page, and Library concept tags (`teaches`).
- **State comes only from his attempts.** The Board computes step state automatically. Never hardcode mastery statuses or review dates in files; a shipped ticket never marks mastery.
- **No cold questions.** Every practice question lives on its step page, which teaches the mechanism on a concrete case before asking.
- **Learn is the single home.** Every teaching page lives in Learn under one topic (`teaches`); projects link to it rather than duplicating it.
- **Edit sources, never generated JSON.** Register courses with the live Board and verify the returned revision.

## 2. Step pages & lecture sheets

- Plan figures first (`montrer`), then write concise second-person prose in the course language (`voix`).
- Open every new object on 1 small concrete case before reducing to shorthand; earlier concepts use shorthand linked back to their wiki entry.
- A lecture revision sheet stands completely alone for someone who did not attend the lecture.

## 3. Practice questions (Tutor only — `PRACTICE_TUTOR_ONLY`)

Pick the kind strictly from his attempt history (due schedule: J+1, J+3, J+7):
- **`new`**: never tried, key unread → real case → tiny second case + rule in words → question (no blind pretest).
- **`reprise`**: seen/failed, key read without attempt, OR overdue >7 days → programme map ("you are here") → 2-min recall → new case + question.
- **`variant`**: previous attempt passed ≥24h ago and due ≤7 days → new case + question + `Je bloque` button only. **Only an unaided `variant` pass proves mastery.**

Question craft & sealing:
- 1 idea per page, ≤3 numbered sub-questions, ≤10 min total. State expected answer size ("a number and one sentence"). Ask *why* as well as *what*.
- Write and verify the answer key (script-checked numbers) **before** posting. Keep keys/hints **out of git and out of the page payload** until after he clicks Send.
- Post one short Inbox card (`board_ask_human`) with goal, step, 1-sentence question, and button opening the page at its start (never revealing the key or copying the whole page).
- Night-block items (`30m block`) only quiz concepts already built on a step page and link directly (`ref`) to that page.

## 4. Reading attempts

- `new` = orientation (proves nothing); `reprise` pass = passed with help; `variant` after `Je bloque` = stopped with help; `variant` alone = unaided proof.
- "I don't understand" is never a failed attempt: explain the missing piece immediately on a tiny example. A right answer for a wrong reason is a misconception — probe the reason.
