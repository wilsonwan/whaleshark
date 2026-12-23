import { expect, test } from "vite-plus/test";
import { lastResult } from "./results";

const hour = 3_600_000;

test.each([
  ["started", false, "Done 2h ago", "quiet"],
  ["sent", false, "Done 2h ago", "quiet"],
  ["no-work", false, "No work 2h ago", "quiet"],
  ["failed", false, "Last run failed", "failed"],
  ["missed", false, "Missed 2h ago", "failed"],
  ["starting", false, "Starting", "working"],
  ["started", true, "Working", "working"],
] as const)("%s, working %s, reads %s", (outcome, working, text, tone) => {
  expect(lastResult({ outcome, at: 0 }, 2 * hour, working)).toEqual({ text, tone });
});
