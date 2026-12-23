import { expect, test } from "vite-plus/test";
import { isReadyToMerge, type MergeFacts } from "./index.ts";

const ready: MergeFacts = { state: "open", mergeable: "clean", checks: "passed", review: null };

test("a pull request is ready when the forge allows the merge and nothing failed, runs or was asked for", () => {
  for (const facts of [
    {},
    { mergeable: "unstable" },
    { checks: "none" },
    { review: "approved" },
    { review: "required" },
  ] as Partial<MergeFacts>[])
    expect(isReadyToMerge({ ...ready, ...facts }), JSON.stringify(facts)).toBe(true);
  for (const facts of [
    { state: "draft" },
    { state: "merged" },
    { state: "closed" },
    { mergeable: "behind" },
    { mergeable: "blocked" },
    { mergeable: "conflicting" },
    { mergeable: "unknown" },
    { checks: "failed" },
    { checks: "pending" },
    { review: "changes-requested" },
  ] as Partial<MergeFacts>[])
    expect(isReadyToMerge({ ...ready, ...facts }), JSON.stringify(facts)).toBe(false);
});
