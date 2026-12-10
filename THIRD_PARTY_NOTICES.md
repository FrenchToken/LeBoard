# Third-party notices

## T3 Code

Source: https://github.com/pingdotgg/t3code, commit 34b12bea8e7f0c1b721ad3be7c13a78b630030da.
License: MIT, « Copyright (c) 2026 T3 Tools Inc. ». The full notice is in the header of each file below.

| Board file | Ported from (T3 Code) |
|---|---|
| `server/t3-engine.ts` | `packages/client-runtime/src/state/orchestrationV2Projection.ts` (run, message and turn-item cases), `packages/shared/src/orchestrationTiming.ts` (`formatDuration`), `packages/shared/src/toolActivity.ts` (`dynamicToolTitle`, `formatSearchToolLabel`, `normalizeCommandValue`, tool-name classes), `packages/shared/src/toolOutput.ts` (`toolOutputIndicatesFailure`), the grouping, turn fold and row and group words of `apps/web/src/components/chat/MessagesTimeline.logic.ts` and `packages/client-runtime/src/work-log/presentation.ts`, the separator rule of `packages/client-runtime/src/work-log/commandLabel.ts` (`splitFirstShellCommand`); wire types read from `packages/contracts/src/orchestrationV2.ts` |
| `server/t3-usage.ts` | Commit 80cf4f7945892ebb823a0a843193d9be73501973: wire types from `packages/contracts/src/usage.ts`; the sums, `bucketTokens`, `isModelCostUnknown` and the price-source shares of `packages/shared/src/usageMerge.ts` (`mergeUsage`) |

## Local chat engine

The installer uses the MIT-licensed t3 npm launcher from pingdotgg/t3code, pinned to version 0.1.13 in package.json and package-lock.json. On first use the upstream launcher downloads the platform-specific executable from the project's GitHub release and checks it against its release SHA256SUMS. The official executable and its notices stay in the local runtime cache.
