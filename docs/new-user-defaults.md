# New-user display settings

The installer writes `defaultsProfile: "new-user"` for a fresh configuration.
`loadRuntime()` then supplies `newUserConfig()` defaults in memory. It does not
write defaults into the config file: discovery can still fill missing values
through the validated setup writer. An existing empty config also uses the fresh
profile. Existing nonempty configs without a profile keep compatibility values.

The system roots remain `~/Regie/learning` and `~/Regie/memory`. Explicit roots
always win. Example user values:

```json
{
  "owner": "Sam",
  "timezone": "America/Toronto",
  "projects": [
    {
      "id": "atlas",
      "label": "Atlas",
      "paths": ["/tmp/regie-home/sam/work/atlas"],
      "repositories": ["example/atlas"],
      "noteOwner": "board"
    }
  ],
  "learningAxes": { "version": 1, "axes": [], "pendingSplit": [] },
  "knowledgeDomains": { "version": 1, "concepts": {} }
}
```

- `owner` supplies human display labels. Stored author kinds and native session
  IDs remain unchanged. An omitted name uses the interface's generic human label. Explicit empty names are refused.
- `timezone` accepts an IANA time zone. A fresh install uses the system zone.
  Existing dated records retain their stored timestamps. Daily workflow settings
  retain their own explicit time zones.
- `projects` supplies page project IDs, Today classification, and comment routing.
  A string such as `"atlas"` is shorthand for `{ "id": "atlas" }`.
  Path matches stop at a directory boundary. Repository matches use the full
  owner/name pair. Optional `private: true` masks project rows. Optional
  `noteOwner` selects an existing `board`, `learning`, or legacy manager adapter;
  omission leaves a missing creator's note unrouted. A page with project `none`
  is always allowed. Existing page versions remain readable after config changes.
- `learningAxes` places skill IDs on named axes. It supplies no skill levels.
- `knowledgeDomains` places concept IDs in domains. It supplies no concepts or
  evidence. Empty objects show no provisional personal curriculum.

## Existing installation

No installed configuration is changed by this lane. To preserve the owner's
existing display and folders after integration, add exactly these absent values
through `npm run setup -- config set`:

```json
{
  "defaultsProfile": "legacy",
  "owner": "Owner",
  "timezone": "Europe/Paris",
  "personal": {
    "learningRoot": "/tmp/regie-home/sample/projects/learning",
    "memoryRoot": "/tmp/regie-home/sample/memory"
  }
}
```

Keep all existing keys and values. The writer refuses a conflicting overwrite.
Leave `projects`, `learningAxes`, and `knowledgeDomains` absent to retain the
compatibility project classification and learning display. The legacy profile
makes this choice explicit. New users keep `defaultsProfile: "new-user"` and
the system roots. The legacy display files are server-side compatibility sources,
rather than browser defaults.

Fresh news and work-recall preferences are disabled and saved once. Restarting
does not enable them. Existing saved preferences win; an older database without
a saved preference retains its previous enabled default. Coach, Tutor, and
Reader keep their explicit settings. Reading a page never opts a fresh user in.

`GET /api/display-settings` exposes only the public display configuration. The
browser reads it before mounting. New installations list only routines with an
explicit definition or changed settings. Existing configurations retain their
previous inventory during migration.

## Verification

Run the focused tests through `scripts/chat-bench/safe-test.ts`. Run the empty
page sweep through:

```sh
node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/new-user-defaults.ts --no-write
```

The launcher supplies a temporary HOME and data directory, blocks real engines,
and starts no schedules. It checks English empty pages at 1440 and 390 pixels,
in dark and light themes. It records page errors, next steps, and routine-run
requests. Screenshots and a JSON report stay in
`output/playwright/new-user-defaults/after/`. Use the baseline source with
`--baseline` for before captures. Captures are never committed.

Real-install verification remains with the Board manager after integration.
Use observer mode. A synthetic regression test is not a live-install comparison.
