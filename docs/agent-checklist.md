# Before you call a change done

Who reads this: a builder, before the final report. Walk each list.

- Entry points: one action may be reached from several screens and from a tool. Fix each one, or write why not.
- Reverse states: a way in needs a way out and a way to see it.
- Observer: the change reads right in the read-only view, and private text stays masked.
- Languages: add each text key to every language file.
- Docs: rewrite in the same pull request a doc that the change makes wrong.
- Tests: test at the lowest layer that fails without the fix. Do not sleep or poll in a unit test.
