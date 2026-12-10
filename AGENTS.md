# LeBoard

Local Hono, React and SQLite application. Bind to loopback only.
Keep credentials, native history and runtime data outside git.
Use synthetic fixtures and a temporary HOME for tests.
Run `npm run build` and the tests for the changed feature before a pull request. Run the new-user checks with `node --import tsx --test tests/new-user-defaults*.test.ts`.

## Index

- `server/AGENTS.md`: API, stores, tools. `src/AGENTS.md`: views, components, styles.
- `docs/agent-review.md`: how to review a pull request. `docs/agent-pr.md`: the pull request body.
- `docs/agent-checklist.md`: what to walk before the final report.


## T3 Code

Open this checkout as a project in T3 Code. Use the same package commands as the local CI workflow. Use temporary home and data directories for first-run checks. Keep release commits separate from runtime state. A public release is a separate maintainer action.
