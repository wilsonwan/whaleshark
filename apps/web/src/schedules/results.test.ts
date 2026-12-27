import { expect, test } from "vite-plus/test";
import { hour, session } from "../test/sessions";
import { lastResult } from "./results";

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

test("a stopped session shows Stopped only until a newer run starts", () => {
  const latest = session("run", { state: "stopped", created: hour });
  const result = (at: number) =>
    lastResult({ outcome: "started", at }, 3 * hour, undefined, latest);
  expect(result(hour)).toEqual({ text: "Stopped 2h ago", tone: "quiet" });
  expect(result(2 * hour)).toEqual({ text: "Done 1h ago", tone: "quiet" });
});
