# server/

The Hono API, the SQLite stores, the jobs and the bridges to native Claude and Codex sessions.

## Map

- `app.ts`: every HTTP route. `ownerOnly(c)` guards writes. `/input-api/<action>` serves the agent tools.
- `service.ts`: `BoardService`, one large class that orchestrates the stores. Put new logic in a store module.
  A route or a tool decodes input, calls the store, and maps errors.
- `store.ts`: `BoardStore` opens the SQLite file `board.sqlite` (`index.ts`).
- `observer-filter.ts`: what an observer (`?observer=1`) receives, per GET route.
- `work-store.ts`, `work-brief-*.ts`: tickets, work declarations, the work brief jobs.
- `nouveau.ts`: the Nouveau feed. `news-*.ts`: the news pipeline (collect, brief, cards, jobs).
- `artifacts.ts`, `rooms.ts`: agent pages and rooms.
- `prompts/*.md`: prompts that jobs send to agents. They are instruction text.
- `../scripts/human-input.mjs`, `../scripts/board-tools.mjs`: the MCP tool server. It posts to `/input-api/<action>`.

## Design choices

- A write route calls `ownerOnly(c)`. It refuses an observer (`OBSERVER_READ_ONLY`) and a missing `x-master-board-action: local` header (`INVALID_ORIGIN`).
- A middleware in `app.ts` refuses every non-GET request in observer mode, except `POST /api/ui-events`.
- Private text is masked for an observer by `observerFilter` and `shared/private-text.ts`. A private-space page is never listed.
- Main state is one SQLite file. The mail store keeps its own encrypted file.
- Migrations are `CREATE TABLE IF NOT EXISTS`, or `ALTER TABLE ... ADD COLUMN` after a `table_info` check.
- Never drop data. The one drop, in `concept-views.ts`, shows the care to copy (it zeroes freed pages).
- A role's tasks follow its current session (`app.ts`, `task_state`). Why: a role keeps its tasks across sessions (#464).
- A refusal is `{ error, code }`: `code` in CAPITALS, `error` one sentence. Reuse a code before you add one.
- A limit that the UI also shows lives in `shared/` (`shared/answer-limits.ts`). Why: a paste is never cut silently (#491).
- Jobs start unless `MASTER_BOARD_NO_JOBS` is set (`index.ts`).

## Do not

- Do not add a route that returns private text without a filter rule.
- Do not start a job or a provider call from a test. Inject a fake.

## Check a change here

- A route: `tests/observer-routes.test.ts`, and the test that names the route (`grep -l "<route path>" tests/*.test.ts`).
- A store: `tests/store.test.ts` or the test named after the store. Use a temp database.
- A tool: `tests/input-helper.test.ts`, `tests/tool-args.test.ts`, `tests/tool-calls.test.ts`.
