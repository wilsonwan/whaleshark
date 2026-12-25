import { expect, test } from "vite-plus/test";
import { lastResult } from "./results";

const hour = 3_600_000;

test.each([
  ["started", undefined, "Done 2h ago", "quiet"],
  ["failed", undefined, "Last run failed", "failed"],
  ["missed", undefined, "Missed 2h ago", "failed"],
  ["starting", undefined, "Starting", "working"],
  ["started", "working", "Working", "working"],
  ["started", "needs-you", "Needs you", "asks"],
] as const)("%s, its run %s, reads %s", (outcome, run, text, tone) => {
  expect(lastResult({ outcome, at: 0 }, 2 * hour, run)).toEqual({ text, tone });
});
