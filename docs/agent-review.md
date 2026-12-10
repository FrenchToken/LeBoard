# Review of a pull request

Who reads this: the reviewer, a second agent that did not write the change. One round per pull request.

- Read the diff and the surrounding code. Edit nothing and do not merge.
- Look for private text reaching an observer, an agent API, a log or a fixture.
- Look for data loss, and a job that runs twice or never.
- Look for a feature that does not do what the pull request says.
- Score each finding: severity (1 to 5) times probability (1 to 5). A score of 10 or more blocks the merge.
- Run `npm run check` and the targeted tests of the change.
